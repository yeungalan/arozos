// Package s3server serves the drives of ArozOS users over the Amazon S3 API,
// so that S3 tools (rclone, the AWS CLI and SDKs, Cyberduck, MinIO Client,
// backup software, ...) can read and write them.
//
// Every drive a user may reach is a bucket named after the drive id (user,
// tmp, ...), and object keys are paths inside it; users can make buckets of
// their own in user:/Buckets. Requests are signed with AWS Signature
// Version 4, 4A or 2, using access keys the core hands out per user;
// what a key may do is decided on every request by the same access checks the
// File Manager uses (CanRead / CanWrite) and the user's storage quota.
//
// The package only depends on the standard library and the ArozOS file
// system abstraction, and knows nothing of the core: the core passes in how
// to find a key, a user and the trash bin. See README.md.
package s3server

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"imuslab.com/arozos/mod/filesystem"
	"imuslab.com/arozos/mod/info/logger"
	"imuslab.com/arozos/mod/storage/quotafs"
)

const (
	logTitle = "S3"
	//DefaultRegion is what clients sign with unless told otherwise. Any
	//region is accepted; this one is reported as the bucket location.
	DefaultRegion = "us-east-1"
	//How long a client stays in the list of recent clients
	clientMemory = time.Hour
	//How long after the last write of a user the quota usage is recounted
	recountDelay = 30 * time.Second
)

// Access answers what the signed in user may do. It is asked on every
// request, so that a change of a drive's access list applies at once.
// *user.User provides it.
type Access interface {
	GetAllFileSystemHandler() []*filesystem.FileSystemHandler
	CanRead(vpath string) bool
	CanWrite(vpath string) bool
}

// Credential is an access key and the user it signs in as.
type Credential struct {
	AccessKey string
	Secret    string
	Username  string
	ReadOnly  bool //The key may read but not change anything
}

// ErrTrashUnsupported is what Config.Trash returns for a drive that has no
// trash bin; the file is then deleted for good.
var ErrTrashUnsupported = errors.New("s3server: this drive has no trash bin")

// ErrTrashFull is what Config.Trash returns when the user's trash bin has no
// room left; the delete is refused.
var ErrTrashFull = errors.New("s3server: the trash bin is full")

// Config is how the core sets up a server.
type Config struct {
	ListenAddr  string //e.g. :8333
	CertFile    string //Serve HTTPS with this certificate and key, if both are set
	KeyFile     string
	Region      string //Reported as the bucket location, DefaultRegion if empty
	AllowPublic bool   //Accept clients from public addresses, not only private networks
	ReadOnly    bool   //Refuse every change, whatever the key allows
	//StageDir holds multipart uploads, and uploads to drives that can only
	//be written as a whole stream
	StageDir string
	//StateDir keeps the settings of buckets (CORS and lifecycle rules) and
	//must survive restarts; a folder in StageDir if empty
	StateDir string
	//Domains enable virtual hosted style addressing: a request to
	//<bucket>.<domain> names the bucket in its host name
	Domains []string

	//LookupKey returns the credential of an access key
	LookupKey func(accessKey string) (*Credential, error)
	//LookupUser returns what a user may reach and their storage quota (nil
	//for none)
	LookupUser func(username string) (Access, quotafs.Quota, error)

	//Optional
	AllowIP func(ip string) bool                   //The login IP rules
	LogAuth func(username, remote string, ok bool) //Sign ins, for the login history
	KeyUsed func(accessKey string)                 //A request signed with this key succeeded
	Trash   func(fsh *filesystem.FileSystemHandler, subpath, rpath, username string) error
	Now     func() time.Time //For tests
}

// ClientInfo is a client seen in the last hour, as the settings page lists it.
type ClientInfo struct {
	Username  string
	AccessKey string
	Address   string
	Client    string //The User-Agent it sent
	FirstSeen int64  //Unix time
	LastSeen  int64
	Requests  int64
}

// Server is a running S3 server.
type Server struct {
	cfg      *Config
	listener net.Listener
	http     *http.Server
	closed   atomic.Bool
	once     sync.Once

	meta    *metaStore
	locks   *keyLocks
	buckets *bucketStore
	uploads *uploadStore

	clientsMu sync.Mutex
	clients   map[string]*ClientInfo

	recountMu sync.Mutex
	recounts  map[string]*time.Timer

	stopJanitor chan struct{}
}

// New checks the configuration and returns a server that is not listening
// yet. It serves through ServeHTTP; Start opens the port.
func New(cfg *Config) (*Server, error) {
	if cfg.LookupKey == nil || cfg.LookupUser == nil {
		return nil, errors.New("s3server: LookupKey and LookupUser are required")
	}
	if cfg.StageDir == "" {
		return nil, errors.New("s3server: no staging folder given")
	}
	if cfg.Region == "" {
		cfg.Region = DefaultRegion
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	uploads, err := newUploadStore(cfg.StageDir)
	if err != nil {
		return nil, err
	}
	if cfg.StateDir == "" {
		cfg.StateDir = filepath.Join(cfg.StageDir, "state")
	}
	buckets, err := newBucketStore(cfg.StateDir)
	if err != nil {
		return nil, err
	}
	return &Server{
		cfg:         cfg,
		meta:        newMetaStore(8192),
		locks:       newKeyLocks(),
		buckets:     buckets,
		uploads:     uploads,
		clients:     map[string]*ClientInfo{},
		recounts:    map[string]*time.Timer{},
		stopJanitor: make(chan struct{}),
	}, nil
}

// Start creates a server and starts listening.
func Start(cfg *Config) (*Server, error) {
	s, err := New(cfg)
	if err != nil {
		return nil, err
	}
	if err := s.listen(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Server) listen() error {
	listener, err := net.Listen("tcp", s.cfg.ListenAddr)
	if err != nil {
		return err
	}
	useTLS := s.cfg.CertFile != "" && s.cfg.KeyFile != ""
	if useTLS {
		cert, err := tls.LoadX509KeyPair(s.cfg.CertFile, s.cfg.KeyFile)
		if err != nil {
			listener.Close()
			return errors.New("the TLS certificate could not be loaded: " + err.Error())
		}
		listener = tls.NewListener(listener, &tls.Config{
			Certificates: []tls.Certificate{cert},
			MinVersion:   tls.VersionTLS12,
		})
	}
	s.listener = listener
	s.http = &http.Server{
		Handler:           s,
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       2 * time.Minute,
		ErrorLog:          nil,
	}
	go func() {
		if err := s.http.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) && !s.closed.Load() {
			logger.PrintAndLog(logTitle, "The S3 server stopped", err)
		}
	}()
	go s.janitor()
	scheme := "http"
	if useTLS {
		scheme = "https"
	}
	logger.PrintAndLog(logTitle, "S3 server listening on "+listener.Addr().String()+" ("+scheme+")", nil)
	return nil
}

// janitor removes multipart uploads nobody finished, and applies the
// lifecycle rules of buckets once a day.
func (s *Server) janitor() {
	s.uploads.removeStale(s.cfg.Now())
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			s.uploads.removeStale(s.cfg.Now())
			s.sweepLifecycles()
		case <-s.stopJanitor:
			return
		}
	}
}

// Addr is the address the server listens on, nil before Start.
func (s *Server) Addr() net.Addr {
	if s.listener == nil {
		return nil
	}
	return s.listener.Addr()
}

// IsClosed tells whether Close was called.
func (s *Server) IsClosed() bool {
	return s.closed.Load()
}

// Close stops listening and drops every connection. Multipart uploads in
// progress stay in the staging folder until they go stale.
func (s *Server) Close() {
	s.once.Do(func() {
		s.closed.Store(true)
		close(s.stopJanitor)
		if s.http != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			s.http.Shutdown(ctx)
			cancel()
			s.http.Close()
		}
		s.recountMu.Lock()
		for username, timer := range s.recounts {
			timer.Stop()
			delete(s.recounts, username)
		}
		s.recountMu.Unlock()
		logger.PrintAndLog(logTitle, "S3 server closed", nil)
	})
}

// Clients lists who used the server in the last hour, most recent first.
func (s *Server) Clients() []ClientInfo {
	s.clientsMu.Lock()
	defer s.clientsMu.Unlock()
	cutoff := s.cfg.Now().Add(-clientMemory).Unix()
	clients := []ClientInfo{}
	for id, c := range s.clients {
		if c.LastSeen < cutoff {
			delete(s.clients, id)
			continue
		}
		clients = append(clients, *c)
	}
	sort.Slice(clients, func(a, b int) bool { return clients[a].LastSeen > clients[b].LastSeen })
	return clients
}

// seen records a signed request, and tells whether the client is new.
func (s *Server) seen(cred *Credential, address, agent string) bool {
	s.clientsMu.Lock()
	defer s.clientsMu.Unlock()
	now := s.cfg.Now().Unix()
	id := cred.AccessKey + "|" + address
	c, ok := s.clients[id]
	if !ok || c.LastSeen < now-int64(clientMemory/time.Second) {
		c = &ClientInfo{Username: cred.Username, AccessKey: cred.AccessKey, Address: address, FirstSeen: now}
		s.clients[id] = c
		ok = false
	}
	c.Client = agent
	c.LastSeen = now
	c.Requests++
	return !ok
}

// recountLater recalculates the storage usage of a user once their writes
// settle: what the requests claimed is an estimate.
func (s *Server) recountLater(username string, quota quotafs.Quota) {
	if quota == nil || s.closed.Load() {
		return
	}
	s.recountMu.Lock()
	defer s.recountMu.Unlock()
	if timer, ok := s.recounts[username]; ok {
		timer.Reset(recountDelay)
		return
	}
	s.recounts[username] = time.AfterFunc(recountDelay, func() {
		s.recountMu.Lock()
		delete(s.recounts, username)
		s.recountMu.Unlock()
		quota.CalculateQuotaUsage()
	})
}

/*
	Request handling
*/

// request is one signed request and the user it acts for.
type request struct {
	s          *Server
	w          http.ResponseWriter
	r          *http.Request
	id         string
	remote     string
	bucketName string //The bucket the request names, "" for the service
	key        string
	hostBucket string //Set when the bucket came from the host name
	corsRules  bool   //The bucket has CORS rules, which decide the CORS headers
	auth       *authResult
	username   string
	access     Access
	quota      quotafs.Quota
	readOnly   bool
	wrote      bool //Something changed: recount the quota afterwards
}

func newRequestID() string {
	b := make([]byte, 8)
	rand.Read(b)
	return strings.ToUpper(hex.EncodeToString(b))
}

// ServeHTTP answers one S3 request.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := &request{s: s, w: w, r: r, id: newRequestID(), remote: clientIP(r)}
	q.bucketName, q.key, q.hostBucket = s.address(r)
	header := w.Header()
	header.Set("Server", "ArozOS")
	header.Set("X-Amz-Request-Id", q.id)
	header.Set("X-Amz-Id-2", q.id)
	if r.Method == http.MethodOptions {
		s.preflight(w, r, q.bucketName)
		return
	}
	q.corsRules = s.applyCORS(w, r, q.bucketName)

	if !addressAllowed(q.remote, s.cfg.AllowPublic) || (s.cfg.AllowIP != nil && !s.cfg.AllowIP(q.remote)) {
		q.fail(errAccessDenied.with("Connections from this address are not allowed."))
		return
	}

	if !isSigned(r) {
		q.fail(errMissingAuth)
		return
	}
	auth, apiErr := verifySignature(r, s.cfg.LookupKey, s.cfg.Now(), q.hostBucket)
	if apiErr != nil {
		if s.cfg.LogAuth != nil && (apiErr.Code == errSignatureMismatch.Code || apiErr.Code == errInvalidAccessKey.Code) {
			s.cfg.LogAuth(attemptedUser(r, s.cfg.LookupKey), q.remote, false)
		}
		q.fail(apiErr)
		return
	}
	access, quota, err := s.cfg.LookupUser(auth.cred.Username)
	if err != nil || access == nil {
		q.fail(errInvalidAccessKey.with("The user of this access key no longer exists."))
		return
	}
	q.auth, q.username, q.access, q.quota = auth, auth.cred.Username, access, quota
	q.readOnly = s.cfg.ReadOnly || auth.cred.ReadOnly
	if s.seen(auth.cred, q.remote, r.UserAgent()) && s.cfg.LogAuth != nil {
		s.cfg.LogAuth(q.username, q.remote, true)
	}
	if s.cfg.KeyUsed != nil {
		s.cfg.KeyUsed(auth.cred.AccessKey)
	}

	q.route()
	if q.wrote {
		s.recountLater(q.username, q.quota)
	}
}

// attemptedUser names who a failed sign in was for, for the login history.
func attemptedUser(r *http.Request, lookup func(string) (*Credential, error)) string {
	req := &sigV4Request{}
	if isPresigned(r) {
		req.algorithm = r.URL.Query().Get("X-Amz-Algorithm")
		parseCredential(r.URL.Query().Get("X-Amz-Credential"), req)
	} else if accessKey, _, ok := parseV2Header(r.Header.Get("Authorization")); ok {
		req.accessKey = accessKey
	} else if parsed, err := parseAuthorizationHeader(r.Header.Get("Authorization")); err == nil {
		req = parsed
	} else if isPresignedV2(r) {
		req.accessKey = r.URL.Query().Get("AWSAccessKeyId")
	}
	if req.accessKey == "" {
		return ""
	}
	if cred, err := lookup(req.accessKey); err == nil && cred != nil {
		return cred.Username
	}
	return req.accessKey
}

// address splits a request into its bucket and key. A host name below one
// of the configured domains names the bucket (virtual hosted style); any
// other request names it in the path (path style).
func (s *Server) address(r *http.Request) (bucket, key, hostBucket string) {
	path := strings.TrimPrefix(r.URL.Path, "/")
	if hostBucket = s.hostBucket(r.Host); hostBucket != "" {
		return hostBucket, path, hostBucket
	}
	bucket, key, _ = strings.Cut(path, "/")
	return bucket, key, ""
}

// hostBucket is the bucket a host name below a configured domain names.
func (s *Server) hostBucket(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	for _, domain := range s.cfg.Domains {
		domain = strings.ToLower(strings.Trim(strings.TrimSpace(domain), "."))
		if domain != "" && strings.HasSuffix(host, "."+domain) {
			return strings.TrimSuffix(host, "."+domain)
		}
	}
	return ""
}

// withBucket finds the bucket of the request, then runs handler.
func (q *request) withBucket(handler func(*bucketRef)) {
	b, apiErr := q.bucket(q.bucketName)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	handler(b)
}

// route sends the request to the operation it names.
func (q *request) route() {
	r := q.r
	bucket, key := q.bucketName, q.key
	query := subresources(r.URL.Query())
	has := func(name string) bool { _, ok := query[name]; return ok }

	if bucket == "" {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			q.listBuckets()
			return
		}
		q.fail(errMethodNotAllowed)
		return
	}

	if key == "" {
		switch r.Method {
		case http.MethodHead:
			q.headBucket(bucket)
		case http.MethodGet:
			q.getBucket(bucket, query, has)
		case http.MethodPut:
			switch {
			case has("cors"):
				q.withBucket(q.putBucketCors)
			case has("lifecycle"):
				q.withBucket(q.putBucketLifecycle)
			case len(query) > 0:
				q.fail(errNotImplemented)
			default:
				q.createBucket(bucket)
			}
		case http.MethodDelete:
			switch {
			case has("cors"):
				q.withBucket(q.deleteBucketCors)
			case has("lifecycle"):
				q.withBucket(q.deleteBucketLifecycle)
			case len(query) > 0:
				//Removing a policy, tags, ... that never existed
				q.withBucket(func(*bucketRef) { q.w.WriteHeader(http.StatusNoContent) })
			default:
				q.deleteBucket(bucket)
			}
		case http.MethodPost:
			if has("delete") {
				q.deleteObjects(bucket)
				return
			}
			q.fail(errNotImplemented)
		default:
			q.fail(errMethodNotAllowed)
		}
		return
	}

	switch r.Method {
	case http.MethodGet:
		switch {
		case has("uploadId"):
			q.listParts(bucket, key)
		case has("attributes"):
			q.getObjectAttributes(bucket, key)
		case has("acl"):
			q.objectACL(bucket, key)
		case has("tagging"):
			if _, err := q.resolve(bucket, key, false); err != nil {
				q.fail(err)
				return
			}
			q.writeXML(http.StatusOK, tagging{Xmlns: s3Namespace})
		case has("retention"), has("legal-hold"), has("torrent"):
			q.fail(errNotImplemented)
		default:
			q.getObject(bucket, key, false)
		}
	case http.MethodHead:
		q.getObject(bucket, key, true)
	case http.MethodPut:
		switch {
		case has("uploadId") && has("partNumber"):
			q.uploadPart(bucket, key)
		case len(query) > 0:
			q.fail(errNotImplemented)
		case r.Header.Get("X-Amz-Copy-Source") != "":
			q.copyObject(bucket, key)
		default:
			q.putObject(bucket, key)
		}
	case http.MethodPost:
		switch {
		case has("uploads"):
			q.createMultipartUpload(bucket, key)
		case has("uploadId"):
			q.completeMultipartUpload(bucket, key)
		default:
			q.fail(errNotImplemented)
		}
	case http.MethodDelete:
		switch {
		case has("uploadId"):
			q.abortMultipartUpload(bucket, key)
		case has("tagging"):
			q.w.WriteHeader(http.StatusNoContent)
		default:
			q.deleteObject(bucket, key)
		}
	default:
		q.fail(errMethodNotAllowed)
	}
}

// subresources drops the parameters of a presigned URL (of version 4 or 2),
// the x-id the AWS SDKs add and the response-* overrides of a GET, leaving
// what selects an operation (?uploads, ?acl, ...) and its arguments.
func subresources(query url.Values) url.Values {
	result := url.Values{}
	for name, values := range query {
		lower := strings.ToLower(name)
		if strings.HasPrefix(lower, "x-amz-") || lower == "x-id" || strings.HasPrefix(lower, "response-") {
			continue
		}
		if name == "AWSAccessKeyId" || name == "Signature" || name == "Expires" {
			continue
		}
		result[name] = values
	}
	return result
}

// fail writes an error response.
func (q *request) fail(err error) {
	apiErr := toAPIError(err)
	if apiErr == errInternal && err != nil && err != errInternal {
		logger.PrintAndLog(logTitle, "Request "+q.r.Method+" "+q.r.URL.Path+" of "+q.username+" failed", err)
	}
	if q.r.Method == http.MethodHead {
		q.w.WriteHeader(apiErr.Status)
		return
	}
	q.drainBody()
	q.writeXML(apiErr.Status, errorResponse{
		Code:      apiErr.Code,
		Message:   apiErr.Message,
		Resource:  q.r.URL.Path,
		RequestID: q.id,
		Key:       q.key,
		Bucket:    q.bucketName,
	})
}

// maxErrorDrain is how much of the body of a refused upload is read before
// the error is sent.
const maxErrorDrain = 16 << 20

// drainBody reads what is left of the body of a signed request that is
// refused. A client still sending its body when the server answers sees a
// reset connection instead of the error, which tells its user nothing.
// That includes clients that asked for 100 Continue: the AWS SDK for Go
// sends the body anyway. Bodies past maxErrorDrain and unsigned requests
// get the error at once, and the connection closes.
func (q *request) drainBody() {
	if q.auth == nil || q.r.Body == nil || q.r.ContentLength == 0 || q.r.ContentLength > maxErrorDrain {
		return
	}
	io.Copy(io.Discard, io.LimitReader(q.r.Body, maxErrorDrain))
}

// writeXML writes a response body.
func (q *request) writeXML(status int, body interface{}) {
	data, err := xml.Marshal(body)
	if err != nil {
		q.w.WriteHeader(http.StatusInternalServerError)
		return
	}
	q.w.Header().Set("Content-Type", "application/xml")
	q.w.WriteHeader(status)
	if q.r.Method == http.MethodHead {
		return
	}
	q.w.Write([]byte(xml.Header))
	q.w.Write(data)
}

func (q *request) owner() owner {
	return owner{ID: q.username, DisplayName: q.username}
}

/*
	Network helpers
*/

// clientIP is the address of the client. A request from this host carrying
// X-Forwarded-For came through a reverse proxy, which names the client.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if ip != nil && ip.IsLoopback() {
		if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
			first := strings.TrimSpace(strings.Split(forwarded, ",")[0])
			if net.ParseIP(first) != nil {
				return first
			}
		}
		if real := strings.TrimSpace(r.Header.Get("X-Real-Ip")); net.ParseIP(real) != nil {
			return real
		}
	}
	if ip != nil {
		return ip.String()
	}
	return host
}

// addressAllowed tells whether a client may connect. Private, loopback and
// link local addresses always may.
func addressAllowed(address string, allowPublic bool) bool {
	if allowPublic {
		return true
	}
	ip := net.ParseIP(address)
	return ip != nil && (ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast())
}

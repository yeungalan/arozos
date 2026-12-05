package s3server

import (
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"imuslab.com/arozos/mod/filesystem"
	"imuslab.com/arozos/mod/filesystem/arozfs"
)

/*
	meta.go

	What S3 keeps about an object besides its bytes: the content headers and
	x-amz-meta-* values the client sent, the storage class, the MD5 ETag, the
	checksum, the size and checksum of each part of a multipart upload (read
	by GET ?partNumber and GetObjectAttributes) and the sealed key of an
	object encrypted with a customer key.

	It lives in a small JSON file next to the object,
	<folder>/.metadata/.s3meta/<name>, and belongs to one version of the
	file: the size and modification time are recorded, so a file changed by
	anything but S3 (the File Manager, Samba, a sync program, ...) no longer
	matches, and its metadata is ignored rather than wrong. Files that were
	never written over S3 have none, and are served with what the file
	system knows. Files without metadata get a stand-in ETag made of their
	path, size and time, ending in -1 as the ETag of a multipart upload does:
	clients know such an ETag is not an MD5 and do not check it, but it still
	changes whenever the file changes.
*/

const (
	emptyMD5   = "d41d8cd98f00b204e9800998ecf8427e"
	metaFolder = metadataFolder + "/.s3meta"
	//Most user metadata (x-amz-meta-*) an object may carry, names included
	maxUserMetadata = 8 * 1024
	//Storage classes: STANDARD and the infrequent access class R2 offers.
	//The file is stored the same way; the class is a label lifecycle rules
	//and clients can read.
	storageClassIA = "STANDARD_IA"
)

// storedHeaders are the content headers kept with an object and sent back
// with it.
var storedHeaders = []string{"Content-Type", "Cache-Control", "Content-Disposition", "Content-Encoding", "Content-Language", "Expires"}

// objectMeta is what is known of one version of a file.
type objectMeta struct {
	Size     int64             `json:"size"`  //Size on the drive
	ModTime  int64             `json:"mtime"` //Modification time, Unix nanoseconds
	ETag     string            `json:"etag,omitempty"`
	Headers  map[string]string `json:"headers,omitempty"`
	Class    string            `json:"class,omitempty"`
	Checksum *checksumValue    `json:"checksum,omitempty"`
	Parts    []partMeta        `json:"parts,omitempty"` //Only for multipart uploads
	SSE      *sseMeta          `json:"sse,omitempty"`
}

// partMeta is one part of an object uploaded in parts.
type partMeta struct {
	Number   int    `json:"n"`
	Size     int64  `json:"size"` //Of the data, before any encryption
	ETag     string `json:"etag,omitempty"`
	Checksum string `json:"checksum,omitempty"` //In the algorithm of the object
}

// class is the storage class of the object.
func (m *objectMeta) class() string {
	if m == nil || m.Class == "" {
		return storageClass
	}
	return m.Class
}

// contentSize is the size a client sees: that of the data before it was
// encrypted, or the size of the file.
func (m *objectMeta) contentSize(info os.FileInfo) int64 {
	if m != nil && m.SSE != nil {
		return m.SSE.Size
	}
	return info.Size()
}

// header returns a stored header, "" if there is none.
func (m *objectMeta) header(name string) string {
	if m == nil {
		return ""
	}
	return m.Headers[name]
}

/*
	The store
*/

type metaEntry struct {
	size    int64
	modTime int64
	meta    *objectMeta //nil: the file has no metadata
}

// metaStore remembers metadata read or written lately, so that listings
// and repeated requests do not read the same small files again.
type metaStore struct {
	mu      sync.Mutex
	max     int
	entries map[string]metaEntry
	order   []string //Oldest first, to drop the oldest when full
}

func newMetaStore(max int) *metaStore {
	return &metaStore{max: max, entries: map[string]metaEntry{}}
}

func (m *metaStore) get(id string) (metaEntry, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	entry, ok := m.entries[id]
	return entry, ok
}

func (m *metaStore) put(id string, entry metaEntry) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.entries[id]; !ok {
		if len(m.order) >= m.max {
			drop := m.order[0]
			m.order = m.order[1:]
			delete(m.entries, drop)
		}
		m.order = append(m.order, id)
	}
	m.entries[id] = entry
}

func (m *metaStore) drop(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.entries, id)
}

// metaRel is where the metadata of a file is kept, relative to the drive.
func metaRel(subpath string) string {
	dir, name := path.Split(subpath)
	return dir + metaFolder + "/" + name
}

// metaPath is the real path of the metadata file of subpath.
func metaPath(fsh *filesystem.FileSystemHandler, username, subpath string) (string, error) {
	return fsh.FileSystemAbstraction.VirtualPathToRealPath(fsh.UUID+":/"+metaRel(subpath), username)
}

// loadMeta returns the metadata of a file as it is now, nil if it has
// none. mayExist false says a listing found no metadata file for it.
func (s *Server) loadMeta(fsh *filesystem.FileSystemHandler, username, subpath string, info os.FileInfo, mayExist bool) *objectMeta {
	if info == nil || info.IsDir() {
		return nil
	}
	rpath, err := metaPath(fsh, username, subpath)
	if err != nil {
		return nil
	}
	id := fsh.UUID + "\x00" + rpath
	size, modTime := info.Size(), info.ModTime().UnixNano()
	if entry, ok := s.meta.get(id); ok && entry.size == size && entry.modTime == modTime {
		return entry.meta
	}
	var meta *objectMeta
	if mayExist {
		if data, err := fsh.FileSystemAbstraction.ReadFile(rpath); err == nil {
			var m objectMeta
			if json.Unmarshal(data, &m) == nil && m.Size == size && m.ModTime == modTime {
				meta = &m
			}
		}
	}
	s.meta.put(id, metaEntry{size: size, modTime: modTime, meta: meta})
	return meta
}

// saveMeta records metadata for the file at rpath as it is now.
func (s *Server) saveMeta(fsh *filesystem.FileSystemHandler, username, subpath, rpath string, meta *objectMeta) error {
	fsa := fsh.FileSystemAbstraction
	info, err := fsa.Stat(rpath)
	if err != nil {
		return err
	}
	meta.Size, meta.ModTime = info.Size(), info.ModTime().UnixNano()
	mrpath, err := metaPath(fsh, username, subpath)
	if err != nil {
		return err
	}
	folder, err := fsa.VirtualPathToRealPath(fsh.UUID+":/"+path.Dir(metaRel(subpath)), username)
	if err != nil {
		return err
	}
	data, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	unlock := s.folderLock(fsh, subpath)
	defer unlock()
	if err := fsa.MkdirAll(folder, 0775); err != nil {
		return err
	}
	if err := fsa.WriteFile(mrpath, data, 0664); err != nil {
		return err
	}
	s.meta.put(fsh.UUID+"\x00"+mrpath, metaEntry{size: meta.Size, modTime: meta.ModTime, meta: meta})
	return nil
}

// dropMeta forgets the metadata of a file that was removed.
func (s *Server) dropMeta(fsh *filesystem.FileSystemHandler, username, subpath string) {
	mrpath, err := metaPath(fsh, username, subpath)
	if err != nil {
		return
	}
	s.meta.drop(fsh.UUID + "\x00" + mrpath)
	fsa := fsh.FileSystemAbstraction
	if !fsa.FileExists(mrpath) {
		return
	}
	fsa.Remove(mrpath)
	//Leave no empty metadata folders behind, on local drives only: there
	//removing a folder that is not empty fails instead of taking its files
	if arozfs.IsNetworkDrive(fsh.Filesystem) || fsh.RequireBuffer {
		return
	}
	unlock := s.folderLock(fsh, subpath)
	defer unlock()
	folder := path.Dir(metaRel(subpath))
	for _, rel := range []string{folder, path.Dir(folder)} {
		rpath, err := fsa.VirtualPathToRealPath(fsh.UUID+":/"+rel, username)
		if err != nil {
			return
		}
		if entries, err := fsa.ReadDir(rpath); err != nil || len(entries) > 0 {
			return
		}
		fsa.Remove(rpath)
	}
}

// metaNames lists the files of a folder that have a metadata file, so a
// listing reads only those.
func (s *Server) metaNames(fsh *filesystem.FileSystemHandler, username, folderRel string) map[string]bool {
	rpath, err := fsh.FileSystemAbstraction.VirtualPathToRealPath(fsh.UUID+":/"+strings.TrimPrefix(strings.TrimSuffix(folderRel, "/")+"/"+metaFolder, "/"), username)
	if err != nil {
		return nil
	}
	entries, err := fsh.FileSystemAbstraction.ReadDir(rpath)
	if err != nil {
		return nil
	}
	names := make(map[string]bool, len(entries))
	for _, entry := range entries {
		names[entry.Name()] = true
	}
	return names
}

// etagOf is the ETag of a file: the MD5 recorded when S3 wrote it, or a
// stand-in.
func etagOf(fsh *filesystem.FileSystemHandler, username, subpath string, info os.FileInfo, meta *objectMeta) string {
	if meta != nil && meta.ETag != "" {
		return meta.ETag
	}
	if info.Size() == 0 {
		return emptyMD5
	}
	id := fsh.UUID + "\x00" + username + "\x00" + subpath
	sum := md5.Sum([]byte(id + "\x00" + strconv.FormatInt(info.Size(), 10) + "\x00" + strconv.FormatInt(info.ModTime().UnixNano(), 10)))
	return hex.EncodeToString(sum[:]) + "-1"
}

/*
	Metadata of requests
*/

// metadataFromRequest reads the content headers and x-amz-meta-* values of
// an upload.
func metadataFromRequest(h http.Header) (map[string]string, *apiError) {
	stored := map[string]string{}
	for _, name := range storedHeaders {
		value := strings.TrimSpace(h.Get(name))
		if name == "Content-Encoding" {
			value = withoutAWSChunked(value)
		}
		if name == "Content-Type" && genericContentType(value) {
			//What SDKs send when the caller named no type: the type of
			//the file name says more
			continue
		}
		if value != "" {
			stored[name] = value
		}
	}
	userSize := 0
	for name, values := range h {
		lower := strings.ToLower(name)
		if !strings.HasPrefix(lower, "x-amz-meta-") || len(lower) == len("x-amz-meta-") {
			continue
		}
		value := strings.Join(values, ",")
		userSize += len(lower) - len("x-amz-meta-") + len(value)
		stored[lower] = value
	}
	if userSize > maxUserMetadata {
		return nil, errMetadataTooLarge
	}
	if len(stored) == 0 {
		return nil, nil
	}
	return stored, nil
}

// genericContentType tells whether a type says nothing about the content.
func genericContentType(value string) bool {
	mediaType, _, _ := strings.Cut(strings.ToLower(value), ";")
	mediaType = strings.TrimSpace(mediaType)
	return mediaType == "application/octet-stream" || mediaType == "binary/octet-stream"
}

// withoutAWSChunked drops the aws-chunked coding, which only describes how
// the body travelled.
func withoutAWSChunked(encoding string) string {
	codings := []string{}
	for _, coding := range strings.Split(encoding, ",") {
		coding = strings.TrimSpace(coding)
		if coding != "" && !strings.EqualFold(coding, "aws-chunked") {
			codings = append(codings, coding)
		}
	}
	return strings.Join(codings, ",")
}

// storageClassFrom reads x-amz-storage-class: "" for STANDARD.
func storageClassFrom(h http.Header) (string, *apiError) {
	switch class := strings.ToUpper(strings.TrimSpace(h.Get("X-Amz-Storage-Class"))); class {
	case "", storageClass:
		return "", nil
	case storageClassIA:
		return storageClassIA, nil
	default:
		return "", errInvalidStorageClass
	}
}

// writeMetaHeaders sends the stored headers of an object.
func writeMetaHeaders(h http.Header, meta *objectMeta) {
	if meta == nil {
		return
	}
	for name, value := range meta.Headers {
		if strings.HasPrefix(name, "x-amz-meta-") {
			//Lower case on the wire, as S3 sends them
			h[name] = []string{value}
			continue
		}
		h.Set(name, value)
	}
	if meta.class() != storageClass {
		h.Set("X-Amz-Storage-Class", meta.class())
	}
}

/*
	Conditional writes
*/

// conditions are the If-* headers of a write: the object is only written
// if they hold when it is published.
type conditions struct {
	ifMatch           string
	ifNoneMatch       string
	ifModifiedSince   time.Time
	ifUnmodifiedSince time.Time
}

// writeConditions reads the If-* headers, nil when there are none.
func writeConditions(h http.Header) (*conditions, *apiError) {
	c := &conditions{ifMatch: strings.TrimSpace(h.Get("If-Match")), ifNoneMatch: strings.TrimSpace(h.Get("If-None-Match"))}
	for header, target := range map[string]*time.Time{"If-Modified-Since": &c.ifModifiedSince, "If-Unmodified-Since": &c.ifUnmodifiedSince} {
		if text := h.Get(header); text != "" {
			t, err := http.ParseTime(text)
			if err != nil {
				return nil, errInvalidArgument.with(header + " is not a valid HTTP date.")
			}
			*target = t
		}
	}
	if c.ifMatch == "" && c.ifNoneMatch == "" && c.ifModifiedSince.IsZero() && c.ifUnmodifiedSince.IsZero() {
		return nil, nil
	}
	return c, nil
}

// etagMatches tells whether an If-Match or If-None-Match list names etag.
func etagMatches(list, etag string) bool {
	for _, item := range strings.Split(list, ",") {
		item = strings.TrimPrefix(strings.TrimSpace(item), "W/")
		item = strings.Trim(item, `"`)
		if item == "*" || item == etag {
			return true
		}
	}
	return false
}

// check tells whether the conditions hold for the object as it is. exists
// is false when there is no object yet. An If-Match on a missing object
// answers NoSuchKey, as S3 does.
func (c *conditions) check(exists bool, etag string, modTime time.Time) *apiError {
	if c == nil {
		return nil
	}
	modTime = modTime.Truncate(time.Second)
	if c.ifMatch != "" {
		if !exists {
			return errNoSuchKey
		}
		if !etagMatches(c.ifMatch, etag) {
			return errPreconditionFailed
		}
	} else if !c.ifUnmodifiedSince.IsZero() && exists && modTime.After(c.ifUnmodifiedSince) {
		return errPreconditionFailed
	}
	if c.ifNoneMatch != "" {
		if exists && etagMatches(c.ifNoneMatch, etag) {
			return errPreconditionFailed
		}
	} else if !c.ifModifiedSince.IsZero() && exists && !modTime.After(c.ifModifiedSince) {
		return errPreconditionFailed
	}
	return nil
}

// checkConditions evaluates conditions against the object as it is now.
func (q *request) checkConditions(c *conditions, obj *object) *apiError {
	if c == nil {
		return nil
	}
	info, err := obj.fsh.FileSystemAbstraction.Stat(obj.rpath)
	if err != nil || info.IsDir() {
		return c.check(false, "", time.Time{})
	}
	meta := q.s.loadMeta(obj.fsh, q.username, obj.subpath, info, true)
	return c.check(true, etagOf(obj.fsh, q.username, obj.subpath, info, meta), info.ModTime())
}

/*
	Locks
*/

// keyLocks serialises the last step of writes to one file: checking the
// conditions, publishing the file and recording its metadata.
type keyLocks struct {
	mu    sync.Mutex
	locks map[string]*keyLock
}

type keyLock struct {
	mu   sync.Mutex
	refs int
}

func newKeyLocks() *keyLocks {
	return &keyLocks{locks: map[string]*keyLock{}}
}

// folderLock serialises making and removing the .metadata folder next to
// the file at subpath, which the files of a folder share: one upload must
// not remove it as empty while another is about to write into it. It is
// taken after the lock of a key, never before.
func (s *Server) folderLock(fsh *filesystem.FileSystemHandler, subpath string) func() {
	folder := path.Dir(subpath)
	if folder == "." {
		folder = ""
	}
	return s.locks.lock(fsh.UUID + "\x01" + folder)
}

// lock locks id and returns the function that unlocks it.
func (k *keyLocks) lock(id string) func() {
	k.mu.Lock()
	l, ok := k.locks[id]
	if !ok {
		l = &keyLock{}
		k.locks[id] = l
	}
	l.refs++
	k.mu.Unlock()
	l.mu.Lock()
	return func() {
		l.mu.Unlock()
		k.mu.Lock()
		l.refs--
		if l.refs == 0 {
			delete(k.locks, id)
		}
		k.mu.Unlock()
	}
}

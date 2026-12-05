package s3server

import (
	"encoding/json"
	"encoding/xml"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"imuslab.com/arozos/mod/info/logger"
)

/*
	bucketconf.go

	Settings S3 clients keep on a bucket: CORS rules and lifecycle rules,
	and when a user made a bucket. They are kept by the server, in
	buckets.json in its state folder, not on the drive. A bucket on a shared
	drive has one set of settings for all its users; the user drive, the tmp
	drive and the buckets a user made have settings per user, as their
	contents are.

	CORS rules decide which web pages may read the responses. Requests are
	still signed, so the rules are about what a browser lets a page see, not
	about who may do what. A bucket without rules allows every origin. A
	preflight request carries no signature and so names no user: it, and
	the responses, follow the rules of every bucket of that name.

	Lifecycle rules run once a day with the permissions of the user who set
	them. Objects matching a rule's prefix and sizes expire after its days or
	on its date, and are deleted as by DeleteObject (into the trash bin when
	that is on), or are labelled STANDARD_IA by a transition; multipart
	uploads are aborted after their days. The modification time of a file
	counts as its creation time.
*/

const (
	maxCORSRules      = 100
	maxLifecycleRules = 1000
	lifecycleInterval = 24 * time.Hour
)

// bucketConfig is what is kept about one bucket.
type bucketConfig struct {
	Bucket    string          `json:"bucket"` //Its name: the drive id, or the name of a user bucket
	Username  string          `json:"user"`   //Who last changed it; lifecycle rules run as them
	Drive     string          `json:"drive"`
	Prefix    string          `json:"prefix,omitempty"`
	Created   int64           `json:"created,omitempty"` //Unix time a user bucket was made
	CORS      []corsRule      `json:"cors,omitempty"`
	Lifecycle []lifecycleRule `json:"lifecycle,omitempty"`
	LastSweep int64           `json:"lastSweep,omitempty"`
}

func (c *bucketConfig) empty() bool {
	return c.Created == 0 && len(c.CORS) == 0 && len(c.Lifecycle) == 0
}

// bucketStore keeps the settings of every bucket in one file.
type bucketStore struct {
	mu      sync.Mutex
	file    string
	configs map[string]*bucketConfig
}

func newBucketStore(dir string) (*bucketStore, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	store := &bucketStore{file: filepath.Join(dir, "buckets.json"), configs: map[string]*bucketConfig{}}
	if data, err := os.ReadFile(store.file); err == nil {
		if err := json.Unmarshal(data, &store.configs); err != nil {
			logger.PrintAndLog(logTitle, "The bucket settings could not be read and start empty", err)
			store.configs = map[string]*bucketConfig{}
		}
	}
	return store, nil
}

// bucketID names the settings of a bucket for a user.
func (q *request) bucketID(b *bucketRef) string {
	if b.userBucket() || b.fsh.Hierarchy == "user" {
		return q.username + "@" + b.fsh.UUID + ":/" + b.prefix
	}
	return b.fsh.UUID + ":/"
}

// bucketName is the name settings are found by: the drive id, or the name
// of a user bucket.
func bucketName(b *bucketRef) string {
	if b.userBucket() {
		return b.name
	}
	return b.fsh.UUID
}

func (s *bucketStore) get(id string) bucketConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c, ok := s.configs[id]; ok {
		return *c
	}
	return bucketConfig{}
}

// update changes the settings of a bucket and saves them all.
func (s *bucketStore) update(id string, change func(*bucketConfig)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.configs[id]
	if !ok {
		c = &bucketConfig{}
	}
	change(c)
	if c.empty() {
		delete(s.configs, id)
	} else {
		s.configs[id] = c
	}
	return s.save()
}

func (s *bucketStore) remove(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.configs[id]; ok {
		delete(s.configs, id)
		s.save()
	}
}

// created is when a user bucket was made, zero if unknown.
func (s *bucketStore) created(id string) time.Time {
	if c := s.get(id); c.Created > 0 {
		return time.Unix(c.Created, 0)
	}
	return time.Time{}
}

// corsFor returns the CORS rules of every bucket of a name, and whether
// any has rules.
func (s *bucketStore) corsFor(name string) ([]corsRule, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rules := []corsRule{}
	for _, c := range s.configs {
		if len(c.CORS) > 0 && strings.EqualFold(c.Bucket, name) {
			rules = append(rules, c.CORS...)
		}
	}
	return rules, len(rules) > 0
}

// withLifecycle lists the buckets that have lifecycle rules, by id.
func (s *bucketStore) withLifecycle() map[string]bucketConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := map[string]bucketConfig{}
	for id, c := range s.configs {
		if len(c.Lifecycle) > 0 {
			result[id] = *c
		}
	}
	return result
}

// save writes the file; the lock is held.
func (s *bucketStore) save() error {
	data, err := json.MarshalIndent(s.configs, "", "\t")
	if err != nil {
		return err
	}
	tmp := s.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		logger.PrintAndLog(logTitle, "The bucket settings could not be saved", err)
		return err
	}
	if err := os.Rename(tmp, s.file); err != nil {
		logger.PrintAndLog(logTitle, "The bucket settings could not be saved", err)
		return err
	}
	return nil
}

// changeBucket checks the user may change the settings of a bucket and
// applies change.
func (q *request) changeBucket(b *bucketRef, change func(*bucketConfig)) *apiError {
	if apiErr := q.writable(b.fsh, b.rootVpath()); apiErr != nil {
		return apiErr
	}
	err := q.s.buckets.update(q.bucketID(b), func(c *bucketConfig) {
		c.Bucket, c.Username, c.Drive, c.Prefix = bucketName(b), q.username, b.fsh.UUID, b.prefix
		change(c)
	})
	return toAPIError(err)
}

/*
	CORS
*/

type corsConfiguration struct {
	XMLName xml.Name   `xml:"CORSConfiguration"`
	Xmlns   string     `xml:"xmlns,attr,omitempty"`
	Rules   []corsRule `xml:"CORSRule"`
}

type corsRule struct {
	ID             string   `xml:"ID,omitempty"`
	AllowedHeaders []string `xml:"AllowedHeader,omitempty"`
	AllowedMethods []string `xml:"AllowedMethod"`
	AllowedOrigins []string `xml:"AllowedOrigin"`
	ExposeHeaders  []string `xml:"ExposeHeader,omitempty"`
	MaxAgeSeconds  *int     `xml:"MaxAgeSeconds,omitempty"`
}

var corsMethods = map[string]bool{"GET": true, "PUT": true, "POST": true, "DELETE": true, "HEAD": true}

// validateCORS checks rules as S3 does.
func validateCORS(rules []corsRule) *apiError {
	if len(rules) == 0 || len(rules) > maxCORSRules {
		return errMalformedXML.with("A CORS configuration holds 1 to 100 rules.")
	}
	for _, rule := range rules {
		if len(rule.AllowedMethods) == 0 || len(rule.AllowedOrigins) == 0 {
			return errMalformedXML.with("Every CORS rule needs an AllowedMethod and an AllowedOrigin.")
		}
		for _, method := range rule.AllowedMethods {
			if !corsMethods[method] {
				return errInvalidRequest.with("Found unsupported HTTP method in CORS config. Unsupported method is " + method)
			}
		}
		for _, origin := range rule.AllowedOrigins {
			if strings.Count(origin, "*") > 1 {
				return errInvalidRequest.with("AllowedOrigin \"" + origin + "\" can not have more than one wildcard.")
			}
		}
		for _, header := range rule.AllowedHeaders {
			if strings.Count(header, "*") > 1 {
				return errInvalidRequest.with("AllowedHeader \"" + header + "\" can not have more than one wildcard.")
			}
		}
		if len(rule.ID) > 255 {
			return errInvalidArgument.with("The ID of a CORS rule is at most 255 characters.")
		}
	}
	return nil
}

// wildcardMatch matches value against a pattern with at most one *.
func wildcardMatch(pattern, value string, foldCase bool) bool {
	if foldCase {
		pattern, value = strings.ToLower(pattern), strings.ToLower(value)
	}
	before, after, wild := strings.Cut(pattern, "*")
	if !wild {
		return pattern == value
	}
	return len(value) >= len(before)+len(after) && strings.HasPrefix(value, before) && strings.HasSuffix(value, after)
}

// matchCORS finds the first rule allowing an origin, a method and the
// request headers a preflight names.
func matchCORS(rules []corsRule, origin, method string, headers []string) (*corsRule, string) {
	for i := range rules {
		rule := &rules[i]
		allowed := ""
		for _, pattern := range rule.AllowedOrigins {
			if wildcardMatch(pattern, origin, false) {
				allowed = origin
				if pattern == "*" {
					allowed = "*"
				}
				break
			}
		}
		if allowed == "" {
			continue
		}
		methodOK := false
		for _, m := range rule.AllowedMethods {
			methodOK = methodOK || m == method
		}
		if !methodOK {
			continue
		}
		headersOK := true
		for _, header := range headers {
			found := false
			for _, pattern := range rule.AllowedHeaders {
				found = found || wildcardMatch(pattern, header, true)
			}
			headersOK = headersOK && found
		}
		if headersOK {
			return rule, allowed
		}
	}
	return nil, ""
}

// defaultExposeHeaders are shown to pages when a bucket has no rules.
const defaultExposeHeaders = "ETag, Content-Length, Content-Range, Content-Type, Content-Disposition, Content-Encoding, Content-Language, Cache-Control, Expires, Last-Modified, Accept-Ranges, x-amz-request-id, x-amz-id-2, x-amz-version-id, x-amz-storage-class, x-amz-mp-parts-count, x-amz-checksum-type, x-amz-checksum-crc32, x-amz-checksum-crc32c, x-amz-checksum-crc64nvme, x-amz-checksum-sha1, x-amz-checksum-sha256, x-amz-server-side-encryption-customer-algorithm, x-amz-server-side-encryption-customer-key-md5"

// applyCORS sets the CORS headers of a response to a page from another
// origin. It tells whether the bucket has rules.
func (s *Server) applyCORS(w http.ResponseWriter, r *http.Request, bucket string) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return false
	}
	header := w.Header()
	header.Add("Vary", "Origin")
	rules, configured := s.buckets.corsFor(bucket)
	if !configured {
		header.Set("Access-Control-Allow-Origin", origin)
		header.Set("Access-Control-Expose-Headers", defaultExposeHeaders)
		return false
	}
	rule, allowed := matchCORS(rules, origin, r.Method, nil)
	if rule == nil {
		return true
	}
	header.Set("Access-Control-Allow-Origin", allowed)
	header.Set("Access-Control-Allow-Methods", strings.Join(rule.AllowedMethods, ", "))
	if allowed != "*" {
		header.Set("Access-Control-Allow-Credentials", "true")
	}
	if len(rule.ExposeHeaders) > 0 {
		header.Set("Access-Control-Expose-Headers", strings.Join(rule.ExposeHeaders, ", "))
	}
	return true
}

// preflight answers an OPTIONS request.
func (s *Server) preflight(w http.ResponseWriter, r *http.Request, bucket string) {
	header := w.Header()
	origin := r.Header.Get("Origin")
	if origin == "" {
		w.WriteHeader(http.StatusOK)
		return
	}
	method := r.Header.Get("Access-Control-Request-Method")
	requested := []string{}
	for _, name := range strings.Split(r.Header.Get("Access-Control-Request-Headers"), ",") {
		if name = strings.TrimSpace(name); name != "" {
			requested = append(requested, name)
		}
	}
	header.Add("Vary", "Origin, Access-Control-Request-Headers, Access-Control-Request-Method")
	rules, configured := s.buckets.corsFor(bucket)
	if !configured {
		header.Set("Access-Control-Allow-Origin", origin)
		header.Set("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE, HEAD")
		if len(requested) > 0 {
			header.Set("Access-Control-Allow-Headers", strings.Join(requested, ", "))
		}
		header.Set("Access-Control-Expose-Headers", defaultExposeHeaders)
		header.Set("Access-Control-Max-Age", "3600")
		w.WriteHeader(http.StatusOK)
		return
	}
	rule, allowed := matchCORS(rules, origin, method, requested)
	if rule == nil {
		data, _ := xml.Marshal(errorResponse{Code: "AccessForbidden", Message: "CORSResponse: This CORS request is not allowed. This is usually because the evalution of Origin, request method / Access-Control-Request-Method or Access-Control-Request-Headers are not whitelisted by the resource's CORS spec."})
		header.Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusForbidden)
		w.Write([]byte(xml.Header))
		w.Write(data)
		return
	}
	header.Set("Access-Control-Allow-Origin", allowed)
	header.Set("Access-Control-Allow-Methods", strings.Join(rule.AllowedMethods, ", "))
	if allowed != "*" {
		header.Set("Access-Control-Allow-Credentials", "true")
	}
	if len(requested) > 0 {
		header.Set("Access-Control-Allow-Headers", strings.Join(requested, ", "))
	}
	if len(rule.ExposeHeaders) > 0 {
		header.Set("Access-Control-Expose-Headers", strings.Join(rule.ExposeHeaders, ", "))
	}
	if rule.MaxAgeSeconds != nil {
		header.Set("Access-Control-Max-Age", strconv.Itoa(*rule.MaxAgeSeconds))
	}
	w.WriteHeader(http.StatusOK)
}

// putBucketCors answers PUT /bucket?cors.
func (q *request) putBucketCors(b *bucketRef) {
	body, apiErr := readAll(q.r, q.auth, maxXMLBody)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	var config corsConfiguration
	if err := xml.Unmarshal(body, &config); err != nil {
		q.fail(errMalformedXML)
		return
	}
	if apiErr := validateCORS(config.Rules); apiErr != nil {
		q.fail(apiErr)
		return
	}
	if apiErr := q.changeBucket(b, func(c *bucketConfig) { c.CORS = config.Rules }); apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.w.WriteHeader(http.StatusOK)
}

// getBucketCors answers GET /bucket?cors.
func (q *request) getBucketCors(b *bucketRef) {
	config := q.s.buckets.get(q.bucketID(b))
	if len(config.CORS) == 0 {
		q.fail(errNoSuchCORS)
		return
	}
	q.writeXML(http.StatusOK, corsConfiguration{Xmlns: s3Namespace, Rules: config.CORS})
}

// deleteBucketCors answers DELETE /bucket?cors.
func (q *request) deleteBucketCors(b *bucketRef) {
	if apiErr := q.changeBucket(b, func(c *bucketConfig) { c.CORS = nil }); apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.w.WriteHeader(http.StatusNoContent)
}

/*
	Lifecycle
*/

type lifecycleConfiguration struct {
	XMLName xml.Name        `xml:"LifecycleConfiguration"`
	Xmlns   string          `xml:"xmlns,attr,omitempty"`
	Rules   []lifecycleRule `xml:"Rule"`
}

type lifecycleRule struct {
	ID              string                `xml:"ID,omitempty"`
	Prefix          *string               `xml:"Prefix,omitempty"` //The form before Filter
	Filter          *lifecycleFilter      `xml:"Filter,omitempty"`
	Status          string                `xml:"Status"`
	Transitions     []lifecycleTransition `xml:"Transition,omitempty"`
	Expiration      *lifecycleExpiration  `xml:"Expiration,omitempty"`
	AbortIncomplete *abortIncomplete      `xml:"AbortIncompleteMultipartUpload,omitempty"`
}

type xmlTag struct {
	Key   string `xml:"Key"`
	Value string `xml:"Value"`
}

type lifecycleFilter struct {
	Prefix                *string       `xml:"Prefix,omitempty"`
	ObjectSizeGreaterThan *int64        `xml:"ObjectSizeGreaterThan,omitempty"`
	ObjectSizeLessThan    *int64        `xml:"ObjectSizeLessThan,omitempty"`
	Tag                   *xmlTag       `xml:"Tag,omitempty"`
	And                   *lifecycleAnd `xml:"And,omitempty"`
}

type lifecycleAnd struct {
	Prefix                *string  `xml:"Prefix,omitempty"`
	ObjectSizeGreaterThan *int64   `xml:"ObjectSizeGreaterThan,omitempty"`
	ObjectSizeLessThan    *int64   `xml:"ObjectSizeLessThan,omitempty"`
	Tags                  []xmlTag `xml:"Tag,omitempty"`
}

type lifecycleExpiration struct {
	Days                      int    `xml:"Days,omitempty"`
	Date                      string `xml:"Date,omitempty"`
	ExpiredObjectDeleteMarker *bool  `xml:"ExpiredObjectDeleteMarker,omitempty"`
}

type lifecycleTransition struct {
	Days         int    `xml:"Days,omitempty"`
	Date         string `xml:"Date,omitempty"`
	StorageClass string `xml:"StorageClass"`
}

type abortIncomplete struct {
	DaysAfterInitiation int `xml:"DaysAfterInitiation"`
}

// match is what a rule selects: a prefix and object sizes.
type lifecycleMatch struct {
	prefix  string
	larger  int64 //-1 for no limit
	smaller int64 //-1 for no limit
}

func (r *lifecycleRule) match() lifecycleMatch {
	m := lifecycleMatch{larger: -1, smaller: -1}
	pick := func(prefix *string, gt, lt *int64) {
		if prefix != nil {
			m.prefix = *prefix
		}
		if gt != nil {
			m.larger = *gt
		}
		if lt != nil {
			m.smaller = *lt
		}
	}
	if r.Prefix != nil {
		m.prefix = *r.Prefix
	}
	if f := r.Filter; f != nil {
		pick(f.Prefix, f.ObjectSizeGreaterThan, f.ObjectSizeLessThan)
		if f.And != nil {
			pick(f.And.Prefix, f.And.ObjectSizeGreaterThan, f.And.ObjectSizeLessThan)
		}
	}
	return m
}

// selects tells whether an object falls under a rule.
func (m lifecycleMatch) selects(key string, size int64) bool {
	return strings.HasPrefix(key, m.prefix) &&
		(m.larger < 0 || size > m.larger) &&
		(m.smaller < 0 || size < m.smaller)
}

// parseLifecycleDate reads a date of a rule, which must be midnight UTC.
func parseLifecycleDate(text string) (time.Time, *apiError) {
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(text))
	if err != nil {
		return time.Time{}, errInvalidArgument.with("'Date' must be in ISO 8601 format.")
	}
	if t.UTC() != t.UTC().Truncate(24*time.Hour) {
		return time.Time{}, errInvalidArgument.with("'Date' must be at midnight GMT.")
	}
	return t, nil
}

// due tells whether an action of Days or Date applies to an object last
// changed at modTime.
func due(days int, date string, modTime, now time.Time) bool {
	if days > 0 {
		return !modTime.Add(time.Duration(days) * 24 * time.Hour).After(now)
	}
	if date != "" {
		t, apiErr := parseLifecycleDate(date)
		return apiErr == nil && !now.Before(t)
	}
	return false
}

// validateLifecycle checks rules as S3 does.
func validateLifecycle(rules []lifecycleRule) *apiError {
	if len(rules) == 0 || len(rules) > maxLifecycleRules {
		return errMalformedXML.with("A lifecycle configuration holds 1 to 1000 rules.")
	}
	ids := map[string]bool{}
	checkDate := func(days int, date string) *apiError {
		if days < 0 || (days > 0 && date != "") || (days == 0 && date == "") {
			return errMalformedXML.with("An action needs either Days of 1 or more, or a Date.")
		}
		if date != "" {
			if _, apiErr := parseLifecycleDate(date); apiErr != nil {
				return apiErr
			}
		}
		return nil
	}
	for _, rule := range rules {
		if rule.Status != "Enabled" && rule.Status != "Disabled" {
			return errMalformedXML.with("The Status of a rule is Enabled or Disabled.")
		}
		if len(rule.ID) > 255 {
			return errInvalidArgument.with("ID length should not exceed allowed limit of 255")
		}
		if rule.ID != "" {
			if ids[rule.ID] {
				return errInvalidArgument.with("Rule ID must be unique. Found same ID for more than one rule")
			}
			ids[rule.ID] = true
		}
		if f := rule.Filter; f != nil && (f.Tag != nil || (f.And != nil && len(f.And.Tags) > 0)) {
			return errInvalidRequest.with("Tag filters are not supported: objects here carry no tags.")
		}
		if rule.Expiration == nil && len(rule.Transitions) == 0 && rule.AbortIncomplete == nil {
			return errInvalidRequest.with("At least one action needs to be specified in a rule.")
		}
		if e := rule.Expiration; e != nil && (e.Days != 0 || e.Date != "" || e.ExpiredObjectDeleteMarker == nil) {
			if apiErr := checkDate(e.Days, e.Date); apiErr != nil {
				return apiErr
			}
		}
		for _, t := range rule.Transitions {
			if t.StorageClass != storageClassIA {
				return errInvalidStorageClass.with("Objects can only move to the STANDARD_IA storage class.")
			}
			if apiErr := checkDate(t.Days, t.Date); apiErr != nil {
				return apiErr
			}
		}
		if a := rule.AbortIncomplete; a != nil && a.DaysAfterInitiation <= 0 {
			return errInvalidArgument.with("DaysAfterInitiation for AbortIncompleteMultipartUpload action must be a positive integer.")
		}
	}
	return nil
}

// putBucketLifecycle answers PUT /bucket?lifecycle.
func (q *request) putBucketLifecycle(b *bucketRef) {
	body, apiErr := readAll(q.r, q.auth, maxXMLBody)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	var config lifecycleConfiguration
	if err := xml.Unmarshal(body, &config); err != nil {
		q.fail(errMalformedXML)
		return
	}
	if apiErr := validateLifecycle(config.Rules); apiErr != nil {
		q.fail(apiErr)
		return
	}
	if apiErr := q.changeBucket(b, func(c *bucketConfig) { c.Lifecycle, c.LastSweep = config.Rules, 0 }); apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.w.WriteHeader(http.StatusOK)
}

// getBucketLifecycle answers GET /bucket?lifecycle.
func (q *request) getBucketLifecycle(b *bucketRef) {
	config := q.s.buckets.get(q.bucketID(b))
	if len(config.Lifecycle) == 0 {
		q.fail(errNoSuchLifecycle)
		return
	}
	q.writeXML(http.StatusOK, lifecycleConfiguration{Xmlns: s3Namespace, Rules: config.Lifecycle})
}

// deleteBucketLifecycle answers DELETE /bucket?lifecycle.
func (q *request) deleteBucketLifecycle(b *bucketRef) {
	if apiErr := q.changeBucket(b, func(c *bucketConfig) { c.Lifecycle = nil }); apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.w.WriteHeader(http.StatusNoContent)
}

// sweepLifecycles applies the lifecycle rules of every bucket whose last
// run is a day old.
func (s *Server) sweepLifecycles() {
	now := s.cfg.Now()
	for id, config := range s.buckets.withLifecycle() {
		if s.closed.Load() {
			return
		}
		if now.Sub(time.Unix(config.LastSweep, 0)) < lifecycleInterval {
			continue
		}
		s.sweepBucket(config, now)
		s.buckets.update(id, func(c *bucketConfig) { c.LastSweep = now.Unix() })
	}
}

// sweepBucket applies the rules of one bucket, as the user who set them.
func (s *Server) sweepBucket(config bucketConfig, now time.Time) {
	access, quota, err := s.cfg.LookupUser(config.Username)
	if err != nil || access == nil {
		return
	}
	q := &request{s: s, username: config.Username, access: access, quota: quota, readOnly: s.cfg.ReadOnly}
	b, apiErr := q.bucket(config.Bucket)
	if apiErr != nil || q.writable(b.fsh, b.rootVpath()) != nil {
		return
	}
	rules := []lifecycleRule{}
	for _, rule := range config.Lifecycle {
		if rule.Status == "Enabled" {
			rules = append(rules, rule)
		}
	}

	//Multipart uploads nobody finished
	for _, upload := range s.uploads.listAll(config.Username) {
		if !strings.EqualFold(upload.Bucket, config.Bucket) {
			continue
		}
		for _, rule := range rules {
			if a := rule.AbortIncomplete; a != nil && strings.HasPrefix(upload.Key, rule.match().prefix) &&
				!upload.Initiated.Add(time.Duration(a.DaysAfterInitiation)*24*time.Hour).After(now) {
				s.uploads.mu.Lock()
				s.uploads.remove(upload.ID)
				s.uploads.mu.Unlock()
				break
			}
		}
	}

	expired, moved := 0, 0
	q.sweepFolder(b, rules, "", now, &expired, &moved)
	if expired+moved > 0 {
		logger.PrintAndLog(logTitle, "Lifecycle rules of bucket "+config.Bucket+" of "+config.Username+": "+strconv.Itoa(expired)+" objects expired, "+strconv.Itoa(moved)+" moved to "+storageClassIA, nil)
	}
	if q.wrote {
		s.recountLater(q.username, q.quota)
	}
}

// sweepFolder applies rules to the objects below a folder of a bucket.
func (q *request) sweepFolder(b *bucketRef, rules []lifecycleRule, folderKey string, now time.Time, expired, moved *int) {
	fsa := b.fsh.FileSystemAbstraction
	rpath, err := q.realPath(b.fsh, b.prefix+folderKey)
	if err != nil {
		return
	}
	entries, err := fsa.ReadDir(rpath)
	if err != nil {
		return
	}
	withMeta := q.s.metaNames(b.fsh, q.username, b.prefix+folderKey)
	for _, entry := range entries {
		if q.s.closed.Load() {
			return
		}
		name := entry.Name()
		if hiddenName(name, folderKey == "") {
			continue
		}
		info, err := entryInfo(fsa, rpath, entry)
		if err != nil {
			continue
		}
		key := folderKey + name
		if info.IsDir() {
			for _, rule := range rules {
				prefix := rule.match().prefix
				if strings.HasPrefix(prefix, key+"/") || strings.HasPrefix(key+"/", prefix) {
					q.sweepFolder(b, rules, key+"/", now, expired, moved)
					break
				}
			}
			continue
		}
		meta := q.s.loadMeta(b.fsh, q.username, b.prefix+key, info, withMeta[name])
		size := meta.contentSize(info)
		expire, transition := false, false
		for _, rule := range rules {
			m := rule.match()
			if !m.selects(key, size) {
				continue
			}
			if e := rule.Expiration; e != nil && due(e.Days, e.Date, info.ModTime(), now) {
				expire = true
			}
			for _, t := range rule.Transitions {
				transition = transition || due(t.Days, t.Date, info.ModTime(), now)
			}
		}
		if !expire && (!transition || meta.class() == storageClassIA) {
			continue
		}
		obj, apiErr := q.resolveIn(b, key, true)
		if apiErr != nil {
			continue
		}
		switch {
		case expire:
			if q.remove(obj) == nil {
				*expired++
			}
		default:
			updated := objectMeta{}
			if meta != nil {
				updated = *meta
			}
			updated.Class = storageClassIA
			unlock := q.s.locks.lock(obj.fsh.UUID + "\x00" + obj.rpath)
			if current, err := fsa.Stat(obj.rpath); err == nil && current.Size() == info.Size() && current.ModTime().Equal(info.ModTime()) {
				if q.s.saveMeta(obj.fsh, q.username, obj.subpath, obj.rpath, &updated) == nil {
					*moved++
				}
			}
			unlock()
		}
	}
}

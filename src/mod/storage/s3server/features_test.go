package s3server

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"hash/crc32"
	"hash/crc64"
	"io"
	"math/big"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

/*
	Unit tests of the parts behind the newer operations: checksums, SSE-C,
	conditional writes, metadata, CORS, lifecycle rules, virtual hosted
	addressing and Signature V4A.
*/

func b64(data []byte) string { return base64.StdEncoding.EncodeToString(data) }

// crcOf is the CRC of data in the big endian bytes S3 sends.
func crcOf(algorithm string, data []byte) []byte {
	h := newChecksum(algorithm)
	h.Write(data)
	return h.Sum(nil)
}

func TestCRCCombine(t *testing.T) {
	sizes := [][]int{{1, 1}, {5, 0}, {0, 7}, {100, 3}, {4096, 70000}, {3, 5, 1 << 16, 9}}
	for _, algorithm := range []string{"crc32", "crc32c", "crc64nvme"} {
		for _, split := range sizes {
			data := []byte{}
			parts := []partMeta{}
			for i, size := range split {
				part := make([]byte, size)
				rand.Read(part)
				data = append(data, part...)
				parts = append(parts, partMeta{Number: i + 1, Size: int64(size), Checksum: b64(crcOf(algorithm, part))})
			}
			got, apiErr := fullObjectChecksum(algorithm, parts)
			if apiErr != nil {
				t.Fatalf("fullObjectChecksum(%s, %v) = %v", algorithm, split, apiErr)
			}
			if want := b64(crcOf(algorithm, data)); got != want {
				t.Errorf("fullObjectChecksum(%s, %v) = %s, want %s", algorithm, split, got, want)
			}
		}
	}
	if _, apiErr := fullObjectChecksum("sha256", []partMeta{{Number: 1, Size: 1, Checksum: "AAAA"}}); apiErr == nil {
		t.Errorf("fullObjectChecksum(sha256) worked, want an error")
	}
	if _, apiErr := fullObjectChecksum("crc32", []partMeta{{Number: 1, Size: 1, Checksum: ""}}); apiErr == nil {
		t.Errorf("fullObjectChecksum with a missing part checksum worked")
	}
	//The tables the payload uses match the polynomials combined here
	if *crc64NVME != *crc64.MakeTable(crcPolynomials["crc64nvme"].poly) || crcPolynomials["crc32"].poly != crc32.IEEE || crcPolynomials["crc32c"].poly != crc32.Castagnoli {
		t.Errorf("crcPolynomials do not match the checksum tables")
	}
}

func TestCompositeChecksum(t *testing.T) {
	one, two := crcOf("crc32c", []byte("first")), crcOf("crc32c", []byte("second"))
	got, apiErr := compositeChecksum("crc32c", []string{b64(one), b64(two)})
	if apiErr != nil {
		t.Fatalf("compositeChecksum() = %v", apiErr)
	}
	if want := b64(crcOf("crc32c", append(one, two...))); got != want {
		t.Errorf("compositeChecksum() = %s, want %s", got, want)
	}
	if _, apiErr := compositeChecksum("sha1", []string{"", "x"}); apiErr == nil {
		t.Errorf("compositeChecksum with a missing part worked")
	}
	value := checksumValue{Algorithm: "crc32c", Type: checksumComposite, Value: got, Parts: 2}
	if value.headerValue() != got+"-2" || !sameChecksum(got+"-2", got) || !sameChecksum(got, got) || sameChecksum("other-2", got) {
		t.Errorf("headerValue/sameChecksum do not handle the part count of %s", value.headerValue())
	}
}

func TestMultipartChecksum(t *testing.T) {
	tests := []struct {
		algorithm, kind string
		wantAlg         string
		wantKind        string
		explicit        bool
		fails           bool
	}{
		{"", "", defaultChecksum, checksumFullObject, false, false},
		{"", "COMPOSITE", "", "", false, true},
		{"CRC32", "", "crc32", checksumComposite, true, false},
		{"crc32c", "FULL_OBJECT", "crc32c", checksumFullObject, true, false},
		{"CRC64NVME", "", "crc64nvme", checksumFullObject, true, false},
		{"crc64nvme", "COMPOSITE", "", "", false, true},
		{"sha256", "FULL_OBJECT", "", "", false, true},
		{"sha1", "", "sha1", checksumComposite, true, false},
		{"md5", "", "", "", false, true},
		{"crc32", "PARTIAL", "", "", false, true},
	}
	for _, tt := range tests {
		h := http.Header{}
		if tt.algorithm != "" {
			h.Set("X-Amz-Checksum-Algorithm", tt.algorithm)
		}
		if tt.kind != "" {
			h.Set("X-Amz-Checksum-Type", tt.kind)
		}
		algorithm, kind, explicit, apiErr := multipartChecksum(h)
		if tt.fails {
			if apiErr == nil {
				t.Errorf("multipartChecksum(%q, %q) worked, want an error", tt.algorithm, tt.kind)
			}
			continue
		}
		if apiErr != nil || algorithm != tt.wantAlg || kind != tt.wantKind || explicit != tt.explicit {
			t.Errorf("multipartChecksum(%q, %q) = %s %s %v %v", tt.algorithm, tt.kind, algorithm, kind, explicit, apiErr)
		}
	}
}

func TestMetadataFromRequest(t *testing.T) {
	h := http.Header{}
	h.Set("Content-Type", "application/octet-stream")
	h.Set("Content-Encoding", "aws-chunked, gzip")
	h.Set("Cache-Control", "max-age=60")
	h.Set("X-Amz-Meta-Owner", "Alice")
	stored, apiErr := metadataFromRequest(h)
	if apiErr != nil {
		t.Fatalf("metadataFromRequest() = %v", apiErr)
	}
	want := map[string]string{"Content-Encoding": "gzip", "Cache-Control": "max-age=60", "x-amz-meta-owner": "Alice"}
	if len(stored) != len(want) {
		t.Errorf("metadataFromRequest() = %v, want %v", stored, want)
	}
	for name, value := range want {
		if stored[name] != value {
			t.Errorf("metadataFromRequest()[%s] = %q, want %q", name, stored[name], value)
		}
	}
	if stored, _ := metadataFromRequest(http.Header{"Content-Encoding": {"aws-chunked"}}); stored != nil {
		t.Errorf("an aws-chunked only upload stored %v", stored)
	}
	big := http.Header{}
	big.Set("X-Amz-Meta-Huge", strings.Repeat("x", maxUserMetadata))
	if _, apiErr := metadataFromRequest(big); apiErr != errMetadataTooLarge {
		t.Errorf("metadataFromRequest(8 KiB) = %v, want MetadataTooLarge", apiErr)
	}
	for class, want := range map[string]string{"": "", "standard": "", "STANDARD_IA": storageClassIA, "GLACIER": "error"} {
		got, apiErr := storageClassFrom(http.Header{"X-Amz-Storage-Class": {class}})
		if (apiErr != nil) != (want == "error") || (apiErr == nil && got != want) {
			t.Errorf("storageClassFrom(%q) = %q, %v", class, got, apiErr)
		}
	}
}

func TestWriteConditions(t *testing.T) {
	modTime := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	before, after := modTime.Add(-time.Hour).Format(http.TimeFormat), modTime.Add(time.Hour).Format(http.TimeFormat)
	tests := []struct {
		name    string
		headers map[string]string
		exists  bool
		want    *apiError
	}{
		{"no headers", nil, true, nil},
		{"create only, missing", map[string]string{"If-None-Match": "*"}, false, nil},
		{"create only, present", map[string]string{"If-None-Match": "*"}, true, errPreconditionFailed},
		{"none match other etag", map[string]string{"If-None-Match": `"other"`}, true, nil},
		{"match", map[string]string{"If-Match": `"abc"`}, true, nil},
		{"match weak list", map[string]string{"If-Match": `W/"x", "abc"`}, true, nil},
		{"match other", map[string]string{"If-Match": `"other"`}, true, errPreconditionFailed},
		{"match missing", map[string]string{"If-Match": "*"}, false, errNoSuchKey},
		{"unmodified since later", map[string]string{"If-Unmodified-Since": after}, true, nil},
		{"unmodified since earlier", map[string]string{"If-Unmodified-Since": before}, true, errPreconditionFailed},
		{"modified since earlier", map[string]string{"If-Modified-Since": before}, true, nil},
		{"modified since later", map[string]string{"If-Modified-Since": after}, true, errPreconditionFailed},
		{"if-match wins over unmodified", map[string]string{"If-Match": "abc", "If-Unmodified-Since": before}, true, nil},
	}
	for _, tt := range tests {
		h := http.Header{}
		for name, value := range tt.headers {
			h.Set(name, value)
		}
		c, apiErr := writeConditions(h)
		if apiErr != nil {
			t.Fatalf("%s: writeConditions() = %v", tt.name, apiErr)
		}
		if got := c.check(tt.exists, "abc", modTime); got != tt.want {
			t.Errorf("%s: check() = %v, want %v", tt.name, got, tt.want)
		}
	}
	if _, apiErr := writeConditions(http.Header{"If-Modified-Since": {"yesterday"}}); apiErr == nil {
		t.Errorf("writeConditions(bad date) worked")
	}
}

func TestKeyLocks(t *testing.T) {
	locks := newKeyLocks()
	unlock := locks.lock("a")
	done := make(chan bool)
	go func() {
		locks.lock("a")()
		done <- true
	}()
	locks.lock("b")() //Another key does not wait
	select {
	case <-done:
		t.Fatalf("a second lock of the same key did not wait")
	case <-time.After(50 * time.Millisecond):
	}
	unlock()
	<-done
}

/*
	SSE-C
*/

// encrypt stores plain as one part of an encrypted object.
func encrypt(t *testing.T, plain []byte, key []byte, part uint32) []byte {
	t.Helper()
	enc, err := newSSEEncrypter(bytes.NewReader(plain), key, part)
	if err != nil {
		t.Fatalf("newSSEEncrypter() = %v", err)
	}
	stored, err := io.ReadAll(iotestHalfReader{enc})
	if err != nil {
		t.Fatalf("encrypting: %v", err)
	}
	if int64(len(stored)) != sseStoredSize(int64(len(plain))) {
		t.Fatalf("stored %d bytes of %d, want %d", len(stored), len(plain), sseStoredSize(int64(len(plain))))
	}
	return stored
}

// iotestHalfReader reads in small, uneven pieces.
type iotestHalfReader struct{ r io.Reader }

func (h iotestHalfReader) Read(b []byte) (int, error) {
	if len(b) > 1000 {
		b = b[:1000]
	}
	return h.r.Read(b)
}

type nopSeekCloser struct{ *bytes.Reader }

func (nopSeekCloser) Close() error { return nil }

func TestSSERoundTrip(t *testing.T) {
	key := newDataKey()
	for _, sizes := range [][]int{{0}, {1}, {sseSegment}, {sseSegment + 1}, {3*sseSegment + 17}, {sseSegment, 0, 10, 2*sseSegment + 5}} {
		plain := []byte{}
		stored := []byte{}
		meta := &objectMeta{SSE: &sseMeta{}}
		for i, size := range sizes {
			part := make([]byte, size)
			rand.Read(part)
			plain = append(plain, part...)
			number := uint32(0)
			if len(sizes) > 1 {
				number = uint32(i + 1)
				meta.Parts = append(meta.Parts, partMeta{Number: i + 1, Size: int64(size)})
			}
			stored = append(stored, encrypt(t, part, key, number)...)
		}
		meta.SSE.Size = int64(len(plain))
		if _, total := sseLayout(meta); total != int64(len(stored)) {
			t.Fatalf("sseLayout(%v) = %d bytes, stored %d", sizes, total, len(stored))
		}
		reader, err := newSSEReader(nopSeekCloser{bytes.NewReader(stored)}, key, meta)
		if err != nil {
			t.Fatalf("newSSEReader() = %v", err)
		}
		got, err := io.ReadAll(reader)
		if err != nil || !bytes.Equal(got, plain) {
			t.Fatalf("decrypting %v: %v, same = %v", sizes, err, bytes.Equal(got, plain))
		}
		//Ranges across segments and parts
		for _, r := range [][2]int{{0, 1}, {sseSegment - 3, 9}, {len(plain) / 2, len(plain) / 3}, {len(plain) - 1, 1}} {
			if r[0] < 0 || r[1] <= 0 || r[0]+r[1] > len(plain) {
				continue
			}
			reader.Seek(int64(r[0]), io.SeekStart)
			piece := make([]byte, r[1])
			if _, err := io.ReadFull(reader, piece); err != nil || !bytes.Equal(piece, plain[r[0]:r[0]+r[1]]) {
				t.Errorf("range %v of %v: %v", r, sizes, err)
			}
		}
	}
}

func TestSSETamperAndWrongKey(t *testing.T) {
	key := newDataKey()
	plain := bytes.Repeat([]byte("secret data "), 20000)
	stored := encrypt(t, plain, key, 0)
	meta := &objectMeta{SSE: &sseMeta{Size: int64(len(plain))}}
	read := func(data, key []byte) error {
		reader, _ := newSSEReader(nopSeekCloser{bytes.NewReader(data)}, key, meta)
		_, err := io.ReadAll(reader)
		return err
	}
	tampered := append([]byte{}, stored...)
	tampered[sseSegment+40] ^= 1
	if read(tampered, key) != errSSECorrupt {
		t.Errorf("a changed byte was not detected")
	}
	//Swapping two segments breaks their nonces
	swapped := append([]byte{}, stored...)
	n := sseSegment + sseOverhead
	copy(swapped[:n], stored[n:2*n])
	copy(swapped[n:2*n], stored[:n])
	if read(swapped, key) != errSSECorrupt {
		t.Errorf("swapped segments were not detected")
	}
	if read(stored, newDataKey()) != errSSECorrupt {
		t.Errorf("another data key decrypted the object")
	}
	if read(stored, key) != nil {
		t.Errorf("the stored object does not decrypt")
	}

	//The data key is sealed with the customer key
	customer := &customerKey{key: newDataKey()}
	sealed, err := sealDataKey(customer, key)
	if err != nil {
		t.Fatalf("sealDataKey() = %v", err)
	}
	if opened, apiErr := openDataKey(customer, sealed); apiErr != nil || !bytes.Equal(opened, key) {
		t.Errorf("openDataKey() = %v", apiErr)
	}
	if _, apiErr := openDataKey(&customerKey{key: newDataKey()}, sealed); apiErr != errSSEKeyMismatch {
		t.Errorf("openDataKey(wrong key) = %v, want a key mismatch", apiErr)
	}
	encrypted := &objectMeta{SSE: &sseMeta{Key: sealed}}
	if _, apiErr := objectDataKey(encrypted, nil); apiErr != errSSERequired {
		t.Errorf("objectDataKey(no key) = %v", apiErr)
	}
	if _, apiErr := objectDataKey(&objectMeta{}, customer); apiErr != errSSENotApplicable {
		t.Errorf("objectDataKey(plain object, key) = %v", apiErr)
	}
	if dataKey, apiErr := objectDataKey(nil, nil); dataKey != nil || apiErr != nil {
		t.Errorf("objectDataKey(plain object) = %v, %v", dataKey, apiErr)
	}
}

func TestCustomerKeyHeaders(t *testing.T) {
	key := bytes.Repeat([]byte{7}, 32)
	sum := md5Sum(key)
	tests := []struct {
		algorithm, key, md5 string
		ok                  bool
	}{
		{"AES256", b64(key), sum, true},
		{"AES128", b64(key), sum, false},
		{"AES256", b64(key[:16]), md5Sum(key[:16]), false},
		{"AES256", b64(key), "", false},
		{"AES256", b64(key), md5Sum([]byte("other")), false},
	}
	for _, tt := range tests {
		h := http.Header{}
		h.Set(sseHeader+"Algorithm", tt.algorithm)
		h.Set(sseHeader+"Key", tt.key)
		h.Set(sseHeader+"Key-Md5", tt.md5)
		got, apiErr := customerKeyFrom(h, sseHeader)
		if (apiErr == nil) != tt.ok || (tt.ok && !bytes.Equal(got.key, key)) {
			t.Errorf("customerKeyFrom(%s, %d byte key, %q) = %v", tt.algorithm, len(tt.key), tt.md5, apiErr)
		}
	}
	if got, apiErr := customerKeyFrom(http.Header{}, sseHeader); got != nil || apiErr != nil {
		t.Errorf("customerKeyFrom(no headers) = %v, %v", got, apiErr)
	}
	//Only over HTTPS, or from a proxy on this host that says so
	for _, tt := range []struct {
		remote, proto string
		secure        bool
	}{{"127.0.0.1:5000", "https", true}, {"127.0.0.1:5000", "", false}, {"10.0.0.2:5000", "https", false}, {"[::1]:80", "HTTPS", true}} {
		r, _ := http.NewRequest("GET", "http://host/", nil)
		r.RemoteAddr = tt.remote
		r.Header.Set("X-Forwarded-Proto", tt.proto)
		if got := (&request{r: r}).secure(); got != tt.secure {
			t.Errorf("secure(%s, %q) = %v", tt.remote, tt.proto, got)
		}
	}
}

/*
	Buckets, CORS and lifecycle
*/

func TestValidUserBucketName(t *testing.T) {
	for name, want := range map[string]bool{
		"photos": true, "my-bucket-2": true, "abc": true, "ab": false, "Photos": false, "-photos": false,
		"photos-": false, "my.bucket": false, "my_bucket": false, strings.Repeat("a", 63): true, strings.Repeat("a", 64): false,
	} {
		if got := validUserBucketName(name); got != want {
			t.Errorf("validUserBucketName(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestMatchCORS(t *testing.T) {
	rules := []corsRule{
		{AllowedOrigins: []string{"https://*.example.com"}, AllowedMethods: []string{"GET", "PUT"}, AllowedHeaders: []string{"x-amz-*", "Content-Type"}},
		{AllowedOrigins: []string{"*"}, AllowedMethods: []string{"GET"}},
	}
	tests := []struct {
		origin, method string
		headers        []string
		wantRule       int //-1 for none
		wantOrigin     string
	}{
		{"https://app.example.com", "PUT", []string{"X-Amz-Date", "content-type"}, 0, "https://app.example.com"},
		{"https://app.example.com", "PUT", []string{"authorization"}, -1, ""},
		{"https://app.example.com", "GET", []string{"authorization"}, -1, ""}, //No rule allows the header
		{"https://other.net", "GET", []string{}, 1, "*"},
		{"http://app.example.com", "PUT", nil, -1, ""},
		{"https://other.net", "GET", nil, 1, "*"},
		{"https://other.net", "DELETE", nil, -1, ""},
	}
	for _, tt := range tests {
		rule, origin := matchCORS(rules, tt.origin, tt.method, tt.headers)
		got := -1
		for i := range rules {
			if rule == &rules[i] {
				got = i
			}
		}
		if got != tt.wantRule || origin != tt.wantOrigin {
			t.Errorf("matchCORS(%s %s %v) = rule %d %q, want %d %q", tt.method, tt.origin, tt.headers, got, origin, tt.wantRule, tt.wantOrigin)
		}
	}
	bad := [][]corsRule{
		{},
		{{AllowedOrigins: []string{"*"}}},
		{{AllowedOrigins: []string{"*"}, AllowedMethods: []string{"PATCH"}}},
		{{AllowedOrigins: []string{"https://*.*.com"}, AllowedMethods: []string{"GET"}}},
	}
	for _, rules := range bad {
		if validateCORS(rules) == nil {
			t.Errorf("validateCORS(%v) worked, want an error", rules)
		}
	}
	if apiErr := validateCORS(rules); apiErr != nil {
		t.Errorf("validateCORS(good rules) = %v", apiErr)
	}
}

func TestLifecycleRules(t *testing.T) {
	str := func(s string) *string { return &s }
	size := func(n int64) *int64 { return &n }
	rule := lifecycleRule{Filter: &lifecycleFilter{And: &lifecycleAnd{Prefix: str("logs/"), ObjectSizeGreaterThan: size(10), ObjectSizeLessThan: size(100)}}}
	m := rule.match()
	for _, tt := range []struct {
		key  string
		size int64
		want bool
	}{{"logs/a", 50, true}, {"logs/a", 10, false}, {"logs/a", 100, false}, {"other/a", 50, false}} {
		if got := m.selects(tt.key, tt.size); got != tt.want {
			t.Errorf("selects(%s, %d) = %v", tt.key, tt.size, got)
		}
	}
	if m := (&lifecycleRule{Prefix: str("old/")}).match(); !m.selects("old/x", 1<<40) || m.selects("new/x", 1) {
		t.Errorf("the legacy Prefix of a rule is not applied")
	}

	now := time.Date(2026, 6, 10, 15, 0, 0, 0, time.UTC)
	if !due(3, "", now.Add(-72*time.Hour), now) || due(3, "", now.Add(-71*time.Hour), now) {
		t.Errorf("due(Days) is wrong")
	}
	if !due(0, "2026-06-10T00:00:00Z", now, now) || due(0, "2026-06-11T00:00:00Z", now, now) || due(0, "", now, now) {
		t.Errorf("due(Date) is wrong")
	}

	valid := []lifecycleRule{
		{ID: "a", Status: "Enabled", Expiration: &lifecycleExpiration{Days: 30}},
		{ID: "b", Status: "Disabled", Transitions: []lifecycleTransition{{Days: 7, StorageClass: storageClassIA}}},
		{Status: "Enabled", AbortIncomplete: &abortIncomplete{DaysAfterInitiation: 2}},
	}
	if apiErr := validateLifecycle(valid); apiErr != nil {
		t.Errorf("validateLifecycle(valid) = %v", apiErr)
	}
	bad := [][]lifecycleRule{
		{},
		{{Status: "On", Expiration: &lifecycleExpiration{Days: 1}}},
		{{Status: "Enabled"}},
		{{ID: "x", Status: "Enabled", Expiration: &lifecycleExpiration{Days: 1}}, {ID: "x", Status: "Enabled", Expiration: &lifecycleExpiration{Days: 2}}},
		{{Status: "Enabled", Expiration: &lifecycleExpiration{Days: 1, Date: "2026-01-01T00:00:00Z"}}},
		{{Status: "Enabled", Expiration: &lifecycleExpiration{Date: "2026-01-01T05:00:00Z"}}},
		{{Status: "Enabled", Transitions: []lifecycleTransition{{Days: 1, StorageClass: "GLACIER"}}}},
		{{Status: "Enabled", AbortIncomplete: &abortIncomplete{DaysAfterInitiation: 0}}},
		{{Status: "Enabled", Filter: &lifecycleFilter{Tag: &xmlTag{Key: "a", Value: "b"}}, Expiration: &lifecycleExpiration{Days: 1}}},
	}
	for i, rules := range bad {
		if validateLifecycle(rules) == nil {
			t.Errorf("validateLifecycle(bad %d) worked, want an error", i)
		}
	}
}

func TestBucketStore(t *testing.T) {
	dir := t.TempDir()
	store, err := newBucketStore(dir)
	if err != nil {
		t.Fatalf("newBucketStore() = %v", err)
	}
	created := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	store.update("alice@user:/Buckets/photos", func(c *bucketConfig) {
		c.Bucket, c.Created = "photos", created.Unix()
		c.CORS = []corsRule{{AllowedOrigins: []string{"*"}, AllowedMethods: []string{"GET"}}}
	})
	again, err := newBucketStore(dir)
	if err != nil {
		t.Fatalf("reopening: %v", err)
	}
	if got := again.created("alice@user:/Buckets/photos"); !got.Equal(created) {
		t.Errorf("created() = %v after a reload, want %v", got, created)
	}
	if rules, ok := again.corsFor("photos"); !ok || len(rules) != 1 {
		t.Errorf("corsFor(photos) = %v, %v", rules, ok)
	}
	if _, ok := again.corsFor("other"); ok {
		t.Errorf("corsFor(other) found rules")
	}
	again.update("alice@user:/Buckets/photos", func(c *bucketConfig) { *c = bucketConfig{} })
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("the state folder is gone: %v", err)
	}
	if again.created("alice@user:/Buckets/photos") != (time.Time{}) {
		t.Errorf("an emptied entry is kept")
	}
}

func TestHostBucket(t *testing.T) {
	s := &Server{cfg: &Config{Domains: []string{"s3.example.com", ".files.lan."}}}
	tests := []struct {
		host, path         string
		bucket, key, vhost string
	}{
		{"photos.s3.example.com", "/2026/a.jpg", "photos", "2026/a.jpg", "photos"},
		{"Photos.S3.Example.com:8333", "/", "photos", "", "photos"},
		{"s3.example.com", "/photos/a.jpg", "photos", "a.jpg", ""},
		{"docs.files.lan", "/x", "docs", "x", "docs"},
		{"photos.example.com", "/media/x", "media", "x", ""},
		{"192.168.1.5:8333", "/media/a/b", "media", "a/b", ""},
	}
	for _, tt := range tests {
		r, _ := http.NewRequest("GET", "http://"+tt.host+tt.path, nil)
		bucket, key, vhost := s.address(r)
		if bucket != tt.bucket || key != tt.key || vhost != tt.vhost {
			t.Errorf("address(%s%s) = %q %q %q, want %q %q %q", tt.host, tt.path, bucket, key, vhost, tt.bucket, tt.key, tt.vhost)
		}
	}
}

/*
	Signature V4A
*/

func TestDeriveV4AKey(t *testing.T) {
	//The vector of the AWS SDK for Go (internal/v4a)
	key, err := deriveV4AKey("AKISORANDOMAASORANDOM", "q+jcrXGc+0zWN6uzclKVhvMmUsIfRPa4rlRandom")
	if err != nil {
		t.Fatalf("deriveV4AKey() = %v", err)
	}
	wantX, _ := new(big.Int).SetString("15D242CEEBF8D8169FD6A8B5A746C41140414C3B07579038DA06AF89190FFFCB", 16)
	wantY, _ := new(big.Int).SetString("515242CEDD82E94799482E4C0514B505AFCCF2C0C98D6A553BF539F424C5EC0", 16)
	if key.X.Cmp(wantX) != 0 || key.Y.Cmp(wantY) != 0 {
		t.Errorf("deriveV4AKey() = (%X, %X), want (%X, %X)", key.X, key.Y, wantX, wantY)
	}
	for _, tt := range []struct {
		a, b []byte
		want bool
	}{{[]byte{0, 1}, []byte{0, 2}, true}, {[]byte{1, 0}, []byte{0, 255}, false}, {[]byte{3, 3}, []byte{3, 3}, false}, {[]byte{1}, []byte{1, 2}, false}} {
		if got := constantTimeLess(tt.a, tt.b); got != tt.want {
			t.Errorf("constantTimeLess(%v, %v) = %v", tt.a, tt.b, got)
		}
	}
}

// signECDSA signs like a V4A client.
func signECDSA(t *testing.T, key *ecdsa.PrivateKey, stringToSign string) string {
	t.Helper()
	digest := sha256.Sum256([]byte(stringToSign))
	sig, err := ecdsa.SignASN1(rand.Reader, key, digest[:])
	if err != nil {
		t.Fatalf("SignASN1() = %v", err)
	}
	return hex.EncodeToString(sig)
}

func TestV4AChunkChain(t *testing.T) {
	key, _ := deriveV4AKey(testKey, testSecret)
	date := time.Date(2026, 6, 1, 8, 0, 0, 0, time.UTC)
	auth := &authResult{date: date, scope: "20260601/s3/aws4_request", signature: "seed", pub: &key.PublicKey}
	//A client may chain on the padded signature or on the bare one
	for _, keepPadding := range []bool{false, true} {
		previous, chained := auth.signature, auth.signature
		for _, chunk := range []string{"first chunk", "second", ""} {
			hash := sha256Hex([]byte(chunk))
			toSign := strings.Join([]string{signV4AAlgorithm + "-PAYLOAD", date.Format(iso8601Format), auth.scope, chained, emptySHA256, hash}, "\n")
			sig := signECDSA(t, key, toSign)
			padded := sig + strings.Repeat("*", 144-len(sig))
			next, ok := auth.verifyChunk(previous, hash, padded)
			if !ok || next != padded {
				t.Fatalf("verifyChunk(%q, padding kept %v) = %v, %v", chunk, keepPadding, next, ok)
			}
			if _, ok := auth.verifyChunk(previous, sha256Hex([]byte("other")), padded); ok {
				t.Fatalf("a chunk signature verified another chunk")
			}
			previous, chained = next, sig
			if keepPadding {
				chained = padded
			}
		}
	}
	previous := strings.Repeat("ab", 35) + strings.Repeat("*", 74)
	trailers := "x-amz-checksum-crc32:AAAAAA==\n"
	toSign := strings.Join([]string{signV4AAlgorithm + "-TRAILER", date.Format(iso8601Format), auth.scope, previous, sha256Hex([]byte(trailers))}, "\n")
	sig := signECDSA(t, key, toSign)
	if !auth.verifyTrailer(previous, trailers, sig) || auth.verifyTrailer(previous, "x-amz-checksum-crc32:BBBBBB==\n", sig) {
		t.Errorf("verifyTrailer() does not check the trailer")
	}
}

func md5Sum(data []byte) string {
	sum := md5.Sum(data)
	return b64(sum[:])
}

func TestOldUploadGetsDefaultChecksum(t *testing.T) {
	store, err := newUploadStore(t.TempDir())
	if err != nil {
		t.Fatalf("newUploadStore() = %v", err)
	}
	id := strings.Repeat("ab", 16)
	if err := store.create(uploadInfo{ID: id, Username: "alice", Bucket: "media", Key: "old.bin"}); err != nil {
		t.Fatalf("create() = %v", err)
	}
	info, apiErr := store.load(id, "alice", "media", "old.bin")
	if apiErr != nil || info.ChecksumAlgorithm != defaultChecksum || info.ChecksumType != checksumFullObject || info.ChecksumExplicit {
		t.Fatalf("load() = %+v, %v", info, apiErr)
	}
}

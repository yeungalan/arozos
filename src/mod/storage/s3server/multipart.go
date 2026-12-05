package s3server

import (
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"imuslab.com/arozos/mod/storage/quotafs"
)

/*
	multipart.go

	Multipart uploads, which every client uses for big files: the parts are
	kept in the staging folder of the host, one folder per upload, and joined
	into the target file when the client completes the upload. While parts
	come in, their total is held to the storage quota of the user, so an
	upload that could never be completed is refused early. Uploads left
	without a new part for two days are removed.
*/

const (
	maxPartNumber = 10000
	staleUpload   = 48 * time.Hour
	infoFile      = "upload.json"
)

// keepAliveAfter is how long CompleteMultipartUpload may take before the
// response starts with whitespace to keep the client waiting, as S3 does
var keepAliveAfter = 10 * time.Second

// beforeJoin, when set, runs before the parts are joined (tests slow it down)
var beforeJoin func()

// uploadInfo describes one multipart upload.
type uploadInfo struct {
	ID        string
	Bucket    string
	Key       string
	Username  string
	Initiated time.Time
	//What the object gets once complete
	Headers           map[string]string `json:",omitempty"`
	Class             string            `json:",omitempty"`
	ChecksumAlgorithm string            //Always set: CRC64NVME unless the client chose
	ChecksumType      string
	ChecksumExplicit  bool   //The client chose the algorithm
	SSEKey            string `json:",omitempty"` //Data key sealed with the customer key
}

// partInfo is an uploaded part.
type partInfo struct {
	Number    int
	ETag      string //MD5 of what is stored, hex
	Size      int64  //As stored
	PlainSize int64  //Before encryption
	Checksum  string //In the algorithm of the upload
	ModTime   time.Time
}

// partRecord is kept next to each part.
type partRecord struct {
	ETag      string `json:"etag"`
	PlainSize int64  `json:"plain"`
	Checksum  string `json:"checksum,omitempty"`
}

type uploadStore struct {
	root string
	mu   sync.Mutex //Completing an upload while a part of it arrives
}

func newUploadStore(stageDir string) (*uploadStore, error) {
	root := filepath.Join(stageDir, "multipart")
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	return &uploadStore{root: root}, nil
}

func (u *uploadStore) bufferDir() string {
	return filepath.Join(filepath.Dir(u.root), "buffer")
}

// validUploadID keeps upload ids to the hex names this server makes.
func validUploadID(id string) bool {
	if len(id) != 32 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (u *uploadStore) dir(id string) string {
	return filepath.Join(u.root, id)
}

func partName(number int) string {
	return fmt.Sprintf("%05d", number)
}

func (u *uploadStore) create(info uploadInfo) error {
	if err := os.MkdirAll(u.dir(info.ID), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(u.dir(info.ID), infoFile), data, 0600)
}

// load returns an upload of a user for a bucket and key.
func (u *uploadStore) load(id, username, bucket, key string) (*uploadInfo, *apiError) {
	if !validUploadID(id) {
		return nil, errNoSuchUpload
	}
	data, err := os.ReadFile(filepath.Join(u.dir(id), infoFile))
	if err != nil {
		return nil, errNoSuchUpload
	}
	var info uploadInfo
	if json.Unmarshal(data, &info) != nil || info.Username != username || info.Bucket != bucket || info.Key != key {
		return nil, errNoSuchUpload
	}
	if !validChecksumAlgorithm(info.ChecksumAlgorithm) {
		//Started by an older version, which recorded no checksum
		info.ChecksumAlgorithm, info.ChecksumType, info.ChecksumExplicit = defaultChecksum, checksumFullObject, false
	}
	return &info, nil
}

// parts lists the uploaded parts, by number.
func (u *uploadStore) parts(id string) []partInfo {
	entries, err := os.ReadDir(u.dir(id))
	if err != nil {
		return nil
	}
	parts := []partInfo{}
	for _, entry := range entries {
		name := entry.Name()
		if len(name) != 5 {
			continue
		}
		number, err := strconv.Atoi(name)
		if err != nil {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		data, err := os.ReadFile(filepath.Join(u.dir(id), name+".json"))
		if err != nil {
			continue
		}
		var record partRecord
		if json.Unmarshal(data, &record) != nil {
			continue
		}
		parts = append(parts, partInfo{Number: number, ETag: record.ETag, Size: info.Size(), PlainSize: record.PlainSize, Checksum: record.Checksum, ModTime: info.ModTime()})
	}
	sort.Slice(parts, func(a, b int) bool { return parts[a].Number < parts[b].Number })
	return parts
}

// list returns the uploads of a user in a bucket.
func (u *uploadStore) list(username, bucket string) []uploadInfo {
	uploads := []uploadInfo{}
	for _, info := range u.listAll(username) {
		if info.Bucket == bucket {
			uploads = append(uploads, info)
		}
	}
	return uploads
}

// listAll returns the uploads of a user, sorted by key and time.
func (u *uploadStore) listAll(username string) []uploadInfo {
	entries, err := os.ReadDir(u.root)
	if err != nil {
		return nil
	}
	uploads := []uploadInfo{}
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join(u.root, entry.Name(), infoFile))
		if err != nil {
			continue
		}
		var info uploadInfo
		if json.Unmarshal(data, &info) == nil && info.Username == username {
			uploads = append(uploads, info)
		}
	}
	sort.Slice(uploads, func(a, b int) bool {
		if uploads[a].Key != uploads[b].Key {
			return uploads[a].Key < uploads[b].Key
		}
		return uploads[a].Initiated.Before(uploads[b].Initiated)
	})
	return uploads
}

func (u *uploadStore) remove(id string) {
	if validUploadID(id) {
		os.RemoveAll(u.dir(id))
	}
}

// removeStale drops uploads that got no part for a while, and staged bodies
// left by a crash.
func (u *uploadStore) removeStale(now time.Time) {
	entries, _ := os.ReadDir(u.root)
	for _, entry := range entries {
		dir := filepath.Join(u.root, entry.Name())
		latest := time.Time{}
		files, _ := os.ReadDir(dir)
		for _, file := range files {
			if info, err := file.Info(); err == nil && info.ModTime().After(latest) {
				latest = info.ModTime()
			}
		}
		if now.Sub(latest) > staleUpload {
			os.RemoveAll(dir)
		}
	}
	buffered, _ := os.ReadDir(u.bufferDir())
	for _, entry := range buffered {
		if info, err := entry.Info(); err == nil && now.Sub(info.ModTime()) > staleUpload {
			os.Remove(filepath.Join(u.bufferDir(), entry.Name()))
		}
	}
}

// createMultipartUpload answers POST ?uploads.
func (q *request) createMultipartUpload(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, true)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	if obj.folder {
		q.fail(errInvalidRequest.with("A folder marker cannot be uploaded in parts."))
		return
	}
	if apiErr := q.checkParents(obj); apiErr != nil {
		q.fail(apiErr)
		return
	}
	headers, apiErr := metadataFromRequest(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	class, apiErr := storageClassFrom(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	algorithm, kind, explicit, apiErr := multipartChecksum(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	//Conditions are checked now, and again by CompleteMultipartUpload if
	//it carries its own
	conds, apiErr := writeConditions(q.r.Header)
	if apiErr == nil {
		apiErr = q.checkConditions(conds, obj)
	}
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	customer, apiErr := q.customerKey(sseHeader)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	info := uploadInfo{
		ID:                randomName() + randomName()[:8],
		Bucket:            bucket,
		Key:               key,
		Username:          q.username,
		Initiated:         q.s.cfg.Now().UTC(),
		Headers:           headers,
		Class:             class,
		ChecksumAlgorithm: algorithm,
		ChecksumType:      kind,
		ChecksumExplicit:  explicit,
	}
	if customer != nil {
		if info.SSEKey, apiErr = sealedNewKey(customer); apiErr != nil {
			q.fail(apiErr)
			return
		}
	}
	if err := q.s.uploads.create(info); err != nil {
		q.fail(err)
		return
	}
	h := q.w.Header()
	if explicit {
		h.Set("X-Amz-Checksum-Algorithm", strings.ToUpper(algorithm))
		h.Set("X-Amz-Checksum-Type", kind)
	}
	customer.writeHeaders(h)
	q.writeXML(http.StatusOK, initiateMultipartUploadResult{Xmlns: s3Namespace, Bucket: bucket, Key: key, UploadID: info.ID})
}

// sealedNewKey makes a data key and seals it with the customer key.
func sealedNewKey(customer *customerKey) (string, *apiError) {
	sealed, err := sealDataKey(customer, newDataKey())
	return sealed, toAPIError(err)
}

// uploadDataKey opens the data key of an encrypted upload with the key a
// part request gave.
func (q *request) uploadDataKey(info *uploadInfo) ([]byte, *customerKey, *apiError) {
	customer, apiErr := q.customerKey(sseHeader)
	if apiErr != nil {
		return nil, nil, apiErr
	}
	switch {
	case info.SSEKey == "" && customer != nil:
		return nil, nil, errInvalidRequest.with("The multipart upload initiate did not request encryption, so its parts cannot be encrypted.")
	case info.SSEKey == "":
		return nil, nil, nil
	case customer == nil:
		return nil, nil, errInvalidRequest.with("The multipart upload initiate requested encryption. Subsequent part requests must include the appropriate encryption parameters.")
	}
	dataKey, apiErr := openDataKey(customer, info.SSEKey)
	return dataKey, customer, apiErr
}

// partArguments reads uploadId and partNumber.
func (q *request) partArguments(bucket, key string) (*uploadInfo, int, *object, *apiError) {
	query := q.r.URL.Query()
	number, err := strconv.Atoi(query.Get("partNumber"))
	if err != nil || number < 1 || number > maxPartNumber {
		return nil, 0, nil, errInvalidArgument.with("Part number must be an integer between 1 and 10000, inclusive.")
	}
	obj, apiErr := q.resolve(bucket, key, true)
	if apiErr != nil {
		return nil, 0, nil, apiErr
	}
	info, apiErr := q.s.uploads.load(query.Get("uploadId"), q.username, bucket, key)
	if apiErr != nil {
		return nil, 0, nil, apiErr
	}
	return info, number, obj, nil
}

// uploadPart answers PUT ?partNumber&uploadId, with a body or copying a
// range of another object.
func (q *request) uploadPart(bucket, key string) {
	info, number, obj, apiErr := q.partArguments(bucket, key)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	dataKey, customer, apiErr := q.uploadDataKey(info)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}

	//plain delivers the data of the part, before any encryption
	var plain io.Reader
	var verify func() *apiError
	declared := int64(-1)
	var plainMD5, checksumOf func() string
	responseAlgorithm := ""
	var sent *payload
	copying := q.r.Header.Get("X-Amz-Copy-Source") != ""
	if copying {
		source, apiErr := q.sourceObject()
		if apiErr != nil {
			q.fail(apiErr)
			return
		}
		if source.obj.folder {
			q.fail(errInvalidRequest.with("A folder cannot be copied into a part."))
			return
		}
		if _, apiErr := readAll(q.r, q.auth, maxXMLBody); apiErr != nil {
			q.fail(apiErr)
			return
		}
		first, last, apiErr := copyRange(q.r.Header.Get("X-Amz-Copy-Source-Range"), source.size())
		if apiErr != nil {
			q.fail(apiErr)
			return
		}
		content, _, err := q.openContent(source.obj, source.info, source.meta, source.dataKey)
		if err != nil {
			q.fail(err)
			return
		}
		defer content.Close()
		if _, err := content.Seek(first, io.SeekStart); err != nil {
			q.fail(err)
			return
		}
		want := last - first + 1
		hasher, checksum := md5.New(), newChecksum(info.ChecksumAlgorithm)
		counted := &countingReader{r: io.TeeReader(io.TeeReader(io.LimitReader(content, want), hasher), checksum)}
		plain, declared = counted, want
		verify = func() *apiError {
			if counted.n != want {
				return errInternal.with("The source file changed while it was being copied.")
			}
			return nil
		}
		plainMD5 = func() string { return hex.EncodeToString(hasher.Sum(nil)) }
		checksumOf = func() string { return base64.StdEncoding.EncodeToString(checksum.Sum(nil)) }
	} else {
		p, apiErr := newPayload(q.r, q.auth)
		if apiErr != nil {
			q.fail(apiErr)
			return
		}
		if sent := p.sentAlgorithm(); sent != "" && sent != info.ChecksumAlgorithm && info.ChecksumExplicit {
			q.fail(errInvalidRequest.with("Checksum Type mismatch occurred, expected checksum Type: " + info.ChecksumAlgorithm + ", actual checksum Type: " + sent))
			return
		}
		p.compute(info.ChecksumAlgorithm)
		responseAlgorithm = p.sentAlgorithm()
		if responseAlgorithm == "" && info.ChecksumExplicit {
			responseAlgorithm = info.ChecksumAlgorithm
		}
		plain, verify, declared, plainMD5, sent = p, p.verify, p.declared, p.etag, p
		checksumOf = func() string { return p.sum(info.ChecksumAlgorithm) }
	}

	countedPlain := &countingReader{r: plain}
	var stream io.Reader = countedPlain
	storedMD5 := md5.New()
	if dataKey != nil {
		encrypter, err := newSSEEncrypter(countedPlain, dataKey, uint32(number))
		if err != nil {
			q.fail(err)
			return
		}
		stream = io.TeeReader(encrypter, storedMD5)
		if declared >= 0 {
			declared = sseStoredSize(declared)
		}
	}

	//The parts so far, and this one, must fit in the quota once joined
	drive := quotafs.For(obj.fsh, q.quota)
	if drive.Tracked() && declared > 0 {
		staged := int64(0)
		for _, part := range q.s.uploads.parts(info.ID) {
			if part.Number != number {
				staged += part.Size
			}
		}
		if !drive.HaveSpace(staged + declared) {
			q.fail(errQuotaExceeded)
			return
		}
	}

	dir := q.s.uploads.dir(info.ID)
	tmp, err := os.CreateTemp(dir, "incoming-*")
	if err != nil {
		q.fail(errNoSuchUpload)
		return
	}
	defer os.Remove(tmp.Name())
	_, err = io.Copy(tmp, stream)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		q.fail(err)
		return
	}
	if apiErr := verify(); apiErr != nil {
		q.fail(apiErr)
		return
	}
	record := partRecord{ETag: plainMD5(), PlainSize: countedPlain.n, Checksum: checksumOf()}
	if dataKey != nil {
		record.ETag = hex.EncodeToString(storedMD5.Sum(nil))
	}
	recordData, err := json.Marshal(record)
	if err != nil {
		q.fail(err)
		return
	}

	q.s.uploads.mu.Lock()
	defer q.s.uploads.mu.Unlock()
	if _, err := os.Stat(filepath.Join(dir, infoFile)); err != nil {
		//Completed or aborted meanwhile
		q.fail(errNoSuchUpload)
		return
	}
	if err := os.WriteFile(filepath.Join(dir, partName(number)+".json"), recordData, 0600); err != nil {
		q.fail(err)
		return
	}
	if err := os.Rename(tmp.Name(), filepath.Join(dir, partName(number))); err != nil {
		q.fail(err)
		return
	}
	h := q.w.Header()
	customer.writeHeaders(h)
	if copying {
		result := copyPartResult{Xmlns: s3Namespace, LastModified: xmlTime(time.Now()), ETag: `"` + record.ETag + `"`}
		if info.ChecksumExplicit {
			result.set(info.ChecksumAlgorithm, record.Checksum)
		}
		q.writeXML(http.StatusOK, result)
		return
	}
	if responseAlgorithm != "" {
		h.Set("x-amz-checksum-"+responseAlgorithm, sent.sum(responseAlgorithm))
	}
	h.Set("ETag", `"`+record.ETag+`"`)
	q.w.WriteHeader(http.StatusOK)
}

// copyRange reads x-amz-copy-source-range: bytes=first-last.
func copyRange(header string, size int64) (int64, int64, *apiError) {
	if header == "" {
		if size == 0 {
			return 0, -1, nil
		}
		return 0, size - 1, nil
	}
	spec, ok := strings.CutPrefix(strings.TrimSpace(header), "bytes=")
	if !ok {
		return 0, 0, errInvalidArgument.with("The x-amz-copy-source-range value must be of the form bytes=first-last.")
	}
	firstText, lastText, ok := strings.Cut(spec, "-")
	first, err1 := strconv.ParseInt(firstText, 10, 64)
	last, err2 := strconv.ParseInt(lastText, 10, 64)
	if !ok || err1 != nil || err2 != nil || first < 0 || last < first {
		return 0, 0, errInvalidArgument.with("The x-amz-copy-source-range value must be of the form bytes=first-last.")
	}
	if last >= size {
		return 0, 0, errInvalidRange
	}
	return first, last, nil
}

// partsReader reads the parts of an upload one after the other, opening
// each only when it is reached.
type partsReader struct {
	dir     string
	numbers []int
	current *os.File
}

func (p *partsReader) Read(b []byte) (int, error) {
	for {
		if p.current == nil {
			if len(p.numbers) == 0 {
				return 0, io.EOF
			}
			f, err := os.Open(filepath.Join(p.dir, partName(p.numbers[0])))
			if err != nil {
				return 0, err
			}
			p.current, p.numbers = f, p.numbers[1:]
		}
		n, err := p.current.Read(b)
		if err == io.EOF {
			p.current.Close()
			p.current = nil
			if n > 0 {
				return n, nil
			}
			continue
		}
		return n, err
	}
}

func (p *partsReader) Close() {
	if p.current != nil {
		p.current.Close()
	}
}

// completeMultipartUpload answers POST ?uploadId: the parts are joined into
// the object.
func (q *request) completeMultipartUpload(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, true)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	info, apiErr := q.s.uploads.load(q.r.URL.Query().Get("uploadId"), q.username, bucket, key)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	conds, apiErr := writeConditions(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	body, apiErr := readAll(q.r, q.auth, maxXMLBody)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	var req completeMultipartUpload
	if err := xml.Unmarshal(body, &req); err != nil || len(req.Parts) == 0 {
		q.fail(errMalformedXML)
		return
	}
	//The key is not needed to join encrypted parts, but must be right if given
	if customer, apiErr := q.customerKey(sseHeader); apiErr != nil {
		q.fail(apiErr)
		return
	} else if customer != nil && info.SSEKey != "" {
		if _, apiErr := openDataKey(customer, info.SSEKey); apiErr != nil {
			q.fail(apiErr)
			return
		}
	}
	if kind := strings.ToUpper(strings.TrimSpace(q.r.Header.Get("X-Amz-Checksum-Type"))); kind != "" && kind != info.ChecksumType {
		q.fail(errInvalidRequest.with("The upload was created using the " + info.ChecksumType + " checksum mode. The complete request must use the same checksum mode."))
		return
	}
	if apiErr := q.checkConditions(conds, obj); apiErr != nil {
		q.fail(apiErr)
		return
	}

	q.s.uploads.mu.Lock()
	stored := map[int]partInfo{}
	for _, part := range q.s.uploads.parts(info.ID) {
		stored[part.Number] = part
	}
	q.s.uploads.mu.Unlock()

	numbers := []int{}
	digests := md5.New()
	total, plainTotal := int64(0), int64(0)
	parts := []partMeta{}
	checksums := []string{}
	for i, part := range req.Parts {
		if i > 0 && part.PartNumber <= req.Parts[i-1].PartNumber {
			q.fail(errInvalidPartOrder)
			return
		}
		have, ok := stored[part.PartNumber]
		if !ok || !strings.EqualFold(strings.Trim(strings.TrimSpace(part.ETag), `"`), have.ETag) {
			q.fail(errInvalidPart)
			return
		}
		if algorithm, value := part.given(); algorithm != "" && (algorithm != info.ChecksumAlgorithm || !sameChecksum(value, have.Checksum)) {
			q.fail(errInvalidPart.with("The checksum of part " + strconv.Itoa(part.PartNumber) + " does not match the one it was uploaded with."))
			return
		}
		raw, _ := hex.DecodeString(have.ETag)
		digests.Write(raw)
		numbers = append(numbers, part.PartNumber)
		total += have.Size
		plainTotal += have.PlainSize
		parts = append(parts, partMeta{Number: have.Number, Size: have.PlainSize, ETag: have.ETag, Checksum: have.Checksum})
		checksums = append(checksums, have.Checksum)
	}
	if text := q.r.Header.Get("X-Amz-Mp-Object-Size"); text != "" {
		if size, err := strconv.ParseInt(text, 10, 64); err != nil || size != plainTotal {
			q.fail(errInvalidRequest.with("The provided x-amz-mp-object-size header value " + text + " does not match the size of the parts."))
			return
		}
	}
	etag := hex.EncodeToString(digests.Sum(nil)) + "-" + strconv.Itoa(len(numbers))

	checksum := &checksumValue{Algorithm: info.ChecksumAlgorithm, Type: info.ChecksumType}
	if info.ChecksumType == checksumComposite {
		checksum.Parts = len(parts)
		checksum.Value, apiErr = compositeChecksum(info.ChecksumAlgorithm, checksums)
	} else {
		checksum.Value, apiErr = fullObjectChecksum(info.ChecksumAlgorithm, parts)
	}
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	if given := q.r.Header.Get("x-amz-checksum-" + info.ChecksumAlgorithm); given != "" && !sameChecksum(given, checksum.Value) {
		q.fail(errBadDigest.with("The " + strings.ToUpper(info.ChecksumAlgorithm) + " you specified did not match the calculated checksum."))
		return
	}
	meta := &objectMeta{ETag: etag, Headers: info.Headers, Class: info.Class, Checksum: checksum, Parts: parts}
	if info.SSEKey != "" {
		meta.SSE = &sseMeta{Key: info.SSEKey, Size: plainTotal}
	}

	//Joining big files takes a while: S3 then sends 200 at once and keeps
	//the connection busy with whitespace until the result (or an error)
	done := make(chan *apiError, 1)
	go func() {
		if beforeJoin != nil {
			beforeJoin()
		}
		reader := &partsReader{dir: q.s.uploads.dir(info.ID), numbers: numbers}
		defer reader.Close()
		counted := &countingReader{r: reader}
		_, apiErr := q.writeObject(obj, counted, writeOptions{
			declared:   total,
			conditions: conds,
			verify: func() *apiError {
				if counted.n != total {
					return errInternal.with("A part changed while the upload was completed.")
				}
				return nil
			},
			meta: func() (*objectMeta, *apiError) { return meta, nil },
		})
		done <- apiErr
	}()

	started := false
	timer := time.NewTimer(keepAliveAfter)
	defer timer.Stop()
	flusher, _ := q.w.(http.Flusher)
	var result *apiError
wait:
	for {
		select {
		case result = <-done:
			break wait
		case <-timer.C:
			if !started {
				q.w.Header().Set("Content-Type", "application/xml")
				q.w.WriteHeader(http.StatusOK)
				q.w.Write([]byte(xml.Header))
				started = true
			} else {
				q.w.Write([]byte(" "))
			}
			if flusher != nil {
				flusher.Flush()
			}
			timer.Reset(keepAliveAfter)
		}
	}

	if result == nil {
		q.s.uploads.mu.Lock()
		q.s.uploads.remove(info.ID)
		q.s.uploads.mu.Unlock()
	}
	if !started {
		if result != nil {
			q.fail(result)
			return
		}
		q.writeXML(http.StatusOK, q.completeResult(bucket, key, meta))
		return
	}
	//The status is sent already: the outcome goes in the body
	var data []byte
	if result != nil {
		data, _ = xml.Marshal(errorResponse{Code: result.Code, Message: result.Message, Resource: q.r.URL.Path, RequestID: q.id, Key: key, Bucket: bucket})
	} else {
		data, _ = xml.Marshal(q.completeResult(bucket, key, meta))
	}
	q.w.Write(data)
}

func (q *request) completeResult(bucket, key string, meta *objectMeta) completeMultipartUploadResult {
	scheme := "http"
	if q.r.TLS != nil {
		scheme = "https"
	}
	location := (&url.URL{Scheme: scheme, Host: q.r.Host, Path: "/" + bucket + "/" + key}).String()
	if q.hostBucket != "" {
		location = (&url.URL{Scheme: scheme, Host: q.r.Host, Path: "/" + key}).String()
	}
	result := completeMultipartUploadResult{Xmlns: s3Namespace, Location: location, Bucket: bucket, Key: key, ETag: `"` + meta.ETag + `"`}
	if c := meta.Checksum; c != nil {
		result.set(c.Algorithm, c.headerValue())
		result.ChecksumType = c.Type
	}
	return result
}

// abortMultipartUpload answers DELETE ?uploadId.
func (q *request) abortMultipartUpload(bucket, key string) {
	if _, apiErr := q.resolve(bucket, key, false); apiErr != nil {
		q.fail(apiErr)
		return
	}
	info, apiErr := q.s.uploads.load(q.r.URL.Query().Get("uploadId"), q.username, bucket, key)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.s.uploads.mu.Lock()
	q.s.uploads.remove(info.ID)
	q.s.uploads.mu.Unlock()
	q.w.WriteHeader(http.StatusNoContent)
}

// listParts answers GET ?uploadId.
func (q *request) listParts(bucket, key string) {
	if _, apiErr := q.resolve(bucket, key, false); apiErr != nil {
		q.fail(apiErr)
		return
	}
	query := q.r.URL.Query()
	info, apiErr := q.s.uploads.load(query.Get("uploadId"), q.username, bucket, key)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	maxParts := 1000
	if text := query.Get("max-parts"); text != "" {
		if n, err := strconv.Atoi(text); err == nil && n >= 0 && n < maxParts {
			maxParts = n
		}
	}
	marker, _ := strconv.Atoi(query.Get("part-number-marker"))
	result := listPartsResult{
		Xmlns:            s3Namespace,
		Bucket:           bucket,
		Key:              key,
		UploadID:         info.ID,
		Initiator:        q.owner(),
		Owner:            q.owner(),
		StorageClass:     storageClass,
		PartNumberMarker: marker,
		MaxParts:         maxParts,
		Parts:            []partEntry{},
	}
	if info.ChecksumExplicit {
		result.ChecksumAlgorithm, result.ChecksumType = strings.ToUpper(info.ChecksumAlgorithm), info.ChecksumType
	}
	for _, part := range q.s.uploads.parts(info.ID) {
		if part.Number <= marker {
			continue
		}
		if len(result.Parts) == maxParts {
			result.IsTruncated = true
			break
		}
		entry := partEntry{PartNumber: part.Number, LastModified: xmlTime(part.ModTime), ETag: `"` + part.ETag + `"`, Size: part.PlainSize}
		if info.ChecksumExplicit {
			entry.set(info.ChecksumAlgorithm, part.Checksum)
		}
		result.Parts = append(result.Parts, entry)
		result.NextPartNumberMarker = part.Number
	}
	q.writeXML(http.StatusOK, result)
}

// listMultipartUploads answers GET /bucket?uploads.
func (q *request) listMultipartUploads(bucket string, query url.Values) {
	maxUploads := 1000
	if text := query.Get("max-uploads"); text != "" {
		if n, err := strconv.Atoi(text); err == nil && n >= 0 && n < maxUploads {
			maxUploads = n
		}
	}
	encoding := query.Get("encoding-type")
	if encoding != "" && encoding != "url" {
		q.fail(errInvalidArgument.with("Invalid Encoding Method specified in Request"))
		return
	}
	encode := func(s string) string {
		if encoding == "url" {
			return awsURIEncode(s, false)
		}
		return s
	}
	prefix, delimiter := query.Get("prefix"), query.Get("delimiter")
	keyMarker, idMarker := query.Get("key-marker"), query.Get("upload-id-marker")
	result := listMultipartUploadsResult{
		Xmlns:          s3Namespace,
		Bucket:         bucket,
		KeyMarker:      encode(keyMarker),
		UploadIDMarker: idMarker,
		Prefix:         encode(prefix),
		Delimiter:      encode(delimiter),
		MaxUploads:     maxUploads,
		EncodingType:   encoding,
		Uploads:        []uploadEntry{},
		CommonPrefixes: []commonPrefix{},
	}
	seenID := false
	lastPrefix := ""
	count := 0
	for _, upload := range q.s.uploads.list(q.username, bucket) {
		if !strings.HasPrefix(upload.Key, prefix) {
			continue
		}
		//Past the markers: later keys, or later uploads of the marker key
		if keyMarker != "" && upload.Key <= keyMarker {
			if upload.Key < keyMarker || idMarker == "" || !seenID {
				seenID = seenID || (upload.Key == keyMarker && upload.ID == idMarker)
				continue
			}
		}
		//Keys the delimiter cuts roll up into a common prefix
		if delimiter != "" {
			if i := strings.Index(upload.Key[len(prefix):], delimiter); i >= 0 {
				common := upload.Key[:len(prefix)+i+len(delimiter)]
				if common == lastPrefix || (keyMarker != "" && common <= keyMarker) {
					continue
				}
				if count == maxUploads {
					result.IsTruncated = true
					break
				}
				lastPrefix = common
				count++
				result.CommonPrefixes = append(result.CommonPrefixes, commonPrefix{Prefix: encode(common)})
				result.NextKeyMarker, result.NextUploadIDMarker = encode(common), ""
				continue
			}
		}
		if count == maxUploads {
			result.IsTruncated = true
			break
		}
		count++
		entry := uploadEntry{
			Key:          encode(upload.Key),
			UploadID:     upload.ID,
			Initiator:    q.owner(),
			Owner:        q.owner(),
			StorageClass: storageClass,
			Initiated:    xmlTime(upload.Initiated),
		}
		if upload.Class != "" {
			entry.StorageClass = upload.Class
		}
		if upload.ChecksumExplicit {
			entry.ChecksumAlgorithm, entry.ChecksumType = strings.ToUpper(upload.ChecksumAlgorithm), upload.ChecksumType
		}
		result.Uploads = append(result.Uploads, entry)
		result.NextKeyMarker, result.NextUploadIDMarker = encode(upload.Key), upload.ID
	}
	q.writeXML(http.StatusOK, result)
}

package s3server

import (
	"crypto/md5"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"imuslab.com/arozos/mod/filesystem"
	"imuslab.com/arozos/mod/filesystem/arozfs"
	"imuslab.com/arozos/mod/info/logger"
	"imuslab.com/arozos/mod/storage/quotafs"
)

/*
	object.go

	Reading, writing, copying and deleting objects.

	An upload is never written over the file it replaces. On drives with
	random access it goes to a temporary file in .metadata/.s3upload next to
	the target, and is renamed into place once every checksum agrees, so a
	failed or forged upload leaves the old file untouched and a reader never
	sees half a file. Drives that only take whole streams (S3, WebDAV, ...)
	get the body staged on the host first, then streamed in.

	The last step of every write (checking If-Match / If-None-Match and the
	other conditions, putting the file in place and recording its metadata)
	holds the lock of the key, so two conditional writes cannot both
	succeed.
*/

const (
	stagingFolder = metadataFolder + "/.s3upload"
	maxXMLBody    = 2 << 20
)

// contentType guesses the type of a file from its name.
func contentType(key string) string {
	if t := mime.TypeByExtension(path.Ext(key)); t != "" {
		return t
	}
	return "application/octet-stream"
}

func randomName() string {
	b := make([]byte, 12)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// getObject answers GET and HEAD of an object.
func (q *request) getObject(bucket, key string, head bool) {
	obj, apiErr := q.resolve(bucket, key, false)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	fsa := obj.fsh.FileSystemAbstraction
	info, err := fsa.Stat(obj.rpath)
	if err != nil || info.IsDir() != obj.folder {
		q.fail(errNoSuchKey)
		return
	}
	h := q.w.Header()
	h.Set("Last-Modified", info.ModTime().UTC().Format(http.TimeFormat))
	if obj.folder {
		h.Set("ETag", `"`+emptyMD5+`"`)
		h.Set("Content-Type", "application/x-directory")
		h.Set("Content-Length", "0")
		q.w.WriteHeader(http.StatusOK)
		return
	}

	meta := q.s.loadMeta(obj.fsh, q.username, obj.subpath, info, true)
	customer, apiErr := q.customerKey(sseHeader)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	dataKey, apiErr := objectDataKey(meta, customer)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	query := q.r.URL.Query()
	partNumber := 0
	if text := query.Get("partNumber"); text != "" {
		n, err := strconv.Atoi(text)
		if err != nil || n < 1 || n > maxPartNumber {
			q.fail(errInvalidArgument.with("Part number must be an integer between 1 and 10000, inclusive."))
			return
		}
		if q.r.Header.Get("Range") != "" {
			q.fail(errInvalidRequest.with("Cannot specify both Range header and partNumber query parameter."))
			return
		}
		partNumber = n
	}

	h.Set("ETag", `"`+etagOf(obj.fsh, q.username, obj.subpath, info, meta)+`"`)
	h.Set("Content-Type", contentType(key))
	h.Set("Accept-Ranges", "bytes")
	writeMetaHeaders(h, meta)
	customer.writeHeaders(h)
	for param, header := range map[string]string{
		"response-content-type":        "Content-Type",
		"response-content-language":    "Content-Language",
		"response-expires":             "Expires",
		"response-cache-control":       "Cache-Control",
		"response-content-disposition": "Content-Disposition",
		"response-content-encoding":    "Content-Encoding",
	} {
		if value := query.Get(param); value != "" {
			h.Set(header, value)
		}
	}
	q.exposeUserMetadata(meta)

	content, size, err := q.openContent(obj, info, meta, dataKey)
	if err != nil {
		q.fail(err)
		return
	}
	defer content.Close()
	checksumMode := strings.EqualFold(q.r.Header.Get("X-Amz-Checksum-Mode"), "ENABLED")
	if partNumber > 0 {
		first, last, count, apiErr := partRange(meta, size, partNumber)
		if apiErr != nil {
			q.fail(apiErr)
			return
		}
		if meta != nil && len(meta.Parts) > 0 {
			h.Set("X-Amz-Mp-Parts-Count", strconv.Itoa(count))
			if checksumMode && meta.Checksum != nil && meta.Parts[partNumber-1].Checksum != "" {
				h.Set("x-amz-checksum-"+meta.Checksum.Algorithm, meta.Parts[partNumber-1].Checksum)
				h.Set("X-Amz-Checksum-Type", meta.Checksum.Type)
			}
		} else if checksumMode {
			meta.checksum().writeHeaders(h)
		}
		if last < first {
			//An empty part, or an empty object
			h.Set("Content-Length", "0")
			q.w.WriteHeader(http.StatusOK)
			return
		}
		q.r.Header.Set("Range", "bytes="+strconv.FormatInt(first, 10)+"-"+strconv.FormatInt(last, 10))
	} else if checksumMode && q.r.Header.Get("Range") == "" {
		//Only the whole object can be checked against its checksum
		meta.checksum().writeHeaders(h)
	}
	//Ranges and conditional requests (If-Match, If-None-Match, ...)
	http.ServeContent(q.w, q.r, "", info.ModTime(), content)
}

// checksum is the checksum of the object, nil if none is known.
func (m *objectMeta) checksum() *checksumValue {
	if m == nil {
		return nil
	}
	return m.Checksum
}

// partRange is where part number of an object lies, and how many parts
// it has. An object uploaded whole has one part.
func partRange(meta *objectMeta, size int64, number int) (int64, int64, int, *apiError) {
	if meta == nil || len(meta.Parts) == 0 {
		if number != 1 {
			return 0, 0, 0, errInvalidPartNumber
		}
		return 0, size - 1, 1, nil
	}
	if number > len(meta.Parts) {
		return 0, 0, 0, errInvalidPartNumber
	}
	offset := int64(0)
	for _, part := range meta.Parts[:number-1] {
		offset += part.Size
	}
	return offset, offset + meta.Parts[number-1].Size - 1, len(meta.Parts), nil
}

// exposeUserMetadata lets pages of other origins read the x-amz-meta-*
// headers, when the bucket has no CORS rules saying otherwise.
func (q *request) exposeUserMetadata(meta *objectMeta) {
	h := q.w.Header()
	if meta == nil || q.corsRules || q.r.Header.Get("Origin") == "" {
		return
	}
	names := []string{}
	for name := range meta.Headers {
		if strings.HasPrefix(name, "x-amz-meta-") {
			names = append(names, name)
		}
	}
	if len(names) > 0 {
		sort.Strings(names)
		h.Set("Access-Control-Expose-Headers", h.Get("Access-Control-Expose-Headers")+", "+strings.Join(names, ", "))
	}
}

// putObject answers PUT of an object.
func (q *request) putObject(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, true)
	if apiErr != nil {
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
	conds, apiErr := writeConditions(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	customer, apiErr := q.customerKey(sseHeader)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	p, apiErr := newPayload(q.r, q.auth)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}

	if obj.folder {
		//A folder marker: an empty object whose key ends with a slash
		data, err := io.ReadAll(io.LimitReader(p, 1))
		if err != nil {
			q.fail(err)
			return
		}
		if len(data) > 0 {
			q.fail(errInvalidRequest.with("An object whose key ends with a slash is a folder and cannot hold data."))
			return
		}
		if apiErr := p.verify(); apiErr != nil {
			q.fail(apiErr)
			return
		}
		if apiErr := q.makeFolder(obj); apiErr != nil {
			q.fail(apiErr)
			return
		}
		q.w.Header().Set("ETag", `"`+emptyMD5+`"`)
		q.w.WriteHeader(http.StatusOK)
		return
	}

	//Fail before the upload if the conditions do not hold already; they
	//are checked again when the object is published
	if apiErr := q.checkConditions(conds, obj); apiErr != nil {
		q.fail(apiErr)
		return
	}
	algorithm := p.sentAlgorithm()
	if algorithm == "" {
		algorithm = defaultChecksum
	}
	p.compute(algorithm)

	var src io.Reader = p
	declared := p.declared
	var dataKey []byte
	stored := md5.New()
	if customer != nil {
		dataKey = newDataKey()
		encrypter, err := newSSEEncrypter(p, dataKey, 0)
		if err != nil {
			q.fail(err)
			return
		}
		src = io.TeeReader(encrypter, stored)
		if declared >= 0 {
			declared = sseStoredSize(declared)
		}
	}
	meta, apiErr := q.writeObject(obj, src, writeOptions{
		declared:   declared,
		verify:     p.verify,
		conditions: conds,
		meta: func() (*objectMeta, *apiError) {
			meta := &objectMeta{
				ETag:     p.etag(),
				Headers:  headers,
				Class:    class,
				Checksum: &checksumValue{Algorithm: algorithm, Type: checksumFullObject, Value: p.sum(algorithm)},
			}
			if customer != nil {
				sealed, err := sealDataKey(customer, dataKey)
				if err != nil {
					return nil, toAPIError(err)
				}
				meta.ETag = hex.EncodeToString(stored.Sum(nil))
				meta.SSE = &sseMeta{Key: sealed, Size: p.n}
			}
			return meta, nil
		},
	})
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	h := q.w.Header()
	h.Set("ETag", `"`+meta.ETag+`"`)
	meta.Checksum.writeHeaders(h)
	customer.writeHeaders(h)
	if class != "" {
		h.Set("X-Amz-Storage-Class", class)
	}
	q.w.WriteHeader(http.StatusOK)
}

// makeFolder creates the folder a folder marker names.
func (q *request) makeFolder(obj *object) *apiError {
	fsa := obj.fsh.FileSystemAbstraction
	if info, err := fsa.Stat(obj.rpath); err == nil {
		if info.IsDir() {
			return nil
		}
		return errParentIsObject.with("A file already has this name.")
	}
	if apiErr := q.checkParents(obj); apiErr != nil {
		return apiErr
	}
	q.wrote = true
	return toAPIError(fsa.MkdirAll(obj.rpath, 0775))
}

// checkParents refuses a key below a file: a/b cannot be made while a is a
// file.
func (q *request) checkParents(obj *object) *apiError {
	fsa := obj.fsh.FileSystemAbstraction
	for _, parent := range parentFolders(obj.subpath) {
		rpath, err := q.realPath(obj.fsh, parent)
		if err != nil {
			return errInvalidArgument
		}
		if info, err := fsa.Stat(rpath); err == nil {
			if !info.IsDir() {
				return errParentIsObject
			}
			//Everything above an existing folder exists too
			return nil
		}
	}
	return nil
}

// writeOptions say how writeObject publishes an object.
type writeOptions struct {
	declared int64 //The size the client announced, -1 if unknown
	//verify runs once src is drained; the object is only published if it
	//returns nil
	verify func() *apiError
	//conditions are checked again right before the object is published,
	//under the lock of its key
	conditions *conditions
	//meta is what to record about the object once it is published
	meta func() (*objectMeta, *apiError)
}

// writeObject stores what src delivers as obj, and returns the metadata it
// recorded.
func (q *request) writeObject(obj *object, src io.Reader, opt writeOptions) (*objectMeta, *apiError) {
	fsa := obj.fsh.FileSystemAbstraction
	if apiErr := q.checkParents(obj); apiErr != nil {
		return nil, apiErr
	}
	if info, err := fsa.Stat(obj.rpath); err == nil && info.IsDir() {
		return nil, errObjectIsFolder
	}
	drive := quotafs.For(obj.fsh, q.quota)
	if drive.Tracked() && opt.declared > 0 {
		//Refuse up front what cannot fit, rather than after the upload
		old := int64(0)
		if info, err := fsa.Stat(obj.rpath); err == nil {
			old = info.Size()
		}
		if !drive.HaveSpace(opt.declared - old) {
			return nil, errQuotaExceeded
		}
	}
	parent := path.Dir(obj.subpath)
	if parent == "." {
		parent = ""
	}
	parentRpath, err := q.realPath(obj.fsh, parent)
	if err != nil {
		return nil, errInvalidArgument
	}
	if err := fsa.MkdirAll(parentRpath, 0775); err != nil {
		return nil, toAPIError(err)
	}
	q.wrote = true
	if obj.fsh.RequireBuffer {
		return q.writeBuffered(obj, drive, src, opt)
	}
	return q.writeInPlace(obj, drive, parent, src, opt)
}

// publish runs the last step of a write under the lock of the key: the
// conditions, then commit (which puts the file in place), then the
// metadata.
func (q *request) publish(obj *object, opt writeOptions, commit func() *apiError) (*objectMeta, *apiError) {
	unlock := q.s.locks.lock(obj.fsh.UUID + "\x00" + obj.rpath)
	defer unlock()
	if apiErr := q.checkConditions(opt.conditions, obj); apiErr != nil {
		return nil, apiErr
	}
	var meta *objectMeta
	if opt.meta != nil {
		var apiErr *apiError
		if meta, apiErr = opt.meta(); apiErr != nil {
			return nil, apiErr
		}
	}
	if apiErr := commit(); apiErr != nil {
		return nil, apiErr
	}
	if meta == nil {
		q.s.dropMeta(obj.fsh, q.username, obj.subpath)
		return &objectMeta{}, nil
	}
	if err := q.s.saveMeta(obj.fsh, q.username, obj.subpath, obj.rpath, meta); err != nil {
		if meta.SSE != nil {
			//Without its metadata an encrypted object can never be read
			obj.fsh.FileSystemAbstraction.Remove(obj.rpath)
			return nil, toAPIError(err)
		}
		logger.PrintAndLog(logTitle, "The metadata of "+obj.vpath+" could not be saved", err)
	}
	return meta, nil
}

// writeInPlace writes to a temporary file on the drive and renames it over
// the target.
func (q *request) writeInPlace(obj *object, drive quotafs.Drive, parent string, src io.Reader, opt writeOptions) (*objectMeta, *apiError) {
	fsa := obj.fsh.FileSystemAbstraction
	stageKey := strings.TrimPrefix(parent+"/"+stagingFolder, "/")
	stageRpath, err := q.realPath(obj.fsh, stageKey)
	if err != nil {
		return nil, errInvalidArgument
	}
	tmpRpath, err := q.realPath(obj.fsh, stageKey+"/"+randomName())
	if err != nil {
		return nil, errInvalidArgument
	}
	defer q.cleanStaging(obj, parent, stageRpath)

	//The file it replaces is counted already: only growth past it is claimed
	replaced := int64(0)
	if info, err := fsa.Stat(obj.rpath); err == nil && !info.IsDir() {
		replaced = info.Size()
	}

	var f arozfs.File
	unlock := q.s.folderLock(obj.fsh, obj.subpath)
	if err = fsa.MkdirAll(stageRpath, 0775); err == nil {
		f, err = fsa.OpenFile(tmpRpath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0775)
	}
	unlock()
	if err != nil {
		return nil, toAPIError(err)
	}
	w := &quotaWriter{w: f, drive: drive, allowance: replaced}
	_, err = io.Copy(w, src)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	fail := func(apiErr *apiError) (*objectMeta, *apiError) {
		fsa.Remove(tmpRpath)
		drive.Claim(-w.claimed)
		return nil, apiErr
	}
	if err != nil {
		return fail(toAPIError(err))
	}
	if opt.verify != nil {
		if apiErr := opt.verify(); apiErr != nil {
			return fail(apiErr)
		}
	}

	meta, apiErr := q.publish(obj, opt, func() *apiError {
		if err := fsa.Rename(tmpRpath, obj.rpath); err != nil {
			//Not every drive replaces a file on rename
			if fsa.FileExists(obj.rpath) && fsa.Remove(obj.rpath) == nil {
				err = fsa.Rename(tmpRpath, obj.rpath)
			}
			if err != nil {
				return toAPIError(err)
			}
		}
		if w.written < replaced {
			drive.Claim(w.written - replaced)
		}
		return nil
	})
	if apiErr != nil {
		return fail(apiErr)
	}
	return meta, nil
}

// quotaWriter claims space as a file grows past the size of the file it
// will replace, and refuses the write that does not fit.
type quotaWriter struct {
	w         io.Writer
	drive     quotafs.Drive
	allowance int64
	written   int64
	claimed   int64
}

func (q *quotaWriter) Write(b []byte) (int, error) {
	if need := q.written + int64(len(b)) - q.allowance; need > q.claimed {
		if err := q.drive.Claim(need - q.claimed); err != nil {
			return 0, err
		}
		q.claimed = need
	}
	n, err := q.w.Write(b)
	q.written += int64(n)
	return n, err
}

// cleanStaging removes the staging folder, and the .metadata folder holding
// it, once nothing is left inside. Only on local drives, where removing a
// folder that is not empty fails instead of taking the files with it.
func (q *request) cleanStaging(obj *object, parent, stageRpath string) {
	fsh := obj.fsh
	if arozfs.IsNetworkDrive(fsh.Filesystem) || fsh.RequireBuffer {
		return
	}
	unlock := q.s.folderLock(fsh, obj.subpath)
	defer unlock()
	fsa := fsh.FileSystemAbstraction
	if entries, err := fsa.ReadDir(stageRpath); err != nil || len(entries) > 0 {
		return
	}
	fsa.Remove(stageRpath)
	metaRpath, err := q.realPath(fsh, strings.TrimPrefix(parent+"/"+metadataFolder, "/"))
	if err != nil {
		return
	}
	if entries, err := fsa.ReadDir(metaRpath); err == nil && len(entries) == 0 {
		fsa.Remove(metaRpath)
	}
}

// writeBuffered stages the body on the host, then streams it to a drive
// that cannot open files for writing.
func (q *request) writeBuffered(obj *object, drive quotafs.Drive, src io.Reader, opt writeOptions) (*objectMeta, *apiError) {
	fsa := obj.fsh.FileSystemAbstraction
	bufferDir := q.s.uploads.bufferDir()
	if err := os.MkdirAll(bufferDir, 0700); err != nil {
		return nil, toAPIError(err)
	}
	tmp, err := os.CreateTemp(bufferDir, "put-*")
	if err != nil {
		return nil, toAPIError(err)
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	size, err := io.Copy(tmp, src)
	if err != nil {
		return nil, toAPIError(err)
	}
	if opt.verify != nil {
		if apiErr := opt.verify(); apiErr != nil {
			return nil, apiErr
		}
	}
	return q.publish(obj, opt, func() *apiError {
		old := int64(0)
		if drive.Tracked() {
			old = drive.Size(obj.rpath)
		}
		if err := drive.Claim(size - old); err != nil {
			return toAPIError(err)
		}
		if _, err := tmp.Seek(0, io.SeekStart); err != nil {
			drive.Claim(old - size)
			return toAPIError(err)
		}
		if err := fsa.WriteStream(obj.rpath, tmp, 0775); err != nil {
			drive.Claim(old - size)
			return toAPIError(err)
		}
		return nil
	})
}

// copySource reads the bucket and key of x-amz-copy-source.
func copySource(header string) (string, string, *apiError) {
	//A query (?versionId=...) may follow; a ? in a key arrives encoded
	if i := strings.Index(header, "?"); i >= 0 {
		header = header[:i]
	}
	decoded, err := url.PathUnescape(header)
	if err != nil {
		return "", "", errInvalidArgument.with("x-amz-copy-source is not correctly encoded.")
	}
	bucket, key, ok := strings.Cut(strings.TrimPrefix(decoded, "/"), "/")
	if !ok || bucket == "" || key == "" {
		return "", "", errInvalidArgument.with("Copy Source must mention the source bucket and key: sourcebucket/sourcekey.")
	}
	return bucket, key, nil
}

// copyConditions checks the x-amz-copy-source-if-* headers.
func copyConditions(r *http.Request, etag string, modTime time.Time) *apiError {
	trim := func(s string) string { return strings.Trim(strings.TrimSpace(s), `"`) }
	if match := r.Header.Get("X-Amz-Copy-Source-If-Match"); match != "" && trim(match) != etag && trim(match) != "*" {
		return errPreconditionFailed
	}
	if none := r.Header.Get("X-Amz-Copy-Source-If-None-Match"); none != "" && (trim(none) == etag || trim(none) == "*") {
		return errPreconditionFailed
	}
	if since := r.Header.Get("X-Amz-Copy-Source-If-Unmodified-Since"); since != "" {
		if t, err := http.ParseTime(since); err == nil && modTime.Truncate(time.Second).After(t) {
			return errPreconditionFailed
		}
	}
	if since := r.Header.Get("X-Amz-Copy-Source-If-Modified-Since"); since != "" {
		if t, err := http.ParseTime(since); err == nil && !modTime.Truncate(time.Second).After(t) {
			return errPreconditionFailed
		}
	}
	return nil
}

// copySourceObject is the source of a copy, checked against the
// x-amz-copy-source-if-* conditions and opened with its key.
type copySourceObject struct {
	obj     *object
	info    os.FileInfo
	meta    *objectMeta
	dataKey []byte //Of an encrypted source
	etag    string
}

// sourceObject resolves and checks the source of a copy.
func (q *request) sourceObject() (*copySourceObject, *apiError) {
	srcBucket, srcKey, apiErr := copySource(q.r.Header.Get("X-Amz-Copy-Source"))
	if apiErr != nil {
		return nil, apiErr
	}
	obj, apiErr := q.resolve(srcBucket, srcKey, false)
	if apiErr != nil {
		return nil, apiErr
	}
	info, err := obj.fsh.FileSystemAbstraction.Stat(obj.rpath)
	if err != nil || info.IsDir() != obj.folder {
		return nil, errNoSuchKey
	}
	src := &copySourceObject{obj: obj, info: info, etag: emptyMD5}
	if !obj.folder {
		src.meta = q.s.loadMeta(obj.fsh, q.username, obj.subpath, info, true)
		src.etag = etagOf(obj.fsh, q.username, obj.subpath, info, src.meta)
	}
	if apiErr := copyConditions(q.r, src.etag, info.ModTime()); apiErr != nil {
		return nil, apiErr
	}
	customer, apiErr := q.customerKey(sseCopyHeader)
	if apiErr != nil {
		return nil, apiErr
	}
	if src.dataKey, apiErr = objectDataKey(src.meta, customer); apiErr != nil {
		return nil, apiErr
	}
	return src, nil
}

// size is the size of what is copied: the plain data of an encrypted source.
func (c *copySourceObject) size() int64 {
	return c.meta.contentSize(c.info)
}

// copyObject answers PUT with x-amz-copy-source.
func (q *request) copyObject(bucket, key string) {
	dst, apiErr := q.resolve(bucket, key, true)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	src, apiErr := q.sourceObject()
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	customer, apiErr := q.customerKey(sseHeader)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	//Drain the (empty) body, so its signature is checked
	if _, apiErr := readAll(q.r, q.auth, maxXMLBody); apiErr != nil {
		q.fail(apiErr)
		return
	}

	if src.obj.folder || dst.folder {
		if !src.obj.folder || !dst.folder {
			q.fail(errInvalidRequest.with("A folder can only be copied to another folder key ending with a slash."))
			return
		}
		if apiErr := q.makeFolder(dst); apiErr != nil {
			q.fail(apiErr)
			return
		}
		q.writeXML(http.StatusOK, copyObjectResult{Xmlns: s3Namespace, LastModified: xmlTime(time.Now()), ETag: `"` + emptyMD5 + `"`})
		return
	}

	directive := strings.ToUpper(strings.TrimSpace(q.r.Header.Get("X-Amz-Metadata-Directive")))
	if directive == "" {
		directive = "COPY"
	}
	if directive != "COPY" && directive != "REPLACE" {
		q.fail(errInvalidArgument.with("Unknown metadata directive."))
		return
	}
	headers := map[string]string(nil)
	if directive == "REPLACE" {
		if headers, apiErr = metadataFromRequest(q.r.Header); apiErr != nil {
			q.fail(apiErr)
			return
		}
	} else if src.meta != nil {
		headers = src.meta.Headers
	}
	class, apiErr := storageClassFrom(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	conds, apiErr := writeConditions(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}

	if src.obj.fsh.UUID == dst.fsh.UUID && src.obj.rpath == dst.rpath {
		//Clients copy an object onto itself to change its metadata, storage
		//class or encryption
		encryption := src.dataKey != nil || customer != nil
		newClass := class
		if newClass == "" {
			newClass = storageClass
		}
		if directive != "REPLACE" && newClass == src.meta.class() && !encryption {
			q.fail(errInvalidRequest.with("This copy request is illegal because it is trying to copy an object to itself without changing the object's metadata, storage class, website redirect location or encryption attributes."))
			return
		}
		if !encryption {
			q.replaceMetadata(dst, src, headers, class, conds)
			return
		}
	}

	algorithm := strings.ToLower(strings.TrimSpace(q.r.Header.Get("X-Amz-Checksum-Algorithm")))
	switch {
	case algorithm != "" && !validChecksumAlgorithm(algorithm):
		q.fail(errInvalidRequest.with("Checksum algorithm provided is unsupported."))
		return
	case algorithm == "" && src.meta.checksum() != nil && src.meta.Checksum.Type == checksumFullObject:
		algorithm = src.meta.Checksum.Algorithm
	case algorithm == "":
		algorithm = defaultChecksum
	}

	content, _, err := q.openContent(src.obj, src.info, src.meta, src.dataKey)
	if err != nil {
		q.fail(err)
		return
	}
	defer content.Close()
	size := src.size()
	plainMD5, checksum := md5.New(), newChecksum(algorithm)
	counted := &countingReader{r: io.TeeReader(io.TeeReader(content, plainMD5), checksum)}
	var stream io.Reader = counted
	declared := size
	var dataKey []byte
	storedMD5 := md5.New()
	if customer != nil {
		dataKey = newDataKey()
		encrypter, err := newSSEEncrypter(counted, dataKey, 0)
		if err != nil {
			q.fail(err)
			return
		}
		stream = io.TeeReader(encrypter, storedMD5)
		declared = sseStoredSize(size)
	}
	meta, apiErr := q.writeObject(dst, stream, writeOptions{
		declared:   declared,
		conditions: conds,
		verify: func() *apiError {
			if counted.n != size {
				return errInternal.with("The source file changed while it was being copied.")
			}
			return nil
		},
		meta: func() (*objectMeta, *apiError) {
			meta := &objectMeta{
				ETag:     hex.EncodeToString(plainMD5.Sum(nil)),
				Headers:  headers,
				Class:    class,
				Checksum: &checksumValue{Algorithm: algorithm, Type: checksumFullObject, Value: base64.StdEncoding.EncodeToString(checksum.Sum(nil))},
			}
			if customer != nil {
				sealed, err := sealDataKey(customer, dataKey)
				if err != nil {
					return nil, toAPIError(err)
				}
				meta.ETag = hex.EncodeToString(storedMD5.Sum(nil))
				meta.SSE = &sseMeta{Key: sealed, Size: size}
			}
			return meta, nil
		},
	})
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	modTime := time.Now()
	if info, err := dst.fsh.FileSystemAbstraction.Stat(dst.rpath); err == nil {
		modTime = info.ModTime()
	}
	customer.writeHeaders(q.w.Header())
	if class != "" {
		q.w.Header().Set("X-Amz-Storage-Class", class)
	}
	q.writeXML(http.StatusOK, copyResult(modTime, meta))
}

// copyResult is the body answering a copy.
func copyResult(modTime time.Time, meta *objectMeta) copyObjectResult {
	result := copyObjectResult{Xmlns: s3Namespace, LastModified: xmlTime(modTime), ETag: `"` + meta.ETag + `"`}
	if c := meta.checksum(); c != nil {
		result.set(c.Algorithm, c.headerValue())
		result.ChecksumType = c.Type
	}
	return result
}

// replaceMetadata answers a copy of an object onto itself that only
// changes its metadata or storage class: the file stays as it is.
func (q *request) replaceMetadata(obj *object, src *copySourceObject, headers map[string]string, class string, conds *conditions) {
	unlock := q.s.locks.lock(obj.fsh.UUID + "\x00" + obj.rpath)
	defer unlock()
	if apiErr := q.checkConditions(conds, obj); apiErr != nil {
		q.fail(apiErr)
		return
	}
	info, err := obj.fsh.FileSystemAbstraction.Stat(obj.rpath)
	if err != nil || info.Size() != src.info.Size() || !info.ModTime().Equal(src.info.ModTime()) {
		q.fail(errInternal.with("The object changed while its metadata was replaced."))
		return
	}
	meta := objectMeta{ETag: src.etag}
	if src.meta != nil {
		meta = *src.meta
	}
	meta.Headers, meta.Class = headers, class
	if err := q.s.saveMeta(obj.fsh, q.username, obj.subpath, obj.rpath, &meta); err != nil {
		q.fail(err)
		return
	}
	q.wrote = true
	if class != "" {
		q.w.Header().Set("X-Amz-Storage-Class", class)
	}
	q.writeXML(http.StatusOK, copyResult(info.ModTime(), &meta))
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(b []byte) (int, error) {
	n, err := c.r.Read(b)
	c.n += int64(n)
	return n, err
}

// deleteObject answers DELETE of an object. Deleting what does not exist
// succeeds, as in S3.
func (q *request) deleteObject(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, true)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	if apiErr := q.remove(obj); apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.w.WriteHeader(http.StatusNoContent)
}

// remove deletes one object: a file goes to the trash bin if the server is
// set up so, a folder marker only removes a folder that is empty.
func (q *request) remove(obj *object) *apiError {
	fsa := obj.fsh.FileSystemAbstraction
	info, err := fsa.Stat(obj.rpath)
	if err != nil || info.IsDir() != obj.folder {
		return nil
	}
	q.wrote = true
	if obj.folder {
		entries, err := fsa.ReadDir(obj.rpath)
		if err != nil {
			return toAPIError(err)
		}
		for _, entry := range entries {
			if !hiddenName(entry.Name(), false) {
				//S3 leaves the other keys of the prefix alone
				return nil
			}
		}
		return toAPIError(fsa.RemoveAll(obj.rpath))
	}
	unlock := q.s.locks.lock(obj.fsh.UUID + "\x00" + obj.rpath)
	defer unlock()
	if trash := q.s.cfg.Trash; trash != nil {
		err := trash(obj.fsh, "/"+obj.subpath, obj.rpath, q.username)
		switch {
		case err == nil:
			q.s.dropMeta(obj.fsh, q.username, obj.subpath)
			return nil
		case errors.Is(err, ErrTrashFull):
			return errTrashFull
		case !errors.Is(err, ErrTrashUnsupported):
			return toAPIError(err)
		}
	}
	if err := quotafs.For(obj.fsh, q.quota).Remove(obj.rpath); err != nil {
		return toAPIError(err)
	}
	q.s.dropMeta(obj.fsh, q.username, obj.subpath)
	return nil
}

// deleteObjects answers POST /bucket?delete, up to 1000 keys at once.
func (q *request) deleteObjects(bucket string) {
	b, apiErr := q.bucket(bucket)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	body, apiErr := readAll(q.r, q.auth, maxXMLBody)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	var req deleteRequest
	if err := xml.Unmarshal(body, &req); err != nil {
		q.fail(errMalformedXML)
		return
	}
	if len(req.Objects) > 1000 {
		q.fail(errMalformedXML.with("A delete request holds 1000 keys at most."))
		return
	}
	result := deleteResult{Xmlns: s3Namespace, Deleted: []deletedEntry{}, Errors: []deleteErrorEntry{}}
	for _, item := range req.Objects {
		obj, apiErr := q.resolveIn(b, item.Key, true)
		if apiErr == nil {
			apiErr = q.remove(obj)
		}
		if apiErr != nil {
			result.Errors = append(result.Errors, deleteErrorEntry{Key: item.Key, Code: apiErr.Code, Message: apiErr.Message})
			continue
		}
		if !req.Quiet {
			result.Deleted = append(result.Deleted, deletedEntry{Key: item.Key})
		}
	}
	q.writeXML(http.StatusOK, result)
}

/*
	Reading with random access
*/

// openSeeker opens a file to serve it with ranges. Drives that cannot open
// files get a reader that streams and skips forward, reopening the stream
// to go back.
func openSeeker(fsh *filesystem.FileSystemHandler, rpath string, size int64) (io.ReadSeekCloser, error) {
	fsa := fsh.FileSystemAbstraction
	if !fsh.RequireBuffer {
		if f, err := fsa.Open(rpath); err == nil {
			return f, nil
		}
	}
	return &streamSeeker{open: func() (io.ReadCloser, error) { return fsa.ReadStream(rpath) }, size: size}, nil
}

type streamSeeker struct {
	open  func() (io.ReadCloser, error)
	size  int64
	pos   int64 //Where the next Read starts
	rc    io.ReadCloser
	rcPos int64 //Where rc is
}

func (s *streamSeeker) Read(b []byte) (int, error) {
	if s.pos >= s.size {
		return 0, io.EOF
	}
	if s.rc != nil && s.rcPos > s.pos {
		s.rc.Close()
		s.rc = nil
	}
	if s.rc == nil {
		rc, err := s.open()
		if err != nil {
			return 0, err
		}
		s.rc, s.rcPos = rc, 0
	}
	if skip := s.pos - s.rcPos; skip > 0 {
		n, err := io.CopyN(io.Discard, s.rc, skip)
		s.rcPos += n
		if err != nil {
			return 0, err
		}
	}
	n, err := s.rc.Read(b)
	s.pos += int64(n)
	s.rcPos += int64(n)
	return n, err
}

func (s *streamSeeker) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekStart:
	case io.SeekCurrent:
		offset += s.pos
	case io.SeekEnd:
		offset += s.size
	default:
		return 0, errors.New("s3server: invalid whence")
	}
	if offset < 0 {
		return 0, errors.New("s3server: negative position")
	}
	s.pos = offset
	return offset, nil
}

func (s *streamSeeker) Close() error {
	if s.rc != nil {
		return s.rc.Close()
	}
	return nil
}

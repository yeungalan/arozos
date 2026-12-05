package s3server

import (
	"crypto/md5"
	"crypto/rand"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"imuslab.com/arozos/mod/filesystem"
	"imuslab.com/arozos/mod/filesystem/arozfs"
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
*/

const (
	stagingFolder = metadataFolder + "/.s3upload"
	maxXMLBody    = 2 << 20
)

var errPreconditionFailed = &apiError{"PreconditionFailed", "At least one of the preconditions you specified did not hold.", http.StatusPreconditionFailed}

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

	h.Set("ETag", `"`+q.s.etags.get(obj.fsh, q.username, key, info)+`"`)
	h.Set("Content-Type", contentType(key))
	h.Set("Accept-Ranges", "bytes")
	query := q.r.URL.Query()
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

	content, err := openSeeker(obj.fsh, obj.rpath, info.Size())
	if err != nil {
		q.fail(err)
		return
	}
	defer content.Close()
	//Ranges and conditional requests (If-Match, If-None-Match, ...)
	http.ServeContent(q.w, q.r, "", info.ModTime(), content)
}

// putObject answers PUT of an object.
func (q *request) putObject(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, true)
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

	if apiErr := q.writeObject(obj, p, p.declared, p.verify); apiErr != nil {
		q.fail(apiErr)
		return
	}
	etag := p.etag()
	if info, err := obj.fsh.FileSystemAbstraction.Stat(obj.rpath); err == nil {
		q.s.etags.put(obj.fsh, q.username, key, info, etag)
	}
	q.w.Header().Set("ETag", `"`+etag+`"`)
	if name, value := p.checksumHeader(); name != "" {
		q.w.Header().Set(name, value)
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

// writeObject stores what src delivers as obj. verify, if set, runs once src
// is drained, and the object is only published if it returns nil. declared
// is the size the client announced, -1 if unknown.
func (q *request) writeObject(obj *object, src io.Reader, declared int64, verify func() *apiError) *apiError {
	fsa := obj.fsh.FileSystemAbstraction
	if apiErr := q.checkParents(obj); apiErr != nil {
		return apiErr
	}
	if info, err := fsa.Stat(obj.rpath); err == nil && info.IsDir() {
		return errObjectIsFolder
	}
	drive := quotafs.For(obj.fsh, q.quota)
	if drive.Tracked() && declared > 0 {
		//Refuse up front what cannot fit, rather than after the upload
		old := int64(0)
		if info, err := fsa.Stat(obj.rpath); err == nil {
			old = info.Size()
		}
		if !drive.HaveSpace(declared - old) {
			return errQuotaExceeded
		}
	}
	parent := path.Dir(obj.subpath)
	if parent == "." {
		parent = ""
	}
	parentRpath, err := q.realPath(obj.fsh, parent)
	if err != nil {
		return errInvalidArgument
	}
	if err := fsa.MkdirAll(parentRpath, 0775); err != nil {
		return toAPIError(err)
	}
	q.wrote = true
	if obj.fsh.RequireBuffer {
		return q.writeBuffered(obj, drive, src, verify)
	}
	return q.writeInPlace(obj, drive, parent, src, verify)
}

// writeInPlace writes to a temporary file on the drive and renames it over
// the target.
func (q *request) writeInPlace(obj *object, drive quotafs.Drive, parent string, src io.Reader, verify func() *apiError) *apiError {
	fsa := obj.fsh.FileSystemAbstraction
	stageKey := strings.TrimPrefix(parent+"/"+stagingFolder, "/")
	stageRpath, err := q.realPath(obj.fsh, stageKey)
	if err != nil {
		return errInvalidArgument
	}
	tmpRpath, err := q.realPath(obj.fsh, stageKey+"/"+randomName())
	if err != nil {
		return errInvalidArgument
	}
	defer q.cleanStaging(obj.fsh, parent, stageRpath)

	//The file it replaces is counted already: only growth past it is claimed
	replaced := int64(0)
	if info, err := fsa.Stat(obj.rpath); err == nil && !info.IsDir() {
		replaced = info.Size()
	}

	var f arozfs.File
	for attempt := 0; attempt < 2; attempt++ {
		//Another upload may remove the empty staging folder in between
		if err = fsa.MkdirAll(stageRpath, 0775); err != nil {
			break
		}
		if f, err = fsa.OpenFile(tmpRpath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0775); err == nil {
			break
		}
	}
	if err != nil {
		return toAPIError(err)
	}
	w := &quotaWriter{w: f, drive: drive, allowance: replaced}
	_, err = io.Copy(w, src)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	fail := func(apiErr *apiError) *apiError {
		fsa.Remove(tmpRpath)
		drive.Claim(-w.claimed)
		return apiErr
	}
	if err != nil {
		return fail(toAPIError(err))
	}
	if verify != nil {
		if apiErr := verify(); apiErr != nil {
			return fail(apiErr)
		}
	}

	if err := fsa.Rename(tmpRpath, obj.rpath); err != nil {
		//Not every drive replaces a file on rename
		if fsa.FileExists(obj.rpath) && fsa.Remove(obj.rpath) == nil {
			err = fsa.Rename(tmpRpath, obj.rpath)
		}
		if err != nil {
			return fail(toAPIError(err))
		}
	}
	if w.written < replaced {
		drive.Claim(w.written - replaced)
	}
	return nil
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
func (q *request) cleanStaging(fsh *filesystem.FileSystemHandler, parent, stageRpath string) {
	if arozfs.IsNetworkDrive(fsh.Filesystem) || fsh.RequireBuffer {
		return
	}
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
func (q *request) writeBuffered(obj *object, drive quotafs.Drive, src io.Reader, verify func() *apiError) *apiError {
	fsa := obj.fsh.FileSystemAbstraction
	bufferDir := q.s.uploads.bufferDir()
	if err := os.MkdirAll(bufferDir, 0700); err != nil {
		return toAPIError(err)
	}
	tmp, err := os.CreateTemp(bufferDir, "put-*")
	if err != nil {
		return toAPIError(err)
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	size, err := io.Copy(tmp, src)
	if err != nil {
		return toAPIError(err)
	}
	if verify != nil {
		if apiErr := verify(); apiErr != nil {
			return apiErr
		}
	}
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

// sourceObject resolves and checks the source of a copy.
func (q *request) sourceObject() (*object, os.FileInfo, *apiError) {
	srcBucket, srcKey, apiErr := copySource(q.r.Header.Get("X-Amz-Copy-Source"))
	if apiErr != nil {
		return nil, nil, apiErr
	}
	src, apiErr := q.resolve(srcBucket, srcKey, false)
	if apiErr != nil {
		return nil, nil, apiErr
	}
	info, err := src.fsh.FileSystemAbstraction.Stat(src.rpath)
	if err != nil || info.IsDir() != src.folder {
		return nil, nil, errNoSuchKey
	}
	etag := q.s.etags.get(src.fsh, q.username, srcKey, info)
	if apiErr := copyConditions(q.r, etag, info.ModTime()); apiErr != nil {
		return nil, nil, apiErr
	}
	return src, info, nil
}

// copyObject answers PUT with x-amz-copy-source.
func (q *request) copyObject(bucket, key string) {
	dst, apiErr := q.resolve(bucket, key, true)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	src, info, apiErr := q.sourceObject()
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	//Drain the (empty) body, so its signature is checked
	if _, apiErr := readAll(q.r, q.auth, maxXMLBody); apiErr != nil {
		q.fail(apiErr)
		return
	}

	if src.folder || dst.folder {
		if !src.folder || !dst.folder {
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

	if src.fsh.UUID == dst.fsh.UUID && src.rpath == dst.rpath {
		//Clients copy an object onto itself to change its metadata, which
		//the file system does not keep
		if !strings.EqualFold(q.r.Header.Get("X-Amz-Metadata-Directive"), "REPLACE") {
			q.fail(errInvalidRequest.with("This copy request is illegal because it is trying to copy an object to itself without changing the object's metadata, storage class, website redirect location or encryption attributes."))
			return
		}
		q.writeXML(http.StatusOK, copyObjectResult{
			Xmlns:        s3Namespace,
			LastModified: xmlTime(info.ModTime()),
			ETag:         `"` + q.s.etags.get(src.fsh, q.username, src.key, info) + `"`,
		})
		return
	}

	reader, err := src.fsh.FileSystemAbstraction.ReadStream(src.rpath)
	if err != nil {
		q.fail(err)
		return
	}
	defer reader.Close()
	hasher := md5.New()
	counted := &countingReader{r: io.TeeReader(reader, hasher)}
	apiErr = q.writeObject(dst, counted, info.Size(), func() *apiError {
		if counted.n != info.Size() {
			return errInternal.with("The source file changed while it was being copied.")
		}
		return nil
	})
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	etag := hex.EncodeToString(hasher.Sum(nil))
	modTime := time.Now()
	if newInfo, err := dst.fsh.FileSystemAbstraction.Stat(dst.rpath); err == nil {
		q.s.etags.put(dst.fsh, q.username, key, newInfo, etag)
		modTime = newInfo.ModTime()
	}
	q.writeXML(http.StatusOK, copyObjectResult{Xmlns: s3Namespace, LastModified: xmlTime(modTime), ETag: `"` + etag + `"`})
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
	if trash := q.s.cfg.Trash; trash != nil {
		err := trash(obj.fsh, "/"+obj.subpath, obj.rpath, q.username)
		switch {
		case err == nil:
			return nil
		case errors.Is(err, ErrTrashFull):
			return errTrashFull
		case !errors.Is(err, ErrTrashUnsupported):
			return toAPIError(err)
		}
	}
	return toAPIError(quotafs.For(obj.fsh, q.quota).Remove(obj.rpath))
}

// deleteObjects answers POST /bucket?delete, up to 1000 keys at once.
func (q *request) deleteObjects(bucket string) {
	if _, apiErr := q.drive(bucket); apiErr != nil {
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
		obj, apiErr := q.resolve(bucket, item.Key, true)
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

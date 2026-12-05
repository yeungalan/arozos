package s3server

import (
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"imuslab.com/arozos/mod/filesystem"
)

/*
	bucket.go

	Buckets are the drives of the user: a bucket is named after a drive id
	(user, tmp, the ids an administrator gave in Storage Pools), and keys are
	paths inside the drive. Buckets cannot be made or removed over S3.
*/

const (
	maxKeyLength = 1024
	//Folders ArozOS keeps for itself, never shown or written over S3
	metadataFolder = ".metadata"
	trashFolder    = ".trash"
)

// drive finds the drive a bucket names. Drive ids are matched exactly, then
// without regard to case, as many S3 tools lower case bucket names.
func (q *request) drive(bucket string) (*filesystem.FileSystemHandler, *apiError) {
	if bucket == "" || strings.ContainsAny(bucket, "/\\:") {
		return nil, errInvalidBucketName
	}
	var match *filesystem.FileSystemHandler
	for _, fsh := range q.access.GetAllFileSystemHandler() {
		if fsh == nil || fsh.Closed || fsh.FileSystemAbstraction == nil {
			continue
		}
		if fsh.UUID == bucket {
			match = fsh
			break
		}
		if match == nil && strings.EqualFold(fsh.UUID, bucket) {
			match = fsh
		}
	}
	if match == nil {
		return nil, errNoSuchBucket
	}
	if !q.access.CanRead(match.UUID + ":/") {
		return nil, errAccessDenied
	}
	return match, nil
}

// object is a key resolved to a place on a drive.
type object struct {
	fsh     *filesystem.FileSystemHandler
	bucket  string
	key     string
	subpath string //The key without a trailing slash
	vpath   string //drive:/subpath
	rpath   string
	folder  bool //The key ends with a slash: a folder marker
}

// validateKey refuses keys a file system cannot hold, and the folders that
// belong to ArozOS.
func validateKey(key string) *apiError {
	if len(key) > maxKeyLength {
		return errKeyTooLong
	}
	if key == "" || strings.ContainsAny(key, "\x00\\") {
		return errInvalidArgument.with("Object keys cannot be empty or hold backslashes or NUL characters.")
	}
	segments := strings.Split(strings.TrimSuffix(key, "/"), "/")
	for i, segment := range segments {
		switch {
		case segment == "", segment == ".", segment == "..":
			return errInvalidArgument.with("Object keys cannot hold empty, . or .. path segments, as keys are paths of files.")
		case segment == metadataFolder, i == 0 && segment == trashFolder:
			return errAccessDenied.with("This folder belongs to ArozOS.")
		}
	}
	return nil
}

// hiddenName tells whether a folder entry is kept out of listings.
func hiddenName(name string, atRoot bool) bool {
	return name == metadataFolder || (atRoot && name == trashFolder)
}

// resolve checks a key and the access of the user to it.
func (q *request) resolve(bucket, key string, write bool) (*object, *apiError) {
	fsh, apiErr := q.drive(bucket)
	if apiErr != nil {
		return nil, apiErr
	}
	if apiErr := validateKey(key); apiErr != nil {
		return nil, apiErr
	}
	obj := &object{
		fsh:     fsh,
		bucket:  bucket,
		key:     key,
		subpath: strings.TrimSuffix(key, "/"),
		folder:  strings.HasSuffix(key, "/"),
	}
	obj.vpath = fsh.UUID + ":/" + obj.subpath
	if !q.access.CanRead(obj.vpath) {
		return nil, errAccessDenied
	}
	if write {
		if apiErr := q.writable(fsh, obj.vpath); apiErr != nil {
			return nil, apiErr
		}
	}
	rpath, err := fsh.FileSystemAbstraction.VirtualPathToRealPath(obj.vpath, q.username)
	if err != nil {
		return nil, errInvalidArgument.with("This key cannot be stored on the drive.")
	}
	obj.rpath = rpath
	return obj, nil
}

// writable tells whether the user may change a path.
func (q *request) writable(fsh *filesystem.FileSystemHandler, vpath string) *apiError {
	if q.readOnly {
		return errReadOnly
	}
	if fsh.ReadOnly || !q.access.CanWrite(vpath) {
		return errAccessDenied
	}
	return nil
}

// rootPath is the real path of a folder of the drive, "" for its root.
func (q *request) realPath(fsh *filesystem.FileSystemHandler, folderKey string) (string, error) {
	return fsh.FileSystemAbstraction.VirtualPathToRealPath(fsh.UUID+":/"+strings.TrimSuffix(folderKey, "/"), q.username)
}

// listBuckets answers GET /.
func (q *request) listBuckets() {
	result := listAllMyBucketsResult{Xmlns: s3Namespace, Owner: q.owner(), Buckets: []bucketEntry{}}
	for _, fsh := range q.access.GetAllFileSystemHandler() {
		if fsh == nil || fsh.Closed || fsh.FileSystemAbstraction == nil || !q.access.CanRead(fsh.UUID+":/") {
			continue
		}
		created := time.Unix(fsh.InitiationTime, 0)
		if fsh.InitiationTime <= 0 {
			created = time.Unix(0, 0)
		}
		result.Buckets = append(result.Buckets, bucketEntry{Name: fsh.UUID, CreationDate: xmlTime(created)})
	}
	q.writeXML(http.StatusOK, result)
}

// headBucket answers HEAD /bucket.
func (q *request) headBucket(bucket string) {
	if _, apiErr := q.drive(bucket); apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.w.Header().Set("X-Amz-Bucket-Region", q.s.cfg.Region)
	q.w.WriteHeader(http.StatusOK)
}

// createBucket answers PUT /bucket: drives exist already or not at all.
func (q *request) createBucket(bucket string) {
	if _, apiErr := q.drive(bucket); apiErr == nil {
		q.fail(errBucketExists)
		return
	}
	q.fail(errBucketNotCreatable)
}

// getBucket answers GET /bucket and its sub resources.
func (q *request) getBucket(bucket string, query url.Values, has func(string) bool) {
	if _, apiErr := q.drive(bucket); apiErr != nil {
		q.fail(apiErr)
		return
	}
	switch {
	case has("location"):
		region := q.s.cfg.Region
		if region == DefaultRegion {
			//How Amazon answers for its first region
			region = ""
		}
		q.writeXML(http.StatusOK, locationConstraint{Xmlns: s3Namespace, Region: region})
	case has("versioning"):
		q.writeXML(http.StatusOK, versioningConfiguration{Xmlns: s3Namespace})
	case has("acl"):
		q.writeXML(http.StatusOK, q.fullControl())
	case has("uploads"):
		q.listMultipartUploads(bucket, query)
	case has("policy"):
		q.fail(errNoSuchBucketPolicy)
	case has("cors"):
		q.fail(errNoSuchCORS)
	case has("lifecycle"):
		q.fail(errNoSuchLifecycle)
	case has("tagging"):
		q.fail(errNoSuchTagSet)
	case has("website"):
		q.fail(errNoSuchWebsite)
	case has("encryption"):
		q.fail(errNoEncryption)
	case has("object-lock"):
		q.fail(errNoObjectLock)
	case has("logging"):
		q.writeXML(http.StatusOK, bucketLoggingStatus{Xmlns: s3Namespace})
	case has("notification"), has("replication"), has("accelerate"), has("requestPayment"),
		has("ownershipControls"), has("policyStatus"), has("analytics"), has("metrics"),
		has("inventory"), has("intelligent-tiering"), has("versions"):
		q.fail(errNotImplemented)
	case query.Get("list-type") == "2":
		q.listObjects(bucket, query, true)
	default:
		q.listObjects(bucket, query, false)
	}
}

// objectACL answers GET ?acl of an object.
func (q *request) objectACL(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, false)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	if _, err := obj.fsh.FileSystemAbstraction.Stat(obj.rpath); err != nil {
		q.fail(errNoSuchKey)
		return
	}
	q.writeXML(http.StatusOK, q.fullControl())
}

// fullControl is the only ACL there is: the owner may do everything their
// ArozOS access allows.
func (q *request) fullControl() accessControlPolicy {
	return accessControlPolicy{
		Xmlns: s3Namespace,
		Owner: q.owner(),
		Grants: []grant{{
			Grantee: grantee{
				XMLNS:       "http://www.w3.org/2001/XMLSchema-instance",
				Type:        "CanonicalUser",
				ID:          q.username,
				DisplayName: q.username,
			},
			Permission: "FULL_CONTROL",
		}},
	}
}

// parentFolders lists the folders above a key, nearest first: a/b/c gives
// a/b and a.
func parentFolders(subpath string) []string {
	parents := []string{}
	for dir := path.Dir(subpath); dir != "." && dir != "/" && dir != ""; dir = path.Dir(dir) {
		parents = append(parents, dir)
	}
	return parents
}

package s3server

import (
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
	"time"

	"imuslab.com/arozos/mod/filesystem"
)

/*
	bucket.go

	Buckets are the drives of the user: a bucket is named after a drive id
	(user, tmp, the ids an administrator gave in Storage Pools), and keys are
	paths inside the drive. Users can also make buckets of their own, which
	are folders in user:/Buckets named by the rules of S3. Drives cannot be
	made or removed over S3.
*/

const (
	maxKeyLength = 1024
	//Folders ArozOS keeps for itself, never shown or written over S3
	metadataFolder = ".metadata"
	trashFolder    = ".trash"
	//Where the buckets a user makes are kept, on their own drive
	userDrive        = "user"
	userBucketFolder = "Buckets"
)

// bucketRef is a bucket a request names: a drive, or a folder of the user
// drive made with CreateBucket.
type bucketRef struct {
	name   string //As the client wrote it
	fsh    *filesystem.FileSystemHandler
	prefix string //Folder of a user bucket on the drive, ending with a slash; "" for a drive
}

func (b *bucketRef) userBucket() bool { return b.prefix != "" }

// rootVpath is the virtual path of the top of the bucket.
func (b *bucketRef) rootVpath() string {
	return b.fsh.UUID + ":/" + strings.TrimSuffix(b.prefix, "/")
}

// validUserBucketName applies the naming rules of S3 (and R2) to a bucket
// a user makes: 3 to 63 lower case letters, digits and hyphens, starting
// and ending with a letter or digit, so that it is a valid host name too.
func validUserBucketName(name string) bool {
	if len(name) < 3 || len(name) > 63 {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		alnum := ('a' <= c && c <= 'z') || ('0' <= c && c <= '9')
		if !alnum && (c != '-' || i == 0 || i == len(name)-1) {
			return false
		}
	}
	return true
}

// findDrive finds the drive a bucket names. Drive ids are matched exactly,
// then without regard to case, as many S3 tools lower case bucket names.
func (q *request) findDrive(name string) *filesystem.FileSystemHandler {
	var match *filesystem.FileSystemHandler
	for _, fsh := range q.access.GetAllFileSystemHandler() {
		if fsh == nil || fsh.Closed || fsh.FileSystemAbstraction == nil {
			continue
		}
		if fsh.UUID == name {
			return fsh
		}
		if match == nil && strings.EqualFold(fsh.UUID, name) {
			match = fsh
		}
	}
	return match
}

// userBucketRef is where a user bucket of this name is, whether it exists
// or not; nil if the user has no drive of their own.
func (q *request) userBucketRef(name string) *bucketRef {
	for _, fsh := range q.access.GetAllFileSystemHandler() {
		if fsh != nil && !fsh.Closed && fsh.FileSystemAbstraction != nil && fsh.UUID == userDrive {
			return &bucketRef{name: name, fsh: fsh, prefix: userBucketFolder + "/" + name + "/"}
		}
	}
	return nil
}

// bucket finds the bucket a request names, and checks the user may read it.
func (q *request) bucket(name string) (*bucketRef, *apiError) {
	if name == "" || strings.ContainsAny(name, "/\\:") {
		return nil, errInvalidBucketName
	}
	if fsh := q.findDrive(name); fsh != nil {
		if !q.access.CanRead(fsh.UUID + ":/") {
			return nil, errAccessDenied
		}
		return &bucketRef{name: name, fsh: fsh}, nil
	}
	if !validUserBucketName(name) {
		return nil, errNoSuchBucket
	}
	b := q.userBucketRef(name)
	if b == nil {
		return nil, errNoSuchBucket
	}
	rpath, err := q.realPath(b.fsh, b.prefix)
	if err != nil {
		return nil, errNoSuchBucket
	}
	if info, err := b.fsh.FileSystemAbstraction.Stat(rpath); err != nil || !info.IsDir() {
		return nil, errNoSuchBucket
	}
	if !q.access.CanRead(b.rootVpath()) {
		return nil, errAccessDenied
	}
	return b, nil
}

// object is a key resolved to a place on a drive.
type object struct {
	b       *bucketRef
	fsh     *filesystem.FileSystemHandler
	bucket  string
	key     string
	subpath string //The path on the drive, without a trailing slash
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
	b, apiErr := q.bucket(bucket)
	if apiErr != nil {
		return nil, apiErr
	}
	return q.resolveIn(b, key, write)
}

// resolveIn resolves a key in a bucket already found.
func (q *request) resolveIn(b *bucketRef, key string, write bool) (*object, *apiError) {
	if apiErr := validateKey(key); apiErr != nil {
		return nil, apiErr
	}
	obj := &object{
		b:       b,
		fsh:     b.fsh,
		bucket:  b.name,
		key:     key,
		subpath: strings.TrimSuffix(b.prefix+key, "/"),
		folder:  strings.HasSuffix(key, "/"),
	}
	obj.vpath = b.fsh.UUID + ":/" + obj.subpath
	if !q.access.CanRead(obj.vpath) {
		return nil, errAccessDenied
	}
	if write {
		if apiErr := q.writable(b.fsh, obj.vpath); apiErr != nil {
			return nil, apiErr
		}
	}
	rpath, err := b.fsh.FileSystemAbstraction.VirtualPathToRealPath(obj.vpath, q.username)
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

// listBuckets answers GET /: the drives the user can read, then the
// buckets they made.
func (q *request) listBuckets() {
	result := listAllMyBucketsResult{Xmlns: s3Namespace, Owner: q.owner(), Buckets: []bucketEntry{}}
	drives := map[string]bool{}
	for _, fsh := range q.access.GetAllFileSystemHandler() {
		if fsh == nil || fsh.Closed || fsh.FileSystemAbstraction == nil {
			continue
		}
		drives[strings.ToLower(fsh.UUID)] = true
		if !q.access.CanRead(fsh.UUID + ":/") {
			continue
		}
		created := time.Unix(fsh.InitiationTime, 0)
		if fsh.InitiationTime <= 0 {
			created = time.Unix(0, 0)
		}
		result.Buckets = append(result.Buckets, bucketEntry{Name: fsh.UUID, CreationDate: xmlTime(created)})
	}
	for _, b := range q.userBuckets() {
		if drives[b.name] {
			continue
		}
		created := q.s.buckets.created(q.bucketID(b))
		if created.IsZero() {
			created = time.Unix(0, 0)
			if rpath, err := q.realPath(b.fsh, b.prefix); err == nil {
				if info, err := b.fsh.FileSystemAbstraction.Stat(rpath); err == nil {
					created = info.ModTime()
				}
			}
		}
		result.Buckets = append(result.Buckets, bucketEntry{Name: b.name, CreationDate: xmlTime(created)})
	}
	q.writeXML(http.StatusOK, result)
}

// userBuckets lists the buckets the user made.
func (q *request) userBuckets() []*bucketRef {
	probe := q.userBucketRef("x")
	if probe == nil || !q.access.CanRead(probe.fsh.UUID+":/"+userBucketFolder) {
		return nil
	}
	rpath, err := q.realPath(probe.fsh, userBucketFolder)
	if err != nil {
		return nil
	}
	entries, err := probe.fsh.FileSystemAbstraction.ReadDir(rpath)
	if err != nil {
		return nil
	}
	buckets := []*bucketRef{}
	for _, entry := range entries {
		if entry.IsDir() && validUserBucketName(entry.Name()) {
			buckets = append(buckets, q.userBucketRef(entry.Name()))
		}
	}
	sort.Slice(buckets, func(a, b int) bool { return buckets[a].name < buckets[b].name })
	return buckets
}

// UserBuckets lists the names of the buckets a user made, for the
// connection page.
func UserBuckets(access Access, username string) []string {
	q := &request{username: username, access: access}
	names := []string{}
	for _, b := range q.userBuckets() {
		if q.findDrive(b.name) == nil {
			names = append(names, b.name)
		}
	}
	return names
}

// headBucket answers HEAD /bucket.
func (q *request) headBucket(bucket string) {
	if _, apiErr := q.bucket(bucket); apiErr != nil {
		q.fail(apiErr)
		return
	}
	q.w.Header().Set("X-Amz-Bucket-Region", q.s.cfg.Region)
	q.w.WriteHeader(http.StatusOK)
}

// createBucket answers PUT /bucket: a drive exists already, any other name
// becomes a folder in user:/Buckets.
func (q *request) createBucket(name string) {
	//The body may name a location, which does not matter here
	if _, apiErr := readAll(q.r, q.auth, maxXMLBody); apiErr != nil {
		q.fail(apiErr)
		return
	}
	if fsh := q.findDrive(name); fsh != nil {
		if q.access.CanRead(fsh.UUID + ":/") {
			q.fail(errBucketExists)
		} else {
			q.fail(errBucketTaken)
		}
		return
	}
	if !validUserBucketName(name) {
		q.fail(errInvalidBucketName.with("Bucket names are 3 to 63 lower case letters, digits and hyphens, and start and end with a letter or digit."))
		return
	}
	b := q.userBucketRef(name)
	if b == nil {
		q.fail(errBucketNotCreatable)
		return
	}
	rpath, err := q.realPath(b.fsh, b.prefix)
	if err != nil {
		q.fail(errInvalidBucketName)
		return
	}
	fsa := b.fsh.FileSystemAbstraction
	if info, err := fsa.Stat(rpath); err == nil {
		if info.IsDir() {
			q.fail(errBucketExists)
		} else {
			q.fail(errBucketTaken)
		}
		return
	}
	if apiErr := q.writable(b.fsh, b.rootVpath()); apiErr != nil {
		q.fail(apiErr)
		return
	}
	if err := fsa.MkdirAll(rpath, 0775); err != nil {
		q.fail(err)
		return
	}
	q.s.buckets.update(q.bucketID(b), func(c *bucketConfig) {
		c.Bucket, c.Username, c.Drive, c.Prefix = b.name, q.username, b.fsh.UUID, b.prefix
		c.Created = q.s.cfg.Now().Unix()
	})
	q.w.Header().Set("Location", "/"+name)
	q.w.WriteHeader(http.StatusOK)
}

// deleteBucket answers DELETE /bucket: only an empty bucket the user made
// can go.
func (q *request) deleteBucket(name string) {
	b, apiErr := q.bucket(name)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	if !b.userBucket() {
		q.fail(errBucketNotDeletable)
		return
	}
	if apiErr := q.writable(b.fsh, b.rootVpath()); apiErr != nil {
		q.fail(apiErr)
		return
	}
	rpath, err := q.realPath(b.fsh, b.prefix)
	if err != nil {
		q.fail(errNoSuchBucket)
		return
	}
	fsa := b.fsh.FileSystemAbstraction
	//A user bucket is a folder, never the root of a drive
	if full, err := holdsFiles(fsa, rpath, false); err != nil || full {
		if err != nil {
			q.fail(err)
		} else {
			q.fail(errBucketNotEmpty)
		}
		return
	}
	if err := fsa.RemoveAll(rpath); err != nil {
		q.fail(err)
		return
	}
	q.s.buckets.remove(q.bucketID(b))
	for _, upload := range q.s.uploads.list(q.username, name) {
		q.s.uploads.mu.Lock()
		q.s.uploads.remove(upload.ID)
		q.s.uploads.mu.Unlock()
	}
	q.w.WriteHeader(http.StatusNoContent)
}

// holdsFiles tells whether a folder holds a file below it. Folders of S3
// exist only for the files in them, so a bucket left with empty folders
// once its objects are deleted counts as empty, as it would in S3.
func holdsFiles(fsa filesystem.FileSystemAbstraction, rpath string, atRoot bool) (bool, error) {
	entries, err := fsa.ReadDir(rpath)
	if err != nil {
		return false, err
	}
	for _, entry := range entries {
		if hiddenName(entry.Name(), atRoot) {
			continue
		}
		if !entry.IsDir() {
			return true, nil
		}
		if full, err := holdsFiles(fsa, path.Join(rpath, entry.Name()), false); err != nil || full {
			return true, err
		}
	}
	return false, nil
}

// getBucket answers GET /bucket and its sub resources.
func (q *request) getBucket(bucket string, query url.Values, has func(string) bool) {
	b, apiErr := q.bucket(bucket)
	if apiErr != nil {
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
		q.getBucketCors(b)
	case has("lifecycle"):
		q.getBucketLifecycle(b)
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
		q.listObjects(b, query, true)
	default:
		q.listObjects(b, query, false)
	}
}

// objectACL answers GET ?acl of an object.
func (q *request) objectACL(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, false)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	if info, err := obj.fsh.FileSystemAbstraction.Stat(obj.rpath); err != nil || info.IsDir() != obj.folder {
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

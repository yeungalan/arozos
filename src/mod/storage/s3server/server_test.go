package s3server

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	"imuslab.com/arozos/mod/filesystem"
	"imuslab.com/arozos/mod/filesystem/abstractions/localfs"
	"imuslab.com/arozos/mod/storage/quotafs"
)

/*
	End to end tests: the AWS SDK for Go, a real S3 client, against the
	server on local drives.
*/

// fakeAccess stands in for a user. levels holds "r" or "rw" per drive id.
type fakeAccess struct {
	fshs   []*filesystem.FileSystemHandler
	levels map[string]string
}

func (a *fakeAccess) level(vpath string) string {
	return a.levels[strings.SplitN(vpath, ":", 2)[0]]
}

func (a *fakeAccess) GetAllFileSystemHandler() []*filesystem.FileSystemHandler {
	results := []*filesystem.FileSystemHandler{}
	for _, fsh := range a.fshs {
		if a.levels[fsh.UUID] != "" {
			results = append(results, fsh)
		}
	}
	return results
}

func (a *fakeAccess) CanRead(vpath string) bool  { return a.level(vpath) != "" }
func (a *fakeAccess) CanWrite(vpath string) bool { return a.level(vpath) == "rw" }

// fakeQuota is a storage quota of limit bytes.
type fakeQuota struct {
	mu      sync.Mutex
	limit   int64
	used    int64
	recount int
}

func (q *fakeQuota) HaveSpace(size int64) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.used+size <= q.limit
}
func (q *fakeQuota) AllocateSpace(size int64) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.used += size
	return nil
}
func (q *fakeQuota) ReclaimSpace(size int64) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.used -= size
	return nil
}
func (q *fakeQuota) CalculateQuotaUsage() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.recount++
}

type testEnv struct {
	server  *Server
	http    *httptest.Server
	dirs    map[string]string //Drive id to folder on disk
	quota   *fakeQuota
	trashed []string
	auth    []string
	mu      sync.Mutex
}

const (
	testKey      = "AROZTESTKEY000000001"
	testSecret   = "testsecrettestsecrettestsecrettestsecret"
	readOnlyKey  = "AROZTESTKEY000000002"
	readOnlySecr = "readonlysecretreadonlysecretreadonlysecr"
)

// newTestEnv serves three drives to alice: media (read write), docs (read
// only) and user (her home folder, under a quota).
func newTestEnv(t *testing.T, tlsServer bool, configure func(*Config)) *testEnv {
	t.Helper()
	env := &testEnv{dirs: map[string]string{}, quota: &fakeQuota{limit: 1 << 30}}
	fshs := []*filesystem.FileSystemHandler{}
	for _, drive := range []struct{ id, hierarchy string }{{"media", "public"}, {"docs", "public"}, {"user", "user"}, {"stream", "public"}} {
		dir := t.TempDir()
		env.dirs[drive.id] = dir
		if drive.hierarchy == "user" {
			env.dirs[drive.id] = filepath.Join(dir, "users", "alice")
			os.MkdirAll(env.dirs[drive.id], 0755)
		}
		fshs = append(fshs, &filesystem.FileSystemHandler{
			Name:                  drive.id,
			UUID:                  drive.id,
			Hierarchy:             drive.hierarchy,
			Filesystem:            "ext4",
			FileSystemAbstraction: localfs.NewLocalFileSystemAbstraction(drive.id, dir, drive.hierarchy, false),
			//Stands in for the drives that only take whole streams
			RequireBuffer: drive.id == "stream",
		})
	}
	access := &fakeAccess{fshs: fshs, levels: map[string]string{"media": "rw", "docs": "r", "user": "rw", "stream": "rw"}}
	os.WriteFile(filepath.Join(env.dirs["docs"], "readme.txt"), []byte("read me"), 0644)

	cfg := &Config{
		StageDir: t.TempDir(),
		LookupKey: func(accessKey string) (*Credential, error) {
			switch accessKey {
			case testKey:
				return &Credential{AccessKey: testKey, Secret: testSecret, Username: "alice"}, nil
			case readOnlyKey:
				return &Credential{AccessKey: readOnlyKey, Secret: readOnlySecr, Username: "alice", ReadOnly: true}, nil
			}
			return nil, errors.New("no such key")
		},
		LookupUser: func(username string) (Access, quotafs.Quota, error) {
			if username != "alice" {
				return nil, nil, errors.New("no such user")
			}
			return access, env.quota, nil
		},
		LogAuth: func(username, remote string, ok bool) {
			env.mu.Lock()
			defer env.mu.Unlock()
			env.auth = append(env.auth, fmt.Sprintf("%s %v", username, ok))
		},
	}
	if configure != nil {
		configure(cfg)
	}
	server, err := New(cfg)
	if err != nil {
		t.Fatalf("New() = %v", err)
	}
	env.server = server
	if tlsServer {
		env.http = httptest.NewTLSServer(server)
	} else {
		env.http = httptest.NewServer(server)
	}
	t.Cleanup(func() {
		env.http.Close()
		server.Close()
	})
	return env
}

func (env *testEnv) client(accessKey, secret string) *s3.Client {
	return s3.New(s3.Options{
		Region:           "us-east-1",
		BaseEndpoint:     aws.String(env.http.URL),
		UsePathStyle:     true,
		Credentials:      credentials.NewStaticCredentialsProvider(accessKey, secret, ""),
		HTTPClient:       env.http.Client(),
		RetryMaxAttempts: 1,
	})
}

func errorCode(err error) string {
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) {
		return apiErr.ErrorCode()
	}
	if err != nil {
		return err.Error()
	}
	return ""
}

func put(t *testing.T, c *s3.Client, bucket, key string, data []byte) *s3.PutObjectOutput {
	t.Helper()
	out, err := c.PutObject(context.Background(), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), Body: bytes.NewReader(data)})
	if err != nil {
		t.Fatalf("PutObject(%s/%s) = %v", bucket, key, err)
	}
	return out
}

func get(t *testing.T, c *s3.Client, bucket, key string) []byte {
	t.Helper()
	out, err := c.GetObject(context.Background(), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
	if err != nil {
		t.Fatalf("GetObject(%s/%s) = %v", bucket, key, err)
	}
	defer out.Body.Close()
	data, err := io.ReadAll(out.Body)
	if err != nil {
		t.Fatalf("reading %s/%s: %v", bucket, key, err)
	}
	return data
}

func md5Hex(data []byte) string {
	sum := md5.Sum(data)
	return hex.EncodeToString(sum[:])
}

func TestListBuckets(t *testing.T) {
	env := newTestEnv(t, false, nil)
	out, err := env.client(testKey, testSecret).ListBuckets(context.Background(), &s3.ListBucketsInput{})
	if err != nil {
		t.Fatalf("ListBuckets() = %v", err)
	}
	names := []string{}
	for _, b := range out.Buckets {
		names = append(names, aws.ToString(b.Name))
	}
	sort.Strings(names)
	if strings.Join(names, ",") != "docs,media,stream,user" {
		t.Fatalf("buckets = %v, want docs, media, stream and user", names)
	}
}

func TestPutGetRoundTrip(t *testing.T) {
	for _, tlsServer := range []bool{false, true} {
		t.Run(fmt.Sprintf("tls=%v", tlsServer), func(t *testing.T) {
			env := newTestEnv(t, tlsServer, nil)
			c := env.client(testKey, testSecret)
			data := bytes.Repeat([]byte("arozos s3 "), 5000)
			out := put(t, c, "media", "photos/2026/trip one.txt", data)
			if want := `"` + md5Hex(data) + `"`; aws.ToString(out.ETag) != want {
				t.Errorf("ETag = %s, want %s", aws.ToString(out.ETag), want)
			}
			onDisk, err := os.ReadFile(filepath.Join(env.dirs["media"], "photos", "2026", "trip one.txt"))
			if err != nil || !bytes.Equal(onDisk, data) {
				t.Fatalf("file on disk = %d bytes, %v; want the upload", len(onDisk), err)
			}
			if got := get(t, c, "media", "photos/2026/trip one.txt"); !bytes.Equal(got, data) {
				t.Fatalf("GetObject returned %d bytes, want %d", len(got), len(data))
			}
			head, err := c.HeadObject(context.Background(), &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("photos/2026/trip one.txt")})
			if err != nil {
				t.Fatalf("HeadObject() = %v", err)
			}
			if aws.ToInt64(head.ContentLength) != int64(len(data)) || aws.ToString(head.ETag) != aws.ToString(out.ETag) {
				t.Errorf("HeadObject = %d bytes, ETag %s", aws.ToInt64(head.ContentLength), aws.ToString(head.ETag))
			}
			if aws.ToString(head.ContentType) != "text/plain; charset=utf-8" {
				t.Errorf("Content-Type = %q", aws.ToString(head.ContentType))
			}
			//No staging leftovers next to the file, but its metadata
			if _, err := os.Stat(filepath.Join(env.dirs["media"], "photos", "2026", ".metadata", ".s3upload")); !os.IsNotExist(err) {
				t.Errorf("the staging folder was left behind: %v", err)
			}
			if _, err := os.Stat(filepath.Join(env.dirs["media"], "photos", "2026", ".metadata", ".s3meta", "trip one.txt")); err != nil {
				t.Errorf("the metadata of the object was not kept: %v", err)
			}
		})
	}
}

// TestUnseekableUploadUsesTrailer makes the SDK stream the body aws-chunked
// with a trailing checksum, as it does for streams it cannot rewind.
func TestUnseekableUploadUsesTrailer(t *testing.T) {
	env := newTestEnv(t, true, nil)
	c := env.client(testKey, testSecret)
	data := bytes.Repeat([]byte{1, 2, 3, 4, 5, 6, 7}, 300000)
	_, err := c.PutObject(context.Background(), &s3.PutObjectInput{
		Bucket:            aws.String("media"),
		Key:               aws.String("stream.bin"),
		Body:              struct{ io.Reader }{bytes.NewReader(data)},
		ContentLength:     aws.Int64(int64(len(data))),
		ChecksumAlgorithm: types.ChecksumAlgorithmCrc32,
	})
	if err != nil {
		t.Fatalf("PutObject() = %v", err)
	}
	if got := get(t, c, "media", "stream.bin"); !bytes.Equal(got, data) {
		t.Fatalf("GetObject returned %d bytes, want %d", len(got), len(data))
	}
}

func TestRangeRequest(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	put(t, c, "media", "abc.txt", []byte("abcdefghijklmnopqrstuvwxyz"))
	out, err := c.GetObject(context.Background(), &s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("abc.txt"), Range: aws.String("bytes=3-7")})
	if err != nil {
		t.Fatalf("GetObject() = %v", err)
	}
	defer out.Body.Close()
	data, _ := io.ReadAll(out.Body)
	if string(data) != "defgh" || aws.ToString(out.ContentRange) != "bytes 3-7/26" {
		t.Fatalf("range = %q (%s), want defgh", data, aws.ToString(out.ContentRange))
	}
}

func TestListObjects(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	keys := []string{"a.txt", "a-b.txt", "a/b.txt", "a/c/d.txt", "a0.txt", "b.txt", "z/y/x.txt", "space name.txt", "plus+sign.txt", "中文.txt"}
	for _, key := range keys {
		put(t, c, "media", key, []byte(key))
	}
	put(t, c, "media", "empty/", nil)
	os.MkdirAll(filepath.Join(env.dirs["media"], "a", ".metadata", ".cache"), 0755)

	all := append(append([]string{}, keys...), "empty/")
	sort.Strings(all)

	t.Run("everything, two keys a page", func(t *testing.T) {
		got := []string{}
		var token *string
		for page := 0; page < 20; page++ {
			out, err := c.ListObjectsV2(context.Background(), &s3.ListObjectsV2Input{Bucket: aws.String("media"), MaxKeys: aws.Int32(2), ContinuationToken: token})
			if err != nil {
				t.Fatalf("ListObjectsV2() = %v", err)
			}
			for _, obj := range out.Contents {
				got = append(got, aws.ToString(obj.Key))
			}
			if !aws.ToBool(out.IsTruncated) {
				break
			}
			token = out.NextContinuationToken
		}
		if strings.Join(got, "|") != strings.Join(all, "|") {
			t.Fatalf("listed\n%v\nwant\n%v", got, all)
		}
	})

	t.Run("one level", func(t *testing.T) {
		out, err := c.ListObjectsV2(context.Background(), &s3.ListObjectsV2Input{Bucket: aws.String("media"), Delimiter: aws.String("/"), Prefix: aws.String("a")})
		if err != nil {
			t.Fatalf("ListObjectsV2() = %v", err)
		}
		files, prefixes := []string{}, []string{}
		for _, obj := range out.Contents {
			files = append(files, aws.ToString(obj.Key))
		}
		for _, p := range out.CommonPrefixes {
			prefixes = append(prefixes, aws.ToString(p.Prefix))
		}
		if strings.Join(files, "|") != "a-b.txt|a.txt|a0.txt" || strings.Join(prefixes, "|") != "a/" {
			t.Fatalf("files %v, prefixes %v", files, prefixes)
		}
	})

	t.Run("inside a folder, V1 with markers", func(t *testing.T) {
		got := []string{}
		marker := ""
		for page := 0; page < 10; page++ {
			out, err := c.ListObjects(context.Background(), &s3.ListObjectsInput{Bucket: aws.String("media"), Prefix: aws.String("a/"), Delimiter: aws.String("/"), MaxKeys: aws.Int32(1), Marker: aws.String(marker)})
			if err != nil {
				t.Fatalf("ListObjects() = %v", err)
			}
			for _, obj := range out.Contents {
				got = append(got, aws.ToString(obj.Key))
			}
			for _, p := range out.CommonPrefixes {
				got = append(got, aws.ToString(p.Prefix))
			}
			if !aws.ToBool(out.IsTruncated) {
				break
			}
			marker = aws.ToString(out.NextMarker)
		}
		if strings.Join(got, "|") != "a/b.txt|a/c/" {
			t.Fatalf("listed %v, want a/b.txt and a/c/", got)
		}
	})

	t.Run("an empty folder is a marker", func(t *testing.T) {
		out, err := c.ListObjectsV2(context.Background(), &s3.ListObjectsV2Input{Bucket: aws.String("media"), Prefix: aws.String("empty/")})
		if err != nil {
			t.Fatalf("ListObjectsV2() = %v", err)
		}
		if len(out.Contents) != 1 || aws.ToString(out.Contents[0].Key) != "empty/" {
			t.Fatalf("contents = %v, want the marker empty/", out.Contents)
		}
	})

	t.Run("listed ETags match HEAD", func(t *testing.T) {
		out, err := c.ListObjectsV2(context.Background(), &s3.ListObjectsV2Input{Bucket: aws.String("media"), Prefix: aws.String("b.txt")})
		if err != nil || len(out.Contents) != 1 {
			t.Fatalf("ListObjectsV2() = %v, %v", out, err)
		}
		if aws.ToString(out.Contents[0].ETag) != `"`+md5Hex([]byte("b.txt"))+`"` {
			t.Fatalf("ETag = %s, want the MD5 of the upload", aws.ToString(out.Contents[0].ETag))
		}
	})
}

func TestStandInETag(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	head, err := c.HeadObject(context.Background(), &s3.HeadObjectInput{Bucket: aws.String("docs"), Key: aws.String("readme.txt")})
	if err != nil {
		t.Fatalf("HeadObject() = %v", err)
	}
	//A file the server did not write: not an MD5, so clients do not check it
	if etag := aws.ToString(head.ETag); !strings.HasSuffix(etag, `-1"`) {
		t.Fatalf("ETag = %s, want a stand-in ending in -1", etag)
	}
}

func TestCopyAndDelete(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	put(t, c, "media", "src/one.txt", []byte("one"))

	if _, err := c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("user"), Key: aws.String("backup/one.txt"), CopySource: aws.String("media/src/one.txt")}); err != nil {
		t.Fatalf("CopyObject() = %v", err)
	}
	if got := get(t, c, "user", "backup/one.txt"); string(got) != "one" {
		t.Fatalf("copy holds %q", got)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["user"], "backup", "one.txt")); err != nil {
		t.Fatalf("the copy is not in the home folder: %v", err)
	}
	if _, err := c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("media"), Key: aws.String("src/one.txt"), CopySource: aws.String("media/src/one.txt")}); errorCode(err) != "InvalidRequest" {
		t.Fatalf("copying onto itself = %v, want InvalidRequest", err)
	}

	put(t, c, "media", "src/two.txt", []byte("two"))
	put(t, c, "media", "src/three.txt", []byte("three"))
	if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("src/one.txt")}); err != nil {
		t.Fatalf("DeleteObject() = %v", err)
	}
	if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("never/was.txt")}); err != nil {
		t.Fatalf("DeleteObject() of a missing key = %v, want success", err)
	}
	out, err := c.DeleteObjects(ctx, &s3.DeleteObjectsInput{Bucket: aws.String("media"), Delete: &types.Delete{Objects: []types.ObjectIdentifier{
		{Key: aws.String("src/two.txt")}, {Key: aws.String("src/three.txt")}, {Key: aws.String(".metadata/x")},
	}}})
	if err != nil {
		t.Fatalf("DeleteObjects() = %v", err)
	}
	if len(out.Deleted) != 2 || len(out.Errors) != 1 || aws.ToString(out.Errors[0].Key) != ".metadata/x" {
		t.Fatalf("deleted %d, errors %v", len(out.Deleted), out.Errors)
	}
	entries, _ := os.ReadDir(filepath.Join(env.dirs["media"], "src"))
	if len(entries) != 0 {
		t.Fatalf("src still holds %d entries", len(entries))
	}
}

func TestTrash(t *testing.T) {
	var env *testEnv
	env = newTestEnv(t, false, func(cfg *Config) {
		cfg.Trash = func(fsh *filesystem.FileSystemHandler, subpath, rpath, username string) error {
			env.mu.Lock()
			defer env.mu.Unlock()
			env.trashed = append(env.trashed, fsh.UUID+":"+subpath)
			if strings.HasSuffix(subpath, "full.txt") {
				return ErrTrashFull
			}
			return os.Rename(rpath, rpath+".trashed")
		}
	})
	c := env.client(testKey, testSecret)
	put(t, c, "media", "keep/me.txt", []byte("x"))
	put(t, c, "media", "keep/full.txt", []byte("x"))
	if _, err := c.DeleteObject(context.Background(), &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("keep/me.txt")}); err != nil {
		t.Fatalf("DeleteObject() = %v", err)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "keep", "me.txt.trashed")); err != nil {
		t.Fatalf("the file did not go to the trash: %v", err)
	}
	if _, err := c.DeleteObject(context.Background(), &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("keep/full.txt")}); errorCode(err) != "AccessDenied" {
		t.Fatalf("delete with a full trash = %v, want AccessDenied", err)
	}
	if strings.Join(env.trashed, ",") != "media:/keep/me.txt,media:/keep/full.txt" {
		t.Fatalf("trashed %v", env.trashed)
	}
}

func TestMultipartUpload(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	data := make([]byte, 12*1024*1024+123)
	for i := range data {
		data[i] = byte(i * 7)
	}
	uploader := manager.NewUploader(c, func(u *manager.Uploader) { u.PartSize = 5 * 1024 * 1024 })
	out, err := uploader.Upload(context.Background(), &s3.PutObjectInput{Bucket: aws.String("user"), Key: aws.String("big/file.bin"), Body: bytes.NewReader(data)})
	if err != nil {
		t.Fatalf("Upload() = %v", err)
	}
	if !strings.HasSuffix(aws.ToString(out.ETag), `-3"`) {
		t.Errorf("ETag = %s, want the ETag of three parts", aws.ToString(out.ETag))
	}
	if got := get(t, c, "user", "big/file.bin"); !bytes.Equal(got, data) {
		t.Fatalf("GetObject returned %d bytes, want the %d uploaded", len(got), len(data))
	}
	if uploads, _ := os.ReadDir(filepath.Join(env.server.cfg.StageDir, "multipart")); len(uploads) != 0 {
		t.Fatalf("%d uploads were left in the staging folder", len(uploads))
	}

	//An upload aborted after one part
	ctx := context.Background()
	created, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("aborted.bin")})
	if err != nil {
		t.Fatalf("CreateMultipartUpload() = %v", err)
	}
	if _, err := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String("aborted.bin"), UploadId: created.UploadId, PartNumber: aws.Int32(1), Body: bytes.NewReader([]byte("part"))}); err != nil {
		t.Fatalf("UploadPart() = %v", err)
	}
	listed, err := c.ListMultipartUploads(ctx, &s3.ListMultipartUploadsInput{Bucket: aws.String("media")})
	if err != nil || len(listed.Uploads) != 1 {
		t.Fatalf("ListMultipartUploads() = %v, %v", listed, err)
	}
	parts, err := c.ListParts(ctx, &s3.ListPartsInput{Bucket: aws.String("media"), Key: aws.String("aborted.bin"), UploadId: created.UploadId})
	if err != nil || len(parts.Parts) != 1 || aws.ToInt64(parts.Parts[0].Size) != 4 {
		t.Fatalf("ListParts() = %v, %v", parts, err)
	}
	if _, err := c.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("aborted.bin"), UploadId: created.UploadId}); err != nil {
		t.Fatalf("AbortMultipartUpload() = %v", err)
	}
	if _, err := c.ListParts(ctx, &s3.ListPartsInput{Bucket: aws.String("media"), Key: aws.String("aborted.bin"), UploadId: created.UploadId}); errorCode(err) != "NoSuchUpload" {
		t.Fatalf("ListParts() after abort = %v, want NoSuchUpload", err)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "aborted.bin")); !os.IsNotExist(err) {
		t.Fatalf("an aborted upload made a file: %v", err)
	}
}

func TestUploadPartCopy(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	put(t, c, "media", "source.txt", []byte("0123456789"))
	created, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("joined.txt")})
	if err != nil {
		t.Fatalf("CreateMultipartUpload() = %v", err)
	}
	completed := []types.CompletedPart{}
	for i, r := range []string{"bytes=5-9", "bytes=0-4"} {
		out, err := c.UploadPartCopy(ctx, &s3.UploadPartCopyInput{Bucket: aws.String("media"), Key: aws.String("joined.txt"), UploadId: created.UploadId, PartNumber: aws.Int32(int32(i + 1)), CopySource: aws.String("media/source.txt"), CopySourceRange: aws.String(r)})
		if err != nil {
			t.Fatalf("UploadPartCopy(%s) = %v", r, err)
		}
		completed = append(completed, types.CompletedPart{PartNumber: aws.Int32(int32(i + 1)), ETag: out.CopyPartResult.ETag})
	}
	if _, err := c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("joined.txt"), UploadId: created.UploadId, MultipartUpload: &types.CompletedMultipartUpload{Parts: completed}}); err != nil {
		t.Fatalf("CompleteMultipartUpload() = %v", err)
	}
	if got := get(t, c, "media", "joined.txt"); string(got) != "5678901234" {
		t.Fatalf("joined = %q", got)
	}
}

func TestPermissions(t *testing.T) {
	env := newTestEnv(t, false, nil)
	ctx := context.Background()
	c := env.client(testKey, testSecret)
	readOnly := env.client(readOnlyKey, readOnlySecr)

	tests := []struct {
		name string
		do   func() error
		want string
	}{
		{"write to a read only drive", func() error {
			_, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("docs"), Key: aws.String("x.txt"), Body: strings.NewReader("x")})
			return err
		}, "AccessDenied"},
		{"read a read only drive", func() error {
			_, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("docs"), Key: aws.String("readme.txt")})
			return err
		}, ""},
		{"write with a read only key", func() error {
			_, err := readOnly.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("x.txt"), Body: strings.NewReader("x")})
			return err
		}, "AccessDenied"},
		{"delete with a read only key", func() error {
			_, err := readOnly.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("docs"), Key: aws.String("readme.txt")})
			return err
		}, "AccessDenied"},
		{"a drive the user cannot reach", func() error {
			_, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String("secret")})
			return err
		}, "NoSuchBucket"},
		{"the metadata folder", func() error {
			_, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("a/.metadata/x"), Body: strings.NewReader("x")})
			return err
		}, "AccessDenied"},
		{"the trash bin", func() error {
			_, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("user"), Key: aws.String(".trash/x")})
			return err
		}, "AccessDenied"},
		{"a parent path", func() error {
			_, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("a/../../x"), Body: strings.NewReader("x")})
			return err
		}, "InvalidArgument"},
		{"a wrong secret", func() error {
			_, err := env.client(testKey, "wrong").ListBuckets(ctx, &s3.ListBucketsInput{})
			return err
		}, "SignatureDoesNotMatch"},
		{"an unknown key", func() error {
			_, err := env.client("AROZNOSUCHKEY", "x").ListBuckets(ctx, &s3.ListBucketsInput{})
			return err
		}, "InvalidAccessKeyId"},
		{"making a bucket with a name S3 does not allow", func() error {
			_, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String("no_such")})
			return err
		}, "InvalidBucketName"},
		{"making a bucket that exists", func() error {
			_, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String("media")})
			return err
		}, "BucketAlreadyOwnedByYou"},
		{"removing a bucket", func() error {
			_, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String("media")})
			return err
		}, "AccessDenied"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := errorCode(tt.do()); got != tt.want {
				t.Fatalf("error = %q, want %q", got, tt.want)
			}
		})
	}
	env.mu.Lock()
	defer env.mu.Unlock()
	if !strings.Contains(strings.Join(env.auth, ","), "alice false") {
		t.Errorf("the failed sign in was not logged: %v", env.auth)
	}
}

func TestReadOnlyServer(t *testing.T) {
	env := newTestEnv(t, false, func(cfg *Config) { cfg.ReadOnly = true })
	_, err := env.client(testKey, testSecret).PutObject(context.Background(), &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("x.txt"), Body: strings.NewReader("x")})
	if errorCode(err) != "AccessDenied" {
		t.Fatalf("PutObject() = %v, want AccessDenied", err)
	}
}

func TestQuota(t *testing.T) {
	env := newTestEnv(t, false, nil)
	env.quota.limit = 1000
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	put(t, c, "user", "small.txt", make([]byte, 600))
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("user"), Key: aws.String("big.txt"), Body: bytes.NewReader(make([]byte, 600))}); errorCode(err) != "QuotaExceeded" {
		t.Fatalf("PutObject() over the quota = %v, want QuotaExceeded", err)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["user"], "big.txt")); !os.IsNotExist(err) {
		t.Fatalf("a refused upload left a file: %v", err)
	}
	//Replacing a file only costs the difference
	put(t, c, "user", "small.txt", make([]byte, 900))
	//Drives without a folder per user are not counted
	put(t, c, "media", "big.txt", make([]byte, 5000))
	if env.quota.used != 900 {
		t.Fatalf("quota usage = %d, want 900", env.quota.used)
	}
}

func TestFoldersAndConflicts(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	put(t, c, "media", "new folder/", nil)
	if info, err := os.Stat(filepath.Join(env.dirs["media"], "new folder")); err != nil || !info.IsDir() {
		t.Fatalf("the folder marker made no folder: %v", err)
	}
	if _, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("new folder/")}); err != nil {
		t.Fatalf("HeadObject() of the folder = %v", err)
	}
	if _, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("new folder")}); errorCode(err) != "NotFound" {
		t.Fatalf("HeadObject() of the folder without a slash = %v, want NotFound", err)
	}
	put(t, c, "media", "file", []byte("x"))
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("file/inside"), Body: strings.NewReader("x")}); errorCode(err) != "ParentIsObject" {
		t.Fatalf("PutObject() below a file = %v, want ParentIsObject", err)
	}
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("new folder"), Body: strings.NewReader("x")}); errorCode(err) != "ObjectIsFolder" {
		t.Fatalf("PutObject() over a folder = %v, want ObjectIsFolder", err)
	}
	put(t, c, "media", "new folder/inside.txt", []byte("x"))
	if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("new folder/")}); err != nil {
		t.Fatalf("DeleteObject() of the marker = %v", err)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "new folder", "inside.txt")); err != nil {
		t.Fatalf("deleting the marker of a folder that is not empty removed it: %v", err)
	}
	if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("new folder/inside.txt")}); err != nil {
		t.Fatalf("DeleteObject() = %v", err)
	}
	if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("new folder/")}); err != nil {
		t.Fatalf("DeleteObject() of the marker = %v", err)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "new folder")); !os.IsNotExist(err) {
		t.Fatalf("the empty folder was not removed: %v", err)
	}
}

func TestPresignedURL(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	put(t, c, "media", "shared.txt", []byte("presigned"))
	presign := s3.NewPresignClient(c)
	signed, err := presign.PresignGetObject(context.Background(), &s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("shared.txt")}, s3.WithPresignExpires(time.Minute))
	if err != nil {
		t.Fatalf("PresignGetObject() = %v", err)
	}
	resp, err := http.Get(signed.URL)
	if err != nil {
		t.Fatalf("GET = %v", err)
	}
	data, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(data) != "presigned" {
		t.Fatalf("GET = %d %q", resp.StatusCode, data)
	}

	putURL, err := presign.PresignPutObject(context.Background(), &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("uploaded.txt")})
	if err != nil {
		t.Fatalf("PresignPutObject() = %v", err)
	}
	req, _ := http.NewRequest(http.MethodPut, putURL.URL, strings.NewReader("by url"))
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("PUT = %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT = %d", resp.StatusCode)
	}
	if got := get(t, c, "media", "uploaded.txt"); string(got) != "by url" {
		t.Fatalf("uploaded %q", got)
	}

	resp, err = http.Get(strings.Replace(signed.URL, "shared.txt", "uploaded.txt", 1))
	if err != nil {
		t.Fatalf("GET = %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("GET with a tampered URL = %d, want 403", resp.StatusCode)
	}
}

func TestAnonymousAndAddressRules(t *testing.T) {
	env := newTestEnv(t, false, func(cfg *Config) {
		cfg.AllowIP = func(ip string) bool { return ip != "10.9.9.9" }
	})
	resp, err := http.Get(env.http.URL + "/media/")
	if err != nil {
		t.Fatalf("GET = %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("anonymous GET = %d, want 403", resp.StatusCode)
	}
	tests := []struct {
		remote      string
		forwarded   string
		allowPublic bool
		ok          bool
	}{
		{"192.168.1.5:1234", "", false, true},
		{"8.8.8.8:1234", "", false, false},
		{"8.8.8.8:1234", "", true, true},
		{"127.0.0.1:1234", "8.8.8.8", false, false},
		{"127.0.0.1:1234", "10.0.0.2", false, true},
		{"10.9.9.9:1234", "", true, false},
	}
	for _, tt := range tests {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.RemoteAddr = tt.remote
		if tt.forwarded != "" {
			r.Header.Set("X-Forwarded-For", tt.forwarded)
		}
		env.server.cfg.AllowPublic = tt.allowPublic
		w := httptest.NewRecorder()
		env.server.ServeHTTP(w, r)
		body := w.Body.String()
		refused := strings.Contains(body, "Connections from this address are not allowed")
		if refused == tt.ok {
			t.Errorf("%s (forwarded %q, public %v): refused = %v", tt.remote, tt.forwarded, tt.allowPublic, refused)
		}
	}
}

func TestClients(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	for i := 0; i < 3; i++ {
		c.ListBuckets(context.Background(), &s3.ListBucketsInput{})
	}
	clients := env.server.Clients()
	if len(clients) != 1 || clients[0].Username != "alice" || clients[0].Requests != 3 || clients[0].AccessKey != testKey {
		t.Fatalf("Clients() = %+v", clients)
	}
	env.mu.Lock()
	defer env.mu.Unlock()
	if strings.Count(strings.Join(env.auth, ","), "alice true") != 1 {
		t.Fatalf("sign ins logged %v, want one", env.auth)
	}
}

func TestStaleUploadsAreRemoved(t *testing.T) {
	store, err := newUploadStore(t.TempDir())
	if err != nil {
		t.Fatalf("newUploadStore() = %v", err)
	}
	fresh := uploadInfo{ID: strings.Repeat("a", 32), Bucket: "b", Key: "k", Username: "u", Initiated: time.Now()}
	old := uploadInfo{ID: strings.Repeat("b", 32), Bucket: "b", Key: "k", Username: "u", Initiated: time.Now()}
	store.create(fresh)
	store.create(old)
	past := time.Now().Add(-3 * 24 * time.Hour)
	os.Chtimes(filepath.Join(store.dir(old.ID), infoFile), past, past)
	store.removeStale(time.Now())
	if _, err := os.Stat(store.dir(fresh.ID)); err != nil {
		t.Errorf("a fresh upload was removed: %v", err)
	}
	if _, err := os.Stat(store.dir(old.ID)); !os.IsNotExist(err) {
		t.Errorf("a stale upload was kept: %v", err)
	}
}

func TestValidateKey(t *testing.T) {
	tests := []struct {
		key string
		ok  bool
	}{
		{"a.txt", true},
		{"folder/", true},
		{"a/b/c.txt", true},
		{".hidden", true},
		{"a//b", false},
		{"a/../b", false},
		{"./a", false},
		{"a\\b", false},
		{".metadata", false},
		{"x/.metadata/y", false},
		{".trash/x", false},
		{"x/.trash/y", true},
		{strings.Repeat("k", 1025), false},
	}
	for _, tt := range tests {
		if got := validateKey(tt.key) == nil; got != tt.ok {
			t.Errorf("validateKey(%q) ok = %v, want %v", tt.key, got, tt.ok)
		}
	}
}

// TestStreamOnlyDrive covers drives that cannot open files: uploads are
// staged on the host, and ranges are read by skipping through the stream.
func TestStreamOnlyDrive(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	data := []byte("abcdefghijklmnopqrstuvwxyz")
	put(t, c, "stream", "dir/letters.txt", data)
	if got := get(t, c, "stream", "dir/letters.txt"); !bytes.Equal(got, data) {
		t.Fatalf("GetObject = %q", got)
	}
	for _, r := range []struct{ header, want string }{{"bytes=20-25", "uvwxyz"}, {"bytes=2-4", "cde"}, {"bytes=-3", "xyz"}} {
		out, err := c.GetObject(context.Background(), &s3.GetObjectInput{Bucket: aws.String("stream"), Key: aws.String("dir/letters.txt"), Range: aws.String(r.header)})
		if err != nil {
			t.Fatalf("GetObject(%s) = %v", r.header, err)
		}
		got, _ := io.ReadAll(out.Body)
		out.Body.Close()
		if string(got) != r.want {
			t.Errorf("range %s = %q, want %q", r.header, got, r.want)
		}
	}
	if buffered, _ := os.ReadDir(env.server.uploads.bufferDir()); len(buffered) != 0 {
		t.Fatalf("%d staged bodies were left behind", len(buffered))
	}
	uploader := manager.NewUploader(c, func(u *manager.Uploader) { u.PartSize = 5 * 1024 * 1024 })
	big := bytes.Repeat([]byte("0123456789"), 600000)
	if _, err := uploader.Upload(context.Background(), &s3.PutObjectInput{Bucket: aws.String("stream"), Key: aws.String("big.bin"), Body: bytes.NewReader(big)}); err != nil {
		t.Fatalf("Upload() = %v", err)
	}
	if got := get(t, c, "stream", "big.bin"); !bytes.Equal(got, big) {
		t.Fatalf("GetObject returned %d bytes, want %d", len(got), len(big))
	}
}

// TestSlowCompleteKeepsAlive makes the joining of parts slower than the
// keep alive, so the result arrives after whitespace in a 200 response.
func TestSlowCompleteKeepsAlive(t *testing.T) {
	savedAfter, savedHook := keepAliveAfter, beforeJoin
	keepAliveAfter = time.Millisecond
	beforeJoin = func() { time.Sleep(30 * time.Millisecond) }
	defer func() { keepAliveAfter, beforeJoin = savedAfter, savedHook }()

	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	data := make([]byte, 6*1024*1024)
	uploader := manager.NewUploader(c, func(u *manager.Uploader) { u.PartSize = 5 * 1024 * 1024 })
	if _, err := uploader.Upload(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("slow.bin"), Body: bytes.NewReader(data)}); err != nil {
		t.Fatalf("Upload() = %v", err)
	}
	if got := get(t, c, "media", "slow.bin"); len(got) != len(data) {
		t.Fatalf("GetObject returned %d bytes", len(got))
	}

	//An error found after the status was sent is still reported: a file
	//took the name of the folder while the parts came in
	created, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("late/inside")})
	if err != nil {
		t.Fatalf("CreateMultipartUpload() = %v", err)
	}
	part, err := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String("late/inside"), UploadId: created.UploadId, PartNumber: aws.Int32(1), Body: bytes.NewReader([]byte("x"))})
	if err != nil {
		t.Fatalf("UploadPart() = %v", err)
	}
	put(t, c, "media", "late", []byte("in the way"))
	_, err = c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("late/inside"), UploadId: created.UploadId, MultipartUpload: &types.CompletedMultipartUpload{Parts: []types.CompletedPart{{PartNumber: aws.Int32(1), ETag: part.ETag}}}})
	if errorCode(err) != "ParentIsObject" {
		t.Fatalf("completing below a file = %v, want ParentIsObject", err)
	}
}

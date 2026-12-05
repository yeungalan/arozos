package s3server

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	smithyauth "github.com/aws/smithy-go/auth"
	smithyhttp "github.com/aws/smithy-go/transport/http"
	"imuslab.com/arozos/mod/filesystem"
)

/*
	End to end tests of the operations and features Cloudflare R2 offers,
	with the AWS SDK for Go: stored metadata, checksums, part numbers,
	GetObjectAttributes, conditional writes, SSE-C, buckets, CORS,
	lifecycle rules, virtual hosted addressing and Signature V4A.
*/

func TestStoredMetadata(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	_, err := c.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String("media"), Key: aws.String("notes/today.bin"), Body: strings.NewReader("hello"),
		ContentType: aws.String("text/markdown"), CacheControl: aws.String("max-age=3600"),
		ContentDisposition: aws.String(`attachment; filename="today.md"`), ContentLanguage: aws.String("en"),
		Metadata: map[string]string{"Author": "alice", "project": "trip"}, StorageClass: types.StorageClassStandardIa,
	})
	if err != nil {
		t.Fatalf("PutObject() = %v", err)
	}
	head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("notes/today.bin")})
	if err != nil {
		t.Fatalf("HeadObject() = %v", err)
	}
	if aws.ToString(head.ContentType) != "text/markdown" || aws.ToString(head.CacheControl) != "max-age=3600" ||
		aws.ToString(head.ContentLanguage) != "en" || !strings.Contains(aws.ToString(head.ContentDisposition), "today.md") {
		t.Errorf("HeadObject() headers = %s %s %s %s", aws.ToString(head.ContentType), aws.ToString(head.CacheControl), aws.ToString(head.ContentLanguage), aws.ToString(head.ContentDisposition))
	}
	if head.Metadata["author"] != "alice" || head.Metadata["project"] != "trip" {
		t.Errorf("HeadObject().Metadata = %v", head.Metadata)
	}
	if head.StorageClass != types.StorageClassStandardIa {
		t.Errorf("HeadObject().StorageClass = %q", head.StorageClass)
	}
	//The ETag is the MD5 of the content, also in listings
	if want := `"` + md5Hex([]byte("hello")) + `"`; aws.ToString(head.ETag) != want {
		t.Errorf("ETag = %s, want %s", aws.ToString(head.ETag), want)
	}
	list, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String("media"), Prefix: aws.String("notes/")})
	if err != nil || len(list.Contents) != 1 || aws.ToString(list.Contents[0].ETag) != aws.ToString(head.ETag) || list.Contents[0].StorageClass != types.ObjectStorageClassStandardIa {
		t.Fatalf("ListObjectsV2() = %+v, %v", list, err)
	}
	//Response overrides of a GET
	got, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("notes/today.bin"), ResponseContentType: aws.String("text/plain")})
	if err != nil || aws.ToString(got.ContentType) != "text/plain" {
		t.Fatalf("GetObject(response-content-type) = %v", err)
	}
	got.Body.Close()

	//A copy keeps the metadata, or replaces it
	if _, err := c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("media"), Key: aws.String("copy.bin"), CopySource: aws.String("media/notes/today.bin")}); err != nil {
		t.Fatalf("CopyObject() = %v", err)
	}
	if head, _ := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("copy.bin")}); head == nil || head.Metadata["author"] != "alice" || aws.ToString(head.ContentType) != "text/markdown" {
		t.Errorf("a copy lost the metadata: %+v", head)
	}
	_, err = c.CopyObject(ctx, &s3.CopyObjectInput{
		Bucket: aws.String("media"), Key: aws.String("notes/today.bin"), CopySource: aws.String("media/notes/today.bin"),
		MetadataDirective: types.MetadataDirectiveReplace, Metadata: map[string]string{"author": "bob"}, ContentType: aws.String("text/plain"),
	})
	if err != nil {
		t.Fatalf("CopyObject(REPLACE onto itself) = %v", err)
	}
	head, _ = c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("notes/today.bin")})
	if head.Metadata["author"] != "bob" || head.Metadata["project"] != "" || aws.ToString(head.ContentType) != "text/plain" || head.StorageClass != "" {
		t.Errorf("CopyObject(REPLACE) left %v %s %s", head.Metadata, aws.ToString(head.ContentType), head.StorageClass)
	}
	if got := get(t, c, "media", "notes/today.bin"); string(got) != "hello" {
		t.Errorf("a metadata copy changed the content to %q", got)
	}
	//Copying onto itself without changing anything is refused
	if _, err := c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("media"), Key: aws.String("copy.bin"), CopySource: aws.String("media/copy.bin")}); errorCode(err) != "InvalidRequest" {
		t.Errorf("CopyObject onto itself = %v, want InvalidRequest", err)
	}
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("x"), Body: strings.NewReader("x"), StorageClass: types.StorageClassGlacier}); errorCode(err) != "InvalidStorageClass" {
		t.Errorf("PutObject(GLACIER) = %v, want InvalidStorageClass", err)
	}
	//Deleting removes the metadata
	c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("media"), Key: aws.String("notes/today.bin")})
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "notes", metaFolder, "today.bin")); !os.IsNotExist(err) {
		t.Errorf("the metadata of a deleted object is kept: %v", err)
	}
}

func TestChecksums(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	data := []byte("checksummed content")
	sha := sha256.Sum256(data)
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("sha.txt"), Body: bytes.NewReader(data), ChecksumAlgorithm: types.ChecksumAlgorithmSha256}); err != nil {
		t.Fatalf("PutObject(SHA256) = %v", err)
	}
	head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("sha.txt"), ChecksumMode: types.ChecksumModeEnabled})
	if err != nil || aws.ToString(head.ChecksumSHA256) != base64.StdEncoding.EncodeToString(sha[:]) || head.ChecksumType != types.ChecksumTypeFullObject {
		t.Fatalf("HeadObject(checksum mode) = %v %s %s", err, aws.ToString(head.ChecksumSHA256), head.ChecksumType)
	}
	//A wrong checksum is refused
	_, err = c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("bad.txt"), Body: bytes.NewReader(data), ChecksumCRC32: aws.String("AAAAAA==")})
	if code := errorCode(err); code != "BadDigest" && code != "XAmzContentChecksumMismatch" && code != "InvalidRequest" {
		t.Fatalf("PutObject(wrong CRC32) = %v", err)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "bad.txt")); !os.IsNotExist(err) {
		t.Fatalf("an upload with a wrong checksum was kept")
	}

	//Multipart, COMPOSITE and FULL_OBJECT
	part1, part2 := bytes.Repeat([]byte("a"), 5<<20), []byte("the last part")
	for _, tt := range []struct {
		algorithm types.ChecksumAlgorithm
		kind      types.ChecksumType
	}{{types.ChecksumAlgorithmCrc32, types.ChecksumTypeComposite}, {types.ChecksumAlgorithmCrc32c, types.ChecksumTypeFullObject}, {types.ChecksumAlgorithmCrc64nvme, types.ChecksumTypeFullObject}, {types.ChecksumAlgorithmSha1, types.ChecksumTypeComposite}} {
		key := "multi-" + string(tt.algorithm)
		created, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String(key), ChecksumAlgorithm: tt.algorithm, ChecksumType: tt.kind})
		if err != nil {
			t.Fatalf("CreateMultipartUpload(%s %s) = %v", tt.algorithm, tt.kind, err)
		}
		completed := []types.CompletedPart{}
		partSums := []string{}
		for i, body := range [][]byte{part1, part2} {
			out, err := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String(key), UploadId: created.UploadId, PartNumber: aws.Int32(int32(i + 1)), Body: bytes.NewReader(body), ChecksumAlgorithm: tt.algorithm})
			if err != nil {
				t.Fatalf("UploadPart(%s) = %v", tt.algorithm, err)
			}
			part := types.CompletedPart{PartNumber: aws.Int32(int32(i + 1)), ETag: out.ETag, ChecksumCRC32: out.ChecksumCRC32, ChecksumCRC32C: out.ChecksumCRC32C, ChecksumCRC64NVME: out.ChecksumCRC64NVME, ChecksumSHA1: out.ChecksumSHA1}
			completed = append(completed, part)
			partSums = append(partSums, b64(crcOrHash(string(tt.algorithm), body)))
		}
		done, err := c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String(key), UploadId: created.UploadId, MultipartUpload: &types.CompletedMultipartUpload{Parts: completed}})
		if err != nil {
			t.Fatalf("CompleteMultipartUpload(%s) = %v", tt.algorithm, err)
		}
		want := b64(crcOrHash(string(tt.algorithm), append(append([]byte{}, part1...), part2...)))
		if tt.kind == types.ChecksumTypeComposite {
			want, _ = compositeChecksum(strings.ToLower(string(tt.algorithm)), partSums)
			want += "-2"
		}
		head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String(key), ChecksumMode: types.ChecksumModeEnabled})
		if err != nil {
			t.Fatalf("HeadObject(%s) = %v", key, err)
		}
		got := firstNonEmpty(head.ChecksumCRC32, head.ChecksumCRC32C, head.ChecksumCRC64NVME, head.ChecksumSHA1)
		gotDone := firstNonEmpty(done.ChecksumCRC32, done.ChecksumCRC32C, done.ChecksumCRC64NVME, done.ChecksumSHA1)
		if got != want || gotDone != want || head.ChecksumType != tt.kind {
			t.Errorf("%s %s: checksum %s (completed %s), type %s; want %s", tt.algorithm, tt.kind, got, gotDone, head.ChecksumType, want)
		}

		//A part by number
		part, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String(key), PartNumber: aws.Int32(2)})
		if err != nil {
			t.Fatalf("GetObject(partNumber 2) = %v", err)
		}
		body, _ := io.ReadAll(part.Body)
		part.Body.Close()
		if !bytes.Equal(body, part2) || aws.ToInt32(part.PartsCount) != 2 {
			t.Errorf("GetObject(partNumber 2) = %q, %d parts", body, aws.ToInt32(part.PartsCount))
		}
	}
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("multi-CRC32"), PartNumber: aws.Int32(3)}); errorCode(err) != "InvalidPartNumber" {
		t.Errorf("GetObject(partNumber 3 of 2) = %v", err)
	}
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("sha.txt"), PartNumber: aws.Int32(1)}); err != nil {
		t.Errorf("GetObject(partNumber 1 of a single upload) = %v", err)
	}
}

// crcOrHash is a checksum by its SDK name.
func crcOrHash(algorithm string, data []byte) []byte {
	return crcOf(strings.ToLower(algorithm), data)
}

func firstNonEmpty(values ...*string) string {
	for _, v := range values {
		if aws.ToString(v) != "" {
			return aws.ToString(v)
		}
	}
	return ""
}

func TestGetObjectAttributes(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	put(t, c, "media", "plain.txt", []byte("twelve bytes"))
	out, err := c.GetObjectAttributes(ctx, &s3.GetObjectAttributesInput{
		Bucket: aws.String("media"), Key: aws.String("plain.txt"),
		ObjectAttributes: []types.ObjectAttributes{types.ObjectAttributesEtag, types.ObjectAttributesObjectSize, types.ObjectAttributesStorageClass, types.ObjectAttributesChecksum},
	})
	if err != nil {
		t.Fatalf("GetObjectAttributes() = %v", err)
	}
	if aws.ToString(out.ETag) != md5Hex([]byte("twelve bytes")) || aws.ToInt64(out.ObjectSize) != 12 || out.StorageClass != types.StorageClassStandard || out.Checksum == nil || out.LastModified == nil {
		t.Errorf("GetObjectAttributes() = %s %d %s %+v", aws.ToString(out.ETag), aws.ToInt64(out.ObjectSize), out.StorageClass, out.Checksum)
	}

	created, _ := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("parts.bin"), ChecksumAlgorithm: types.ChecksumAlgorithmCrc32})
	completed := []types.CompletedPart{}
	for i := 1; i <= 3; i++ {
		body := bytes.Repeat([]byte{byte(i)}, 5<<20)
		up, err := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String("parts.bin"), UploadId: created.UploadId, PartNumber: aws.Int32(int32(i)), Body: bytes.NewReader(body), ChecksumAlgorithm: types.ChecksumAlgorithmCrc32})
		if err != nil {
			t.Fatalf("UploadPart() = %v", err)
		}
		completed = append(completed, types.CompletedPart{PartNumber: aws.Int32(int32(i)), ETag: up.ETag, ChecksumCRC32: up.ChecksumCRC32})
	}
	if _, err := c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("parts.bin"), UploadId: created.UploadId, MultipartUpload: &types.CompletedMultipartUpload{Parts: completed}}); err != nil {
		t.Fatalf("CompleteMultipartUpload() = %v", err)
	}
	out, err = c.GetObjectAttributes(ctx, &s3.GetObjectAttributesInput{
		Bucket: aws.String("media"), Key: aws.String("parts.bin"), MaxParts: aws.Int32(2), PartNumberMarker: aws.String("1"),
		ObjectAttributes: []types.ObjectAttributes{types.ObjectAttributesObjectParts, types.ObjectAttributesChecksum},
	})
	if err != nil {
		t.Fatalf("GetObjectAttributes(parts) = %v", err)
	}
	parts := out.ObjectParts
	if parts == nil || aws.ToInt32(parts.TotalPartsCount) != 3 || len(parts.Parts) != 2 || aws.ToInt32(parts.Parts[0].PartNumber) != 2 ||
		aws.ToInt64(parts.Parts[1].Size) != 5<<20 || aws.ToString(parts.Parts[0].ChecksumCRC32) == "" || aws.ToBool(parts.IsTruncated) {
		t.Errorf("ObjectParts = %+v", parts)
	}
	if out.Checksum == nil || out.Checksum.ChecksumType != types.ChecksumTypeComposite || strings.Contains(aws.ToString(out.Checksum.ChecksumCRC32), "-") {
		t.Errorf("Checksum = %+v", out.Checksum)
	}
	if _, err := c.GetObjectAttributes(ctx, &s3.GetObjectAttributesInput{Bucket: aws.String("media"), Key: aws.String("missing"), ObjectAttributes: []types.ObjectAttributes{types.ObjectAttributesEtag}}); errorCode(err) != "NoSuchKey" {
		t.Errorf("GetObjectAttributes(missing) = %v", err)
	}
}

func TestConditionalWrites(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	first, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("once.txt"), Body: strings.NewReader("one"), IfNoneMatch: aws.String("*")})
	if err != nil {
		t.Fatalf("PutObject(If-None-Match *) = %v", err)
	}
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("once.txt"), Body: strings.NewReader("two"), IfNoneMatch: aws.String("*")}); errorCode(err) != "PreconditionFailed" {
		t.Fatalf("a second PutObject(If-None-Match *) = %v", err)
	}
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("once.txt"), Body: strings.NewReader("two"), IfMatch: aws.String(`"0123"`)}); errorCode(err) != "PreconditionFailed" {
		t.Fatalf("PutObject(If-Match other) = %v", err)
	}
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("once.txt"), Body: strings.NewReader("two"), IfMatch: first.ETag}); err != nil {
		t.Fatalf("PutObject(If-Match current) = %v", err)
	}
	if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("never.txt"), Body: strings.NewReader("x"), IfMatch: aws.String("*")}); errorCode(err) != "NoSuchKey" {
		t.Fatalf("PutObject(If-Match, missing) = %v", err)
	}
	if got := get(t, c, "media", "once.txt"); string(got) != "two" {
		t.Fatalf("once.txt = %q", got)
	}

	//Only one of many racing creators wins
	var wg sync.WaitGroup
	var mu sync.Mutex
	wins := 0
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("race.txt"), Body: bytes.NewReader(bytes.Repeat([]byte{byte('a' + i)}, 100000)), IfNoneMatch: aws.String("*")})
			mu.Lock()
			defer mu.Unlock()
			if err == nil {
				wins++
			} else if errorCode(err) != "PreconditionFailed" {
				t.Errorf("racing PutObject = %v", err)
			}
		}(i)
	}
	wg.Wait()
	if wins != 1 {
		t.Fatalf("%d racing creators won, want 1", wins)
	}

	//A multipart upload checks again when it completes
	created, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("late.txt")})
	if err != nil {
		t.Fatalf("CreateMultipartUpload() = %v", err)
	}
	up, _ := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String("late.txt"), UploadId: created.UploadId, PartNumber: aws.Int32(1), Body: strings.NewReader("multipart")})
	put(t, c, "media", "late.txt", []byte("got there first"))
	_, err = c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{
		Bucket: aws.String("media"), Key: aws.String("late.txt"), UploadId: created.UploadId, IfNoneMatch: aws.String("*"),
		MultipartUpload: &types.CompletedMultipartUpload{Parts: []types.CompletedPart{{PartNumber: aws.Int32(1), ETag: up.ETag}}},
	})
	if errorCode(err) != "PreconditionFailed" {
		t.Fatalf("CompleteMultipartUpload(If-None-Match *) over an object = %v", err)
	}
	if got := get(t, c, "media", "late.txt"); string(got) != "got there first" {
		t.Fatalf("late.txt = %q", got)
	}
}

func sseInput(key []byte) (*string, *string, *string) {
	sum := md5.Sum(key)
	return aws.String("AES256"), aws.String(base64.StdEncoding.EncodeToString(key)), aws.String(base64.StdEncoding.EncodeToString(sum[:]))
}

func TestSSECustomerKeys(t *testing.T) {
	env := newTestEnv(t, true, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	key := bytes.Repeat([]byte("k"), 32)
	alg, k, sum := sseInput(key)
	data := bytes.Repeat([]byte("private words "), 10000)
	out, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt"), Body: bytes.NewReader(data), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum})
	if err != nil {
		t.Fatalf("PutObject(SSE-C) = %v", err)
	}
	if aws.ToString(out.SSECustomerKeyMD5) != aws.ToString(sum) {
		t.Errorf("PutObject(SSE-C) did not confirm the key")
	}
	stored, _ := os.ReadFile(filepath.Join(env.dirs["media"], "secret.txt"))
	if bytes.Contains(stored, []byte("private words")) || len(stored) <= len(data) {
		t.Fatalf("the file on disk is not encrypted")
	}
	if aws.ToString(out.ETag) == `"`+md5Hex(data)+`"` {
		t.Errorf("the ETag of an encrypted object is the MD5 of its plain data")
	}

	read := func(input *s3.GetObjectInput) ([]byte, error) {
		got, err := c.GetObject(ctx, input)
		if err != nil {
			return nil, err
		}
		defer got.Body.Close()
		return io.ReadAll(got.Body)
	}
	if got, err := read(&s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt"), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum}); err != nil || !bytes.Equal(got, data) {
		t.Fatalf("GetObject(SSE-C) = %v", err)
	}
	if got, err := read(&s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt"), Range: aws.String("bytes=70000-70013"), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum}); err != nil || string(got) != string(data[70000:70014]) {
		t.Fatalf("GetObject(SSE-C, range) = %q, %v", got, err)
	}
	if _, err := read(&s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt")}); errorCode(err) != "InvalidRequest" {
		t.Errorf("GetObject without the key = %v, want InvalidRequest", err)
	}
	walg, wk, wsum := sseInput(bytes.Repeat([]byte("w"), 32))
	if _, err := read(&s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt"), SSECustomerAlgorithm: walg, SSECustomerKey: wk, SSECustomerKeyMD5: wsum}); errorCode(err) != "AccessDenied" {
		t.Errorf("GetObject with another key = %v, want AccessDenied", err)
	}
	head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt"), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum})
	if err != nil || aws.ToInt64(head.ContentLength) != int64(len(data)) {
		t.Fatalf("HeadObject(SSE-C) = %v", err)
	}
	list, _ := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String("media")})
	if list == nil || len(list.Contents) != 1 || aws.ToInt64(list.Contents[0].Size) != int64(len(data)) {
		t.Errorf("ListObjectsV2 does not show the plain size of an encrypted object")
	}

	//Copied to a plain object, and back under another key
	if _, err := c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("media"), Key: aws.String("open.txt"), CopySource: aws.String("media/secret.txt"),
		CopySourceSSECustomerAlgorithm: alg, CopySourceSSECustomerKey: k, CopySourceSSECustomerKeyMD5: sum}); err != nil {
		t.Fatalf("CopyObject(decrypt) = %v", err)
	}
	if got := get(t, c, "media", "open.txt"); !bytes.Equal(got, data) {
		t.Errorf("the decrypted copy differs")
	}
	if _, err := c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt"), CopySource: aws.String("media/secret.txt"),
		CopySourceSSECustomerAlgorithm: alg, CopySourceSSECustomerKey: k, CopySourceSSECustomerKeyMD5: sum,
		SSECustomerAlgorithm: walg, SSECustomerKey: wk, SSECustomerKeyMD5: wsum}); err != nil {
		t.Fatalf("CopyObject(change the key) = %v", err)
	}
	if got, err := read(&s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("secret.txt"), SSECustomerAlgorithm: walg, SSECustomerKey: wk, SSECustomerKeyMD5: wsum}); err != nil || !bytes.Equal(got, data) {
		t.Fatalf("GetObject(new key) = %v", err)
	}

	//Multipart, with the key on every part
	created, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("big.bin"), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum})
	if err != nil {
		t.Fatalf("CreateMultipartUpload(SSE-C) = %v", err)
	}
	parts := [][]byte{bytes.Repeat([]byte("1"), 5<<20+3), []byte("tail")}
	if _, err := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String("big.bin"), UploadId: created.UploadId, PartNumber: aws.Int32(1), Body: bytes.NewReader(parts[0])}); errorCode(err) != "InvalidRequest" {
		t.Errorf("UploadPart without the key = %v", err)
	}
	completed := []types.CompletedPart{}
	for i, body := range parts {
		up, err := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String("big.bin"), UploadId: created.UploadId, PartNumber: aws.Int32(int32(i + 1)), Body: bytes.NewReader(body), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum})
		if err != nil {
			t.Fatalf("UploadPart(SSE-C) = %v", err)
		}
		completed = append(completed, types.CompletedPart{PartNumber: aws.Int32(int32(i + 1)), ETag: up.ETag})
	}
	if _, err := c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("big.bin"), UploadId: created.UploadId, MultipartUpload: &types.CompletedMultipartUpload{Parts: completed}}); err != nil {
		t.Fatalf("CompleteMultipartUpload(SSE-C) = %v", err)
	}
	whole := append(append([]byte{}, parts[0]...), parts[1]...)
	if got, err := read(&s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("big.bin"), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum}); err != nil || !bytes.Equal(got, whole) {
		t.Fatalf("GetObject(multipart SSE-C) = %v", err)
	}
	if got, err := read(&s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("big.bin"), PartNumber: aws.Int32(2), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum}); err != nil || string(got) != "tail" {
		t.Fatalf("GetObject(multipart SSE-C, part 2) = %q, %v", got, err)
	}

	//Not over plain HTTP
	plain := newTestEnv(t, false, nil)
	if _, err := plain.client(testKey, testSecret).PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("media"), Key: aws.String("x"), Body: strings.NewReader("x"), SSECustomerAlgorithm: alg, SSECustomerKey: k, SSECustomerKeyMD5: sum}); errorCode(err) != "InvalidRequest" {
		t.Errorf("PutObject(SSE-C) over HTTP = %v, want InvalidRequest", err)
	}
}

func TestBucketsOfUsers(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String("holiday-2026")}); err != nil {
		t.Fatalf("CreateBucket() = %v", err)
	}
	if info, err := os.Stat(filepath.Join(env.dirs["user"], userBucketFolder, "holiday-2026")); err != nil || !info.IsDir() {
		t.Fatalf("CreateBucket made no folder: %v", err)
	}
	if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String("holiday-2026")}); errorCode(err) != "BucketAlreadyOwnedByYou" {
		t.Errorf("CreateBucket(again) = %v", err)
	}
	if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String("media")}); errorCode(err) != "BucketAlreadyOwnedByYou" {
		t.Errorf("CreateBucket(a drive) = %v", err)
	}
	if _, err := c.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String("holiday-2026")}); err != nil {
		t.Errorf("HeadBucket() = %v", err)
	}
	list, err := c.ListBuckets(ctx, &s3.ListBucketsInput{})
	if err != nil {
		t.Fatalf("ListBuckets() = %v", err)
	}
	found := false
	for _, b := range list.Buckets {
		found = found || aws.ToString(b.Name) == "holiday-2026" && b.CreationDate != nil && time.Since(*b.CreationDate) < time.Hour
	}
	if !found {
		t.Errorf("ListBuckets() does not list the new bucket")
	}
	if names := UserBuckets(&fakeAccess{fshs: env.server.testAccess(t).fshs, levels: map[string]string{"user": "rw"}}, "alice"); len(names) != 1 || names[0] != "holiday-2026" {
		t.Errorf("UserBuckets() = %v", names)
	}

	put(t, c, "holiday-2026", "beach/day1.jpg", []byte("jpeg"))
	if _, err := os.Stat(filepath.Join(env.dirs["user"], userBucketFolder, "holiday-2026", "beach", "day1.jpg")); err != nil {
		t.Fatalf("the object is not in the bucket folder: %v", err)
	}
	listed, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String("holiday-2026")})
	if err != nil || len(listed.Contents) != 1 || aws.ToString(listed.Contents[0].Key) != "beach/day1.jpg" {
		t.Fatalf("ListObjectsV2(user bucket) = %+v, %v", listed, err)
	}
	if _, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String("holiday-2026")}); errorCode(err) != "BucketNotEmpty" {
		t.Errorf("DeleteBucket(not empty) = %v", err)
	}
	if _, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String("media")}); errorCode(err) != "AccessDenied" {
		t.Errorf("DeleteBucket(a drive) = %v", err)
	}
	c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("holiday-2026"), Key: aws.String("beach/day1.jpg")})
	//The empty folder left behind does not keep the bucket
	if _, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String("holiday-2026")}); err != nil {
		t.Fatalf("DeleteBucket() = %v", err)
	}
	if _, err := c.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String("holiday-2026")}); err == nil {
		t.Errorf("the deleted bucket still exists")
	}
	for _, name := range []string{"ab", "Upper", "under_score", "-dash"} {
		if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(name)}); errorCode(err) != "InvalidBucketName" {
			t.Errorf("CreateBucket(%q) = %v, want InvalidBucketName", name, err)
		}
	}
	//A read only key makes no buckets
	if _, err := env.client(readOnlyKey, readOnlySecr).CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String("nope-bucket")}); errorCode(err) != "AccessDenied" {
		t.Errorf("CreateBucket(read only key) = %v", err)
	}
}

// testAccess returns the access of alice.
func (s *Server) testAccess(t *testing.T) *fakeAccess {
	access, _, err := s.cfg.LookupUser("alice")
	if err != nil {
		t.Fatalf("LookupUser() = %v", err)
	}
	return access.(*fakeAccess)
}

func TestBucketCORS(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	preflight := func(origin, method, headers string) *http.Response {
		r, _ := http.NewRequest(http.MethodOptions, env.http.URL+"/media/photo.jpg", nil)
		r.Header.Set("Origin", origin)
		r.Header.Set("Access-Control-Request-Method", method)
		if headers != "" {
			r.Header.Set("Access-Control-Request-Headers", headers)
		}
		resp, err := env.http.Client().Do(r)
		if err != nil {
			t.Fatalf("preflight: %v", err)
		}
		resp.Body.Close()
		return resp
	}
	//No rules: any page may use the server, as before
	if resp := preflight("https://anywhere.net", "PUT", "authorization,x-amz-date"); resp.StatusCode != http.StatusOK || resp.Header.Get("Access-Control-Allow-Origin") == "" {
		t.Fatalf("preflight without rules = %d %v", resp.StatusCode, resp.Header)
	}
	if _, err := c.GetBucketCors(ctx, &s3.GetBucketCorsInput{Bucket: aws.String("media")}); errorCode(err) != "NoSuchCORSConfiguration" {
		t.Errorf("GetBucketCors(none) = %v", err)
	}
	_, err := c.PutBucketCors(ctx, &s3.PutBucketCorsInput{Bucket: aws.String("media"), CORSConfiguration: &types.CORSConfiguration{CORSRules: []types.CORSRule{{
		AllowedOrigins: []string{"https://*.example.com"}, AllowedMethods: []string{"GET", "PUT"}, AllowedHeaders: []string{"*"},
		ExposeHeaders: []string{"ETag"}, MaxAgeSeconds: aws.Int32(600),
	}}}})
	if err != nil {
		t.Fatalf("PutBucketCors() = %v", err)
	}
	got, err := c.GetBucketCors(ctx, &s3.GetBucketCorsInput{Bucket: aws.String("media")})
	if err != nil || len(got.CORSRules) != 1 || got.CORSRules[0].AllowedOrigins[0] != "https://*.example.com" || aws.ToInt32(got.CORSRules[0].MaxAgeSeconds) != 600 {
		t.Fatalf("GetBucketCors() = %+v, %v", got, err)
	}
	resp := preflight("https://app.example.com", "PUT", "content-type")
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Access-Control-Allow-Origin") != "https://app.example.com" || resp.Header.Get("Access-Control-Max-Age") != "600" {
		t.Errorf("an allowed preflight = %d %v", resp.StatusCode, resp.Header)
	}
	if resp := preflight("https://evil.net", "PUT", ""); resp.StatusCode != http.StatusForbidden {
		t.Errorf("a refused preflight = %d", resp.StatusCode)
	}
	if resp := preflight("https://app.example.com", "DELETE", ""); resp.StatusCode != http.StatusForbidden {
		t.Errorf("a preflight of a method no rule allows = %d", resp.StatusCode)
	}
	//Signed requests from a page get the headers of the rule
	r, _ := http.NewRequest(http.MethodGet, env.http.URL+"/docs/readme.txt", nil)
	r.Header.Set("Origin", "https://evil.net")
	if resp, err := env.http.Client().Do(r); err == nil {
		resp.Body.Close()
		if resp.Header.Get("Access-Control-Allow-Origin") == "" {
			t.Errorf("a bucket without rules sent no CORS headers")
		}
	}
	if _, err := c.DeleteBucketCors(ctx, &s3.DeleteBucketCorsInput{Bucket: aws.String("media")}); err != nil {
		t.Fatalf("DeleteBucketCors() = %v", err)
	}
	if resp := preflight("https://evil.net", "PUT", ""); resp.StatusCode != http.StatusOK {
		t.Errorf("preflight after DeleteBucketCors = %d", resp.StatusCode)
	}
	if _, err := env.client(readOnlyKey, readOnlySecr).PutBucketCors(ctx, &s3.PutBucketCorsInput{Bucket: aws.String("media"), CORSConfiguration: &types.CORSConfiguration{CORSRules: []types.CORSRule{{AllowedOrigins: []string{"*"}, AllowedMethods: []string{"GET"}}}}}); errorCode(err) != "AccessDenied" {
		t.Errorf("PutBucketCors(read only key) = %v", err)
	}
}

func TestBucketLifecycle(t *testing.T) {
	//The clock jumps ahead for the sweeps only, so that requests stay signed in time
	var mu sync.Mutex
	shift := time.Duration(0)
	env := newTestEnv(t, false, func(cfg *Config) {
		cfg.Now = func() time.Time {
			mu.Lock()
			defer mu.Unlock()
			return time.Now().Add(shift)
		}
		cfg.Trash = func(fsh *filesystem.FileSystemHandler, subpath, rpath, username string) error {
			return os.Remove(rpath)
		}
	})
	c := env.client(testKey, testSecret)
	ctx := context.Background()
	if _, err := c.GetBucketLifecycleConfiguration(ctx, &s3.GetBucketLifecycleConfigurationInput{Bucket: aws.String("media")}); errorCode(err) != "NoSuchLifecycleConfiguration" {
		t.Errorf("GetBucketLifecycleConfiguration(none) = %v", err)
	}
	_, err := c.PutBucketLifecycleConfiguration(ctx, &s3.PutBucketLifecycleConfigurationInput{Bucket: aws.String("media"), LifecycleConfiguration: &types.BucketLifecycleConfiguration{Rules: []types.LifecycleRule{
		{ID: aws.String("expire-logs"), Status: types.ExpirationStatusEnabled, Filter: &types.LifecycleRuleFilter{Prefix: aws.String("logs/")}, Expiration: &types.LifecycleExpiration{Days: aws.Int32(30)}},
		{ID: aws.String("cool-archive"), Status: types.ExpirationStatusEnabled, Filter: &types.LifecycleRuleFilter{Prefix: aws.String("archive/")}, Transitions: []types.Transition{{Days: aws.Int32(7), StorageClass: types.TransitionStorageClassStandardIa}}},
		{ID: aws.String("abort"), Status: types.ExpirationStatusEnabled, Filter: &types.LifecycleRuleFilter{Prefix: aws.String("")}, AbortIncompleteMultipartUpload: &types.AbortIncompleteMultipartUpload{DaysAfterInitiation: aws.Int32(1)}},
	}}})
	if err != nil {
		t.Fatalf("PutBucketLifecycleConfiguration() = %v", err)
	}
	got, err := c.GetBucketLifecycleConfiguration(ctx, &s3.GetBucketLifecycleConfigurationInput{Bucket: aws.String("media")})
	if err != nil || len(got.Rules) != 3 || aws.ToString(got.Rules[0].ID) != "expire-logs" {
		t.Fatalf("GetBucketLifecycleConfiguration() = %+v, %v", got, err)
	}
	for _, key := range []string{"logs/old.log", "logs/new.log", "archive/2020.zip", "keep.txt"} {
		put(t, c, "media", key, []byte(key))
	}
	created, _ := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("unfinished.bin")})
	old := time.Now().Add(-40 * 24 * time.Hour)
	for _, name := range []string{"logs/old.log", "archive/2020.zip", "keep.txt"} {
		os.Chtimes(filepath.Join(env.dirs["media"], filepath.FromSlash(name)), old, old)
	}

	runAt := func(at time.Duration) {
		mu.Lock()
		shift = at
		mu.Unlock()
		env.server.sweepLifecycles()
		mu.Lock()
		shift = 0
		mu.Unlock()
	}
	runAt(48 * time.Hour)
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "logs", "old.log")); !os.IsNotExist(err) {
		t.Errorf("an expired object is kept")
	}
	for _, name := range []string{"logs/new.log", "archive/2020.zip", "keep.txt"} {
		if _, err := os.Stat(filepath.Join(env.dirs["media"], filepath.FromSlash(name))); err != nil {
			t.Errorf("%s is gone: %v", name, err)
		}
	}
	head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("archive/2020.zip")})
	if err != nil || head.StorageClass != types.StorageClassStandardIa {
		t.Errorf("the archive did not move to STANDARD_IA: %v %v", head, err)
	}
	if _, err := c.ListParts(ctx, &s3.ListPartsInput{Bucket: aws.String("media"), Key: aws.String("unfinished.bin"), UploadId: created.UploadId}); errorCode(err) != "NoSuchUpload" {
		t.Errorf("an old unfinished upload is kept: %v", err)
	}
	//Not again within a day
	os.Chtimes(filepath.Join(env.dirs["media"], "logs", "new.log"), old, old)
	runAt(49 * time.Hour)
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "logs", "new.log")); err != nil {
		t.Errorf("the rules ran twice in a day")
	}
	runAt(73 * time.Hour)
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "logs", "new.log")); !os.IsNotExist(err) {
		t.Errorf("the rules did not run the next day")
	}

	if _, err := c.DeleteBucketLifecycle(ctx, &s3.DeleteBucketLifecycleInput{Bucket: aws.String("media")}); err != nil {
		t.Fatalf("DeleteBucketLifecycle() = %v", err)
	}
	if _, err := c.GetBucketLifecycleConfiguration(ctx, &s3.GetBucketLifecycleConfigurationInput{Bucket: aws.String("media")}); errorCode(err) != "NoSuchLifecycleConfiguration" {
		t.Errorf("GetBucketLifecycleConfiguration after delete = %v", err)
	}
	if _, err := c.PutBucketLifecycleConfiguration(ctx, &s3.PutBucketLifecycleConfigurationInput{Bucket: aws.String("media"), LifecycleConfiguration: &types.BucketLifecycleConfiguration{Rules: []types.LifecycleRule{
		{Status: types.ExpirationStatusEnabled, Filter: &types.LifecycleRuleFilter{Prefix: aws.String("")}, Transitions: []types.Transition{{Days: aws.Int32(1), StorageClass: types.TransitionStorageClassGlacier}}},
	}}}); errorCode(err) != "InvalidStorageClass" {
		t.Errorf("a transition to GLACIER = %v", err)
	}
}

// hostClient is a client that reaches the test server whatever host name
// it addresses.
func (env *testEnv) hostClient(endpoint string, configure func(*s3.Options)) *s3.Client {
	transport := env.http.Client().Transport.(*http.Transport).Clone()
	address := env.http.Listener.Addr().String()
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, address)
	}
	return s3.New(s3.Options{
		Region:           "us-east-1",
		BaseEndpoint:     aws.String(endpoint),
		Credentials:      credentials.NewStaticCredentialsProvider(testKey, testSecret, ""),
		HTTPClient:       &http.Client{Transport: transport},
		RetryMaxAttempts: 1,
	}, func(o *s3.Options) {
		if configure != nil {
			configure(o)
		}
	})
}

func TestVirtualHostedStyle(t *testing.T) {
	env := newTestEnv(t, false, func(cfg *Config) { cfg.Domains = []string{"s3.arozos.test"} })
	_, port, _ := net.SplitHostPort(env.http.Listener.Addr().String())
	c := env.hostClient("http://s3.arozos.test:"+port, nil)
	ctx := context.Background()
	put(t, c, "media", "virtual/one.txt", []byte("addressed by host"))
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "virtual", "one.txt")); err != nil {
		t.Fatalf("PutObject by host name wrote nothing: %v", err)
	}
	if got := get(t, c, "media", "virtual/one.txt"); string(got) != "addressed by host" {
		t.Fatalf("GetObject by host name = %q", got)
	}
	list, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String("media"), Prefix: aws.String("virtual/")})
	if err != nil || len(list.Contents) != 1 {
		t.Fatalf("ListObjectsV2 by host name = %+v, %v", list, err)
	}
	if _, err := c.ListBuckets(ctx, &s3.ListBucketsInput{}); err != nil {
		t.Fatalf("ListBuckets on the bare domain = %v", err)
	}
	//Multipart, whose Location names the host
	created, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("virtual/multi.bin")})
	if err != nil {
		t.Fatalf("CreateMultipartUpload by host name = %v", err)
	}
	up, _ := c.UploadPart(ctx, &s3.UploadPartInput{Bucket: aws.String("media"), Key: aws.String("virtual/multi.bin"), UploadId: created.UploadId, PartNumber: aws.Int32(1), Body: strings.NewReader("part")})
	done, err := c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: aws.String("media"), Key: aws.String("virtual/multi.bin"), UploadId: created.UploadId, MultipartUpload: &types.CompletedMultipartUpload{Parts: []types.CompletedPart{{PartNumber: aws.Int32(1), ETag: up.ETag}}}})
	if err != nil || aws.ToString(done.Bucket) != "media" {
		t.Fatalf("CompleteMultipartUpload by host name = %+v, %v", done, err)
	}
	//Presigned URLs too
	presigned, err := s3.NewPresignClient(c).PresignGetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("media"), Key: aws.String("virtual/one.txt")})
	if err != nil || !strings.HasPrefix(presigned.URL, "http://media.s3.arozos.test:") {
		t.Fatalf("PresignGetObject() = %v, %v", presigned, err)
	}
	r, _ := http.NewRequest(http.MethodGet, presigned.URL, nil)
	resp, err := (&http.Client{Transport: c.Options().HTTPClient.(*http.Client).Transport}).Do(r)
	if err != nil {
		t.Fatalf("GET presigned: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "addressed by host" {
		t.Fatalf("presigned GET by host name = %d %q", resp.StatusCode, body)
	}
	//Path style keeps working on the same server
	if got := get(t, env.client(testKey, testSecret), "media", "virtual/one.txt"); string(got) != "addressed by host" {
		t.Fatalf("path style GetObject = %q", got)
	}
}

// v4aOnly offers SigV4A alone: the endpoint rules of S3 give custom
// endpoints version 4, which no preference can override.
type v4aOnly struct{}

func (v4aOnly) ResolveAuthSchemes(ctx context.Context, params *s3.AuthResolverParameters) ([]*smithyauth.Option, error) {
	var props smithy.Properties
	smithyhttp.SetSigV4ASigningName(&props, "s3")
	smithyhttp.SetSigV4ASigningRegions(&props, []string{"*"})
	return []*smithyauth.Option{{SchemeID: smithyauth.SchemeIDSigV4A, SignerProperties: props}}, nil
}

func TestSignatureV4A(t *testing.T) {
	env := newTestEnv(t, false, nil)
	c := env.hostClient(env.http.URL, func(o *s3.Options) {
		o.UsePathStyle = true
		o.AuthSchemeResolver = v4aOnly{}
	})
	ctx := context.Background()
	var algorithms []string
	var mu sync.Mutex
	env.server.cfg.LogAuth = func(username, remote string, ok bool) {}
	wrapped := env.http.Config.Handler
	env.http.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		algorithm, _, _ := strings.Cut(r.Header.Get("Authorization"), " ")
		algorithms = append(algorithms, algorithm)
		mu.Unlock()
		wrapped.ServeHTTP(w, r)
	})
	data := bytes.Repeat([]byte("signed with ecdsa "), 1000)
	put(t, c, "media", "v4a/file.txt", data)
	if got := get(t, c, "media", "v4a/file.txt"); !bytes.Equal(got, data) {
		t.Fatalf("GetObject(SigV4A) returned other data")
	}
	if _, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String("media"), Prefix: aws.String("v4a/")}); err != nil {
		t.Fatalf("ListObjectsV2(SigV4A) = %v", err)
	}
	if _, err := c.DeleteObjects(ctx, &s3.DeleteObjectsInput{Bucket: aws.String("media"), Delete: &types.Delete{Objects: []types.ObjectIdentifier{{Key: aws.String("v4a/file.txt")}}}}); err != nil {
		t.Fatalf("DeleteObjects(SigV4A) = %v", err)
	}
	mu.Lock()
	for _, algorithm := range algorithms {
		if algorithm != signV4AAlgorithm {
			t.Errorf("a request was signed with %q, not SigV4A", algorithm)
		}
	}
	mu.Unlock()
	//A wrong secret fails
	bad := s3.New(c.Options(), func(o *s3.Options) {
		o.Credentials = credentials.NewStaticCredentialsProvider(testKey, "wrong-secret-wrong-secret-wrong-secret", "")
	})
	if _, err := bad.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String("media")}); errorCode(err) != "SignatureDoesNotMatch" {
		t.Errorf("SigV4A with a wrong secret = %v", err)
	}
}

// TestStreamingV4AUpload sends a body in signed aws-chunked encoding under
// SigV4A, as the CRT does: the request is signed by the SDK's V4A signer,
// the chunks and the trailer with the derived key, each chunk signature
// padded with '*' and chained on as sent.
func TestStreamingV4AUpload(t *testing.T) {
	env := newTestEnv(t, false, nil)
	ctx := context.Background()
	opts := s3.New(s3.Options{Region: "us-east-1", Credentials: credentials.NewStaticCredentialsProvider(testKey, testSecret, "")}).Options()
	var scheme smithyhttp.AuthScheme
	for _, s := range opts.AuthSchemes {
		if s.SchemeID() == smithyauth.SchemeIDSigV4A {
			scheme = s
		}
	}
	if scheme == nil {
		t.Fatalf("the SDK offers no SigV4A signer")
	}
	key, _ := deriveV4AKey(testKey, testSecret)
	chunks := [][]byte{bytes.Repeat([]byte("x"), 70000), []byte("the end")}
	plain := append(append([]byte{}, chunks[0]...), chunks[1]...)

	upload := func(objectKey string, tamper bool) *http.Response {
		var props smithy.Properties
		smithyhttp.SetSigV4ASigningName(&props, "s3")
		smithyhttp.SetSigV4ASigningRegions(&props, []string{"us-east-1", "eu-west-1"})
		identity, err := scheme.IdentityResolver(opts).GetIdentity(ctx, props)
		if err != nil {
			t.Fatalf("GetIdentity() = %v", err)
		}
		req := smithyhttp.NewStackRequest().(*smithyhttp.Request)
		req.Method = http.MethodPut
		req.URL, _ = url.Parse(env.http.URL + "/media/" + objectKey)
		req.Host = req.URL.Host
		req.Header.Set("X-Amz-Content-Sha256", streamingPayloadV4ATrail)
		req.Header.Set("Content-Encoding", "aws-chunked")
		req.Header.Set("X-Amz-Decoded-Content-Length", strconv.Itoa(len(plain)))
		req.Header.Set("X-Amz-Trailer", "x-amz-checksum-crc32")
		if err := scheme.Signer().SignRequest(v4.SetPayloadHash(ctx, streamingPayloadV4ATrail), req, identity, props); err != nil {
			t.Fatalf("SignRequest() = %v", err)
		}
		authorization := req.Header.Get("Authorization")
		if !strings.HasPrefix(authorization, signV4AAlgorithm) {
			t.Fatalf("Authorization = %s", authorization)
		}
		_, previous, _ := strings.Cut(authorization, "Signature=")
		amzDate := req.Header.Get("X-Amz-Date")
		scope := amzDate[:8] + "/s3/aws4_request"

		body := &bytes.Buffer{}
		for _, chunk := range append(chunks, nil) {
			hash := sha256.Sum256(chunk)
			toSign := strings.Join([]string{signV4AAlgorithm + "-PAYLOAD", amzDate, scope, previous, emptySHA256, hex.EncodeToString(hash[:])}, "\n")
			sig := signECDSA(t, key, toSign)
			sig += strings.Repeat("*", 144-len(sig))
			fmt.Fprintf(body, "%x;chunk-signature=%s\r\n", len(chunk), sig)
			if tamper && len(chunk) > 0 {
				chunk = append([]byte("X"), chunk[1:]...)
			}
			if len(chunk) > 0 {
				body.Write(chunk)
				body.WriteString("\r\n")
			}
			previous = sig
		}
		trailers := "x-amz-checksum-crc32:" + b64(crcOf("crc32", plain)) + "\n"
		toSign := strings.Join([]string{signV4AAlgorithm + "-TRAILER", amzDate, scope, previous, sha256Hex([]byte(trailers))}, "\n")
		body.WriteString(strings.TrimSuffix(trailers, "\n") + "\r\n")
		body.WriteString("x-amz-trailer-signature:" + signECDSA(t, key, toSign) + "\r\n\r\n")

		send, _ := http.NewRequest(http.MethodPut, req.URL.String(), bytes.NewReader(body.Bytes()))
		for name, values := range req.Header {
			send.Header[name] = values
		}
		resp, err := env.http.Client().Do(send)
		if err != nil {
			t.Fatalf("PUT: %v", err)
		}
		resp.Body.Close()
		return resp
	}

	if resp := upload("stream/v4a.txt", false); resp.StatusCode != http.StatusOK {
		t.Fatalf("a streamed SigV4A upload = %d", resp.StatusCode)
	}
	c := env.client(testKey, testSecret)
	if got := get(t, c, "media", "stream/v4a.txt"); !bytes.Equal(got, plain) {
		t.Fatalf("the streamed object holds %d bytes, want %d", len(got), len(plain))
	}
	head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("media"), Key: aws.String("stream/v4a.txt"), ChecksumMode: types.ChecksumModeEnabled})
	if err != nil || aws.ToString(head.ChecksumCRC32) != b64(crcOf("crc32", plain)) {
		t.Errorf("the trailing checksum was not kept: %v", err)
	}
	if resp := upload("stream/tampered.txt", true); resp.StatusCode != http.StatusForbidden {
		t.Errorf("a tampered chunk = %d, want 403", resp.StatusCode)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "stream", "tampered.txt")); !os.IsNotExist(err) {
		t.Errorf("a tampered upload was kept")
	}
}

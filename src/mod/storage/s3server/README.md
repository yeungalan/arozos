# S3 server

An Amazon S3 compatible API over the ArozOS virtual file system, written with
the Go standard library alone. Backup programs, rclone, the AWS CLI and SDKs,
MinIO Client, Cyberduck and similar tools can list, download, upload and
delete the files of the drives a user can reach.

It is off by default. An admin turns it on in System Settings > File Servers;
each user then makes access keys of their own on the S3 entry of that page.

## Packages

| Path | What it holds |
|---|---|
| `mod/storage/s3server/` | The protocol: signatures (V2, V4, V4A), payloads and checksums, buckets and their CORS and lifecycle rules, objects with their metadata, SSE-C, listing and multipart uploads. It imports `filesystem`, `arozfs`, `quotafs` and `logger` and nothing else of ArozOS. |
| `mod/fileservers/servers/s3serv/` | The file server entry: settings (including the virtual hosted domains), access keys, endpoints and UPnP. |
| `s3server.go` (core) | Wiring: the user lookups, login IP rules, auth log and trash bin, endpoints and the list entry. |
| `web/SystemAO/disk/s3.html`, `web/SystemAO/disk/instr/s3.html` | Admin settings and the user's connection page with access keys. |
| `system/locale/system_settings/s3server.json` | Strings of both pages. |

Two existing files carry one line each: `S3ServerInit` in `network.go` and
`S3ServerShutdown` in `main.go`. Nothing is added to `go.mod`.

## How drives map to S3

- **Drives are buckets.** The bucket name is the drive id (`user`, `tmp`,
  a storage pool drive's UUID). ListBuckets returns the drives the user can
  reach, matched exactly first and then without regard to case, as many tools
  lower case bucket names. `share:/` (Shared with me) is left out by the core
  wiring: every S3 read is a download, which the owner of a shared file may
  not allow. Drives cannot be deleted over S3; CreateBucket on a drive the
  user can reach answers BucketAlreadyOwnedByYou, on one they cannot
  BucketAlreadyExists.
- **Users make buckets of their own.** CreateBucket with any other valid
  name (3 to 63 lower case letters, digits and hyphens, starting and ending
  with a letter or digit) makes the folder `user:/Buckets/<name>`, which the
  File Manager shows like any folder and the quota counts. ListBuckets lists
  them after the drives, with the time they were made; a drive of the same
  name wins. DeleteBucket removes one once it holds no files: folders left
  empty by deleted objects do not count, as S3 has no folders.
- **Keys are paths** inside the drive, separated by `/`. Folders are not
  objects: listing with a delimiter rolls them up into common prefixes, an
  empty folder is listed as a `name/` marker, and a PUT of `name/` with an
  empty body makes a folder. A key may not hold `\`, NUL or empty, `.` or
  `..` segments, and is at most 1024 bytes.
- **Hidden folders.** `.metadata` is never listed, read or written, at any
  depth. `.trash` is hidden at the root of a drive.
- **Addressing.** Path style (`http://host:8333/<bucket>/<key>`) always
  works. Virtual hosted style (`http://<bucket>.s3.example.com:8333/<key>`)
  works for the domains the admin enters in the settings (`Config.Domains`,
  comma separated): a request whose host name ends in `.<domain>` takes
  its bucket from the host name and the whole path as the key, for every
  signature version. It needs a wildcard DNS record (`*.s3.example.com`)
  and, for HTTPS, a certificate that covers it. Drive ids that are UUIDs
  are valid host labels; user bucket names always are.

## Authentication

- AWS Signature Version 4 in the `Authorization` header or as a presigned
  URL (at most 7 days). Signature Version 2 (`sigv2.go`) is accepted the
  same two ways, because boto3 and the AWS CLI presign with it by default
  and older tools still sign with it; it does not cover the body, so only a
  Content-MD5 sent with it is checked. Anonymous requests are refused.
  Clocks may differ by 15 minutes.
- **Signature Version 4A** (`AWS4-ECDSA-P256-SHA256`, `sigv4a.go`), the
  asymmetric form multi-region clients and the AWS CRT sign with, in the
  header or presigned. The server derives the same P-256 key pair from the
  access key and secret as the SDKs (NIST SP 800-108 counter mode KDF) and
  checks the ECDSA signature with its public half. The region set
  (`X-Amz-Region-Set`) must be signed, and any set is accepted, as any
  region is for version 4. Streamed bodies signed with
  `STREAMING-AWS4-ECDSA-P256-SHA256-PAYLOAD(-TRAILER)` are checked chunk
  by chunk; chunk signatures may carry the CRT's `*` padding.
- Bodies may be unsigned, signed as a whole (`x-amz-content-sha256`) or sent
  `aws-chunked` with chunk signatures, with or without trailers. Content-MD5
  and the `x-amz-checksum-*` values (CRC32, CRC32C, CRC64NVME, SHA1, SHA256,
  in a header or a trailer) are checked before anything is published. A
  refused upload of up to 16 MiB is read to its end before the error is
  sent, so the client sees the error rather than a reset connection.
- **Access keys** belong to one user: `AROZ` and 16 characters, with a 40
  character secret. A user has at most 10 and may make any of them read
  only. Making one asks for the login password. Secrets are sealed with
  AES-256-GCM, bound to the key and the user, with a key file in
  `system/s3/secret.key`; the table is `s3server_keys` in the system
  database. A key stops working the moment its user is removed.
- What a user may do follows the drive access lists (`CanRead` / `CanWrite`,
  asked on every request) and their storage quota. The admin's read only
  switch caps everyone at reading.
- **Network.** By default only private, loopback and link-local addresses
  may connect. `X-Forwarded-For` is believed only from a proxy on the same
  host. The login IP allow and block lists apply as well. Failed sign-ins and
  the first success of each client per hour go to the auth log.

## Operations

Every operation Cloudflare R2 implements, plus GetObjectAttributes:

| | |
|---|---|
| Service | ListBuckets |
| Bucket | HeadBucket, CreateBucket, DeleteBucket, ListObjects, ListObjectsV2, GetBucketLocation, GetBucketVersioning, GetBucketAcl, ListMultipartUploads (with delimiter and `encoding-type`), PutBucketCors, GetBucketCors, DeleteBucketCors, PutBucketLifecycleConfiguration, GetBucketLifecycleConfiguration, DeleteBucketLifecycle; the policy, tagging, website, encryption and object lock getters answer their "no such configuration" errors |
| Object | GetObject (Range, `partNumber`, conditional, `response-*` overrides), HeadObject (`partNumber`), PutObject, CopyObject, DeleteObject, DeleteObjects, GetObjectAttributes, GetObjectAcl |
| Multipart | CreateMultipartUpload, UploadPart, UploadPartCopy, CompleteMultipartUpload, AbortMultipartUpload, ListParts |

PutObject, CopyObject, CreateMultipartUpload and CompleteMultipartUpload
honour `If-Match`, `If-None-Match` (`*` for "only if new"),
`If-Modified-Since` and `If-Unmodified-Since`. They are checked when the
request arrives and again, under a lock of the key, at the moment the file
is published, so of two writers racing with `If-None-Match: *` exactly one
wins. `If-Match` on a missing key answers NoSuchKey.

## Object metadata

Uploads keep what S3 keeps: Content-Type, Cache-Control,
Content-Disposition, Content-Encoding (`aws-chunked` dropped),
Content-Language, Expires, user metadata (`x-amz-meta-*`, at most 8 KiB,
sent back in lower case), the storage class, the checksum, the sizes and
checksums of multipart parts, and the SSE-C key envelope. They live in a
sidecar, `<folder>/.metadata/.s3meta/<name>`, valid only while the file
keeps the size and modification time it had: a file changed in the File
Manager drops back to plain file behaviour. A generic
`application/octet-stream` is not stored, so the type of the file name wins
for files uploaded without a type. CopyObject copies the metadata
(`x-amz-metadata-directive: COPY`) or replaces it (`REPLACE`); copying an
object onto itself with REPLACE or another storage class changes only its
metadata. Listings read sidecars only for the names in `.s3meta`, and a
cache of 8192 entries keeps repeated HEADs off the disk.

**Storage classes.** STANDARD and STANDARD_IA, as in R2. The class is
recorded and reported (HEAD, GET, listings, GetObjectAttributes) and can be
set by lifecycle transitions; files are stored the same way in both. Any
other class answers InvalidStorageClass.

## Checksums

Every object written over S3 has a FULL_OBJECT checksum: the algorithm the
client sent, or CRC64NVME, as S3 does since 2025. GET and HEAD return it
with `x-amz-checksum-mode: ENABLED` (not for a Range; a `partNumber` read
returns the part's). Multipart uploads take `x-amz-checksum-algorithm` and
`x-amz-checksum-type`: COMPOSITE (`<checksum of the part checksums>-N`, the
default for CRC32, CRC32C, SHA1 and SHA256) or FULL_OBJECT (CRC algorithms
only, the default and only type for CRC64NVME). FULL_OBJECT checksums are
combined from the part CRCs with the zlib combine method, without reading
the parts again. Part checksums are checked on upload and against the
CompleteMultipartUpload body.

## GetObjectAttributes and part numbers

GetObjectAttributes answers the attributes named in
`x-amz-object-attributes` (ETag, Checksum, ObjectParts, StorageClass,
ObjectSize) without reading the object; ObjectParts pages with
`x-amz-max-parts` and `x-amz-part-number-marker`. GET and HEAD with
`partNumber=N` serve part N of a multipart object (`x-amz-mp-parts-count`
tells how many there are); an object uploaded whole is part 1.

## SSE-C (customer provided keys)

PutObject, GetObject, HeadObject, CopyObject (both sides),
CreateMultipartUpload, UploadPart and UploadPartCopy take the
`x-amz-server-side-encryption-customer-*` headers. Only over HTTPS, or from
a reverse proxy on the same host that sends `X-Forwarded-Proto: https`;
otherwise InvalidRequest, as in S3.

- The file is encrypted with a random data key, which is sealed with the
  customer key (AES-256-GCM) and kept in the sidecar. The customer key is
  never stored.
- Data is cut into 64 KiB segments, each sealed with AES-256-GCM under a
  nonce of the part number and segment index, and the final segment of each
  part is marked, so segments cannot be reordered, dropped or moved between
  parts. Ranges and part reads decrypt only the segments they cover.
- What is on disk is ciphertext (16 bytes larger per segment): the File
  Manager, WebDAV and SMB see that, not the plain file. Listings and HEAD
  report the plain size; the ETag is the MD5 of the stored bytes, so it
  reveals nothing.
- A read without the key answers InvalidRequest, with another key
  AccessDenied. If the sidecar of an encrypted file is lost, the file cannot
  be read again.

## CORS

PutBucketCors, GetBucketCors and DeleteBucketCors keep up to 100 rules per
bucket (allowed origins and headers with one `*` wildcard each, methods,
exposed headers, max age). Preflight requests and signed requests from a
page get the headers of the first matching rule; a preflight no rule allows
answers 403. A bucket without rules lets every page in, as before, so
browser clients keep working. Rules apply by bucket name, so drives every
user shares (`tmp`, pool drives) share them.

## Lifecycle rules

PutBucketLifecycleConfiguration takes up to 1000 rules with a Prefix or a
Filter (Prefix, ObjectSizeGreaterThan, ObjectSizeLessThan, And), and the
actions Expiration (Days or Date), Transition to STANDARD_IA, and
AbortIncompleteMultipartUpload. Tag filters are refused: objects have no
tags. Rules are applied once a day, by the hourly janitor, as the user who
set them and with their access; expired objects go through the normal
delete, so with the trash setting on they land in the trash bin and can be
restored. Settings of buckets (rules, CORS, the creation time of user
buckets) are kept in `system/s3/buckets.json`, per user for user drives.

## Writes, ETags and quota

- An upload is written to `<folder>/.metadata/.s3upload/` and renamed over
  the target only once the whole body has arrived and been verified, so a
  failed upload never leaves half a file. Drives that cannot be written in
  place (WebDAV, SMB, FTP, S3 mounts, flagged `RequireBuffer`) are staged in
  the ArozOS tmp folder and then sent with `WriteStream`.
- ETags of files written over S3 are their MD5 (multipart: the MD5 of the
  part MD5s and `-N`), kept in the sidecar. Other files get a stand-in
  ending in `-1`, so clients do not take it for an MD5 and compare sizes
  and times instead.
- Only growth beyond the size of the file being replaced counts against the
  quota while an upload runs; the usage is counted again 30 seconds after a
  user's last write.
- Multipart parts are kept in `<tmp>/s3/multipart/<upload id>/`. Uploads
  untouched for 48 hours are removed every hour. CompleteMultipartUpload
  starts its 200 response with whitespace after 10 seconds, as S3 does, and
  reports a later failure inside that body.
- With the trash setting on (the default), deletes move files to the trash
  bin of their drive. When the trash bin is full the delete is refused;
  drives without a trash bin delete permanently.

## Not supported

Versioning, object locking, ACLs and bucket policies (answers report the
owner with full control), object and bucket tagging, SSE-S3 and SSE-KMS
(files are not encrypted at rest unless the client brings an SSE-C key),
website hosting, storage classes other than STANDARD and STANDARD_IA, and
SelectObjectContent. Part sizes are not checked against the 5 MiB minimum,
and objects have no size limit other than the quota and the disk.

## Testing

```bash
cd src
go test ./mod/storage/s3server/ ./mod/fileservers/servers/s3serv/
```

`sigv4_test.go` checks the signer against the examples AWS publishes,
including the chunk signatures of a streaming upload; `sigv2_test.go` checks
version 2 against the example of the S3 developer guide and signatures made
by botocore. `features_test.go` covers the parts behind the newer
operations: the CRC combination against direct CRCs, composite checksums,
SSE-C round trips, ranges, tampering and wrong keys, write conditions, CORS
matching, lifecycle rules, the bucket store, host name addressing, and the
V4A key derivation against the vector of the AWS SDK. `server_test.go` and
`r2_test.go` drive a real server with the AWS SDK for Go v2 (already a
dependency of ArozOS, for its S3 drives) over HTTP and TLS: uploads of every
payload kind, ranges, listing and paging, copy, delete and trash, multipart,
presigned URLs, permissions, quota, stream only drives, slow completes,
stored metadata, checksums of every algorithm and type, part numbers,
GetObjectAttributes, conditional writes and their races, SSE-C, user
buckets, CORS, lifecycle sweeps, virtual hosted style, requests signed with
V4A by the SDK, and a streamed V4A upload.

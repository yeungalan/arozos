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
| `mod/storage/s3server/` | The protocol: signatures, payloads, buckets, objects, listing and multipart uploads. It imports `filesystem`, `arozfs` and `quotafs` and nothing else of ArozOS. |
| `mod/fileservers/servers/s3serv/` | The file server entry: settings, access keys, endpoints and UPnP. |
| `s3server.go` (core) | Wiring: the user lookups, login IP rules, auth log and trash bin, endpoints and the list entry. |
| `web/SystemAO/disk/s3.html`, `web/SystemAO/disk/instr/s3.html` | Admin settings and the user's connection page with access keys. |
| `system/locale/system_settings/s3server.json` | Strings of both pages. |

Two existing files carry one line each: `S3ServerInit` in `network.go` and
`S3ServerShutdown` in `main.go`. Nothing is added to `go.mod`.

## How drives map to S3

- **Buckets are drives.** The bucket name is the drive id (`user`, `tmp`,
  a storage pool drive's UUID). ListBuckets returns the drives the user can
  reach, matched exactly first and then without regard to case, as many tools
  lower case bucket names. `share:/` (Shared with me) is left out by the core
  wiring: every S3 read is a download, which the owner of a shared file may
  not allow. Buckets cannot be created or deleted over S3;
  CreateBucket on a drive the user has answers BucketAlreadyOwnedByYou.
- **Keys are paths** inside the drive, separated by `/`. Folders are not
  objects: listing with a delimiter rolls them up into common prefixes, an
  empty folder is listed as a `name/` marker, and a PUT of `name/` with an
  empty body makes a folder. A key may not hold `\`, NUL or empty, `.` or
  `..` segments, and is at most 1024 bytes.
- **Hidden folders.** `.metadata` is never listed, read or written, at any
  depth. `.trash` is hidden at the root of a drive.
- **Path style only** (`http://host:8333/<bucket>/<key>`). Virtual hosted
  style (`<bucket>.host`) is not served, because drive ids are not valid
  host names. Clients must turn on "force path style".

## Authentication

- AWS Signature Version 4 in the `Authorization` header or as a presigned
  URL (at most 7 days). Signature Version 2 (`sigv2.go`) is accepted the
  same two ways, because boto3 and the AWS CLI presign with it by default
  and older tools still sign with it; it does not cover the body, so only a
  Content-MD5 sent with it is checked. Anonymous requests are refused.
  Clocks may differ by 15 minutes.
- Bodies may be unsigned, signed as a whole (`x-amz-content-sha256`) or sent
  `aws-chunked` with chunk signatures, with or without trailers. Content-MD5
  and the `x-amz-checksum-*` values (CRC32, CRC32C, CRC64NVME, SHA1, SHA256,
  in a header or a trailer) are checked before anything is published.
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

| | |
|---|---|
| Service | ListBuckets |
| Bucket | HeadBucket, CreateBucket (existing only), ListObjects, ListObjectsV2, GetBucketLocation, GetBucketVersioning, GetBucketAcl, ListMultipartUploads; the policy, CORS, lifecycle, tagging, website, encryption and object lock getters answer their "no such configuration" errors |
| Object | GetObject (Range, conditional, `response-*` overrides), HeadObject, PutObject, CopyObject, DeleteObject, DeleteObjects, GetObjectAcl |
| Multipart | CreateMultipartUpload, UploadPart, UploadPartCopy, CompleteMultipartUpload, AbortMultipartUpload, ListParts |

CORS preflight requests are answered, so browser based S3 clients work.

## Writes, ETags and quota

- An upload is written to `<folder>/.metadata/.s3upload/` and renamed over
  the target only once the whole body has arrived and been verified, so a
  failed upload never leaves half a file. Drives that cannot be written in
  place (WebDAV, SMB, FTP, S3 mounts, flagged `RequireBuffer`) are staged in
  the ArozOS tmp folder and then sent with `WriteStream`.
- ETags of files written over S3 are their MD5 (multipart: the MD5 of the
  part MD5s and `-N`), remembered by size and modification time. Other files
  get a stand-in ending in `-1`, so clients do not take it for an MD5 and
  compare sizes and times instead.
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

Virtual hosted style addressing, Signature Version 4A, versioning, object
locking, ACLs and bucket policies (answers report the owner with full
control), tagging, lifecycle rules, server side encryption options, storage
classes other than STANDARD, and SelectObjectContent. User metadata
(`x-amz-meta-*`) and the content type sent with an upload are not stored:
GET answers the type from the file extension. Part sizes are not checked
against the 5 MiB minimum, and objects have no size limit other than the
quota and the disk.

## Testing

```bash
cd src
go test ./mod/storage/s3server/ ./mod/fileservers/servers/s3serv/
```

`sigv4_test.go` checks the signer against the examples AWS publishes,
including the chunk signatures of a streaming upload; `sigv2_test.go` checks
version 2 against the example of the S3 developer guide and signatures made
by botocore. `server_test.go`
drives a real server with the AWS SDK for Go v2 (already a dependency of
ArozOS, for its S3 drives) over HTTP and TLS: uploads of every payload kind,
ranges, listing and paging, copy, delete and trash, multipart, presigned
URLs, permissions, quota, stream only drives and slow completes.

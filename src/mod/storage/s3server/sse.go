package s3server

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/md5"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
)

/*
	sse.go

	Server side encryption with customer provided keys (SSE-C). The client
	sends a 256 bit AES key with every request on the object; the server
	encrypts the data with it on the way in and decrypts it on the way out,
	and never stores the key. Without it the file on the drive cannot be
	read, by the server or by an administrator.

	Every object gets a random data key, sealed with the customer key
	(AES-256-GCM) and kept in the metadata of the object. The data is
	encrypted with AES-256-GCM in segments of 64 KiB: the nonce is the part
	number and the segment number, and the last segment of each part is
	marked in the authenticated data, so segments cannot be moved, dropped
	or cut off unnoticed, and a range is served by decrypting only the
	segments it covers. Parts of a multipart upload are encrypted as they
	arrive, so the staging folder never holds the plain data either.

	The ETag of an encrypted object is the MD5 of what is stored, not of the
	plain data, so it reveals nothing about the content. The key travels in
	a header, so SSE-C is only accepted over HTTPS, as in S3.
*/

const (
	sseAlgorithm  = "AES256"
	sseSegment    = 64 * 1024
	sseOverhead   = 16 //The GCM tag of a segment
	sseKeyAAD     = "arozos-s3-sse-c"
	sseHeader     = "X-Amz-Server-Side-Encryption-Customer-"
	sseCopyHeader = "X-Amz-Copy-Source-Server-Side-Encryption-Customer-"
)

var (
	errSSEInsecure      = errInvalidRequest.with("Requests specifying Server Side Encryption with Customer provided keys must be made over a secure connection.")
	errSSERequired      = errInvalidRequest.with("The object was stored using a form of Server Side Encryption. The correct parameters must be provided to retrieve the object.")
	errSSENotApplicable = errInvalidRequest.with("The encryption parameters are not applicable to this object.")
	errSSEKeyMismatch   = errAccessDenied.with("The customer provided key does not match the key the object was encrypted with.")
	errSSECorrupt       = errors.New("s3server: an encrypted segment does not decrypt")
)

// sseMeta is kept in the metadata of an encrypted object.
type sseMeta struct {
	Key  string `json:"key"`  //The data key, sealed with the customer key
	Size int64  `json:"size"` //Of the plain data
}

// customerKey is the key of an SSE-C request.
type customerKey struct {
	key []byte
	md5 string //Base64, as the client sent it
}

// customerKeyFrom reads the SSE-C headers starting with prefix, nil when
// there are none.
func customerKeyFrom(h http.Header, prefix string) (*customerKey, *apiError) {
	algorithm := strings.TrimSpace(h.Get(prefix + "Algorithm"))
	encoded := strings.TrimSpace(h.Get(prefix + "Key"))
	sum := strings.TrimSpace(h.Get(prefix + "Key-Md5"))
	if algorithm == "" && encoded == "" && sum == "" {
		return nil, nil
	}
	if algorithm != sseAlgorithm {
		return nil, errInvalidArgument.with("Requests specifying Server Side Encryption with Customer provided keys must provide a valid encryption algorithm. The only one is AES256.")
	}
	key, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(key) != 32 {
		return nil, errInvalidArgument.with("The secret key was invalid for the specified algorithm.")
	}
	if sum == "" {
		return nil, errInvalidArgument.with("Requests specifying Server Side Encryption with Customer provided keys must provide the client calculated MD5 of the secret key.")
	}
	digest := md5.Sum(key)
	if base64.StdEncoding.EncodeToString(digest[:]) != sum {
		return nil, errInvalidArgument.with("The calculated MD5 hash of the key did not match the hash that was provided.")
	}
	return &customerKey{key: key, md5: sum}, nil
}

// writeHeaders echoes the key, as S3 confirms an encrypted request.
func (k *customerKey) writeHeaders(h http.Header) {
	if k == nil {
		return
	}
	h.Set(sseHeader+"Algorithm", sseAlgorithm)
	h.Set(sseHeader+"Key-Md5", k.md5)
}

// customerKey reads the SSE-C headers of the request, or those of its copy
// source with sseCopyHeader.
func (q *request) customerKey(prefix string) (*customerKey, *apiError) {
	key, apiErr := customerKeyFrom(q.r.Header, prefix)
	if apiErr != nil || key == nil {
		return nil, apiErr
	}
	if !q.secure() {
		return nil, errSSEInsecure
	}
	return key, nil
}

// secure tells whether the request came over HTTPS, directly or through a
// reverse proxy on this host that says so.
func (q *request) secure() bool {
	if q.r.TLS != nil {
		return true
	}
	host, _, err := net.SplitHostPort(q.r.RemoteAddr)
	if err != nil {
		host = q.r.RemoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback() && strings.EqualFold(q.r.Header.Get("X-Forwarded-Proto"), "https")
}

func newGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// newDataKey makes the key an object is encrypted with.
func newDataKey() []byte {
	key := make([]byte, 32)
	rand.Read(key)
	return key
}

// sealDataKey encrypts a data key with the customer key.
func sealDataKey(customer *customerKey, dataKey []byte) (string, error) {
	gcm, err := newGCM(customer.key)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	rand.Read(nonce)
	return base64.StdEncoding.EncodeToString(gcm.Seal(nonce, nonce, dataKey, []byte(sseKeyAAD))), nil
}

// openDataKey decrypts a sealed data key; a wrong customer key fails here.
func openDataKey(customer *customerKey, sealed string) ([]byte, *apiError) {
	raw, err := base64.StdEncoding.DecodeString(sealed)
	gcm, gcmErr := newGCM(customer.key)
	if err != nil || gcmErr != nil || len(raw) < gcm.NonceSize() {
		return nil, errInternal
	}
	key, err := gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], []byte(sseKeyAAD))
	if err != nil {
		return nil, errSSEKeyMismatch
	}
	return key, nil
}

// objectDataKey checks the key a request gave for an object, and returns
// the data key of the object, nil if it is not encrypted.
func objectDataKey(meta *objectMeta, key *customerKey) ([]byte, *apiError) {
	encrypted := meta != nil && meta.SSE != nil
	switch {
	case encrypted && key == nil:
		return nil, errSSERequired
	case !encrypted && key != nil:
		return nil, errSSENotApplicable
	case !encrypted:
		return nil, nil
	}
	return openDataKey(key, meta.SSE.Key)
}

func segmentNonce(part uint32, segment uint64) []byte {
	nonce := make([]byte, 12)
	binary.BigEndian.PutUint32(nonce[:4], part)
	binary.BigEndian.PutUint64(nonce[4:], segment)
	return nonce
}

func segmentAAD(final bool) []byte {
	if final {
		return []byte{1}
	}
	return []byte{0}
}

// segmentCount is how many segments hold size bytes: an empty part still
// has one, so that its end is authenticated.
func segmentCount(size int64) int64 {
	if size <= 0 {
		return 1
	}
	return (size + sseSegment - 1) / sseSegment
}

// sseStoredSize is the size of size bytes once encrypted.
func sseStoredSize(size int64) int64 {
	return size + segmentCount(size)*sseOverhead
}

/*
	Encrypting
*/

// sseEncrypter reads plain data from src and returns it encrypted.
type sseEncrypter struct {
	src     io.Reader
	aead    cipher.AEAD
	part    uint32
	segment uint64
	plain   []byte //Read ahead, one byte past a segment to know the last one
	out     []byte
	pos     int
	eof     bool
	done    bool
}

func newSSEEncrypter(src io.Reader, dataKey []byte, part uint32) (*sseEncrypter, error) {
	aead, err := newGCM(dataKey)
	if err != nil {
		return nil, err
	}
	return &sseEncrypter{src: src, aead: aead, part: part, plain: make([]byte, 0, sseSegment+1)}, nil
}

func (e *sseEncrypter) Read(b []byte) (int, error) {
	for e.pos >= len(e.out) {
		if e.done {
			return 0, io.EOF
		}
		if err := e.fill(); err != nil {
			return 0, err
		}
	}
	n := copy(b, e.out[e.pos:])
	e.pos += n
	return n, nil
}

// fill encrypts the next segment.
func (e *sseEncrypter) fill() error {
	for len(e.plain) <= sseSegment && !e.eof {
		n, err := e.src.Read(e.plain[len(e.plain) : sseSegment+1])
		e.plain = e.plain[:len(e.plain)+n]
		if err == io.EOF {
			e.eof = true
		} else if err != nil {
			return err
		}
	}
	size := len(e.plain)
	if size > sseSegment {
		size = sseSegment
	}
	final := e.eof && len(e.plain) <= sseSegment
	e.out = e.aead.Seal(e.out[:0], segmentNonce(e.part, e.segment), e.plain[:size], segmentAAD(final))
	e.pos = 0
	e.segment++
	e.plain = e.plain[:copy(e.plain, e.plain[size:])]
	e.done = final
	return nil
}

/*
	Decrypting
*/

// ssePart is where one part of an encrypted object lies.
type ssePart struct {
	number      uint32
	size        int64 //Plain
	plainStart  int64
	cipherStart int64
}

// sseLayout lists the parts of an encrypted object and its stored size.
func sseLayout(meta *objectMeta) ([]ssePart, int64) {
	parts := []ssePart{}
	if len(meta.Parts) == 0 {
		parts = append(parts, ssePart{number: 0, size: meta.SSE.Size})
	} else {
		for _, part := range meta.Parts {
			parts = append(parts, ssePart{number: uint32(part.Number), size: part.Size})
		}
	}
	plain, stored := int64(0), int64(0)
	for i := range parts {
		parts[i].plainStart, parts[i].cipherStart = plain, stored
		plain += parts[i].size
		stored += sseStoredSize(parts[i].size)
	}
	return parts, stored
}

// sseReader serves the plain data of an encrypted object, with seeking.
type sseReader struct {
	src   io.ReadSeekCloser
	aead  cipher.AEAD
	parts []ssePart
	size  int64
	pos   int64

	loaded  bool
	part    int
	segment int64
	data    []byte
	buf     []byte
}

func newSSEReader(src io.ReadSeekCloser, dataKey []byte, meta *objectMeta) (*sseReader, error) {
	aead, err := newGCM(dataKey)
	if err != nil {
		return nil, err
	}
	parts, _ := sseLayout(meta)
	return &sseReader{src: src, aead: aead, parts: parts, size: meta.SSE.Size, buf: make([]byte, sseSegment+sseOverhead)}, nil
}

func (s *sseReader) Read(b []byte) (int, error) {
	if s.pos >= s.size {
		return 0, io.EOF
	}
	index := len(s.parts) - 1
	for i, part := range s.parts {
		if s.pos < part.plainStart+part.size {
			index = i
			break
		}
	}
	part := s.parts[index]
	offset := s.pos - part.plainStart
	segment := offset / sseSegment
	if !s.loaded || s.part != index || s.segment != segment {
		if err := s.load(index, segment); err != nil {
			return 0, err
		}
	}
	n := copy(b, s.data[offset-segment*sseSegment:])
	s.pos += int64(n)
	return n, nil
}

// load decrypts one segment.
func (s *sseReader) load(index int, segment int64) error {
	part := s.parts[index]
	plainSize := part.size - segment*sseSegment
	if plainSize > sseSegment {
		plainSize = sseSegment
	}
	if _, err := s.src.Seek(part.cipherStart+segment*(sseSegment+sseOverhead), io.SeekStart); err != nil {
		return err
	}
	stored := s.buf[:plainSize+sseOverhead]
	if _, err := io.ReadFull(s.src, stored); err != nil {
		return errSSECorrupt
	}
	final := segment == segmentCount(part.size)-1
	data, err := s.aead.Open(s.data[:0], segmentNonce(part.number, uint64(segment)), stored, segmentAAD(final))
	if err != nil {
		s.loaded = false
		return errSSECorrupt
	}
	s.data, s.loaded, s.part, s.segment = data, true, index, segment
	return nil
}

func (s *sseReader) Seek(offset int64, whence int) (int64, error) {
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

func (s *sseReader) Close() error {
	return s.src.Close()
}

// openContent opens what a client reads of an object: the file, or the
// plain data of an encrypted one. It returns the size of that content.
func (q *request) openContent(obj *object, info os.FileInfo, meta *objectMeta, dataKey []byte) (io.ReadSeekCloser, int64, error) {
	content, err := openSeeker(obj.fsh, obj.rpath, info.Size())
	if err != nil {
		return nil, 0, err
	}
	if dataKey == nil {
		return content, info.Size(), nil
	}
	if _, stored := sseLayout(meta); stored != info.Size() {
		content.Close()
		return nil, 0, errSSECorrupt
	}
	reader, err := newSSEReader(content, dataKey, meta)
	if err != nil {
		content.Close()
		return nil, 0, err
	}
	return reader, meta.SSE.Size, nil
}

package s3server

import (
	"bufio"
	"bytes"
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"hash"
	"hash/crc32"
	"hash/crc64"
	"io"
	"net/http"
	"strconv"
	"strings"
)

/*
	payload.go

	Reads the body of an upload and proves it is what the client meant to
	send. Depending on x-amz-content-sha256 the body is plain (with or without
	a SHA-256 to check) or aws-chunked: chunks that each carry a signature,
	optionally followed by trailing headers holding a checksum, which is how
	recent AWS SDKs upload. Every way the body can be checked (SHA-256,
	Content-MD5, x-amz-checksum-*) is checked, and only once the whole body
	has been read: nothing is published before verify returns nil.
*/

const (
	maxChunkLine   = 4096
	maxTrailerSize = 16 * 1024
)

// crc64NVME is the table of the CRC-64/NVME checksum S3 offers
var crc64NVME = crc64.MakeTable(0x9a6c9329ac4bc9b5)

// newChecksum returns the hash of an x-amz-checksum-* algorithm, or nil.
func newChecksum(algorithm string) hash.Hash {
	switch strings.ToLower(algorithm) {
	case "crc32":
		return crc32.NewIEEE()
	case "crc32c":
		return crc32.New(crc32.MakeTable(crc32.Castagnoli))
	case "crc64nvme":
		return crc64.New(crc64NVME)
	case "sha1":
		return sha1.New()
	case "sha256":
		return sha256.New()
	}
	return nil
}

var checksumAlgorithms = []string{"crc32", "crc32c", "crc64nvme", "sha1", "sha256"}

// payload is the decoded body of a request, hashed as it is read.
type payload struct {
	reader io.Reader
	n      int64

	md5     hash.Hash
	wantMD5 []byte

	sha     hash.Hash //Only when a SHA-256 of the body was signed
	wantSHA string

	checksum     hash.Hash            //An x-amz-checksum-* header or trailer
	checksumName string               //e.g. x-amz-checksum-crc32
	wantChecksum string               //From the header; a trailer fills it at the end
	extra        map[string]hash.Hash //Checksums to record that the client did not send

	chunked  *chunkedReader
	declared int64 //Decoded length the client announced, -1 when unknown
}

// newPayload prepares the body of r, signed as auth says.
func newPayload(r *http.Request, auth *authResult) (*payload, *apiError) {
	p := &payload{md5: md5.New(), declared: r.ContentLength}
	var body io.Reader = r.Body
	if r.Body == nil {
		body = bytes.NewReader(nil)
	}

	if contentMD5 := r.Header.Get("Content-Md5"); contentMD5 != "" {
		want, err := base64.StdEncoding.DecodeString(contentMD5)
		if err != nil || len(want) != md5.Size {
			return nil, errInvalidDigest
		}
		p.wantMD5 = want
	}

	for _, algorithm := range checksumAlgorithms {
		name := "x-amz-checksum-" + algorithm
		if value := r.Header.Get(name); value != "" {
			p.checksum, p.checksumName, p.wantChecksum = newChecksum(algorithm), name, value
			break
		}
	}

	switch auth.payload {
	case streamingPayload, streamingPayloadTrail, streamingUnsignedTrail, streamingPayloadV4A, streamingPayloadV4ATrail:
		signed := auth.payload != streamingUnsignedTrail
		trailer := auth.payload != streamingPayload && auth.payload != streamingPayloadV4A
		p.chunked = newChunkedReader(body, auth, signed, trailer)
		body = p.chunked
		p.declared = -1
		if decoded := r.Header.Get("X-Amz-Decoded-Content-Length"); decoded != "" {
			if n, err := strconv.ParseInt(decoded, 10, 64); err == nil && n >= 0 {
				p.declared = n
			}
		}
		//The checksum comes after the body; its name is announced up front
		if trailer && p.checksum == nil {
			for _, name := range strings.Split(r.Header.Get("X-Amz-Trailer"), ",") {
				name = strings.ToLower(strings.TrimSpace(name))
				if h := newChecksum(strings.TrimPrefix(name, "x-amz-checksum-")); h != nil && strings.HasPrefix(name, "x-amz-checksum-") {
					p.checksum, p.checksumName = h, name
					break
				}
			}
		}
	case unsignedPayload:
	default:
		if len(auth.payload) != 64 {
			return nil, errContentSHA256Mismatch.with("x-amz-content-sha256 must be UNSIGNED-PAYLOAD, a streaming mode or the SHA-256 of the body.")
		}
		p.sha, p.wantSHA = sha256.New(), strings.ToLower(auth.payload)
	}

	p.reader = body
	return p, nil
}

func (p *payload) Read(b []byte) (int, error) {
	n, err := p.reader.Read(b)
	if n > 0 {
		p.n += int64(n)
		p.md5.Write(b[:n])
		if p.sha != nil {
			p.sha.Write(b[:n])
		}
		if p.checksum != nil {
			p.checksum.Write(b[:n])
		}
		for _, h := range p.extra {
			h.Write(b[:n])
		}
	}
	return n, err
}

// sentAlgorithm is the checksum algorithm the client sent, "" for none.
func (p *payload) sentAlgorithm() string {
	return strings.TrimPrefix(p.checksumName, "x-amz-checksum-")
}

// compute asks for the checksum of an algorithm to be taken as well. Call
// it before reading.
func (p *payload) compute(algorithm string) {
	if algorithm == "" || algorithm == p.sentAlgorithm() {
		return
	}
	if h := newChecksum(algorithm); h != nil {
		if p.extra == nil {
			p.extra = map[string]hash.Hash{}
		}
		p.extra[algorithm] = h
	}
}

// sum is the base64 checksum of what was read, "" if it was not taken.
func (p *payload) sum(algorithm string) string {
	if algorithm != "" && algorithm == p.sentAlgorithm() {
		return base64.StdEncoding.EncodeToString(p.checksum.Sum(nil))
	}
	if h, ok := p.extra[algorithm]; ok {
		return base64.StdEncoding.EncodeToString(h.Sum(nil))
	}
	return ""
}

// verify checks everything the client declared about the body. Call it once
// Read returned io.EOF.
func (p *payload) verify() *apiError {
	if p.chunked != nil && p.chunked.err != nil {
		return toAPIError(p.chunked.err)
	}
	if p.declared >= 0 && p.n != p.declared {
		return errIncompleteBody
	}
	if p.sha != nil && hex.EncodeToString(p.sha.Sum(nil)) != p.wantSHA {
		return errContentSHA256Mismatch
	}
	if p.wantMD5 != nil && !bytes.Equal(p.md5.Sum(nil), p.wantMD5) {
		return errBadDigest
	}
	if p.checksum != nil {
		want := p.wantChecksum
		if want == "" && p.chunked != nil {
			want = p.chunked.trailers[p.checksumName]
		}
		if want != "" && base64.StdEncoding.EncodeToString(p.checksum.Sum(nil)) != want {
			return errBadDigest
		}
	}
	return nil
}

// etag is the MD5 of what was read, as S3 reports it for a single upload.
func (p *payload) etag() string {
	return hex.EncodeToString(p.md5.Sum(nil))
}

// readAll reads a small body, such as the XML of a request, and verifies it.
func readAll(r *http.Request, auth *authResult, limit int64) ([]byte, *apiError) {
	p, apiErr := newPayload(r, auth)
	if apiErr != nil {
		return nil, apiErr
	}
	data, err := io.ReadAll(io.LimitReader(p, limit+1))
	if err != nil {
		return nil, toAPIError(err)
	}
	if int64(len(data)) > limit {
		return nil, errEntityTooLarge
	}
	if apiErr := p.verify(); apiErr != nil {
		return nil, apiErr
	}
	return data, nil
}

// chunkedReader decodes an aws-chunked body:
//
//	<hex size>[;chunk-signature=<sig>]\r\n<data>\r\n ... 0[;chunk-signature=<sig>]\r\n[trailers]\r\n
//
// Each chunk signature chains on the previous one, starting from the
// signature of the request, so chunks cannot be dropped, reordered or
// changed.
type chunkedReader struct {
	r       *bufio.Reader
	auth    *authResult
	signed  bool
	trailer bool

	previous  string //Last verified signature
	want      string //Signature of the chunk being read
	chunkHash hash.Hash
	remaining int64
	started   bool
	done      bool
	err       error

	trailers map[string]string
}

var (
	errChunkFormat    = errInvalidRequest.with("The aws-chunked body is malformed.")
	errChunkSignature = errSignatureMismatch.with("The signature of a chunk of the body does not match.")
)

func newChunkedReader(body io.Reader, auth *authResult, signed, trailer bool) *chunkedReader {
	return &chunkedReader{
		r:         bufio.NewReaderSize(body, 64*1024),
		auth:      auth,
		signed:    signed,
		trailer:   trailer,
		previous:  auth.signature,
		chunkHash: sha256.New(),
		trailers:  map[string]string{},
	}
}

func (c *chunkedReader) fail(err error) (int, error) {
	if c.err == nil {
		c.err = err
	}
	return 0, c.err
}

func (c *chunkedReader) Read(b []byte) (int, error) {
	if c.err != nil {
		return 0, c.err
	}
	for c.remaining == 0 {
		if c.done {
			return 0, io.EOF
		}
		if c.started {
			//The chunk just read ends with CRLF, then its signature counts
			if err := c.expectCRLF(); err != nil {
				return c.fail(err)
			}
			if err := c.checkChunk(); err != nil {
				return c.fail(err)
			}
		}
		if err := c.nextChunk(); err != nil {
			return c.fail(err)
		}
	}
	if int64(len(b)) > c.remaining {
		b = b[:c.remaining]
	}
	n, err := c.r.Read(b)
	if n > 0 {
		c.remaining -= int64(n)
		c.chunkHash.Write(b[:n])
	}
	if err == io.EOF && c.remaining > 0 {
		return c.failAfter(n, errIncompleteBody)
	}
	if err != nil && err != io.EOF {
		return c.failAfter(n, err)
	}
	return n, nil
}

func (c *chunkedReader) failAfter(n int, err error) (int, error) {
	c.err = err
	return n, err
}

// checkChunk verifies the signature of the chunk just read.
func (c *chunkedReader) checkChunk() error {
	if !c.signed {
		c.chunkHash.Reset()
		return nil
	}
	next, ok := c.auth.verifyChunk(c.previous, hex.EncodeToString(c.chunkHash.Sum(nil)), c.want)
	c.chunkHash.Reset()
	if !ok {
		return errChunkSignature
	}
	c.previous = next
	return nil
}

// hmacEqual compares two hex signatures in constant time
func hmacEqual(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(strings.ToLower(b))) == 1
}

// nextChunk reads the header line of the next chunk.
func (c *chunkedReader) nextChunk() error {
	line, err := c.readLine()
	if err != nil {
		if err == io.EOF {
			return errIncompleteBody
		}
		return err
	}
	sizeText, extensions, _ := strings.Cut(line, ";")
	size, err := strconv.ParseInt(strings.TrimSpace(sizeText), 16, 64)
	if err != nil || size < 0 {
		return errChunkFormat
	}
	c.want = ""
	for _, ext := range strings.Split(extensions, ";") {
		if name, value, ok := strings.Cut(strings.TrimSpace(ext), "="); ok && name == "chunk-signature" {
			c.want = value
		}
	}
	if c.signed && c.want == "" {
		return errChunkFormat
	}
	c.started = true
	c.remaining = size
	if size > 0 {
		return nil
	}

	//The last chunk is empty, and is signed like any other
	if err := c.checkChunk(); err != nil {
		return err
	}
	c.done = true
	return c.readTrailers()
}

// readTrailers reads what follows the last chunk: an empty line, or the
// trailing headers and then an empty line.
func (c *chunkedReader) readTrailers() error {
	canonical := strings.Builder{}
	signature := ""
	total := 0
	first := true
	for {
		line, err := c.readLine()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if line == "" {
			if first && c.trailer {
				//Some encoders end the last chunk with CRLF before the trailers
				first = false
				continue
			}
			break
		}
		first = false
		total += len(line)
		if total > maxTrailerSize {
			return errChunkFormat
		}
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			return errChunkFormat
		}
		name, value = strings.ToLower(strings.TrimSpace(name)), strings.TrimSpace(value)
		if name == "x-amz-trailer-signature" {
			signature = value
			continue
		}
		c.trailers[name] = value
		canonical.WriteString(name + ":" + value + "\n")
	}
	if c.signed && c.trailer && len(c.trailers) > 0 {
		if !c.auth.verifyTrailer(c.previous, canonical.String(), signature) {
			return errChunkSignature
		}
	}
	return nil
}

func (c *chunkedReader) readLine() (string, error) {
	line, err := c.r.ReadSlice('\n')
	if err == bufio.ErrBufferFull || len(line) > maxChunkLine {
		return "", errChunkFormat
	}
	if err != nil {
		if err == io.EOF && len(line) == 0 {
			return "", io.EOF
		}
		if err != io.EOF {
			return "", err
		}
	}
	return strings.TrimRight(string(line), "\r\n"), nil
}

func (c *chunkedReader) expectCRLF() error {
	cr, err := c.r.ReadByte()
	if err != nil {
		return errIncompleteBody
	}
	if cr == '\n' {
		return nil
	}
	lf, err := c.r.ReadByte()
	if err != nil || cr != '\r' || lf != '\n' {
		return errChunkFormat
	}
	return nil
}

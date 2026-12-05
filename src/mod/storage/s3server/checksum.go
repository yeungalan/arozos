package s3server

import (
	"encoding/base64"
	"net/http"
	"strconv"
	"strings"
)

/*
	checksum.go

	The additional checksums of S3: CRC32, CRC32C, CRC64NVME, SHA1 and
	SHA256. A single upload has a FULL_OBJECT checksum over its data. A
	multipart upload has either a FULL_OBJECT checksum, computed over the
	joined data (CRC algorithms only), or a COMPOSITE one: the checksum of
	the checksums of its parts, sent as <base64>-<part count>. Objects
	uploaded without a checksum get a CRC64NVME, as S3 does since 2025, so
	every object written over S3 can be checked on download.
*/

const (
	checksumFullObject = "FULL_OBJECT"
	checksumComposite  = "COMPOSITE"
	defaultChecksum    = "crc64nvme"
)

// checksumValue is the checksum of an object.
type checksumValue struct {
	Algorithm string `json:"algorithm"` //Lower case: crc32, crc32c, ...
	Type      string `json:"type"`      //FULL_OBJECT or COMPOSITE
	Value     string `json:"value"`     //Base64, without the -N of a composite
	Parts     int    `json:"parts,omitempty"`
}

// headerValue is the value sent in x-amz-checksum-<algorithm>.
func (c *checksumValue) headerValue() string {
	if c.Type == checksumComposite && c.Parts > 0 {
		return c.Value + "-" + strconv.Itoa(c.Parts)
	}
	return c.Value
}

// writeHeaders sends the checksum of an object.
func (c *checksumValue) writeHeaders(h http.Header) {
	if c == nil {
		return
	}
	h.Set("x-amz-checksum-"+c.Algorithm, c.headerValue())
	h.Set("X-Amz-Checksum-Type", c.Type)
}

func validChecksumAlgorithm(algorithm string) bool {
	for _, known := range checksumAlgorithms {
		if known == algorithm {
			return true
		}
	}
	return false
}

// multipartChecksum reads x-amz-checksum-algorithm and x-amz-checksum-type
// of CreateMultipartUpload. explicit is false when the client asked for
// none, and the default CRC64NVME is kept for the object.
func multipartChecksum(h http.Header) (algorithm, kind string, explicit bool, apiErr *apiError) {
	algorithm = strings.ToLower(strings.TrimSpace(h.Get("X-Amz-Checksum-Algorithm")))
	kind = strings.ToUpper(strings.TrimSpace(h.Get("X-Amz-Checksum-Type")))
	if algorithm == "" {
		if kind != "" {
			return "", "", false, errInvalidRequest.with("The x-amz-checksum-type header can only be used with the x-amz-checksum-algorithm header.")
		}
		return defaultChecksum, checksumFullObject, false, nil
	}
	if !validChecksumAlgorithm(algorithm) {
		return "", "", false, errInvalidRequest.with("Checksum algorithm provided is unsupported. Please try again with any of the valid types: [CRC32, CRC32C, CRC64NVME, SHA1, SHA256]")
	}
	if kind == "" {
		kind = checksumComposite
		if algorithm == "crc64nvme" {
			kind = checksumFullObject
		}
	}
	switch {
	case kind != checksumComposite && kind != checksumFullObject:
		return "", "", false, errInvalidRequest.with("Value for x-amz-checksum-type header is invalid.")
	case kind == checksumFullObject && (algorithm == "sha1" || algorithm == "sha256"):
		return "", "", false, errInvalidRequest.with("The FULL_OBJECT checksum type cannot be used with the " + algorithm + " checksum algorithm.")
	case kind == checksumComposite && algorithm == "crc64nvme":
		return "", "", false, errInvalidRequest.with("The COMPOSITE checksum type cannot be used with the crc64nvme checksum algorithm.")
	}
	return algorithm, kind, true, nil
}

// compositeChecksum is the checksum of the raw checksums of the parts.
func compositeChecksum(algorithm string, parts []string) (string, *apiError) {
	h := newChecksum(algorithm)
	if h == nil {
		return "", errInvalidRequest
	}
	for _, part := range parts {
		raw, err := base64.StdEncoding.DecodeString(part)
		if err != nil || part == "" {
			return "", errInvalidPart.with("A part has no " + strings.ToUpper(algorithm) + " checksum.")
		}
		h.Write(raw)
	}
	return base64.StdEncoding.EncodeToString(h.Sum(nil)), nil
}

// crcPolynomials are the reflected polynomials of the CRC algorithms, and
// their widths in bits.
var crcPolynomials = map[string]struct {
	poly  uint64
	width int
}{
	"crc32":     {0xedb88320, 32},
	"crc32c":    {0x82f63b78, 32},
	"crc64nvme": {0x9a6c9329ac4bc9b5, 64},
}

// fullObjectChecksum is the CRC of the joined parts, combined from the CRCs
// of the parts without reading them again (which an encrypted upload could
// not do, as its parts are stored encrypted).
func fullObjectChecksum(algorithm string, parts []partMeta) (string, *apiError) {
	crc, ok := crcPolynomials[algorithm]
	if !ok {
		return "", errInvalidRequest.with("The FULL_OBJECT checksum type cannot be used with the " + algorithm + " checksum algorithm.")
	}
	bytes := crc.width / 8
	total := uint64(0)
	for i, part := range parts {
		raw, err := base64.StdEncoding.DecodeString(part.Checksum)
		if err != nil || len(raw) != bytes {
			return "", errInvalidPart.with("A part has no " + strings.ToUpper(algorithm) + " checksum.")
		}
		value := uint64(0)
		for _, b := range raw {
			value = value<<8 | uint64(b)
		}
		if i == 0 {
			total = value
			continue
		}
		total = crcCombine(total, value, part.Size, crc.poly, crc.width)
	}
	out := make([]byte, bytes)
	for i := bytes - 1; i >= 0; i-- {
		out[i] = byte(total)
		total >>= 8
	}
	return base64.StdEncoding.EncodeToString(out), nil
}

// crcCombine returns the CRC of A followed by B from the CRCs of both and
// the length of B: the method of zlib's crc32_combine, for any reflected
// CRC with all ones as its initial value and final XOR.
func crcCombine(crc1, crc2 uint64, len2 int64, poly uint64, width int) uint64 {
	if len2 <= 0 {
		return crc1
	}
	times := func(matrix []uint64, vector uint64) uint64 {
		sum := uint64(0)
		for i := 0; vector != 0; i, vector = i+1, vector>>1 {
			if vector&1 != 0 {
				sum ^= matrix[i]
			}
		}
		return sum
	}
	square := func(result, matrix []uint64) {
		for n := range matrix {
			result[n] = times(matrix, matrix[n])
		}
	}
	even, odd := make([]uint64, width), make([]uint64, width)
	//The operator for one zero bit
	odd[0] = poly
	row := uint64(1)
	for n := 1; n < width; n++ {
		odd[n] = row
		row <<= 1
	}
	square(even, odd) //Two zero bits
	square(odd, even) //Four zero bits
	//Apply len2 zero bytes to crc1
	for {
		square(even, odd)
		if len2&1 != 0 {
			crc1 = times(even, crc1)
		}
		if len2 >>= 1; len2 == 0 {
			break
		}
		square(odd, even)
		if len2&1 != 0 {
			crc1 = times(odd, crc1)
		}
		if len2 >>= 1; len2 == 0 {
			break
		}
	}
	return crc1 ^ crc2
}

// sameChecksum compares two base64 checksums, ignoring the -N of a
// composite one.
func sameChecksum(given, have string) bool {
	given = strings.TrimSpace(given)
	if i := strings.LastIndex(given, "-"); i > 0 {
		if _, err := strconv.Atoi(given[i+1:]); err == nil {
			given = given[:i]
		}
	}
	return given == have
}

// checksumFields are the Checksum* elements of the XML bodies that carry a
// checksum.
type checksumFields struct {
	ChecksumCRC32     string `xml:"ChecksumCRC32,omitempty"`
	ChecksumCRC32C    string `xml:"ChecksumCRC32C,omitempty"`
	ChecksumCRC64NVME string `xml:"ChecksumCRC64NVME,omitempty"`
	ChecksumSHA1      string `xml:"ChecksumSHA1,omitempty"`
	ChecksumSHA256    string `xml:"ChecksumSHA256,omitempty"`
}

func (c *checksumFields) field(algorithm string) *string {
	switch algorithm {
	case "crc32":
		return &c.ChecksumCRC32
	case "crc32c":
		return &c.ChecksumCRC32C
	case "crc64nvme":
		return &c.ChecksumCRC64NVME
	case "sha1":
		return &c.ChecksumSHA1
	case "sha256":
		return &c.ChecksumSHA256
	}
	return nil
}

func (c *checksumFields) set(algorithm, value string) {
	if f := c.field(algorithm); f != nil {
		*f = value
	}
}

func (c *checksumFields) get(algorithm string) string {
	if f := c.field(algorithm); f != nil {
		return *f
	}
	return ""
}

// given returns the one checksum present, by algorithm.
func (c *checksumFields) given() (string, string) {
	for _, algorithm := range checksumAlgorithms {
		if value := c.get(algorithm); value != "" {
			return algorithm, value
		}
	}
	return "", ""
}

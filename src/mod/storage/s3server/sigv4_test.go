package s3server

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The examples of the Amazon documentation, with their published signatures:
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
const (
	exampleAccessKey = "AKIAIOSFODNN7EXAMPLE"
	exampleSecret    = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
)

var exampleTime = time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC)

func exampleLookup(accessKey string) (*Credential, error) {
	if accessKey != exampleAccessKey {
		return nil, errors.New("no such key")
	}
	return &Credential{AccessKey: exampleAccessKey, Secret: exampleSecret, Username: "alice"}, nil
}

func TestVerifySignatureHeaderExamples(t *testing.T) {
	tests := []struct {
		name    string
		method  string
		target  string
		headers map[string]string
		want    *apiError
	}{
		{
			name:   "GET object with a range",
			method: http.MethodGet,
			target: "http://examplebucket.s3.amazonaws.com/test.txt",
			headers: map[string]string{
				"Range":                "bytes=0-9",
				"X-Amz-Content-Sha256": emptySHA256,
				"X-Amz-Date":           "20130524T000000Z",
				"Authorization":        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
			},
		},
		{
			name:   "GET bucket lifecycle",
			method: http.MethodGet,
			target: "http://examplebucket.s3.amazonaws.com/?lifecycle",
			headers: map[string]string{
				"X-Amz-Content-Sha256": emptySHA256,
				"X-Amz-Date":           "20130524T000000Z",
				"Authorization":        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;x-amz-content-sha256;x-amz-date,Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
			},
		},
		{
			name:   "GET bucket with list parameters",
			method: http.MethodGet,
			target: "http://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J",
			headers: map[string]string{
				"X-Amz-Content-Sha256": emptySHA256,
				"X-Amz-Date":           "20130524T000000Z",
				"Authorization":        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;x-amz-content-sha256;x-amz-date,Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
			},
		},
		{
			name:   "a changed header",
			method: http.MethodGet,
			target: "http://examplebucket.s3.amazonaws.com/test.txt",
			headers: map[string]string{
				"Range":                "bytes=0-99",
				"X-Amz-Content-Sha256": emptySHA256,
				"X-Amz-Date":           "20130524T000000Z",
				"Authorization":        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
			},
			want: errSignatureMismatch,
		},
		{
			name:   "an unknown access key",
			method: http.MethodGet,
			target: "http://examplebucket.s3.amazonaws.com/test.txt",
			headers: map[string]string{
				"X-Amz-Content-Sha256": emptySHA256,
				"X-Amz-Date":           "20130524T000000Z",
				"Authorization":        "AWS4-HMAC-SHA256 Credential=AKIDNOTKNOWN/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
			},
			want: errInvalidAccessKey,
		},
		{
			name:   "an algorithm other than version 4, 4A or 2",
			method: http.MethodGet,
			target: "http://examplebucket.s3.amazonaws.com/test.txt",
			headers: map[string]string{
				"X-Amz-Date":    "20130524T000000Z",
				"Authorization": "AWS4-HMAC-SHA512 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host,Signature=00",
			},
			want: errUnsupportedAuth,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, tt.target, nil)
			for name, value := range tt.headers {
				r.Header.Set(name, value)
			}
			result, apiErr := verifySignature(r, exampleLookup, exampleTime, "")
			if tt.want == nil {
				if apiErr != nil {
					t.Fatalf("verifySignature() = %v, want it to pass", apiErr)
				}
				if result.cred.Username != "alice" {
					t.Errorf("signed in as %q, want alice", result.cred.Username)
				}
				return
			}
			if apiErr == nil || apiErr.Code != tt.want.Code {
				t.Fatalf("verifySignature() = %v, want %s", apiErr, tt.want.Code)
			}
		})
	}
}

func TestVerifySignatureClockSkew(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "http://examplebucket.s3.amazonaws.com/test.txt", nil)
	r.Header.Set("Range", "bytes=0-9")
	r.Header.Set("X-Amz-Content-Sha256", emptySHA256)
	r.Header.Set("X-Amz-Date", "20130524T000000Z")
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")
	tests := []struct {
		name string
		now  time.Time
		ok   bool
	}{
		{"on time", exampleTime, true},
		{"ten minutes late", exampleTime.Add(10 * time.Minute), true},
		{"twenty minutes late", exampleTime.Add(20 * time.Minute), false},
		{"twenty minutes early", exampleTime.Add(-20 * time.Minute), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, apiErr := verifySignature(r, exampleLookup, tt.now, "")
			if tt.ok && apiErr != nil {
				t.Fatalf("verifySignature() = %v, want it to pass", apiErr)
			}
			if !tt.ok && (apiErr == nil || apiErr.Code != errRequestTimeTooSkewed.Code) {
				t.Fatalf("verifySignature() = %v, want RequestTimeTooSkewed", apiErr)
			}
		})
	}
}

func TestVerifyPresignedExample(t *testing.T) {
	// https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
	const target = "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
	tests := []struct {
		name   string
		target string
		now    time.Time
		want   *apiError
	}{
		{"valid", target, exampleTime.Add(time.Hour), nil},
		{"expired", target, exampleTime.Add(25 * time.Hour), errExpiredPresign},
		{"tampered", strings.Replace(target, "test.txt", "other.txt", 1), exampleTime, errSignatureMismatch},
		{"longer than a week", strings.Replace(target, "X-Amz-Expires=86400", "X-Amz-Expires=704800", 1), exampleTime, errInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, tt.target, nil)
			_, apiErr := verifySignature(r, exampleLookup, tt.now, "")
			if tt.want == nil {
				if apiErr != nil {
					t.Fatalf("verifySignature() = %v, want it to pass", apiErr)
				}
				return
			}
			if apiErr == nil || apiErr.Code != tt.want.Code || apiErr.Message != tt.want.Message && tt.want != errInvalidArgument {
				t.Fatalf("verifySignature() = %v, want %v", apiErr, tt.want)
			}
		})
	}
}

// chunkedExample builds the streamed upload of the Amazon documentation:
// https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-streaming.html
func chunkedExample(t *testing.T, mutate func([]byte) []byte) *http.Request {
	t.Helper()
	var body bytes.Buffer
	body.WriteString("10000;chunk-signature=ad80c730a21e5b8d04586a2213dd63b9a0e99e0e2307b0ade35a65485a288648\r\n")
	body.Write(bytes.Repeat([]byte("a"), 65536))
	body.WriteString("\r\n400;chunk-signature=0055627c9e194cb4542bae2aa5492e3c1575bbb81b612b7d234b86a503ef5497\r\n")
	body.Write(bytes.Repeat([]byte("a"), 1024))
	body.WriteString("\r\n0;chunk-signature=b6c6ea8a5354eaf15b3cb7646744f4275b71ea724fed81ceb9323e279d449df9\r\n\r\n")
	data := body.Bytes()
	if mutate != nil {
		data = mutate(data)
	}
	r := httptest.NewRequest(http.MethodPut, "http://s3.amazonaws.com/examplebucket/chunkObject.txt", bytes.NewReader(data))
	r.Header.Set("X-Amz-Date", "20130524T000000Z")
	r.Header.Set("X-Amz-Storage-Class", "REDUCED_REDUNDANCY")
	r.Header.Set("X-Amz-Content-Sha256", streamingPayload)
	r.Header.Set("Content-Encoding", "aws-chunked")
	r.Header.Set("X-Amz-Decoded-Content-Length", "66560")
	r.Header.Set("Content-Length", strconv.Itoa(66824))
	r.ContentLength = 66824
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=content-encoding;content-length;host;x-amz-content-sha256;x-amz-date;x-amz-decoded-content-length;x-amz-storage-class,Signature=4f232c4386841ef735655705268965c44a0e4690baa4adea153f7db9fa80a0a9")
	return r
}

func TestChunkedPayloadExample(t *testing.T) {
	tests := []struct {
		name   string
		mutate func([]byte) []byte
		want   string //Error code, "" for success
	}{
		{name: "as published"},
		{
			name: "a changed byte",
			mutate: func(b []byte) []byte {
				b[200] = 'b'
				return b
			},
			want: errSignatureMismatch.Code,
		},
		{
			name: "the last chunk dropped",
			mutate: func(b []byte) []byte {
				return b[:bytes.LastIndex(b, []byte("0;chunk-signature"))]
			},
			want: errIncompleteBody.Code,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := chunkedExample(t, tt.mutate)
			auth, apiErr := verifySignature(r, exampleLookup, exampleTime, "")
			if apiErr != nil {
				t.Fatalf("verifySignature() = %v", apiErr)
			}
			p, apiErr := newPayload(r, auth)
			if apiErr != nil {
				t.Fatalf("newPayload() = %v", apiErr)
			}
			data, readErr := io.ReadAll(p)
			apiErr = p.verify()
			if tt.want == "" {
				if readErr != nil || apiErr != nil {
					t.Fatalf("read error %v, verify() = %v", readErr, apiErr)
				}
				if !bytes.Equal(data, bytes.Repeat([]byte("a"), 66560)) {
					t.Fatalf("decoded %d bytes, not the 66560 that were sent", len(data))
				}
				return
			}
			if apiErr == nil || apiErr.Code != tt.want {
				t.Fatalf("verify() = %v (read error %v), want %s", apiErr, readErr, tt.want)
			}
		})
	}
}

func TestAWSURIEncode(t *testing.T) {
	tests := []struct {
		in          string
		encodeSlash bool
		want        string
	}{
		{"/photos/a b.jpg", false, "/photos/a%20b.jpg"},
		{"a+b=c&d", true, "a%2Bb%3Dc%26d"},
		{"x/y", true, "x%2Fy"},
		{"~-_.", true, "~-_."},
		{"中", false, "%E4%B8%AD"},
	}
	for _, tt := range tests {
		if got := awsURIEncode(tt.in, tt.encodeSlash); got != tt.want {
			t.Errorf("awsURIEncode(%q, %v) = %q, want %q", tt.in, tt.encodeSlash, got, tt.want)
		}
	}
}

package s3server

import (
	"bytes"
	"crypto/md5"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The signatures below are the example of the S3 developer guide and ones
// botocore's HmacV1Auth / HmacV1QueryAuth made for the same credentials.
const v2Host = "http://127.0.0.1:8333"

func TestVerifySignatureV2Header(t *testing.T) {
	docTime := time.Date(2007, 3, 27, 19, 36, 42, 0, time.UTC)
	botoTime := time.Date(2007, 3, 27, 21, 15, 45, 0, time.UTC)
	tests := []struct {
		name    string
		method  string
		target  string
		headers map[string]string
		now     time.Time
		want    *apiError
	}{
		{
			name:    "the example of the developer guide",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 19:36:42 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE:bWq2s1WEIj+Ydj0vQ697zp+IXMU="},
			now:     docTime,
		},
		{
			name:   "a PUT with Content-MD5, Content-Type and x-amz headers",
			method: http.MethodPut,
			target: v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{
				"Date":                    "Tue, 27 Mar 2007 21:15:45 +0000",
				"Content-Type":            "image/jpeg",
				"Content-MD5":             "4gJE4saaMU4BqNR0kLY+lw==",
				"X-Amz-Meta-Reviewedby":   "joe@johnsmith.net",
				"X-Amz-Meta-Filechecksum": "0x02661779",
				"Authorization":           "AWS AKIAIOSFODNN7EXAMPLE:04pmGz1RUBf1Ldp6oYTX43a7uO8=",
			},
			now: botoTime,
		},
		{
			name:    "a subresource",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/photos/puppy.jpg?acl",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 21:15:45 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE:c2aiZudaDAee06O3WVpsHjaE50U="},
			now:     botoTime,
		},
		{
			name:    "subresources in another order and an unsigned parameter",
			method:  http.MethodPut,
			target:  v2Host + "/johnsmith/big.iso?uploadId=VXBsb2FkSUQ&partNumber=3&x-id=UploadPart",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 21:15:45 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE:WV9vhmXQAuRW/ftqhVyZ7WcvYCs="},
			now:     botoTime,
		},
		{
			name:    "an escaped path and an escaped response override",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/my%20photos/caf%C3%A9.jpg?response-content-type=text%2Fplain&max-keys=1",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 21:15:45 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE:bhaum9Zy1TXfgExWhwZcH/MEz60="},
			now:     botoTime,
		},
		{
			name:   "x-amz-date with an empty Date line",
			method: http.MethodDelete,
			target: v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{
				"X-Amz-Date":    "Tue, 27 Mar 2007 21:20:26 +0000",
				"Authorization": "AWS AKIAIOSFODNN7EXAMPLE:R4dJ53KECjStyBO5iTBJZ4XVOaI=",
			},
			now: time.Date(2007, 3, 27, 21, 20, 26, 0, time.UTC),
		},
		{
			name:    "another method",
			method:  http.MethodDelete,
			target:  v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 19:36:42 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE:bWq2s1WEIj+Ydj0vQ697zp+IXMU="},
			now:     docTime,
			want:    errSignatureMismatch,
		},
		{
			name:    "another file",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/photos/kitten.jpg",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 19:36:42 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE:bWq2s1WEIj+Ydj0vQ697zp+IXMU="},
			now:     docTime,
			want:    errSignatureMismatch,
		},
		{
			name:    "an unknown access key",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 19:36:42 +0000", "Authorization": "AWS AKIDNOTKNOWN:bWq2s1WEIj+Ydj0vQ697zp+IXMU="},
			now:     docTime,
			want:    errInvalidAccessKey,
		},
		{
			name:    "a clock twenty minutes off",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 19:36:42 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE:bWq2s1WEIj+Ydj0vQ697zp+IXMU="},
			now:     docTime.Add(20 * time.Minute),
			want:    errRequestTimeTooSkewed,
		},
		{
			name:    "no date",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{"Authorization": "AWS AKIAIOSFODNN7EXAMPLE:bWq2s1WEIj+Ydj0vQ697zp+IXMU="},
			now:     docTime,
			want:    errMissingFields,
		},
		{
			name:    "no signature",
			method:  http.MethodGet,
			target:  v2Host + "/johnsmith/photos/puppy.jpg",
			headers: map[string]string{"Date": "Tue, 27 Mar 2007 19:36:42 +0000", "Authorization": "AWS AKIAIOSFODNN7EXAMPLE"},
			now:     docTime,
			want:    errMissingFields,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, tt.target, nil)
			for name, value := range tt.headers {
				r.Header.Set(name, value)
			}
			result, apiErr := verifySignature(r, exampleLookup, tt.now, "")
			if tt.want == nil {
				if apiErr != nil {
					t.Fatalf("verifySignature() = %v, want it to pass", apiErr)
				}
				if result.cred.Username != "alice" || result.payload != unsignedPayload || result.presigned {
					t.Errorf("result = %+v, want alice with an unsigned payload", result)
				}
				return
			}
			if apiErr == nil || apiErr.Code != tt.want.Code {
				t.Fatalf("verifySignature() = %v, want %s", apiErr, tt.want.Code)
			}
		})
	}
}

func TestVerifyPresignedV2(t *testing.T) {
	const signed = v2Host + "/johnsmith/photos/puppy.jpg?AWSAccessKeyId=AKIAIOSFODNN7EXAMPLE&Signature=NpgCjnDzrM%2BWFzoENXmpNDUsSn8%3D&Expires=1175139620"
	expires := time.Unix(1175139620, 0)
	tests := []struct {
		name   string
		method string
		target string
		now    time.Time
		want   *apiError
	}{
		{"valid", http.MethodGet, signed, expires.Add(-time.Hour), nil},
		{"a + left unescaped", http.MethodGet, strings.Replace(signed, "%2B", "+", 1), expires.Add(-time.Hour), nil},
		{"expired", http.MethodGet, signed, expires.Add(time.Second), errExpiredPresign},
		{"valid for over a week", http.MethodGet, signed, expires.Add(-8 * 24 * time.Hour), errInvalidArgument},
		{"another file", http.MethodGet, strings.Replace(signed, "puppy", "kitten", 1), expires.Add(-time.Hour), errSignatureMismatch},
		{"another method", http.MethodPut, signed, expires.Add(-time.Hour), errSignatureMismatch},
		{"a later Expires", http.MethodGet, strings.Replace(signed, "1175139620", "1175139999", 1), expires.Add(-time.Hour), errSignatureMismatch},
		{"no Expires", http.MethodGet, strings.Replace(signed, "&Expires=1175139620", "", 1), expires.Add(-time.Hour), errMissingFields},
		{"an unknown access key", http.MethodGet, strings.Replace(signed, "AKIAIOSFODNN7EXAMPLE", "AKIDNOTKNOWN", 1), expires.Add(-time.Hour), errInvalidAccessKey},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, tt.target, nil)
			if !isSigned(r) {
				t.Fatalf("isSigned() = false for %s", tt.target)
			}
			result, apiErr := verifySignature(r, exampleLookup, tt.now, "")
			if tt.want == nil {
				if apiErr != nil {
					t.Fatalf("verifySignature() = %v, want it to pass", apiErr)
				}
				if !result.presigned || result.cred.Username != "alice" {
					t.Errorf("result = %+v, want a presigned request of alice", result)
				}
				return
			}
			if apiErr == nil || apiErr.Code != tt.want.Code {
				t.Fatalf("verifySignature() = %v, want %s", apiErr, tt.want.Code)
			}
		})
	}
}

func TestV2ResourceQuery(t *testing.T) {
	tests := []struct {
		raw  string
		want string
	}{
		{"", ""},
		{"max-keys=1&prefix=a", ""},
		{"acl", "?acl"},
		{"acl=", "?acl="},
		{"uploadId=a%2Fb&partNumber=3&x-id=UploadPart", "?partNumber=3&uploadId=a/b"},
		{"response-content-type=text%2Fplain&versionId=7", "?response-content-type=text/plain&versionId=7"},
		{"Acl", ""},
	}
	for _, tt := range tests {
		if got := v2ResourceQuery(tt.raw); got != tt.want {
			t.Errorf("v2ResourceQuery(%q) = %q, want %q", tt.raw, got, tt.want)
		}
	}
}

func TestSubresourcesDropSignatures(t *testing.T) {
	query, _ := url.ParseQuery("AWSAccessKeyId=a&Signature=b&Expires=1&X-Amz-Date=x&x-id=GetObject&response-content-type=a&uploads")
	got := subresources(query)
	if len(got) != 1 || !got.Has("uploads") {
		t.Errorf("subresources() = %v, want only uploads", got)
	}
}

// signedV2 makes a request signed with version 2 in the header, as the
// test client of an older tool would.
func signedV2(t *testing.T, method, target string, body []byte, headers map[string]string) *http.Request {
	t.Helper()
	r, err := http.NewRequest(method, target, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Date", time.Now().UTC().Format(http.TimeFormat))
	for name, value := range headers {
		r.Header.Set(name, value)
	}
	stringToSign := method + "\n" + r.Header.Get("Content-MD5") + "\n" + r.Header.Get("Content-Type") + "\n" +
		r.Header.Get("Date") + "\n" + v2AmzHeaders(r) + r.URL.EscapedPath() + v2ResourceQuery(r.URL.RawQuery)
	r.Header.Set("Authorization", signV2Prefix+testKey+":"+signV2(testSecret, stringToSign))
	return r
}

func TestSignatureV2EndToEnd(t *testing.T) {
	env := newTestEnv(t, false, nil)
	data := []byte("signed the old way")
	sum := md5.Sum(data)
	contentMD5 := base64.StdEncoding.EncodeToString(sum[:])

	r := signedV2(t, http.MethodPut, env.http.URL+"/media/v2/file.txt", data, map[string]string{"Content-MD5": contentMD5, "Content-Type": "text/plain", "X-Amz-Meta-Note": "a"})
	resp, err := env.http.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT = %d, want 200", resp.StatusCode)
	}
	if got, _ := os.ReadFile(filepath.Join(env.dirs["media"], "v2", "file.txt")); !bytes.Equal(got, data) {
		t.Fatalf("file holds %q, want %q", got, data)
	}

	//A Content-MD5 that does not match the body is refused, signed or not
	r = signedV2(t, http.MethodPut, env.http.URL+"/media/v2/bad.txt", []byte("other body"), map[string]string{"Content-MD5": contentMD5})
	resp, err = env.http.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(body), "BadDigest") {
		t.Fatalf("PUT with a wrong Content-MD5 = %d %s, want BadDigest", resp.StatusCode, body)
	}
	if _, err := os.Stat(filepath.Join(env.dirs["media"], "v2", "bad.txt")); err == nil {
		t.Fatalf("a body with a wrong Content-MD5 was published")
	}

	//A presigned GET, as boto3 makes by default
	expires := strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
	signature := signV2(testSecret, "GET\n\n\n"+expires+"\n/media/v2/file.txt")
	target := env.http.URL + "/media/v2/file.txt?AWSAccessKeyId=" + testKey + "&Expires=" + expires + "&Signature=" + url.QueryEscape(signature)
	resp, err = env.http.Client().Get(target)
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Equal(body, data) {
		t.Fatalf("presigned GET = %d %q, want 200 %q", resp.StatusCode, body, data)
	}

	//A wrong secret is logged as a failed sign in of the key's user
	r = signedV2(t, http.MethodGet, env.http.URL+"/media/v2/file.txt", nil, nil)
	r.Header.Set("Authorization", signV2Prefix+testKey+":"+signV2("wrong", "x"))
	resp, err = env.http.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("GET with a wrong signature = %d, want 403", resp.StatusCode)
	}
	env.mu.Lock()
	defer env.mu.Unlock()
	if len(env.auth) == 0 || env.auth[len(env.auth)-1] != "alice false" {
		t.Errorf("auth log = %v, want a failed sign in of alice last", env.auth)
	}
}

func TestParseV2Date(t *testing.T) {
	want := time.Date(2007, 3, 27, 19, 36, 42, 0, time.UTC)
	tests := []struct {
		text string
		ok   bool
	}{
		{"Tue, 27 Mar 2007 19:36:42 GMT", true},
		{"Tue, 27 Mar 2007 19:36:42 +0000", true},
		{"Tue, 27 Mar 2007 21:36:42 +0200", true},
		{" Tue, 27 Mar 2007 19:36:42 GMT ", true},
		{"20070327T193642Z", false},
		{"", false},
	}
	for _, tt := range tests {
		got, err := parseV2Date(tt.text)
		if tt.ok && (err != nil || !got.Equal(want)) {
			t.Errorf("parseV2Date(%q) = %v, %v; want %v", tt.text, got, err, want)
		}
		if !tt.ok && err == nil {
			t.Errorf("parseV2Date(%q) = %v, want an error", tt.text, got)
		}
	}
}

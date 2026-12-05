package s3server

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

/*
	sigv2.go

	AWS Signature Version 2, which older tools still use and which boto3, and
	so the AWS CLI, uses by default for presigned URLs. The client signs the
	method, Content-MD5, Content-Type, the date, its x-amz-* headers and the
	resource with HMAC-SHA1 of the secret. Both the Authorization header
	(AWS <access key>:<signature>) and presigned URLs (AWSAccessKeyId,
	Expires and Signature in the query string) are accepted.

	The body is not part of a V2 signature, as with UNSIGNED-PAYLOAD in
	version 4; a Content-MD5 sent with it is still verified.

	Reference: https://docs.aws.amazon.com/AmazonS3/latest/userguide/RESTAuthentication.html
*/

const signV2Prefix = "AWS "

// v2Subresources are the query parameters that belong to the signed
// resource: those of the S3 documentation and of botocore.
var v2Subresources = map[string]bool{
	"accelerate": true, "acl": true, "analytics": true, "cors": true,
	"defaultObjectAcl": true, "delete": true, "inventory": true,
	"lifecycle": true, "location": true, "logging": true, "metrics": true,
	"notification": true, "object-lock": true, "partNumber": true,
	"policy": true, "replication": true, "requestPayment": true,
	"restore": true, "select": true, "select-type": true,
	"storageClass": true, "tagging": true, "torrent": true, "uploadId": true,
	"uploads": true, "versionId": true, "versioning": true, "versions": true,
	"website":                true,
	"response-cache-control": true, "response-content-disposition": true,
	"response-content-encoding": true, "response-content-language": true,
	"response-content-type": true, "response-expires": true,
}

// isPresignedV2 tells whether the query string holds a version 2 signature.
func isPresignedV2(r *http.Request) bool {
	query := r.URL.Query()
	return query.Get("AWSAccessKeyId") != "" && query.Get("Signature") != ""
}

// parseV2Header splits "AWS <access key>:<signature>".
func parseV2Header(header string) (accessKey, signature string, ok bool) {
	rest, found := strings.CutPrefix(strings.TrimSpace(header), signV2Prefix)
	if !found {
		return "", "", false
	}
	accessKey, signature, ok = strings.Cut(strings.TrimSpace(rest), ":")
	return accessKey, signature, ok && accessKey != "" && signature != ""
}

// verifySignatureV2 checks a request signed in the Authorization header.
func verifySignatureV2(r *http.Request, lookup func(string) (*Credential, error), now time.Time, hostBucket string) (*authResult, *apiError) {
	accessKey, signature, ok := parseV2Header(r.Header.Get("Authorization"))
	if !ok {
		return nil, errMissingFields.with("The Authorization header is malformed.")
	}

	//The signing time: x-amz-date wins over Date, as the Date line of the
	//string to sign is then left empty
	dateText := r.Header.Get("X-Amz-Date")
	if dateText == "" {
		dateText = r.Header.Get("Date")
	}
	if dateText == "" {
		return nil, errMissingFields.with("The request has no X-Amz-Date or Date header.")
	}
	date, err := parseV2Date(dateText)
	if err != nil {
		return nil, errMissingFields.with("The date of the request is not valid.")
	}
	if skew := now.Sub(date); skew > maxClockSkew || skew < -maxClockSkew {
		return nil, errRequestTimeTooSkewed
	}

	cred, err := lookup(accessKey)
	if err != nil || cred == nil {
		return nil, errInvalidAccessKey
	}

	dateLines := []string{r.Header.Get("Date")}
	if r.Header.Get("X-Amz-Date") != "" {
		dateLines = []string{"", r.Header.Get("Date")}
	}
	if !checkSignatureV2(r, cred.Secret, dateLines, signature, hostBucket) {
		return nil, errSignatureMismatch
	}
	return &authResult{cred: cred, date: date, payload: unsignedPayload}, nil
}

// parseV2Date reads an HTTP date, with the GMT of RFC 7231 or the numeric
// zone botocore and the S3 documentation use.
func parseV2Date(text string) (time.Time, error) {
	text = strings.TrimSpace(text)
	if t, err := http.ParseTime(text); err == nil {
		return t, nil
	}
	if t, err := time.Parse(time.RFC1123Z, text); err == nil {
		return t, nil
	}
	return time.Parse(time.RFC1123, text)
}

// verifyPresignedV2 checks a URL signed with AWSAccessKeyId, Expires and
// Signature.
func verifyPresignedV2(r *http.Request, lookup func(string) (*Credential, error), now time.Time, hostBucket string) (*authResult, *apiError) {
	query := r.URL.Query()
	expires, err := strconv.ParseInt(query.Get("Expires"), 10, 64)
	if err != nil || expires < 0 {
		return nil, errMissingFields.with("Expires is not valid.")
	}
	deadline := time.Unix(expires, 0)
	if now.After(deadline) {
		return nil, errExpiredPresign
	}
	//Version 2 URLs carry no signing time, so the week is counted from now
	if deadline.Sub(now) > maxPresignExpiry+maxClockSkew {
		return nil, errInvalidArgument.with("Expires must be less than a week from now.")
	}

	cred, err := lookup(query.Get("AWSAccessKeyId"))
	if err != nil || cred == nil {
		return nil, errInvalidAccessKey
	}
	//A + left unescaped in the URL reads as a space
	signature := strings.ReplaceAll(query.Get("Signature"), " ", "+")
	if !checkSignatureV2(r, cred.Secret, []string{query.Get("Expires")}, signature, hostBucket) {
		return nil, errSignatureMismatch
	}
	return &authResult{cred: cred, date: now, payload: unsignedPayload, presigned: true}, nil
}

// checkSignatureV2 compares the signature against each form of the string
// to sign a client may have used: the path as sent or encoded by the rules
// of Amazon, and the Date line given. The resource of a virtual hosted
// style request starts with the bucket of its host name.
func checkSignatureV2(r *http.Request, secret string, dateLines []string, signature, hostBucket string) bool {
	resource := v2ResourceQuery(r.URL.RawQuery)
	headers := v2AmzHeaders(r)
	for _, uri := range candidateURIs(r) {
		if hostBucket != "" {
			uri = "/" + hostBucket + uri
		}
		for _, dateLine := range dateLines {
			stringToSign := r.Method + "\n" +
				strings.TrimSpace(r.Header.Get("Content-Md5")) + "\n" +
				strings.TrimSpace(r.Header.Get("Content-Type")) + "\n" +
				strings.TrimSpace(dateLine) + "\n" +
				headers + uri + resource
			if hmac.Equal([]byte(signV2(secret, stringToSign)), []byte(signature)) {
				return true
			}
		}
	}
	return false
}

// signV2 is the base64 HMAC-SHA1 of a string to sign.
func signV2(secret, stringToSign string) string {
	mac := hmac.New(sha1.New, []byte(secret))
	mac.Write([]byte(stringToSign))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

// v2AmzHeaders lists the x-amz-* headers as "name:value\n", sorted, with the
// values of a repeated header joined by commas.
func v2AmzHeaders(r *http.Request) string {
	values := map[string][]string{}
	for name, list := range r.Header {
		lower := strings.ToLower(name)
		if !strings.HasPrefix(lower, "x-amz-") {
			continue
		}
		for _, v := range list {
			values[lower] = append(values[lower], strings.TrimSpace(v))
		}
	}
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		b.WriteString(name + ":" + strings.Join(values[name], ",") + "\n")
	}
	return b.String()
}

// v2ResourceQuery is the part of the query string that is signed:
// "?name=value&name" of the subresources present, sorted by name, with the
// values unescaped.
func v2ResourceQuery(rawQuery string) string {
	type pair struct{ name, value string }
	var pairs []pair
	for _, part := range strings.Split(rawQuery, "&") {
		name, value, hasValue := strings.Cut(part, "=")
		if !v2Subresources[name] {
			continue
		}
		p := pair{name: name}
		if hasValue {
			if unescaped, err := url.PathUnescape(value); err == nil {
				value = unescaped
			}
			p.value = "=" + value
		}
		pairs = append(pairs, p)
	}
	if len(pairs) == 0 {
		return ""
	}
	sort.SliceStable(pairs, func(i, j int) bool { return pairs[i].name < pairs[j].name })
	parts := make([]string, len(pairs))
	for i, p := range pairs {
		parts[i] = p.name + p.value
	}
	return "?" + strings.Join(parts, "&")
}

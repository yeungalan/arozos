package s3server

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

/*
	sigv4.go

	AWS Signature Version 4, the way S3 clients prove who they are (the
	older version 2 is in sigv2.go). The secret never travels: the client
	signs a canonical form of the request with a key derived from it, and the
	server, which keeps the secret, signs the same form and compares. Both
	the Authorization header and presigned URLs (the signature in the query
	string) are accepted.

	Reference: https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-authenticating-requests.html
*/

const (
	signV4Algorithm = "AWS4-HMAC-SHA256"
	iso8601Format   = "20060102T150405Z"
	yyyymmdd        = "20060102"
	serviceS3       = "s3"
	scopeTerminator = "aws4_request"

	unsignedPayload        = "UNSIGNED-PAYLOAD"
	streamingPayload       = "STREAMING-AWS4-HMAC-SHA256-PAYLOAD"
	streamingPayloadTrail  = "STREAMING-AWS4-HMAC-SHA256-PAYLOAD-TRAILER"
	streamingUnsignedTrail = "STREAMING-UNSIGNED-PAYLOAD-TRAILER"
	emptySHA256            = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

	//How far the clock of a client may be off, as Amazon allows
	maxClockSkew = 15 * time.Minute
	//The longest a presigned URL may stay valid
	maxPresignExpiry = 7 * 24 * time.Hour
)

// authResult is a request whose signature checked out.
type authResult struct {
	cred       *Credential
	date       time.Time //The signing time the client gave
	scope      string    //date/region/s3/aws4_request
	signature  string    //Seed of the chunk signatures of a streamed body
	signingKey []byte
	payload    string //What x-amz-content-sha256 declared
	presigned  bool
}

// sigV4Request is what the client put in the Authorization header or the
// query string.
type sigV4Request struct {
	accessKey     string
	date          string //yyyymmdd of the scope
	region        string
	service       string
	signedHeaders []string
	signature     string
}

// parseCredential splits AKID/20130524/us-east-1/s3/aws4_request.
func parseCredential(credential string, req *sigV4Request) bool {
	parts := strings.Split(strings.TrimSpace(credential), "/")
	if len(parts) < 5 {
		return false
	}
	//An access key never holds a slash, but stay tolerant of one
	n := len(parts)
	req.accessKey = strings.Join(parts[:n-4], "/")
	req.date, req.region, req.service = parts[n-4], parts[n-3], parts[n-2]
	return parts[n-1] == scopeTerminator && req.accessKey != ""
}

// parseAuthorizationHeader reads
// AWS4-HMAC-SHA256 Credential=..., SignedHeaders=..., Signature=...
func parseAuthorizationHeader(header string) (*sigV4Request, *apiError) {
	header = strings.TrimSpace(header)
	if !strings.HasPrefix(header, signV4Algorithm+" ") {
		return nil, errUnsupportedAuth
	}
	req := &sigV4Request{}
	fields := strings.Split(strings.TrimSpace(strings.TrimPrefix(header, signV4Algorithm)), ",")
	for _, field := range fields {
		name, value, ok := strings.Cut(strings.TrimSpace(field), "=")
		if !ok {
			continue
		}
		switch name {
		case "Credential":
			if !parseCredential(value, req) {
				return nil, errMissingFields.with("The Credential of the Authorization header is malformed.")
			}
		case "SignedHeaders":
			req.signedHeaders = strings.Split(value, ";")
		case "Signature":
			req.signature = value
		}
	}
	if req.accessKey == "" || len(req.signedHeaders) == 0 || req.signature == "" {
		return nil, errMissingFields.with("The Authorization header is missing Credential, SignedHeaders or Signature.")
	}
	return req, nil
}

// isPresigned tells whether the signature is in the query string.
func isPresigned(r *http.Request) bool {
	return r.URL.Query().Get("X-Amz-Algorithm") != ""
}

// isSigned tells whether the request carries a signature of any kind.
func isSigned(r *http.Request) bool {
	return r.Header.Get("Authorization") != "" || isPresigned(r) || isPresignedV2(r)
}

// verifySignature checks the signature of a request against the secret of
// the access key it names. lookup resolves the access key.
func verifySignature(r *http.Request, lookup func(string) (*Credential, error), now time.Time) (*authResult, *apiError) {
	if isPresigned(r) {
		return verifyPresigned(r, lookup, now)
	}
	header := r.Header.Get("Authorization")
	if header == "" && isPresignedV2(r) {
		return verifyPresignedV2(r, lookup, now)
	}
	if header == "" {
		return nil, errMissingAuth
	}
	if strings.HasPrefix(header, signV2Prefix) {
		return verifySignatureV2(r, lookup, now)
	}
	req, apiErr := parseAuthorizationHeader(header)
	if apiErr != nil {
		return nil, apiErr
	}

	//The signing time
	var date time.Time
	var err error
	if amzDate := r.Header.Get("X-Amz-Date"); amzDate != "" {
		date, err = time.Parse(iso8601Format, amzDate)
	} else if httpDate := r.Header.Get("Date"); httpDate != "" {
		date, err = http.ParseTime(httpDate)
	} else {
		return nil, errMissingFields.with("The request has no X-Amz-Date or Date header.")
	}
	if err != nil {
		return nil, errMissingFields.with("The date of the request is not valid.")
	}
	if skew := now.Sub(date); skew > maxClockSkew || skew < -maxClockSkew {
		return nil, errRequestTimeTooSkewed
	}
	if date.UTC().Format(yyyymmdd) != req.date || req.service != serviceS3 {
		return nil, errSignatureMismatch.with("The credential scope does not match the request date or service.")
	}

	cred, err := lookup(req.accessKey)
	if err != nil || cred == nil {
		return nil, errInvalidAccessKey
	}

	payload := r.Header.Get("X-Amz-Content-Sha256")
	hashed := payload
	if hashed == "" {
		//S3 requires the header, but a body-less request without it can
		//only have been signed over an empty payload
		hashed = emptySHA256
		payload = unsignedPayload
		if r.ContentLength > 0 {
			hashed = unsignedPayload
		}
	}

	result, apiErr := checkSignature(r, req, cred, date, hashed, false)
	if apiErr != nil {
		return nil, apiErr
	}
	result.payload = payload
	return result, nil
}

// verifyPresigned checks a URL signed with X-Amz-* query parameters.
func verifyPresigned(r *http.Request, lookup func(string) (*Credential, error), now time.Time) (*authResult, *apiError) {
	query := r.URL.Query()
	if query.Get("X-Amz-Algorithm") != signV4Algorithm {
		return nil, errUnsupportedAuth
	}
	req := &sigV4Request{}
	if !parseCredential(query.Get("X-Amz-Credential"), req) {
		return nil, errMissingFields.with("X-Amz-Credential is malformed.")
	}
	req.signedHeaders = strings.Split(query.Get("X-Amz-SignedHeaders"), ";")
	req.signature = query.Get("X-Amz-Signature")
	if req.signature == "" || query.Get("X-Amz-SignedHeaders") == "" {
		return nil, errMissingFields.with("The presigned URL is missing X-Amz-Signature or X-Amz-SignedHeaders.")
	}

	date, err := time.Parse(iso8601Format, query.Get("X-Amz-Date"))
	if err != nil {
		return nil, errMissingFields.with("X-Amz-Date is not valid.")
	}
	expires, err := strconv.ParseInt(query.Get("X-Amz-Expires"), 10, 64)
	if err != nil || expires < 0 {
		return nil, errMissingFields.with("X-Amz-Expires is not valid.")
	}
	if time.Duration(expires)*time.Second > maxPresignExpiry {
		return nil, errInvalidArgument.with("X-Amz-Expires must be less than a week (in seconds); that is, the given X-Amz-Expires must be less than 604800 seconds.")
	}
	if date.Sub(now) > maxClockSkew {
		return nil, errRequestTimeTooSkewed
	}
	if now.After(date.Add(time.Duration(expires) * time.Second)) {
		return nil, errExpiredPresign
	}
	if date.UTC().Format(yyyymmdd) != req.date || req.service != serviceS3 {
		return nil, errSignatureMismatch.with("The credential scope does not match the request date or service.")
	}

	cred, err := lookup(req.accessKey)
	if err != nil || cred == nil {
		return nil, errInvalidAccessKey
	}

	hashed := query.Get("X-Amz-Content-Sha256")
	if hashed == "" {
		hashed = unsignedPayload
	}
	result, apiErr := checkSignature(r, req, cred, date, hashed, true)
	if apiErr != nil {
		return nil, apiErr
	}
	result.payload = hashed
	result.presigned = true
	return result, nil
}

// checkSignature builds the string to sign and compares the signatures.
func checkSignature(r *http.Request, req *sigV4Request, cred *Credential, date time.Time, hashedPayload string, presigned bool) (*authResult, *apiError) {
	scope := strings.Join([]string{req.date, req.region, req.service, scopeTerminator}, "/")
	key := deriveSigningKey(cred.Secret, req.date, req.region, req.service)
	query := canonicalQueryString(r.URL.Query(), presigned)
	headers := canonicalHeaders(r, req.signedHeaders)
	signedHeaders := strings.Join(req.signedHeaders, ";")

	//Clients encode the path by the rules of Amazon. Most send it as they
	//signed it, but a proxy may have normalised it, so both are tried.
	for _, uri := range candidateURIs(r) {
		canonical := strings.Join([]string{r.Method, uri, query, headers, signedHeaders, hashedPayload}, "\n")
		stringToSign := strings.Join([]string{signV4Algorithm, date.UTC().Format(iso8601Format), scope, sha256Hex([]byte(canonical))}, "\n")
		signature := hex.EncodeToString(hmacSHA256(key, []byte(stringToSign)))
		if hmac.Equal([]byte(signature), []byte(strings.ToLower(req.signature))) {
			return &authResult{
				cred:       cred,
				date:       date,
				scope:      scope,
				signature:  signature,
				signingKey: key,
			}, nil
		}
	}
	return nil, errSignatureMismatch
}

// candidateURIs are the canonical paths a client may have signed.
func candidateURIs(r *http.Request) []string {
	encoded := awsURIEncode(r.URL.Path, false)
	if encoded == "" {
		encoded = "/"
	}
	uris := []string{encoded}
	raw := r.URL.EscapedPath()
	if raw != "" && raw != encoded {
		uris = append(uris, raw)
	}
	return uris
}

// deriveSigningKey is the HMAC chain from the secret to the key of a scope.
func deriveSigningKey(secret, date, region, service string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+secret), []byte(date))
	kRegion := hmacSHA256(kDate, []byte(region))
	kService := hmacSHA256(kRegion, []byte(service))
	return hmacSHA256(kService, []byte(scopeTerminator))
}

func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return mac.Sum(nil)
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// canonicalQueryString sorts and encodes the query parameters. The signature
// itself is left out of a presigned URL.
func canonicalQueryString(values url.Values, presigned bool) string {
	keys := make([]string, 0, len(values))
	for key := range values {
		if presigned && key == "X-Amz-Signature" {
			continue
		}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	pairs := []string{}
	for _, key := range keys {
		vals := append([]string{}, values[key]...)
		sort.Strings(vals)
		for _, value := range vals {
			pairs = append(pairs, awsURIEncode(key, true)+"="+awsURIEncode(value, true))
		}
	}
	return strings.Join(pairs, "&")
}

// canonicalHeaders lists the signed headers, lower case, with their values
// trimmed and runs of spaces folded.
func canonicalHeaders(r *http.Request, signed []string) string {
	var b strings.Builder
	for _, name := range signed {
		name = strings.ToLower(strings.TrimSpace(name))
		var values []string
		switch name {
		case "host":
			//Go moves the Host header into the request
			values = []string{r.Host}
		case "content-length":
			values = r.Header.Values("Content-Length")
			if len(values) == 0 && r.ContentLength >= 0 {
				values = []string{strconv.FormatInt(r.ContentLength, 10)}
			}
		case "transfer-encoding":
			values = r.TransferEncoding
		default:
			values = r.Header.Values(name)
		}
		folded := make([]string, len(values))
		for i, value := range values {
			folded[i] = strings.Join(strings.Fields(value), " ")
		}
		b.WriteString(name)
		b.WriteByte(':')
		b.WriteString(strings.Join(folded, ","))
		b.WriteByte('\n')
	}
	return b.String()
}

// awsURIEncode encodes every byte but the unreserved characters, as Amazon
// does. Slashes are kept in paths and encoded in query values.
func awsURIEncode(s string, encodeSlash bool) string {
	const hexDigits = "0123456789ABCDEF"
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case 'A' <= c && c <= 'Z', 'a' <= c && c <= 'z', '0' <= c && c <= '9',
			c == '-', c == '_', c == '.', c == '~':
			b.WriteByte(c)
		case c == '/' && !encodeSlash:
			b.WriteByte(c)
		default:
			b.WriteByte('%')
			b.WriteByte(hexDigits[c>>4])
			b.WriteByte(hexDigits[c&15])
		}
	}
	return b.String()
}

// chunkSignature signs one chunk of a streamed body.
func (a *authResult) chunkSignature(previous string, chunkHash string) string {
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256-PAYLOAD",
		a.date.UTC().Format(iso8601Format),
		a.scope,
		previous,
		emptySHA256,
		chunkHash,
	}, "\n")
	return hex.EncodeToString(hmacSHA256(a.signingKey, []byte(stringToSign)))
}

// trailerSignature signs the trailing headers of a streamed body.
func (a *authResult) trailerSignature(previous string, canonicalTrailers string) string {
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256-TRAILER",
		a.date.UTC().Format(iso8601Format),
		a.scope,
		previous,
		sha256Hex([]byte(canonicalTrailers)),
	}, "\n")
	return hex.EncodeToString(hmacSHA256(a.signingKey, []byte(stringToSign)))
}

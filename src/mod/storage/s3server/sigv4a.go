package s3server

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math/big"
	"strings"
)

/*
	sigv4a.go

	AWS Signature Version 4A (AWS4-ECDSA-P256-SHA256), the asymmetric form
	of version 4 that multi-region clients sign with. Client and server both
	derive the same NIST P-256 key pair from the access key and its secret;
	the client signs with ECDSA, and the server checks the signature with
	the public half. The canonical request is that of version 4. The
	credential scope leaves the region out (AKID/date/s3/aws4_request): the
	regions travel in the signed X-Amz-Region-Set header instead, and any
	set is accepted, as any region is for version 4.

	The key derivation is NIST SP 800-108 in counter mode with HMAC-SHA256,
	keyed with "AWS4A" and the secret, as the AWS SDKs and the CRT do it.
	ECDSA signatures are not deterministic, so the chunks of a streamed body
	chain on the signatures the client sent rather than on ones the server
	computes. The CRT pads chunk signatures to 144 characters with '*', so
	a chunk is accepted chained on the previous signature with or without
	that padding.

	Reference: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
*/

const (
	signV4AAlgorithm         = "AWS4-ECDSA-P256-SHA256"
	streamingPayloadV4A      = "STREAMING-AWS4-ECDSA-P256-SHA256-PAYLOAD"
	streamingPayloadV4ATrail = "STREAMING-AWS4-ECDSA-P256-SHA256-PAYLOAD-TRAILER"
)

// p256Limit is n-2 of P-256: a derived candidate must be below it.
var p256Limit = new(big.Int).Sub(elliptic.P256().Params().N, big.NewInt(2)).FillBytes(make([]byte, 32))

// deriveV4AKey derives the P-256 key of an access key and its secret.
func deriveV4AKey(accessKey, secret string) (*ecdsa.PrivateKey, error) {
	inputKey := []byte("AWS4A" + secret)
	for counter := 1; counter <= 0xFF; counter++ {
		context := append([]byte(accessKey), byte(counter))
		candidate := kdfCounterHMAC(inputKey, []byte(signV4AAlgorithm), context, 256)
		if !constantTimeLess(candidate, p256Limit) {
			continue
		}
		d := new(big.Int).SetBytes(candidate)
		d.Add(d, big.NewInt(1))
		return ecdsa.ParseRawPrivateKey(elliptic.P256(), d.FillBytes(make([]byte, 32)))
	}
	return nil, errors.New("s3server: no signing key could be derived")
}

// kdfCounterHMAC is the key derivation function of NIST SP 800-108 in
// counter mode with HMAC-SHA256 as its PRF.
func kdfCounterHMAC(key, label, context []byte, bits int) []byte {
	fixed := make([]byte, 0, len(label)+1+len(context)+4)
	fixed = append(fixed, label...)
	fixed = append(fixed, 0)
	fixed = append(fixed, context...)
	fixed = binary.BigEndian.AppendUint32(fixed, uint32(bits))

	mac := hmac.New(sha256.New, key)
	out := make([]byte, 0, bits/8+sha256.Size)
	for i := uint32(1); len(out) < bits/8; i++ {
		mac.Reset()
		var counter [4]byte
		binary.BigEndian.PutUint32(counter[:], i)
		mac.Write(counter[:])
		mac.Write(fixed)
		out = mac.Sum(out)
	}
	return out[:bits/8]
}

// constantTimeLess tells whether a < b, both big endian numbers of the same
// length, without branching on their bytes.
func constantTimeLess(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	borrow := 0
	for i := len(a) - 1; i >= 0; i-- {
		diff := int(a[i]) - int(b[i]) - borrow
		borrow = (diff >> 8) & 1
	}
	return borrow == 1
}

// verifyECDSA checks a hex DER signature of the SHA-256 of stringToSign.
func verifyECDSA(pub *ecdsa.PublicKey, stringToSign, signature string) bool {
	raw, err := hex.DecodeString(signature)
	if err != nil || pub == nil {
		return false
	}
	digest := sha256.Sum256([]byte(stringToSign))
	return ecdsa.VerifyASN1(pub, digest[:], raw)
}

// checkSignatureV4A verifies a version 4A signature.
func checkSignatureV4A(r *requestForm, req *sigV4Request, cred *Credential, hashedPayload string) (*authResult, *apiError) {
	key, err := deriveV4AKey(req.accessKey, cred.Secret)
	if err != nil {
		return nil, errInternal
	}
	scope := strings.Join([]string{req.date, req.service, scopeTerminator}, "/")
	signature := strings.ToLower(req.signature)
	for _, canonical := range r.canonicalRequests(req, hashedPayload) {
		stringToSign := strings.Join([]string{signV4AAlgorithm, r.amzDate, scope, sha256Hex([]byte(canonical))}, "\n")
		if verifyECDSA(&key.PublicKey, stringToSign, signature) {
			return &authResult{cred: cred, date: r.date, scope: scope, signature: signature, pub: &key.PublicKey}, nil
		}
	}
	return nil, errSignatureMismatch
}

// verifyChunk checks the signature of a chunk of a streamed body and
// returns the signature the next chunk chains on.
func (a *authResult) verifyChunk(previous, chunkHash, given string) (string, bool) {
	if a.pub == nil {
		expected := a.chunkSignature(previous, chunkHash)
		return expected, hmacEqual(expected, given)
	}
	given = strings.ToLower(strings.TrimSpace(given))
	signature := strings.TrimRight(given, "*")
	for _, prev := range chainCandidates(previous) {
		stringToSign := strings.Join([]string{
			signV4AAlgorithm + "-PAYLOAD",
			a.date.UTC().Format(iso8601Format),
			a.scope,
			prev,
			emptySHA256,
			chunkHash,
		}, "\n")
		if verifyECDSA(a.pub, stringToSign, signature) {
			return given, true
		}
	}
	return given, false
}

// chainCandidates are the forms of the previous signature a chunk may chain
// on: without the '*' padding of a chunk signature, or as it was sent.
func chainCandidates(previous string) []string {
	if trimmed := strings.TrimRight(previous, "*"); trimmed != previous {
		return []string{trimmed, previous}
	}
	return []string{previous}
}

// verifyTrailer checks the signature of the trailing headers of a streamed
// body.
func (a *authResult) verifyTrailer(previous, canonicalTrailers, given string) bool {
	if a.pub == nil {
		return hmacEqual(a.trailerSignature(previous, canonicalTrailers), given)
	}
	signature := strings.TrimRight(strings.ToLower(strings.TrimSpace(given)), "*")
	for _, prev := range chainCandidates(previous) {
		stringToSign := strings.Join([]string{
			signV4AAlgorithm + "-TRAILER",
			a.date.UTC().Format(iso8601Format),
			a.scope,
			prev,
			sha256Hex([]byte(canonicalTrailers)),
		}, "\n")
		if verifyECDSA(a.pub, stringToSign, signature) {
			return true
		}
	}
	return false
}

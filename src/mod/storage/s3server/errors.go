package s3server

import (
	"encoding/xml"
	"errors"
	"net/http"
	"os"

	"imuslab.com/arozos/mod/storage/quotafs"
)

/*
	errors.go

	The error responses of the S3 API. Clients read the code, not the message,
	so every failure maps to one of the codes Amazon documents.
*/

// apiError is one S3 error response.
type apiError struct {
	Code    string
	Message string
	Status  int
}

func (e *apiError) Error() string { return e.Code + ": " + e.Message }

// with returns a copy of the error with another message.
func (e *apiError) with(message string) *apiError {
	return &apiError{Code: e.Code, Message: message, Status: e.Status}
}

var (
	errAccessDenied          = &apiError{"AccessDenied", "Access Denied.", http.StatusForbidden}
	errBadDigest             = &apiError{"BadDigest", "The Content-MD5 or checksum you specified did not match what was received.", http.StatusBadRequest}
	errBucketExists          = &apiError{"BucketAlreadyOwnedByYou", "Your previous request to create the named bucket succeeded and you already own it.", http.StatusConflict}
	errContentSHA256Mismatch = &apiError{"XAmzContentSHA256Mismatch", "The provided 'x-amz-content-sha256' header does not match what was computed.", http.StatusBadRequest}
	errEntityTooLarge        = &apiError{"EntityTooLarge", "Your proposed upload exceeds the maximum allowed size.", http.StatusBadRequest}
	errIncompleteBody        = &apiError{"IncompleteBody", "You did not provide the number of bytes specified by the Content-Length HTTP header.", http.StatusBadRequest}
	errInternal              = &apiError{"InternalError", "We encountered an internal error. Please try again.", http.StatusInternalServerError}
	errInvalidAccessKey      = &apiError{"InvalidAccessKeyId", "The access key ID you provided does not exist in our records.", http.StatusForbidden}
	errInvalidArgument       = &apiError{"InvalidArgument", "Invalid argument.", http.StatusBadRequest}
	errInvalidBucketName     = &apiError{"InvalidBucketName", "The specified bucket is not valid.", http.StatusBadRequest}
	errInvalidDigest         = &apiError{"InvalidDigest", "The Content-MD5 or checksum you specified is not valid.", http.StatusBadRequest}
	errInvalidPart           = &apiError{"InvalidPart", "One or more of the specified parts could not be found. The part might not have been uploaded, or the specified entity tag might not have matched the part's entity tag.", http.StatusBadRequest}
	errInvalidPartOrder      = &apiError{"InvalidPartOrder", "The list of parts was not in ascending order. The parts list must be specified in order by part number.", http.StatusBadRequest}
	errInvalidRange          = &apiError{"InvalidRange", "The requested range is not satisfiable.", http.StatusRequestedRangeNotSatisfiable}
	errInvalidRequest        = &apiError{"InvalidRequest", "Invalid request.", http.StatusBadRequest}
	errKeyTooLong            = &apiError{"KeyTooLongError", "Your key is too long.", http.StatusBadRequest}
	errMalformedXML          = &apiError{"MalformedXML", "The XML you provided was not well-formed or did not validate against our published schema.", http.StatusBadRequest}
	errMethodNotAllowed      = &apiError{"MethodNotAllowed", "The specified method is not allowed against this resource.", http.StatusMethodNotAllowed}
	errMissingAuth           = &apiError{"AccessDenied", "Anonymous access is not allowed. Sign the request with an ArozOS S3 access key.", http.StatusForbidden}
	errMissingFields         = &apiError{"MissingSecurityElement", "The request is missing a security element.", http.StatusBadRequest}
	errNoSuchBucket          = &apiError{"NoSuchBucket", "The specified bucket does not exist.", http.StatusNotFound}
	errNoSuchKey             = &apiError{"NoSuchKey", "The specified key does not exist.", http.StatusNotFound}
	errNoSuchUpload          = &apiError{"NoSuchUpload", "The specified multipart upload does not exist. The upload ID might not be valid, or the multipart upload might have been aborted or completed.", http.StatusNotFound}
	errNotImplemented        = &apiError{"NotImplemented", "A header or query you provided implies functionality that is not implemented.", http.StatusNotImplemented}
	errObjectIsFolder        = &apiError{"ObjectIsFolder", "A folder already has this name. Delete the folder first.", http.StatusConflict}
	errParentIsObject        = &apiError{"ParentIsObject", "A file is in the way of this key: a folder cannot be made where a file of that name exists.", http.StatusConflict}
	errQuotaExceeded         = &apiError{"QuotaExceeded", "Your ArozOS storage quota does not have room for this upload.", http.StatusForbidden}
	errReadOnly              = &apiError{"AccessDenied", "This access key or server is read only.", http.StatusForbidden}
	errRequestTimeTooSkewed  = &apiError{"RequestTimeTooSkewed", "The difference between the request time and the server's time is too large.", http.StatusForbidden}
	errSignatureMismatch     = &apiError{"SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided. Check your key and signing method.", http.StatusForbidden}
	errExpiredPresign        = &apiError{"AccessDenied", "Request has expired.", http.StatusForbidden}
	errUnsupportedAuth       = &apiError{"InvalidRequest", "The authorization mechanism you have provided is not supported. Please use AWS4-HMAC-SHA256, AWS4-ECDSA-P256-SHA256 or AWS Signature Version 2.", http.StatusBadRequest}
	errNotFound              = &apiError{"NoSuchKey", "The specified key does not exist.", http.StatusNotFound}
	errTrashFull             = &apiError{"AccessDenied", "Your trash bin is full. Empty it in the File Manager, then delete again.", http.StatusForbidden}
	errBucketNotDeletable    = &apiError{"AccessDenied", "This bucket is an ArozOS drive. An administrator adds and removes drives on the Storage Pools page.", http.StatusForbidden}
	errBucketNotCreatable    = &apiError{"AccessDenied", "Buckets are kept in your own drive, which you do not have.", http.StatusForbidden}
	errBucketTaken           = &apiError{"BucketAlreadyExists", "The requested bucket name is not available. Please select a different name and try again.", http.StatusConflict}
	errBucketNotEmpty        = &apiError{"BucketNotEmpty", "The bucket you tried to delete is not empty.", http.StatusConflict}
	errInvalidStorageClass   = &apiError{"InvalidStorageClass", "The storage class you specified is not valid. Use STANDARD or STANDARD_IA.", http.StatusBadRequest}
	errMetadataTooLarge      = &apiError{"MetadataTooLarge", "Your metadata headers exceed the maximum allowed metadata size.", http.StatusBadRequest}
	errInvalidPartNumber     = &apiError{"InvalidPartNumber", "The requested partnumber is not satisfiable.", http.StatusRequestedRangeNotSatisfiable}
	errPreconditionFailed    = &apiError{"PreconditionFailed", "At least one of the preconditions you specified did not hold.", http.StatusPreconditionFailed}
	errNoSuchBucketPolicy    = &apiError{"NoSuchBucketPolicy", "The bucket policy does not exist.", http.StatusNotFound}
	errNoSuchCORS            = &apiError{"NoSuchCORSConfiguration", "The CORS configuration does not exist.", http.StatusNotFound}
	errNoSuchLifecycle       = &apiError{"NoSuchLifecycleConfiguration", "The lifecycle configuration does not exist.", http.StatusNotFound}
	errNoSuchTagSet          = &apiError{"NoSuchTagSet", "The TagSet does not exist.", http.StatusNotFound}
	errNoSuchWebsite         = &apiError{"NoSuchWebsiteConfiguration", "The specified bucket does not have a website configuration.", http.StatusNotFound}
	errNoEncryption          = &apiError{"ServerSideEncryptionConfigurationNotFoundError", "The server side encryption configuration was not found.", http.StatusNotFound}
	errNoObjectLock          = &apiError{"ObjectLockConfigurationNotFoundError", "Object Lock configuration does not exist for this bucket.", http.StatusNotFound}
)

// toAPIError turns what a drive returned into the S3 error a client expects.
func toAPIError(err error) *apiError {
	var apiErr *apiError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &apiErr):
		return apiErr
	case errors.Is(err, quotafs.ErrQuotaExceeded):
		return errQuotaExceeded
	case errors.Is(err, os.ErrPermission):
		return errAccessDenied
	case errors.Is(err, os.ErrNotExist):
		return errNoSuchKey
	default:
		return errInternal
	}
}

// errorResponse is the XML body of an error.
type errorResponse struct {
	XMLName   xml.Name `xml:"Error"`
	Code      string   `xml:"Code"`
	Message   string   `xml:"Message"`
	Resource  string   `xml:"Resource,omitempty"`
	RequestID string   `xml:"RequestId"`
	Key       string   `xml:"Key,omitempty"`
	Bucket    string   `xml:"BucketName,omitempty"`
}

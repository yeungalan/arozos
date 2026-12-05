package s3server

import (
	"encoding/xml"
	"net/http"
	"strconv"
	"strings"
)

/*
	attributes.go

	GetObjectAttributes (GET /bucket/key?attributes): what is known of an
	object without reading it, as the x-amz-object-attributes header asks:
	ETag, Checksum, ObjectParts, StorageClass and ObjectSize. The parts of
	a multipart upload are paged with x-amz-max-parts and
	x-amz-part-number-marker.
*/

var objectAttributes = map[string]bool{"ETag": true, "Checksum": true, "ObjectParts": true, "StorageClass": true, "ObjectSize": true}

type getObjectAttributesResponse struct {
	XMLName      xml.Name            `xml:"GetObjectAttributesResponse"`
	Xmlns        string              `xml:"xmlns,attr"`
	ETag         string              `xml:"ETag,omitempty"`
	Checksum     *attributesChecksum `xml:"Checksum,omitempty"`
	ObjectParts  *attributesParts    `xml:"ObjectParts,omitempty"`
	StorageClass string              `xml:"StorageClass,omitempty"`
	ObjectSize   *int64              `xml:"ObjectSize,omitempty"`
}

type attributesChecksum struct {
	checksumFields
	ChecksumType string `xml:"ChecksumType,omitempty"`
}

type attributesParts struct {
	TotalPartsCount      int              `xml:"PartsCount"`
	PartNumberMarker     int              `xml:"PartNumberMarker"`
	NextPartNumberMarker int              `xml:"NextPartNumberMarker"`
	MaxParts             int              `xml:"MaxParts"`
	IsTruncated          bool             `xml:"IsTruncated"`
	Parts                []attributesPart `xml:"Part"`
}

type attributesPart struct {
	checksumFields
	PartNumber int   `xml:"PartNumber"`
	Size       int64 `xml:"Size"`
}

// requestedAttributes reads x-amz-object-attributes.
func requestedAttributes(h http.Header) (map[string]bool, *apiError) {
	wanted := map[string]bool{}
	for _, value := range h.Values("X-Amz-Object-Attributes") {
		for _, name := range strings.Split(value, ",") {
			name = strings.TrimSpace(name)
			if name == "" {
				continue
			}
			if !objectAttributes[name] {
				return nil, errInvalidArgument.with("Invalid attribute name specified.")
			}
			wanted[name] = true
		}
	}
	if len(wanted) == 0 {
		return nil, errInvalidArgument.with("The x-amz-object-attributes header specifying the attributes to be retrieved is either missing or empty.")
	}
	return wanted, nil
}

// getObjectAttributes answers GET ?attributes of an object.
func (q *request) getObjectAttributes(bucket, key string) {
	obj, apiErr := q.resolve(bucket, key, false)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	wanted, apiErr := requestedAttributes(q.r.Header)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	info, err := obj.fsh.FileSystemAbstraction.Stat(obj.rpath)
	if err != nil || info.IsDir() != obj.folder {
		q.fail(errNoSuchKey)
		return
	}
	var meta *objectMeta
	if !obj.folder {
		meta = q.s.loadMeta(obj.fsh, q.username, obj.subpath, info, true)
	}
	customer, apiErr := q.customerKey(sseHeader)
	if apiErr != nil {
		q.fail(apiErr)
		return
	}
	if _, apiErr := objectDataKey(meta, customer); apiErr != nil {
		q.fail(apiErr)
		return
	}

	result := getObjectAttributesResponse{Xmlns: s3Namespace}
	if wanted["ETag"] {
		result.ETag = emptyMD5
		if !obj.folder {
			result.ETag = etagOf(obj.fsh, q.username, obj.subpath, info, meta)
		}
	}
	if wanted["Checksum"] && meta.checksum() != nil {
		result.Checksum = &attributesChecksum{ChecksumType: meta.Checksum.Type}
		result.Checksum.set(meta.Checksum.Algorithm, meta.Checksum.Value)
	}
	if wanted["ObjectParts"] && meta != nil && len(meta.Parts) > 0 {
		result.ObjectParts = q.attributeParts(meta)
	}
	if wanted["StorageClass"] {
		result.StorageClass = meta.class()
	}
	if wanted["ObjectSize"] {
		size := int64(0)
		if !obj.folder {
			size = meta.contentSize(info)
		}
		result.ObjectSize = &size
	}
	h := q.w.Header()
	h.Set("Last-Modified", info.ModTime().UTC().Format(http.TimeFormat))
	customer.writeHeaders(h)
	q.writeXML(http.StatusOK, result)
}

// attributeParts pages through the parts of an object.
func (q *request) attributeParts(meta *objectMeta) *attributesParts {
	maxParts := 1000
	if n, err := strconv.Atoi(q.r.Header.Get("X-Amz-Max-Parts")); err == nil && n >= 0 && n < maxParts {
		maxParts = n
	}
	marker, _ := strconv.Atoi(q.r.Header.Get("X-Amz-Part-Number-Marker"))
	parts := &attributesParts{TotalPartsCount: len(meta.Parts), PartNumberMarker: marker, MaxParts: maxParts, Parts: []attributesPart{}}
	for _, part := range meta.Parts {
		if part.Number <= marker {
			continue
		}
		if len(parts.Parts) == maxParts {
			parts.IsTruncated = true
			break
		}
		entry := attributesPart{PartNumber: part.Number, Size: part.Size}
		if meta.Checksum != nil && part.Checksum != "" {
			entry.set(meta.Checksum.Algorithm, part.Checksum)
		}
		parts.Parts = append(parts.Parts, entry)
		parts.NextPartNumberMarker = part.Number
	}
	return parts
}

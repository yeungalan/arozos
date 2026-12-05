package s3server

import (
	"encoding/base64"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"imuslab.com/arozos/mod/filesystem"
)

/*
	list.go

	ListObjects (V1 and V2) over a folder tree. S3 lists keys in byte order
	and pages through them with a marker, so the tree is walked in that same
	order: at every level, files sort by their name and folders by their name
	plus a slash, which is how their keys compare. A walk stops as soon as a
	page is full, and skips whole folders that sort before the marker, so
	paging through a big drive does not read it again for every page.

	A folder becomes a common prefix when the delimiter cuts its key, and is
	listed as a folder marker (key/) only when it is empty, so that empty
	folders survive a sync.
*/

const maxListKeys = 1000

// listItem is a key or a common prefix of a listing.
type listItem struct {
	key      string
	prefix   bool
	modTime  time.Time
	info     os.FileInfo //Of a file
	withMeta bool
}

// dirEntry is one visible entry of a folder.
type dirEntry struct {
	name     string
	dir      bool
	info     os.FileInfo
	withMeta bool //S3 metadata is kept for it
}

func (e dirEntry) sortKey() string {
	if e.dir {
		return e.name + "/"
	}
	return e.name
}

// lister walks a bucket for one page of a listing.
type lister struct {
	q         *request
	b         *bucketRef
	fsh       *filesystem.FileSystemHandler
	prefix    string
	delimiter string
	marker    string
	limit     int //One more than the page, to know whether it is truncated
	items     []listItem
	last      string //The last common prefix, as equal ones follow each other
}

func (l *lister) full() bool { return len(l.items) >= l.limit }

func (l *lister) emit(item listItem) {
	if item.prefix {
		if item.key == l.last {
			return
		}
		l.last = item.key
	}
	if l.marker != "" && item.key <= l.marker {
		return
	}
	l.items = append(l.items, item)
}

// readFolder lists the visible entries of a folder in key order. A folder
// that does not exist is empty.
func (l *lister) readFolder(folderKey string) ([]dirEntry, os.FileInfo, error) {
	fsa := l.fsh.FileSystemAbstraction
	rpath, err := l.q.realPath(l.fsh, l.b.prefix+folderKey)
	if err != nil {
		return nil, nil, err
	}
	info, err := fsa.Stat(rpath)
	if err != nil || !info.IsDir() {
		return nil, nil, nil
	}
	entries, err := fsa.ReadDir(rpath)
	if err != nil {
		return nil, info, err
	}
	withMeta := l.q.s.metaNames(l.fsh, l.q.username, l.b.prefix+folderKey)
	results := make([]dirEntry, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if hiddenName(name, folderKey == "") {
			continue
		}
		entryInfo, err := entryInfo(fsa, rpath, entry)
		if err != nil {
			continue
		}
		results = append(results, dirEntry{name: name, dir: entryInfo.IsDir(), info: entryInfo, withMeta: withMeta[name]})
	}
	sort.Slice(results, func(a, b int) bool { return results[a].sortKey() < results[b].sortKey() })
	return results, info, nil
}

// entryInfo stats an entry, following a symbolic link to what it points at.
func entryInfo(fsa filesystem.FileSystemAbstraction, folder string, entry fs.DirEntry) (os.FileInfo, error) {
	if entry.Type()&fs.ModeSymlink != 0 {
		return fsa.Stat(strings.TrimSuffix(folder, "/") + "/" + entry.Name())
	}
	return entry.Info()
}

// run fills one page.
func (l *lister) run() error {
	//The folder holding the prefix, and the start of names inside it
	folderKey := ""
	if i := strings.LastIndex(l.prefix, "/"); i >= 0 {
		folderKey = l.prefix[:i+1]
	}
	if validateKey(folderKey+"x") != nil {
		//A prefix through a hidden or impossible folder matches nothing
		return nil
	}
	entries, info, err := l.readFolder(folderKey)
	if err != nil {
		return err
	}
	if info == nil {
		return nil
	}
	if len(entries) == 0 && folderKey != "" && folderKey == l.prefix {
		l.emit(listItem{key: folderKey, modTime: info.ModTime()})
		return nil
	}
	return l.walk(folderKey, entries)
}

func (l *lister) walk(folderKey string, entries []dirEntry) error {
	for _, entry := range entries {
		if l.full() {
			return nil
		}
		key := folderKey + entry.sortKey()
		if !strings.HasPrefix(key, l.prefix) {
			continue
		}
		//Cut by the delimiter: a common prefix, whatever is below it
		if l.delimiter != "" {
			if i := strings.Index(key[len(l.prefix):], l.delimiter); i >= 0 {
				l.emit(listItem{key: key[:len(l.prefix)+i+len(l.delimiter)], prefix: true})
				continue
			}
		}
		if !entry.dir {
			l.emit(listItem{key: key, modTime: entry.info.ModTime(), info: entry.info, withMeta: entry.withMeta})
			continue
		}
		//Everything in this folder sorts before the marker
		if l.marker != "" && key < l.marker && !strings.HasPrefix(l.marker, key) {
			continue
		}
		children, _, err := l.readFolder(key)
		if err != nil {
			return err
		}
		if len(children) == 0 {
			l.emit(listItem{key: key, modTime: entry.info.ModTime()})
			continue
		}
		if err := l.walk(key, children); err != nil {
			return err
		}
	}
	return nil
}

// listObjects answers GET /bucket, in the V1 or V2 form.
func (q *request) listObjects(b *bucketRef, query url.Values, v2 bool) {
	bucket := b.name
	maxKeys := maxListKeys
	if text := query.Get("max-keys"); text != "" {
		n, err := strconv.Atoi(text)
		if err != nil || n < 0 {
			q.fail(errInvalidArgument.with("max-keys must be a number of 0 or more."))
			return
		}
		if n < maxKeys {
			maxKeys = n
		}
	}
	encoding := query.Get("encoding-type")
	if encoding != "" && encoding != "url" {
		q.fail(errInvalidArgument.with("Invalid Encoding Method specified in Request"))
		return
	}

	prefix, delimiter := query.Get("prefix"), query.Get("delimiter")
	marker, token, startAfter := "", "", ""
	if v2 {
		startAfter = query.Get("start-after")
		marker = startAfter
		if token = query.Get("continuation-token"); token != "" {
			decoded, err := base64.StdEncoding.DecodeString(token)
			if err != nil {
				q.fail(errInvalidArgument.with("The continuation token provided is incorrect."))
				return
			}
			marker = string(decoded)
		}
	} else {
		marker = query.Get("marker")
	}

	l := &lister{q: q, b: b, fsh: b.fsh, prefix: prefix, delimiter: delimiter, marker: marker, limit: maxKeys + 1}
	if maxKeys > 0 {
		if err := l.run(); err != nil {
			q.fail(err)
			return
		}
	}
	truncated := len(l.items) > maxKeys
	if truncated {
		l.items = l.items[:maxKeys]
	}

	encode := func(s string) string {
		if encoding == "url" {
			return awsURIEncode(s, false)
		}
		return s
	}
	contents := []objectEntry{}
	prefixes := []commonPrefix{}
	for _, item := range l.items {
		if item.prefix {
			prefixes = append(prefixes, commonPrefix{Prefix: encode(item.key)})
			continue
		}
		entry := objectEntry{
			Key:          encode(item.key),
			LastModified: xmlTime(item.modTime),
			ETag:         `"` + emptyMD5 + `"`,
			StorageClass: storageClass,
		}
		if item.info != nil {
			subpath := b.prefix + item.key
			meta := q.s.loadMeta(b.fsh, q.username, subpath, item.info, item.withMeta)
			entry.ETag = `"` + etagOf(b.fsh, q.username, subpath, item.info, meta) + `"`
			entry.Size = meta.contentSize(item.info)
			entry.StorageClass = meta.class()
		}
		if !v2 || query.Get("fetch-owner") == "true" {
			o := q.owner()
			entry.Owner = &o
		}
		contents = append(contents, entry)
	}
	next := ""
	if truncated && len(l.items) > 0 {
		next = l.items[len(l.items)-1].key
	}

	if v2 {
		result := listObjectsV2Result{
			Xmlns:             s3Namespace,
			Name:              bucket,
			Prefix:            encode(prefix),
			StartAfter:        encode(startAfter),
			ContinuationToken: token,
			KeyCount:          len(l.items),
			MaxKeys:           maxKeys,
			Delimiter:         encode(delimiter),
			EncodingType:      encoding,
			IsTruncated:       truncated,
			Contents:          contents,
			CommonPrefixes:    prefixes,
		}
		if truncated {
			result.NextContinuationToken = base64.StdEncoding.EncodeToString([]byte(next))
		}
		q.writeXML(http.StatusOK, result)
		return
	}
	q.writeXML(http.StatusOK, listObjectsV1Result{
		Xmlns:          s3Namespace,
		Name:           bucket,
		Prefix:         encode(prefix),
		Marker:         encode(marker),
		NextMarker:     encode(next),
		MaxKeys:        maxKeys,
		Delimiter:      encode(delimiter),
		EncodingType:   encoding,
		IsTruncated:    truncated,
		Contents:       contents,
		CommonPrefixes: prefixes,
	})
}

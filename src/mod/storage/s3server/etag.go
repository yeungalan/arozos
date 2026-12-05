package s3server

import (
	"crypto/md5"
	"encoding/hex"
	"os"
	"strconv"
	"sync"

	"imuslab.com/arozos/mod/filesystem"
)

/*
	etag.go

	S3 reports the MD5 of a file as its ETag, and some clients compare it with
	the MD5 of what they uploaded. Reading every file of a listing to hash it
	is out of the question, so the server remembers the MD5 of what it wrote
	itself, for as long as the file keeps the same size and time. Any other
	file gets a stand-in made of its path, size and time, ending in -1 as the
	ETag of a multipart upload does: clients know such an ETag is not an MD5
	and do not check it, but it still changes whenever the file changes.
*/

const emptyMD5 = "d41d8cd98f00b204e9800998ecf8427e"

type etagEntry struct {
	size    int64
	modTime int64
	etag    string
}

type etagCache struct {
	mu      sync.Mutex
	max     int
	entries map[string]etagEntry
	order   []string //Oldest first, to drop the oldest when full
}

func newETagCache(max int) *etagCache {
	return &etagCache{max: max, entries: map[string]etagEntry{}}
}

func etagID(fsh *filesystem.FileSystemHandler, username, key string) string {
	return fsh.UUID + "\x00" + username + "\x00" + key
}

// put remembers the ETag of a file the server just wrote.
func (c *etagCache) put(fsh *filesystem.FileSystemHandler, username, key string, info os.FileInfo, etag string) {
	if info == nil {
		return
	}
	id := etagID(fsh, username, key)
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.entries[id]; !ok {
		if len(c.order) >= c.max {
			drop := c.order[0]
			c.order = c.order[1:]
			delete(c.entries, drop)
		}
		c.order = append(c.order, id)
	}
	c.entries[id] = etagEntry{size: info.Size(), modTime: info.ModTime().UnixNano(), etag: etag}
}

// get returns the ETag of a file: the MD5 if the server wrote this version
// of it, a stand-in otherwise.
func (c *etagCache) get(fsh *filesystem.FileSystemHandler, username, key string, info os.FileInfo) string {
	id := etagID(fsh, username, key)
	c.mu.Lock()
	entry, ok := c.entries[id]
	c.mu.Unlock()
	if ok && entry.size == info.Size() && entry.modTime == info.ModTime().UnixNano() {
		return entry.etag
	}
	if info.Size() == 0 {
		return emptyMD5
	}
	sum := md5.Sum([]byte(id + "\x00" + strconv.FormatInt(info.Size(), 10) + "\x00" + strconv.FormatInt(info.ModTime().UnixNano(), 10)))
	return hex.EncodeToString(sum[:]) + "-1"
}

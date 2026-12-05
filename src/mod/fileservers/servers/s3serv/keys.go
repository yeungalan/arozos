package s3serv

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"imuslab.com/arozos/mod/database"
	"imuslab.com/arozos/mod/storage/s3server"
)

/*
	keys.go

	S3 access keys. Signature Version 4 is checked by signing the request
	again with the secret, so the server has to keep the secret itself, not a
	hash of it. Secrets are sealed with AES-256-GCM under a key kept in a 0600
	file away from the database, so a copy of the database alone discloses
	nothing; each secret is bound to its access key and owner, so a record
	moved to another account no longer opens.
*/

const (
	keysTable     = "s3server_keys"
	secretKeyFile = "secret.key"
	//MaxKeysPerUser is how many access keys one user may have
	MaxKeysPerUser = 10
	maxLabelLength = 64
	//How often the last use of a key is written to the database
	lastUsedInterval = 10 * time.Minute

	accessKeyPrefix   = "AROZ"
	accessKeyAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
	secretAlphabet    = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
)

var (
	errNoSuchKey   = errors.New("this access key does not exist")
	errTooManyKeys = errors.New("you have reached the limit of access keys. Delete one first")
)

// storedKey is one row of the key table.
type storedKey struct {
	AccessKey string
	Username  string
	Secret    string //Sealed
	Label     string
	ReadOnly  bool
	Created   int64
	LastUsed  int64
}

// KeyView is an access key as the settings pages show it, without its secret.
type KeyView struct {
	AccessKey string
	Username  string
	Label     string
	ReadOnly  bool
	Created   int64
	LastUsed  int64
}

// NewKey is a key just made, the only time its secret is shown.
type NewKey struct {
	AccessKey string
	Secret    string
}

type keyStore struct {
	db   *database.Database
	aead cipher.AEAD

	mu        sync.Mutex
	lastSaved map[string]int64 //When the last use of a key was written
}

// newKeyStore opens the key table, making the sealing key on first use. A
// lost sealing key only costs users their access keys, which they make again.
func newKeyStore(db *database.Database, secretDir string) (*keyStore, error) {
	if err := db.NewTable(keysTable); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(secretDir, 0700); err != nil {
		return nil, err
	}
	keyPath := filepath.Join(secretDir, secretKeyFile)
	var key []byte
	if content, err := os.ReadFile(keyPath); err == nil {
		if decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(content))); err == nil && len(decoded) == 32 {
			key = decoded
		}
	}
	if key == nil {
		key = make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
		if err := os.WriteFile(keyPath, []byte(base64.StdEncoding.EncodeToString(key)), 0600); err != nil {
			return nil, err
		}
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &keyStore{db: db, aead: aead, lastSaved: map[string]int64{}}, nil
}

func binding(accessKey, username string) []byte {
	return []byte(accessKey + "\x00" + username)
}

func (s *keyStore) seal(accessKey, username, secret string) (string, error) {
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(s.aead.Seal(nonce, nonce, []byte(secret), binding(accessKey, username))), nil
}

func (s *keyStore) open(accessKey, username, sealed string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(sealed)
	if err != nil || len(raw) < s.aead.NonceSize() {
		return "", errors.New("the sealed secret is damaged")
	}
	secret, err := s.aead.Open(nil, raw[:s.aead.NonceSize()], raw[s.aead.NonceSize():], binding(accessKey, username))
	if err != nil {
		return "", err
	}
	return string(secret), nil
}

// randomString picks n characters of an alphabet without bias.
func randomString(alphabet string, n int) (string, error) {
	var b strings.Builder
	max := big.NewInt(int64(len(alphabet)))
	for i := 0; i < n; i++ {
		index, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		b.WriteByte(alphabet[index.Int64()])
	}
	return b.String(), nil
}

func (s *keyStore) read(accessKey string) (*storedKey, error) {
	if accessKey == "" || !s.db.KeyExists(keysTable, accessKey) {
		return nil, errNoSuchKey
	}
	var row storedKey
	if err := s.db.Read(keysTable, accessKey, &row); err != nil || row.AccessKey != accessKey {
		return nil, errNoSuchKey
	}
	return &row, nil
}

// all lists every key, oldest first.
func (s *keyStore) all() []storedKey {
	rows := []storedKey{}
	entries, err := s.db.ListTable(keysTable)
	if err != nil {
		return rows
	}
	for _, entry := range entries {
		var row storedKey
		if json.Unmarshal(entry[1], &row) == nil && row.AccessKey == string(entry[0]) {
			rows = append(rows, row)
		}
	}
	sort.Slice(rows, func(a, b int) bool {
		if rows[a].Created != rows[b].Created {
			return rows[a].Created < rows[b].Created
		}
		return rows[a].AccessKey < rows[b].AccessKey
	})
	return rows
}

func view(row storedKey) KeyView {
	return KeyView{AccessKey: row.AccessKey, Username: row.Username, Label: row.Label, ReadOnly: row.ReadOnly, Created: row.Created, LastUsed: row.LastUsed}
}

// list returns the keys of one user, or of everyone for "".
func (s *keyStore) list(username string) []KeyView {
	views := []KeyView{}
	for _, row := range s.all() {
		if username == "" || row.Username == username {
			views = append(views, view(row))
		}
	}
	return views
}

// create makes a new key for a user.
func (s *keyStore) create(username, label string, readOnly bool) (*NewKey, error) {
	label = strings.TrimSpace(label)
	if len([]rune(label)) > maxLabelLength {
		return nil, errors.New("the label is too long")
	}
	if len(s.list(username)) >= MaxKeysPerUser {
		return nil, errTooManyKeys
	}
	var accessKey string
	for {
		suffix, err := randomString(accessKeyAlphabet, 16)
		if err != nil {
			return nil, err
		}
		accessKey = accessKeyPrefix + suffix
		if !s.db.KeyExists(keysTable, accessKey) {
			break
		}
	}
	secret, err := randomString(secretAlphabet, 40)
	if err != nil {
		return nil, err
	}
	sealed, err := s.seal(accessKey, username, secret)
	if err != nil {
		return nil, err
	}
	row := storedKey{AccessKey: accessKey, Username: username, Secret: sealed, Label: label, ReadOnly: readOnly, Created: time.Now().Unix()}
	if err := s.db.Write(keysTable, accessKey, row); err != nil {
		return nil, err
	}
	return &NewKey{AccessKey: accessKey, Secret: secret}, nil
}

// remove deletes a key. owner, if set, must own it.
func (s *keyStore) remove(accessKey, owner string) error {
	row, err := s.read(accessKey)
	if err != nil {
		return err
	}
	if owner != "" && row.Username != owner {
		return errNoSuchKey
	}
	s.mu.Lock()
	delete(s.lastSaved, accessKey)
	s.mu.Unlock()
	return s.db.Delete(keysTable, accessKey)
}

// removeUser deletes every key of a user.
func (s *keyStore) removeUser(username string) int {
	removed := 0
	for _, row := range s.all() {
		if row.Username == username && s.remove(row.AccessKey, "") == nil {
			removed++
		}
	}
	return removed
}

// credential opens a key for the S3 server.
func (s *keyStore) credential(accessKey string) (*s3server.Credential, error) {
	row, err := s.read(accessKey)
	if err != nil {
		return nil, err
	}
	secret, err := s.open(row.AccessKey, row.Username, row.Secret)
	if err != nil {
		return nil, err
	}
	return &s3server.Credential{AccessKey: row.AccessKey, Secret: secret, Username: row.Username, ReadOnly: row.ReadOnly}, nil
}

// used records that a key signed a request, writing it down now and then.
func (s *keyStore) used(accessKey string, now time.Time) {
	s.mu.Lock()
	last := s.lastSaved[accessKey]
	if now.Unix()-last < int64(lastUsedInterval/time.Second) {
		s.mu.Unlock()
		return
	}
	s.lastSaved[accessKey] = now.Unix()
	s.mu.Unlock()
	row, err := s.read(accessKey)
	if err != nil {
		return
	}
	row.LastUsed = now.Unix()
	s.db.Write(keysTable, accessKey, row)
}

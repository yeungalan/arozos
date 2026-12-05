package s3serv

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"imuslab.com/arozos/mod/database"
	"imuslab.com/arozos/mod/filesystem"
	"imuslab.com/arozos/mod/storage/quotafs"
	"imuslab.com/arozos/mod/storage/s3server"
)

type noAccess struct{}

func (noAccess) GetAllFileSystemHandler() []*filesystem.FileSystemHandler { return nil }
func (noAccess) CanRead(string) bool                                      { return false }
func (noAccess) CanWrite(string) bool                                     { return false }

type rig struct {
	m     *Manager
	opt   *ManagerOption
	db    *database.Database
	dir   string
	users map[string]bool
}

func newRig(t *testing.T) *rig {
	t.Helper()
	dir := t.TempDir()
	db, err := database.NewDatabase(filepath.Join(dir, "test.db"), false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	r := &rig{db: db, dir: dir, users: map[string]bool{"alice": true, "bob": true}}
	r.opt = &ManagerOption{
		Hostname:  "test",
		Sysdb:     db,
		SecretDir: filepath.Join(dir, "s3"),
		StageDir:  filepath.Join(dir, "stage"),
		CurrentUser: func(w http.ResponseWriter, req *http.Request) (string, error) {
			return req.Header.Get("X-Test-User"), nil
		},
		ConfirmPassword: func(w http.ResponseWriter, req *http.Request) bool {
			if req.PostFormValue("password") != "secret" {
				w.WriteHeader(http.StatusForbidden)
				return false
			}
			return true
		},
		LookupUser: func(string) (s3server.Access, quotafs.Quota, error) { return noAccess{}, nil, nil },
		UserExists: func(username string) bool { return r.users[username] },
	}
	r.reopen(t)
	t.Cleanup(func() { r.m.Close() })
	return r
}

func (r *rig) reopen(t *testing.T) {
	t.Helper()
	if r.m != nil {
		r.m.Close()
	}
	m, err := NewManager(r.opt)
	if err != nil {
		t.Fatalf("NewManager() = %v", err)
	}
	r.m = m
}

func (r *rig) call(handler http.HandlerFunc, username string, form url.Values) *httptest.ResponseRecorder {
	method := http.MethodGet
	var body *strings.Reader
	if form != nil {
		method = http.MethodPost
		body = strings.NewReader(form.Encode())
	} else {
		body = strings.NewReader("")
	}
	req := httptest.NewRequest(method, "/", body)
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	req.Header.Set("X-Test-User", username)
	w := httptest.NewRecorder()
	handler(w, req)
	return w
}

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func TestCreateAndUseKey(t *testing.T) {
	r := newRig(t)
	if w := r.call(r.m.HandleCreateKey, "alice", url.Values{"password": {"wrong"}}); w.Code != http.StatusForbidden {
		t.Fatalf("creating a key with a wrong password = %d, want 403", w.Code)
	}
	w := r.call(r.m.HandleCreateKey, "alice", url.Values{"password": {"secret"}, "label": {"laptop"}, "readonly": {"true"}})
	var key NewKey
	if err := json.Unmarshal(w.Body.Bytes(), &key); err != nil || key.AccessKey == "" {
		t.Fatalf("HandleCreateKey() = %s", w.Body.String())
	}
	if !strings.HasPrefix(key.AccessKey, accessKeyPrefix) || len(key.AccessKey) != 20 || len(key.Secret) != 40 {
		t.Fatalf("key = %+v, want a 20 character key and a 40 character secret", key)
	}

	cred, err := r.m.lookupKey(key.AccessKey)
	if err != nil || cred.Secret != key.Secret || cred.Username != "alice" || !cred.ReadOnly {
		t.Fatalf("lookupKey() = %+v, %v", cred, err)
	}

	//The secret is not in the database in the clear
	raw, _ := os.ReadFile(filepath.Join(r.dir, "test.db"))
	if strings.Contains(string(raw), key.Secret) {
		t.Fatalf("the secret is stored in the clear")
	}

	//The status lists the key without its secret
	w = r.call(r.m.HandleStatus, "alice", nil)
	if strings.Contains(w.Body.String(), key.Secret) || !strings.Contains(w.Body.String(), key.AccessKey) || !strings.Contains(w.Body.String(), "laptop") {
		t.Fatalf("HandleStatus() = %s", w.Body.String())
	}
	if w := r.call(r.m.HandleStatus, "bob", nil); strings.Contains(w.Body.String(), key.AccessKey) {
		t.Fatalf("bob sees the keys of alice: %s", w.Body.String())
	}

	//Only the owner deletes it, an admin revokes any
	if w := r.call(r.m.HandleDeleteKey, "bob", url.Values{"accesskey": {key.AccessKey}}); !strings.Contains(w.Body.String(), "error") {
		t.Fatalf("bob deleted the key of alice: %s", w.Body.String())
	}
	if w := r.call(r.m.HandleDeleteKey, "alice", url.Values{"accesskey": {key.AccessKey}}); strings.Contains(w.Body.String(), "error") {
		t.Fatalf("HandleDeleteKey() = %s", w.Body.String())
	}
	if _, err := r.m.lookupKey(key.AccessKey); err == nil {
		t.Fatalf("a deleted key still signs in")
	}
}

func TestSealedSecretIsBoundToOwner(t *testing.T) {
	r := newRig(t)
	key, err := r.m.keys.create("alice", "", false)
	if err != nil {
		t.Fatal(err)
	}
	var row storedKey
	r.db.Read(keysTable, key.AccessKey, &row)
	row.Username = "bob"
	r.db.Write(keysTable, key.AccessKey, row)
	if _, err := r.m.lookupKey(key.AccessKey); err == nil {
		t.Fatalf("a key moved to another account still opened")
	}
}

func TestKeyLimitAndLabel(t *testing.T) {
	r := newRig(t)
	for i := 0; i < MaxKeysPerUser; i++ {
		if _, err := r.m.keys.create("alice", "key "+strconv.Itoa(i), false); err != nil {
			t.Fatalf("create() #%d = %v", i, err)
		}
	}
	if _, err := r.m.keys.create("alice", "", false); err != errTooManyKeys {
		t.Fatalf("create() past the limit = %v", err)
	}
	if _, err := r.m.keys.create("bob", strings.Repeat("x", maxLabelLength+1), false); err == nil {
		t.Fatalf("a label that is too long was accepted")
	}
	if got := len(r.m.keys.list("")); got != MaxKeysPerUser {
		t.Fatalf("list() = %d keys", got)
	}
}

func TestKeysOfRemovedUsers(t *testing.T) {
	r := newRig(t)
	aliceKey, _ := r.m.keys.create("alice", "", false)
	bobKey, _ := r.m.keys.create("bob", "", false)

	//Removed while running: the key stops working at once
	delete(r.users, "bob")
	if _, err := r.m.lookupKey(bobKey.AccessKey); err == nil {
		t.Fatalf("the key of a removed user still signs in")
	}
	//And is gone at the next start
	r.reopen(t)
	if keys := r.m.keys.list(""); len(keys) != 1 || keys[0].AccessKey != aliceKey.AccessKey {
		t.Fatalf("keys after restart = %+v", keys)
	}
	r.m.RemoveUser("alice")
	if keys := r.m.keys.list(""); len(keys) != 0 {
		t.Fatalf("RemoveUser() kept %+v", keys)
	}
}

func TestLastUsedIsThrottled(t *testing.T) {
	r := newRig(t)
	key, _ := r.m.keys.create("alice", "", false)
	now := time.Unix(1_800_000_000, 0)
	r.m.keys.used(key.AccessKey, now)
	r.m.keys.used(key.AccessKey, now.Add(time.Minute))
	if row, _ := r.m.keys.read(key.AccessKey); row.LastUsed != now.Unix() {
		t.Fatalf("LastUsed = %d, want the first use", row.LastUsed)
	}
	r.m.keys.used(key.AccessKey, now.Add(lastUsedInterval+time.Second))
	if row, _ := r.m.keys.read(key.AccessKey); row.LastUsed != now.Add(lastUsedInterval+time.Second).Unix() {
		t.Fatalf("LastUsed = %d, want it written again after the interval", row.LastUsed)
	}
}

func TestConfigValidation(t *testing.T) {
	r := newRig(t)
	tests := []struct {
		name string
		form url.Values
		ok   bool
	}{
		{"defaults", url.Values{"port": {"9100"}}, true},
		{"port too big", url.Values{"port": {"70000"}}, false},
		{"not a port", url.Values{"port": {"abc"}}, false},
		{"bad region", url.Values{"port": {"9100"}, "region": {"US East"}}, false},
		{"custom region", url.Values{"port": {"9100"}, "region": {"home-1"}}, true},
		{"https without a certificate", url.Values{"port": {"9100"}, "tls": {"true"}}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := r.call(r.m.HandleConfig, "admin", tt.form)
			failed := strings.Contains(w.Body.String(), "error")
			if failed == tt.ok {
				t.Fatalf("HandleConfig() = %s", w.Body.String())
			}
		})
	}
	var config AdminConfig
	json.Unmarshal(r.call(r.m.HandleConfig, "admin", nil).Body.Bytes(), &config)
	if config.Port != 9100 || config.Region != "home-1" || config.AllowPublic || !config.UseTrash || config.TLSAvailable {
		t.Fatalf("config = %+v", config)
	}
}

func TestValidDomain(t *testing.T) {
	tests := map[string]bool{
		"s3.example.com": true, "localhost": true, "files.lan": true, "a-b.c-d.e": true,
		"example": false, "-bad.com": false, "bad-.com": false, "two..dots": false, "UPPER.com": false,
		"under_score.com": false, "space .com": false, strings.Repeat("a", 64) + ".com": false,
	}
	for domain, want := range tests {
		if got := validDomain(domain); got != want {
			t.Errorf("validDomain(%q) = %v, want %v", domain, got, want)
		}
	}
	r := newRig(t)
	if w := r.call(r.m.HandleConfig, "admin", url.Values{"port": {"9100"}, "domain": {"S3.Example.com, files.lan."}}); strings.Contains(w.Body.String(), "error") {
		t.Fatalf("HandleConfig(domains) = %s", w.Body.String())
	}
	if domains := r.m.domains(); len(domains) != 2 || domains[0] != "s3.example.com" || domains[1] != "files.lan" {
		t.Fatalf("domains() = %v", domains)
	}
	if w := r.call(r.m.HandleConfig, "admin", url.Values{"port": {"9100"}, "domain": {"not a domain"}}); !strings.Contains(w.Body.String(), "error") {
		t.Fatalf("HandleConfig(bad domain) = %s", w.Body.String())
	}
}

func TestToggleServesAndRemembers(t *testing.T) {
	r := newRig(t)
	port := freePort(t)
	r.db.Write(settingsTable, "port", port)
	if err := r.m.ServerToggle(true); err != nil {
		t.Fatalf("ServerToggle(true) = %v", err)
	}
	if !r.m.IsEnabled() {
		t.Fatalf("IsEnabled() = false after turning on")
	}
	resp, err := http.Get("http://127.0.0.1:" + strconv.Itoa(port) + "/")
	if err != nil {
		t.Fatalf("GET = %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden || resp.Header.Get("Server") != "ArozOS" {
		t.Fatalf("anonymous GET = %d (%s), want 403 from ArozOS", resp.StatusCode, resp.Header.Get("Server"))
	}
	endpoints := r.m.GetEndpoints(nil)
	if len(endpoints) != 1 || endpoints[0].ProtocolName != "http://" || endpoints[0].Port != port {
		t.Fatalf("GetEndpoints() = %+v", endpoints[0])
	}

	//It starts again at the next boot
	r.m.Close()
	r.reopen(t)
	if !r.m.IsEnabled() {
		t.Fatalf("the server did not start again on boot")
	}
	if err := r.m.ServerToggle(false); err != nil || r.m.IsEnabled() {
		t.Fatalf("ServerToggle(false) = %v, running %v", err, r.m.IsEnabled())
	}
	r.reopen(t)
	if r.m.IsEnabled() {
		t.Fatalf("the server started on boot after being turned off")
	}
}

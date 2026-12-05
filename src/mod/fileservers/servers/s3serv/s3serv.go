// Package s3serv is the S3 entry of the file server list: its settings, the
// access keys of every user and the endpoints of the settings pages. The
// protocol itself is mod/storage/s3server.
package s3serv

import (
	"crypto/tls"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"imuslab.com/arozos/mod/database"
	"imuslab.com/arozos/mod/fileservers"
	"imuslab.com/arozos/mod/filesystem"
	"imuslab.com/arozos/mod/info/logger"
	"imuslab.com/arozos/mod/network/upnp"
	"imuslab.com/arozos/mod/storage/quotafs"
	"imuslab.com/arozos/mod/storage/s3server"
	user "imuslab.com/arozos/mod/user"
	"imuslab.com/arozos/mod/utils"
)

const (
	settingsTable = "s3server"
	//DefaultPort is where the server listens unless the admin picks another
	DefaultPort = 8333
	logTitle    = "S3"
)

// ManagerOption is what the core passes in.
type ManagerOption struct {
	Hostname  string
	Sysdb     *database.Database
	SecretDir string //Holds the key that seals the secrets of access keys, and the bucket settings
	StageDir  string //Multipart uploads in progress
	Upnp      *upnp.UPnPClient
	//CertFile and KeyFile are the TLS certificate of ArozOS. HTTPS can be
	//turned on when they load.
	CertFile string
	KeyFile  string

	//CurrentUser names the signed in user of a web request
	CurrentUser func(w http.ResponseWriter, r *http.Request) (string, error)
	//ConfirmPassword checks the login password sent with a request, and
	//answers the request itself when it is wrong
	ConfirmPassword func(w http.ResponseWriter, r *http.Request) bool
	//LookupUser returns what a user may reach, and their storage quota
	LookupUser func(username string) (s3server.Access, quotafs.Quota, error)
	UserExists func(username string) bool

	//Optional
	AllowIP func(ip string) bool                   //The login IP rules
	LogAuth func(username, remote string, ok bool) //The login history
	Trash   func(fsh *filesystem.FileSystemHandler, subpath, rpath, username string) error
}

// Manager runs the S3 server with the saved settings.
type Manager struct {
	mu        sync.Mutex
	instance  *s3server.Server
	forwarded int //The port forwarded by UPnP, 0 for none
	lastError string
	keys      *keyStore
	opt       *ManagerOption
}

// AdminConfig is what the settings page shows.
type AdminConfig struct {
	Running       bool
	Port          int
	Region        string
	Domain        string //Virtual hosted style: buckets at <bucket>.<domain>
	AllowPublic   bool
	ReadOnly      bool
	UseTrash      bool
	TLS           bool
	TLSAvailable  bool
	UpnpAvailable bool
	Upnp          bool
	LastError     string
}

// UserStatus is what the connection page shows every user.
type UserStatus struct {
	Running  bool
	Port     int
	TLS      bool
	Region   string
	Domain   string
	Username string
	ReadOnly bool
	UseTrash bool
	Buckets  []Bucket
	Keys     []KeyView
	MaxKeys  int
}

// Bucket is a drive of the user, or a bucket they made, as S3 clients see
// it.
type Bucket struct {
	Name    string //The drive id or bucket name
	Comment string //The drive name
	Made    bool   //A bucket the user made, a folder of their drive
}

// NewManager loads the settings and starts the server if it was on.
func NewManager(option *ManagerOption) (*Manager, error) {
	if err := option.Sysdb.NewTable(settingsTable); err != nil {
		return nil, err
	}
	keys, err := newKeyStore(option.Sysdb, option.SecretDir)
	if err != nil {
		return nil, err
	}
	m := &Manager{opt: option, keys: keys}

	//Keys of accounts that were removed sign nobody in
	if option.UserExists != nil {
		gone := map[string]bool{}
		for _, key := range keys.list("") {
			if !gone[key.Username] && !option.UserExists(key.Username) {
				gone[key.Username] = true
				keys.removeUser(key.Username)
			}
		}
	}

	if m.readBool("enabled", false) {
		m.mu.Lock()
		if err := m.start(); err != nil {
			//Keep the choice: the next boot tries again
			logger.PrintAndLog(logTitle, "The S3 server could not start", err)
		}
		m.mu.Unlock()
	}
	return m, nil
}

func (m *Manager) readBool(key string, fallback bool) bool {
	value := fallback
	if m.opt.Sysdb.KeyExists(settingsTable, key) {
		m.opt.Sysdb.Read(settingsTable, key, &value)
	}
	return value
}

// Port returns the configured port.
func (m *Manager) Port() int {
	port := DefaultPort
	if m.opt.Sysdb.KeyExists(settingsTable, "port") {
		m.opt.Sysdb.Read(settingsTable, "port", &port)
	}
	return port
}

func (m *Manager) region() string {
	region := s3server.DefaultRegion
	if m.opt.Sysdb.KeyExists(settingsTable, "region") {
		m.opt.Sysdb.Read(settingsTable, "region", &region)
	}
	return region
}

// domains are the domains of virtual hosted style addressing.
func (m *Manager) domains() []string {
	text := ""
	if m.opt.Sysdb.KeyExists(settingsTable, "domain") {
		m.opt.Sysdb.Read(settingsTable, "domain", &text)
	}
	domains := []string{}
	for _, domain := range strings.Split(text, ",") {
		if domain = strings.TrimSpace(domain); domain != "" {
			domains = append(domains, domain)
		}
	}
	return domains
}

// validDomain checks a domain name: labels of letters, digits and dashes.
func validDomain(domain string) bool {
	if len(domain) > 200 || !strings.Contains(domain, ".") && domain != "localhost" {
		return false
	}
	for _, label := range strings.Split(domain, ".") {
		if label == "" || len(label) > 63 || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") ||
			strings.Trim(label, "abcdefghijklmnopqrstuvwxyz0123456789-") != "" {
			return false
		}
	}
	return true
}

func (m *Manager) allowPublic() bool { return m.readBool("public", false) }
func (m *Manager) readOnly() bool    { return m.readBool("readonly", false) }
func (m *Manager) useTrash() bool    { return m.readBool("trash", true) }
func (m *Manager) upnpEnabled() bool { return m.readBool("upnp", false) }
func (m *Manager) useTLS() bool      { return m.readBool("tls", false) && m.tlsAvailable() }

// tlsAvailable tells whether the certificate of ArozOS loads.
func (m *Manager) tlsAvailable() bool {
	if m.opt.CertFile == "" || m.opt.KeyFile == "" {
		return false
	}
	_, err := tls.LoadX509KeyPair(m.opt.CertFile, m.opt.KeyFile)
	return err == nil
}

// start runs a new instance with the saved settings. m.mu must be held.
func (m *Manager) start() error {
	m.stop()
	port := m.Port()
	cfg := &s3server.Config{
		ListenAddr:  ":" + strconv.Itoa(port),
		Region:      m.region(),
		AllowPublic: m.allowPublic(),
		ReadOnly:    m.readOnly(),
		StageDir:    m.opt.StageDir,
		StateDir:    m.opt.SecretDir,
		Domains:     m.domains(),
		LookupKey:   m.lookupKey,
		LookupUser:  m.opt.LookupUser,
		AllowIP:     m.opt.AllowIP,
		LogAuth:     m.opt.LogAuth,
		KeyUsed:     func(accessKey string) { m.keys.used(accessKey, time.Now()) },
	}
	if m.useTrash() {
		cfg.Trash = m.opt.Trash
	}
	if m.useTLS() {
		cfg.CertFile, cfg.KeyFile = m.opt.CertFile, m.opt.KeyFile
	}
	instance, err := s3server.Start(cfg)
	if err != nil {
		m.lastError = err.Error()
		return err
	}
	m.instance = instance
	m.lastError = ""
	if m.upnpEnabled() && m.opt.Upnp != nil {
		if err := m.opt.Upnp.ForwardPort(port, m.opt.Hostname+" s3-service"); err != nil {
			m.lastError = "UPnP could not forward port " + strconv.Itoa(port) + ": " + err.Error()
		} else {
			m.forwarded = port
		}
	}
	return nil
}

// stop closes the running instance, if any. m.mu must be held.
func (m *Manager) stop() {
	if m.instance != nil {
		m.instance.Close()
		m.instance = nil
	}
	if m.forwarded != 0 && m.opt.Upnp != nil {
		m.opt.Upnp.ClosePort(m.forwarded)
	}
	m.forwarded = 0
}

// lookupKey finds the credential of an access key for the server.
func (m *Manager) lookupKey(accessKey string) (*s3server.Credential, error) {
	cred, err := m.keys.credential(accessKey)
	if err != nil {
		return nil, err
	}
	if m.opt.UserExists != nil && !m.opt.UserExists(cred.Username) {
		return nil, errNoSuchKey
	}
	return cred, nil
}

/*
	Handlers
*/

func sendJSON(w http.ResponseWriter, value interface{}) {
	js, _ := json.Marshal(value)
	utils.SendJSONResponse(w, string(js))
}

func postOnly(r *http.Request, key string) string {
	if r.Method != http.MethodPost {
		return ""
	}
	r.ParseForm()
	return r.PostForm.Get(key)
}

// HandleStatus tells a signed in user how to connect, and lists their keys.
func (m *Manager) HandleStatus(w http.ResponseWriter, r *http.Request) {
	username, err := m.opt.CurrentUser(w, r)
	if err != nil {
		utils.SendErrorResponse(w, err.Error())
		return
	}
	buckets := []Bucket{}
	if access, _, err := m.opt.LookupUser(username); err == nil && access != nil {
		for _, fsh := range access.GetAllFileSystemHandler() {
			if fsh != nil && !fsh.Closed && access.CanRead(fsh.UUID+":/") {
				buckets = append(buckets, Bucket{Name: fsh.UUID, Comment: fsh.Name})
			}
		}
		for _, name := range s3server.UserBuckets(access, username) {
			buckets = append(buckets, Bucket{Name: name, Made: true})
		}
	}
	sendJSON(w, UserStatus{
		Buckets:  buckets,
		Running:  m.IsEnabled(),
		Port:     m.Port(),
		TLS:      m.useTLS(),
		Region:   m.region(),
		Domain:   strings.Join(m.domains(), ", "),
		Username: username,
		ReadOnly: m.readOnly(),
		UseTrash: m.useTrash() && m.opt.Trash != nil,
		Keys:     m.keys.list(username),
		MaxKeys:  MaxKeysPerUser,
	})
}

// HandleCreateKey makes an access key for the signed in user, after they
// confirm their login password. The secret is only ever shown in this answer.
func (m *Manager) HandleCreateKey(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		utils.SendErrorResponse(w, "This request must be a POST")
		return
	}
	username, err := m.opt.CurrentUser(w, r)
	if err != nil {
		utils.SendErrorResponse(w, err.Error())
		return
	}
	if !m.opt.ConfirmPassword(w, r) {
		return
	}
	key, err := m.keys.create(username, postOnly(r, "label"), postOnly(r, "readonly") == "true")
	if err != nil {
		utils.SendErrorResponse(w, err.Error())
		return
	}
	logger.PrintAndLog(logTitle, "Access key "+key.AccessKey+" created for "+username, nil)
	sendJSON(w, key)
}

// HandleDeleteKey deletes an access key of the signed in user.
func (m *Manager) HandleDeleteKey(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		utils.SendErrorResponse(w, "This request must be a POST")
		return
	}
	username, err := m.opt.CurrentUser(w, r)
	if err != nil {
		utils.SendErrorResponse(w, err.Error())
		return
	}
	accessKey := strings.TrimSpace(postOnly(r, "accesskey"))
	if err := m.keys.remove(accessKey, username); err != nil {
		utils.SendErrorResponse(w, err.Error())
		return
	}
	logger.PrintAndLog(logTitle, "Access key "+accessKey+" of "+username+" deleted", nil)
	utils.SendOK(w)
}

// HandleConfig reads or changes the settings, and is for admins.
func (m *Manager) HandleConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		m.mu.Lock()
		config := AdminConfig{
			Running:       m.instance != nil,
			Port:          m.Port(),
			Region:        m.region(),
			Domain:        strings.Join(m.domains(), ", "),
			AllowPublic:   m.allowPublic(),
			ReadOnly:      m.readOnly(),
			UseTrash:      m.useTrash(),
			TLS:           m.readBool("tls", false),
			TLSAvailable:  m.tlsAvailable(),
			UpnpAvailable: m.opt.Upnp != nil,
			Upnp:          m.upnpEnabled(),
			LastError:     m.lastError,
		}
		m.mu.Unlock()
		sendJSON(w, config)
		return
	}

	port, err := strconv.Atoi(postOnly(r, "port"))
	if err != nil || port < 1 || port > 65535 {
		utils.SendErrorResponse(w, "The port must be a number from 1 to 65535")
		return
	}
	region := strings.TrimSpace(postOnly(r, "region"))
	if region == "" {
		region = s3server.DefaultRegion
	}
	if len(region) > 32 || strings.Trim(region, "abcdefghijklmnopqrstuvwxyz0123456789-") != "" {
		utils.SendErrorResponse(w, "The region may only hold lower case letters, digits and dashes, like us-east-1")
		return
	}
	domains := []string{}
	for _, domain := range strings.Split(strings.ToLower(postOnly(r, "domain")), ",") {
		domain = strings.Trim(strings.TrimSpace(domain), ".")
		if domain == "" {
			continue
		}
		if !validDomain(domain) {
			utils.SendErrorResponse(w, "The domain is not a valid host name, like s3.example.com")
			return
		}
		domains = append(domains, domain)
	}
	useTLS := postOnly(r, "tls") == "true"
	if useTLS && !m.tlsAvailable() {
		utils.SendErrorResponse(w, "HTTPS needs the TLS certificate of ArozOS, which could not be loaded")
		return
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	m.opt.Sysdb.Write(settingsTable, "port", port)
	m.opt.Sysdb.Write(settingsTable, "region", region)
	m.opt.Sysdb.Write(settingsTable, "domain", strings.Join(domains, ","))
	m.opt.Sysdb.Write(settingsTable, "public", postOnly(r, "public") == "true")
	m.opt.Sysdb.Write(settingsTable, "readonly", postOnly(r, "readonly") == "true")
	m.opt.Sysdb.Write(settingsTable, "trash", postOnly(r, "trash") != "false")
	m.opt.Sysdb.Write(settingsTable, "tls", useTLS)
	m.opt.Sysdb.Write(settingsTable, "upnp", postOnly(r, "upnp") == "true")
	logger.PrintAndLog(logTitle, "S3 settings changed", nil)

	restarted := false
	if m.instance != nil {
		if err := m.start(); err != nil {
			utils.SendErrorResponse(w, "The settings are saved, but the server could not restart: "+err.Error())
			return
		}
		restarted = true
	}
	sendJSON(w, map[string]bool{"Restarted": restarted})
}

// HandleClients lists the clients of the last hour, and is for admins.
func (m *Manager) HandleClients(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	instance := m.instance
	m.mu.Unlock()
	clients := []s3server.ClientInfo{}
	if instance != nil {
		clients = instance.Clients()
	}
	sendJSON(w, clients)
}

// HandleUsers lists the access keys of every user, and is for admins.
func (m *Manager) HandleUsers(w http.ResponseWriter, r *http.Request) {
	sendJSON(w, m.keys.list(""))
}

// HandleRevoke deletes the access key of any user, and is for admins.
func (m *Manager) HandleRevoke(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		utils.SendErrorResponse(w, "This request must be a POST")
		return
	}
	accessKey := strings.TrimSpace(postOnly(r, "accesskey"))
	if err := m.keys.remove(accessKey, ""); err != nil {
		utils.SendErrorResponse(w, err.Error())
		return
	}
	logger.PrintAndLog(logTitle, "Access key "+accessKey+" revoked by an administrator", nil)
	utils.SendOK(w)
}

// RemoveUser deletes the keys of an account that is being removed.
func (m *Manager) RemoveUser(username string) {
	if n := m.keys.removeUser(username); n > 0 {
		logger.PrintAndLog(logTitle, "Removed "+strconv.Itoa(n)+" access keys of "+username, nil)
	}
}

/*
	Functions requested by the file server service router
*/

// ServerToggle turns the server on or off, and remembers it for the next boot.
func (m *Manager) ServerToggle(enabled bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !enabled {
		m.stop()
		m.lastError = ""
		return m.opt.Sysdb.Write(settingsTable, "enabled", false)
	}
	if m.instance != nil {
		return nil
	}
	if err := m.start(); err != nil {
		return err
	}
	return m.opt.Sysdb.Write(settingsTable, "enabled", true)
}

// IsEnabled tells whether the server is running.
func (m *Manager) IsEnabled() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.instance != nil && !m.instance.IsClosed()
}

// Close stops the server without changing whether it starts on boot.
func (m *Manager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.stop()
}

// GetEndpoints is the address S3 clients use as their endpoint.
func (m *Manager) GetEndpoints(userinfo *user.User) []*fileservers.Endpoint {
	protocol := "http://"
	if m.useTLS() {
		protocol = "https://"
	}
	return []*fileservers.Endpoint{{
		ProtocolName: protocol,
		Port:         m.Port(),
		Subpath:      "",
	}}
}

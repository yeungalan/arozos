package main

import (
	"errors"
	"net/http"
	"path/filepath"
	"time"

	"imuslab.com/arozos/mod/fileservers"
	"imuslab.com/arozos/mod/fileservers/servers/s3serv"
	"imuslab.com/arozos/mod/filesystem"
	prout "imuslab.com/arozos/mod/prouter"
	"imuslab.com/arozos/mod/share"
	"imuslab.com/arozos/mod/storage/quotafs"
	"imuslab.com/arozos/mod/storage/s3server"
	"imuslab.com/arozos/mod/user"
)

/*
	s3server.go

	Wires the S3 server into the file server list. It is off until an admin
	turns it on, and each user then makes access keys of their own. Buckets
	are the drives a user can reach; see mod/storage/s3server/README.md.

	Everything the S3 server needs from the core is here, so the feature
	stays two packages, this file and one call in FileServerInit and
	executeShutdownSequence.
*/

// S3Manager is nil when the manager could not start.
var S3Manager *s3serv.Manager

// S3ServerInit sets up the manager, its endpoints and its list entry.
func S3ServerInit(router, adminRouter *prout.RouterDef) {
	var err error
	S3Manager, err = s3serv.NewManager(&s3serv.ManagerOption{
		Hostname:  *host_name,
		Sysdb:     sysdb,
		SecretDir: filepath.Join("system", "s3"),
		//Multipart uploads are lost with the tmp folder at a restart, and
		//clients upload them again
		StageDir: filepath.Join(*tmp_directory, "s3"),
		Upnp:     UPNP,
		CertFile: *tls_cert,
		KeyFile:  *tls_key,
		CurrentUser: func(w http.ResponseWriter, r *http.Request) (string, error) {
			userinfo, err := userHandler.GetUserInfoFromRequest(w, r)
			if err != nil {
				return "", err
			}
			return userinfo.Username, nil
		},
		ConfirmPassword: func(w http.ResponseWriter, r *http.Request) bool {
			return AuthValidateSecureRequest(w, r, false)
		},
		LookupUser: func(username string) (s3server.Access, quotafs.Quota, error) {
			userinfo, err := userHandler.GetUserInfoFromUsername(username)
			if err != nil {
				return nil, nil, err
			}
			return s3Access{userinfo}, userinfo.StorageQuota, nil
		},
		UserExists: authAgent.UserExists,
		AllowIP: func(ip string) bool {
			allowed, _ := authAgent.ValidateLoginIpAccess(ip)
			return allowed
		},
		LogAuth: func(username, remote string, ok bool) {
			authAgent.Logger.LogAuthByRequestInfo(username, remote, time.Now().Unix(), ok, "s3")
		},
		Trash: s3Trash,
	})
	if err != nil {
		systemWideLogger.PrintAndLog("S3", "The S3 server is not available", err)
		return
	}

	router.HandleFunc("/system/storage/s3/status", S3Manager.HandleStatus)
	router.HandleFunc("/system/storage/s3/keys/create", S3Manager.HandleCreateKey)
	router.HandleFunc("/system/storage/s3/keys/delete", S3Manager.HandleDeleteKey)
	adminRouter.HandleFunc("/system/storage/s3/config", S3Manager.HandleConfig)
	adminRouter.HandleFunc("/system/storage/s3/clients", S3Manager.HandleClients)
	adminRouter.HandleFunc("/system/storage/s3/users", S3Manager.HandleUsers)
	adminRouter.HandleFunc("/system/storage/s3/revoke", S3Manager.HandleRevoke)

	networkFileServerDaemon = append(networkFileServerDaemon, &fileservers.Server{
		ID:                "s3",
		Name:              "S3",
		Desc:              "Amazon S3 compatible object storage API",
		IconPath:          "img/system/network-folder-s3.svg",
		DefaultPorts:      []int{s3serv.DefaultPort},
		Ports:             []int{},
		ForwardPortIfUpnp: true,
		ConnInstrPage:     "SystemAO/disk/instr/s3.html",
		ConfigPage:        "SystemAO/disk/s3.html",
		EnableCheck:       S3Manager.IsEnabled,
		ToggleFunc:        S3Manager.ServerToggle,
		GetEndpoints:      S3Manager.GetEndpoints,
	})
}

// S3ServerShutdown stops the S3 server if it is running.
func S3ServerShutdown() {
	if S3Manager != nil {
		S3Manager.Close()
	}
}

// s3Access is what a user may reach over S3: their drives without share:/.
// Every read over S3 is a download, which the owner of a shared file may
// not allow, and sync tools would copy all of it.
type s3Access struct {
	*user.User
}

func (a s3Access) GetAllFileSystemHandler() []*filesystem.FileSystemHandler {
	drives := []*filesystem.FileSystemHandler{}
	for _, fsh := range a.User.GetAllFileSystemHandler() {
		if !share.IsSharedDrive(fsh) {
			drives = append(drives, fsh)
		}
	}
	return drives
}

// s3Trash moves a file deleted over S3 into the trash bin, as the File
// Manager does, so it can be restored from there.
func s3Trash(fsh *filesystem.FileSystemHandler, subpath, rpath, username string) error {
	err := system_fs_moveToTrash(fsh, subpath, rpath, username)
	switch {
	case errors.Is(err, errTrashQuota):
		return s3server.ErrTrashFull
	case errors.Is(err, errTrashIncompatible):
		return s3server.ErrTrashUnsupported
	}
	return err
}

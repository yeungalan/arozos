/*
	Reel Studio - project storage backend

	POST parameters:
	  action   init | list | save | load | delete | share
	  path     virtual path of a project or exported file (save, load, delete, share)
	  content  project JSON (save)

	Projects live in user:/Reel Studio/Projects as .reel files, exports in
	user:/Reel Studio/Exports. Every path must stay inside the user's own
	drives: paths are resolved by filelib with the caller's permissions.
*/

requirelib("filelib");

var ROOT = "user:/Reel Studio";
var FOLDERS = ["Projects", "Exports", "Media", "Recordings"];

function reply(obj) {
	sendJSONResp(JSON.stringify(obj));
}

function ensureFolders() {
	if (!filelib.fileExists(ROOT)) {
		filelib.mkdir(ROOT);
	}
	for (var i = 0; i < FOLDERS.length; i++) {
		var f = ROOT + "/" + FOLDERS[i];
		if (!filelib.fileExists(f)) {
			filelib.mkdir(f);
		}
	}
}

function validPath(p, ext) {
	if (typeof p === "undefined" || p === null || p === "") {
		return false;
	}
	if (p.indexOf("..") >= 0 || p.indexOf(":/") < 0) {
		return false;
	}
	if (ext && p.toLowerCase().slice(-ext.length) !== ext) {
		return false;
	}
	return true;
}

var act = (typeof action === "undefined") ? "" : action;

if (act === "init") {
	ensureFolders();
	reply({ ok: true, root: ROOT, username: USERNAME, usericon: USERICON });
} else if (act === "list") {
	ensureFolders();
	var files = filelib.glob(ROOT + "/Projects/*.reel", "mostRecent");
	var out = [];
	for (var i = 0; i < files.length; i++) {
		var name = files[i].split("/").pop();
		out.push({
			path: files[i],
			name: name.replace(/\.reel$/i, ""),
			mtime: filelib.mtime(files[i], true),
			size: filelib.filesize(files[i])
		});
	}
	reply({ ok: true, projects: out });
} else if (act === "save") {
	if (!validPath(path, ".reel")) {
		reply({ ok: false, error: "Invalid project path" });
	} else if (typeof content === "undefined" || content.length === 0) {
		reply({ ok: false, error: "Nothing to save" });
	} else {
		ensureFolders();
		filelib.writeFile(path, content);
		reply({ ok: true, path: path, mtime: filelib.mtime(path, true) });
	}
} else if (act === "load") {
	if (!validPath(path, ".reel") || !filelib.fileExists(path)) {
		reply({ ok: false, error: "Project not found" });
	} else {
		reply({ ok: true, path: path, content: filelib.readFile(path) });
	}
} else if (act === "delete") {
	if (!validPath(path, ".reel") || !filelib.fileExists(path)) {
		reply({ ok: false, error: "Project not found" });
	} else {
		filelib.deleteFile(path);
		reply({ ok: true });
	}
} else if (act === "share") {
	if (!validPath(path) || !filelib.fileExists(path)) {
		reply({ ok: false, error: "File not found" });
	} else {
		requirelib("share");
		var uuid = share.shareFile(path, 0);
		reply({ ok: true, uuid: uuid });
	}
} else {
	reply({ ok: false, error: "Unknown action" });
}

/*
	Cine Studio - project storage backend

	POST parameters:
	  action   init | list | save | load | delete | share
	  path     virtual path of a project or exported file (save, load, delete, share)
	  content  project JSON (save)
	  unique   "1": save to "<name> (2).cine" (and so on) if the file exists (save)
	  backup   "1": copy the existing file to <path>.bak first, once (save)

	Projects live in user:/Cine Studio/Projects as .cine files, exports in
	user:/Cine Studio/Exports. The first Cine Studio used the same folders,
	so its projects are listed too; the editor converts them when opened.
	.reel files (the editor's earlier name) can be opened and deleted.
	Every path must stay inside the user's own drives: paths are resolved
	by filelib with the caller's permissions.
*/

requirelib("filelib");

var ROOT = "user:/Cine Studio";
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
	if (ext) {
		var exts = ext.split("|");
		var ok = false;
		for (var i = 0; i < exts.length; i++) {
			if (p.toLowerCase().slice(-exts[i].length) === exts[i]) {
				ok = true;
			}
		}
		if (!ok) {
			return false;
		}
	}
	return true;
}

//"<name> (2).cine", "<name> (3).cine" ... for a file that exists
function freePath(p) {
	if (!filelib.fileExists(p)) {
		return p;
	}
	var base = p.replace(/\.cine$/i, "");
	for (var n = 2; n < 1000; n++) {
		var c = base + " (" + n + ").cine";
		if (!filelib.fileExists(c)) {
			return c;
		}
	}
	return p;
}

var act = (typeof action === "undefined") ? "" : action;

if (act === "init") {
	ensureFolders();
	reply({ ok: true, root: ROOT, username: USERNAME, usericon: USERICON });
} else if (act === "list") {
	ensureFolders();
	var files = filelib.glob(ROOT + "/Projects/*.cine", "mostRecent");
	var out = [];
	for (var i = 0; i < files.length; i++) {
		var name = files[i].split("/").pop();
		out.push({
			path: files[i],
			name: name.replace(/\.cine$/i, ""),
			mtime: filelib.mtime(files[i], true),
			size: filelib.filesize(files[i])
		});
	}
	reply({ ok: true, projects: out });
} else if (act === "save") {
	if (!validPath(path, ".cine")) {
		reply({ ok: false, error: "Invalid project path" });
	} else if (typeof content === "undefined" || content.length === 0) {
		reply({ ok: false, error: "Nothing to save" });
	} else {
		ensureFolders();
		var target = (typeof unique !== "undefined" && unique === "1") ? freePath(path) : path;
		if (typeof backup !== "undefined" && backup === "1" && filelib.fileExists(target) && !filelib.fileExists(target + ".bak")) {
			filelib.writeFile(target + ".bak", filelib.readFile(target));
		}
		filelib.writeFile(target, content);
		reply({ ok: true, path: target, mtime: filelib.mtime(target, true) });
	}
} else if (act === "load") {
	if (!validPath(path, ".cine|.reel") || !filelib.fileExists(path)) {
		reply({ ok: false, error: "Project not found" });
	} else {
		reply({ ok: true, path: path, content: filelib.readFile(path) });
	}
} else if (act === "delete") {
	if (!validPath(path, ".cine|.reel") || !filelib.fileExists(path)) {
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

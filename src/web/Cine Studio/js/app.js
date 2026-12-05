/*
    Cine Studio - application shell

    Boots the editor, wires the header, toolbar and playback bar, keeps
    the project saved (user:/Cine Studio/Projects/<name>.cine, or the
    browser's storage outside ArozOS) and holds the project list, the
    aspect ratio menu, settings and help. Projects of the first Cine
    Studio are converted when opened (legacy.js); .reel files of the
    editor's earlier name open too and are saved as .cine.
*/
(function () {
    var APP = CS.app = { path: null, user: null };
    var saving = false, saveAgain = false, lastSaved = 0;
    var settings = {};
    try { settings = JSON.parse(localStorage.getItem("cinestudio.settings") || "{}"); } catch (e) { settings = {}; }
    function saveSettings() { try { localStorage.setItem("cinestudio.settings", JSON.stringify(settings)); } catch (e) { /* private mode */ } }

    function safeName(n) { return String(n || "My video").replace(/[\\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "My video"; }
    function projectPath(name) { return CS.APP_ROOT + "/Projects/" + safeName(name) + ".cine"; }
    var backupOnSave = false;   //the open file is a first Cine Studio project: keep a copy before overwriting it

    /* ---------- boot ---------- */
    APP.boot = function () {
        CS.renderIcons(document);
        CS.keys.localizeTips(document);
        CS.P.snap = settings.snap !== false;
        CS.P.load(CS.P.blank("My video", settings.aspect || "16:9"));
        CS.stage.init();
        CS.tl.init();
        CS.panels.init();
        CS.props.init();
        wire();
        updateTitle();
        updateHistoryButtons();
        updateTime(0);
        setCloud("idle");
        CS.bus.on("project:changed", CS.debounce(autosave, 1500));
        CS.bus.on("project:changed", CS.debounce(function () { updateTime(CS.play.time); }, 60));
        CS.bus.on("history", updateHistoryButtons);
        CS.bus.on("time", updateTime);
        CS.bus.on("play:state", function (on) {
            var b = CS.$("#btnPlay");
            b.innerHTML = CS.icon(on ? "pause" : "play");
            b.setAttribute("data-tip", on ? "Pause" : "Play");
            b.setAttribute("aria-label", on ? "Pause" : "Play");
        });
        CS.$("#btnPlay").innerHTML = CS.icon("play");
        window.addEventListener("beforeunload", function (e) {
            if (CS.P.dirty && CS.P.project.items.length) { saveNow(true); e.preventDefault(); e.returnValue = ""; }
        });
        //Warm up the WebAssembly worker
        CS.wasm.call("version").then(function (v) { APP.wasmVersion = v; }, function () { APP.wasmVersion = null; });
        if (CS.inArozOS()) {
            CS.agi("init").then(function (r) {
                APP.user = r.username;
                showAvatar(r.username, r.usericon);
            }).catch(function () { showAvatar("", ""); });
            var input = typeof ao_module_loadInputFiles === "function" ? ao_module_loadInputFiles() : null;
            var proj = input && input.filter(function (f) { return /\.(cine|reel)$/i.test(f.filepath || f.filename || ""); })[0];
            if (proj) { APP.openPath(proj.filepath); }
            else if (input && input.length) {
                CS.assets.importVpaths(input);
                CS.panels.open("media");
            } else if (settings.lastPath) {
                APP.openPath(settings.lastPath, true);
            }
        } else {
            showAvatar("", "");
            var local = null;
            try { local = JSON.parse(localStorage.getItem("cinestudio.autosave") || "null"); } catch (e) { local = null; }
            if (local && local.items && local.items.length) { loadProject(local, null); }
        }
    };

    function showAvatar(name, icon) {
        var a = CS.$("#avatar");
        a.innerHTML = "";
        if (icon) { a.appendChild(CS.el("img", { src: icon, alt: "" })); }
        else { a.textContent = name ? name.slice(0, 1).toUpperCase() : ""; if (!name) { a.innerHTML = CS.icon("nav-media"); } }
        a.setAttribute("data-tip", name ? "Signed in as " + name : "Account");
    }

    /* ---------- wiring ---------- */
    function on(id, ev, fn) { var el = CS.$(id); if (el) { el.addEventListener(ev, fn); } }
    function wire() {
        on("#btnApps", "click", APP.projects);
        on("#projectName", "click", function (e) {
            if (e.target.closest("[data-icon='caret-down']")) { projectMenu(); return; }
            APP.renameProject();
        });
        on("#projectName", "contextmenu", function (e) { e.preventDefault(); projectMenu(); });
        on("#cloudStatus", "click", function () { saveNow(); });
        on("#btnShortcuts", "click", CS.keys.showDialog);
        on("#btnOpenProject", "click", function () { openMenu(CS.$("#btnOpenProject")); });
        on("#btnSettings", "click", APP.settings);
        on("#btnHelp", "click", APP.help);
        on("#avatar", "click", function () {
            CS.menu.at(CS.$("#avatar"), [
                { header: APP.user ? "Signed in as " + APP.user : "Cine Studio" },
                { label: "Your projects", icon: "apps", action: APP.projects },
                { label: "Settings", icon: "gear", action: APP.settings },
                { label: "Keyboard shortcuts", icon: "keyboard", keys: CS.modKey + " + /", action: CS.keys.showDialog }
            ], { alignRight: true });
        });
        on("#btnUndo", "click", function () { CS.P.undo(); });
        on("#btnRedo", "click", function () { CS.P.redo(); });
        on("#btnSize", "click", function () { APP.sizeMenu(); });
        on("#btnBackground", "click", function () { APP.backgroundColour(CS.$("#btnBackground")); });
        on("#btnFitStage", "click", function () {
            var it = CS.P.selected().filter(function (x) { return x.type === "video" || x.type === "image"; })[0];
            if (!it) { CS.toast("Select a video or image to fit it to the frame"); return; }
            CS.stage.toggleFit(it);
        });
        on("#btnShare", "click", function () { CS.exporter.shareMenu(CS.$("#btnShare")); });
        on("#btnExport", "click", function () { CS.exporter.open(CS.$("#btnExport")); });
        on("#btnMagic", "click", smartMenu);
        on("#btnSplit", "click", function () { CS.P.split(CS.play.time); });
        on("#btnDeleteSel", "click", function () { if (CS.P.sel.length) { CS.P.deleteSelected(); } else { CS.toast("Select an item to delete it"); } });
        on("#btnToStart", "click", function () { CS.play.seek(0); });
        on("#btnBack5", "click", function () { CS.play.step(-5); });
        on("#btnFwd5", "click", function () { CS.play.step(5); });
        on("#btnPlay", "click", function () { CS.play.toggle(); });
        on("#btnSnap", "click", function () {
            CS.P.snap = !CS.P.snap;
            settings.snap = CS.P.snap;
            saveSettings();
            snapButton();
            CS.toast(CS.P.snap ? "Snapping on" : "Snapping off", { time: 1200 });
        });
        snapButton();
        on("#btnTimelineToggle", "click", function () { CS.tl.toggle(); });
        on("#fileInput", "change", function () {
            var inp = CS.$("#fileInput");
            if (inp.files && inp.files.length) { CS.assets.importFiles(inp.files); CS.panels.open("media"); }
            inp.value = "";
        });
        //Files dropped on the stage go to the end of the timeline
        var sw = CS.$("#stageWrap");
        sw.addEventListener("dragover", function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") >= 0) { e.preventDefault(); } });
        sw.addEventListener("drop", function (e) {
            if (!e.dataTransfer || !e.dataTransfer.files.length) { return; }
            e.preventDefault();
            CS.assets.importFiles(e.dataTransfer.files, { onReady: function (m) { if (!m.error) { CS.P.appendMedia(m); CS.bus.emit("selection"); } } });
            CS.panels.open("media");
        });
        //Paste images or media files from the system clipboard
        document.addEventListener("paste", function (e) {
            if (CS.modal.stack.length || /^(INPUT|TEXTAREA)$/.test((e.target || {}).tagName || "")) { return; }
            var files = Array.prototype.slice.call((e.clipboardData && e.clipboardData.files) || []);
            if (files.length) { e.preventDefault(); CS.assets.importFiles(files); CS.panels.open("media"); }
        });
        CS.bus.on("selection", function () {
            var any = CS.P.sel.length > 0;
            CS.$("#btnDeleteSel").classList.toggle("dim", !any);
        });
    }
    function snapButton() {
        var b = CS.$("#btnSnap");
        b.classList.toggle("active", !!CS.P.snap);
        b.setAttribute("data-tip", CS.P.snap ? "Snapping is on" : "Snapping is off");
    }
    function updateHistoryButtons() {
        CS.$("#btnUndo").disabled = !CS.P.history.length;
        CS.$("#btnRedo").disabled = !CS.P.future.length;
    }
    function updateTime(t) {
        var d = CS.P.duration();
        CS.$("#timeLabel").innerHTML = CS.esc(CS.fmtTime(t)) + ' <span class="total">/ ' + CS.esc(CS.fmtTime(d)) + "</span>";
    }
    function updateTitle() {
        var n = CS.P.project.name || "My video";
        CS.$("#projectNameText").textContent = n;
        document.title = n + " - Cine Studio";
        if (typeof ao_module_setWindowTitle === "function" && CS.inArozOS()) { try { ao_module_setWindowTitle(n + " - Cine Studio"); } catch (e) { /* not in a float window */ } }
    }

    /* ---------- smart tools ---------- */
    function smartMenu() {
        var sel = CS.P.selected()[0];
        var media = sel && (sel.type === "video" || sel.type === "audio") ? sel : null;
        var gaps = CS.P.gaps().length;
        CS.menu.at(CS.$("#btnMagic"), [
            { header: "Smart tools" },
            { label: "Delete all visual gaps", sub: gaps ? gaps + (gaps === 1 ? " gap" : " gaps") + " found" : "No gaps in your video", icon: "wand-gap", disabled: !gaps, action: function () { var n = CS.P.deleteAllGaps(); CS.toast(n + (n === 1 ? " gap" : " gaps") + " deleted"); } },
            { label: "Auto captions", sub: "Make captions from the speech", icon: "captions", action: function () { CS.props.open("captions"); CS.captions.autoCaption(); } },
            { label: "Remove silences", sub: media ? "Cut quiet parts of the selected clip" : "Select a video or audio clip first", icon: "silence", disabled: !media, action: function () { CS.props.removeSilences(media); } },
            { label: "Noise suppression", sub: media ? (media.denoise ? "On for the selected clip" : "Clean up the selected clip") : "Select a video or audio clip first", icon: "sparkle", disabled: !media, checked: !!(media && media.denoise), action: function () {
                var v = !media.denoise;
                CS.props.setItem(media, function (x) { x.denoise = v; }, v ? "Noise suppression on" : "Noise suppression off");
                var m = CS.P.media(media.mediaId);
                if (v && m) { CS.assets.denoised(m).then(function () { CS.toast("Noise suppression applied"); CS.play.refresh(); }, function (e) { CS.toast(e.message, { kind: "error" }); }); }
            } },
            { label: "Text to speech", sub: "Turn text into a voice over", icon: "tts", action: function () { CS.props.showTTS(null); } },
            "-",
            { label: "Zoom timeline to fit", icon: "zoom-fit", keys: CS.modKey + " + 0", action: function () { CS.tl.zoomFit(); } }
        ]);
    }

    /* ---------- aspect ratio and background ---------- */
    APP.sizeMenu = function () {
        var cur = CS.P.project.aspect;
        CS.menu.at(CS.$("#btnSize"), CS.ASPECTS.map(function (a) {
            return { label: a.id + (a.name ? "  " + a.name : ""), sub: a.sub || null, checked: a.id === cur, action: function () {
                if (a.id === cur) { return; }
                CS.P.setAspect(a.id);
                settings.aspect = a.id;
                saveSettings();
                CS.toast("Aspect ratio changed to " + a.id, { time: 1500 });
            } };
        }), { className: "size-menu" });
    };
    APP.backgroundColour = function (anchor) {
        CS.colorPop(anchor || CS.$("#btnBackground"), {
            color: CS.P.project.background || "#000000",
            onChange: function (s) { CS.P.change("Background colour", function () { CS.P.project.background = s.color || "#000000"; }); }
        });
    };

    /* ---------- saving ---------- */
    function setCloud(state, msg) {
        var c = CS.$("#cloudStatus");
        var map = { idle: ["cloud-off", "Not saved yet"], saving: ["cloud-sync", "Saving"], saved: ["cloud-check", "Saved"], error: ["cloud-off", "Could not save"], local: ["cloud-check", "Saved in this browser"] };
        var v = map[state] || map.idle;
        c.innerHTML = CS.icon(v[0]);
        c.classList.toggle("saving", state === "saving");
        c.setAttribute("data-tip", msg || v[1]);
        c.setAttribute("aria-label", msg || v[1]);
    }
    function thumbData() {
        try {
            var c = CS.stage.snapshot(240);
            return c.toDataURL("image/jpeg", 0.7);
        } catch (e) { return null; }
    }
    function autosave() {
        if (!CS.P.dirty) { return; }
        if (!CS.P.project.items.length && !CS.P.project.media.length && !APP.path) { return; }
        if (settings.autosave === false) { setCloud("idle", "Unsaved changes (autosave is off)"); return; }
        saveNow(true);
    }
    function saveNow(quiet, silentFirst) {
        if (saving) { saveAgain = true; return Promise.resolve(); }
        var pr = CS.P.project;
        pr.thumb = thumbData();
        var content = CS.P.serialize();
        if (!CS.inArozOS()) {
            try { localStorage.setItem("cinestudio.autosave", content); CS.P.dirty = false; setCloud("local"); }
            catch (e) { setCloud("error", "Browser storage is full"); }
            if (!quiet) { CS.toast("Saved in this browser"); }
            return Promise.resolve();
        }
        var path = APP.path || projectPath(pr.name);
        var args = { path: path, content: content };
        //A new file never replaces another project of the same name
        if (!APP.path) { args.unique = "1"; }
        if (backupOnSave) { args.backup = "1"; }
        saving = true;
        CS.P.dirty = false;
        setCloud("saving");
        return CS.agi("save", args).then(function (r) {
            saving = false;
            backupOnSave = false;
            var first = !APP.path && !silentFirst;
            if (r && r.path && r.path !== path) {
                //Saved as "<name> (2)": the project takes the file's name
                path = r.path;
                pr.name = CS.baseName(path).replace(/\.cine$/i, "");
                updateTitle();
                saveAgain = true;
            }
            APP.path = path;
            settings.lastPath = path;
            saveSettings();
            lastSaved = Date.now();
            setCloud("saved", "Saved to " + path.replace(/^user:\//, ""));
            if (!quiet || first) { CS.toast(first ? "Project saved to Cine Studio/Projects" : "Saved", { time: 1600 }); }
            if (saveAgain) { saveAgain = false; saveNow(true); }
        }, function (e) {
            saving = false;
            CS.P.dirty = true;
            setCloud("error", "Could not save: " + e.message);
            if (!quiet) { CS.toast("Could not save: " + e.message, { kind: "error" }); }
        });
    }
    APP.saveNow = function () { return saveNow(false); };

    /* ---------- loading ---------- */
    function loadProject(proj, path) {
        CS.play.pause();
        backupOnSave = false;
        CS.P.load(proj);
        APP.path = path;
        if (path) { settings.lastPath = path; saveSettings(); }
        CS.assets.restoreAll(CS.P.project);
        CS.P.project.items.forEach(function (it) { if (it.type === "generated" && CS.P.hasAudio(it)) { CS.assets.genBuffer(it.gen); } });
        updateTitle();
        updateTime(0);
        setCloud(path ? "saved" : "idle", path ? "Saved to " + path.replace(/^user:\//, "") : null);
        CS.panels.open(CS.P.project.media.length ? "media" : CS.panels.current || "media");
        CS.bus.emit("media:changed");
    }
    APP.openPath = function (path, silent) {
        var t = silent ? null : CS.toast("Opening project", { spinner: true, sticky: true });
        return CS.agi("load", { path: path }).then(function (r) {
            var proj = JSON.parse(r.content);
            if (CS.legacy.isOld(proj)) { return CS.legacy.convert(proj); }
            return proj;
        }).then(function (proj) {
            if (t) { t.close(); }
            if (!proj || !Array.isArray(proj.items)) { throw new Error("This is not a Cine Studio project"); }
            var conv = proj.converted;
            delete proj.converted;
            if (/\.reel$/i.test(path)) {
                //Saved again as a .cine project in Cine Studio/Projects; the .reel file stays as it is
                loadProject(proj, null);
                saveNow(true);
                return;
            }
            loadProject(proj, path);
            if (conv) {
                backupOnSave = true;
                CS.toast("Converted from the first Cine Studio. The original file is kept as " + CS.baseName(path) + ".bak when you save." +
                    (conv.lost.length ? " Not carried over: " + conv.lost.join(", ") + "." : ""), { time: 9000 });
            }
        }).catch(function (e) {
            if (t) { t.close(); }
            if (silent) { settings.lastPath = null; saveSettings(); return; }
            CS.toast("Could not open the project: " + e.message, { kind: "error" });
        });
    };
    function newProject(name, aspect) {
        var go = function () {
            loadProject(CS.P.blank(name || "My video", aspect || settings.aspect || "16:9"), null);
            APP.path = null;
            settings.lastPath = null;
            saveSettings();
            setCloud("idle");
            CS.toast("New project", { time: 1200 });
        };
        if (CS.P.dirty && CS.P.project.items.length) { saveNow(true).then(go); } else { go(); }
    }
    APP.newProject = newProject;
    APP.newProjectFromTemplate = function (t) {
        var go = function () {
            loadProject(CS.P.blank(t.name, t.aspect), null);
            APP.path = null;
            setTimeout(function () { CS.panels.applyTemplate(t.id, 0); }, 50);
        };
        if (CS.P.dirty && CS.P.project.items.length) { saveNow(true).then(go); } else { go(); }
    };

    /* ---------- project name ---------- */
    APP.renameProject = function () {
        var holder = CS.$("#projectName");
        if (holder.querySelector("input")) { return; }
        var span = CS.$("#projectNameText");
        var input = CS.el("input", { value: CS.P.project.name, "aria-label": "Project name", maxlength: 80 });
        span.classList.add("hidden");
        holder.insertBefore(input, span);
        input.focus();
        input.select();
        var done = false;
        function finish(ok) {
            if (done) { return; }
            done = true;
            var v = safeName(input.value);
            input.remove();
            span.classList.remove("hidden");
            if (ok && v && v !== CS.P.project.name) { APP.setName(v); }
        }
        input.addEventListener("keydown", function (e) {
            e.stopPropagation();
            if (e.key === "Enter") { finish(true); }
            if (e.key === "Escape") { finish(false); }
        });
        input.addEventListener("blur", function () { finish(true); });
        input.addEventListener("click", function (e) { e.stopPropagation(); });
    };
    APP.setName = function (name) {
        var oldPath = APP.path;
        CS.P.change("Rename project", function () { CS.P.project.name = name; });
        updateTitle();
        if (!CS.inArozOS() || !oldPath) { return; }
        //The file is named after the project: save under the new name, then remove the old file
        if (projectPath(name) === oldPath) { saveNow(true); return; }
        APP.path = null;
        saveNow(true, true).then(function () {
            if (APP.path && APP.path !== oldPath) { CS.agi("delete", { path: oldPath }).catch(function () { /* keep the old copy */ }); }
        });
    };
    function projectMenu() {
        CS.menu.at(CS.$("#projectName"), [
            { label: "Rename", icon: "pencil", keys: CS.altKey + " + N", action: APP.renameProject },
            { label: "Save now", icon: "cloud-check", keys: CS.modKey + " + S", action: APP.saveNow },
            { label: "Save a copy", icon: "duplicate", disabled: !CS.inArozOS(), action: function () {
                CS.prompt("Save a copy as", CS.P.project.name + " copy", "Save", function (v) {
                    var name = safeName(v), copy = JSON.parse(CS.P.serialize());
                    copy.name = name;
                    copy.created = Date.now();
                    CS.agi("save", { path: projectPath(name), content: JSON.stringify(copy) }).then(function () { CS.toast("Copy saved as " + name); }, function (e) { CS.toast(e.message, { kind: "error" }); });
                });
            } },
            "-",
            { label: "New project", icon: "plus", action: function () { newProject(); } },
            { label: "Your projects", icon: "apps", action: APP.projects },
            { label: "Open from your drive", icon: "folder-open", disabled: !CS.inArozOS(), action: openFromDrive },
            "-",
            { label: "Frame rate: " + (CS.P.project.fps || 30) + " fps", icon: "speed", action: APP.settings }
        ]);
    }
    function openMenu(anchor) {
        CS.menu.at(anchor, [
            { label: "Open a project from your drive", icon: "folder-open", disabled: !CS.inArozOS(), action: openFromDrive },
            { label: "Copy a link to this project file", icon: "link", disabled: !CS.inArozOS(), action: APP.shareProject },
            { label: "Show in File Manager", icon: "folder-open", disabled: !CS.inArozOS() || !APP.path, action: function () { ao_module_openPath(CS.dirOf(APP.path), CS.baseName(APP.path)); } }
        ], { alignRight: true });
    }
    function openFromDrive() {
        if (typeof ao_module_openFileSelector !== "function") { return; }
        ao_module_openFileSelector(function (files) {
            if (files && files[0]) { saveNow(true).then(function () { APP.openPath(files[0].filepath); }); }
        }, CS.APP_ROOT + "/Projects", "file", false, { filter: ["cine", "reel"] });
    }
    APP.shareProject = function () {
        saveNow(true).then(function () {
            if (!APP.path) { CS.toast("Add something to your project first"); return; }
            return CS.agi("share", { path: APP.path }).then(function (r) {
                var link = window.location.origin + "/share/" + r.uuid;
                var inp = CS.el("input", { class: "text-input", value: link, readonly: true });
                CS.modal({ title: "Project link", body: inp, width: 460, buttons: [{ label: "Close" }, { label: "Copy link", kind: "primary", icon: "copy", action: function () {
                    inp.select();
                    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(link); } else { document.execCommand("copy"); }
                    CS.toast("Link copied", { time: 1400 });
                } }] });
                setTimeout(function () { inp.select(); }, 50);
            });
        }).catch(function (e) { CS.toast("Could not share: " + e.message, { kind: "error" }); });
    };

    /* ---------- project list ---------- */
    APP.projects = function () {
        var b = CS.el("div");
        var list = CS.el("div", { class: "proj-list" });
        b.appendChild(list);
        var m = CS.modal({ title: "Your projects", body: b, className: "wide" });
        var nc = CS.el("div", { class: "proj-card", role: "button", tabindex: "0", html: '<div class="thumb new">' + CS.icon("plus", "xl") + '</div><div class="t">Create a new video</div><div class="s">Start from scratch</div>' });
        nc.addEventListener("click", function () { m.close(); chooseAspect(); });
        list.appendChild(nc);
        if (!CS.inArozOS()) {
            b.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>Open Cine Studio from your ArozOS desktop to keep projects on your drive.</span>" }));
            return;
        }
        var loading = CS.el("div", { class: "proj-card", html: '<div class="thumb" style="background:var(--bg3)"><span class="spinner"></span></div><div class="t">Loading</div>' });
        list.appendChild(loading);
        CS.agi("list").then(function (r) {
            loading.remove();
            if (!r.projects.length) { list.appendChild(CS.el("div", { class: "empty-note", text: "No saved projects yet." })); }
            r.projects.forEach(function (p) {
                var card = CS.el("div", { class: "proj-card", role: "button", tabindex: "0" });
                var th = CS.el("div", { class: "thumb" });
                card.appendChild(th);
                card.appendChild(CS.el("div", { class: "t", text: p.name, title: p.name }));
                card.appendChild(CS.el("div", { class: "s", text: fmtDate(p.mtime) + (p.path === APP.path ? "  ·  Open now" : "") }));
                var del = CS.el("button", { class: "square-btn del", html: CS.icon("trash"), "aria-label": "Delete " + p.name, style: { background: "rgba(0,0,0,0.6)", color: "#fff" } });
                del.addEventListener("click", function (e) {
                    e.stopPropagation();
                    CS.confirm("Delete project?", "“" + p.name + "” is deleted from your drive. Its media files stay in Cine Studio/Media.", "Delete", function () {
                        CS.agi("delete", { path: p.path }).then(function () {
                            card.remove();
                            if (p.path === APP.path) { APP.path = null; settings.lastPath = null; saveSettings(); setCloud("idle"); }
                            CS.toast("Project deleted");
                        }, function (er) { CS.toast(er.message, { kind: "error" }); });
                    }, "danger");
                });
                th.appendChild(del);
                card.addEventListener("click", function () {
                    m.close();
                    if (p.path === APP.path) { return; }
                    saveNow(true).then(function () { APP.openPath(p.path); });
                });
                list.appendChild(card);
                //Thumbnails are stored inside the project files: read them lazily
                CS.agi("load", { path: p.path }).then(function (lr) {
                    try {
                        var pj = JSON.parse(lr.content);
                        if (pj.thumb) { th.style.background = "#000 url(" + JSON.stringify(pj.thumb) + ") center / contain no-repeat"; }
                        var dur = CS.legacy.isOld(pj) ? pj.clips.reduce(function (d, c) { return Math.max(d, (c.start || 0) + ((c.out || 0) - (c.in || 0)) / ((c.props && c.props.speed) || 1)); }, 0) :
                            pj.items.reduce(function (d, it) { return Math.max(d, it.start + it.duration); }, 0);
                        if (dur) { th.appendChild(CS.el("span", { class: "badge", text: CS.fmtClock(dur), style: { position: "absolute", left: "6px", bottom: "6px", background: "rgba(0,0,0,0.7)", padding: "1px 6px", borderRadius: "4px", fontSize: "11px" } })); }
                    } catch (e) { /* unreadable project */ }
                }, function () { /* unreadable project */ });
            });
        }, function (e) { loading.remove(); list.appendChild(CS.el("div", { class: "empty-note", text: "Could not list projects: " + e.message })); });
    };
    function fmtDate(sec) {
        if (!sec) { return ""; }
        var d = new Date(sec * 1000), now = new Date();
        if (d.toDateString() === now.toDateString()) { return "Today " + d.toTimeString().slice(0, 5); }
        return d.toLocaleDateString();
    }
    function chooseAspect() {
        var b = CS.el("div", { class: "export-opts" });
        var pick = settings.aspect || "16:9";
        CS.ASPECTS.forEach(function (a) {
            var o = CS.el("div", { class: "export-opt" + (a.id === pick ? " on" : ""), role: "radio", tabindex: "0", html: '<span class="radio"></span><span class="q">' + a.id + '</span><span class="d">' + CS.esc(a.name + (a.sub ? " · " + a.sub : "")) + "</span>" });
            o.addEventListener("click", function () { pick = a.id; CS.$$(".export-opt", b).forEach(function (x) { x.classList.toggle("on", x === o); }); });
            o.addEventListener("dblclick", function () { pick = a.id; md.close(); newProject("My video", pick); });
            b.appendChild(o);
        });
        var md = CS.modal({ title: "Create a new video", body: b, width: 460, buttons: [{ label: "Cancel" }, { label: "Create video", kind: "primary", action: function () { newProject("My video", pick); } }] });
    }

    /* ---------- settings and help ---------- */
    APP.settings = function () {
        var b = CS.el("div");
        function row(label, sub, control) {
            var r = CS.el("div", { class: "switch-row" });
            r.appendChild(CS.el("div", { html: '<div class="lbl">' + CS.esc(label) + "</div>" + (sub ? '<div class="sub">' + CS.esc(sub) + "</div>" : "") }));
            r.appendChild(control);
            b.appendChild(r);
        }
        function sw(on, fn) {
            var s = CS.el("button", { class: "switch" + (on ? " on" : ""), role: "switch" });
            s.addEventListener("click", function () { var v = !s.classList.contains("on"); s.classList.toggle("on", v); fn(v); });
            return s;
        }
        var fps = CS.el("select", { class: "native", style: { width: "120px" }, "aria-label": "Frame rate" });
        [24, 25, 30, 50, 60].forEach(function (f) { fps.appendChild(CS.el("option", { value: f, text: f + " fps", selected: f === (CS.P.project.fps || 30) })); });
        fps.addEventListener("change", function () { CS.P.change("Frame rate", function () { CS.P.project.fps = +fps.value; }); });
        row("Frame rate", "Frames per second of this project and its exports", fps);
        row("Autosave", "Save the project to your drive after every change", sw(settings.autosave !== false, function (v) { settings.autosave = v; saveSettings(); if (v) { autosave(); } }));
        row("Snapping", "Snap items to each other and to the playhead on the timeline", sw(!!CS.P.snap, function (v) { CS.P.snap = v; settings.snap = v; saveSettings(); snapButton(); }));
        row("Reopen last project", "Open the project you worked on last when Cine Studio starts", sw(settings.reopen !== false, function (v) { settings.reopen = v; if (!v) { settings.lastPath = null; } saveSettings(); }));
        var vol = CS.el("input", { type: "range", class: "range", min: 0, max: 1, step: 0.01, value: settings.volume === undefined ? 1 : settings.volume, style: { width: "140px", flex: "none" }, "aria-label": "Preview volume" });
        vol.style.setProperty("--p", (vol.value * 100) + "%");
        vol.addEventListener("input", function () { settings.volume = +vol.value; vol.style.setProperty("--p", (vol.value * 100) + "%"); CS.play.setMasterVolume(+vol.value); saveSettings(); });
        row("Preview volume", "Volume of playback in the editor (exports are not affected)", vol);
        b.appendChild(CS.el("div", { class: "divider" }));
        var gl = CS.stage.comp && CS.stage.comp.isGL;
        b.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>Renderer: " + (gl ? "WebGL 2 (GPU)" : "Canvas 2D") + "<br>Media engine: " + (APP.wasmVersion ? "WebAssembly " + CS.esc(APP.wasmVersion) : (CS.wasm.available() ? "WebAssembly (loading)" : "not available")) +
            "<br>Video encoder: " + (typeof VideoEncoder !== "undefined" ? "WebCodecs (H.264 MP4)" : "MediaRecorder (real time WebM)") + "</span>" }));
        CS.modal({ title: "Settings", body: b, width: 520 });
    };
    APP.help = function () {
        var b = CS.el("div");
        b.innerHTML = '<p class="modal-text">Cine Studio is a video editor that runs in your browser. Your media stays on your ArozOS drive; editing, effects and exports run on this device.</p>' +
            '<div class="kb-group">Getting started</div>' +
            '<ol class="modal-text" style="padding-left:18px;margin:6px 0">' +
            "<li>Import media in <b>My media</b>, or record your screen, camera or voice in <b>Record &amp; create</b>.</li>" +
            "<li>Drag media to the timeline. Add text, shapes, stickers, music and transitions from the sidebar.</li>" +
            "<li>Select an item to edit it on the stage and in the property panel on the right (fade, filters, effects, colours, speed, audio).</li>" +
            "<li>Press <b>Export</b> to save an MP4 or GIF to Cine Studio/Exports and share a link.</li></ol>" +
            '<div class="kb-group">Tips</div>' +
            '<ul class="modal-text" style="padding-left:18px;margin:6px 0">' +
            "<li>Press <span class=\"kbd\">S</span> to split at the playhead and <span class=\"kbd\">DEL</span> to delete.</li>" +
            "<li>Hold <span class=\"kbd\">X</span> and use the arrow keys to move an item; hold <span class=\"kbd\">Z</span> or <span class=\"kbd\">C</span> to trim it.</li>" +
            "<li>Right click items on the stage or timeline for more options.</li>" +
            "<li>The magic wand on the timeline holds smart tools: delete gaps, auto captions, silence removal and noise suppression.</li></ul>";
        CS.modal({ title: "Help", body: b, width: 560, buttons: [{ label: "Keyboard shortcuts", icon: "keyboard", action: function () { setTimeout(CS.keys.showDialog, 10); } }, { label: "Close", kind: "primary" }] });
    };

    if (settings.volume !== undefined) { setTimeout(function () { CS.play.setMasterVolume(settings.volume); }, 0); }
    if (settings.reopen === false) { settings.lastPath = null; }
    if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", APP.boot); } else { APP.boot(); }
})();

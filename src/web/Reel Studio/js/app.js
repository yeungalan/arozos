/*
    Reel Studio - application shell

    Boots the editor, wires the header, toolbar and playback bar, keeps
    the project saved (user:/Reel Studio/Projects/<name>.reel, or the
    browser's storage outside ArozOS) and holds the project list, the
    aspect ratio menu, settings and help.
*/
(function () {
    var APP = RS.app = { path: null, user: null };
    var saving = false, saveAgain = false, lastSaved = 0;
    var settings = {};
    try { settings = JSON.parse(localStorage.getItem("reelstudio.settings") || "{}"); } catch (e) { settings = {}; }
    function saveSettings() { try { localStorage.setItem("reelstudio.settings", JSON.stringify(settings)); } catch (e) { /* private mode */ } }

    function safeName(n) { return String(n || "My video").replace(/[\\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "My video"; }
    function projectPath(name) { return RS.APP_ROOT + "/Projects/" + safeName(name) + ".reel"; }

    /* ---------- boot ---------- */
    APP.boot = function () {
        RS.renderIcons(document);
        RS.keys.localizeTips(document);
        RS.P.snap = settings.snap !== false;
        RS.P.load(RS.P.blank("My video", settings.aspect || "16:9"));
        RS.stage.init();
        RS.tl.init();
        RS.panels.init();
        RS.props.init();
        wire();
        updateTitle();
        updateHistoryButtons();
        updateTime(0);
        setCloud("idle");
        RS.bus.on("project:changed", RS.debounce(autosave, 1500));
        RS.bus.on("project:changed", RS.debounce(function () { updateTime(RS.play.time); }, 60));
        RS.bus.on("history", updateHistoryButtons);
        RS.bus.on("time", updateTime);
        RS.bus.on("play:state", function (on) {
            var b = RS.$("#btnPlay");
            b.innerHTML = RS.icon(on ? "pause" : "play");
            b.setAttribute("data-tip", on ? "Pause" : "Play");
            b.setAttribute("aria-label", on ? "Pause" : "Play");
        });
        RS.$("#btnPlay").innerHTML = RS.icon("play");
        window.addEventListener("beforeunload", function (e) {
            if (RS.P.dirty && RS.P.project.items.length) { saveNow(true); e.preventDefault(); e.returnValue = ""; }
        });
        //Warm up the WebAssembly worker
        RS.wasm.call("version").then(function (v) { APP.wasmVersion = v; }, function () { APP.wasmVersion = null; });
        if (RS.inArozOS()) {
            RS.agi("init").then(function (r) {
                APP.user = r.username;
                showAvatar(r.username, r.usericon);
            }).catch(function () { showAvatar("", ""); });
            var input = typeof ao_module_loadInputFiles === "function" ? ao_module_loadInputFiles() : null;
            var reel = input && input.filter(function (f) { return /\.reel$/i.test(f.filepath || f.filename || ""); })[0];
            if (reel) { APP.openPath(reel.filepath); }
            else if (input && input.length) {
                RS.assets.importVpaths(input);
                RS.panels.open("media");
            } else if (settings.lastPath) {
                APP.openPath(settings.lastPath, true);
            }
        } else {
            showAvatar("", "");
            var local = null;
            try { local = JSON.parse(localStorage.getItem("reelstudio.autosave") || "null"); } catch (e) { local = null; }
            if (local && local.items && local.items.length) { loadProject(local, null); }
        }
    };

    function showAvatar(name, icon) {
        var a = RS.$("#avatar");
        a.innerHTML = "";
        if (icon) { a.appendChild(RS.el("img", { src: icon, alt: "" })); }
        else { a.textContent = name ? name.slice(0, 1).toUpperCase() : ""; if (!name) { a.innerHTML = RS.icon("nav-media"); } }
        a.setAttribute("data-tip", name ? "Signed in as " + name : "Account");
    }

    /* ---------- wiring ---------- */
    function on(id, ev, fn) { var el = RS.$(id); if (el) { el.addEventListener(ev, fn); } }
    function wire() {
        on("#btnApps", "click", APP.projects);
        on("#projectName", "click", function (e) {
            if (e.target.closest("[data-icon='caret-down']")) { projectMenu(); return; }
            APP.renameProject();
        });
        on("#projectName", "contextmenu", function (e) { e.preventDefault(); projectMenu(); });
        on("#cloudStatus", "click", function () { saveNow(); });
        on("#btnShortcuts", "click", RS.keys.showDialog);
        on("#btnOpenProject", "click", function () { openMenu(RS.$("#btnOpenProject")); });
        on("#btnSettings", "click", APP.settings);
        on("#btnHelp", "click", APP.help);
        on("#avatar", "click", function () {
            RS.menu.at(RS.$("#avatar"), [
                { header: APP.user ? "Signed in as " + APP.user : "Reel Studio" },
                { label: "Your projects", icon: "apps", action: APP.projects },
                { label: "Settings", icon: "gear", action: APP.settings },
                { label: "Keyboard shortcuts", icon: "keyboard", keys: RS.modKey + " + /", action: RS.keys.showDialog }
            ], { alignRight: true });
        });
        on("#btnUndo", "click", function () { RS.P.undo(); });
        on("#btnRedo", "click", function () { RS.P.redo(); });
        on("#btnSize", "click", function () { APP.sizeMenu(); });
        on("#btnBackground", "click", function () { APP.backgroundColour(RS.$("#btnBackground")); });
        on("#btnFitStage", "click", function () {
            var it = RS.P.selected().filter(function (x) { return x.type === "video" || x.type === "image"; })[0];
            if (!it) { RS.toast("Select a video or image to fit it to the frame"); return; }
            RS.stage.toggleFit(it);
        });
        on("#btnShare", "click", function () { RS.exporter.shareMenu(RS.$("#btnShare")); });
        on("#btnExport", "click", function () { RS.exporter.open(RS.$("#btnExport")); });
        on("#btnMagic", "click", smartMenu);
        on("#btnSplit", "click", function () { RS.P.split(RS.play.time); });
        on("#btnDeleteSel", "click", function () { if (RS.P.sel.length) { RS.P.deleteSelected(); } else { RS.toast("Select an item to delete it"); } });
        on("#btnToStart", "click", function () { RS.play.seek(0); });
        on("#btnBack5", "click", function () { RS.play.step(-5); });
        on("#btnFwd5", "click", function () { RS.play.step(5); });
        on("#btnPlay", "click", function () { RS.play.toggle(); });
        on("#btnSnap", "click", function () {
            RS.P.snap = !RS.P.snap;
            settings.snap = RS.P.snap;
            saveSettings();
            snapButton();
            RS.toast(RS.P.snap ? "Snapping on" : "Snapping off", { time: 1200 });
        });
        snapButton();
        on("#btnTimelineToggle", "click", function () { RS.tl.toggle(); });
        on("#fileInput", "change", function () {
            var inp = RS.$("#fileInput");
            if (inp.files && inp.files.length) { RS.assets.importFiles(inp.files); RS.panels.open("media"); }
            inp.value = "";
        });
        //Files dropped on the stage go to the end of the timeline
        var sw = RS.$("#stageWrap");
        sw.addEventListener("dragover", function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") >= 0) { e.preventDefault(); } });
        sw.addEventListener("drop", function (e) {
            if (!e.dataTransfer || !e.dataTransfer.files.length) { return; }
            e.preventDefault();
            RS.assets.importFiles(e.dataTransfer.files, { onReady: function (m) { if (!m.error) { RS.P.appendMedia(m); RS.bus.emit("selection"); } } });
            RS.panels.open("media");
        });
        //Paste images or media files from the system clipboard
        document.addEventListener("paste", function (e) {
            if (RS.modal.stack.length || /^(INPUT|TEXTAREA)$/.test((e.target || {}).tagName || "")) { return; }
            var files = Array.prototype.slice.call((e.clipboardData && e.clipboardData.files) || []);
            if (files.length) { e.preventDefault(); RS.assets.importFiles(files); RS.panels.open("media"); }
        });
        RS.bus.on("selection", function () {
            var any = RS.P.sel.length > 0;
            RS.$("#btnDeleteSel").classList.toggle("dim", !any);
        });
    }
    function snapButton() {
        var b = RS.$("#btnSnap");
        b.classList.toggle("active", !!RS.P.snap);
        b.setAttribute("data-tip", RS.P.snap ? "Snapping is on" : "Snapping is off");
    }
    function updateHistoryButtons() {
        RS.$("#btnUndo").disabled = !RS.P.history.length;
        RS.$("#btnRedo").disabled = !RS.P.future.length;
    }
    function updateTime(t) {
        var d = RS.P.duration();
        RS.$("#timeLabel").innerHTML = RS.esc(RS.fmtTime(t)) + ' <span class="total">/ ' + RS.esc(RS.fmtTime(d)) + "</span>";
    }
    function updateTitle() {
        var n = RS.P.project.name || "My video";
        RS.$("#projectNameText").textContent = n;
        document.title = n + " - Reel Studio";
        if (typeof ao_module_setWindowTitle === "function" && RS.inArozOS()) { try { ao_module_setWindowTitle(n + " - Reel Studio"); } catch (e) { /* not in a float window */ } }
    }

    /* ---------- smart tools ---------- */
    function smartMenu() {
        var sel = RS.P.selected()[0];
        var media = sel && (sel.type === "video" || sel.type === "audio") ? sel : null;
        var gaps = RS.P.gaps().length;
        RS.menu.at(RS.$("#btnMagic"), [
            { header: "Smart tools" },
            { label: "Delete all visual gaps", sub: gaps ? gaps + (gaps === 1 ? " gap" : " gaps") + " found" : "No gaps in your video", icon: "wand-gap", disabled: !gaps, action: function () { var n = RS.P.deleteAllGaps(); RS.toast(n + (n === 1 ? " gap" : " gaps") + " deleted"); } },
            { label: "Auto captions", sub: "Make captions from the speech", icon: "captions", action: function () { RS.props.open("captions"); RS.captions.autoCaption(); } },
            { label: "Remove silences", sub: media ? "Cut quiet parts of the selected clip" : "Select a video or audio clip first", icon: "silence", disabled: !media, action: function () { RS.props.removeSilences(media); } },
            { label: "Noise suppression", sub: media ? (media.denoise ? "On for the selected clip" : "Clean up the selected clip") : "Select a video or audio clip first", icon: "sparkle", disabled: !media, checked: !!(media && media.denoise), action: function () {
                var v = !media.denoise;
                RS.props.setItem(media, function (x) { x.denoise = v; }, v ? "Noise suppression on" : "Noise suppression off");
                var m = RS.P.media(media.mediaId);
                if (v && m) { RS.assets.denoised(m).then(function () { RS.toast("Noise suppression applied"); RS.play.refresh(); }, function (e) { RS.toast(e.message, { kind: "error" }); }); }
            } },
            { label: "Text to speech", sub: "Turn text into a voice over", icon: "tts", action: function () { RS.props.showTTS(null); } },
            "-",
            { label: "Zoom timeline to fit", icon: "zoom-fit", keys: RS.modKey + " + 0", action: function () { RS.tl.zoomFit(); } }
        ]);
    }

    /* ---------- aspect ratio and background ---------- */
    APP.sizeMenu = function () {
        var cur = RS.P.project.aspect;
        RS.menu.at(RS.$("#btnSize"), RS.ASPECTS.map(function (a) {
            return { label: a.id + (a.name ? "  " + a.name : ""), sub: a.sub || null, checked: a.id === cur, action: function () {
                if (a.id === cur) { return; }
                RS.P.setAspect(a.id);
                settings.aspect = a.id;
                saveSettings();
                RS.toast("Aspect ratio changed to " + a.id, { time: 1500 });
            } };
        }), { className: "size-menu" });
    };
    APP.backgroundColour = function (anchor) {
        RS.colorPop(anchor || RS.$("#btnBackground"), {
            color: RS.P.project.background || "#000000",
            onChange: function (s) { RS.P.change("Background colour", function () { RS.P.project.background = s.color || "#000000"; }); }
        });
    };

    /* ---------- saving ---------- */
    function setCloud(state, msg) {
        var c = RS.$("#cloudStatus");
        var map = { idle: ["cloud-off", "Not saved yet"], saving: ["cloud-sync", "Saving"], saved: ["cloud-check", "Saved"], error: ["cloud-off", "Could not save"], local: ["cloud-check", "Saved in this browser"] };
        var v = map[state] || map.idle;
        c.innerHTML = RS.icon(v[0]);
        c.classList.toggle("saving", state === "saving");
        c.setAttribute("data-tip", msg || v[1]);
        c.setAttribute("aria-label", msg || v[1]);
    }
    function thumbData() {
        try {
            var c = RS.stage.snapshot(240);
            return c.toDataURL("image/jpeg", 0.7);
        } catch (e) { return null; }
    }
    function autosave() {
        if (!RS.P.dirty) { return; }
        if (!RS.P.project.items.length && !RS.P.project.media.length && !APP.path) { return; }
        if (settings.autosave === false) { setCloud("idle", "Unsaved changes (autosave is off)"); return; }
        saveNow(true);
    }
    function saveNow(quiet) {
        if (saving) { saveAgain = true; return Promise.resolve(); }
        var pr = RS.P.project;
        pr.thumb = thumbData();
        var content = RS.P.serialize();
        if (!RS.inArozOS()) {
            try { localStorage.setItem("reelstudio.autosave", content); RS.P.dirty = false; setCloud("local"); }
            catch (e) { setCloud("error", "Browser storage is full"); }
            if (!quiet) { RS.toast("Saved in this browser"); }
            return Promise.resolve();
        }
        var path = APP.path || projectPath(pr.name);
        saving = true;
        RS.P.dirty = false;
        setCloud("saving");
        return RS.agi("save", { path: path, content: content }).then(function () {
            saving = false;
            var first = !APP.path;
            APP.path = path;
            settings.lastPath = path;
            saveSettings();
            lastSaved = Date.now();
            setCloud("saved", "Saved to " + path.replace(/^user:\//, ""));
            if (!quiet || first) { RS.toast(first ? "Project saved to Reel Studio/Projects" : "Saved", { time: 1600 }); }
            if (saveAgain) { saveAgain = false; saveNow(true); }
        }, function (e) {
            saving = false;
            RS.P.dirty = true;
            setCloud("error", "Could not save: " + e.message);
            if (!quiet) { RS.toast("Could not save: " + e.message, { kind: "error" }); }
        });
    }
    APP.saveNow = function () { return saveNow(false); };

    /* ---------- loading ---------- */
    function loadProject(proj, path) {
        RS.play.pause();
        RS.P.load(proj);
        APP.path = path;
        if (path) { settings.lastPath = path; saveSettings(); }
        RS.assets.restoreAll(RS.P.project);
        RS.P.project.items.forEach(function (it) { if (it.type === "generated" && RS.P.hasAudio(it)) { RS.assets.genBuffer(it.gen); } });
        updateTitle();
        updateTime(0);
        setCloud(path ? "saved" : "idle", path ? "Saved to " + path.replace(/^user:\//, "") : null);
        RS.panels.open(RS.P.project.media.length ? "media" : RS.panels.current || "media");
        RS.bus.emit("media:changed");
    }
    APP.openPath = function (path, silent) {
        var t = silent ? null : RS.toast("Opening project", { spinner: true, sticky: true });
        return RS.agi("load", { path: path }).then(function (r) {
            if (t) { t.close(); }
            var proj = JSON.parse(r.content);
            if (!proj || !Array.isArray(proj.items)) { throw new Error("This is not a Reel Studio project"); }
            loadProject(proj, path);
        }).catch(function (e) {
            if (t) { t.close(); }
            if (silent) { settings.lastPath = null; saveSettings(); return; }
            RS.toast("Could not open the project: " + e.message, { kind: "error" });
        });
    };
    function newProject(name, aspect) {
        var go = function () {
            loadProject(RS.P.blank(name || "My video", aspect || settings.aspect || "16:9"), null);
            APP.path = null;
            settings.lastPath = null;
            saveSettings();
            setCloud("idle");
            RS.toast("New project", { time: 1200 });
        };
        if (RS.P.dirty && RS.P.project.items.length) { saveNow(true).then(go); } else { go(); }
    }
    APP.newProject = newProject;
    APP.newProjectFromTemplate = function (t) {
        var go = function () {
            loadProject(RS.P.blank(t.name, t.aspect), null);
            APP.path = null;
            setTimeout(function () { RS.panels.applyTemplate(t.id, 0); }, 50);
        };
        if (RS.P.dirty && RS.P.project.items.length) { saveNow(true).then(go); } else { go(); }
    };

    /* ---------- project name ---------- */
    APP.renameProject = function () {
        var holder = RS.$("#projectName");
        if (holder.querySelector("input")) { return; }
        var span = RS.$("#projectNameText");
        var input = RS.el("input", { value: RS.P.project.name, "aria-label": "Project name", maxlength: 80 });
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
            if (ok && v && v !== RS.P.project.name) { APP.setName(v); }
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
        RS.P.change("Rename project", function () { RS.P.project.name = name; });
        updateTitle();
        if (!RS.inArozOS() || !oldPath) { return; }
        //The file is named after the project: save under the new name, then remove the old file
        APP.path = projectPath(name);
        if (APP.path === oldPath) { saveNow(true); return; }
        saveNow(true).then(function () {
            if (APP.path !== oldPath) { RS.agi("delete", { path: oldPath }).catch(function () { /* keep the old copy */ }); }
        });
    };
    function projectMenu() {
        RS.menu.at(RS.$("#projectName"), [
            { label: "Rename", icon: "pencil", keys: RS.altKey + " + N", action: APP.renameProject },
            { label: "Save now", icon: "cloud-check", keys: RS.modKey + " + S", action: APP.saveNow },
            { label: "Save a copy", icon: "duplicate", disabled: !RS.inArozOS(), action: function () {
                RS.prompt("Save a copy as", RS.P.project.name + " copy", "Save", function (v) {
                    var name = safeName(v), copy = JSON.parse(RS.P.serialize());
                    copy.name = name;
                    copy.created = Date.now();
                    RS.agi("save", { path: projectPath(name), content: JSON.stringify(copy) }).then(function () { RS.toast("Copy saved as " + name); }, function (e) { RS.toast(e.message, { kind: "error" }); });
                });
            } },
            "-",
            { label: "New project", icon: "plus", action: function () { newProject(); } },
            { label: "Your projects", icon: "apps", action: APP.projects },
            { label: "Open from your drive", icon: "folder-open", disabled: !RS.inArozOS(), action: openFromDrive },
            "-",
            { label: "Frame rate: " + (RS.P.project.fps || 30) + " fps", icon: "speed", action: APP.settings }
        ]);
    }
    function openMenu(anchor) {
        RS.menu.at(anchor, [
            { label: "Open a project from your drive", icon: "folder-open", disabled: !RS.inArozOS(), action: openFromDrive },
            { label: "Copy a link to this project file", icon: "link", disabled: !RS.inArozOS(), action: APP.shareProject },
            { label: "Show in File Manager", icon: "folder-open", disabled: !RS.inArozOS() || !APP.path, action: function () { ao_module_openPath(RS.dirOf(APP.path), RS.baseName(APP.path)); } }
        ], { alignRight: true });
    }
    function openFromDrive() {
        if (typeof ao_module_openFileSelector !== "function") { return; }
        ao_module_openFileSelector(function (files) {
            if (files && files[0]) { saveNow(true).then(function () { APP.openPath(files[0].filepath); }); }
        }, RS.APP_ROOT + "/Projects", "file", false, { filter: ["reel"] });
    }
    APP.shareProject = function () {
        saveNow(true).then(function () {
            if (!APP.path) { RS.toast("Add something to your project first"); return; }
            return RS.agi("share", { path: APP.path }).then(function (r) {
                var link = window.location.origin + "/share/" + r.uuid;
                var inp = RS.el("input", { class: "text-input", value: link, readonly: true });
                RS.modal({ title: "Project link", body: inp, width: 460, buttons: [{ label: "Close" }, { label: "Copy link", kind: "primary", icon: "copy", action: function () {
                    inp.select();
                    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(link); } else { document.execCommand("copy"); }
                    RS.toast("Link copied", { time: 1400 });
                } }] });
                setTimeout(function () { inp.select(); }, 50);
            });
        }).catch(function (e) { RS.toast("Could not share: " + e.message, { kind: "error" }); });
    };

    /* ---------- project list ---------- */
    APP.projects = function () {
        var b = RS.el("div");
        var list = RS.el("div", { class: "proj-list" });
        b.appendChild(list);
        var m = RS.modal({ title: "Your projects", body: b, className: "wide" });
        var nc = RS.el("div", { class: "proj-card", role: "button", tabindex: "0", html: '<div class="thumb new">' + RS.icon("plus", "xl") + '</div><div class="t">Create a new video</div><div class="s">Start from scratch</div>' });
        nc.addEventListener("click", function () { m.close(); chooseAspect(); });
        list.appendChild(nc);
        if (!RS.inArozOS()) {
            b.appendChild(RS.el("div", { class: "info-box", html: RS.icon("info") + "<span>Open Reel Studio from your ArozOS desktop to keep projects on your drive.</span>" }));
            return;
        }
        var loading = RS.el("div", { class: "proj-card", html: '<div class="thumb" style="background:var(--bg3)"><span class="spinner"></span></div><div class="t">Loading</div>' });
        list.appendChild(loading);
        RS.agi("list").then(function (r) {
            loading.remove();
            if (!r.projects.length) { list.appendChild(RS.el("div", { class: "empty-note", text: "No saved projects yet." })); }
            r.projects.forEach(function (p) {
                var card = RS.el("div", { class: "proj-card", role: "button", tabindex: "0" });
                var th = RS.el("div", { class: "thumb" });
                card.appendChild(th);
                card.appendChild(RS.el("div", { class: "t", text: p.name, title: p.name }));
                card.appendChild(RS.el("div", { class: "s", text: fmtDate(p.mtime) + (p.path === APP.path ? "  ·  Open now" : "") }));
                var del = RS.el("button", { class: "square-btn del", html: RS.icon("trash"), "aria-label": "Delete " + p.name, style: { background: "rgba(0,0,0,0.6)", color: "#fff" } });
                del.addEventListener("click", function (e) {
                    e.stopPropagation();
                    RS.confirm("Delete project?", "“" + p.name + "” is deleted from your drive. Its media files stay in Reel Studio/Media.", "Delete", function () {
                        RS.agi("delete", { path: p.path }).then(function () {
                            card.remove();
                            if (p.path === APP.path) { APP.path = null; settings.lastPath = null; saveSettings(); setCloud("idle"); }
                            RS.toast("Project deleted");
                        }, function (er) { RS.toast(er.message, { kind: "error" }); });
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
                RS.agi("load", { path: p.path }).then(function (lr) {
                    try {
                        var pj = JSON.parse(lr.content);
                        if (pj.thumb) { th.style.background = "#000 url(" + JSON.stringify(pj.thumb) + ") center / contain no-repeat"; }
                        var dur = pj.items.reduce(function (d, it) { return Math.max(d, it.start + it.duration); }, 0);
                        if (dur) { th.appendChild(RS.el("span", { class: "badge", text: RS.fmtClock(dur), style: { position: "absolute", left: "6px", bottom: "6px", background: "rgba(0,0,0,0.7)", padding: "1px 6px", borderRadius: "4px", fontSize: "11px" } })); }
                    } catch (e) { /* unreadable project */ }
                }, function () { /* unreadable project */ });
            });
        }, function (e) { loading.remove(); list.appendChild(RS.el("div", { class: "empty-note", text: "Could not list projects: " + e.message })); });
    };
    function fmtDate(sec) {
        if (!sec) { return ""; }
        var d = new Date(sec * 1000), now = new Date();
        if (d.toDateString() === now.toDateString()) { return "Today " + d.toTimeString().slice(0, 5); }
        return d.toLocaleDateString();
    }
    function chooseAspect() {
        var b = RS.el("div", { class: "export-opts" });
        var pick = settings.aspect || "16:9";
        RS.ASPECTS.forEach(function (a) {
            var o = RS.el("div", { class: "export-opt" + (a.id === pick ? " on" : ""), role: "radio", tabindex: "0", html: '<span class="radio"></span><span class="q">' + a.id + '</span><span class="d">' + RS.esc(a.name + (a.sub ? " · " + a.sub : "")) + "</span>" });
            o.addEventListener("click", function () { pick = a.id; RS.$$(".export-opt", b).forEach(function (x) { x.classList.toggle("on", x === o); }); });
            o.addEventListener("dblclick", function () { pick = a.id; md.close(); newProject("My video", pick); });
            b.appendChild(o);
        });
        var md = RS.modal({ title: "Create a new video", body: b, width: 460, buttons: [{ label: "Cancel" }, { label: "Create video", kind: "primary", action: function () { newProject("My video", pick); } }] });
    }

    /* ---------- settings and help ---------- */
    APP.settings = function () {
        var b = RS.el("div");
        function row(label, sub, control) {
            var r = RS.el("div", { class: "switch-row" });
            r.appendChild(RS.el("div", { html: '<div class="lbl">' + RS.esc(label) + "</div>" + (sub ? '<div class="sub">' + RS.esc(sub) + "</div>" : "") }));
            r.appendChild(control);
            b.appendChild(r);
        }
        function sw(on, fn) {
            var s = RS.el("button", { class: "switch" + (on ? " on" : ""), role: "switch" });
            s.addEventListener("click", function () { var v = !s.classList.contains("on"); s.classList.toggle("on", v); fn(v); });
            return s;
        }
        var fps = RS.el("select", { class: "native", style: { width: "120px" }, "aria-label": "Frame rate" });
        [24, 25, 30, 50, 60].forEach(function (f) { fps.appendChild(RS.el("option", { value: f, text: f + " fps", selected: f === (RS.P.project.fps || 30) })); });
        fps.addEventListener("change", function () { RS.P.change("Frame rate", function () { RS.P.project.fps = +fps.value; }); });
        row("Frame rate", "Frames per second of this project and its exports", fps);
        row("Autosave", "Save the project to your drive after every change", sw(settings.autosave !== false, function (v) { settings.autosave = v; saveSettings(); if (v) { autosave(); } }));
        row("Snapping", "Snap items to each other and to the playhead on the timeline", sw(!!RS.P.snap, function (v) { RS.P.snap = v; settings.snap = v; saveSettings(); snapButton(); }));
        row("Reopen last project", "Open the project you worked on last when Reel Studio starts", sw(settings.reopen !== false, function (v) { settings.reopen = v; if (!v) { settings.lastPath = null; } saveSettings(); }));
        var vol = RS.el("input", { type: "range", class: "range", min: 0, max: 1, step: 0.01, value: settings.volume === undefined ? 1 : settings.volume, style: { width: "140px", flex: "none" }, "aria-label": "Preview volume" });
        vol.style.setProperty("--p", (vol.value * 100) + "%");
        vol.addEventListener("input", function () { settings.volume = +vol.value; vol.style.setProperty("--p", (vol.value * 100) + "%"); RS.play.setMasterVolume(+vol.value); saveSettings(); });
        row("Preview volume", "Volume of playback in the editor (exports are not affected)", vol);
        b.appendChild(RS.el("div", { class: "divider" }));
        var gl = RS.stage.comp && RS.stage.comp.isGL;
        b.appendChild(RS.el("div", { class: "info-box", html: RS.icon("info") + "<span>Renderer: " + (gl ? "WebGL 2 (GPU)" : "Canvas 2D") + "<br>Media engine: " + (APP.wasmVersion ? "WebAssembly " + RS.esc(APP.wasmVersion) : (RS.wasm.available() ? "WebAssembly (loading)" : "not available")) +
            "<br>Video encoder: " + (typeof VideoEncoder !== "undefined" ? "WebCodecs (H.264 MP4)" : "MediaRecorder (real time WebM)") + "</span>" }));
        RS.modal({ title: "Settings", body: b, width: 520 });
    };
    APP.help = function () {
        var b = RS.el("div");
        b.innerHTML = '<p class="modal-text">Reel Studio is a video editor that runs in your browser. Your media stays on your ArozOS drive; editing, effects and exports run on this device.</p>' +
            '<div class="kb-group">Getting started</div>' +
            '<ol class="modal-text" style="padding-left:18px;margin:6px 0">' +
            "<li>Import media in <b>My media</b>, or record your screen, camera or voice in <b>Record &amp; create</b>.</li>" +
            "<li>Drag media to the timeline. Add text, shapes, stickers, music and transitions from the sidebar.</li>" +
            "<li>Select an item to edit it on the stage and in the property panel on the right (fade, filters, effects, colours, speed, audio).</li>" +
            "<li>Press <b>Export</b> to save an MP4 or GIF to Reel Studio/Exports and share a link.</li></ol>" +
            '<div class="kb-group">Tips</div>' +
            '<ul class="modal-text" style="padding-left:18px;margin:6px 0">' +
            "<li>Press <span class=\"kbd\">S</span> to split at the playhead and <span class=\"kbd\">DEL</span> to delete.</li>" +
            "<li>Hold <span class=\"kbd\">X</span> and use the arrow keys to move an item; hold <span class=\"kbd\">Z</span> or <span class=\"kbd\">C</span> to trim it.</li>" +
            "<li>Right click items on the stage or timeline for more options.</li>" +
            "<li>The magic wand on the timeline holds smart tools: delete gaps, auto captions, silence removal and noise suppression.</li></ul>";
        RS.modal({ title: "Help", body: b, width: 560, buttons: [{ label: "Keyboard shortcuts", icon: "keyboard", action: function () { setTimeout(RS.keys.showDialog, 10); } }, { label: "Close", kind: "primary" }] });
    };

    if (settings.volume !== undefined) { setTimeout(function () { RS.play.setMasterVolume(settings.volume); }, 0); }
    if (settings.reopen === false) { settings.lastPath = null; }
    if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", APP.boot); } else { APP.boot(); }
})();

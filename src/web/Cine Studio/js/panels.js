/*
    Cine Studio - side panels

    My media, Record & create, Content library, Templates, Text and
    Transitions. Tiles can be clicked (green or purple plus) or dragged
    onto the timeline. Thumbnails are drawn with the same renderer as the
    stage, so what a tile shows is what is added.
*/
(function () {
    var PN = CS.panels = { current: "media", view: null };
    var body, title;
    var hoverAnim = null;
    var mediaSel = [];

    var TITLES = { media: "My media", record: "Record & create", library: "Content library", templates: "Templates", text: "Text", transitions: "Transitions" };

    PN.init = function () {
        body = CS.$("#leftBody");
        title = CS.$("#leftTitle");
        CS.$$("#leftRail .rail-btn").forEach(function (b) {
            b.addEventListener("click", function () {
                var name = b.dataset.panel;
                var lp = CS.$("#leftPanel");
                if (PN.current === name && !lp.classList.contains("collapsed")) { PN.collapse(true); return; }
                PN.open(name);
            });
        });
        CS.$("#btnCollapseLeft").addEventListener("click", function () { PN.collapse(true); });
        CS.bus.on("media:changed", CS.debounce(function () { if (PN.current === "media") { PN.render(); } }, 60));
        CS.bus.on("media:progress", function (m) {
            var bar = body.querySelector('.media-tile[data-id="' + m.id + '"] .progress');
            if (bar) { bar.style.width = Math.round((m.uploading || 0)) + "%"; }
        });
        CS.bus.on("project:changed", CS.debounce(function () { if (PN.current === "media") { markUsed(); } }, 200));
        CS.bus.on("thumbs", CS.debounce(function () { if (PN.current === "media") { refreshMediaThumbs(); } }, 120));
        PN.open("media");
    };

    PN.collapse = function (v) {
        var lp = CS.$("#leftPanel");
        var c = v === undefined ? !lp.classList.contains("collapsed") : v;
        lp.classList.toggle("collapsed", c);
        document.body.classList.toggle("tr-picking", !c && PN.current === "transitions");
        CS.$$("#leftRail .rail-btn").forEach(function (b) { b.classList.toggle("active", !c && b.dataset.panel === PN.current); updateRailIcon(b); });
        setTimeout(function () { CS.stage.layout(); }, 10);
        return c;
    };
    function updateRailIcon(b) {
        var base = b.dataset.iconset, active = b.classList.contains("active");
        var name = active && CS.ICONS[base + "-fill"] ? base + "-fill" : base;
        b.querySelector(".ri").innerHTML = CS.icon(name);
    }

    PN.open = function (name, opts) {
        opts = opts || {};
        PN.current = name;
        PN.view = opts.view || null;
        //The timeline shows a + on every cut while transitions are being picked
        document.body.classList.toggle("tr-picking", name === "transitions");
        PN.opts = opts;
        var lp = CS.$("#leftPanel");
        var wasCollapsed = lp.classList.contains("collapsed");
        lp.classList.remove("collapsed");
        CS.$$("#leftRail .rail-btn").forEach(function (b) { b.classList.toggle("active", b.dataset.panel === name); updateRailIcon(b); });
        PN.render();
        if (wasCollapsed) { setTimeout(function () { CS.stage.layout(); }, 10); }
    };

    PN.render = function () {
        stopHover();
        body.innerHTML = "";
        body.scrollTop = 0;
        title.innerHTML = "";
        if (PN.view && PN.view.back) {
            var back = CS.el("button", { class: "icon-btn sm back", html: CS.icon("arrow-left"), "aria-label": "Back" });
            back.addEventListener("click", function () { var b = PN.view.back; PN.view = null; b(); });
            title.appendChild(back);
            title.appendChild(CS.el("span", { text: PN.view.title }));
        } else {
            title.appendChild(CS.el("span", { text: TITLES[PN.current] }));
        }
        ({ media: renderMedia, record: renderRecord, library: renderLibrary, templates: renderTemplates, text: renderText, transitions: renderTransitions })[PN.current]();
    };
    function subview(t, back, fill) {
        PN.view = { title: t, back: back };
        stopHover();
        body.innerHTML = "";
        title.innerHTML = "";
        var b = CS.el("button", { class: "icon-btn sm back", html: CS.icon("arrow-left"), "aria-label": "Back" });
        b.addEventListener("click", function () { PN.view = null; back(); });
        title.appendChild(b);
        title.appendChild(CS.el("span", { text: t }));
        fill();
    }

    function section(t, seeAll) {
        var s = CS.el("div", { class: "section-title" }, [CS.el("span", { text: t })]);
        if (seeAll) {
            var a = CS.el("button", { class: "see-all", html: "See all" + CS.icon("chevron-right") });
            a.addEventListener("click", seeAll);
            s.appendChild(a);
        }
        return s;
    }

    /* Generic tile with a canvas thumbnail */
    function tile(opts) {
        var t = CS.el("div", { class: "tile " + (opts.cls || ""), draggable: "true", tabindex: "0", role: "button", "aria-label": opts.name });
        var th = CS.el("div", { class: "thumb " + (opts.thumbCls || "") });
        var cv = CS.el("canvas");
        th.appendChild(cv);
        t.appendChild(th);
        var add = CS.el("button", { class: "add-btn" + (opts.green ? " green" : ""), html: CS.icon("plus"), "data-tip": opts.addTip || "Add to timeline", "aria-label": "Add " + opts.name });
        add.addEventListener("click", function (e) { e.stopPropagation(); opts.add(); });
        th.appendChild(add);
        if (opts.badge) { th.appendChild(CS.el("div", { class: "badge", text: opts.badge })); }
        if (opts.badgeTR) { th.appendChild(CS.el("div", { class: "badge-tr", text: opts.badgeTR })); }
        if (opts.name !== null) { t.appendChild(CS.el("div", { class: "name", text: opts.name })); }
        t.addEventListener("click", function () { (opts.click || opts.add)(); });
        t.addEventListener("keydown", function (e) { if (e.key === "Enter") { (opts.click || opts.add)(); } });
        t.addEventListener("dragstart", function (e) { CS.tl.dragPayload(e, opts.payload); });
        if (opts.animate) {
            t.addEventListener("mouseenter", function () { startHover(cv, opts.animate); });
            t.addEventListener("mouseleave", stopHover);
        }
        requestAnimationFrame(function () { if (opts.draw) { opts.draw(cv); } });
        return t;
    }
    function startHover(cv, fn) {
        stopHover();
        var t0 = performance.now();
        function step() {
            fn(cv, (performance.now() - t0) / 1000);
            hoverAnim = requestAnimationFrame(step);
        }
        step();
    }
    function stopHover() { if (hoverAnim) { cancelAnimationFrame(hoverAnim); hoverAnim = null; } }

    /* ---------- items from payloads (also used by drops) ---------- */
    PN.itemFromPayload = function (p) {
        if (p.kind === "text") { return CS.P.makeTextItem(p.style); }
        if (p.kind === "shape") { return CS.P.makeShapeItem(p.id); }
        if (p.kind === "lib") { return CS.P.makeGeneratedItem(p.id); }
        return null;
    };
    PN.addText = function (styleId) {
        var it = CS.P.makeTextItem(styleId);
        CS.P.addAtPlayhead(it, "Add text");
        CS.bus.emit("selection");
        CS.props.open("text");
    };
    PN.addLibrary = function (id) {
        var li = CS.libraryItem(id);
        var it = CS.P.makeGeneratedItem(id);
        if (li.kind === "background") {
            //Backgrounds go under everything, at the playhead
            CS.P.change("Add background", function () {
                var t = CS.play.time >= CS.P.duration() - 0.05 ? 0 : CS.play.time;
                var vt = CS.P.visualTracks(), low = vt[vt.length - 1];
                it.start = t;
                if (low && !CS.P.overlaps(low.id, t, t + it.duration)) { it.trackId = low.id; }
                else { it.trackId = CS.P.newTrack("visual", "bottom").id; }
                CS.P.project.items.push(it);
                CS.P.sel = [it.id];
            });
            CS.bus.emit("selection");
        } else {
            CS.P.addAtPlayhead(it, "Add " + li.name);
            CS.bus.emit("selection");
        }
        CS.toast(li.name + " added to your timeline", { time: 1600 });
    };

    /* ---------- My media ---------- */
    function renderMedia() {
        var head = CS.el("div", { class: "btn-split" });
        var imp = CS.el("button", { class: "btn primary", id: "btnImport", "data-tip": "Import media", "data-keys": CS.altKey + " + I", html: "<span>Import media</span>" });
        imp.addEventListener("click", PN.importMedia);
        var more = CS.el("button", { class: "btn primary", html: CS.icon("chevron-down"), "aria-label": "More import options" });
        more.addEventListener("click", function () {
            CS.menu.at(more, [
                { label: "Browse your drive", icon: "folder-open", action: PN.browseDrive },
                { label: "Upload from this computer", icon: "upload", action: function () { CS.$("#fileInput").click(); } },
                { label: "Record", icon: "nav-record", action: function () { PN.open("record"); } }
            ], { alignRight: true });
        });
        head.appendChild(imp);
        head.appendChild(more);
        body.appendChild(head);
        var media = CS.P.project.media;
        mediaSel = mediaSel.filter(function (id) { return !!CS.P.media(id); });
        if (media.length) {
            var row = CS.el("div", { class: "media-actions" });
            var cb = CS.el("span", { class: "checkbox" + (mediaSel.length === media.length ? " on" : (mediaSel.length ? " part" : "")), role: "checkbox", tabindex: "0" });
            cb.addEventListener("click", function () { mediaSel = mediaSel.length === media.length ? [] : media.map(function (m) { return m.id; }); PN.render(); });
            row.appendChild(cb);
            row.appendChild(CS.el("span", { class: "label", text: mediaSel.length ? mediaSel.length + " selected" : media.length + (media.length === 1 ? " item" : " items") }));
            if (mediaSel.length) {
                var del = CS.el("button", { class: "square-btn", html: CS.icon("trash"), "data-tip": "Delete selected media", "aria-label": "Delete selected media" });
                del.addEventListener("click", function () {
                    var ids = mediaSel.slice();
                    var used = ids.some(function (id) { return CS.P.mediaUseCount(id) > 0; });
                    var go = function () { CS.P.removeMedia(ids); mediaSel = []; PN.render(); };
                    if (used) { CS.confirm("Delete media?", "The selected media is used in your timeline. Deleting it also removes it from the timeline.", "Delete", go, "danger"); } else { go(); }
                });
                var addSel = CS.el("button", { class: "square-btn green", html: CS.icon("plus"), "data-tip": "Add to timeline", "aria-label": "Add selected media to timeline" });
                addSel.addEventListener("click", function () { mediaSel.forEach(function (id) { var m = CS.P.media(id); if (m && !m.importing) { CS.P.appendMedia(m); } }); CS.bus.emit("selection"); });
                row.appendChild(del);
                row.appendChild(addSel);
            }
            body.appendChild(row);
        }
        var list = CS.el("div", { class: "media-list" });
        media.forEach(function (m, i) { list.appendChild(mediaTile(m, i)); });
        body.appendChild(list);
        var drop = CS.el("div", { class: "media-drop", html: CS.icon("upload") + "<div>Drag and drop media here, or <b>browse</b></div><div class=\"muted\" style=\"font-size:11.5px\">Video, audio and images</div>" });
        drop.addEventListener("click", PN.importMedia);
        ["dragenter", "dragover"].forEach(function (e) { drop.addEventListener(e, function (ev) { ev.preventDefault(); drop.classList.add("drag-over"); }); });
        drop.addEventListener("dragleave", function () { drop.classList.remove("drag-over"); });
        drop.addEventListener("drop", function (ev) {
            ev.preventDefault();
            drop.classList.remove("drag-over");
            if (ev.dataTransfer.files.length) { CS.assets.importFiles(ev.dataTransfer.files); return; }
            var info = typeof ao_module_utils !== "undefined" && ao_module_utils.getDropFileInfo ? ao_module_utils.getDropFileInfo(ev) : null;
            if (info && info.filepath) { CS.assets.importVpaths([{ filename: info.filename, filepath: info.filepath }]); }
        });
        body.appendChild(drop);
    }
    function mediaTile(m, i) {
        var sel = mediaSel.indexOf(m.id);
        var t = CS.el("div", { class: "media-tile" + (m.kind === "audio" ? " audio" : "") + (sel >= 0 ? " selected" : ""), draggable: "true", tabindex: "0", role: "button", dataset: { id: m.id }, "aria-label": m.name });
        var th = CS.el("div", { class: "thumb" });
        if (m.kind === "audio") {
            th.innerHTML = CS.icon(m.tts ? "tts" : "music", "lg");
        } else {
            var cv = CS.el("canvas", { width: 320, height: 180 });
            th.appendChild(cv);
        }
        if (sel >= 0) { th.appendChild(CS.el("div", { class: "sel-num", text: String(sel + 1) })); }
        var cb = CS.el("span", { class: "checkbox", role: "checkbox", "aria-label": "Select " + m.name });
        cb.addEventListener("click", function (e) { e.stopPropagation(); toggleMediaSel(m.id); });
        th.appendChild(cb);
        if (m.duration && m.kind !== "image") { th.appendChild(CS.el("div", { class: "badge", text: CS.fmtClock(m.duration) })); }
        if (m.importing) { th.appendChild(CS.el("div", { class: "badge", html: '<span class="spinner small" style="width:12px;height:12px;vertical-align:middle;border-color:rgba(255,255,255,0.3);border-top-color:#fff"></span>' })); }
        if (m.uploading !== undefined) { th.appendChild(CS.el("div", { class: "progress", style: { width: (m.uploading || 0) + "%" } })); }
        var tools = CS.el("div", { class: "tile-tools" });
        var del = CS.el("button", { html: CS.icon("trash"), "data-tip": "Delete", "aria-label": "Delete " + m.name });
        del.addEventListener("click", function (e) {
            e.stopPropagation();
            if (CS.P.mediaUseCount(m.id)) { CS.confirm("Delete media?", "This media is used in your timeline. Deleting it also removes it from the timeline.", "Delete", function () { CS.P.removeMedia([m.id]); }, "danger"); }
            else { CS.P.removeMedia([m.id]); }
        });
        var add = CS.el("button", { class: "green", html: CS.icon("plus"), "data-tip": "Add to timeline", "aria-label": "Add " + m.name + " to timeline" });
        add.addEventListener("click", function (e) {
            e.stopPropagation();
            if (m.importing) { CS.toast("Still importing " + m.name); return; }
            if (m.error) { CS.toast(m.error, { kind: "error" }); return; }
            CS.P.appendMedia(m);
            CS.bus.emit("selection");
        });
        tools.appendChild(del);
        tools.appendChild(add);
        th.appendChild(tools);
        t.appendChild(th);
        var meta = CS.el("div", { class: "meta" });
        meta.appendChild(CS.el("span", { class: "name", text: m.name, title: m.name }));
        meta.appendChild(CS.el("span", { class: "used", dataset: { used: m.id } }));
        t.appendChild(meta);
        t.addEventListener("click", function (e) { if (e.shiftKey || e.ctrlKey || e.metaKey || mediaSel.length) { toggleMediaSel(m.id); } else { previewMedia(m); } });
        t.addEventListener("keydown", function (e) { if (e.key === "Enter") { CS.P.appendMedia(m); CS.bus.emit("selection"); } });
        t.addEventListener("dragstart", function (e) { CS.tl.dragPayload(e, { kind: "media", id: m.id, label: m.name }); });
        if (m.error) { meta.appendChild(CS.el("span", { class: "muted", text: "Error", title: m.error })); }
        setTimeout(function () { drawMediaThumb(t, m); markUsed(); }, 0);
        return t;
    }
    function toggleMediaSel(id) {
        var i = mediaSel.indexOf(id);
        if (i >= 0) { mediaSel.splice(i, 1); } else { mediaSel.push(id); }
        PN.render();
    }
    function drawMediaThumb(t, m) {
        var cv = t.querySelector("canvas");
        if (!cv) { return; }
        var th = CS.assets.runtime(m.id).thumb;
        var g = cv.getContext("2d");
        g.fillStyle = "#14121c";
        g.fillRect(0, 0, cv.width, cv.height);
        if (th) { g.drawImage(th, 0, 0, cv.width, cv.height); }
    }
    function refreshMediaThumbs() {
        CS.$$(".media-tile", body).forEach(function (t) { var m = CS.P.media(t.dataset.id); if (m) { drawMediaThumb(t, m); } });
    }
    function markUsed() {
        CS.$$("[data-used]", body).forEach(function (e) {
            var used = CS.P.mediaUseCount(e.dataset.used) > 0;
            e.innerHTML = used ? CS.icon("check-circle") : "";
            e.setAttribute("data-tip", used ? "In your timeline" : "");
        });
    }
    function previewMedia(m) {
        //Quick look in a dialog
        var bodyEl = CS.el("div");
        var src = CS.assets.srcOf(m);
        var el;
        if (m.kind === "video") { el = CS.el("video", { src: src, controls: true, autoplay: true, class: "export-preview" }); }
        else if (m.kind === "image") { el = CS.el("img", { src: src, class: "export-preview", style: { objectFit: "contain" } }); }
        else if (m.tts) {
            el = CS.el("div", { class: "info-box", html: CS.icon("tts") + "<span>" + CS.esc(m.tts.text) + "</span>" });
            CS.assets.ttsBuffer(m).then(function (b) { CS.assets.previewBuffer(b); });
        } else { el = CS.el("audio", { src: src, controls: true, autoplay: true, style: { width: "100%" } }); }
        bodyEl.appendChild(el);
        var info = [m.kind, m.width ? m.width + " x " + m.height : "", m.duration ? CS.fmtTime(m.duration) : "", m.vpath || ""].filter(Boolean).join("  |  ");
        bodyEl.appendChild(CS.el("p", { class: "modal-text", text: info, style: { fontSize: "12px", marginTop: "10px" } }));
        CS.modal({ title: m.name, body: bodyEl, width: 640, buttons: [
            { label: "Close" },
            { label: "Add to timeline", kind: "green", icon: "plus", action: function () { CS.P.appendMedia(m); CS.bus.emit("selection"); } }
        ], onClose: function () { CS.assets.stopPreview(); if (el.pause) { el.pause(); } } });
    }

    PN.importMedia = function () {
        if (CS.inArozOS()) { PN.browseDrive(); } else { CS.$("#fileInput").click(); }
    };
    PN.browseDrive = function () {
        if (!CS.inArozOS() || typeof ao_module_openFileSelector === "undefined") { CS.$("#fileInput").click(); return; }
        ao_module_openFileSelector(function (files) {
            if (!files || !files.length) { return; }
            CS.assets.importVpaths(files);
            PN.open("media");
        }, CS.APP_ROOT + "/Media", "file", true, { filter: ["mp4", "webm", "mov", "mkv", "m4v", "ogv", "mp3", "wav", "ogg", "m4a", "aac", "flac", "opus", "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"].concat(CS.assets.EXTRA_EXTS) });
    };

    /* ---------- Record & create ---------- */
    var REC_ART = {
        screencam: '<svg viewBox="12 6 104 62"><rect x="14" y="10" width="96" height="56" rx="6" fill="#ffffff" opacity="0.18"/><rect x="20" y="16" width="84" height="44" rx="3" fill="#ffffff" opacity="0.25"/><circle cx="84" cy="44" r="14" fill="#f3d7c4"/><path d="M70 66a14 12 0 0 1 28 0" fill="#3a2a4a"/><circle cx="84" cy="40" r="6" fill="#4a3426"/></svg>',
        camera: '<svg viewBox="12 6 104 62"><rect x="18" y="8" width="96" height="58" rx="6" fill="#ffffff" opacity="0.18"/><circle cx="80" cy="34" r="13" fill="#6b4a3a"/><path d="M58 66a22 20 0 0 1 44 0" fill="#2a2440"/><circle cx="80" cy="31" r="9" fill="#8a6450"/></svg>',
        screen: '<svg viewBox="12 6 104 62"><rect x="18" y="8" width="96" height="58" rx="6" fill="#ffffff" opacity="0.18"/><rect x="26" y="16" width="80" height="44" rx="3" fill="#ffffff" opacity="0.2"/><path d="M56 30v18l5-5 4 8 3-1.5-4-8h7z" fill="#111" stroke="#fff" stroke-width="1.5"/></svg>',
        audio: '<svg viewBox="12 6 104 62"><rect x="18" y="8" width="96" height="58" rx="6" fill="#ffffff" opacity="0.18"/><rect x="44" y="20" width="10" height="20" rx="5" fill="#fff" opacity="0.8"/><path d="M40 34a9 9 0 0 0 18 0M49 43v6" stroke="#fff" stroke-width="2" fill="none"/><path d="M68 26v22M74 20v34M80 28v18M86 23v28M92 30v14" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity="0.7"/></svg>',
        tts: '<svg viewBox="12 6 104 62"><rect x="18" y="8" width="96" height="58" rx="6" fill="#ffffff" opacity="0.2"/><path d="M34 22h20M44 22v26" stroke="#111" stroke-width="5"/><path d="M68 28v14M74 22v26M80 30v10M86 24v22M92 32v6" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity="0.8"/></svg>'
    };
    function renderRecord() {
        body.appendChild(section("Record"));
        [["screencam", "Screen and camera"], ["camera", "Camera"], ["screen", "Screen"], ["audio", "Audio"]].forEach(function (r) {
            var c = CS.el("button", { class: "rec-card", html: '<div class="art">' + REC_ART[r[0]] + "</div><span>" + r[1] + "</span>", "aria-label": "Record " + r[1] });
            c.addEventListener("click", function () { CS.record.open(r[0]); });
            body.appendChild(c);
        });
        body.appendChild(section("Create"));
        var tts = CS.el("button", { class: "rec-card tts", html: '<div class="art">' + REC_ART.tts + "</div><span>Text to speech</span>" });
        tts.addEventListener("click", function () { CS.props.showTTS(null); });
        body.appendChild(tts);
    }

    /* ---------- Content library ---------- */
    var libFilter = "All", libQuery = "";
    function renderLibrary() {
        if (PN.opts && PN.opts.filter) { libFilter = PN.opts.filter; PN.opts.filter = null; }
        var search = CS.el("div", { class: "search", html: CS.icon("search") });
        var input = CS.el("input", { type: "search", placeholder: "Search content library", value: libQuery, "aria-label": "Search content library" });
        search.appendChild(input);
        body.appendChild(search);
        var chips = CS.el("div", { class: "chips" });
        ["All", "Audio", "Visuals"].forEach(function (c) {
            var ch = CS.el("button", { class: "chip" + (libFilter === c ? " active" : ""), html: (c === "Audio" ? CS.icon("music") : (c === "Visuals" ? CS.icon("image") : "")) + CS.esc(c) });
            ch.addEventListener("click", function () { libFilter = c; renderLibContent(); CS.$$(".chip", chips).forEach(function (x) { x.classList.toggle("active", x === ch); }); });
            chips.appendChild(ch);
        });
        body.appendChild(chips);
        var holder = CS.el("div", { id: "libContent" });
        body.appendChild(holder);
        var trending = CS.el("div", { class: "trend-list hidden" });
        trending.appendChild(CS.el("div", { class: "section-title", text: "Trending searches" }));
        CS.TRENDING.forEach(function (t) {
            var b = CS.el("button", { class: "trend-item", html: CS.icon("arrow-trend") + "<span>" + t + "</span>" });
            b.addEventListener("mousedown", function (e) { e.preventDefault(); input.value = t; libQuery = t; trending.classList.add("hidden"); renderLibContent(); });
            trending.appendChild(b);
        });
        body.insertBefore(trending, chips);
        input.addEventListener("focus", function () { if (!input.value) { trending.classList.remove("hidden"); } });
        input.addEventListener("blur", function () { trending.classList.add("hidden"); });
        input.addEventListener("input", CS.debounce(function () {
            libQuery = input.value.trim();
            trending.classList.toggle("hidden", !!libQuery);
            renderLibContent();
        }, 150));
        renderLibContent();
    }
    function libMatches(text) {
        if (!libQuery) { return true; }
        var q = libQuery.toLowerCase();
        return text.toLowerCase().indexOf(q) >= 0;
    }
    function renderLibContent() {
        var holder = CS.$("#libContent");
        if (!holder) { return; }
        stopHover();
        holder.innerHTML = "";
        var any = false;
        var vis = libFilter !== "Audio", aud = libFilter !== "Visuals";
        if (vis) {
            //Shapes
            var shapes = CS.SHAPES.filter(function (s) { return libMatches(s.name + " " + s.collection + " shape"); });
            if (shapes.length) {
                any = true;
                holder.appendChild(section("Shapes", function () { shapeCollections(); }));
                var g = CS.el("div", { class: "grid3" });
                shapes.slice(0, libQuery ? 12 : 6).forEach(function (s) { g.appendChild(shapeTile(s)); });
                holder.appendChild(g);
            }
            [["background", "Backgrounds"], ["overlay", "Overlays"], ["sticker", "Stickers"], ["annotation", "Annotations"]].forEach(function (k) {
                var items = CS.LIBRARY.filter(function (l) { return l.kind === k[0] && libMatches(l.name + " " + l.tags + " " + k[1]); });
                if (!items.length) { return; }
                any = true;
                holder.appendChild(section(k[1], function () { libSeeAll(k[0], k[1]); }));
                var grid = CS.el("div", { class: "grid2" });
                items.slice(0, libQuery ? 8 : 4).forEach(function (l) { grid.appendChild(libTile(l)); });
                holder.appendChild(grid);
            });
        }
        if (aud) {
            [["music", "Music"], ["sfx", "Sound effects"]].forEach(function (k) {
                var items = CS.LIBRARY.filter(function (l) { return l.kind === k[0] && libMatches(l.name + " " + l.tags + " " + k[1]); });
                if (!items.length) { return; }
                any = true;
                holder.appendChild(section(k[1], function () { libSeeAll(k[0], k[1]); }));
                items.slice(0, libQuery ? 10 : 4).forEach(function (l) { holder.appendChild(audioRow(l)); });
            });
        }
        if (!any) { holder.appendChild(CS.el("div", { class: "empty-note", text: "Nothing matches “" + libQuery + "”. Try another word." })); }
    }
    function libSeeAll(kind, label) {
        subview(label, function () { PN.render(); }, function () {
            var items = CS.LIBRARY.filter(function (l) { return l.kind === kind; });
            if (kind === "music" || kind === "sfx") { items.forEach(function (l) { body.appendChild(audioRow(l)); }); return; }
            var grid = CS.el("div", { class: "grid2" });
            items.forEach(function (l) { grid.appendChild(libTile(l)); });
            body.appendChild(grid);
        });
    }
    function shapeCollections() {
        subview("Shapes", function () { PN.render(); }, function () {
            CS.SHAPE_COLLECTIONS.forEach(function (c) {
                var list = CS.SHAPES.filter(function (s) { return s.collection === c; });
                body.appendChild(section(c, function () {
                    subview(c, shapeCollections, function () {
                        var g = CS.el("div", { class: "grid3" });
                        list.forEach(function (s) { g.appendChild(shapeTile(s)); });
                        body.appendChild(g);
                    });
                }));
                var g = CS.el("div", { class: "grid3" });
                list.slice(0, 6).forEach(function (s) { g.appendChild(shapeTile(s)); });
                body.appendChild(g);
            });
        });
    }
    function drawShapeThumb(cv, s) {
        var size = 120;
        cv.width = size; cv.height = size;
        var g = cv.getContext("2d");
        g.clearRect(0, 0, size, size);
        var w = s.aspect >= 1 ? 80 : 80 * s.aspect, h = s.aspect >= 1 ? 80 / s.aspect : 80;
        g.save();
        g.translate((size - w) / 2, (size - h) / 2);
        if (s.path.indexOf("pattern:") === 0) {
            g.fillStyle = "#fff";
            for (var y = 0; y < h; y += 14) { for (var x = 0; x < w; x += 14) { g.beginPath(); g.arc(x + 7, y + 7, 3, 0, 7); g.fill(); } }
        } else {
            var p = new Path2D();
            p.addPath(new Path2D(s.path), new DOMMatrix().scale(w / 100, h / 100));
            if (s.mode === "fill") { g.fillStyle = "#ffffff"; g.fill(p, s.evenodd ? "evenodd" : "nonzero"); }
            else { g.strokeStyle = "#ffffff"; g.lineWidth = 4; g.lineJoin = "round"; g.lineCap = "round"; g.stroke(p); }
        }
        g.restore();
    }
    function shapeTile(s) {
        return tile({
            name: s.name, thumbCls: "checker", payload: { kind: "shape", id: s.id, label: s.name },
            draw: function (cv) { drawShapeThumb(cv, s); },
            add: function () { CS.P.addAtPlayhead(CS.P.makeShapeItem(s.id), "Add shape"); CS.bus.emit("selection"); CS.props.open("shape"); }
        });
    }
    function drawGen(cv, l, t) {
        var w = 200, h = l.kind === "sticker" && (l.style === "subscribe" || l.style === "news") ? 200 : 200;
        cv.width = w; cv.height = h;
        var g = cv.getContext("2d");
        g.clearRect(0, 0, w, h);
        if (l.kind === "annotation") {
            var s = CS.shape(l.shape);
            var p = new Path2D();
            p.addPath(new Path2D(s.path), new DOMMatrix().translate(30, 30).scale(1.4, 1.4));
            g.strokeStyle = "#ff3b3b"; g.lineWidth = 6; g.lineCap = "round"; g.lineJoin = "round";
            if (t !== undefined) { var k = Math.min(1, (t % 2) / 1.2); g.setLineDash([2000 * k, 2000]); }
            g.stroke(p);
            return;
        }
        if (l.kind === "sticker") {
            var sw = l.style === "subscribe" || l.style === "news" ? 180 : 140, sh = l.style === "subscribe" || l.style === "news" ? 70 : 140;
            g.save(); g.translate((w - sw) / 2, (h - sh) / 2);
            CS.gen.draw(l.id, g, sw, sh, t === undefined ? 1.2 : t % 4);
            g.restore();
            return;
        }
        if (l.kind === "overlay") { g.fillStyle = "#3b3550"; g.fillRect(0, 0, w, h); }
        CS.gen.draw(l.id, g, w, h, t === undefined ? 1.5 : t);
    }
    function libTile(l) {
        return tile({
            name: l.name, thumbCls: l.kind === "background" ? "wide" : "checker wide",
            payload: { kind: "lib", id: l.id, label: l.name }, badgeTR: l.featured || null,
            draw: function (cv) { drawGen(cv, l); },
            animate: function (cv, t) { drawGen(cv, l, t); },
            add: function () { PN.addLibrary(l.id); }
        });
    }
    var playingRow = null;
    function audioRow(l) {
        var r = CS.el("div", { class: "audio-row", draggable: "true", tabindex: "0", role: "button", "aria-label": l.name });
        var art = CS.el("button", { class: "art" + (l.kind === "sfx" ? " sfx" : ""), html: CS.icon("play"), "aria-label": "Preview " + l.name });
        art.addEventListener("click", function (e) {
            e.stopPropagation();
            if (playingRow === r) { CS.assets.stopPreview(); r.classList.remove("playing"); art.innerHTML = CS.icon("play"); playingRow = null; return; }
            if (playingRow) { playingRow.classList.remove("playing"); playingRow.querySelector(".art").innerHTML = CS.icon("play"); }
            playingRow = r;
            r.classList.add("playing");
            art.innerHTML = '<span class="spinner small" style="border-color:rgba(255,255,255,.3);border-top-color:#fff"></span>';
            CS.assets.preview(l.id, function () { r.classList.remove("playing"); art.innerHTML = CS.icon("play"); playingRow = null; }).then(function () { art.innerHTML = CS.icon("pause"); });
        });
        r.appendChild(art);
        var dur = CS.assets.genDuration(l.id);
        r.appendChild(CS.el("div", { class: "info", html: '<div class="t">' + CS.esc(l.name) + '</div><div class="s">' + CS.fmtClock(dur) + (l.bpm ? " · " + l.bpm + " bpm" : "") + "</div>" }));
        var add = CS.el("button", { class: "add-btn", html: CS.icon("plus"), "aria-label": "Add " + l.name });
        add.addEventListener("click", function (e) { e.stopPropagation(); addAudioLib(l); });
        r.appendChild(add);
        r.addEventListener("click", function () { addAudioLib(l); });
        r.addEventListener("dragstart", function (e) { CS.tl.dragPayload(e, { kind: "lib", id: l.id, label: l.name }); });
        return r;
    }
    function addAudioLib(l) {
        var it = CS.P.makeGeneratedItem(l.id);
        CS.assets.genBuffer(l.id);
        if (l.kind === "music") {
            //Music starts at the beginning of the video
            CS.P.change("Add music", function () {
                var at = CS.P.audioTracks();
                var free = at.filter(function (t) { return !CS.P.overlaps(t.id, 0, it.duration); })[0];
                it.start = 0;
                it.trackId = free ? free.id : CS.P.newTrack("audio", "bottom").id;
                var vd = CS.P.project.items.filter(CS.P.isVisual).reduce(function (d, x) { return Math.max(d, CS.P.end(x)); }, 0);
                if (vd > 0 && vd < it.duration) { it.duration = vd; it.fadeOut = Math.min(2, vd / 3); }
                CS.P.project.items.push(it);
                CS.P.sel = [it.id];
            });
            CS.bus.emit("selection");
        } else {
            CS.P.addAtPlayhead(it, "Add sound effect");
            CS.bus.emit("selection");
        }
        CS.toast(l.name + " added to your timeline", { time: 1600 });
    }

    /* ---------- Templates ---------- */
    var tplCat = null, tplQuery = "";
    function aspectClass(a) { return a === "9:16" ? "v" : (a === "1:1" ? "sq" : (a === "4:5" ? "p" : "")); }
    function renderTemplates() {
        var search = CS.el("div", { class: "search", html: CS.icon("search") });
        var input = CS.el("input", { type: "search", placeholder: "Search templates", value: tplQuery, "aria-label": "Search templates" });
        search.appendChild(input);
        body.appendChild(search);
        var holder = CS.el("div");
        body.appendChild(holder);
        input.addEventListener("input", CS.debounce(function () { tplQuery = input.value.trim(); fill(); }, 150));
        function fill() {
            stopHover();
            holder.innerHTML = "";
            if (tplQuery) {
                var found = CS.TEMPLATES.filter(function (t) { return (t.name + " " + t.category).toLowerCase().indexOf(tplQuery.toLowerCase()) >= 0; });
                var g = CS.el("div", { class: "tmpl-grid" });
                found.forEach(function (t) { g.appendChild(tplTile(t)); });
                holder.appendChild(found.length ? g : CS.el("div", { class: "empty-note", text: "No templates found" }));
                return;
            }
            holder.appendChild(section("Categories"));
            var cats = CS.el("div", { class: "cat-list" });
            ["All templates"].concat(CS.TEMPLATE_CATEGORIES).forEach(function (c) {
                var b = CS.el("button", { class: "cat-item", html: "<span>" + CS.esc(c) + "</span>" + CS.icon("chevron-right") });
                b.addEventListener("click", function () {
                    subview(c, function () { PN.render(); }, function () {
                        var list = c === "All templates" ? CS.TEMPLATES : CS.TEMPLATES.filter(function (t) { return t.category === c; });
                        var g = CS.el("div", { class: "tmpl-grid" });
                        list.forEach(function (t) { g.appendChild(tplTile(t)); });
                        body.appendChild(g);
                    });
                });
                cats.appendChild(b);
            });
            holder.appendChild(cats);
            CS.TEMPLATE_CATEGORIES.slice(0, 3).forEach(function (c) {
                holder.appendChild(section(c, function () { cats.children[CS.TEMPLATE_CATEGORIES.indexOf(c) + 1].click(); }));
                var g = CS.el("div", { class: "tmpl-grid" });
                CS.TEMPLATES.filter(function (t) { return t.category === c; }).slice(0, 2).forEach(function (t) { g.appendChild(tplTile(t)); });
                holder.appendChild(g);
            });
        }
        fill();
    }
    function tplTile(t) {
        var el = tile({
            name: t.name, cls: "tmpl-tile", thumbCls: aspectClass(t.aspect), badge: CS.fmtTemplate(t.duration),
            payload: { kind: "template", id: t.id, label: t.name },
            draw: function (cv) { PN.drawTemplate(t, cv, 1.6, 320); },
            animate: function (cv, tt) { PN.drawTemplate(t, cv, tt % t.duration, 320); },
            click: function () { PN.templateModal(t); },
            add: function () { PN.applyTemplate(t.id); }
        });
        return el;
    }

    /* Template items for a project of the given size, starting at `at` */
    function templateRows(t, at) {
        var rows = t.build();
        return rows.map(function (row) {
            return row.map(function (spec) {
                var it;
                if (spec.type === "text") {
                    it = CS.P.makeTextItem(spec.style, spec.text);
                    if (spec.color) { it.text.color = spec.color; it.text.gradient = null; }
                    if (spec.bgColor) { it.text.bgColor = spec.bgColor; }
                    if (spec.animIn) { it.animIn = { type: spec.animIn, duration: 0.8 }; }
                    if (spec.box) {
                        it.transform.x = spec.box[0]; it.transform.y = spec.box[1]; it.transform.w = spec.box[2];
                        //Size the text so it fills the box height
                        it.text.size = Math.max(10, spec.box[3] * 300 / (it.text.lineHeight || 1.15) * 0.8);
                    }
                    if (spec.style === "scroll-title") { it.transform.w = 1; it.transform.x = 0.5; }
                } else if (spec.type === "audio") {
                    it = CS.P.makeGeneratedItem(spec.gen);
                } else {
                    it = CS.P.makeGeneratedItem(spec.gen);
                    if (spec.box) { it.transform.x = spec.box[0]; it.transform.y = spec.box[1]; it.transform.w = spec.box[2]; it.transform.h = spec.box[3]; it.transform.auto = false; }
                }
                it.start = (at || 0) + (spec.start || 0);
                it.duration = spec.duration;
                if (spec.type === "audio") { it.fadeOut = Math.min(1.5, spec.duration / 3); }
                return it;
            });
        });
    }
    PN.templateRows = templateRows;

    /* Draw a template frame into a canvas without touching the open project */
    var tplComp = null, tplCanvas = null;
    PN.drawTemplate = function (t, cv, time, width) {
        var a = CS.aspect(t.aspect);
        var W = width, H = Math.round(width * a.h / a.w);
        if (H > width * 1.4) { H = Math.round(width * 1.4); W = Math.round(H * a.w / a.h); }
        if (!tplComp) { tplCanvas = document.createElement("canvas"); tplComp = CS.render.makeCompositor(tplCanvas); }
        var saved = CS.P.project;
        var tmp = CS.P.blank(t.name, t.aspect);
        CS.P.project = tmp;
        try {
            if (!t._rows) { t._rows = templateRows(t, 0); }
            t._rows.forEach(function (row) {
                var tr = { id: CS.uid("tr"), kind: row[0] && CS.P.trackKindFor(row[0]) || "visual" };
                tmp.tracks.push(tr);
                row.forEach(function (it) { it.trackId = tr.id; tmp.items.push(it); });
            });
            tmp.tracks.sort(function (x, y) { return (x.kind === "visual" ? 0 : 1) - (y.kind === "visual" ? 0 : 1); });
            CS.render.frame(tplComp, time, { W: W, H: H, ns: "tpl:" + t.id, source: function () { return null; }, genMax: W, captions: false });
        } catch (e) {
            console.error("[Cine Studio] template preview failed", e);
        }
        CS.P.project = saved;
        cv.width = W; cv.height = H;
        cv.getContext("2d").drawImage(tplCanvas, 0, 0);
    };

    PN.applyTemplate = function (id, at) {
        var t = CS.template(id);
        if (!t) { return; }
        var go = function () {
            var start = at === undefined ? (CS.play.time >= CS.P.duration() - 0.05 ? CS.P.duration() : CS.play.time) : at;
            if (!CS.P.project.items.length) { start = 0; }
            var rows = templateRows(t, start);
            var ids = [];
            showImporting(function (done) {
                CS.P.change("Add template", function () {
                    //Template rows go above existing visual tracks, audio below
                    var visRows = rows.filter(function (r) { return r[0] && CS.P.isVisual(r[0]); });
                    var audRows = rows.filter(function (r) { return r[0] && !CS.P.isVisual(r[0]); });
                    visRows.slice().reverse().forEach(function (row) {
                        var tr = CS.P.newTrack("visual", "top");
                        row.forEach(function (it) { it.trackId = tr.id; CS.P.project.items.push(it); ids.push(it.id); });
                    });
                    audRows.forEach(function (row) {
                        var tr = CS.P.newTrack("audio", "bottom");
                        row.forEach(function (it) { it.trackId = tr.id; CS.P.project.items.push(it); ids.push(it.id); CS.assets.genBuffer(it.gen); });
                    });
                });
                CS.P.select(ids);
                CS.play.seek(start);
                CS.tl.zoomFit(true);
                done();
                CS.toast("Template added to your timeline");
            });
        };
        if (t.aspect !== CS.P.project.aspect && CS.P.project.items.length) { perfectFitDialog(go); } else {
            if (!CS.P.project.items.length && t.aspect !== CS.P.project.aspect) { CS.P.setAspect(t.aspect); }
            go();
        }
    };
    function showImporting(fn) {
        var ov = CS.el("div", { class: "importing", html: '<span class="spinner"></span><span>Importing</span>' });
        CS.$("#mainCard").appendChild(ov);
        setTimeout(function () { fn(function () { setTimeout(function () { ov.remove(); }, 250); }); }, 350);
    }
    function perfectFitDialog(go) {
        var art = '<svg viewBox="0 0 260 180"><rect x="70" y="50" width="160" height="96" rx="6" fill="#0b0a12"/><rect x="110" y="50" width="80" height="96" fill="none" stroke="#fff" stroke-dasharray="5 4" stroke-width="1.5"/>' +
            '<rect x="40" y="18" width="66" height="112" rx="8" fill="#e3a8ff" transform="rotate(-6 73 74)"/><path d="M52 130l10 10 4-10z" fill="#111"/><circle cx="140" cy="160" r="2" fill="#bbb"/><circle cx="150" cy="160" r="2" fill="#bbb"/><path d="M158 157l5 3-5 3z" fill="#fff"/><circle cx="170" cy="160" r="2" fill="#bbb"/></svg>';
        var b = CS.el("div", { class: "split-dialog", html: '<div class="left"><h2>This template isn’t a perfect fit for your video</h2><p>You can still use it, but you’ll need to make adjustments once it’s added to your video.</p><div class="acts"></div></div><div class="right">' + art + "</div>" });
        var m = CS.modal({ body: b, className: "split", width: 760 });
        var acts = b.querySelector(".acts");
        acts.appendChild(CS.el("button", { class: "btn primary", text: "Add template", onclick: function () { m.close(); go(); } }));
        acts.appendChild(CS.el("button", { class: "btn outline", text: "Cancel", onclick: function () { m.close(); } }));
    }
    PN.templateModal = function (t) {
        var wrapEl = CS.el("div", { class: "tmpl-modal" });
        var prev = CS.el("div", { class: "prev" });
        var cv = CS.el("canvas");
        prev.appendChild(cv);
        var side = CS.el("div", { class: "side" });
        side.appendChild(CS.el("h2", { text: t.name }));
        var a = CS.aspect(t.aspect);
        side.appendChild(CS.el("div", { class: "facts", html: "<div>Aspect ratio<b>" + a.id + "</b></div><div>Duration<b>" + CS.fmtTemplate(t.duration) + "</b></div><div>Category<b>" + CS.esc(t.category) + "</b></div>" }));
        var m;
        side.appendChild(CS.el("button", { class: "btn green block", html: CS.icon("plus") + "Add to timeline", onclick: function () { m.close(); PN.applyTemplate(t.id); } }));
        side.appendChild(CS.el("button", { class: "btn primary block", text: "Create new project", onclick: function () { m.close(); CS.app.newProjectFromTemplate(t); } }));
        side.appendChild(CS.el("div", { class: "section-title", text: "Similar templates" }));
        var sim = CS.el("div", { class: "similar" });
        CS.TEMPLATES.filter(function (x) { return x.id !== t.id && (x.category === t.category || x.aspect === t.aspect); }).slice(0, 4).forEach(function (x) {
            var c = CS.el("canvas", { title: x.name });
            setTimeout(function () { PN.drawTemplate(x, c, 1.6, 200); }, 0);
            c.addEventListener("click", function () { m.close(); PN.templateModal(x); });
            sim.appendChild(c);
        });
        side.appendChild(sim);
        wrapEl.appendChild(prev);
        wrapEl.appendChild(side);
        var raf = 0, t0 = performance.now();
        //Preview plays the template with its music
        var music = null;
        t._rows = null;
        var rows = templateRows(t, 0);
        rows.forEach(function (r) { r.forEach(function (it) { if (it.type === "generated" && /^music:/.test(it.gen)) { music = it.gen; } }); });
        m = CS.modal({ title: "Template preview", body: wrapEl, className: "wide", onClose: function () { cancelAnimationFrame(raf); CS.assets.stopPreview(); } });
        if (music) { CS.assets.preview(music); }
        function loop() {
            var tt = ((performance.now() - t0) / 1000) % t.duration;
            PN.drawTemplate(t, cv, tt, 720);
            raf = requestAnimationFrame(loop);
        }
        loop();
    };

    /* ---------- Text ---------- */
    function textItemFor(st) {
        var it = CS.P.makeTextItem(st.id);
        it.id = "preview:" + st.id;
        return it;
    }
    function drawTextThumb(cv, st, t) {
        var size = 200;
        var it = textItemFor(st);
        it.transform.w = 0.9;
        it.text.size = st.group === "plain" ? 46 : Math.min(70, Math.max(28, 220 / Math.max(3, st.sample.length)));
        if (st.id === "button") { it.text.size = 30; }
        if (st.id === "scroll-title") { it.text.size = 60; it.transform.w = 1; }
        var r = CS.render.drawText(it, t === undefined ? 2.5 : t, size, size, "pthumb");
        cv.width = size; cv.height = size;
        var g = cv.getContext("2d");
        g.fillStyle = st.id === "circular" ? "#4e8ef7" : "#000";
        if (st.id === "circular") { g.fillStyle = "#000"; }
        g.fillRect(0, 0, size, size);
        var k = Math.min(size * 0.82 / r.w, size * 0.6 / r.h, 2.2);
        g.drawImage(r.canvas, (size - r.w * k) / 2, (size - r.h * k) / 2, r.w * k, r.h * k);
    }
    function textTile(st) {
        return tile({
            name: st.group === "plain" ? null : st.name, cls: "text-tile", payload: { kind: "text", style: st.id, label: st.name },
            draw: function (cv) { drawTextThumb(cv, st); },
            animate: st.group === "title" ? function (cv, t) { drawTextThumb(cv, st, t % 4); } : null,
            add: function () { PN.addText(st.id); }
        });
    }
    function renderText() {
        body.appendChild(section("Plain text"));
        var g0 = CS.el("div", { class: "grid2" });
        g0.appendChild(textTile(CS.textStyle("plain")));
        body.appendChild(g0);
        var styles = CS.TEXT_STYLES.filter(function (s) { return s.group === "style"; });
        var titles = CS.TEXT_STYLES.filter(function (s) { return s.group === "title"; });
        body.appendChild(section("Text styles", function () { textSeeAll("Text styles", styles); }));
        var g1 = CS.el("div", { class: "grid2" });
        styles.slice(0, 6).forEach(function (s) { g1.appendChild(textTile(s)); });
        body.appendChild(g1);
        body.appendChild(CS.el("div", { class: "divider" }));
        body.appendChild(section("Title", function () { textSeeAll("Title", titles); }));
        var g2 = CS.el("div", { class: "grid2" });
        titles.slice(0, 6).forEach(function (s) { g2.appendChild(textTile(s)); });
        body.appendChild(g2);
    }
    function textSeeAll(name, list) {
        subview(name, function () { PN.render(); }, function () {
            var g = CS.el("div", { class: "grid2" });
            list.forEach(function (s) { g.appendChild(textTile(s)); });
            body.appendChild(g);
        });
    }

    /* ---------- Transitions ---------- */
    var trQuery = "";
    function renderTransitions() {
        var search = CS.el("div", { class: "search", html: CS.icon("search") });
        var input = CS.el("input", { type: "search", placeholder: "Search transitions", value: trQuery, "aria-label": "Search transitions" });
        search.appendChild(input);
        body.appendChild(search);
        var holder = CS.el("div");
        body.appendChild(holder);
        var help = CS.el("div", { class: "section-title" }, [CS.el("span", { text: "Add transitions" })]);
        var hb = CS.el("button", { class: "see-all", html: CS.icon("help"), "data-tip": "Click + between two clips on the timeline, then pick a transition. You can also drag a transition onto the cut between two clips." });
        help.appendChild(hb);
        function fill() {
            stopHover();
            holder.innerHTML = "";
            holder.appendChild(help);
            CS.TRANSITION_GROUPS.forEach(function (gname) {
                var list = CS.TRANSITIONS.filter(function (x) { return x.group === gname && (!trQuery || x.name.toLowerCase().indexOf(trQuery.toLowerCase()) >= 0); });
                if (!list.length) { return; }
                holder.appendChild(section(gname));
                var g = CS.el("div", { class: "grid2" });
                list.forEach(function (x) {
                    g.appendChild(tile({
                        name: x.name, thumbCls: "wide", payload: { kind: "transition", id: x.id, label: x.name },
                        draw: function (cv) { CS.render.transitionThumb(x.code, 0.35, cv, 192, 120); },
                        animate: function (cv, t) { var p = (t % 1.6) / 1.2; CS.render.transitionThumb(x.code, Math.min(1, p), cv, 192, 120); },
                        add: function () { PN.addTransition(x.id); }
                    }));
                });
                holder.appendChild(g);
            });
        }
        input.addEventListener("input", CS.debounce(function () { trQuery = input.value.trim(); fill(); }, 150));
        fill();
    }
    PN.addTransition = function (typeId) {
        var pairs = CS.P.adjacentPairs();
        if (!pairs.length) { CS.toast("Place two video or image clips next to each other to add a transition"); return; }
        var target = null;
        var tt = CS.tl.transitionTarget;
        if (tt) { target = pairs.filter(function (p) { return p.a.id === tt.a && p.b.id === tt.b; })[0]; }
        //Else the cut of the selected clip nearest the playhead, else the cut nearest the playhead: one cut only
        var t = CS.play.time;
        var nearest = function (list) { return list.slice().sort(function (x, y) { return Math.abs(x.t - t) - Math.abs(y.t - t); })[0]; };
        if (!target) {
            var sel = CS.P.sel;
            target = nearest(pairs.filter(function (p) { return sel.indexOf(p.a.id) >= 0 || sel.indexOf(p.b.id) >= 0; }));
        }
        if (!target) { target = nearest(pairs); }
        CS.P.setTransition(target.a, target.b, typeId);
        CS.tl.transitionTarget = { a: target.a.id, b: target.b.id };
        CS.toast(CS.transition(typeId).name + " added");
        CS.props.showTransition(target.a.id, target.b.id);
        CS.play.seek(Math.max(0, target.t - 1));
    };
})();

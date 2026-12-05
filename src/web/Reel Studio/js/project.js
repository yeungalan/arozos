/*
    Reel Studio - project model

    A project is plain JSON: tracks (top to bottom, visual tracks before
    audio tracks), items placed on tracks, media records, transitions
    between adjacent items and captions. Every change goes through
    RS.P.change(label, fn) so it can be undone. Selection, clipboard and
    groups live here as well.
*/
(function () {
    var P = RS.P = {
        project: null,
        sel: [],
        clipboard: null,
        history: [],
        future: [],
        dirty: false,
        snap: true,
        MAX_HISTORY: 120
    };

    var VISUAL = { video: 1, image: 1, text: 1, shape: 1, generated: 1 };
    P.isVisual = function (it) {
        if (it.type === "generated") { return !/^(music|sfx):/.test(it.gen || ""); }
        return !!VISUAL[it.type];
    };
    P.hasAudio = function (it) {
        if (it.type === "audio" || it.type === "tts") { return true; }
        if (it.type === "generated") { return /^(music|sfx):/.test(it.gen || ""); }
        if (it.type === "video") {
            var m = P.media(it.mediaId);
            return !!(m && m.hasAudio !== false) && !it.audioDetached;
        }
        return false;
    };
    P.trackKindFor = function (it) { return P.isVisual(it) ? "visual" : "audio"; };

    /* ---------- creation ---------- */
    P.blank = function (name, aspectId) {
        var a = RS.aspect(aspectId || "16:9");
        return {
            version: 1,
            app: "Reel Studio",
            name: name || "My video",
            aspect: a.id,
            width: a.w,
            height: a.h,
            background: "#000000",
            fps: 30,
            media: [],
            tracks: [],
            items: [],
            transitions: [],
            captions: { enabled: false, segments: [], style: { size: 34, color: "#ffffff", bg: "rgba(0,0,0,0.6)", position: "bottom", font: "Inter" } },
            created: Date.now(),
            modified: Date.now()
        };
    };

    P.defaults = function (type) {
        return {
            id: RS.uid("it"),
            type: type,
            trackId: null,
            name: "",
            start: 0,
            duration: 5,
            in: 0,
            speed: 1,
            volume: 1,
            fadeIn: 0,
            fadeOut: 0,
            denoise: false,
            transform: { x: 0.5, y: 0.5, w: 1, h: 1, rot: 0, flipH: false, flipV: false, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: "fit", auto: true },
            opacity: 1,
            blend: "Normal",
            adjust: { exposure: 0, contrast: 0, saturation: 0, temperature: 0 },
            filter: "none",
            filterAmount: 1,
            effect: { id: "none", speed: 1, intensity: 0.5, reverse: false, position: 4, keycolor: "#00d000", threshold: 0.35, removeWhite: false },
            animIn: { type: "none", duration: 0.8 },
            animOut: { type: "none", duration: 0.8 },
            groupId: null
        };
    };

    /* ---------- lookups ---------- */
    P.item = function (id) {
        var items = P.project ? P.project.items : [];
        for (var i = 0; i < items.length; i++) { if (items[i].id === id) { return items[i]; } }
        return null;
    };
    P.media = function (id) {
        var ms = P.project ? P.project.media : [];
        for (var i = 0; i < ms.length; i++) { if (ms[i].id === id) { return ms[i]; } }
        return null;
    };
    P.track = function (id) {
        var ts = P.project ? P.project.tracks : [];
        for (var i = 0; i < ts.length; i++) { if (ts[i].id === id) { return ts[i]; } }
        return null;
    };
    P.trackIndex = function (id) {
        var ts = P.project.tracks;
        for (var i = 0; i < ts.length; i++) { if (ts[i].id === id) { return i; } }
        return -1;
    };
    P.itemsOn = function (trackId) {
        return P.project.items.filter(function (it) { return it.trackId === trackId; }).sort(function (a, b) { return a.start - b.start; });
    };
    P.end = function (it) { return it.start + it.duration; };
    P.duration = function () {
        var d = 0;
        (P.project ? P.project.items : []).forEach(function (it) { d = Math.max(d, it.start + it.duration); });
        return d;
    };
    P.visualTracks = function () { return P.project.tracks.filter(function (t) { return t.kind === "visual"; }); };
    P.audioTracks = function () { return P.project.tracks.filter(function (t) { return t.kind === "audio"; }); };
    P.selected = function () { return P.sel.map(P.item).filter(Boolean); };
    P.mediaUseCount = function (mediaId) {
        return P.project.items.filter(function (it) { return it.mediaId === mediaId; }).length;
    };
    /* Source length available to an item (seconds of source), Infinity for stills */
    P.sourceLength = function (it) {
        if (it.type === "video" || it.type === "audio" || it.type === "tts") {
            var m = P.media(it.mediaId);
            return m && m.duration ? m.duration : Infinity;
        }
        if (it.type === "generated" && /^(music|sfx):/.test(it.gen || "")) {
            var rt = RS.assets && RS.assets.genDuration ? RS.assets.genDuration(it.gen) : 0;
            return rt || Infinity;
        }
        return Infinity;
    };

    /* ---------- history ---------- */
    function snapshot() { return JSON.stringify(P.project); }
    P.checkpoint = snapshot;
    P.pushHistory = function (snap, label) {
        if (snap === snapshot()) { return false; }
        //Colour pickers fire continuously: one undo step per gesture
        var now = Date.now(), last = P._lastPush;
        if (last && last.label === label && /colou?r/i.test(label || "") && now - last.time < 700 && P.history.length) {
            last.time = now;
            P.future = [];
            P.touch();
            return true;
        }
        P._lastPush = { label: label, time: now };
        P.history.push({ s: snap, label: label || "" });
        if (P.history.length > P.MAX_HISTORY) { P.history.shift(); }
        P.future = [];
        P.touch();
        return true;
    };
    P.touch = function () {
        P.project.modified = Date.now();
        P.dirty = true;
        RS.bus.emit("project:changed");
    };
    P.change = function (label, fn) {
        var snap = snapshot();
        var r = fn();
        P.normalize();
        if (P.pushHistory(snap, label)) {
            RS.bus.emit("history");
        }
        return r;
    };
    function restore(s) {
        var sel = P.sel.slice();
        P.project = JSON.parse(s);
        P.sel = sel.filter(function (id) { return !!P.item(id); });
        P.touch();
        RS.bus.emit("project:restored");
        RS.bus.emit("selection");
        RS.bus.emit("history");
    }
    P.undo = function () {
        if (!P.history.length) { return false; }
        var h = P.history.pop();
        P.future.push({ s: snapshot(), label: h.label });
        restore(h.s);
        RS.toast("Undo" + (h.label ? ": " + h.label : ""), { time: 1400 });
        return true;
    };
    P.redo = function () {
        if (!P.future.length) { return false; }
        var h = P.future.pop();
        P.history.push({ s: snapshot(), label: h.label });
        restore(h.s);
        RS.toast("Redo" + (h.label ? ": " + h.label : ""), { time: 1400 });
        return true;
    };

    P.load = function (proj) {
        //Fill fields added in later versions
        var b = P.blank(proj.name, proj.aspect);
        Object.keys(b).forEach(function (k) { if (proj[k] === undefined) { proj[k] = b[k]; } });
        proj.items.forEach(function (it) {
            var d = P.defaults(it.type);
            Object.keys(d).forEach(function (k) {
                if (it[k] === undefined) { it[k] = d[k]; }
                else if (d[k] && typeof d[k] === "object" && !Array.isArray(d[k])) {
                    Object.keys(d[k]).forEach(function (kk) { if (it[k][kk] === undefined) { it[k][kk] = d[k][kk]; } });
                }
            });
        });
        P.project = proj;
        P.sel = [];
        P.history = [];
        P.future = [];
        P.dirty = false;
        P.normalize();
        RS.bus.emit("project:loaded");
        RS.bus.emit("selection");
        RS.bus.emit("history");
    };

    /* ---------- invariants ---------- */
    P.normalize = function () {
        var pr = P.project;
        //Remove tracks without items, keep visual tracks above audio tracks
        var used = {};
        pr.items.forEach(function (it) { used[it.trackId] = true; });
        pr.tracks = pr.tracks.filter(function (t) { return used[t.id]; });
        var vis = pr.tracks.filter(function (t) { return t.kind === "visual"; });
        var aud = pr.tracks.filter(function (t) { return t.kind === "audio"; });
        pr.tracks = vis.concat(aud);
        //Items must reference a track of the right kind
        pr.items.forEach(function (it) {
            var t = P.track(it.trackId);
            if (!t || t.kind !== P.trackKindFor(it)) {
                it.trackId = P.newTrack(P.trackKindFor(it), "top").id;
            }
            if (it.start < 0) { it.start = 0; }
            if (it.duration < 0.04) { it.duration = 0.04; }
        });
        //Drop transitions whose clips are no longer adjacent
        pr.transitions = pr.transitions.filter(function (tr) {
            var a = P.item(tr.fromId), b = P.item(tr.toId);
            if (!a || !b || a.trackId !== b.trackId) { return false; }
            if (Math.abs(P.end(a) - b.start) > 0.02) { return false; }
            var maxD = Math.min(a.duration, b.duration);
            if (tr.duration > maxD) { tr.duration = Math.max(0.1, maxD); }
            return true;
        });
        //Selection only holds live items
        P.sel = P.sel.filter(function (id) { return !!P.item(id); });
    };

    P.newTrack = function (kind, where, refTrackId) {
        var t = { id: RS.uid("tr"), kind: kind };
        var ts = P.project.tracks;
        if (where === "top") {
            if (kind === "visual") { ts.unshift(t); }
            else {
                var firstAudio = ts.findIndex(function (x) { return x.kind === "audio"; });
                ts.splice(firstAudio < 0 ? ts.length : firstAudio, 0, t);
            }
        } else if (where === "above" && refTrackId) {
            ts.splice(Math.max(0, P.trackIndex(refTrackId)), 0, t);
        } else if (where === "below" && refTrackId) {
            ts.splice(P.trackIndex(refTrackId) + 1, 0, t);
        } else {
            //bottom of its kind
            if (kind === "visual") {
                var lastVis = -1;
                ts.forEach(function (x, i) { if (x.kind === "visual") { lastVis = i; } });
                ts.splice(lastVis + 1, 0, t);
            } else { ts.push(t); }
        }
        return t;
    };

    function overlaps(trackId, start, end, ignore) {
        return P.project.items.some(function (it) {
            if (it.trackId !== trackId || (ignore && ignore[it.id])) { return false; }
            return start < it.start + it.duration - 0.0005 && end > it.start + 0.0005;
        });
    }
    P.overlaps = overlaps;

    /* Find a free spot: same track if free, otherwise a new track */
    P.place = function (it, trackId, start, where) {
        it.start = Math.max(0, start);
        var kind = P.trackKindFor(it);
        var t = trackId ? P.track(trackId) : null;
        if (t && t.kind === kind && !overlaps(t.id, it.start, it.start + it.duration, { })) {
            it.trackId = t.id;
            return it;
        }
        it.trackId = P.newTrack(kind, where || (t ? "above" : "top"), t && t.kind === kind ? t.id : null).id;
        return it;
    };

    /* ---------- item factories ---------- */
    P.fitTransform = function (mw, mh, mode) {
        var pr = P.project;
        var sa = pr.width / pr.height, ma = (mw && mh) ? mw / mh : sa;
        var w = 1, h = 1;
        if (mode === "fill") {
            if (ma > sa) { h = 1; w = ma / sa; } else { w = 1; h = sa / ma; }
        } else if (ma > sa) { w = 1; h = sa / ma; } else { h = 1; w = ma / sa; }
        return { x: 0.5, y: 0.5, w: w, h: h };
    };

    P.makeMediaItem = function (m) {
        var it = P.defaults(m.kind === "audio" ? "audio" : (m.kind === "image" ? "image" : "video"));
        it.mediaId = m.id;
        it.name = m.name;
        it.duration = m.kind === "image" ? 5 : (m.duration || 5);
        if (m.kind !== "audio") { Object.assign(it.transform, P.fitTransform(m.width, m.height, "fit")); }
        return it;
    };

    P.makeTextItem = function (styleId, text, extra) {
        var st = RS.textStyle(styleId || "plain");
        var it = P.defaults("text");
        var content = text || (st.group === "plain" ? "Add your text here" : (st.group === "title" ? st.sample : st.sample));
        it.text = {
            content: content,
            style: st.id,
            font: st.font,
            weight: st.weight,
            size: Math.round(st.size / 2.5),
            align: "center",
            bold: st.weight >= 700,
            italic: false,
            color: st.color || "#ffffff",
            outline: st.outline ? RS.clone(st.outline) : null,
            shadow: st.shadow ? RS.clone(st.shadow) : null,
            bg: st.bg ? RS.clone(st.bg) : null,
            gradient: st.gradient ? st.gradient.slice() : null,
            glow: st.glow ? RS.clone(st.glow) : null,
            stripes: !!st.stripes,
            upper: !!st.upper,
            title: st.title || null,
            letterSpacing: 0,
            lineHeight: 1.15
        };
        if (st.id === "plain") { it.text.size = 36; it.text.weight = 700; }
        it.name = content;
        it.duration = 5;
        it.transform = Object.assign(it.transform, { x: 0.5, y: 0.5, w: 0.6, h: 0.2, auto: false });
        if (extra) { Object.keys(extra).forEach(function (k) { it[k] = extra[k]; }); }
        return it;
    };

    P.makeShapeItem = function (shapeId) {
        var sh = RS.shape(shapeId);
        var it = P.defaults("shape");
        var pr = P.project;
        var h = 0.4, w = h * sh.aspect * pr.height / pr.width;
        if (w > 0.8) { w = 0.8; h = w / sh.aspect * pr.width / pr.height; }
        it.shape = {
            shapeId: sh.id,
            mode: sh.mode === "outline" || sh.mode === "stroke" ? "outline" : "fill",
            fill: "#ffe400",
            outline: "#ffffff",
            outlineWidth: sh.mode === "stroke" ? 6 : 4,
            gradient: null
        };
        if (sh.mode === "outline" || sh.mode === "stroke") { it.shape.outline = "#ffffff"; }
        if (sh.collection === "Basic" && sh.name === "Rectangle") { it.shape.fill = "#7a7d8e"; }
        it.name = sh.name;
        it.duration = 5;
        it.transform = Object.assign(it.transform, { x: 0.5, y: 0.5, w: w, h: h, auto: false });
        return it;
    };

    P.makeGeneratedItem = function (libId) {
        var li = RS.libraryItem(libId);
        var it = P.defaults("generated");
        it.gen = libId;
        it.name = li ? li.name : libId;
        if (li && (li.kind === "music" || li.kind === "sfx")) {
            it.duration = RS.assets.genDuration(libId) || (li.dur || 3);
            return it;
        }
        if (li && li.kind === "annotation") {
            var sh = RS.shape(li.shape);
            it.type = "shape";
            it.gen = null;
            it.shape = { shapeId: sh.id, mode: "outline", fill: "#ffffff", outline: "#ff3b3b", outlineWidth: 8, gradient: null, draw: true };
            it.animIn = { type: "fill-colour", duration: 0.8 };
            var pr = P.project, h2 = 0.35;
            it.transform = Object.assign(it.transform, { w: Math.min(0.8, h2 * sh.aspect * pr.height / pr.width), h: h2, auto: false });
            it.duration = 4;
            return it;
        }
        it.duration = li && li.kind === "sticker" ? 4 : 8;
        if (li && li.kind === "sticker") {
            var pr2 = P.project, sh2 = 0.28;
            it.transform = Object.assign(it.transform, { x: 0.78, y: 0.72, w: sh2 * pr2.height / pr2.width * (li.style === "subscribe" || li.style === "news" ? 2.6 : 1), h: sh2, auto: false });
        } else {
            it.transform = Object.assign(it.transform, { x: 0.5, y: 0.5, w: 1, h: 1, fit: "fill", auto: true });
        }
        return it;
    };

    /* ---------- adding ---------- */
    /* Appends a media item at the end of the lowest visual track (or audio track) */
    P.appendMedia = function (m, at) {
        return P.change("Add media", function () {
            var it = P.makeMediaItem(m);
            var kind = P.trackKindFor(it);
            var tracks = kind === "visual" ? P.visualTracks() : P.audioTracks();
            var track = kind === "visual" ? tracks[tracks.length - 1] : tracks[0];
            if (at !== undefined && at !== null) {
                P.place(it, track ? track.id : null, at, "top");
            } else if (track) {
                var items = P.itemsOn(track.id), last = items.length ? P.end(items[items.length - 1]) : 0;
                it.start = last;
                it.trackId = track.id;
            } else {
                it.start = 0;
                it.trackId = P.newTrack(kind, "bottom").id;
            }
            P.project.items.push(it);
            P.sel = [it.id];
            return it;
        });
    };

    /* Adds an overlay style item (text, shape, sticker, audio) at the playhead on a new or free track */
    P.addAtPlayhead = function (it, label) {
        return P.change(label || "Add item", function () {
            var t = RS.play ? RS.play.time : 0;
            var dur = P.duration();
            if (t >= dur - 0.05 && dur > 0 && P.isVisual(it)) { t = 0; }
            var kind = P.trackKindFor(it);
            //Try the top track of that kind first
            var tracks = kind === "visual" ? P.visualTracks() : P.audioTracks();
            var target = null;
            if (it.type !== "generated" || !/^background:/.test(it.gen || "")) {
                for (var i = 0; i < tracks.length; i++) {
                    if (!overlaps(tracks[i].id, t, t + it.duration)) {
                        //Only reuse a track that already holds the same family of item
                        var fam = P.itemsOn(tracks[i].id)[0];
                        if (fam && family(fam) === family(it)) { target = tracks[i]; break; }
                    }
                }
            }
            it.start = t;
            if (target) { it.trackId = target.id; }
            else if (/^background:/.test(it.gen || "")) { it.trackId = P.newTrack("visual", "bottom").id; }
            else { it.trackId = P.newTrack(kind, kind === "visual" ? "top" : "bottom").id; }
            P.project.items.push(it);
            P.sel = [it.id];
            return it;
        });
    };
    function family(it) {
        if (it.type === "text") { return "text"; }
        if (it.type === "shape") { return "shape"; }
        if (it.type === "video" || it.type === "image") { return "media"; }
        if (it.type === "generated") { return (it.gen || "").split(":")[0]; }
        return it.type;
    }

    P.addMediaRecord = function (rec) {
        //Not an undoable change: media records are the library of the project
        rec.id = rec.id || RS.uid("m");
        P.project.media.push(rec);
        P.touch();
        RS.bus.emit("media:changed");
        return rec;
    };
    P.removeMedia = function (ids) {
        var set = {};
        ids.forEach(function (id) { set[id] = true; });
        P.change("Delete media", function () {
            P.project.items = P.project.items.filter(function (it) { return !set[it.mediaId]; });
            P.project.media = P.project.media.filter(function (m) { return !set[m.id]; });
        });
        RS.bus.emit("media:changed");
    };

    /* ---------- selection ---------- */
    function expandGroups(ids) {
        var out = {}, groups = {};
        ids.forEach(function (id) {
            out[id] = true;
            var it = P.item(id);
            if (it && it.groupId) { groups[it.groupId] = true; }
        });
        P.project.items.forEach(function (it) { if (it.groupId && groups[it.groupId]) { out[it.id] = true; } });
        return Object.keys(out);
    }
    P.select = function (ids, additive) {
        ids = expandGroups(ids || []);
        if (additive) {
            var cur = {};
            P.sel.forEach(function (id) { cur[id] = true; });
            var allIn = ids.every(function (id) { return cur[id]; });
            if (allIn) { ids.forEach(function (id) { delete cur[id]; }); }
            else { ids.forEach(function (id) { cur[id] = true; }); }
            P.sel = Object.keys(cur);
        } else {
            P.sel = ids;
        }
        RS.bus.emit("selection");
    };
    P.selectAll = function () { P.select(P.project.items.map(function (it) { return it.id; })); };
    P.deselect = function () { if (P.sel.length) { P.sel = []; RS.bus.emit("selection"); } };
    P.isSelected = function (id) { return P.sel.indexOf(id) >= 0; };

    /* ---------- editing operations ---------- */
    P.deleteSelected = function () {
        if (!P.sel.length) { return false; }
        var set = {};
        P.sel.forEach(function (id) { set[id] = true; });
        var n = P.sel.length;
        P.change(n > 1 ? "Delete items" : "Delete item", function () {
            P.project.items = P.project.items.filter(function (it) { return !set[it.id]; });
            P.sel = [];
        });
        RS.bus.emit("selection");
        return true;
    };

    function splitItem(it, t) {
        if (t <= it.start + 0.04 || t >= P.end(it) - 0.04) { return null; }
        var b = RS.clone(it);
        b.id = RS.uid("it");
        var leftDur = t - it.start;
        b.start = t;
        b.duration = it.duration - leftDur;
        b.in = it.in + leftDur * (it.speed || 1);
        it.duration = leftDur;
        //Fades and out animations stay at the outer edges
        b.fadeIn = 0; it.fadeOut = 0;
        b.animIn = { type: "none", duration: it.animIn.duration };
        it.animOut = { type: "none", duration: it.animOut.duration };
        //Typed text keeps the same content, so the title animation continues
        if (b.type === "text") { b.textOffset = (it.textOffset || 0) + leftDur; }
        //Transitions leaving the original now leave the right part
        P.project.transitions.forEach(function (tr) { if (tr.fromId === it.id) { tr.fromId = b.id; } });
        P.project.items.push(b);
        return b;
    }
    P.split = function (t, ids) {
        t = t === undefined ? RS.play.time : t;
        var targets = (ids && ids.length ? ids.map(P.item).filter(Boolean) : null);
        if (!targets || !targets.length) {
            targets = P.project.items.filter(function (it) { return t > it.start + 0.04 && t < P.end(it) - 0.04; });
            //Prefer the selection if it is under the playhead
            var selUnder = P.selected().filter(function (it) { return t > it.start + 0.04 && t < P.end(it) - 0.04; });
            if (selUnder.length) { targets = selUnder; }
        } else {
            targets = targets.filter(function (it) { return t > it.start + 0.04 && t < P.end(it) - 0.04; });
        }
        if (!targets.length) { RS.toast("Move the seeker over an item to split it"); return false; }
        var newSel = [];
        P.change("Split", function () {
            targets.forEach(function (it) {
                var b = splitItem(it, t);
                if (b) { newSel.push(b.id); }
            });
        });
        P.select(newSel.length ? newSel : []);
        return true;
    };

    P.cutSelected = function () {
        if (!P.sel.length) { return false; }
        P.copySelected();
        P.deleteSelected();
        return true;
    };
    P.copySelected = function () {
        var items = P.selected();
        if (!items.length) { return false; }
        var minStart = Math.min.apply(null, items.map(function (it) { return it.start; }));
        P.clipboard = {
            items: RS.clone(items).map(function (it) { it.start -= minStart; return it; }),
            media: RS.clone(P.project.media.filter(function (m) { return items.some(function (it) { return it.mediaId === m.id; }); }))
        };
        try { localStorage.setItem("reelstudio.clipboard", JSON.stringify(P.clipboard)); } catch (e) { /* storage full or blocked */ }
        RS.toast(items.length > 1 ? items.length + " items copied" : "Item copied", { time: 1400 });
        return true;
    };
    P.paste = function (at) {
        var cb = P.clipboard;
        if (!cb) {
            try { cb = JSON.parse(localStorage.getItem("reelstudio.clipboard") || "null"); } catch (e) { cb = null; }
        }
        if (!cb || !cb.items || !cb.items.length) { RS.toast("Nothing to paste"); return false; }
        var t = at === undefined ? RS.play.time : at;
        var newIds = [];
        P.change("Paste", function () {
            //Media copied from another project
            (cb.media || []).forEach(function (m) { if (!P.media(m.id)) { P.project.media.push(RS.clone(m)); } });
            var groupMap = {}, trackMap = {};
            cb.items.forEach(function (src) {
                var it = RS.clone(src);
                it.id = RS.uid("it");
                if (it.groupId) { groupMap[it.groupId] = groupMap[it.groupId] || RS.uid("g"); it.groupId = groupMap[it.groupId]; }
                var start = t + src.start;
                var tid = trackMap[src.trackId] || src.trackId;
                var tr = P.track(tid);
                if (tr && !overlaps(tr.id, start, start + it.duration)) {
                    it.trackId = tr.id;
                    it.start = start;
                } else {
                    P.place(it, null, start, "top");
                    trackMap[src.trackId] = it.trackId;
                }
                P.project.items.push(it);
                newIds.push(it.id);
            });
        });
        RS.bus.emit("media:changed");
        P.select(newIds);
        return true;
    };
    P.duplicateSelected = function () {
        var items = P.selected();
        if (!items.length) { return false; }
        var minStart = Math.min.apply(null, items.map(function (it) { return it.start; }));
        var maxEnd = Math.max.apply(null, items.map(P.end));
        var newIds = [];
        P.change("Duplicate", function () {
            var groupMap = {}, trackMap = {};
            items.forEach(function (src) {
                var it = RS.clone(src);
                it.id = RS.uid("it");
                if (it.groupId) { groupMap[it.groupId] = groupMap[it.groupId] || RS.uid("g"); it.groupId = groupMap[it.groupId]; }
                var start = maxEnd + (src.start - minStart);
                var tid = trackMap[src.trackId] || src.trackId;
                if (!overlaps(tid, start, start + it.duration)) { it.trackId = tid; it.start = start; }
                else { P.place(it, null, start, "top"); trackMap[src.trackId] = it.trackId; }
                P.project.items.push(it);
                newIds.push(it.id);
            });
        });
        P.select(newIds);
        return true;
    };

    P.group = function () {
        var items = P.selected();
        if (items.length < 2) { RS.toast("Select two or more items to group them"); return false; }
        var g = RS.uid("g");
        P.change("Group", function () { items.forEach(function (it) { it.groupId = g; }); });
        RS.toast("Items grouped", { time: 1400 });
        RS.bus.emit("selection");
        return true;
    };
    P.ungroup = function () {
        var items = P.selected().filter(function (it) { return it.groupId; });
        if (!items.length) { RS.toast("The selection holds no group"); return false; }
        P.change("Ungroup", function () { items.forEach(function (it) { it.groupId = null; }); });
        RS.toast("Items ungrouped", { time: 1400 });
        RS.bus.emit("selection");
        return true;
    };

    /* Move items by dt seconds and dTrack tracks (positive = down). Returns false when blocked. */
    P.canMove = function (items, dt, trackFor) {
        var ignore = {};
        items.forEach(function (it) { ignore[it.id] = true; });
        for (var i = 0; i < items.length; i++) {
            var it = items[i], s = it.start + dt;
            if (s < -0.0005) { return false; }
            var tid = trackFor ? trackFor(it) : it.trackId;
            if (!tid) { continue; }
            if (overlaps(tid, s, s + it.duration, ignore)) { return false; }
        }
        return true;
    };
    P.nudge = function (dt, label) {
        var items = P.selected();
        if (!items.length) { return false; }
        var minStart = Math.min.apply(null, items.map(function (it) { return it.start; }));
        if (minStart + dt < 0) { dt = -minStart; }
        if (Math.abs(dt) < 1e-6) { return false; }
        if (!P.canMove(items, dt)) {
            //Jump over a neighbour: find the next free slot in the direction of travel
            var it0 = items[0];
            var others = P.itemsOn(it0.trackId).filter(function (o) { return !P.isSelected(o.id); });
            var target = null;
            if (items.length === 1) {
                if (dt > 0) {
                    var blocker = others.filter(function (o) { return o.start >= it0.start; })[0];
                    if (blocker) { target = P.end(blocker); }
                } else {
                    var before = others.filter(function (o) { return P.end(o) <= it0.start + 1e-6; }).pop();
                    if (before) { target = before.start - it0.duration; }
                }
            }
            if (target === null || target < 0 || overlaps(it0.trackId, target, target + it0.duration, { [it0.id]: true })) { return false; }
            dt = target - it0.start;
        }
        P.change(label || "Move", function () { items.forEach(function (it) { it.start = Math.max(0, it.start + dt); }); });
        return true;
    };
    P.moveTrack = function (dir) {
        var items = P.selected();
        if (!items.length) { return false; }
        var moved = false;
        P.change("Move to another track", function () {
            items.forEach(function (it) {
                var idx = P.trackIndex(it.trackId);
                var kind = P.track(it.trackId).kind;
                var j = idx + dir;
                var ts = P.project.tracks;
                while (j >= 0 && j < ts.length && ts[j].kind === kind) {
                    if (!overlaps(ts[j].id, it.start, P.end(it), { [it.id]: true })) {
                        it.trackId = ts[j].id; moved = true; return;
                    }
                    j += dir;
                }
                //No room: open a new track beyond the last one of this kind
                if (P.itemsOn(it.trackId).length > 1) {
                    var nt = P.newTrack(kind, dir < 0 ? "above" : "below", it.trackId);
                    it.trackId = nt.id;
                    moved = true;
                }
            });
        });
        return moved;
    };

    P.trim = function (it, edge, dt) {
        //edge "start" or "end"; dt seconds on the timeline (positive = later)
        var src = P.sourceLength(it), speed = it.speed || 1;
        var ignore = {};
        ignore[it.id] = true;
        var others = P.itemsOn(it.trackId).filter(function (o) { return o.id !== it.id; });
        if (edge === "start") {
            var minStart = 0;
            others.forEach(function (o) { if (P.end(o) <= it.start + 1e-6) { minStart = Math.max(minStart, P.end(o)); } });
            var ns = RS.clamp(it.start + dt, minStart, P.end(it) - 0.1);
            var nin = it.in + (ns - it.start) * speed;
            if (nin < 0) { ns -= nin / speed; nin = 0; }
            it.duration = P.end(it) - ns;
            it.start = ns;
            it.in = nin;
        } else {
            var maxEnd = Infinity;
            others.forEach(function (o) { if (o.start >= P.end(it) - 1e-6) { maxEnd = Math.min(maxEnd, o.start); } });
            var ne = RS.clamp(P.end(it) + dt, it.start + 0.1, maxEnd);
            if (isFinite(src)) { ne = Math.min(ne, it.start + (src - it.in) / speed); }
            it.duration = Math.max(0.1, ne - it.start);
        }
    };
    P.trimSelected = function (edge, dt) {
        var items = P.selected();
        if (items.length !== 1) { return false; }
        P.change("Trim", function () { P.trim(items[0], edge, dt); });
        return true;
    };

    P.setSpeed = function (it, speed) {
        speed = RS.clamp(speed, 0.1, 16);
        var srcDur = it.duration * (it.speed || 1);
        it.speed = speed;
        var nd = srcDur / speed;
        //Do not run into the next item on the track
        var next = P.itemsOn(it.trackId).filter(function (o) { return o.start >= P.end(it) - 1e-6 && o.id !== it.id; })[0];
        if (next && it.start + nd > next.start) {
            //Push following items on the same track to make room
            var push = it.start + nd - next.start;
            P.itemsOn(it.trackId).forEach(function (o) { if (o.start >= next.start) { o.start += push; } });
        }
        it.duration = nd;
    };

    P.detachAudio = function (it) {
        if (!it || it.type !== "video") { return null; }
        var m = P.media(it.mediaId);
        if (!m || m.hasAudio === false) { RS.toast("This clip has no audio"); return null; }
        return P.change("Detach audio", function () {
            var a = P.defaults("audio");
            a.mediaId = it.mediaId;
            a.name = it.name;
            a.start = it.start;
            a.duration = it.duration;
            a.in = it.in;
            a.speed = it.speed;
            a.volume = it.volume;
            a.fadeIn = it.fadeIn;
            a.fadeOut = it.fadeOut;
            a.denoise = it.denoise;
            a.fromVideo = true;
            a.trackId = P.newTrack("audio", "top").id;
            it.audioDetached = true;
            it.volume = 0;
            P.project.items.push(a);
            return a;
        });
    };

    /* ---------- gaps ---------- */
    /* Time ranges with no visual item before the end of the video */
    P.gaps = function () {
        var vis = P.project.items.filter(P.isVisual).map(function (it) { return [it.start, P.end(it)]; }).sort(function (a, b) { return a[0] - b[0]; });
        var total = P.duration(), gaps = [], cur = 0;
        vis.forEach(function (r) {
            if (r[0] > cur + 0.05) { gaps.push({ start: cur, end: r[0] }); }
            cur = Math.max(cur, r[1]);
        });
        if (total > cur + 0.05 && vis.length) { gaps.push({ start: cur, end: total }); }
        return gaps;
    };
    function removeGap(g) {
        var len = g.end - g.start;
        P.project.items.forEach(function (it) {
            if (it.start >= g.end - 0.001) { it.start -= len; }
            else if (!P.isVisual(it) && it.start < g.end && P.end(it) > g.start && it.start >= g.start) { it.start = g.start; }
        });
    }
    P.deleteGap = function (g) {
        P.change("Delete gap", function () { removeGap(g); });
        RS.toast("Gap deleted", { time: 1600 });
    };
    P.deleteAllGaps = function () {
        var gaps = P.gaps();
        if (!gaps.length) { return 0; }
        P.change("Delete all visual gaps", function () {
            //Remove from the last gap backwards so earlier ranges stay valid
            gaps.reverse().forEach(removeGap);
        });
        return gaps.length;
    };
    /* Gaps between items on one track (shown as hatching in the track) */
    P.trackGaps = function (trackId) {
        var items = P.itemsOn(trackId), out = [], cur = 0;
        items.forEach(function (it) {
            if (it.start > cur + 0.05) { out.push({ start: cur, end: it.start, trackId: trackId }); }
            cur = Math.max(cur, P.end(it));
        });
        return out;
    };
    P.deleteTrackGap = function (g) {
        P.change("Delete gap", function () {
            var len = g.end - g.start;
            P.itemsOn(g.trackId).forEach(function (it) { if (it.start >= g.end - 0.001) { it.start -= len; } });
        });
    };

    /* ---------- transitions ---------- */
    P.transitionBetween = function (aId, bId) {
        return P.project.transitions.filter(function (t) { return t.fromId === aId && t.toId === bId; })[0] || null;
    };
    P.adjacentPairs = function () {
        var pairs = [];
        P.visualTracks().forEach(function (t) {
            var items = P.itemsOn(t.id);
            for (var i = 0; i + 1 < items.length; i++) {
                if (Math.abs(P.end(items[i]) - items[i + 1].start) < 0.02 && (items[i].type === "video" || items[i].type === "image" || items[i].type === "generated") &&
                    (items[i + 1].type === "video" || items[i + 1].type === "image" || items[i + 1].type === "generated")) {
                    pairs.push({ a: items[i], b: items[i + 1], t: items[i + 1].start, trackId: t.id });
                }
            }
        });
        return pairs;
    };
    P.setTransition = function (a, b, type, duration) {
        P.change(type ? "Add transition" : "Remove transition", function () {
            P.project.transitions = P.project.transitions.filter(function (t) { return !(t.fromId === a.id && t.toId === b.id); });
            if (type) {
                P.project.transitions.push({ id: RS.uid("tx"), fromId: a.id, toId: b.id, type: type, duration: duration || Math.min(1, a.duration / 2, b.duration / 2) });
            }
        });
    };

    /* ---------- aspect ratio ---------- */
    P.setAspect = function (id) {
        var a = RS.aspect(id);
        P.change("Change aspect ratio", function () {
            var pr = P.project;
            var oldW = pr.width, oldH = pr.height;
            pr.aspect = a.id; pr.width = a.w; pr.height = a.h;
            pr.items.forEach(function (it) {
                if (!P.isVisual(it)) { return; }
                var tf = it.transform;
                if (tf.auto && (it.type === "video" || it.type === "image")) {
                    var m = P.media(it.mediaId);
                    Object.assign(tf, P.fitTransform(m && m.width, m && m.height, tf.fit));
                } else if (tf.auto && it.type === "generated") {
                    tf.w = 1; tf.h = 1;
                } else {
                    //Keep the item's pixel aspect: rescale width by the change of frame aspect
                    var k = (oldW / oldH) / (a.w / a.h);
                    tf.w = tf.w * k;
                    if (tf.w > 1.2 && it.type !== "text") { var s = 1.2 / tf.w; tf.w *= s; tf.h *= s; }
                }
            });
        });
        RS.bus.emit("aspect");
    };

    /* ---------- serialization ---------- */
    P.serialize = function () {
        var pr = RS.clone(P.project);
        //Blob URLs do not survive a reload; keep the drive path only
        pr.media.forEach(function (m) { if (m.src && m.src.indexOf("blob:") === 0) { delete m.src; } });
        return JSON.stringify(pr);
    };
})();

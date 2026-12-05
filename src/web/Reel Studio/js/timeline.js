/*
    Reel Studio - timeline

    Ruler, tracks and clips. Clips show filmstrips (video), tiles
    (images, generated art) and waveforms (audio, from the WebAssembly
    peak finder). Clips are moved, trimmed, dragged between tracks or
    onto new tracks, with snapping to the seeker and to other clips.
    Gaps between visual clips are hatched and can be deleted, and a
    transition handle sits between touching clips.
*/
(function () {
    var TL = RS.tl = { pps: 40, LEFT: 16 };
    var scroll, content, tracksEl, ruler, rulerCanvas, playhead, selBand, rulerHover, marquee, snapLine, dropHint;
    var viewW = 0, dragging = null, autoFit = true;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    TL.init = function () {
        scroll = RS.$("#tlScroll");
        content = RS.$("#tlContent");
        tracksEl = RS.$("#tracks");
        ruler = RS.$("#ruler");
        rulerCanvas = RS.$("#rulerCanvas");
        playhead = RS.$("#playhead");
        selBand = RS.$("#selBand");
        rulerHover = RS.$("#rulerHover");
        marquee = RS.$("#marquee");
        snapLine = RS.$("#snapLine");
        dropHint = RS.$("#tlDrop");
        new ResizeObserver(function () { viewW = scroll.clientWidth; if (autoFit) { TL.zoomFit(true); } else { TL.render(); } }).observe(scroll);
        scroll.addEventListener("scroll", function () { drawRuler(); drawClipCanvases(); });
        scroll.addEventListener("wheel", onWheel, { passive: false });
        ruler.addEventListener("mousedown", onRulerDown);
        ruler.addEventListener("mousemove", function (ev) {
            var t = timeAt(ev.clientX);
            rulerHover.style.display = "block";
            rulerHover.style.left = xOf(t) + "px";
            rulerHover.textContent = RS.fmtTime(t);
        });
        ruler.addEventListener("mouseleave", function () { rulerHover.style.display = "none"; });
        playhead.querySelector(".knob").addEventListener("mousedown", onRulerDown);
        tracksEl.addEventListener("mousedown", onTracksDown);
        tracksEl.addEventListener("contextmenu", onContext);
        tracksEl.addEventListener("dblclick", function (ev) {
            var c = ev.target.closest(".clip");
            if (c) {
                var it = RS.P.item(c.dataset.id);
                if (it && it.type === "text") { RS.stage.startEdit(it); }
            }
        });
        setupDnD();
        RS.bus.on("project:changed", RS.debounce(TL.render, 16));
        RS.bus.on("project:loaded", function () { autoFit = true; TL.zoomFit(true); });
        RS.bus.on("project:restored", TL.render);
        RS.bus.on("media:changed", RS.debounce(TL.render, 50));
        //After the property panel has dropped the transition target of the old selection
        RS.bus.on("selection", function () { markSelection(); drawSelBand(); setTimeout(markTarget, 0); });
        RS.bus.on("time", function (t) { placePlayhead(t); if (RS.play.playing) { follow(t); } });
        RS.bus.on("thumbs", RS.debounce(drawClipCanvases, 40));
        RS.$("#btnZoomIn").addEventListener("click", function () { TL.zoom(1.5); });
        RS.$("#btnZoomOut").addEventListener("click", function () { TL.zoom(1 / 1.5); });
        RS.$("#btnZoomFit").addEventListener("click", function () { TL.zoomFit(); });
        initResizer();
    };

    function xOf(t) { return TL.LEFT + t * TL.pps; }
    function timeAt(clientX) {
        var r = scroll.getBoundingClientRect();
        return Math.max(0, (clientX - r.left + scroll.scrollLeft - TL.LEFT) / TL.pps);
    }
    TL.timeAt = timeAt;

    /* ---------- zoom ---------- */
    TL.setPPS = function (pps, anchorClientX) {
        pps = RS.clamp(pps, 1, 600);
        var r = scroll.getBoundingClientRect();
        var ax = anchorClientX === undefined ? (xOf(RS.play.time) - scroll.scrollLeft) : anchorClientX - r.left;
        var t = (ax + scroll.scrollLeft - TL.LEFT) / TL.pps;
        TL.pps = pps;
        TL.render();
        scroll.scrollLeft = Math.max(0, TL.LEFT + t * pps - ax);
        drawRuler();
        drawClipCanvases();
    };
    TL.zoom = function (k) { autoFit = false; TL.setPPS(TL.pps * k); };
    TL.zoomFit = function (silent) {
        autoFit = true;
        var d = Math.max(RS.P.duration(), 10);
        var w = (viewW || scroll.clientWidth) - TL.LEFT - 60;
        TL.pps = RS.clamp(w / d, 1, 600);
        TL.render();
        scroll.scrollLeft = 0;
        if (!silent) { RS.toast("Zoomed to fit", { time: 1000 }); }
    };

    function onWheel(ev) {
        if (ev.ctrlKey || ev.metaKey) {
            ev.preventDefault();
            autoFit = false;
            TL.setPPS(TL.pps * Math.pow(1.0015, -ev.deltaY), ev.clientX);
        } else if (ev.shiftKey && Math.abs(ev.deltaX) < Math.abs(ev.deltaY)) {
            ev.preventDefault();
            scroll.scrollLeft += ev.deltaY;
        }
    }

    /* ---------- ruler ---------- */
    var STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];
    function labelFor(t, step) {
        if (step < 1) {
            var m = Math.floor(t / 60), s = t - m * 60;
            return m + ":" + (s < 10 ? "0" : "") + s.toFixed(step < 0.5 ? 2 : 1);
        }
        if (t === 0) { return "0"; }
        return RS.fmtClock(t);
    }
    function drawRuler() {
        if (!rulerCanvas) { return; }
        var w = scroll.clientWidth, h = 30;
        rulerCanvas.width = Math.round(w * dpr);
        rulerCanvas.height = Math.round(h * dpr);
        rulerCanvas.style.width = w + "px";
        rulerCanvas.style.height = h + "px";
        rulerCanvas.style.left = scroll.scrollLeft + "px";
        var g = rulerCanvas.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        var step = STEPS[STEPS.length - 1];
        for (var i = 0; i < STEPS.length; i++) { if (STEPS[i] * TL.pps >= 64) { step = STEPS[i]; break; } }
        var sub = (step === 15 || step === 0.25) ? 3 : 5;
        var t0 = Math.max(0, (scroll.scrollLeft - TL.LEFT) / TL.pps), t1 = (scroll.scrollLeft + w - TL.LEFT) / TL.pps;
        var first = Math.floor(t0 / step) * step;
        g.font = "600 11px " + getComputedStyle(document.body).fontFamily;
        g.textAlign = "center";
        g.textBaseline = "middle";
        for (var t = first; t <= t1 + step; t += step) {
            var x = xOf(t) - scroll.scrollLeft;
            g.fillStyle = "#a3a1b3";
            g.fillText(labelFor(Math.round(t * 1000) / 1000, step), x + (t === 0 ? 2 : 0), 15);
            g.fillStyle = "#5c5a6c";
            for (var k = 1; k < sub; k++) {
                var xx = x + k * step / sub * TL.pps;
                g.beginPath(); g.arc(xx, 15, 1.4, 0, Math.PI * 2); g.fill();
            }
        }
        //Gaps in the ruler
        RS.P.gaps().forEach(function (gp) {
            var gx = xOf(gp.start) - scroll.scrollLeft, gw = (gp.end - gp.start) * TL.pps;
            g.save();
            g.beginPath(); g.rect(gx, 24, gw, 5); g.clip();
            g.strokeStyle = "rgba(255,255,255,0.35)";
            for (var s = gx - 10; s < gx + gw + 10; s += 5) { g.beginPath(); g.moveTo(s, 29); g.lineTo(s + 5, 24); g.stroke(); }
            g.restore();
        });
    }
    function placePlayhead(t) {
        var x = xOf(t);
        playhead.style.left = x + "px";
        playhead.style.height = content.offsetHeight + "px";
        var lab = RS.$("#timeLabel");
        if (lab) { lab.innerHTML = RS.fmtTime(t) + ' <span class="total">/ ' + RS.fmtTime(RS.P.duration()) + "</span>"; }
    }
    function follow(t) {
        var x = xOf(t);
        if (x > scroll.scrollLeft + scroll.clientWidth - 60) { scroll.scrollLeft = x - 80; }
        else if (x < scroll.scrollLeft) { scroll.scrollLeft = Math.max(0, x - 80); }
    }
    function drawSelBand() {
        var items = RS.P.selected();
        if (!items.length) { selBand.style.display = "none"; return; }
        var s = Math.min.apply(null, items.map(function (i) { return i.start; })), e = Math.max.apply(null, items.map(RS.P.end));
        selBand.style.display = "block";
        selBand.style.left = xOf(s) + "px";
        selBand.style.width = Math.max(2, (e - s) * TL.pps) + "px";
        var lab = selBand.querySelector("span");
        lab.textContent = RS.fmtDur(e - s);
        lab.style.display = (e - s) * TL.pps > 44 ? "block" : "none";
    }

    function onRulerDown(ev) {
        if (ev.button !== 0) { return; }
        ev.preventDefault();
        var wasPlaying = RS.play.playing;
        if (wasPlaying) { RS.play.pause(); }
        function at(e) { RS.play.seek(snapTime(timeAt(e.clientX), null, 8)); }
        at(ev);
        function mv(e) { at(e); }
        function up() {
            document.removeEventListener("mousemove", mv);
            document.removeEventListener("mouseup", up);
            snapLine.style.display = "none";
            if (wasPlaying) { RS.play.play(); }
        }
        document.addEventListener("mousemove", mv);
        document.addEventListener("mouseup", up);
    }

    /* ---------- tracks ---------- */
    function rowHeight(track) {
        if (!track) { return 40; }
        var items = RS.P.itemsOn(track.id);
        return items.some(function (it) { return it.type === "video" || it.type === "image" || (it.type === "generated" && /^background:/.test(it.gen)); }) ? 56 : 40;
    }
    TL.render = function () {
        if (!RS.P.project || !tracksEl) { return; }
        viewW = scroll.clientWidth;
        var dur = RS.P.duration();
        var width = Math.max(viewW, TL.LEFT + (dur + Math.max(20, viewW / TL.pps * 0.5)) * TL.pps);
        content.style.width = width + "px";
        tracksEl.innerHTML = "";
        var pr = RS.P.project;
        var addText = RS.el("div", { class: "track-add", dataset: { add: "text" }, html: RS.icon("text-t") + "<span>+ Add text</span>" });
        addText.addEventListener("click", function () { RS.panels.addText("plain"); });
        tracksEl.appendChild(addText);
        if (!pr.items.length) {
            var em = RS.el("div", { class: "track-empty", dataset: { empty: "1" }, html: RS.icon("upload") + "<span>Drag and drop media here</span>", style: { width: Math.max(200, viewW - 2) + "px" } });
            tracksEl.appendChild(em);
        }
        pr.tracks.forEach(function (tr) {
            var row = RS.el("div", { class: "track" + (rowHeight(tr) > 40 ? " visual-main" : ""), dataset: { track: tr.id, kind: tr.kind } });
            row.appendChild(RS.el("div", { class: "track-bg" }));
            if (tr.kind === "visual") {
                RS.P.trackGaps(tr.id).forEach(function (g) {
                    if ((g.end - g.start) * TL.pps < 8) { return; }
                    var gh = RS.el("div", { class: "gap-hatch", style: { left: xOf(g.start) + "px", width: (g.end - g.start) * TL.pps + "px" } });
                    var b = RS.el("button", { html: RS.icon("trash"), "data-tip": "Delete gap", "aria-label": "Delete gap" });
                    b.addEventListener("mousedown", function (e) { e.stopPropagation(); });
                    b.addEventListener("click", function (e) { e.stopPropagation(); RS.P.deleteTrackGap(g); });
                    gh.appendChild(b);
                    gh.dataset.gap = JSON.stringify(g);
                    row.appendChild(gh);
                });
            }
            RS.P.itemsOn(tr.id).forEach(function (it) { row.appendChild(clipEl(it)); });
            tracksEl.appendChild(row);
        });
        //Transition handles between touching clips
        RS.P.adjacentPairs().forEach(function (pair) {
            var row = tracksEl.querySelector('.track[data-track="' + pair.trackId + '"]');
            if (!row) { return; }
            var tx = RS.P.transitionBetween(pair.a.id, pair.b.id);
            if (tx) {
                row.appendChild(RS.el("div", { class: "trans-zone", style: { left: xOf(pair.t - tx.duration / 2) + "px", width: tx.duration * TL.pps + "px" } }));
            }
            //A cut without a transition shows a + only on hover (or while picking one), so it does not look like it has one
            var tip = tx ? RS.transition(tx.type).name + " transition" : "Add a transition between these clips";
            var h = RS.el("button", { class: "trans-handle" + (tx ? " has" : ""), style: { left: xOf(pair.t) + "px" }, html: RS.icon(tx ? "transition" : "plus"),
                "data-tip": tip, "aria-label": tip, dataset: { a: pair.a.id, b: pair.b.id } });
            h.addEventListener("mousedown", function (e) { e.stopPropagation(); });
            h.addEventListener("click", function (e) {
                e.stopPropagation();
                //Only this cut becomes the target: the transition picked next goes here
                TL.transitionTarget = { a: pair.a.id, b: pair.b.id };
                RS.panels.open("transitions");
                RS.props.showTransition(pair.a.id, pair.b.id);
                markTarget();
            });
            row.appendChild(h);
        });
        markTarget();
        var addAudio = RS.el("div", { class: "track-add", dataset: { add: "audio" }, html: RS.icon("music") + "<span>+ Add audio</span>" });
        var wave = RS.el("canvas");
        addAudio.insertBefore(wave, addAudio.firstChild);
        addAudio.addEventListener("click", function () { RS.panels.open("library", { filter: "Audio" }); });
        tracksEl.appendChild(addAudio);
        requestAnimationFrame(function () { fakeWave(wave); });
        markSelection();
        drawSelBand();
        drawRuler();
        placePlayhead(RS.play.time);
        drawClipCanvases();
    };

    function fakeWave(c) {
        var w = c.parentNode ? c.parentNode.clientWidth : 0, h = 30;
        if (!w) { return; }
        c.width = w * dpr; c.height = h * dpr;
        c.style.width = w + "px"; c.style.height = h + "px";
        var g = c.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = "#5c5a6c";
        var r = RS.rand(77);
        for (var x = 120; x < w; x += 3) {
            var a = (Math.sin(x * 0.05) * 0.5 + 0.5) * 0.6 * r() + 0.08;
            g.fillRect(x, h / 2 - a * h / 2, 1.5, a * h);
        }
    }

    function clipClass(it) {
        if (it.type === "generated") {
            var k = (it.gen || "").split(":")[0];
            return k === "music" ? "t-music" : (k === "sfx" ? "t-sfx" : "t-generated");
        }
        if (it.type === "audio" && RS.P.media(it.mediaId) && RS.P.media(it.mediaId).tts) { return "t-tts"; }
        return "t-" + it.type;
    }
    function clipIcon(it) {
        var cls = clipClass(it);
        if (cls === "t-text") { return RS.icon("text-t"); }
        if (cls === "t-shape") { return '<span class="tag"></span>'; }
        if (cls === "t-tts") { return RS.icon("tts"); }
        if (cls === "t-audio" || cls === "t-music") { return RS.icon("music"); }
        if (cls === "t-sfx") { return RS.icon("audio"); }
        return "";
    }
    function clipEl(it) {
        var el = RS.el("div", {
            class: "clip " + clipClass(it) + (it.groupId ? " grouped" : ""), tabindex: "0", role: "button",
            "aria-label": (it.name || it.type) + ", " + RS.fmtTime(it.start) + " to " + RS.fmtTime(RS.P.end(it)),
            dataset: { id: it.id }
        });
        el.style.left = xOf(it.start) + "px";
        el.style.width = Math.max(4, it.duration * TL.pps) + "px";
        var cv = RS.el("canvas", { class: "clip-canvas" });
        el.appendChild(cv);
        if (it.fadeIn > 0) { el.appendChild(RS.el("div", { class: "fade-l", style: { width: it.fadeIn * TL.pps + "px" } })); }
        if (it.fadeOut > 0) { el.appendChild(RS.el("div", { class: "fade-r", style: { width: it.fadeOut * TL.pps + "px" } })); }
        var showLabel = it.type !== "video" && it.type !== "image" && !(it.type === "generated" && !/^(music|sfx):/.test(it.gen || ""));
        if (showLabel) {
            var name = it.type === "text" ? it.text.content.split("\n")[0] : (it.name || it.type);
            el.appendChild(RS.el("div", { class: "clip-label", html: clipIcon(it) + "<span>" + RS.esc(name) + "</span>" }));
        }
        if (it.type === "video") {
            var m = RS.P.media(it.mediaId);
            var silent = it.audioDetached || it.volume <= 0 || (m && m.hasAudio === false);
            el.appendChild(RS.el("div", { class: "mute-badge", html: RS.icon(silent ? "audio-mute" : "audio") }));
        }
        var badges = [];
        if (it.filter && it.filter !== "none") { badges.push("filters"); }
        if (it.effect && it.effect.id !== "none") { badges.push("effects"); }
        if ((it.speed || 1) !== 1) { badges.push("speed"); }
        if (it.denoise) { badges.push("sparkle"); }
        if (badges.length && it.duration * TL.pps > 70) {
            el.appendChild(RS.el("div", { class: "fx-badges", html: badges.map(function (b) { return "<span>" + RS.icon(b) + "</span>"; }).join("") }));
        }
        el.appendChild(RS.el("div", { class: "grip l", dataset: { grip: "start" } }));
        el.appendChild(RS.el("div", { class: "grip r", dataset: { grip: "end" } }));
        el.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter" && !RS.keys.moving()) { ev.preventDefault(); RS.P.select([it.id], ev.shiftKey); }
        });
        return el;
    }

    function markSelection() {
        RS.$$(".clip", tracksEl).forEach(function (c) { c.classList.toggle("selected", RS.P.isSelected(c.dataset.id)); });
    }
    /* Highlight the cut that the next transition picked in the Transitions panel goes to */
    function markTarget() {
        if (!tracksEl) { return; }
        var tt = TL.transitionTarget;
        RS.$$(".trans-handle", tracksEl).forEach(function (h) { h.classList.toggle("target", !!tt && h.dataset.a === tt.a && h.dataset.b === tt.b); });
    }
    TL.markTarget = markTarget;

    /* Filmstrips and waveforms, drawn only for the visible part of each clip */
    function drawClipCanvases() {
        if (!tracksEl) { return; }
        var sl = scroll.scrollLeft, vw = scroll.clientWidth;
        RS.$$(".clip", tracksEl).forEach(function (el) {
            var it = RS.P.item(el.dataset.id);
            var cv = el.querySelector(".clip-canvas");
            if (!it || !cv) { return; }
            var left = xOf(it.start), w = it.duration * TL.pps, h = el.clientHeight;
            var v0 = Math.max(0, sl - left - 50), v1 = Math.min(w, sl + vw - left + 50);
            if (v1 <= v0 || h <= 0) { cv.style.display = "none"; return; }
            cv.style.display = "block";
            cv.style.left = v0 + "px";
            cv.style.width = (v1 - v0) + "px";
            cv.width = Math.round((v1 - v0) * dpr);
            cv.height = Math.round(h * dpr);
            var g = cv.getContext("2d");
            g.setTransform(dpr, 0, 0, dpr, -v0 * dpr, 0);
            paintClip(g, it, v0, v1, h);
        });
    }

    function paintClip(g, it, v0, v1, h) {
        var m = it.mediaId ? RS.P.media(it.mediaId) : null;
        var speed = it.speed || 1;
        if (it.type === "video" || it.type === "image") {
            if (!m) { return; }
            var tw = Math.max(24, h * (m.width || 16) / (m.height || 9));
            var step = Math.max(0.1, tw / TL.pps * speed);
            var k0 = Math.floor(v0 / tw);
            for (var x = k0 * tw; x < v1; x += tw) {
                var frame = it.type === "image" ? RS.assets.stripFrame(m, 0, 1) : RS.assets.stripFrame(m, it.in + (x / TL.pps) * speed, step);
                if (frame) {
                    var s = Math.max(tw / frame.width, h / frame.height);
                    g.drawImage(frame, x + (tw - frame.width * s) / 2, (h - frame.height * s) / 2, frame.width * s, frame.height * s);
                } else {
                    g.fillStyle = "#2c2a38";
                    g.fillRect(x, 0, tw - 1, h);
                }
            }
            if (m.importing || m.error) {
                g.fillStyle = "rgba(0,0,0,0.5)";
                g.fillRect(v0, 0, v1 - v0, h);
            }
            return;
        }
        if (it.type === "generated" && !/^(music|sfx):/.test(it.gen || "")) {
            var tile = genTile(it.gen, h);
            for (var gx = Math.floor(v0 / tile.width) * tile.width; gx < v1; gx += tile.width) { g.drawImage(tile, gx, 0); }
            return;
        }
        if (it.type === "text" || it.type === "shape") { return; }
        //Audio waveform
        var pd = null;
        if (it.type === "generated") { pd = RS.assets.genPeakData(it.gen); if (!pd) { RS.assets.genPeaks(it.gen); } }
        else if (m) { pd = RS.assets.peakData(m); if (!pd && !m.importing) { RS.assets.peaks(m).catch(function () { /* no audio */ }); } }
        g.fillStyle = "rgba(255,255,255,0.5)";
        var mid = h / 2 + 4, amp = h * 0.32;
        if (!pd) {
            for (var fx = v0; fx < v1; fx += 3) { g.fillRect(fx, mid - 1, 2, 2); }
            return;
        }
        var vol = Math.min(1.5, Math.max(0.15, it.volume === undefined ? 1 : it.volume));
        for (var px = Math.floor(v0); px < v1; px += 2) {
            var st0 = it.in + (px / TL.pps) * speed, st1 = it.in + ((px + 2) / TL.pps) * speed;
            var b0 = Math.floor(st0 * pd.rate), b1 = Math.max(b0 + 1, Math.floor(st1 * pd.rate));
            var lo = 0, hi = 0;
            for (var b = b0; b < b1 && b * 2 + 1 < pd.peaks.length; b++) { lo = Math.min(lo, pd.peaks[b * 2]); hi = Math.max(hi, pd.peaks[b * 2 + 1]); }
            var a = Math.max(hi, -lo) * vol;
            var hh = Math.max(1, a * amp * 2);
            g.fillRect(px, mid - hh / 2, 1.5, hh);
        }
    }
    var genTiles = {};
    function genTile(genId, h) {
        var key = genId + "@" + h;
        if (genTiles[key]) { return genTiles[key]; }
        var c = document.createElement("canvas");
        var w = Math.round(h * 16 / 9);
        c.width = w; c.height = h;
        var g = c.getContext("2d");
        g.fillStyle = "#14121c";
        g.fillRect(0, 0, w, h);
        RS.gen.draw(genId, g, w, h, 1.2);
        genTiles[key] = c;
        return c;
    }

    /* ---------- snapping ---------- */
    function snapPoints(ignore) {
        var pts = [0, RS.play.time];
        RS.P.project.items.forEach(function (it) {
            if (ignore && ignore[it.id]) { return; }
            pts.push(it.start, RS.P.end(it));
        });
        return pts;
    }
    function snapTime(t, ignore, px) {
        if (!RS.P.snap) { snapLine.style.display = "none"; return t; }
        var th = (px || 8) / TL.pps, best = null;
        snapPoints(ignore).forEach(function (p) { if (Math.abs(p - t) < th && (best === null || Math.abs(p - t) < Math.abs(best - t))) { best = p; } });
        if (best === null) { snapLine.style.display = "none"; return t; }
        snapLine.style.display = "block";
        snapLine.style.left = xOf(best) + "px";
        return best;
    }
    TL.snapTime = snapTime;

    /* ---------- mouse on tracks ---------- */
    function rowsInfo() {
        return RS.$$(".track", tracksEl).map(function (r) {
            var b = r.getBoundingClientRect();
            return { el: r, id: r.dataset.track, kind: r.dataset.kind, top: b.top, bottom: b.bottom };
        });
    }

    function onTracksDown(ev) {
        if (ev.button !== 0) { return; }
        var clip = ev.target.closest(".clip");
        if (ev.target.closest(".track-add") || ev.target.closest(".trans-handle") || ev.target.closest(".gap-hatch button")) { return; }
        RS.menu.close();
        if (!clip) {
            //Empty area: marquee selection or deselect
            var start = { x: ev.clientX, y: ev.clientY };
            var cr = content.getBoundingClientRect();
            var additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
            if (!additive) { RS.P.deselect(); }
            var base = additive ? RS.P.sel.slice() : [];
            var moved = false;
            var mv = function (e) {
                if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) { return; }
                moved = true;
                var x0 = Math.min(start.x, e.clientX), x1 = Math.max(start.x, e.clientX), y0 = Math.min(start.y, e.clientY), y1 = Math.max(start.y, e.clientY);
                Object.assign(marquee.style, { display: "block", left: (x0 - cr.left) + "px", top: (y0 - cr.top) + "px", width: (x1 - x0) + "px", height: (y1 - y0) + "px" });
                var ids = base.slice();
                RS.$$(".clip", tracksEl).forEach(function (c) {
                    var b = c.getBoundingClientRect();
                    if (b.right > x0 && b.left < x1 && b.bottom > y0 && b.top < y1 && ids.indexOf(c.dataset.id) < 0) { ids.push(c.dataset.id); }
                });
                RS.P.sel = ids;
                markSelection();
            };
            var up = function () {
                document.removeEventListener("mousemove", mv);
                document.removeEventListener("mouseup", up);
                marquee.style.display = "none";
                if (moved) { RS.P.select(RS.P.sel); }
            };
            document.addEventListener("mousemove", mv);
            document.addEventListener("mouseup", up);
            return;
        }
        var it = RS.P.item(clip.dataset.id);
        if (!it) { return; }
        ev.preventDefault();
        clip.focus({ preventScroll: true });
        var grip = ev.target.closest(".grip");
        var additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
        if (!RS.P.isSelected(it.id) || additive) { RS.P.select([it.id], additive); }
        else if (!grip && !ev.altKey) { /* keep multi selection for group drag */ }
        if (!RS.P.isSelected(it.id)) { return; }
        if (grip) { startTrim(ev, it, grip.dataset.grip); }
        else { startMove(ev, it); }
    }

    function startTrim(ev, it, edge) {
        var snap = RS.P.checkpoint();
        var orig = RS.clone(it);
        var x0 = ev.clientX;
        var ignore = {}; ignore[it.id] = true;
        var mv = function (e) {
            var dt = (e.clientX - x0) / TL.pps;
            Object.assign(it, RS.clone(orig));
            var target = edge === "start" ? orig.start + dt : RS.P.end(orig) + dt;
            var snapped = snapTime(target, ignore);
            RS.P.trim(it, edge, snapped - (edge === "start" ? orig.start : RS.P.end(orig)));
            var el = tracksEl.querySelector('.clip[data-id="' + it.id + '"]');
            if (el) { el.style.left = xOf(it.start) + "px"; el.style.width = it.duration * TL.pps + "px"; }
            drawSelBand();
            drawClipCanvases();
            RS.play.requestRender();
        };
        var up = function () {
            document.removeEventListener("mousemove", mv);
            document.removeEventListener("mouseup", up);
            snapLine.style.display = "none";
            RS.P.normalize();
            if (RS.P.pushHistory(snap, "Trim")) { RS.bus.emit("history"); }
            TL.render();
        };
        document.addEventListener("mousemove", mv);
        document.addEventListener("mouseup", up);
    }

    function startMove(ev, it) {
        var items = RS.P.selected();
        var snap = RS.P.checkpoint();
        var orig = items.map(function (x) { return { it: x, start: x.start, trackId: x.trackId }; });
        var ignore = {};
        items.forEach(function (x) { ignore[x.id] = true; });
        var x0 = ev.clientX, y0 = ev.clientY, moved = false;
        var rows = rowsInfo();
        var anchorRow = rows.findIndex(function (r) { return r.id === it.trackId; });
        var minStart = Math.min.apply(null, items.map(function (x) { return x.start; }));
        var lineEl = null, target = null;
        var origOf = function (x) { return orig.filter(function (o) { return o.it === x; })[0]; };
        var mv = function (e) {
            if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < 4) { return; }
            moved = true;
            dragging = true;
            var dt = (e.clientX - x0) / TL.pps;
            if (minStart + dt < 0) { dt = -minStart; }
            //Snap the dragged clip's start, else its end
            var o0 = origOf(it).start, raw = o0 + dt;
            var sStart = snapTime(raw, ignore);
            if (sStart !== raw) { dt = sStart - o0; }
            else {
                var sEnd = snapTime(raw + it.duration, ignore);
                if (sEnd !== raw + it.duration) { dt = sEnd - it.duration - o0; }
            }
            if (minStart + dt < 0) { dt = -minStart; }
            //Vertical: which row, or a new row between rows
            target = null;
            var y = e.clientY;
            var kind = RS.P.trackKindFor(it);
            if (lineEl) { lineEl.remove(); lineEl = null; }
            RS.$$(".track.drop-target", tracksEl).forEach(function (r) { r.classList.remove("drop-target"); });
            var multi = items.length > 1 && items.some(function (x) { return x.trackId !== it.trackId; });
            if (!multi) {
                for (var i = 0; i < rows.length; i++) {
                    var r = rows[i];
                    if (r.kind !== kind) { continue; }
                    if (y >= r.top + 6 && y <= r.bottom - 6) { target = { trackId: r.id }; r.el.classList.add("drop-target"); break; }
                    if (y < r.top + 6 && y >= r.top - 10) { target = { newAbove: r.id }; break; }
                    if (y > r.bottom - 6 && y <= r.bottom + 10) { target = { newBelow: r.id }; break; }
                }
                if (!target) {
                    var same = rows.filter(function (r) { return r.kind === kind; });
                    if (same.length && y < same[0].top) { target = { newAbove: same[0].id }; }
                    else if (same.length && y > same[same.length - 1].bottom) { target = { newBelow: same[same.length - 1].id }; }
                }
                if (target && (target.newAbove || target.newBelow)) {
                    var ref = rows.filter(function (r) { return r.id === (target.newAbove || target.newBelow); })[0];
                    var cr = content.getBoundingClientRect();
                    lineEl = RS.el("div", { class: "new-track-line", style: { top: ((target.newAbove ? ref.top - 3 : ref.bottom + 1) - cr.top) + "px" } });
                    content.appendChild(lineEl);
                }
            }
            orig.forEach(function (o) {
                var el = tracksEl.querySelector('.clip[data-id="' + o.it.id + '"]');
                if (el) {
                    el.style.left = xOf(o.start + dt) + "px";
                    el.style.transform = target && target.trackId && o.it === it && target.trackId !== o.trackId ?
                        "translateY(" + (rows.filter(function (r) { return r.id === target.trackId; })[0].top - rows[anchorRow].top) + "px)" : "";
                    el.classList.add("ghost");
                }
            });
            moveState.dt = dt;
        };
        var moveState = { dt: 0 };
        var up = function () {
            document.removeEventListener("mousemove", mv);
            document.removeEventListener("mouseup", up);
            snapLine.style.display = "none";
            if (lineEl) { lineEl.remove(); }
            dragging = false;
            if (!moved) { TL.render(); return; }
            var dt = moveState.dt;
            var newTrackId = null;
            if (target && (target.newAbove || target.newBelow)) {
                newTrackId = RS.P.newTrack(RS.P.trackKindFor(it), target.newAbove ? "above" : "below", target.newAbove || target.newBelow).id;
            } else if (target && target.trackId && target.trackId !== it.trackId) {
                newTrackId = target.trackId;
            }
            var trackFor = function (x) { return (x === it && newTrackId) ? newTrackId : x.trackId; };
            if (RS.P.canMove(items, dt, trackFor)) {
                items.forEach(function (x) { x.start = Math.max(0, x.start + dt); x.trackId = trackFor(x); });
            } else {
                //Blocked: drop the moved clip on a new track above its target
                items.forEach(function (x) { x.start = Math.max(0, x.start + dt); });
                var ign = {};
                items.forEach(function (x) { ign[x.id] = true; });
                items.forEach(function (x) {
                    var tid = trackFor(x);
                    if (RS.P.overlaps(tid, x.start, RS.P.end(x), ign)) {
                        x.trackId = RS.P.newTrack(RS.P.trackKindFor(x), "above", tid).id;
                    } else { x.trackId = tid; }
                });
            }
            RS.P.normalize();
            if (RS.P.pushHistory(snap, "Move")) { RS.bus.emit("history"); }
            TL.render();
        };
        document.addEventListener("mousemove", mv);
        document.addEventListener("mouseup", up);
    }

    /* ---------- context menu ---------- */
    function onContext(ev) {
        ev.preventDefault();
        var gap = ev.target.closest(".gap-hatch");
        if (gap) {
            var g = JSON.parse(gap.dataset.gap);
            RS.menu.show([
                { label: "Delete gap", icon: "trash", action: function () { RS.P.deleteTrackGap(g); } },
                { label: "Delete all visual gaps", icon: "wand-gap", action: function () { var n = RS.P.deleteAllGaps(); RS.toast(n ? n + " gaps deleted" : "No visual gaps"); } }
            ], ev.clientX, ev.clientY);
            return;
        }
        var clip = ev.target.closest(".clip");
        if (clip) {
            var it = RS.P.item(clip.dataset.id);
            if (!RS.P.isSelected(it.id)) { RS.P.select([it.id]); }
            var items = RS.stage.itemMenu(it);
            if (RS.P.hasAudio(it) || it.type === "video") {
                items.splice(items.length - 2, 0, { label: it.volume > 0 ? "Mute" : "Unmute", icon: it.volume > 0 ? "audio-mute" : "audio", action: function () {
                    RS.props.setItem(it, function (x) { x.volume = x.volume > 0 ? 0 : 1; }, "Mute");
                } });
            }
            RS.menu.show(items, ev.clientX, ev.clientY);
            return;
        }
        var t = timeAt(ev.clientX);
        RS.menu.show([
            { label: "Paste here", icon: "paste", keys: RS.modKey + " + V", action: function () { RS.P.paste(t); } },
            { label: "Select all", keys: RS.modKey + " + A", action: function () { RS.P.selectAll(); } },
            { label: "Delete all visual gaps", icon: "wand-gap", action: function () { var n = RS.P.deleteAllGaps(); RS.toast(n ? n + " gaps deleted" : "No visual gaps"); } }
        ], ev.clientX, ev.clientY);
    }

    /* ---------- drag and drop from the side panels and the desktop ---------- */
    TL.payload = null;
    TL.dragPayload = function (ev, payload) {
        TL.payload = payload;
        //Show every cut a dragged transition can drop on
        document.body.classList.toggle("tr-dragging", payload.kind === "transition");
        ev.dataTransfer.effectAllowed = "copy";
        try { ev.dataTransfer.setData("application/x-reel", JSON.stringify(payload)); } catch (e) { /* ignore */ }
        ev.dataTransfer.setData("text/plain", payload.label || payload.kind);
    };
    function dropTarget(ev) {
        var rows = rowsInfo(), y = ev.clientY;
        for (var i = 0; i < rows.length; i++) {
            if (y >= rows[i].top && y <= rows[i].bottom) { return rows[i]; }
        }
        return null;
    }
    function setupDnD() {
        var body = RS.$("#tlBody");
        var depth = 0;
        body.addEventListener("dragenter", function (ev) { ev.preventDefault(); depth++; dropHint.classList.add("show"); });
        body.addEventListener("dragleave", function () { depth = Math.max(0, depth - 1); if (!depth) { dropHint.classList.remove("show"); clearDropMarks(); } });
        body.addEventListener("dragover", function (ev) {
            ev.preventDefault();
            ev.dataTransfer.dropEffect = "copy";
            clearDropMarks();
            var p = TL.payload;
            if (p && p.kind === "transition") {
                var near = nearestPair(ev);
                if (near) { var h = tracksEl.querySelector('.trans-handle[data-a="' + near.a.id + '"]'); if (h) { h.classList.add("drop"); } }
                return;
            }
            var r = dropTarget(ev);
            if (r) { r.el.classList.add("drop-target"); }
            snapTime(timeAt(ev.clientX), null);
        });
        body.addEventListener("drop", function (ev) {
            ev.preventDefault();
            depth = 0;
            dropHint.classList.remove("show");
            clearDropMarks();
            snapLine.style.display = "none";
            var t = snapTime(timeAt(ev.clientX), null);
            var row = dropTarget(ev);
            if (ev.dataTransfer.files && ev.dataTransfer.files.length && !TL.payload) {
                var recs = RS.assets.importFiles(ev.dataTransfer.files, {
                    onReady: function (m) { TL.dropMedia(m, t, row ? row.id : null); }
                });
                if (recs.length) { RS.panels.open("media"); }
                return;
            }
            var p = TL.payload;
            if (!p) {
                try { p = JSON.parse(ev.dataTransfer.getData("application/x-reel") || "null"); } catch (e) { p = null; }
            }
            if (!p) {
                //Files dragged from the ArozOS file manager
                var info = typeof ao_module_utils !== "undefined" && ao_module_utils.getDropFileInfo ? ao_module_utils.getDropFileInfo(ev) : null;
                if (info && info.filepath) {
                    var ms = RS.assets.importVpaths([{ filename: info.filename, filepath: info.filepath }]);
                    ms.forEach(function (m) { whenReady(m, function () { TL.dropMedia(m, t, row ? row.id : null); }); });
                }
                return;
            }
            TL.payload = null;
            document.body.classList.toggle("tr-dragging", false);
            if (p.kind === "transition") {
                var near = nearestPair(ev);
                if (near) {
                    RS.P.setTransition(near.a, near.b, p.id);
                    TL.transitionTarget = { a: near.a.id, b: near.b.id };
                    RS.toast(RS.transition(p.id).name + " added");
                    RS.props.showTransition(near.a.id, near.b.id);
                }
                else { RS.toast("Drop transitions between two clips that touch"); }
                return;
            }
            if (p.kind === "template") { RS.panels.applyTemplate(p.id, t); return; }
            if (p.kind === "media") {
                var m = RS.P.media(p.id);
                if (m) { TL.dropMedia(m, t, row ? row.id : null); }
                return;
            }
            var it = RS.panels.itemFromPayload(p);
            if (!it) { return; }
            RS.P.change("Add " + (it.name || "item"), function () {
                RS.P.place(it, row ? row.id : null, t, row ? "above" : "top");
                RS.P.project.items.push(it);
                RS.P.sel = [it.id];
            });
            RS.bus.emit("selection");
        });
        document.addEventListener("dragend", function () { TL.payload = null; document.body.classList.toggle("tr-dragging", false); depth = 0; dropHint.classList.remove("show"); clearDropMarks(); snapLine.style.display = "none"; });
    }
    function whenReady(m, fn) {
        if (!m.importing) { fn(); return; }
        var h = function () { if (!m.importing) { RS.bus.off("media:changed", h); fn(); } };
        RS.bus.on("media:changed", h);
    }
    TL.whenReady = whenReady;
    TL.dropMedia = function (m, t, trackId) {
        if (m.error) { RS.toast(m.error, { kind: "error" }); return; }
        RS.P.change("Add media", function () {
            var it = RS.P.makeMediaItem(m);
            RS.P.place(it, trackId, t, trackId ? "above" : "top");
            if (!trackId && RS.P.isVisual(it)) {
                //Media dropped on the empty area joins the lowest visual track when free
                var vt = RS.P.visualTracks();
                var low = vt[vt.length - 1];
                if (low && low.id !== it.trackId && !RS.P.overlaps(low.id, it.start, RS.P.end(it))) {
                    it.trackId = low.id;
                }
            }
            RS.P.project.items.push(it);
            RS.P.sel = [it.id];
        });
        RS.bus.emit("selection");
    };
    function clearDropMarks() {
        RS.$$(".drop-target", tracksEl).forEach(function (r) { r.classList.remove("drop-target"); });
        RS.$$(".trans-handle.drop", tracksEl).forEach(function (r) { r.classList.remove("drop"); });
        var em = RS.$(".track-empty", tracksEl);
        if (em) { em.classList.remove("drag-over"); }
    }
    function nearestPair(ev) {
        var t = timeAt(ev.clientX), best = null;
        var row = dropTarget(ev);
        RS.P.adjacentPairs().forEach(function (p) {
            if (row && row.id !== p.trackId) { return; }
            var d = Math.abs(p.t - t) * TL.pps;
            if (d < 60 && (!best || d < best.d)) { best = { a: p.a, b: p.b, d: d }; }
        });
        if (!best && RS.P.adjacentPairs().length === 1) { var only = RS.P.adjacentPairs()[0]; best = { a: only.a, b: only.b }; }
        return best;
    }

    /* ---------- timeline height ---------- */
    function initResizer() {
        var rz = RS.$("#tlResizer"), wrapEl = RS.$("#timelineWrap");
        var saved = parseInt(localStorage.getItem("reelstudio.tlHeight") || "0", 10);
        if (saved > 120) { wrapEl.style.height = saved + "px"; }
        rz.addEventListener("mousedown", function (ev) {
            ev.preventDefault();
            var y0 = ev.clientY, h0 = wrapEl.offsetHeight;
            var mv = function (e) {
                var h = RS.clamp(h0 - (e.clientY - y0), 140, window.innerHeight - 260);
                wrapEl.style.height = h + "px";
            };
            var up = function () {
                document.removeEventListener("mousemove", mv);
                document.removeEventListener("mouseup", up);
                localStorage.setItem("reelstudio.tlHeight", String(wrapEl.offsetHeight));
            };
            document.addEventListener("mousemove", mv);
            document.addEventListener("mouseup", up);
        });
    }
    TL.toggle = function (force) {
        var w = RS.$("#timelineWrap");
        var collapsed = force === undefined ? !w.classList.contains("collapsed") : force;
        w.classList.toggle("collapsed", collapsed);
        RS.$("#tlResizer").classList.toggle("hidden", collapsed);
        setTimeout(function () { RS.stage.layout(); TL.render(); }, 20);
        return collapsed;
    };
    TL.scrollTracks = function (dy) { scroll.scrollTop += dy; };
    TL.focusClip = function (id) {
        var el = tracksEl.querySelector('.clip[data-id="' + id + '"]');
        if (el) { el.focus(); el.scrollIntoView({ block: "nearest", inline: "nearest" }); }
    };
    TL.isDragging = function () { return !!dragging; };
    TL.redraw = function () { drawClipCanvases(); drawSelBand(); drawRuler(); };
})();

/*
    Cine Studio - export

    Frames are rendered off screen with the same compositor as the stage,
    one exact frame at a time (video elements are seeked to each frame),
    and encoded with WebCodecs: H.264 video and AAC audio. The WebAssembly
    muxer writes the MP4 index, so the file is assembled without copying
    the encoded data. GIFs are quantised and encoded in WebAssembly.
    Browsers without WebCodecs record a WebM in real time instead.
    The result is saved to user:/Cine Studio/Exports and can be shared.
*/
(function () {
    var EX = CS.exporter = { busy: false };
    var QUALITIES = [
        { id: "480", label: "480p", sub: "Social media and quick sharing" },
        { id: "720", label: "720p", sub: "Social media and websites" },
        { id: "1080", label: "1080p", sub: "Best for most uses (recommended)" },
        { id: "2160", label: "4K", sub: "Highest quality, large file" },
        { id: "gif", label: "GIF", sub: "Short clips up to 15 seconds" }
    ];
    var GIF_MAX = 15;

    /* ---------- audio mix (also used by captions) ---------- */
    function bufferOf(it) {
        if (it.type === "generated") { return CS.assets.genBufferNow(it.gen); }
        var m = CS.P.media(it.mediaId);
        if (!m) { return null; }
        if (it.denoise) { var d = CS.assets.denoisedBuffer(m); if (d) { return d; } }
        return CS.assets.buffer(m);
    }
    EX.mixAudio = function (start, end, sampleRate, channels) {
        var len = Math.max(1, Math.ceil((end - start) * sampleRate));
        var items = CS.P.project.items.filter(function (it) { return CS.P.hasAudio(it) && CS.P.end(it) > start && it.start < end; });
        return Promise.all(items.map(function (it) { return CS.play.ensureAudio(it).catch(function () { return null; }); })).then(function () {
            var Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
            var oac = new Off(channels || 2, len, sampleRate);
            items.forEach(function (it) {
                var tr = CS.P.track(it.trackId);
                CS.play.scheduleItem(oac, oac.destination, it, start, 0, bufferOf(it), tr && tr.muted);
            });
            return oac.startRendering();
        });
    };

    /* ---------- entry ---------- */
    EX.open = function (anchor) {
        if (EX.busy) { CS.toast("An export is already running"); return; }
        if (CS.P.duration() <= 0) { CS.toast("Add something to your timeline to export a video"); return; }
        var dur = CS.P.duration();
        var items = QUALITIES.map(function (q) {
            var dis = q.id === "gif" && dur > GIF_MAX;
            return { label: q.label, sub: dis ? "Only for videos up to 15 seconds" : q.sub, disabled: dis, action: function () { EX.start(q.id); } };
        });
        CS.menu.at(anchor || CS.$("#btnExport"), [{ header: "Export quality" }].concat(items), { alignRight: true, className: "size-menu" });
    };
    EX.start = function (quality) {
        CS.play.pause();
        var gaps = CS.P.gaps();
        if (gaps.length) { gapDialog(gaps, function () { run(quality); }); return; }
        run(quality);
    };

    /* "Mind the gap" warning before exporting */
    function gapDialog(gaps, go) {
        var b = CS.el("div");
        var art = CS.el("div", { class: "gap-dialog-art" });
        var dur = CS.P.duration();
        var bar = CS.el("div", { class: "bar" });
        var pos = 0;
        gaps.forEach(function (g) {
            if (g.start > pos) { bar.appendChild(CS.el("div", { style: { flex: String(g.start - pos), background: "#5a7bd6" } })); }
            bar.appendChild(CS.el("div", { style: { flex: String(g.end - g.start), background: "repeating-linear-gradient(135deg,#3a3846 0 6px,#24222e 6px 12px)", border: "1px dashed #8a87a0" } }));
            pos = g.end;
        });
        if (dur > pos) { bar.appendChild(CS.el("div", { style: { flex: String(dur - pos), background: "#5a7bd6" } })); }
        art.appendChild(CS.el("div", { style: { position: "absolute", left: "16px", top: "16px", color: "#fff", fontWeight: "700", fontSize: "15px" }, text: "Black screen" }));
        art.appendChild(bar);
        b.appendChild(art);
        var total = gaps.reduce(function (n, g) { return n + g.end - g.start; }, 0);
        b.appendChild(CS.el("p", { class: "modal-text", text: "Your video has " + gaps.length + (gaps.length === 1 ? " gap" : " gaps") + " (" + CS.fmtDur(total) + ") where nothing is on screen. Gaps show as a black screen in the exported video." }));
        var m = CS.modal({
            title: "Mind the gap", body: b, width: 480,
            buttons: [
                { label: "Continue anyway", action: function () { go(); } },
                { label: "Fix", kind: "primary", icon: "wand-gap", action: function (api) {
                    var foot = api.el.querySelector(".modal-foot .btn.primary");
                    CS.menu.at(foot, [
                        { label: "Delete all visual gaps", icon: "trash", action: function () {
                            var n = CS.P.deleteAllGaps();
                            api.close();
                            CS.toast(n + (n === 1 ? " gap" : " gaps") + " deleted");
                            setTimeout(go, 200);
                        } },
                        { label: "Show me the gaps", icon: "search", action: function () { api.close(); CS.play.seek(gaps[0].start); CS.tl.zoomFit(true); } }
                    ], { alignRight: true });
                    return true;
                } }
            ]
        });
        return m;
    }

    /* ---------- export run ---------- */
    function outSize(q) {
        var pr = CS.P.project, a = pr.width / pr.height, W, H;
        if (q === "gif") { W = a >= 1 ? 480 : Math.round(480 * a); H = Math.round(W / a); }
        else {
            var s = parseInt(q, 10);
            if (a >= 1) { H = s; W = Math.round(s * a); } else { W = s; H = Math.round(s / a); }
        }
        return { W: W + (W & 1), H: H + (H & 1) };
    }
    function safeName(n) { return String(n || "My video").replace(/[\\\/:*?"<>|]/g, "_").trim() || "My video"; }

    function run(quality) {
        EX.busy = true;
        var cancelled = false;
        var size = outSize(quality);
        var wrap = CS.el("div", { class: "export-layout" });
        var left = CS.el("div", { class: "col-l" });
        var right = CS.el("div", { class: "col-r" });
        var preview = CS.el("canvas", { class: "export-preview" });
        left.appendChild(preview);
        var prog = CS.el("div", { class: "export-progress" }, [CS.el("div")]);
        var status = CS.el("div", { class: "muted", style: { fontSize: "12.5px" }, text: "Preparing" });
        left.appendChild(prog);
        left.appendChild(status);
        right.appendChild(CS.el("h2", { style: { margin: "0", fontSize: "20px" }, text: "Exporting your video" }));
        var q = QUALITIES.filter(function (x) { return x.id === quality; })[0];
        right.appendChild(CS.el("div", { class: "muted", text: q.label + " · " + size.W + " x " + size.H + " · " + CS.fmtDur(Math.min(CS.P.duration(), quality === "gif" ? GIF_MAX : 1e9)) }));
        var nameIn = CS.el("input", { class: "text-input", value: safeName(CS.P.project.name), "aria-label": "File name" });
        right.appendChild(CS.el("div", { class: "prop-label", style: { marginTop: "8px" }, text: "File name" }));
        right.appendChild(nameIn);
        right.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>Keep this tab open while your video exports. It is saved to " + (CS.inArozOS() ? "Cine Studio/Exports on your drive" : "your downloads") + " when it is done.</span>" }));
        var cancel = CS.el("button", { class: "btn secondary", text: "Cancel export" });
        right.appendChild(cancel);
        wrap.appendChild(left);
        wrap.appendChild(right);
        var modal = CS.modal({ title: "Export", body: wrap, className: "wide", closable: false, backdropClose: false });
        modal.el.style.width = "min(980px, calc(100vw - 60px))";
        cancel.addEventListener("click", function () { cancelled = true; status.textContent = "Cancelling"; });
        var pctLast = -1;
        function progress(p, label) {
            var pc = Math.round(p * 100);
            prog.firstChild.style.width = pc + "%";
            if (pc !== pctLast || label) { status.textContent = (label || "Exporting") + " " + pc + "%"; pctLast = pc; }
        }
        var job = { size: size, quality: quality, isCancelled: function () { return cancelled; }, progress: progress, preview: preview };
        var p;
        if (quality === "gif") { p = exportGIF(job); }
        else if (webCodecsOK()) { p = exportMP4(job).catch(function (e) { if (cancelled || e.cancelled) { throw e; } console.warn("[Cine Studio] WebCodecs export failed, recording in real time", e); return exportRealtime(job); }); }
        else { p = exportRealtime(job); }
        p.then(function (res) {
            EX.busy = false;
            done(modal, wrap, res, safeName(nameIn.value));
        }).catch(function (e) {
            EX.busy = false;
            modal.close();
            if (cancelled || (e && e.cancelled)) { CS.toast("Export cancelled"); return; }
            console.error("[Cine Studio] export failed", e);
            CS.toast("Export failed: " + (e && e.message || e), { kind: "error", time: 6000 });
        });
    }
    function webCodecsOK() { return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined" && CS.wasm.available(); }
    function cancelErr() { var e = new Error("cancelled"); e.cancelled = true; return e; }

    /* Video elements for exact frame seeking during export */
    function Sources() {
        this.els = {};
    }
    Sources.prototype.el = function (it) {
        var e = this.els[it.id];
        if (e) { return e; }
        var m = CS.P.media(it.mediaId);
        if (!m) { return null; }
        e = document.createElement("video");
        e.muted = true;
        e.preload = "auto";
        e.playsInline = true;
        e.crossOrigin = "anonymous";
        e.src = CS.assets.srcOf(m);
        this.els[it.id] = e;
        return e;
    };
    Sources.prototype.ready = function (e) {
        if (e.readyState >= 2) { return Promise.resolve(); }
        return new Promise(function (res) {
            var t = setTimeout(res, 8000);
            e.addEventListener("loadeddata", function () { clearTimeout(t); res(); }, { once: true });
            e.addEventListener("error", function () { clearTimeout(t); res(); }, { once: true });
        });
    };
    Sources.prototype.seek = function (e, t) {
        var self = this;
        return self.ready(e).then(function () {
            if (Math.abs(e.currentTime - t) < 0.0005 && !e.seeking) { return; }
            return new Promise(function (res) {
                var timer = setTimeout(res, 4000);
                var done = function () { clearTimeout(timer); res(); };
                if (e.requestVideoFrameCallback) {
                    //Wait for the frame to be presented, not just for the seek
                    var fired = false;
                    e.addEventListener("seeked", function () { if (!fired) { fired = true; e.requestVideoFrameCallback(function () { done(); }); setTimeout(done, 120); } }, { once: true });
                } else {
                    e.addEventListener("seeked", done, { once: true });
                }
                e.currentTime = t;
            });
        });
    };
    /* Seek every video needed for frame t */
    Sources.prototype.prepare = function (t) {
        var self = this, jobs = [];
        CS.P.project.items.forEach(function (it) {
            if (it.type !== "video") { return; }
            var tr = CS.P.track(it.trackId);
            if (tr && tr.hidden) { return; }
            var pre = 0, post = 0;
            CS.P.project.transitions.forEach(function (x) {
                if (x.toId === it.id) { pre = Math.max(pre, x.duration / 2); }
                if (x.fromId === it.id) { post = Math.max(post, x.duration / 2); }
            });
            if (t < it.start - pre || t >= CS.P.end(it) + post) { return; }
            var tt = CS.clamp(t, it.start, CS.P.end(it) - 1e-3);
            var st = it.in + CS.clamp(tt - it.start, 0, Math.max(0, it.duration - 1e-4)) * (it.speed || 1);
            var e = self.el(it);
            if (e) { jobs.push(self.seek(e, st)); }
        });
        return Promise.all(jobs);
    };
    Sources.prototype.source = function () {
        var self = this;
        return function (it) { var e = self.els[it.id]; return e && e.readyState >= 2 ? { el: e, ready: true } : null; };
    };
    Sources.prototype.dispose = function () {
        var self = this;
        Object.keys(this.els).forEach(function (k) { var e = self.els[k]; e.removeAttribute("src"); try { e.load(); } catch (x) { /* ignore */ } });
        this.els = {};
    };

    function makeRenderer(W, H) {
        var canvas = document.createElement("canvas");
        canvas.width = W; canvas.height = H;
        var comp = CS.render.makeCompositor(canvas);
        return { canvas: canvas, comp: comp };
    }
    function showPreview(job, canvas) {
        var pv = job.preview;
        var w = 480, h = Math.round(480 * canvas.height / canvas.width);
        if (pv.width !== w) { pv.width = w; pv.height = h; }
        pv.getContext("2d").drawImage(canvas, 0, 0, w, h);
    }
    function preloadImagesAndAudio() {
        //Images must be decoded and generated audio synthesized before frames are drawn
        var ps = [];
        CS.P.project.items.forEach(function (it) {
            if (it.type === "image") {
                var m = CS.P.media(it.mediaId);
                if (m) {
                    var img = CS.assets.image(m);
                    if (!img.complete) { ps.push(new Promise(function (r) { img.addEventListener("load", r, { once: true }); img.addEventListener("error", r, { once: true }); setTimeout(r, 8000); })); }
                }
            }
        });
        if (document.fonts && document.fonts.ready) { ps.push(document.fonts.ready); }
        return Promise.all(ps);
    }

    /* ---------- MP4 with WebCodecs ---------- */
    function pickVideoConfig(W, H, fps) {
        var bitrate = Math.round(W * H * fps * 0.12);
        var big = H * W > 1920 * 1088;
        //H.264 first (plays everywhere), then VP9 and AV1 in MP4 for browsers without an H.264 encoder
        var codecs = big ? ["avc1.640033", "avc1.4d0033", "avc1.420033", "vp09.00.51.08", "av01.0.12M.08"] : ["avc1.640028", "avc1.4d0028", "avc1.42e028", "avc1.42001f", "vp09.00.40.08", "av01.0.08M.08"];
        var cfgs = [];
        codecs.forEach(function (c) {
            ["prefer-hardware", "no-preference", "prefer-software"].forEach(function (hw) {
                var cfg = { codec: c, width: W, height: H, bitrate: bitrate, framerate: fps, hardwareAcceleration: hw, latencyMode: "quality" };
                if (/^avc/.test(c)) { cfg.avc = { format: "avc" }; }
                cfgs.push(cfg);
            });
        });
        return cfgs.reduce(function (p, cfg) {
            return p.then(function (found) {
                if (found) { return found; }
                return VideoEncoder.isConfigSupported(cfg).then(function (r) { return r.supported ? cfg : null; }, function () { return null; });
            });
        }, Promise.resolve(null));
    }
    function pickAudioConfig() {
        if (typeof AudioEncoder === "undefined") { return Promise.resolve(null); }
        var cfgs = [{ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 }, { codec: "opus", sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 }];
        return cfgs.reduce(function (p, cfg) {
            return p.then(function (found) {
                if (found) { return found; }
                return AudioEncoder.isConfigSupported(cfg).then(function (r) { return r.supported ? cfg : null; }, function () { return null; });
            });
        }, Promise.resolve(null));
    }
    function Track(kind) {
        this.kind = kind;
        this.chunks = [];
        this.table = [];
        this.description = null;
    }
    Track.prototype.add = function (chunk, meta, fallbackDur) {
        var buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        this.chunks.push(buf);
        this.table.push([chunk.byteLength, chunk.type === "key" ? 1 : 0, chunk.timestamp, chunk.duration || fallbackDur]);
        if (meta && meta.decoderConfig && meta.decoderConfig.description && !this.description) {
            var d = meta.decoderConfig.description;
            this.description = new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset || 0, (d.byteOffset || 0) + d.byteLength) : d.slice(0)).buffer;
        }
    };
    Track.prototype.packTable = function () {
        var ab = new ArrayBuffer(this.table.length * 24), dv = new DataView(ab);
        this.table.forEach(function (r, i) {
            dv.setUint32(i * 24, r[0], true);
            dv.setUint32(i * 24 + 4, r[1], true);
            dv.setFloat64(i * 24 + 8, r[2], true);
            dv.setFloat64(i * 24 + 16, r[3], true);
        });
        return ab;
    };

    function exportMP4(job) {
        var W = job.size.W, H = job.size.H, fps = CS.P.project.fps || 30, dur = CS.P.duration();
        var frames = Math.max(1, Math.round(dur * fps)), frameUs = 1e6 / fps;
        var vt = new Track("video"), at = new Track("audio");
        var vcfg, acfg, encErr = null;
        var srcs = new Sources();
        var R = makeRenderer(W, H);
        return Promise.all([pickVideoConfig(W, H, fps), pickAudioConfig(), preloadImagesAndAudio()]).then(function (cfgs) {
            vcfg = cfgs[0]; acfg = cfgs[1];
            if (!vcfg) { throw new Error("this browser cannot encode video at " + W + "x" + H); }
            //Audio first: it is quick and its failure should not waste the video work
            if (!acfg || !CS.P.project.items.some(CS.P.hasAudio)) { return null; }
            job.progress(0, "Mixing audio");
            return EX.mixAudio(0, dur, acfg.sampleRate, acfg.numberOfChannels).then(function (mix) { return encodeAudio(mix, acfg, at); });
        }).then(function () {
            var enc = new VideoEncoder({
                output: function (chunk, meta) { vt.add(chunk, meta, frameUs); },
                error: function (e) { encErr = e; }
            });
            enc.configure(vcfg);
            var i = 0;
            function next() {
                if (encErr) { return Promise.reject(encErr); }
                if (job.isCancelled()) { enc.close(); return Promise.reject(cancelErr()); }
                if (i >= frames) { return enc.flush().then(function () { enc.close(); }); }
                var t = Math.min(dur - 1e-4, i / fps);
                return srcs.prepare(t).then(function () {
                    CS.render.frame(R.comp, t, { W: W, H: H, ns: "export", source: srcs.source(), genMax: Math.max(W, H) });
                    var vf = new VideoFrame(R.canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
                    enc.encode(vf, { keyFrame: i % (fps * 2) === 0 });
                    vf.close();
                    if (i % 4 === 0) { showPreview(job, R.canvas); }
                    job.progress(i / frames);
                    i++;
                    //Back pressure: let the encoder catch up
                    if (enc.encodeQueueSize > 8) {
                        return new Promise(function (res) { (function wait() { if (enc.encodeQueueSize > 4) { setTimeout(wait, 5); } else { res(); } })(); }).then(next);
                    }
                    return next();
                });
            }
            job.progress(0, "Exporting");
            return next();
        }).then(function () {
            srcs.dispose();
            CS.render.dropCanvases("export");
            job.progress(1, "Finishing");
            var tracks = [{ kind: "video", codec: vcfg.codec, width: W, height: H }];
            var tables = [vt.packTable()], descs = [vt.description];
            if (at.chunks.length) {
                tracks.push({ kind: "audio", codec: acfg.codec, sampleRate: acfg.sampleRate, channels: acfg.numberOfChannels });
                tables.push(at.packTable());
                descs.push(at.description);
            }
            return CS.wasm.call("mp4", { tracks: tracks, tables: tables, descriptions: descs }, tables.slice()).then(function (r) {
                var order = new Uint32Array(r.order), parts = [r.header];
                var all = [vt, at];
                for (var k = 0; k < order.length; k += 2) { parts.push(all[order[k]].chunks[order[k + 1]]); }
                return { blob: new Blob(parts, { type: "video/mp4" }), ext: "mp4", mime: "video/mp4" };
            });
        }, function (e) { srcs.dispose(); CS.render.dropCanvases("export"); throw e; });
    }
    function encodeAudio(mix, cfg, track) {
        return new Promise(function (resolve, reject) {
            var err = null;
            var enc = new AudioEncoder({
                output: function (chunk, meta) { track.add(chunk, meta, 0); },
                error: function (e) { err = e; }
            });
            enc.configure(cfg);
            var ch = cfg.numberOfChannels, sr = cfg.sampleRate, block = 4096;
            var data = [];
            for (var c = 0; c < ch; c++) { data.push(mix.getChannelData(Math.min(c, mix.numberOfChannels - 1))); }
            for (var off = 0; off < mix.length; off += block) {
                var n = Math.min(block, mix.length - off);
                var planar = new Float32Array(n * ch);
                for (var cc = 0; cc < ch; cc++) { planar.set(data[cc].subarray(off, off + n), cc * n); }
                var ad = new AudioData({ format: "f32-planar", sampleRate: sr, numberOfFrames: n, numberOfChannels: ch, timestamp: Math.round(off / sr * 1e6), data: planar });
                enc.encode(ad);
                ad.close();
            }
            enc.flush().then(function () {
                enc.close();
                //AAC chunks carry no duration in some browsers: 1024 frames each
                track.table.forEach(function (r) { if (!r[3]) { r[3] = Math.round((cfg.codec === "opus" ? 960 : 1024) / sr * 1e6); } });
                if (err) { reject(err); } else { resolve(); }
            }, reject);
        });
    }

    /* ---------- GIF ---------- */
    function exportGIF(job) {
        var W = job.size.W, H = job.size.H, fps = 12, dur = Math.min(GIF_MAX, CS.P.duration());
        var frames = Math.max(1, Math.round(dur * fps)), delay = Math.round(100 / fps);
        var srcs = new Sources();
        var R = makeRenderer(W, H);
        var gid;
        return preloadImagesAndAudio().then(function () {
            return CS.wasm.call("gifStart", { width: W, height: H, dither: true });
        }).then(function (id) {
            gid = id;
            var i = 0;
            function next() {
                if (job.isCancelled()) { return CS.wasm.call("gifFinish", { id: gid }).then(function () { throw cancelErr(); }); }
                if (i >= frames) { return null; }
                var t = Math.min(dur - 1e-4, i / fps);
                return srcs.prepare(t).then(function () {
                    CS.render.frame(R.comp, t, { W: W, H: H, ns: "export", source: srcs.source(), genMax: Math.max(W, H) });
                    var px = R.comp.readPixels();
                    showPreview(job, R.canvas);
                    var buf = px.buffer.byteLength === px.byteLength ? px.buffer : px.slice().buffer;
                    return CS.wasm.call("gifFrame", { id: gid, rgba: buf, delay: delay }, [buf]);
                }).then(function () {
                    i++;
                    job.progress(i / frames * 0.95, "Encoding GIF");
                    return next();
                });
            }
            return next();
        }).then(function () {
            job.progress(0.97, "Finishing");
            return CS.wasm.call("gifFinish", { id: gid });
        }).then(function (bytes) {
            srcs.dispose();
            CS.render.dropCanvases("export");
            return { blob: new Blob([bytes], { type: "image/gif" }), ext: "gif", mime: "image/gif" };
        }, function (e) { srcs.dispose(); CS.render.dropCanvases("export"); throw e; });
    }

    /* ---------- real time fallback (MediaRecorder) ---------- */
    function exportRealtime(job) {
        if (typeof MediaRecorder === "undefined") { return Promise.reject(new Error("this browser cannot export video")); }
        var W = job.size.W, H = job.size.H, fps = CS.P.project.fps || 30, dur = CS.P.duration();
        var R = makeRenderer(W, H);
        var srcs = new Sources();
        var mime = ["video/mp4;codecs=avc1,mp4a", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].filter(function (m) { return MediaRecorder.isTypeSupported(m); })[0] || "";
        return preloadImagesAndAudio().then(function () {
            job.progress(0, "Mixing audio");
            return CS.P.project.items.some(CS.P.hasAudio) ? EX.mixAudio(0, dur, 48000, 2) : null;
        }).then(function (mix) {
            return new Promise(function (resolve, reject) {
                var ac = new (window.AudioContext || window.webkitAudioContext)();
                var dest = ac.createMediaStreamDestination();
                var stream = R.canvas.captureStream(fps);
                if (mix) {
                    var src = ac.createBufferSource();
                    src.buffer = mix;
                    src.connect(dest);
                    stream.addTrack(dest.stream.getAudioTracks()[0]);
                }
                var chunks = [];
                var rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: Math.round(W * H * fps * 0.15) } : undefined);
                rec.ondataavailable = function (e) { if (e.data.size) { chunks.push(e.data); } };
                rec.onstop = function () {
                    ac.close();
                    srcs.dispose();
                    CS.render.dropCanvases("export");
                    if (job.isCancelled()) { reject(cancelErr()); return; }
                    var type = (rec.mimeType || mime || "video/webm").split(";")[0];
                    resolve({ blob: new Blob(chunks, { type: type }), ext: /mp4/.test(type) ? "mp4" : "webm", mime: type });
                };
                //Load every video first so playback starts in step
                var vids = CS.P.project.items.filter(function (it) { return it.type === "video"; });
                Promise.all(vids.map(function (it) { var e = srcs.el(it); return e ? srcs.ready(e) : null; })).then(function () {
                    var t0 = ac.currentTime + 0.2;
                    if (mix) { src.start(t0); }
                    rec.start(500);
                    (function loop() {
                        var t = ac.currentTime - t0;
                        if (job.isCancelled() || t >= dur) { rec.stop(); return; }
                        if (t >= 0) {
                            vids.forEach(function (it) {
                                var e = srcs.els[it.id];
                                if (!e) { return; }
                                var inside = t >= it.start && t < CS.P.end(it);
                                var st = it.in + CS.clamp(t - it.start, 0, it.duration) * (it.speed || 1);
                                if (inside) {
                                    e.playbackRate = CS.clamp(it.speed || 1, 0.0625, 16);
                                    if (e.paused) { e.currentTime = st; var pp = e.play(); if (pp && pp.catch) { pp.catch(function () { /* muted autoplay */ }); } }
                                    else if (Math.abs(e.currentTime - st) > 0.3) { e.currentTime = st; }
                                } else if (!e.paused) { e.pause(); }
                            });
                            CS.render.frame(R.comp, t, { W: W, H: H, ns: "export", source: srcs.source(), genMax: Math.max(W, H) });
                            showPreview(job, R.canvas);
                            job.progress(t / dur, "Recording");
                        }
                        requestAnimationFrame(loop);
                    })();
                }, reject);
            });
        });
    }

    /* ---------- finished ---------- */
    function done(modal, wrap, res, name) {
        var filename = name + "." + res.ext;
        var left = wrap.querySelector(".col-l"), right = wrap.querySelector(".col-r");
        left.innerHTML = "";
        right.innerHTML = "";
        var url = URL.createObjectURL(res.blob);
        if (res.ext === "gif") { left.appendChild(CS.el("img", { src: url, class: "export-preview", style: { objectFit: "contain" }, alt: "Exported GIF" })); }
        else { left.appendChild(CS.el("video", { src: url, controls: true, class: "export-preview", playsinline: true })); }
        right.appendChild(CS.el("h2", { style: { margin: "0", fontSize: "20px" }, text: "Your video is ready" }));
        right.appendChild(CS.el("div", { class: "muted", text: filename + " · " + fmtBytes(res.blob.size) }));
        var saveState = CS.el("div", { class: "info-box", html: '<span class="spinner small"></span><span>Saving to your drive</span>' });
        if (CS.inArozOS()) { right.appendChild(saveState); }
        var acts = CS.el("div", { class: "export-done-actions" });
        var dl = CS.el("button", { class: "btn primary", html: CS.icon("download") + "Download" });
        dl.addEventListener("click", function () { CS.download(res.blob, filename); });
        acts.appendChild(dl);
        var folder = CS.el("button", { class: "btn secondary", html: CS.icon("folder-open") + "Open folder", disabled: true });
        var share = CS.el("button", { class: "btn secondary", html: CS.icon("link") + "Create link", disabled: true });
        if (CS.inArozOS()) { acts.appendChild(folder); acts.appendChild(share); }
        right.appendChild(acts);
        var linkRow = CS.el("div", { class: "share-link hidden" });
        right.appendChild(linkRow);
        var close = CS.el("button", { class: "btn secondary", text: "Back to editing", style: { marginTop: "auto" } });
        close.addEventListener("click", function () { URL.revokeObjectURL(url); modal.close(); });
        right.appendChild(close);
        if (!CS.inArozOS()) { CS.download(res.blob, filename); return; }
        var dir = CS.APP_ROOT + "/Exports";
        var unique = uniqueExportName(name, res.ext);
        CS.upload(res.blob, unique, dir, function (p) { saveState.lastChild.textContent = "Saving to your drive " + Math.round(p) + "%"; }).then(function (vpath) {
            saveState.innerHTML = CS.icon("cloud-check") + "<span>Saved to " + CS.esc(vpath.replace(/^user:\//, "")) + "</span>";
            folder.disabled = false;
            share.disabled = false;
            folder.addEventListener("click", function () { if (typeof ao_module_openPath !== "undefined") { ao_module_openPath(dir, unique); } });
            share.addEventListener("click", function () {
                share.disabled = true;
                CS.agi("share", { path: vpath }).then(function (r) {
                    var link = window.location.origin + "/share/" + r.uuid;
                    linkRow.innerHTML = "";
                    var inp = CS.el("input", { class: "text-input", value: link, readonly: true, "aria-label": "Share link" });
                    var cp = CS.el("button", { class: "btn primary small", html: CS.icon("copy") + "Copy" });
                    cp.addEventListener("click", function () { copyText(link, inp); });
                    linkRow.appendChild(inp);
                    linkRow.appendChild(cp);
                    linkRow.classList.remove("hidden");
                    copyText(link, inp);
                }, function (e) { share.disabled = false; CS.toast("Could not create a link: " + e.message, { kind: "error" }); });
            });
        }, function (e) {
            saveState.innerHTML = CS.icon("cloud-off") + "<span>Could not save to your drive (" + CS.esc(e.message) + "). Use Download instead.</span>";
        });
    }
    function uniqueExportName(name, ext) {
        var d = new Date(), p = function (n) { return ("0" + n).slice(-2); };
        return name + " " + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + "." + ext;
    }
    function copyText(text, input) {
        var ok = function () { CS.toast("Link copied", { time: 1500 }); };
        if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(ok, function () { input.select(); document.execCommand("copy"); ok(); }); }
        else { input.select(); document.execCommand("copy"); ok(); }
    }
    function fmtBytes(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB"; }

    /* ---------- share menu of the toolbar ---------- */
    EX.shareMenu = function (anchor) {
        CS.menu.at(anchor, [
            { label: "Export and create a link", sub: "Export in 1080p, save to your drive and copy a share link", icon: "link", action: function () { EX.start("1080"); } },
            { label: "Share project file", sub: "Copy a link to this project's .cine file", icon: "share-people", disabled: !CS.inArozOS(), action: function () { CS.app.shareProject(); } },
            { label: "Download captions (SRT)", icon: "captions", disabled: !CS.P.project.captions.segments.length, action: CS.captions.downloadSRT },
            "-",
            { label: "Save a still image of this frame", icon: "image", action: function () {
                var c = CS.stage.snapshot(1920);
                c.toBlob(function (b) { CS.download(b, safeName(CS.P.project.name) + " " + CS.fmtClock(CS.play.time).replace(":", "-") + ".png"); }, "image/png");
            } }
        ], { alignRight: true, className: "size-menu" });
    };
})();

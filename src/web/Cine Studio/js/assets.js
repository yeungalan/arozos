/*
    Cine Studio - media runtime

    Imports media (drive paths or local files, including Pixel Studio's
    layered images and Audio Studio projects), probes it, makes
    thumbnails and filmstrips, decodes audio, computes waveforms and noise
    suppression in WebAssembly, synthesises the library's music and sound
    effects with an OfflineAudioContext and speaks text to speech with the
    WebAssembly formant synthesiser.
*/
(function () {
    var A = CS.assets = {};
    var rt = {};            //media id -> runtime {img, buffer, peaks, denoised, thumb, probe}
    var genBuffers = {};    //generated audio id -> Promise<AudioBuffer>
    var thumbs = new Map(); //filmstrip frames
    var audioCtx = null;

    A.ctx = function () {
        if (!audioCtx) {
            var AC = window.AudioContext || window.webkitAudioContext;
            audioCtx = new AC({ latencyHint: "interactive" });
        }
        return audioCtx;
    };
    function R(id) { return rt[id] || (rt[id] = {}); }
    A.runtime = R;

    A.kindOf = function (name, mime) {
        var ext = CS.extOf(name);
        //Before the MIME type: a .psd may come as image/vnd.adobe.photoshop
        if (LAYERED.indexOf(ext) >= 0) { return "image"; }
        if (ext === "asproj") { return "audio"; }
        if (/^video\//.test(mime || "") || ["mp4", "webm", "mov", "mkv", "m4v", "ogv", "avi"].indexOf(ext) >= 0) { return "video"; }
        if (/^audio\//.test(mime || "") || ["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus", "weba"].indexOf(ext) >= 0) { return "audio"; }
        if (/^image\//.test(mime || "") || ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"].indexOf(ext) >= 0) { return "image"; }
        return "";
    };
    A.srcOf = function (m) {
        if (m.src) { return m.src; }
        if (m.vpath) { return CS.mediaURL(m.vpath); }
        return "";
    };

    /* ---------- documents of other ArozOS apps ---------- */
    /* Layered images (Pixel Studio, Photoshop, OpenRaster) are shown as their
       flattened image and Audio Studio projects as their mixdown. The media
       record keeps the document's own path, so a change saved in that app
       shows the next time the project opens; the flattened copy lives in a
       blob URL for this session only. */
    var LAYERED = ["psd", "psb", "ora"];
    A.EXTRA_EXTS = LAYERED.concat(["asproj"]);
    A.documentKind = function (name) {
        var ext = CS.extOf(name || "");
        return LAYERED.indexOf(ext) >= 0 ? "layered" : (ext === "asproj" ? "asproj" : "");
    };
    function fetchOk(url) {
        return fetch(url).then(function (r) {
            if (!r.ok) { throw new Error("HTTP " + r.status); }
            return r;
        });
    }
    //Pixel Studio's document worker reads the flattened image a layered file carries
    var docWorker = null, docSeq = 0, docPending = {};
    function readComposite(buffer, format) {
        if (!docWorker) {
            docWorker = new Worker("../Pixel Studio/js/docio.worker.js");
            docWorker.onmessage = function (e) {
                var msg = e.data, p = docPending[msg.id];
                if (!p || msg.ok === undefined) { return; }
                delete docPending[msg.id];
                if (msg.ok) { p.resolve(msg.result); } else { p.reject(new Error(msg.error || "unreadable file")); }
            };
            docWorker.onerror = function () {
                Object.keys(docPending).forEach(function (k) { docPending[k].reject(new Error("Pixel Studio is not installed")); });
                docPending = {};
            };
        }
        return new Promise(function (resolve, reject) {
            var id = ++docSeq;
            docPending[id] = { resolve: resolve, reject: reject };
            docWorker.postMessage({ id: id, op: "readComposite", format: format, buffer: buffer }, [buffer]);
        });
    }
    function flattenLayered(url, ext) {
        return fetchOk(url).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
            return readComposite(buf, ext === "ora" ? "ora" : "psd");
        }).then(function (img) {
            var c = document.createElement("canvas");
            c.width = img.width; c.height = img.height;
            c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer), img.width, img.height), 0, 0);
            return new Promise(function (resolve, reject) {
                c.toBlob(function (b) { if (b) { resolve(b); } else { reject(new Error("could not flatten the image")); } }, "image/png");
            });
        });
    }
    //An Audio Studio project: its rendered mixdown if it has one, else its clips mixed here
    function mixAsproj(url) {
        return fetchOk(url).then(function (r) { return r.json(); }).then(function (doc) {
            if (!doc || typeof doc !== "object") { throw new Error("not an Audio Studio project"); }
            var keys = ["mixdown", "master", "rendered", "output", "render", "audio"];
            for (var i = 0; i < keys.length; i++) {
                var v = doc[keys[i]];
                if (typeof v === "string" && v.indexOf("data:audio") === 0) { return fetchOk(v).then(function (r) { return r.blob(); }); }
                if (typeof v === "string" && v.indexOf(":/") > 0) { return fetchOk(CS.mediaURL(v)).then(function (r) { return r.blob(); }); }
            }
            var specs = A.asprojClips(doc);
            if (!specs.length) { throw new Error("no audio found in the project"); }
            return Promise.all(specs.map(function (s) {
                var u = s.src.indexOf("data:") === 0 ? s.src : (s.src.indexOf(":/") > 0 ? CS.mediaURL(s.src) : s.src);
                return fetchOk(u).then(function (r) { return r.arrayBuffer(); }).then(function (ab) { return A.ctx().decodeAudioData(ab); });
            })).then(function (bufs) {
                var sr = 44100, end = 0;
                var len = function (s, b) { return Math.max(0, (s.out !== null ? s.out : b.duration) - s.in); };
                specs.forEach(function (s, k) { end = Math.max(end, s.start + len(s, bufs[k])); });
                if (end <= 0) { throw new Error("the project is empty"); }
                var off = new OfflineAudioContext(2, Math.ceil(end * sr), sr);
                specs.forEach(function (s, k) {
                    var n = off.createBufferSource(), g = off.createGain();
                    n.buffer = bufs[k];
                    g.gain.value = CS.clamp(s.volume, 0, 4);
                    n.connect(g); g.connect(off.destination);
                    n.start(Math.max(0, s.start), Math.max(0, s.in), Math.max(0.01, len(s, bufs[k])));
                });
                return off.startRendering();
            }).then(function (buf) { return new Blob([A.encodeWav(buf)], { type: "audio/wav" }); });
        });
    }
    //Clips at doc.clips or doc.tracks[n].clips, with the field names Audio Studio has used
    A.asprojClips = function (doc) {
        var specs = [];
        function push(c, gain) {
            if (!c || typeof c !== "object") { return; }
            var src = c.src || c.data || c.vpath || c.file || c.url || "";
            if (typeof src !== "string" || !src) { return; }
            var vol = parseFloat(c.volume !== undefined ? c.volume : c.gain);
            specs.push({
                src: src,
                start: parseFloat(c.start !== undefined ? c.start : c.offset) || 0,
                in: parseFloat(c.in !== undefined ? c.in : c.trim) || 0,
                out: c.out !== undefined ? parseFloat(c.out) : null,
                volume: (isNaN(vol) ? 1 : vol) * gain
            });
        }
        if (Array.isArray(doc.clips)) { doc.clips.forEach(function (c) { push(c, 1); }); }
        if (Array.isArray(doc.tracks)) {
            doc.tracks.forEach(function (tr) {
                if (!tr || tr.muted || !Array.isArray(tr.clips)) { return; }
                var g = parseFloat(tr.volume !== undefined ? tr.volume : tr.gain);
                tr.clips.forEach(function (c) { push(c, isNaN(g) ? 1 : g); });
            });
        }
        return specs;
    };
    //AudioBuffer to 16-bit PCM WAV
    A.encodeWav = function (buffer) {
        var ch = Math.min(2, buffer.numberOfChannels), sr = buffer.sampleRate, n = buffer.length;
        var bytes = 44 + n * ch * 2, ab = new ArrayBuffer(bytes), dv = new DataView(ab);
        var ws = function (o, s) { for (var i = 0; i < s.length; i++) { dv.setUint8(o + i, s.charCodeAt(i)); } };
        ws(0, "RIFF"); dv.setUint32(4, bytes - 8, true); ws(8, "WAVEfmt ");
        dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
        dv.setUint32(24, sr, true); dv.setUint32(28, sr * ch * 2, true); dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
        ws(36, "data"); dv.setUint32(40, n * ch * 2, true);
        var chans = [], o = 44;
        for (var c = 0; c < ch; c++) { chans.push(buffer.getChannelData(c)); }
        for (var i = 0; i < n; i++) {
            for (var c2 = 0; c2 < ch; c2++) { dv.setInt16(o, Math.max(-1, Math.min(1, chans[c2][i])) * 32767, true); o += 2; }
        }
        return ab;
    };
    /* Replace a document's source with its flattened image or mixdown (once per session) */
    function openDocument(m) {
        var dk = A.documentKind(m.name || m.vpath);
        var r = R(m.id);
        if (!dk || r.docSrc) { return Promise.resolve(); }
        var raw = m.src || (m.vpath ? CS.mediaURL(m.vpath) : "");
        //Always settle with docSrc set or an error: probe() retries until docSrc exists
        if (!raw) { return Promise.reject(new Error("the file is missing")); }
        var p = dk === "layered" ? flattenLayered(raw, CS.extOf(m.name || m.vpath)) : mixAsproj(raw);
        return p.then(function (blob) {
            if (m.src && m.src.indexOf("blob:") === 0) { URL.revokeObjectURL(m.src); }
            r.docSrc = m.src = URL.createObjectURL(blob);
        });
    }

    /* ---------- probing ---------- */
    function probe(m) {
        if (A.documentKind(m.name || m.vpath) && !R(m.id).docSrc) {
            return openDocument(m).then(function () { return probe(m); }, function (e) {
                m.error = "Could not open " + (m.name || "the file") + ": " + e.message;
                return m;
            });
        }
        var src = A.srcOf(m);
        return new Promise(function (resolve) {
            if (m.kind === "image") {
                var img = new Image();
                img.onload = function () {
                    m.width = img.naturalWidth || 1280; m.height = img.naturalHeight || 720;
                    R(m.id).img = img;
                    resolve(m);
                };
                img.onerror = function () { m.error = "Could not open the image"; resolve(m); };
                img.src = src;
                return;
            }
            var el = document.createElement(m.kind === "audio" ? "audio" : "video");
            el.preload = "metadata";
            el.muted = true;
            el.playsInline = true;
            var done = false;
            function finish() {
                if (done) { return; }
                done = true;
                if (isFinite(el.duration) && el.duration > 0) { m.duration = el.duration; }
                if (m.kind === "video") { m.width = el.videoWidth || 1280; m.height = el.videoHeight || 720; }
                resolve(m);
            }
            el.onloadedmetadata = function () {
                if (el.duration === Infinity) {
                    //WebM recorded by MediaRecorder: seek far to learn the duration
                    el.currentTime = 1e9;
                    el.ontimeupdate = function () { el.ontimeupdate = null; el.currentTime = 0; finish(); };
                } else { finish(); }
            };
            el.onerror = function () { m.error = "Could not open the file"; done = true; resolve(m); };
            el.src = src;
            setTimeout(finish, 15000);
        });
    }
    A.probe = probe;

    /* ---------- import ---------- */
    A.importFiles = function (files, opts) {
        opts = opts || {};
        var list = Array.prototype.slice.call(files || []);
        var recs = [];
        list.forEach(function (f) {
            var kind = A.kindOf(f.name, f.type);
            if (!kind) { CS.toast(f.name + " is not a supported media file", { kind: "error" }); return; }
            var m = CS.P.addMediaRecord({ name: f.name, kind: kind, src: URL.createObjectURL(f), size: f.size, duration: kind === "image" ? 0 : 0, importing: true, recorded: !!opts.recorded });
            recs.push(m);
            probe(m).then(function () {
                m.importing = false;
                A.prepare(m);
                CS.bus.emit("media:changed");
                if (opts.onReady) { opts.onReady(m); }
            });
            //Keep a copy on the drive so the project can be reopened later
            if (CS.inArozOS()) {
                var dir = CS.APP_ROOT + "/" + (opts.recorded ? "Recordings" : "Media");
                var name = uniqueName(f.name);
                m.uploading = 0;
                CS.upload(f, name, dir, function (p) { m.uploading = p; CS.bus.emit("media:progress", m); }).then(function (vpath) {
                    m.vpath = vpath;
                    delete m.uploading;
                    CS.P.touch();
                    CS.bus.emit("media:changed");
                }).catch(function (e) {
                    delete m.uploading;
                    CS.toast("Could not copy " + f.name + " to your drive: " + e.message, { kind: "error" });
                    CS.bus.emit("media:changed");
                });
            }
        });
        if (recs.length) { CS.bus.emit("media:changed"); }
        return recs;
    };
    function uniqueName(name) {
        var stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
        return CS.stripExt(name).replace(/[\\\/:*?"<>|]/g, "_") + "_" + stamp + (CS.extOf(name) ? "." + CS.extOf(name) : "");
    }

    A.importVpaths = function (files) {
        var recs = [];
        (files || []).forEach(function (f) {
            var kind = A.kindOf(f.filename || f.filepath);
            if (!kind) { CS.toast((f.filename || f.filepath) + " is not a supported media file", { kind: "error" }); return; }
            var existing = CS.P.project.media.filter(function (m) { return m.vpath === f.filepath; })[0];
            if (existing) { recs.push(existing); return; }
            var m = CS.P.addMediaRecord({ name: f.filename || CS.baseName(f.filepath), kind: kind, vpath: f.filepath, importing: true });
            recs.push(m);
            probe(m).then(function () { m.importing = false; A.prepare(m); CS.bus.emit("media:changed"); });
        });
        return recs;
    };

    /* Start background work for a media record: thumbnail, audio, peaks */
    A.prepare = function (m) {
        if (m.error) { return; }
        if (m.kind === "video" || m.kind === "image") { A.thumb(m); }
        if (m.kind === "video" || m.kind === "audio") {
            A.audio(m).then(function () { return A.peaks(m); }).then(function () { CS.bus.emit("thumbs"); }).catch(function () { /* no audio */ });
        }
    };

    /* Reopen every media record of a loaded project */
    A.restoreAll = function (project) {
        project.media.forEach(function (m) {
            if (m.tts) {
                m.importing = true;
                A.ttsBuffer(m).then(function () { m.importing = false; A.peaks(m); CS.bus.emit("media:changed"); CS.bus.emit("thumbs"); })
                    .catch(function (e) { m.error = e.message; CS.bus.emit("media:changed"); });
                return;
            }
            if (!A.srcOf(m)) { m.error = "Media file is missing"; return; }
            m.importing = true;
            probe(m).then(function () { m.importing = false; A.prepare(m); CS.bus.emit("media:changed"); });
        });
    };

    /* ---------- images ---------- */
    A.image = function (m) {
        var r = R(m.id);
        if (r.img) { return r.img; }
        var img = new Image();
        img.src = A.srcOf(m);
        r.img = img;
        return img;
    };

    /* ---------- thumbnails and filmstrips ---------- */
    var stripQueue = [], stripBusy = {};
    function frameCanvas(src, w, h) {
        var c = document.createElement("canvas");
        c.width = w; c.height = h;
        var g = c.getContext("2d");
        var sw = src.videoWidth || src.naturalWidth || src.width, sh = src.videoHeight || src.naturalHeight || src.height;
        //cover
        var s = Math.max(w / sw, h / sh), dw = sw * s, dh = sh * s;
        g.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
        return c;
    }
    A.thumb = function (m) {
        var r = R(m.id);
        if (r.thumbP) { return r.thumbP; }
        r.thumbP = new Promise(function (resolve) {
            if (m.kind === "image") {
                var img = A.image(m);
                var go = function () { r.thumb = frameCanvas(img, 320, 180); resolve(r.thumb); CS.bus.emit("thumbs"); };
                if (img.complete && img.naturalWidth) { go(); } else { img.addEventListener("load", go); img.addEventListener("error", function () { resolve(null); }); }
                return;
            }
            if (m.kind !== "video") { resolve(null); return; }
            stripFrame(m, Math.min(1, (m.duration || 2) / 4), 320, 180).then(function (c) { r.thumb = c; resolve(c); CS.bus.emit("thumbs"); });
        });
        return r.thumbP;
    };
    function stripVideo(m) {
        var r = R(m.id);
        if (!r.stripEl) {
            var v = document.createElement("video");
            v.muted = true; v.preload = "auto"; v.playsInline = true;
            v.src = A.srcOf(m);
            r.stripEl = v;
        }
        return r.stripEl;
    }
    function stripFrame(m, t, w, h) {
        return new Promise(function (resolve) {
            stripQueue.push({ m: m, t: t, w: w, h: h, resolve: resolve });
            pumpStrip(m.id);
        });
    }
    function pumpStrip(mid) {
        if (stripBusy[mid]) { return; }
        var idx = stripQueue.findIndex(function (q) { return q.m.id === mid; });
        if (idx < 0) { return; }
        var job = stripQueue.splice(idx, 1)[0];
        stripBusy[mid] = true;
        var v = stripVideo(job.m);
        var finished = false;
        function done(c) {
            if (finished) { return; }
            finished = true;
            stripBusy[mid] = false;
            job.resolve(c);
            setTimeout(function () { pumpStrip(mid); }, 0);
        }
        function grab() {
            try { done(frameCanvas(v, job.w, job.h)); } catch (e) { done(null); }
        }
        function seek() {
            var target = CS.clamp(job.t, 0, Math.max(0, (v.duration || job.m.duration || 0) - 0.05));
            if (Math.abs(v.currentTime - target) < 0.01 && v.readyState >= 2) { grab(); return; }
            v.onseeked = function () { v.onseeked = null; grab(); };
            v.currentTime = target;
        }
        if (v.readyState >= 1) { seek(); } else { v.addEventListener("loadedmetadata", seek, { once: true }); v.addEventListener("error", function () { done(null); }, { once: true }); }
        setTimeout(function () { done(null); }, 8000);
    }
    /* A filmstrip frame for the timeline, or null while it is being made */
    A.stripFrame = function (m, t, step) {
        var q = Math.max(0, Math.round(t / step) * step);
        var key = m.id + "@" + q.toFixed(2);
        var hit = thumbs.get(key);
        if (hit) { return hit === "pending" ? null : hit; }
        if (m.kind === "image") {
            var r = R(m.id);
            if (r.thumb) { return r.thumb; }
            A.thumb(m);
            return null;
        }
        thumbs.set(key, "pending");
        var h = 64, w = Math.round(h * (m.width || 16) / (m.height || 9));
        stripFrame(m, q, Math.min(w, 160), h).then(function (c) {
            if (c) { thumbs.set(key, c); } else { thumbs.delete(key); }
            notifyThumbs();
        });
        return null;
    };
    var notifyThumbs = CS.debounce(function () { CS.bus.emit("thumbs"); }, 60);

    /* ---------- audio ---------- */
    A.audio = function (m) {
        var r = R(m.id);
        if (r.bufferP) { return r.bufferP; }
        if (m.tts) { return A.ttsBuffer(m); }
        r.bufferP = fetch(A.srcOf(m)).then(function (resp) {
            if (!resp.ok) { throw new Error("HTTP " + resp.status); }
            return resp.arrayBuffer();
        }).then(function (ab) {
            return new Promise(function (resolve, reject) {
                //The promise form rejects as well as calling reject: handle it, or a file without sound reports an uncaught error
                var q = A.ctx().decodeAudioData(ab, resolve, reject);
                if (q && typeof q.catch === "function") { q.catch(function () { /* reported through reject */ }); }
            });
        }).then(function (buf) {
            r.buffer = buf;
            if (m.kind === "video") { m.hasAudio = true; }
            if (!m.duration) { m.duration = buf.duration; }
            return buf;
        }).catch(function (e) {
            if (m.kind === "video") { m.hasAudio = false; CS.bus.emit("thumbs"); }
            throw e;
        });
        return r.bufferP;
    };
    A.buffer = function (m) { return R(m.id).buffer || null; };
    function mono(buf) {
        var n = buf.length, out = new Float32Array(n);
        for (var c = 0; c < buf.numberOfChannels; c++) {
            var d = buf.getChannelData(c);
            for (var i = 0; i < n; i++) { out[i] += d[i] / buf.numberOfChannels; }
        }
        return out;
    }
    A.mono = mono;
    function jsPeaks(samples, buckets) {
        var out = new Float32Array(buckets * 2), per = samples.length / buckets;
        for (var b = 0; b < buckets; b++) {
            var lo = 0, hi = 0, s = Math.floor(b * per), e = Math.min(samples.length, Math.floor((b + 1) * per));
            for (var i = s; i < e; i++) { var v = samples[i]; if (v < lo) { lo = v; } if (v > hi) { hi = v; } }
            out[b * 2] = lo; out[b * 2 + 1] = hi;
        }
        return out;
    }
    /* min/max pairs, 100 per second of source */
    A.peaks = function (m) {
        var r = R(m.id);
        if (r.peaksP) { return r.peaksP; }
        r.peaksP = A.audio(m).then(function (buf) {
            var samples = mono(buf);
            var buckets = Math.max(1, Math.ceil(buf.duration * 100));
            var p = CS.wasm.available() ? CS.wasm.peaks(samples, buckets).catch(function () { return jsPeaks(samples, buckets); }) : Promise.resolve(jsPeaks(samples, buckets));
            return p.then(function (pk) { r.peaks = pk; r.peakRate = buckets / buf.duration; CS.bus.emit("thumbs"); return pk; });
        });
        return r.peaksP;
    };
    A.peakData = function (m) { var r = rt[m.id]; return r && r.peaks ? { peaks: r.peaks, rate: r.peakRate } : null; };

    /* Noise suppressed copy of a media's audio, made by the WebAssembly spectral gate */
    A.denoised = function (m) {
        var r = R(m.id);
        if (r.denoisedP) { return r.denoisedP; }
        r.denoisedP = A.audio(m).then(function (buf) {
            if (!CS.wasm.available()) { throw new Error("WebAssembly is not available"); }
            var chans = [];
            for (var c = 0; c < buf.numberOfChannels; c++) { chans.push(buf.getChannelData(c)); }
            return Promise.all(chans.map(function (d) { return CS.wasm.denoise(d, 0.85); })).then(function (outs) {
                var nb = A.ctx().createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
                outs.forEach(function (o, i) { nb.copyToChannel(o.subarray(0, buf.length), i); });
                r.denoised = nb;
                return nb;
            });
        });
        return r.denoisedP;
    };
    A.denoisedBuffer = function (m) { var r = rt[m.id]; return r && r.denoised ? r.denoised : null; };

    /* Silent spans of a media's audio (WebAssembly), used by the smart tools */
    A.silences = function (m, threshold, minDur) {
        return A.audio(m).then(function (buf) {
            return CS.wasm.silence(mono(buf), buf.sampleRate, threshold || -42, minDur || 0.6);
        });
    };

    /* ---------- text to speech ---------- */
    A.ttsBuffer = function (m) {
        var r = R(m.id);
        if (r.bufferP) { return r.bufferP; }
        var p = m.tts;
        r.bufferP = A.speak(p.text, p.voice, p.rate, p.pitch).then(function (buf) {
            r.buffer = buf;
            m.duration = buf.duration;
            return buf;
        });
        return r.bufferP;
    };
    A.speak = function (text, voice, rate, pitch) {
        var t = String(text || "").trim();
        if (!t) { return Promise.reject(new Error("Type some text first")); }
        return CS.wasm.tts(t, voice || "Nova", rate || 1, pitch || 0).then(function (res) {
            var ctx = A.ctx();
            var buf = ctx.createBuffer(1, Math.max(1, res.samples.length), res.sampleRate);
            buf.copyToChannel(res.samples, 0);
            return buf;
        });
    };
    A.addTTSMedia = function (params) {
        var name = params.text.trim().split(/\s+/).slice(0, 6).join(" ");
        var m = CS.P.addMediaRecord({ name: (name.length > 40 ? name.slice(0, 40) + "..." : name) || "Speech", kind: "audio", tts: params, importing: true });
        return A.ttsBuffer(m).then(function () {
            m.importing = false;
            A.peaks(m);
            CS.bus.emit("media:changed");
            return m;
        });
    };

    /* ---------- generated music and sound effects ---------- */
    var SFX_LEN = { "whoosh": 1.2, "pop": 0.4, "ding": 1.6, "click": 0.2, "swoosh-up": 1.4, "drum-roll": 3, "cymbal-crash": 2.5, "laser": 0.8,
        "coin": 0.7, "notification": 1.2, "heartbeat": 3.2, "applause": 4, "rain": 8, "wind": 8, "ocean-waves": 10, "camera-shutter": 0.5,
        "typing": 3, "boing": 1, "record-scratch": 1, "level-up": 1.6 };
    A.genDuration = function (genId) {
        var li = CS.libraryItem(genId);
        if (!li) { return 0; }
        if (li.kind === "music") { return li.dur || 30; }
        if (li.kind === "sfx") { return SFX_LEN[li.preset] || 2; }
        return 0;
    };
    A.genBuffer = function (genId) {
        if (genBuffers[genId]) { return genBuffers[genId]; }
        var li = CS.libraryItem(genId);
        if (!li) { return Promise.reject(new Error("Unknown sound")); }
        var p = li.kind === "music" ? synthMusic(li) : synthSfx(li.preset, A.genDuration(genId));
        genBuffers[genId] = p.then(function (b) { genBuffers[genId].buffer = b; return b; });
        return genBuffers[genId];
    };
    A.genBufferNow = function (genId) { var p = genBuffers[genId]; return p && p.buffer ? p.buffer : null; };
    A.genPeaks = function (genId) {
        var key = "gen:" + genId;
        var r = R(key);
        if (r.peaksP) { return r.peaksP; }
        r.peaksP = A.genBuffer(genId).then(function (buf) {
            var buckets = Math.max(1, Math.ceil(buf.duration * 100));
            return CS.wasm.peaks(mono(buf), buckets).catch(function () { return jsPeaks(mono(buf), buckets); }).then(function (pk) {
                r.peaks = pk; r.peakRate = buckets / buf.duration; CS.bus.emit("thumbs"); return pk;
            });
        });
        return r.peaksP;
    };
    A.genPeakData = function (genId) { var r = rt["gen:" + genId]; return r && r.peaks ? { peaks: r.peaks, rate: r.peakRate } : null; };

    function offline(dur, channels) {
        var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        return new OAC(channels || 2, Math.ceil(44100 * dur), 44100);
    }
    function noiseBuffer(ctx, dur, seed) {
        var b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate), d = b.getChannelData(0), rnd = CS.rand(seed || 7);
        for (var i = 0; i < d.length; i++) { d[i] = rnd() * 2 - 1; }
        return b;
    }
    function env(g, t, a, peak, dcy, sus, rel, end) {
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(peak, t + a);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * sus), t + a + dcy);
        g.gain.setValueAtTime(Math.max(0.0001, peak * sus), Math.max(t + a + dcy, end - rel));
        g.gain.exponentialRampToValueAtTime(0.0001, end);
    }
    function tone(ctx, out, type, freq, t, dur, vol, opts) {
        opts = opts || {};
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq, t);
        if (opts.slideTo) { o.frequency.exponentialRampToValueAtTime(opts.slideTo, t + (opts.slideTime || dur)); }
        if (opts.detune) { o.detune.value = opts.detune; }
        env(g, t, opts.a || 0.005, vol, opts.d || 0.1, opts.s === undefined ? 0.6 : opts.s, opts.r || 0.08, t + dur);
        o.connect(g);
        if (opts.filter) {
            var f = ctx.createBiquadFilter();
            f.type = "lowpass"; f.frequency.value = opts.filter; f.Q.value = 0.7;
            g.connect(f); f.connect(out);
        } else { g.connect(out); }
        o.start(t); o.stop(t + dur + 0.05);
    }
    function noiseHit(ctx, out, t, dur, vol, type, freq, q) {
        var s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
        s.buffer = noiseBuffer(ctx, dur + 0.05, Math.floor(t * 1000) + 3);
        f.type = type || "highpass"; f.frequency.value = freq || 6000; f.Q.value = q || 0.8;
        env(g, t, 0.002, vol, dur * 0.4, 0.2, dur * 0.4, t + dur);
        s.connect(f); f.connect(g); g.connect(out);
        s.start(t); s.stop(t + dur + 0.05);
    }
    function kick(ctx, out, t, vol) { tone(ctx, out, "sine", 150, t, 0.35, vol, { slideTo: 42, slideTime: 0.25, d: 0.2, s: 0.3 }); }
    function snare(ctx, out, t, vol) { noiseHit(ctx, out, t, 0.2, vol, "bandpass", 1800, 0.6); tone(ctx, out, "triangle", 190, t, 0.12, vol * 0.5, { d: 0.08, s: 0.2 }); }
    function hat(ctx, out, t, vol) { noiseHit(ctx, out, t, 0.06, vol, "highpass", 7500); }

    var MOODS = {
        upbeat: { prog: [0, 5, 3, 4], minor: false, wave: "sawtooth", kick: [0, 2], snare: [1, 3], hats: 8, bass: "octaves", lead: true },
        happy: { prog: [0, 3, 4, 0], minor: false, wave: "triangle", kick: [0, 2], snare: [1, 3], hats: 4, bass: "root", lead: true, pluck: true },
        synth: { prog: [0, 5, 3, 4], minor: true, wave: "sawtooth", kick: [0, 1, 2, 3], snare: [1, 3], hats: 8, bass: "eighths", lead: true },
        lofi: { prog: [1, 4, 0, 5], minor: false, wave: "triangle", kick: [0, 2.5], snare: [1, 3], hats: 4, bass: "root", lead: false, swing: true },
        epic: { prog: [0, 5, 2, 6], minor: true, wave: "sawtooth", kick: [0], snare: [2], hats: 0, bass: "root", lead: false, strings: true },
        rock: { prog: [0, 3, 4, 3], minor: false, wave: "square", kick: [0, 1.5, 2], snare: [1, 3], hats: 8, bass: "eighths", lead: true, distort: true },
        sad: { prog: [0, 5, 3, 4], minor: true, wave: "sine", kick: [], snare: [], hats: 0, bass: "root", lead: false, piano: true },
        corporate: { prog: [0, 4, 5, 3], minor: false, wave: "triangle", kick: [0, 2], snare: [1, 3], hats: 8, bass: "root", lead: false, pluck: true }
    };
    function midi(n) { return 440 * Math.pow(2, (n - 69) / 12); }
    function synthMusic(li) {
        var mood = MOODS[li.mood] || MOODS.upbeat;
        var dur = li.dur || 30, bpm = li.bpm || 100, beat = 60 / bpm, bar = beat * 4;
        var ctx = offline(dur, 2);
        var master = ctx.createGain();
        master.gain.value = 0.5;
        var comp = ctx.createDynamicsCompressor();
        master.connect(comp); comp.connect(ctx.destination);
        var scale = mood.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
        var root = 48 + (li.key || 0);
        var bars = Math.ceil(dur / bar);
        var rnd = CS.rand(CS.hashString(li.id));
        var drumBus = ctx.createGain(); drumBus.gain.value = 0.9; drumBus.connect(master);
        var padBus = ctx.createGain(); padBus.gain.value = 0.35; padBus.connect(master);
        if (mood.distort) {
            var ws = ctx.createWaveShaper(), curve = new Float32Array(1024);
            for (var ci = 0; ci < 1024; ci++) { var x = ci / 512 - 1; curve[ci] = Math.tanh(x * 3); }
            ws.curve = curve;
            padBus.disconnect(); padBus.connect(ws); ws.connect(master);
        }
        for (var b = 0; b < bars; b++) {
            var t0 = b * bar;
            if (t0 >= dur) { break; }
            var deg = mood.prog[b % mood.prog.length];
            var chord = [0, 2, 4].map(function (k) {
                var d = deg + k;
                return root + scale[d % 7] + 12 * Math.floor(d / 7);
            });
            var intro = b === 0, outro = t0 + bar >= dur - 0.01;
            //Pad / chord
            chord.forEach(function (n, i) {
                if (mood.piano) {
                    [0, 1, 2, 3].forEach(function (k) { tone(ctx, padBus, "sine", midi(chord[(k + i) % 3] + 12), t0 + k * beat, beat * 1.6, 0.18, { d: 0.6, s: 0.15, r: 0.3 }); });
                } else if (mood.pluck) {
                    [0, 1, 2, 3].forEach(function (k) { tone(ctx, padBus, mood.wave, midi(n + 12), t0 + k * beat + (i * 0.02), beat * 0.6, 0.12, { d: 0.15, s: 0.1, filter: 2600 }); });
                } else {
                    tone(ctx, padBus, mood.wave, midi(n + 12), t0, bar, mood.strings ? 0.14 : 0.1, { a: mood.strings ? 0.6 : 0.05, d: 0.4, s: 0.7, r: 0.3, filter: mood.strings ? 1800 : 1400, detune: (i - 1) * 6 });
                }
            });
            //Bass
            var bn = midi(chord[0] - 12);
            if (mood.bass === "eighths") {
                for (var e = 0; e < 8; e++) { tone(ctx, master, "sawtooth", bn, t0 + e * beat / 2, beat / 2 * 0.9, 0.16, { d: 0.05, s: 0.6, filter: 500 }); }
            } else if (mood.bass === "octaves") {
                for (var o2 = 0; o2 < 8; o2++) { tone(ctx, master, "square", o2 % 2 ? bn * 2 : bn, t0 + o2 * beat / 2, beat / 2 * 0.8, 0.12, { d: 0.05, s: 0.5, filter: 700 }); }
            } else {
                tone(ctx, master, "sine", bn, t0, beat * 1.9, 0.3, { d: 0.2, s: 0.7 });
                tone(ctx, master, "sine", bn, t0 + beat * 2, beat * 1.9, 0.3, { d: 0.2, s: 0.7 });
            }
            //Drums (sparse in the first and last bars)
            if (!intro || mood.kick.length > 2) {
                mood.kick.forEach(function (k) { kick(ctx, drumBus, t0 + k * beat, 0.8); });
                mood.snare.forEach(function (k) { if (!intro) { snare(ctx, drumBus, t0 + k * beat, 0.4); } });
                for (var h = 0; h < mood.hats; h++) {
                    var sw = mood.swing && h % 2 ? beat * 4 / mood.hats * 0.18 : 0;
                    hat(ctx, drumBus, t0 + h * bar / mood.hats + sw, h % 2 ? 0.08 : 0.14);
                }
            }
            //Lead melody on chord tones
            if (mood.lead && !intro && !outro) {
                for (var n2 = 0; n2 < 8; n2++) {
                    if (rnd() < 0.35) { continue; }
                    var pick = chord[Math.floor(rnd() * 3)] + 24 + (rnd() < 0.3 ? scale[1] : 0);
                    tone(ctx, master, mood.wave === "sawtooth" ? "square" : "triangle", midi(pick), t0 + n2 * beat / 2, beat / 2 * 0.9, 0.06, { d: 0.08, s: 0.4, filter: 3200 });
                }
            }
        }
        //Fade out the last two seconds
        master.gain.setValueAtTime(0.5, Math.max(0, dur - 2));
        master.gain.linearRampToValueAtTime(0.0001, dur);
        return ctx.startRendering();
    }

    function synthSfx(id, dur) {
        var ctx = offline(dur, 2), out = ctx.createGain();
        out.gain.value = 0.8;
        out.connect(ctx.destination);
        var i;
        switch (id) {
            case "whoosh":
            case "swoosh-up": {
                var s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
                s.buffer = noiseBuffer(ctx, dur, 11);
                f.type = "bandpass"; f.Q.value = 1.4;
                f.frequency.setValueAtTime(id === "whoosh" ? 3000 : 300, 0);
                f.frequency.exponentialRampToValueAtTime(id === "whoosh" ? 250 : 4500, dur * 0.9);
                g.gain.setValueAtTime(0.0001, 0); g.gain.linearRampToValueAtTime(0.9, dur * 0.45); g.gain.exponentialRampToValueAtTime(0.0001, dur);
                s.connect(f); f.connect(g); g.connect(out); s.start(0);
                break;
            }
            case "pop": tone(ctx, out, "sine", 900, 0, 0.15, 0.8, { slideTo: 300, slideTime: 0.08, d: 0.05, s: 0.2 }); break;
            case "ding": tone(ctx, out, "sine", 1318, 0, dur, 0.6, { d: 0.3, s: 0.3, r: 1 }); tone(ctx, out, "sine", 2636, 0, dur * 0.6, 0.2, { d: 0.2, s: 0.2, r: 0.5 }); break;
            case "click": noiseHit(ctx, out, 0, 0.03, 0.9, "highpass", 2500); tone(ctx, out, "square", 2000, 0, 0.02, 0.3, { d: 0.01, s: 0.1 }); break;
            case "drum-roll":
                for (i = 0; i < dur * 22; i++) { snare(ctx, out, i / 22, 0.15 + 0.35 * i / (dur * 22)); }
                kick(ctx, out, dur - 0.4, 1); noiseHit(ctx, out, dur - 0.4, 0.4, 0.5, "highpass", 5000);
                break;
            case "cymbal-crash": noiseHit(ctx, out, 0, dur, 0.8, "highpass", 5000); break;
            case "laser": tone(ctx, out, "sawtooth", 1800, 0, 0.6, 0.4, { slideTo: 120, slideTime: 0.5, filter: 3000 }); break;
            case "coin": tone(ctx, out, "square", 988, 0, 0.08, 0.3, { s: 0.8 }); tone(ctx, out, "square", 1319, 0.08, 0.5, 0.3, { d: 0.2, s: 0.3 }); break;
            case "notification": tone(ctx, out, "sine", 880, 0, 0.25, 0.5, { d: 0.1, s: 0.3 }); tone(ctx, out, "sine", 1175, 0.18, 0.8, 0.5, { d: 0.2, s: 0.3, r: 0.4 }); break;
            case "heartbeat":
                for (i = 0; i < 4; i++) { kick(ctx, out, i * 0.8, 0.9); kick(ctx, out, i * 0.8 + 0.22, 0.6); }
                break;
            case "applause":
                for (i = 0; i < dur * 60; i++) { noiseHit(ctx, out, i / 60 + Math.random() * 0.01, 0.04, 0.12 * Math.min(1, (dur - i / 60) / 1.2), "bandpass", 1500 + Math.random() * 2500, 1); }
                break;
            case "rain":
            case "wind":
            case "ocean-waves": {
                var s2 = ctx.createBufferSource(), f2 = ctx.createBiquadFilter(), g2 = ctx.createGain();
                s2.buffer = noiseBuffer(ctx, dur, 21);
                f2.type = id === "rain" ? "highpass" : "lowpass";
                f2.frequency.value = id === "rain" ? 1200 : (id === "wind" ? 500 : 700);
                g2.gain.value = 0.4;
                if (id !== "rain") {
                    var lfo = ctx.createOscillator(), lg = ctx.createGain();
                    lfo.frequency.value = id === "wind" ? 0.25 : 0.12;
                    lg.gain.value = id === "wind" ? 300 : 450;
                    lfo.connect(lg); lg.connect(f2.frequency); lfo.start(0);
                    var lfo2 = ctx.createOscillator(), lg2 = ctx.createGain();
                    lfo2.frequency.value = id === "wind" ? 0.17 : 0.12; lg2.gain.value = 0.3;
                    lfo2.connect(lg2); lg2.connect(g2.gain); lfo2.start(0);
                }
                s2.connect(f2); f2.connect(g2); g2.connect(out); s2.start(0);
                if (id === "rain") { for (i = 0; i < dur * 30; i++) { noiseHit(ctx, out, Math.random() * dur, 0.02, 0.15, "highpass", 4000); } }
                out.gain.setValueAtTime(0.8, dur - 1); out.gain.linearRampToValueAtTime(0.0001, dur);
                break;
            }
            case "camera-shutter": noiseHit(ctx, out, 0, 0.05, 0.9, "bandpass", 3000, 2); noiseHit(ctx, out, 0.12, 0.08, 0.7, "bandpass", 2200, 2); break;
            case "typing":
                for (i = 0; i < dur * 9; i++) { noiseHit(ctx, out, i / 9 + Math.random() * 0.04, 0.03, 0.5, "bandpass", 2500 + Math.random() * 1500, 3); }
                break;
            case "boing": tone(ctx, out, "sine", 200, 0, 0.9, 0.7, { slideTo: 600, slideTime: 0.15, d: 0.5, s: 0.2 }); break;
            case "record-scratch": {
                var s3 = ctx.createBufferSource(), f3 = ctx.createBiquadFilter();
                s3.buffer = noiseBuffer(ctx, dur, 5);
                f3.type = "bandpass"; f3.Q.value = 6;
                f3.frequency.setValueAtTime(400, 0); f3.frequency.linearRampToValueAtTime(2500, 0.15); f3.frequency.linearRampToValueAtTime(300, 0.45); f3.frequency.linearRampToValueAtTime(1800, 0.7);
                var g3 = ctx.createGain(); env(g3, 0, 0.01, 0.9, 0.3, 0.5, 0.2, dur);
                s3.connect(f3); f3.connect(g3); g3.connect(out); s3.start(0);
                break;
            }
            case "level-up":
                [523, 659, 784, 1047].forEach(function (fr, k) { tone(ctx, out, "square", fr, k * 0.12, k === 3 ? 0.8 : 0.12, 0.25, { d: 0.05, s: 0.6, filter: 4000 }); });
                break;
            default: tone(ctx, out, "sine", 660, 0, dur, 0.5);
        }
        return ctx.startRendering();
    }

    /* Short preview of library audio in the side panel */
    var previewSrc = null;
    A.preview = function (genId, onEnd) {
        A.stopPreview();
        return A.genBuffer(genId).then(function (buf) {
            var ctx = A.ctx();
            if (ctx.state === "suspended") { ctx.resume(); }
            var s = ctx.createBufferSource();
            s.buffer = buf;
            s.connect(ctx.destination);
            s.onended = function () { if (previewSrc === s) { previewSrc = null; if (onEnd) { onEnd(); } } };
            s.start();
            previewSrc = s;
        });
    };
    A.previewBuffer = function (buf, onEnd) {
        A.stopPreview();
        var ctx = A.ctx();
        if (ctx.state === "suspended") { ctx.resume(); }
        var s = ctx.createBufferSource();
        s.buffer = buf;
        s.connect(ctx.destination);
        s.onended = function () { if (previewSrc === s) { previewSrc = null; if (onEnd) { onEnd(); } } };
        s.start();
        previewSrc = s;
    };
    A.stopPreview = function () {
        if (previewSrc) { try { previewSrc.stop(); } catch (e) { /* already stopped */ } previewSrc = null; }
    };
})();

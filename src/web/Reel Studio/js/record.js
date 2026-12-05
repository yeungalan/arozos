/*
    Reel Studio - recording

    Screen and camera, camera, screen and audio recording with
    MediaRecorder. Recordings are imported like any other media (and
    copied to user:/Reel Studio/Recordings) and added to the timeline.
    Screen and camera records two files: the screen, and the camera as a
    corner overlay on the track above.
*/
(function () {
    var REC = RS.record = {};
    var TITLES = { screencam: "Screen and camera recording", camera: "Camera recording", screen: "Screen recording", audio: "Audio recording" };
    var MAX_SECONDS = 30 * 60;

    function pickMime(kind) {
        var list = kind === "audio" ? ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"] :
            ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
        if (typeof MediaRecorder === "undefined") { return null; }
        for (var i = 0; i < list.length; i++) { if (MediaRecorder.isTypeSupported(list[i])) { return list[i]; } }
        return "";
    }
    function extFor(mime) { return /mp4/.test(mime) ? (/^audio/.test(mime) ? "m4a" : "mp4") : (/ogg/.test(mime) ? "ogg" : "webm"); }
    function stamp() {
        var d = new Date(), p = function (n) { return ("0" + n).slice(-2); };
        return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + "-" + p(d.getMinutes()) + "-" + p(d.getSeconds());
    }

    REC.open = function (kind) {
        var st = {
            kind: kind, camOn: kind !== "screen" && kind !== "audio", micOn: true, camId: localStorage.getItem("reelstudio.camId") || "", micId: localStorage.getItem("reelstudio.micId") || "",
            cam: null, mic: null, screen: null, mixed: null, recorders: [], chunks: [[], []], blobs: null, t0: 0, timer: 0, recording: false, script: localStorage.getItem("reelstudio.script") || "", showScript: false,
            ac: null, analyser: null, raf: 0, fit: null
        };
        //Screen recordings start as soon as sharing begins: the browser usually switches to the shared tab or window
        var autoStart = kind === "screen" || kind === "screencam";
        var wrap = RS.el("div", { class: "rec-dialog" });
        var view = RS.el("div", { class: "rec-view" });
        var bar = RS.el("div", { class: "rec-bar" });
        wrap.appendChild(view);
        wrap.appendChild(bar);
        var modal = RS.modal({ title: TITLES[kind], body: wrap, className: "wide", backdropClose: false, onClose: cleanup });
        var ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(function () { if (st.fit) { st.fit(); } }) : null;
        if (ro) { ro.observe(view); }
        modal.el.style.width = "min(1000px, calc(100vw - 60px))";

        if (!navigator.mediaDevices || (kind !== "audio" && kind !== "camera" && !navigator.mediaDevices.getDisplayMedia) || pickMime(kind) === null) {
            view.innerHTML = "";
            view.appendChild(RS.el("div", { class: "rec-allow", html: '<div class="circle">' + RS.icon("info", "lg") + "</div><h3>Recording is not available</h3><p>Your browser does not allow recording on this page. Recording needs a secure (HTTPS) connection and a browser that supports MediaRecorder.</p>" }));
            return;
        }
        allowState();

        function allowState() {
            view.innerHTML = "";
            bar.innerHTML = "";
            var what = kind === "audio" ? "microphone" : (kind === "screen" ? "microphone and screen" : "camera and microphone");
            var icon = kind === "audio" ? "mic" : (kind === "screen" ? "screen" : "camera");
            var box = RS.el("div", { class: "rec-allow", html: '<div class="circle" style="color:#14121c">' + RS.icon(icon, "xl") + "</div><h3>Enable your " + what + "</h3><p>To record, allow access when your browser asks.</p>" +
                (autoStart ? "<p>You will choose a screen, window or tab to share next. Recording starts as soon as you choose; stop it here or with your browser's Stop sharing button.</p>" : "") });
            var b = RS.el("button", { class: "btn primary", text: "Allow", style: { marginTop: "14px" } });
            b.addEventListener("click", function () { b.disabled = true; begin().catch(function (e) { b.disabled = false; failed(e); }); });
            box.appendChild(b);
            view.appendChild(box);
            bar.appendChild(RS.el("div", { class: "rec-legal", html: RS.icon("info") + "<span>Recordings stay in this project and are saved to your Reel Studio/Recordings folder.</span>" }));
        }
        function failed(e) {
            var msg = e && e.name === "NotAllowedError" ? "Access was blocked. Allow the camera, microphone or screen in your browser settings and try again." :
                (e && e.name === "NotFoundError" ? "No camera or microphone was found." : "Could not start recording: " + (e && e.message || e));
            RS.toast(msg, { kind: "error", time: 5000 });
        }

        function begin() {
            return acquire().then(function () {
                readyState();
                if (autoStart) { start(); }
            });
        }
        function acquire() {
            var md = navigator.mediaDevices;
            var micP = st.micOn ? md.getUserMedia({ audio: st.micId ? { deviceId: { exact: st.micId }, echoCancellation: true, noiseSuppression: true } : { echoCancellation: true, noiseSuppression: true } }).catch(function (e) {
                if (st.micId) { st.micId = ""; return md.getUserMedia({ audio: true }); }
                if (kind === "audio") { throw e; }
                st.micOn = false;
                return null;
            }) : Promise.resolve(null);
            return micP.then(function (mic) {
                st.mic = mic;
                if (kind === "audio") { return null; }
                var camP = (kind === "camera" || kind === "screencam") && st.camOn ? md.getUserMedia({ video: st.camId ? { deviceId: { exact: st.camId }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } } }).catch(function (e) {
                    if (kind === "camera") { throw e; }
                    st.camOn = false;
                    return null;
                }) : Promise.resolve(null);
                return camP.then(function (cam) {
                    st.cam = cam;
                    if (kind === "screen" || kind === "screencam") {
                        return md.getDisplayMedia({ video: { frameRate: 30 }, audio: true }).then(function (scr) {
                            st.screen = scr;
                            scr.getVideoTracks()[0].addEventListener("ended", function () { if (st.recording) { stop(); } });
                        });
                    }
                    return null;
                });
            });
        }

        /* Mix microphone and shared tab sound into one track */
        function audioTrack() {
            var sources = [];
            if (st.mic && st.micOn) { sources.push(st.mic); }
            if (st.screen && st.screen.getAudioTracks().length) { sources.push(st.screen); }
            if (!sources.length) { return null; }
            if (sources.length === 1) { return sources[0].getAudioTracks()[0]; }
            if (!st.ac) { st.ac = new (window.AudioContext || window.webkitAudioContext)(); }
            //A suspended context would record silence
            if (st.ac.state === "suspended") { st.ac.resume(); }
            var dest = st.ac.createMediaStreamDestination();
            sources.forEach(function (s) { st.ac.createMediaStreamSource(s).connect(dest); });
            return dest.stream.getAudioTracks()[0];
        }
        function meter(el) {
            if (!st.mic) { return; }
            if (!st.ac) { st.ac = new (window.AudioContext || window.webkitAudioContext)(); }
            st.analyser = st.ac.createAnalyser();
            st.analyser.fftSize = 1024;
            st.ac.createMediaStreamSource(st.mic).connect(st.analyser);
            var data = new Float32Array(st.analyser.fftSize);
            var wave = view.querySelector("canvas.wave");
            (function loop() {
                st.analyser.getFloatTimeDomainData(data);
                var peak = 0;
                for (var i = 0; i < data.length; i++) { peak = Math.max(peak, Math.abs(data[i])); }
                if (el) { el.style.width = Math.min(100, Math.sqrt(peak) * 130) + "%"; }
                if (wave) { drawWave(wave, data); }
                if (st.recording && st.showScript) { var sc = view.querySelector(".rec-script"); if (sc) { sc.scrollTop += 0.35; } }
                st.raf = requestAnimationFrame(loop);
            })();
        }
        function drawWave(cv, data) {
            var w = cv.clientWidth, h = cv.clientHeight;
            if (cv.width !== w) { cv.width = w; cv.height = h; }
            var g = cv.getContext("2d");
            g.clearRect(0, 0, w, h);
            g.strokeStyle = st.recording ? "#ff5a6a" : "#9a7bff";
            g.lineWidth = 2;
            g.beginPath();
            for (var i = 0; i < w; i++) {
                var v = data[Math.floor(i / w * data.length)] || 0;
                var y = h / 2 + v * h * 0.9;
                if (i === 0) { g.moveTo(i, y); } else { g.lineTo(i, y); }
            }
            g.stroke();
        }

        function readyState() {
            if (st.camId === "" && st.cam) { var s = st.cam.getVideoTracks()[0].getSettings(); st.camId = s.deviceId || ""; }
            view.innerHTML = "";
            st.fit = null;
            if (kind === "audio") {
                view.appendChild(RS.el("div", { style: { width: "80%", textAlign: "center" }, html: '<div class="circle" style="width:90px;height:90px;border-radius:50%;background:#3a3550;display:flex;align-items:center;justify-content:center;margin:0 auto 16px">' + RS.icon("mic", "xl") + '</div><canvas class="wave" style="width:100%;height:120px;display:block"></canvas>' }));
            } else {
                var main = RS.el("video", { autoplay: true, muted: true, playsinline: true });
                main.muted = true;
                main.srcObject = kind === "camera" ? st.cam : st.screen;
                if (kind === "camera") { main.style.transform = "scaleX(-1)"; }
                var frame = RS.el("div", { class: "rec-frame" }, [main]);
                view.appendChild(frame);
                fitFrame(frame, main);
                if (kind === "screencam" && st.cam) {
                    //Same place and size as the overlay the recording is saved with (see place)
                    var bub = RS.el("div", { class: "cam-bubble" });
                    var cv = RS.el("video", { autoplay: true, muted: true, playsinline: true, style: { transform: "scaleX(-1)" } });
                    cv.muted = true;
                    cv.srcObject = st.cam;
                    bub.appendChild(cv);
                    frame.appendChild(bub);
                }
            }
            var sc = RS.el("div", { class: "rec-script" + (st.showScript && st.script ? "" : " hidden"), text: st.script });
            view.appendChild(sc);
            buildBar();
        }
        /* Size the frame to the largest box of the video's aspect ratio that fits the view */
        function fitFrame(frame, video) {
            st.fit = function () {
                var vw = video.videoWidth || 16, vh = video.videoHeight || 9;
                var W = view.clientWidth, H = view.clientHeight;
                if (!W || !H) { return; }
                var k = Math.min(W / vw, H / vh);
                frame.style.width = Math.floor(vw * k) + "px";
                frame.style.height = Math.floor(vh * k) + "px";
            };
            //resize also fires when a shared window changes size
            video.addEventListener("loadedmetadata", st.fit);
            video.addEventListener("resize", st.fit);
            st.fit();
        }
        function devBtn(icon, offIcon, on, label, toggle, devices) {
            var d = RS.el("div", { class: "dev" });
            var b = RS.el("button", { class: "toggle-btn" + (on ? "" : " off"), html: RS.icon(on ? icon : offIcon), "data-tip": (on ? "Turn off " : "Turn on ") + label.toLowerCase(), "aria-label": label });
            b.addEventListener("click", function () { if (!st.recording) { toggle(); } });
            b.addEventListener("contextmenu", function (e) { e.preventDefault(); devices(b); });
            var lab = RS.el("button", { class: "link-btn", style: { fontSize: "11px", color: "var(--text2)" }, html: RS.esc(label) + RS.icon("chevron-down", "sm") });
            lab.addEventListener("click", function () { if (!st.recording) { devices(lab); } });
            d.appendChild(b);
            d.appendChild(lab);
            return d;
        }
        function deviceMenu(kindName, anchor, current, pick) {
            navigator.mediaDevices.enumerateDevices().then(function (list) {
                var items = list.filter(function (d) { return d.kind === kindName; }).map(function (d, i) {
                    return { label: d.label || (kindName === "videoinput" ? "Camera " : "Microphone ") + (i + 1), checked: d.deviceId === current, action: function () { pick(d.deviceId); } };
                });
                if (!items.length) { items = [{ label: "No devices found", disabled: true }]; }
                RS.menu.at(anchor, [{ header: kindName === "videoinput" ? "Camera" : "Microphone" }].concat(items));
            });
        }
        function restart() {
            stopStreams();
            begin().catch(failed);
        }
        function buildBar() {
            bar.innerHTML = "";
            var timer = RS.el("div", { class: "rec-timer", html: '<span class="live hidden"></span><span class="tt">0:00</span>' });
            bar.appendChild(timer);
            if (kind === "camera" || kind === "screencam") {
                bar.appendChild(devBtn("camera", "camera-off", st.camOn && !!st.cam, "Camera", function () { st.camOn = !st.camOn; restart(); }, function (a) {
                    deviceMenu("videoinput", a, st.camId, function (id) { st.camId = id; st.camOn = true; localStorage.setItem("reelstudio.camId", id); restart(); });
                }));
            }
            var micDev = devBtn("mic", "mic-off", st.micOn && !!st.mic, "Microphone", function () { if (kind === "audio") { return; } st.micOn = !st.micOn; restart(); }, function (a) {
                deviceMenu("audioinput", a, st.micId, function (id) { st.micId = id; st.micOn = true; localStorage.setItem("reelstudio.micId", id); restart(); });
            });
            var m = RS.el("div", { class: "meter" }, [RS.el("div")]);
            micDev.appendChild(m);
            bar.appendChild(micDev);
            var big = RS.el("button", { class: "rec-big", html: '<span class="dot"></span>', "data-tip": "Start recording", "aria-label": "Start recording" });
            big.addEventListener("click", function () { if (st.recording) { stop(); } else { countdown(start); } });
            bar.appendChild(big);
            var scr = RS.el("div", { class: "dev" });
            var sb = RS.el("button", { class: "toggle-btn" + (st.showScript && st.script ? " on" : ""), html: RS.icon("script"), "data-tip": "Script", "aria-label": "Script" });
            sb.addEventListener("click", function () { editScript(sb); });
            scr.appendChild(sb);
            scr.appendChild(RS.el("span", { text: "Script" }));
            bar.appendChild(scr);
            cancelAnimationFrame(st.raf);
            meter(m.firstChild);
        }
        function editScript(btn) {
            var ta = RS.el("textarea", { class: "text-area", rows: 10, placeholder: "Write what you want to say. It is shown over the preview and scrolls while you record; it is not recorded." });
            ta.value = st.script;
            RS.modal({
                title: "Script", body: ta, width: 520, buttons: [
                    { label: st.showScript ? "Hide script" : "Cancel", action: function () { st.showScript = false; sync(); } },
                    { label: "Show script", kind: "primary", action: function () { st.script = ta.value; st.showScript = !!ta.value.trim(); localStorage.setItem("reelstudio.script", st.script); sync(); } }
                ]
            });
            function sync() {
                var sc = view.querySelector(".rec-script");
                if (sc) { sc.textContent = st.script; sc.classList.toggle("hidden", !st.showScript); sc.scrollTop = 0; }
                btn.classList.toggle("on", st.showScript);
            }
        }
        function countdown(fn) {
            var n = 3;
            var ov = RS.el("div", { style: { position: "absolute", inset: "0", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "96px", fontWeight: "800", background: "rgba(0,0,0,0.35)", zIndex: "5" } });
            view.appendChild(ov);
            (function tick() {
                if (n === 0) { ov.remove(); fn(); return; }
                ov.textContent = String(n--);
                setTimeout(tick, 800);
            })();
        }
        function start() {
            var mime = pickMime(kind);
            st.chunks = [[], []];
            st.recorders = [];
            var a = audioTrack();
            var main;
            if (kind === "audio") { main = new MediaStream(a ? [a] : []); }
            else if (kind === "camera") { main = new MediaStream(st.cam.getVideoTracks().concat(a ? [a] : [])); }
            else { main = new MediaStream(st.screen.getVideoTracks().concat(a ? [a] : [])); }
            try {
                var r0 = new MediaRecorder(main, mime ? { mimeType: mime, videoBitsPerSecond: 6000000 } : undefined);
                r0.ondataavailable = function (e) { if (e.data.size) { st.chunks[0].push(e.data); } };
                st.recorders.push(r0);
                if (kind === "screencam" && st.cam) {
                    var r1 = new MediaRecorder(new MediaStream(st.cam.getVideoTracks()), mime ? { mimeType: mime.replace(/,opus/, ""), videoBitsPerSecond: 3000000 } : undefined);
                    r1.ondataavailable = function (e) { if (e.data.size) { st.chunks[1].push(e.data); } };
                    st.recorders.push(r1);
                }
            } catch (e) { failed(e); return; }
            st.recorders.forEach(function (r) { r.start(1000); });
            st.recording = true;
            st.t0 = performance.now();
            var big = bar.querySelector(".rec-big");
            big.classList.add("recording");
            big.setAttribute("data-tip", "Stop recording");
            bar.querySelector(".rec-timer .live").classList.remove("hidden");
            st.timer = setInterval(function () {
                var s = (performance.now() - st.t0) / 1000;
                bar.querySelector(".rec-timer .tt").textContent = RS.fmtClock(s);
                if (s >= MAX_SECONDS) { stop(); RS.toast("Recordings are limited to 30 minutes"); }
            }, 250);
        }
        function stop() {
            if (!st.recording) { return; }
            st.recording = false;
            clearInterval(st.timer);
            var dur = (performance.now() - st.t0) / 1000;
            var mime = st.recorders[0].mimeType || pickMime(kind) || (kind === "audio" ? "audio/webm" : "video/webm");
            Promise.all(st.recorders.map(function (r) {
                return new Promise(function (res) { r.onstop = res; try { r.stop(); } catch (e) { res(); } });
            })).then(function () {
                st.blobs = st.chunks.filter(function (c) { return c.length; }).map(function (c) { return new Blob(c, { type: mime.split(";")[0] }); });
                stopStreams();
                review(dur, mime);
            });
        }
        function review(dur, mime) {
            cancelAnimationFrame(st.raf);
            view.innerHTML = "";
            st.fit = null;
            var url = URL.createObjectURL(st.blobs[0]);
            var el = kind === "audio" ? RS.el("audio", { src: url, controls: true, style: { width: "70%" } }) : RS.el("video", { src: url, controls: true, playsinline: true });
            view.appendChild(el);
            bar.innerHTML = "";
            bar.appendChild(RS.el("div", { class: "rec-timer", html: "<span>" + RS.fmtClock(dur) + "</span>" }));
            var retake = RS.el("button", { class: "btn secondary", html: RS.icon("reset") + "Retake recording" });
            retake.addEventListener("click", function () { URL.revokeObjectURL(url); st.blobs = null; begin().catch(failed); });
            var save = RS.el("button", { class: "btn primary", html: RS.icon("check") + "Save and edit" });
            save.addEventListener("click", function () { URL.revokeObjectURL(url); saveRecording(mime); modal.close(); });
            bar.appendChild(retake);
            bar.appendChild(save);
        }
        function saveRecording(mime) {
            var ext = extFor(mime), base = (kind === "audio" ? "Audio recording " : (kind === "camera" ? "Camera recording " : "Screen recording ")) + stamp();
            var files = [new File([st.blobs[0]], base + "." + ext, { type: st.blobs[0].type })];
            if (st.blobs[1]) { files.push(new File([st.blobs[1]], "Camera recording " + stamp() + "." + ext, { type: st.blobs[1].type })); }
            var recs = RS.assets.importFiles(files, { recorded: true });
            RS.panels.open("media");
            var ready = recs.map(function (m) { return new Promise(function (res) { RS.tl.whenReady(m, res); }); });
            Promise.all(ready).then(function () { place(recs); });
        }
        function place(recs) {
            var screenM = recs[0], camM = recs[1];
            if (screenM.error) { RS.toast(screenM.error, { kind: "error" }); return; }
            var main = RS.P.appendMedia(screenM);
            if (camM && !camM.error && main) {
                RS.P.change("Add camera overlay", function () {
                    var it = RS.P.makeMediaItem(camM);
                    var pr = RS.P.project;
                    it.start = main.start;
                    it.duration = Math.min(it.duration, main.duration + 0.5);
                    //Square corner bubble: crop the camera's sides
                    var ar = (camM.width || 16) / (camM.height || 9);
                    var side = ar > 1 ? (1 - 1 / ar) / 2 : 0;
                    it.transform.crop = { l: side, t: 0, r: side, b: 0 };
                    var h = 0.3, w = h * pr.height / pr.width;
                    Object.assign(it.transform, { w: w, h: h, x: 1 - 0.03 - w / 2, y: 1 - 0.05 - h / 2, radius: 0.5, auto: false });
                    it.volume = 0;
                    it.trackId = RS.P.newTrack("visual", "top").id;
                    pr.items.push(it);
                    RS.P.sel = [it.id];
                });
            }
            RS.bus.emit("selection");
            RS.tl.zoomFit(true);
            RS.toast("Recording added to your timeline");
        }
        function stopStreams() {
            cancelAnimationFrame(st.raf);
            [st.cam, st.mic, st.screen].forEach(function (s) { if (s) { s.getTracks().forEach(function (t) { t.stop(); }); } });
            st.cam = st.mic = st.screen = null;
            if (st.ac) { st.ac.close(); st.ac = null; }
        }
        function cleanup() {
            if (ro) { ro.disconnect(); }
            st.fit = null;
            if (st.recording) { st.recording = false; clearInterval(st.timer); st.recorders.forEach(function (r) { try { r.stop(); } catch (e) { /* stopped */ } }); }
            stopStreams();
        }
    };
})();

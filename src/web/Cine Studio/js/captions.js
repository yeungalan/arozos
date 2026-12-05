/*
    Cine Studio - captions

    Captions are timed text segments drawn over the video. They can be
    typed by hand, imported from or saved as SRT, or made automatically:
    the project's sound is mixed, speech parts are found with the
    WebAssembly silence detector, and, where the browser can recognise
    speech from an audio track, the words are filled in.
*/
(function () {
    var CP = CS.captions = {};
    var host = null;

    function cap() { return CS.P.project.captions; }
    function sorted() { return cap().segments.slice().sort(function (a, b) { return a.start - b.start; }); }
    function change(label, fn) {
        CS.P.change(label, fn);
        CS.play.requestRender();
    }

    /* ---------- SRT ---------- */
    function srtTime(t) {
        t = Math.max(0, t);
        var h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = Math.floor(t) % 60, ms = Math.round((t - Math.floor(t)) * 1000);
        if (ms === 1000) { ms = 999; }
        var p = function (n, w) { return ("000" + n).slice(-w); };
        return p(h, 2) + ":" + p(m, 2) + ":" + p(s, 2) + "," + p(ms, 3);
    }
    CP.toSRT = function (segs) {
        return (segs || sorted()).filter(function (s) { return String(s.text || "").trim(); }).map(function (s, i) {
            return (i + 1) + "\n" + srtTime(s.start) + " --> " + srtTime(s.end) + "\n" + s.text.trim() + "\n";
        }).join("\n");
    };
    CP.parseSRT = function (text) {
        var out = [];
        var re = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;
        String(text || "").replace(/\r/g, "").split(/\n\s*\n/).forEach(function (block) {
            var lines = block.split("\n").filter(function (l) { return l.trim() !== ""; });
            for (var i = 0; i < lines.length; i++) {
                var m = re.exec(lines[i]);
                if (!m) { continue; }
                var t = function (a, b, c, d) { return (+a) * 3600 + (+b) * 60 + (+c) + (+(d + "00").slice(0, 3)) / 1000; };
                var txt = lines.slice(i + 1).join("\n").replace(/<[^>]+>/g, "").trim();
                if (txt) { out.push({ id: CS.uid("cap"), start: t(m[1], m[2], m[3], m[4]), end: t(m[5], m[6], m[7], m[8]), text: txt }); }
                break;
            }
        });
        return out;
    };
    CP.downloadSRT = function () {
        var s = CP.toSRT();
        if (!s) { CS.toast("There are no captions to download"); return; }
        CS.download(new Blob([s], { type: "application/x-subrip" }), (CS.P.project.name || "captions") + ".srt");
    };
    CP.importSRT = function () {
        var inp = CS.el("input", { type: "file", accept: ".srt,.vtt,text/plain" });
        inp.addEventListener("change", function () {
            var f = inp.files[0];
            if (!f) { return; }
            f.text().then(function (t) {
                var segs = CP.parseSRT(t);
                if (!segs.length) { CS.toast("No captions found in " + f.name, { kind: "error" }); return; }
                change("Import captions", function () { cap().segments = segs; cap().enabled = true; });
                CS.toast(segs.length + " captions imported");
                rerender();
            });
        });
        inp.click();
    };

    /* ---------- automatic captions ---------- */
    /* Speech spans of the mixed project sound, split into readable chunks */
    function speechSpans(buf) {
        var mono = CS.assets.mono(buf);
        return CS.wasm.silence(mono, buf.sampleRate, -38, 0.35).then(function (sil) {
            var spans = [], pos = 0;
            sil.forEach(function (s) { if (s[0] > pos + 0.25) { spans.push([pos, s[0]]); } pos = s[1]; });
            if (buf.duration > pos + 0.25) { spans.push([pos, buf.duration]); }
            var out = [];
            spans.forEach(function (s) {
                var len = s[1] - s[0], n = Math.max(1, Math.ceil(len / 4.5));
                for (var k = 0; k < n; k++) { out.push([s[0] + len * k / n, s[0] + len * (k + 1) / n]); }
            });
            return out;
        });
    }
    function recognitionCtor() { return window.SpeechRecognition || window.webkitSpeechRecognition || null; }

    CP.autoCaption = function () {
        if (!CS.P.project.items.some(CS.P.hasAudio)) { CS.toast("Add a video or audio with speech to make captions"); return; }
        var langs = [["en-US", "English (United States)"], ["en-GB", "English (United Kingdom)"], ["zh-HK", "Cantonese (Hong Kong)"], ["zh-TW", "Chinese (Taiwan)"], ["zh-CN", "Chinese (Mainland)"],
            ["ja-JP", "Japanese"], ["ko-KR", "Korean"], ["fr-FR", "French"], ["de-DE", "German"], ["es-ES", "Spanish"], ["it-IT", "Italian"], ["pt-BR", "Portuguese (Brazil)"]];
        var b = CS.el("div");
        b.appendChild(CS.el("p", { class: "modal-text", text: "Choose the language spoken in your video. Captions are timed to the speech in your project and can be edited afterwards." }));
        var g = CS.el("div", { class: "prop-group" }, [CS.el("div", { class: "prop-label", text: "Spoken language" })]);
        var sel = CS.el("select", { class: "native", "aria-label": "Spoken language" });
        langs.forEach(function (l) { sel.appendChild(CS.el("option", { value: l[0], text: l[1], selected: l[0] === (cap().lang || navigator.language) })); });
        g.appendChild(sel);
        b.appendChild(g);
        var canWords = !!recognitionCtor();
        var modeRow = CS.el("div", { class: "prop-group" }, [CS.el("div", { class: "prop-label", text: "Captions" })]);
        var mode = canWords ? "words" : "timing";
        var segEl = CS.el("div", { class: "seg" });
        [["words", "Transcribe words"], ["timing", "Timing only"]].forEach(function (o) {
            var bt = CS.el("button", { class: o[0] === mode ? "on" : "", text: o[1], disabled: o[0] === "words" && !canWords });
            bt.addEventListener("click", function () { mode = o[0]; CS.$$("button", segEl).forEach(function (x) { x.classList.toggle("on", x === bt); }); note.textContent = noteText(); });
            segEl.appendChild(bt);
        });
        modeRow.appendChild(segEl);
        b.appendChild(modeRow);
        function noteText() {
            return mode === "words" ? "Words are recognised by your browser’s speech service while your project’s sound plays silently in the background, so this takes as long as the video. Depending on the browser, the sound may be processed online." :
                "Speech is detected on your device with WebAssembly. You get one empty caption per phrase to type the words into.";
        }
        var noteBox = CS.el("div", { class: "info-box", html: CS.icon("info") + "<span></span>" });
        b.appendChild(noteBox);
        var note = noteBox.querySelector("span");
        note.textContent = noteText();
        CS.modal({
            title: "Auto captions", body: b, width: 460,
            buttons: [{ label: "Cancel" }, { label: "Make captions", kind: "primary", action: function () { run(sel.value, mode); } }]
        });
    };

    function run(lang, mode) {
        var dur = CS.P.duration();
        var t = CS.toast("Preparing audio", { spinner: true, sticky: true });
        CS.exporter.mixAudio(0, dur, 16000, 1).then(function (buf) {
            t.set("Finding speech");
            return speechSpans(buf).then(function (spans) {
                if (!spans.length) { t.close(); CS.toast("No speech was found in your project"); return null; }
                if (mode !== "words") {
                    t.close();
                    apply(spans.map(function (s) { return { id: CS.uid("cap"), start: s[0], end: s[1], text: "" }; }), lang, true);
                    return null;
                }
                return transcribe(buf, lang, spans, t);
            });
        }).catch(function (e) {
            t.close();
            CS.toast("Could not make captions: " + e.message, { kind: "error" });
        });
    }
    function apply(segs, lang, empty) {
        change("Auto captions", function () { cap().segments = segs; cap().enabled = true; cap().lang = lang; });
        rerender();
        CS.props.open("captions");
        CS.toast(empty ? segs.length + " caption slots made from the speech: type the words in" : segs.length + " captions made");
    }

    /* Play the mix into a MediaStreamTrack and let SpeechRecognition read it */
    function transcribe(buf, lang, spans, toast) {
        var Rec = recognitionCtor();
        var ac = new (window.AudioContext || window.webkitAudioContext)();
        var dest = ac.createMediaStreamDestination();
        var src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(dest);
        var track = dest.stream.getAudioTracks()[0];
        var rec = new Rec();
        rec.lang = lang;
        rec.continuous = true;
        rec.interimResults = true;
        if ("processLocally" in rec) { try { rec.processLocally = true; } catch (e) { /* optional */ } }
        var words = [];        //{start, end, text}
        var firstSeen = {}, t0 = 0, stopped = false;
        return new Promise(function (resolve) {
            function now() { return ac.currentTime - t0; }
            rec.onresult = function (ev) {
                for (var i = ev.resultIndex; i < ev.results.length; i++) {
                    if (firstSeen[i] === undefined) { firstSeen[i] = Math.max(0, now() - 1.2); }
                    if (ev.results[i].isFinal) {
                        var txt = ev.results[i][0].transcript.trim();
                        if (txt) { words.push({ start: firstSeen[i], end: now(), text: txt }); }
                    }
                }
                toast.set("Transcribing " + Math.min(100, Math.round(now() / buf.duration * 100)) + "%");
            };
            rec.onerror = function (e) {
                if (e.error === "no-speech" || e.error === "aborted") { return; }
                finish(new Error(e.error || "speech recognition failed"));
            };
            rec.onend = function () { if (!stopped) { try { rec.start(track); } catch (e) { finish(); } } };
            function finish(err) {
                if (stopped) { return; }
                stopped = true;
                try { rec.stop(); } catch (e) { /* stopped */ }
                try { src.stop(); } catch (e2) { /* stopped */ }
                setTimeout(function () { ac.close(); }, 500);
                toast.close();
                if (err && !words.length) {
                    CS.toast("Speech recognition is not available here (" + err.message + "). Made timed caption slots instead.", { time: 5000 });
                    apply(spans.map(function (s) { return { id: CS.uid("cap"), start: s[0], end: s[1], text: "" }; }), lang, true);
                    resolve(null);
                    return;
                }
                apply(align(words, spans), lang, !words.length);
                resolve(null);
            }
            try {
                rec.start(track);
            } catch (e) {
                //Older browsers only listen to the microphone
                finish(new Error("this browser cannot transcribe a recording"));
                return;
            }
            t0 = ac.currentTime + 0.1;
            src.start(t0);
            src.onended = function () { setTimeout(function () { finish(); }, 2500); };
        });
    }
    /* Snap recognised phrases to the detected speech spans and split long ones */
    function align(words, spans) {
        if (!words.length) { return spans.map(function (s) { return { id: CS.uid("cap"), start: s[0], end: s[1], text: "" }; }); }
        var out = [];
        words.forEach(function (w) {
            var st = w.start, en = Math.max(w.end, st + 0.6);
            var near = spans.filter(function (s) { return s[1] > st && s[0] < en; });
            if (near.length) { st = Math.max(st - 0.3, near[0][0]); en = Math.min(en + 0.2, near[near.length - 1][1]); }
            var parts = w.text.split(/\s+/), n = Math.max(1, Math.ceil(parts.length / 8));
            for (var k = 0; k < n; k++) {
                var chunk = parts.slice(Math.round(k * parts.length / n), Math.round((k + 1) * parts.length / n)).join(" ");
                out.push({ id: CS.uid("cap"), start: st + (en - st) * k / n, end: st + (en - st) * (k + 1) / n, text: chunk });
            }
        });
        out.sort(function (a, b) { return a.start - b.start; });
        for (var i = 1; i < out.length; i++) { if (out[i].start < out[i - 1].end) { out[i - 1].end = out[i].start; } }
        return out;
    }

    /* ---------- panel ---------- */
    var CAP_ART = '<svg viewBox="0 0 120 104" class="cap-art"><rect x="8" y="10" width="104" height="70" rx="8" fill="#2c2940"/><rect x="18" y="20" width="84" height="44" rx="4" fill="#7a5cff" opacity="0.35"/>' +
        '<circle cx="60" cy="40" r="11" fill="#e9d8c8"/><path d="M42 64a18 14 0 0 1 36 0z" fill="#4b3f7a"/><rect x="26" y="66" width="68" height="9" rx="3" fill="#111"/><rect x="31" y="69" width="40" height="3" rx="1.5" fill="#fff"/><rect x="74" y="69" width="15" height="3" rx="1.5" fill="#ffe400"/>' +
        '<path d="M84 84l10 12 4-8 8-2z" fill="#fff" stroke="#111" stroke-width="1.5"/></svg>';

    function rerender() { if (host && host.isConnected && CS.props.tab === "captions") { CP.renderPanel(host); } }
    CP.renderPanel = function (el) {
        host = el;
        el.innerHTML = "";
        var c = cap();
        if (!c.segments.length) {
            var card = CS.el("div", { class: "cap-card", html: CAP_ART + "<h3>Make your video more accessible with captions</h3>" });
            var on = CS.el("button", { class: "btn primary block", html: CS.icon("captions") + "Turn on auto captions" });
            on.addEventListener("click", CP.autoCaption);
            card.appendChild(on);
            var man = CS.el("p", {}, [CS.el("a", { text: "Add captions manually", role: "button", tabindex: "0", onclick: function () { addAtPlayhead(); } })]);
            var imp = CS.el("p", {}, [CS.el("a", { text: "Import an SRT file", role: "button", tabindex: "0", onclick: CP.importSRT })]);
            card.appendChild(man);
            card.appendChild(imp);
            el.appendChild(card);
            el.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>Captions are saved with your project and can be downloaded as an SRT file.</span>" }));
            return;
        }
        var row = CS.el("div", { class: "switch-row" });
        row.appendChild(CS.el("div", { html: '<div class="lbl">Show captions</div><div class="sub">Shown on the stage and burned into exports</div>' }));
        var sw = CS.el("button", { class: "switch" + (c.enabled ? " on" : ""), role: "switch", "aria-label": "Show captions" });
        sw.addEventListener("click", function () { var v = !cap().enabled; change(v ? "Show captions" : "Hide captions", function () { cap().enabled = v; }); sw.classList.toggle("on", v); });
        row.appendChild(sw);
        el.appendChild(row);

        //Transcript
        var head = CS.el("div", { class: "section-title" }, [CS.el("span", { text: "Transcript" })]);
        var addB = CS.el("button", { class: "see-all", html: CS.icon("plus") + "Add", "data-tip": "Add a caption at the playhead" });
        addB.addEventListener("click", addAtPlayhead);
        head.appendChild(addB);
        el.appendChild(head);
        var list = CS.el("div", { class: "cap-list" });
        sorted().forEach(function (s) {
            var r = CS.el("div", { class: "cap-seg", dataset: { id: s.id } });
            var ts = CS.el("span", { class: "ts", text: CS.fmtClock(s.start), title: CS.fmtTime(s.start) + " - " + CS.fmtTime(s.end) });
            ts.addEventListener("click", function () { CS.play.seek(s.start + 0.01); });
            var ta = CS.el("textarea", { rows: 1, placeholder: "Type caption", "aria-label": "Caption at " + CS.fmtClock(s.start) });
            ta.value = s.text;
            var fit = function () { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
            setTimeout(fit, 0);
            ta.addEventListener("input", fit);
            ta.addEventListener("focus", function () { if (!CS.play.playing) { CS.play.seek(s.start + 0.01); } });
            ta.addEventListener("change", function () {
                var v = ta.value;
                change("Edit caption", function () { var x = find(s.id); if (x) { x.text = v; } });
            });
            ta.addEventListener("keydown", function (e) {
                e.stopPropagation();
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ta.blur(); var n = r.nextElementSibling; if (n) { n.querySelector("textarea").focus(); } }
            });
            var del = CS.el("button", { class: "square-btn", html: CS.icon("trash"), "aria-label": "Delete caption", "data-tip": "Delete caption" });
            del.addEventListener("click", function () { change("Delete caption", function () { cap().segments = cap().segments.filter(function (x) { return x.id !== s.id; }); }); rerender(); });
            r.appendChild(ts); r.appendChild(ta); r.appendChild(del);
            list.appendChild(r);
        });
        el.appendChild(list);
        markCurrent(CS.play.time);

        //Style
        el.appendChild(CS.el("div", { class: "divider" }));
        el.appendChild(CS.el("div", { class: "section-title", text: "Caption style" }));
        var st = c.style;
        var gf = CS.el("div", { class: "prop-group" }, [CS.el("div", { class: "prop-label", text: "Font" })]);
        var fs = CS.el("select", { class: "native", "aria-label": "Caption font" });
        CS.FONTS.forEach(function (f) { fs.appendChild(CS.el("option", { value: f, text: f, selected: f === st.font })); });
        fs.addEventListener("change", function () { change("Caption font", function () { cap().style.font = fs.value; }); });
        gf.appendChild(fs);
        el.appendChild(gf);
        var gs = CS.el("div", { class: "prop-group" }, [CS.el("div", { class: "prop-label", html: "<span>Size</span><span class=\"val\">" + st.size + "</span>" })]);
        var rs = CS.el("input", { type: "range", class: "range", min: 16, max: 80, step: 1, value: st.size, "aria-label": "Caption size" });
        rs.style.setProperty("--p", (st.size - 16) / 64 * 100 + "%");
        var snap = null;
        rs.addEventListener("input", function () {
            if (!snap) { snap = CS.P.checkpoint(); }
            cap().style.size = +rs.value;
            rs.style.setProperty("--p", (rs.value - 16) / 64 * 100 + "%");
            gs.querySelector(".val").textContent = rs.value;
            CS.P.touch();
        });
        rs.addEventListener("change", function () { if (snap) { CS.P.pushHistory(snap, "Caption size"); CS.bus.emit("history"); snap = null; } });
        gs.appendChild(rs);
        el.appendChild(gs);
        var gc = CS.el("div", { class: "prop-group" }, [CS.el("div", { class: "prop-label", text: "Colours" })]);
        var crow = CS.el("div", { class: "prop-row" });
        function colorBtn(val, label, allowNone, fn) {
            var b = CS.el("button", { class: "color-btn" + (val ? "" : " none"), style: { background: val || "transparent" }, "data-tip": label, "aria-label": label });
            b.addEventListener("click", function () {
                CS.colorPop(b, { color: /^#/.test(val || "") ? val : (val ? "#000000" : null), allowNone: allowNone, onChange: function (s) { b.style.background = s.color || "transparent"; b.classList.toggle("none", !s.color); fn(s.color); } });
            });
            return b;
        }
        crow.appendChild(colorBtn(st.color, "Text colour", false, function (v) { change("Caption colour", function () { cap().style.color = v || "#ffffff"; }); }));
        crow.appendChild(CS.el("span", { class: "muted", text: "Text" }));
        crow.appendChild(colorBtn(st.bg && st.bg !== "transparent" ? st.bg : null, "Background colour", true, function (v) {
            change("Caption background", function () { cap().style.bg = v ? hexA(v, 0.65) : "transparent"; });
        }));
        crow.appendChild(CS.el("span", { class: "muted", text: "Background" }));
        gc.appendChild(crow);
        el.appendChild(gc);
        var gp = CS.el("div", { class: "prop-group" }, [CS.el("div", { class: "prop-label", text: "Position" })]);
        var pseg = CS.el("div", { class: "seg" });
        [["top", "Top"], ["middle", "Middle"], ["bottom", "Bottom"]].forEach(function (p) {
            var bt = CS.el("button", { class: st.position === p[0] ? "on" : "", text: p[1] });
            bt.addEventListener("click", function () { change("Caption position", function () { cap().style.position = p[0]; }); CS.$$("button", pseg).forEach(function (x) { x.classList.toggle("on", x === bt); }); });
            pseg.appendChild(bt);
        });
        gp.appendChild(pseg);
        el.appendChild(gp);

        //Actions
        el.appendChild(CS.el("div", { class: "divider" }));
        var acts = CS.el("div", { class: "prop-row", style: { flexWrap: "wrap" } });
        var dl = CS.el("button", { class: "btn secondary small", html: CS.icon("download") + "Download SRT" });
        dl.addEventListener("click", CP.downloadSRT);
        var im = CS.el("button", { class: "btn secondary small", html: CS.icon("upload") + "Import SRT" });
        im.addEventListener("click", CP.importSRT);
        var redo = CS.el("button", { class: "btn secondary small", html: CS.icon("magic") + "Redo auto captions" });
        redo.addEventListener("click", CP.autoCaption);
        var rm = CS.el("button", { class: "btn danger small", html: CS.icon("trash") + "Remove all" });
        rm.addEventListener("click", function () { CS.confirm("Remove captions?", "All captions of this project are removed.", "Remove", function () { change("Remove captions", function () { cap().segments = []; cap().enabled = false; }); rerender(); }, "danger"); });
        [dl, im, redo, rm].forEach(function (b) { acts.appendChild(b); });
        el.appendChild(acts);
    };
    function hexA(hex, a) { var c = CS.hexRGB(hex); return "rgba(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + "," + a + ")"; }
    function find(id) { return cap().segments.filter(function (x) { return x.id === id; })[0]; }
    function addAtPlayhead() {
        var t = CS.play.time;
        var segs = sorted();
        var next = segs.filter(function (s) { return s.start > t; })[0];
        var end = Math.min(t + 2.5, next ? next.start : Infinity, Math.max(CS.P.duration(), t + 2.5));
        var cur = segs.filter(function (s) { return t >= s.start && t < s.end; })[0];
        if (cur) { t = cur.end; end = Math.min(t + 2.5, next ? next.start : t + 2.5); }
        if (end - t < 0.3) { CS.toast("There is no room for a caption here"); return; }
        var id = CS.uid("cap");
        change("Add caption", function () { cap().segments.push({ id: id, start: t, end: end, text: "" }); cap().enabled = true; });
        CS.props.open("captions");
        setTimeout(function () { var ta = host && host.querySelector('.cap-seg[data-id="' + id + '"] textarea'); if (ta) { ta.focus(); } }, 30);
    }
    CP.addAtPlayhead = addAtPlayhead;
    function markCurrent(t) {
        if (!host || !host.isConnected) { return; }
        var cur = CS.P.project.captions.segments.filter(function (s) { return t >= s.start && t < s.end; })[0];
        CS.$$(".cap-seg", host).forEach(function (r) {
            var on = !!cur && r.dataset.id === cur.id;
            if (on && !r.classList.contains("current") && CS.play.playing) { r.scrollIntoView({ block: "nearest" }); }
            r.classList.toggle("current", on);
        });
    }
    CS.bus.on("time", function (t) { markCurrent(t); });
})();

/*
    Cine Studio - property panel

    The right rail shows the tabs that fit the selected item (captions
    always first). Sliders change the item live and record one undo step
    when released. Edits apply to every selected item of the same type.
*/
(function () {
    var PR = CS.props = { tab: null };
    var rail, body, title, panel;
    var TABS = {
        captions: ["Captions", "captions"], audio: ["Audio", "audio"], fade: ["Fade", "fade"], filters: ["Filters", "filters"],
        effects: ["Effects", "effects"], adjust: ["Adjust colors", "adjust"], speed: ["Speed", "speed"], text: ["Text", "text-t"],
        animate: ["Animate", "animate"], shape: ["Shape", "shape"], tts: ["Text to speech", "tts"], transition: ["Transition", "transition"]
    };
    var ttsDraft = null;            //TTS panel state when no TTS item is selected

    PR.init = function () {
        rail = CS.$("#rightRail");
        body = CS.$("#rightBody");
        title = CS.$("#rightTitle");
        panel = CS.$("#rightPanel");
        CS.$("#btnCollapseRight").addEventListener("click", function () { PR.collapse(true); });
        CS.bus.on("selection", function () { CS.tl.transitionTarget = null; buildRail(); });
        CS.bus.on("project:restored", function () { buildRail(); });
        CS.bus.on("project:loaded", function () { buildRail(); });
        CS.bus.on("project:changed", CS.debounce(function () { if (!sliding) { refreshValues(); } }, 120));
        buildRail();
    };

    /* ---------- selection helpers ---------- */
    function primary() {
        var sel = CS.P.sel;
        for (var i = sel.length - 1; i >= 0; i--) { var it = CS.P.item(sel[i]); if (it) { return it; } }
        return null;
    }
    function kindOf(it) {
        if (!it) { return "none"; }
        if (it.type === "generated") {
            var li = CS.libraryItem(it.gen);
            return li && (li.kind === "music" || li.kind === "sfx") ? "genaudio" : "genvisual";
        }
        if (it.type === "audio") { var m = CS.P.media(it.mediaId); return m && m.tts ? "tts" : "audio"; }
        return it.type;
    }
    /* Items an edit applies to: the selected items of the primary's kind */
    function targets() {
        var p = primary();
        if (!p) { return []; }
        var k = kindOf(p);
        return CS.P.selected().filter(function (x) { return kindOf(x) === k; });
    }
    function tabsFor(it) {
        var k = kindOf(it);
        var list = ["captions", "-"];
        if (CS.tl.transitionTarget && !it) { list.push("transition"); }
        switch (k) {
            case "video": list = list.concat(["audio", "fade", "filters", "effects", "adjust", "speed"]); break;
            case "image": list = list.concat(["fade", "filters", "effects", "adjust"]); break;
            case "text": list = list.concat(["text", "animate", "fade", "effects", "adjust"]); break;
            case "shape": list = list.concat(["shape", "animate", "fade", "filters", "effects", "adjust"]); break;
            case "audio": list = list.concat(["audio", "fade", "speed"]); break;
            case "tts": list = list.concat(["tts", "audio", "fade", "speed"]); break;
            case "genaudio": list = list.concat(["audio", "fade", "speed"]); break;
            case "genvisual": list = list.concat(["animate", "fade", "filters", "effects", "adjust", "speed"]); break;
        }
        if (list[list.length - 1] === "-") { list.pop(); }
        return list;
    }

    function buildRail() {
        var it = primary();
        var tabs = tabsFor(it);
        rail.innerHTML = "";
        tabs.forEach(function (t) {
            if (t === "-") { rail.appendChild(CS.el("div", { class: "rail-sep" })); return; }
            var b = CS.el("button", { class: "rail-btn", dataset: { tab: t }, html: '<span class="ri">' + CS.icon(TABS[t][1]) + "</span>" + TABS[t][0] });
            b.addEventListener("click", function () {
                if (PR.tab === t && !panel.classList.contains("collapsed")) { PR.collapse(true); return; }
                PR.open(t);
            });
            rail.appendChild(b);
        });
        markDots(it);
        if (PR.tab && tabs.indexOf(PR.tab) < 0) {
            //The open tab does not exist for this item: show its first own tab, or close
            var first = tabs.filter(function (t) { return t !== "-" && t !== "captions"; })[0];
            if (!panel.classList.contains("collapsed") && first && it) { PR.tab = first; } else if (!it && PR.tab === "transition") { PR.tab = "captions"; } else if (!first) { PR.tab = "captions"; }
        }
        if (!PR.tab) { PR.tab = "captions"; }
        markRail();
        if (!panel.classList.contains("collapsed")) { renderPanel(); }
    }
    function markDots(it) {
        if (!it) { return; }
        var on = {
            filters: it.filter && it.filter !== "none",
            effects: it.effect && it.effect.id !== "none",
            adjust: it.adjust && (it.adjust.exposure || it.adjust.contrast || it.adjust.saturation || it.adjust.temperature || it.opacity < 1 || it.blend !== "Normal"),
            fade: it.fadeIn > 0 || it.fadeOut > 0,
            speed: it.speed && Math.abs(it.speed - 1) > 1e-3,
            animate: (it.animIn && it.animIn.type !== "none") || (it.animOut && it.animOut.type !== "none"),
            audio: it.denoise || (it.volume !== undefined && Math.abs(it.volume - 1) > 1e-3)
        };
        CS.$$(".rail-btn", rail).forEach(function (b) { b.classList.toggle("has-dot", !!on[b.dataset.tab]); });
    }
    function markRail() {
        var open = !panel.classList.contains("collapsed");
        CS.$$(".rail-btn", rail).forEach(function (b) {
            var act = open && b.dataset.tab === PR.tab;
            b.classList.toggle("active", act);
            var t = b.dataset.tab, ic = TABS[t][1];
            b.querySelector(".ri").innerHTML = CS.icon(act && CS.ICONS[ic + "-fill"] ? ic + "-fill" : ic);
        });
    }

    PR.open = function (tab) {
        var it = primary();
        var tabs = tabsFor(it);
        if (tabs.indexOf(tab) < 0) { buildRail(); tabs = tabsFor(primary()); }
        if (tabs.indexOf(tab) < 0) { return; }
        PR.tab = tab;
        var was = panel.classList.contains("collapsed");
        panel.classList.remove("collapsed");
        markRail();
        renderPanel();
        if (was) { setTimeout(function () { CS.stage.layout(); }, 10); }
    };
    PR.collapse = function (v) {
        var c = v === undefined ? !panel.classList.contains("collapsed") : v;
        panel.classList.toggle("collapsed", c);
        markRail();
        if (!c) { renderPanel(); }
        setTimeout(function () { CS.stage.layout(); }, 10);
        return c;
    };
    PR.isOpen = function () { return !panel.classList.contains("collapsed"); };

    /* ---------- editing helpers ---------- */
    /* One undoable change of an item (re-read by id: undo replaces objects) */
    PR.setItem = function (it, fn, label) {
        var id = it.id;
        CS.P.change(label || "Edit", function () {
            var cur = CS.P.item(id);
            if (cur) { fn(cur); }
        });
        CS.stage.overlaySoon();
        markDots(primary());
    };
    function setAll(fn, label) {
        var ids = targets().map(function (x) { return x.id; });
        CS.P.change(label || "Edit", function () { ids.forEach(function (id) { var x = CS.P.item(id); if (x) { fn(x); } }); });
        CS.stage.overlaySoon();
        markDots(primary());
    }
    /* Live changes while dragging a slider: one history entry on release */
    var sliding = null;
    function liveAll(fn) {
        if (!sliding) { sliding = CS.P.checkpoint(); }
        targets().forEach(fn);
        CS.P.touch();
    }
    function commit(label) {
        if (!sliding) { return; }
        var s = sliding;
        sliding = null;
        CS.P.normalize();
        if (CS.P.pushHistory(s, label)) { CS.bus.emit("history"); }
        markDots(primary());
    }

    /* ---------- controls ---------- */
    function group(label, valText) {
        var g = CS.el("div", { class: "prop-group" });
        if (label) {
            var l = CS.el("div", { class: "prop-label" }, [CS.el("span", { text: label })]);
            if (valText !== undefined) { l.appendChild(CS.el("span", { class: "val", text: valText })); }
            g.appendChild(l);
        }
        return g;
    }
    function setVal(g, text) { var v = g.querySelector(".prop-label .val"); if (v) { v.textContent = text; } }
    function paint(r) {
        var p = (r.value - r.min) / (r.max - r.min) * 100;
        r.style.setProperty("--p", p + "%");
    }
    /*
        Slider bound to items. o: {label, min, max, step, get(it), set(it, v), fmt(v), commitLabel, toSlider, fromSlider, marks}
    */
    function slider(o) {
        var it = primary();
        var to = o.toSlider || function (v) { return v; }, from = o.fromSlider || function (v) { return v; };
        var v0 = o.get(it);
        var g = group(o.label, o.fmt ? o.fmt(v0) : String(v0));
        var row = CS.el("div", { class: "slider-row" });
        if (o.icon) { row.innerHTML = CS.icon(o.icon); }
        var r = CS.el("input", { type: "range", class: "range", min: o.min, max: o.max, step: o.step || 0.01, value: to(v0), "aria-label": o.label });
        paint(r);
        r.addEventListener("input", function () {
            var v = from(parseFloat(r.value));
            paint(r);
            setVal(g, o.fmt ? o.fmt(v) : String(v));
            liveAll(function (x) { o.set(x, v); });
            if (num) { num.value = o.numFmt ? o.numFmt(v) : v; }
        });
        r.addEventListener("change", function () { commit(o.commitLabel || o.label); });
        r.addEventListener("dblclick", function () {
            if (o.reset === undefined) { return; }
            r.value = to(o.reset);
            r.dispatchEvent(new Event("input"));
            commit(o.commitLabel || o.label);
        });
        row.appendChild(r);
        var num = null;
        if (o.number) {
            num = CS.el("input", { type: "number", class: "num-input", min: o.number.min, max: o.number.max, step: o.number.step, value: o.numFmt ? o.numFmt(v0) : v0, "aria-label": o.label });
            num.addEventListener("change", function () {
                var n = CS.clamp(parseFloat(num.value) || 0, o.number.min, o.number.max);
                var v = o.number.toVal ? o.number.toVal(n) : n;
                r.value = to(v);
                paint(r);
                setVal(g, o.fmt ? o.fmt(v) : String(v));
                liveAll(function (x) { o.set(x, v); });
                commit(o.commitLabel || o.label);
            });
            row.appendChild(num);
        }
        g.appendChild(row);
        if (o.marks) {
            var mk = CS.el("div", { class: "range-marks" });
            o.marks.forEach(function (m) {
                var p = (to(m[0]) - o.min) / (o.max - o.min) * 100;
                mk.appendChild(CS.el("span", { text: m[1], style: { left: "calc(8px + (100% - 16px - " + (num ? "74px" : "0px") + ") * " + p / 100 + ")" } }));
            });
            g.appendChild(mk);
        }
        g._range = r;
        g._refresh = function () {
            var x = primary();
            if (!x) { return; }
            var v = o.get(x);
            r.value = to(v);
            paint(r);
            setVal(g, o.fmt ? o.fmt(v) : String(v));
            if (num) { num.value = o.numFmt ? o.numFmt(v) : v; }
        };
        refreshers.push(g._refresh);
        return g;
    }
    function switchRow(label, sub, on, fn) {
        var row = CS.el("div", { class: "switch-row" });
        var l = CS.el("div", { html: '<div class="lbl">' + CS.esc(label) + "</div>" + (sub ? '<div class="sub">' + CS.esc(sub) + "</div>" : "") });
        var sw = CS.el("button", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false", "aria-label": label });
        sw.addEventListener("click", function () {
            var v = !sw.classList.contains("on");
            sw.classList.toggle("on", v);
            sw.setAttribute("aria-checked", v ? "true" : "false");
            fn(v);
        });
        row.appendChild(l);
        row.appendChild(sw);
        return row;
    }
    function seg(options, value, fn) {
        var s = CS.el("div", { class: "seg", role: "radiogroup" });
        options.forEach(function (o) {
            var b = CS.el("button", { class: o[0] === value ? "on" : "", html: (o[2] ? CS.icon(o[2]) : "") + (o[1] ? "<span>" + CS.esc(o[1]) + "</span>" : ""), "aria-label": o[1] || o[0], "data-tip": o[3] || null });
            b.addEventListener("click", function () {
                CS.$$("button", s).forEach(function (x) { x.classList.toggle("on", x === b); });
                fn(o[0]);
            });
            s.appendChild(b);
        });
        return s;
    }
    function nativeSelect(options, value, fn, label) {
        var s = CS.el("select", { class: "native", "aria-label": label || "" });
        options.forEach(function (o) {
            var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o;
            s.appendChild(CS.el("option", { value: v, text: t, selected: String(v) === String(value) }));
        });
        s.addEventListener("change", function () { fn(s.value); });
        return s;
    }
    function colorButton(value, onPick, opts) {
        opts = opts || {};
        var b = CS.el("button", { class: "color-btn" + (value ? "" : " none"), "aria-label": opts.label || "Colour", "data-tip": opts.label || "Colour" });
        function show(v, grad) {
            b.classList.toggle("none", !v && !grad);
            b.style.background = grad && grad.length ? "linear-gradient(135deg," + grad.join(",") + ")" : (v || "transparent");
        }
        show(value, opts.gradient);
        b.addEventListener("click", function () {
            CS.colorPop(b, {
                color: value, gradient: opts.gradient, allowGradient: !!opts.allowGradient, allowNone: !!opts.allowNone,
                onChange: function (s) { value = s.color; show(s.color, s.gradient); onPick(s); }
            });
        });
        return b;
    }
    function advanced(label, open, fill) {
        var wrap = CS.el("div");
        var head = CS.el("div", { class: "advanced-head" + (open ? " open" : ""), role: "button", tabindex: "0", html: "<span>" + CS.esc(label) + "</span>" + CS.icon("chevron-down") });
        var inner = CS.el("div", { class: open ? "" : "hidden" });
        head.addEventListener("click", function () {
            var o = !head.classList.contains("open");
            head.classList.toggle("open", o);
            inner.classList.toggle("hidden", !o);
            PR["adv_" + label] = o;
        });
        fill(inner);
        wrap.appendChild(head);
        wrap.appendChild(inner);
        return wrap;
    }

    /* ---------- panel rendering ---------- */
    var refreshers = [];
    function renderPanel() {
        refreshers = [];
        var it = primary();
        title.textContent = TABS[PR.tab] ? TABS[PR.tab][0] : "";
        var keepScroll = body.scrollTop, sameTab = body.dataset.tab === PR.tab && body.dataset.item === (it ? it.id : "");
        body.innerHTML = "";
        body.dataset.tab = PR.tab;
        body.dataset.item = it ? it.id : "";
        var fn = {
            captions: function () { CS.captions.renderPanel(body); },
            audio: panelAudio, fade: panelFade, filters: panelFilters, effects: panelEffects, adjust: panelAdjust,
            speed: panelSpeed, text: panelText, animate: panelAnimate, shape: panelShape, tts: function () { panelTTS(it); },
            transition: panelTransition
        }[PR.tab];
        if (!fn) { return; }
        if (PR.tab !== "captions" && PR.tab !== "transition" && PR.tab !== "tts" && !it) {
            body.appendChild(CS.el("div", { class: "empty-note", text: "Select an item on the timeline to edit it." }));
            return;
        }
        fn();
        if (sameTab) { body.scrollTop = keepScroll; }
    }
    PR.render = renderPanel;
    function refreshValues() {
        if (panel.classList.contains("collapsed")) { return; }
        var it = primary();
        if ((it ? it.id : "") !== body.dataset.item) { buildRail(); return; }
        refreshers.forEach(function (f) { f(); });
        markDots(it);
    }

    /* Audio */
    function panelAudio() {
        var it = primary();
        var k = kindOf(it);
        var m = it.mediaId ? CS.P.media(it.mediaId) : null;
        if (it.type === "video" && it.audioDetached) {
            body.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>The audio of this clip was detached to its own track. Select the audio item to edit it.</span>" }));
            return;
        }
        if (it.type === "video" && m && m.hasAudio === false) {
            body.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>This clip has no audio.</span>" }));
            return;
        }
        body.appendChild(slider({
            label: "Volume", min: 0, max: 2, step: 0.01, reset: 1, icon: "volume",
            get: function (x) { return x.volume === undefined ? 1 : x.volume; }, set: function (x, v) { x.volume = v; },
            fmt: function (v) { return Math.round(v * 100) + "%"; }, commitLabel: "Volume",
            number: { min: 0, max: 200, step: 1, toVal: function (n) { return n / 100; } }, numFmt: function (v) { return Math.round(v * 100); }
        }));
        var mute = CS.el("button", { class: "btn secondary block", html: CS.icon(it.volume > 0 ? "audio-mute" : "audio") + (it.volume > 0 ? "Mute" : "Unmute") });
        mute.addEventListener("click", function () {
            var on = primary().volume > 0;
            setAll(function (x) { x.volume = on ? 0 : 1; }, on ? "Mute" : "Unmute");
            renderPanel();
        });
        var g0 = group(null);
        g0.appendChild(mute);
        body.appendChild(g0);
        if (it.type === "video") {
            var g = group("Detach audio");
            g.appendChild(CS.el("p", { class: "muted", style: { fontSize: "12px", margin: "0 0 8px" }, text: "Move this clip’s audio to its own track to edit it separately." }));
            var d = CS.el("button", { class: "btn secondary block", html: CS.icon("detach") + "Detach audio" });
            d.addEventListener("click", function () { PR.detach(primary()); });
            g.appendChild(d);
            body.appendChild(g);
        }
        if (k === "video" || k === "audio") {
            body.appendChild(CS.el("div", { class: "divider" }));
            body.appendChild(switchRow("Noise suppression", "Reduces background noise (runs in WebAssembly)", !!it.denoise, function (v) {
                var mm = CS.P.media(primary().mediaId);
                setAll(function (x) { x.denoise = v; }, v ? "Noise suppression on" : "Noise suppression off");
                if (v && mm) {
                    var tt = CS.toast("Suppressing noise", { spinner: true, sticky: true });
                    CS.assets.denoised(mm).then(function () { tt.close(); CS.toast("Noise suppression applied", { time: 1600 }); CS.play.refresh(); }, function (e) { tt.close(); CS.toast("Noise suppression failed: " + e.message, { kind: "error" }); });
                }
            }));
            var gs = group("Silence removal");
            gs.appendChild(CS.el("p", { class: "muted", style: { fontSize: "12px", margin: "0 0 8px" }, text: "Find quiet parts of this clip and cut them out." }));
            var sb = CS.el("button", { class: "btn secondary block", html: CS.icon("silence") + "Remove silences" });
            sb.addEventListener("click", function () { PR.removeSilences(primary()); });
            gs.appendChild(sb);
            body.appendChild(gs);
        }
    }
    PR.detach = function (it) {
        if (!it || it.type !== "video") { return; }
        if (it.audioDetached) { CS.toast("Audio is already detached"); return; }
        var m = CS.P.media(it.mediaId);
        var t = CS.toast("Detaching (0%)", { sticky: true, spinner: true });
        var steps = 0;
        var tick = setInterval(function () { steps = Math.min(90, steps + 15); t.set("Detaching (" + steps + "%)"); }, 80);
        (m ? CS.assets.audio(m) : Promise.resolve(null)).then(function () {
            clearInterval(tick);
            t.set("Detaching (100%)");
            var a = CS.P.detachAudio(CS.P.item(it.id));
            setTimeout(function () {
                t.close();
                if (a) { CS.toast("Audio detached", { time: 1800 }); CS.P.select([a.id]); }
            }, 250);
        }, function () {
            clearInterval(tick);
            t.close();
            CS.toast("This clip has no audio", { kind: "error" });
        });
    };
    /* Cut silent parts out of an audio or video item (WebAssembly detection) */
    PR.removeSilences = function (it) {
        var m = it && CS.P.media(it.mediaId);
        if (!m) { return; }
        var t = CS.toast("Looking for silences", { spinner: true, sticky: true });
        CS.assets.silences(m, -40, 0.6).then(function (spans) {
            t.close();
            var cur = CS.P.item(it.id);
            if (!cur) { return; }
            var sp = cur.speed || 1, s0 = cur.in, s1 = cur.in + cur.duration * sp;
            //Keep a little air around speech
            var pad = 0.12;
            var cuts = spans.map(function (s) { return [Math.max(s0, s[0] + pad), Math.min(s1, s[1] - pad)]; }).filter(function (s) { return s[1] - s[0] > 0.2; });
            if (!cuts.length) { CS.toast("No silences found"); return; }
            var keep = [], pos = s0;
            cuts.forEach(function (c) { if (c[0] > pos + 0.05) { keep.push([pos, c[0]]); } pos = c[1]; });
            if (s1 > pos + 0.05) { keep.push([pos, s1]); }
            var removed = cur.duration - keep.reduce(function (n, k) { return n + (k[1] - k[0]) / sp; }, 0);
            CS.P.change("Remove silences", function () {
                var x = CS.P.item(it.id);
                var oldEnd = CS.P.end(x);
                var others = CS.P.itemsOn(x.trackId).filter(function (o) { return o.start >= oldEnd - 1e-6 && o.id !== x.id; });
                var tAt = x.start, ids = [];
                keep.forEach(function (k, i) {
                    var part = i === 0 ? x : CS.clone(x);
                    if (i > 0) { part.id = CS.uid("it"); CS.P.project.items.push(part); }
                    part.in = k[0];
                    part.duration = (k[1] - k[0]) / sp;
                    part.start = tAt;
                    part.fadeIn = i === 0 ? x.fadeIn : 0;
                    part.fadeOut = 0;
                    tAt += part.duration;
                    ids.push(part.id);
                });
                others.forEach(function (o) { o.start -= removed; });
                CS.P.sel = ids;
            });
            CS.bus.emit("selection");
            CS.toast(cuts.length + (cuts.length === 1 ? " silence" : " silences") + " removed (" + removed.toFixed(1) + " s)");
        }, function (e) { t.close(); CS.toast("Could not analyse the audio: " + e.message, { kind: "error" }); });
    };

    /* Fade */
    function panelFade() {
        var it = primary();
        var max = function () { var x = primary(); return Math.max(0.1, Math.min(10, x.duration / 2)); };
        var hasAud = CS.P.hasAudio(it), vis = CS.P.isVisual(it);
        body.appendChild(CS.el("p", { class: "muted", style: { fontSize: "12px", margin: "4px 0 6px" }, text: vis && hasAud ? "Fades apply to the picture and the sound." : (vis ? "Fade the item in from transparent and out again." : "Fade the sound in and out.") }));
        body.appendChild(slider({
            label: "Fade in", min: 0, max: max(), step: 0.05, reset: 0,
            get: function (x) { return x.fadeIn || 0; }, set: function (x, v) { x.fadeIn = Math.min(v, x.duration / 2); },
            fmt: function (v) { return v.toFixed(1) + " s"; }
        }));
        body.appendChild(slider({
            label: "Fade out", min: 0, max: max(), step: 0.05, reset: 0,
            get: function (x) { return x.fadeOut || 0; }, set: function (x, v) { x.fadeOut = Math.min(v, x.duration / 2); },
            fmt: function (v) { return v.toFixed(1) + " s"; }
        }));
    }

    /* Filters */
    function thumbTile(name, active, draw, onClick, noneTile) {
        var t = CS.el("div", { class: "fx-tile" + (active ? " active" : "") + (noneTile ? " none-tile" : ""), role: "button", tabindex: "0", "aria-label": name, "aria-pressed": active ? "true" : "false" });
        var th = CS.el("div", { class: "thumb" });
        if (noneTile) { th.innerHTML = CS.icon("no", "none-icon lg"); } else { var cv = CS.el("canvas"); th.appendChild(cv); requestAnimationFrame(function () { draw(cv); }); }
        t.appendChild(th);
        t.appendChild(CS.el("div", { class: "name", text: name }));
        t.addEventListener("click", onClick);
        t.addEventListener("keydown", function (e) { if (e.key === "Enter") { onClick(); } });
        t._canvas = th.querySelector("canvas");
        return t;
    }
    function panelFilters() {
        var it = primary();
        if (it.filter !== "none") {
            var opts = CS.el("div", { class: "fx-options" });
            opts.appendChild(slider({
                label: "Intensity", min: 0, max: 1, step: 0.01, reset: 1,
                get: function (x) { return x.filterAmount === undefined ? 1 : x.filterAmount; }, set: function (x, v) { x.filterAmount = v; },
                fmt: function (v) { return Math.round(v * 100) + "%"; }, commitLabel: "Filter intensity"
            }));
            body.appendChild(opts);
        }
        var grid = CS.el("div", { class: "fx-grid" });
        var tiles = [];
        CS.FILTERS.forEach(function (f, i) {
            var t = thumbTile(f.name, it.filter === f.id, function (cv) { queueThumb(function () { CS.render.thumb(primary() || it, { filter: f.id, filterAmount: 1 }, 112, cv); }); }, function () {
                setAll(function (x) { x.filter = f.id; if (x.filterAmount === undefined) { x.filterAmount = 1; } }, f.id === "none" ? "Remove filter" : "Filter: " + f.name);
                renderPanel();
            }, f.id === "none");
            tiles.push(t);
            grid.appendChild(t);
        });
        body.appendChild(grid);
    }
    /* Thumbnail drawing is spread over frames so big grids open instantly */
    var thumbQueue = [], thumbBusy = false;
    function queueThumb(fn) {
        thumbQueue.push(fn);
        if (thumbBusy) { return; }
        thumbBusy = true;
        (function run() {
            var t0 = performance.now();
            while (thumbQueue.length && performance.now() - t0 < 12) {
                try { thumbQueue.shift()(); } catch (e) { console.error("[Cine Studio] thumbnail failed", e); }
            }
            if (thumbQueue.length) { requestAnimationFrame(run); } else { thumbBusy = false; }
        })();
    }

    /* Effects */
    function panelEffects() {
        var it = primary();
        var ef = CS.effect(it.effect.id);
        if (ef.id !== "none" && ef.opts && ef.opts.length) {
            var box = CS.el("div", { class: "fx-options" });
            box.appendChild(CS.el("div", { class: "prop-label", html: "<span>" + CS.esc(ef.name) + "</span>" }));
            ef.opts.forEach(function (o) {
                if (o === "speed") {
                    box.appendChild(slider({ label: "Speed", min: 0.1, max: 3, step: 0.05, reset: 1, get: function (x) { return x.effect.speed; }, set: function (x, v) { x.effect.speed = v; }, fmt: function (v) { return v.toFixed(2) + "x"; }, commitLabel: "Effect speed" }));
                } else if (o === "intensity") {
                    box.appendChild(slider({ label: "Intensity", min: 0, max: 1, step: 0.01, reset: 0.5, get: function (x) { return x.effect.intensity; }, set: function (x, v) { x.effect.intensity = v; }, fmt: function (v) { return Math.round(v * 100) + "%"; }, commitLabel: "Effect intensity" }));
                } else if (o === "threshold") {
                    box.appendChild(slider({ label: "Threshold", min: 0.02, max: 0.9, step: 0.01, reset: 0.35, get: function (x) { return x.effect.threshold; }, set: function (x, v) { x.effect.threshold = v; }, fmt: function (v) { return Math.round(v * 100) + "%"; }, commitLabel: "Effect threshold" }));
                } else if (o === "reverse") {
                    box.appendChild(switchRow("Reverse", null, !!it.effect.reverse, function (v) { setAll(function (x) { x.effect.reverse = v; }, "Reverse effect"); }));
                } else if (o === "removeWhite") {
                    box.appendChild(switchRow("Remove white instead of black", null, !!it.effect.removeWhite, function (v) { setAll(function (x) { x.effect.removeWhite = v; }, "Effect"); }));
                } else if (o === "keycolor") {
                    var g = group("Key colour");
                    var row = CS.el("div", { class: "prop-row" });
                    row.appendChild(colorButton(it.effect.keycolor, function (s) { setAll(function (x) { x.effect.keycolor = s.color; }, "Key colour"); }, { label: "Key colour" }));
                    var pick = CS.el("button", { class: "btn secondary small", html: CS.icon("eyedropper") + "Pick from stage" });
                    pick.addEventListener("click", function () { pickStageColor(function (hex) { setAll(function (x) { x.effect.keycolor = hex; }, "Key colour"); renderPanel(); }); });
                    row.appendChild(pick);
                    g.appendChild(row);
                    box.appendChild(g);
                } else if (o === "position") {
                    var gp = group("Position");
                    var pg = CS.el("div", { class: "pos-grid" });
                    for (var i = 0; i < 9; i++) {
                        (function (i) {
                            var b = CS.el("button", { class: it.effect.position === i ? "on" : "", "aria-label": "Position " + (i + 1) });
                            b.addEventListener("click", function () { setAll(function (x) { x.effect.position = i; }, "Effect position"); CS.$$("button", pg).forEach(function (q, j) { q.classList.toggle("on", j === i); }); });
                            pg.appendChild(b);
                        })(i);
                    }
                    gp.appendChild(pg);
                    box.appendChild(gp);
                }
            });
            body.appendChild(box);
        }
        var grid = CS.el("div", { class: "fx-grid" });
        var tiles = [];
        CS.EFFECTS.forEach(function (e) {
            var t = thumbTile(e.name, it.effect.id === e.id, function (cv) { queueThumb(function () { CS.render.thumb(primary() || it, { effect: Object.assign({}, it.effect, { id: e.id }) }, 112, cv, 0.8); }); }, function () {
                setAll(function (x) { x.effect.id = e.id; }, e.id === "none" ? "Remove effect" : "Effect: " + e.name);
                renderPanel();
            }, e.id === "none");
            if (e.id !== "none") {
                //Moving effects play on hover
                var raf = 0;
                t.addEventListener("mouseenter", function () {
                    var t0 = performance.now(), cv = t._canvas;
                    (function step() {
                        CS.render.thumb(primary() || it, { effect: Object.assign({}, it.effect, { id: e.id }) }, 112, cv, 0.8 + (performance.now() - t0) / 1000);
                        raf = requestAnimationFrame(step);
                    })();
                });
                t.addEventListener("mouseleave", function () { cancelAnimationFrame(raf); });
            }
            tiles.push(t);
            grid.appendChild(t);
        });
        body.appendChild(grid);
    }
    /* Click on the stage to sample a colour (green screen key) */
    function pickStageColor(cb) {
        if (window.EyeDropper) {
            new window.EyeDropper().open().then(function (r) { cb(r.sRGBHex); }, function () { /* cancelled */ });
            return;
        }
        var stage = CS.$("#stage");
        CS.toast("Click the stage to pick a colour", { time: 2000 });
        stage.style.cursor = "crosshair";
        function onClick(e) {
            e.stopPropagation();
            e.preventDefault();
            stage.removeEventListener("mousedown", onClick, true);
            stage.style.cursor = "";
            var cv = CS.$("#stageCanvas"), r = cv.getBoundingClientRect();
            var x = Math.floor((e.clientX - r.left) / r.width * cv.width), y = Math.floor((e.clientY - r.top) / r.height * cv.height);
            var tmp = document.createElement("canvas");
            tmp.width = 1; tmp.height = 1;
            var g = tmp.getContext("2d");
            g.drawImage(cv, x, y, 1, 1, 0, 0, 1, 1);
            var d = g.getImageData(0, 0, 1, 1).data;
            cb("#" + [d[0], d[1], d[2]].map(function (v) { return ("0" + v.toString(16)).slice(-2); }).join(""));
        }
        stage.addEventListener("mousedown", onClick, true);
    }

    /* Adjust colors */
    function panelAdjust() {
        var it = primary();
        var pct = function (v) { return Math.round(v * 100); };
        [["exposure", "Exposure"], ["contrast", "Contrast"], ["saturation", "Saturation"], ["temperature", "Temperature"]].forEach(function (a) {
            var g = slider({
                label: a[1], min: -1, max: 1, step: 0.01, reset: 0,
                get: function (x) { return x.adjust[a[0]] || 0; }, set: function (x, v) { x.adjust[a[0]] = v; },
                fmt: function (v) { return String(pct(v)); }
            });
            if (a[0] === "temperature") { g._range.style.setProperty("--track", "linear-gradient(to right, #3d7bff, #e6e6e6, #ff9a2e)"); }
            if (a[0] === "saturation") { g._range.style.setProperty("--track", "linear-gradient(to right, #8a8a8a, #ff3b7a)"); }
            body.appendChild(g);
        });
        body.appendChild(slider({
            label: "Transparency", min: 0, max: 1, step: 0.01, reset: 0,
            get: function (x) { return 1 - (x.opacity === undefined ? 1 : x.opacity); }, set: function (x, v) { x.opacity = 1 - v; },
            fmt: function (v) { return pct(v) + "%"; }
        }));
        var gb = group("Blend mode");
        gb.appendChild(nativeSelect(CS.BLEND_MODES, it.blend || "Normal", function (v) { setAll(function (x) { x.blend = v; }, "Blend mode"); }, "Blend mode"));
        body.appendChild(gb);
        var reset = CS.el("button", { class: "btn secondary block", html: CS.icon("reset") + "Reset", style: { marginTop: "16px" } });
        reset.addEventListener("click", function () {
            setAll(function (x) { x.adjust = { exposure: 0, contrast: 0, saturation: 0, temperature: 0 }; x.opacity = 1; x.blend = "Normal"; }, "Reset colours");
            renderPanel();
        });
        body.appendChild(reset);
    }

    /* Speed: logarithmic slider from 0.1x to 16x */
    function panelSpeed() {
        var LMIN = Math.log(0.1), LMAX = Math.log(16);
        var toS = function (v) { return (Math.log(v) - LMIN) / (LMAX - LMIN) * 100; };
        var fromS = function (s) {
            var v = Math.exp(LMIN + s / 100 * (LMAX - LMIN));
            //Snap to the marked speeds
            [0.25, 0.5, 1, 2, 4, 8].forEach(function (m) { if (Math.abs(v - m) / m < 0.04) { v = m; } });
            return Math.round(v * 100) / 100;
        };
        var g = slider({
            label: "Speed", min: 0, max: 100, step: 0.1, reset: 1,
            get: function (x) { return x.speed || 1; },
            set: function (x, v) { CS.P.setSpeed(x, v); },
            fmt: function (v) { return v.toFixed(2) + "x"; },
            toSlider: toS, fromSlider: fromS, commitLabel: "Speed",
            number: { min: 0.1, max: 16, step: 0.05 }, numFmt: function (v) { return v.toFixed(2); },
            marks: [[0.1, "0.1x"], [1, "1x"], [2, "2x"], [4, "4x"], [16, "16x"]]
        });
        body.appendChild(g);
        var it = primary();
        if (it.type === "video" && CS.P.hasAudio(it)) {
            body.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>The sound plays at the same speed as the picture.</span>" }));
        }
        var row = CS.el("div", { class: "prop-row", style: { marginTop: "12px", flexWrap: "wrap" } });
        [0.5, 1, 1.5, 2].forEach(function (s) {
            var b = CS.el("button", { class: "btn secondary small", text: s + "x" });
            b.addEventListener("click", function () { setAll(function (x) { CS.P.setSpeed(x, s); }, "Speed"); refreshers.forEach(function (f) { f(); }); });
            row.appendChild(b);
        });
        body.appendChild(row);
    }

    /* Text */
    function panelText() {
        var it = primary(), tx = it.text;
        var gt = group("Text");
        var ta = CS.el("textarea", { class: "text-area", rows: 3, "aria-label": "Text" });
        ta.value = tx.content;
        ta.addEventListener("input", function () { liveAll(function (x) { x.text.content = ta.value; x.name = ta.value.split("\n")[0].slice(0, 60) || "Text"; }); });
        ta.addEventListener("change", function () { commit("Edit text"); });
        gt.appendChild(ta);
        body.appendChild(gt);
        var gf = group("Font");
        gf.appendChild(nativeSelect(CS.FONTS, tx.font, function (v) { setAll(function (x) { x.text.font = v; }, "Font"); }, "Font"));
        body.appendChild(gf);
        var gw = group("Font weight");
        gw.appendChild(nativeSelect([[300, "Light"], [400, "Regular"], [600, "Semibold"], [700, "Bold"], [800, "Extra bold"], [900, "Black"]], tx.weight, function (v) { setAll(function (x) { x.text.weight = +v; x.text.bold = +v >= 700; }, "Font weight"); }, "Font weight"));
        body.appendChild(gw);
        body.appendChild(slider({
            label: "Size", min: 8, max: 200, step: 1, reset: 36,
            get: function (x) { return x.text.size; }, set: function (x, v) { x.text.size = v; },
            fmt: function (v) { return String(Math.round(v)); }, commitLabel: "Text size",
            number: { min: 8, max: 200, step: 1 }, numFmt: function (v) { return Math.round(v); }
        }));
        var ga = group("Alignment and style");
        var row = CS.el("div", { class: "prop-row" });
        row.appendChild(seg([["left", "", "align-left", "Align left"], ["center", "", "align-center", "Align centre"], ["right", "", "align-right", "Align right"]], tx.align, function (v) { setAll(function (x) { x.text.align = v; }, "Align text"); }));
        var bb = CS.el("button", { class: "toggle-btn" + (tx.weight >= 700 ? " on" : ""), html: CS.icon("bold"), "data-tip": "Bold", "aria-label": "Bold" });
        bb.addEventListener("click", function () { var on = !bb.classList.contains("on"); bb.classList.toggle("on", on); setAll(function (x) { x.text.weight = on ? 700 : 400; x.text.bold = on; }, "Bold"); });
        var bi = CS.el("button", { class: "toggle-btn" + (tx.italic ? " on" : ""), html: CS.icon("italic"), "data-tip": "Italic", "aria-label": "Italic" });
        bi.addEventListener("click", function () { var on = !bi.classList.contains("on"); bi.classList.toggle("on", on); setAll(function (x) { x.text.italic = on; }, "Italic"); });
        var bu = CS.el("button", { class: "toggle-btn" + (tx.upper ? " on" : ""), html: "<b style=\"font-size:12px\">AA</b>", "data-tip": "All caps", "aria-label": "All caps" });
        bu.addEventListener("click", function () { var on = !bu.classList.contains("on"); bu.classList.toggle("on", on); setAll(function (x) { x.text.upper = on; }, "All caps"); });
        row.appendChild(bb); row.appendChild(bi); row.appendChild(bu);
        ga.appendChild(row);
        body.appendChild(ga);
        var gc = group("Colour");
        var crow = CS.el("div", { class: "prop-row" });
        crow.appendChild(colorButton(tx.gradient ? null : tx.color, function (s) {
            setAll(function (x) { if (s.gradient) { x.text.gradient = s.gradient.slice(); } else { x.text.color = s.color || "#ffffff"; x.text.gradient = null; } }, "Text colour");
        }, { label: "Text colour", allowGradient: true, gradient: tx.gradient }));
        crow.appendChild(CS.el("span", { class: "muted", text: "Fill" }));
        gc.appendChild(crow);
        body.appendChild(gc);
        body.appendChild(advanced("Advanced", !!PR.adv_Advanced, function (inner) {
            //Outline
            var go = group("Outline");
            var orow = CS.el("div", { class: "prop-row" });
            orow.appendChild(colorButton(tx.outline ? tx.outline.color : null, function (s) {
                setAll(function (x) { x.text.outline = s.color ? { color: s.color, width: (x.text.outline && x.text.outline.width) || 4 } : null; }, "Text outline");
                renderPanel();
            }, { label: "Outline colour", allowNone: true }));
            orow.appendChild(CS.el("span", { class: "muted", text: tx.outline ? "Outline" : "No outline" }));
            go.appendChild(orow);
            inner.appendChild(go);
            if (tx.outline) {
                inner.appendChild(slider({ label: "Outline width", min: 0, max: 20, step: 0.5, reset: 4, get: function (x) { return x.text.outline ? x.text.outline.width : 0; }, set: function (x, v) { if (x.text.outline) { x.text.outline.width = v; } }, fmt: function (v) { return v.toFixed(1); } }));
            }
            //Shadow
            var gs = group("Shadow");
            var srow = CS.el("div", { class: "prop-row" });
            srow.appendChild(colorButton(tx.shadow ? tx.shadow.color : null, function (s) {
                setAll(function (x) { x.text.shadow = s.color ? Object.assign({ x: 3, y: 3, blur: 6 }, x.text.shadow || {}, { color: s.color }) : null; }, "Text shadow");
                renderPanel();
            }, { label: "Shadow colour", allowNone: true }));
            srow.appendChild(CS.el("span", { class: "muted", text: tx.shadow ? "Shadow" : "No shadow" }));
            gs.appendChild(srow);
            inner.appendChild(gs);
            if (tx.shadow) {
                inner.appendChild(slider({ label: "Shadow distance", min: 0, max: 30, step: 0.5, reset: 3, get: function (x) { return x.text.shadow ? Math.hypot(x.text.shadow.x, x.text.shadow.y) / Math.SQRT2 : 0; }, set: function (x, v) { if (x.text.shadow) { x.text.shadow.x = v; x.text.shadow.y = v; } }, fmt: function (v) { return v.toFixed(1); } }));
                inner.appendChild(slider({ label: "Shadow blur", min: 0, max: 40, step: 0.5, reset: 6, get: function (x) { return x.text.shadow ? x.text.shadow.blur || 0 : 0; }, set: function (x, v) { if (x.text.shadow) { x.text.shadow.blur = v; } }, fmt: function (v) { return v.toFixed(1); } }));
            }
            //Background
            var gbk = group("Background");
            var brow = CS.el("div", { class: "prop-row" });
            var bgc = tx.bg ? (it.text.bgColor || tx.bg.color) : null;
            brow.appendChild(colorButton(bgc, function (s) {
                setAll(function (x) {
                    if (s.color) { x.text.bg = Object.assign({ pad: 0.35, radius: 0.2 }, x.text.bg || {}, { color: s.color }); x.text.bgColor = s.color; }
                    else { x.text.bg = null; x.text.bgColor = null; }
                }, "Text background");
                renderPanel();
            }, { label: "Background colour", allowNone: true }));
            brow.appendChild(CS.el("span", { class: "muted", text: tx.bg ? "Background" : "No background" }));
            gbk.appendChild(brow);
            inner.appendChild(gbk);
            if (tx.bg) {
                inner.appendChild(slider({ label: "Corner rounding", min: 0, max: 1, step: 0.01, reset: 0.2, get: function (x) { return x.text.bg ? x.text.bg.radius : 0; }, set: function (x, v) { if (x.text.bg) { x.text.bg.radius = v; } }, fmt: function (v) { return Math.round(v * 100) + "%"; } }));
            }
            inner.appendChild(slider({ label: "Letter spacing", min: -10, max: 60, step: 1, reset: 0, get: function (x) { return x.text.letterSpacing || 0; }, set: function (x, v) { x.text.letterSpacing = v; }, fmt: function (v) { return String(v); } }));
            inner.appendChild(slider({ label: "Line height", min: 0.7, max: 2.5, step: 0.05, reset: 1.15, get: function (x) { return x.text.lineHeight || 1.15; }, set: function (x, v) { x.text.lineHeight = v; }, fmt: function (v) { return v.toFixed(2); } }));
            //Position presets
            var gp = group("Position");
            var pg = CS.el("div", { class: "pos-grid" });
            for (var i = 0; i < 9; i++) {
                (function (i) {
                    var b = CS.el("button", { "aria-label": "Move to position " + (i + 1) });
                    b.addEventListener("click", function () {
                        setAll(function (x) {
                            var r = CS.render.itemRect(x, CS.P.project.width, CS.P.project.height);
                            var hw = r.w / 2 / CS.P.project.width, hh = r.h / 2 / CS.P.project.height, m = 0.05;
                            x.transform.x = [m + hw, 0.5, 1 - m - hw][i % 3];
                            x.transform.y = [m + hh, 0.5, 1 - m - hh][Math.floor(i / 3)];
                        }, "Move text");
                    });
                    pg.appendChild(b);
                })(i);
            }
            gp.appendChild(pg);
            inner.appendChild(gp);
        }));
    }

    /* Animate */
    function panelAnimate() {
        var it = primary();
        PR.animSide = PR.animSide || "in";
        var side = PR.animSide;
        body.appendChild(seg([["in", "In"], ["out", "Out"], ["both", "Both"]], side, function (v) { PR.animSide = v; renderPanel(); }));
        var key = side === "out" ? "animOut" : "animIn";
        var cur = it[key].type;
        var grid = CS.el("div", { class: "fx-grid", style: { marginTop: "14px" } });
        CS.ANIMATIONS.forEach(function (a) {
            if (it.type !== "text" && (a.id === "typewriter" || a.id === "random-tile")) { return; }
            if (it.type !== "shape" && a.id === "fill-colour") { return; }
            var t = thumbTile(a.name, cur === a.id, function (cv) { drawAnimThumb(cv, a.id, 1); }, function () {
                setAll(function (x) {
                    if (side === "in" || side === "both") { x.animIn.type = a.id; }
                    if (side === "out" || side === "both") { x.animOut.type = a.id; }
                }, a.id === "none" ? "Remove animation" : "Animation: " + a.name);
                renderPanel();
                //Preview the start (or end) of the item
                var x = primary();
                if (x) { CS.play.seek(side === "out" ? Math.max(x.start, CS.P.end(x) - x.animOut.duration - 0.3) : x.start); }
            }, a.id === "none");
            t.classList.add("anim-tile");
            if (a.id !== "none") {
                var raf = 0;
                t.addEventListener("mouseenter", function () {
                    var t0 = performance.now();
                    (function step() { drawAnimThumb(t._canvas, a.id, ((performance.now() - t0) / 1000 % 1.6) / 1.1); raf = requestAnimationFrame(step); })();
                });
                t.addEventListener("mouseleave", function () { cancelAnimationFrame(raf); drawAnimThumb(t._canvas, a.id, 1); });
            }
            grid.appendChild(t);
        });
        if (cur !== "none" || side === "both") {
            body.appendChild(slider({
                label: "Duration", min: 0.2, max: Math.max(0.3, Math.min(5, it.duration / 2)), step: 0.05, reset: 0.8,
                get: function (x) { return x[key].duration; },
                set: function (x, v) { if (side === "both") { x.animIn.duration = v; x.animOut.duration = v; } else { x[key].duration = v; } },
                fmt: function (v) { return v.toFixed(1) + " s"; }, commitLabel: "Animation duration"
            }));
        }
        body.appendChild(grid);
    }
    /* Small "Aa" card that shows an animation at progress p */
    function drawAnimThumb(cv, id, p) {
        if (!cv) { return; }
        var s = 112;
        cv.width = s; cv.height = s;
        var g = cv.getContext("2d");
        g.fillStyle = "#0d0c13";
        g.fillRect(0, 0, s, s);
        p = CS.clamp(p, 0, 1);
        var e = CS.render.ease ? CS.render.ease(p) : p;
        g.save();
        g.translate(s / 2, s / 2);
        var alpha = 1, sc = 1, dx = 0, blur = 0, text = "Aa";
        switch (id) {
            case "fade": alpha = e; break;
            case "typewriter": text = "Aa".slice(0, Math.ceil(p * 2)); break;
            case "smooth-slide": dx = (1 - e) * -40; alpha = e; break;
            case "bounce-slide": dx = (1 - CS.render.back(p)) * -40; alpha = Math.min(1, p * 2); break;
            case "smooth-scale": sc = Math.max(0.01, e); break;
            case "bounce-scale": sc = Math.max(0.01, CS.render.back(p)); break;
            case "fly-in": g.translate(0, (1 - e) * 60); alpha = e; break;
            case "blur-focus": blur = (1 - e) * 10; alpha = e; break;
            case "expand": g.scale(Math.max(0.01, e), 1); break;
            case "random-tile": alpha = e; break;
            case "fill-colour": break;
        }
        g.globalAlpha = alpha;
        g.translate(dx, 0);
        g.scale(sc, sc);
        if (blur && "filter" in g) { g.filter = "blur(" + blur + "px)"; }
        g.font = "700 40px " + CS.fontStack("Inter");
        g.textAlign = "center";
        g.textBaseline = "middle";
        if (id === "fill-colour") {
            g.strokeStyle = "#fff"; g.lineWidth = 2; g.strokeText(text, 0, 0);
            g.save(); g.beginPath(); g.rect(-40, -30, 80 * p, 60); g.clip(); g.fillStyle = "#fff"; g.fillText(text, 0, 0); g.restore();
        } else if (id === "random-tile") {
            var rnd = CS.rand(7);
            for (var i = 0; i < 16; i++) {
                var tx = (i % 4) * 20 - 40, ty = Math.floor(i / 4) * 15 - 30, show = rnd() < p;
                if (!show) { continue; }
                g.save(); g.beginPath(); g.rect(tx, ty, 20, 15); g.clip(); g.fillStyle = "#fff"; g.fillText(text, 0, 0); g.restore();
            }
        } else {
            g.fillStyle = "#fff";
            g.fillText(text, 0, 0);
        }
        g.restore();
    }

    /* Shape */
    function panelShape() {
        var it = primary(), sh = it.shape;
        var gm = group("Style");
        gm.appendChild(seg([["fill", "", "fill-only", "Fill only"], ["outline", "", "outline-only", "Outline only"], ["both", "", "fill-outline", "Fill and outline"]], sh.mode || "fill", function (v) {
            setAll(function (x) { x.shape.mode = v; }, "Shape style");
            renderPanel();
        }));
        body.appendChild(gm);
        if (sh.mode !== "outline") {
            var gf = group("Fill colour");
            var row = CS.el("div", { class: "prop-row" });
            row.appendChild(colorButton(sh.gradient ? null : sh.fill, function (s) {
                setAll(function (x) { if (s.gradient) { x.shape.gradient = s.gradient.slice(); } else { x.shape.fill = s.color || "#ffffff"; x.shape.gradient = null; } }, "Shape colour");
            }, { label: "Fill colour", allowGradient: true, gradient: sh.gradient }));
            gf.appendChild(row);
            body.appendChild(gf);
        }
        if (sh.mode !== "fill") {
            var go = group("Outline colour");
            var row2 = CS.el("div", { class: "prop-row" });
            row2.appendChild(colorButton(sh.outline, function (s) { setAll(function (x) { x.shape.outline = s.color || "#ffffff"; }, "Outline colour"); }, { label: "Outline colour" }));
            go.appendChild(row2);
            body.appendChild(go);
            body.appendChild(slider({ label: "Outline width", min: 1, max: 30, step: 0.5, reset: 4, get: function (x) { return x.shape.outlineWidth || 4; }, set: function (x, v) { x.shape.outlineWidth = v; }, fmt: function (v) { return v.toFixed(1); } }));
        }
        if (sh.draw !== undefined) {
            body.appendChild(switchRow("Draw on", "Strokes are drawn in over the animation time", !!sh.draw, function (v) { setAll(function (x) { x.shape.draw = v; }, "Draw on"); }));
        }
        var gr = group("Arrange");
        var rr = CS.el("div", { class: "prop-row" });
        [["flip-h", "Flip horizontally", function (x) { x.transform.flipH = !x.transform.flipH; }], ["flip-v", "Flip vertically", function (x) { x.transform.flipV = !x.transform.flipV; }],
         ["rotate", "Rotate 90 degrees", function (x) { x.transform.rot = ((x.transform.rot || 0) + 90) % 360; }]].forEach(function (b) {
            var btn = CS.el("button", { class: "toggle-btn", html: CS.icon(b[0]), "data-tip": b[1], "aria-label": b[1] });
            btn.addEventListener("click", function () { setAll(b[2], b[1]); });
            rr.appendChild(btn);
        });
        gr.appendChild(rr);
        body.appendChild(gr);
    }
    PR.shapeColor = function (it, anchor) {
        CS.colorPop(anchor, {
            color: it.shape.mode === "outline" ? it.shape.outline : it.shape.fill, gradient: it.shape.gradient, allowGradient: it.shape.mode !== "outline",
            onChange: function (s) {
                PR.setItem(it, function (x) {
                    if (x.shape.mode === "outline") { x.shape.outline = s.color || "#ffffff"; }
                    else if (s.gradient) { x.shape.gradient = s.gradient.slice(); }
                    else { x.shape.fill = s.color || "#ffffff"; x.shape.gradient = null; }
                }, "Shape colour");
            }
        });
    };

    /* Text to speech */
    PR.showTTS = function (it) {
        if (!it) { CS.P.deselect(); ttsDraft = ttsDraft || { text: "", voice: "Nova", rate: 1, pitch: 0, lang: CS.TTS_LANGUAGES[0] }; }
        PR.tab = "tts";
        //Without a TTS item the tab is not in the rail: show the panel anyway
        panel.classList.remove("collapsed");
        renderPanel();
        markRail();
        setTimeout(function () { CS.stage.layout(); }, 10);
    };
    function panelTTS(it) {
        var m = it && it.mediaId ? CS.P.media(it.mediaId) : null;
        var p = m && m.tts ? CS.clone(m.tts) : (ttsDraft || (ttsDraft = { text: "", voice: "Nova", rate: 1, pitch: 0, lang: CS.TTS_LANGUAGES[0] }));
        var gl = group("Language");
        gl.appendChild(nativeSelect(CS.TTS_LANGUAGES, p.lang || CS.TTS_LANGUAGES[0], function (v) { p.lang = v; }, "Language"));
        body.appendChild(gl);
        var gv = group("Voice");
        gv.appendChild(nativeSelect(CS.TTS_VOICES.map(function (v) { return [v.id, v.label]; }), p.voice, function (v) { p.voice = v; }, "Voice"));
        body.appendChild(gv);
        body.appendChild(advanced("Advanced voice settings", !!PR["adv_Advanced voice settings"], function (inner) {
            var g1 = group("Pitch", pitchLabel(p.pitch));
            var r1 = CS.el("input", { type: "range", class: "range", min: -1, max: 1, step: 0.05, value: p.pitch || 0, "aria-label": "Pitch" });
            paint(r1);
            r1.addEventListener("input", function () { p.pitch = parseFloat(r1.value); paint(r1); setVal(g1, pitchLabel(p.pitch)); });
            g1.appendChild(r1);
            inner.appendChild(g1);
            var g2 = group("Speed", rateLabel(p.rate));
            var r2 = CS.el("input", { type: "range", class: "range", min: 0.5, max: 2, step: 0.05, value: p.rate || 1, "aria-label": "Speaking speed" });
            paint(r2);
            r2.addEventListener("input", function () { p.rate = parseFloat(r2.value); paint(r2); setVal(g2, rateLabel(p.rate)); });
            g2.appendChild(r2);
            inner.appendChild(g2);
        }));
        var gt = group(null);
        var head = CS.el("div", { class: "tts-text-head", html: '<span class="prop-label" style="margin:0">Text</span>' });
        var addPause = CS.el("button", { class: "link-btn", html: CS.icon("plus") + "Add pause" });
        head.appendChild(addPause);
        gt.appendChild(head);
        var ta = CS.el("textarea", { class: "text-area", rows: 8, maxlength: 1000, placeholder: "Type or paste the text to speak", "aria-label": "Text to speak" });
        ta.value = p.text || "";
        var count = CS.el("div", { class: "tts-count" });
        function upd() { p.text = ta.value; count.textContent = ta.value.length + " / 1000"; }
        upd();
        ta.addEventListener("input", upd);
        addPause.addEventListener("click", function () {
            CS.menu.at(addPause, [0.5, 1, 1.5, 2, 3].map(function (s) {
                return { label: s + " s pause", action: function () {
                    var tag = " [pause " + s + "s] ", st = ta.selectionStart || ta.value.length;
                    ta.value = ta.value.slice(0, st) + tag + ta.value.slice(ta.selectionEnd || st);
                    upd();
                    ta.focus();
                } };
            }), { alignRight: true });
        });
        gt.appendChild(ta);
        gt.appendChild(count);
        body.appendChild(gt);
        var acts = CS.el("div", { class: "tts-actions" });
        var prev = CS.el("button", { class: "btn secondary", html: CS.icon("play") + "Preview" });
        var playing = false;
        prev.addEventListener("click", function () {
            if (playing) { CS.assets.stopPreview(); return; }
            prev.disabled = true;
            prev.innerHTML = '<span class="spinner small"></span>Preview';
            CS.assets.speak(p.text, p.voice, p.rate, p.pitch).then(function (buf) {
                prev.disabled = false;
                playing = true;
                prev.innerHTML = CS.icon("stop") + "Stop";
                CS.assets.previewBuffer(buf, function () { playing = false; prev.innerHTML = CS.icon("play") + "Preview"; });
            }, function (e) {
                prev.disabled = false;
                prev.innerHTML = CS.icon("play") + "Preview";
                CS.toast(e.message, { kind: "error" });
            });
        });
        var save = CS.el("button", { class: "btn primary", text: m ? "Save" : "Add to timeline" });
        save.addEventListener("click", function () {
            if (!String(p.text || "").trim()) { CS.toast("Type some text first"); ta.focus(); return; }
            save.disabled = true;
            var params = { text: p.text, voice: p.voice, rate: p.rate, pitch: p.pitch, lang: p.lang };
            CS.assets.addTTSMedia(params).then(function (nm) {
                save.disabled = false;
                if (it && m) {
                    //Replace the audio of the selected item, keeping its place
                    CS.P.change("Edit speech", function () {
                        var x = CS.P.item(it.id);
                        if (!x) { return; }
                        x.mediaId = nm.id;
                        x.name = nm.name;
                        x.in = 0;
                        x.duration = nm.duration / (x.speed || 1);
                    });
                    if (!CS.P.mediaUseCount(m.id)) { CS.P.removeMedia([m.id]); }
                    CS.toast("Speech updated");
                } else {
                    var ni = CS.P.makeMediaItem(nm);
                    CS.P.addAtPlayhead(ni, "Add speech");
                    CS.bus.emit("selection");
                    ttsDraft = null;
                    CS.toast("Speech added to your timeline");
                }
            }, function (e) { save.disabled = false; CS.toast("Could not make speech: " + e.message, { kind: "error" }); });
        });
        acts.appendChild(prev);
        acts.appendChild(save);
        body.appendChild(acts);
        body.appendChild(CS.el("div", { class: "info-box", html: CS.icon("info") + "<span>Speech is synthesized on your device by the built-in WebAssembly voice engine. Nothing is sent to an online service.</span>" }));
    }
    function pitchLabel(v) { v = v || 0; return v === 0 ? "Default" : (v > 0 ? "+" : "") + Math.round(v * 100) + "%"; }
    function rateLabel(v) { v = v || 1; return v === 1 ? "Default" : v.toFixed(2) + "x"; }

    /* Transition between two clips */
    var trPair = null;
    PR.showTransition = function (aId, bId) {
        trPair = { a: aId, b: bId };
        CS.tl.transitionTarget = { a: aId, b: bId };
        if (CS.P.sel.length) { CS.P.sel = []; CS.bus.emit("selection"); CS.tl.transitionTarget = { a: aId, b: bId }; }
        buildRail();
        PR.open("transition");
    };
    function panelTransition() {
        var tt = CS.tl.transitionTarget || trPair;
        var a = tt && CS.P.item(tt.a), b = tt && CS.P.item(tt.b);
        var tx = a && b ? CS.P.transitionBetween(a.id, b.id) : null;
        if (!tx) {
            body.appendChild(CS.el("div", { class: "empty-note", text: "Pick a transition in the Transitions panel to place it between these clips." }));
            var o = CS.el("button", { class: "btn primary block", text: "Browse transitions" });
            o.addEventListener("click", function () { CS.panels.open("transitions"); });
            body.appendChild(o);
            return;
        }
        var info = CS.transition(tx.type);
        var card = CS.el("div", { class: "fx-tile active", style: { marginTop: "4px" } });
        var th = CS.el("div", { class: "thumb", style: { aspectRatio: "16 / 10" } });
        var cv = CS.el("canvas");
        th.appendChild(cv);
        card.appendChild(th);
        card.appendChild(CS.el("div", { class: "name", text: info.name }));
        body.appendChild(card);
        var raf = 0, t0 = performance.now();
        (function step() {
            if (!cv.isConnected) { return; }
            var p = ((performance.now() - t0) / 1000 % 1.8) / 1.4;
            CS.render.transitionThumb(info.code, Math.min(1, p), cv, 256, 160);
            raf = requestAnimationFrame(step);
        })();
        var max = Math.max(0.2, Math.min(3, a.duration, b.duration));
        var g = group("Duration", tx.duration.toFixed(1) + " s");
        var r = CS.el("input", { type: "range", class: "range", min: 0.1, max: max, step: 0.05, value: tx.duration, "aria-label": "Transition duration" });
        paint(r);
        var snap = null;
        r.addEventListener("input", function () {
            if (!snap) { snap = CS.P.checkpoint(); }
            var cur = CS.P.transitionBetween(a.id, b.id);
            if (cur) { cur.duration = parseFloat(r.value); }
            paint(r);
            setVal(g, parseFloat(r.value).toFixed(1) + " s");
            CS.P.touch();
        });
        r.addEventListener("change", function () { if (snap) { CS.P.pushHistory(snap, "Transition duration"); CS.bus.emit("history"); snap = null; } });
        g.appendChild(r);
        body.appendChild(g);
        var row = CS.el("div", { class: "prop-row", style: { marginTop: "14px" } });
        var ch = CS.el("button", { class: "btn secondary", style: { flex: "1" }, html: CS.icon("transition") + "Change" });
        ch.addEventListener("click", function () { CS.panels.open("transitions"); });
        var pv = CS.el("button", { class: "btn secondary", style: { flex: "1" }, html: CS.icon("play") + "Preview" });
        pv.addEventListener("click", function () { CS.play.seek(Math.max(0, b.start - tx.duration / 2 - 0.8)); CS.play.play(); setTimeout(function () { CS.play.pause(); }, (tx.duration + 1.6) * 1000); });
        var rm = CS.el("button", { class: "btn danger block", style: { marginTop: "8px" }, html: CS.icon("trash") + "Remove transition" });
        rm.addEventListener("click", function () { CS.P.setTransition(a, b, null); CS.toast("Transition removed"); CS.tl.transitionTarget = null; buildRail(); PR.open("captions"); });
        row.appendChild(ch); row.appendChild(pv);
        body.appendChild(row);
        body.appendChild(rm);
    }

    /* ---------- colour picker popover ---------- */
    var popEl = null;
    function closePop() {
        if (popEl) { popEl.remove(); popEl = null; }
        document.removeEventListener("mousedown", popOutside, true);
    }
    function popOutside(e) { if (popEl && !popEl.contains(e.target)) { closePop(); } }
    function hexToHsv(hex) {
        var c = CS.hexRGB ? CS.hexRGB(hex) : [1, 1, 1];
        var r = c[0], g = c[1], b = c[2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, h = 0;
        if (d) {
            if (mx === r) { h = ((g - b) / d) % 6; } else if (mx === g) { h = (b - r) / d + 2; } else { h = (r - g) / d + 4; }
            h *= 60; if (h < 0) { h += 360; }
        }
        return [h, mx ? d / mx : 0, mx];
    }
    function hsvToHex(h, s, v) {
        var f = function (n) { var k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
        return "#" + [f(5), f(3), f(1)].map(function (x) { return ("0" + Math.round(x * 255).toString(16)).slice(-2); }).join("");
    }
    function normHex(s) {
        s = String(s || "").trim();
        if (/^#?[0-9a-f]{3}$/i.test(s)) { s = s.replace("#", ""); s = "#" + s[0] + s[0] + s[1] + s[1] + s[2] + s[2]; }
        if (/^[0-9a-f]{6}$/i.test(s)) { s = "#" + s; }
        return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
    }
    var recent = [];
    try { recent = JSON.parse(localStorage.getItem("cinestudio.colors") || "[]"); } catch (e) { recent = []; }
    /*
        opts: {color, gradient, allowGradient, allowNone, onChange({color, gradient})}
    */
    CS.colorPop = function (anchor, opts) {
        closePop();
        var mode = opts.gradient && opts.gradient.length ? "gradient" : (opts.color ? "solid" : (opts.allowNone ? "none" : "solid"));
        var color = normHex(opts.color) || "#ffffff";
        var grad = opts.gradient && opts.gradient.length ? opts.gradient.slice() : [color, "#8a2eff"];
        var stop = 0;
        var pop = CS.el("div", { class: "popover color-pop", role: "dialog", "aria-label": "Colour" });
        popEl = pop;
        var modes = CS.el("div", { class: "modes" });
        function modeBtn(id, html, tip) {
            var b = CS.el("button", { class: "toggle-btn" + (mode === id ? " on" : ""), html: html, "data-tip": tip, "aria-label": tip });
            b.addEventListener("click", function () {
                mode = id;
                CS.$$(".toggle-btn", modes).forEach(function (x) { x.classList.toggle("on", x === b); });
                build();
                emit();
            });
            modes.appendChild(b);
        }
        if (opts.allowNone) { modeBtn("none", CS.icon("no"), "No colour"); }
        modeBtn("solid", '<span style="width:16px;height:16px;border-radius:50%;background:#fff;display:block"></span>', "Solid colour");
        if (opts.allowGradient) { modeBtn("gradient", '<span style="width:16px;height:16px;border-radius:50%;background:linear-gradient(135deg,#ff3b7a,#8a2eff);display:block"></span>', "Gradient"); }
        pop.appendChild(modes);
        var content = CS.el("div");
        pop.appendChild(content);

        function current() { return mode === "gradient" ? grad[stop] : color; }
        function setCurrent(hex, fromPicker) {
            if (mode === "gradient") { grad[stop] = hex; } else { color = hex; }
            if (!fromPicker) { build(); } else { syncInputs(); }
            emit();
        }
        function emit() {
            if (mode === "none") { opts.onChange({ color: null, gradient: null }); return; }
            if (mode === "gradient") { opts.onChange({ color: grad[0], gradient: grad.slice() }); return; }
            opts.onChange({ color: color, gradient: null });
        }
        var satBox, knob, hue, hexIn, gradPrev;
        var hsv;
        function syncInputs() {
            var c = current();
            if (hexIn && document.activeElement !== hexIn) { hexIn.value = c.toUpperCase(); }
            if (gradPrev) { gradPrev.style.background = "linear-gradient(90deg," + grad.join(",") + ")"; CS.$$(".grad-stop", pop).forEach(function (s, i) { s.style.background = grad[i]; }); }
            CS.$$(".sw", content).forEach(function (s) { s.classList.toggle("on", s.dataset.c === c); });
        }
        function build() {
            content.innerHTML = "";
            satBox = knob = hue = hexIn = gradPrev = null;
            if (mode === "none") {
                content.appendChild(CS.el("p", { class: "muted", style: { fontSize: "12px", margin: "4px 0" }, text: "No colour" }));
                return;
            }
            if (mode === "gradient") {
                var gr = CS.el("div", { class: "grad-row" });
                grad.forEach(function (c, i) {
                    var s = CS.el("button", { class: "grad-stop" + (i === stop ? " on" : ""), style: { background: c }, "aria-label": "Gradient colour " + (i + 1) });
                    s.addEventListener("click", function () { stop = i; build(); });
                    gr.appendChild(s);
                });
                gradPrev = CS.el("div", { class: "grad-prev", style: { background: "linear-gradient(90deg," + grad.join(",") + ")" } });
                gr.insertBefore(gradPrev, gr.children[1]);
                var flip = CS.el("button", { class: "square-btn", html: CS.icon("sort"), "data-tip": "Swap colours", "aria-label": "Swap colours" });
                flip.addEventListener("click", function () { grad.reverse(); build(); emit(); });
                gr.appendChild(flip);
                content.appendChild(gr);
            }
            var sw = CS.el("div", { class: "swatches" });
            var list = recent.slice(0, 8 - (CS.SWATCHES.length + 1) % 8 || 7).concat(CS.SWATCHES);
            list = list.filter(function (c, i) { return list.indexOf(c) === i; }).slice(0, 23);
            list.forEach(function (c) {
                var s = CS.el("button", { class: "sw" + (c === current() ? " on" : ""), style: { background: c }, dataset: { c: c }, "aria-label": c });
                s.addEventListener("click", function () { setCurrent(c); });
                sw.appendChild(s);
            });
            var add = CS.el("button", { class: "sw add", html: CS.icon(window.EyeDropper ? "eyedropper" : "plus"), "data-tip": window.EyeDropper ? "Pick a colour from the screen" : "Custom colour", "aria-label": "Custom colour" });
            add.addEventListener("click", function () {
                if (window.EyeDropper) { new window.EyeDropper().open().then(function (r) { setCurrent(normHex(r.sRGBHex) || r.sRGBHex); }, function () { /* cancelled */ }); }
                else { hexIn.focus(); hexIn.select(); }
            });
            sw.appendChild(add);
            content.appendChild(sw);
            hsv = hexToHsv(current());
            satBox = CS.el("div", { class: "sat-box" });
            knob = CS.el("div", { class: "knob" });
            satBox.appendChild(knob);
            hue = CS.el("input", { type: "range", class: "hue", min: 0, max: 360, step: 1, value: hsv[0], "aria-label": "Hue" });
            function paintBox() {
                satBox.style.background = "linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, " + hsvToHex(hsv[0], 1, 1) + ")";
                knob.style.left = hsv[1] * 100 + "%";
                knob.style.top = (1 - hsv[2]) * 100 + "%";
                knob.style.background = current();
            }
            paintBox();
            function boxAt(e) {
                var r = satBox.getBoundingClientRect();
                hsv[1] = CS.clamp((e.clientX - r.left) / r.width, 0, 1);
                hsv[2] = CS.clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
                setCurrent(hsvToHex(hsv[0], hsv[1], hsv[2]), true);
                paintBox();
            }
            satBox.addEventListener("mousedown", function (e) {
                e.preventDefault();
                boxAt(e);
                function mv(ev) { boxAt(ev); }
                function up() { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); remember(current()); }
                window.addEventListener("mousemove", mv);
                window.addEventListener("mouseup", up);
            });
            hue.addEventListener("input", function () { hsv[0] = +hue.value; setCurrent(hsvToHex(hsv[0], hsv[1] || 1, hsv[2] || 1), true); paintBox(); });
            hue.addEventListener("change", function () { remember(current()); });
            content.appendChild(satBox);
            content.appendChild(hue);
            var hr = CS.el("div", { class: "hexrow" });
            hexIn = CS.el("input", { class: "text-input", value: current().toUpperCase(), maxlength: 7, "aria-label": "Hex colour" });
            hexIn.addEventListener("change", function () { var h = normHex(hexIn.value); if (h) { remember(h); setCurrent(h); } else { hexIn.value = current().toUpperCase(); } });
            hexIn.addEventListener("keydown", function (e) { if (e.key === "Enter") { hexIn.blur(); } e.stopPropagation(); });
            hr.appendChild(hexIn);
            content.appendChild(hr);
        }
        function remember(c) {
            recent = [c].concat(recent.filter(function (x) { return x !== c; })).slice(0, 8);
            try { localStorage.setItem("cinestudio.colors", JSON.stringify(recent)); } catch (e) { /* private mode */ }
        }
        build();
        document.body.appendChild(pop);
        var r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
        var x = r.left, y = r.bottom + 6;
        if (x + pr.width > window.innerWidth - 6) { x = window.innerWidth - pr.width - 6; }
        if (y + pr.height > window.innerHeight - 6) { y = Math.max(6, r.top - pr.height - 6); }
        pop.style.left = Math.max(6, x) + "px";
        pop.style.top = y + "px";
        setTimeout(function () { document.addEventListener("mousedown", popOutside, true); }, 0);
        pop.addEventListener("keydown", function (e) { if (e.key === "Escape") { closePop(); } });
        return { close: closePop };
    };
    CS.colorPop.close = closePop;
})();

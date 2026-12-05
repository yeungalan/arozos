/*
    Cine Studio - frame renderer

    Turns the project at time t into layers for the compositor: picks the
    visible items bottom track first, works out animations, effects,
    filters and fades, draws text, shapes and generated art into 2D
    canvases, mixes clips that have a transition between them and draws
    captions on top. CS.render.frame is used by the stage, the exporter
    and the effect / filter thumbnails.
*/
(function () {
    var R = CS.render = {};
    var canvases = new Map();
    var measureCtx = document.createElement("canvas").getContext("2d");
    var PI = Math.PI;

    /* ---------- compositors ---------- */
    R.makeCompositor = function (canvas, forceFallback) {
        if (!forceFallback) {
            try { var c = new CS.GLCompositor(canvas); c.isGL = true; return c; } catch (e) {
                console.warn("[Cine Studio] WebGL2 compositor unavailable, using Canvas 2D", e);
            }
        }
        var f = new Comp2D(canvas);
        f.isGL = false;
        return f;
    };

    function Comp2D(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d", { willReadFrequently: false });
        this.w = 0; this.h = 0;
        this.tmpA = document.createElement("canvas");
        this.tmpB = document.createElement("canvas");
    }
    var BLEND2D = { "Normal": "source-over", "Multiply": "multiply", "Screen": "screen", "Overlay": "overlay", "Darken": "darken", "Lighten": "lighten",
        "Color dodge": "color-dodge", "Color burn": "color-burn", "Hard light": "hard-light", "Soft light": "soft-light", "Difference": "difference", "Exclusion": "exclusion", "Add": "lighter" };
    Comp2D.prototype.resize = function (w, h) {
        w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
        if (this.canvas.width !== w) { this.canvas.width = w; }
        if (this.canvas.height !== h) { this.canvas.height = h; }
        this.w = w; this.h = h;
    };
    Comp2D.prototype.begin = function (bg) {
        this.ctx.globalCompositeOperation = "source-over";
        this.ctx.globalAlpha = 1;
        this.ctx.filter = "none";
        this.ctx.fillStyle = bg || "#000";
        this.ctx.fillRect(0, 0, this.w, this.h);
    };
    Comp2D.prototype.drawOn = function (ctx, L) {
        var c = L.color || {};
        ctx.save();
        ctx.globalAlpha = CS.clamp(L.opacity === undefined ? 1 : L.opacity, 0, 1);
        ctx.globalCompositeOperation = BLEND2D[L.blend || "Normal"] || "source-over";
        var f = [];
        if (c.exposure) { f.push("brightness(" + Math.pow(2, c.exposure).toFixed(3) + ")"); }
        if (c.contrast) { f.push("contrast(" + (1 + c.contrast).toFixed(3) + ")"); }
        if (c.saturation) { f.push("saturate(" + Math.max(0, 1 + c.saturation).toFixed(3) + ")"); }
        if (c.bw) { f.push("grayscale(" + c.bw + ")"); }
        if (c.sepia) { f.push("sepia(" + c.sepia + ")"); }
        if (c.hue) { f.push("hue-rotate(" + Math.round(c.hue * 360) + "deg)"); }
        var blur = (L.blur || 0) + ((L.fx && L.fx.code === 13) ? 4 + (L.fx.intensity || 0.5) * 40 : 0);
        if (blur) { f.push("blur(" + (blur * L.w / Math.max(1, L.sw)).toFixed(1) + "px)"); }
        ctx.filter = f.length ? f.join(" ") : "none";
        ctx.translate(L.cx, L.cy);
        ctx.rotate(L.rot || 0);
        ctx.scale(L.flipH ? -1 : 1, L.flipV ? -1 : 1);
        var cr = L.crop || { l: 0, t: 0, r: 0, b: 0 };
        var sx = cr.l * L.sw, sy = cr.t * L.sh, sw = L.sw * (1 - cr.l - cr.r), sh = L.sh * (1 - cr.t - cr.b);
        var dw = L.w, dh = L.h;
        if (L.mask === 1 || L.mask === 2 || L.mask === 4) {
            ctx.beginPath();
            if (L.mask === 1) { ctx.rect(-dw / 2, -dh / 2, dw * L.maskP, dh); }
            else if (L.mask === 2) { ctx.rect(-dw / 2 * L.maskP, -dh / 2, dw * L.maskP, dh); }
            else { ctx.rect(-dw / 2, dh / 2 - dh * L.maskP, dw, dh * L.maskP); }
            ctx.clip();
        }
        if (L.radius > 0) {
            ctx.beginPath();
            CS.gen.roundRect(ctx, -dw / 2, -dh / 2, dw, dh, Math.min(L.radius, 0.5) * Math.min(dw, dh));
            ctx.clip();
        }
        try { ctx.drawImage(L.src, sx, sy, Math.max(1, sw), Math.max(1, sh), -dw / 2, -dh / 2, dw, dh); } catch (e) { /* source not ready */ }
        ctx.restore();
        if (c.overlay && c.overlay[3] > 0) {
            ctx.save();
            ctx.globalAlpha = c.overlay[3] * (L.opacity === undefined ? 1 : L.opacity);
            ctx.globalCompositeOperation = "source-atop";
            ctx.fillStyle = "rgb(" + c.overlay.slice(0, 3).map(function (v) { return Math.round(v * 255); }).join(",") + ")";
            ctx.translate(L.cx, L.cy); ctx.rotate(L.rot || 0);
            if (L.radius > 0) { ctx.beginPath(); CS.gen.roundRect(ctx, -L.w / 2, -L.h / 2, L.w, L.h, Math.min(L.radius, 0.5) * Math.min(L.w, L.h)); ctx.clip(); }
            ctx.fillRect(-L.w / 2, -L.h / 2, L.w, L.h);
            ctx.restore();
        }
    };
    Comp2D.prototype.layer = function (L) { this.drawOn(this.ctx, L); };
    Comp2D.prototype.transition = function (la, lb, type, p) {
        var self = this;
        [this.tmpA, this.tmpB].forEach(function (c) { c.width = self.w; c.height = self.h; });
        var a = this.tmpA.getContext("2d"), b = this.tmpB.getContext("2d");
        la.forEach(function (L) { self.drawOn(a, L); });
        lb.forEach(function (L) { self.drawOn(b, L); });
        this.ctx.save();
        this.ctx.globalAlpha = 1 - p; this.ctx.drawImage(this.tmpA, 0, 0);
        this.ctx.globalAlpha = p; this.ctx.drawImage(this.tmpB, 0, 0);
        this.ctx.restore();
    };
    Comp2D.prototype.present = function () { };
    Comp2D.prototype.readPixels = function () {
        var d = this.ctx.getImageData(0, 0, this.w, this.h).data;
        return new Uint8Array(d.buffer.slice(0));
    };
    Comp2D.prototype.forget = function () { };

    /* ---------- easing ---------- */
    function ease(p) { return 1 - Math.pow(1 - p, 3); }
    function back(p) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); }
    function elastic(p) {
        if (p <= 0) { return 0; }
        if (p >= 1) { return 1; }
        return Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * (2 * PI / 3)) + 1;
    }
    R.ease = ease; R.back = back; R.elastic = elastic;

    function canvasFor(key, w, h) {
        var c = canvases.get(key);
        if (!c) { c = document.createElement("canvas"); c._rsv = 0; canvases.set(key, c); }
        w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; c._key = null; }
        return c;
    }
    R.dropCanvases = function (prefix) {
        canvases.forEach(function (c, k) { if (k.indexOf(prefix) === 0) { canvases.delete(k); } });
    };

    /* ---------- colour parameters ---------- */
    R.colorParams = function (it) {
        var f = CS.filter(it.filter).p, amt = it.filterAmount === undefined ? 1 : it.filterAmount;
        var ad = it.adjust || {};
        return {
            exposure: (f.exposure || 0) * amt + (ad.exposure || 0),
            contrast: (f.contrast || 0) * amt + (ad.contrast || 0) * 0.8,
            saturation: (f.saturation || 0) * amt + (ad.saturation || 0),
            temperature: (f.temperature || 0) * amt + (ad.temperature || 0) * 1.5,
            tint: (f.tint || 0) * amt,
            fade: (f.fade || 0) * amt,
            vignette: (f.vignette || 0) * amt,
            grain: (f.grain || 0) * amt,
            bw: (f.bw || 0) * amt,
            sepia: (f.sepia || 0) * amt,
            hue: (f.hue || 0) * amt,
            duoA: f.duoA || null,
            duoB: f.duoB || null,
            duo: amt,
            overlay: f.overlay ? [f.overlay[0], f.overlay[1], f.overlay[2], f.overlay[3] * amt] : null,
            amount: 1
        };
    };
    var POS = [[0.18, 0.18], [0.5, 0.18], [0.82, 0.18], [0.18, 0.5], [0.5, 0.5], [0.82, 0.5], [0.18, 0.82], [0.5, 0.82], [0.82, 0.82]];
    R.fxParams = function (it) {
        var e = it.effect || {}, def = CS.effect(e.id);
        if (def.id === "blur-fill" || def.id === "pulse" || def.id === "spin" || def.id === "rotate" || def.id === "shake") {
            return { code: 0 };
        }
        return {
            code: def.code, speed: e.speed || 1, intensity: e.intensity === undefined ? 0.5 : e.intensity, reverse: !!e.reverse,
            pos: POS[e.position === undefined ? 4 : e.position] || POS[4], keycolor: e.keycolor, threshold: e.threshold, removeWhite: e.removeWhite
        };
    };

    /* ---------- animation ---------- */
    function applyAnim(s, a, p, isIn, W, H) {
        if (!a || a.type === "none" || p >= 1) { return; }
        p = CS.clamp(p, 0, 1);
        var e = ease(p), side = isIn ? -1 : 1;
        switch (a.type) {
            case "fade": s.opacity *= e; break;
            case "typewriter": s.reveal = Math.min(s.reveal, p); s.mask = 1; s.maskP = Math.min(s.maskP, p); break;
            case "smooth-slide": s.dx += (1 - e) * W * 0.3 * side; s.opacity *= Math.min(1, p * 2.5); break;
            case "bounce-slide": s.dx += (1 - back(p)) * W * 0.35 * side; s.opacity *= Math.min(1, p * 4); break;
            case "smooth-scale": s.scale *= 0.25 + 0.75 * e; s.opacity *= Math.min(1, p * 2.5); break;
            case "bounce-scale": s.scale *= Math.max(0.001, elastic(p)); break;
            case "fly-in": s.dy += (1 - e) * H * 0.7 * (isIn ? 1 : -1); s.rot += (1 - e) * 0.35 * (isIn ? -1 : 1); s.opacity *= Math.min(1, p * 2); break;
            case "blur-focus": s.blur = Math.max(s.blur, (1 - e) * 36); s.opacity *= Math.min(1, p * 1.6); break;
            case "expand": s.mask = 2; s.maskP = Math.min(s.maskP, e); break;
            case "random-tile": s.mask = 3; s.maskP = Math.min(s.maskP, p); break;
            case "fill-colour": s.mask = 4; s.maskP = Math.min(s.maskP, e); s.draw = Math.min(s.draw, e); break;
        }
    }
    R.animState = function (it, lt, W, H) {
        var s = { dx: 0, dy: 0, scale: 1, rot: 0, opacity: 1, blur: 0, mask: 0, maskP: 1, reveal: 1, draw: 1 };
        var ai = it.animIn || {}, ao = it.animOut || {};
        if (ai.type && ai.type !== "none") { applyAnim(s, ai, lt / Math.max(0.05, ai.duration || 0.8), true, W, H); }
        if (ao.type && ao.type !== "none") { applyAnim(s, ao, (it.duration - lt) / Math.max(0.05, ao.duration || 0.8), false, W, H); }
        //Geometric effects
        var e = it.effect || {}, sp = e.speed || 1, t = lt * sp, dir = e.reverse ? -1 : 1;
        switch (e.id) {
            case "pulse": s.scale *= 1 + 0.07 * Math.sin(t * PI * 2 * 0.9); break;
            case "spin": s.rot += t * PI * 2 * 0.5 * dir; s.scale *= 0.85 + 0.15 * Math.cos(t * PI); break;
            case "rotate": s.rot += t * PI / 6 * dir; break;
            case "shake": {
                var k = (e.intensity === undefined ? 0.5 : e.intensity) * H * 0.025;
                s.dx += (Math.sin(t * 41) + Math.sin(t * 67)) * k;
                s.dy += (Math.cos(t * 53) + Math.sin(t * 29)) * k;
                break;
            }
        }
        //Clip fades
        if (it.fadeIn > 0 && lt < it.fadeIn) { s.opacity *= CS.clamp(lt / it.fadeIn, 0, 1); }
        if (it.fadeOut > 0 && lt > it.duration - it.fadeOut) { s.opacity *= CS.clamp((it.duration - lt) / it.fadeOut, 0, 1); }
        return s;
    };

    /* ---------- text ---------- */
    R.textFont = function (tx, fontPx) {
        return (tx.italic ? "italic " : "") + (tx.weight || 400) + " " + fontPx.toFixed(1) + "px " + CS.fontStack(tx.font);
    };
    function wrap(ctx, text, maxW) {
        var out = [];
        String(text).split("\n").forEach(function (para) {
            var words = para.split(/(\s+)/), line = "";
            words.forEach(function (w) {
                if (w === "") { return; }
                var test = line + w;
                if (ctx.measureText(test).width <= maxW || line.trim() === "") {
                    if (ctx.measureText(test).width > maxW && line.trim() === "" && w.trim() !== "") {
                        //A single word wider than the box: break it
                        var part = "";
                        for (var i = 0; i < w.length; i++) {
                            if (ctx.measureText(part + w[i]).width > maxW && part) { out.push(part); part = ""; }
                            part += w[i];
                        }
                        line = part;
                    } else { line = test; }
                } else {
                    out.push(line.replace(/\s+$/, ""));
                    line = w.trim() === "" ? "" : w;
                }
            });
            out.push(line.replace(/\s+$/, ""));
        });
        return out;
    }
    R.textLayout = function (it, W, H) {
        var tx = it.text, tf = it.transform;
        var fontPx = Math.max(4, tx.size * H / 300);
        var font = R.textFont(tx, fontPx);
        measureCtx.font = font;
        if ("letterSpacing" in measureCtx) { measureCtx.letterSpacing = (tx.letterSpacing || 0) * fontPx / 100 + "px"; }
        var content = tx.upper ? String(tx.content).toUpperCase() : String(tx.content);
        var maxW = Math.max(fontPx, tf.w * W);
        var lines = tx.title === "scroll" ? [content.replace(/\n/g, " ")] : wrap(measureCtx, content, maxW);
        var widths = lines.map(function (l) { return measureCtx.measureText(l).width; });
        var lineH = fontPx * (tx.lineHeight || 1.15);
        var k = fontPx / 100;
        var ol = tx.outline ? tx.outline.width * k * 1.2 : 0;
        var pad = ol + fontPx * 0.12;
        if (tx.shadow) { pad += (Math.abs(tx.shadow.x) + Math.abs(tx.shadow.y) + (tx.shadow.blur || 0) * 1.5) * k; }
        if (tx.glow) { pad += tx.glow.blur * k * 1.5; }
        if (tx.bg) { pad += tx.bg.pad * fontPx; }
        if (tx.title === "fireworks") { pad += fontPx * 1.3; }
        if (tx.title === "groovy" || tx.title === "wave" || tx.title === "pop" || tx.title === "slide-letters" || tx.title === "glitch") { pad += fontPx * 0.45; }
        var boxH = lines.length * lineH;
        return { font: font, fontPx: fontPx, lines: lines, widths: widths, lineH: lineH, textW: Math.max.apply(null, widths.concat([1])),
            boxW: maxW, boxH: boxH, pad: pad, cw: maxW + pad * 2, ch: boxH + pad * 2, outline: ol, k: k, content: content };
    };

    function fillStyleFor(ctx, tx, L, y0, y1) {
        if (tx.gradient && tx.gradient.length) {
            var g = ctx.createLinearGradient(0, y0, 0, y1);
            tx.gradient.forEach(function (c, i) { g.addColorStop(i / Math.max(1, tx.gradient.length - 1), c); });
            return g;
        }
        return tx.color || "#ffffff";
    }

    /* Draws text into its canvas. Returns {canvas, w, h, dynamic} */
    R.drawText = function (it, lt, W, H, ns) {
        var tx = it.text;
        var L = R.textLayout(it, W, H);
        var a = R.animState(it, lt, W, H);
        var title = tx.title;
        var tt = lt + (it.textOffset || 0);
        var dynamic = !!title || a.reveal < 1;
        var c = canvasFor(ns + ":" + it.id + ":text", L.cw, L.ch);
        var key = JSON.stringify(tx) + "|" + L.cw + "x" + L.ch + "|" + (dynamic ? tt.toFixed(3) + a.reveal.toFixed(3) : "");
        if (c._key === key) { return { canvas: c, w: L.cw, h: L.ch, dynamic: false, layout: L }; }
        c._key = key;
        c._rsv++;
        var ctx = c.getContext("2d");
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.font = L.font;
        if ("letterSpacing" in ctx) { ctx.letterSpacing = (tx.letterSpacing || 0) * L.fontPx / 100 + "px"; }
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.lineJoin = "round";
        ctx.miterLimit = 2;
        var total = L.lines.reduce(function (n, l) { return n + l.length; }, 0);
        var shown = total;
        if (a.reveal < 1) { shown = Math.floor(total * a.reveal); }
        if (title === "typewriter") { shown = Math.min(shown, Math.floor(tt * 14)); }

        function lineX(i) {
            var w = L.widths[i];
            if (tx.align === "left") { return L.pad; }
            if (tx.align === "right") { return L.pad + L.boxW - w; }
            return L.pad + (L.boxW - w) / 2;
        }
        var y0 = L.pad, y1 = L.pad + L.boxH;
        //Background box
        if (tx.bg) {
            var bgPad = tx.bg.pad * L.fontPx;
            var x0 = Math.min.apply(null, L.lines.map(function (l, i) { return lineX(i); })), wmax = L.textW;
            var bs = 1;
            if (title === "circular") { bs = elastic(CS.clamp(tt / 0.7, 0, 1)); }
            ctx.save();
            var bx = x0 - bgPad, by = y0 - bgPad * 0.6, bw = wmax + bgPad * 2, bh = L.boxH + bgPad * 1.2;
            ctx.translate(bx + bw / 2, by + bh / 2);
            ctx.scale(bs, bs);
            CS.gen.roundRect(ctx, -bw / 2, -bh / 2, bw, bh, tx.bg.radius >= 1 ? bh / 2 : tx.bg.radius * L.fontPx * 2);
            ctx.fillStyle = it.text.bgColor || tx.bg.color;
            ctx.fill();
            ctx.restore();
        }
        var fill = fillStyleFor(ctx, tx, L, y0, y1);
        var glitchJ = title === "glitch" ? CS.rand(Math.floor(tt * 10) + 3) : null;

        //Letter by letter drawing (titles); plain lines otherwise
        var perLetter = title && ["groovy", "fade-letters", "slide-letters", "wave", "glitch", "fireworks"].indexOf(title) >= 0;
        var drawn = 0;
        var globalScale = 1, globalAlpha = 1;
        if (title === "pop") { globalScale = Math.max(0.001, elastic(CS.clamp(tt / 0.8, 0, 1))); }
        if (title === "circular" || title === "fireworks") { globalAlpha = ease(CS.clamp((tt - 0.15) / 0.6, 0, 1)); }
        ctx.save();
        if (globalScale !== 1) { ctx.translate(c.width / 2, c.height / 2); ctx.scale(globalScale, globalScale); ctx.translate(-c.width / 2, -c.height / 2); }
        ctx.globalAlpha = globalAlpha;

        function paint(str, x, y, extra) {
            extra = extra || {};
            ctx.save();
            if (extra.alpha !== undefined) { ctx.globalAlpha *= extra.alpha; }
            if (tx.glow) {
                ctx.shadowColor = tx.glow.color; ctx.shadowBlur = tx.glow.blur * L.k * 1.4;
                ctx.fillStyle = tx.glow.color;
                ctx.fillText(str, x, y);
                ctx.shadowBlur = tx.glow.blur * L.k * 0.6;
                ctx.fillText(str, x, y);
                ctx.shadowBlur = 0;
            }
            if (tx.shadow) {
                ctx.shadowColor = extra.shadowColor || tx.shadow.color;
                ctx.shadowBlur = (tx.shadow.blur || 0) * L.k;
                ctx.shadowOffsetX = tx.shadow.x * L.k;
                ctx.shadowOffsetY = tx.shadow.y * L.k;
            }
            if (tx.outline && tx.outline.width > 0) {
                ctx.strokeStyle = tx.outline.color;
                ctx.lineWidth = L.outline * 2;
                ctx.strokeText(str, x, y);
                ctx.shadowColor = "transparent";
            }
            ctx.fillStyle = extra.fill || fill;
            ctx.fillText(str, x, y);
            if (tx.stripes) {
                ctx.save();
                ctx.globalCompositeOperation = "source-atop";
                ctx.fillStyle = "rgba(40,0,60,0.35)";
                for (var sy = y - L.fontPx / 2; sy < y + L.fontPx / 2; sy += L.fontPx / 7) { ctx.fillRect(x - 4, sy, ctx.measureText(str).width + 8, L.fontPx / 22); }
                ctx.restore();
            }
            ctx.restore();
        }

        L.lines.forEach(function (line, i) {
            var y = L.pad + i * L.lineH + L.lineH / 2;
            var x = lineX(i);
            if (title === "scroll") {
                var gap = L.fontPx * 0.6, unit = L.widths[i] + gap;
                var off = -((tt * L.fontPx * 2.2) % unit);
                ctx.save();
                ctx.beginPath(); ctx.rect(L.pad, 0, L.boxW, c.height); ctx.clip();
                for (var sx = L.pad + off; sx < L.pad + L.boxW; sx += unit) { paint(line, sx, y); }
                ctx.restore();
                return;
            }
            if (drawn >= shown) { return; }
            var vis = line.slice(0, Math.max(0, shown - drawn));
            drawn += line.length;
            if (!perLetter) {
                paint(vis, x, y);
                if (title === "typewriter" && drawn >= shown && Math.floor(tt * 2) % 2 === 0) {
                    ctx.fillStyle = tx.color || "#fff";
                    ctx.fillRect(x + ctx.measureText(vis).width + L.fontPx * 0.05, y - L.fontPx * 0.45, Math.max(2, L.fontPx * 0.06), L.fontPx * 0.9);
                }
                return;
            }
            for (var j = 0; j < vis.length; j++) {
                var ch = vis[j];
                if (ch === " ") { continue; }
                var cx = x + ctx.measureText(vis.slice(0, j)).width;
                var gi = drawn - line.length + j, extra = {}, dy = 0, dx = 0;
                if (title === "groovy") {
                    var pp = CS.clamp((tt - gi * 0.06) / 0.55, 0, 1);
                    dy = -Math.sin(pp * PI) * L.fontPx * 0.45 * (1 - pp * 0.3);
                    extra.alpha = Math.min(1, pp * 3);
                    var hues = ["#ff2d95", "#ffd21f", "#2de2ff", "#7a1fff"];
                    extra.shadowColor = hues[(gi + Math.floor(tt * 4)) % hues.length];
                } else if (title === "fade-letters") {
                    extra.alpha = CS.clamp((tt - gi * 0.07) / 0.45, 0, 1);
                } else if (title === "slide-letters") {
                    var q = CS.clamp((tt - gi * 0.05) / 0.45, 0, 1);
                    dy = (1 - ease(q)) * L.fontPx * 0.8;
                    extra.alpha = q;
                } else if (title === "wave") {
                    dy = Math.sin(tt * 5 - gi * 0.6) * L.fontPx * 0.16;
                } else if (title === "glitch") {
                    if (glitchJ() > 0.6) { dx = (glitchJ() - 0.5) * L.fontPx * 0.25; }
                } else if (title === "fireworks") {
                    extra.alpha = CS.clamp((tt - 0.3 - gi * 0.03) / 0.4, 0, 1);
                }
                if (title === "glitch") {
                    ctx.save();
                    ctx.globalCompositeOperation = "lighter";
                    paint(ch, cx + dx - L.fontPx * 0.04, y + dy, { fill: "#ff0040", alpha: 0.8 });
                    paint(ch, cx + dx + L.fontPx * 0.04, y + dy, { fill: "#00e5ff", alpha: 0.8 });
                    ctx.restore();
                }
                paint(ch, cx + dx, y + dy, extra);
            }
        });
        ctx.restore();

        if (title === "fireworks") {
            var cols = ["#ffd21f", "#ff3b6b", "#2de2ff", "#9bff5a", "#ffffff"];
            for (var b = 0; b < 4; b++) {
                var period = 2.2, local = (tt - b * 0.45) % period;
                if (tt - b * 0.45 < 0 || local > 1.4) { continue; }
                var br = CS.rand(b * 97 + Math.floor((tt - b * 0.45) / period) * 13 + 5);
                var bx = c.width * (0.1 + br() * 0.8), by = c.height * (0.15 + br() * 0.7);
                var prog = local / 1.4, rad = L.fontPx * 1.1 * ease(prog);
                ctx.globalAlpha = 1 - prog;
                for (var n = 0; n < 18; n++) {
                    var ang = n / 18 * PI * 2;
                    ctx.fillStyle = cols[(n + b) % cols.length];
                    ctx.beginPath();
                    ctx.arc(bx + Math.cos(ang) * rad, by + Math.sin(ang) * rad + prog * prog * L.fontPx * 0.3, Math.max(1, L.fontPx * 0.045), 0, PI * 2);
                    ctx.fill();
                }
            }
            ctx.globalAlpha = 1;
        }
        return { canvas: c, w: L.cw, h: L.ch, dynamic: true, layout: L };
    };

    /* ---------- shapes ---------- */
    var pathCache = {};
    function path2d(d) { return pathCache[d] || (pathCache[d] = new Path2D(d)); }
    R.drawShape = function (it, lt, W, H, ns) {
        var sh = it.shape, def = CS.shape(sh.shapeId), tf = it.transform;
        var w = Math.max(2, tf.w * W), h = Math.max(2, tf.h * H);
        var scale = Math.min(1, 2048 / Math.max(w, h));
        var cw = w * scale, ch = h * scale;
        var a = R.animState(it, lt, W, H);
        var drawP = sh.draw ? a.draw : 1;
        var c = canvasFor(ns + ":" + it.id + ":shape", cw, ch);
        var key = JSON.stringify(sh) + "|" + Math.round(cw) + "x" + Math.round(ch) + "|" + drawP.toFixed(3);
        if (c._key === key) { return { canvas: c, dynamic: false }; }
        c._key = key;
        c._rsv++;
        var ctx = c.getContext("2d");
        ctx.clearRect(0, 0, c.width, c.height);
        var lw = (sh.outlineWidth || 4) * H / 1080 * 2.2 * scale;
        var mode = sh.mode || "fill";
        var fillStyle = sh.fill;
        if (sh.gradient) {
            //The colour picker stores a list of stops (left to right); {from, to, angle} is also accepted
            var list = Array.isArray(sh.gradient), stops = list ? sh.gradient : [sh.gradient.from, sh.gradient.to];
            var ang = (list ? 0 : (sh.gradient.angle === undefined ? 90 : sh.gradient.angle)) * PI / 180;
            var gx = Math.cos(ang) * cw / 2, gy = Math.sin(ang) * ch / 2;
            var g = ctx.createLinearGradient(cw / 2 - gx, ch / 2 - gy, cw / 2 + gx, ch / 2 + gy);
            stops.forEach(function (c, i) { g.addColorStop(stops.length > 1 ? i / (stops.length - 1) : 0, c || "#000000"); });
            fillStyle = g;
        }
        ctx.globalAlpha = sh.alpha === undefined ? 1 : sh.alpha;
        if (def.path.indexOf("pattern:") === 0) {
            var kind = def.path.slice(8), step = Math.max(6, Math.min(cw, ch) / 8);
            ctx.fillStyle = fillStyle;
            ctx.strokeStyle = sh.fill;
            ctx.lineWidth = Math.max(1, step / 6);
            for (var y = 0; y < ch + step; y += step) {
                for (var x = 0; x < cw + step; x += step) {
                    if (kind === "dots") { ctx.beginPath(); ctx.arc(x + step / 2, y + step / 2, step / 5, 0, PI * 2); ctx.fill(); }
                    else if (kind === "checker") { if ((Math.round(x / step) + Math.round(y / step)) % 2 === 0) { ctx.fillRect(x, y, step, step); } }
                }
            }
            if (kind === "stripes") { for (var s = -ch; s < cw; s += step) { ctx.beginPath(); ctx.moveTo(s, ch); ctx.lineTo(s + ch, 0); ctx.stroke(); } }
            if (kind === "grid") { for (var gx2 = 0; gx2 <= cw; gx2 += step) { ctx.fillRect(gx2, 0, ctx.lineWidth, ch); } for (var gy2 = 0; gy2 <= ch; gy2 += step) { ctx.fillRect(0, gy2, cw, ctx.lineWidth); } }
            return { canvas: c, dynamic: false };
        }
        var m = (mode === "fill" ? 1 : lw / 2 + 1);
        var p = new Path2D();
        p.addPath(path2d(def.path), new DOMMatrix().translate(m, m).scale((cw - 2 * m) / 100, (ch - 2 * m) / 100));
        var rule = def.evenodd ? "evenodd" : "nonzero";
        var strokeOnly = def.mode === "stroke";
        if ((mode === "fill" || mode === "both") && !strokeOnly) { ctx.fillStyle = fillStyle; ctx.fill(p, rule); }
        if (mode === "outline" || mode === "both" || strokeOnly) {
            ctx.strokeStyle = strokeOnly && mode === "fill" ? sh.fill : sh.outline;
            ctx.lineWidth = lw;
            ctx.lineJoin = "round";
            ctx.lineCap = "round";
            if (drawP < 1) {
                var len = (cw + ch) * 4;
                ctx.setLineDash([len * drawP, len]);
            }
            ctx.stroke(p);
        }
        return { canvas: c, dynamic: false };
    };

    /* ---------- captions ---------- */
    R.captionAt = function (t) {
        var cap = CS.P.project && CS.P.project.captions;
        if (!cap || !cap.enabled) { return null; }
        for (var i = 0; i < cap.segments.length; i++) {
            var s = cap.segments[i];
            if (t >= s.start && t < s.end && String(s.text || "").trim()) { return s; }
        }
        return null;
    };
    function captionLayer(seg, W, H, ns) {
        var st = CS.P.project.captions.style;
        var fontPx = (st.size || 34) * H / 1080 * 1.5;
        var font = "600 " + fontPx + "px " + CS.fontStack(st.font || "Inter");
        measureCtx.font = font;
        var lines = wrap(measureCtx, seg.text, W * 0.8);
        var widths = lines.map(function (l) { return measureCtx.measureText(l).width; });
        var lh = fontPx * 1.3, pad = fontPx * 0.35;
        var cw = Math.max.apply(null, widths.concat([10])) + pad * 2, ch = lines.length * lh + pad * 2;
        var c = canvasFor(ns + ":caption", cw, ch);
        var key = seg.text + "|" + cw + "|" + ch + JSON.stringify(st);
        if (c._key !== key) {
            c._key = key; c._rsv++;
            var ctx = c.getContext("2d");
            ctx.clearRect(0, 0, cw, ch);
            ctx.fillStyle = st.bg || "rgba(0,0,0,0.6)";
            CS.gen.roundRect(ctx, 0, 0, cw, ch, fontPx * 0.25);
            ctx.fill();
            ctx.font = font;
            ctx.textBaseline = "middle";
            ctx.textAlign = "center";
            ctx.fillStyle = st.color || "#fff";
            lines.forEach(function (l, i) { ctx.fillText(l, cw / 2, pad + i * lh + lh / 2); });
        }
        var y = st.position === "top" ? H * 0.08 + ch / 2 : (st.position === "middle" ? H / 2 : H * 0.92 - ch / 2);
        return { src: c, sw: cw, sh: ch, cx: W / 2, cy: y, w: cw, h: ch, opacity: 1 };
    }

    /* ---------- layers of one item ---------- */
    function itemSeed(it) { return (CS.hashString(it.id) % 1000) / 100; }

    R.itemLayers = function (it, t, o) {
        var W = o.W, H = o.H, tf = it.transform;
        var lt = CS.clamp(t - it.start, 0, Math.max(0, it.duration - 1e-4));
        var src = null, sw = 1, sh = 1, dynamic = false, w = tf.w * W, h = tf.h * H, crop = tf.crop;
        var m = it.mediaId ? CS.P.media(it.mediaId) : null;
        if (it.type === "video") {
            var vs = o.source ? o.source(it, it.in + lt * (it.speed || 1)) : null;
            if (!vs || !vs.el) {
                //Fall back to the poster frame
                var th = m && CS.assets.runtime(m.id).thumb;
                if (!th) { return []; }
                src = th; sw = th.width; sh = th.height;
            } else {
                src = vs.el; sw = vs.el.videoWidth || (m && m.width) || 16; sh = vs.el.videoHeight || (m && m.height) || 9;
                dynamic = vs.ready !== false;
                if (!dynamic && !o.glHasTexture) { /* reuse the last uploaded frame */ }
            }
        } else if (it.type === "image") {
            if (!m) { return []; }
            var img = CS.assets.image(m);
            if (!img.complete || !img.naturalWidth) { return []; }
            src = img; sw = img.naturalWidth; sh = img.naturalHeight;
        } else if (it.type === "text") {
            var r = R.drawText(it, lt, W, H, o.ns);
            src = r.canvas; sw = r.canvas.width; sh = r.canvas.height; w = r.w; h = r.h;
            crop = null;
        } else if (it.type === "shape") {
            var rs = R.drawShape(it, lt, W, H, o.ns);
            src = rs.canvas; sw = rs.canvas.width; sh = rs.canvas.height;
        } else if (it.type === "generated") {
            var li = CS.libraryItem(it.gen);
            if (!li) { return []; }
            var cap = o.genMax || 960;
            var gw = w, gh = h;
            var sc = Math.min(1, cap / Math.max(gw, gh));
            var gc = canvasFor(o.ns + ":" + it.id + ":gen", gw * sc, gh * sc);
            var gctx = gc.getContext("2d");
            gctx.clearRect(0, 0, gc.width, gc.height);
            CS.gen.draw(it.gen, gctx, gc.width, gc.height, lt);
            gc._rsv++;
            src = gc; sw = gc.width; sh = gc.height;
        } else {
            return [];
        }
        var a = R.animState(it, lt, W, H);
        var isText = it.type === "text";
        var L = {
            src: src, dynamic: dynamic, sw: sw, sh: sh,
            cx: tf.x * W + a.dx, cy: tf.y * H + a.dy,
            w: w * a.scale, h: h * a.scale,
            rot: (tf.rot || 0) * PI / 180 + a.rot,
            flipH: !!tf.flipH, flipV: !!tf.flipV,
            crop: crop,
            radius: it.type === "video" || it.type === "image" ? tf.radius || 0 : 0,
            opacity: (it.opacity === undefined ? 1 : it.opacity) * a.opacity,
            blend: it.blend || "Normal",
            time: lt, dur: it.duration, seed: itemSeed(it),
            color: R.colorParams(it),
            fx: R.fxParams(it),
            blur: a.blur * H / 1080,
            mask: isText && a.reveal < 1 && a.mask === 1 ? 0 : (it.type === "shape" && it.shape && it.shape.draw ? 0 : a.mask),
            maskP: a.maskP
        };
        var out = [L];
        if (it.effect && it.effect.id === "blur-fill" && (it.type === "video" || it.type === "image")) {
            var cover = Math.max(W / sw, H / sh);
            var B = Object.assign({}, L, { cx: W / 2, cy: H / 2, w: sw * cover * 1.05, h: sh * cover * 1.05, rot: 0, crop: null, radius: 0, fx: { code: 13, intensity: 0.8 }, blend: "Normal" });
            out.unshift(B);
        }
        return out;
    };

    /* Items visible at t on one track, honouring transitions */
    function trackLayers(comp, track, t, o) {
        var pr = CS.P.project;
        var items = CS.P.itemsOn(track.id);
        var handled = {};
        pr.transitions.forEach(function (x) {
            var a = CS.P.item(x.fromId), b = CS.P.item(x.toId);
            if (!a || !b || a.trackId !== track.id) { return; }
            var cut = b.start, d = x.duration;
            if (t >= cut - d / 2 && t < cut + d / 2) {
                if ((o.hide && (o.hide[a.id] || o.hide[b.id]))) { return; }
                var p = (t - (cut - d / 2)) / d;
                var la = R.itemLayers(a, Math.min(t, CS.P.end(a) - 1e-3), o);
                var lb = R.itemLayers(b, Math.max(t, b.start), o);
                comp.transition(la, lb, CS.transition(x.type).code, p, itemSeed(b), "Normal");
                handled[a.id] = true;
                handled[b.id] = true;
            }
        });
        items.forEach(function (it) {
            if (handled[it.id] || (o.hide && o.hide[it.id])) { return; }
            if (t >= it.start && t < it.start + it.duration) {
                R.itemLayers(it, t, o).forEach(function (L) { comp.layer(L); });
            }
        });
    }

    /* Render the whole project at time t. o: {W, H, ns, source, hide, genMax, captions} */
    R.frame = function (comp, t, o) {
        var pr = CS.P.project;
        if (!pr) { return; }
        comp.resize(o.W, o.H);
        comp.begin(pr.background);
        var tracks = CS.P.visualTracks();
        for (var i = tracks.length - 1; i >= 0; i--) {
            if (tracks[i].hidden) { continue; }
            trackLayers(comp, tracks[i], t, o);
        }
        if (o.captions !== false) {
            var seg = R.captionAt(t);
            if (seg) { comp.layer(captionLayer(seg, o.W, o.H, o.ns)); }
        }
        comp.present();
    };

    /* Where an item sits on the stage, in output pixels (selection box) */
    R.itemRect = function (it, W, H) {
        var tf = it.transform;
        if (it.type === "text") {
            var L = R.textLayout(it, W, H);
            return { cx: tf.x * W, cy: tf.y * H, w: L.boxW, h: L.boxH, rot: tf.rot || 0, layout: L };
        }
        return { cx: tf.x * W, cy: tf.y * H, w: tf.w * W, h: tf.h * H, rot: tf.rot || 0 };
    };

    /* ---------- thumbnails of an item with different settings ---------- */
    var thumbCanvas = null, thumbComp = null;
    R.thumb = function (it, override, size, out, t) {
        if (!thumbComp) {
            thumbCanvas = document.createElement("canvas");
            thumbComp = R.makeCompositor(thumbCanvas);
        }
        var tmp = CS.clone(it);
        Object.keys(override || {}).forEach(function (k) { tmp[k] = override[k]; });
        tmp.id = it.id + ":thumb";
        tmp.animIn = { type: "none", duration: 0.5 };
        tmp.animOut = { type: "none", duration: 0.5 };
        tmp.fadeIn = 0; tmp.fadeOut = 0;
        tmp.opacity = 1;
        var W = size, H = size;
        var m = it.mediaId ? CS.P.media(it.mediaId) : null;
        if (it.type === "video" || it.type === "image") {
            var mw = (m && m.width) || 16, mh = (m && m.height) || 9, cover = Math.max(W / mw, H / mh);
            tmp.transform = Object.assign({}, tmp.transform, { x: 0.5, y: 0.5, w: mw * cover / W, h: mh * cover / H, rot: 0 });
        } else if (it.type === "text") {
            tmp.transform = Object.assign({}, tmp.transform, { x: 0.5, y: 0.5, w: 0.92, rot: 0 });
            tmp.text = Object.assign({}, tmp.text, { size: Math.min(tmp.text.size, 40) });
        } else {
            var k = Math.min(0.8 / Math.max(0.01, tmp.transform.w), 0.8 / Math.max(0.01, tmp.transform.h));
            tmp.transform = Object.assign({}, tmp.transform, { x: 0.5, y: 0.5, w: tmp.transform.w * k, h: tmp.transform.h * k, rot: 0 });
        }
        thumbComp.resize(W, H);
        thumbComp.begin("#000000");
        var src = function () {
            //A still frame: the poster canvas of the media
            var th = m && CS.assets.runtime(m.id).thumb;
            return th ? { el: null } : null;
        };
        var layers = R.itemLayers(tmp, (t === undefined ? 0.6 : t), { W: W, H: H, ns: "thumb", source: src, genMax: 256 });
        layers.forEach(function (L) { thumbComp.layer(L); });
        thumbComp.present();
        var g = out.getContext("2d");
        out.width = size; out.height = size;
        g.drawImage(thumbCanvas, 0, 0);
        R.dropCanvases("thumb:" + tmp.id);
    };

    /* Transition preview frame (mountain scenery) */
    var transCanvas = null, transComp = null, sceneA = null, sceneB = null;
    R.transitionThumb = function (code, p, out, w, h) {
        if (!transComp) {
            transCanvas = document.createElement("canvas");
            transComp = R.makeCompositor(transCanvas);
            sceneA = CS.gen.scenery(256, 160, 0); sceneA._rsv = 1;
            sceneB = CS.gen.scenery(256, 160, 1); sceneB._rsv = 1;
        }
        transComp.resize(w, h);
        transComp.begin("#000000");
        function L(src) { return { src: src, sw: src.width, sh: src.height, cx: w / 2, cy: h / 2, w: w, h: h, opacity: 1, color: {}, fx: {} }; }
        transComp.transition([L(sceneA)], [L(sceneB)], code, p, 1.7, "Normal");
        transComp.present();
        out.width = w; out.height = h;
        out.getContext("2d").drawImage(transCanvas, 0, 0);
    };
})();

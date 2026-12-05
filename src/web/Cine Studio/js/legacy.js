/*
    Cine Studio - projects of the first Cine Studio

    The first Cine Studio saved .cine files as {app: "CineStudio",
    version: 1, settings, media, tracks, clips}: clip geometry in pixels
    of the project size, a transition on the incoming clip, titles and
    colour clips as their own kinds and a list of effects per clip.
    CS.legacy.convert turns one into the current project model when it is
    opened. What has no counterpart here is listed in project.converted.lost.
*/
(function () {
    var L = CS.legacy = {};

    L.isOld = function (d) { return !!d && d.app === "CineStudio" && Array.isArray(d.clips); };

    var BLEND = {
        multiply: "Multiply", screen: "Screen", overlay: "Overlay", darken: "Darken", lighten: "Lighten",
        "color-dodge": "Color dodge", "color-burn": "Color burn", "hard-light": "Hard light", "soft-light": "Soft light",
        difference: "Difference", exclusion: "Exclusion", lighter: "Add"
    };
    var TRANSITION = { dissolve: "cross-fade", fade: "fade-black", wipe: "hard-right" };
    var EFFECT_NAMES = { invert: "Invert", hue: "Hue shift", vignette: "Vignette", grain: "Film grain", fadeto: "Fade to" };

    function num(v, d) { v = parseFloat(v); return isNaN(v) ? d : v; }
    function nearestAspect(w, h) {
        var r = w / h, best = CS.ASPECTS[0];
        CS.ASPECTS.forEach(function (a) { if (Math.abs(a.w / a.h - r) < Math.abs(best.w / best.h - r)) { best = a; } });
        return best;
    }
    //Track ids sort as V1, V2, ..., V10
    function byNumber(a, b) { return String(a.id).localeCompare(String(b.id), undefined, { numeric: true }); }

    /* Convert an old project. Media is probed first: placing a clip needs its size. */
    L.convert = function (d) {
        var st = d.settings || {};
        var W = num(st.width, 1920), H = num(st.height, 1080);
        var a = nearestAspect(W, H);
        var proj = CS.P.blank(d.name || "My video", a.id);
        proj.fps = num(st.fps, 30);
        var lost = {};
        proj.media = (d.media || []).filter(function (m) { return m && m.vpath; }).map(function (m) {
            return { id: m.id || CS.uid("m"), name: m.name || CS.baseName(m.vpath), vpath: m.vpath, kind: m.type === "audio" ? "audio" : (m.type === "image" ? "image" : "video") };
        });
        return Promise.all(proj.media.map(function (m) { return CS.assets.probe(m); })).then(function () {
            var tracks = Array.isArray(d.tracks) && d.tracks.length ? d.tracks : [{ id: "V1", kind: "video" }, { id: "A1", kind: "audio" }];
            var trackMap = {};
            //Visual tracks are listed top first here; V1 was the bottom one
            var vids = tracks.filter(function (t) { return t.kind === "video"; }).sort(byNumber).reverse();
            var auds = tracks.filter(function (t) { return t.kind === "audio"; }).sort(byNumber);
            vids.concat(auds).forEach(function (t) {
                var nt = { id: CS.uid("tr"), kind: t.kind === "video" ? "visual" : "audio" };
                if (t.visible === false) { nt.hidden = true; }
                if (t.muted) { nt.muted = true; }
                trackMap[t.id] = nt;
                proj.tracks.push(nt);
            });
            var byId = {};
            d.clips.forEach(function (c) {
                var it = convertClip(c, proj, W, H, lost);
                if (!it) { return; }
                var t = trackMap[c.trackId];
                it.trackId = t ? t.id : null;
                byId[it.id] = { it: it, clip: c };
                proj.items.push(it);
            });
            //A transition sat on the incoming clip; here it joins two touching clips
            d.clips.forEach(function (c) {
                var tr = c.props && c.props.transition;
                var cur = byId[c.id];
                if (!tr || !tr.type || tr.type === "none" || !cur) { return; }
                var dur = Math.max(0.1, num(tr.duration, 1));
                var prev = proj.items.filter(function (x) {
                    return x !== cur.it && x.trackId === cur.it.trackId && Math.abs(x.start + x.duration - cur.it.start) < 0.02;
                })[0];
                var vis = function (x) { return x.type === "video" || x.type === "image" || x.type === "generated"; };
                if (prev && vis(prev) && vis(cur.it)) {
                    proj.transitions.push({ id: CS.uid("tx"), fromId: prev.id, toId: cur.it.id, type: TRANSITION[tr.type] || "cross-fade",
                        duration: Math.min(dur, prev.duration / 2 + cur.it.duration / 2) });
                } else {
                    //Nothing before it: the old transition came in from black
                    cur.it.fadeIn = Math.max(cur.it.fadeIn || 0, Math.min(dur, cur.it.duration));
                }
            });
            if (Array.isArray(d.markers) && d.markers.length) { lost["Timeline markers"] = true; }
            proj.converted = { from: "Cine Studio 1", lost: Object.keys(lost) };
            return proj;
        });
    };

    function convertClip(c, proj, W, H, lost) {
        var p = c.props || {};
        var speed = num(p.speed, 1) > 0 ? num(p.speed, 1) : 1;
        var scale = num(p.scale, 100) / 100;
        var dur = Math.max(0.04, (num(c.out, 0) - num(c.in, 0)) / speed);
        var it;
        if (c.kind === "title") {
            it = titleItem(p.text || {}, p, W, H, scale);
        } else if (c.kind === "color") {
            it = colorItem(p.color || {}, p, W, H, scale);
        } else {
            var m = proj.media.filter(function (x) { return x.id === c.mediaId; })[0];
            if (!m) { return null; }
            it = CS.P.defaults(m.kind);
            it.mediaId = m.id;
            it.name = m.name;
            it.in = num(c.in, 0);
            it.speed = speed;
            it.volume = CS.clamp(num(p.volume, 100) / 100, 0, 2);
            if (m.kind !== "audio") { it.transform = mediaTransform(m, p, W, H, scale); }
        }
        it.id = c.id || CS.uid("it");
        it.start = Math.max(0, num(c.start, 0));
        it.duration = dur;
        it.opacity = CS.clamp(num(p.opacity, 100) / 100, 0, 1);
        it.blend = BLEND[p.blend] || "Normal";
        it.adjust = {
            exposure: CS.clamp(num(p.exposure, 0), -1, 1),
            contrast: CS.clamp(num(p.contrast, 0) / 100, -1, 1),
            saturation: CS.clamp(num(p.saturation, 1) - 1, -1, 1),
            //The warm and cool looks tinted the picture
            temperature: p.preset === "warm" ? 0.25 : (p.preset === "cool" ? -0.25 : 0)
        };
        (Array.isArray(p.effects) ? p.effects : []).forEach(function (e) { applyEffect(it, e, lost); });
        return it;
    }

    /* Old geometry: the cropped source fitted (or filled, or stretched) into the frame,
       scaled by props.scale and moved by props.x / props.y pixels from the centre */
    function mediaTransform(m, p, W, H, scale) {
        var sw = m.width || W, sh = m.height || H;
        var cl = CS.clamp(num(p.cropLeft, 0), 0, sw - 2), cr = CS.clamp(num(p.cropRight, 0), 0, sw - 2 - cl);
        var ct = CS.clamp(num(p.cropTop, 0), 0, sh - 2), cb = CS.clamp(num(p.cropBottom, 0), 0, sh - 2 - ct);
        var rw = sw - cl - cr, rh = sh - ct - cb;
        var dw = W, dh = H;
        if (p.crop !== "stretch") {
            var s = p.crop === "fill" ? Math.max(W / rw, H / rh) : Math.min(W / rw, H / rh);
            dw = rw * s; dh = rh * s;
        }
        var plain = scale === 1 && !num(p.x, 0) && !num(p.y, 0) && !num(p.rotation, 0) && !(cl || cr || ct || cb) && p.crop !== "stretch";
        return {
            x: 0.5 + num(p.x, 0) / W, y: 0.5 + num(p.y, 0) / H,
            w: dw * scale / W, h: dh * scale / H,
            rot: num(p.rotation, 0), flipH: !!p.flipH, flipV: !!p.flipV,
            crop: { l: cl / sw, t: ct / sh, r: cr / sw, b: cb / sh },
            fit: p.crop === "fill" ? "fill" : "fit",
            //Untouched clips keep refitting when the aspect ratio changes
            auto: plain
        };
    }

    /* Old titles: a full frame text card; size in pixels of a 1920 wide frame, vpos the line's height */
    function titleItem(tx, p, W, H, scale) {
        var it = CS.P.defaults("text");
        var fontPx = num(tx.size, 80) * W / 1920 * scale;
        var lines = String(tx.content || "").split("\n").length;
        var style = tx.style || "plain";
        it.text = {
            content: String(tx.content || ""), style: "plain", font: "Inter", weight: tx.bold ? 700 : 400, size: Math.max(2, fontPx / H * 300),
            align: tx.align === "left" || tx.align === "right" ? tx.align : "center", bold: !!tx.bold, italic: false, color: tx.color || "#ffffff",
            outline: null,
            shadow: style === "plain" ? { color: "rgba(0,0,0,0.65)", blur: 12, x: 0, y: 3 } : null,
            bg: style === "box" ? { color: "rgba(0,0,0,0.55)", pad: 0.25, radius: 0.2 } : (style === "bar" ? { color: "rgba(20,20,26,0.72)", pad: 0.25, radius: 0.16 } : null),
            gradient: null, glow: null, stripes: false, upper: false, title: null, letterSpacing: 0, lineHeight: 1.25
        };
        it.name = String(tx.content || "Title").split("\n")[0];
        //The text spanned 8% to 92% of the width, scaled about the centre of the frame
        it.transform = Object.assign(it.transform, {
            x: 0.5 + num(p.x, 0) / W,
            y: 0.5 + (num(tx.vpos, 0.5) - 0.5) * scale + num(p.y, 0) / H,
            w: 0.84 * scale, h: Math.min(1, lines * fontPx * 1.25 / H),
            rot: num(p.rotation, 0), auto: false
        });
        return it;
    }

    /* Old colour clips: a solid colour, or a top to bottom gradient, over the whole frame */
    function colorItem(col, p, W, H, scale) {
        var it = CS.P.defaults("shape");
        var c0 = col.c0 || "#000000";
        it.name = "Colour";
        it.shape = { shapeId: "basic-square", mode: "fill", fill: c0, outline: "#ffffff", outlineWidth: 4,
            gradient: col.c1 ? { from: c0, to: col.c1, angle: 90 } : null };
        //The square has a thin margin: draw it slightly larger so the frame is covered
        it.transform = Object.assign(it.transform, { x: 0.5 + num(p.x, 0) / W, y: 0.5 + num(p.y, 0) / H, w: 1.05 * scale, h: 1.05 * scale, rot: num(p.rotation, 0), auto: false });
        return it;
    }

    function applyEffect(it, e, lost) {
        if (!e || !e.type) { return; }
        var amt = num(e.amount, NaN);
        switch (e.type) {
            case "bw": it.filter = "bw1"; it.filterAmount = isNaN(amt) ? 1 : CS.clamp(amt / 100, 0, 1); break;
            case "sepia": if (it.filter === "none") { it.filter = "old-western"; it.filterAmount = isNaN(amt) ? 1 : CS.clamp(amt / 100, 0, 1); } break;
            case "blur": if (it.effect.id === "none") { it.effect.id = "blur"; it.effect.intensity = CS.clamp((isNaN(amt) ? 6 : amt) / 20, 0, 1); } break;
            case "pixelate": if (it.effect.id === "none") { it.effect.id = "pixelate"; it.effect.intensity = CS.clamp(((isNaN(amt) ? 12 : amt) - 2) / 62, 0, 1); } break;
            case "mirror": if (it.transform) { it.transform.flipH = !it.transform.flipH; } break;
            case "fadein": it.fadeIn = isNaN(amt) ? 1 : amt; break;
            case "fadeout": it.fadeOut = isNaN(amt) ? 1 : amt; break;
            default: lost[EFFECT_NAMES[e.type] || e.type] = true;
        }
    }
})();

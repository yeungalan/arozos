/*
    Reel Studio - stage (preview)

    Sizes the preview to the project's aspect ratio, draws frames through
    the compositor, and lets the user select, move, resize, rotate, crop
    and type into items directly on the picture. Snapping guides appear
    at the centre and the edges of the frame.
*/
(function () {
    var S = RS.stage = {};
    var wrap, stageEl, canvas, overlay, comp, empty;
    var cssW = 0, cssH = 0, scale = 1;
    var editing = null;     //{item, textarea, snap}
    var cropping = null;    //item id in crop mode
    //Corner radius as a share of the shorter side: 0.5 makes a square a circle
    var CORNERS = [[0, "Square", "corner-square"], [0.12, "Rounded", "corner-round"], [0.5, "Round", "corner-circle"]];
    var drag = null;

    S.init = function () {
        wrap = RS.$("#stageWrap");
        stageEl = RS.$("#stage");
        canvas = RS.$("#stageCanvas");
        overlay = RS.$("#stageOverlay");
        empty = RS.$("#stageEmpty");
        comp = RS.render.makeCompositor(canvas);
        S.comp = comp;
        new ResizeObserver(function () { S.layout(); }).observe(wrap);
        stageEl.addEventListener("mousedown", onDown);
        stageEl.addEventListener("dblclick", onDbl);
        stageEl.addEventListener("contextmenu", onContext);
        RS.$("#btnFullscreen").addEventListener("click", S.fullscreen);
        document.addEventListener("fullscreenchange", function () { setTimeout(S.layout, 50); });
        RS.bus.on("selection", function () { if (editing && !RS.P.isSelected(editing.item.id)) { S.stopEdit(); } if (cropping && !RS.P.isSelected(cropping)) { cropping = null; } S.overlay(); });
        RS.bus.on("aspect", S.layout);
        RS.bus.on("project:loaded", function () { S.stopEdit(); S.layout(); });
        RS.bus.on("project:restored", function () { S.overlay(); RS.play.requestRender(); });
        RS.bus.on("project:changed", function () { RS.play.requestRender(); S.overlaySoon(); });
        RS.bus.on("time", function () { if (!RS.play.playing) { S.overlay(); } else { S.overlaySoon(); } });
        RS.bus.on("thumbs", function () { RS.play.requestRender(); });
    };

    S.layout = function () {
        var pr = RS.P.project;
        if (!pr || !wrap) { return; }
        var fs = document.fullscreenElement === wrap;
        var r = wrap.getBoundingClientRect();
        var padX = fs ? 0 : 64, padY = fs ? 0 : 8;
        var aw = Math.max(40, r.width - padX * 2), ah = Math.max(40, r.height - padY - (fs ? 0 : 0));
        var ar = pr.width / pr.height;
        var w = aw, h = aw / ar;
        if (h > ah) { h = ah; w = ah * ar; }
        cssW = Math.floor(w); cssH = Math.floor(h);
        stageEl.style.width = cssW + "px";
        stageEl.style.height = cssH + "px";
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var pw = cssW * dpr, ph = cssH * dpr;
        var cap = 1920 / Math.max(pw, ph);
        if (cap < 1) { pw *= cap; ph *= cap; }
        S.W = Math.round(pw); S.H = Math.round(ph);
        scale = cssW / S.W;
        S.draw(RS.play.time);
        S.overlay();
    };

    var hiddenForEdit = {};
    S.draw = function (t) {
        if (!comp || !RS.P.project) { return; }
        try {
            RS.render.frame(comp, t, { W: S.W, H: S.H, ns: "stage", source: RS.play.videoSource, hide: hiddenForEdit, genMax: Math.max(S.W, S.H) });
        } catch (e) {
            console.error("[Reel Studio] render failed", e);
        }
        var none = RS.P.project.items.length === 0;
        empty.style.display = none ? "flex" : "none";
    };
    S.forget = function (el) { if (comp && comp.forget) { comp.forget(el); } };
    S.size = function () { return { W: S.W, H: S.H, scale: scale, cssW: cssW, cssH: cssH }; };

    /* ---------- hit testing ---------- */
    function toLocal(rect, px, py) {
        var a = -(rect.rot || 0) * Math.PI / 180;
        var dx = px - rect.cx, dy = py - rect.cy;
        return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
    }
    S.hit = function (px, py) {
        var t = RS.play.time;
        var tracks = RS.P.visualTracks();
        for (var i = 0; i < tracks.length; i++) {
            var items = RS.P.itemsOn(tracks[i].id).filter(function (it) { return t >= it.start && t < RS.P.end(it); });
            for (var j = items.length - 1; j >= 0; j--) {
                var it = items[j];
                var r = RS.render.itemRect(it, S.W, S.H);
                var l = toLocal(r, px, py);
                if (Math.abs(l.x) <= r.w / 2 && Math.abs(l.y) <= r.h / 2) { return it; }
            }
        }
        return null;
    };
    function evPos(ev) {
        var r = stageEl.getBoundingClientRect();
        return { x: (ev.clientX - r.left) / scale, y: (ev.clientY - r.top) / scale };
    }

    /* ---------- overlay: selection box, handles, floating bar ---------- */
    S.overlaySoon = RS.debounce(function () { S.overlay(); }, 30);
    S.overlay = function () {
        if (!overlay) { return; }
        if (editing) { positionEditor(); }
        overlay.innerHTML = "";
        var t = RS.play.time;
        var sel = RS.P.selected().filter(function (it) { return RS.P.isVisual(it) && t >= it.start - 1e-6 && t < RS.P.end(it); });
        if (!sel.length) { return; }
        sel.forEach(function (it) {
            var r = RS.render.itemRect(it, S.W, S.H);
            var box = RS.el("div", { class: "sel-box" + (it.type === "text" ? " text-box" : "") + (cropping === it.id ? " cropping" : "") });
            var full = r;
            if (cropping === it.id) {
                var c = it.transform.crop;
                var fw = r.w / Math.max(0.05, 1 - c.l - c.r), fh = r.h / Math.max(0.05, 1 - c.t - c.b);
                //Full media rectangle, offset so the visible part stays put
                var ox = (c.l - c.r) / 2 * fw, oy = (c.t - c.b) / 2 * fh;
                full = { cx: r.cx - ox, cy: r.cy - oy, w: fw, h: fh, rot: r.rot };
                var vis = RS.el("div", { class: "sel-box", style: boxStyle(r) });
                overlay.appendChild(vis);
            }
            Object.assign(box.style, boxStyle(full));
            box.appendChild(RS.el("div", { class: "move", dataset: { h: "move" } }));
            var hs = ["nw", "ne", "sw", "se"];
            if (it.type === "text") { hs = hs.concat(["e", "w"]); }
            else if (it.type === "shape" || cropping === it.id) { hs = hs.concat(["e", "w", "n", "s"]); }
            var pos = { nw: [0, 0], n: [50, 0], ne: [100, 0], e: [100, 50], se: [100, 100], s: [50, 100], sw: [0, 100], w: [0, 50] };
            hs.forEach(function (h) {
                var e = RS.el("div", { class: "h " + h, dataset: { h: h } });
                e.style.left = pos[h][0] + "%";
                e.style.top = pos[h][1] + "%";
                e.style.cursor = cursorFor(h, r.rot);
                box.appendChild(e);
            });
            if (sel.length === 1 && cropping !== it.id) {
                box.appendChild(RS.el("div", { class: "rot", dataset: { h: "rot" }, html: RS.icon("rotate") }));
            }
            box.dataset.id = it.id;
            overlay.appendChild(box);
        });
        if (sel.length === 1 && !RS.play.playing) { floatBar(sel[0]); }
    };
    function boxStyle(r) {
        return {
            left: (r.cx - r.w / 2) * scale + "px", top: (r.cy - r.h / 2) * scale + "px",
            width: r.w * scale + "px", height: r.h * scale + "px",
            transform: "rotate(" + (r.rot || 0) + "deg)"
        };
    }
    function cursorFor(h, rot) {
        var dirs = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
        var idx = dirs.indexOf(h);
        idx = (idx + Math.round(((rot || 0) % 360 + 360) % 360 / 45)) % 8;
        return ["ns-resize", "nesw-resize", "ew-resize", "nwse-resize", "ns-resize", "nesw-resize", "ew-resize", "nwse-resize"][idx];
    }

    /* ---------- floating toolbar ---------- */
    function fbBtn(icon, tip, fn, active) {
        return RS.el("button", { class: "fb-btn" + (active ? " active" : ""), "data-tip": tip, html: RS.icon(icon), onmousedown: function (e) { e.stopPropagation(); }, onclick: function (e) { e.stopPropagation(); fn(e.currentTarget); } });
    }
    function floatBar(it) {
        var r = RS.render.itemRect(it, S.W, S.H);
        var bar = RS.el("div", { class: "float-bar" });
        bar.addEventListener("mousedown", function (e) { e.stopPropagation(); });
        if (it.type === "text") {
            bar.appendChild(fbBtn("pencil", "Edit text", function () { S.startEdit(it); }));
            var dot = RS.el("button", { class: "fb-btn", "data-tip": "Text colour" }, [RS.el("span", { class: "fb-dot", style: { background: it.text.color } })]);
            dot.addEventListener("click", function (e) {
                e.stopPropagation();
                RS.colorPop(dot, { color: it.text.color, onChange: function (s) { RS.props.setItem(it, function (x) { x.text.color = s.color; x.text.gradient = null; }, "Text colour"); } });
            });
            bar.appendChild(dot);
            var alignIcon = it.text.align === "left" ? "align-left" : (it.text.align === "right" ? "align-right" : "align-center");
            bar.appendChild(fbBtn(alignIcon, "Alignment", function () {
                var next = { left: "center", center: "right", right: "left" }[it.text.align || "center"];
                RS.props.setItem(it, function (x) { x.text.align = next; }, "Align text");
            }));
            var fontSel = RS.el("button", { class: "fb-sel", html: '<span>' + RS.esc(it.text.font) + "</span>" + RS.icon("chevron-down") });
            fontSel.addEventListener("click", function (e) {
                e.stopPropagation();
                RS.menu.at(fontSel, RS.FONTS.map(function (f) {
                    return { label: f, checked: f === it.text.font, action: function () { RS.props.setItem(it, function (x) { x.text.font = f; }, "Font"); } };
                }));
            });
            bar.appendChild(fontSel);
            var sizeSel = RS.el("button", { class: "fb-sel", html: "<span>" + Math.round(it.text.size) + "</span>" + RS.icon("chevron-down") });
            sizeSel.addEventListener("click", function (e) {
                e.stopPropagation();
                RS.menu.at(sizeSel, [12, 16, 20, 24, 28, 32, 36, 42, 48, 56, 64, 72, 96, 120].map(function (n) {
                    return { label: String(n), checked: n === Math.round(it.text.size), action: function () { RS.props.setItem(it, function (x) { x.text.size = n; }, "Text size"); } };
                }));
            });
            bar.appendChild(sizeSel);
        } else if (it.type === "shape") {
            var sdot = RS.el("button", { class: "fb-btn", "data-tip": "Colour" }, [RS.el("span", { class: "fb-dot", style: { background: it.shape.mode === "outline" ? "transparent" : it.shape.fill, borderColor: it.shape.mode === "fill" ? "rgba(255,255,255,0.75)" : it.shape.outline } })]);
            sdot.addEventListener("click", function (e) { e.stopPropagation(); RS.props.shapeColor(it, sdot); });
            bar.appendChild(sdot);
            bar.appendChild(fbBtn("flip-h", "Flip horizontally", function () { RS.props.setItem(it, function (x) { x.transform.flipH = !x.transform.flipH; }, "Flip"); }));
            bar.appendChild(fbBtn("rotate", "Rotate 90 degrees", function () { RS.props.setItem(it, function (x) { x.transform.rot = ((x.transform.rot || 0) + 90) % 360; }, "Rotate"); }));
        } else {
            if (cropping === it.id) {
                bar.appendChild(RS.el("button", { class: "fb-btn", html: RS.icon("check") + "<span>Done</span>", onclick: function (e) { e.stopPropagation(); cropping = null; S.overlay(); } }));
                bar.appendChild(fbBtn("reset", "Reset crop", function () { RS.props.setItem(it, function (x) { var c = x.transform.crop; var fw = x.transform.w / (1 - c.l - c.r), fh = x.transform.h / (1 - c.t - c.b); x.transform.x -= (c.l - c.r) / 2 * fw; x.transform.y -= (c.t - c.b) / 2 * fh; x.transform.w = fw; x.transform.h = fh; x.transform.crop = { l: 0, t: 0, r: 0, b: 0 }; }, "Reset crop"); }));
            } else {
                bar.appendChild(fbBtn("crop", "Crop", function () { cropping = it.id; S.overlay(); }));
                bar.appendChild(fbBtn("frame-fit", it.transform.fit === "fill" ? "Fit to frame" : "Fill frame", function () { S.toggleFit(it); }));
                bar.appendChild(fbBtn("corners", "Corners", function (btn) {
                    var cur = it.transform.radius || 0;
                    RS.menu.at(btn, [{ header: "Corners" }].concat(CORNERS.map(function (c) {
                        return { label: c[1], icon: c[2], checked: Math.abs(cur - c[0]) < 0.001, action: function () {
                            RS.props.setItem(it, function (x) { if (c[0]) { x.transform.radius = c[0]; } else { delete x.transform.radius; } }, "Corners");
                        } };
                    })));
                }));
                bar.appendChild(fbBtn("flip-h", "Flip horizontally", function () { RS.props.setItem(it, function (x) { x.transform.flipH = !x.transform.flipH; }, "Flip"); }));
                bar.appendChild(fbBtn("flip-v", "Flip vertically", function () { RS.props.setItem(it, function (x) { x.transform.flipV = !x.transform.flipV; }, "Flip"); }));
                bar.appendChild(fbBtn("rotate", "Rotate 90 degrees", function () { RS.props.setItem(it, function (x) { x.transform.rot = ((x.transform.rot || 0) + 90) % 360; }, "Rotate"); }));
            }
        }
        bar.appendChild(fbBtn("more", "More options", function (btn) {
            var b = btn.getBoundingClientRect();
            RS.menu.show(S.itemMenu(it), b.left, b.bottom + 4);
        }));
        overlay.appendChild(bar);
        //Place above the box (or below when there is no room)
        var bw = bar.offsetWidth, bh = bar.offsetHeight;
        var top = (r.cy - r.h / 2) * scale - bh - 14;
        if (top < -cssH * 0.1) { top = (r.cy + r.h / 2) * scale + 40; }
        var left = RS.clamp(r.cx * scale - bw / 2, -40, cssW - bw + 40);
        bar.style.left = left + "px";
        bar.style.top = top + "px";
    }

    S.itemMenu = function (it) {
        var P = RS.P;
        return [
            { label: "Copy", icon: "copy", keys: RS.modKey + " + C", action: function () { P.copySelected(); } },
            { label: "Cut", icon: "cut", keys: RS.modKey + " + X", action: function () { P.cutSelected(); } },
            { label: "Paste", icon: "paste", keys: RS.modKey + " + V", action: function () { P.paste(); } },
            { label: "Duplicate", icon: "duplicate", keys: RS.modKey + " + D", action: function () { P.duplicateSelected(); } },
            { label: "Split", icon: "scissors", keys: "S", action: function () { P.split(); } },
            "-",
            { label: "Bring to front", icon: "bring-front", action: function () { S.arrange(it, "front"); } },
            { label: "Send to back", icon: "send-back", action: function () { S.arrange(it, "back"); } },
            { label: "Group", icon: "group", keys: RS.modKey + " + G", disabled: P.sel.length < 2, action: function () { P.group(); } },
            { label: "Ungroup", icon: "ungroup", keys: RS.modKey + " + SHIFT + G", disabled: !it.groupId, action: function () { P.ungroup(); } },
            it.type === "video" ? { label: "Detach audio", icon: "detach", disabled: !!it.audioDetached, action: function () { RS.props.detach(it); } } : null,
            "-",
            { label: "Delete", icon: "trash", keys: "DEL", action: function () { P.deleteSelected(); } }
        ];
    };

    S.arrange = function (it, where) {
        RS.P.change(where === "front" ? "Bring to front" : "Send to back", function () {
            var nt = RS.P.newTrack("visual", where === "front" ? "top" : "bottom");
            it.trackId = nt.id;
        });
    };
    S.toggleFit = function (it) {
        if (!it || (it.type !== "video" && it.type !== "image" && it.type !== "generated")) { RS.toast("Select a video or image first"); return; }
        RS.props.setItem(it, function (x) {
            var m = RS.P.media(x.mediaId);
            x.transform.fit = x.transform.fit === "fill" ? "fit" : "fill";
            var f = RS.P.fitTransform(m ? m.width : RS.P.project.width, m ? m.height : RS.P.project.height, x.transform.fit);
            Object.assign(x.transform, f, { rot: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, auto: true });
        }, "Fit to frame");
    };

    /* ---------- pointer interaction ---------- */
    function onDown(ev) {
        if (ev.button !== 0) { return; }
        if (ev.target.closest(".float-bar") || ev.target.classList.contains("text-editor")) { return; }
        RS.menu.close();
        stageEl.focus({ preventScroll: true });
        var p = evPos(ev);
        var hEl = ev.target.closest("[data-h]");
        var boxEl = ev.target.closest(".sel-box");
        var it = null, handle = "move";
        if (hEl && boxEl && boxEl.dataset.id) {
            it = RS.P.item(boxEl.dataset.id);
            handle = hEl.dataset.h;
        } else {
            it = S.hit(p.x, p.y);
            if (!it) { if (editing) { S.stopEdit(); } RS.P.deselect(); return; }
            if (!RS.P.isSelected(it.id)) { RS.P.select([it.id], ev.shiftKey || ev.ctrlKey || ev.metaKey); }
        }
        if (!it) { return; }
        if (editing && editing.item.id === it.id && handle === "move") { return; }
        var group = RS.P.selected().filter(RS.P.isVisual);
        drag = {
            it: it, handle: handle, start: p, snap: RS.P.checkpoint(), moved: false,
            orig: group.map(function (g) { return { it: g, tf: RS.clone(g.transform), text: g.text ? RS.clone(g.text) : null }; }),
            rect: RS.render.itemRect(it, S.W, S.H)
        };
        ev.preventDefault();
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
    }

    function guides(list) {
        RS.$$(".snap-guide", overlay).forEach(function (g) { g.remove(); });
        list.forEach(function (g) {
            var e = RS.el("div", { class: "snap-guide " + g.dir });
            if (g.dir === "v") { e.style.left = g.pos * scale + "px"; } else { e.style.top = g.pos * scale + "px"; }
            overlay.appendChild(e);
        });
    }

    function onMove(ev) {
        if (!drag) { return; }
        var p = evPos(ev);
        var dx = p.x - drag.start.x, dy = p.y - drag.start.y;
        if (!drag.moved && Math.hypot(dx, dy) < 3) { return; }
        drag.moved = true;
        var W = S.W, H = S.H, it = drag.it, o = drag.orig.filter(function (x) { return x.it === it; })[0];
        if (!o) { return; }
        var tf = it.transform, r0 = drag.rect;
        if (drag.handle === "move") {
            var snapLines = [];
            var ncx = r0.cx + dx, ncy = r0.cy + dy;
            var th = 6 / scale;
            [[W / 2, "v"], [r0.w / 2, "v"], [W - r0.w / 2, "v"]].forEach(function (s) { if (Math.abs(ncx - s[0]) < th) { ncx = s[0]; snapLines.push({ dir: "v", pos: s[0] === W / 2 ? W / 2 : (s[0] < W / 2 ? 0 : W) }); } });
            [[H / 2, "h"], [r0.h / 2, "h"], [H - r0.h / 2, "h"]].forEach(function (s) { if (Math.abs(ncy - s[0]) < th) { ncy = s[0]; snapLines.push({ dir: "h", pos: s[0] === H / 2 ? H / 2 : (s[0] < H / 2 ? 0 : H) }); } });
            var ddx = ncx - r0.cx, ddy = ncy - r0.cy;
            drag.orig.forEach(function (g) {
                g.it.transform.x = g.tf.x + ddx / W;
                g.it.transform.y = g.tf.y + ddy / H;
                g.it.transform.auto = false;
            });
            guides(snapLines);
        } else if (drag.handle === "rot") {
            var a0 = Math.atan2(drag.start.y - r0.cy, drag.start.x - r0.cx), a1 = Math.atan2(p.y - r0.cy, p.x - r0.cx);
            var deg = o.tf.rot + (a1 - a0) * 180 / Math.PI;
            if (ev.shiftKey) { deg = Math.round(deg / 15) * 15; }
            else { [0, 90, 180, 270, 360, -90, -180].forEach(function (s) { if (Math.abs(deg - s) < 4) { deg = s; } }); }
            tf.rot = ((deg % 360) + 360) % 360;
            if (tf.rot > 180) { tf.rot -= 360; }
            tf.auto = false;
        } else if (cropping === it.id) {
            cropDrag(it, o, drag.handle, dx, dy);
        } else {
            resizeDrag(it, o, drag.handle, dx, dy, ev.shiftKey);
        }
        RS.play.requestRender();
        S.overlay();
        RS.bus.emit("transform", it);
    }

    function localDelta(rot, dx, dy) {
        var a = -(rot || 0) * Math.PI / 180;
        return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
    }
    function resizeDrag(it, o, h, dx, dy, free) {
        var W = S.W, H = S.H, tf = it.transform, r0 = drag.rect;
        var d = localDelta(r0.rot, dx, dy);
        var sx = h.indexOf("e") >= 0 ? 1 : (h.indexOf("w") >= 0 ? -1 : 0);
        var sy = h.indexOf("s") >= 0 ? 1 : (h.indexOf("n") >= 0 ? -1 : 0);
        var w0 = r0.w, h0 = r0.h;
        var nw = w0 + sx * d.x, nh = h0 + sy * d.y;
        var corner = sx !== 0 && sy !== 0;
        if (corner && !free) {
            var k = Math.max(nw / w0, nh / h0);
            if (Math.abs(sx * d.x) / w0 > Math.abs(sy * d.y) / h0) { k = nw / w0; } else { k = nh / h0; }
            k = Math.max(0.05, k);
            nw = w0 * k; nh = h0 * k;
        }
        nw = Math.max(12, nw); nh = Math.max(12, nh);
        //Keep the opposite edge fixed
        var cdx = sx * (nw - w0) / 2, cdy = sy * (nh - h0) / 2;
        var a = (r0.rot || 0) * Math.PI / 180;
        var ox = cdx * Math.cos(a) - cdy * Math.sin(a), oy = cdx * Math.sin(a) + cdy * Math.cos(a);
        tf.x = (r0.cx + ox) / W;
        tf.y = (r0.cy + oy) / H;
        if (it.type === "text") {
            if (corner) {
                var kk = nw / w0;
                it.text.size = Math.max(4, Math.round(o.text.size * kk * 10) / 10);
                tf.w = o.tf.w * kk;
            } else {
                tf.w = Math.max(0.05, nw / W);
            }
        } else {
            tf.w = nw / W;
            tf.h = nh / H;
        }
        tf.auto = false;
    }
    function cropDrag(it, o, h, dx, dy) {
        var tf = it.transform, c0 = o.tf.crop, r0 = drag.rect;
        var d = localDelta(r0.rot, dx, dy);
        var fw = o.tf.w * S.W / Math.max(0.05, 1 - c0.l - c0.r), fh = o.tf.h * S.H / Math.max(0.05, 1 - c0.t - c0.b);
        var c = { l: c0.l, t: c0.t, r: c0.r, b: c0.b };
        if (h.indexOf("w") >= 0) { c.l = RS.clamp(c0.l + d.x / fw, 0, 0.95 - c.r); }
        if (h.indexOf("e") >= 0) { c.r = RS.clamp(c0.r - d.x / fw, 0, 0.95 - c.l); }
        if (h.indexOf("n") >= 0) { c.t = RS.clamp(c0.t + d.y / fh, 0, 0.95 - c.b); }
        if (h.indexOf("s") >= 0) { c.b = RS.clamp(c0.b - d.y / fh, 0, 0.95 - c.t); }
        if (h === "move") { return; }
        //Visible size and centre follow the crop
        var vw = fw * (1 - c.l - c.r), vh = fh * (1 - c.t - c.b);
        var fullCx = r0.cx - (c0.l - c0.r) / 2 * fw, fullCy = r0.cy - (c0.t - c0.b) / 2 * fh;
        var lcx = (c.l - c.r) / 2 * fw, lcy = (c.t - c.b) / 2 * fh;
        var a = (r0.rot || 0) * Math.PI / 180;
        tf.x = (fullCx + lcx * Math.cos(a) - lcy * Math.sin(a)) / S.W;
        tf.y = (fullCy + lcx * Math.sin(a) + lcy * Math.cos(a)) / S.H;
        tf.w = vw / S.W; tf.h = vh / S.H;
        tf.crop = c;
        tf.auto = false;
    }

    function onUp() {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        if (!drag) { return; }
        guides([]);
        if (drag.moved) {
            var label = drag.handle === "move" ? "Move on stage" : (drag.handle === "rot" ? "Rotate" : (cropping ? "Crop" : "Resize"));
            RS.P.pushHistory(drag.snap, label);
            RS.bus.emit("history");
        }
        drag = null;
        S.overlay();
    }

    function onDbl(ev) {
        var p = evPos(ev);
        var it = S.hit(p.x, p.y);
        if (it && it.type === "text") { S.startEdit(it); }
        else if (it && (it.type === "video" || it.type === "image")) { cropping = it.id; RS.P.select([it.id]); S.overlay(); }
    }

    function onContext(ev) {
        ev.preventDefault();
        var p = evPos(ev);
        var it = S.hit(p.x, p.y);
        if (it && !RS.P.isSelected(it.id)) { RS.P.select([it.id]); }
        if (it) { RS.menu.show(S.itemMenu(it), ev.clientX, ev.clientY); }
        else {
            RS.menu.show([
                { label: "Paste", icon: "paste", keys: RS.modKey + " + V", action: function () { RS.P.paste(); } },
                { label: "Background colour", icon: "palette", action: function () { RS.app.backgroundColour(RS.$("#btnBackground")); } },
                { label: "Aspect ratio", icon: "size", action: function () { RS.app.sizeMenu(); } }
            ], ev.clientX, ev.clientY);
        }
    }

    /* ---------- inline text editing ---------- */
    function positionEditor() {
        if (!editing) { return; }
        var it = editing.item;
        var r = RS.render.itemRect(it, S.W, S.H), L = r.layout;
        var ta = editing.textarea;
        Object.assign(ta.style, {
            left: (r.cx - r.w / 2) * scale + "px", top: (r.cy - r.h / 2) * scale + "px",
            width: r.w * scale + "px", height: Math.max(r.h, L.lineH) * scale + "px",
            font: (it.text.italic ? "italic " : "") + it.text.weight + " " + (L.fontPx * scale) + "px " + RS.fontStack(it.text.font),
            lineHeight: L.lineH * scale + "px",
            textAlign: it.text.align || "center",
            transform: "rotate(" + (r.rot || 0) + "deg)",
            textTransform: it.text.upper ? "uppercase" : "none",
            letterSpacing: (it.text.letterSpacing || 0) * L.fontPx * scale / 100 + "px"
        });
        if (ta.parentNode !== stageEl) { stageEl.appendChild(ta); }
    }
    S.startEdit = function (it) {
        if (RS.play.playing) { RS.play.pause(); }
        S.stopEdit();
        if (RS.play.time < it.start || RS.play.time >= RS.P.end(it)) { RS.play.seek(it.start + Math.min(0.5, it.duration / 2)); }
        RS.P.select([it.id]);
        var ta = RS.el("textarea", { class: "text-editor", spellcheck: "false" });
        ta.value = it.text.content;
        editing = { item: it, textarea: ta, snap: RS.P.checkpoint() };
        positionEditor();
        ta.addEventListener("input", function () {
            it.text.content = ta.value;
            it.name = ta.value.split("\n")[0] || "Text";
            RS.play.requestRender();
            positionEditor();
            RS.bus.emit("text:typing", it);
        });
        ta.addEventListener("keydown", function (ev) {
            ev.stopPropagation();
            if (ev.key === "Escape") { S.stopEdit(); }
        });
        ta.addEventListener("blur", function () { setTimeout(function () { if (editing && document.activeElement !== ta) { S.stopEdit(); } }, 80); });
        ta.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });
        setTimeout(function () { ta.focus(); ta.select(); }, 20);
    };
    S.stopEdit = function () {
        if (!editing) { return; }
        var e = editing;
        editing = null;
        e.textarea.remove();
        if (!e.item.text.content.trim()) { e.item.text.content = "Text"; }
        if (RS.P.pushHistory(e.snap, "Edit text")) { RS.bus.emit("history"); }
        RS.bus.emit("project:changed");
        S.overlay();
    };
    S.isEditing = function () { return !!editing; };

    S.fullscreen = function () {
        if (document.fullscreenElement) { document.exitFullscreen(); return; }
        if (wrap.requestFullscreen) { wrap.requestFullscreen().catch(function () { RS.toast("Full screen is not available here"); }); }
    };

    /* Current frame as an image (used for project thumbnails) */
    S.snapshot = function (w) {
        var c = document.createElement("canvas");
        var h = Math.round(w * S.H / S.W);
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(canvas, 0, 0, w, h);
        return c;
    };
})();

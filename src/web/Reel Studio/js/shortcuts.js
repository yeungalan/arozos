/*
    Reel Studio - keyboard shortcuts

    Every shortcut of the cheat sheet (RS.SHORTCUT_GROUPS): editing,
    playback and seeking, timeline zoom, collapsing the sidebar and the
    timeline, navigation between the regions of the editor (ALT + 1..5,
    N, U, I, E, R, H), moving items with X + arrows and trimming them with
    Z / C + arrows. CMD and OPTION take the place of CTRL and ALT on a Mac.
*/
(function () {
    var K = RS.keys = {};
    var held = {};                  //letter keys held down (x, z, c)
    var move = null;                //keyboard move session {snap, h0}

    function mod(e) { return RS.isMac ? e.metaKey : e.ctrlKey; }
    function typing(e) {
        var t = e.target;
        if (!t || !t.tagName) { return false; }
        var tag = t.tagName.toLowerCase();
        if (tag === "textarea" || tag === "select" || t.isContentEditable) { return true; }
        if (tag === "input") { var ty = (t.type || "text").toLowerCase(); return ["range", "checkbox", "radio", "button", "submit", "color"].indexOf(ty) < 0; }
        return false;
    }
    function frame() { return 1 / (RS.P.project.fps || 30); }
    function hasSel() { return RS.P.sel.length > 0; }

    K.moving = function () { return !!move; };
    function markMoving(on) {
        RS.$$(".clip.moving-kbd").forEach(function (c) { c.classList.remove("moving-kbd"); });
        if (on) { RS.P.sel.forEach(function (id) { var c = RS.$('.clip[data-id="' + id + '"]'); if (c) { c.classList.add("moving-kbd"); } }); }
    }
    function beginMove() {
        if (move) { return; }
        move = { snap: RS.P.checkpoint(), h0: RS.P.history.length };
        RS.toast("Moving item: use the arrow keys, ENTER to confirm, ESC to cancel", { time: 2600 });
    }
    function confirmMove() {
        if (!move) { return; }
        //Collapse the steps of the session into one undo entry
        var snap = move.snap, h0 = move.h0;
        move = null;
        markMoving(false);
        if (RS.P.history.length > h0) {
            RS.P.history.length = h0;
            RS.P.pushHistory(snap, "Move");
            RS.bus.emit("history");
        }
        RS.toast("Move confirmed", { time: 1200 });
    }
    function cancelMove() {
        if (!move) { return; }
        var snap = move.snap, h0 = move.h0, sel = RS.P.sel.slice();
        move = null;
        markMoving(false);
        RS.P.history.length = Math.min(RS.P.history.length, h0);
        RS.P.future = [];
        RS.P.project = JSON.parse(snap);
        RS.P.sel = sel.filter(function (id) { return !!RS.P.item(id); });
        RS.P.touch();
        RS.bus.emit("project:restored");
        RS.bus.emit("selection");
        RS.bus.emit("history");
    }
    K.cancelMove = cancelMove;
    K.confirmMove = confirmMove;
    document.addEventListener("mousedown", function () { if (move) { confirmMove(); } }, true);

    function focusRegion(sel) {
        var el = typeof sel === "string" ? RS.$(sel) : sel;
        if (!el) { return; }
        if (!el.hasAttribute("tabindex") && !/^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(el.tagName)) { el.setAttribute("tabindex", "-1"); }
        el.focus();
    }
    function focusFirstIn(root) {
        var r = typeof root === "string" ? RS.$(root) : root;
        if (!r) { return; }
        var f = r.querySelector("button:not([disabled]), [tabindex]:not([tabindex='-1']), input, select, textarea");
        if (f) { f.focus(); } else { focusRegion(r); }
    }

    function handle(e) {
        var k = e.key, lower = (k || "").toLowerCase(), m = mod(e), alt = e.altKey, sh = e.shiftKey;
        var code = e.code || "";

        //Modal dialogs swallow editor shortcuts
        if (RS.modal.stack.length) {
            if (k === "Escape") {
                var top = RS.modal.stack[RS.modal.stack.length - 1];
                if (top && !top.el.parentNode.classList.contains("locked")) {
                    var x = top.el.querySelector(".modal-x");
                    if (x) { e.preventDefault(); top.close(); }
                }
            }
            return;
        }
        if (RS.stage.isEditing()) { return; }
        if (typing(e)) {
            if (k === "Escape") { e.target.blur(); }
            return;
        }

        //---- Moving items: X + arrows, ENTER confirms ----
        if (held.x && !m && /^Arrow/.test(k)) {
            e.preventDefault();
            if (!hasSel()) { RS.toast("Select an item to move it"); return; }
            beginMove();
            if (k === "ArrowLeft" || k === "ArrowRight") {
                var step = sh ? 1 : 0.1;
                RS.P.nudge(k === "ArrowLeft" ? -step : step, "Move");
            } else {
                RS.P.moveTrack(k === "ArrowUp" ? -1 : 1);
            }
            RS.bus.emit("selection");
            setTimeout(function () { markMoving(true); }, 30);
            return;
        }
        if (move && (k === "Enter" || k === "Return")) { e.preventDefault(); confirmMove(); return; }
        if (move && k === "Escape") { e.preventDefault(); cancelMove(); return; }

        //---- Trimming: Z / C + arrows ----
        if ((held.z || held.c) && !m && (k === "ArrowLeft" || k === "ArrowRight")) {
            e.preventDefault();
            if (RS.P.sel.length !== 1) { RS.toast("Select one item to trim it"); return; }
            var d = (sh ? 1 : frame() * 3) * (k === "ArrowLeft" ? -1 : 1);
            RS.P.trimSelected(held.z ? "start" : "end", d);
            return;
        }

        //---- Navigation (ALT / OPTION) ----
        if (alt && !m) {
            var nav = {
                Digit1: function () { focusFirstIn("#leftRail"); },
                Digit2: function () { if (!RS.props.isOpen()) { RS.props.collapse(false); } focusFirstIn("#rightRail"); },
                Digit3: function () { focusRegion("#tlScroll"); },
                Digit4: function () { focusRegion("#stage"); },
                Digit5: function () { focusFirstIn("#topbar"); },
                KeyN: function () { RS.app.renameProject(); },
                KeyU: function () { RS.app.settings(); },
                KeyI: function () { RS.panels.open("media"); setTimeout(function () { var b = RS.$("#btnImport"); if (b) { b.focus(); } }, 20); },
                KeyE: function () { RS.$("#btnExport").focus(); RS.exporter.open(); },
                KeyR: function () { RS.$("#btnSize").focus(); RS.app.sizeMenu(); },
                KeyH: function () { RS.$("#btnHelp").focus(); RS.app.help(); }
            }[code];
            if (nav) { e.preventDefault(); nav(); return; }
        }

        //---- Display (CTRL + ALT) ----
        if (m && alt) {
            if (code === "Digit2") { e.preventDefault(); RS.panels.collapse(); return; }
            if (code === "Digit3") { e.preventDefault(); RS.tl.toggle(); return; }
            if (code === "KeyF") {
                e.preventDefault();
                var lpOpen = !RS.$("#leftPanel").classList.contains("collapsed"), tlOpen = !RS.$("#timelineWrap").classList.contains("collapsed");
                var collapse = lpOpen || tlOpen;
                RS.panels.collapse(collapse);
                RS.tl.toggle(collapse);
                return;
            }
        }

        //---- CTRL / CMD ----
        if (m && !alt) {
            switch (lower) {
                case "z": e.preventDefault(); if (sh) { RS.P.redo(); } else { RS.P.undo(); } return;
                case "y": e.preventDefault(); RS.P.redo(); return;
                case "c": if (hasSel()) { e.preventDefault(); RS.P.copySelected(); } return;
                case "x": if (hasSel()) { e.preventDefault(); RS.P.cutSelected(); } return;
                case "v": e.preventDefault(); RS.P.paste(RS.play.time); return;
                case "d": e.preventDefault(); if (hasSel()) { RS.P.duplicateSelected(); } return;
                case "a": e.preventDefault(); RS.P.selectAll(); return;
                case "g": e.preventDefault(); if (sh) { RS.P.ungroup(); } else { RS.P.group(); } return;
                case "s": e.preventDefault(); RS.app.saveNow(); return;
                case "/": e.preventDefault(); K.showDialog(); return;
                case "=": case "+": e.preventDefault(); RS.tl.zoom(1.25); return;
                case "-": case "_": e.preventDefault(); RS.tl.zoom(0.8); return;
                case "0": e.preventDefault(); RS.tl.zoomFit(); return;
                case "arrowleft": e.preventDefault(); RS.play.seek(0); return;
                case "arrowright": e.preventDefault(); RS.play.seek(RS.P.duration()); return;
            }
            if (code === "Slash") { e.preventDefault(); K.showDialog(); return; }
            return;
        }
        if (alt) { return; }

        //---- plain keys ----
        switch (k) {
            case " ":
            case "Spacebar":
                //Space on a focused button presses it; elsewhere it plays
                if (e.target && e.target.tagName === "BUTTON" && e.target.id !== "btnPlay") { return; }
                e.preventDefault();
                RS.play.toggle();
                return;
            case "Delete":
            case "Backspace":
                if (hasSel()) { e.preventDefault(); RS.P.deleteSelected(); }
                return;
            case "Escape":
                if (RS.colorPop && RS.colorPop.close) { RS.colorPop.close(); }
                RS.menu.close();
                if (hasSel()) { RS.P.deselect(); }
                return;
            case "ArrowLeft":
                e.preventDefault();
                RS.play.step(sh ? -5 : -frame());
                return;
            case "ArrowRight":
                e.preventDefault();
                RS.play.step(sh ? 5 : frame());
                return;
            case "ArrowUp":
                e.preventDefault();
                RS.tl.scrollTracks(-40);
                return;
            case "ArrowDown":
                e.preventDefault();
                RS.tl.scrollTracks(40);
                return;
            case "Home":
                e.preventDefault();
                RS.play.seek(0);
                return;
            case "End":
                e.preventDefault();
                RS.play.seek(RS.P.duration());
                return;
        }
        if (lower === "s" && !sh) {
            e.preventDefault();
            RS.P.split(RS.play.time);
            return;
        }
    }

    document.addEventListener("keydown", function (e) {
        var lower = (e.key || "").toLowerCase();
        if ((lower === "x" || lower === "z" || lower === "c") && !mod(e) && !e.altKey && !typing(e) && !RS.modal.stack.length && !RS.stage.isEditing()) {
            held[lower] = true;
            //Holding the letter only arms the move / trim
            if (!e.repeat) { e.preventDefault(); }
            return;
        }
        handle(e);
    });
    document.addEventListener("keyup", function (e) {
        var lower = (e.key || "").toLowerCase();
        if (held[lower]) { held[lower] = false; }
    });
    window.addEventListener("blur", function () { held = {}; });

    /* ---------- cheat sheet dialog ---------- */
    K.showDialog = function () {
        if (RS.modal.stack.some(function (m) { return m.el.classList.contains("kb-modal"); })) { return; }
        var mac = RS.isMac;
        var b = RS.el("div");
        var top = RS.el("div", { class: "prop-row", style: { justifyContent: "space-between", marginBottom: "14px" } });
        top.appendChild(RS.el("div", { class: "muted", text: "Speed up your editing with these shortcuts." }));
        var seg = RS.el("div", { class: "seg", style: { width: "200px" } });
        var cols = RS.el("div", { class: "kb-cols" });
        [["win", "Windows"], ["mac", "Mac"]].forEach(function (o) {
            var bt = RS.el("button", { class: (o[0] === "mac") === mac ? "on" : "", text: o[1] });
            bt.addEventListener("click", function () { mac = o[0] === "mac"; RS.$$("button", seg).forEach(function (x) { x.classList.toggle("on", x === bt); }); fill(); });
            seg.appendChild(bt);
        });
        top.appendChild(seg);
        b.appendChild(top);
        b.appendChild(cols);
        function chips(s) {
            return s.split(/( \+ | or |, then )/).map(function (part) {
                if (part === " + ") { return " + "; }
                if (part === " or " || part === ", then ") { return '<span class="muted">' + part + "</span>"; }
                return /^[A-Z0-9←→↑↓=\-\/ ]+$/.test(part) && part.length < 12 ? '<span class="kbd">' + RS.esc(part) + "</span>" : RS.esc(part);
            }).join("");
        }
        function fill() {
            cols.innerHTML = "";
            RS.SHORTCUT_GROUPS.forEach(function (g) {
                var d = RS.el("div");
                d.appendChild(RS.el("div", { class: "kb-group", text: g.name }));
                if (g.note) { d.appendChild(RS.el("div", { class: "kb-note", text: g.note })); }
                var t = RS.el("table", { class: "kb-table" });
                g.rows.forEach(function (r) {
                    var tr = RS.el("tr");
                    tr.appendChild(RS.el("td", { text: r[0] }));
                    tr.appendChild(RS.el("td", { html: chips(mac ? r[2] : r[1]) }));
                    t.appendChild(tr);
                });
                d.appendChild(t);
                cols.appendChild(d);
            });
        }
        fill();
        RS.modal({ title: "Keyboard shortcuts", body: b, className: "wide kb-modal" });
    };

    /* Show CMD / OPTION in tooltips on a Mac */
    K.localizeTips = function (root) {
        if (!RS.isMac) { return; }
        RS.$$("[data-keys]", root).forEach(function (el) {
            el.setAttribute("data-keys", el.getAttribute("data-keys").replace(/\bCTRL\b/g, "CMD").replace(/\bALT\b/g, "OPTION"));
        });
    };
})();

/*
    Cine Studio - keyboard shortcuts

    Every shortcut of the cheat sheet (CS.SHORTCUT_GROUPS): editing,
    playback and seeking, timeline zoom, collapsing the sidebar and the
    timeline, navigation between the regions of the editor (ALT + 1..5,
    N, U, I, E, R, H), moving items with X + arrows and trimming them with
    Z / C + arrows. CMD and OPTION take the place of CTRL and ALT on a Mac.
*/
(function () {
    var K = CS.keys = {};
    var held = {};                  //letter keys held down (x, z, c)
    var move = null;                //keyboard move session {snap, h0}

    function mod(e) { return CS.isMac ? e.metaKey : e.ctrlKey; }
    function typing(e) {
        var t = e.target;
        if (!t || !t.tagName) { return false; }
        var tag = t.tagName.toLowerCase();
        if (tag === "textarea" || tag === "select" || t.isContentEditable) { return true; }
        if (tag === "input") { var ty = (t.type || "text").toLowerCase(); return ["range", "checkbox", "radio", "button", "submit", "color"].indexOf(ty) < 0; }
        return false;
    }
    function frame() { return 1 / (CS.P.project.fps || 30); }
    function hasSel() { return CS.P.sel.length > 0; }

    K.moving = function () { return !!move; };
    function markMoving(on) {
        CS.$$(".clip.moving-kbd").forEach(function (c) { c.classList.remove("moving-kbd"); });
        if (on) { CS.P.sel.forEach(function (id) { var c = CS.$('.clip[data-id="' + id + '"]'); if (c) { c.classList.add("moving-kbd"); } }); }
    }
    function beginMove() {
        if (move) { return; }
        move = { snap: CS.P.checkpoint(), h0: CS.P.history.length };
        CS.toast("Moving item: use the arrow keys, ENTER to confirm, ESC to cancel", { time: 2600 });
    }
    function confirmMove() {
        if (!move) { return; }
        //Collapse the steps of the session into one undo entry
        var snap = move.snap, h0 = move.h0;
        move = null;
        markMoving(false);
        if (CS.P.history.length > h0) {
            CS.P.history.length = h0;
            CS.P.pushHistory(snap, "Move");
            CS.bus.emit("history");
        }
        CS.toast("Move confirmed", { time: 1200 });
    }
    function cancelMove() {
        if (!move) { return; }
        var snap = move.snap, h0 = move.h0, sel = CS.P.sel.slice();
        move = null;
        markMoving(false);
        CS.P.history.length = Math.min(CS.P.history.length, h0);
        CS.P.future = [];
        CS.P.project = JSON.parse(snap);
        CS.P.sel = sel.filter(function (id) { return !!CS.P.item(id); });
        CS.P.touch();
        CS.bus.emit("project:restored");
        CS.bus.emit("selection");
        CS.bus.emit("history");
    }
    K.cancelMove = cancelMove;
    K.confirmMove = confirmMove;
    document.addEventListener("mousedown", function () { if (move) { confirmMove(); } }, true);

    function focusRegion(sel) {
        var el = typeof sel === "string" ? CS.$(sel) : sel;
        if (!el) { return; }
        if (!el.hasAttribute("tabindex") && !/^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(el.tagName)) { el.setAttribute("tabindex", "-1"); }
        el.focus();
    }
    function focusFirstIn(root) {
        var r = typeof root === "string" ? CS.$(root) : root;
        if (!r) { return; }
        var f = r.querySelector("button:not([disabled]), [tabindex]:not([tabindex='-1']), input, select, textarea");
        if (f) { f.focus(); } else { focusRegion(r); }
    }

    function handle(e) {
        var k = e.key, lower = (k || "").toLowerCase(), m = mod(e), alt = e.altKey, sh = e.shiftKey;
        var code = e.code || "";

        //Modal dialogs swallow editor shortcuts
        if (CS.modal.stack.length) {
            if (k === "Escape") {
                var top = CS.modal.stack[CS.modal.stack.length - 1];
                if (top && !top.el.parentNode.classList.contains("locked")) {
                    var x = top.el.querySelector(".modal-x");
                    if (x) { e.preventDefault(); top.close(); }
                }
            }
            return;
        }
        if (CS.stage.isEditing()) { return; }
        if (typing(e)) {
            if (k === "Escape") { e.target.blur(); }
            return;
        }

        //---- Moving items: X + arrows, ENTER confirms ----
        if (held.x && !m && /^Arrow/.test(k)) {
            e.preventDefault();
            if (!hasSel()) { CS.toast("Select an item to move it"); return; }
            beginMove();
            if (k === "ArrowLeft" || k === "ArrowRight") {
                var step = sh ? 1 : 0.1;
                CS.P.nudge(k === "ArrowLeft" ? -step : step, "Move");
            } else {
                CS.P.moveTrack(k === "ArrowUp" ? -1 : 1);
            }
            CS.bus.emit("selection");
            setTimeout(function () { markMoving(true); }, 30);
            return;
        }
        if (move && (k === "Enter" || k === "Return")) { e.preventDefault(); confirmMove(); return; }
        if (move && k === "Escape") { e.preventDefault(); cancelMove(); return; }

        //---- Trimming: Z / C + arrows ----
        if ((held.z || held.c) && !m && (k === "ArrowLeft" || k === "ArrowRight")) {
            e.preventDefault();
            if (CS.P.sel.length !== 1) { CS.toast("Select one item to trim it"); return; }
            var d = (sh ? 1 : frame() * 3) * (k === "ArrowLeft" ? -1 : 1);
            CS.P.trimSelected(held.z ? "start" : "end", d);
            return;
        }

        //---- Navigation (ALT / OPTION) ----
        if (alt && !m) {
            var nav = {
                Digit1: function () { focusFirstIn("#leftRail"); },
                Digit2: function () { if (!CS.props.isOpen()) { CS.props.collapse(false); } focusFirstIn("#rightRail"); },
                Digit3: function () { focusRegion("#tlScroll"); },
                Digit4: function () { focusRegion("#stage"); },
                Digit5: function () { focusFirstIn("#topbar"); },
                KeyN: function () { CS.app.renameProject(); },
                KeyU: function () { CS.app.settings(); },
                KeyI: function () { CS.panels.open("media"); setTimeout(function () { var b = CS.$("#btnImport"); if (b) { b.focus(); } }, 20); },
                KeyE: function () { CS.$("#btnExport").focus(); CS.exporter.open(); },
                KeyR: function () { CS.$("#btnSize").focus(); CS.app.sizeMenu(); },
                KeyH: function () { CS.$("#btnHelp").focus(); CS.app.help(); }
            }[code];
            if (nav) { e.preventDefault(); nav(); return; }
        }

        //---- Display (CTRL + ALT) ----
        if (m && alt) {
            if (code === "Digit2") { e.preventDefault(); CS.panels.collapse(); return; }
            if (code === "Digit3") { e.preventDefault(); CS.tl.toggle(); return; }
            if (code === "KeyF") {
                e.preventDefault();
                var lpOpen = !CS.$("#leftPanel").classList.contains("collapsed"), tlOpen = !CS.$("#timelineWrap").classList.contains("collapsed");
                var collapse = lpOpen || tlOpen;
                CS.panels.collapse(collapse);
                CS.tl.toggle(collapse);
                return;
            }
        }

        //---- CTRL / CMD ----
        if (m && !alt) {
            switch (lower) {
                case "z": e.preventDefault(); if (sh) { CS.P.redo(); } else { CS.P.undo(); } return;
                case "y": e.preventDefault(); CS.P.redo(); return;
                case "c": if (hasSel()) { e.preventDefault(); CS.P.copySelected(); } return;
                case "x": if (hasSel()) { e.preventDefault(); CS.P.cutSelected(); } return;
                case "v": e.preventDefault(); CS.P.paste(CS.play.time); return;
                case "d": e.preventDefault(); if (hasSel()) { CS.P.duplicateSelected(); } return;
                case "a": e.preventDefault(); CS.P.selectAll(); return;
                case "g": e.preventDefault(); if (sh) { CS.P.ungroup(); } else { CS.P.group(); } return;
                case "s": e.preventDefault(); CS.app.saveNow(); return;
                case "/": e.preventDefault(); K.showDialog(); return;
                case "=": case "+": e.preventDefault(); CS.tl.zoom(1.25); return;
                case "-": case "_": e.preventDefault(); CS.tl.zoom(0.8); return;
                case "0": e.preventDefault(); CS.tl.zoomFit(); return;
                case "arrowleft": e.preventDefault(); CS.play.seek(0); return;
                case "arrowright": e.preventDefault(); CS.play.seek(CS.P.duration()); return;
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
                CS.play.toggle();
                return;
            case "Delete":
            case "Backspace":
                if (hasSel()) { e.preventDefault(); CS.P.deleteSelected(); }
                return;
            case "Escape":
                if (CS.colorPop && CS.colorPop.close) { CS.colorPop.close(); }
                CS.menu.close();
                if (hasSel()) { CS.P.deselect(); }
                return;
            case "ArrowLeft":
                e.preventDefault();
                CS.play.step(sh ? -5 : -frame());
                return;
            case "ArrowRight":
                e.preventDefault();
                CS.play.step(sh ? 5 : frame());
                return;
            case "ArrowUp":
                e.preventDefault();
                CS.tl.scrollTracks(-40);
                return;
            case "ArrowDown":
                e.preventDefault();
                CS.tl.scrollTracks(40);
                return;
            case "Home":
                e.preventDefault();
                CS.play.seek(0);
                return;
            case "End":
                e.preventDefault();
                CS.play.seek(CS.P.duration());
                return;
        }
        if (lower === "s" && !sh) {
            e.preventDefault();
            CS.P.split(CS.play.time);
            return;
        }
    }

    document.addEventListener("keydown", function (e) {
        var lower = (e.key || "").toLowerCase();
        if ((lower === "x" || lower === "z" || lower === "c") && !mod(e) && !e.altKey && !typing(e) && !CS.modal.stack.length && !CS.stage.isEditing()) {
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
        if (CS.modal.stack.some(function (m) { return m.el.classList.contains("kb-modal"); })) { return; }
        var mac = CS.isMac;
        var b = CS.el("div");
        var top = CS.el("div", { class: "prop-row", style: { justifyContent: "space-between", marginBottom: "14px" } });
        top.appendChild(CS.el("div", { class: "muted", text: "Speed up your editing with these shortcuts." }));
        var seg = CS.el("div", { class: "seg", style: { width: "200px" } });
        var cols = CS.el("div", { class: "kb-cols" });
        [["win", "Windows"], ["mac", "Mac"]].forEach(function (o) {
            var bt = CS.el("button", { class: (o[0] === "mac") === mac ? "on" : "", text: o[1] });
            bt.addEventListener("click", function () { mac = o[0] === "mac"; CS.$$("button", seg).forEach(function (x) { x.classList.toggle("on", x === bt); }); fill(); });
            seg.appendChild(bt);
        });
        top.appendChild(seg);
        b.appendChild(top);
        b.appendChild(cols);
        function chips(s) {
            return s.split(/( \+ | or |, then )/).map(function (part) {
                if (part === " + ") { return " + "; }
                if (part === " or " || part === ", then ") { return '<span class="muted">' + part + "</span>"; }
                return /^[A-Z0-9←→↑↓=\-\/ ]+$/.test(part) && part.length < 12 ? '<span class="kbd">' + CS.esc(part) + "</span>" : CS.esc(part);
            }).join("");
        }
        function fill() {
            cols.innerHTML = "";
            CS.SHORTCUT_GROUPS.forEach(function (g) {
                var d = CS.el("div");
                d.appendChild(CS.el("div", { class: "kb-group", text: g.name }));
                if (g.note) { d.appendChild(CS.el("div", { class: "kb-note", text: g.note })); }
                var t = CS.el("table", { class: "kb-table" });
                g.rows.forEach(function (r) {
                    var tr = CS.el("tr");
                    tr.appendChild(CS.el("td", { text: r[0] }));
                    tr.appendChild(CS.el("td", { html: chips(mac ? r[2] : r[1]) }));
                    t.appendChild(tr);
                });
                d.appendChild(t);
                cols.appendChild(d);
            });
        }
        fill();
        CS.modal({ title: "Keyboard shortcuts", body: b, className: "wide kb-modal" });
    };

    /* Show CMD / OPTION in tooltips on a Mac */
    K.localizeTips = function (root) {
        if (!CS.isMac) { return; }
        CS.$$("[data-keys]", root).forEach(function (el) {
            el.setAttribute("data-keys", el.getAttribute("data-keys").replace(/\bCTRL\b/g, "CMD").replace(/\bALT\b/g, "OPTION"));
        });
    };
})();

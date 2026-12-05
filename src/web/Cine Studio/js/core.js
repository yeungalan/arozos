/*
    Cine Studio - core helpers

    Namespace, event bus, DOM helpers, icon set (hand drawn SVG, 24x24
    stroke icons), time formatting, toasts, menus, tooltips, modal dialogs
    and the client of the WebAssembly worker.
*/
var CS = window.CS || {};
window.CS = CS;

CS.APP_ROOT = "user:/Cine Studio";
CS.MODULE = "Cine Studio";

/* ---------- small utilities ---------- */
CS.uid = function (prefix) {
    return (prefix || "id") + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
};
CS.clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
CS.lerp = function (a, b, t) { return a + (b - a) * t; };
CS.clone = function (o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); };
CS.esc = function (s) {
    return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
};
CS.inArozOS = function () {
    return typeof ao_module_agirun !== "undefined" && window.location.protocol !== "file:";
};
CS.isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
CS.modKey = CS.isMac ? "CMD" : "CTRL";
CS.altKey = CS.isMac ? "OPTION" : "ALT";
CS.dirOf = function (p) { var i = p.lastIndexOf("/"); return i >= 0 ? p.slice(0, i) : p; };
CS.baseName = function (p) { return String(p).split("/").pop(); };
CS.stripExt = function (n) { return String(n).replace(/\.[^.\/]+$/, ""); };
CS.extOf = function (n) { var m = /\.([^.\/]+)$/.exec(String(n)); return m ? m[1].toLowerCase() : ""; };
CS.debounce = function (fn, ms) {
    var t = null;
    return function () {
        var a = arguments, self = this;
        clearTimeout(t);
        t = setTimeout(function () { fn.apply(self, a); }, ms);
    };
};
CS.hashString = function (s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
};
CS.rand = function (seed) {
    var s = seed >>> 0 || 1;
    return function () { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
};

/* Time formats used by the UI */
CS.fmtTime = function (t, digits) {
    //0:32.64 style
    t = Math.max(0, t || 0);
    var m = Math.floor(t / 60), s = t - m * 60;
    var d = digits === undefined ? 2 : digits;
    var ss = s.toFixed(d);
    if (s < 10) { ss = "0" + ss; }
    return m + ":" + ss;
};
CS.fmtClock = function (t) {
    //0:30 style for media tiles
    t = Math.max(0, Math.round(t || 0));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    var mm = h > 0 ? String(m).padStart(2, "0") : String(m);
    return (h > 0 ? h + ":" : "") + mm + ":" + String(s).padStart(2, "0");
};
CS.fmtDur = function (t) {
    //05.00s style for selection badges
    t = Math.max(0, t || 0);
    var s = t.toFixed(2);
    if (t < 10) { s = "0" + s; }
    return s + "s";
};
CS.fmtTemplate = function (t) {
    t = Math.round(t || 0);
    return String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0");
};

/* ---------- event bus ---------- */
CS.bus = (function () {
    var handlers = {};
    return {
        on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
        off: function (ev, fn) { handlers[ev] = (handlers[ev] || []).filter(function (f) { return f !== fn; }); },
        emit: function (ev, data) {
            (handlers[ev] || []).slice().forEach(function (fn) {
                try { fn(data); } catch (e) { console.error("[Cine Studio] handler for " + ev + " failed", e); }
            });
        }
    };
})();

/* ---------- DOM helpers ---------- */
CS.$ = function (sel, root) { return (root || document).querySelector(sel); };
CS.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
CS.el = function (tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) {
        Object.keys(attrs).forEach(function (k) {
            var v = attrs[k];
            if (v === undefined || v === null || v === false) { return; }
            if (k === "class") { e.className = v; }
            else if (k === "html") { e.innerHTML = v; }
            else if (k === "text") { e.textContent = v; }
            else if (k === "style" && typeof v === "object") { Object.assign(e.style, v); }
            else if (k.indexOf("on") === 0 && typeof v === "function") { e.addEventListener(k.slice(2), v); }
            else if (k === "dataset") { Object.assign(e.dataset, v); }
            else { e.setAttribute(k, v === true ? "" : v); }
        });
    }
    (children || []).forEach(function (c) {
        if (c === null || c === undefined || c === false) { return; }
        e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return e;
};

/* ---------- icons ---------- */
CS.ICONS = {
    "apps": '<circle cx="5" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="19" cy="5" r="1.4" fill="currentColor"/><circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="12" r="1.4" fill="currentColor"/><circle cx="5" cy="19" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/><circle cx="19" cy="19" r="1.4" fill="currentColor"/>',
    "caret-down": '<path d="M7 9.5l5 5 5-5z" fill="currentColor" stroke="none"/>',
    "chevron-down": '<path d="M6 9l6 6 6-6"/>',
    "chevron-up": '<path d="M6 15l6-6 6 6"/>',
    "chevron-right": '<path d="M9 6l6 6-6 6"/>',
    "chevron-left": '<path d="M15 6l-6 6 6 6"/>',
    "arrow-left": '<path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/>',
    "arrow-trend": '<path d="M4 17l6-6 4 4 6-7"/><path d="M15 8h5v5"/>',
    "cloud-off": '<path d="M7 18h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.3 9.2 4.5 4.5 0 0 0 7 18z"/><path d="M3 3l18 18"/>',
    "cloud-check": '<path d="M7 18h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.3 9.2 4.5 4.5 0 0 0 7 18z"/><path d="M9.5 13.5l2 2 3.5-4"/>',
    "cloud-sync": '<path d="M7 18h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.3 9.2 4.5 4.5 0 0 0 7 18z"/><path d="M10 13a2.5 2.5 0 0 1 4.3-1.2M14 15a2.5 2.5 0 0 1-4.3 1.2"/>',
    "keyboard": '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h1M9 10h1M12 10h1M15 10h1M18 10h0.5M7 14h10"/>',
    "link": '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    "gear": '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    "help": '<path d="M9.2 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5"/><circle cx="12" cy="18" r="0.6" fill="currentColor"/>',
    "nav-media": '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    "nav-media-fill": '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" fill="currentColor"/>',
    "nav-record": '<rect x="3" y="7" width="12" height="10" rx="2"/><path d="M15 10.5l5.5-3v9l-5.5-3"/>',
    "nav-record-fill": '<rect x="3" y="7" width="12" height="10" rx="2" fill="currentColor"/><path d="M15 10.5l5.5-3v9l-5.5-3z" fill="currentColor"/>',
    "nav-library": '<rect x="4" y="8" width="12" height="12" rx="2"/><path d="M8 4.5h9.5a2 2 0 0 1 2 2V16"/><circle cx="8.5" cy="12.5" r="1.3"/><path d="M5 18l4-3.5 3 2.5 4-3"/>',
    "nav-library-fill": '<rect x="4" y="8" width="12" height="12" rx="2" fill="currentColor"/><path d="M8 4.5h9.5a2 2 0 0 1 2 2V16"/>',
    "nav-templates": '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
    "nav-templates-fill": '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5" fill="currentColor"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" fill="currentColor"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" fill="currentColor"/>',
    "nav-text": '<path d="M5 5h14M12 5v15M9 20h6"/>',
    "nav-transitions": '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 5L20.5 19" /><path d="M12 5v14" stroke-dasharray="2 2"/>',
    "nav-transitions-fill": '<path d="M5.5 5h15v12a2 2 0 0 1-2 2H3.5V7a2 2 0 0 1 2-2z" fill="currentColor" opacity="0.4"/><path d="M3.5 5h9l-9 14z" fill="currentColor"/>',
    "panel-collapse": '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M9 5v14"/><path d="M15 10l-2 2 2 2"/>',
    "panel-collapse-right": '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M15 5v14"/><path d="M9 10l2 2-2 2"/>',
    "undo": '<path d="M9 14l-5-5 5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    "redo": '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    "size": '<path d="M7 3v14h14"/><path d="M3 7h14v14"/>',
    "background": '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M8.5 16l3.5-4 3.5 4"/><circle cx="16.5" cy="8.5" r="1.3"/><path d="M3.5 13l3-3 2 2"/>',
    "frame-fit": '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9 9l-2-2M15 9l2-2M9 15l-2 2M15 15l2 2"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
    "share-people": '<circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.3"/><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5"/>',
    "export": '<path d="M12 15V4"/><path d="M7.5 8.5L12 4l4.5 4.5"/><path d="M5 20h14"/>',
    "captions": '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10.2a2.5 2.5 0 1 0 0 3.6M17 10.2a2.5 2.5 0 1 0 0 3.6"/>',
    "captions-fill": '<rect x="3" y="5" width="18" height="14" rx="3" fill="currentColor"/><path d="M10.5 10.2a2.5 2.5 0 1 0 0 3.6M17 10.2a2.5 2.5 0 1 0 0 3.6" stroke="#090811"/>',
    "audio": '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    "audio-mute": '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M16 10l5 5M21 10l-5 5"/>',
    "fade": '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>',
    "filters": '<circle cx="9" cy="9.5" r="5"/><circle cx="15" cy="9.5" r="5"/><circle cx="12" cy="14.5" r="5"/>',
    "effects": '<path d="M4 20L15 9"/><path d="M14 6l1-2.5L16 6l2.5 1L16 8l-1 2.5L14 8l-2.5-1z"/><path d="M19 12.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6zM8 4l.5 1.2L9.7 5.7 8.5 6.2 8 7.4 7.5 6.2 6.3 5.7 7.5 5.2z"/>',
    "adjust": '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 0 0 17z" fill="currentColor"/>',
    "speed": '<path d="M4.2 17a8.5 8.5 0 1 1 15.6 0"/><path d="M12 13l4-5"/><circle cx="12" cy="13.5" r="1.2" fill="currentColor"/>',
    "animate": '<rect x="2.5" y="7" width="19" height="10" rx="5"/><circle cx="16.5" cy="12" r="3.2" fill="currentColor"/>',
    "shape": '<circle cx="9" cy="9" r="5"/><rect x="10" y="10" width="10" height="10" rx="1.5"/>',
    "text-t": '<path d="M5 5h14M12 5v14"/>',
    "tts": '<circle cx="9" cy="8" r="3.3"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><path d="M17 6a5 5 0 0 1 0 7M19.5 3.8a8 8 0 0 1 0 11.4"/>',
    "transition": '<rect x="3" y="6" width="8" height="12" rx="1.5"/><rect x="13" y="6" width="8" height="12" rx="1.5"/><path d="M9 12h6M13 10l2 2-2 2"/>',
    "skip-start": '<path d="M6 5v14"/><path d="M18 5.5L9 12l9 6.5z"/>',
    "back5": '<path d="M5.5 8.5A7.5 7.5 0 1 1 4.5 13"/><path d="M5 4v4.7h4.7"/><text x="12" y="16" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial">5</text>',
    "fwd5": '<path d="M18.5 8.5A7.5 7.5 0 1 0 19.5 13"/><path d="M19 4v4.7h-4.7"/><text x="12" y="16" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial">5</text>',
    "play": '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    "pause": '<rect x="7" y="5.5" width="3.3" height="13" rx="1" fill="currentColor" stroke="none"/><rect x="13.7" y="5.5" width="3.3" height="13" rx="1" fill="currentColor" stroke="none"/>',
    "fullscreen": '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    "zoom-in": '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20M8 10.5h5M10.5 8v5"/>',
    "zoom-out": '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20M8 10.5h5"/>',
    "zoom-fit": '<path d="M3 12h18M6.5 8.5L3 12l3.5 3.5M17.5 8.5L21 12l-3.5 3.5M3 6v12M21 6v12"/>',
    "timeline-toggle": '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 13h17M9 13v6M14 13v6"/>',
    "scissors": '<circle cx="6.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M8.3 15.7L17 4M15.7 15.7L7 4"/>',
    "magic": '<path d="M4.5 19.5l9-9"/><path d="M15.5 3.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9zM19.5 10l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5zM8.5 4l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5z"/>',
    "trash": '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/><path d="M10 11v5.5M14 11v5.5"/>',
    "plus": '<path d="M12 5v14M5 12h14"/>',
    "check": '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    "check-circle": '<circle cx="12" cy="12" r="9" fill="currentColor" stroke="none"/><path d="M7.5 12.5l3 3 6-6.5" stroke="#13121b" stroke-width="2"/>',
    "close": '<path d="M6 6l12 12M18 6L6 18"/>',
    "search": '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
    "filter": '<path d="M4 6h16M7 12h10M10 18h4"/>',
    "sort": '<path d="M7 4v16M4 17l3 3 3-3M17 20V4M14 7l3-3 3 3"/>',
    "crop": '<path d="M6 2.5V18h15.5"/><path d="M2.5 6H18v15.5"/>',
    "corners": '<path d="M4 20v-8a8 8 0 0 1 8-8h8"/>',
    "corner-square": '<rect x="5" y="5" width="14" height="14"/>',
    "corner-round": '<rect x="5" y="5" width="14" height="14" rx="4"/>',
    "corner-circle": '<circle cx="12" cy="12" r="7.5"/>',
    "more": '<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
    "pencil": '<path d="M4 20l1-4.5L15.5 5a2 2 0 0 1 2.9 0l.6.6a2 2 0 0 1 0 2.9L8.5 19z"/><path d="M13.5 7l3.5 3.5"/>',
    "align": '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
    "align-left": '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
    "align-center": '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
    "align-right": '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
    "bold": '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
    "italic": '<path d="M10 5h8M6 19h8M14 5l-4 14"/>',
    "eyedropper": '<path d="M14.5 5.5l4 4M17 3.5a2.1 2.1 0 0 1 3 3l-2.5 2.5-3-3z"/><path d="M15 8L6 17l-1 3 3-1 9-9"/>',
    "info": '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.6" fill="currentColor"/>',
    "reset": '<path d="M5 12a7 7 0 1 0 2-5"/><path d="M4 4v4h4"/>',
    "rotate": '<path d="M19 12a7 7 0 1 1-2.1-5"/><path d="M19.5 4v4h-4"/>',
    "music": '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    "image": '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5-5 4 4 3-3 4 4"/>',
    "video": '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.5l5-3v9l-5-3"/>',
    "mic": '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    "mic-off": '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M4 4l16 16"/>',
    "camera": '<rect x="3" y="6" width="13" height="12" rx="2" fill="currentColor"/><path d="M16 10.5l5-3v9l-5-3z" fill="currentColor"/>',
    "camera-off": '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.5l5-3v9l-5-3M3 3l18 18"/>',
    "screen": '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
    "script": '<path d="M6 3.5h9l3.5 3.5v13.5H6z"/><path d="M9 10h6M9 13.5h6M9 17h4"/>',
    "upload": '<path d="M12 16V4"/><path d="M7.5 8.5L12 4l4.5 4.5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/>',
    "folder-open": '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h6a2 2 0 0 1 2 2v1.3"/><path d="M3.5 18.5l2.5-7.5h15l-2.5 7.5z"/>',
    "download": '<path d="M12 4v12"/><path d="M7.5 11.5L12 16l4.5-4.5"/><path d="M4 20h16"/>',
    "copy": '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
    "cut": '<circle cx="6.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M8.3 15.7L17 4M15.7 15.7L7 4"/>',
    "paste": '<rect x="5" y="4.5" width="14" height="16" rx="2"/><path d="M9 4.5V3h6v1.5M9 10h6M9 14h6"/>',
    "duplicate": '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M14 11v6M11 14h6M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
    "group": '<rect x="3.5" y="3.5" width="17" height="17" rx="2" stroke-dasharray="3 2"/><rect x="7" y="7" width="6" height="6" rx="1"/><rect x="11" y="11" width="6" height="6" rx="1"/>',
    "ungroup": '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
    "detach": '<path d="M4 9.5v5h3L11 18V6L7 9.5z"/><path d="M14 8l6 8M20 8l-6 8"/>',
    "lock": '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    "flip-h": '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 6L3 18h6zM15 6l6 12h-6z"/>',
    "flip-v": '<path d="M3 12h18" stroke-dasharray="2 2"/><path d="M6 9L18 3v6zM6 15l12 6v-6z"/>',
    "bring-front": '<rect x="9" y="9" width="11" height="11" rx="1.5" fill="currentColor"/><path d="M15 9V5.5A1.5 1.5 0 0 0 13.5 4h-8A1.5 1.5 0 0 0 4 5.5v8A1.5 1.5 0 0 0 5.5 15H9"/>',
    "send-back": '<rect x="4" y="4" width="11" height="11" rx="1.5" fill="currentColor"/><path d="M15 9h3.5A1.5 1.5 0 0 1 20 10.5v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 9 18.5V15"/>',
    "no": '<circle cx="12" cy="12" r="7.5"/><path d="M6.7 6.7l10.6 10.6"/>',
    "fill-only": '<path d="M7 4h10l-1 2.5h-8zM8 6.5h8V19a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 8 19z" fill="currentColor" stroke="none"/><path d="M12 9.5v8"/>',
    "outline-only": '<path d="M7 4h10M8 6.5h8V19a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 8 19z"/>',
    "fill-outline": '<circle cx="12" cy="12" r="8"/><path d="M8.5 8h7M12 8v8.5" stroke-width="2"/>',
    "palette": '<path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.2 0 1.6-.9 1.2-1.8-.5-1-.1-2.2 1.2-2.2H17a3.5 3.5 0 0 0 3.5-3.5c0-5-3.8-9.5-8.5-9.5z"/><circle cx="8" cy="10" r="1.1" fill="currentColor"/><circle cx="12" cy="7.5" r="1.1" fill="currentColor"/><circle cx="16" cy="10" r="1.1" fill="currentColor"/>',
    "record-dot": '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
    "stop": '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
    "wand-gap": '<path d="M4 6h5M15 6h5M4 12h5M15 12h5M4 18h5M15 18h5"/><path d="M10.5 5l3 3-3 3 3 3-3 3"/>',
    "silence": '<path d="M3 12h2l1.5-4 2 8 1.5-4H12"/><path d="M14 12h7" stroke-dasharray="1.5 2"/>',
    "magnet": '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/><path d="M6 8h4M14 8h4"/>',
    "sparkle": '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    "volume": '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6"/>',
    "drag": '<circle cx="9" cy="6" r="1.2" fill="currentColor"/><circle cx="15" cy="6" r="1.2" fill="currentColor"/><circle cx="9" cy="12" r="1.2" fill="currentColor"/><circle cx="15" cy="12" r="1.2" fill="currentColor"/><circle cx="9" cy="18" r="1.2" fill="currentColor"/><circle cx="15" cy="18" r="1.2" fill="currentColor"/>',
    "hand": '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V5.5a1.5 1.5 0 0 1 3 0V13M17 9.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.8-2.4L4.5 15a1.6 1.6 0 0 1 2.5-2L8 14"/>'
};
CS.icon = function (name, cls) {
    var body = CS.ICONS[name] || CS.ICONS["sparkle"];
    return '<svg class="ic ' + (cls || "") + '" viewBox="0 0 24 24" aria-hidden="true">' + body + "</svg>";
};
CS.renderIcons = function (root) {
    CS.$$("[data-icon]", root).forEach(function (e) {
        e.innerHTML = CS.icon(e.getAttribute("data-icon"), e.getAttribute("data-icon-class") || "");
    });
};

/* ---------- toasts ---------- */
CS.toast = function (msg, opts) {
    opts = opts || {};
    var host = CS.$("#toasts");
    if (!host) { return null; }
    var t = CS.el("div", { class: "toast" + (opts.kind ? " " + opts.kind : "") });
    t.appendChild(CS.el("span", { class: "toast-text", text: msg }));
    if (opts.spinner) { t.appendChild(CS.el("span", { class: "spinner small" })); }
    if (opts.action) {
        t.appendChild(CS.el("button", { class: "toast-action", text: opts.action.label, onclick: function () { opts.action.fn(); t.remove(); } }));
    }
    t.appendChild(CS.el("button", { class: "toast-close", html: CS.icon("close"), onclick: function () { t.remove(); } }));
    host.appendChild(t);
    if (opts.sticky !== true) {
        setTimeout(function () { t.classList.add("leaving"); setTimeout(function () { t.remove(); }, 300); }, opts.time || 3200);
    }
    return {
        el: t,
        set: function (m) { t.querySelector(".toast-text").textContent = m; },
        close: function () { t.remove(); }
    };
};

/* ---------- tooltip ---------- */
(function () {
    var tip = null, timer = null;
    function show(target) {
        var label = target.getAttribute("data-tip");
        if (!label) { return; }
        var keys = target.getAttribute("data-keys");
        if (!tip) { tip = CS.el("div", { id: "tooltip" }); document.body.appendChild(tip); }
        tip.innerHTML = CS.esc(label) + (keys ? ' <span class="kbd">' + CS.esc(keys) + "</span>" : "");
        tip.style.display = "block";
        var r = target.getBoundingClientRect(), tr = tip.getBoundingClientRect();
        var pos = target.getAttribute("data-tip-pos") || "top";
        var x = r.left + r.width / 2 - tr.width / 2, y = r.top - tr.height - 8;
        if (pos === "bottom" || y < 4) { y = r.bottom + 8; }
        if (pos === "left") { x = r.left - tr.width - 8; y = r.top + r.height / 2 - tr.height / 2; }
        if (pos === "right") { x = r.right + 8; y = r.top + r.height / 2 - tr.height / 2; }
        tip.style.left = CS.clamp(x, 4, window.innerWidth - tr.width - 4) + "px";
        tip.style.top = CS.clamp(y, 4, window.innerHeight - tr.height - 4) + "px";
    }
    function hide() { clearTimeout(timer); if (tip) { tip.style.display = "none"; } }
    document.addEventListener("mouseover", function (ev) {
        var t = ev.target.closest && ev.target.closest("[data-tip]");
        clearTimeout(timer);
        if (!t) { hide(); return; }
        timer = setTimeout(function () { show(t); }, 450);
    });
    document.addEventListener("mousedown", hide);
    CS.hideTip = hide;
})();

/* ---------- popup menus ---------- */
CS.menu = (function () {
    var open = null;
    function close() {
        if (open) { open.remove(); open = null; }
        document.removeEventListener("mousedown", outside, true);
    }
    function outside(ev) { if (open && !open.contains(ev.target)) { close(); } }
    function show(items, x, y, opts) {
        close();
        opts = opts || {};
        var m = CS.el("div", { class: "popmenu" + (opts.className ? " " + opts.className : "") });
        items.forEach(function (it) {
            if (!it) { return; }
            if (it === "-") { m.appendChild(CS.el("div", { class: "pm-sep" })); return; }
            if (it.header) { m.appendChild(CS.el("div", { class: "pm-header", text: it.header })); return; }
            var row = CS.el("button", { class: "pm-item" + (it.disabled ? " disabled" : "") + (it.checked ? " checked" : "") });
            row.appendChild(CS.el("span", { class: "pm-check", html: it.checked ? CS.icon("check") : "" }));
            if (it.icon) { row.appendChild(CS.el("span", { class: "pm-icon", html: CS.icon(it.icon) })); }
            var lab = CS.el("span", { class: "pm-label" });
            lab.appendChild(CS.el("span", { class: "pm-main", text: it.label }));
            if (it.sub) { lab.appendChild(CS.el("span", { class: "pm-sub", text: it.sub })); }
            row.appendChild(lab);
            if (it.keys) { row.appendChild(CS.el("span", { class: "pm-keys", text: it.keys })); }
            row.addEventListener("click", function (ev) {
                ev.stopPropagation();
                if (it.disabled) { return; }
                close();
                if (it.action) { it.action(); }
            });
            m.appendChild(row);
        });
        document.body.appendChild(m);
        var r = m.getBoundingClientRect();
        m.style.left = CS.clamp(x, 4, window.innerWidth - r.width - 4) + "px";
        m.style.top = (y + r.height > window.innerHeight - 4 ? Math.max(4, y - r.height) : y) + "px";
        open = m;
        setTimeout(function () { document.addEventListener("mousedown", outside, true); }, 0);
        return m;
    }
    function at(el, items, opts) {
        var r = el.getBoundingClientRect();
        opts = opts || {};
        return show(items, opts.alignRight ? r.right - 220 : r.left, r.bottom + 4, opts);
    }
    return { show: show, at: at, close: close };
})();

/* ---------- modal dialogs ---------- */
CS.modal = function (opts) {
    var back = CS.el("div", { class: "modal-back" + (opts.blur ? " blur" : "") });
    var box = CS.el("div", { class: "modal " + (opts.className || "") });
    if (opts.width) { box.style.width = opts.width + "px"; }
    if (opts.title) {
        var head = CS.el("div", { class: "modal-head" });
        head.appendChild(CS.el("div", { class: "modal-title", text: opts.title }));
        if (opts.closable !== false) {
            head.appendChild(CS.el("button", { class: "icon-btn modal-x", html: CS.icon("close"), "aria-label": "Close", onclick: function () { api.close(); } }));
        }
        box.appendChild(head);
    }
    var body = CS.el("div", { class: "modal-body" });
    if (typeof opts.body === "string") { body.innerHTML = opts.body; } else if (opts.body) { body.appendChild(opts.body); }
    box.appendChild(body);
    if (opts.buttons && opts.buttons.length) {
        var foot = CS.el("div", { class: "modal-foot" });
        opts.buttons.forEach(function (b) {
            foot.appendChild(CS.el("button", {
                class: "btn " + (b.kind || "secondary"), html: (b.icon ? CS.icon(b.icon) : "") + CS.esc(b.label),
                onclick: function () { var keep = b.action ? b.action(api) : false; if (keep !== true) { api.close(); } }
            }));
        });
        box.appendChild(foot);
    }
    back.appendChild(box);
    back.addEventListener("mousedown", function (ev) {
        if (ev.target === back && opts.closable !== false && opts.backdropClose !== false) { api.close(); }
    });
    document.body.appendChild(back);
    var api = {
        el: box, body: body,
        close: function () {
            if (!back.parentNode) { return; }
            back.remove();
            if (opts.onClose) { opts.onClose(); }
        }
    };
    CS.modal.stack.push(api);
    var origClose = api.close;
    api.close = function () { CS.modal.stack = CS.modal.stack.filter(function (m) { return m !== api; }); origClose(); };
    var first = box.querySelector("input, textarea, select");
    if (first && opts.focus !== false) { setTimeout(function () { first.focus(); }, 30); }
    return api;
};
CS.modal.stack = [];
CS.prompt = function (title, value, okLabel, cb) {
    var input = CS.el("input", { class: "text-input", type: "text", value: value || "" });
    var m = CS.modal({
        title: title, body: input, width: 380,
        buttons: [{ label: "Cancel" }, { label: okLabel || "OK", kind: "primary", action: function () { cb(input.value); } }]
    });
    input.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") { cb(input.value); m.close(); }
    });
    input.select();
    return m;
};
CS.confirm = function (title, text, okLabel, cb, kind) {
    return CS.modal({
        title: title, body: CS.el("p", { class: "modal-text", text: text }), width: 420,
        buttons: [{ label: "Cancel" }, { label: okLabel || "OK", kind: kind || "primary", action: cb }]
    });
};

/* ---------- WebAssembly worker client ---------- */
CS.wasm = (function () {
    var worker = null, seq = 0, pending = {}, failed = false;
    function start() {
        if (worker || failed) { return; }
        try {
            worker = new Worker("wasm/worker.js");
            worker.onmessage = function (ev) {
                var m = ev.data, p = pending[m.id];
                if (!p) { return; }
                delete pending[m.id];
                if (m.error) { p.reject(new Error(m.error)); } else { p.resolve(m.result); }
            };
            worker.onerror = function (e) {
                console.error("[Cine Studio] WebAssembly worker failed", e);
                failed = true;
                Object.keys(pending).forEach(function (k) { pending[k].reject(new Error("WebAssembly worker failed")); });
                pending = {};
            };
        } catch (e) {
            failed = true;
        }
    }
    function call(op, args, transfer) {
        start();
        if (failed) { return Promise.reject(new Error("WebAssembly is not available")); }
        return new Promise(function (resolve, reject) {
            var id = ++seq;
            pending[id] = { resolve: resolve, reject: reject };
            worker.postMessage({ id: id, op: op, args: args || {} }, transfer || []);
        });
    }
    return {
        call: call,
        available: function () { return !failed && typeof Worker !== "undefined" && typeof WebAssembly !== "undefined"; },
        //Float32Array helpers: the worker takes ArrayBuffers
        peaks: function (f32, buckets) {
            var copy = f32.slice();
            return call("peaks", { samples: copy.buffer, buckets: buckets }, [copy.buffer]).then(function (b) { return new Float32Array(b); });
        },
        denoise: function (f32, strength) {
            var copy = f32.slice();
            return call("denoise", { samples: copy.buffer, strength: strength }, [copy.buffer]).then(function (b) { return new Float32Array(b); });
        },
        silence: function (f32, sr, threshold, minDur) {
            var copy = f32.slice();
            return call("silence", { samples: copy.buffer, sampleRate: sr, threshold: threshold, minDur: minDur }, [copy.buffer]);
        },
        tts: function (text, voice, rate, pitch) {
            return call("tts", { text: text, voice: voice, rate: rate, pitch: pitch }).then(function (r) {
                return { samples: new Float32Array(r.samples), sampleRate: r.sampleRate };
            });
        }
    };
})();

/* ---------- ArozOS bridge ---------- */
CS.agi = function (action, data) {
    data = Object.assign({ action: action }, data || {});
    return new Promise(function (resolve, reject) {
        if (!CS.inArozOS()) { reject(new Error("Not running inside ArozOS")); return; }
        ao_module_agirun(CS.MODULE + "/backend/project.js", data, function (resp) {
            var r = resp;
            if (typeof r === "string") { try { r = JSON.parse(r); } catch (e) { r = { ok: false, error: resp }; } }
            if (r && r.ok) { resolve(r); } else { reject(new Error((r && r.error) || "Request failed")); }
        }, function (xhr) { reject(new Error("Request failed (" + (xhr && xhr.status) + ")")); });
    });
};
CS.mediaURL = function (vpath) { return "../media?file=" + encodeURIComponent(vpath); };
CS.upload = function (blob, filename, dir, onProgress) {
    return new Promise(function (resolve, reject) {
        if (!CS.inArozOS() || typeof ao_module_uploadFile === "undefined") { reject(new Error("Uploads need ArozOS")); return; }
        var file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
        ao_module_uploadFile(file, dir, function () { resolve(dir + "/" + filename); }, onProgress, function (code) {
            reject(new Error("Upload failed (" + code + ")"));
        });
    });
};
CS.download = function (blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = CS.el("a", { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 2000);
};

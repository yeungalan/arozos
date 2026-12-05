/*
    Cine Studio - catalogues

    Shapes (drawn as SVG paths in a 100 x 100 box), filters, effects,
    transitions, text animations, text and title styles, aspect ratios,
    the content library (generated backgrounds, overlays, stickers,
    annotations, music and sound effects) and templates. Everything is
    generated in the browser, so the app works offline.
*/
(function () {
    /* ---------- aspect ratios ---------- */
    CS.ASPECTS = [
        { id: "16:9", name: "Wide", sub: "YouTube and streaming sites", w: 1920, h: 1080 },
        { id: "9:16", name: "Vertical", sub: "Short videos and stories", w: 1080, h: 1920 },
        { id: "1:1", name: "Square", sub: "Social media posts", w: 1080, h: 1080 },
        { id: "4:3", name: "Classic", sub: "", w: 1440, h: 1080 },
        { id: "4:5", name: "Social", sub: "", w: 1080, h: 1350 },
        { id: "21:9", name: "Cinema", sub: "", w: 2520, h: 1080 },
        { id: "2:3", name: "Portrait", sub: "", w: 1080, h: 1620 }
    ];
    CS.aspect = function (id) {
        return CS.ASPECTS.filter(function (a) { return a.id === id; })[0] || CS.ASPECTS[0];
    };

    /* ---------- shape geometry helpers ---------- */
    function f(n) { return Math.round(n * 100) / 100; }
    function pts(points) {
        return "M" + points.map(function (p) { return f(p[0]) + " " + f(p[1]); }).join("L") + "Z";
    }
    function regular(n, rot, r, cx, cy) {
        var out = [];
        r = r || 48; cx = cx === undefined ? 50 : cx; cy = cy === undefined ? 50 : cy;
        for (var i = 0; i < n; i++) {
            var a = (rot || -90) * Math.PI / 180 + i * 2 * Math.PI / n;
            out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
        return out;
    }
    function star(n, inner, rot) {
        var out = [];
        for (var i = 0; i < n * 2; i++) {
            var r = i % 2 === 0 ? 48 : 48 * inner;
            var a = (rot || -90) * Math.PI / 180 + i * Math.PI / n;
            out.push([50 + r * Math.cos(a), 50 + r * Math.sin(a)]);
        }
        return out;
    }
    function rounded(points, radius) {
        //Polygon with rounded corners (quadratic curves at each vertex)
        var n = points.length, d = "";
        for (var i = 0; i < n; i++) {
            var p0 = points[(i - 1 + n) % n], p1 = points[i], p2 = points[(i + 1) % n];
            var l1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
            var r = Math.min(radius, l1 / 2, l2 / 2);
            var a = [p1[0] + (p0[0] - p1[0]) * r / l1, p1[1] + (p0[1] - p1[1]) * r / l1];
            var b = [p1[0] + (p2[0] - p1[0]) * r / l2, p1[1] + (p2[1] - p1[1]) * r / l2];
            d += (i === 0 ? "M" : "L") + f(a[0]) + " " + f(a[1]) + "Q" + f(p1[0]) + " " + f(p1[1]) + " " + f(b[0]) + " " + f(b[1]);
        }
        return d + "Z";
    }
    function ellipse(cx, cy, rx, ry) {
        return "M" + (cx - rx) + " " + cy + "A" + rx + " " + ry + " 0 1 0 " + (cx + rx) + " " + cy + "A" + rx + " " + ry + " 0 1 0 " + (cx - rx) + " " + cy + "Z";
    }
    function rect(x, y, w, h, r) {
        if (!r) { return "M" + x + " " + y + "H" + (x + w) + "V" + (y + h) + "H" + x + "Z"; }
        return "M" + (x + r) + " " + y + "H" + (x + w - r) + "Q" + (x + w) + " " + y + " " + (x + w) + " " + (y + r) + "V" + (y + h - r) +
            "Q" + (x + w) + " " + (y + h) + " " + (x + w - r) + " " + (y + h) + "H" + (x + r) + "Q" + x + " " + (y + h) + " " + x + " " + (y + h - r) +
            "V" + (y + r) + "Q" + x + " " + y + " " + (x + r) + " " + y + "Z";
    }
    function blob(seed, k, amp) {
        //Smooth closed curve through jittered points on a circle
        var rnd = CS.rand(seed), p = [];
        for (var i = 0; i < k; i++) {
            var a = i / k * Math.PI * 2, r = 48 - amp * rnd();
            p.push([50 + r * Math.cos(a), 50 + r * Math.sin(a)]);
        }
        var d = "";
        for (var j = 0; j < k; j++) {
            var c = p[j], nx = p[(j + 1) % k];
            var m = [(c[0] + nx[0]) / 2, (c[1] + nx[1]) / 2];
            if (j === 0) { var pv = p[k - 1]; d += "M" + f((pv[0] + c[0]) / 2) + " " + f((pv[1] + c[1]) / 2); }
            d += "Q" + f(c[0]) + " " + f(c[1]) + " " + f(m[0]) + " " + f(m[1]);
        }
        return d + "Z";
    }
    function sketch(seed, kind) {
        //Hand drawn strokes: slightly wobbly, drawn twice
        var rnd = CS.rand(seed), d = "";
        function j() { return (rnd() - 0.5) * 4; }
        if (kind === "circle" || kind === "oval") {
            var ry = kind === "oval" ? 30 : 44;
            for (var pass = 0; pass < 2; pass++) {
                for (var i = 0; i <= 24; i++) {
                    var a = i / 24 * Math.PI * 2 + pass * 0.3;
                    var r = 44 + j();
                    d += (i === 0 ? "M" : "L") + f(50 + r * Math.cos(a)) + " " + f(50 + (r * ry / 44) * Math.sin(a));
                }
            }
            return d;
        }
        if (kind === "underline") { return "M4 " + (55 + j()) + "Q50 " + (45 + j()) + " 96 " + (52 + j()) + "M10 " + (62 + j()) + "Q55 " + (54 + j()) + " 90 " + (60 + j()); }
        if (kind === "wave") { return "M2 50Q14 30 26 50T50 50T74 50T98 50"; }
        if (kind === "zigzag") { return "M2 60L14 40L26 60L38 40L50 60L62 40L74 60L86 40L98 60"; }
        if (kind === "arrow") { return "M8 70Q40 " + (40 + j()) + " 88 36M70 26L90 35L76 52"; }
        if (kind === "curl") { return "M6 76C30 76 40 20 60 30S60 70 80 60S92 30 96 24M84 18L97 23L90 36"; }
        if (kind === "heart") { return "M50 86C10 60 6 30 26 20S50 30 50 34C52 28 62 12 78 20S92 60 50 86Z"; }
        if (kind === "star") { return pts(star(5, 0.45)).replace(/(\d+\.?\d*)/g, function (m) { return f(parseFloat(m) + j() * 0.5); }); }
        if (kind === "cross") { return "M15 15L85 85M85 15L15 85"; }
        if (kind === "check") { return "M10 55L38 82L92 18"; }
        if (kind === "box") { return "M8 10L92 8L94 90L6 92Z"; }
        if (kind === "spark") { return "M50 4V30M50 70V96M4 50H30M70 50H96M18 18L34 34M66 66L82 82M82 18L66 34M34 66L18 82"; }
        return "M10 50H90";
    }

    var S = [];
    function add(coll, name, path, opts) {
        var o = opts || {};
        S.push({ id: coll.toLowerCase().replace(/\s+/g, "-") + "-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name: name, collection: coll, path: path, mode: o.mode || "fill", evenodd: !!o.evenodd, aspect: o.aspect || 1, tags: o.tags || "" });
    }
    var heart = "M50 88C18 66 4 46 4 30A22 22 0 0 1 50 18A22 22 0 0 1 96 30C96 46 82 66 50 88Z";
    var basic = [
        ["Square", rect(2, 2, 96, 96)], ["Rectangle", rect(2, 22, 96, 56), 1.75], ["Circle", ellipse(50, 50, 48, 48)],
        ["Triangle", pts([[50, 4], [96, 92], [4, 92]])], ["Right triangle", pts([[4, 96], [96, 96], [96, 4]])],
        ["Diamond", pts([[50, 2], [98, 50], [50, 98], [2, 50]])], ["Pentagon", pts(regular(5))], ["Hexagon", pts(regular(6, 0))],
        ["Heptagon", pts(regular(7))], ["Octagon", pts(regular(8, 22.5))], ["Oval", ellipse(50, 50, 48, 32), 1.5],
        ["Semicircle", "M2 75A48 48 0 0 1 98 75Z", 2], ["Quarter circle", "M4 96V4A92 92 0 0 1 96 96Z"],
        ["Parallelogram", pts([[22, 20], [98, 20], [78, 80], [2, 80]]), 1.6], ["Trapezoid", pts([[24, 20], [76, 20], [98, 80], [2, 80]]), 1.6],
        ["Plus", pts([[36, 2], [64, 2], [64, 36], [98, 36], [98, 64], [64, 64], [64, 98], [36, 98], [36, 64], [2, 64], [2, 36], [36, 36]])],
        ["Star", pts(star(5, 0.42))], ["Heart", heart], ["Ring", ellipse(50, 50, 48, 48) + ellipse(50, 50, 30, 30), 1, true],
        ["Moon", "M64 4A46 46 0 1 0 96 64A36 36 0 1 1 64 4Z"], ["Line", rect(0, 44, 100, 12), 4],
        ["Pill", rect(2, 30, 96, 40, 20), 2.2], ["Arch", "M6 96V50A44 44 0 0 1 94 50V96Z"], ["Lightning", pts([[58, 2], [14, 58], [46, 58], [36, 98], [86, 38], [54, 38], [66, 2]])],
        ["Drop", "M50 2C66 30 86 46 86 64A36 36 0 0 1 14 64C14 46 34 30 50 2Z"], ["Shield", "M50 2L92 16V48C92 74 72 90 50 98C28 90 8 74 8 48V16Z"],
        ["Cross", pts([[20, 4], [50, 34], [80, 4], [96, 20], [66, 50], [96, 80], [80, 96], [50, 66], [20, 96], [4, 80], [34, 50], [4, 20]])],
        ["Cylinder", "M10 18A40 12 0 0 1 90 18V82A40 12 0 0 1 10 82Z"], ["Speech bubble", rect(2, 4, 96, 70, 10) + "M24 72L18 96L44 72Z"],
        ["Banner", pts([[2, 24], [98, 24], [86, 50], [98, 76], [2, 76], [14, 50]]), 2]
    ];
    basic.forEach(function (b) { add("Basic", b[0], b[1], { aspect: typeof b[2] === "number" ? b[2] : 1, evenodd: b[3] === true || b[2] === true }); });
    basic.slice(0, 22).forEach(function (b) { add("Outline", b[0] + " outline", b[1], { mode: "outline", aspect: typeof b[2] === "number" ? b[2] : 1, evenodd: b[3] === true || b[2] === true }); });
    [["Rounded square", rect(2, 2, 96, 96, 16)], ["Squircle", rect(2, 2, 96, 96, 34)], ["Rounded rectangle", rect(2, 22, 96, 56, 14), 1.75],
        ["Capsule", rect(2, 24, 96, 52, 26), 1.9], ["Rounded triangle", rounded([[50, 4], [96, 92], [4, 92]], 14)],
        ["Rounded right triangle", rounded([[4, 96], [96, 96], [96, 4]], 12)], ["Rounded diamond", rounded([[50, 2], [98, 50], [50, 98], [2, 50]], 14)],
        ["Rounded pentagon", rounded(regular(5), 12)], ["Rounded hexagon", rounded(regular(6, 0), 12)], ["Rounded octagon", rounded(regular(8, 22.5), 10)],
        ["Rounded star", rounded(star(5, 0.48), 6)], ["Rounded plus", rounded([[36, 2], [64, 2], [64, 36], [98, 36], [98, 64], [64, 64], [64, 98], [36, 98], [36, 64], [2, 64], [2, 36], [36, 36]], 8)],
        ["Rounded parallelogram", rounded([[22, 20], [98, 20], [78, 80], [2, 80]], 10), 1.6], ["Rounded banner", rounded([[2, 24], [98, 24], [86, 50], [98, 76], [2, 76], [14, 50]], 6), 2]
    ].forEach(function (b) { add("Rounded", b[0], b[1], { aspect: b[2] || 1 }); });
    [["Arrow right", pts([[2, 38], [62, 38], [62, 16], [98, 50], [62, 84], [62, 62], [2, 62]]), 1.8],
        ["Arrow left", pts([[98, 38], [38, 38], [38, 16], [2, 50], [38, 84], [38, 62], [98, 62]]), 1.8],
        ["Arrow up", pts([[38, 98], [38, 38], [16, 38], [50, 2], [84, 38], [62, 38], [62, 98]])],
        ["Arrow down", pts([[38, 2], [38, 62], [16, 62], [50, 98], [84, 62], [62, 62], [62, 2]])],
        ["Double arrow", pts([[2, 50], [26, 18], [26, 38], [74, 38], [74, 18], [98, 50], [74, 82], [74, 62], [26, 62], [26, 82]]), 2],
        ["Chevron", pts([[2, 10], [62, 10], [98, 50], [62, 90], [2, 90], [38, 50]]), 1.4],
        ["Thin arrow", "M2 50H90M70 30L92 50L70 70", 2, "stroke"], ["Curved arrow", "M10 80Q20 20 80 24M64 10L84 24L66 40", 1, "stroke"],
        ["Pointer", pts([[2, 50], [40, 14], [40, 36], [98, 36], [98, 64], [40, 64], [40, 86]]), 2],
        ["Speech", rect(2, 4, 96, 66, 16) + "M26 68L16 96L46 68Z"], ["Round speech", ellipse(50, 42, 47, 38) + "M30 70L18 96L48 78Z"],
        ["Thought", ellipse(54, 40, 44, 34) + ellipse(20, 82, 8, 8) + ellipse(8, 95, 4, 4)], ["Shout", pts(star(12, 0.72, -90))],
        ["Callout box", rect(2, 2, 96, 74, 4) + "M70 74L86 98L80 74Z"], ["Tag", pts([[2, 24], [74, 24], [98, 50], [74, 76], [2, 76]]), 2],
        ["Ribbon", pts([[2, 30], [14, 30], [14, 22], [86, 22], [86, 30], [98, 30], [90, 50], [98, 70], [70, 70], [70, 78], [30, 78], [30, 70], [2, 70], [10, 50]]), 2],
        ["Notch", pts([[2, 20], [98, 20], [98, 80], [60, 80], [50, 96], [40, 80], [2, 80]]), 1.6]
    ].forEach(function (b) { add("Callouts", b[0], b[1], { aspect: b[2] || 1, mode: b[3] === "stroke" ? "stroke" : "fill" }); });
    [["Star 4", pts(star(4, 0.38, -90))], ["Star 6", pts(star(6, 0.55))], ["Star 8", pts(star(8, 0.6))], ["Burst", pts(star(16, 0.78))],
        ["Sunburst", pts(star(24, 0.86))], ["Seal", pts(star(20, 0.9))], ["Asterisk", pts(star(6, 0.22))], ["Sparkle", "M50 2C54 38 62 46 98 50C62 54 54 62 50 98C46 62 38 54 2 50C38 46 46 38 50 2Z"],
        ["Gear", (function () { var p = []; for (var i = 0; i < 40; i++) { var r = (Math.floor(i / 2) % 2 === 0) ? 48 : 38; var a = i / 40 * Math.PI * 2; p.push([50 + r * Math.cos(a), 50 + r * Math.sin(a)]); } return pts(p) + ellipse(50, 50, 14, 14); })(), 1, true],
        ["Flower", (function () { var d = ""; for (var i = 0; i < 6; i++) { var a = i * Math.PI / 3; d += ellipse(f(50 + 26 * Math.cos(a)), f(50 + 26 * Math.sin(a)), 22, 22); } return d + ellipse(50, 50, 20, 20); })()],
        ["Triangle grid", pts([[50, 4], [96, 92], [4, 92]]) + pts([[50, 92], [27, 48], [73, 48]]), 1, true], ["Hexagram", pts([[50, 2], [92, 74], [8, 74]]) + pts([[50, 98], [8, 26], [92, 26]])],
        ["Pinwheel", "M50 50L50 2L98 50ZM50 50L98 50L50 98ZM50 50L50 98L2 50ZM50 50L2 50L50 2Z".replace(/L98 50ZM50 50L98 50/, "L74 26ZM50 50L98 50")],
        ["Cube", "M50 4L92 26V74L50 96L8 74V26ZM50 4V50M50 50L92 26M50 50L8 26M50 50V96", 1, "outline"], ["Prism", pts([[50, 4], [94, 82], [50, 96], [6, 82]]) + "M50 4V96"],
        ["Target", ellipse(50, 50, 48, 48) + ellipse(50, 50, 34, 34) + ellipse(50, 50, 20, 20) + ellipse(50, 50, 8, 8), 1, true]
    ].forEach(function (b) { add("Geometric", b[0], b[1], { aspect: b[2] || 1, mode: b[3] || "fill", evenodd: b[3] === true }); });
    for (var bi = 0; bi < 10; bi++) { add("Organic", "Blob " + (bi + 1), blob(1000 + bi * 77, 7 + bi % 4, 10 + bi % 3 * 6)); }
    add("Organic", "Leaf", "M10 90C10 40 40 10 92 8C90 60 60 90 10 90ZM10 90L60 40");
    add("Organic", "Cloud", "M24 78A18 18 0 0 1 22 42A22 22 0 0 1 62 30A18 18 0 0 1 86 50A14 14 0 0 1 82 78Z", { aspect: 1.4 });
    add("Organic", "Wave", "M0 40Q25 20 50 40T100 40V100H0Z", { aspect: 2 });
    add("Organic", "Petal", "M50 4C80 30 80 70 50 96C20 70 20 30 50 4Z");
    ["circle", "oval", "underline", "wave", "zigzag", "arrow", "curl", "heart", "star", "cross", "check", "box", "spark"].forEach(function (k, i) {
        add("Hand drawn", "Sketch " + k, sketch(500 + i * 31, k), { mode: "stroke", aspect: k === "underline" || k === "wave" || k === "zigzag" ? 3 : 1 });
    });
    add("Pattern", "Dots", "pattern:dots");
    add("Pattern", "Stripes", "pattern:stripes");
    add("Pattern", "Grid", "pattern:grid");
    add("Pattern", "Checker", "pattern:checker");
    CS.SHAPES = S;
    CS.SHAPE_COLLECTIONS = ["Basic", "Outline", "Rounded", "Callouts", "Geometric", "Organic", "Hand drawn", "Pattern"];
    CS.shape = function (id) { return S.filter(function (s) { return s.id === id; })[0] || S[0]; };

    CS.SWATCHES = ["#ffffff", "#ff2d2d", "#ff9416", "#ffe400", "#9be22d", "#2ee6e6", "#ff5ad9", "#8a2eff",
        "#000000", "#c40000", "#ff6a00", "#f4c400", "#2fa84f", "#1e88ff", "#c01fd0", "#16247f"];

    /* ---------- filters ---------- */
    //p: exposure, contrast, saturation, temperature, tint, fade, vignette, grain, bw, sepia, hue, duoA, duoB, overlay [r,g,b,a], gamma
    var FL = [];
    function filt(id, name, p, group) { FL.push({ id: id, name: name, p: p, group: group || "Color" }); }
    filt("none", "None", {});
    filt("fall", "Fall", { temperature: 0.35, saturation: 0.15, contrast: 0.1, tint: 0.05 });
    filt("winter", "Winter", { temperature: -0.4, saturation: -0.2, exposure: 0.1, fade: 0.08 });
    filt("old-western", "Old Western", { sepia: 0.75, contrast: 0.15, vignette: 0.5, grain: 0.25, fade: 0.1 });
    filt("warm-coastline", "Warm coastline", { temperature: 0.25, saturation: 0.25, exposure: 0.05, tint: -0.05 });
    filt("cool-coastline", "Cool coastline", { temperature: -0.25, saturation: 0.2, exposure: 0.05 });
    filt("warm-countryside", "Warm countryside", { temperature: 0.3, saturation: 0.1, fade: 0.1, contrast: -0.05 });
    filt("cool-countryside", "Cool countryside", { temperature: -0.2, saturation: -0.05, fade: 0.1, tint: 0.05 });
    filt("golden", "Golden", { temperature: 0.45, exposure: 0.1, saturation: 0.1, overlay: [1, 0.75, 0.2, 0.12] });
    filt("dreamscape", "Dreamscape", { saturation: 0.25, exposure: 0.15, fade: 0.15, hue: 0.03, overlay: [0.8, 0.5, 1, 0.12] });
    filt("summer", "Summer", { temperature: 0.2, saturation: 0.35, contrast: 0.1, exposure: 0.05 });
    filt("warm-tone-film", "Warm tone film", { temperature: 0.3, fade: 0.2, grain: 0.3, contrast: -0.1, saturation: -0.1 });
    filt("cool-tone", "Cool tone", { temperature: -0.35, saturation: -0.1, contrast: 0.05 });
    filt("pastel-dreams", "Pastel dreams", { saturation: -0.3, exposure: 0.2, fade: 0.25, overlay: [1, 0.7, 0.85, 0.1] });
    filt("increased", "Increased", { contrast: 0.35, saturation: 0.3 });
    filt("scenery", "Scenery", { saturation: 0.3, contrast: 0.15, temperature: -0.05, vignette: 0.25 });
    filt("portrait", "Portrait", { exposure: 0.08, saturation: -0.05, temperature: 0.1, fade: 0.05 });
    filt("indoors", "Indoors", { temperature: -0.15, exposure: 0.12, contrast: 0.05 });
    filt("outdoors", "Outdoors", { temperature: 0.1, saturation: 0.2, contrast: 0.12 });
    filt("muted", "Muted", { saturation: -0.45, fade: 0.12, contrast: -0.1 });
    filt("bw1", "Black & white 1", { bw: 1, contrast: 0.1 }, "B&W");
    filt("bw2", "Black & white 2", { bw: 1, contrast: 0.45, exposure: -0.05 }, "B&W");
    filt("soft-bw", "Soft B&W", { bw: 1, fade: 0.2, contrast: -0.15 }, "B&W");
    filt("muted-bw", "Muted B&W", { bw: 1, fade: 0.3, contrast: -0.25, exposure: 0.05 }, "B&W");
    filt("gloomy", "Gloomy", { bw: 1, contrast: 0.5, exposure: -0.2, vignette: 0.6 }, "B&W");
    filt("glossy", "Glossy", { contrast: 0.3, saturation: 0.4, exposure: 0.1, vignette: 0.2 });
    filt("deep-fried", "Deep fried", { contrast: 0.9, saturation: 1.2, exposure: 0.15, temperature: 0.3, grain: 0.4 }, "Fun");
    filt("euphoric", "Euphoric", { saturation: 0.6, hue: 0.08, contrast: 0.2, overlay: [0.6, 0.2, 1, 0.15] }, "Fun");
    filt("duo-yellow-orange", "Yellow and orange duotone", { duoA: [0.85, 0.25, 0], duoB: [1, 0.95, 0.2] }, "Duotone");
    filt("duo-pink-purple", "Pink and purple duotone", { duoA: [0.35, 0.05, 0.6], duoB: [1, 0.55, 0.85] }, "Duotone");
    filt("duo-blue-pink", "Blue and pink duotone", { duoA: [0.1, 0.15, 0.7], duoB: [1, 0.45, 0.75] }, "Duotone");
    filt("duo-green-blue", "Green and blue duotone", { duoA: [0.05, 0.2, 0.55], duoB: [0.45, 1, 0.55] }, "Duotone");
    filt("white-overlay", "White overlay", { overlay: [1, 1, 1, 0.35] }, "Overlay");
    filt("black-overlay", "Black overlay", { overlay: [0, 0, 0, 0.4] }, "Overlay");
    filt("yellow-overlay", "Yellow overlay", { overlay: [1, 0.9, 0.1, 0.3] }, "Overlay");
    filt("orange-overlay", "Orange overlay", { overlay: [1, 0.5, 0.05, 0.3] }, "Overlay");
    filt("red-overlay", "Red overlay", { overlay: [0.95, 0.1, 0.15, 0.3] }, "Overlay");
    filt("pink-overlay", "Pink overlay", { overlay: [1, 0.3, 0.7, 0.3] }, "Overlay");
    filt("blue-overlay", "Blue overlay", { overlay: [0.1, 0.4, 1, 0.3] }, "Overlay");
    filt("green-overlay", "Green overlay", { overlay: [0.2, 0.9, 0.3, 0.3] }, "Overlay");
    filt("retro-film", "Retro film", { sepia: 0.3, fade: 0.25, grain: 0.45, vignette: 0.45, saturation: -0.1 }, "Fun");
    CS.FILTERS = FL;
    CS.filter = function (id) { return FL.filter(function (x) { return x.id === id; })[0] || FL[0]; };

    /* ---------- effects ---------- */
    //code is the branch number in the layer shader
    CS.EFFECTS = [
        { id: "none", name: "None", code: 0 },
        { id: "flash", name: "Flash", code: 1, opts: ["speed"] },
        { id: "pulse", name: "Pulse", code: 2, opts: ["speed"] },
        { id: "spin", name: "Spin", code: 3, opts: ["speed", "reverse"] },
        { id: "vhs", name: "VHS", code: 4 },
        { id: "rotate", name: "Rotate", code: 5, opts: ["speed", "reverse"] },
        { id: "vaporwave", name: "Vaporwave", code: 6 },
        { id: "chromatic", name: "Chromatic aberration", code: 7, opts: ["intensity"] },
        { id: "crash-zoom", name: "Crash zoom", code: 8, opts: ["position", "speed"] },
        { id: "slow-zoom", name: "Slow zoom", code: 9, opts: ["position", "speed", "reverse"] },
        { id: "slow-zoom-random", name: "Slow zoom random", code: 10, opts: ["speed"] },
        { id: "green-screen", name: "Green screen", code: 11, opts: ["keycolor", "threshold"] },
        { id: "bw-removal", name: "Black/white removal", code: 12, opts: ["removeWhite", "threshold"] },
        { id: "blur", name: "Blur", code: 13, opts: ["intensity"] },
        { id: "blur-fill", name: "Blur fill", code: 14 },
        { id: "filmic", name: "Filmic", code: 15 },
        { id: "glitch", name: "Glitch", code: 16, opts: ["intensity"] },
        { id: "disco", name: "Disco", code: 17, opts: ["speed"] },
        { id: "color-shift", name: "Color shift", code: 18, opts: ["speed"] },
        { id: "glass", name: "Glass", code: 19, opts: ["intensity"] },
        { id: "comic", name: "Comic", code: 20 },
        { id: "retro-graphics", name: "Retro graphics", code: 21, opts: ["intensity"] },
        { id: "vertical", name: "Vertical", code: 22 },
        { id: "radial", name: "Radial", code: 23 },
        { id: "smoke", name: "Smoke", code: 24, opts: ["speed"] },
        { id: "kaleidoscope", name: "Kaleidoscope", code: 25, opts: ["speed"] },
        { id: "glow", name: "Glow", code: 26, opts: ["intensity"] },
        { id: "diffusion", name: "Diffusion", code: 27, opts: ["intensity"] },
        { id: "pixelate", name: "Pixelate", code: 28, opts: ["intensity"] },
        { id: "shake", name: "Shake", code: 29, opts: ["intensity", "speed"] }
    ];
    CS.effect = function (id) { return CS.EFFECTS.filter(function (x) { return x.id === id; })[0] || CS.EFFECTS[0]; };

    /* ---------- transitions ---------- */
    var TR = [];
    function tr(group, id, name, code) { TR.push({ id: id, name: name, group: group, code: code }); }
    tr("Fades & blurs", "cross-fade", "Cross fade", 1); tr("Fades & blurs", "cross-blur", "Cross blur", 2);
    tr("Fades & blurs", "burn", "Burn", 3); tr("Fades & blurs", "fade-black", "Fade through black", 4);
    tr("Fades & blurs", "fade-white", "Fade through white", 5); tr("Fades & blurs", "h-banding", "Horizontal banding", 6);
    tr("Fades & blurs", "tiles", "Tiles", 7);
    tr("Wipes", "hard-down", "Hard wipe down", 10); tr("Wipes", "hard-up", "Hard wipe up", 11);
    tr("Wipes", "hard-left", "Hard wipe left", 12); tr("Wipes", "hard-right", "Hard wipe right", 13);
    tr("Wipes", "soft-down", "Soft wipe down", 14); tr("Wipes", "soft-up", "Soft wipe up", 15);
    tr("Wipes", "soft-left", "Soft wipe left", 16); tr("Wipes", "soft-right", "Soft wipe right", 17);
    tr("Wipes", "diagonal", "Diagonal soft wipe", 18); tr("Wipes", "blinds", "Blinds", 19);
    tr("Wipes", "barn-v", "Barn doors - vertical", 20); tr("Wipes", "barn-h", "Barn doors - horizontal", 21);
    tr("Wipes", "circular", "Circular wipe", 22); tr("Wipes", "close", "Close", 23);
    tr("Wipes", "diamond-h", "Diamond - horizontal", 24); tr("Wipes", "diamond-v", "Diamond - vertical", 25);
    tr("Wipes", "thirds", "Thirds", 26);
    tr("Zooms & spins", "bloom", "Bloom", 30); tr("Zooms & spins", "collage", "Collage", 31);
    tr("Zooms & spins", "spin", "Spin", 32); tr("Zooms & spins", "zoom-in", "Zoom in", 33); tr("Zooms & spins", "zoom-out", "Zoom out", 34);
    tr("Pushes", "push-down", "Push down", 40); tr("Pushes", "push-up", "Push up", 41);
    tr("Pushes", "push-left", "Push left", 42); tr("Pushes", "push-right", "Push right", 43);
    tr("Cartoon", "boom", "Boom", 50); tr("Cartoon", "heart", "Heart", 51); tr("Cartoon", "ink", "Ink", 52); tr("Cartoon", "liquid", "Liquid streaks", 53);
    tr("Glitches", "glitch-reveal", "Glitch reveal", 60); tr("Glitches", "morph-glitch", "Morph glitch", 61); tr("Glitches", "pixelate", "Pixelate", 62);
    tr("3D", "cube", "Cube", 70); tr("3D", "flip", "Flip", 71); tr("3D", "page", "Page turn", 72);
    CS.TRANSITIONS = TR;
    CS.TRANSITION_GROUPS = ["Fades & blurs", "Wipes", "Zooms & spins", "Pushes", "Cartoon", "Glitches", "3D"];
    CS.transition = function (id) { return TR.filter(function (x) { return x.id === id; })[0] || TR[0]; };

    /* ---------- text animations ---------- */
    CS.ANIMATIONS = [
        { id: "none", name: "None" }, { id: "fade", name: "Fade" }, { id: "typewriter", name: "Typewriter" },
        { id: "smooth-slide", name: "Smooth slide" }, { id: "bounce-slide", name: "Bounce slide" },
        { id: "smooth-scale", name: "Smooth scale" }, { id: "bounce-scale", name: "Bounce scale" },
        { id: "fly-in", name: "Fly in" }, { id: "blur-focus", name: "Blur into focus" }, { id: "expand", name: "Expand" },
        { id: "random-tile", name: "Random tile" }, { id: "fill-colour", name: "Fill colour" }
    ];

    /* ---------- fonts ---------- */
    CS.FONTS = ["Inter", "Segoe UI", "Arial", "Helvetica", "Verdana", "Trebuchet MS", "Georgia", "Times New Roman",
        "Garamond", "Courier New", "Impact", "Arial Black", "Comic Sans MS", "Palatino", "Tahoma", "Lucida Console", "Brush Script MT"];
    CS.FONT_STACK = {
        "Inter": "Inter, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
        "Impact": "Impact, 'Anton', 'Arial Narrow Bold', 'Arial Black', sans-serif",
        "Arial Black": "'Arial Black', 'Arial Bold', Gadget, sans-serif"
    };
    CS.fontStack = function (name) { return CS.FONT_STACK[name] || ("'" + name + "', 'Segoe UI', Arial, sans-serif"); };

    /* ---------- text styles (static look) and titles (animated) ---------- */
    function ts(id, name, group, text, def) { return Object.assign({ id: id, name: name, group: group, sample: text }, def); }
    CS.TEXT_STYLES = [
        ts("plain", "Text", "plain", "Text", { font: "Inter", weight: 600, size: 72, color: "#ffffff" }),
        ts("creator", "Creator", "style", "CREATOR", { font: "Arial Black", weight: 900, size: 90, color: "#ffffff", outline: { color: "#000000", width: 8 }, shadow: { color: "#000000", blur: 0, x: 6, y: 6 }, upper: true }),
        ts("textbox", "Text box", "style", "Text box", { font: "Inter", weight: 800, size: 72, color: "#ffffff", bg: { color: "#000000", pad: 0.3, radius: 0.12 } }),
        ts("pride", "Pride", "style", "Pride", { font: "Arial Black", weight: 900, size: 96, gradient: ["#ff3b3b", "#ff9a1f", "#ffe11f", "#3ddc4a", "#2f8bff", "#a23dff"], outline: { color: "#ffffff", width: 6 } }),
        ts("button", "Button", "style", "Button", { font: "Inter", weight: 700, size: 48, color: "#1b1b1b", bg: { color: "#ffffff", pad: 0.45, radius: 1 } }),
        ts("bubble", "Bubble", "style", "Bubble", { font: "Arial Black", weight: 900, size: 96, color: "#b9f227", outline: { color: "#0b3d0b", width: 10 }, shadow: { color: "#0b3d0b", blur: 0, x: 0, y: 8 } }),
        ts("retro", "Retro", "style", "Retro", { font: "Impact", weight: 900, size: 104, gradient: ["#ffd21f", "#ff7a00", "#ff2d55", "#7a1fff"], stripes: true, shadow: { color: "#2a0a4a", blur: 0, x: 5, y: 5 } }),
        ts("neon", "Neon", "style", "Neon", { font: "Trebuchet MS", weight: 700, size: 96, color: "#ffffff", glow: { color: "#ff2df0", blur: 28 } }),
        ts("outline", "Outline", "style", "OUTLINE", { font: "Arial Black", weight: 900, size: 92, color: "rgba(0,0,0,0)", outline: { color: "#ffffff", width: 4 }, upper: true }),
        ts("highlight", "Highlight", "style", "Highlight", { font: "Georgia", weight: 700, size: 80, color: "#111111", bg: { color: "#ffe94d", pad: 0.15, radius: 0.05 } }),
        ts("shadow", "Shadow", "style", "Shadow", { font: "Inter", weight: 800, size: 88, color: "#ffffff", shadow: { color: "rgba(0,0,0,0.85)", blur: 18, x: 0, y: 8 } }),
        ts("subtitle", "Subtitle", "style", "Subtitle", { font: "Inter", weight: 600, size: 54, color: "#ffffff", bg: { color: "rgba(0,0,0,0.6)", pad: 0.2, radius: 0.1 } }),
        ts("typewriter", "Typewriter", "title", "Typewriter", { font: "Courier New", weight: 700, size: 80, color: "#ffffff", title: "typewriter" }),
        ts("circular", "Circular", "title", "Circular", { font: "Inter", weight: 800, size: 64, color: "#ffffff", title: "circular", bg: { color: "#4e8ef7", pad: 0.6, radius: 0.25 } }),
        ts("groovy", "Groovy", "title", "GROOVY", { font: "Arial Black", weight: 900, size: 100, color: "#ffffff", title: "groovy", upper: true, shadow: { color: "#ff2d95", blur: 0, x: 6, y: 6 } }),
        ts("fireworks", "Fireworks", "title", "Fireworks", { font: "Georgia", weight: 700, size: 84, color: "#ffffff", title: "fireworks" }),
        ts("fade-title", "Fade", "title", "Fade", { font: "Georgia", weight: 400, size: 96, color: "#ffffff", title: "fade-letters" }),
        ts("slide-title", "Slide", "title", "Slide", { font: "Inter", weight: 900, size: 96, color: "#ffffff", title: "slide-letters" }),
        ts("pop-title", "Pop", "title", "POP!", { font: "Arial Black", weight: 900, size: 110, color: "#ffe21f", outline: { color: "#000000", width: 8 }, title: "pop", upper: true }),
        ts("glitch-title", "Glitch", "title", "GLITCH", { font: "Impact", weight: 900, size: 110, color: "#ffffff", title: "glitch", upper: true }),
        ts("scroll-title", "Scroll", "title", "WELCOME TO MY CHANNEL", { font: "Impact", weight: 900, size: 120, color: "#ffffff", title: "scroll", upper: true }),
        ts("wave-title", "Wave", "title", "Wave", { font: "Trebuchet MS", weight: 800, size: 96, color: "#7df9ff", title: "wave" })
    ];
    CS.textStyle = function (id) { return CS.TEXT_STYLES.filter(function (x) { return x.id === id; })[0] || CS.TEXT_STYLES[0]; };

    /* ---------- generated visual content ---------- */
    CS.LIBRARY = [];
    function lib(kind, id, name, tags, extra) {
        CS.LIBRARY.push(Object.assign({ kind: kind, id: kind + ":" + id, preset: id, name: name, tags: tags }, extra || {}));
    }
    //Backgrounds: animated gradients and scenes
    lib("background", "purple-canyon", "Purple canyon", "purple abstract waves intro youtube", { colors: ["#1a0633", "#6b2bb8", "#c58cff"], style: "canyon" });
    lib("background", "rainbow-stripes", "Rainbow stripes", "rainbow kids colorful happy pride", { colors: ["#ff3b3b", "#ffe11f", "#2fd16b", "#2f8bff", "#a23dff"], style: "stripes" });
    lib("background", "sunset", "Sunset glow", "warm orange sunset happy summer", { colors: ["#ff7e5f", "#feb47b", "#6a3093"], style: "gradient" });
    lib("background", "ocean", "Ocean blue", "water blue calm ocean", { colors: ["#00244d", "#0077b6", "#90e0ef"], style: "gradient" });
    lib("background", "neon-grid", "Neon grid", "retro synthwave gaming neon 80s", { colors: ["#0b0221", "#ff2df0", "#2de2ff"], style: "grid" });
    lib("background", "balloons", "Party balloons", "happy birthday party celebration balloons", { colors: ["#ff3b6b", "#ffd23f", "#3bceac", "#5b5bff"], style: "balloons" });
    lib("background", "starfield", "Starfield", "night space stars dark", { colors: ["#02010a", "#1b1446", "#ffffff"], style: "stars" });
    lib("background", "bokeh", "Bokeh lights", "lights bokeh happy love warm", { colors: ["#2b1020", "#ff9a3c", "#ff3c8e"], style: "bokeh" });
    lib("background", "paper", "Pastel paper", "pastel pink soft cute outro", { colors: ["#ffd1dc", "#ffe8ee", "#ffffff"], style: "gradient" });
    lib("background", "corporate", "Clean corporate", "business corporate blue clean news", { colors: ["#0f2a4a", "#1e4f8a", "#e8eef6"], style: "diagonal" });
    lib("background", "forest", "Forest mist", "green nature forest calm", { colors: ["#0b2416", "#2e6b3a", "#b6e3a8"], style: "gradient" });
    lib("background", "fire", "Fire glow", "hot fire red gaming energy rock", { colors: ["#1a0000", "#d62300", "#ffb100"], style: "plasma" });
    lib("background", "water-ripples", "Water ripples", "water calm blue pool", { colors: ["#023047", "#219ebc", "#8ecae6"], style: "ripples", featured: "Water" });
    lib("background", "night-city", "Night city", "night city lights dark urban", { colors: ["#05030f", "#1d1a4a", "#ffcc55"], style: "city", featured: "Night" });
    lib("background", "aurora", "Aurora", "night sky aurora green calm", { colors: ["#020617", "#16a34a", "#7c3aed"], style: "aurora", featured: "Night" });
    lib("background", "underwater", "Underwater", "water ocean deep blue", { colors: ["#001d3d", "#003566", "#48cae4"], style: "underwater", featured: "Water" });
    //Overlays: transparent animated layers
    lib("overlay", "confetti", "Confetti", "happy party celebration birthday confetti", { style: "confetti" });
    lib("overlay", "snow", "Snowfall", "winter snow christmas calm", { style: "snow" });
    lib("overlay", "light-leak", "Light leak", "film warm light leak vintage", { style: "leak" });
    lib("overlay", "film-grain", "Film grain", "film grain vintage retro old", { style: "grain" });
    lib("overlay", "hearts", "Floating hearts", "love hearts happy valentine", { style: "hearts" });
    lib("overlay", "bubbles", "Bubbles", "water bubbles happy kids", { style: "bubbles" });
    lib("overlay", "rain", "Rain", "rain sad weather night", { style: "rain" });
    lib("overlay", "sparkles", "Sparkles", "magic sparkle stars happy", { style: "sparkles" });
    lib("overlay", "balloons-up", "Rising balloons", "happy birthday balloons party", { style: "balloons" });
    lib("overlay", "vignette", "Dark vignette", "vignette dark cinematic sad", { style: "vignette" });
    //Stickers
    lib("sticker", "subscribe", "Subscribe button", "subscribe youtube like button", { style: "subscribe" });
    lib("sticker", "like", "Like", "like thumbs up youtube love", { style: "like" });
    lib("sticker", "heart", "Beating heart", "love heart happy", { style: "heart" });
    lib("sticker", "star", "Spinning star", "star happy gold", { style: "star" });
    lib("sticker", "bell", "Notification bell", "bell notification subscribe youtube", { style: "bell" });
    lib("sticker", "sad", "Rain cloud", "sad cloud rain weather", { style: "cloud" });
    lib("sticker", "news", "Breaking news", "news breaking live tv", { style: "news" });
    lib("sticker", "arrow", "Bouncing arrow", "arrow pointer click here", { style: "arrow" });
    lib("sticker", "fire", "Flame", "fire hot rock lit", { style: "flame" });
    lib("sticker", "music", "Music notes", "music notes rock song", { style: "notes" });
    //Annotations: hand drawn strokes that draw themselves
    lib("annotation", "circle", "Circle", "annotation circle highlight", { shape: "hand drawn-sketch-circle" });
    lib("annotation", "underline", "Underline", "annotation underline highlight", { shape: "hand drawn-sketch-underline" });
    lib("annotation", "arrow", "Arrow", "annotation arrow pointer", { shape: "hand drawn-sketch-arrow" });
    lib("annotation", "check", "Check mark", "annotation check yes done", { shape: "hand drawn-sketch-check" });
    lib("annotation", "cross", "Cross", "annotation cross no wrong", { shape: "hand drawn-sketch-cross" });
    lib("annotation", "box", "Box", "annotation box frame highlight", { shape: "hand drawn-sketch-box" });
    lib("annotation", "spark", "Burst lines", "annotation spark wow attention", { shape: "hand drawn-sketch-spark" });
    //Music (synthesised loops)
    lib("music", "push-pull", "Push pull", "electronic intro upbeat youtube energetic", { bpm: 118, key: 0, mood: "upbeat", dur: 60 });
    lib("music", "sunny-day", "Sunny day", "happy ukulele kids summer bright", { bpm: 104, key: 5, mood: "happy", dur: 60 });
    lib("music", "night-drive", "Night drive", "synthwave night retro drive gaming", { bpm: 96, key: 9, mood: "synth", dur: 60 });
    lib("music", "lofi-study", "Lo-fi study", "lofi chill calm relaxed study", { bpm: 78, key: 2, mood: "lofi", dur: 60 });
    lib("music", "epic-rise", "Epic rise", "epic cinematic trailer corporate", { bpm: 90, key: 7, mood: "epic", dur: 45 });
    lib("music", "rock-anthem", "Rock anthem", "rock guitar energetic drums", { bpm: 132, key: 4, mood: "rock", dur: 45 });
    lib("music", "sad-piano", "Rainy piano", "sad piano emotional calm", { bpm: 70, key: 9, mood: "sad", dur: 60 });
    lib("music", "corporate-pop", "Bright business", "corporate business news clean", { bpm: 110, key: 0, mood: "corporate", dur: 60 });
    //Sound effects (synthesised)
    ["Whoosh|whoosh swish transition", "Pop|pop happy bubble", "Ding|ding bell notification", "Click|click mouse button",
        "Swoosh up|whoosh rise transition", "Drum roll|drum roll intro", "Cymbal crash|cymbal crash rock", "Laser|laser game sci-fi",
        "Coin|coin game reward happy", "Notification|notification message subscribe", "Heartbeat|heartbeat love suspense",
        "Applause|applause clapping happy crowd", "Rain|rain sad weather", "Wind|wind nature", "Ocean waves|water ocean waves",
        "Camera shutter|camera photo shutter", "Typing|typing keyboard news", "Boing|boing cartoon funny happy",
        "Record scratch|record scratch funny stop", "Level up|level up game win happy"].forEach(function (s) {
        var p = s.split("|");
        lib("sfx", p[0].toLowerCase().replace(/\s+/g, "-"), p[0], p[1]);
    });
    CS.libraryItem = function (id) { return CS.LIBRARY.filter(function (x) { return x.id === id; })[0]; };
    CS.TRENDING = ["Subscribe", "Happy", "Sad", "Intro", "YouTube", "Like", "Love", "News", "Rock"];

    /* ---------- templates ---------- */
    //Each template is a small project: a list of tracks of items, built at insert time
    function T(id, name, cat, aspect, dur, build) { return { id: id, name: name, category: cat, aspect: aspect, duration: dur, build: build }; }
    function bg(preset, start, dur) { return { type: "generated", gen: "background:" + preset, start: start || 0, duration: dur }; }
    function ov(preset, start, dur) { return { type: "generated", gen: "overlay:" + preset, start: start || 0, duration: dur }; }
    function st(preset, start, dur, box) { return { type: "generated", gen: "sticker:" + preset, start: start || 0, duration: dur, box: box }; }
    function tx(style, text, start, dur, box, extra) { return Object.assign({ type: "text", style: style, text: text, start: start, duration: dur, box: box }, extra || {}); }
    function mu(preset, dur) { return { type: "audio", gen: "music:" + preset, start: 0, duration: dur }; }
    CS.TEMPLATE_CATEGORIES = ["YouTube", "Instagram", "Intro & outro templates", "Gaming", "Corporate templates", "Slideshows", "Birthday", "Celebrations"];
    CS.TEMPLATES = [
        T("purple-canyon-intro", "Purple canyon YouTube intro", "YouTube", "16:9", 8, function () {
            return [[tx("scroll-title", "WELCOME TO MY CHANNEL", 0, 8, [0.5, 0.5, 1.6, 0.22], { color: "#f2e9ff" })], [bg("purple-canyon", 0, 8)], [mu("push-pull", 8)]];
        }),
        T("kids-explainer", "Kids YouTube explainer", "YouTube", "16:9", 12, function () {
            return [[tx("bubble", "YOUR TOPIC EXPLAINED", 0.5, 11.5, [0.5, 0.5, 0.8, 0.3], { color: "#ffe21f", animIn: "bounce-scale" })], [st("star", 1, 10, [0.85, 0.2, 0.15, 0.25])], [bg("rainbow-stripes", 0, 12)], [mu("sunny-day", 12)]];
        }),
        T("cooking-intro", "YouTube cooking intro", "YouTube", "16:9", 7, function () {
            return [[tx("textbox", "Kitchen Stories", 0.3, 6.7, [0.5, 0.5, 0.6, 0.18], { bgColor: "#e2463b", animIn: "smooth-slide" })], [bg("sunset", 0, 7)], [mu("sunny-day", 7)]];
        }),
        T("thanks-outro", "Thanks for watching outro", "YouTube", "16:9", 7, function () {
            return [[tx("fade-title", "Thanks for watching!", 0.2, 6.8, [0.5, 0.42, 0.7, 0.2], { color: "#d6336c" })], [st("subscribe", 1, 6, [0.5, 0.68, 0.3, 0.12])], [bg("paper", 0, 7)], [mu("lofi-study", 7)]];
        }),
        T("podcast-intro", "Something something podcast", "YouTube", "16:9", 13, function () {
            return [[tx("creator", "THE SOMETHING SOMETHING PODCAST", 0.5, 12.5, [0.5, 0.5, 0.75, 0.3], { color: "#ffd21f", animIn: "fly-in" })], [st("music", 1, 11, [0.18, 0.3, 0.16, 0.24])], [bg("starfield", 0, 13)], [mu("night-drive", 13)]];
        }),
        T("insta-story", "Story announcement", "Instagram", "9:16", 6, function () {
            return [[tx("pride", "BIG NEWS", 0.3, 5.7, [0.5, 0.4, 0.8, 0.14], { animIn: "bounce-scale" })], [tx("button", "Swipe up", 1.2, 4.8, [0.5, 0.78, 0.45, 0.06])], [ov("sparkles", 0, 6)], [bg("bokeh", 0, 6)], [mu("push-pull", 6)]];
        }),
        T("insta-quote", "Quote post", "Instagram", "1:1", 6, function () {
            return [[tx("highlight", "Make today count", 0.3, 5.7, [0.5, 0.5, 0.8, 0.2], { animIn: "typewriter" })], [bg("paper", 0, 6)], [mu("lofi-study", 6)]];
        }),
        T("insta-sale", "Flash sale", "Instagram", "4:5", 6, function () {
            return [[tx("groovy", "FLASH SALE", 0.2, 5.8, [0.5, 0.45, 0.9, 0.18])], [st("fire", 0.8, 5, [0.5, 0.7, 0.2, 0.18])], [bg("fire", 0, 6)], [mu("rock-anthem", 6)]];
        }),
        T("neon-intro", "Neon logo intro", "Intro & outro templates", "16:9", 6, function () {
            return [[tx("neon", "YOUR LOGO", 0.4, 5.6, [0.5, 0.5, 0.6, 0.2], { animIn: "blur-focus" })], [bg("neon-grid", 0, 6)], [mu("night-drive", 6)]];
        }),
        T("minimal-outro", "Minimal outro", "Intro & outro templates", "16:9", 6, function () {
            return [[tx("slide-title", "See you next time", 0.3, 5.7, [0.5, 0.5, 0.7, 0.18])], [bg("ocean", 0, 6)], [mu("lofi-study", 6)]];
        }),
        T("gaming-intro", "Gaming channel intro", "Gaming", "16:9", 7, function () {
            return [[tx("glitch-title", "GAME ON", 0.2, 6.8, [0.5, 0.5, 0.7, 0.26])], [ov("film-grain", 0, 7)], [bg("neon-grid", 0, 7)], [mu("rock-anthem", 7)]];
        }),
        T("gaming-highlight", "Highlight reel", "Gaming", "16:9", 6, function () {
            return [[tx("pop-title", "EPIC WIN", 0.3, 5.7, [0.5, 0.5, 0.6, 0.24])], [ov("sparkles", 0, 6)], [bg("fire", 0, 6)], [mu("rock-anthem", 6)]];
        }),
        T("corporate-title", "Business presentation", "Corporate templates", "16:9", 8, function () {
            return [[tx("shadow", "Quarterly review", 0.3, 7.7, [0.5, 0.42, 0.7, 0.16], { animIn: "smooth-slide" })], [tx("subtitle", "Results and next steps", 1, 7, [0.5, 0.6, 0.5, 0.08], { animIn: "fade" })], [bg("corporate", 0, 8)], [mu("corporate-pop", 8)]];
        }),
        T("corporate-news", "News bulletin", "Corporate templates", "16:9", 8, function () {
            return [[st("news", 0.2, 7.8, [0.22, 0.82, 0.36, 0.1])], [tx("textbox", "Top story of the day", 0.6, 7.4, [0.6, 0.82, 0.5, 0.08], { bgColor: "#1e4f8a" })], [bg("corporate", 0, 8)], [mu("corporate-pop", 8)]];
        }),
        T("slideshow-memories", "Memories slideshow", "Slideshows", "16:9", 10, function () {
            return [[tx("fade-title", "Our memories", 0.4, 9.6, [0.5, 0.5, 0.6, 0.18])], [ov("light-leak", 0, 10)], [bg("sunset", 0, 10)], [mu("sad-piano", 10)]];
        }),
        T("slideshow-travel", "Travel diary", "Slideshows", "16:9", 10, function () {
            return [[tx("typewriter", "Day one: the coast", 0.4, 9.6, [0.5, 0.82, 0.7, 0.12])], [bg("water-ripples", 0, 10)], [mu("sunny-day", 10)]];
        }),
        T("birthday-wish", "Happy birthday", "Birthday", "16:9", 8, function () {
            return [[tx("groovy", "HAPPY BIRTHDAY!", 0.3, 7.7, [0.5, 0.45, 0.85, 0.22])], [ov("confetti", 0, 8)], [bg("balloons", 0, 8)], [mu("sunny-day", 8)]];
        }),
        T("birthday-story", "Birthday story", "Birthday", "9:16", 6, function () {
            return [[tx("bubble", "Party time", 0.3, 5.7, [0.5, 0.4, 0.85, 0.12])], [ov("balloons-up", 0, 6)], [bg("bokeh", 0, 6)], [mu("push-pull", 6)]];
        }),
        T("celebration-new-year", "Celebration countdown", "Celebrations", "16:9", 8, function () {
            return [[tx("fireworks", "Happy New Year", 0.3, 7.7, [0.5, 0.45, 0.8, 0.2])], [ov("sparkles", 0, 8)], [bg("night-city", 0, 8)], [mu("epic-rise", 8)]];
        }),
        T("celebration-love", "With love", "Celebrations", "1:1", 6, function () {
            return [[tx("wave-title", "With love", 0.3, 5.7, [0.5, 0.5, 0.7, 0.2], { color: "#ffffff" })], [ov("hearts", 0, 6)], [bg("bokeh", 0, 6)], [mu("sad-piano", 6)]];
        })
    ];
    CS.template = function (id) { return CS.TEMPLATES.filter(function (x) { return x.id === id; })[0]; };

    /* ---------- text to speech ---------- */
    CS.TTS_LANGUAGES = ["English (United States)", "English (United Kingdom)", "English (Australia)", "English (Canada)", "English (India)"];
    CS.TTS_VOICES = [
        { id: "Nova", label: "Nova (female)" }, { id: "Orion", label: "Orion (male)" }, { id: "Lyra", label: "Lyra (female, soft)" },
        { id: "Atlas", label: "Atlas (male, deep)" }, { id: "Pip", label: "Pip (child)" }, { id: "Robot", label: "Robot" }
    ];

    /* ---------- blend modes ---------- */
    CS.BLEND_MODES = ["Normal", "Multiply", "Screen", "Overlay", "Darken", "Lighten", "Color dodge", "Color burn", "Hard light", "Soft light", "Difference", "Exclusion", "Add"];

    /* ---------- keyboard shortcut cheat sheet ---------- */
    CS.SHORTCUT_GROUPS = [
        { name: "General", rows: [
            ["Undo", "CTRL + Z", "CMD + Z"], ["Redo", "CTRL + Y", "CMD + SHIFT + Z"], ["Split", "S", "S"], ["Delete", "DEL or BACKSPACE", "DEL or BACKSPACE"],
            ["Copy", "CTRL + C", "CMD + C"], ["Paste", "CTRL + V", "CMD + V"], ["Duplicate", "CTRL + D", "CMD + D"],
            ["Select all items", "CTRL + A", "CMD + A"], ["Deselect all items", "ESC", "ESC"], ["Play or pause", "SPACE", "SPACE"],
            ["Group selected items", "CTRL + G", "CMD + G"], ["Ungroup selected items", "CTRL + SHIFT + G", "CMD + SHIFT + G"],
            ["Open keyboard shortcuts", "CTRL + /", "CMD + /"], ["Seek to start", "CTRL + ←", "CMD + ←"], ["Seek to end", "CTRL + →", "CMD + →"],
            ["Move seeker backward", "←", "←"], ["Move seeker forward", "→", "→"],
            ["Move seeker backward (larger)", "SHIFT + ←", "SHIFT + ←"], ["Move seeker forward (larger)", "SHIFT + →", "SHIFT + →"],
            ["Scroll timeline up", "↑", "↑"], ["Scroll timeline down", "↓", "↓"]] },
        { name: "Display", rows: [
            ["Zoom in on timeline", "CTRL + =", "CMD + ="], ["Zoom out of timeline", "CTRL + -", "CMD + -"], ["Zoom to fit timeline", "CTRL + 0", "CMD + 0"],
            ["Collapse or expand sidebar", "CTRL + ALT + 2", "CMD + OPTION + 2"], ["Collapse or expand timeline", "CTRL + ALT + 3", "CMD + OPTION + 3"],
            ["Collapse or expand sidebar and timeline", "CTRL + ALT + F", "CMD + OPTION + F"]] },
        { name: "Navigation", note: "Press TAB before using these shortcuts.", rows: [
            ["Go to sidebar navigation", "ALT + 1", "OPTION + 1"], ["Go to property panel", "ALT + 2", "OPTION + 2"], ["Go to timeline", "ALT + 3", "OPTION + 3"],
            ["Go to stage", "ALT + 4", "OPTION + 4"], ["Go to header", "ALT + 5", "OPTION + 5"], ["Go to project name", "ALT + N", "OPTION + N"],
            ["Go to settings", "ALT + U", "OPTION + U"], ["Go to import media", "ALT + I", "OPTION + I"], ["Go to export", "ALT + E", "OPTION + E"],
            ["Go to aspect ratio selector", "ALT + R", "OPTION + R"], ["Go to help button", "ALT + H", "OPTION + H"]] },
        { name: "Selecting items", rows: [["Select item", "TAB to item, then ENTER", "TAB to item, then ENTER"], ["Unselect item", "ESC with items selected", "ESC with items selected"]] },
        { name: "Moving items", rows: [
            ["Move item left (hold SHIFT to move further)", "X + ←", "X + ←"], ["Move item right (hold SHIFT to move further)", "X + →", "X + →"],
            ["Move item to track above", "X + ↑ or SHIFT + X + ↑", "X + ↑ or SHIFT + X + ↑"], ["Move item to track below", "X + ↓ or SHIFT + X + ↓", "X + ↓ or SHIFT + X + ↓"],
            ["Confirm move item", "ENTER or RETURN", "ENTER or RETURN"]] },
        { name: "Trimming items", note: "Works when the timeline has focus and an item is selected.", rows: [
            ["Trim from start of item (hold SHIFT to trim more)", "Z + ← or →", "Z + ← or →"],
            ["Trim from end of item (hold SHIFT to trim more)", "C + ← or →", "C + ← or →"]] }
    ];
})();

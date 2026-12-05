/*
    Cine Studio - generated content library

    Animated backgrounds, transparent overlays and stickers drawn with
    Canvas 2D at any size, plus the scenery used by the transition
    previews. Each draw function is (ctx, w, h, t, item) where t is the
    time in seconds since the item started.
*/
(function () {
    var G = CS.gen = {};
    var TAU = Math.PI * 2;

    function rnd(seed) { return CS.rand(seed); }
    function lin(ctx, x0, y0, x1, y1, stops) {
        var g = ctx.createLinearGradient(x0, y0, x1, y1);
        stops.forEach(function (c, i) { g.addColorStop(stops.length === 1 ? 0 : i / (stops.length - 1), c); });
        return g;
    }
    function rad(ctx, x, y, r, inner, outer) {
        var g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, inner); g.addColorStop(1, outer);
        return g;
    }
    function rgba(hex, a) {
        var c = CS.hexRGB(hex);
        return "rgba(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + "," + a + ")";
    }
    function heartPath(ctx, x, y, s) {
        ctx.beginPath();
        ctx.moveTo(x, y + s * 0.35);
        ctx.bezierCurveTo(x - s, y - s * 0.35, x - s * 0.45, y - s * 1.05, x, y - s * 0.45);
        ctx.bezierCurveTo(x + s * 0.45, y - s * 1.05, x + s, y - s * 0.35, x, y + s * 0.35);
        ctx.closePath();
    }
    function starPath(ctx, x, y, r, n, inner, rot) {
        ctx.beginPath();
        for (var i = 0; i < n * 2; i++) {
            var rr = i % 2 ? r * inner : r, a = (rot || -Math.PI / 2) + i * Math.PI / n;
            if (i === 0) { ctx.moveTo(x + rr * Math.cos(a), y + rr * Math.sin(a)); } else { ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a)); }
        }
        ctx.closePath();
    }
    function roundRect(ctx, x, y, w, h, r) {
        r = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }
    G.roundRect = roundRect;
    G.heartPath = heartPath;
    G.starPath = starPath;

    /* ---------- backgrounds ---------- */
    var BG = {
        canyon: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, 0, h, [c[0], c[1]]);
            ctx.fillRect(0, 0, w, h);
            for (var i = 0; i < 7; i++) {
                var k = i / 6, y0 = h * (0.25 + k * 0.7);
                ctx.beginPath();
                ctx.moveTo(0, h);
                for (var x = 0; x <= w + 10; x += w / 60) {
                    var y = y0 + Math.sin(x / w * (3 + i) + t * (0.25 + i * 0.07) + i) * h * 0.06 + Math.sin(x / w * 11 + i * 2 - t * 0.4) * h * 0.015;
                    ctx.lineTo(x, y);
                }
                ctx.lineTo(w, h);
                ctx.closePath();
                ctx.fillStyle = lin(ctx, 0, y0 - h * 0.1, 0, h, [rgba(c[2], 0.25 + k * 0.5), rgba(c[1], 0.9), rgba(c[0], 1)]);
                ctx.fill();
            }
        },
        stripes: function (ctx, w, h, t, c) {
            var n = c.length, sw = Math.hypot(w, h) / 9;
            ctx.save();
            ctx.translate(w / 2, h / 2);
            ctx.rotate(-0.5);
            var off = (t * sw * 0.6) % (sw * n);
            for (var i = -12; i < 12; i++) {
                ctx.fillStyle = c[((i % n) + n) % n];
                ctx.fillRect(i * sw + off - sw * n, -Math.hypot(w, h), sw + 1, Math.hypot(w, h) * 2);
            }
            ctx.restore();
            ctx.fillStyle = "rgba(255,255,255,0.08)";
            ctx.fillRect(0, 0, w, h);
        },
        gradient: function (ctx, w, h, t, c) {
            var a = t * 0.15;
            ctx.fillStyle = lin(ctx, w / 2 - Math.cos(a) * w, h / 2 - Math.sin(a) * h, w / 2 + Math.cos(a) * w, h / 2 + Math.sin(a) * h, c);
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = "lighter";
            for (var i = 0; i < 3; i++) {
                var x = w * (0.5 + 0.35 * Math.sin(t * 0.3 + i * 2)), y = h * (0.5 + 0.35 * Math.cos(t * 0.25 + i * 1.3));
                ctx.fillStyle = rad(ctx, x, y, Math.max(w, h) * 0.5, rgba(c[i % c.length], 0.25), rgba(c[i % c.length], 0));
                ctx.fillRect(0, 0, w, h);
            }
            ctx.globalCompositeOperation = "source-over";
        },
        grid: function (ctx, w, h, t, c) {
            var hz = h * 0.55;
            ctx.fillStyle = lin(ctx, 0, 0, 0, hz, [c[0], "#2a0845", c[1]]);
            ctx.fillRect(0, 0, w, hz);
            //Sun
            var sr = h * 0.22, sx = w / 2, sy = hz - sr * 0.35;
            ctx.save();
            ctx.beginPath(); ctx.arc(sx, sy, sr, 0, TAU); ctx.clip();
            ctx.fillStyle = lin(ctx, 0, sy - sr, 0, sy + sr, ["#ffe259", "#ff2df0"]);
            ctx.fillRect(sx - sr, sy - sr, sr * 2, sr * 2);
            ctx.fillStyle = c[0];
            for (var s = 0; s < 6; s++) { var yy = sy + s * sr * 0.16, hh = sr * 0.02 * (s + 1); ctx.fillRect(sx - sr, yy, sr * 2, hh); }
            ctx.restore();
            ctx.fillStyle = "#0b0221";
            ctx.fillRect(0, hz, w, h - hz);
            ctx.strokeStyle = c[2];
            ctx.lineWidth = Math.max(1, h / 300);
            ctx.shadowColor = c[2]; ctx.shadowBlur = h / 60;
            for (var i = -20; i <= 20; i++) {
                ctx.beginPath(); ctx.moveTo(w / 2 + i * w * 0.02, hz); ctx.lineTo(w / 2 + i * w * 0.25, h); ctx.stroke();
            }
            var f = (t * 0.5) % 1;
            for (var j = 0; j < 12; j++) {
                var z = (j + f) / 12, y = hz + (h - hz) * z * z;
                ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
            }
            ctx.shadowBlur = 0;
        },
        balloons: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, 0, h, ["#ffe8f0", "#ffd5e6"]);
            ctx.fillRect(0, 0, w, h);
            drawBalloons(ctx, w, h, t, c, 14, 77);
        },
        stars: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, 0, h, [c[0], c[1]]);
            ctx.fillRect(0, 0, w, h);
            var r = rnd(42);
            for (var i = 0; i < 220; i++) {
                var x = (r() * w + t * (2 + r() * 8)) % w, y = r() * h, s = r() * 1.6 + 0.3;
                ctx.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(t * (0.5 + r() * 2) + i));
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(x, y, s * h / 540, s * h / 540);
            }
            ctx.globalAlpha = 1;
        },
        bokeh: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, w, h, [c[0], "#120615"]);
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = "lighter";
            var r = rnd(9);
            for (var i = 0; i < 26; i++) {
                var x = (r() * w + Math.sin(t * 0.3 + i) * w * 0.05), y = (r() * h + Math.cos(t * 0.25 + i) * h * 0.05), s = (0.04 + r() * 0.1) * h;
                var col = i % 2 ? c[1] : c[2];
                ctx.fillStyle = rad(ctx, x, y, s, rgba(col, 0.45), rgba(col, 0));
                ctx.beginPath(); ctx.arc(x, y, s, 0, TAU); ctx.fill();
            }
            ctx.globalCompositeOperation = "source-over";
        },
        diagonal: function (ctx, w, h, t, c) {
            ctx.fillStyle = c[0];
            ctx.fillRect(0, 0, w, h);
            for (var i = 0; i < 4; i++) {
                var off = Math.sin(t * 0.4 + i) * w * 0.04;
                ctx.fillStyle = i % 2 ? rgba(c[1], 0.7) : rgba(c[2], 0.08);
                ctx.beginPath();
                ctx.moveTo(w * (0.45 + i * 0.15) + off, 0);
                ctx.lineTo(w * (0.65 + i * 0.15) + off, 0);
                ctx.lineTo(w * (0.35 + i * 0.15) + off, h);
                ctx.lineTo(w * (0.15 + i * 0.15) + off, h);
                ctx.fill();
            }
        },
        plasma: function (ctx, w, h, t, c) {
            ctx.fillStyle = c[0];
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = "lighter";
            for (var i = 0; i < 5; i++) {
                var x = w * (0.5 + 0.45 * Math.sin(t * (0.5 + i * 0.13) + i * 1.7)), y = h * (0.6 + 0.4 * Math.cos(t * (0.4 + i * 0.11) + i));
                var col = i % 2 ? c[1] : c[2];
                ctx.fillStyle = rad(ctx, x, y, h * 0.7, rgba(col, 0.55), rgba(col, 0));
                ctx.fillRect(0, 0, w, h);
            }
            ctx.globalCompositeOperation = "source-over";
        },
        ripples: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, 0, h, [c[0], c[1]]);
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = rgba(c[2], 0.4);
            ctx.lineWidth = Math.max(1, h / 250);
            var r = rnd(3);
            for (var i = 0; i < 6; i++) {
                var x = r() * w, y = r() * h, ph = r();
                for (var k = 0; k < 4; k++) {
                    var rr = (((t * 0.25 + ph + k * 0.25) % 1)) * h * 0.5;
                    ctx.globalAlpha = 1 - rr / (h * 0.5);
                    ctx.beginPath(); ctx.ellipse(x, y, rr, rr * 0.45, 0, 0, TAU); ctx.stroke();
                }
            }
            ctx.globalAlpha = 1;
        },
        city: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, 0, h, [c[0], c[1], "#3a2a6a"]);
            ctx.fillRect(0, 0, w, h);
            var r = rnd(17);
            for (var layer = 0; layer < 2; layer++) {
                var x = 0;
                while (x < w) {
                    var bw = w * (0.04 + r() * 0.06), bh = h * (0.25 + r() * (layer ? 0.35 : 0.5));
                    ctx.fillStyle = layer ? "#0a0716" : "#151030";
                    ctx.fillRect(x, h - bh, bw - 2, bh);
                    if (layer) {
                        for (var wy = h - bh + h * 0.02; wy < h - h * 0.02; wy += h * 0.035) {
                            for (var wx = x + bw * 0.15; wx < x + bw - bw * 0.2; wx += bw * 0.22) {
                                var on = Math.sin(wx * 13.1 + wy * 7.7 + Math.floor(t * 0.5 + (wx * wy) % 5)) > 0.2;
                                if (on) { ctx.fillStyle = rgba(c[2], 0.85); ctx.fillRect(wx, wy, bw * 0.1, h * 0.015); }
                            }
                        }
                    }
                    x += bw;
                }
            }
        },
        aurora: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, 0, h, [c[0], "#03122a"]);
            ctx.fillRect(0, 0, w, h);
            var sr = rnd(11);
            ctx.fillStyle = "rgba(255,255,255,0.7)";
            for (var si = 0; si < 90; si++) { ctx.fillRect(sr() * w, sr() * h * 0.7, h / 500 + 0.5, h / 500 + 0.5); }
            ctx.globalCompositeOperation = "lighter";
            for (var i = 0; i < 4; i++) {
                ctx.beginPath();
                for (var x = 0; x <= w; x += w / 40) {
                    var y = h * (0.3 + 0.1 * i) + Math.sin(x / w * 4 + t * 0.5 + i) * h * 0.08;
                    if (x === 0) { ctx.moveTo(x, y); } else { ctx.lineTo(x, y); }
                }
                ctx.lineWidth = h * 0.12;
                ctx.strokeStyle = lin(ctx, 0, 0, w, 0, [rgba(c[1], 0), rgba(i % 2 ? c[1] : c[2], 0.3), rgba(c[2], 0)]);
                ctx.stroke();
            }
            ctx.globalCompositeOperation = "source-over";
        },
        underwater: function (ctx, w, h, t, c) {
            ctx.fillStyle = lin(ctx, 0, 0, 0, h, [c[2], c[1], c[0]]);
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = "lighter";
            for (var i = 0; i < 6; i++) {
                var x = w * (i / 6 + 0.05 * Math.sin(t * 0.4 + i));
                ctx.fillStyle = lin(ctx, 0, 0, 0, h, ["rgba(255,255,255,0.18)", "rgba(255,255,255,0)"]);
                ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + w * 0.06, 0); ctx.lineTo(x + w * 0.2, h); ctx.lineTo(x + w * 0.1, h); ctx.fill();
            }
            ctx.globalCompositeOperation = "source-over";
            drawBubbles(ctx, w, h, t, 5);
        }
    };

    function drawBalloons(ctx, w, h, t, colors, n, seed) {
        var r = rnd(seed);
        for (var i = 0; i < n; i++) {
            var bx = r() * w, speed = 0.08 + r() * 0.1, s = h * (0.05 + r() * 0.05);
            var y = h + s * 2 - ((t * speed + r()) % 1.3) * (h + s * 4);
            var x = bx + Math.sin(t + i) * s * 0.4;
            var col = colors[i % colors.length];
            ctx.strokeStyle = "rgba(80,80,80,0.6)";
            ctx.lineWidth = Math.max(1, h / 600);
            ctx.beginPath(); ctx.moveTo(x, y + s * 1.2); ctx.quadraticCurveTo(x + s * 0.3, y + s * 2, x, y + s * 2.8); ctx.stroke();
            ctx.fillStyle = col;
            ctx.beginPath(); ctx.ellipse(x, y, s * 0.85, s * 1.1, 0, 0, TAU); ctx.fill();
            ctx.fillStyle = "rgba(255,255,255,0.35)";
            ctx.beginPath(); ctx.ellipse(x - s * 0.3, y - s * 0.4, s * 0.18, s * 0.3, -0.5, 0, TAU); ctx.fill();
        }
    }
    function drawBubbles(ctx, w, h, t, seed) {
        var r = rnd(seed);
        ctx.strokeStyle = "rgba(255,255,255,0.55)";
        ctx.lineWidth = Math.max(1, h / 400);
        for (var i = 0; i < 30; i++) {
            var x = r() * w, sp = 0.05 + r() * 0.12, s = h * (0.005 + r() * 0.02);
            var y = h - ((t * sp + r()) % 1) * (h + s * 4);
            ctx.beginPath(); ctx.arc(x + Math.sin(t * 2 + i) * s, y, s, 0, TAU); ctx.stroke();
        }
    }

    /* ---------- overlays ---------- */
    var OV = {
        confetti: function (ctx, w, h, t) {
            var r = rnd(5), cols = ["#ff3b6b", "#ffd23f", "#3bceac", "#5b5bff", "#ff8a00", "#b44dff"];
            for (var i = 0; i < 140; i++) {
                var x = r() * w, sp = 0.12 + r() * 0.15, s = h * (0.008 + r() * 0.012), ph = r();
                var y = ((t * sp + ph) % 1.1) * h * 1.1 - h * 0.05;
                ctx.save();
                ctx.translate(x + Math.sin(t * 2 + i) * h * 0.03, y);
                ctx.rotate(t * (1 + r() * 3) + i);
                ctx.scale(1, Math.cos(t * 4 + i));
                ctx.fillStyle = cols[i % cols.length];
                ctx.fillRect(-s, -s * 0.5, s * 2, s);
                ctx.restore();
            }
        },
        snow: function (ctx, w, h, t) {
            var r = rnd(8);
            ctx.fillStyle = "rgba(255,255,255,0.9)";
            for (var i = 0; i < 160; i++) {
                var x = r() * w, sp = 0.05 + r() * 0.08, s = h * (0.002 + r() * 0.005);
                var y = ((t * sp + r()) % 1) * h;
                ctx.beginPath(); ctx.arc(x + Math.sin(t + i) * h * 0.02, y, s, 0, TAU); ctx.fill();
            }
        },
        leak: function (ctx, w, h, t) {
            ctx.globalCompositeOperation = "lighter";
            var x = w * (0.2 + 0.6 * (0.5 + 0.5 * Math.sin(t * 0.4))), y = h * (0.3 + 0.2 * Math.cos(t * 0.3));
            ctx.fillStyle = rad(ctx, x, y, w * 0.6, "rgba(255,140,40,0.55)", "rgba(255,60,20,0)");
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = rad(ctx, w - x, h - y, w * 0.4, "rgba(255,220,120,0.35)", "rgba(255,180,80,0)");
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = "source-over";
        },
        grain: function (ctx, w, h, t) {
            var r = rnd(Math.floor(t * 24) + 1), n = Math.round(w * h / 300);
            for (var i = 0; i < n; i++) {
                var v = r() > 0.5 ? 255 : 0;
                ctx.fillStyle = "rgba(" + v + "," + v + "," + v + "," + (0.08 + r() * 0.12) + ")";
                ctx.fillRect(r() * w, r() * h, 1.5, 1.5);
            }
            if (Math.floor(t * 3) % 4 === 0) {
                ctx.fillStyle = "rgba(255,255,255,0.12)";
                ctx.fillRect(r() * w, 0, 1.2, h);
            }
        },
        hearts: function (ctx, w, h, t) {
            var r = rnd(12), cols = ["#ff3b6b", "#ff7aa8", "#ff4d4d", "#ffb3c8"];
            for (var i = 0; i < 26; i++) {
                var x = r() * w, sp = 0.08 + r() * 0.1, s = h * (0.02 + r() * 0.03);
                var y = h + s - ((t * sp + r()) % 1.2) * (h + s * 3);
                ctx.globalAlpha = 0.85;
                ctx.fillStyle = cols[i % cols.length];
                heartPath(ctx, x + Math.sin(t * 1.5 + i) * s, y, s);
                ctx.fill();
            }
            ctx.globalAlpha = 1;
        },
        bubbles: function (ctx, w, h, t) { drawBubbles(ctx, w, h, t, 14); },
        rain: function (ctx, w, h, t) {
            var r = rnd(4);
            ctx.strokeStyle = "rgba(200,220,255,0.55)";
            ctx.lineWidth = Math.max(1, h / 500);
            for (var i = 0; i < 180; i++) {
                var x = r() * w * 1.2, sp = 1 + r() * 0.8, l = h * (0.03 + r() * 0.04);
                var y = ((t * sp + r()) % 1) * (h + l) - l;
                ctx.beginPath(); ctx.moveTo(x - y * 0.15, y); ctx.lineTo(x - y * 0.15 - l * 0.15, y + l); ctx.stroke();
            }
        },
        sparkles: function (ctx, w, h, t) {
            var r = rnd(21);
            for (var i = 0; i < 40; i++) {
                var x = r() * w, y = r() * h, ph = r() * TAU, s = h * (0.01 + r() * 0.025);
                var k = Math.max(0, Math.sin(t * 2.5 + ph));
                if (k <= 0) { continue; }
                ctx.fillStyle = i % 3 ? "rgba(255,255,255," + k + ")" : "rgba(255,230,120," + k + ")";
                ctx.beginPath();
                ctx.moveTo(x, y - s * k); ctx.quadraticCurveTo(x, y, x + s * k, y); ctx.quadraticCurveTo(x, y, x, y + s * k);
                ctx.quadraticCurveTo(x, y, x - s * k, y); ctx.quadraticCurveTo(x, y, x, y - s * k);
                ctx.fill();
            }
        },
        balloons: function (ctx, w, h, t) { drawBalloons(ctx, w, h, t, ["#ff3b6b", "#ffd23f", "#3bceac", "#5b5bff", "#b44dff"], 12, 31); },
        vignette: function (ctx, w, h) {
            var g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.hypot(w, h) * 0.55);
            g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,0.85)");
            ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
        }
    };

    /* ---------- stickers ---------- */
    function pop(t) { return t < 0.4 ? 1 - Math.pow(1 - t / 0.4, 3) * Math.cos(t / 0.4 * Math.PI * 1.2) : 1; }
    var ST = {
        subscribe: function (ctx, w, h, t) {
            var done = t > 1.6;
            var s = pop(t) * (done ? 1 : 1 - 0.06 * Math.max(0, Math.sin((t - 1.3) * 20)) * (t > 1.3 ? 1 : 0));
            ctx.save();
            ctx.translate(w / 2, h / 2); ctx.scale(s, s);
            var bw = w * 0.92, bh = h * 0.8;
            roundRect(ctx, -bw / 2, -bh / 2, bw, bh, bh * 0.18);
            ctx.fillStyle = done ? "#606060" : "#e62117";
            ctx.fill();
            ctx.fillStyle = "#fff";
            ctx.font = "800 " + Math.round(bh * 0.42) + "px Arial, sans-serif";
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillText(done ? "SUBSCRIBED" : "SUBSCRIBE", 0, bh * 0.02);
            ctx.restore();
            if (t > 0.7 && t < 2.4) {
                //Pointer moving onto the button and clicking
                var k = CS.clamp((t - 0.7) / 0.6, 0, 1), px = w * (0.95 - 0.25 * k), py = h * (1.0 - 0.35 * k);
                ctx.save();
                ctx.translate(px, py);
                var cs = h * 0.35 * (t > 1.3 && t < 1.5 ? 0.85 : 1);
                ctx.scale(cs / 24, cs / 24);
                ctx.fillStyle = "#fff"; ctx.strokeStyle = "#111"; ctx.lineWidth = 1.5;
                ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 18); ctx.lineTo(4.5, 14); ctx.lineTo(8, 21); ctx.lineTo(11, 19.5); ctx.lineTo(7.5, 13); ctx.lineTo(13, 13); ctx.closePath();
                ctx.fill(); ctx.stroke();
                ctx.restore();
            }
        },
        like: function (ctx, w, h, t) {
            var s = pop(t) * (1 + 0.06 * Math.sin(t * 5)), r = Math.min(w, h) * 0.45;
            ctx.save(); ctx.translate(w / 2, h / 2); ctx.scale(s, s);
            ctx.fillStyle = "#1e88ff"; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
            ctx.fillStyle = "#fff";
            var k = r / 24;
            ctx.beginPath();
            ctx.moveTo(-12 * k, -2 * k); ctx.lineTo(-6 * k, -2 * k); ctx.lineTo(-6 * k, 13 * k); ctx.lineTo(-12 * k, 13 * k); ctx.closePath(); ctx.fill();
            ctx.beginPath();
            ctx.moveTo(-4 * k, -2 * k); ctx.lineTo(2 * k, -14 * k); ctx.quadraticCurveTo(6 * k, -15 * k, 5 * k, -9 * k); ctx.lineTo(4 * k, -4 * k);
            ctx.lineTo(11 * k, -4 * k); ctx.quadraticCurveTo(15 * k, -3 * k, 13 * k, 2 * k); ctx.lineTo(10 * k, 11 * k); ctx.quadraticCurveTo(9 * k, 13 * k, 6 * k, 13 * k); ctx.lineTo(-4 * k, 13 * k);
            ctx.closePath(); ctx.fill();
            ctx.restore();
        },
        heart: function (ctx, w, h, t) {
            var beat = 1 + 0.12 * Math.pow(Math.abs(Math.sin(t * 3.2)), 6);
            ctx.save(); ctx.translate(w / 2, h * 0.55); ctx.scale(pop(t) * beat, pop(t) * beat);
            ctx.fillStyle = lin(ctx, 0, -h * 0.4, 0, h * 0.3, ["#ff6b8b", "#e0103a"]);
            heartPath(ctx, 0, 0, Math.min(w, h) * 0.45);
            ctx.fill();
            ctx.restore();
        },
        star: function (ctx, w, h, t) {
            ctx.save(); ctx.translate(w / 2, h / 2); ctx.scale(Math.cos(t * 2.4) * pop(t), pop(t));
            ctx.fillStyle = lin(ctx, 0, -h / 2, 0, h / 2, ["#fff3a0", "#ffc400", "#ff9f00"]);
            starPath(ctx, 0, 0, Math.min(w, h) * 0.46, 5, 0.45);
            ctx.fill();
            ctx.strokeStyle = "#c97a00"; ctx.lineWidth = Math.min(w, h) * 0.03; ctx.stroke();
            ctx.restore();
        },
        bell: function (ctx, w, h, t) {
            var a = Math.sin(t * 12) * 0.35 * Math.max(0, Math.sin(t * 1.5));
            var s = Math.min(w, h) / 24;
            ctx.save(); ctx.translate(w / 2, h * 0.12); ctx.rotate(a); ctx.scale(s * pop(t), s * pop(t));
            ctx.fillStyle = "#ffcc33";
            ctx.beginPath(); ctx.moveTo(-8, 14); ctx.quadraticCurveTo(-8, 2, 0, 2); ctx.quadraticCurveTo(8, 2, 8, 14); ctx.lineTo(10, 17); ctx.lineTo(-10, 17); ctx.closePath(); ctx.fill();
            ctx.beginPath(); ctx.arc(0, 19, 2.5, 0, TAU); ctx.fill();
            ctx.beginPath(); ctx.arc(0, 1.5, 1.5, 0, TAU); ctx.fill();
            ctx.restore();
        },
        cloud: function (ctx, w, h, t) {
            var s = Math.min(w, h);
            ctx.fillStyle = "#8a93a6";
            ctx.beginPath();
            ctx.arc(w * 0.35, h * 0.4, s * 0.2, 0, TAU); ctx.arc(w * 0.55, h * 0.32, s * 0.25, 0, TAU); ctx.arc(w * 0.72, h * 0.42, s * 0.18, 0, TAU);
            ctx.rect(w * 0.3, h * 0.4, w * 0.45, s * 0.2);
            ctx.fill();
            ctx.strokeStyle = "#5aa0ff"; ctx.lineWidth = s * 0.03; ctx.lineCap = "round";
            for (var i = 0; i < 5; i++) {
                var x = w * (0.35 + i * 0.09), y = h * 0.65 + ((t * 0.8 + i * 0.23) % 1) * h * 0.3;
                ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - s * 0.02, y + s * 0.06); ctx.stroke();
            }
        },
        news: function (ctx, w, h, t) {
            var k = CS.clamp(t / 0.5, 0, 1);
            ctx.save();
            ctx.beginPath(); ctx.rect(0, 0, w * k, h); ctx.clip();
            ctx.fillStyle = "#d0021b"; ctx.fillRect(0, 0, w, h * 0.62);
            ctx.fillStyle = "#ffffff"; ctx.fillRect(0, h * 0.62, w, h * 0.38);
            ctx.fillStyle = "#fff"; ctx.font = "900 italic " + Math.round(h * 0.38) + "px Arial, sans-serif";
            ctx.textBaseline = "middle"; ctx.fillText("BREAKING NEWS", w * 0.05, h * 0.32);
            ctx.fillStyle = "#111"; ctx.font = "700 " + Math.round(h * 0.22) + "px Arial, sans-serif";
            ctx.fillText("LIVE", w * 0.05, h * 0.82);
            ctx.fillStyle = "#d0021b";
            ctx.beginPath(); ctx.arc(w * 0.03, h * 0.82, h * 0.05 * (0.6 + 0.4 * Math.abs(Math.sin(t * 4))), 0, TAU); ctx.fill();
            ctx.restore();
        },
        arrow: function (ctx, w, h, t) {
            var b = Math.abs(Math.sin(t * 4)) * h * 0.12;
            ctx.save(); ctx.translate(w / 2, h * 0.15 + b);
            var s = Math.min(w, h) / 100;
            ctx.scale(s * pop(t), s * pop(t));
            ctx.fillStyle = "#ffe21f"; ctx.strokeStyle = "#111"; ctx.lineWidth = 4;
            ctx.beginPath(); ctx.moveTo(-14, 0); ctx.lineTo(14, 0); ctx.lineTo(14, 35); ctx.lineTo(32, 35); ctx.lineTo(0, 68); ctx.lineTo(-32, 35); ctx.lineTo(-14, 35); ctx.closePath();
            ctx.fill(); ctx.stroke();
            ctx.restore();
        },
        flame: function (ctx, w, h, t) {
            var s = Math.min(w, h);
            for (var i = 0; i < 3; i++) {
                var k = 1 - i * 0.28, fl = 1 + 0.06 * Math.sin(t * 13 + i * 2) + 0.04 * Math.sin(t * 7.3);
                ctx.fillStyle = ["#ff4b1f", "#ff9a1f", "#ffe25a"][i];
                ctx.beginPath();
                var bx = w / 2, by = h * 0.95, hh = s * 0.85 * k * fl, ww = s * 0.32 * k;
                ctx.moveTo(bx, by);
                ctx.bezierCurveTo(bx - ww * 1.4, by - hh * 0.2, bx - ww * 0.3, by - hh * 0.6, bx + Math.sin(t * 5) * ww * 0.2, by - hh);
                ctx.bezierCurveTo(bx + ww * 0.6, by - hh * 0.55, bx + ww * 1.4, by - hh * 0.25, bx, by);
                ctx.fill();
            }
        },
        notes: function (ctx, w, h, t) {
            var s = Math.min(w, h);
            ctx.fillStyle = "#ffffff";
            for (var i = 0; i < 3; i++) {
                var k = (t * 0.4 + i / 3) % 1, x = w * (0.25 + i * 0.25) + Math.sin(t * 2 + i) * s * 0.05, y = h * (0.9 - k * 0.8);
                ctx.globalAlpha = Math.sin(k * Math.PI);
                ctx.beginPath(); ctx.ellipse(x, y, s * 0.07, s * 0.05, -0.4, 0, TAU); ctx.fill();
                ctx.fillRect(x + s * 0.055, y - s * 0.3, s * 0.02, s * 0.3);
                ctx.fillRect(x + s * 0.055, y - s * 0.3, s * 0.1, s * 0.03);
            }
            ctx.globalAlpha = 1;
        }
    };

    G.draw = function (genId, ctx, w, h, t) {
        var li = CS.libraryItem(genId);
        if (!li) { return; }
        ctx.save();
        if (li.kind === "background") { (BG[li.style] || BG.gradient)(ctx, w, h, t, li.colors || ["#222", "#444", "#888"]); }
        else if (li.kind === "overlay") { (OV[li.style] || OV.sparkles)(ctx, w, h, t); }
        else if (li.kind === "sticker") { (ST[li.style] || ST.star)(ctx, w, h, t); }
        ctx.restore();
    };
    G.isOpaque = function (genId) { var li = CS.libraryItem(genId); return !!(li && li.kind === "background"); };
    G.naturalSize = function (genId) {
        var li = CS.libraryItem(genId);
        if (li && li.kind === "sticker" && (li.style === "subscribe" || li.style === "news")) { return [520, 200]; }
        return [400, 400];
    };

    /* Scenery for the transition previews (mountains at dusk) */
    G.scenery = function (w, h, variant) {
        var c = document.createElement("canvas");
        c.width = w; c.height = h;
        var ctx = c.getContext("2d");
        var sky = variant ? ["#3a2a7a", "#c78bd8", "#ffd1e8"] : ["#4b5bb8", "#a5a0e8", "#e8d8ff"];
        ctx.fillStyle = lin(ctx, 0, 0, 0, h, sky);
        ctx.fillRect(0, 0, w, h);
        var r = rnd(variant ? 7 : 3);
        for (var layer = 0; layer < 3; layer++) {
            ctx.beginPath();
            ctx.moveTo(0, h);
            var base = h * (0.45 + layer * 0.15);
            for (var x = 0; x <= w; x += w / 8) { ctx.lineTo(x, base - r() * h * 0.25); }
            ctx.lineTo(w, h);
            ctx.closePath();
            ctx.fillStyle = ["#6a5fb0", "#4b3f8f", "#2e2566"][layer];
            if (variant) { ctx.fillStyle = ["#8a5fa0", "#5d3f7f", "#36204f"][layer]; }
            ctx.fill();
        }
        return c;
    };
})();

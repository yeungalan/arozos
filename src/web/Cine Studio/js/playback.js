/*
    Cine Studio - playback

    The audio clock drives playback: every item with sound plays from a
    decoded AudioBuffer through WebAudio (volume, fades, speed and noise
    suppression applied), and video elements are muted and kept in step
    with the clock. While paused, seeking moves every visible video to
    the exact frame and redraws the stage.
*/
(function () {
    var PL = CS.play = {
        time: 0,
        playing: false
    };
    var videos = new Map();     //item id -> {el, mediaId, last}
    var voices = [];            //scheduled audio sources
    var scheduled = {};         //item id -> true while scheduled in this play session
    var startCtx = 0, startT = 0, raf = 0, renderQueued = false;
    var master = null;

    function ctx() { return CS.assets.ctx(); }
    function out() {
        if (!master) {
            master = ctx().createGain();
            master.connect(ctx().destination);
        }
        return master;
    }

    /* ---------- video elements ---------- */
    function videoFor(it) {
        var v = videos.get(it.id);
        var m = CS.P.media(it.mediaId);
        if (!m) { return null; }
        if (v && v.mediaId !== m.id) { v.el.removeAttribute("src"); v.el.load(); videos.delete(it.id); v = null; }
        if (!v) {
            var el = document.createElement("video");
            el.muted = true;
            el.playsInline = true;
            el.preload = "auto";
            el.crossOrigin = "anonymous";
            el.src = CS.assets.srcOf(m);
            el.addEventListener("seeked", function () { if (!PL.playing) { PL.requestRender(); } });
            el.addEventListener("loadeddata", function () { PL.requestRender(); });
            v = { el: el, mediaId: m.id, last: 0 };
            videos.set(it.id, v);
        }
        v.last = performance.now();
        return v;
    }
    /* Source for the renderer: the element of an item at source time st */
    PL.videoSource = function (it, st) {
        var v = videoFor(it);
        if (!v) { return null; }
        var el = v.el;
        if (!PL.playing) {
            if (el.readyState >= 1 && Math.abs(el.currentTime - st) > 0.02 && !el.seeking) {
                try { el.currentTime = st; } catch (e) { /* not seekable yet */ }
            }
        }
        return { el: el, ready: el.readyState >= 2 && !el.seeking };
    };
    PL.videoElement = function (itemId) { var v = videos.get(itemId); return v ? v.el : null; };

    function activeWindow(it) {
        //Items stay active a little around transitions so both sides can be drawn
        var pre = 0, post = 0;
        CS.P.project.transitions.forEach(function (x) {
            if (x.toId === it.id) { pre = Math.max(pre, x.duration / 2); }
            if (x.fromId === it.id) { post = Math.max(post, x.duration / 2); }
        });
        return [it.start - pre, it.start + it.duration + post];
    }

    function syncVideos(t) {
        var pr = CS.P.project;
        var seen = {};
        pr.items.forEach(function (it) {
            if (it.type !== "video") { return; }
            var win = activeWindow(it);
            var near = t >= win[0] - 1.5 && t < win[1];
            if (!near) { return; }
            seen[it.id] = true;
            var v = videoFor(it);
            if (!v) { return; }
            var el = v.el, speed = it.speed || 1;
            var srcT = it.in + CS.clamp(t - it.start, 0, it.duration) * speed;
            var inside = t >= it.start && t < it.start + it.duration;
            if (PL.playing && inside) {
                if (Math.abs(el.playbackRate - speed) > 0.001) { el.playbackRate = CS.clamp(speed, 0.0625, 16); }
                if (el.paused) {
                    if (Math.abs(el.currentTime - srcT) > 0.05) { el.currentTime = srcT; }
                    var p = el.play();
                    if (p && p.catch) { p.catch(function () { /* autoplay policy: muted video may still be blocked */ }); }
                } else if (Math.abs(el.currentTime - srcT) > 0.25) {
                    el.currentTime = srcT;
                }
            } else {
                if (!el.paused) { el.pause(); }
                if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - srcT) > 0.03) {
                    try { el.currentTime = srcT; } catch (e) { /* not seekable */ }
                }
            }
        });
        //Pause and release elements that are far away
        var now = performance.now();
        videos.forEach(function (v, id) {
            if (seen[id]) { return; }
            if (!v.el.paused) { v.el.pause(); }
            if (!CS.P.item(id) || now - v.last > 30000) {
                v.el.removeAttribute("src");
                try { v.el.load(); } catch (e) { /* ignore */ }
                if (CS.stage && CS.stage.forget) { CS.stage.forget(v.el); }
                videos.delete(id);
            }
        });
    }

    /* ---------- audio ---------- */
    function bufferFor(it) {
        if (it.type === "generated") { return CS.assets.genBufferNow(it.gen); }
        var m = CS.P.media(it.mediaId);
        if (!m) { return null; }
        if (it.denoise) {
            var d = CS.assets.denoisedBuffer(m);
            if (d) { return d; }
            CS.assets.denoised(m).catch(function () { /* stays on the original */ });
        }
        return CS.assets.buffer(m);
    }
    PL.ensureAudio = function (it) {
        if (it.type === "generated") { return CS.assets.genBuffer(it.gen); }
        var m = CS.P.media(it.mediaId);
        if (!m) { return Promise.resolve(null); }
        return it.denoise ? CS.assets.denoised(m).catch(function () { return CS.assets.audio(m); }) : CS.assets.audio(m);
    };

    /* Schedules one item on an audio context. Used by playback and by the exporter (offline context). */
    PL.scheduleItem = function (ac, dest, it, t, when, buffer, trackMuted) {
        if (!buffer || trackMuted) { return null; }
        var vol = it.volume === undefined ? 1 : it.volume;
        if (it.type === "video" && it.audioDetached) { return null; }
        if (vol <= 0) { return null; }
        var speed = it.speed || 1;
        var local = Math.max(0, t - it.start);
        if (local >= it.duration) { return null; }
        var offset = it.in + local * speed;
        if (offset >= buffer.duration) { return null; }
        var src = ac.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = speed;
        var g = ac.createGain();
        src.connect(g);
        g.connect(dest);
        var startAt = when + Math.max(0, it.start - t);
        var remain = it.duration - local;
        //Gain envelope: volume with fades
        var gp = g.gain;
        var tl = function (x) { return startAt + (x - local); };
        function volAt(x) {
            var k = vol;
            if (it.fadeIn > 0 && x < it.fadeIn) { k *= x / it.fadeIn; }
            if (it.fadeOut > 0 && x > it.duration - it.fadeOut) { k *= Math.max(0, (it.duration - x) / it.fadeOut); }
            return k;
        }
        gp.setValueAtTime(volAt(local), startAt);
        if (it.fadeIn > 0 && local < it.fadeIn) { gp.linearRampToValueAtTime(vol, tl(it.fadeIn)); }
        if (it.fadeOut > 0) {
            var fs = Math.max(local, it.duration - it.fadeOut);
            gp.setValueAtTime(volAt(fs), tl(fs));
            gp.linearRampToValueAtTime(0, tl(it.duration));
        }
        src.start(startAt, offset, remain * speed);
        return src;
    };

    function scheduleAll(t) {
        var ac = ctx(), now = ac.currentTime + 0.05;
        CS.P.project.items.forEach(function (it) {
            if (!CS.P.hasAudio(it) || scheduled[it.id]) { return; }
            if (t >= it.start + it.duration) { scheduled[it.id] = true; return; }
            var buf = bufferFor(it);
            //A clip without a sound track (the camera half of a screen and camera recording) fails to decode: nothing to play
            if (!buf) { PL.ensureAudio(it).catch(function () { /* no sound track */ }); return; }
            var tr = CS.P.track(it.trackId);
            var s = PL.scheduleItem(ac, out(), it, t, now, buf, tr && tr.muted);
            scheduled[it.id] = true;
            if (s) { voices.push(s); }
        });
    }
    function stopVoices() {
        voices.forEach(function (s) { try { s.stop(); } catch (e) { /* already stopped */ } try { s.disconnect(); } catch (e2) { /* ignore */ } });
        voices = [];
        scheduled = {};
    }

    /* ---------- transport ---------- */
    PL.duration = function () { return CS.P.duration(); };
    PL.play = function () {
        if (PL.playing) { return; }
        var dur = PL.duration();
        if (dur <= 0) { CS.toast("Add media to your timeline to play it"); return; }
        if (PL.time >= dur - 0.02) { PL.time = 0; }
        var ac = ctx();
        if (ac.state === "suspended") { ac.resume(); }
        CS.assets.stopPreview();
        PL.playing = true;
        startCtx = ac.currentTime + 0.05;
        startT = PL.time;
        stopVoices();
        scheduleAll(PL.time);
        syncVideos(PL.time);
        CS.bus.emit("play:state", true);
        loop();
    };
    PL.pause = function () {
        if (!PL.playing) { return; }
        PL.playing = false;
        cancelAnimationFrame(raf);
        stopVoices();
        videos.forEach(function (v) { if (!v.el.paused) { v.el.pause(); } });
        syncVideos(PL.time);
        CS.bus.emit("play:state", false);
        PL.requestRender();
    };
    PL.toggle = function () { if (PL.playing) { PL.pause(); } else { PL.play(); } };
    PL.seek = function (t, keepPlaying) {
        var dur = PL.duration();
        t = CS.clamp(t, 0, Math.max(0, dur));
        var was = PL.playing;
        if (was) {
            PL.playing = false;
            cancelAnimationFrame(raf);
            stopVoices();
        }
        PL.time = t;
        syncVideos(t);
        CS.bus.emit("time", t);
        if (was && keepPlaying !== false) {
            PL.playing = false;
            PL.play();
        } else {
            if (was) { CS.bus.emit("play:state", false); videos.forEach(function (v) { v.el.pause(); }); }
            PL.requestRender();
        }
    };
    PL.step = function (dt) { PL.seek(PL.time + dt); };

    function loop() {
        if (!PL.playing) { return; }
        var ac = ctx();
        var t = startT + Math.max(0, ac.currentTime - startCtx);
        var dur = PL.duration();
        if (t >= dur) {
            PL.time = dur;
            PL.pause();
            CS.bus.emit("time", PL.time);
            return;
        }
        PL.time = t;
        syncVideos(t);
        scheduleAll(t);
        if (CS.stage) { CS.stage.draw(t); }
        CS.bus.emit("time", t);
        raf = requestAnimationFrame(loop);
    }

    PL.requestRender = function () {
        if (PL.playing || renderQueued) { return; }
        renderQueued = true;
        requestAnimationFrame(function () {
            renderQueued = false;
            if (!PL.playing && CS.stage) {
                syncVideos(PL.time);
                CS.stage.draw(PL.time);
            }
        });
    };

    /* Re-schedule audio after an edit while playing (volume, trims, moves) */
    PL.refresh = function () {
        if (PL.playing) {
            var ac = ctx();
            var t = startT + Math.max(0, ac.currentTime - startCtx);
            PL.time = t;
            stopVoices();
            startCtx = ac.currentTime + 0.05;
            startT = t;
            scheduleAll(t);
        } else {
            PL.requestRender();
        }
    };
    PL.setMasterVolume = function (v) { out().gain.value = v; };

    CS.bus.on("project:changed", CS.debounce(function () { PL.refresh(); }, 40));
    CS.bus.on("project:loaded", function () {
        PL.pause();
        videos.forEach(function (v) { v.el.removeAttribute("src"); });
        videos.clear();
        PL.time = 0;
        CS.bus.emit("time", 0);
    });
})();

/*
    Reel Studio - WebAssembly worker

    Loads the Go built reelcore.wasm (source: scripts/reelwasm) and runs its
    functions off the UI thread. Messages are {id, op, args}; replies are
    {id, result} or {id, error}. Float32 sample buffers travel as
    ArrayBuffers and are transferred, not copied.
*/
importScripts("wasm_exec.js");

var ready = null;

function boot() {
    if (ready) { return ready; }
    ready = new Promise(function (resolve, reject) {
        var go = new Go();
        self.onReelCoreReady = function () { resolve(self.ReelCore); };
        var url = "reelcore.wasm";
        var start = (typeof WebAssembly.instantiateStreaming === "function")
            ? WebAssembly.instantiateStreaming(fetch(url), go.importObject).catch(function () {
                return fetch(url).then(function (r) { return r.arrayBuffer(); })
                    .then(function (b) { return WebAssembly.instantiate(b, go.importObject); });
            })
            : fetch(url).then(function (r) { return r.arrayBuffer(); })
                .then(function (b) { return WebAssembly.instantiate(b, go.importObject); });
        start.then(function (res) { go.run(res.instance); }).catch(reject);
    });
    return ready;
}

function u8(buf) { return new Uint8Array(buf); }
function floatsOut(u) {
    //Copy into a fresh, aligned buffer we can transfer back
    var copy = new Uint8Array(u.byteLength);
    copy.set(u);
    return copy.buffer;
}

function check(r) {
    if (r && typeof r === "object" && !(r instanceof Uint8Array) && r.error) { throw new Error(r.error); }
    return r;
}

var ops = {
    version: function (core) { return { result: core.version() }; },
    peaks: function (core, a) {
        var out = floatsOut(check(core.peaks(u8(a.samples), a.buckets)));
        return { result: out, transfer: [out] };
    },
    denoise: function (core, a) {
        var out = floatsOut(check(core.denoise(u8(a.samples), a.strength)));
        return { result: out, transfer: [out] };
    },
    silence: function (core, a) {
        var flat = check(core.silence(u8(a.samples), a.sampleRate, a.threshold, a.minDur));
        var spans = [];
        for (var i = 0; i + 1 < flat.length; i += 2) { spans.push([flat[i], flat[i + 1]]); }
        return { result: spans };
    },
    loudness: function (core, a) { return { result: core.loudness(u8(a.samples)) }; },
    mp4: function (core, a) {
        var tables = a.tables.map(u8);
        var descs = a.descriptions.map(function (d) { return d ? u8(d) : null; });
        var r = check(core.mp4(a.tracks, tables, descs));
        var header = floatsOut(r.header), order = floatsOut(r.order);
        return { result: { header: header, order: order }, transfer: [header, order] };
    },
    gifStart: function (core, a) { return { result: check(core.gifStart(a.width, a.height, !!a.dither)) }; },
    gifFrame: function (core, a) { return { result: check(core.gifFrame(a.id, u8(a.rgba), a.delay)) }; },
    gifFinish: function (core, a) {
        var out = floatsOut(check(core.gifFinish(a.id)));
        return { result: out, transfer: [out] };
    },
    tts: function (core, a) {
        var r = check(core.tts(a.text, a.voice || "", a.rate || 1, a.pitch || 0));
        var buf = floatsOut(r.samples);
        return { result: { samples: buf, sampleRate: r.sampleRate }, transfer: [buf] };
    },
    voices: function (core) { return { result: core.voices() }; },
    phonemes: function (core, a) { return { result: core.phonemes(a.text) }; }
};

self.onmessage = function (ev) {
    var msg = ev.data || {};
    boot().then(function (core) {
        var fn = ops[msg.op];
        if (!fn) { throw new Error("Unknown operation " + msg.op); }
        var r = fn(core, msg.args || {});
        self.postMessage({ id: msg.id, result: r.result }, r.transfer || []);
    }).catch(function (err) {
        self.postMessage({ id: msg.id, error: String(err && err.message || err) });
    });
};

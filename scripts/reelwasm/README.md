# reelwasm: the Reel Studio WebAssembly core

The Reel Studio web app ([`src/web/Reel Studio/`](../../src/web/Reel%20Studio/))
does the heavy per-sample and per-pixel work in WebAssembly, compiled from the
Go packages in this folder. The output is
`src/web/Reel Studio/wasm/reelcore.wasm`, which is committed so that ArozOS
serves it as a static file and needs no build step at run time.

This is its own Go module (`imuslab.com/arozos/reelwasm`), using only the
standard library. It is not part of the ArozOS binary.

## Build

The build is a Go program (`cmd/build`), so it runs wherever Go 1.22 or
newer is installed: Windows, macOS or Linux, with no shell or make needed.
Pick whichever is handy:

```bash
cd scripts/reelwasm
go run ./cmd/build
```

```bat
scripts\reelwasm\build.bat
```

```bash
sh scripts/reelwasm/build.sh
```

The two wrappers can be started from any folder and only run `go run
./cmd/build` in this one; flags are passed on. `-skip-tests` builds without
running the tests first, and `-out <folder>` writes somewhere other than
`src/web/Reel Studio/wasm`.

It runs `go test ./...` for the host, builds `cmd/reelcore` with `GOOS=js
GOARCH=wasm` into the web app's `wasm/` folder, and copies `wasm_exec.js` from
the same Go installation (`lib/wasm` since Go 1.24, `misc/wasm` before).
Commit both files together: the glue file must come from the Go version that
built the binary. The build uses `-trimpath` and `-buildvcs=false`, so the
output depends only on the sources and the Go version: rebuilding unchanged
sources on any operating system, at any commit, gives the same bytes.

## Packages

| Package | What it does |
|---|---|
| `dsp` | Waveform peaks for the timeline, spectral-gate noise suppression (FFT), silence detection, loudness |
| `mp4` | MP4 (ISO BMFF) muxer: builds `ftyp` + `moov` from the encoded sample tables of WebCodecs; codecs `avc1`, `vp09`, `av01`, `mp4a`, `opus` |
| `gifenc` | Animated GIF encoder with median-cut palettes, optional Floyd-Steinberg dithering and LZW |
| `tts` | Rule-based on-device speech synthesis (text normalisation, letter-to-sound rules, formant synthesis); `[pause 1.5s]` tags insert pauses |
| `cmd/reelcore` | The `syscall/js` entry point (`main_js.go`, build-tagged `js && wasm`) that registers the global `ReelCore` object |
| `cmd/build` | The portable build program described above (host only: it starts the `go` command) |

## Operations

`wasm/worker.js` loads the module in a Web Worker and answers messages
`{id, op, args}` with `{id, result}` or `{id, error}`. Typed arrays are
transferred, not copied. The page calls them through `RS.wasm.call(op, args)`.

| Op | Arguments | Result |
|---|---|---|
| `version` | none | version string |
| `peaks` | `samples` (Float32Array), `buckets` | min/max pairs per bucket |
| `denoise` | `samples`, `strength` (0 to 1) | cleaned samples |
| `silence` | `samples`, `sampleRate`, `threshold` (dBFS), `minDur` (s) | `[[start, end], ...]` in seconds |
| `loudness` | `samples` | dBFS |
| `mp4` | `tracks`, `tables`, `descriptions` | `{header, order}`; the file is `header` followed by the encoded chunks in `order` (pairs of track and sample index) |
| `gifStart` | `width`, `height`, `dither` | encoder id |
| `gifFrame` | `id`, `rgba`, `delay` (1/100 s) | true |
| `gifFinish` | `id` | GIF bytes |
| `tts` | `text`, `voice`, `rate`, `pitch` | `{samples, sampleRate}` |
| `voices` | none | voice list |
| `phonemes` | `text` | phoneme string (for tests and debugging) |

An `mp4` sample table holds 24-byte little-endian records: size `u32`, flags
`u32` (bit 0 = key frame), presentation time `f64` and duration `f64`, both in
microseconds.

## Tests

```bash
cd scripts/reelwasm && go test ./...
```

The tests run on the host (no browser needed): the muxer tests check the file
layout, sample interleaving and codec boxes, GIFs are decoded back with
`image/gif`, and the DSP and speech tests check signal properties.

# Reel Studio

A browser video editor for ArozOS: a multi-track timeline, a WebGL preview,
text, shapes, stickers, generated backgrounds and music, filters, effects,
transitions, captions, text to speech, screen / camera / audio recording,
templates, and MP4 or GIF export. Projects are `.reel` files (JSON) saved to
`user:/Reel Studio/Projects/`. Media is referenced by its path on the user's
drive, so a project reopens with its media in any browser.

## Layout

| Path | What it holds |
|---|---|
| `init.agi` | Module registration (group *Media*, opens `.reel`) |
| `backend/project.js` | AGI backend: list, save, load, delete and share projects and exports |
| `index.html`, `css/editor.css` | The editor's markup and styles (dark theme, purple accent) |
| `js/core.js` | `RS` namespace: DOM helpers, icons, menus, modals, toasts, event bus, WASM client |
| `js/data.js` | Static catalogues: aspect ratios, fonts, filters, effects, transitions, text styles, templates, library items, shortcut list |
| `js/project.js` | Project model `RS.P`: tracks, items, selection, history (undo / redo), clipboard, gap helpers |
| `js/assets.js` | Import, upload to the drive, decoding, thumbnails, waveforms, noise suppression, silence detection, speech, synthesized music and sound effects |
| `js/gen.js` | Generated visuals: animated backgrounds and stickers |
| `js/gl.js`, `js/render.js` | WebGL2 compositor (Canvas 2D fallback) and the frame renderer shared by preview and export |
| `js/playback.js` | Playback with the audio clock as master; item scheduling reused by offline mixing |
| `js/stage.js` | Preview stage: move, resize, rotate, crop, rounded or round corners, inline text editing, guides |
| `js/timeline.js` | Timeline: ruler, tracks, drag / trim / split, snapping, zoom, transitions between clips |
| `js/panels.js` | Left panels: media, record & create, content library, templates, text, transitions |
| `js/props.js` | Right property panel: captions, audio, fade, filters, effects, adjust colours, speed, text, shape, animate, speech, transition |
| `js/captions.js` | Captions: auto captions (speech recognition or timing only), SRT import / export, styles |
| `js/record.js` | Screen, camera, screen + camera and audio recording with countdown and script |
| `js/exporter.js` | Export: WebCodecs encoding muxed to MP4 in WebAssembly, GIF in WebAssembly, real-time MediaRecorder fallback |
| `js/shortcuts.js` | Keyboard shortcuts and the shortcuts dialog (Windows and Mac labels) |
| `js/app.js` | Boot, autosave, project list, rename, settings, toolbar wiring |
| `wasm/` | `reelcore.wasm`, its `wasm_exec.js` and the worker that hosts it |

## WebAssembly

Waveform peaks, noise suppression, silence detection (used by *Remove
silences* and timing-only captions), MP4 muxing, GIF encoding and speech
synthesis run in `wasm/reelcore.wasm`, inside a Web Worker so the editor stays
responsive. The sources and build script are in
[`scripts/reelwasm/`](../../../scripts/reelwasm/); rebuild with
`go run ./cmd/build` in that folder (or `build.bat` on Windows, `build.sh`
elsewhere) after changing them.

## Export

Frames are rendered by the same compositor as the preview, from per-item video
elements seeked frame by frame, and encoded with WebCodecs (H.264, else VP9,
else AV1; AAC, else Opus where the browser cannot encode AAC). The WebAssembly
muxer writes the MP4 header and the encoded chunks are assembled into a Blob.
Browsers without WebCodecs record the canvas in real time with MediaRecorder
instead. Exports are saved to `user:/Reel Studio/Exports/` and can be shared
with an ArozOS share link.

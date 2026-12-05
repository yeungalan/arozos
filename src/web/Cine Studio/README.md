# Cine Studio

A browser video editor for ArozOS: a multi-track timeline, a WebGL preview,
text, shapes, stickers, generated backgrounds and music, filters, effects,
transitions, captions, text to speech, screen / camera / audio recording,
templates, and MP4 or GIF export. Projects are `.cine` files (JSON) saved to
`user:/Cine Studio/Projects/`. Media is referenced by its path on the user's
drive, so a project reopens with its media in any browser.

This editor replaced the first Cine Studio (a minimal timeline editor) and
took its name, folder and data folder. Its `.cine` projects
(`{"app": "CineStudio", "version": 1, ...}`) are listed with the others and
converted when opened (`js/legacy.js`): clips, titles, colour clips,
transitions, crop, position, scale, colour settings and the effects that
have a counterpart; anything else is named in a notice. The first save keeps
the original as `<name>.cine.bak`. Projects saved under the editor's earlier
working name (`.reel`) open as well and are saved again as `.cine`.

Besides video, audio and images it imports what other ArozOS apps write:
layered images (`.psd`, `.psb`, `.ora`, flattened by Pixel Studio's document
worker) and Audio Studio projects (`.asproj`, their mixdown or their clips
mixed in the browser). The project keeps the document's path, so a change
saved in that app shows the next time the project opens.

## Layout

| Path | What it holds |
|---|---|
| `init.agi` | Module registration (group *Media*, opens `.cine`, and `.reel` of the earlier name) |
| `backend/project.js` | AGI backend: list, save, load, delete and share projects and exports |
| `index.html`, `css/editor.css` | The editor's markup and styles (dark theme, purple accent) |
| `js/core.js` | `CS` namespace: DOM helpers, icons, menus, modals, toasts, event bus, WASM client |
| `js/data.js` | Static catalogues: aspect ratios, fonts, filters, effects, transitions, text styles, templates, library items, shortcut list |
| `js/project.js` | Project model `CS.P`: tracks, items, selection, history (undo / redo), clipboard, gap helpers |
| `js/legacy.js` | Converts projects of the first Cine Studio into the current model |
| `js/assets.js` | Import (including layered images and Audio Studio projects), upload to the drive, decoding, thumbnails, waveforms, noise suppression, silence detection, speech, synthesized music and sound effects |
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
| `wasm/` | `cinecore.wasm`, its `wasm_exec.js` and the worker that hosts it |

## WebAssembly

Waveform peaks, noise suppression, silence detection (used by *Remove
silences* and timing-only captions), MP4 muxing, GIF encoding and speech
synthesis run in `wasm/cinecore.wasm`, inside a Web Worker so the editor stays
responsive. The sources and build script are in
[`scripts/cinewasm/`](../../../scripts/cinewasm/); rebuild with
`go run ./cmd/build` in that folder (or `build.bat` on Windows, `build.sh`
elsewhere) after changing them.

## Export

Frames are rendered by the same compositor as the preview, from per-item video
elements seeked frame by frame, and encoded with WebCodecs (H.264, else VP9,
else AV1; AAC, else Opus where the browser cannot encode AAC). The WebAssembly
muxer writes the MP4 header and the encoded chunks are assembled into a Blob.
Browsers without WebCodecs record the canvas in real time with MediaRecorder
instead. Exports are saved to `user:/Cine Studio/Exports/` and can be shared
with an ArozOS share link.

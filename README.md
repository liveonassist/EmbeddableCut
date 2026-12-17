# EmbeddableCut

_A real video editor, in any app_ 🎬✂️

EmbeddableCut is an embeddable video editing SDK built from [FreeCut](https://github.com/walterlow/freecut), a browser-based multi-track editor. It keeps that editor whole and makes it something you can build on: a framework-independent engine for editing, playback and rendering, the full editor to mount in your own app, and a headless Chrome renderer for your servers.

> **Status: pre-alpha.** The engine, the SDK, the Svelte 5 editor, URL media and the server renderer work end to end. APIs and formats still change without notice.

![The editor's workspace](./web/public/assets/landing/main.png)

## Features

Everything the editor does, the SDK keeps. Projects and media stay local: editing, preview, analysis, transcription, AI generation and export all run in the browser through WebGPU, WebCodecs, Web Workers, OPFS and the File System Access API.

### Timeline and editing

- **Multi-track timeline** with video, audio, text, image, shape, mask, Lottie and compound clip items, and several timelines per project as sequences.
- **Every pro edit:** linked audio and video, split, join, ripple, rolling, slip, slide and rate stretch, with a source monitor for insert and overwrite edits.
- **Cut-centered transitions** with live resize, alignment and source anchoring; fade, wipe, slide, flip, clock wipe, iris, dissolve, glitch, light leak and more.
- **Keyframes:** a bezier graph editor, dopesheet, easing presets, procedural motion (drift, sway, breath, spin, shake), and per-character text animation.

### Preview, effects and audio

- **Frame-accurate playback** through the engine's own clock, with fast scrub overlays, decoder prewarming and adaptive preview quality.
- **WebGPU effects:** blurs, color grading with curves, wheels and `.cube` LUTs, distortions, stylize effects, chroma key, 25 blend modes, masks and pen paths.
- **GPU scopes:** waveform, vectorscope and histogram.
- **Audio:** clip and track EQ, pitch shift, fades, faders, a master bus and LED meters, preserved through export.
- **Sidechain ducking:** click **DUCK** on the Music channel in the mixer (or right-click its track header → **Ducking…**), then check one or more audio tracks under **Duck when**. Music drops when any selected track crosses the threshold and recovers when all go quiet. Simultaneous speakers trigger the same reduction, not a deeper one. Routing is available in the main timeline and standalone sequences. Live monitoring requires AudioWorklet (HTTPS or localhost).

### Media, AI and export

- **Import without copying:** video, audio, images, GIFs, SVG and Lottie, with Apple ProRes decode, proxies, filmstrips and waveforms.
- **Media at URLs, read in place:** streamed with range requests and a shared block cache instead of downloaded, with signed-URL renewal and host-supplied authentication.
- **On-device AI:** transcription and captions, scene detection and search, text-to-speech and music generation. Nothing is uploaded.
- **Export in the browser:** MP4, WebM, MOV and MKV in H.264, H.265, VP8, VP9 or AV1; MP3, AAC and WAV audio; burned-in, sidecar or embedded subtitles.

### Rendering on servers

- **The editor's own engine, headless.** The renderer drives the same engine in Google Chrome, so a server render matches the editor's export.
- **CLIs and a container:** render, grab frames, measure layouts and apply edit operations from a script; your own service wraps them with its queues, authentication and storage.
- **Built for render nodes:** frames compose on the GPU where there is one and encode to H.264 by default (NVENC, VA-API, WebCodecs, then x264); sources headless Chrome can't decode, such as HEVC on Linux and MPEG-2, are converted first; a crashed Chrome is retried once, and every failure exits with a code your service can act on.
- **Stateless, portable jobs:** send a project document whose media are URLs, and any render node can take it; the custom effects and transitions it needs load as extension modules, and a node without them refuses the job.

## Layout & Tech Stack

**⚙️ Engine: TypeScript, no UI framework.** `engine/` holds the editor's state, editing actions, media handling, persistence, effects, transitions, renderer and clock. Hosts bundle it as source.

**🖥️ Editor: Svelte 5.** `ui/` is the editor, ported from FreeCut's React UI file for file, mountable in any page, in a shadow root or an iframe. `web/` builds it with Vite+ into a static PWA.

**🎥 Render: headless Chrome.** `render/` drives the engine in Chrome through Playwright, as CLIs and a container image for render nodes.

**🎨 Rendering stack.** WebGPU for effects, compositing, transitions, masks and scopes; WebCodecs and [Mediabunny](https://mediabunny.dev/) for decode and export; [Transformers.js](https://huggingface.co/docs/transformers.js) and Kokoro for local AI.

**❄️ Nix.** One flake provides the dev shell, the packages and CI's checks.

## Philosophy

- **The editor stays whole.** Nothing is removed or simplified to make it embeddable: an embedded editor has the full app's features, editing behavior and render fidelity, and a host trims it only where it chooses.
- **The engine owns the work.** Editing, playback and rendering live below any UI framework, so a host can drive them with or without the editor on screen.
- **One engine everywhere.** Preview, browser export and server rendering run the same code, so what an editor sees is what a server renders.
- **A full fork.** EmbeddableCut started from FreeCut and goes its own way: nothing is held back to stay mergeable, and FreeCut's fixes are ported by hand when they're worth having.

## Getting Started

Read [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md). The short version:

```bash
nix develop
just web install
just web dev    # the editor at http://localhost:5173, in Chrome, Edge, Brave, Arc, Firefox or Safari
just            # every other command
```

## Documentation

- [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md): build, run, and test from source.
- [`docs/UPSTREAM.md`](docs/UPSTREAM.md): where FreeCut's files went, and how to port a FreeCut change.
- [`docs/SCHEMAS.md`](docs/SCHEMAS.md): the versioned formats and their migration policy.
- [`docs/MEDIA.md`](docs/MEDIA.md): local files and URL media, authentication, caching.
- [`docs/RENDERING.md`](docs/RENDERING.md): preview, browser export and the server renderer; extensions on servers; performance and scaling.
- [`docs/EMBEDDING.md`](docs/EMBEDDING.md): putting the editor or its preview in a page, theming it, adding panels and tools.
- [`docs/BROWSERS.md`](docs/BROWSERS.md): what Chromium, Firefox and WebKit each support, and how the editor handles the difference.
- [`docs/BRIDGE.md`](docs/BRIDGE.md): driving an editor in an iframe or a WebView.
- [`docs/FLUTTER.md`](docs/FLUTTER.md): using EmbeddableCut from a Flutter app, and toward a native one.
- [`sdk/README.md`](sdk/README.md): driving the editor from your own app.
- [`docs/DESIGN.md`](docs/DESIGN.md) and [`docs/PRODUCT.md`](docs/PRODUCT.md): the design system and who it's for.
- [`render/AGENTS.md`](render/AGENTS.md): the render CLIs and container.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): how changes land.
- The app's user guide (`/docs` in `just web dev`) covers the editor itself.

## License

[MIT](LICENSE). EmbeddableCut is a full fork of [FreeCut](https://github.com/walterlow/freecut) and keeps its copyright notice.

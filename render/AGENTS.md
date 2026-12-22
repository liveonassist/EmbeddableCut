# Render

`render/` is `@embeddablecut/render`, the headless renderer: Node drivers that open the harness page (`headless.html` from the web build) in Google Chrome through Playwright and call `window.embeddablecut`. The engine renders exactly as it does in the editor, WebCodecs and WebGPU included. [`docs/RENDERING.md`](../docs/RENDERING.md) is the operator's view.

## Commands

From the repo root, inside `nix develop`, after `just web build`:

```bash
just render video --input project.zip --out out.mp4   # render.mjs: a bundle or document to video
just render frame --workspace DIR --project ID --at 2
just render test                                 # node --test contracts, no browser
just render test-portable                        # + Chrome, edit-operation and media suites
just render test-firefox                         # the harness in Firefox: H.264, HEVC, HLS, GPU effects
just render test-webkit                          # the harness, then the editor app, in Playwright's WebKit
just render image                                # the container image (render/Dockerfile)
```

`layout.mjs` and `edit.mjs` run the same way with `node render/<tool>.mjs`. `nix build .#render` wraps each as `embeddablecut-<tool>`.

## Layout

- `lib/contract.mjs` — the job and edit-operation schemas (zod), `HEADLESS_API_VERSION`, the edit operation names.
- `lib/render-core.mjs` — starts the harness server, maps CLI options to the app's export settings, runs a render job.
- `lib/bundle.mjs` — reads a project bundle (`editor.toBundle()`, a store-only ZIP64; classic ZIP from before) in place: its document, and each embedded asset's byte range.
- `test-bundle.mjs` — writes bundles for the suites in the SDK's layout; an asset given as a byte count is a hole in a sparse file, so `bundle.test.mjs` reads one past 4 GiB for free.
- `lib/paths.mjs` — where the built harness is: `EMBEDDABLECUT_HARNESS_DIR`, else `web/dist`.
- `server.mjs` — the static harness server (COOP/COEP/CORP, Range requests for `/media/:id`, extension modules at `/extensions/<n>/<file>`, and `PUT /output/<token>?at=<offset>`, where a render writes its file).
- The page side is `sdk/src/harness/harness.ts`: the engine's render API from `engine/src/headless/main.ts`, plus `installExtensions`, `readDocument`, `describe` and `gpu`.

## Conventions

- **Format from the repo root:** `npx oxfmt --config .oxfmtrc.json render/<file>`. `render/` has no Vite config, so `vp fmt` here formats with oxfmt's defaults (semicolons, double quotes).
- **Google Chrome, not Chromium:** export needs its H.264 and AAC encoders. Playwright uses the `chrome` channel unless `EMBEDDABLECUT_CHROME_PATH` names an executable; the dev shell sets it on x86_64 Linux. `EMBEDDABLECUT_CHROME_ARGS` adds launch flags, `EMBEDDABLECUT_CHROME_ARGS_REPLACE` replaces them.
- **The Firefox suite drives stock Firefox over WebDriver BiDi** (`lib/firefox-bidi.mjs`), not Playwright's patched build, so it tests the browser users run: `EMBEDDABLECUT_FIREFOX_PATH`, set by the dev shell on Linux, else `firefox` on the PATH. It forces `dom.webgpu.enabled`, which release Firefox sets only on Windows and Apple Silicon. Services stay on Chrome.
- **The `firefox` launcher is often a wrapper script**: `launchFirefox` starts it in its own process group and kills the group, or the browser outlives it and keeps the profile locked.
- **`lib/harness-e2e.mjs` holds the cases the Firefox and WebKit suites share**; each suite only launches its browser. A case decides by what the page reports (an adapter, HEVC in WebCodecs or the media element), never by which browser it is.
- **The WebKit suites drive Playwright's WebKit** (`lib/webkit.mjs`): on Linux nixpkgs' build of Playwright 1.64's WPE WebKit, which the repo's Playwright 1.60 drives, at `EMBEDDABLECUT_WEBKIT_PATH` (set by the dev shell, wrapped with GStreamer's plugins: without them it has no codecs). Headless only, no WebGPU, and `--features` flags don't reach Playwright's pages.
- **Replacing the source of a `<video>` that's still loading can freeze WPE WebKit for good**: its main thread deadlocks in GStreamer, tearing the pipeline down, and Playwright then reports whichever locator it was waiting for. Never provoke one in a suite. A page that stops responding at 0% CPU is this, not the app.
- **WebKit refuses private storage to an ephemeral context**, as to a private window: `webkit-editor-e2e.mjs` launches with `persistent: true`. A `dragTo` there leaves the pointer pressed until the next release, so the next `pointerdown` never fires: click once after a drag.
- **The renderer is a set of CLIs, not a service:** queues, authentication, storage and retries belong to the host's own service, which runs them (FreeCut's HTTP service and lifecycle API weren't carried). The container's entry point is `render.mjs`.
- **`render.mjs` is a job, not a session:** one render per process in a fresh Chrome, `--json` lines on stdout, an exit code per kind of failure ([`docs/RENDERING.md`](../docs/RENDERING.md#the-cli)). A Chrome crash or a lost GPU device (`window.embeddablecut.gpuLost()`) is the machine's failure, retried once in a fresh Chrome; anything else is the job's, and isn't.
- **A render's file never passes through memory:** the harness's `renderProject` takes an `outputUrl` (the server's `createOutput`), and the engine's `output` stream writes each encoded chunk there at its offset (headless Chrome's OPFS is in memory). `renderJob` checks the bytes written against the page's `fileSize`, which catches a harness that predates the stream.
- **URL media is checked before a render** (`findUnreachableMedia`): one byte of each, fetched in the page. Without it an expired or refused URL rendered as black frames and exited 0. `--media-urls` rewrites URL assets in the document itself, because the page reads a URL asset from its record, not from the job's media list.
- **Media the page can't decode is converted first** (`conformUndecodableMedia`, `lib/conform.mjs`): the harness's `probeDecodability` asks mediabunny about each video and audio source over range requests, and ffmpeg converts what fails, as MP4 with `-copyts` (the engine reads a source at its own timestamps), served at a fresh `/files/<token>` URL: the page's range cache is keyed by URL, so new bytes at an old one mix with stale ranges. Not Matroska: its millisecond timestamps land frames past the extractor's 0.1 ms tolerance. Without it, an undecodable track rendered frozen or black and exited 0.
- **Video can be encoded by ffmpeg** (`lib/encoder.mjs`, `--encoder`, `auto` by default): the harness's `framesTo` sink copies each frame out (I420 from GPU frames, RGBA from a 2D canvas) and PUTs it to `/frames/<token>`, eight at a time, measured; the server takes each as soon as it's buffered (up to 64 MiB ahead) and hands them to ffmpeg in index order, and `muxVideo` copies in the browser's file, now only audio and subtitles. Answering a PUT only once its frame was encoded let one slow frame stall the uploads behind it: 1080p moved at 95 fps instead of 165. Send frames as `Blob`s: Chrome uploads a typed-array body (or XHR) about 20× slower. A Blob's bytes stay in Chrome's in-memory blob storage until its wrapper is collected, so the harness uploads from a worker (`frame-upload-worker.ts`) and ends it every 256 MiB, which frees them; otherwise a long 4K render filled the storage and failed "Failed to fetch". Convert RGB with an explicit `out_color_matrix=bt709` rather than leaning on ffmpeg to infer it from the output tags, which older versions don't.
- **The image takes FFmpeg from [GodTamIt/ffmpeg-builds](https://github.com/GodTamIt/ffmpeg-builds)** (the `ffmpeg` stage), pinned by release and sha256: its NVENC headers stay at 12.1, so NVENC runs on NVIDIA driver 530.41 or newer, where a prebuilt FFmpeg that takes the newest headers moves that floor with each build (12.2 to 550, 13 to 570). An encoder, filter or muxer the renderer relies on belongs in that repo's `ffmpeg.toml` `[required]` list, so a release can't drop it.
- **`cli-e2e.mjs` is the CLI contract**: bundle, document and URL inputs, a range given by one end, the file written whole or not at all, JSON lines, exit codes, `--gpu hardware`, a timeout mid-render, and Chrome killed under it once (retried) and twice (exit 4).
- **Headless Chrome reads GPU output back.** A WebGPU canvas drawn into a 2D one comes out blank there on every adapter (Chrome 157, 158), so the harness always reads back (`?gpuReadback=always`, the default) and `gpu()` reports `output: 'readback'`. Don't default it to `fallback`: its probe draws a WebGPU canvas into a 2D one, which in a container without a GPU loses WebGPU for the whole page. Effects and transitions render on any adapter, software ones on the CPU; only a page with no adapter refuses GPU-effect renders (`GPU_REQUIRED`).
- **Exports compose frames on the GPU when the adapter is hardware** (`composeOn: 'auto'`; [`engine/AGENTS.md`](../engine/AGENTS.md#gpu-frames)). `gpu()` reports `software`: a software adapter composes on Canvas2D.
- **`gpu-frames-e2e.mjs` is the GPU frame contract**: frames composed on the GPU match the 2D canvas on luma PSNR, over real decoded video (H.264 and VP9, full-range BT.601, turned for display, 10-bit), with exact checks for frame order through the frames in flight, the background, color tags, cached and keyframed layers and scaled exports. It runs on the machine's adapter and on SwiftShader with `composeOn: 'gpu'` forced, so a host without a GPU tests the path. `GPU_FRAMES_ONLY=<name>` narrows its parity cases, `GPU_FRAMES_DEBUG_DIR=<dir>` keeps both frames of each.
- **The container takes NVIDIA, AMD and Intel GPUs**: `--gpus all` with the NVIDIA Container Toolkit (the image sets `NVIDIA_DRIVER_CAPABILITIES` to include `graphics`, which mounts the Vulkan driver), `--device /dev/dri` for Mesa's RADV and ANV, installed from bookworm-backports.
- **`gpu-output-e2e.mjs` is the GPU output contract**: solid-color cases whose right pixels follow from the math, each composed on the GPU and on a 2D canvas, on the machine's adapter and on SwiftShader, with readback forced (`?gpuReadback=always`). A case belongs there when it reaches a new place a GPU canvas is drawn.
- **`probeGpu` is the GPU verdict**: the harness's `gpu()`, taken once per page after Chrome's GPU process is up. For about a second after launch `requestAdapter()` returns null even on a GPU host, so `renderJob` and `frame.mjs` call it before rendering.
- `--disable-accelerated-2d-canvas` is a default launch flag (`chromeLaunchArgs`): on the container's software GL stack Chrome accelerates 2D canvases, and one drawn into another comes back empty, which blanked even the Canvas2D transitions.
- **Check pixels and frame counts, not summaries:** `export-media-video.mjs` asserts contrast in a crossfade frame and the frame count of a render at another fps, `gpu-output-e2e.mjs` exact colors.
- **`media-sources-e2e.mjs` is the source contract**: clips whose frames show their own time as bars and beep each second, at other frame rates, variable rate, starting after zero (an offset MP4, MPEG-TS), in VP9, AV1, VP8, HEVC and MPEG-2, mono and 5.1, cut, gapped and sped up; every output frame and every beep is checked against where the edit puts it. A case belongs there when a kind of source or edit can shift, drop or leak a frame or a sound. It takes about a minute.
- A change to an edit operation's shape bumps `HEADLESS_API_VERSION` in `lib/contract.mjs`, which versions `schemas/edit-operation.v<n>.schema.json`.
- **A project document is read in the page** (`readProjectDocumentInPage`), under the SDK's schema rules; `acceptProjectDocument` turns the page's verdict into the job's project or a refusal.
- **Extensions load before the first request** (`--extension`, `EMBEDDABLECUT_EXTENSIONS`), in every page a CLI opens; `describe()` reports them.
- URL media is passed to the page as the asset's URL and read there; the Node side never fetches it.

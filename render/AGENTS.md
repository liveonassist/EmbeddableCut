# Render

`render/` is `@embeddablecut/render`, the headless renderer: Node drivers that open the harness page (`headless.html` from the web build) in Google Chrome through Playwright and call `window.embeddablecut`. The engine renders exactly as it does in the editor, WebCodecs and WebGPU included. [`docs/RENDERING.md`](../docs/RENDERING.md) is the operator's view.

## Commands

From the repo root, inside `nix develop`, after `just web build`:

```bash
just render video --workspace DIR --project ID   # render.mjs: a project to video
just render frame --workspace DIR --project ID --at 2
just render serve --workspace DIR                # serve.mjs: the HTTP API on 127.0.0.1:8787
just render test                                 # node --test contracts, no browser
just render test-portable                        # + Chrome, edit-operation and media suites
just render test-firefox                         # the harness in Firefox: H.264, HEVC, HLS, GPU effects
just render image                                # the container image (render/Dockerfile)
```

`layout.mjs`, `edit.mjs` and `agent.mjs` (the lifecycle CLI over a workspace) run the same way with `node render/<tool>.mjs`. `nix build .#render` wraps each as `embeddablecut-<tool>`.

## Layout

- `lib/contract.mjs` — every request schema (zod), `HEADLESS_API_VERSION`, the edit operation names, `CHECKPOINT_RECIPE_SCHEMA_VERSION`.
- `lib/render-core.mjs` — starts the harness server and Chrome, maps CLI options to the app's export settings.
- `lib/lifecycle-store.mjs`, `lib/checkpoint-operations.mjs`, `lib/idempotency.mjs`, `lib/operation-queue.mjs` — the service's revisions, crash-safe operations, idempotent writes and single-page queue.
- `lib/paths.mjs` — where the built harness is: `EMBEDDABLECUT_HARNESS_DIR`, else `web/dist`.
- `server.mjs` — the static harness server (COOP/COEP/CORP, Range requests for `/media/:id`, extension modules at `/extensions/<n>/<file>`).
- The page side is `sdk/src/harness/harness.ts`: the engine's render API from `engine/src/headless/main.ts`, plus `installExtensions`, `readDocument`, `describe` and `gpu`.

## Conventions

- **Google Chrome, not Chromium:** export needs its H.264 and AAC encoders. Playwright uses the `chrome` channel unless `EMBEDDABLECUT_CHROME_PATH` names an executable; the dev shell sets it on x86_64 Linux. `EMBEDDABLECUT_CHROME_ARGS` adds launch flags, `EMBEDDABLECUT_CHROME_ARGS_REPLACE` replaces them.
- **The Firefox suite drives stock Firefox over WebDriver BiDi** (`lib/firefox-bidi.mjs`), not Playwright's patched build, so it tests the browser users run: `EMBEDDABLECUT_FIREFOX_PATH`, set by the dev shell on Linux, else `firefox` on the PATH. It forces `dom.webgpu.enabled`, which release Firefox sets only on Windows and Apple Silicon. Services stay on Chrome.
- **The `firefox` launcher is often a wrapper script**: `launchFirefox` starts it in its own process group and kills the group, or the browser outlives it and keeps the profile locked.
- The service binds to 127.0.0.1 and has no authentication. Put it behind something that does before exposing it; the container binds 0.0.0.0 for its own network.
- One warm page serves every request, serialized through the operation queue; scale out with more processes or containers, each with its own workspace lock.
- **Headless Chrome reads GPU output back.** A WebGPU canvas drawn into a 2D one comes out blank there on every adapter (Chrome 157, 158), so the harness always reads back (`?gpuReadback=always`, the default) and `gpu()` reports `output: 'readback'`. Don't default it to `fallback`: its probe draws a WebGPU canvas into a 2D one, which in a container without a GPU loses WebGPU for the whole page. Effects and transitions render on any adapter, software ones on the CPU; only a page with no adapter refuses GPU-effect renders (`GPU_REQUIRED`).
- **Exports compose frames on the GPU when the adapter is hardware** (`composeOn: 'auto'`; [`engine/AGENTS.md`](../engine/AGENTS.md#gpu-frames)). `gpu()` reports `software`, which `serve.mjs` warns on: a software adapter composes on Canvas2D.
- **`gpu-frames-e2e.mjs` is the GPU frame contract**: frames composed on the GPU match the 2D canvas on luma PSNR, over real decoded video (H.264 and VP9, full-range BT.601, turned for display, 10-bit), with exact checks for frame order through the frames in flight, the background, color tags, cached and keyframed layers and scaled exports. It runs on the machine's adapter and on SwiftShader with `composeOn: 'gpu'` forced, so a host without a GPU tests the path. `GPU_FRAMES_ONLY=<name>` narrows its parity cases, `GPU_FRAMES_DEBUG_DIR=<dir>` keeps both frames of each.
- **The container takes NVIDIA, AMD and Intel GPUs**: `--gpus all` with the NVIDIA Container Toolkit (the image sets `NVIDIA_DRIVER_CAPABILITIES` to include `graphics`, which mounts the Vulkan driver), `--device /dev/dri` for Mesa's RADV and ANV, installed from bookworm-backports.
- **`gpu-output-e2e.mjs` is the GPU output contract**: solid-color cases whose right pixels follow from the math, each composed on the GPU and on a 2D canvas, on the machine's adapter and on SwiftShader, with readback forced (`?gpuReadback=always`). A case belongs there when it reaches a new place a GPU canvas is drawn.
- **`probeGpu` is the GPU verdict**: the harness's `gpu()`, taken once per page after Chrome's GPU process is up. For about a second after launch `requestAdapter()` returns null even on a GPU host, so `renderJob` and `frame.mjs` call it before rendering.
- `--disable-accelerated-2d-canvas` is a default launch flag (`chromeLaunchArgs`): on the container's software GL stack Chrome accelerates 2D canvases, and one drawn into another comes back empty, which blanked even the Canvas2D transitions.
- **Check pixels and frame counts, not summaries:** `export-media-video.mjs` asserts contrast in a crossfade frame and the frame count of a render at another fps, `gpu-output-e2e.mjs` exact colors.
- Every response carries `apiVersion`; a change to a request or response shape bumps `HEADLESS_API_VERSION` in `lib/contract.mjs`. That version is upstream's: what EmbeddableCut adds (`projectDocument`, `renderer`) is announced in `/v1/capabilities` instead, so upstream's numbering stays its own.
- **A project document is read in the page** (`readProjectDocumentInPage`), under the SDK's schema rules, and refused outside the operation queue (`acceptProjectDocument`): a bad document is the client's error, and the queue treats anything thrown inside it as the page failing and recreates it.
- **Extensions load before the first request** (`--extension`, `EMBEDDABLECUT_EXTENSIONS`), in every page the service opens or recreates (`PageSession`'s `extensionUrls`); `describe()` reports them.
- URL media is passed to the page as the asset's URL and read there; the Node side never fetches it.
- A final render is conformed to the fixed 1080x1920 H.264/AAC profile with ffmpeg (`conformFinalRenderArtifact`), then checked against it with ffprobe; any field off, a full-range `yuvj420p` included, fails it with `RENDER_PROFILE_MISMATCH`. The conform forces limited range (`out_range=tv`) because Chrome's encoder can tag full range.

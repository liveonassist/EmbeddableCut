# Engine

`engine/` is `@embeddablecut/engine`: everything in the editor that runs without a UI framework. Types, timeline state and editing actions, media import and resolution, persistence, effects and transitions, the canvas and WebGPU renderer, the playback clock, export, and the headless harness's page side. Hosts consume it as TypeScript source; there's no build step.

## Commands

Run inside `nix develop` from `engine/`:

```bash
npm run check        # oxlint + type-check through Vite+ — CI gate
npx vp test run      # the test suite (jsdom by default; most files opt into node)
npm run test:coverage  # with the coverage ratchet floor in vite.config.ts
```

Or from anywhere: `just engine check`, `just engine test [filter]`.

## Layout

`src/` began as FreeCut's `src/`, and its paths still mostly match: `@/features/timeline/stores/items-store` names the same module in both. FreeCut's React UI is ported to Svelte in `ui/src/`.

- `src/types/` — the data model: `Project`, the `TimelineItem` union, `Transition`, keyframes, effects, `MediaMetadata`.
- `src/features/<feature>/{stores,services,utils,deps}` — feature state and logic. `timeline/stores/actions/` is the editing API; `timeline/stores/timeline-actions.ts` is its barrel.
- `src/shared/` — cross-feature state (`shared/state/*`: playback, selection, editor), project migrations (`shared/projects/migrations/`), transitions (`shared/timeline/transitions/`), typography, logging.
- `src/infrastructure/` — platform adapters: `gpu-*` (effects, transitions, compositor, masks, text, scopes), `storage/` (the workspace folder, OPFS, legacy IndexedDB), `analysis/`, `audio/`, `browser/`, `lottie/`, `upscale/`, `zip/` (ZIP64 over `Blob`s, for the project bundle and the SDK's).
- `src/runtime/renderer/` — the canvas/WebGPU render engine (`client-render-engine.ts`), export (`render-pipeline.ts`, `canvas-render-orchestrator.ts`) and its workers.
- `src/runtime/player/clock/Clock.ts` — the frame clock; `runtime/composition-runtime/utils/` — scene assembly, video timing and preview audio primitives.
- `src/schema/` — EmbeddableCut's portable formats: the project document, asset records, `SCHEMA_VERSIONS`, and the JSON Schema committed in `schemas/`.
- `src/headless/` — `window.embeddablecut`, the page API the render package drives.
- `src/i18n/` — i18next and every locale. `scripts/check-locale-coverage.mjs` reports what a locale lacks (`just engine locale-coverage <code>`).

## Code Style

- Formatting is oxfmt with the root `.oxfmtrc.json`: no semicolons, single quotes, 100 columns. Lint is oxlint with the root `.oxlintrc.json`.
- Files from FreeCut aren't format-clean. Format a whole one only in a commit of its own, never mixed into a change.
- New files start with `// SPDX-License-Identifier: MIT`.
- Tests sit beside their subject as `<name>.test.ts`. Start a test that needs no DOM with `// @vitest-environment node`, as most do.

## Architecture Invariants

Don't break these without an architecture discussion in the PR description.

### Boundaries

- **The engine never imports the app.** `@/` resolves only to `engine/src/` here, and `npm run check` type-checks the engine alone, so an import of anything in `ui/src/` fails. A component or hook belongs in `ui/`.
- **No UI framework, not even its types.** `engine/vite.config.ts` bans React, Svelte, Radix, Lucide, `zustand`'s React entry and `sonner`. Stores use `create` from `@/shared/state/bound-store`, notices go through `toast` from `@/shared/notifications`.
- **Cross-feature imports go through `deps/`.** A feature reaches another only inside `features/<name>/deps/*-contract.ts`; its code imports the sibling adapter (`deps/<name>.ts`). `just check architecture` enforces it, with FreeCut's layer rules and edge budgets.
- When a contract would re-export a component or hook, that export goes in the UI's `deps/<name>-ui-contract.ts` and `-ui` adapter instead.
- `shared/`, `infrastructure/`, `types/`, `config/` and `i18n/` never import `features/` or `runtime/`. `runtime/` reaches feature state only through `runtime/<engine>/deps/*-contract.ts`.

### State and editing

- Stores are zustand singletons, one per JavaScript realm. Two editors in one page share them.
- `create` in `shared/state/bound-store.ts` is zustand's signature over a vanilla store. Calling a store as a hook goes through the binding a React host installs with `bindStoreHook`; the Svelte UI reads stores through `select` and never calls them. Engine code uses `getState`, `setState` and `subscribe` only.
- i18next is initialized here without a UI plugin; a UI binds it itself (the Svelte UI's `$lib/i18n.svelte`).
- Edits go through the actions in `features/timeline/stores/actions/`, each wrapped in `execute(type, fn)` so undo captures a whole-timeline snapshot before it. A store's `_`-prefixed mutators are for actions only.
- **Undo history is per timeline, and an undo reverts only what its command did** (`stores/commands/carry-change.ts`). Compound clips, a parked Main, the tabs, the master volume and the project's settings are shared by every timeline and may have been edited from another since, so state a command can change outside its own timeline goes through `carryChange`, never back whole.
- **Host guards run in `execute`**: it diffs the snapshots around each command, and an edit that removes an item `EditGuards.remove` refuses is restored with no undo step, then reported to `onEditRefused` (`stores/edit-guards.ts`). Trims, splits (the left half keeps its id) and moves into compound clips aren't removals.
- **An action that throws inside `execute` is rolled back**: every store the snapshot covers, both history stacks and `isDirty` go back as they were, with no undo step, and the error is rethrown. Switch the composition context (`resetToRoot`) before `execute`, never inside it: the snapshot would be of another timeline than the one it's restored to.
- A host's settings policy (`settings/stores/settings-policy.ts`) swaps the settings store's actions so locked keys refuse changes, and persists the user's own values while it holds.
- `timeline-persistence.ts` is the only bridge between the stores and a saved `Project`: `buildTimelineFromStores()` out, `hydrateTimelineStoresFromProject()` in.
- Persisted projects carry `schemaVersion`; `migrateProject()` runs every migration in `shared/projects/migrations/` on load, throws `ProjectSchemaTooNewError` for a project from a newer editor and `ProjectSchemaTooOldError` for one with no version. The project schema is EmbeddableCut's, its numbering restarted at 1 when FreeCut's fifteen versions were collapsed: a change to it bumps `CURRENT_SCHEMA_VERSION` with a migration ([`docs/SCHEMAS.md`](../docs/SCHEMAS.md#the-project-schema)).
- A change to a format EmbeddableCut owns (`src/schema/`) bumps its version, adds a migration and regenerates `schemas/` (`npx vp test run src/schema -u`); `docs/SCHEMAS.md` is the checklist.

### URL media

- `storageType: 'url'` media is read where it lives: never copied, never downloaded whole on the playback path. [`docs/MEDIA.md`](../docs/MEDIA.md) is the full picture.
- **Every mediabunny read of a URL goes through `createRemoteFetch`** (`infrastructure/remote-media/`), via `createMediabunnyInputSource`: host headers, URL renewal, and the shared block cache. Build sources with that factory, never `new UrlSource` directly.
- **Every remote read names its purpose** (`NetworkRead`, `infrastructure/remote-media/network-scheduler.ts`), which sets its priority: `createMediabunnyInputSource` and `createRemoteFetch` require it. A source kept open across requests changes its `purpose` between them, as the decoder prewarm worker does.
- **A read of the network waits for `scheduler.admit`, outside the block locks**: one that waited inside a lock would hold back a more urgent reader of that block. A run the scheduler cuts keeps its completed blocks; its reader asks for the rest again.
- A preview media element of a URL goes through `watchMediaElementNetwork`, so its seeks and stalls hold back scheduled reads.
- Workers learn how to read a URL from `ObjectUrlSourceMetadata.remote`; pass `getObjectUrlSourceMetadata(src)` with any URL sent to a worker.
- `features/media-library/services/remote-media.ts` owns which URL each asset reads now, renews through the host's resolver, and moves readers over by invalidating the asset's entry in `blobUrlManager`.
- Credentials (`headers`) live only in memory, in the remote registry; `MediaMetadata.remote` and asset records never hold them.
- Remote preview `<video>` elements are CORS (`crossOrigin`, set in `VideoSourcePool`); the export engine gives remote sources no fallback element.
- **A fetch's first URL is its asset; any other is a file the asset references** (an HLS playlist's variants and segments), cached under its path beside the asset and never rewritten to the asset's current URL. Playlists (`.m3u8`) are never block-cached.
- **Every `Input` that may read a URL passes `formatOptions: MEDIA_INPUT_FORMAT_OPTIONS`**, so HLS timestamps start at the stream rather than at Unix time.
- HLS keeps its playlist MIME type; test kinds with `isVideoMimeType` (`shared/utils/media-mime.ts`), not a `video/` prefix, where a stream must count as video.
- **Nothing reads a URL asset whole on the editing path.** `getMediaBlobUrl` hands back its URL, waveform requests cap at `REMOTE_WAVEFORM_MAX_SPAN_SEC` of its source, and lazy keyframe indexes are built only for ISOBMFF. Whole-file jobs (proxies, transcription, analysis, bundles) are the exception, and stay opt-in.

### Project bundles

- **A bundle is never in memory whole**: `ZipWriter` (`infrastructure/zip/zip.ts`) makes a ZIP64 that refers to the media's `Blob`s, and `readZip` gives entries back as slices. Read a file with `readChunks`, which frees each chunk; left to the garbage collector, a 7 GB export held 1 GB, against 50 MB.
- **`readZip` also opens what the editor wrote before**: deflated JSON, and past 4 GiB a ZIP without ZIP64 whose offsets wrapped at 2^32. Keep both.
- **Every file that can be read is exported, and the others are named** (`ExportResult.unreadableFiles`). A failed write fails the export, as does a file that changes between its checksum and its copy.
- **Ask for linked files right after a click or a pick** (`requestMediaAccess`): browsers refuse to ask later, and Chrome asks once per file.
- **Check the size of a file copied from a `Blob`**: Chrome's `write(blob)` reports no error when what it copies from is cut short. Copy in slices, as WebKit reads each `Blob` into memory whole.

### Rendering

- **Source time counts from `getMediaTimeOrigin(input)`** (`infrastructure/browser/media-time-origin.ts`): an MPEG-TS file's first frame, the file's zero for every other container. Every mediabunny reader adds it before asking for a time and takes it off what the file answers, and media duration and keyframe indexes are stored in source time. A new reader that skips it plays MPEG-TS late by however far its clock started, 1.4 s from ffmpeg and up to hours from a broadcast.
- **Decoded audio goes where its timestamps put it** (`placeAudioSample`, `PlacedStereoBinWriter` in `shared/utils/audio-sample-placement.ts`), never joined end to end: a late start or a hole is silence, and AAC's priming before zero is trimmed.
- `createCompositionRenderer()` takes a plain `CompositionInputProps` snapshot, so the same engine serves preview overlays, export, thumbnails and the headless harness. Sub-compositions and media still come from `useCompositionsStore` and the media library, which is why a worker export with compositions falls back to the main thread (`WORKER_REQUIRES_MAIN_THREAD:composition`).
- **A preview renderer outlives edits:** `updateInput` gives it a new snapshot and `resize` a new canvas size, keeping its GPU pipelines, the decoders of sources still shown, loaded media and content-keyed caches, and dropping every rendered frame. Everything the factory derives from its input lives in the one `CompositionRenderInput` that `indexCompositionRenderInput` builds and `updateInput` replaces; state derived from the input anywhere else must be reset there, or the preview shows the old timeline. Only another frame rate, project size or proxy mode needs a new renderer: `updateInput` returns false.
- **GPU effect and transition pipelines compile on first use** (`ensureEffectPipeline`, `ensureTransitionPipeline`), shared per device: a project uses a few of the registry's 78, and compiling all of them at init held the first GPU frame back.
- **GPU output reaches the frame by readback where a WebGPU canvas can't be drawn.** `EffectsPipeline.requestCachedDevice` checks `gpuCanvasReachesCanvas2d`; where that fails (headless Chrome on every adapter, Chrome on NVIDIA under Linux) and the host's `setGpuReadbackPolicy` allows it, the device reads back (`infrastructure/gpu-shared/gpu-readback.ts`), else it's refused and transitions fall back to Canvas2D. A failed check isn't cached.
- **Readback rules:** pipelines configure output canvases with `configureGpuCanvas`, never `getContext('webgpu')`. A caller awaits `readGpuCanvas(canvas)` before drawing or uploading one (null means nothing to wait for, so the WebGPU path stays synchronous), and a pipeline with one shared output canvas draws through `drawGpuOutput`, which holds it from render to draw. Uploads go through `copyImageToTexture` (or `uploadExternalImage`), never `copyExternalImageToTexture`: a readback device uploads bytes, as its GPU process may have no image to share with 2D raster, and losing the device is the failure. The editor's policy is `never`: its preview draws GPU canvases where nothing waits.
- `renderProject` renders at `settings.fps`, moving the timeline there with `convertProjectFrameRate` (the same conversion as a project's frame-rate change); an explicit `inPoint`/`outPoint` is already in output frames.
- **A source shown twice at one moment is decoded once**, as a clip and its blurred copy are. `SharedVideoExtractorPool` picks an item's lane by the source time it asks for, so items at the same frame read one lane; on the DOM player, `resolveVideoTwins` finds clips that always show another's frame, and `TwinPreviewVideo` paints and registers that clip's `<video>` for them.
- **An export keeps 8 video sources open, or every source the last two frames read if that's more** (`SharedVideoExtractorPool.beginFrame`). A capped pool that evicts a source a frame still shows reopens it every frame, from its keyframe: 12 stacked clips exported 2.5× slower. The preview's shared pool keeps 6, or every source its last 2 × renderers frames that read anything read, counted across renderers (`setFrameRenderers`): eight stacked clips took 1 s a frame there instead of 5–16 ms.
- **The piece after a cut reads on in the decoder the one before it used** (`SharedVideoExtractorPool`): a lane frees up once a frame doesn't read it, and the next item takes the free one closest behind its first frame, within the 3 s jump limit. An export also starts the next clip's decoder 1.5 s early (`readAhead`), only where no lane reads on to it and none has to be taken from what's showing.
- **A decoder starts at the frame itself only from an H.264 IDR** (`decodesFromIdr`). Any other key packet may open an open GOP, where Firefox gives wrong frames, so the stream starts earlier.
- **A render holds object URLs from before it resolves them until it ends** (`blobUrlManager.holdRevocations()`): the preview replaces a clip's URL when its `<video>` fails and when the tab wakes, and a source opened on a revoked URL never loads. Filmstrip extraction holds them too, for its video fallback. A new export entry point takes the hold as well.
- Export uses WebCodecs through mediabunny; the renderer's output must match the preview frame for frame.
- **A caller can take the frames instead of the encoder** (`RenderEngineOptions.videoFrames`, an `ExportVideoFrameSink`): every frame goes to it in order, the output holds only audio and subtitles (none at all without them), and `renderProject` skips the browser's codec checks. The CLI's ffmpeg encoders use it.
- **A cancelled render rejects with an `AbortError` from whatever step it's in** (`signal` on `renderProject`, `renderTimeline` and `RenderEngineOptions`). The headless steps before the engine run through `abortableStep` (`headless/render-abort.ts`), which stops waiting at once and lets the step finish unobserved: a step wrapped there must hold nothing a cancelled render has to release. The frame loops check between frames and drain the frames in flight; the catch in `renderComposition` cancels the output and discards its file.
- **Where an export's bytes go** (`createExportOutputTarget`): a caller's `output` stream (`RenderEngineOptions`, `renderProject`) takes each chunk at its offset as it's written, which is how a server render reaches disk; otherwise an OPFS file, else a buffer. Headless Chrome's OPFS lives in memory: 1.6 GB written grew Chrome by 1.6 GB.

### GPU frames

Exports compose frames on WebGPU. These rules keep that path fast and keep its pixels matching the 2D canvas's.

- **Where frames compose is `composeOn`** (`ClientExportSettings`): `auto` (the default) uses the GPU on a hardware adapter and Canvas2D on a software one (`isSoftwareAdapter`), where SwiftShader ran a frame's shaders 15–20× slower than Canvas2D. `gpu` forces it anywhere, for tests; `canvas` never uses it. `renderSingleFrame` defaults to `canvas`; the headless frame grab to `auto`, so it shows what an export composes (as RGBA: `readImageData`, since drawing an I420 `VideoFrame` reads its BT.709 tag as BT.601 in Chrome without a GPU).
- **The path:** `startGpuFrames` → `renderGpuFrame` (`FrameRenderPass.runGpu`) → `GpuFrameOutput.readFrame`, which converts the composite over the background to I420 on the GPU and reads it back as a `VideoFrame` for the encoder. `runInFlightFrameLoop` keeps two frames reading back while the next renders.
- **Every task becomes a straight-alpha texture.** Video and images go to the GPU directly (`rendersPlainMediaOnGpu`), effects and transitions run texture to texture, and anything else is drawn on a pooled 2D canvas and uploaded. A drawn layer's GPU effects run from that one upload (`applyEffectsToTexture`); through `applyEffectsToCanvas` they were read back to a canvas and uploaded again, which made two full-frame shapes with effects 12 s for 300 frames instead of 4.6 s. `runGpu` submits everything before it returns; the composite texture is the compositor's and is overwritten by the next frame.
- **Decoded frames upload as YUV planes** (`VideoFrameUploader`), converted and turned for display in one pass, chroma read nearest as Chrome's software `drawImage` does. HDR, wide gamut, 10-bit and non-square pixels return null and go through the browser's own conversion. A device that doesn't read back copies frames with `uploadExternalImage`.
- **Layers that can't change are cached** (`GpuLayerCache`): text and shapes with no keyframes record, transform parent or text motion, and still images with effects, as long as every effect on them, an adjustment layer's included, is `timeInvariant` in the registry (unset counts as varying). A layer is dropped the first frame that doesn't draw it. Widen the rule only with a case in `render/gpu-frames-e2e.mjs`.
- **A compound clip composites on the GPU only where that matches a 2D canvas** (`isSubCompDrawnAsOnCanvas`): one with masked children, child blend modes, a running transition inside, a corner pin, or transparent content that's scaled is drawn on a canvas whole, and text, shapes and corner-pinned children are drawn on one and uploaded (`isSubCompChildDrawnOnCanvas`; as GPU glyphs they came to 27 dB). Widen either only with a parity case in `render/gpu-frames-e2e.mjs`.
- **A reversed clip decodes in windows, forwards** (`ReverseVideoFrameCache`): one frame at a time restarts the decoder at the keyframe before each, 52 s for 90 frames at a 250-frame keyframe interval against 1.0 s. The cache keeps copies of the decoded frames, never the decoder's own, since a hardware decoder stops once enough of those are held; windows share 256 MB.
- **Transition shaders mix premultiplied colors.** `TransitionPipeline.renderToTexture` and `renderTexturesToTexture` premultiply straight inputs and straighten their output, as the compositor's layers are straight.
- **A GPU frame is limited-range BT.709**, which every encoder assumes: Firefox tags its output limited whatever its frames carry, so full-range frames lost contrast there. (Chrome tags frames it converts from a canvas full-range.)
- Measured on 300 frames of 1080p30 (RTX 4090, software H.264 decode and encode): one clip 2.9 → 2.2 s, three-layer picture in picture 9.7 → 3.0 s, blur + saturation + vignette 8.3 → 1.9 s, cuts with transitions and a title 5.1 → 2.7 s. Every case is now near the 2 s decode-plus-encode floor.

### Browsers

Firefox and WebKit (Safari, `WKWebView`, WPE) are targets beside Chromium; [`docs/BROWSERS.md`](../docs/BROWSERS.md) has the differences.

- **Decide by capability, never by user agent:** `getPlatformSupport()` (`infrastructure/browser/platform-support.ts`), or a probe of the API itself.
- **Every `copyExternalImageToTexture` that may get a `<video>` or `VideoFrame` goes through `uploadExternalImage`** (`infrastructure/gpu-media/external-image-upload.ts`): Firefox refuses frames there. Chromium's path through it is the plain copy.
- **The WebGPU device is one per page, and it can go** (`infrastructure/gpu-shared/gpu-device-lifecycle.ts`): lost by the browser, released by a GPU reset or safe mode, or replaced when the user picks another GPU. Get it only from `EffectsPipeline.requestCachedDevice()`, never `requestAdapter` (headless probes and the AI workers aside), and never `destroy()` it yourself. Anything built on it either rebuilds when `getGpuDeviceGeneration()` moves on (`GpuPipelineManager.isStale`, the renderer's `releaseStaleGpu` between frames) or drops its cache in `onGpuDeviceChange`.
- **A lost device recovers by itself**: Canvas2D meanwhile, a new device after `DEVICE_RECOVERY_DELAY_MS`, a `ready` change for holders to redraw; past `MAX_DEVICE_RECOVERIES` in `DEVICE_LOSS_WINDOW_MS` it stops until `resetCachedDevice()`.
- `importExternalTexture` existing doesn't mean it works (Firefox on Linux throws): check `canImportExternalFrames(device)`.
- **A handle may wrap a `File`** (`isFileBackedHandle`, Firefox's pickers and drops): copy its bytes, never link or persist it. Check permissions with `queryHandlePermission`/`requestHandlePermission` from `storage/handles-db.ts`, which hold where there's no permission API.
- **A codec only the media element decodes** (HEVC in Firefox) decodes on the main thread only: work in a worker must fall back to the main thread for it, as export (`WORKER_REQUIRES_MAIN_THREAD:video-fallback`) and filmstrips do.
- **Blur a 2D canvas through `infrastructure/browser/canvas-blur.ts`, never `ctx.filter = 'blur(…)'`**: WebKit has no canvas filters and ignores the assignment. `drawBlurred` takes one-color drawings and masks (through a shadow, the same Gaussian), `paintFrameBlurred` whole frames in color (a Gaussian summed from shifted copies on a reduced canvas there).
- **`requestIdleCallback` is missing in WebKit**: guard it in engine code. The UI's mounts install `installIdleCallbackFallback()` for components that call it unguarded.

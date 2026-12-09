# Browsers

Chromium (Chrome, Edge, Brave, Arc) has everything the editor uses. Firefox and WebKit (Safari, `WKWebView` on iOS and macOS, WPE WebKit on Linux) run the same editor, with the differences below handled in the engine.

WebKit support is verified in Playwright's WebKit on Linux only: a WPE WebKit build that reports itself as Safari 26.4, has no WebGPU, and decodes and encodes through GStreamer. Nothing here has run on Apple hardware yet; what Safari and `WKWebView` do differently is listed under [WebKit](#webkit), marked unverified.

Hosts can see what the browser offers without sniffing it: `getPlatformSupport()` in the SDK, and `platform` in the bridge's `editor.describe`.

## Support

| | Chromium 113+ | Firefox, Windows 141+ and Apple Silicon 147+ | Firefox, Linux and Intel Macs | WebKit: Safari 26+, `WKWebView`, WPE |
| --- | --- | --- | --- | --- |
| Editing, preview, export | ✓ | ✓ | ✓ | ✓ in WPE; unverified in Safari and `WKWebView` |
| GPU effects, transitions, color, GPU AI tools | ✓ | ✓ | ✗: no WebGPU in release Firefox | Safari 26 has WebGPU: unverified. ✗ in WPE, which has none |
| Workspace | A folder on disk, or private storage | Private storage | Private storage | Private storage |
| Imported files | Linked in place, or copied | Copied | Copied | Copied |
| H.264, VP9, AV1 decode and encode | ✓ | ✓ | ✓, H.264 through the system's FFmpeg | What the platform's WebCodecs offers, which the export dialog checks. ✓ in WPE with GStreamer's plugins |
| HEVC decode | ✓ where the OS has it | Through the media element: correct, slower | Through the media element, on Linux with the system's FFmpeg | WebCodecs where the platform has it (✓ in WPE), else the media element |
| AAC encode | Native, or WASM on Linux | WASM | WASM | Native where `AudioEncoder` has it (✓ in WPE), else WASM |
| HLS preview | `<video>`, with adaptive bitrate | The engine decodes it | The engine decodes it | Safari: `<video>`, unverified. WPE: the engine decodes it |

## The differences

### Workspace

Firefox and WebKit have no File System Access API pickers (WebKit has OPFS, the API's private half), so a page can't open a folder on disk.

- **The workspace is the origin's private storage (OPFS).** The app opens it without asking; an SDK editor gets it by default (`workspace: 'opfs'`). `Editor.workspaceKind` is `'folder'`, `'private'` or `'none'`.
- **Imports are copied in.** Files from a file input or a drop are wrapped as read-only handles (`fileBackedHandle`), which the import code takes like any other; they can't be linked, so `importFiles(…, { storageMode: 'link' })` copies (`getPlatformSupport().linkedMedia`).
- **Private storage can be evicted.** Best-effort storage is capped (10 GiB in Firefox) and cleared under disk pressure. The app asks once to keep it; hosts call `editor.requestPersistentStorage()` from a user gesture, since Firefox asks the user, and read `editor.storagePersisted()`.
- **Clearing site data deletes every project.** Project bundles are the backup: the app's **Download Project**, the SDK's `toBundle()`.
- **Bundles import beside the workspace** (`embeddablecut-imports` in private storage), since there's no folder to pick.
- **Pickers are file inputs and downloads**, for media, LUTs, relinking missing media (a directory input) and saving bundles.
- A window that refuses private storage too (some private windows, and every ephemeral WebKit session, Playwright's default context included) gets the "Storage unavailable" page.

### Getting frames to the GPU

Firefox's `copyExternalImageToTexture` refuses `<video>` elements and `VideoFrame`s, and its canvas uploads read pixels back to the CPU. `uploadExternalImage` (`infrastructure/gpu-media/external-image-upload.ts`) takes every upload:

- Where the browser copies frames (Chromium), it copies as before.
- Where it doesn't but imports them (Firefox on Windows and macOS), the frame is imported as an external texture, zero-copy from the decoder, and drawn 1:1 into the destination with `textureLoad`. Plain video items also take the direct GPU path there, skipping the 2D canvas.
- Otherwise (Linux, 10-bit software-decoded frames), the frame is staged through a 2D canvas.

Mozilla's open work here is Linux-only (external textures over DMA-buf, bug 2008705); its patch for copying frames (bug 1922100) would still read them back. Nothing better is coming for Windows and macOS.

### Which GPU

WebGPU can't list a computer's GPUs: a page asks for a `low-power` or a `high-performance` adapter and gets what the browser decides (`infrastructure/gpu-shared/gpu-adapter-choice.ts`).

- **Chrome on Windows ignores the preference** ([crbug 369219127](https://issues.chromium.org/issues/369219127)) and logs a warning when given one: every page runs on the GPU Windows gave Chrome, usually the integrated one on a laptop. Only the user can change it, in Settings › System › Display › Graphics or `chrome://flags/#force-high-performance-gpu`, with a restart. The editor's integrated-GPU advice says so.
- **Where the preference is honoured** (Chrome on a dual-GPU Mac), the two requests return different adapters, and the editor offers the choice.
- The editor requests the browser's default unless a choice says otherwise, so Windows Chrome logs nothing, and probes both preferences only when it may have to ask.
- Decoding stays on whatever GPU the browser decodes on; choosing the other for rendering can add a copy between GPUs per frame.

### HEVC

Firefox's WebCodecs has no HEVC; its `<video>` plays it through the OS. Shipping a software HEVC decoder would carry HEVC's patent licensing, so the engine decodes it through the media element instead (`infrastructure/browser/media-element-video-decoder.ts`), as a mediabunny decoder on the main thread:

- Each GOP so far is remuxed into a small MP4, loaded into a `<video>`, and its frames captured by seeking, emitted in presentation order once HEVC's reorder window has passed. Open GOPs keep their leading pictures with the GOP they reference.
- **Every later MP4 opens with the stream's first keyframe.** In macOS's decoder, Firefox draws nothing from a file that starts on a CRA (an open GOP's keyframe) but decodes it behind an IDR (measured on GitHub's macOS ARM64 runners, Firefox 161; real Mac hardware is untried). A read that itself starts on a CRA, as a seek into the middle of an open-GOP file does, has no IDR to open with and still draws nothing there.
- **It's slow.** Each seek decodes from the GOP's keyframe: about 13 s for 60 frames of 1080p in headless Firefox on Linux. Preview playback is the `<video>` itself and runs at full speed; scrubbing, transitions, thumbnails and export pay the cost.
- Workers have no media element: import thumbnails are taken on the main thread, filmstrips fall back to `<video>` extraction, and export falls back from its worker to the main thread.
- Untagged SD HEVC can look slightly different in color: Firefox's `<video>` and WebCodecs assume different YUV matrices for video that doesn't say. Camera footage is tagged.

### HLS

Chromium and Safari play an HLS playlist in a `<video>`; Firefox doesn't. There the preview decodes it like ProRes, through mediabunny and the same fetch layer export uses, and its audio goes through the custom decoder. The highest-bandwidth variant is decoded; there's no adaptive bitrate.

### WebKit

WebKit takes the paths Firefox does where it lacks the same things: private storage and copied imports, file inputs for pickers, the engine's HLS decode where `<video>` has none (WPE). What only WebKit lacks:

- **No canvas filters.** `ctx.filter` sits behind a flag in WebKit 26 (`CanvasFilters`), and assigning it does nothing, so feathered masks came out hard-edged. Blurs go through `infrastructure/browser/canvas-blur.ts`: masks and softened text glyphs blur through a canvas shadow, a Gaussian of the same deviation as CSS `blur()` (a 12 px feather ramps over 78 px in WPE, 74 in Firefox), and the Canvas2D blur dissolve, which runs only without WebGPU, sums shifted, Gaussian-weighted copies of a reduced frame (its steepest step at full blur is 8.9 in WPE, 8.5 through Firefox's filter). `getPlatformSupport().canvasFilters` says which.
- **No `requestIdleCallback`** (behind a flag too), which the editor's components call unguarded. `mountEditor`, `mountApp` and `mountPreview` install a fallback that runs the callback on the next task (`infrastructure/browser/idle-callback.ts`); without it the editor page failed to load.
- **The service worker's first install** reports `installed` after `clients.claim()` has made it the controller, which read as an update and showed "A new version is available" over every first visit. An update is now a worker that started installing while another controlled the page.
- Workers have no `OfflineAudioContext`, as in Chromium: an export with audio moves from its worker to the main thread.

Unverified without Apple hardware, and where to look first:

- **WebGPU in Safari 26 and `WKWebView`.** Frame uploads go through `uploadExternalImage`, which probes whether the device copies `VideoFrame`s, imports them, or needs the 2D-canvas stage, and the effects pipeline probes whether a WebGPU canvas draws into a 2D one; neither probe has met Safari's answers. Whether `WKWebView` exposes `navigator.gpu` at all is unconfirmed.
- **Codecs.** Safari's WebCodecs has H.264 and HEVC through VideoToolbox; VP9 and AV1 depend on the hardware. The export dialog offers what `isConfigSupported` accepts, so nothing is assumed, but Safari's answers haven't been seen. Whether its `AudioEncoder` takes AAC is unconfirmed; the WASM encoder takes over if not (checked in WPE with AAC hidden from `AudioEncoder`).
- **Storage.** Safari's tracking prevention can delete a site's script-writable storage, OPFS included, after seven days of use without a visit, outside home-screen web apps; whether `navigator.storage.persist()` exempts it is unconfirmed. Bundles are the backup. A `WKWebView` serving the page from a custom scheme or `file:` may refuse OPFS altogether, which lands on "Storage unavailable".
- **Audio.** In WPE an `AudioContext` starts suspended, and the preview resumes it from play (a key or click), which reached the meters. Safari's gesture rules for audio are stricter and weren't exercised, nor was pitch-corrected playback (an `AudioWorklet`).
- **iOS.** No directory input, so relinking missing media by folder isn't possible there; and its memory limits for workers and WASM are lower than a desktop's.

### Smaller things

- Scrollbars are styled with `scrollbar-color` behind a Firefox-only `@supports`, since Chromium lets the standard properties replace its `::-webkit-scrollbar` styling.
- The eyedropper is the editor's own, in every browser.
- `performance.memory` and `navigator.userAgentData` have fallbacks.

## Testing

`just render test-firefox` renders through the harness in stock Firefox over WebDriver BiDi and probes the output: H.264 to H.264/AAC, HLS, a GPU effect and HEVC, checked against their sources, and the blurs of a feathered mask and a blur dissolve. WebGPU is forced on, as Linux release Firefox doesn't enable it. Zero-copy uploads need Windows or macOS, so they aren't exercised on Linux.

`just render test-webkit` runs the same harness cases in Playwright's WebKit (`render/webkit-e2e.mjs`), then drives the editor app there (`render/webkit-editor-e2e.mjs`): the private workspace opens, a clip imported through the file input is copied in and dragged to the timeline, plays, and exports to H.264/AAC from the export dialog, checked with ffprobe. The GPU cases skip, as WPE has no WebGPU. The dev shell sets `EMBEDDABLECUT_WEBKIT_PATH` on Linux to nixpkgs' build of Playwright's WebKit (Playwright 1.64's, revision 2370, WPE WebKit 2.55), wrapped with GStreamer's plugins, without which it has no codecs at all; the repo's Playwright 1.60 drives it. nixpkgs drops its GTK browser, so it runs headless only. Elsewhere, `npx playwright install webkit` and leave the variable unset.

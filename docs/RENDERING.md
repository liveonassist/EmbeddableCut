# Rendering

EmbeddableCut renders in three places, and all three run the same engine code:

- **The preview** in the editor, which draws with the engine's canvas and WebGPU renderer over the DOM composition.
- **Export in the browser**: the editor's export dialog, or `editor.export()` in the SDK.
- **The renderer** in `render/`: CLIs and a container image that drive the same engine in headless Google Chrome, for servers.

An SDK export and a server render call the same functions (`renderProject` and `renderFrame` in `engine/src/headless/main.ts`), with the same codec fallbacks, fonts, effects and transitions. A server render matches the browser's export as long as both run the same build of the engine and the same extensions.

Without WebGPU, a render of a project with GPU effects fails rather than drop them. `renderProject` and `renderTimeline` take `gpuEffects: 'skip-if-unavailable'` to render without them instead, as the editor's preview does in such a browser, with a `WEBGPU_EFFECTS_SKIPPED` warning; the SDK's `export()` and the bridge's `render.export` pass it through. The CLI and the HTTP API don't offer it.

`renderProject` and `renderTimeline` take a `signal` (an `AbortSignal`) that cancels the render: it rejects with a `DOMException` named `AbortError`, at once between the steps that prepare it (fonts, codec and GPU checks, media URLs), and before the next frame once it renders. An aborted signal starts nothing. The encoder, the decoders and the partial file are released, and the editor's own state (its compositions, media library and GPU device) is left as it was. The SDK's `export({ signal })` passes it through, and the bridge cancels a `render.export` with `request.cancel` ([`BRIDGE.md`](BRIDGE.md#cancelling-a-request)). The CLI cancels on a signal of its own ([below](#the-cli)).

## The CLI

`render/render.mjs` (`embeddablecut-render`, and the container's entry point) renders one project to one file. It's a tool for a host's own service to run, the way a renderer CLI is: the service queues jobs, fetches inputs, uploads results and retries; the CLI renders. From the repo root, after `just web build`:

```sh
node render/render.mjs --input project.zip --out out.mp4               # a bundle: editor.toBundle()
node render/render.mjs --input document.json --out out.mp4             # a document: editor.toDocument()
just render video --workspace ~/Projects --project <id> --out out.mp4  # a project in a workspace folder
just render frame --workspace ~/Projects --project <id> --at 2
```

- **Inputs.** A bundle carries the document and its local media in one store-only ZIP64, of any size, read in place: nothing is extracted. A document's URL assets are read from their URLs; its local assets come from `--workspace`. `--media-urls urls.json` (`{ "<asset id>": "<url>" }`, or `{ url, expiresAt }`) gives URL assets the URLs signed for this render, for a job that waited past its document's.
- **Media is checked first.** Every URL asset gets a one-byte range request from the page before rendering; one that fails (expired, refused, gone) fails the job with `MEDIA_UNREACHABLE` rather than rendering it as black frames and silence.
- **Media the browser can't decode is converted.** Headless Chrome on Linux decodes HEVC only through VA-API, so an iPhone's HEVC clip, MPEG-2 or a container it can't read is converted by ffmpeg first (to H.264 at CRF 12, 10-bit kept, audio copied where it can be, timestamps kept, and MPEG-TS kept MPEG-TS, whose time counts from its first frame) and rendered from that, with a `MEDIA_CONVERTED` warning. A source ffmpeg can't read either fails with `MEDIA_UNDECODABLE` (exit `2`). The conversion is written beside `--out` and removed when the render ends.
- **Output.** `--codec`, `--container`, `--resolution`, `--fps`, `--quality`, `--in`, `--out-sec`, `--duration` and `--audio-only` pick it. The page writes the file as it encodes, so it's never whole in memory, into `<out>.partial`, moved to `--out` (its extension following the container used) once whole. A failed render leaves no file.
- **`--json`** prints JSON lines: `progress` (`phase`, `percent`), `info`, `warning`, then one `result` (`out`, `fileSize`, `durationSeconds`, `effectiveSettings`, `gpu`) or `error` (`code`, `message`).
- **Exit codes:** `0` rendered, `1` the render failed, `2` bad arguments or input (`MISSING_MEDIA`, `MEDIA_UNREACHABLE`, `MEDIA_UNDECODABLE`, `SCHEMA_TOO_NEW`, `EXTENSION_MISSING`, ...), `3` no usable GPU, `4` Chrome crashed twice, `5` past `--timeout` (seconds, 1800 by default), `143` (SIGTERM), `130` (SIGINT) or `129` (SIGHUP) cancelled (`CANCELLED`): a cancelled render stops at once, isn't retried, and leaves no file, and the ffmpeg processes it started end with it.
- **Crashes.** When Chrome or its page crashes, or the page loses its GPU device, the CLI renders again in a fresh Chrome, once, and warns `CHROME_CRASHED`.
- **`--encoder`** picks what encodes the video. `auto` (the default) is the best ffmpeg encoder this machine has for the codec: NVENC, then VA-API, then x264, x265, SVT-AV1 or libvpx; `webcodecs` is the browser's own; or name one (`h264_nvenc`, `hevc_vaapi`, `libx264`, ...), which fails with `3` (`ENCODER_UNAVAILABLE`) where it can't run. With ffmpeg, the page sends each composed frame's pixels to the CLI, which pipes them to ffmpeg and muxes in the browser's audio and subtitles, MP4 and MOV with their index up front. The result says which encoder ran (`videoEncoder`; `copy` when a lone unedited clip's packets were copied).
- **`--encoder auto-fast`** keeps `auto`'s hardware preference. For H.264 without a working hardware encoder, it uses WebCodecs if the browser supports the requested dimensions and bitrate, avoiding a raw frame upload to ffmpeg. Otherwise it uses x264 `faster` with bounded threads and lookahead for shared hosts. Other codecs behave as in `auto`. Use `auto` when compression efficiency matters more than latency.
- **`--gpu hardware`** fails with `3` (`GPU_UNAVAILABLE`) unless frames compose on a hardware GPU, so a node whose driver didn't reach the container fails fast instead of rendering several times slower.
- `--strict` fails on any validation warning, `--allow-missing-media` renders missing media as gaps. `--extension a.js,b.js` installs extensions first. `nix build .#render` wraps each tool as `embeddablecut-<tool>`.

### From the editor to a server

A project the client can't render goes to the server as a file, so nothing holds a connection open while it renders:

- **A bundle**: `await editor.toBundle()` is the document and every local file the timeline uses, in one ZIP64 file, of any size. Upload it; the job is `--input project.zip`.
- **A document over uploaded media**: upload what `editor.media.pending()` lists (`editor.media.read(id)` gives each file's bytes), point each asset at its upload with `editor.media.replaceWithUrl(id, { url, key })`, then send `editor.toDocument()`, a few kilobytes ([deferred uploads](MEDIA.md#deferred-uploads)). Media already uploaded isn't sent again, and the backend signs URLs for each job with `--media-urls`.

### Project documents

A project document (see [`SCHEMAS.md`](SCHEMAS.md)) is what a stateless renderer wants: the project and every asset it uses. URL assets are read by the page straight from their URLs, through the same range cache as the browser ([`MEDIA.md`](MEDIA.md)), so a render node needs network access to them, not copies. Workspace assets are read from `--workspace` by id. A document the schema reader refuses fails with its `SchemaError` code (`SCHEMA_TOO_NEW`, `SCHEMA_INVALID`, ...), and one needing an extension the renderer lacks with `EXTENSION_MISSING`.

### Extensions

A project with a custom effect or transition renders on a server only if the server has the extension. `--extension` (or `EMBEDDABLECUT_EXTENSIONS`, comma-separated) names ES module files; the page imports each and installs its default export, one `Extension` or an array, before rendering. A document whose `requires` names one the renderer lacks is refused, not rendered wrong.

Write an extension once and load the same module in the editor (`createEditor({ extensions })` or `editor.extensions.install`) and on the server. The module runs in the harness page, so it must be self-contained: no bare imports, nothing but browser APIs.

## Containers

`just render image` builds `render/Dockerfile`: Node, Google Chrome (for its H.264 and AAC encoders), the Vulkan drivers for AMD and Intel GPUs, ffmpeg, and fonts.

```sh
docker run --rm --gpus all \
  -v /srv/jobs:/jobs \
  -v /srv/extensions:/extensions:ro -e EMBEDDABLECUT_EXTENSIONS=/extensions/looks.js \
  embeddablecut-render --input /jobs/project.zip --out /jobs/out.mp4 --json --gpu hardware
```

The image's entry point is the render CLI; its arguments are the CLI's.

- **GPU.** Pass one through and frames are composed on it: NVIDIA with `--gpus all` (Docker) or `--device nvidia.com/gpu=all` (Podman, CDI) and the NVIDIA Container Toolkit on the host; AMD and Intel with `--device /dev/dri`, through the Mesa drivers in the image. The same flags give ffmpeg NVENC (the image asks for the toolkit's `video` capability) and VA-API (`EMBEDDABLECUT_VAAPI_DEVICE`, `/dev/dri/renderD128` by default); the image's FFmpeg comes from a pinned [GodTamIt/ffmpeg-builds](https://github.com/GodTamIt/ffmpeg-builds) release, whose NVENC needs NVIDIA driver 530.41 or newer (`render/Dockerfile`). Without one, Chrome's SwiftShader offers a software adapter: frames are composed on Canvas2D and GPU effects and transitions render on the CPU, correct but slow (a 720p blur costs over 100 ms a frame). Only a renderer with no adapter at all refuses GPU-effect renders (`GPU_REQUIRED`).

## Performance

On a hardware GPU an export composes each frame there: decoded video goes up as YUV planes, effects, transitions, masks and blend modes run texture to texture, titles and shapes are drawn once and kept while they show, and the finished frame comes back as the encoder's own I420, with two frames in flight. Without one, frames are composed on Canvas2D, which headless Chrome runs on the CPU.

300 frames of 1080p30, on one RTX 4090 host (headless Chrome decodes and encodes H.264 in software, which alone takes about 2 s here):

| Project | Canvas2D | GPU frames |
| --- | --- | --- |
| One clip | 2.9 s | 2.2 s |
| Three cuts, two transitions, a title | 5.1 s | 2.7 s |
| Three-layer picture in picture | 9.7 s | 3.0 s |
| Blur, saturation and vignette | 8.3 s | 1.9 s |
| Clip with six captions | 3.9 s | 2.0 s |

What's left is decoding and encoding. Chrome on Linux only decodes and encodes on the GPU through VA-API, so on these hosts it does both in software; a render uses a core or two, and a machine with many cores serves more by running more containers.

**Encoders.** Chrome's software H.264 encoder (OpenH264) is about as fast as NVENC but well behind it per bit: on the same 300 frames of 1080p it scored 25.6 dB PSNR (SSIM 0.865) at 5 Mbit/s, where NVENC scored 35.0 dB and x264 `medium` 35.6 dB (SSIM 0.909). So the CLI encodes with ffmpeg by default. Handing the frames over costs something: each frame crosses from the page to ffmpeg as raw I420, and Chrome uploads at most about 550 MB/s, so 1080p moves at about 170 fps and 4K at about 45. 600 frames of 1080p with cuts render in 4.8 s through NVENC against 3.9 s through Chrome's encoder, and 4K is bound by the handover (41 fps against 66). Muxing adds about 0.4 s. NVENC also frees the CPU cores Chrome's encoder used.

## Scaling

The renderer is a CLI: queues, authentication, storage and retries belong to the service that runs it. Each render is one process with its own Chrome, so throughput comes from running more of them:

- **Stateless jobs scale horizontally.** A project document with URL assets needs nothing from the node it runs on.
- **Pin renderers to the editor.** Run documents only on renderers whose engine is at least as new as the editor that wrote them, with the same extensions installed; the reader refuses the rest.
- **Cache close to the media.** The page's range cache lives in Chrome's profile, which is per process. A shared HTTP cache (or a CDN) in front of the media servers is what saves bandwidth across renders.

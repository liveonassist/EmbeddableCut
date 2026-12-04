# Rendering

EmbeddableCut renders in three places, and all three run the same engine code:

- **The preview** in the editor, which draws with the engine's canvas and WebGPU renderer over the DOM composition.
- **Export in the browser**: the editor's export dialog, or `editor.export()` in the SDK.
- **The renderer** in `render/`: CLIs and a container image that drive the same engine in headless Google Chrome, for servers.

An SDK export and a server render call the same functions (`renderProject` and `renderFrame` in `engine/src/headless/main.ts`), with the same codec fallbacks, fonts, effects and transitions. A server render matches the browser's export as long as both run the same build of the engine and the same extensions.

## The CLI

From the repo root, after `just web build`:

```sh
just render video --workspace ~/Projects --project <id>                  # a workspace project
node render/render.mjs --workspace ~/Projects --document doc.json        # a project document
node render/render.mjs --workspace ~/Projects --batch jobs.json          # several jobs, one browser
just render frame --workspace ~/Projects --project <id> --at 2
```

`--codec`, `--container`, `--resolution`, `--fps`, `--quality`, `--in`, `--out-sec`, `--duration` and `--audio-only` pick the output; `--strict` fails on any validation warning. `--extension a.js,b.js` installs extensions first. `nix build .#render` wraps each tool as `embeddablecut-<tool>`.

### Project documents

A project document (see [`SCHEMAS.md`](SCHEMAS.md)) is what a stateless renderer wants: the project and every asset it uses. URL assets are read by the page straight from their URLs, through the same range cache as the browser ([`MEDIA.md`](MEDIA.md)), so a render node needs network access to them, not copies. Workspace assets are read from `--workspace` by id. A document the schema reader refuses fails with its `SchemaError` code (`SCHEMA_TOO_NEW`, `SCHEMA_INVALID`, ...), and one needing an extension the renderer lacks with `EXTENSION_MISSING`.

### Extensions

A project with a custom effect or transition renders on a server only if the server has the extension. `--extension` (or `EMBEDDABLECUT_EXTENSIONS`, comma-separated) names ES module files; the page imports each and installs its default export, one `Extension` or an array, before rendering. A document whose `requires` names one the renderer lacks is refused, not rendered wrong.

Write an extension once and load the same module in the editor (`createEditor({ extensions })` or `editor.extensions.install`) and on the server. The module runs in the harness page, so it must be self-contained: no bare imports, nothing but browser APIs.

## Containers

`just render image` builds `render/Dockerfile`: Node, Google Chrome (for its H.264 and AAC encoders), the Vulkan drivers for AMD and Intel GPUs, ffmpeg, and fonts.

```sh
docker run --rm \
  -v /srv/workspace:/workspace \
  -v /srv/extensions:/extensions:ro -e EMBEDDABLECUT_EXTENSIONS=/extensions/looks.js \
  embeddablecut-render --workspace /workspace --project <id> --out /workspace/out.mp4
```

The image's entry point is the render CLI; its arguments are the CLI's.

- **GPU.** Pass one through and frames are composed on it: NVIDIA with `--gpus all` (Docker) or `--device nvidia.com/gpu=all` (Podman, CDI) and the NVIDIA Container Toolkit on the host; AMD and Intel with `--device /dev/dri`, through the Mesa drivers in the image. Without one, Chrome's SwiftShader offers a software adapter: frames are composed on Canvas2D and GPU effects and transitions render on the CPU, correct but slow (a 720p blur costs over 100 ms a frame). Only a renderer with no adapter at all refuses GPU-effect renders (`GPU_REQUIRED`).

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

## Scaling

The renderer is a CLI: queues, authentication, storage and retries belong to the service that runs it. Each render is one process with its own Chrome, so throughput comes from running more of them:

- **Stateless jobs scale horizontally.** A project document with URL assets needs nothing from the node it runs on.
- **Pin renderers to the editor.** Run documents only on renderers whose engine is at least as new as the editor that wrote them, with the same extensions installed; the reader refuses the rest.
- **Cache close to the media.** The page's range cache lives in Chrome's profile, which is per process. A shared HTTP cache (or a CDN) in front of the media servers is what saves bandwidth across renders.

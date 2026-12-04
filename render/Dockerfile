# SPDX-License-Identifier: MIT
#
# EmbeddableCut's headless render service (FreeCut's, from upstream).
#
# Builds the harness (web/dist/) and runs serve.mjs with one warm headless Chrome.
# Google Chrome (not Chromium) is used so H.264/AAC (proprietary codecs) work.
# With a GPU passed through, frames are composed on it over WebGPU (Vulkan);
# without one, Chrome's own SwiftShader provides software WebGPU and frames are
# composed on Canvas2D, with GPU effects and transitions on the CPU.
#
# Build (context = repo root):
#   docker build -f render/Dockerfile -t embeddablecut-render .
# Run (the lifecycle service requires a writable workspace for locks/atomic writes):
#   docker run --rm -p 8787:8787 -v /path/to/EmbeddableCutProjects:/workspace embeddablecut-render
#   curl localhost:8787/health    # -> {"ok":true,"gpu":{"available":true,...},...}
# GPUs (check /health: gpu.software should be false):
#   NVIDIA (the NVIDIA Container Toolkit on the host):
#     docker run --gpus all ...            podman run --device nvidia.com/gpu=all ...
#   AMD and Intel (Mesa's RADV and ANV, in the image):
#     docker run --device /dev/dri ...      podman run --device /dev/dri ...
# Extensions: mount their modules and name them, e.g.
#   -v /srv/extensions:/extensions:ro -e EMBEDDABLECUT_EXTENSIONS=/extensions/looks.js
FROM docker.io/library/node:24-bookworm

# Google Chrome (proprietary codecs), the Vulkan loader and Mesa's Vulkan
# drivers for AMD (RADV) and Intel (ANV) GPUs, fonts, and ffmpeg/ffprobe, which
# conform and check final renders. Mesa comes from bookworm-backports:
# bookworm's own 22.3 predates recent AMD and Intel GPUs.
RUN echo "deb http://deb.debian.org/debian bookworm-backports main" \
      > /etc/apt/sources.list.d/backports.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates wget gnupg \
 && wget -qO- https://dl.google.com/linux/linux_signing_key.pub \
      | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
      > /etc/apt/sources.list.d/google-chrome.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      google-chrome-stable \
      libvulkan1 vulkan-tools \
      fonts-liberation fonts-noto-color-emoji \
      ffmpeg \
 && apt-get install -y --no-install-recommends -t bookworm-backports mesa-vulkan-drivers \
 && rm -rf /var/lib/apt/lists/*

# The NVIDIA Container Toolkit mounts the driver's Vulkan ICD only for the
# graphics capability, and WebGPU runs on Vulkan; with these set, `--gpus all`
# is all a run needs.
ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=graphics,compute,utility

WORKDIR /app

# Use the system Google Chrome; don't download Playwright's bundled Chromium.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Install deps (ignore lifecycle scripts: the prepare hook sets up git hooks,
# which aren't present/needed in the image).
COPY package.json package-lock.json ./
COPY engine/package.json engine/
COPY sdk/package.json sdk/
COPY ui/package.json ui/
COPY web/package.json web/
COPY render/package.json render/
RUN npm ci --ignore-scripts

# Build the harness (web/dist/headless.html + assets).
COPY . .
RUN npm run build

# Vulkan ICDs are auto-discovered: the NVIDIA one the toolkit mounts, or Mesa's
# for a /dev/dri device; with neither, WebGPU runs on Chrome's SwiftShader.
# --no-sandbox is required running Chrome as root.
# (To force software even on a GPU host:
#  -e EMBEDDABLECUT_CHROME_ARGS="--no-sandbox --use-webgpu-adapter=swiftshader")
ENV EMBEDDABLECUT_CHROME_ARGS="--no-sandbox"
# The container port must accept traffic from the published Docker interface.
# Native serve.mjs runs remain loopback-only unless explicitly overridden.
ENV EMBEDDABLECUT_HOST=0.0.0.0

EXPOSE 8787
# Exec form keeps Node as PID 1 so Docker's SIGTERM reaches the graceful
# shutdown handler and releases the workspace writer lock.
CMD ["node", "render/serve.mjs", "--workspace", "/workspace", "--port", "8787"]

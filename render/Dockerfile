# SPDX-License-Identifier: MIT
#
# EmbeddableCut's headless renderer: the render CLI and everything it needs.
#
# Builds the harness (web/dist/); each run renders with its own headless Chrome.
# Google Chrome (not Chromium) is used so H.264/AAC (proprietary codecs) work.
# With a GPU passed through, frames are composed on it over WebGPU (Vulkan);
# without one, Chrome's own SwiftShader provides software WebGPU and frames are
# composed on Canvas2D, with GPU effects and transitions on the CPU.
#
# Build (context = repo root):
#   docker build -f render/Dockerfile -t embeddablecut-render .
# Run (the arguments are the render CLI's):
#   docker run --rm -v /srv/jobs:/jobs embeddablecut-render \
#     --input /jobs/project.zip --out /jobs/out.mp4 --json
# GPUs:
#   NVIDIA (the NVIDIA Container Toolkit on the host):
#     docker run --gpus all ...            podman run --device nvidia.com/gpu=all ...
#   AMD and Intel (Mesa's RADV and ANV, in the image):
#     docker run --device /dev/dri ...      podman run --device /dev/dri ...
# Extensions: mount their modules and name them, e.g.
#   -v /srv/extensions:/extensions:ro -e EMBEDDABLECUT_EXTENSIONS=/extensions/looks.js
# FFmpeg from GodTamIt/ffmpeg-builds: a pinned, checksummed release whose
# codec libraries are built in, so it needs only glibc. Its NVENC headers stay
# at 12.1 and move only by hand, so NVENC runs on NVIDIA driver 530.41 or
# newer; a prebuilt FFmpeg that takes the newest headers moves that floor
# under you. Pin a release by its manifest.toml's linux-x86_64 sha256.
FROM docker.io/library/debian:bookworm-slim AS ffmpeg
ARG FFMPEG_RELEASE=9.0.3-r3
ARG FFMPEG_SHA256=c314505ce501ab9f0ea67b3aaf6d0a12701438e2869e19cd681418ff3f367322
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates wget zstd \
 && rm -rf /var/lib/apt/lists/*
RUN wget -qO /tmp/ffmpeg.tar.zst "https://github.com/GodTamIt/ffmpeg-builds/releases/download/${FFMPEG_RELEASE}/ffmpeg-${FFMPEG_RELEASE}-linux-x86_64.tar.zst" \
 && echo "${FFMPEG_SHA256}  /tmp/ffmpeg.tar.zst" | sha256sum -c - \
 && tar --zstd -xf /tmp/ffmpeg.tar.zst -C /opt

FROM docker.io/library/node:24-bookworm

# Google Chrome (proprietary codecs), the Vulkan loader and Mesa's Vulkan
# drivers for AMD (RADV) and Intel (ANV) GPUs, the VA-API drivers ffmpeg
# encodes with on them, and fonts.
# Mesa comes from bookworm-backports:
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
 && apt-get install -y --no-install-recommends -t bookworm-backports \
      mesa-vulkan-drivers mesa-va-drivers intel-media-va-driver \
 && rm -rf /var/lib/apt/lists/*

# The NVIDIA Container Toolkit mounts the driver's Vulkan ICD only for the
# graphics capability, which WebGPU runs on, and NVENC's library only for
# video; with these set, `--gpus all` is all a run needs.
ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=graphics,video,compute,utility

# ffmpeg and ffprobe, from the stage above: they encode a render's video and
# check what it wrote. They find their libraries in lib/ beside bin/, and
# LICENSE.txt and SOURCE.txt (the source the GPL asks for) come along.
COPY --from=ffmpeg /opt/ffmpeg /opt/ffmpeg
ENV PATH="/opt/ffmpeg/bin:${PATH}"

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
ENTRYPOINT ["node", "/app/render/render.mjs"]
CMD ["--help"]

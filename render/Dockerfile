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
# FFmpeg 9.1, built here against Debian's own codec libraries, which the
# image installs below: Debian ships 5.1, and a prebuilt static FFmpeg brings
# whatever NVENC headers its builder last took, so the oldest NVIDIA driver it
# runs on moves under you. nv-codec-headers n12.1 needs driver 530.41 or newer
# (n12.2 wants 550, n13 570) and has NVENC's AV1.
FROM docker.io/library/debian:bookworm AS ffmpeg
ARG FFMPEG_VERSION=9.1
ARG FFMPEG_SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
ARG NV_CODEC_HEADERS=n12.1.14.0
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates wget xz-utils git build-essential nasm pkg-config \
      libx264-dev libx265-dev libsvtav1enc-dev libvpx-dev libva-dev libdrm-dev zlib1g-dev \
 && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch "${NV_CODEC_HEADERS}" https://github.com/FFmpeg/nv-codec-headers.git /tmp/nv \
 && make -C /tmp/nv install PREFIX=/usr/local
RUN wget -qO /tmp/ffmpeg.tar.xz "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
 && echo "${FFMPEG_SHA256}  /tmp/ffmpeg.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp \
 && cd "/tmp/ffmpeg-${FFMPEG_VERSION}" \
 && ./configure --prefix=/opt/ffmpeg --enable-gpl \
      --enable-libx264 --enable-libx265 --enable-libsvtav1 --enable-libvpx \
      --enable-vaapi --enable-ffnvcodec --enable-nvenc \
      --disable-ffplay --disable-doc --disable-debug \
 && make -j"$(nproc)" \
 && make install

FROM docker.io/library/node:24-bookworm

# Google Chrome (proprietary codecs), the Vulkan loader and Mesa's Vulkan
# drivers for AMD (RADV) and Intel (ANV) GPUs, the VA-API drivers ffmpeg
# encodes with on them, the codec libraries it was built against, and fonts.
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
 && apt-get install -y --no-install-recommends \
      libx264-164 libx265-199 libsvtav1enc1 libvpx7 libva2 libva-drm2 \
 && apt-get install -y --no-install-recommends -t bookworm-backports \
      mesa-vulkan-drivers mesa-va-drivers intel-media-va-driver \
 && rm -rf /var/lib/apt/lists/*

# The NVIDIA Container Toolkit mounts the driver's Vulkan ICD only for the
# graphics capability, which WebGPU runs on, and NVENC's library only for
# video; with these set, `--gpus all` is all a run needs.
ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=graphics,video,compute,utility

# ffmpeg and ffprobe, built in the stage above: they encode a render's video
# and check what it wrote.
COPY --from=ffmpeg /opt/ffmpeg/bin/ffmpeg /opt/ffmpeg/bin/ffprobe /usr/local/bin/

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

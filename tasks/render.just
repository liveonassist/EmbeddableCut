# SPDX-License-Identifier: MIT

# List render recipes and their descriptions.
default:
    @just --list render

# Render a project to video: `just render video --input project.zip --out out.mp4`, or `--workspace DIR --project ID`.
[working-directory('..')]
video *args:
    node render/render.mjs {{ args }}

# Grab one frame as an image: `just render frame --workspace DIR --project ID --at 2`.
[working-directory('..')]
frame *args:
    node render/frame.mjs {{ args }}

# Probe what this machine's Chrome offers for WebGPU and codecs.
[working-directory('..')]
probe:
    node render/probe.mjs

# Run the contract tests that need no browser.
[working-directory('../render')]
test:
    npm test

# Run every portable headless suite against the built harness; needs `just web build` and ffmpeg.
[working-directory('../render')]
test-portable:
    npm run test:portable

# Render through the harness in Firefox and probe the output; needs `just web build`, ffmpeg and Firefox.
[working-directory('../render')]
test-firefox:
    npm run test:firefox

# Render through the harness in Playwright's WebKit and drive the editor app there; needs `just web build`, ffmpeg and WebKit.
[working-directory('../render')]
test-webkit:
    npm run test:webkit

# Build the renderer's container image.
[working-directory('..')]
image tag="embeddablecut-render":
    docker build -f render/Dockerfile -t {{ tag }} .

# Render in the container image with a folder at /jobs: `just render image-run DIR --input /jobs/project.zip --out /jobs/out.mp4`.
image-run dir *args:
    docker run --rm -v "$(realpath {{ dir }})":/jobs embeddablecut-render {{ args }}

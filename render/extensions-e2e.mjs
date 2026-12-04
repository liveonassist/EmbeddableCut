// SPDX-License-Identifier: MIT
//
// Extensions and project documents through the render CLI. It loads an
// extension module (a custom transition drawn with Canvas 2D, so no GPU is
// needed), renders a project document that requires it, and draws it where
// the transition sits. A document requiring an extension the CLI lacks is
// refused with the code the SDK uses.
//
// Usage: node render/extensions-e2e.mjs   (requires web/dist and ffmpeg)
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { HARNESS_DIST } from './lib/paths.mjs'

const execFileAsync = promisify(execFile)
const CLI = path.join(import.meta.dirname, 'render.mjs')
const WIDTH = 320
const HEIGHT = 240
const FPS = 30
const CUT = 30
const TRANSITION = 'e2e.white-flash'

const EXTENSION_MODULE = `
export default {
  id: 'e2e.flash',
  transitions: [
    {
      definition: {
        id: '${TRANSITION}',
        label: 'White flash',
        description: 'Cuts through white',
        category: 'basic',
        icon: 'Sun',
        hasDirection: false,
        supportedTimings: ['linear'],
        defaultDuration: 10,
        minDuration: 2,
        maxDuration: 60,
      },
      renderer: {
        renderCanvas(ctx, _left, _right, _progress, _direction, canvas) {
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, canvas?.width ?? ctx.canvas.width, canvas?.height ?? ctx.canvas.height)
        },
      },
    },
  ],
}
`

const SOURCE_FRAMES = CUT * 2

/** A solid-colour clip in the workspace, as an imported media file would be. */
async function writeClip(workspace, mediaId, color) {
  const dir = path.join(workspace, 'media', mediaId)
  fs.mkdirSync(dir, { recursive: true })
  await execFileAsync('ffmpeg', [
    ...['-v', 'error', '-y', '-f', 'lavfi'],
    ...[
      '-i',
      `color=c=${color}:size=${WIDTH}x${HEIGHT}:rate=${FPS}:duration=${SOURCE_FRAMES / FPS}`,
    ],
    ...['-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(dir, 'source.mp4')],
  ])
}

function asset(id) {
  return {
    id,
    fileName: `${id}.mp4`,
    mimeType: 'video/mp4',
    fileSize: 1,
    duration: SOURCE_FRAMES / FPS,
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    codec: 'avc1.42c00d',
    bitrate: 1,
    source: { type: 'workspace' },
  }
}

/** A clip with handles on both sides of its edit, so a transition across the cut has frames to use. */
function clip(id, from, sourceStart) {
  return {
    id,
    type: 'video',
    trackId: 'v1',
    from,
    durationInFrames: CUT,
    label: id,
    mediaId: id,
    src: '',
    sourceStart,
    sourceEnd: sourceStart + CUT,
    sourceDuration: SOURCE_FRAMES,
    sourceFps: FPS,
    speed: 1,
  }
}

function document({ requires = [{ kind: 'transition', id: TRANSITION }] } = {}) {
  return {
    format: 'embeddablecut.project',
    schemaVersion: 1,
    project: {
      id: 'flash',
      name: 'Flash',
      description: '',
      createdAt: 0,
      updatedAt: 0,
      duration: (CUT * 2) / FPS,
      schemaVersion: 15,
      metadata: { width: WIDTH, height: HEIGHT, fps: FPS, backgroundColor: '#000000' },
      timeline: {
        tracks: [
          {
            id: 'v1',
            name: 'V1',
            kind: 'video',
            height: 80,
            locked: false,
            visible: true,
            muted: false,
            solo: false,
            order: 0,
          },
        ],
        items: [clip('red', 0, 0), clip('blue', CUT, CUT / 2)],
        transitions: [
          {
            id: 'flash',
            type: 'crossfade',
            presentation: TRANSITION,
            timing: 'linear',
            leftClipId: 'red',
            rightClipId: 'blue',
            trackId: 'v1',
            durationInFrames: 10,
            alignment: 0.5,
          },
        ],
      },
    },
    assets: [asset('red'), asset('blue')],
    requires,
  }
}

/** The centre pixel of frame `index` of a video, decoded by ffmpeg. */
async function centrePixel(file, index) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      ...['-v', 'error', '-i', file],
      ...['-vf', `select=eq(n\\,${index}),format=rgb24,crop=1:1:${WIDTH / 2}:${HEIGHT / 2}`],
      ...['-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    ],
    { encoding: 'buffer' },
  )
  return [...stdout.subarray(0, 3)]
}

/**
 * Renders `doc` with the CLI and the extension: its exit code and last JSON
 * line. The clips are silent, so with ffmpeg encoding the browser writes
 * nothing to mux in.
 */
async function render(workspace, extensionPath, name, doc) {
  const input = path.join(workspace, `${name}.json`)
  fs.writeFileSync(input, JSON.stringify(doc))
  const args = [CLI, '--input', input, '--workspace', workspace, '--json']
  args.push('--out', path.join(workspace, `${name}.webm`), '--extension', extensionPath)
  args.push('--codec', 'vp9', '--container', 'webm')
  const { code, stdout, stderr } = await execFileAsync(process.execPath, args, {
    maxBuffer: 16 << 20,
  }).then(
    (done) => ({ code: 0, ...done }),
    (failed) => failed,
  )
  const lines = stdout.trim().split('\n').filter(Boolean)
  return { code, last: lines.length ? JSON.parse(lines.at(-1)) : null, stderr }
}

async function main() {
  if (!fs.existsSync(path.join(HARNESS_DIST, 'headless.html'))) {
    throw new Error('web/dist/headless.html is missing; run `just web build` first')
  }
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-extensions-'))
  try {
    fs.writeFileSync(
      path.join(workspace, '.embeddablecut-workspace.json'),
      '{"schemaVersion":"2.0","createdAt":1}\n',
    )
    await writeClip(workspace, 'red', 'red')
    await writeClip(workspace, 'blue', 'blue')
    const extensionPath = path.join(workspace, 'flash-extension.js')
    fs.writeFileSync(extensionPath, EXTENSION_MODULE)

    const flash = await render(workspace, extensionPath, 'flash', document())
    assert.equal(flash.code, 0, JSON.stringify(flash.last))
    const red = await centrePixel(flash.last.out, 5)
    assert.ok(red[0] > 200 && red[1] < 60 && red[2] < 60, `frame 5 is red: ${red}`)
    const [r, g, b] = await centrePixel(flash.last.out, CUT)
    assert.ok(r > 240 && g > 240 && b > 240, `expected the flash at the cut, got ${[r, g, b]}`)

    const missing = await render(
      workspace,
      extensionPath,
      'missing',
      document({ requires: [{ kind: 'effect', id: 'e2e.not-installed' }] }),
    )
    assert.equal(missing.code, 2, missing.stderr)
    assert.equal(missing.last.code, 'EXTENSION_MISSING')

    console.log('Extension and document contract passed')
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

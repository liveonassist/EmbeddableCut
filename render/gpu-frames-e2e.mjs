// SPDX-License-Identifier: MIT
//
// GPU frame contract: a frame composed on the GPU, as exports are on a
// hardware adapter, shows what the same frame composed on a 2D canvas shows,
// and an export of GPU frames encodes them in order.
//
// The media is real decoded video in the formats and color spaces the GPU
// path converts itself (H.264 and VP9, BT.709 and full-range BT.601, rotated
// for display) and one it hands back to the browser (10-bit VP9). Frames are
// compared on luma PSNR rather than exact pixels, as the paths resample
// differently. Where the right pixels follow from the math (rotation, a
// background, an exported frame's own color, which also proves its range and
// matrix tags) they're checked exactly.
//
// Runs on the machine's adapter and on SwiftShader, forcing GPU frames there
// (`composeOn: 'gpu'`), so a host without a GPU tests the path too.
//
// Run: node render/gpu-frames-e2e.mjs   (after `just web build`; needs ffmpeg)
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { createHarnessServer } from './server.mjs'
import { chromeLaunchArgs, chromeLaunchTarget } from './lib/cli.mjs'
import { HARNESS_DIST } from './lib/paths.mjs'

const execFileAsync = promisify(execFile)

const WIDTH = 320
const HEIGHT = 180
const FPS = 30
const SECONDS = 2

/** Eight colors far apart, one per frame of `steps`, so a frame out of order shows. */
const PALETTE = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
  [0, 0, 0],
]

const geqChannel = (channel) =>
  PALETTE.map((color, index) => `eq(mod(N\\,8)\\,${index})*${color[channel]}`).join('+')
const RGB_STEPS = `format=gbrp,geq=r='${geqChannel(0)}':g='${geqChannel(1)}':b='${geqChannel(2)}'`

/**
 * Generated colors converted and tagged as BT.709: untagged, ffmpeg would
 * convert them as BT.601, and Chrome reads untagged HD as BT.709.
 */
const TO_BT709 = 'scale=out_color_matrix=bt709:out_range=tv'
const BT709_TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']

/** ffmpeg arguments per source, written as `<name>.<ext>`. */
const SOURCES = {
  bars: [
    'mp4',
    [
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FPS}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
    ],
  ],
  'bars-601-full': [
    'mp4',
    [
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FPS}`,
      '-vf',
      'scale=out_range=full:out_color_matrix=bt601',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuvj420p',
      '-colorspace',
      'smpte170m',
      '-color_primaries',
      'smpte170m',
      '-color_trc',
      'smpte170m',
      '-color_range',
      'pc',
    ],
  ],
  'bars-vp9': [
    'webm',
    [
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FPS}`,
      '-c:v',
      'libvpx-vp9',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      '2M',
    ],
  ],
  'bars-10bit': [
    'webm',
    [
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FPS}`,
      '-c:v',
      'libvpx-vp9',
      '-pix_fmt',
      'yuv420p10le',
      '-b:v',
      '2M',
    ],
  ],
  mandelbrot: [
    'mp4',
    [
      '-f',
      'lavfi',
      '-i',
      `mandelbrot=size=${WIDTH}x${HEIGHT}:rate=${FPS}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
    ],
  ],
  // Red, green, blue and white quadrants, stored on their side for a 90° display turn.
  quadrants: [
    'mp4',
    [
      '-f',
      'lavfi',
      '-i',
      `color=red:size=${HEIGHT / 2}x${WIDTH / 2}:rate=${FPS}`,
      '-f',
      'lavfi',
      '-i',
      `color=0x00ff00:size=${HEIGHT / 2}x${WIDTH / 2}:rate=${FPS}`,
      '-f',
      'lavfi',
      '-i',
      `color=blue:size=${HEIGHT / 2}x${WIDTH / 2}:rate=${FPS}`,
      '-f',
      'lavfi',
      '-i',
      `color=white:size=${HEIGHT / 2}x${WIDTH / 2}:rate=${FPS}`,
      '-filter_complex',
      `[0][1]hstack[top];[2][3]hstack[bottom];[top][bottom]vstack,format=gbrp,${TO_BT709}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      ...BT709_TAGS,
    ],
  ],
  steps: [
    'mp4',
    [
      '-f',
      'lavfi',
      '-i',
      `color=black:size=${WIDTH}x${HEIGHT}:rate=${FPS}`,
      '-vf',
      `${RGB_STEPS},${TO_BT709}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '1',
      ...BT709_TAGS,
    ],
  ],
}

async function writeSources(dir) {
  const files = {}
  for (const [name, [ext, args]] of Object.entries(SOURCES)) {
    const file = path.join(dir, `${name}.${ext}`)
    await execFileAsync('ffmpeg', ['-v', 'error', '-y', ...args, '-t', String(SECONDS), file])
    files[name] = file
  }
  files.delayed = path.join(dir, 'delayed.mp4')
  await execFileAsync('ffmpeg', [
    '-v',
    'error',
    '-i',
    files.steps,
    '-c',
    'copy',
    '-output_ts_offset',
    '0.5',
    files.delayed,
  ])

  // Mark the quadrants for a 90° clockwise display turn, as a phone does:
  // `-display_rotation` from ffmpeg 6, the `rotate` tag before it.
  const turned = path.join(dir, 'quadrants-turned.mp4')
  const copy = ['-i', files.quadrants, '-c', 'copy', turned]
  await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-display_rotation', '-90', ...copy]).catch(
    () =>
      execFileAsync('ffmpeg', [
        '-v',
        'error',
        '-y',
        ...copy.slice(0, -1),
        '-metadata:s:v:0',
        'rotate=90',
        turned,
      ]),
  )
  files.quadrants = turned
  // A logo with soft alpha, for the image path.
  const logo = path.join(dir, 'logo.png')
  await execFileAsync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0xff8800@0.6:size=96x64,format=rgba',
    '-frames:v',
    '1',
    logo,
  ])
  files.logo = logo
  await execFileAsync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=black:size=96x64:rate=${FPS}`,
    '-vf',
    RGB_STEPS,
    '-frames:v',
    String(PALETTE.length),
    '-start_number',
    '0',
    path.join(dir, 'slide-%d.png'),
  ])
  for (const index of PALETTE.keys()) {
    const name = `slide-${index}`
    files[name] = path.join(dir, `${name}.png`)
  }
  return files
}

const track = (id, order) => ({
  id,
  name: id,
  kind: 'video',
  height: 60,
  locked: false,
  syncLock: true,
  visible: true,
  muted: false,
  solo: false,
  order,
  items: [],
})

const video = (id, source, trackId, extra = {}) => ({
  id,
  type: 'video',
  trackId,
  from: 0,
  durationInFrames: SECONDS * FPS,
  label: id,
  mediaId: source,
  src: '',
  sourceStart: 0,
  sourceEnd: SECONDS * FPS,
  sourceDuration: SECONDS * FPS,
  sourceFps: FPS,
  speed: 1,
  volume: 0,
  sourceWidth: WIDTH,
  sourceHeight: HEIGHT,
  ...extra,
})

const text = (id, trackId, extra = {}) => ({
  id,
  type: 'text',
  trackId,
  from: 0,
  durationInFrames: SECONDS * FPS,
  label: id,
  text: 'GPU frames',
  fontSize: 40,
  color: '#ffffff',
  ...extra,
})

const shape = (id, trackId, extra = {}) => ({
  id,
  type: 'shape',
  trackId,
  from: 0,
  durationInFrames: SECONDS * FPS,
  label: id,
  shapeType: 'rectangle',
  fillColor: '#00c0ff',
  ...extra,
})

const compound = (id, compositionId, trackId, extra = {}) => ({
  id,
  type: 'composition',
  trackId,
  from: 0,
  durationInFrames: SECONDS * FPS,
  label: id,
  compositionId,
  compositionWidth: WIDTH,
  compositionHeight: HEIGHT,
  ...extra,
})

/** What a compound clip holds. */
const composition = (id, items, extra = {}) => ({
  id,
  name: id,
  items,
  tracks: [track('v1', 0)],
  transitions: [],
  keyframes: [],
  fps: FPS,
  width: WIDTH,
  height: HEIGHT,
  durationInFrames: SECONDS * FPS,
  ...extra,
})

const gpuEffect = (gpuEffectType, params = {}) => ({
  id: gpuEffectType,
  enabled: true,
  effect: { type: 'gpu-effect', gpuEffectType, params },
})

const fade = (id, trackId, left, right, presentation = 'fade') => ({
  id,
  trackId,
  leftClipId: left,
  rightClipId: right,
  type: 'crossfade',
  presentation,
  timing: 'linear',
  alignment: 0.5,
  durationInFrames: 20,
})

function project({
  tracks = [track('v1', 0)],
  items,
  transitions = [],
  keyframes = [],
  compositions = [],
  background,
  width = WIDTH,
  height = HEIGHT,
}) {
  return {
    id: 'gpu-frames',
    name: 'GPU frames',
    description: '',
    createdAt: 1735689600000,
    updatedAt: 1735689600000,
    duration: SECONDS * FPS,
    schemaVersion: 1,
    metadata: { width, height, fps: FPS, ...(background ? { backgroundColor: background } : {}) },
    timeline: { masterBusDb: 0, tracks, items, transitions, keyframes, compositions },
  }
}

const cut = (item, from, durationInFrames, sourceStart = from) => ({
  ...item,
  from,
  durationInFrames,
  sourceStart,
  sourceEnd: sourceStart + durationInFrames,
})

/** Parity cases: each frame composed both ways, compared on luma PSNR. */
const PARITY = [
  {
    name: 'H.264 BT.709',
    minPsnr: 46,
    project: project({ items: [video('clip', 'bars', 'v1')] }),
    frame: 12,
  },
  {
    name: 'H.264 full-range BT.601',
    minPsnr: 56,
    project: project({ items: [video('clip', 'bars-601-full', 'v1')] }),
    frame: 12,
  },
  {
    name: 'VP9',
    minPsnr: 48,
    project: project({ items: [video('clip', 'bars-vp9', 'v1')] }),
    frame: 12,
  },
  {
    name: '10-bit VP9 (the browser converts it)',
    minPsnr: 50,
    project: project({ items: [video('clip', 'bars-10bit', 'v1')] }),
    frame: 12,
  },
  {
    name: 'video turned for display',
    minPsnr: 49,
    project: project({ items: [video('clip', 'quadrants', 'v1')] }),
    frame: 5,
  },
  {
    name: 'picture in picture: scaled, rotated, half-transparent',
    minPsnr: 35,
    project: project({
      tracks: [track('v2', 0), track('v1', 1)],
      items: [
        video('base', 'mandelbrot', 'v1'),
        video('inset', 'bars', 'v2', {
          transform: { x: 70, y: -35, width: 140, height: 79, rotation: 12, opacity: 0.7 },
        }),
      ],
    }),
    frame: 20,
  },
  {
    name: 'crop, flip and rounded corners',
    minPsnr: 44,
    project: project({
      items: [
        video('clip', 'bars', 'v1', {
          crop: { left: 0.1, right: 0.2, top: 0.05 },
          transform: { flipHorizontal: true, cornerRadius: 24, width: 260, height: 146 },
        }),
      ],
    }),
    frame: 8,
  },
  {
    name: 'image with alpha over video',
    minPsnr: 47,
    project: project({
      tracks: [track('v2', 0), track('v1', 1)],
      items: [
        video('base', 'bars', 'v1'),
        {
          ...video('logo', 'logo', 'v2', { transform: { x: -80, y: 40, width: 96, height: 64 } }),
          type: 'image',
        },
      ],
    }),
    frame: 8,
  },
  {
    name: 'title over video',
    minPsnr: 52,
    project: project({
      tracks: [track('t1', 0), track('v1', 1)],
      items: [video('base', 'mandelbrot', 'v1'), text('title', 't1')],
    }),
    frame: 15,
  },
  {
    name: 'shape mask over video',
    minPsnr: 50,
    project: project({
      tracks: [track('m1', 0), track('v1', 1)],
      items: [
        video('base', 'bars', 'v1'),
        shape('mask', 'm1', {
          shapeType: 'ellipse',
          isMask: true,
          maskType: 'alpha',
          maskFeather: 6,
          transform: { width: 180, height: 120 },
        }),
      ],
    }),
    frame: 10,
  },
  {
    name: 'fade between videos',
    minPsnr: 52,
    project: project({
      items: [
        cut(video('left', 'bars', 'v1'), 0, 30),
        cut(video('right', 'mandelbrot', 'v1'), 30, 30, 0),
      ],
      transitions: [fade('fade', 'v1', 'left', 'right')],
    }),
    frame: 30,
  },
  {
    name: 'wipe between videos',
    minPsnr: 49,
    project: project({
      items: [
        cut(video('left', 'bars', 'v1'), 0, 30),
        cut(video('right', 'mandelbrot', 'v1'), 30, 30, 0),
      ],
      transitions: [fade('wipe', 'v1', 'left', 'right', 'wipe')],
    }),
    frame: 28,
  },
  {
    name: 'GPU effects on video',
    minPsnr: 47,
    project: project({
      items: [
        video('clip', 'bars', 'v1', {
          effects: [
            {
              id: 'blur',
              enabled: true,
              effect: {
                type: 'gpu-effect',
                gpuEffectType: 'gpu-gaussian-blur',
                params: { radius: 6 },
              },
            },
            {
              id: 'sat',
              enabled: true,
              effect: {
                type: 'gpu-effect',
                gpuEffectType: 'gpu-saturation',
                params: { amount: 1.5 },
              },
            },
          ],
        }),
      ],
    }),
    frame: 10,
  },
  {
    // Drawn layers' effects run texture to texture when frames compose on the GPU.
    name: 'GPU effects on a shape and a title',
    minPsnr: 51,
    project: project({
      tracks: [track('t1', 0), track('s1', 1), track('v1', 2)],
      items: [
        video('base', 'mandelbrot', 'v1'),
        shape('box', 's1', {
          transform: { x: 30, y: 10, width: 180, height: 120, rotation: 8, opacity: 0.85 },
          effects: [gpuEffect('gpu-gaussian-blur', { radius: 6 }), gpuEffect('gpu-vignette')],
        }),
        text('title', 't1', { effects: [gpuEffect('gpu-saturation', { amount: 0 })] }),
      ],
    }),
    frame: 10,
  },
  {
    name: 'reversed video',
    minPsnr: 46,
    project: project({ items: [video('clip', 'bars', 'v1', { isReversed: true })] }),
    frame: 12,
  },
  {
    name: 'reversed video turned for display',
    minPsnr: 49,
    project: project({ items: [video('clip', 'quadrants', 'v1', { isReversed: true })] }),
    frame: 5,
  },
  {
    name: 'reversed 10-bit VP9 (the browser converts it)',
    minPsnr: 50,
    project: project({ items: [video('clip', 'bars-10bit', 'v1', { isReversed: true })] }),
    frame: 12,
  },
  {
    name: 'compound of one clip',
    minPsnr: 46,
    project: project({
      items: [compound('compound', 'content', 'v1')],
      compositions: [composition('content', [video('clip', 'bars', 'v1')])],
    }),
    frame: 12,
  },
  {
    name: 'compound with a masked child',
    minPsnr: 48,
    project: project({
      tracks: [track('v2', 0), track('v1', 1)],
      items: [video('base', 'bars', 'v1'), compound('compound', 'content', 'v2')],
      compositions: [
        composition(
          'content',
          [
            video('clip', 'mandelbrot', 'v1'),
            shape('mask', 'm1', {
              shapeType: 'star',
              isMask: true,
              maskType: 'alpha',
              maskFeather: 6,
              transform: { width: 180, height: 120 },
            }),
          ],
          { tracks: [track('m1', 0), track('v1', 1)] },
        ),
      ],
    }),
    frame: 10,
  },
  {
    name: 'compound with a title and shapes under an adjustment layer',
    minPsnr: 48,
    project: project({
      items: [compound('compound', 'content', 'v1')],
      compositions: [
        composition(
          'content',
          [
            video('clip', 'mandelbrot', 'v1'),
            shape('star', 's1', {
              shapeType: 'star',
              strokeWidth: 4,
              strokeColor: '#ff0000',
              transform: { x: 60, y: 20, width: 120, height: 90, rotation: 8, opacity: 0.85 },
            }),
            text('title', 't1'),
            {
              id: 'grade',
              type: 'adjustment',
              trackId: 'a1',
              from: 0,
              durationInFrames: SECONDS * FPS,
              label: 'grade',
              effects: [gpuEffect('gpu-saturation', { amount: 0.3 })],
            },
          ],
          { tracks: [track('a1', 0), track('t1', 1), track('s1', 2), track('v1', 3)] },
        ),
      ],
    }),
    frame: 10,
  },
  {
    // Resampled as straight alpha, a transparent compound's edges would darken.
    name: 'scaled compound with a transparent background',
    minPsnr: 47,
    project: project({
      tracks: [track('v2', 0), track('v1', 1)],
      items: [
        video('base', 'bars', 'v1'),
        compound('compound', 'content', 'v2', {
          transform: { x: 20, y: 5, width: 200, height: 112, rotation: 10 },
        }),
      ],
      compositions: [
        composition('content', [
          shape('disc', 'v1', {
            shapeType: 'ellipse',
            fillColor: '#ffffff',
            transform: { width: 200, height: 120 },
          }),
        ]),
      ],
    }),
    frame: 10,
  },
  {
    name: 'nested compound with a blend mode',
    minPsnr: 50,
    project: project({
      items: [compound('compound', 'outer', 'v1')],
      compositions: [
        composition(
          'outer',
          [
            video('clip', 'mandelbrot', 'v1'),
            compound('nested', 'inner', 'v2', { blendMode: 'screen' }),
          ],
          { tracks: [track('v2', 0), track('v1', 1)] },
        ),
        composition('inner', [
          video('inset', 'bars', 'v1', { transform: { x: 40, y: 20, width: 160, height: 90 } }),
        ]),
      ],
    }),
    frame: 10,
  },
  {
    name: 'compound with a transition inside',
    minPsnr: 50,
    project: project({
      items: [compound('compound', 'content', 'v1')],
      compositions: [
        composition(
          'content',
          [
            cut(video('left', 'bars', 'v1'), 0, 30),
            cut(video('right', 'mandelbrot', 'v1'), 30, 30, 0),
          ],
          { transitions: [fade('fade', 'v1', 'left', 'right')] },
        ),
      ],
    }),
    frame: 30,
  },
]

/** One frame composed `composeOn`, as RGBA bytes. */
function grabFrame(page, { project, media, frame, composeOn }) {
  return page.evaluate(
    async ({ project, media, frame, composeOn }) => {
      let delivered = null
      const summary = await window.embeddablecut.renderFrame({
        project,
        media,
        frame,
        composeOn,
        deliver: (blob) => (delivered = blob),
      })
      const bitmap = await createImageBitmap(delivered)
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', {
        willReadFrequently: true,
      })
      context.drawImage(bitmap, 0, 0)
      const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data
      const png = Array.from(new Uint8Array(await delivered.arrayBuffer()))
      return {
        rgba: Array.from(data),
        png,
        warnings: summary.warnings.map((warning) => warning.code),
      }
    },
    { project, media, frame, composeOn },
  )
}

const luma = (rgba, index) =>
  0.2126 * rgba[index] + 0.7152 * rgba[index + 1] + 0.0722 * rgba[index + 2]

function lumaPsnr(a, b) {
  let squared = 0
  for (let index = 0; index < a.length; index += 4)
    squared += (luma(a, index) - luma(b, index)) ** 2
  const mse = squared / (a.length / 4)
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse)
}

const pixelAt = (rgba, x, y, width = WIDTH) =>
  rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 3)
const near = (actual, expected, tolerance) =>
  actual.every((value, channel) => Math.abs(value - expected[channel]) <= tolerance)

/** Frames of an encoded video, decoded by ffmpeg, as RGB. */
async function decodeFrames(file, width, height) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    {
      encoding: 'buffer',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 60_000,
    },
  )
  const size = width * height * 3
  return Array.from({ length: stdout.length / size }, (_, index) =>
    stdout.subarray(index * size, (index + 1) * size),
  )
}

async function renderVideo(
  page,
  { project, media, composeOn, width, height, codec = 'avc', container = 'mp4' },
) {
  const bytes = await page.evaluate(
    async ({ project, media, composeOn, width, height, codec, container }) => {
      let delivered = null
      await window.embeddablecut.renderProject({
        project,
        media,
        settings: {
          mode: 'video',
          codec,
          container,
          quality: 'high',
          resolution: { width, height },
          fps: project.metadata.fps,
          videoBitrate: 8_000_000,
          composeOn,
        },
        deliver: (blob) => (delivered = blob),
      })
      return Array.from(new Uint8Array(await delivered.arrayBuffer()))
    },
    { project, media, composeOn, width, height, codec, container },
  )
  return Buffer.from(bytes)
}

/** `fn` over `values` one at a time: renders in one page share its stores and decoders. */
async function inTurn(values, fn) {
  const results = []
  for (const value of values) results.push(await fn(value))
  return results
}

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`  PASS  ${name}${detail ? ` (${detail})` : ''}`)
  } else {
    failures++
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

async function checkSplitScreenBlur(page, media, composeOn) {
  const split = project({
    tracks: [track('left', 0), track('right', 1), track('back', 2), track('bottom', 3)],
    items: [
      video('left-clip', 'steps', 'left', { crop: { right: 0.5 } }),
      video('right-clip', 'delayed', 'right', { crop: { left: 0.5 } }),
      video('blur', 'steps', 'back', {
        effects: [gpuEffect('gpu-gaussian-blur', { radius: 6 })],
      }),
      video('other-blur', 'delayed', 'bottom', { effects: [gpuEffect('gpu-gaussian-blur')] }),
    ],
    keyframes: [
      {
        itemId: 'right-clip',
        properties: [
          {
            property: 'cropLeft',
            keyframes: [
              { id: 'closed', frame: 15, value: WIDTH / 2, easing: 'linear' },
              { id: 'gap', frame: 16, value: WIDTH / 2 + 1, easing: 'linear' },
            ],
          },
        ],
      },
    ],
  })

  // Identical pixels with and without the hidden layer: count actual blur passes.
  const counter = await page.evaluateHandle(() => {
    const { setPipeline } = GPURenderPassEncoder.prototype
    let passes = 0
    GPURenderPassEncoder.prototype.setPipeline = function (pipeline) {
      if (pipeline.label === 'effect-gpu-gaussian-blur-pipeline') passes++
      return setPipeline.call(this, pipeline)
    }
    return (stop) => {
      if (stop) GPURenderPassEncoder.prototype.setPipeline = setPipeline
      const count = passes
      passes = 0
      return count
    }
  })
  try {
    for (const [frame, label, expectedPasses, color] of [
      [2, 'before the first right-hand sample', 1, PALETTE[2]],
      [15, 'with full coverage', 0, PALETTE[0]],
      [16, 'with a one-pixel gap', 1, PALETTE[0]],
    ]) {
      const { rgba } = await grabFrame(page, { project: split, media, frame, composeOn })
      const passes = await counter.evaluate((count) => count(false))
      const seam = pixelAt(rgba, WIDTH / 2, HEIGHT / 2)
      check(
        `${composeOn}: split screen ${label}`,
        passes === expectedPasses && near(seam, color, 24),
        `blur passes: ${passes}, seam: ${seam}`,
      )
    }
  } finally {
    await counter.evaluate((stop) => stop(true))
    await counter.dispose()
  }
}

async function checkImageTextures(page, media, file) {
  const slides = [0, ...PALETTE.keys(), 0]
  const framesPerSlide = 4
  const duration = slides.length * framesPerSlide
  const slideshow = project({
    items: slides.map((source, index) => ({
      id: `slide-${index}`,
      label: `slide-${index}`,
      mediaId: `slide-${source}`,
      type: 'image',
      src: '',
      trackId: 'v1',
      from: index * framesPerSlide,
      durationInFrames: framesPerSlide,
      sourceWidth: 96,
      sourceHeight: 64,
    })),
  })

  const counter = await page.evaluateHandle(() => {
    const { createTexture } = GPUDevice.prototype
    const { destroy } = GPUTexture.prototype
    const textures = new WeakSet()
    let created = 0
    let live = 0
    let peak = 0
    GPUDevice.prototype.createTexture = function (descriptor) {
      const texture = createTexture.call(this, descriptor)
      if (descriptor.label === 'gpu-media-image') {
        textures.add(texture)
        created++
        peak = Math.max(peak, ++live)
      }
      return texture
    }
    GPUTexture.prototype.destroy = function () {
      destroy.call(this)
      if (textures.delete(this)) live--
    }
    return () => {
      GPUDevice.prototype.createTexture = createTexture
      GPUTexture.prototype.destroy = destroy
      return { created, live, peak }
    }
  })
  let stats
  try {
    fs.writeFileSync(
      file,
      await renderVideo(page, {
        project: { ...slideshow, duration },
        media,
        composeOn: 'gpu',
        width: WIDTH,
        height: HEIGHT,
      }),
    )
  } finally {
    stats = await counter.evaluate((stop) => stop())
    await counter.dispose()
  }
  check(
    'a slideshow releases GPU image textures as its items end',
    stats.created === PALETTE.length + 1 && stats.peak <= 2 && stats.live === 0,
    `${stats.created} created, ${stats.peak} live at peak, ${stats.live} live after export`,
  )

  const frames = await decodeFrames(file, WIDTH, HEIGHT)
  const center = ((HEIGHT / 2) * WIDTH + WIDTH / 2) * 3
  const wrong = frames.findIndex((frame, index) => {
    const color = PALETTE[slides[Math.floor(index / framesPerSlide)]]
    return !color || !near([...frame.subarray(center, center + 3)], color, 24)
  })
  check(
    'each slideshow frame shows its image, including the repeated source',
    frames.length === duration && wrong === -1,
    `${frames.length} frames${wrong === -1 ? '' : `, first wrong at ${wrong}`}`,
  )
}

/**
 * Layers that can't change between frames are kept as textures through an
 * export: a title and a still with effects that don't vary over time, not a
 * shape whose grain moves every frame. A kept layer still shows what a 2D
 * canvas draws, and the grain still moves.
 */
async function checkStaticEffectLayers(page, media, tempDir, label) {
  const duration = 12
  const layers = project({
    tracks: [track('s1', 0), track('t1', 1), track('i1', 2), track('v1', 3)],
    items: [
      video('base', 'mandelbrot', 'v1'),
      {
        ...video('logo', 'logo', 'i1', {
          transform: { x: -80, y: 40, width: 96, height: 64 },
          effects: [gpuEffect('gpu-gaussian-blur', { radius: 4 })],
        }),
        type: 'image',
      },
      text('title', 't1', { effects: [gpuEffect('gpu-gaussian-blur', { radius: 3 })] }),
      shape('noisy', 's1', {
        fillColor: '#808080',
        transform: { x: 100, y: 50, width: 80, height: 50 },
        effects: [gpuEffect('gpu-grain', { amount: 0.5 })],
      }),
    ],
  })

  const counter = await page.evaluateHandle(() => {
    const { createTexture } = GPUDevice.prototype
    let created = 0
    GPUDevice.prototype.createTexture = function (descriptor) {
      if (descriptor.label === 'gpu-layer-cache') created++
      return createTexture.call(this, descriptor)
    }
    return () => {
      GPUDevice.prototype.createTexture = createTexture
      return created
    }
  })
  const exports = {}
  let created
  try {
    for (const composeOn of ['gpu', 'canvas']) {
      const file = path.join(tempDir, `${label.replace(/\W+/g, '-')}-layers-${composeOn}.mp4`)
      fs.writeFileSync(
        file,
        await renderVideo(page, {
          project: { ...layers, duration },
          media,
          composeOn,
          width: WIDTH,
          height: HEIGHT,
        }),
      )
      exports[composeOn] = await decodeFrames(file, WIDTH, HEIGHT)
      if (composeOn === 'gpu') created = await counter.evaluate((stop) => stop())
    }
  } finally {
    await counter.dispose()
  }
  check(
    'a title and a still whose effects don’t vary are kept, a grain layer isn’t',
    created === 2,
    `${created} layer textures for ${duration} frames`,
  )

  const toRgba = (rgb) =>
    Array.from({ length: rgb.length / 3 }, (_, index) => [
      rgb[index * 3],
      rgb[index * 3 + 1],
      rgb[index * 3 + 2],
      255,
    ]).flat()
  const psnr = lumaPsnr(toRgba(exports.gpu[9]), toRgba(exports.canvas[9]))
  check('kept layers match the 2D canvas', psnr >= 40, `luma PSNR ${psnr.toFixed(1)} dB at frame 9`)

  let changed = 0
  for (let y = 120; y < 160; y++) {
    for (let x = 240; x < 280; x++) {
      const index = (y * WIDTH + x) * 3
      if (Math.abs(exports.gpu[3][index] - exports.gpu[9][index]) > 8) changed++
    }
  }
  check(
    'a layer whose effect varies changes each frame',
    changed > 200,
    `${changed} grain pixels changed`,
  )
}

/**
 * A layer whose effects change every frame isn't kept: under a brightness
 * ramp on an adjustment layer, a title would otherwise be copied into the
 * cache on every frame and never served from it.
 */
async function checkAnimatedAdjustment(page, media, tempDir, label) {
  const duration = 12
  const ramp = project({
    tracks: [track('a1', 0), track('t1', 1), track('v1', 2)],
    items: [
      video('base', 'mandelbrot', 'v1'),
      text('title', 't1'),
      {
        id: 'grade',
        type: 'adjustment',
        trackId: 'a1',
        from: 0,
        durationInFrames: SECONDS * FPS,
        label: 'grade',
        effects: [gpuEffect('gpu-brightness', { amount: 0 })],
      },
    ],
    keyframes: [
      {
        itemId: 'grade',
        properties: [
          {
            property: 'effect:gpu-brightness:gpu-brightness:amount',
            keyframes: [
              { id: 'dark', frame: 0, value: 0, easing: 'linear' },
              { id: 'light', frame: SECONDS * FPS - 1, value: 0.4, easing: 'linear' },
            ],
          },
        ],
      },
    ],
  })
  const counter = await page.evaluateHandle(() => {
    const { createTexture } = GPUDevice.prototype
    let created = 0
    GPUDevice.prototype.createTexture = function (descriptor) {
      if (descriptor.label === 'gpu-layer-cache') created++
      return createTexture.call(this, descriptor)
    }
    return () => {
      GPUDevice.prototype.createTexture = createTexture
      return created
    }
  })
  let created
  const frames = {}
  try {
    for (const composeOn of ['gpu', 'canvas']) {
      const file = path.join(tempDir, `${label.replace(/\W+/g, '-')}-ramp-${composeOn}.mp4`)
      fs.writeFileSync(
        file,
        await renderVideo(page, {
          project: { ...ramp, duration },
          media,
          composeOn,
          width: WIDTH,
          height: HEIGHT,
        }),
      )
      frames[composeOn] = await decodeFrames(file, WIDTH, HEIGHT)
      if (composeOn === 'gpu') created = await counter.evaluate((stop) => stop())
    }
  } finally {
    await counter.dispose()
  }
  check(
    'a title under an animated adjustment isn’t copied into the layer cache',
    created === 0,
    `${created} layer textures for ${duration} frames`,
  )
  const toRgba = (rgb) =>
    Array.from({ length: rgb.length / 3 }, (_, index) => [
      rgb[index * 3],
      rgb[index * 3 + 1],
      rgb[index * 3 + 2],
      255,
    ]).flat()
  const psnr = lumaPsnr(toRgba(frames.gpu[9]), toRgba(frames.canvas[9]))
  check(
    'a title under an animated adjustment matches the 2D canvas',
    psnr >= 40,
    `luma PSNR ${psnr.toFixed(1)} dB at frame 9`,
  )
}

/**
 * A reversed clip, and one inside a compound, export every frame in order out
 * of the windows decoded for them. A decoder started again for each frame
 * decodes from the keyframe every time.
 */
async function checkReversedExport(page, media, file) {
  const clip = video('clip', 'steps', 'v1', { isReversed: true })
  const layouts = {
    'reversed clip': project({ items: [clip] }),
    'reversed clip in a compound': project({
      items: [compound('compound', 'content', 'v1')],
      compositions: [composition('content', [clip])],
    }),
  }
  for (const [name, reversed] of Object.entries(layouts)) {
    const counter = await page.evaluateHandle(() => {
      const { configure } = VideoDecoder.prototype
      let started = 0
      VideoDecoder.prototype.configure = function (config) {
        started++
        return configure.call(this, config)
      }
      return () => {
        VideoDecoder.prototype.configure = configure
        return started
      }
    })
    let started
    try {
      fs.writeFileSync(
        file,
        await renderVideo(page, {
          project: reversed,
          media,
          composeOn: 'gpu',
          width: WIDTH,
          height: HEIGHT,
        }),
      )
    } finally {
      started = await counter.evaluate((stop) => stop())
      await counter.dispose()
    }
    const frames = await decodeFrames(file, WIDTH, HEIGHT)
    const center = ((HEIGHT / 2) * WIDTH + WIDTH / 2) * 3
    const wrong = frames.findIndex(
      (frame, index) =>
        !near(
          [...frame.subarray(center, center + 3)],
          PALETTE[(SECONDS * FPS - 1 - index) % PALETTE.length],
          24,
        ),
    )
    check(
      `a ${name} has every frame, last first`,
      frames.length === SECONDS * FPS && wrong === -1,
      `${frames.length} frames${wrong === -1 ? '' : `, first wrong at ${wrong}`}`,
    )
    check(`a ${name} decodes in few passes`, started <= 4, `${started} decoder starts`)
  }
}

async function runAdapter(label, extraArgs, server, media, tempDir) {
  console.log(`\n${label}:`)
  const browser = await chromium.launch({
    ...chromeLaunchTarget(),
    headless: true,
    args: [...chromeLaunchArgs(), ...extraArgs],
  })
  try {
    const page = await browser.newPage()
    page.on('pageerror', (error) => {
      failures++
      console.error('  FAIL  page error —', error.message)
    })
    await page.goto(server.harnessUrl, { waitUntil: 'load', timeout: 60_000 })
    await page.waitForFunction(() => Boolean(window.embeddablecut?.ready), { timeout: 30_000 })
    await page.waitForFunction(async () => Boolean(await navigator.gpu?.requestAdapter()), null, {
      timeout: 10_000,
    })
    const gpu = await page.evaluate(() => window.embeddablecut.gpu())
    assert.equal(gpu.available, true, `${label}: no WebGPU adapter`)
    console.log(
      `  adapter: ${gpu.vendor} / ${gpu.architecture || gpu.description}${gpu.software ? ' (software)' : ''}`,
    )

    // GPU_FRAMES_ONLY=<text> runs just the parity cases whose names contain it.
    const only = process.env.GPU_FRAMES_ONLY
    for (const testCase of PARITY.filter((entry) => !only || entry.name.includes(only))) {
      const [onGpu, onCanvas] = await inTurn(['gpu', 'canvas'], (composeOn) =>
        grabFrame(page, { ...testCase, media, composeOn }),
      )
      const psnr = lumaPsnr(onGpu.rgba, onCanvas.rgba)
      // GPU_FRAMES_DEBUG_DIR=<dir> keeps both frames of every case, to look at.
      const debugDir = process.env.GPU_FRAMES_DEBUG_DIR
      if (debugDir) {
        const stem = path.join(debugDir, `${label}-${testCase.name}`.replace(/\W+/g, '-'))
        fs.writeFileSync(`${stem}-gpu.png`, Buffer.from(onGpu.png))
        fs.writeFileSync(`${stem}-canvas.png`, Buffer.from(onCanvas.png))
      }
      check(
        `${testCase.name} matches the 2D canvas`,
        psnr >= testCase.minPsnr,
        `luma PSNR ${psnr.toFixed(1)} dB, want ≥ ${testCase.minPsnr}`,
      )
      check(`${testCase.name}: no fallback`, onGpu.warnings.length === 0, onGpu.warnings.join(', '))
    }

    if (!only || 'split screen'.includes(only)) {
      for (const mode of ['canvas', 'gpu']) await checkSplitScreenBlur(page, media, mode)
    }
    if (only) return

    // The quadrants are stored on their side: turned for display, they land
    // where the browser's own drawing puts them, four different colors.
    const [turnedGpu, turnedCanvas] = await inTurn(['gpu', 'canvas'], (composeOn) =>
      grabFrame(page, { project: PARITY[4].project, media, frame: 5, composeOn }),
    )
    const quadrants = (rgba) =>
      [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ].map(([x, y]) => pixelAt(rgba, Math.round(WIDTH * x), Math.round(HEIGHT * y)))
    const expected = quadrants(turnedCanvas.rgba)
    const distinct =
      new Set(expected.map((color) => color.map((value) => Math.round(value / 64)).join())).size ===
      4
    check(
      'a turned video shows its quadrants as the browser turns them',
      distinct &&
        quadrants(turnedGpu.rgba).every((color, index) => near(color, expected[index], 12)),
      JSON.stringify({ gpu: quadrants(turnedGpu.rgba), canvas: expected }),
    )

    // On a 2D canvas its pixels would differ slightly, so equal ones came through the GPU.
    const parityProject = (name) => PARITY.find((entry) => entry.name === name).project
    const [flat, compounded] = await inTurn(['H.264 BT.709', 'compound of one clip'], (name) =>
      grabFrame(page, { project: parityProject(name), media, frame: 12, composeOn: 'gpu' }),
    )
    check(
      'a compound of one clip shows exactly what the clip does',
      flat.rgba.every((value, index) => value === compounded.rgba[index]),
    )

    // A small item on a colored background: the background comes from the last stage.
    const background = await grabFrame(page, {
      project: project({
        items: [shape('dot', 'v1', { transform: { width: 40, height: 40 } })],
        background: '#336699',
      }),
      media,
      frame: 3,
      composeOn: 'gpu',
    })
    check(
      'the background fills what nothing covers',
      near(pixelAt(background.rgba, 10, 10), [0x33, 0x66, 0x99], 3),
      JSON.stringify(pixelAt(background.rgba, 10, 10)),
    )

    // Frames reach the encoder in order through the frames in flight, odd
    // chroma width included (322 / 2 = 161).
    const stepsProject = project({
      items: [video('clip', 'steps', 'v1', { transform: { width: 322, height: 180 } })],
      width: 322,
    })
    const stepsFile = path.join(tempDir, `${label.replace(/\W+/g, '-')}-steps.mp4`)
    fs.writeFileSync(
      stepsFile,
      await renderVideo(page, {
        project: stepsProject,
        media,
        composeOn: 'gpu',
        width: 322,
        height: 180,
      }),
    )
    const steps = await decodeFrames(stepsFile, 322, 180)
    const centers = steps.map((frame) => [
      ...frame.subarray((90 * 322 + 161) * 3, (90 * 322 + 161) * 3 + 3),
    ])
    const wrong = centers.findIndex((color, index) => !near(color, PALETTE[index % 8], 24))
    check(
      'an export of GPU frames has every frame, in order',
      steps.length === SECONDS * FPS && wrong === -1,
      wrong === -1
        ? `${steps.length} frames`
        : `${steps.length} frames, first wrong at ${wrong}: ${JSON.stringify(centers.slice(wrong, wrong + 4))}`,
    )
    const { stdout: tags } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v',
      '-show_entries',
      'stream=color_space,color_transfer,color_primaries,color_range',
      '-of',
      'csv=p=0',
      stepsFile,
    ])
    check(
      'GPU frames are tagged as the limited-range BT.709 they hold',
      tags.trim() === 'tv,bt709,bt709,bt709',
      tags.trim(),
    )

    // Captions in a row: each layer is cached while it shows and gone after.
    const captions = project({
      tracks: [track('t1', 0), track('v1', 1)],
      items: [
        video('base', 'bars', 'v1'),
        {
          ...shape('first', 't1', {
            fillColor: '#ff0000',
            transform: { x: -100, width: 60, height: 60 },
          }),
          durationInFrames: 10,
        },
        {
          ...shape('second', 't1', {
            fillColor: '#00ff00',
            transform: { x: 100, width: 60, height: 60 },
          }),
          from: 10,
          durationInFrames: 10,
        },
      ],
    })
    const captionsFile = path.join(tempDir, `${label.replace(/\W+/g, '-')}-captions.mp4`)
    fs.writeFileSync(
      captionsFile,
      await renderVideo(page, {
        project: { ...captions, duration: 20 },
        media,
        composeOn: 'gpu',
        width: WIDTH,
        height: HEIGHT,
      }),
    )
    const captionFrames = await decodeFrames(captionsFile, WIDTH, HEIGHT)
    const at = (frame, x) => [
      ...captionFrames[frame].subarray((90 * WIDTH + x) * 3, (90 * WIDTH + x) * 3 + 3),
    ]
    check(
      'a cached layer shows only while its item does',
      near(at(5, 60), [255, 0, 0], 40) &&
        !near(at(15, 60), [255, 0, 0], 60) &&
        near(at(15, 260), [0, 255, 0], 40) &&
        !near(at(5, 260), [0, 255, 0], 60),
      JSON.stringify({ 5: [at(5, 60), at(5, 260)], 15: [at(15, 60), at(15, 260)] }),
    )

    await checkImageTextures(
      page,
      media,
      path.join(tempDir, `${label.replace(/\W+/g, '-')}-slideshow.mp4`),
    )
    await checkStaticEffectLayers(page, media, tempDir, label)
    await checkAnimatedAdjustment(page, media, tempDir, label)
    await checkReversedExport(
      page,
      media,
      path.join(tempDir, `${label.replace(/\W+/g, '-')}-reversed.mp4`),
    )

    // A shape moving by keyframes is drawn anew each frame, never cached.
    const moving = project({
      tracks: [track('t1', 0), track('v1', 1)],
      items: [
        video('base', 'bars', 'v1'),
        shape('mover', 't1', {
          fillColor: '#ff00ff',
          transform: { x: -100, width: 40, height: 40 },
        }),
      ],
      keyframes: [
        {
          itemId: 'mover',
          properties: [
            {
              property: 'x',
              keyframes: [
                { id: 'k0', frame: 0, value: -100, easing: 'linear' },
                { id: 'k1', frame: 20, value: 100, easing: 'linear' },
              ],
            },
          ],
        },
      ],
    })
    // One export, so one renderer and its layer cache see every frame.
    const movingFile = path.join(tempDir, `${label.replace(/\W+/g, '-')}-moving.mp4`)
    fs.writeFileSync(
      movingFile,
      await renderVideo(page, {
        project: { ...moving, duration: 21 },
        media,
        composeOn: 'gpu',
        width: WIDTH,
        height: HEIGHT,
      }),
    )
    const movingFrames = await decodeFrames(movingFile, WIDTH, HEIGHT)
    const movingAt = (frame, x) => [
      ...movingFrames[frame].subarray((90 * WIDTH + x) * 3, (90 * WIDTH + x) * 3 + 3),
    ]
    check(
      'a keyframed layer moves',
      near(movingAt(0, 60), [255, 0, 255], 40) &&
        near(movingAt(20, 260), [255, 0, 255], 40) &&
        !near(movingAt(20, 60), [255, 0, 255], 60),
      JSON.stringify([movingAt(0, 60), movingAt(20, 260), movingAt(20, 60)]),
    )

    // Exported at another size, the last stage scales; it matches a canvas export.
    const scaledProject = PARITY[5].project
    const [scaledGpu, scaledCanvas] = await inTurn(['gpu', 'canvas'], async (composeOn) => {
      const file = path.join(tempDir, `${label.replace(/\W+/g, '-')}-scaled-${composeOn}.mp4`)
      fs.writeFileSync(
        file,
        await renderVideo(page, {
          project: scaledProject,
          media,
          composeOn,
          width: 192,
          height: 108,
        }),
      )
      return (await decodeFrames(file, 192, 108))[20]
    })
    const toRgba = (rgb) =>
      Array.from({ length: rgb.length / 3 }, (_, index) => [
        rgb[index * 3],
        rgb[index * 3 + 1],
        rgb[index * 3 + 2],
        255,
      ]).flat()
    const scaledPsnr = lumaPsnr(toRgba(scaledGpu), toRgba(scaledCanvas))
    check(
      'an export scaled on the GPU matches one scaled on a canvas',
      scaledPsnr >= 35,
      `luma PSNR ${scaledPsnr.toFixed(1)} dB`,
    )
    await page.close()
    return gpu
  } finally {
    await browser.close()
  }
}

async function main() {
  if (!fs.existsSync(path.join(HARNESS_DIST, 'headless.html'))) {
    throw new Error('web/dist/headless.html is missing; run `just web build` first')
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-gpu-frames-'))
  try {
    const files = await writeSources(tempDir)
    const server = await createHarnessServer({
      distDir: HARNESS_DIST,
      resolveMedia: (id) => files[id] ?? null,
    })
    const media = Object.entries(files).map(([name, file]) => {
      const isImage = file.endsWith('.png')
      return {
        mediaId: name,
        url: server.mediaUrl(name),
        metadata: {
          id: name,
          fileName: path.basename(file),
          fileSize: fs.statSync(file).size,
          mimeType: isImage ? 'image/png' : file.endsWith('.webm') ? 'video/webm' : 'video/mp4',
          duration: isImage ? 0 : SECONDS,
          width: isImage ? 96 : WIDTH,
          height: isImage ? 64 : HEIGHT,
          ...(isImage ? {} : { fps: FPS }),
        },
      }
    })
    try {
      const machineGpu = await runAdapter("This machine's adapter", [], server, media, tempDir)
      if (process.platform === 'win32' && machineGpu?.software) {
        console.log('\nSwiftShader: skipped (Windows already ran on a software adapter)')
      } else {
        await runAdapter(
          'SwiftShader',
          ['--use-webgpu-adapter=swiftshader'],
          server,
          media,
          tempDir,
        )
      }
    } finally {
      await server.close()
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  if (failures > 0) {
    console.error(`\n${failures} GPU frame check(s) failed`)
    process.exit(1)
  }
  console.log('\nGPU frame contract passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

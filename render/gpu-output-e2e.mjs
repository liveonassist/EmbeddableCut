// SPDX-License-Identifier: MIT
//
// GPU output contract: GPU effects, transitions and blend compositing render
// correct pixels in headless Chrome, where a WebGPU canvas drawn into a 2D one
// comes out blank, both in frames composed on the GPU and in frames composed
// on a 2D canvas, which read GPU output back through a buffer.
//
// Every case is solid colors, so the right pixels follow from the math, not a
// golden image: a blank, swapped-channel, unconverted-alpha or crossed read
// shows up as a wrong color. The frame is 322 wide, so its rows don't fill the
// 256-byte alignment a buffer copy needs. Runs once on the machine's own
// adapter and once on SwiftShader, which every Chrome has.
//
// Run: node render/gpu-output-e2e.mjs   (after `just web build`; needs ffmpeg)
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

const WIDTH = 322
const HEIGHT = 180
const FPS = 30
const CUT = 30
const MIDDLE = [WIDTH / 2, HEIGHT / 2]
const LEFT = [40, HEIGHT / 2]
const RIGHT = [WIDTH - 40, HEIGHT / 2]

const COLORS = {
  red: 'rgb(255,0,0)',
  blue: 'rgb(0,0,255)',
  green: 'rgb(0,255,0)',
  white: 'rgb(255,255,255)',
  'half-red': 'rgba(255,0,0,0.5)',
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

const image = (id, color, trackId, from, extra = {}) => ({
  id,
  type: 'image',
  trackId,
  from,
  durationInFrames: CUT,
  label: id,
  mediaId: color,
  src: '',
  sourceWidth: WIDTH,
  sourceHeight: HEIGHT,
  ...extra,
})

const gpuEffect = (gpuEffectType, params = {}) => ({
  id: `effect-${gpuEffectType}`,
  enabled: true,
  effect: { type: 'gpu-effect', gpuEffectType, params },
})

const fade = (id, trackId, leftClipId, rightClipId) => ({
  id,
  trackId,
  leftClipId,
  rightClipId,
  type: 'crossfade',
  presentation: 'fade',
  timing: 'linear',
  alignment: 0.5,
  durationInFrames: 20,
})

/** A compound clip of `children`, at half the frame's resolution. */
function compound(
  children,
  { id = 'compound', trackId = 'c1', transitions = [], durationInFrames = CUT, effects = [] } = {},
) {
  const composition = {
    id,
    name: id,
    editorKind: 'sequence',
    items: children,
    tracks: [track(trackId, 0)],
    transitions,
    keyframes: [],
    fps: FPS,
    width: WIDTH / 2,
    height: HEIGHT / 2,
    durationInFrames,
  }
  const item = {
    id: `${id}-item`,
    type: 'composition',
    trackId: 'v1',
    from: 0,
    durationInFrames,
    label: id,
    compositionId: composition.id,
    compositionWidth: composition.width,
    compositionHeight: composition.height,
    effects,
  }
  return { item, composition }
}

function project({
  tracks = [track('v1', 0)],
  items,
  transitions = [],
  compositions = [],
  background = '#000000',
}) {
  return {
    id: 'gpu-output',
    name: 'GPU output',
    description: '',
    createdAt: 1735689600000,
    updatedAt: 1735689600000,
    duration: CUT * 2,
    schemaVersion: 10,
    metadata: { width: WIDTH, height: HEIGHT, fps: FPS, backgroundColor: background },
    timeline: { masterBusDb: 0, tracks, items, transitions, keyframes: [], compositions },
  }
}

const near = (actual, expected, tolerance) =>
  actual.length === expected.length &&
  actual.every((value, channel) => Math.abs(value - expected[channel]) <= tolerance)

/** A fade's midpoint: `from` and `to` mixed by one progress, whatever it is. */
function mixOf(from, to) {
  return (pixel) => {
    const spans = from.map((value, channel) => to[channel] - value)
    const channel = spans.findIndex((span) => Math.abs(span) > 64)
    const progress = (pixel[channel] - from[channel]) / spans[channel]
    if (progress < 0.15 || progress > 0.85) return false
    return near(
      pixel.slice(0, 3),
      from.map((value, c) => value + spans[c] * progress),
      4,
    )
  }
}

const compoundOfEffect = compound([
  image('inner', 'red', 'c1', 0, { effects: [gpuEffect('gpu-invert')] }),
])
const effectOnCompound = compound([image('inner', 'red', 'c1', 0)], {
  effects: [gpuEffect('gpu-invert')],
})

const compoundOfFade = compound(
  [image('nested-left', 'red', 'c2', 0), image('nested-right', 'blue', 'c2', CUT)],
  {
    id: 'inner-compound',
    trackId: 'c2',
    transitions: [fade('nested-fade', 'c2', 'nested-left', 'nested-right')],
    durationInFrames: CUT * 2,
  },
)
const nestedOffset = 6
const nestedFade = compound([{ ...compoundOfFade.item, trackId: 'c1', from: nestedOffset }], {
  durationInFrames: CUT * 2 + nestedOffset,
})
const nestedFadeProject = project({
  items: [nestedFade.item],
  compositions: [nestedFade.composition, compoundOfFade.composition],
})
// Sample before, during and after the fade. The interior frames have progress
// 5/19 and 14/19, with equal-power weights cos² and sin² of progress × π/2.
const nestedFadeFrames = [
  [nestedOffset + 10, [255, 0, 0]],
  [nestedOffset + CUT - 5, [214, 0, 41]],
  [nestedOffset + CUT + 4, [41, 0, 214]],
  [nestedOffset + 50, [0, 0, 255]],
]

const CASES = [
  {
    name: 'GPU effect on a clip',
    project: project({
      items: [image('clip', 'red', 'v1', 0, { effects: [gpuEffect('gpu-invert')] })],
    }),
    frame: 10,
    expect: [[MIDDLE, [0, 255, 255]]],
  },
  {
    name: 'GPU effect keeps straight alpha over the background',
    project: project({
      background: '#0000ff',
      items: [
        image('clip', 'half-red', 'v1', 0, {
          effects: [gpuEffect('gpu-brightness', { amount: 0 })],
        }),
      ],
    }),
    frame: 10,
    expect: [[MIDDLE, [128, 0, 127]]],
  },
  {
    name: 'GPU transition',
    project: project({
      items: [image('left', 'red', 'v1', 0), image('right', 'blue', 'v1', CUT)],
      transitions: [fade('fade', 'v1', 'left', 'right')],
    }),
    frame: CUT,
    expect: [[MIDDLE, mixOf([255, 0, 0], [0, 0, 255])]],
  },
  {
    // The transition takes its clips premultiplied.
    name: 'GPU transition from a half-transparent clip',
    project: project({
      items: [image('left', 'half-red', 'v1', 0), image('right', 'blue', 'v1', CUT)],
      transitions: [fade('fade', 'v1', 'left', 'right')],
    }),
    frame: CUT,
    expect: [[MIDDLE, mixOf([128, 0, 0], [0, 0, 255])]],
  },
  {
    name: 'GPU transition between clips with GPU effects',
    project: project({
      items: [
        image('left', 'red', 'v1', 0, { effects: [gpuEffect('gpu-invert')] }),
        image('right', 'blue', 'v1', CUT),
      ],
      transitions: [fade('fade', 'v1', 'left', 'right')],
    }),
    frame: CUT,
    expect: [[MIDDLE, mixOf([0, 255, 255], [0, 0, 255])]],
  },
  {
    // Both render at once through one transition pipeline and its one output.
    name: 'two GPU transitions in one frame',
    project: project({
      tracks: [track('top', 0), track('bottom', 1)],
      items: [
        image('bottom-left', 'red', 'bottom', 0),
        image('bottom-right', 'blue', 'bottom', CUT),
        ...['green', 'white'].map((color, index) =>
          image(`top-${color}`, color, 'top', index * CUT, {
            transform: { x: -WIDTH / 4, y: 0, width: WIDTH / 2, height: HEIGHT },
          }),
        ),
      ],
      transitions: [
        fade('bottom-fade', 'bottom', 'bottom-left', 'bottom-right'),
        fade('top-fade', 'top', 'top-green', 'top-white'),
      ],
    }),
    frame: CUT,
    expect: [
      [LEFT, mixOf([0, 255, 0], [255, 255, 255])],
      [RIGHT, mixOf([255, 0, 0], [0, 0, 255])],
    ],
  },
  {
    name: 'GPU effect inside a compound clip',
    project: project({
      items: [compoundOfEffect.item],
      compositions: [compoundOfEffect.composition],
    }),
    frame: 10,
    expect: [[MIDDLE, [0, 255, 255]]],
  },
  {
    name: 'GPU effect on a compound clip',
    project: project({
      items: [effectOnCompound.item],
      compositions: [effectOnCompound.composition],
    }),
    frame: 10,
    expect: [[MIDDLE, [0, 255, 255]]],
  },
  {
    // Before the outer cut, the incoming compound is already mixing red and blue.
    name: 'transition into a compound during its own transition',
    project: project({
      items: [
        image('green-lead', 'green', 'v1', 0),
        { ...compoundOfFade.item, from: CUT, sourceStart: CUT, durationInFrames: CUT },
      ],
      transitions: [fade('outer-fade', 'v1', 'green-lead', compoundOfFade.item.id)],
      compositions: [compoundOfFade.composition],
    }),
    frame: CUT - 1,
    expect: [[MIDDLE, [63, 138, 54]]],
  },
  ...nestedFadeFrames.map(([frame, expected]) => ({
    name: `GPU transition inside nested compound clips at frame ${frame}`,
    project: nestedFadeProject,
    frame,
    expect: [[MIDDLE, expected]],
  })),
  {
    // A blend mode composites the frame on the GPU, out through its own canvas.
    name: 'GPU blend compositing',
    project: project({
      tracks: [track('top', 0), track('bottom', 1)],
      items: [
        image('base', 'red', 'bottom', 0),
        image('screen', 'blue', 'top', 0, {
          blendMode: 'screen',
          effects: [gpuEffect('gpu-brightness', { amount: 0 })],
        }),
      ],
    }),
    frame: 10,
    expect: [[MIDDLE, [255, 0, 255]]],
  },
]

const describeExpectation = (expected) =>
  typeof expected === 'function' ? 'a mix of its two clips' : JSON.stringify(expected)

const matches = (pixel, expected) =>
  typeof expected === 'function' ? expected(pixel) : near(pixel.slice(0, 3), expected, 4)

/** The pixels at `points` of one rendered frame, decoded in the page. */
function grabPixels(page, { project, media, frame, points, composeOn }) {
  return page.evaluate(
    async ({ project, media, frame, points, composeOn }) => {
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
      const pixels = points.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data))
      return { pixels, warnings: summary.warnings.map((warning) => warning.code) }
    },
    { project, media, frame, points, composeOn },
  )
}

/** One frame of an encoded video, decoded by ffmpeg, as RGB at `points`. */
async function videoPixels(file, frame, points) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-vf',
      `select=eq(n\\,${frame})`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
  )
  return points.map(([x, y]) => {
    const offset = (Math.floor(y) * WIDTH + Math.floor(x)) * 3
    return [...stdout.subarray(offset, offset + 3)]
  })
}

async function renderVideo(page, { project, media, composeOn }) {
  const bytes = await page.evaluate(
    async ({ project, media, composeOn }) => {
      let delivered = null
      await window.embeddablecut.renderProject({
        project,
        media,
        settings: {
          mode: 'video',
          codec: 'vp9',
          container: 'webm',
          quality: 'high',
          resolution: { width: project.metadata.width, height: project.metadata.height },
          fps: project.metadata.fps,
          videoBitrate: 8_000_000,
          composeOn,
        },
        deliver: (blob) => (delivered = blob),
      })
      return Array.from(new Uint8Array(await delivered.arrayBuffer()))
    },
    { project, media, composeOn },
  )
  return Buffer.from(bytes)
}

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`  PASS  ${name}`)
  } else {
    failures++
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

async function openHarness(browser, server, readback) {
  const page = await browser.newPage()
  page.on('pageerror', (error) => {
    failures++
    console.error('  FAIL  page error —', error.message)
  })
  await page.goto(`${server.harnessUrl}?gpuReadback=${readback}`, {
    waitUntil: 'load',
    timeout: 60_000,
  })
  await page.waitForFunction(() => Boolean(window.embeddablecut?.ready), { timeout: 30_000 })
  // Chrome's GPU process takes a moment to offer an adapter after launch.
  await page.waitForFunction(async () => Boolean(await navigator.gpu?.requestAdapter()), null, {
    timeout: 10_000,
  })
  return page
}

async function runAdapter(label, extraArgs, server, media, tempDir) {
  console.log(`\n${label}:`)
  const browser = await chromium.launch({
    ...chromeLaunchTarget(),
    headless: true,
    args: [...chromeLaunchArgs(), ...extraArgs],
  })
  try {
    const page = await openHarness(browser, server, 'always')
    const gpu = await page.evaluate(() => window.embeddablecut.gpu())
    assert.equal(gpu.available, true, `${label}: no WebGPU adapter`)
    console.log(`  adapter: ${gpu.vendor} / ${gpu.architecture || gpu.description}`)
    check('the renderer reads GPU output back', gpu.output === 'readback', gpu.output)

    // Each case composed on the GPU, as exports are on hardware, and on a 2D
    // canvas, as on a software adapter, where GPU output is read back into it.
    for (const composeOn of ['gpu', 'canvas']) {
      for (const testCase of CASES) {
        const name = `${testCase.name} (${composeOn})`
        const points = testCase.expect.map(([point]) => point)
        const { pixels, warnings } = await grabPixels(page, {
          project: testCase.project,
          media,
          frame: testCase.frame,
          points,
          composeOn,
        })
        testCase.expect.forEach(([point, expected], index) => {
          check(
            `${name} at ${point.join(',')}`,
            matches(pixels[index], expected),
            `got ${JSON.stringify(pixels[index])}, want ${describeExpectation(expected)}`,
          )
        })
        check(`${name}: no fallback`, warnings.length === 0, warnings.join(', '))
      }

      const file = path.join(tempDir, `${label.replace(/\W+/g, '-')}-nested-${composeOn}.webm`)
      fs.writeFileSync(
        file,
        await renderVideo(page, { project: nestedFadeProject, media, composeOn }),
      )
      for (const [frame, expected] of nestedFadeFrames) {
        const [pixel] = await videoPixels(file, frame, [MIDDLE])
        check(
          `exported video: GPU transition inside nested compound clips at frame ${frame} (${composeOn})`,
          near(pixel, expected, 16),
          `got ${JSON.stringify(pixel)}, want ${JSON.stringify(expected)}`,
        )
      }
    }

    // The export loop batches GPU work across items and frames; its frames
    // reach the encoder as the frame grab's do.
    const exported = CASES.find(
      (testCase) => testCase.name === 'GPU transition between clips with GPU effects',
    )
    const file = path.join(tempDir, `${label.replace(/\W+/g, '-')}.webm`)
    fs.writeFileSync(file, await renderVideo(page, { project: exported.project, media }))
    const [[point, expected]] = exported.expect
    const [effectFrame, transitionFrame] = await Promise.all([
      videoPixels(file, 10, [point]),
      videoPixels(file, CUT, [point]),
    ])
    check(
      'exported video: GPU effect',
      near(effectFrame[0], [0, 255, 255], 16),
      `got ${JSON.stringify(effectFrame[0])}`,
    )
    check(
      'exported video: GPU transition',
      transitionFrame[0][2] > 235 && transitionFrame[0][1] > 32 && transitionFrame[0][1] < 223,
      `got ${JSON.stringify(transitionFrame[0])}, want ${describeExpectation(expected)}`,
    )
    await page.close()

    // A host that doesn't allow readback gets the WebGPU canvas or no GPU at
    // all, never blank effects.
    const refusing = await openHarness(browser, server, 'never')
    const refused = await refusing.evaluate(() => window.embeddablecut.gpu())
    if (refused.available) {
      check('without readback, output is the WebGPU canvas', refused.output === 'canvas')
    } else {
      const error = await grabPixels(refusing, {
        project: CASES[0].project,
        media,
        frame: 10,
        points: [MIDDLE],
      }).catch((caught) => caught)
      check(
        'without readback, a GPU effect render fails rather than going blank',
        error instanceof Error && /GPU effects/.test(error.message),
        String(error),
      )
    }
    return gpu
  } finally {
    await browser.close()
  }
}

async function main() {
  if (!fs.existsSync(path.join(HARNESS_DIST, 'headless.html'))) {
    throw new Error('web/dist/headless.html is missing; run `just web build` first')
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-gpu-output-'))
  const files = Object.fromEntries(
    Object.entries(COLORS).map(([name, fill]) => {
      const file = path.join(tempDir, `${name}.svg`)
      fs.writeFileSync(
        file,
        `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">` +
          `<rect width="${WIDTH}" height="${HEIGHT}" fill="${fill}"/></svg>`,
      )
      return [name, file]
    }),
  )
  const server = await createHarnessServer({
    distDir: HARNESS_DIST,
    resolveMedia: (id) => files[id] ?? null,
  })
  const media = Object.keys(COLORS).map((name) => ({
    mediaId: name,
    url: server.mediaUrl(name),
    metadata: {
      id: name,
      fileName: `${name}.svg`,
      fileSize: fs.statSync(files[name]).size,
      mimeType: 'image/svg+xml',
      duration: 0,
      width: WIDTH,
      height: HEIGHT,
    },
  }))
  try {
    const machineGpu = await runAdapter("This machine's adapter", [], server, media, tempDir)
    if (process.platform === 'win32' && machineGpu?.software) {
      console.log('\nSwiftShader: skipped (Windows already ran on a software adapter)')
    } else {
      await runAdapter('SwiftShader', ['--use-webgpu-adapter=swiftshader'], server, media, tempDir)
    }
  } finally {
    await server.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  if (failures > 0) {
    console.error(`\n${failures} GPU output check(s) failed`)
    process.exit(1)
  }
  console.log('\nGPU output contract passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

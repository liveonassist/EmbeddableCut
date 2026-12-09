// SPDX-License-Identifier: MIT

// The harness in a browser other than Chrome: renders through it and probes
// what comes out. Covers what differs from Chromium: H.264 and HEVC decode
// (HEVC through WebCodecs where the browser has it, else through the media
// element), AAC through WebCodecs or the WASM encoder, HLS read by the engine
// rather than a <video>, and GPU effects through the frame upload the browser
// needs. `firefox-e2e.mjs` and `webkit-e2e.mjs` run it, each with its own
// launcher; a session is `{ browserVersion, onConsole, goto, evaluate, close }`.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { createHarnessServer } from '../server.mjs'
import { HARNESS_DIST } from './paths.mjs'

const execFileAsync = promisify(execFile)
const FPS = 30
const FRAMES = 30
const WIDTH = 320
const HEIGHT = 180

async function ffmpeg(args) {
  await execFileAsync('ffmpeg', ['-v', 'error', '-y', ...args], { timeout: 120_000 })
}

async function generateMedia(dir) {
  // Tagged BT.709, as cameras write it: untagged video leaves the YUV matrix to
  // each decoder's default, and Firefox's <video> and WebCodecs pick differently.
  const source = [
    ...['-f', 'lavfi', '-i', `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FPS}:duration=2`],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000'],
    ...['-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-colorspace', 'bt709'],
    ...['-color_primaries', 'bt709', '-color_trc', 'bt709'],
  ]
  const h264 = path.join(dir, 'h264.mp4')
  const hevc = path.join(dir, 'hevc.mp4')
  const hls = path.join(dir, 'hls')
  fs.mkdirSync(hls)
  await ffmpeg([...source, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', h264])
  // An open GOP with B-frames, as phones write it.
  await ffmpeg([
    ...source,
    ...['-c:v', 'libx265', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p'],
    ...['-x265-params', 'log-level=error:keyint=24:open-gop=1', '-c:a', 'aac', hevc],
  ])
  await ffmpeg([
    ...source,
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', String(FPS), '-c:a', 'aac'],
    ...['-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod'],
    ...['-hls_segment_filename', path.join(hls, 'seg%03d.ts'), path.join(hls, 'index.m3u8')],
  ])
  return { h264, hevc, hls }
}

/** A cross-origin HLS host with CORS, CORP and ranges, as a CDN serves one. */
function startStreamHost(dir) {
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Range')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.setHeader('Accept-Ranges', 'bytes')
    if (req.method === 'OPTIONS') return void res.writeHead(204).end()
    const name = path.basename(new URL(req.url, 'http://host').pathname)
    const filePath = path.join(dir, name)
    if (!fs.existsSync(filePath)) return void res.writeHead(404).end()
    const size = fs.statSync(filePath).size
    const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    const start = match ? Number(match[1]) : 0
    const end = match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
    res.writeHead(match ? 206 : 200, {
      'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
      'Content-Length': end - start + 1,
      ...(match ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    })
    fs.createReadStream(filePath, { start, end }).pipe(res)
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: (name) => `http://127.0.0.1:${server.address().port}/${name}`,
        close: () => new Promise((done) => server.close(() => done())),
      }),
    ),
  )
}

const track = (id, kind, order) => ({
  id,
  name: id,
  kind,
  height: 60,
  locked: false,
  syncLock: true,
  visible: true,
  muted: false,
  solo: false,
  order,
  items: [],
})

const clip = (mediaId, extra = {}) => ({
  id: `clip-${mediaId}`,
  trackId: 'v1',
  from: 0,
  durationInFrames: FRAMES,
  label: mediaId,
  type: 'video',
  mediaId,
  sourceFps: FPS,
  sourceStart: 0,
  sourceEnd: FRAMES,
  sourceDuration: FPS * 2,
  speed: 1,
  volume: 0,
  ...extra,
})

const settings = (codec, audioCodec, container) => ({
  mode: 'video',
  codec,
  audioCodec,
  container,
  quality: 'high',
  resolution: { width: WIDTH, height: HEIGHT },
  fps: FPS,
  videoBitrate: 2_000_000,
  audioBitrate: 128_000,
})

/** Renders a timeline in the page and hands back the file, base64-encoded. */
function renderInPage(input) {
  return `(async () => {
    const input = ${JSON.stringify(input)}
    let file = null
    const summary = await window.embeddablecut.renderTimeline({
      transitions: [], fps: ${FPS}, width: ${WIDTH}, height: ${HEIGHT}, backgroundColor: '#000000',
      ...input,
      onProgress: () => {},
      deliver: (blob) => { file = blob },
    })
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return { summary, data: btoa(binary) }
  })()`
}

async function probe(filePath) {
  const { stdout } = await execFileAsync('ffprobe', [
    ...['-v', 'error', '-count_frames', '-show_entries'],
    'stream=codec_type,codec_name,width,height,nb_read_frames',
    ...['-of', 'json', filePath],
  ])
  return JSON.parse(stdout).streams
}

/**
 * SSIM of a render against the first frames of its source: the mean, and each
 * frame's. Frames pair by index: WebM rounds timestamps to milliseconds, so
 * pairing by time scores every third frame against its neighbor.
 */
async function ssimAgainst(render, source) {
  const byIndex = `settb=1/${FPS},setpts=N,format=yuv420p`
  const { stdout, stderr } = await execFileAsync('ffmpeg', [
    ...['-v', 'info', '-i', render, '-i', source, '-lavfi'],
    `[1:v]trim=end_frame=${FRAMES},${byIndex}[s];[0:v]${byIndex}[r];[r][s]ssim=stats_file=-`,
    ...['-f', 'null', '-'],
  ])
  return {
    mean: Number(/All:([\d.]+)/.exec(stderr)?.[1] ?? 0),
    frames: [...stdout.matchAll(/^n:\d+ .*All:([\d.]+)/gm)].map((match) => Number(match[1])),
  }
}

const project = (id, { tracks, items, transitions = [] }) => ({
  id,
  name: id,
  description: '',
  createdAt: 1735689600000,
  updatedAt: 1735689600000,
  duration: FRAMES,
  schemaVersion: 10,
  metadata: { width: WIDTH, height: HEIGHT, fps: FPS, backgroundColor: '#000000' },
  timeline: { tracks, items, transitions, keyframes: [], compositions: [] },
})

/** A white frame through an ellipse mask feathered 12 px. */
const featheredMask = () => {
  const shape = { from: 0, durationInFrames: FRAMES, type: 'shape', fillColor: '#ffffff' }
  return project('feather', {
    tracks: [track('m1', 'video', 0), track('v1', 'video', 1)],
    items: [
      { ...shape, id: 'fill', trackId: 'v1', label: 'fill', shapeType: 'rectangle' },
      {
        ...shape,
        id: 'mask',
        trackId: 'm1',
        label: 'mask',
        shapeType: 'ellipse',
        isMask: true,
        maskType: 'alpha',
        maskFeather: 12,
        transform: { width: 160, height: 100 },
      },
    ],
  })
}

/** Two cuts of the H.264 clip with a blur dissolve between frames 10 and 20, blurred most at 15. */
const blurDissolve = () =>
  project('blur-dissolve', {
    tracks: [track('v1', 'video', 0)],
    items: [
      { ...clip('h264'), id: 'left', durationInFrames: 15, sourceEnd: 15 },
      { ...clip('h264'), id: 'right', from: 15, durationInFrames: 15, sourceStart: 15 },
    ],
    transitions: [
      {
        id: 'blur',
        type: 'crossfade',
        presentation: 'blurDissolve',
        timing: 'linear',
        leftClipId: 'left',
        rightClipId: 'right',
        trackId: 'v1',
        durationInFrames: 10,
        alignment: 0.5,
      },
    ],
  })

/** The luma of a frame's middle row, the frame composed on a 2D canvas. */
function frameRow(input) {
  return `(async () => {
    let delivered = null
    await window.embeddablecut.renderFrame({
      ...${JSON.stringify(input)},
      composeOn: 'canvas',
      deliver: (blob) => { delivered = blob },
    })
    const bitmap = await createImageBitmap(delivered)
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
    context.drawImage(bitmap, 0, 0)
    const row = context.getImageData(0, Math.floor(bitmap.height / 2), bitmap.width, 1).data
    const luma = []
    for (let i = 0; i < row.length; i += 4) luma.push(0.2126 * row[i] + 0.7152 * row[i + 1] + 0.0722 * row[i + 2])
    return luma
  })()`
}

/** The steepest step between neighboring pixels. */
const steepest = (row) => Math.max(...row.slice(1).map((luma, x) => Math.abs(luma - row[x])))

/** What the page offers that decides which cases run. */
function describeBrowser(hevcUrl) {
  return `(async () => {
    const hevc = 'hvc1.1.6.L120.90'
    const aac = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 }
    const canPlayHevcInElement = async () => {
      if (document.createElement('video').canPlayType('video/mp4; codecs="' + hevc + '"') === '') {
        return false
      }
      const video = document.createElement('video')
      video.muted = true
      video.preload = 'auto'
      video.playsInline = true
      try {
        return await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), 5000)
          video.addEventListener(
            'loadeddata',
            () => {
              clearTimeout(timer)
              resolve(video.videoWidth > 0)
            },
            { once: true },
          )
          video.addEventListener(
            'error',
            () => {
              clearTimeout(timer)
              resolve(false)
            },
            { once: true },
          )
          video.src = ${JSON.stringify(hevcUrl)}
          video.load()
        })
      } finally {
        video.removeAttribute('src')
        video.load()
      }
    }
    return {
      // An adapter, not just the API: a GPU-less CI runner has navigator.gpu and no adapter.
      webgpu: !!(await navigator.gpu?.requestAdapter()),
      hevcInElement: await canPlayHevcInElement(),
      hevcInWebCodecs: (await VideoDecoder.isConfigSupported({ codec: hevc, codedWidth: 320, codedHeight: 180 })).supported,
      aacEncoder: typeof AudioEncoder === 'function' && !!(await AudioEncoder.isConfigSupported(aac)).supported,
    }
  })()`
}

/**
 * Runs the cases in a session opened by `launch` and exits non-zero on a
 * failure. `ignoredErrors` are console errors the browser prints that say
 * nothing about the engine.
 */
export async function runHarnessE2e({ label, launch, ignoredErrors = [] }) {
  try {
    await run({ label, launch, ignoredErrors })
  } catch (error) {
    console.error(`\n${label.toUpperCase()} E2E FAILED:`, error)
    process.exit(1)
  }
}

async function run({ label, launch, ignoredErrors }) {
  if (!fs.existsSync(path.join(HARNESS_DIST, 'headless.html'))) {
    throw new Error('Harness not built: run `just web build` first')
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `embeddablecut-${label.toLowerCase()}-e2e-`))
  const files = await generateMedia(dir)
  const harness = await createHarnessServer({
    distDir: HARNESS_DIST,
    resolveMedia: (id) => ({ h264: files.h264, hevc: files.hevc })[id] ?? null,
  })
  const streams = await startStreamHost(files.hls)
  const browser = await launch()
  const errors = []
  browser.onConsole(({ level, text }) => {
    if (level === 'error') errors.push(text)
  })

  try {
    await browser.goto(harness.harnessUrl)
    await browser.evaluate(`(async () => {
      for (let i = 0; i < 150 && !window.embeddablecut?.ready; i++) await new Promise((r) => setTimeout(r, 200))
      if (!window.embeddablecut?.ready) throw new Error('harness not ready')
    })()`)
    const caps = await browser.evaluate(describeBrowser(harness.mediaUrl('hevc')))
    console.log(`${label} ${browser.browserVersion}:`, caps)

    const media = (id) => [{ mediaId: id, url: harness.mediaUrl(id) }]
    const hevcPath = caps.hevcInWebCodecs ? 'WebCodecs' : 'the media element'
    const decodesHevc = caps.hevcInWebCodecs || caps.hevcInElement
    const cases = [
      {
        name: `H.264 to H.264/AAC (${caps.aacEncoder ? 'WebCodecs' : 'WASM'} AAC encoder)`,
        file: 'h264.mp4',
        input: {
          tracks: [track('v1', 'video', 0), track('a1', 'audio', 1)],
          items: [
            clip('h264', { linkedGroupId: 'g' }),
            { ...clip('h264', { linkedGroupId: 'g' }), id: 'audio', trackId: 'a1', type: 'audio' },
          ],
          media: media('h264'),
          settings: settings('avc', 'aac', 'mp4'),
        },
        expect: { video: 'h264', audio: 'aac' },
        source: files.h264,
      },
      {
        name: 'HLS read by the engine, to VP9',
        file: 'hls.webm',
        input: {
          tracks: [track('v1', 'video', 0)],
          items: [clip('hls')],
          media: [{ mediaId: 'hls', url: streams.url('index.m3u8') }],
          settings: settings('vp9', 'opus', 'webm'),
        },
        expect: { video: 'vp9' },
      },
      caps.webgpu && {
        name: 'GPU effect on H.264, to VP9',
        file: 'effect.webm',
        input: {
          tracks: [track('v1', 'video', 0)],
          items: [
            clip('h264', {
              effects: [
                {
                  id: 'blur',
                  enabled: true,
                  effect: { type: 'gpu-effect', gpuEffectType: 'gpu-rgb-split', params: {} },
                },
              ],
            }),
          ],
          media: media('h264'),
          settings: settings('vp9', 'opus', 'webm'),
        },
        expect: { video: 'vp9' },
      },
      // Without WebGPU the export leaves the effect out on request, as the
      // preview does: the output is its source.
      !caps.webgpu && {
        name: 'GPU effect skipped without WebGPU, to VP9',
        file: 'effect-skipped.webm',
        input: {
          tracks: [track('v1', 'video', 0)],
          items: [
            clip('h264', {
              effects: [
                {
                  id: 'blur',
                  enabled: true,
                  effect: {
                    type: 'gpu-effect',
                    gpuEffectType: 'gpu-gaussian-blur',
                    params: { radius: 12 },
                  },
                },
              ],
            }),
          ],
          media: media('h264'),
          settings: settings('vp9', 'opus', 'webm'),
          gpuEffects: 'skip-if-unavailable',
        },
        expect: { video: 'vp9', warning: 'WEBGPU_EFFECTS_SKIPPED' },
        source: files.h264,
      },
      caps.webgpu &&
        decodesHevc && {
          name: `GPU transition from H.264 into HEVC (${hevcPath}), to VP9`,
          file: 'transition.webm',
          input: {
            tracks: [track('v1', 'video', 0)],
            items: [
              { ...clip('h264'), id: 'left', durationInFrames: 15, sourceEnd: 15 },
              {
                ...clip('hevc'),
                id: 'right',
                from: 15,
                durationInFrames: 15,
                sourceStart: 15,
                sourceEnd: 30,
              },
            ],
            transitions: [
              {
                id: 'glitch',
                type: 'crossfade',
                presentation: 'glitch',
                timing: 'linear',
                leftClipId: 'left',
                rightClipId: 'right',
                trackId: 'v1',
                durationInFrames: 10,
                alignment: 0.5,
              },
            ],
            media: [...media('h264'), ...media('hevc')],
            settings: settings('vp9', 'opus', 'webm'),
          },
          expect: { video: 'vp9' },
        },
      decodesHevc && {
        name: `HEVC through ${hevcPath}, to VP9`,
        file: 'hevc.webm',
        input: {
          tracks: [track('v1', 'video', 0)],
          items: [clip('hevc')],
          media: media('hevc'),
          settings: settings('vp9', 'opus', 'webm'),
        },
        expect: { video: 'vp9' },
        source: files.hevc,
      },
    ].filter(Boolean)

    for (const testCase of cases) {
      const started = Date.now()
      const { summary, data } = await browser.evaluate(renderInPage(testCase.input))
      assert.equal(summary.ok, true, `${testCase.name}: ${JSON.stringify(summary)}`)
      if (testCase.expect.warning) {
        assert.ok(
          summary.warnings.some((warning) => warning.code === testCase.expect.warning),
          `${testCase.name}: warnings ${JSON.stringify(summary.warnings)}`,
        )
      }
      const output = path.join(dir, testCase.file)
      fs.writeFileSync(output, Buffer.from(data, 'base64'))
      const probed = await probe(output)
      const video = probed.find((stream) => stream.codec_type === 'video')
      assert.equal(video?.codec_name, testCase.expect.video, `${testCase.name}: video codec`)
      assert.equal(Number(video.nb_read_frames), FRAMES, `${testCase.name}: frame count`)
      if (testCase.expect.audio) {
        const audio = probed.find((stream) => stream.codec_type === 'audio')
        assert.equal(audio?.codec_name, testCase.expect.audio, `${testCase.name}: audio codec`)
      }
      let detail = ''
      if (testCase.source) {
        const { mean, frames } = await ssimAgainst(output, testCase.source)
        const worst = Math.min(...frames)
        // Every frame, since one wrong picture barely moves the mean. The floor is
        // above what a neighboring frame scores (0.93) and below what the softest
        // encoder here does (0.96, WebKit's VP9 on macOS).
        assert.ok(
          worst > 0.945,
          `${testCase.name}: SSIM against the source, by frame: ${frames.join(' ')}`,
        )
        detail = `, SSIM ${mean.toFixed(3)}, worst frame ${worst.toFixed(3)}`
      }
      console.log(`  ✓ ${testCase.name} (${Date.now() - started} ms${detail})`)
    }
    // Blurs the browser draws on a 2D canvas: WebKit has no canvas filters for them.
    let started = Date.now()
    const mask = await browser.evaluate(
      frameRow({ project: featheredMask(), media: [], frame: 10 }),
    )
    // A hard edge steps from black to white across a pixel or two; a 12 px feather ramps over dozens.
    const ramped = mask.filter((luma) => luma > 16 && luma < 239).length
    assert.ok(ramped >= 20, `Feathered mask: ${ramped} px between black and white`)
    console.log(`  ✓ Feathered shape mask (${Date.now() - started} ms, ${ramped} px of ramp)`)

    // With an adapter the dissolve is a shader; the 2D canvas draws it only without one.
    if (!caps.webgpu) {
      started = Date.now()
      const dissolve = (frame) =>
        browser.evaluate(frameRow({ project: blurDissolve(), media: media('h264'), frame }))
      const sharp = steepest(await dissolve(5))
      const blurred = steepest(await dissolve(15))
      // The test pattern's bars meet in steps; blurred by 9 px they ramp.
      assert.ok(blurred < sharp / 4, `Blur dissolve: steepest step ${blurred} against ${sharp}`)
      console.log(
        `  ✓ Canvas2D blur dissolve (${Date.now() - started} ms, steepest step ${blurred.toFixed(1)} from ${sharp.toFixed(1)})`,
      )
    }
    const unexpected = errors.filter((text) => !ignoredErrors.some((pattern) => pattern.test(text)))
    assert.deepEqual(unexpected, [], 'console errors')
    console.log(`${label} e2e passed`)
  } finally {
    await browser.close()
    await streams.close()
    await harness.close()
    if (process.env.EMBEDDABLECUT_KEEP_OUTPUT) console.log(`Outputs kept in ${dir}`)
    else fs.rmSync(dir, { recursive: true, force: true })
  }
}

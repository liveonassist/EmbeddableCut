// SPDX-License-Identifier: MIT
//
// What the render CLI makes of the sources people actually have: other frame
// rates, variable rate, streams that start after zero, codecs the browser
// can't decode, other channel layouts, speed changes and cuts. Each source
// shows its own timestamp as ten bars (1/120 s units) and beeps at whole
// seconds, so every output frame and every beep is checked against where the
// edit puts it, not summarised.
//
// Usage: node render/media-sources-e2e.mjs   (requires web/dist and ffmpeg)
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { writeBundle } from './test-bundle.mjs'

const execFileAsync = promisify(execFile)
const CLI = path.join(import.meta.dirname, 'render.mjs')
const WIDTH = 320
const HEIGHT = 240
const FPS = 30
const BARS = 10
/** The bars count time in these units: finer than any frame, so each frame reads differently. */
const UNITS_PER_SECOND = 120
const RATE = 48_000

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-media-sources-'))

const ffmpeg = (args) =>
  execFileAsync('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 30 })

/**
 * A clip whose every frame shows its time as bars (value + 1, so black reads
 * as -1), with a 50 ms 1 kHz beep at the start of each second. `video` and
 * `audio` are ffmpeg's codec arguments; `after` go before the output.
 * `beeps` is a file of those beeps already encoded, taken instead of making them.
 */
async function source(
  name,
  {
    rate = FPS,
    seconds = 4,
    video = [],
    audio = ['-c:a', 'aac'],
    layout = 'stereo',
    sampleRate = RATE,
    after = [],
    ext = 'mp4',
    filter = '',
    beeps,
  } = {},
) {
  const file = path.join(root, 'sources', `${name}.${ext}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const bar = WIDTH / BARS
  const bits = `(floor(T*${UNITS_PER_SECOND}+0.5)+1)/pow(2\\,floor(X/${bar}))`
  await ffmpeg([
    ...['-f', 'lavfi', '-i', `color=c=black:s=${WIDTH}x${HEIGHT}:r=${rate}:d=${seconds}`],
    ...(beeps
      ? ['-i', beeps]
      : [
          '-f',
          'lavfi',
          '-i',
          `aevalsrc='if(lt(mod(t\\,1)\\,0.05)\\,0.5*sin(2*PI*1000*t)\\,0)':s=${sampleRate}:c=${layout}:d=${seconds}`,
        ]),
    ...[
      '-vf',
      `format=yuv420p,geq=lum='if(bitand(floor(${bits})\\,1)\\,235\\,16)':cb=128:cr=128${filter}`,
    ],
    ...(video.length ? video : ['-c:v', 'libx264']),
    ...audio,
    ...after,
    file,
  ])
  return file
}

/** The source's frame times, as ffprobe reads them. */
async function frameTimes(file) {
  const { stdout } = await execFileAsync('ffprobe', [
    ...['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time'],
    ...['-of', 'csv=p=0', file],
  ])
  return stdout
    .split('\n')
    .map((line) => parseFloat(line))
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
}

async function probe(file) {
  const read = async (args) =>
    JSON.parse(
      (await execFileAsync('ffprobe', ['-v', 'error', ...args, '-of', 'json', file])).stdout,
    )
  const { streams } = await read([
    ...['-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate'],
  ])
  const { packets } = await read([
    '-select_streams',
    'v:0',
    '-show_entries',
    'packet=duration_time',
  ])
  return { streams, packets }
}

/** What each frame's bars read, -1 for black. */
async function readBars(file, width = WIDTH, height = HEIGHT) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      ...['-v', 'error', '-i', file, '-vf', `format=gray,crop=${width}:2:0:${height / 2}`],
      ...['-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    ],
    { encoding: 'buffer', maxBuffer: 1 << 30 },
  )
  const values = []
  for (let at = 0; at + width * 2 <= stdout.length; at += width * 2) {
    let value = 0
    for (let bit = 0; bit < BARS; bit++) {
      if (stdout[at + Math.floor(((bit + 0.5) * width) / BARS)] > 128) value |= 1 << bit
    }
    values.push(value - 1)
  }
  return values
}

/**
 * The bars a frame at `seconds` into the source should show: the last frame
 * at or before it, or the first, up to 50 ms early (the extractor's lookahead).
 */
function barsAt(times, seconds) {
  let shown = times[0] - seconds <= 0.05 ? times[0] : -1
  for (const time of times) if (time <= seconds + 1e-4) shown = time
  return shown < 0 ? -1 : ((Math.round((shown - times[0]) * UNITS_PER_SECOND) + 1) % 1024) - 1
}

async function pcm(file) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-map', 'a:0', '-ac', '1', '-ar', `${RATE}`, '-f', 'f32le', '-'],
    { encoding: 'buffer', maxBuffer: 1 << 30 },
  )
  return new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4)
}

/** Each beep's start, in seconds. */
function beeps(samples) {
  const starts = []
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) < 0.1) continue
    starts.push(i / RATE)
    i += RATE * 0.3
  }
  return starts
}

/** The energy centre of the sound within `reach` seconds of `around`. */
function centreNear(samples, around, reach) {
  let energy = 0
  let moment = 0
  const from = Math.max(0, Math.round((around - reach) * RATE))
  const to = Math.min(samples.length, Math.round((around + reach) * RATE))
  for (let i = from; i < to; i++) {
    energy += samples[i] ** 2
    moment += samples[i] ** 2 * i
  }
  return moment / energy / RATE
}

function asset(id, file, { seconds, mimeType = 'video/mp4', codec = 'avc1.640015', fps = FPS }) {
  return {
    ...{ id, fileName: path.basename(file), mimeType, fileSize: fs.statSync(file).size },
    ...{ duration: seconds, width: WIDTH, height: HEIGHT, fps, codec, bitrate: 1 },
    source: { type: 'memory' },
  }
}

/** A clip of `mediaId` at `from` for `frames`, from `start` seconds of a `sourceFps` source. */
function clip(
  id,
  { from = 0, frames, start = 0, speed = 1, sourceFps = FPS, mediaId = 'src', ...rest },
) {
  const sourceStart = Math.round(start * sourceFps)
  return {
    ...{
      id,
      type: 'video',
      trackId: 'v1',
      from,
      durationInFrames: frames,
      label: id,
      mediaId,
      src: '',
    },
    ...{ sourceStart, sourceEnd: sourceStart + Math.round((frames / FPS) * sourceFps * speed) },
    ...{ sourceDuration: 100_000, sourceFps, speed },
    ...rest,
  }
}

function documentOf(items, assets) {
  const frames = Math.max(...items.map((item) => item.from + item.durationInFrames))
  const track = (id, order) => ({
    id,
    name: id,
    kind: 'video',
    height: 80,
    locked: false,
    visible: true,
    muted: false,
    solo: false,
    order,
  })
  return {
    format: 'embeddablecut.project',
    schemaVersion: 1,
    project: {
      ...{ id: 'sources', name: 'Sources', description: '', createdAt: 0, updatedAt: 0 },
      ...{ duration: frames / FPS, schemaVersion: 1 },
      metadata: { width: WIDTH, height: HEIGHT, fps: FPS, backgroundColor: '#000000' },
      timeline: { tracks: [track('v1', 0)], items, transitions: [] },
    },
    assets,
    requires: [],
  }
}

/** Renders `items` over `media` ({ id: [file, assetOptions] }) through the CLI. */
async function render(name, items, media, args = []) {
  const bundle = path.join(root, `${name}.zip`)
  writeBundle(
    bundle,
    documentOf(
      items,
      Object.entries(media).map(([id, [file, options]]) => asset(id, file, options)),
    ),
    Object.fromEntries(Object.entries(media).map(([id, [file]]) => [id, file])),
  )
  const out = path.join(root, 'out', `${name}.mp4`)
  const events = await new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, '--input', bundle, '--out', out, '--json', ...args])
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('exit', (code) =>
      resolve({
        code,
        stderr,
        events: stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      }),
    )
  })
  const result = events.events.find((event) => event.type === 'result')
  return {
    ...events,
    result,
    error: events.events.find((event) => event.type === 'error'),
    warnings: events.events.filter((event) => event.type === 'warning').map((event) => event.code),
    out: result?.out,
  }
}

/**
 * Every frame of `out` shows the source frame the clips put there: each clip
 * `{ from, frames, start, speed }` of a source with frame `times`.
 */
async function assertFrames(out, clips, times, outFps = FPS) {
  const shown = await readBars(out)
  const total = Math.max(...clips.map((c) => c.from + c.frames))
  assert.equal(shown.length, Math.round((total / FPS) * outFps), 'frame count')
  const wrong = []
  for (let k = 0; k < shown.length; k++) {
    const at = k / outFps
    const c = clips.find(
      (candidate) =>
        at >= candidate.from / FPS - 1e-9 && at < (candidate.from + candidate.frames) / FPS - 1e-9,
    )
    const want = c ? barsAt(times, times[0] + c.start + (at - c.from / FPS) * (c.speed ?? 1)) : -1
    if (shown[k] !== want) wrong.push(`frame ${k} shows ${shown[k]}, not ${want}`)
  }
  assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} frames wrong`)
}

/** Each beep in `out` lands where its source second does through the clips, within `tolerance`. */
async function assertBeeps(out, clips, { offset = 0, tolerance = 0.002 } = {}) {
  const heard = beeps(await pcm(out))
  const expected = []
  for (const c of clips) {
    const speed = c.speed ?? 1
    const end = c.start + (c.frames / FPS) * speed
    for (let second = Math.max(0, Math.ceil(c.start - 1e-9)); second < end - 1e-9; second++) {
      expected.push(c.from / FPS + (second - c.start) / speed + offset)
    }
  }
  assert.equal(
    heard.length,
    expected.length,
    `beeps at ${heard.map((t) => t.toFixed(3))}, not ${expected.map((t) => t.toFixed(3))}`,
  )
  heard.forEach((at, n) => {
    assert.ok(
      Math.abs(at - expected[n]) <= tolerance,
      `beep ${n} at ${at.toFixed(4)} s, not ${expected[n].toFixed(4)} s`,
    )
  })
}

const checks = []
const check = (name, run) => checks.push({ name, run })

check('a source at another frame rate shows the frame each instant holds, in sync', async () => {
  for (const rate of ['25', '60', '30000/1001', '24000/1001']) {
    const file = await source(`rate-${rate.replace('/', '-')}`, { rate })
    const [n, d = 1] = rate.split('/').map(Number)
    const clips = [{ from: 0, frames: 90, start: 0 }]
    const run = await render(`rate-${n}`, [clip('c', { frames: 90, sourceFps: n / d })], {
      src: [file, { seconds: 4, fps: n / d }],
    })
    assert.equal(run.code, 0, run.stderr)
    // A copy would keep the source's rate.
    assert.notEqual(run.result.videoEncoder, 'copy', rate)
    await assertFrames(run.out, clips, await frameTimes(file))
    await assertBeeps(run.out, clips)
  }
})

check('a lone untouched clip at the export rate is copied, frame for frame', async () => {
  const file = await source('copy')
  for (const encoder of ['webcodecs', 'libx264']) {
    const run = await render(
      `copy-${encoder}`,
      [clip('c', { frames: 120 })],
      { src: [file, { seconds: 4 }] },
      ['--encoder', encoder],
    )
    assert.equal(run.code, 0, run.stderr)
    assert.equal(run.result.videoEncoder, 'copy')
    await assertFrames(run.out, [{ from: 0, frames: 120, start: 0 }], await frameTimes(file))
  }
})

check('--fps renders at that rate, every frame as long as the next', async () => {
  const file = await source('retime')
  for (const fps of [24, 60]) {
    const run = await render(
      `retime-${fps}`,
      [clip('c', { frames: 90 })],
      { src: [file, { seconds: 4 }] },
      ['--fps', `${fps}`],
    )
    assert.equal(run.code, 0, run.stderr)
    await assertFrames(run.out, [{ from: 0, frames: 90, start: 0 }], await frameTimes(file), fps)
    const durations = new Set((await probe(run.out)).packets.map((packet) => packet.duration_time))
    assert.deepEqual(
      [...durations].map(Number).map((d) => Math.round(d * fps * 1e4) / 1e4),
      [1],
      `frame durations ${[...durations]}`,
    )
  }
})

check('a variable-frame-rate source shows the frame each instant holds', async () => {
  const file = await source('vfr', {
    rate: 120,
    ext: 'mkv',
    filter: ",select='not(mod(n\\,4))+eq(mod(n\\,7)\\,3)'",
    after: ['-fps_mode', 'vfr'],
  })
  const clips = [{ from: 0, frames: 90, start: 0 }]
  const run = await render('vfr', [clip('c', { frames: 90 })], {
    src: [file, { seconds: 4, mimeType: 'video/x-matroska' }],
  })
  assert.equal(run.code, 0, run.stderr)
  await assertFrames(run.out, clips, await frameTimes(file))
  await assertBeeps(run.out, clips)
})

check('streams that start after zero keep their picture and sound together', async () => {
  // An MP4 whose edit list delays it, as a cut leaves it: black until its first
  // frame, as the browser plays it.
  const offset = await source('offset', { after: ['-output_ts_offset', '0.5'] })
  const offsetTimes = await frameTimes(offset)
  const delayed = [{ from: 0, frames: 120, start: -offsetTimes[0] }]
  const late = await render('start-offset', [clip('c', { frames: 120 })], {
    src: [offset, { seconds: 4 + offsetTimes[0], mimeType: 'video/mp4' }],
  })
  assert.equal(late.code, 0, late.stderr)
  await assertFrames(late.out, delayed, offsetTimes)
  await assertBeeps(late.out, delayed)

  // MPEG-TS, whose clock starts wherever its muxer's stood (1.4 s from ffmpeg,
  // an hour in here): it starts at its first frame.
  for (const [name, after] of [
    ['ts', []],
    ['ts-hour', ['-output_ts_offset', '3600']],
  ]) {
    const file = await source(name, { ext: 'ts', after })
    const times = await frameTimes(file)
    assert.ok(times[0] > 1, `${name} starts at ${times[0]} s`)
    const clips = [{ from: 0, frames: 120, start: 0 }]
    const run = await render(`start-${name}`, [clip('c', { frames: 120 })], {
      src: [file, { seconds: 4, mimeType: 'video/mp2t' }],
    })
    assert.equal(run.code, 0, run.stderr)
    await assertFrames(run.out, clips, times)
    await assertBeeps(run.out, clips)
  }
})

/**
 * Four seconds of `source`'s beeps as Vorbis, encoded once with `-c:a libvorbis
 * -q:a 0 -map_metadata -1 -fflags +bitexact -flags:a +bitexact`: the renderer
 * only ever decodes Vorbis, so the suite doesn't need an ffmpeg that encodes it.
 */
const VORBIS_BEEPS = path.join(import.meta.dirname, 'fixtures', 'beeps.ogg')

check('VP9, AV1 and VP8 sources render frame for frame', async () => {
  for (const [name, video, audio, ext, mimeType, codec, beeps] of [
    [
      'vp9',
      ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '2M'],
      ['-c:a', 'libopus'],
      'webm',
      'video/webm',
      'vp09.00.10.08',
    ],
    [
      'av1',
      ['-c:v', 'libsvtav1', '-preset', '10', '-crf', '20'],
      ['-c:a', 'aac'],
      'mp4',
      'video/mp4',
      'av01.0.04M.08',
    ],
    [
      'vp8',
      ['-c:v', 'libvpx', '-deadline', 'realtime', '-b:v', '2M'],
      // Vorbis primes from just before zero: shifting it up would start the video late.
      ['-c:a', 'copy', '-avoid_negative_ts', 'disabled'],
      'webm',
      'video/webm',
      'vp8',
      VORBIS_BEEPS,
    ],
  ]) {
    const file = await source(name, { video, audio, ext, beeps })
    // Out between beeps: Opus decodes a fraction of a millisecond early.
    const clips = [{ from: 0, frames: 80, start: 0 }]
    const run = await render(`codec-${name}`, [clip('c', { frames: 80 })], {
      src: [file, { seconds: 4, mimeType, codec }],
    })
    assert.equal(run.code, 0, run.stderr)
    await assertFrames(run.out, clips, await frameTimes(file))
    await assertBeeps(run.out, clips)
  }
})

check('a source the browser cannot decode is converted, frame for frame', async () => {
  // Chrome on Linux decodes HEVC only through VA-API, and lists no MPEG-2 track at all.
  const hevc = ['-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error']
  for (const [name, options, mimeType, codec] of [
    ['hevc', { video: hevc }, 'video/mp4', 'hvc1.1.6.L93.B0'],
    ['hevc10', { video: [...hevc, '-pix_fmt', 'yuv420p10le'] }, 'video/mp4', 'hvc1.2.4.L93.B0'],
    [
      'mpeg2',
      { video: ['-c:v', 'mpeg2video', '-q:v', '2'], audio: ['-c:a', 'mp2'], ext: 'ts' },
      'video/mp2t',
      'mpeg2',
    ],
  ]) {
    const file = await source(name, options)
    const times = await frameTimes(file)
    // Each starts at its first frame: MPEG-TS stays MPEG-TS through the conversion.
    const clips = [{ from: 0, frames: 90, start: 0 }]
    const run = await render(`convert-${name}`, [clip('c', { frames: 90 })], {
      src: [file, { seconds: 4, mimeType, codec }],
    })
    assert.equal(run.code, 0, run.stderr)
    const decodable = !run.warnings.includes('MEDIA_CONVERTED')
    if (decodable) console.log(`        (${name} decodes in this browser; nothing to convert)`)
    await assertFrames(run.out, clips, times)
    await assertBeeps(run.out, clips)
  }
  assert.deepEqual(
    fs.readdirSync(path.join(root, 'out')).filter((entry) => entry.endsWith('.partial')),
    [],
  )
})

check('a source neither the browser nor ffmpeg can read fails, MEDIA_UNDECODABLE', async () => {
  const file = path.join(root, 'sources', 'noise.mp4')
  fs.writeFileSync(file, Buffer.alloc(64 * 1024, 0x5a))
  const run = await render('noise', [clip('c', { frames: 30 })], { src: [file, { seconds: 1 }] })
  assert.equal(run.code, 2, run.stderr)
  assert.equal(run.error.code, 'MEDIA_UNDECODABLE')
  assert.doesNotMatch(run.error.message, /127\.0\.0\.1/)
})

check(
  'cuts play each clip and only its sound, in sync, and gaps are black and silent',
  async () => {
    const file = await source('cuts', { seconds: 10 })
    const clips = [
      { from: 0, frames: 60, start: 2 },
      { from: 60, frames: 45, start: 6.5 },
      { from: 135, frames: 45, start: 1 },
    ]
    const run = await render(
      'cuts',
      clips.map((c, n) => clip(`c${n}`, c)),
      { src: [file, { seconds: 10 }] },
    )
    assert.equal(run.code, 0, run.stderr)
    await assertFrames(run.out, clips, await frameTimes(file))
    // A beep starts right after each out-point but the last: none of it may play.
    await assertBeeps(run.out, clips)
  },
)

check('pieces of one source read on across cuts, whatever its groups of pictures', async () => {
  for (const [name, x264] of [
    ['closed', 'keyint=30:min-keyint=30:scenecut=0:bframes=3'],
    ['open', 'open-gop=1:keyint=30:min-keyint=30:scenecut=0:bframes=3'],
  ]) {
    const file = await source(`pieces-${name}`, {
      seconds: 12,
      video: ['-c:v', 'libx264', '-x264-params', x264],
    })
    // A split, a jump ahead, a step back, a far jump, one back to near the first, and a gap.
    const starts = [1, 1.5, 2.6, 2.4, 9, 3.2, 6]
    const clips = starts.map((start, n) => ({
      from: n * 15 + (n === 6 ? 40 : 0),
      frames: 15,
      start,
    }))
    const run = await render(
      `pieces-${name}`,
      clips.map((c, n) => clip(`c${n}`, c)),
      { src: [file, { seconds: 12 }] },
    )
    assert.equal(run.code, 0, run.stderr)
    await assertFrames(run.out, clips, await frameTimes(file))
  }
})

check('a clip at another speed keeps its sound with its picture', async () => {
  const file = await source('speed', { seconds: 12 })
  for (const speed of [2, 0.5]) {
    const clips = [{ from: 0, frames: 120, start: 1, speed }]
    const run = await render(`speed-${speed}`, [clip('c', { frames: 120, start: 1, speed })], {
      src: [file, { seconds: 12 }],
    })
    assert.equal(run.code, 0, run.stderr)
    await assertFrames(run.out, clips, await frameTimes(file))
    // Time-stretching smears a beep over a window, or at 2x can skip it, so
    // the centres of those heard are what line up, on average (dsp.test.ts
    // checks the stretch itself).
    const samples = await pcm(run.out)
    const offsets = []
    for (let second = 2; second < 1 + (120 / FPS) * speed - 0.5; second++) {
      const want = (second - 1 + 0.025) / speed
      const centre = centreNear(samples, want, 0.4 / speed)
      if (Number.isFinite(centre)) offsets.push(centre - want)
    }
    assert.ok(offsets.length >= 1, `${speed}x: no beeps heard`)
    const mean = offsets.reduce((sum, offset) => sum + offset, 0) / offsets.length
    assert.ok(Math.abs(mean) < 0.015, `${speed}x: beeps ${(mean * 1000).toFixed(1)} ms off`)
    // The stretcher's last window comes out too: sound to the end.
    const tail = samples.subarray(samples.length - RATE / 2)
    if (Math.floor(1 + 4 * speed - 1e-9) > 1 + 4 * speed - 0.5)
      assert.ok(tail.some((v) => Math.abs(v) > 0.1))
  }
})

check('mono 44.1 kHz and 5.1 sources keep their sound in sync', async () => {
  for (const [name, layout, sampleRate] of [
    ['mono', 'mono', 44_100],
    ['surround', '5.1', RATE],
  ]) {
    const file = await source(name, { layout, sampleRate })
    const clips = [{ from: 0, frames: 90, start: 0 }]
    // A volume change, so the sound is mixed rather than copied.
    const run = await render(name, [clip('c', { frames: 90, volume: -1 })], {
      src: [file, { seconds: 4 }],
    })
    assert.equal(run.code, 0, run.stderr)
    await assertBeeps(run.out, clips)
  }
})

check('an odd size renders one larger, with a warning', async () => {
  const file = await source('odd')
  const run = await render(
    'odd',
    [clip('c', { frames: 30, volume: -1 })],
    { src: [file, { seconds: 4 }] },
    ['--resolution', '321x241', '--encoder', 'libx264'],
  )
  assert.equal(run.code, 0, run.stderr)
  assert.ok(run.warnings.includes('RESOLUTION_ADJUSTED'))
  const [video] = (await probe(run.out)).streams.filter((stream) => stream.codec_type === 'video')
  assert.deepEqual([video.width, video.height], [322, 242])
})

check('M4A audio is AAC', async () => {
  const file = await source('m4a')
  const run = await render('m4a', [clip('c', { frames: 90 })], { src: [file, { seconds: 4 }] }, [
    '--audio-only',
    '--container',
    'm4a',
  ])
  assert.equal(run.code, 0, run.stderr)
  const streams = (await probe(run.out.replace(/\.mp4$/, '.m4a'))).streams
  assert.deepEqual(
    streams.map((stream) => stream.codec_name),
    ['aac'],
  )
})

try {
  for (const { name, run } of checks) {
    await run()
    console.log(`PASS  ${name}`)
  }
  console.log('\nMedia sources contract passed')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

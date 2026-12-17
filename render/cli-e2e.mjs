// SPDX-License-Identifier: MIT
//
// The render CLI's contract, as a host's service sees it: what it renders
// from (a bundle, a document with workspace media), what it writes (the file,
// whole, or nothing), what it says (JSON lines) and how it exits, including
// when Chrome crashes under it.
//
// Usage: node render/cli-e2e.mjs   (requires web/dist and ffmpeg)
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { resolveEncoder } from './lib/encoder.mjs'
import { writeBundle } from './test-bundle.mjs'

const execFileAsync = promisify(execFile)
const CLI = path.join(import.meta.dirname, 'render.mjs')
const WIDTH = 320
const HEIGHT = 240
const FPS = 30
const CUT = 30
/**
 * Long enough that a render can be timed out halfway, with seconds to spare
 * either side: Chrome's startup varies by about a second on a busy machine.
 */
const LONG = 2400

/** Chrome on SwiftShader, keeping the flags the environment already gives it (a container's --no-sandbox). */
const SOFTWARE_GPU = {
  EMBEDDABLECUT_CHROME_ARGS: `${process.env.EMBEDDABLECUT_CHROME_ARGS ?? ''} --use-webgpu-adapter=swiftshader`,
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-cli-e2e-'))
const workspace = path.join(root, 'workspace')

async function writeClip(file, color, frames = CUT) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  await execFileAsync('ffmpeg', [
    ...['-v', 'error', '-y', '-f', 'lavfi'],
    ...['-i', `color=c=${color}:size=${WIDTH}x${HEIGHT}:rate=${FPS}:duration=${frames / FPS}`],
    // A tone, so the browser's audio has to survive the mux with ffmpeg's video.
    ...['-f', 'lavfi', '-i', `sine=frequency=440:duration=${frames / FPS}`],
    // Converted and tagged as BT.709, so every path reads its colours the same way.
    ...['-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-pix_fmt', 'yuv420p'],
    ...['-color_range', 'tv', '-colorspace', 'bt709'],
    ...['-color_primaries', 'bt709', '-color_trc', 'bt709'],
    ...['-c:v', 'libx264', '-c:a', 'aac', '-shortest', file],
  ])
}

async function streams(file) {
  const { stdout } = await execFileAsync('ffprobe', [
    ...['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,color_range,color_space'],
    ...['-of', 'json', file],
  ])
  return JSON.parse(stdout).streams
}

/**
 * Red, then blue: which clip shows, not its exact colour, which Chrome's 2D
 * canvas without a GPU reads a few levels off (the marker checks exact colour).
 */
async function assertCuts(file) {
  assert.equal(await frames(file), CUT * 2)
  const red = await centre(file, 5)
  const blue = await centre(file, CUT + 5)
  assert.ok(red[0] > 200 && red[1] < 60 && red[2] < 60, `frame 5 is red: ${red}`)
  assert.ok(blue[2] > 200 && blue[0] < 60 && blue[1] < 60, `frame ${CUT + 5} is blue: ${blue}`)
}

function asset(id, source, frames = CUT) {
  return {
    id,
    fileName: `${id}.mp4`,
    mimeType: 'video/mp4',
    fileSize: 1,
    duration: frames / FPS,
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    codec: 'avc1.42c00d',
    bitrate: 1,
    source,
  }
}

function clip(id, from, frames = CUT) {
  return {
    id,
    type: 'video',
    trackId: 'v1',
    from,
    durationInFrames: frames,
    label: id,
    mediaId: id,
    src: '',
    sourceStart: 0,
    sourceEnd: frames,
    sourceDuration: frames,
    sourceFps: FPS,
    speed: 1,
  }
}

/** Red, then blue: a document whose assets come from `source`. */
function document(source, { projectSchema = 1 } = {}) {
  return documentOf(
    [clip('red', 0), clip('blue', CUT)],
    [asset('red', source), asset('blue', source)],
    {
      projectSchema,
    },
  )
}

/** A solid green box over the middle, drawn exactly on any path: it shows a conversion slip. */
const marker = {
  id: 'marker',
  type: 'shape',
  trackId: 'g1',
  from: 0,
  durationInFrames: CUT * 2,
  label: 'marker',
  shapeType: 'rectangle',
  fillColor: '#00ff00',
  transform: { x: 0, y: 0, width: 80, height: 60 },
}

function documentOf(items, assets, { projectSchema = 1 } = {}) {
  const frames = Math.max(...items.map((item) => item.from + item.durationInFrames))
  return {
    format: 'embeddablecut.project',
    schemaVersion: 1,
    project: {
      id: 'cuts',
      name: 'Cuts',
      description: '',
      createdAt: 0,
      updatedAt: 0,
      duration: frames / FPS,
      schemaVersion: projectSchema,
      metadata: { width: WIDTH, height: HEIGHT, fps: FPS, backgroundColor: '#000000' },
      timeline: {
        tracks: [
          {
            id: 'g1',
            name: 'G1',
            kind: 'video',
            height: 80,
            locked: false,
            visible: true,
            muted: false,
            solo: false,
            order: 0,
          },
          {
            id: 'v1',
            name: 'V1',
            kind: 'video',
            height: 80,
            locked: false,
            visible: true,
            muted: false,
            solo: false,
            order: 1,
          },
        ],
        items,
        transitions: [],
      },
    },
    assets,
    requires: [],
  }
}

/**
 * Runs the CLI with `--json`. `killAt` kills the CLI's Chrome renderers once
 * progress passes that percent, `kills` times, as a crash would: once per
 * attempt, the next only after the CLI reports the crash, since progress the
 * dying attempt already printed would otherwise spend a kill on it too.
 * `terminateAt` sends the CLI SIGTERM there, as a host cancelling it would.
 */
function runCli(args, { env = {}, killAt, kills = 0, terminateAt } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, '--json'], {
      env: { ...process.env, ...env },
    })
    const startedAt = performance.now()
    const events = []
    let stdout = ''
    let stderr = ''
    let killed = 0
    let armed = true
    let terminated = false
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const lines = stdout.split('\n')
      stdout = lines.pop()
      for (const line of lines) {
        const event = { ...JSON.parse(line), at: performance.now() - startedAt }
        events.push(event)
        if (event.code === 'CHROME_CRASHED') armed = true
        if (event.type === 'progress' && event.percent >= terminateAt && !terminated) {
          terminated = true
          child.kill('SIGTERM')
        }
        if (event.type === 'progress' && killAt !== undefined && event.percent >= killAt) {
          if (armed && killed < kills && killRenderers(child.pid)) {
            killed++
            armed = false
          }
        }
      }
    })
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('exit', (code) => resolve({ code, events, stderr, killed }))
  })
}

/** SIGKILLs every Chrome renderer process under `pid`; whether there was one. */
function killRenderers(pid) {
  const parentOf = new Map()
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8')
      parentOf.set(entry, stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    } catch {
      // The process exited while the table was read.
    }
  }
  const descendants = new Set([String(pid)])
  for (let grew = true; grew;) {
    grew = false
    for (const [child, parent] of parentOf) {
      if (descendants.has(parent) && !descendants.has(child)) {
        descendants.add(child)
        grew = true
      }
    }
  }
  let found = false
  for (const candidate of descendants) {
    try {
      if (!fs.readFileSync(`/proc/${candidate}/cmdline`, 'utf8').includes('--type=renderer'))
        continue
      process.kill(Number(candidate), 'SIGKILL')
      found = true
    } catch {
      // Gone already.
    }
  }
  return found
}

async function frames(file) {
  const { stdout } = await execFileAsync('ffprobe', [
    ...['-v', 'error', '-count_frames', '-select_streams', 'v:0'],
    ...['-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file],
  ])
  return Number(stdout.trim())
}

/** The centre pixel of frame `index`, as [r, g, b]. */
async function centre(file, index) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      ...[
        '-v',
        'error',
        '-i',
        file,
        '-vf',
        `select=eq(n\\,${index}),format=rgb24,crop=1:1:${WIDTH / 2}:${HEIGHT / 2}`,
      ],
      ...['-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    ],
    { encoding: 'buffer' },
  )
  return [...stdout.subarray(0, 3)]
}

/** A media host on another origin, as a bucket is: CORS, CORP and ranges. */
async function startMediaHost(files) {
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Range')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.setHeader('Accept-Ranges', 'bytes')
    if (req.method === 'OPTIONS') return res.writeHead(204).end()
    const file = files[req.url.slice(1)]
    if (!file) return res.writeHead(404).end()
    const size = fs.statSync(file).size
    const match = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
    const start = match ? Number(match[1]) : 0
    const end = match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
    res.writeHead(match ? 206 : 200, {
      'Content-Type': 'video/mp4',
      'Content-Length': end - start + 1,
      ...(match ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file, { start, end }).pipe(res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

const resultOf = (run) => run.events.find((event) => event.type === 'result')
const errorOf = (run) => run.events.find((event) => event.type === 'error')
const leftovers = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith('.partial'))

async function main() {
  const red = path.join(workspace, 'media', 'red', 'source.mp4')
  const blue = path.join(workspace, 'media', 'blue', 'source.mp4')
  await writeClip(red, 'red')
  await writeClip(blue, 'blue')
  const bundle = path.join(root, 'cuts.zip')
  writeBundle(bundle, document({ type: 'memory' }), { red, blue })
  const out = (name) => path.join(root, 'out', name)

  const fromBundle = await runCli(['--input', bundle, '--out', out('bundle.mp4')])
  assert.equal(fromBundle.code, 0, fromBundle.stderr)
  assert.equal(resultOf(fromBundle).out, out('bundle.mp4'))
  assert.equal(fs.statSync(out('bundle.mp4')).size, resultOf(fromBundle).fileSize)
  assert.ok(fromBundle.events.some((event) => event.type === 'progress'))
  await assertCuts(out('bundle.mp4'))
  console.log('PASS  a bundle renders from its embedded media, written whole')

  // One end of a range is enough: the other is the timeline's start or end.
  for (const [name, args, colour] of [
    ['from-in', ['--in', String(CUT / FPS)], 'blue'],
    ['to-out', ['--out-sec', String(CUT / FPS)], 'red'],
  ]) {
    const file = out(`${name}.mp4`)
    const run = await runCli(['--input', bundle, '--out', file, ...args])
    assert.equal(run.code, 0, run.stderr)
    assert.equal(await frames(file), CUT, `${name}: frames`)
    const [r, , b] = await centre(file, 5)
    assert.ok(colour === 'blue' ? b > 200 && r < 60 : r > 200 && b < 60, `${name}: ${[r, b]}`)
  }
  console.log('PASS  --in alone renders to the end, --out-sec alone from the start')

  // ffmpeg encodes the frames the page composes; the page's own file brings the audio.
  const markedBundle = path.join(root, 'marked.zip')
  writeBundle(
    markedBundle,
    documentOf(
      [clip('red', 0), clip('blue', CUT), marker],
      [asset('red', { type: 'memory' }), asset('blue', { type: 'memory' })],
    ),
    { red, blue },
  )
  for (const [name, env] of [
    ['GPU frames', {}],
    ['2D canvas frames', SOFTWARE_GPU],
  ]) {
    const file = out(`x264-${name.replace(/\W/g, '')}.mp4`)
    const run = await runCli(['--input', markedBundle, '--out', file, '--encoder', 'libx264'], {
      env,
    })
    assert.equal(run.code, 0, run.stderr)
    assert.equal(resultOf(run).videoEncoder, 'libx264')
    assert.equal(await frames(file), CUT * 2)
    const green = await centre(file, CUT + 5)
    assert.ok(
      green.every((v, i) => Math.abs(v - [0, 255, 0][i]) <= 8),
      `${name}: the marker is green: ${green}`,
    )
    const [video, audio] = await streams(file)
    assert.deepEqual(
      [video.codec_name, video.color_range, video.color_space, audio?.codec_name],
      ['h264', 'tv', 'bt709', 'aac'],
    )
  }
  console.log('PASS  --encoder libx264 encodes GPU and 2D canvas frames, audio muxed in')

  const browser = await runCli([
    '--input',
    bundle,
    '--out',
    out('webcodecs.mp4'),
    '--encoder',
    'webcodecs',
  ])
  assert.equal(browser.code, 0, browser.stderr)
  assert.equal(resultOf(browser).videoEncoder, 'webcodecs')
  await assertCuts(out('webcodecs.mp4'))
  // A cut alone could be smart-copied. Force composition so the selected
  // encoder has to produce the actual H.264 frames alongside the audio.
  const file = out('auto.mp4')
  const auto = await runCli(['--input', markedBundle, '--out', file, '--encoder', 'auto'])
  assert.equal(auto.code, 0, auto.stderr)
  const ffmpeg = await resolveEncoder('auto', 'avc')
  const expected = ffmpeg === 'libx264' || !ffmpeg ? 'webcodecs' : ffmpeg
  const implicit = fromBundle.events.find((event) => event.type === 'info' && event.videoEncoder)
  assert.equal(implicit.videoEncoder, expected)
  assert.equal(resultOf(auto).videoEncoder, expected)
  assert.equal(await frames(file), CUT * 2)
  assert.deepEqual((await streams(file)).map((stream) => stream.codec_name).sort(), ['aac', 'h264'])
  console.log('PASS  auto keeps hardware H.264 and prefers WebCodecs over software ffmpeg')

  const mismatch = await runCli([
    ...['--input', bundle, '--out', out('mismatch.mp4')],
    ...['--codec', 'h264', '--encoder', 'libx265'],
  ])
  assert.equal(mismatch.code, 2)
  assert.equal(errorOf(mismatch).code, 'ENCODER_MISMATCH')
  console.log("PASS  --encoder webcodecs uses the browser's; one for another codec exits 2")

  const documentFile = path.join(root, 'cuts.json')
  fs.writeFileSync(documentFile, JSON.stringify(document({ type: 'workspace' })))
  const fromDocument = await runCli([
    ...['--input', documentFile, '--workspace', workspace],
    ...['--out', out('document.mp4')],
  ])
  assert.equal(fromDocument.code, 0, fromDocument.stderr)
  assert.equal(await frames(out('document.mp4')), CUT * 2)
  console.log('PASS  a document renders with media from the workspace')

  // URL assets whose signed URLs expired in the queue: the job brings fresh ones.
  const host = await startMediaHost({ 'red.mp4': red, 'blue.mp4': blue })
  try {
    const expired = { type: 'url', url: 'http://127.0.0.1:9/expired.mp4', expiresAt: 1 }
    const urlDocument = path.join(root, 'urls.json')
    fs.writeFileSync(urlDocument, JSON.stringify(document(expired)))
    const stale = await runCli(['--input', urlDocument, '--out', out('stale.mp4')])
    assert.equal(stale.code, 2)
    assert.equal(errorOf(stale).code, 'MEDIA_UNREACHABLE')
    assert.ok(!fs.existsSync(out('stale.mp4')))
    const mediaUrls = path.join(root, 'media-urls.json')
    fs.writeFileSync(
      mediaUrls,
      JSON.stringify({ red: `${host.base}/red.mp4`, blue: { url: `${host.base}/blue.mp4` } }),
    )
    const fromUrls = await runCli([
      ...['--input', urlDocument, '--media-urls', mediaUrls],
      ...['--out', out('urls.mp4')],
    ])
    assert.equal(fromUrls.code, 0, fromUrls.stderr)
    const [r, , b] = await centre(out('urls.mp4'), CUT + 5)
    assert.ok(b > 200 && r < 60, `frame ${CUT + 5} is blue: ${[r, b]}`)
    fs.writeFileSync(mediaUrls, JSON.stringify({ green: `${host.base}/red.mp4` }))
    const unknown = await runCli([
      ...['--input', urlDocument, '--media-urls', mediaUrls],
      ...['--out', out('unknown.mp4')],
    ])
    assert.equal(unknown.code, 2)
    assert.equal(errorOf(unknown).code, 'MEDIA_URLS_INVALID')
  } finally {
    host.close()
  }
  console.log(
    'PASS  unreachable URL media exits 2; --media-urls renders from URLs signed for the job',
  )

  const partialBundle = path.join(root, 'partial.zip')
  writeBundle(partialBundle, document({ type: 'memory' }), { red })
  const missing = await runCli(['--input', partialBundle, '--out', out('missing.mp4')])
  assert.equal(missing.code, 2)
  assert.equal(errorOf(missing).code, 'MISSING_MEDIA')
  assert.ok(!fs.existsSync(out('missing.mp4')))
  console.log('PASS  media missing from a bundle exits 2, MISSING_MEDIA, with no file')

  const tooNew = path.join(root, 'too-new.json')
  fs.writeFileSync(tooNew, JSON.stringify({ ...document({ type: 'memory' }), schemaVersion: 99 }))
  const refused = await runCli(['--input', tooNew, '--out', out('too-new.mp4')])
  assert.equal(refused.code, 2)
  assert.equal(errorOf(refused).code, 'SCHEMA_TOO_NEW')
  console.log('PASS  a document newer than the renderer exits 2, SCHEMA_TOO_NEW')

  const software = await runCli(
    ['--input', bundle, '--out', out('software.mp4'), '--gpu', 'hardware'],
    {
      env: SOFTWARE_GPU,
    },
  )
  assert.equal(software.code, 3)
  assert.equal(errorOf(software).code, 'GPU_UNAVAILABLE')
  console.log('PASS  --gpu hardware on a software adapter exits 3, GPU_UNAVAILABLE')

  // A deadline that falls mid-render, once the file is being written: timed from a full run.
  const long = path.join(workspace, 'media', 'long', 'source.mp4')
  await writeClip(long, 'green', LONG)
  const longBundle = path.join(root, 'long.zip')
  writeBundle(
    longBundle,
    documentOf([clip('long', 0, LONG)], [asset('long', { type: 'memory' }, LONG)]),
    { long },
  )
  // Scaled, so frames are rendered rather than the clip's packets copied.
  const scaled = ['--resolution', '1280x720']
  const full = await runCli(['--input', longBundle, '--out', out('long.mp4'), ...scaled])
  assert.equal(full.code, 0, full.stderr)
  const rendering = full.events.find((event) => event.type === 'progress' && event.percent > 0).at
  const midway = (rendering + resultOf(full).at) / 2
  const timedOut = await runCli([
    ...['--input', longBundle, '--out', out('slow.mp4'), ...scaled],
    ...['--timeout', String(midway / 1000)],
  ])
  assert.equal(timedOut.code, 5)
  assert.equal(errorOf(timedOut).code, 'TIMED_OUT')
  assert.ok(timedOut.events.some((event) => event.type === 'progress' && event.percent > 0))
  assert.ok(!fs.existsSync(out('slow.mp4')))
  assert.deepEqual(leftovers(path.join(root, 'out')), [])
  console.log('PASS  a render past --timeout exits 5, TIMED_OUT, leaving no file')

  const cancelled = await runCli(
    ['--input', longBundle, '--out', out('cancelled.mp4'), ...scaled],
    {
      terminateAt: 10,
    },
  )
  assert.equal(cancelled.code, 143, cancelled.stderr)
  assert.equal(errorOf(cancelled).code, 'CANCELLED')
  assert.ok(!cancelled.events.some((event) => event.code === 'CHROME_CRASHED'))
  assert.ok(!fs.existsSync(out('cancelled.mp4')))
  assert.deepEqual(leftovers(path.join(root, 'out')), [])
  console.log('PASS  SIGTERM cancels a render: exit 143, CANCELLED, no retry and no file')

  if (process.platform === 'linux') {
    const once = await runCli(['--input', bundle, '--out', out('crash-once.mp4')], {
      killAt: 10,
      kills: 1,
    })
    assert.equal(once.killed, 1)
    assert.equal(once.code, 0, once.stderr)
    assert.ok(once.events.some((event) => event.code === 'CHROME_CRASHED'))
    assert.equal(await frames(out('crash-once.mp4')), CUT * 2)
    console.log('PASS  a Chrome crash is retried once in a fresh Chrome')

    const twice = await runCli(['--input', bundle, '--out', out('crash-twice.mp4')], {
      killAt: 10,
      kills: 2,
    })
    assert.equal(twice.killed, 2)
    assert.equal(twice.code, 4)
    assert.equal(errorOf(twice).code, 'CHROME_CRASHED')
    assert.ok(!fs.existsSync(out('crash-twice.mp4')))
    assert.deepEqual(leftovers(path.join(root, 'out')), [])
    console.log('PASS  a second crash exits 4, CHROME_CRASHED, with no file')
  }
}

try {
  await main()
  console.log('\nRender CLI contract passed')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

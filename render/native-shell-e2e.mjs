// SPDX-License-Identifier: MIT
//
// The native page's contract (`ui/src/native/`), driven as the Flutter SDK
// drives it but from a stand-in shell: a loopback server that serves the
// page, a device file with Range and a sink for bytes, and the string channel
// `EmbeddableCutHost`. Checks the mirror, the engine's actions, filmstrips,
// waveforms and an export whose bytes arrive through the sink.
//
// Usage: node render/native-shell-e2e.mjs   (requires `just flutter page` or
// `cd ui && npx vp build --mode native`, and ffmpeg)
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { chromeLaunchArgs, chromeLaunchTarget } from './lib/cli.mjs'

const execFileAsync = promisify(execFile)
const PAGE_DIR = fileURLToPath(new URL('../ui/dist/native/', import.meta.url))
const TOKEN = 'test-token'
const FPS = 30
const SECONDS = 4

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

async function generateClip(filePath) {
  await execFileAsync(
    'ffmpeg',
    [
      ...['-v', 'error', '-y', '-f', 'lavfi'],
      ...['-i', `testsrc2=size=640x360:rate=${FPS}:duration=${SECONDS}`],
      ...['-f', 'lavfi', '-i', `sine=frequency=440:duration=${SECONDS}`],
      ...['-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-g', String(FPS)],
      ...['-c:a', 'aac', '-movflags', '+faststart', filePath],
    ],
    { timeout: 120_000 },
  )
}

/** What `LoopbackServer` does in Dart, for one device file. */
function startShellServer(clipPath) {
  const sinks = new Map()
  const fileRequests = { total: 0, ranged: 0 }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const [head, name] = url.pathname.split('/').filter(Boolean)
    if (head === 'files' || head === 'sink') {
      if (url.searchParams.get('token') !== TOKEN) return res.writeHead(403).end()
      if (head === 'files') {
        if (name !== 'clip') return res.writeHead(404).end()
        fileRequests.total++
        const size = fs.statSync(clipPath).size
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
        res.setHeader('Accept-Ranges', 'bytes')
        res.setHeader('Content-Type', 'video/mp4')
        if (range) {
          fileRequests.ranged++
          const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
          const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Content-Length': end - start + 1,
          })
          return fs.createReadStream(clipPath, { start, end }).pipe(res)
        }
        res.writeHead(200, { 'Content-Length': size })
        return fs.createReadStream(clipPath).pipe(res)
      }
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const sink = sinks.get(name) ?? { parts: [], done: false }
      if (Number(url.searchParams.get('offset')) !== sink.parts.reduce((n, p) => n + p.length, 0)) {
        return res.writeHead(409).end()
      }
      sink.parts.push(Buffer.concat(chunks))
      if (url.searchParams.get('final') === '1') sink.done = true
      sinks.set(name, sink)
      return res.writeHead(204).end()
    }
    const file = path.join(PAGE_DIR, url.pathname === '/' ? 'native.html' : url.pathname)
    if (!file.startsWith(PAGE_DIR) || !fs.existsSync(file)) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' })
    fs.createReadStream(file).pipe(res)
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        server,
        origin: `http://127.0.0.1:${server.address().port}`,
        fileRequests,
        take(ref) {
          const sink = sinks.get(ref)
          assert.ok(sink?.done, `the sink has all of ${ref}`)
          return Buffer.concat(sink.parts)
        },
      }),
    ),
  )
}

/** The Dart `BridgeClient`'s job: ids, responses, events. */
function connect(page) {
  let nextId = 1
  const pending = new Map()
  const listeners = new Map()
  const events = []
  page.exposeBinding('__shellReceive', (_source, json) => {
    const message = JSON.parse(json)
    if (message.protocol !== 'embeddablecut.bridge') return
    if ('ok' in message) {
      const waiting = pending.get(message.id)
      pending.delete(message.id)
      if (message.ok) waiting?.resolve(message.result)
      else waiting?.reject(Object.assign(new Error(message.error.message), message.error))
      return
    }
    events.push(message)
    for (const listener of listeners.get(message.event) ?? []) listener(message.payload)
  })
  return {
    events,
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    next(event, predicate = () => true, timeout = 60_000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${event} event`)), timeout)
        this.on(event, (payload) => {
          if (!predicate(payload)) return
          clearTimeout(timer)
          resolve(payload)
        })
      })
    },
    /** Sends a request; its `id` is what `request.cancel` names. */
    start(method, params) {
      const id = nextId++
      const message = { protocol: 'embeddablecut.bridge', version: 1, id, method, params }
      const result = new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        // The answer can arrive, and the suite close the browser, before this settles.
        page
          .evaluate((json) => window.embeddableCutBridge.receive(json), JSON.stringify(message))
          .catch(reject)
      })
      return { id, result }
    },
    call(method, params) {
      return this.start(method, params).result
    },
  }
}

async function main() {
  if (!fs.existsSync(path.join(PAGE_DIR, 'native.html'))) {
    throw new Error('ui/dist/native is missing; run `just flutter page` first')
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-native-'))
  const clipPath = path.join(tempDir, 'clip.mp4')
  await generateClip(clipPath)
  const shell = await startShellServer(clipPath)
  const browser = await chromium.launch({
    ...chromeLaunchTarget(),
    headless: true,
    args: chromeLaunchArgs(),
  })

  try {
    const page = await (await browser.newContext()).newPage()
    page.on('pageerror', (error) => console.error('  [pageerror]', error.message))
    await page.addInitScript(() => {
      window.EmbeddableCutHost = { postMessage: (json) => window.__shellReceive(json) }
    })
    const bridge = connect(page)
    const ready = bridge.next('ready')
    await page.goto(`${shell.origin}/native.html?token=${TOKEN}`, { waitUntil: 'load' })
    await ready
    console.log('✓ ready')

    // The mirror: everything whole first, then only what changed.
    const mirror = { items: {}, timeline: {} }
    let lastRev = 0
    bridge.on('state', (patch) => {
      assert.equal(patch.rev, lastRev + 1, 'patches arrive in order, none missing')
      lastRev = patch.rev
      const items = patch.slices.items
      for (const [id, item] of Object.entries(items?.upsert ?? {})) mirror.items[id] = item
      for (const id of items?.remove ?? []) delete mirror.items[id]
      Object.assign(mirror.timeline, patch.slices.timeline?.set ?? {})
    })
    const firstPatch = bridge.next('state')
    await bridge.call('state.watch', {
      slices: ['items', 'timeline', 'selection', 'playback', 'project', 'media'],
    })
    const whole = await firstPatch
    assert.ok(whole.slices.timeline.set.tracks, 'the first patch holds the timeline whole')
    assert.ok('currentFrame' in whole.slices.playback.set, 'and the playhead')
    console.log('✓ state.watch sends every slice whole')

    await bridge.call('project.create', { name: 'Native', width: 640, height: 360, fps: FPS })
    const [added] = await bridge.call('media.addDeviceFiles', {
      files: [{ id: 'clip', fileName: 'clip.mp4', mimeType: 'video/mp4' }],
    })
    assert.ok(added.asset, `the device file became media: ${added.error ?? ''}`)
    assert.equal(added.asset.source.key, 'device:clip')
    assert.ok(shell.fileRequests.ranged > 0, 'the engine read the device file in ranges')
    console.log('✓ media.addDeviceFiles reads through the shell with Range')

    const [clip] = await bridge.call('timeline.apply', {
      operations: [{ op: 'addClip', mediaId: added.asset.id }],
    })
    await page.waitForTimeout(50)
    const clipIds = Object.keys(mirror.items)
    assert.ok(clipIds.length >= 1, 'the mirror has the clip')
    assert.ok(clip.detail, 'addClip says what it made')
    console.log(`✓ an edit reaches the mirror (${clipIds.length} items)`)

    const names = await bridge.call('actions.list')
    assert.ok(names.includes('timeline.splitItem'), 'splitItem is callable')
    assert.ok(names.includes('selection.selectItems'))
    assert.ok(!names.includes('timeline.execute'), 'the command system stays internal')
    const before = Object.keys(mirror.items).length
    const videoId = clipIds.find((id) => mirror.items[id].type === 'video')
    const split = await bridge.call('actions.invoke', {
      name: 'timeline.splitItem',
      args: [videoId, FPS * 2],
    })
    assert.ok(split.leftItem && split.rightItem, 'splitItem answers with both halves')
    await page.waitForTimeout(50)
    assert.ok(Object.keys(mirror.items).length > before, 'the split reaches the mirror')
    assert.equal(mirror.timeline.canUndo, true)
    await bridge.call('timeline.undo')
    await page.waitForTimeout(50)
    assert.equal(Object.keys(mirror.items).length, before, 'undo reaches the mirror')
    console.log('✓ actions.invoke edits as the web UI does, and undoes')

    await bridge.call('actions.invoke', { name: 'selection.selectItems', args: [[videoId]] })
    await assert.rejects(
      bridge.call('actions.invoke', { name: 'timeline.execute', args: [] }),
      /No action/,
    )
    console.log('✓ actions outside the allowlist are refused')

    const filmstrip = await bridge.call('media.followFilmstrip', { mediaId: added.asset.id })
    const strip = await bridge.next('filmstrip', (update) => update.id === filmstrip && update.ref)
    const jpeg = shell.take(strip.ref)
    const first = strip.frames[0]
    assert.equal(
      jpeg.subarray(first.offset, first.offset + 2).toString('hex'),
      'ffd8',
      'frames are JPEGs',
    )
    await bridge.call('media.unfollowFilmstrip', { id: filmstrip })
    console.log(
      `✓ filmstrip frames arrive through the sink (${strip.frames.length} in the first batch)`,
    )

    const waveform = await bridge.call('media.waveform', {
      mediaId: added.asset.id,
      pixelsPerSecond: 100,
    })
    const peaks = shell.take(waveform.ref)
    assert.equal(peaks.length, waveform.size)
    assert.ok(waveform.maxPeak > 0.1, 'the sine shows in the peaks')
    console.log(`✓ waveform peaks arrive through the sink (${waveform.sampleRate}/s)`)

    let progressEvents = 0
    bridge.on('exportProgress', () => progressEvents++)
    const exported = await bridge.call('render.exportWithProgress', {})
    const video = shell.take(exported.ref)
    assert.equal(video.length, exported.size)
    fs.writeFileSync(path.join(tempDir, 'export.mp4'), video)
    const { stdout } = await execFileAsync('ffprobe', [
      ...['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0'],
      path.join(tempDir, 'export.mp4'),
    ])
    assert.ok(
      Math.abs(Number(stdout) - SECONDS) < 0.2,
      `the export is the clip's length (${stdout.trim()} s)`,
    )
    assert.ok(progressEvents > 0, 'export progress is reported')
    console.log(
      `✓ the export arrives through the sink in pieces (${progressEvents} progress events)`,
    )

    const frame = await bridge.call('render.frame', { frame: 15, format: 'image/png' })
    assert.equal(shell.take(frame.ref).subarray(1, 4).toString(), 'PNG')
    console.log('✓ render.frame arrives through the sink')

    // A title over the clip, a minute long: rendered frame by frame, not
    // remuxed, and long enough to still be rendering when the cancel lands.
    await bridge.call('timeline.apply', {
      operations: [
        { op: 'addTrack', kind: 'video' },
        { op: 'addText', text: 'Cancelled', durationInFrames: FPS * 60 },
      ],
    })
    const cancelled = bridge.start('render.exportWithProgress', {})
    const reached = await bridge.next(
      'exportProgress',
      (progress) => progress.phase === 'rendering' && progress.currentFrame >= 10,
    )
    assert.equal(await bridge.call('request.cancel', { id: cancelled.id }), null)
    const cancelError = await cancelled.result.then(
      () => null,
      (error) => error,
    )
    assert.equal(
      cancelError?.code,
      'ABORTED',
      `the cancelled export fails: ${cancelError?.message}`,
    )
    console.log(`✓ request.cancel stops an export mid-render (at frame ${reached.currentFrame})`)

    const after = await bridge.call('render.exportWithProgress', { inFrame: 0, outFrame: FPS })
    fs.writeFileSync(path.join(tempDir, 'after-cancel.mp4'), shell.take(after.ref))
    const { stdout: afterDuration } = await execFileAsync('ffprobe', [
      ...['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0'],
      path.join(tempDir, 'after-cancel.mp4'),
    ])
    assert.ok(
      Math.abs(Number(afterDuration) - 1) < 0.2,
      `the next export renders (${afterDuration.trim()} s)`,
    )
    const frameAfter = await bridge.call('render.frame', { frame: 15, format: 'image/png' })
    assert.equal(shell.take(frameAfter.ref).subarray(1, 4).toString(), 'PNG')
    await bridge.call('playback.play')
    assert.equal((await bridge.call('playback.state')).playing, true)
    await bridge.call('playback.pause')
    await bridge.call('playback.seek', { frame: 30 })
    assert.deepEqual(await bridge.call('playback.state'), { frame: 30, playing: false })
    console.log('✓ after a cancelled export the editor exports, grabs frames and plays')
  } finally {
    await browser.close()
    shell.server.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

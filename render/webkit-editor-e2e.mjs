// SPDX-License-Identifier: MIT

// The editor app in WebKit, end to end, as a user drives it: the workspace
// opens in private storage, a clip imported through the file input is copied
// in and dragged to the timeline, plays, steps from a scrubbed frame, and
// exports to H.264/AAC from the export dialog. Checks the download with ffprobe
// and that the page logged no errors. A smoke test of the app's WebKit paths,
// not of its features.
//
// Don't make a preview <video> fail here: replacing the source of one that's
// still loading can deadlock WebKit's GStreamer pipeline, which freezes the page
// (6 of 12 runs on one core).
//
// Usage: node render/webkit-editor-e2e.mjs   (requires web/dist, ffmpeg and
// WebKit; EMBEDDABLECUT_WEBKIT_PATH names its launcher)

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  decodeRequestPath,
  resolveContained,
  sendHttpError,
  serveFile,
} from './lib/http-security.mjs'
import { HARNESS_DIST } from './lib/paths.mjs'
import { launchWebKit } from './lib/webkit.mjs'

const execFileAsync = promisify(execFile)
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

/** The built app, cross-origin isolated as it's deployed, with its routes falling back to `index.html`. */
async function serveApp(dist) {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    try {
      const rel = decodeRequestPath(req).replace(/^[/\\]+/, '')
      let filePath = rel ? resolveContained(dist, rel) : path.join(dist, 'index.html')
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(dist, 'index.html')
      }
      const contentType = TYPES[path.extname(filePath)] ?? 'application/octet-stream'
      await serveFile(req, res, filePath, { contentType })
    } catch (error) {
      sendHttpError(res, error)
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

/** What the canvas covering the player shows, scaled down; empty while none does. */
const MONITOR_PIXELS = `(() => {
  const canvas = [...document.querySelectorAll('canvas')].find((candidate) => {
    const box = candidate.getBoundingClientRect()
    return getComputedStyle(candidate).visibility === 'visible' && box.width > 300 && box.height > 200
  })
  if (!canvas) return ''
  const sample = document.createElement('canvas')
  sample.width = 64
  sample.height = 36
  const ctx = sample.getContext('2d')
  ctx.drawImage(canvas, 0, 0, 64, 36)
  return ctx.getImageData(0, 0, 64, 36).data.join()
})()`

async function step(name, run) {
  const started = Date.now()
  await run()
  console.log(`  ✓ ${name} (${Date.now() - started} ms)`)
}

async function main() {
  const dist = path.resolve(HARNESS_DIST)
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    throw new Error('App not built: run `just web build` first')
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-webkit-editor-'))
  const clip = path.join(dir, 'clip.mp4')
  await execFileAsync('ffmpeg', [
    ...['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=48000'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip],
  ])
  const app = await serveApp(dist)
  // Private storage needs a profile on disk: WebKit refuses it to an ephemeral one.
  const webkit = await launchWebKit({ persistent: true, viewport: { width: 1600, height: 900 } })
  const { page } = webkit
  const errors = []
  webkit.onConsole(({ level, text, url }) => {
    if (level === 'error') errors.push(url ? `${text} (${url})` : text)
  })

  try {
    console.log(`WebKit ${webkit.browserVersion}`)
    await step('the workspace opens in private storage', async () => {
      await page.goto(`${app.base}/projects`)
      await page.getByText('Projects are stored in this browser').waitFor({ timeout: 30_000 })
      await page.getByRole('button', { name: 'Keep storage' }).click()
    })
    await step('a project is created', async () => {
      await page.getByRole('button', { name: 'New Project' }).first().click()
      await page.getByLabel(/Project Name/).fill('WebKit')
      await page.getByRole('button', { name: 'Create Project' }).click()
      await page.waitForURL(/\/editor\//, { timeout: 30_000 })
      await page.getByRole('button', { name: 'Import', exact: true }).waitFor({ timeout: 30_000 })
    })
    await step('a clip is imported through the file input', async () => {
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Import', exact: true }).click()
      await (await chooser).setFiles(clip)
      // Its duration shows once it's probed, and only then can it be placed.
      await page.getByText('0:03', { exact: true }).first().waitFor({ timeout: 30_000 })
    })
    await step('the clip is dragged to the timeline', async () => {
      await page
        .getByText('clip.mp4')
        .first()
        .dragTo(page.locator('#timeline-track-sections'), { targetPosition: { x: 4, y: 25 } })
      await page.getByText('2 clips').waitFor({ timeout: 15_000 })
      // WebKit leaves the pointer pressed after a drag until the next release.
      await page.mouse.click(5, 895)
    })
    await step('the timeline plays', async () => {
      const timecode = page.locator('text=/^\\d\\d:\\d\\d:\\d\\d$/').first()
      const before = await timecode.innerText()
      await page.keyboard.press('Space')
      await page.waitForTimeout(1500)
      await page.keyboard.press('Space')
      assert.notEqual(await timecode.innerText(), before, 'the playhead moved')
    })
    await step('stepping from a scrubbed frame redraws the monitor', async () => {
      // A drag along the ruler, which shows its frames on a canvas over the player.
      const ruler = await page.locator('.timeline-ruler').first().boundingBox()
      await page.mouse.move(ruler.x + 40, ruler.y + ruler.height / 2)
      await page.mouse.down()
      await page.mouse.move(ruler.x + 80, ruler.y + ruler.height / 2, { steps: 4 })
      await page.waitForFunction(MONITOR_PIXELS, null, { timeout: 60_000 })
      await page.mouse.up()
      await page.waitForTimeout(1000)
      const scrubbed = await page.evaluate(MONITOR_PIXELS)
      for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
      await page.waitForFunction(`(${MONITOR_PIXELS}) !== ${JSON.stringify(scrubbed)}`, null, {
        timeout: 60_000,
      })
    })
    // Where the drop lands decides the timeline's length; the export must have all of it.
    const totalFrames = Number(
      (
        await page
          .getByText(/^\d+ fr$/)
          .first()
          .innerText()
      ).replace(' fr', ''),
    )
    let output
    await step('the export dialog renders H.264/AAC', async () => {
      await page.getByRole('button', { name: 'Export', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Export Video' }).click()
      const dialog = page.getByRole('dialog')
      const format = dialog.getByRole('combobox').first()
      await format.waitFor()
      if ((await format.innerText()).trim() !== 'MP4') {
        await format.click()
        await page.getByRole('option', { name: 'MP4', exact: true }).click()
      }
      await dialog.getByRole('combobox').filter({ hasText: 'H.264' }).waitFor()
      await dialog.getByRole('button', { name: 'Export Video' }).click()
      const save = dialog.getByRole('button', { name: 'Download' })
      await save.waitFor({ timeout: 120_000 }).catch(async (error) => {
        const shown = await dialog
          .innerText({ timeout: 10_000 })
          .catch(() => 'the page no longer responds, or its dialog is gone')
        throw new Error(`The export didn't finish: ${shown}`, { cause: error })
      })
      const download = page.waitForEvent('download')
      await save.click()
      output = path.join(dir, 'export.mp4')
      await (await download).saveAs(output)
    })
    const { stdout } = await execFileAsync('ffprobe', [
      ...['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,nb_read_frames'],
      ...['-of', 'json', output],
    ])
    const streams = JSON.parse(stdout).streams
    assert.deepEqual(
      streams.map((stream) => stream.codec_name),
      ['h264', 'aac'],
      'exported streams',
    )
    assert.equal(Number(streams[0].nb_read_frames), totalFrames, 'exported frames')
    // An export worker hands audio back to the main thread, where OfflineAudioContext lives.
    const unexpected = errors.filter((text) => !/WORKER_REQUIRES_MAIN_THREAD/.test(text))
    assert.deepEqual(unexpected, [], 'console errors')
    console.log('WebKit editor e2e passed')
  } finally {
    await webkit.close()
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('\nWEBKIT EDITOR E2E FAILED:', error)
  process.exit(1)
})

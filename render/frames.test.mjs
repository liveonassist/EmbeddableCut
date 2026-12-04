// SPDX-License-Identifier: MIT
//
// The harness server's frame stream, which the page sends a render's frames
// to for ffmpeg: in index order whatever order they arrive in, taken before
// they're encoded, and failing the render when the encoder fails.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHarnessServer } from './server.mjs'

async function harness() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-frames-'))
  return createHarnessServer({ distDir: dist })
}

const send = (frames, n, bytes = 16) =>
  fetch(`${frames.url}?n=${n}&format=I420&width=4&height=4`, {
    method: 'PUT',
    body: new Uint8Array(bytes).fill(n),
  })

test(
  'frames reach the encoder in order, whatever order they arrive in',
  { timeout: 5000 },
  async (t) => {
    const server = await harness()
    t.after(() => server.close())
    const seen = []
    let release
    const blocked = new Promise((resolve) => (release = resolve))
    const frames = server.createFrames(async (frame) => {
      seen.push(frame.bytes[0])
      if (seen.length === 1) await blocked
    })
    // Taken while the encoder is still busy with frame 0: the page's next upload needn't wait.
    const early = await Promise.all([send(frames, 2), send(frames, 1)])
    assert.deepEqual(
      early.map((response) => response.status),
      [204, 204],
    )
    assert.equal((await send(frames, 0)).status, 204)
    release()
    await frames.flush()
    assert.deepEqual(seen, [0, 1, 2])
    assert.equal((await send(frames, 1)).status, 409)
  },
)

test("the encoder's failure fails the frames after it, and the flush", async (t) => {
  const server = await harness()
  t.after(() => server.close())
  const frames = server.createFrames(async () => {
    throw new Error('ffmpeg exited')
  })
  assert.equal((await send(frames, 0)).status, 204)
  await assert.rejects(frames.flush(), /ffmpeg exited/)
  assert.equal((await send(frames, 1)).status, 500)
})

test('a frame that never arrives fails the flush', async (t) => {
  const server = await harness()
  t.after(() => server.close())
  const frames = server.createFrames(async () => {})
  assert.equal((await send(frames, 1)).status, 204)
  await assert.rejects(frames.flush(), /Frame 0 never arrived/)
})

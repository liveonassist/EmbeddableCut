// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readBundle } from './lib/bundle.mjs'
import { writeBundle } from './test-bundle.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-bundle-'))
  const clip = path.join(root, 'clip.bin')
  fs.writeFileSync(clip, 'the clip')
  return { root, clip }
}

function bytesAt({ path: file, offset, size }) {
  const fd = fs.openSync(file, 'r')
  try {
    const bytes = Buffer.alloc(size)
    fs.readSync(fd, bytes, 0, size, offset)
    return bytes.toString()
  } finally {
    fs.closeSync(fd)
  }
}

test('finds assets past 4 GiB in a ZIP64 bundle', async (t) => {
  const { root, clip } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'large.zip')
  // A hole: the file is sparse.
  writeBundle(file, { name: 'large' }, { long: 2 ** 32 + 7, clip })

  const { document, media } = await readBundle(file)
  assert.deepEqual(document, { name: 'large' })
  assert.equal(media.get('long').size, 2 ** 32 + 7)
  assert.ok(media.get('clip').offset > 2 ** 32)
  assert.equal(bytesAt(media.get('clip')), 'the clip')
})

test('reads a bundle written before ZIP64', async (t) => {
  const { root, clip } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'classic.zip')
  writeBundle(file, { name: 'classic' }, { 'a/b': clip }, { zip64: false })

  const { document, media } = await readBundle(file)
  assert.deepEqual(document, { name: 'classic' })
  assert.equal(bytesAt(media.get('a/b')), 'the clip')
})

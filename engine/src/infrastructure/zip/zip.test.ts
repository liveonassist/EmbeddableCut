// SPDX-License-Identifier: MIT
// @vitest-environment node

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough, type ZipInputFile } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { ZipError, readZip, readZipEntry } from './zip'

const GIB = 2 ** 30

let root: string
let fd: number

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'embeddablecut-zip-'))
  fd = fs.openSync(path.join(root, 'classic.zip'), 'w+')
})

afterEach(() => {
  fs.closeSync(fd)
  fs.rmSync(root, { recursive: true, force: true })
})

/** Part of the file as a `Blob`: Node's own (`openAsBlob`) count bytes in 32 bits. */
function fileBlob(start: number, size: number): Blob {
  const read = () => {
    const bytes = new Uint8Array(size)
    fs.readSync(fd, bytes, 0, size, start)
    return new Blob([bytes])
  }
  return {
    size,
    slice: (from = 0, to = size) => fileBlob(start + from, Math.max(0, Math.min(to, size) - from)),
    arrayBuffer: () => read().arrayBuffer(),
    text: () => read().text(),
    stream: () => read().stream(),
  } as Blob
}

/**
 * Writes a ZIP with fflate, as the editor exported projects before it wrote
 * ZIP64. A file given as a byte count is a hole in a sparse file, so one past
 * 4 GiB costs nothing on disk.
 */
function writeClassicZip(files: Record<string, Uint8Array | number>, json: string): Blob {
  let at = 0
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    if (ArrayBuffer.isView(chunk)) fs.writeSync(fd, chunk, 0, chunk.length, at)
    at += chunk.length
  })
  for (const [name, contents] of Object.entries(files)) {
    if (typeof contents === 'number') {
      const hole: ZipInputFile = { filename: name, size: contents, crc: 0, compression: 0 }
      zip.add(hole)
      hole.ondata!(null, { length: contents } as Uint8Array, true)
    } else {
      const file = new ZipPassThrough(name)
      zip.add(file)
      file.push(contents, true)
    }
  }
  const project = new ZipDeflate('project.json')
  zip.add(project)
  project.push(new TextEncoder().encode(json), true)
  zip.end()
  return fileBlob(0, at)
}

async function textOf(entries: Awaited<ReturnType<typeof readZip>>, name: string) {
  return (await readZipEntry(entries.get(name)!)).text()
}

describe('readZip', () => {
  it('finds the files of a classic ZIP whose offsets wrapped past 4 GiB', async () => {
    const json = JSON.stringify({ name: 'large' })
    const zip = writeClassicZip(
      {
        'media/a': 3 * GIB,
        'media/b': new TextEncoder().encode('before the wrap'),
        'media/c': 3 * GIB,
        'media/d': new TextEncoder().encode('after it'),
        'media/e': 3.5 * GIB,
        'media/f': new TextEncoder().encode('after the second'),
      },
      json,
    )
    expect(zip.size).toBeGreaterThan(9 * GIB)

    const entries = await readZip(zip)

    expect(entries.get('media/c')!.data.size).toBe(3 * GIB)
    expect(await textOf(entries, 'media/b')).toBe('before the wrap')
    expect(await textOf(entries, 'media/d')).toBe('after it')
    expect(await textOf(entries, 'media/f')).toBe('after the second')
    expect(await textOf(entries, 'project.json')).toBe(json)
  })

  it('refuses a wrapped ZIP with a file over 4 GiB, whose real size is lost', async () => {
    const zip = writeClassicZip({ 'media/a': 5 * GIB }, '{}')

    await expect(readZip(zip)).rejects.toThrow(ZipError)
  })
})

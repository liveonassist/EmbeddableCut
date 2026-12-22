// SPDX-License-Identifier: MIT
// @vitest-environment node

import { Zip, ZipDeflate, ZipPassThrough, type ZipInputFile } from 'fflate'
import { describe, expect, it } from 'vite-plus/test'
import { ZipError, readZip, readZipEntry } from './zip'

const GIB = 2 ** 30

interface Piece {
  at: number
  bytes: Uint8Array
}

/** Part of a file of `pieces`, zeros between them, as a `Blob`: only what's read is in memory. */
function sparseBlob(pieces: Piece[], start: number, size: number): Blob {
  const read = () => {
    const bytes = new Uint8Array(size)
    for (const piece of pieces) {
      const from = Math.max(piece.at, start)
      const to = Math.min(piece.at + piece.bytes.length, start + size)
      if (from < to) bytes.set(piece.bytes.subarray(from - piece.at, to - piece.at), from - start)
    }
    return new Blob([bytes])
  }
  return {
    size,
    slice: (from = 0, to = size) =>
      sparseBlob(pieces, start + from, Math.max(0, Math.min(to, size) - from)),
    arrayBuffer: () => read().arrayBuffer(),
    text: () => read().text(),
    stream: () => read().stream(),
  } as Blob
}

/**
 * Writes a ZIP with fflate, as the editor exported projects before it wrote
 * ZIP64. A file given as a byte count is that many zeros, which take no space.
 */
function writeClassicZip(files: Record<string, Uint8Array | number>, json: string): Blob {
  const pieces: Piece[] = []
  let at = 0
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    if (ArrayBuffer.isView(chunk)) pieces.push({ at, bytes: chunk.slice() })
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
  return sparseBlob(pieces, 0, at)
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

// SPDX-License-Identifier: MIT

// Reads a project bundle, the store-only ZIP `editor.toBundle()` writes
// (sdk/src/bundle.ts), in place: the document is parsed, and each embedded
// asset is located by its byte range so the harness server can serve it
// straight out of the file, without extracting it.
import fs from 'node:fs'

const DOCUMENT_PATH = 'document.json'
const MEDIA_FOLDER = 'media/'
const LOCAL_SIGNATURE = 0x04034b50
const CENTRAL_SIGNATURE = 0x02014b50
const END_SIGNATURE = 0x06054b50
const LOCAL_LENGTH = 30
const CENTRAL_LENGTH = 46
const END_LENGTH = 22

export class BundleError extends Error {
  constructor(message = "The file isn't a project bundle, or is damaged") {
    super(message)
    this.name = 'BundleError'
    this.code = 'BUNDLE_INVALID'
  }
}

async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, position)
  return buffer.subarray(0, bytesRead)
}

/** Each entry's name and byte range. Reads only what the SDK's `writeZip` writes. */
async function readEntries(handle, size) {
  // Nothing follows the SDK's end record, but a tool that added a comment is tolerated.
  const tailStart = Math.max(0, size - END_LENGTH - 0xffff)
  const tail = await readAt(handle, tailStart, size - tailStart)
  let end = tail.length - END_LENGTH
  while (end >= 0 && tail.readUInt32LE(end) !== END_SIGNATURE) end--
  if (end < 0) throw new BundleError()

  const count = tail.readUInt16LE(end + 10)
  const centralLength = tail.readUInt32LE(end + 12)
  const centralStart = tail.readUInt32LE(end + 16)
  if (centralStart + centralLength > size) throw new BundleError()
  const central = await readAt(handle, centralStart, centralLength)
  const entries = new Map()
  let at = 0
  for (let i = 0; i < count; i++) {
    if (at + CENTRAL_LENGTH > central.length) throw new BundleError()
    if (central.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new BundleError()
    if (central.readUInt16LE(at + 10) !== 0) throw new BundleError('Bundle entries must be stored')
    const length = central.readUInt32LE(at + 20)
    const nameLength = central.readUInt16LE(at + 28)
    const skipped = central.readUInt16LE(at + 30) + central.readUInt16LE(at + 32)
    const localStart = central.readUInt32LE(at + 42)
    const nameStart = at + CENTRAL_LENGTH
    if (nameStart + nameLength > central.length) throw new BundleError()
    const name = central.toString('utf8', nameStart, nameStart + nameLength)
    const local = await readAt(handle, localStart, LOCAL_LENGTH)
    if (local.length < LOCAL_LENGTH || local.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new BundleError()
    }
    const offset = localStart + LOCAL_LENGTH + local.readUInt16LE(26) + local.readUInt16LE(28)
    if (offset + length > size) throw new BundleError()
    entries.set(name, { offset, size: length })
    at = nameStart + nameLength + skipped
  }
  return entries
}

/**
 * The bundle's document, and where each embedded asset's bytes are: a map
 * from asset id to `{ path, offset, size }` within the bundle file.
 *
 * @throws {BundleError} `BUNDLE_INVALID` when the file isn't a bundle the SDK wrote.
 */
export async function readBundle(path) {
  const handle = await fs.promises.open(path, 'r')
  try {
    const { size } = await handle.stat()
    const entries = await readEntries(handle, size)
    const documentEntry = entries.get(DOCUMENT_PATH)
    if (!documentEntry) throw new BundleError()
    let document
    try {
      const bytes = await readAt(handle, documentEntry.offset, documentEntry.size)
      document = JSON.parse(bytes.toString('utf8'))
    } catch {
      throw new BundleError()
    }
    const media = new Map()
    for (const [name, entry] of entries) {
      if (!name.startsWith(MEDIA_FOLDER)) continue
      media.set(decodeURIComponent(name.slice(MEDIA_FOLDER.length)), { path, ...entry })
    }
    return { document, media }
  } finally {
    await handle.close()
  }
}

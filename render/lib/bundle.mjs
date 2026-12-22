// SPDX-License-Identifier: MIT

// Reads a project bundle, the store-only ZIP64 `editor.toBundle()` writes
// (sdk/src/bundle.ts), in place: the document is parsed, and each embedded
// asset is located by its byte range so the harness server can serve it
// straight out of the file, without extracting it.
import fs from 'node:fs'

const DOCUMENT_PATH = 'document.json'
const MEDIA_FOLDER = 'media/'
const LOCAL_SIGNATURE = 0x04034b50
const CENTRAL_SIGNATURE = 0x02014b50
const END_SIGNATURE = 0x06054b50
const ZIP64_END_SIGNATURE = 0x06064b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_FIELD = 0x0001
const LOCAL_LENGTH = 30
const CENTRAL_LENGTH = 46
const END_LENGTH = 22
const ZIP64_END_LENGTH = 56
const ZIP64_LOCATOR_LENGTH = 20
/** A 32-bit field whose value is in the entry's ZIP64 field. */
const FULL_32 = 0xffffffff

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

/**
 * Where the central directory is and how many entries it has: from the ZIP64
 * end record the SDK writes, or the classic one alone of a bundle written
 * before it wrote ZIP64.
 */
async function readDirectory(handle, size) {
  // Nothing follows the SDK's end record, but a tool that added a comment is tolerated.
  const tailStart = Math.max(0, size - END_LENGTH - 0xffff)
  const tail = await readAt(handle, tailStart, size - tailStart)
  let end = tail.length - END_LENGTH
  while (end >= 0 && tail.readUInt32LE(end) !== END_SIGNATURE) end--
  if (end < 0) throw new BundleError()
  const locator = end - ZIP64_LOCATOR_LENGTH
  if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) {
    return {
      count: tail.readUInt16LE(end + 10),
      centralLength: tail.readUInt32LE(end + 12),
      centralStart: tail.readUInt32LE(end + 16),
    }
  }
  const record = await readAt(handle, Number(tail.readBigUInt64LE(locator + 8)), ZIP64_END_LENGTH)
  if (record.length < ZIP64_END_LENGTH || record.readUInt32LE(0) !== ZIP64_END_SIGNATURE) {
    throw new BundleError()
  }
  return {
    count: Number(record.readBigUInt64LE(32)),
    centralLength: Number(record.readBigUInt64LE(40)),
    centralStart: Number(record.readBigUInt64LE(48)),
  }
}

/**
 * A central directory entry at `at`: its name, stored length and local
 * header, each full 32-bit field read from its ZIP64 field, in the order the
 * format puts them.
 */
function readCentralEntry(central, at) {
  if (at + CENTRAL_LENGTH > central.length) throw new BundleError()
  if (central.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new BundleError()
  if (central.readUInt16LE(at + 10) !== 0) throw new BundleError('Bundle entries must be stored')
  const fields = [
    central.readUInt32LE(at + 24), // size
    central.readUInt32LE(at + 20), // compressed size, the bytes stored
    central.readUInt32LE(at + 42), // local header offset
  ]
  const nameStart = at + CENTRAL_LENGTH
  const extraStart = nameStart + central.readUInt16LE(at + 28)
  const extraEnd = extraStart + central.readUInt16LE(at + 30)
  const next = extraEnd + central.readUInt16LE(at + 32)
  if (next > central.length) throw new BundleError()
  for (let field = extraStart; field + 4 <= extraEnd;) {
    const fieldEnd = field + 4 + central.readUInt16LE(field + 2)
    if (central.readUInt16LE(field) === ZIP64_FIELD) {
      let value = field + 4
      for (let i = 0; i < fields.length; i++) {
        if (fields[i] !== FULL_32) continue
        if (value + 8 > fieldEnd) throw new BundleError()
        fields[i] = Number(central.readBigUInt64LE(value))
        value += 8
      }
    }
    field = fieldEnd
  }
  const name = central.toString('utf8', nameStart, extraStart)
  return { name, length: fields[1], localStart: fields[2], next }
}

/** Each entry's name and byte range. Reads only what the engine's `ZipWriter` writes, or wrote. */
async function readEntries(handle, size) {
  const { count, centralStart, centralLength } = await readDirectory(handle, size)
  if (centralStart + centralLength > size) throw new BundleError()
  const central = await readAt(handle, centralStart, centralLength)
  const entries = new Map()
  let at = 0
  for (let i = 0; i < count; i++) {
    const { name, length, localStart, next } = readCentralEntry(central, at)
    const local = await readAt(handle, localStart, LOCAL_LENGTH)
    if (local.length < LOCAL_LENGTH || local.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new BundleError()
    }
    const offset = localStart + LOCAL_LENGTH + local.readUInt16LE(26) + local.readUInt16LE(28)
    if (offset + length > size) throw new BundleError()
    entries.set(name, { offset, size: length })
    at = next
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

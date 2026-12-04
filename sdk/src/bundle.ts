// SPDX-License-Identifier: MIT

/**
 * A project in one file: its document, and the bytes of every asset that
 * isn't at a URL. A store-only ZIP64, of any size, so it's written and read
 * without holding the media in memory: media is spliced in and sliced out as
 * `Blob`s.
 */

import { EditorError } from './errors'

export const BUNDLE_MIME_TYPE = 'application/zip'
const DOCUMENT_PATH = 'document.json'
const MEDIA_FOLDER = 'media/'

export interface BundleContents {
  document: unknown
  /** The bytes of embedded assets, by asset id. */
  media: Map<string, Blob>
}

interface Entry {
  path: string
  blob: Blob
}

/**
 * CRC-32 tables for slicing by 8: table `k` advances a byte through `k` more
 * zero bytes, so eight table reads take eight bytes at once. A bundle CRCs
 * every media byte on the main thread; byte at a time, that's seconds per GB.
 */
const CRC_TABLES = (() => {
  const tables = new Uint32Array(256 * 8)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    tables[n] = c >>> 0
  }
  for (let n = 0; n < 256; n++) {
    for (let k = 1; k < 8; k++) {
      const previous = tables[(k - 1) * 256 + n]!
      tables[k * 256 + n] = (previous >>> 8) ^ tables[previous & 0xff]!
    }
  }
  return tables
})()

function updateCrc32(crc: number, bytes: Uint8Array): number {
  const t = CRC_TABLES
  let i = 0
  for (const end = bytes.length - 7; i < end; i += 8) {
    const word =
      crc ^ (bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24))
    crc =
      t[1792 + (word & 0xff)]! ^
      t[1536 + ((word >>> 8) & 0xff)]! ^
      t[1280 + ((word >>> 16) & 0xff)]! ^
      t[1024 + (word >>> 24)]! ^
      t[768 + bytes[i + 4]!]! ^
      t[512 + bytes[i + 5]!]! ^
      t[256 + bytes[i + 6]!]! ^
      t[bytes[i + 7]!]!
  }
  for (; i < bytes.length; i++) crc = t[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  return crc
}

/** How much of a file is read at once. */
const CHUNK_LENGTH = 4 << 20

async function crc32(blob: Blob): Promise<number> {
  let crc = 0xffffffff
  for (let at = 0; at < blob.size; at += CHUNK_LENGTH) {
    crc = updateCrc32(crc, new Uint8Array(await blob.slice(at, at + CHUNK_LENGTH).arrayBuffer()))
  }
  return (crc ^ 0xffffffff) >>> 0
}

const LOCAL_SIGNATURE = 0x04034b50
const CENTRAL_SIGNATURE = 0x02014b50
const END_SIGNATURE = 0x06054b50
const ZIP64_END_SIGNATURE = 0x06064b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
/** The extra field that holds an entry's 64-bit sizes and offset. */
const ZIP64_FIELD = 0x0001
const LOCAL_LENGTH = 30
const CENTRAL_LENGTH = 46
const END_LENGTH = 22
const ZIP64_END_LENGTH = 56
const ZIP64_LOCATOR_LENGTH = 20
/** A 32-bit field that says "see the ZIP64 field". */
const FULL_32 = 0xffffffff
const FULL_16 = 0xffff
/** The ZIP version that has ZIP64. */
const VERSION = 45
/** UTF-8 file names. */
const FLAGS = 0x0800
/** 1 January 1980, the earliest date a ZIP can name, so equal projects make equal files. */
const DOS_DATE = 0x21

interface EntryFields {
  crc: number
  name: Uint8Array
  size: number
}

/**
 * Writes the fields local and central headers share, starting at `at`, then
 * the name and a ZIP64 field holding `zip64` at `fixedLength`. Every size and
 * offset is in the ZIP64 field, its 32-bit field full.
 */
function writeCommonFields(
  view: DataView,
  at: number,
  fixedLength: number,
  entry: EntryFields,
  zip64: number[],
): void {
  view.setUint16(at, VERSION, true) // version needed
  view.setUint16(at + 2, FLAGS, true)
  view.setUint16(at + 4, 0, true) // stored
  view.setUint16(at + 6, 0, true) // time
  view.setUint16(at + 8, DOS_DATE, true)
  view.setUint32(at + 10, entry.crc, true)
  view.setUint32(at + 14, FULL_32, true) // compressed size
  view.setUint32(at + 18, FULL_32, true) // size
  view.setUint16(at + 22, entry.name.length, true)
  view.setUint16(at + 24, 4 + zip64.length * 8, true)
  new Uint8Array(view.buffer).set(entry.name, fixedLength)
  const field = fixedLength + entry.name.length
  view.setUint16(field, ZIP64_FIELD, true)
  view.setUint16(field + 2, zip64.length * 8, true)
  zip64.forEach((value, i) => view.setBigUint64(field + 4 + i * 8, BigInt(value), true))
}

function headerView(fixedLength: number, entry: EntryFields, zip64: number[]): DataView {
  return new DataView(new ArrayBuffer(fixedLength + entry.name.length + 4 + zip64.length * 8))
}

function localHeader(entry: EntryFields): ArrayBuffer {
  const zip64 = [entry.size, entry.size]
  const view = headerView(LOCAL_LENGTH, entry, zip64)
  view.setUint32(0, LOCAL_SIGNATURE, true)
  writeCommonFields(view, 4, LOCAL_LENGTH, entry, zip64)
  return view.buffer as ArrayBuffer
}

function centralHeader(entry: EntryFields, offset: number): ArrayBuffer {
  const zip64 = [entry.size, entry.size, offset]
  const view = headerView(CENTRAL_LENGTH, entry, zip64)
  view.setUint32(0, CENTRAL_SIGNATURE, true)
  view.setUint16(4, VERSION, true) // version made by
  writeCommonFields(view, 6, CENTRAL_LENGTH, entry, zip64)
  view.setUint32(42, FULL_32, true) // local header offset
  return view.buffer as ArrayBuffer
}

/**
 * A store-only ZIP64 file of `entries`. Every bundle is ZIP64, whatever its
 * size: a project's media passes 4 GB easily, and a single layout is the one
 * every bundle tests. Info-ZIP, 7-Zip, libarchive and Python all read it.
 */
async function writeZip(entries: Entry[]): Promise<Blob> {
  const parts: BlobPart[] = []
  const central: BlobPart[] = []
  let offset = 0
  let centralLength = 0
  for (const { path, blob } of entries) {
    const entry = { crc: await crc32(blob), name: new TextEncoder().encode(path), size: blob.size }
    const local = localHeader(entry)
    const record = centralHeader(entry, offset)
    parts.push(local, blob)
    central.push(record)
    offset += local.byteLength + blob.size
    centralLength += record.byteLength
  }
  const end = new DataView(new ArrayBuffer(ZIP64_END_LENGTH + ZIP64_LOCATOR_LENGTH + END_LENGTH))
  end.setUint32(0, ZIP64_END_SIGNATURE, true)
  end.setBigUint64(4, BigInt(ZIP64_END_LENGTH - 12), true) // what follows this field
  end.setUint16(12, VERSION, true)
  end.setUint16(14, VERSION, true)
  end.setBigUint64(24, BigInt(entries.length), true)
  end.setBigUint64(32, BigInt(entries.length), true)
  end.setBigUint64(40, BigInt(centralLength), true)
  end.setBigUint64(48, BigInt(offset), true)
  const locator = ZIP64_END_LENGTH
  end.setUint32(locator, ZIP64_LOCATOR_SIGNATURE, true)
  end.setBigUint64(locator + 8, BigInt(offset + centralLength), true)
  end.setUint32(locator + 16, 1, true) // disks
  const classic = locator + ZIP64_LOCATOR_LENGTH
  end.setUint32(classic, END_SIGNATURE, true)
  end.setUint16(classic + 8, FULL_16, true)
  end.setUint16(classic + 10, FULL_16, true)
  end.setUint32(classic + 12, FULL_32, true)
  end.setUint32(classic + 16, FULL_32, true)
  return new Blob([...parts, ...central, end.buffer], { type: BUNDLE_MIME_TYPE })
}

async function viewOf(blob: Blob): Promise<DataView> {
  return new DataView(await blob.arrayBuffer())
}

function invalid(): EditorError {
  return new EditorError('BUNDLE_INVALID', "The file isn't a project, or is damaged")
}

/**
 * Where the central directory is and how many entries it has: from the ZIP64
 * end record when there's one, else the classic one, which bundles written
 * before ZIP64 have alone.
 */
async function readDirectory(
  file: Blob,
): Promise<{ count: number; centralStart: number; centralLength: number }> {
  // Nothing follows our end record, but a tool that added a comment is tolerated.
  const tailStart = Math.max(0, file.size - END_LENGTH - 0xffff)
  const tail = await viewOf(file.slice(tailStart))
  let end = tail.byteLength - END_LENGTH
  while (end >= 0 && tail.getUint32(end, true) !== END_SIGNATURE) end--
  if (end < 0) throw invalid()
  const locator = end - ZIP64_LOCATOR_LENGTH
  if (locator < 0 || tail.getUint32(locator, true) !== ZIP64_LOCATOR_SIGNATURE) {
    return {
      count: tail.getUint16(end + 10, true),
      centralLength: tail.getUint32(end + 12, true),
      centralStart: tail.getUint32(end + 16, true),
    }
  }
  const recordStart = Number(tail.getBigUint64(locator + 8, true))
  const record = await viewOf(file.slice(recordStart, recordStart + ZIP64_END_LENGTH))
  if (record.byteLength < ZIP64_END_LENGTH || record.getUint32(0, true) !== ZIP64_END_SIGNATURE) {
    throw invalid()
  }
  return {
    count: Number(record.getBigUint64(32, true)),
    centralLength: Number(record.getBigUint64(40, true)),
    centralStart: Number(record.getBigUint64(48, true)),
  }
}

/**
 * A central directory entry at `at`: its name, size and local header, the
 * 32-bit fields that are full read from its ZIP64 field, in the order the
 * format puts them.
 */
function readCentralEntry(central: DataView, at: number) {
  if (at + CENTRAL_LENGTH > central.byteLength) throw invalid()
  if (central.getUint32(at, true) !== CENTRAL_SIGNATURE) throw invalid()
  if (central.getUint16(at + 10, true) !== 0) throw invalid() // compressed
  const fields = [
    central.getUint32(at + 24, true), // size
    central.getUint32(at + 20, true), // compressed size, the bytes stored
    central.getUint32(at + 42, true), // local header offset
  ]
  const nameStart = at + CENTRAL_LENGTH
  const extraStart = nameStart + central.getUint16(at + 28, true)
  const extraEnd = extraStart + central.getUint16(at + 30, true)
  const next = extraEnd + central.getUint16(at + 32, true)
  if (next > central.byteLength) throw invalid()
  for (let field = extraStart; field + 4 <= extraEnd;) {
    const fieldEnd = field + 4 + central.getUint16(field + 2, true)
    if (central.getUint16(field, true) === ZIP64_FIELD) {
      let value = field + 4
      for (let i = 0; i < fields.length; i++) {
        if (fields[i] !== FULL_32) continue
        if (value + 8 > fieldEnd) throw invalid()
        fields[i] = Number(central.getBigUint64(value, true))
        value += 8
      }
    }
    field = fieldEnd
  }
  const path = new TextDecoder().decode(
    new Uint8Array(central.buffer, nameStart, extraStart - nameStart),
  )
  return { path, size: fields[1]!, localStart: fields[2]!, next }
}

/** The file's entries, as slices of it. Reads only what `writeZip` writes, or wrote. */
async function readZip(file: Blob): Promise<Map<string, Blob>> {
  const { count, centralStart, centralLength } = await readDirectory(file)
  if (centralStart + centralLength > file.size) throw invalid()
  const central = await viewOf(file.slice(centralStart, centralStart + centralLength))
  const entries = new Map<string, Blob>()
  let at = 0
  for (let i = 0; i < count; i++) {
    const { path, size, localStart, next } = readCentralEntry(central, at)
    const local = await viewOf(file.slice(localStart, localStart + LOCAL_LENGTH))
    if (local.byteLength < LOCAL_LENGTH) throw invalid()
    const dataStart =
      localStart + LOCAL_LENGTH + local.getUint16(26, true) + local.getUint16(28, true)
    if (dataStart + size > file.size) throw invalid()
    entries.set(path, file.slice(dataStart, dataStart + size))
    at = next
  }
  return entries
}

/** Puts a document and its embedded media in one file. */
export async function writeBundle(contents: BundleContents): Promise<Blob> {
  return writeZip([
    { path: DOCUMENT_PATH, blob: new Blob([JSON.stringify(contents.document)]) },
    ...[...contents.media].map(([id, blob]) => ({
      path: MEDIA_FOLDER + encodeURIComponent(id),
      blob,
    })),
  ])
}

/**
 * Reads a file {@link writeBundle} wrote, or a bare document's JSON.
 *
 * @throws {EditorError} `BUNDLE_INVALID` when it's neither.
 */
export async function readBundle(file: Blob): Promise<BundleContents> {
  const signature = await file.slice(0, 4).arrayBuffer()
  const isZip =
    signature.byteLength === 4 && new DataView(signature).getUint32(0, true) === LOCAL_SIGNATURE
  const entries = isZip ? await readZip(file) : null
  const json = entries ? entries.get(DOCUMENT_PATH) : file
  if (!json) throw invalid()
  let document: unknown
  try {
    document = JSON.parse(new TextDecoder().decode(await json.arrayBuffer()))
  } catch {
    throw invalid()
  }
  const media = new Map<string, Blob>()
  for (const [path, blob] of entries ?? []) {
    if (path.startsWith(MEDIA_FOLDER)) {
      media.set(decodeURIComponent(path.slice(MEDIA_FOLDER.length)), blob)
    }
  }
  return { document, media }
}

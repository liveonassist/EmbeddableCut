// SPDX-License-Identifier: MIT

/**
 * ZIP files of any size, written and read without holding their contents in
 * memory: files are spliced in and sliced out as `Blob`s. Written files are
 * store-only ZIP64; the reader also takes the classic and deflated ones that
 * bundles were before.
 */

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
const CHUNK_LENGTH = 16 << 20

/** ES2024's `transfer`, which Chrome 113 doesn't have yet. */
interface DetachableBuffer extends ArrayBuffer {
  transfer?(length: number): ArrayBuffer
}

/** The blob's bytes, a chunk at a time, each gone once the next is asked for. */
export async function* readChunks(blob: Blob): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  for (let at = 0; at < blob.size; at += CHUNK_LENGTH) {
    const chunk: DetachableBuffer = await blob.slice(at, at + CHUNK_LENGTH).arrayBuffer()
    yield new Uint8Array(chunk)
    // Frees it: left to the garbage collector, chunks pile up to a gigabyte.
    chunk.transfer?.(0)
  }
}

async function crc32(blob: Blob, onRead?: (bytes: number) => void): Promise<number> {
  let crc = 0xffffffff
  for await (const chunk of readChunks(blob)) {
    crc = updateCrc32(crc, chunk)
    onRead?.(chunk.length)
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
/** Where 32-bit offsets start over. */
const WRAP = 2 ** 32
/** The compression methods bundles have used. */
const STORED = 0
const DEFLATED = 8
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
 * Puts files in one store-only ZIP64. Every one is ZIP64, whatever its size: a
 * project's media passes 4 GB easily, and a single layout is the one every
 * bundle tests. Info-ZIP, 7-Zip, libarchive and Python all read it.
 */
export class ZipWriter {
  private readonly parts: BlobPart[] = []
  private readonly central: BlobPart[] = []
  private offset = 0
  private centralLength = 0

  /** Reads the whole blob for its CRC-32. If that fails, the ZIP goes on without it. */
  async add(path: string, blob: Blob, onRead?: (bytes: number) => void): Promise<void> {
    const crc = await crc32(blob, onRead)
    const entry = { crc, name: new TextEncoder().encode(path), size: blob.size }
    const local = localHeader(entry)
    const record = centralHeader(entry, this.offset)
    this.parts.push(local, blob)
    this.central.push(record)
    this.offset += local.byteLength + blob.size
    this.centralLength += record.byteLength
  }

  /** The ZIP, which refers to the blobs added rather than copying them. */
  finish(type: string): Blob {
    const count = BigInt(this.central.length)
    const end = new DataView(new ArrayBuffer(ZIP64_END_LENGTH + ZIP64_LOCATOR_LENGTH + END_LENGTH))
    end.setUint32(0, ZIP64_END_SIGNATURE, true)
    end.setBigUint64(4, BigInt(ZIP64_END_LENGTH - 12), true) // what follows this field
    end.setUint16(12, VERSION, true)
    end.setUint16(14, VERSION, true)
    end.setBigUint64(24, count, true)
    end.setBigUint64(32, count, true)
    end.setBigUint64(40, BigInt(this.centralLength), true)
    end.setBigUint64(48, BigInt(this.offset), true)
    const locator = ZIP64_END_LENGTH
    end.setUint32(locator, ZIP64_LOCATOR_SIGNATURE, true)
    end.setBigUint64(locator + 8, BigInt(this.offset + this.centralLength), true)
    end.setUint32(locator + 16, 1, true) // disks
    const classic = locator + ZIP64_LOCATOR_LENGTH
    end.setUint32(classic, END_SIGNATURE, true)
    end.setUint16(classic + 8, FULL_16, true)
    end.setUint16(classic + 10, FULL_16, true)
    end.setUint32(classic + 12, FULL_32, true)
    end.setUint32(classic + 16, FULL_32, true)
    return new Blob([...this.parts, ...this.central, end.buffer], { type })
  }
}

async function viewOf(blob: Blob): Promise<DataView> {
  return new DataView(await blob.arrayBuffer())
}

/** The file isn't a ZIP this reads, or is damaged. */
export class ZipError extends Error {
  constructor() {
    super("The file isn't a ZIP archive, or is damaged")
    this.name = 'ZipError'
  }
}

/**
 * Where the central directory is and how many entries it has: from the ZIP64
 * end record when there's one, else the classic one, which bundles written
 * before ZIP64 have alone. The editor wrote those past 4 GiB too, where their
 * offsets are only what's left modulo 2^32: `wrapped`.
 */
async function readDirectory(
  file: Blob,
): Promise<{ count: number; centralStart: number; centralLength: number; wrapped: boolean }> {
  // Nothing follows our end record, but a tool that added a comment is tolerated.
  const tailStart = Math.max(0, file.size - END_LENGTH - 0xffff)
  const tail = await viewOf(file.slice(tailStart))
  let end = tail.byteLength - END_LENGTH
  while (end >= 0 && tail.getUint32(end, true) !== END_SIGNATURE) end--
  if (end < 0) throw new ZipError()
  const locator = end - ZIP64_LOCATOR_LENGTH
  if (locator < 0 || tail.getUint32(locator, true) !== ZIP64_LOCATOR_SIGNATURE) {
    const centralLength = tail.getUint32(end + 12, true)
    const wrapped = file.size > WRAP
    return {
      count: tail.getUint16(end + 10, true),
      centralLength,
      // The end record follows the directory.
      centralStart: wrapped ? tailStart + end - centralLength : tail.getUint32(end + 16, true),
      wrapped,
    }
  }
  const recordStart = Number(tail.getBigUint64(locator + 8, true))
  const record = await viewOf(file.slice(recordStart, recordStart + ZIP64_END_LENGTH))
  if (record.byteLength < ZIP64_END_LENGTH || record.getUint32(0, true) !== ZIP64_END_SIGNATURE) {
    throw new ZipError()
  }
  return {
    count: Number(record.getBigUint64(32, true)),
    centralLength: Number(record.getBigUint64(40, true)),
    centralStart: Number(record.getBigUint64(48, true)),
    wrapped: false,
  }
}

/**
 * A central directory entry at `at`: its name, stored size and local header, the
 * 32-bit fields that are full read from its ZIP64 field, in the order the
 * format puts them.
 */
function readCentralEntry(central: DataView, at: number) {
  if (at + CENTRAL_LENGTH > central.byteLength) throw new ZipError()
  if (central.getUint32(at, true) !== CENTRAL_SIGNATURE) throw new ZipError()
  const method = central.getUint16(at + 10, true)
  if (method !== STORED && method !== DEFLATED) throw new ZipError()
  const fields = [
    central.getUint32(at + 24, true), // size
    central.getUint32(at + 20, true), // compressed size, the bytes stored
    central.getUint32(at + 42, true), // local header offset
  ]
  const nameStart = at + CENTRAL_LENGTH
  const extraStart = nameStart + central.getUint16(at + 28, true)
  const extraEnd = extraStart + central.getUint16(at + 30, true)
  const next = extraEnd + central.getUint16(at + 32, true)
  if (next > central.byteLength) throw new ZipError()
  for (let field = extraStart; field + 4 <= extraEnd;) {
    const fieldEnd = field + 4 + central.getUint16(field + 2, true)
    if (central.getUint16(field, true) === ZIP64_FIELD) {
      let value = field + 4
      for (let i = 0; i < fields.length; i++) {
        if (fields[i] !== FULL_32) continue
        if (value + 8 > fieldEnd) throw new ZipError()
        fields[i] = Number(central.getBigUint64(value, true))
        value += 8
      }
    }
    field = fieldEnd
  }
  const path = new TextDecoder().decode(
    new Uint8Array(central.buffer, nameStart, extraStart - nameStart),
  )
  return { path, deflated: method === DEFLATED, size: fields[1]!, localStart: fields[2]!, next }
}

export interface ZipEntry {
  /** The entry's bytes in the file: its contents, unless they're `deflated`. */
  data: Blob
  deflated: boolean
}

/** Whether the file starts as a ZIP does. */
export async function isZip(file: Blob): Promise<boolean> {
  const view = await viewOf(file.slice(0, 4))
  return view.byteLength === 4 && view.getUint32(0, true) === LOCAL_SIGNATURE
}

/**
 * The file's entries by path, as slices of it: none of their bytes are read.
 *
 * @throws {ZipError}
 */
export async function readZip(file: Blob): Promise<Map<string, ZipEntry>> {
  const { count, centralStart, centralLength, wrapped } = await readDirectory(file)
  if (centralStart < 0 || centralStart + centralLength > file.size) throw new ZipError()
  const central = await viewOf(file.slice(centralStart, centralStart + centralLength))
  const entries = new Map<string, ZipEntry>()
  let at = 0
  let previousEnd = 0
  for (let i = 0; i < count; i++) {
    const { path, deflated, size, localStart: recorded, next } = readCentralEntry(central, at)
    let localStart = recorded
    // Each entry of a wrapped file starts where the last one ends, and is under 4 GiB.
    if (wrapped) while (localStart < previousEnd) localStart += WRAP
    const local = await viewOf(file.slice(localStart, localStart + LOCAL_LENGTH))
    if (local.byteLength < LOCAL_LENGTH || local.getUint32(0, true) !== LOCAL_SIGNATURE) {
      throw new ZipError()
    }
    const dataStart =
      localStart + LOCAL_LENGTH + local.getUint16(26, true) + local.getUint16(28, true)
    const dataEnd = dataStart + size
    if (dataEnd > file.size) throw new ZipError()
    entries.set(path, { data: file.slice(dataStart, dataEnd), deflated })
    previousEnd = dataEnd
    at = next
  }
  return entries
}

/** An entry's contents: a slice of the file, or what it inflates to. */
export async function readZipEntry({ data, deflated }: ZipEntry): Promise<Blob> {
  if (!deflated) return data
  return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob()
}

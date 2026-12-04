// SPDX-License-Identifier: MIT

// Writes project bundles for the suites as `editor.toBundle()` lays them out
// (sdk/src/bundle.ts): a store-only ZIP64, or with `zip64: false` the classic
// ZIP bundles were before. An asset given as a byte count is that many zero
// bytes, left as a hole in a sparse file, so a bundle past 4 GiB costs nothing
// on disk.
import fs from 'node:fs'
import zlib from 'node:zlib'

const LOCAL_LENGTH = 30
const CENTRAL_LENGTH = 46
const FULL_32 = 0xffffffff
const ZEROS = Buffer.alloc(16 << 20)

function crcOf(data) {
  if (typeof data !== 'number') return zlib.crc32(data)
  let crc = 0
  for (let left = data; left > 0; left -= ZEROS.length) {
    crc = zlib.crc32(ZEROS.subarray(0, Math.min(left, ZEROS.length)), crc)
  }
  return crc
}

/** A local or central header: its fields, name, and the ZIP64 field holding `values`. */
function header(central, { crc, name, size }, values, zip64) {
  const fixedLength = central ? CENTRAL_LENGTH : LOCAL_LENGTH
  const extraLength = zip64 ? 4 + values.length * 8 : 0
  const bytes = Buffer.alloc(fixedLength + name.length + extraLength)
  bytes.writeUInt32LE(central ? 0x02014b50 : 0x04034b50, 0)
  const version = zip64 ? 45 : 20
  if (central) bytes.writeUInt16LE(version, 4)
  const at = central ? 6 : 4
  bytes.writeUInt16LE(version, at)
  bytes.writeUInt16LE(0x0800, at + 2)
  bytes.writeUInt16LE(0x21, at + 8)
  bytes.writeUInt32LE(crc, at + 10)
  bytes.writeUInt32LE(zip64 ? FULL_32 : size, at + 14)
  bytes.writeUInt32LE(zip64 ? FULL_32 : size, at + 18)
  bytes.writeUInt16LE(name.length, at + 22)
  bytes.writeUInt16LE(extraLength, at + 24)
  if (central) bytes.writeUInt32LE(zip64 ? FULL_32 : values[2], 42)
  name.copy(bytes, fixedLength)
  if (zip64) {
    const field = fixedLength + name.length
    bytes.writeUInt16LE(0x0001, field)
    bytes.writeUInt16LE(values.length * 8, field + 2)
    values.forEach((value, i) => bytes.writeBigUInt64LE(BigInt(value), field + 4 + i * 8))
  }
  return bytes
}

function endRecords(count, centralStart, centralLength, zip64) {
  const classic = Buffer.alloc(22)
  classic.writeUInt32LE(0x06054b50, 0)
  if (!zip64) {
    classic.writeUInt16LE(count, 8)
    classic.writeUInt16LE(count, 10)
    classic.writeUInt32LE(centralLength, 12)
    classic.writeUInt32LE(centralStart, 16)
    return classic
  }
  classic.writeUInt16LE(0xffff, 8)
  classic.writeUInt16LE(0xffff, 10)
  classic.writeUInt32LE(FULL_32, 12)
  classic.writeUInt32LE(FULL_32, 16)
  const record = Buffer.alloc(56)
  record.writeUInt32LE(0x06064b50, 0)
  record.writeBigUInt64LE(44n, 4)
  record.writeUInt16LE(45, 12)
  record.writeUInt16LE(45, 14)
  record.writeBigUInt64LE(BigInt(count), 24)
  record.writeBigUInt64LE(BigInt(count), 32)
  record.writeBigUInt64LE(BigInt(centralLength), 40)
  record.writeBigUInt64LE(BigInt(centralStart), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeBigUInt64LE(BigInt(centralStart + centralLength), 8)
  locator.writeUInt32LE(1, 16)
  return Buffer.concat([record, locator, classic])
}

/** Writes `document` and `media` (asset id to a file's path, or a count of zero bytes) to `file`. */
export function writeBundle(file, document, media, { zip64 = true } = {}) {
  const entries = [
    ['document.json', Buffer.from(JSON.stringify(document))],
    ...Object.entries(media).map(([id, from]) => [
      `media/${encodeURIComponent(id)}`,
      typeof from === 'number' ? from : fs.readFileSync(from),
    ]),
  ]
  const fd = fs.openSync(file, 'w')
  try {
    const central = []
    let offset = 0
    for (const [path, data] of entries) {
      const entry = {
        crc: crcOf(data),
        name: Buffer.from(path),
        size: typeof data === 'number' ? data : data.length,
      }
      const local = header(false, entry, [entry.size, entry.size], zip64)
      fs.writeSync(fd, local, 0, local.length, offset)
      if (typeof data !== 'number') fs.writeSync(fd, data, 0, data.length, offset + local.length)
      central.push(header(true, entry, [entry.size, entry.size, offset], zip64))
      offset += local.length + entry.size
    }
    const directory = Buffer.concat(central)
    const tail = Buffer.concat([
      directory,
      endRecords(entries.length, offset, directory.length, zip64),
    ])
    fs.writeSync(fd, tail, 0, tail.length, offset)
  } finally {
    fs.closeSync(fd)
  }
}

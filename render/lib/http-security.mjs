import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'

export class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message)
    this.name = 'HttpError'
    this.statusCode = statusCode
    this.code = code
  }
}

function isSinglePathComponent(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('\0') &&
    path.posix.basename(value) === value &&
    path.win32.basename(value) === value
  )
}

export function assertSinglePathComponent(value, label = 'id') {
  if (!isSinglePathComponent(value))
    throw new HttpError(400, 'INVALID_ID', `${label} must be a single path component`)
  return value
}

function isContained(root, candidate) {
  const relative = path.relative(root, candidate)
  return (
    relative === '' ||
    (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  )
}

const MISSING_PATH_ERROR_CODES = new Set(['ENOENT', 'ENOTDIR'])

function resolveThroughNearestExistingAncestor(target, missingSegments = []) {
  try {
    return path.resolve(fs.realpathSync.native(target), ...missingSegments)
  } catch (error) {
    if (!MISSING_PATH_ERROR_CODES.has(Reflect.get(Object(error), 'code'))) throw error
    const parent = path.dirname(target)
    if (parent === target) throw error
    return resolveThroughNearestExistingAncestor(parent, [
      path.basename(target),
      ...missingSegments,
    ])
  }
}

/** Resolve a path under root. Existing symlinks are allowed only when their canonical target remains under root. */
export function resolveContained(root, relativePath) {
  if (typeof relativePath !== 'string' || path.isAbsolute(relativePath)) {
    throw new HttpError(403, 'PATH_OUTSIDE_ROOT', 'Path is outside the allowed root')
  }
  const resolvedRoot = path.resolve(root)
  const candidate = path.resolve(resolvedRoot, relativePath)
  if (!isContained(resolvedRoot, candidate)) {
    throw new HttpError(403, 'PATH_OUTSIDE_ROOT', 'Path is outside the allowed root')
  }
  const canonicalRoot = resolveThroughNearestExistingAncestor(resolvedRoot)
  const canonicalCandidate = resolveThroughNearestExistingAncestor(candidate)
  if (!isContained(canonicalRoot, canonicalCandidate)) {
    throw new HttpError(403, 'PATH_OUTSIDE_ROOT', 'Symlink target is outside the allowed root')
  }
  return canonicalCandidate
}

export function decodeRequestPath(req) {
  const raw = (req.url ?? '/').split(/[?#]/, 1)[0]
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, 'INVALID_URL_ENCODING', 'Malformed URL encoding')
  }
}

export function requireGetOrHead(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') return true
  res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' })
  res.end('method not allowed')
  return false
}

function parseSingleByteRange(header, size) {
  if (header === undefined) return null
  if (typeof header !== 'string' || header.includes(',')) return false
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2]) || size === 0) return false
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(match[1])
  const requestedEnd = match[2] ? Number(match[2]) : size - 1
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(requestedEnd) ||
    start >= size ||
    requestedEnd < start
  )
    return false
  return { start, end: Math.min(requestedEnd, size - 1) }
}

/**
 * Serves a file, or `{ path, offset, size }`: that byte range of one (an asset
 * inside a project bundle), as if it were a file of its own.
 */
export async function serveFile(req, res, source, { contentType, allowRange = false } = {}) {
  const filePath = typeof source === 'string' ? source : source.path
  let info
  try {
    info = await fs.promises.stat(filePath)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR')
      throw new HttpError(404, 'NOT_FOUND', 'not found')
    throw error
  }
  if (!info.isFile()) throw new HttpError(404, 'NOT_FOUND', 'not found')
  const base = typeof source === 'string' ? 0 : source.offset
  const size = typeof source === 'string' ? info.size : source.size
  if (contentType) res.setHeader('Content-Type', contentType)
  if (allowRange) res.setHeader('Accept-Ranges', 'bytes')
  const range = allowRange ? parseSingleByteRange(req.headers.range, size) : null
  if (range === false) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Content-Length': 0 })
    res.end()
    return
  }
  const status = range ? 206 : 200
  const start = range?.start
  const end = range?.end
  const length = range ? end - start + 1 : size
  const headers = { 'Content-Length': length }
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  res.writeHead(status, headers)
  if (req.method === 'HEAD' || length === 0) {
    res.end()
    return
  }
  const stream = fs.createReadStream(filePath, {
    start: base + (range ? start : 0),
    end: base + (range ? end : size - 1),
  })
  const abort = () => stream.destroy()
  req.once('aborted', abort)
  res.once('close', abort)
  try {
    await pipeline(stream, res)
  } catch (error) {
    if (!req.aborted && !res.destroyed) throw error
  } finally {
    req.off('aborted', abort)
    res.off('close', abort)
  }
}

export function sendHttpError(res, error) {
  if (res.headersSent || res.destroyed) {
    res.destroy()
    return
  }
  const status = error instanceof HttpError ? error.statusCode : 500
  const message = error instanceof HttpError ? error.message : 'internal server error'
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(message),
    ...(status === 408 || status === 413 ? { Connection: 'close' } : {}),
  })
  res.end(message)
}

export function setHttpTimeouts(
  server,
  { headersTimeoutMs = 10_000, requestTimeoutMs = 30_000 } = {},
) {
  server.headersTimeout = headersTimeoutMs
  server.requestTimeout = requestTimeoutMs
}

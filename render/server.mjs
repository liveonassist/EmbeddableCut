// Standalone harness server for headless rendering — no Vite dev server needed.
//
// Serves the built harness (`dist/`) AND media from a single localhost origin
// with the cross-origin-isolation headers the harness needs (COEP/COOP), plus
// HTTP Range for media so large clips stream via mediabunny's UrlSource.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {
  assertSinglePathComponent,
  decodeRequestPath,
  HttpError,
  requireGetOrHead,
  resolveContained,
  sendHttpError,
  serveFile,
  setHttpTimeouts,
} from './lib/http-security.mjs'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  // media
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
}

function contentType(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

/** The largest chunk the page's output stream sends in one request (it sends 4 MiB). */
const MAX_OUTPUT_CHUNK_BYTES = 64 * 1024 * 1024

async function readChunk(req) {
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > MAX_OUTPUT_CHUNK_BYTES) {
      throw new HttpError(413, 'BODY_TOO_LARGE', 'Output chunk too large')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, length)
}

/**
 * @param {{ distDir: string, resolveMedia?: (mediaId: string) => string | { path: string, offset: number, size: number, contentType?: string } | null, port?: number, extensions?: string[] }} opts
 *   resolveMedia maps a media id to an absolute source-file path, or a byte
 *   range of one (an asset in a project bundle), or null. Omit to serve no
 *   media (e.g. edit-only). `extensions` are ES module files the page imports
 *   and installs (EmbeddableCut extensions), served same-origin.
 * @returns {Promise<{ base: string, harnessUrl: string, mediaUrl: (id: string) => string, extensionUrls: string[], createOutput: (filePath: string) => Promise<{ url: string, close: () => Promise<void> }>, close: () => Promise<void> }>}
 */
export async function createHarnessServer({
  distDir,
  resolveMedia = () => null,
  port = 0,
  extensions = [],
}) {
  const resolvedDist = path.resolve(distDir)
  const extensionFiles = extensions.map((file) => path.resolve(file))
  /** Open render outputs by token: the page writes encoded bytes into them as they're made. */
  const outputs = new Map()

  const server = http.createServer(async (req, res) => {
    // Cross-origin isolation for the harness page (matches the Vite dev server).
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')

    try {
      const outputMatch = req.url.match(/^\/output\/([0-9a-f-]{36})\?at=(\d+)$/)
      if (outputMatch && req.method === 'PUT') {
        const handle = outputs.get(outputMatch[1])
        if (!handle) throw new HttpError(404, 'NOT_FOUND', 'output not found')
        const chunk = await readChunk(req)
        await handle.write(chunk, 0, chunk.length, Number(outputMatch[2]))
        res.writeHead(204)
        res.end()
        return
      }

      if (!requireGetOrHead(req, res)) return
      const pathname = decodeRequestPath(req)

      if (pathname === '/favicon.ico') {
        res.writeHead(204)
        res.end()
        return
      }

      const mediaMatch = pathname.match(/^\/media\/(.+)$/)
      if (mediaMatch) {
        const mediaId = assertSinglePathComponent(mediaMatch[1], 'media id')
        const source = resolveMedia(mediaId)
        if (!source) {
          res.writeHead(404)
          res.end('media not found')
          return
        }
        await serveFile(req, res, source, {
          contentType:
            typeof source === 'string'
              ? contentType(source)
              : (source.contentType ?? 'application/octet-stream'),
          allowRange: true,
        })
        return
      }

      const extensionMatch = pathname.match(/^\/extensions\/(\d+)\/[^/]+$/)
      if (extensionMatch) {
        const filePath = extensionFiles[Number(extensionMatch[1])]
        if (!filePath) {
          res.writeHead(404)
          res.end('extension not found')
          return
        }
        await serveFile(req, res, filePath, { contentType: 'text/javascript', allowRange: false })
        return
      }

      let rel = pathname
      if (rel === '/') rel = '/headless.html'
      rel = rel.replace(/^[/\\]+/, '')
      const filePath = resolveContained(resolvedDist, rel)
      await serveFile(req, res, filePath, { contentType: contentType(filePath), allowRange: false })
    } catch (error) {
      sendHttpError(res, error)
    }
  })
  setHttpTimeouts(server)

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  return {
    base,
    harnessUrl: `${base}/headless.html`,
    mediaUrl: (mediaId) => `${base}/media/${encodeURIComponent(mediaId)}`,
    extensionUrls: extensionFiles.map(
      (file, index) => `${base}/extensions/${index}/${encodeURIComponent(path.basename(file))}`,
    ),
    /** A file the page's render writes into, through the returned URL; `close` stops taking writes. */
    createOutput: async (filePath) => {
      const token = crypto.randomUUID()
      const handle = await fs.promises.open(filePath, 'w')
      outputs.set(token, handle)
      return {
        url: `${base}/output/${token}`,
        close: async () => {
          outputs.delete(token)
          await handle.close()
        },
      }
    },
    // Whoever read from it is done, and a browser's spare connection would keep it open.
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

import type { StreamTargetChunk } from 'mediabunny'
import type { ClientContainer, ClientRenderResult } from './client-renderer'

type MediabunnyModule = typeof import('mediabunny')

const EXPORT_SCRATCH_DIR = 'embeddablecut-export-output'
const STREAM_CHUNK_SIZE_BYTES = 4 * 1024 * 1024
const STALE_OUTPUT_AGE_MS = 24 * 60 * 60 * 1000
let staleCleanupStarted = false

export interface TemporaryExportOutput {
  directory: string
  fileName: string
}

/**
 * Where a caller takes the encoded bytes as they're written, at their offsets,
 * instead of receiving the finished file: a server render writes them to disk
 * as it goes, so the file is never whole in memory.
 */
export type ExportOutputStream = WritableStream<StreamTargetChunk>

export interface ExportOutputTarget {
  target:
    | InstanceType<MediabunnyModule['BufferTarget']>
    | InstanceType<MediabunnyModule['StreamTarget']>
  kind: 'buffer' | 'file' | 'stream'
  complete: () => Promise<{
    /** Empty for a `stream` target, whose bytes went to the caller's stream. */
    blob: Blob
    size: number
    temporaryOutput?: TemporaryExportOutput
  }>
  discard: () => Promise<void>
}

function randomOutputName(container: ClientContainer): string {
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${id}.${container}`
}

async function createFileBackedTarget(
  mediabunny: MediabunnyModule,
  container: ClientContainer,
  mimeType: string,
): Promise<ExportOutputTarget | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null

  const root = await navigator.storage.getDirectory()
  const directory = await root.getDirectoryHandle(EXPORT_SCRATCH_DIR, { create: true })
  if (!staleCleanupStarted) {
    staleCleanupStarted = true
    void (async () => {
      for await (const [name, handle] of directory.entries()) {
        if (handle.kind !== 'file') continue
        try {
          const file = await (handle as FileSystemFileHandle).getFile()
          if (Date.now() - file.lastModified >= STALE_OUTPUT_AGE_MS) {
            await directory.removeEntry(name)
          }
        } catch {
          // Another export context may have removed the file already.
        }
      }
    })()
  }
  const fileName = randomOutputName(container)
  const fileHandle = await directory.getFileHandle(fileName, { create: true })
  const writable = await fileHandle.createWritable()
  let settled = false

  const removeFile = async () => {
    try {
      await directory.removeEntry(fileName)
    } catch {
      // Already removed or unavailable.
    }
  }

  return {
    target: new mediabunny.StreamTarget(writable, {
      chunked: true,
      chunkSize: STREAM_CHUNK_SIZE_BYTES,
    }),
    kind: 'file',
    complete: async () => {
      settled = true
      const file = await fileHandle.getFile()
      return {
        // Blob composition keeps the OPFS-backed File as its immutable backing
        // store while supplying the MIME type that OPFS files don't preserve.
        blob: new Blob([file], { type: mimeType }),
        size: file.size,
        temporaryOutput: { directory: EXPORT_SCRATCH_DIR, fileName },
      }
    },
    discard: async () => {
      if (!settled) {
        await writable.abort().catch(() => undefined)
      }
      await removeFile()
    },
  }
}

function createStreamTarget(
  mediabunny: MediabunnyModule,
  stream: ExportOutputStream,
  mimeType: string,
): ExportOutputTarget {
  const writer = stream.getWriter()
  let size = 0
  let settled = false
  const counted = new WritableStream<StreamTargetChunk>({
    write: (chunk) => {
      size = Math.max(size, chunk.position + chunk.data.byteLength)
      return writer.write(chunk)
    },
    close: () => writer.close(),
    abort: (reason) => writer.abort(reason),
  })
  return {
    target: new mediabunny.StreamTarget(counted, {
      chunked: true,
      chunkSize: STREAM_CHUNK_SIZE_BYTES,
    }),
    kind: 'stream',
    complete: async () => {
      settled = true
      return { blob: new Blob([], { type: mimeType }), size }
    },
    discard: async () => {
      if (!settled) await writer.abort().catch(() => undefined)
    },
  }
}

/**
 * Prefer an OPFS-backed Mediabunny target so encoded bytes are flushed to disk
 * instead of accumulating in one renderer-process ArrayBuffer. BufferTarget is
 * retained as a compatibility fallback for environments without OPFS. A
 * caller's `stream` takes precedence over both: in a headless page OPFS lives
 * in memory.
 */
export async function createExportOutputTarget(
  mediabunny: MediabunnyModule,
  container: ClientContainer,
  mimeType: string,
  stream?: ExportOutputStream,
): Promise<ExportOutputTarget> {
  if (stream) return createStreamTarget(mediabunny, stream, mimeType)
  try {
    const fileTarget = await createFileBackedTarget(mediabunny, container, mimeType)
    if (fileTarget) return fileTarget
  } catch {
    // Preserve export support where OPFS exists but is temporarily unavailable.
  }

  const target = new mediabunny.BufferTarget()
  return {
    target,
    kind: 'buffer',
    complete: async () => {
      if (!target.buffer) throw new Error('No output buffer generated')
      return {
        blob: new Blob([target.buffer], { type: mimeType }),
        size: target.buffer.byteLength,
      }
    },
    discard: async () => {},
  }
}

export async function releaseTemporaryExportOutput(
  result: Pick<ClientRenderResult, 'temporaryOutput'> | null | undefined,
): Promise<void> {
  const temporary = result?.temporaryOutput
  if (!temporary || typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return

  try {
    const root = await navigator.storage.getDirectory()
    const directory = await root.getDirectoryHandle(temporary.directory)
    await directory.removeEntry(temporary.fileName)
  } catch {
    // Cleanup is best-effort; the file may already have been removed.
  }
}

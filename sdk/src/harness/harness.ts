// SPDX-License-Identifier: MIT

/**
 * The headless harness page's entry (`headless.html`): installs the engine's
 * render API as `window.embeddablecut` for the Node/Playwright driver in `render/`.
 * Beyond the engine's render API it loads extensions, so a server renders custom effects
 * and transitions exactly as the editor does, and reads project documents
 * under the same schema rules as the SDK.
 */

import { createLogger } from '@embeddablecut/engine/shared/logging/logger'
import {
  mediaFromAssetRecord,
  readProjectDocument,
  SCHEMA_VERSIONS,
  SchemaError,
} from '@embeddablecut/engine/schema/index'
import { editProject } from '@embeddablecut/engine/headless/edit'
import { EffectsPipeline } from '@embeddablecut/engine/infrastructure/gpu-effects/effects-pipeline'
import {
  gpuReadbackActive,
  setGpuReadbackPolicy,
  type GpuReadbackPolicy,
} from '@embeddablecut/engine/infrastructure/gpu-shared/gpu-readback'
import { isSoftwareAdapter } from '@embeddablecut/engine/infrastructure/gpu-shared/software-adapter'
import { getSupportedCodecs } from '@embeddablecut/engine/runtime/renderer/client-renderer'
import { probeDecodability } from '@embeddablecut/engine/runtime/renderer/media-decodability'
import { editOperationNames } from '@embeddablecut/engine/headless/edit-ops'
import {
  createProjectForHeadless,
  dumpLayout,
  normalizeProjectForHeadless,
  probeMedia,
  renderFrame,
  renderProject,
  renderTimeline,
  type HeadlessMediaSource,
  type HeadlessProjectInput,
} from '@embeddablecut/engine/headless/main'
import type { ExportVideoFrameSink } from '@embeddablecut/engine/runtime/renderer/canvas-render-orchestrator'
import { ExtensionHost, type Extension } from '../extensions'
import { SDK_VERSION } from '../version'

const log = createLogger('Headless')
const extensions = new ExtensionHost()

// The harness always reads GPU output back. Headless Chrome can't draw a WebGPU
// canvas into a 2D one on any adapter, and finding that out by trying loses
// WebGPU for the page in a container without a GPU. `?gpuReadback=` overrides it.
const READBACK_POLICIES: readonly GpuReadbackPolicy[] = ['never', 'fallback', 'always']
const requestedReadback = new URLSearchParams(location.search).get('gpuReadback')
setGpuReadbackPolicy(READBACK_POLICIES.find((policy) => policy === requestedReadback) ?? 'always')

/**
 * Imports extension modules and installs what each exports by default: one
 * `Extension` or an array of them. Modules must be self-contained ES modules.
 */
async function installExtensions(urls: string[]): Promise<string[]> {
  const installed: string[] = []
  for (const url of urls) {
    const module = (await import(/* @vite-ignore */ url)) as { default?: Extension | Extension[] }
    const exported = module.default
    if (!exported) throw new Error(`Extension module ${url} has no default export`)
    for (const extension of Array.isArray(exported) ? exported : [exported]) {
      extensions.install(extension)
      installed.push(extension.id)
    }
  }
  return installed
}

type ReadDocumentResult =
  | {
      ok: true
      project: unknown
      /** URL assets, ready to render from. */
      remoteMedia: HeadlessMediaSource[]
      /** Assets whose bytes the driver supplies, from a bundle or its workspace. */
      localMedia: Array<Pick<HeadlessMediaSource, 'mediaId' | 'metadata'>>
      warnings: unknown[]
    }
  | { ok: false; code: string; message: string; issues?: unknown }

/** Reads a project document as the SDK does, refusing one this page can't render faithfully. */
function readDocument(input: unknown): ReadDocumentResult {
  try {
    const { document, warnings } = readProjectDocument(input)
    const missing = extensions.missing(document.requires)
    if (missing.length > 0) {
      return {
        ok: false,
        code: 'EXTENSION_MISSING',
        message: `The project needs ${missing.map((r) => `${r.kind} "${r.id}"`).join(', ')}, which this renderer has not installed`,
        issues: missing,
      }
    }
    const remoteMedia: HeadlessMediaSource[] = []
    const localMedia: Array<Pick<HeadlessMediaSource, 'mediaId' | 'metadata'>> = []
    for (const asset of document.assets) {
      if (asset.source.type === 'url') {
        remoteMedia.push({
          mediaId: asset.id,
          url: asset.source.url,
          metadata: mediaFromAssetRecord(asset),
        })
      } else {
        localMedia.push({ mediaId: asset.id, metadata: mediaFromAssetRecord(asset) })
      }
    }
    return { ok: true, project: document.project, remoteMedia, localMedia, warnings }
  } catch (error) {
    if (error instanceof SchemaError) {
      return { ok: false, code: error.code, message: error.message, issues: error.issues }
    }
    throw error
  }
}

/**
 * Sends a render's encoded bytes to the driver's harness server as they're
 * written, each chunk at its offset, so the file goes to the driver's disk as
 * it's made: a headless page's own storage is memory.
 */
function uploadTo(
  url: string,
): WritableStream<{ data: Uint8Array<ArrayBuffer>; position: number }> {
  return new WritableStream({
    async write({ data, position }) {
      // A Blob: Chrome uploads a typed-array body about 20 times slower (23 MB/s against 490).
      const response = await fetch(`${url}?at=${position}`, {
        method: 'PUT',
        body: new Blob([data]),
      })
      if (!response.ok) throw new Error(`Writing the render's output failed: ${response.status}`)
    },
  })
}

/** Formats the driver can encode from as they are; any other is copied out as RGBA. */
const RAW_FORMATS = new Set<VideoPixelFormat>(['I420', 'RGBA', 'RGBX', 'BGRA', 'BGRX'])
/** Frames sent at once: measured on 1080p, one moves 90 fps, four 150, and eight keep up with the render. */
const FRAMES_IN_FLIGHT = 8

/**
 * Bytes one upload worker sends before it's retired. Each frame goes up as a
 * Blob, the only body Chrome uploads fast (an ArrayBuffer moves 20 MB/s),
 * and a Blob's bytes stay in Chrome's blob storage until its wrapper is
 * collected, which a worker that barely allocates rarely does. In a headless
 * context that storage is memory only, and when it filled, a long 4K render
 * failed "Failed to fetch". Ending the worker frees every Blob it made.
 */
const WORKER_BYTES = 256 * 1024 * 1024

interface UploadWorker {
  worker: Worker
  sent: number
  pending: Set<number>
  retired: boolean
}

/**
 * Sends each video frame's pixels to the driver's harness server, which
 * hands them to its encoder in index order. A frame is copied out before
 * `write` resolves, so the renderer may close it; a worker uploads it while
 * the next is rendered.
 */
function framesTo(url: string): ExportVideoFrameSink {
  let index = 0
  let inFlight = 0
  let failure: unknown = null
  let wake: (() => void) | null = null
  const answered = () => {
    wake?.()
    wake = null
  }
  const spawn = (): UploadWorker => {
    const upload: UploadWorker = {
      worker: new Worker(new URL('./frame-upload-worker.ts', import.meta.url), { type: 'module' }),
      sent: 0,
      pending: new Set(),
      retired: false,
    }
    upload.worker.onmessage = ({ data }: MessageEvent<{ id: number; error: string | null }>) => {
      if (data.error) failure ??= new Error(data.error)
      upload.pending.delete(data.id)
      inFlight--
      if (upload.retired && upload.pending.size === 0) upload.worker.terminate()
      answered()
    }
    upload.worker.onerror = (event) => {
      failure ??= new Error(`The frame upload worker failed: ${event.message}`)
      answered()
    }
    return upload
  }
  const retire = (upload: UploadWorker) => {
    upload.retired = true
    if (upload.pending.size === 0) upload.worker.terminate()
  }
  let current = spawn()
  const settle = async (limit: number) => {
    while (inFlight > limit && !failure) await new Promise<void>((resolve) => (wake = resolve))
    if (failure) throw failure
  }
  return {
    async write(frame) {
      await settle(FRAMES_IN_FLIGHT - 1)
      // Chrome copies out in a frame's own format, or converts to RGB only.
      const own = frame.format as VideoPixelFormat | null
      const native = own !== null && RAW_FORMATS.has(own)
      const format: VideoPixelFormat = native ? own : 'RGBA'
      const options = native ? undefined : { format }
      const bytes = new ArrayBuffer(frame.allocationSize(options))
      await frame.copyTo(bytes, options)
      if (current.sent >= WORKER_BYTES) {
        retire(current)
        current = spawn()
      }
      const { width, height } = frame.visibleRect
      const id = index++
      current.pending.add(id)
      current.sent += bytes.byteLength
      inFlight++
      const query = `n=${id}&format=${format}&width=${width}&height=${height}`
      current.worker.postMessage({ id, url: `${url}?${query}`, bytes }, [bytes])
    },
    async close() {
      try {
        await settle(0)
      } finally {
        retire(current)
      }
    },
  }
}

/**
 * `renderProject`, writing the file to `outputUrl` (the driver's
 * `createOutput`) and the video frames to `framesUrl` (its `createFrames`)
 * when given.
 */
function renderProjectTo(input: HeadlessProjectInput & { outputUrl?: string; framesUrl?: string }) {
  const { outputUrl, framesUrl, ...rest } = input
  return renderProject({
    ...rest,
    ...(outputUrl ? { output: uploadTo(outputUrl) } : {}),
    ...(framesUrl ? { videoFrames: framesTo(framesUrl) } : {}),
  })
}

let lostReason: string | null = null
const watched = new WeakSet<GPUDevice>()

/** Notes when the device renders lose it: a GPU process crash or a driver reset. */
function watchForLoss(device: GPUDevice) {
  if (watched.has(device)) return
  watched.add(device)
  void device.lost.then((info) => {
    if (info.reason !== 'destroyed') lostReason ??= info.message || 'the GPU device was lost'
  })
}

/**
 * Why the page's WebGPU device was lost, or null. A render failing after a
 * loss is the machine's failure, not the project's: the driver retries it in
 * a fresh browser.
 */
function gpuLost(): string | null {
  return lostReason
}

/** What this renderer can do, for the driver's capabilities and health. */
function describe() {
  return {
    sdkVersion: SDK_VERSION,
    schemaVersions: { ...SCHEMA_VERSIONS },
    operations: editOperationNames(),
    extensions: extensions.list().map((extension) => extension.id),
  }
}

/**
 * The WebGPU device effects and transitions render with, as the engine judges
 * it: whether it rasterizes on the CPU (`software`), where frames are composed
 * on a 2D canvas instead, and how its output reaches the frame, drawn from a
 * WebGPU `canvas` or read back through a buffer (`readback`).
 */
async function gpu() {
  const device = await EffectsPipeline.requestCachedDevice()
  if (!device) return { available: false as const }
  watchForLoss(device)
  const { vendor, architecture, description } = device.adapterInfo
  const output = gpuReadbackActive() ? ('readback' as const) : ('canvas' as const)
  const software = isSoftwareAdapter(device.adapterInfo)
  return { available: true as const, vendor, architecture, description, software, output }
}

interface EmbeddableCutHeadlessApi {
  ready: true
  renderTimeline: typeof renderTimeline
  renderProject: typeof renderProjectTo
  renderFrame: typeof renderFrame
  dumpLayout: typeof dumpLayout
  editProject: typeof editProject
  normalizeProject: typeof normalizeProjectForHeadless
  probeMedia: typeof probeMedia
  probeDecodability: typeof probeDecodability
  getSupportedCodecs: typeof getSupportedCodecs
  createProject: typeof createProjectForHeadless
  installExtensions: typeof installExtensions
  readDocument: typeof readDocument
  describe: typeof describe
  gpu: typeof gpu
  gpuLost: typeof gpuLost
}

declare global {
  interface Window {
    embeddablecut: EmbeddableCutHeadlessApi
  }
}

window.embeddablecut = {
  ready: true,
  renderTimeline,
  renderProject: renderProjectTo,
  renderFrame,
  dumpLayout,
  editProject,
  normalizeProject: normalizeProjectForHeadless,
  probeMedia,
  probeDecodability,
  getSupportedCodecs,
  createProject: createProjectForHeadless,
  installExtensions,
  readDocument,
  describe,
  gpu,
  gpuLost,
}
log.info('Headless harness ready')

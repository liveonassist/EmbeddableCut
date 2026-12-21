/**
 * Web Worker for background mediabunny decoder pre-seeking.
 *
 * Decodes video frames off the main thread so pre-seeking occluded
 * variable-speed clips doesn't block the render loop's rAF callbacks.
 * Returns decoded ImageBitmaps that the render loop can draw directly.
 */

import type { NetworkRead } from '@/infrastructure/remote-media/network-scheduler'
import {
  createMediabunnyInputSource,
  MEDIA_INPUT_FORMAT_OPTIONS,
} from '@/infrastructure/browser/mediabunny-input-source'
import { getMediaTimeOrigin } from '@/infrastructure/browser/media-time-origin'
import type { ObjectUrlSourceMetadata } from '@/infrastructure/browser/object-url-registry'
import { nearestKeyframeBefore } from '@/shared/utils/mp4-keyframe-parser'

const TIMESTAMP_EPSILON = 1e-4
const LOOKAHEAD_TOLERANCE_SECONDS = 0.05
const FORWARD_JUMP_RESTART_SECONDS = 3.0
const MAX_EXTRACTORS_PER_WORKER = 8
const MAX_ACTIVE_PREVIEW_EXTRACTORS = 2
/** An open stream holds its decoder and the frames it decoded ahead until it's closed. */
const IDLE_STREAM_CLOSE_MS = 3000
const ACTIVE_PREVIEW_CANCELLED = Symbol('active-preview-cancelled')
/** Per source, the generation below which held-scrub reads are cancelled. */
const activePreviewCancelBeforeBySrc = new Map<string, number>()

/**
 * Per-source keyframe index, received from the main thread or extracted here. It
 * outlives the source's extractor: the main thread sends it once, and says when to
 * drop it.
 */
const keyframeIndexBySrc = new Map<string, number[]>()

// Lazy-load mediabunny (same pattern as filmstrip and proxy workers)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mb: any = null
async function getMediabunny() {
  if (!mb) mb = await import('mediabunny')
  return mb
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WorkerSample = any

interface ExtractorState {
  src: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sink: any
  canvas: OffscreenCanvas
  ctx: OffscreenCanvasRenderingContext2D
  sampleIterator: AsyncGenerator<WorkerSample, void, unknown> | null
  currentSample: WorkerSample | null
  nextSample: WorkerSample | null
  iteratorDone: boolean
  /** The file time the stream was opened at, where it stands until it yields. */
  streamStart: number
  cachedVideoFrame: VideoFrame | null
  cachedVideoFrameSample: WorkerSample | null
  drawLock: Promise<void> | null
  /** Reads running or waiting on the stream, which the idle close leaves alone. */
  reads: number
  idleTimer: ReturnType<typeof setTimeout> | null
  /** The file timestamp of source time 0: requests arrive in source time. */
  origin: number
  /** The track to index the keyframes of, until that starts or where it isn't worth it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  unindexedTrack: any
}

const extractors = new Map<string, ExtractorState>()
const initPromises = new Map<string, Promise<ExtractorState | null>>()
const sourceReads = new Map<string, NetworkRead>()

interface WorkerSourceOptions {
  blob?: Blob
  sourceMetadata?: ObjectUrlSourceMetadata
  activePreview?: boolean
}

/**
 * How to decode what's being previewed: in hardware where this computer can. Preferring it where
 * it can't is an error on every decode, not a fallback to software. Not `optimizeForLatency`:
 * the held-scrub stream decodes ahead of its reader, and a software decoder that gives up frame
 * threading for latency decoded a restart's run from the keyframe 3 to 6 times slower.
 */
async function activePreviewDecoding(videoTrack: {
  getDecoderConfig?: () => Promise<VideoDecoderConfig | null>
}): Promise<{ hardwareAcceleration?: HardwareAcceleration }> {
  const preferred = { hardwareAcceleration: 'prefer-hardware' } as const
  let codec = 'unknown'
  try {
    const config = await videoTrack.getDecoderConfig?.()
    if (config) codec = config.codec
    if (config && (await VideoDecoder.isConfigSupported({ ...config, ...preferred })).supported) {
      postDecoderChoice(codec, true)
      return preferred
    }
  } catch {
    // Not a config WebCodecs knows, as for codecs with a decoder of their own.
  }
  postDecoderChoice(codec, false)
  return {}
}

/** EmbeddableCut: tells the page's GPU telemetry how a preview decoder was opened. */
function postDecoderChoice(codec: string, hardware: boolean): void {
  self.postMessage({ type: 'decoder_choice', codec, hardware })
}

async function getExtractor(
  src: string,
  options?: WorkerSourceOptions,
): Promise<ExtractorState | null> {
  // EmbeddableCut: a source outlives the request that opened it, so each
  // request sets what its reads are for: the frame being previewed, or one ahead of playback.
  let read = sourceReads.get(src)
  if (!read) {
    read = { purpose: 'playback' }
    sourceReads.set(src, read)
  }
  read.purpose = options?.activePreview ? 'preview' : 'playback'
  const existing = extractors.get(src)
  if (existing) {
    touchExtractor(src, existing)
    if (options?.activePreview) {
      pruneOldExtractors(src, MAX_ACTIVE_PREVIEW_EXTRACTORS)
    }
    return existing
  }

  const inflight = initPromises.get(src)
  if (inflight) return inflight

  const promise = (async () => {
    const initStartedAt = performance.now()
    const mediabunny = await getMediabunny()
    const source = createMediabunnyInputSource(mediabunny, src, {
      read,
      metadata: options?.sourceMetadata,
      fallbackBlob: options?.blob,
    })
    const input = new mediabunny.Input({
      formats: mediabunny.ALL_FORMATS,
      formatOptions: MEDIA_INPUT_FORMAT_OPTIONS,
      source,
    })

    self.postMessage({ type: 'debug', step: 'init_started' })

    try {
      const videoTrack = await input.getPrimaryVideoTrack()
      if (!videoTrack) {
        input.dispose?.()
        return null
      }

      if (typeof videoTrack.canDecode === 'function' && !(await videoTrack.canDecode())) {
        input.dispose?.()
        return null
      }

      const origin = await getMediaTimeOrigin(input)

      // Only an MP4's index is free: walking a remote HLS stream's (or MPEG-TS
      // file's) key packets would download all of it.
      const indexable =
        !/^https?:/.test(src) || (await input.getFormat()) instanceof mediabunny.IsobmffInputFormat

      const sink = new mediabunny.VideoSampleSink(
        videoTrack,
        options?.activePreview ? await activePreviewDecoding(videoTrack) : undefined,
      )
      const canvas = new OffscreenCanvas(1, 1)
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        input.dispose?.()
        return null
      }

      self.postMessage({ type: 'debug', step: 'init_complete' })
      if (options?.activePreview) {
        self.postMessage({
          type: 'debug',
          step: 'active_init_complete',
          ms: performance.now() - initStartedAt,
        })
      }

      const state: ExtractorState = {
        src,
        input,
        sink,
        canvas,
        ctx,
        sampleIterator: null,
        currentSample: null,
        nextSample: null,
        iteratorDone: false,
        streamStart: 0,
        cachedVideoFrame: null,
        cachedVideoFrameSample: null,
        drawLock: null,
        reads: 0,
        idleTimer: null,
        origin,
        unindexedTrack: indexable ? videoTrack : null,
      }
      extractors.set(src, state)
      pruneOldExtractors(
        src,
        options?.activePreview ? MAX_ACTIVE_PREVIEW_EXTRACTORS : MAX_EXTRACTORS_PER_WORKER,
      )
      if (options?.activePreview) {
        self.postMessage({
          type: 'debug',
          step: 'active_extractors',
          count: extractors.size,
        })
      }
      return state
    } catch (error) {
      input.dispose?.()
      throw error
    }
  })()

  initPromises.set(src, promise)
  try {
    return await promise
  } finally {
    initPromises.delete(src)
  }
}

/**
 * Lazy-extract a keyframe index for a source that arrived without one. The main
 * thread persists it for other preview/proxy consumers; the VideoSampleSink
 * range path performs its own verified keyframe lookup. Most containers have to
 * be read end to end for it, so it waits for the source's first frame.
 */
async function extractKeyframeIndex(state: ExtractorState): Promise<void> {
  const { src, origin, unindexedTrack } = state
  state.unindexedTrack = null
  if (!unindexedTrack || keyframeIndexBySrc.has(src)) return
  try {
    const { EncodedPacketSink } = await getMediabunny()
    const eps = new EncodedPacketSink(unindexedTrack)
    const kfTimestamps: number[] = []
    const metadataOpts = { metadataOnly: true } as const
    let pkt = await eps.getFirstKeyPacket(metadataOpts)
    while (pkt) {
      kfTimestamps.push(pkt.timestamp - origin)
      pkt = await eps.getNextKeyPacket(pkt, metadataOpts)
    }
    eps.dispose?.()
    if (kfTimestamps.length > 0) {
      keyframeIndexBySrc.set(src, kfTimestamps)
      self.postMessage({
        type: 'keyframes_extracted',
        src,
        keyframeTimestamps: kfTimestamps,
      })
    }
  } catch {
    // Non-fatal — falls back to fixed 1s backtrack
  }
}

function touchExtractor(src: string, state: ExtractorState): void {
  extractors.delete(src)
  extractors.set(src, state)
}

function disposeExtractorState(state: ExtractorState): void {
  if (state.idleTimer !== null) clearTimeout(state.idleTimer)
  closeStreamState(state)
  try {
    state.input.dispose?.()
  } catch {
    // Ignore dispose errors.
  }
}

function pruneOldExtractors(activeSrc: string, maxExtractors = MAX_EXTRACTORS_PER_WORKER): void {
  while (extractors.size > maxExtractors) {
    const oldestSrc = extractors.keys().next().value as string | undefined
    if (!oldestSrc) return
    if (oldestSrc === activeSrc) {
      const activeState = extractors.get(oldestSrc)
      if (!activeState) return
      touchExtractor(oldestSrc, activeState)
      continue
    }

    const oldest = extractors.get(oldestSrc)
    extractors.delete(oldestSrc)
    if (oldest) {
      disposeExtractorState(oldest)
    }
  }
}

function closeSample(sample: WorkerSample | null): void {
  if (!sample || typeof sample.close !== 'function') return
  try {
    sample.close()
  } catch {
    // Ignore close errors.
  }
}

function closeCachedVideoFrame(state: ExtractorState): void {
  if (!state.cachedVideoFrame) return
  try {
    state.cachedVideoFrame.close()
  } catch {
    // Ignore close errors.
  }
  state.cachedVideoFrame = null
  state.cachedVideoFrameSample = null
}

function closeStreamState(state: ExtractorState): void {
  if (state.sampleIterator) {
    void state.sampleIterator.return?.()
  }
  state.sampleIterator = null
  state.iteratorDone = true
  closeCachedVideoFrame(state)
  closeSample(state.currentSample)
  closeSample(state.nextSample)
  state.currentSample = null
  state.nextSample = null
}

function resetSampleIterator(state: ExtractorState, startTimestamp: number): void {
  closeStreamState(state)
  // MediaBunny already locates and verifies the preceding key packet before
  // decoding a range. Starting at the requested presentation timestamp keeps
  // that necessary GOP decode inside the sink without yielding a keyframe-to-
  // target runway that this worker would only close and discard.
  state.sampleIterator = state.sink.samples(
    Math.max(0, startTimestamp),
    Infinity,
  ) as AsyncGenerator<WorkerSample, void, unknown>
  state.iteratorDone = false
  state.streamStart = startTimestamp
}

/**
 * Whether reading on from where the stream stands reaches `timestamp` (file
 * time) no later than a restart would. A restart decodes from the keyframe at
 * or before the target, so reading on wins until it would cross that keyframe.
 */
function canReadOnTo(state: ExtractorState, timestamp: number): boolean {
  if (!state.sampleIterator) return false
  if (currentSampleCoversTimestamp(state, timestamp)) return true
  const position = state.currentSample?.timestamp ?? state.streamStart
  if (timestamp + TIMESTAMP_EPSILON < position) return false
  const keyframes = keyframeIndexBySrc.get(state.src)
  if (!keyframes?.length) return timestamp - position <= FORWARD_JUMP_RESTART_SECONDS
  const keyframe = nearestKeyframeBefore(keyframes, timestamp - state.origin)
  return keyframe === null || keyframe + state.origin <= position + TIMESTAMP_EPSILON
}

async function peekNextSample(state: ExtractorState): Promise<WorkerSample | null> {
  if (state.nextSample) {
    return state.nextSample
  }
  if (!state.sampleIterator || state.iteratorDone) {
    return null
  }

  const iterator = state.sampleIterator
  const nextResult = await iterator.next()
  if (iterator !== state.sampleIterator) {
    if (!nextResult.done) closeSample(nextResult.value)
    return null
  }
  if (nextResult.done) {
    state.iteratorDone = true
    return null
  }

  state.nextSample = nextResult.value
  return state.nextSample
}

async function ensureSampleForTimestamp(
  state: ExtractorState,
  timestamp: number,
  shouldContinue?: () => boolean,
): Promise<void> {
  if (shouldContinue && !shouldContinue()) throw ACTIVE_PREVIEW_CANCELLED
  if (!canReadOnTo(state, timestamp)) {
    resetSampleIterator(state, timestamp)
  }

  while (true) {
    if (shouldContinue && !shouldContinue()) throw ACTIVE_PREVIEW_CANCELLED
    const candidate = await peekNextSample(state)
    if (shouldContinue && !shouldContinue()) throw ACTIVE_PREVIEW_CANCELLED
    if (!candidate) break

    if (candidate.timestamp <= timestamp + TIMESTAMP_EPSILON) {
      closeCachedVideoFrame(state)
      closeSample(state.currentSample)
      state.currentSample = candidate
      state.nextSample = null
      continue
    }

    if (!state.currentSample && candidate.timestamp - timestamp <= LOOKAHEAD_TOLERANCE_SECONDS) {
      state.currentSample = candidate
      state.nextSample = null
    }
    break
  }
}

function currentSampleCoversTimestamp(state: ExtractorState, timestamp: number): boolean {
  const sample = state.currentSample as { timestamp?: number; duration?: number } | null
  if (!sample || typeof sample.timestamp !== 'number') {
    return false
  }

  if (sample.timestamp > timestamp + TIMESTAMP_EPSILON) {
    return false
  }

  if (
    typeof sample.duration !== 'number' ||
    !Number.isFinite(sample.duration) ||
    sample.duration <= 0
  ) {
    return true
  }

  return sample.timestamp + sample.duration >= timestamp - TIMESTAMP_EPSILON
}

function getSampleDisplaySize(sample: WorkerSample): { width: number; height: number } | null {
  const width = Number(sample?.displayWidth ?? 0)
  const height = Number(sample?.displayHeight ?? 0)
  if (Number.isFinite(width) && Number.isFinite(height) && width >= 1 && height >= 1) {
    return { width: Math.round(width), height: Math.round(height) }
  }

  const videoFrame =
    typeof sample?.toVideoFrame === 'function' ? sample.toVideoFrame() : (sample?.frame ?? null)
  if (!videoFrame) {
    return null
  }

  try {
    const fallbackWidth = Number(videoFrame.displayWidth ?? videoFrame.width ?? 0)
    const fallbackHeight = Number(videoFrame.displayHeight ?? videoFrame.height ?? 0)
    if (
      Number.isFinite(fallbackWidth) &&
      Number.isFinite(fallbackHeight) &&
      fallbackWidth >= 1 &&
      fallbackHeight >= 1
    ) {
      return { width: Math.round(fallbackWidth), height: Math.round(fallbackHeight) }
    }
    return null
  } finally {
    try {
      videoFrame.close?.()
    } catch {
      // Ignore close errors.
    }
  }
}

function renderSampleToBitmap(
  state: ExtractorState,
  sample: WorkerSample,
  maxDimension?: number,
): ImageBitmap | null {
  const size = getSampleDisplaySize(sample)
  if (!size || typeof sample?.draw !== 'function') {
    return null
  }

  const normalizedMaxDimension =
    Number.isFinite(maxDimension) && Number(maxDimension) >= 1
      ? Math.max(1, Math.round(Number(maxDimension)))
      : null
  const scale =
    normalizedMaxDimension === null
      ? 1
      : Math.min(1, normalizedMaxDimension / Math.max(size.width, size.height))
  const outputWidth = Math.max(1, Math.round(size.width * scale))
  const outputHeight = Math.max(1, Math.round(size.height * scale))

  if (state.canvas.width !== outputWidth) state.canvas.width = outputWidth
  if (state.canvas.height !== outputHeight) state.canvas.height = outputHeight
  sample.draw(state.ctx, 0, 0, outputWidth, outputHeight)
  return state.canvas.transferToImageBitmap()
}

function renderCurrentSampleToBitmap(
  state: ExtractorState,
  maxDimension?: number,
): ImageBitmap | null {
  const sample = state.currentSample
  if (!sample) {
    return null
  }

  return renderSampleToBitmap(state, sample, maxDimension)
}

async function recoverAndPrime(
  state: ExtractorState,
  timestamp: number,
  error: unknown,
): Promise<boolean> {
  const message = error instanceof Error ? error.message : String(error)
  const looksRecoverable = /key frame|configure\(\)|flush\(\)|InvalidStateError|decode/i.test(
    message,
  )
  if (!looksRecoverable) {
    return false
  }

  try {
    resetSampleIterator(state, timestamp)
    await ensureSampleForTimestamp(state, timestamp)
    return state.currentSample !== null
  } catch {
    return false
  }
}

async function preseekWithState(
  state: ExtractorState,
  timestamp: number,
  maxDimension: number | undefined,
  shouldContinue?: () => boolean,
): Promise<ImageBitmap | null> {
  const fileTime = timestamp + state.origin
  try {
    await ensureSampleForTimestamp(state, fileTime, shouldContinue)
    if (shouldContinue && !shouldContinue()) return null
    return renderCurrentSampleToBitmap(state, maxDimension)
  } catch (error) {
    if (error === ACTIVE_PREVIEW_CANCELLED) return null
    const recovered = await recoverAndPrime(state, fileTime, error)
    if (!recovered) {
      // The failed stream reports itself done from here on, which reading on
      // from it would take for the file's end and hold its last frame.
      closeStreamState(state)
      return null
    }
    return renderCurrentSampleToBitmap(state, maxDimension)
  }
}

/**
 * Runs `read` after the reads already queued on `state`, which share its stream
 * and canvas, and closes the stream once nothing has read it for a while.
 */
function withStreamLock<T>(state: ExtractorState, read: () => Promise<T>): Promise<T> {
  state.reads += 1
  if (state.idleTimer !== null) {
    clearTimeout(state.idleTimer)
    state.idleTimer = null
  }
  const result = (state.drawLock ?? Promise.resolve()).then(read)
  const settled = result.then(
    () => undefined,
    () => undefined,
  )
  state.drawLock = settled
  void settled.then(() => {
    void extractKeyframeIndex(state)
    state.reads -= 1
    if (state.reads > 0) return
    state.idleTimer = setTimeout(() => {
      state.idleTimer = null
      if (state.reads === 0) closeStreamState(state)
    }, IDLE_STREAM_CLOSE_MS)
  })
  return result
}

async function preseek(
  src: string,
  timestamp: number,
  maxDimension: number | undefined,
  blob?: Blob,
  sourceMetadata?: ObjectUrlSourceMetadata,
  shouldContinue?: () => boolean,
): Promise<ImageBitmap | null> {
  const state = await getExtractor(src, {
    blob,
    sourceMetadata,
    activePreview: shouldContinue !== undefined,
  })
  if (!state) return null

  if (shouldContinue) {
    // A held drag mostly steps a few frames on, which the open stream decodes
    // in a frame or two where a fresh decode starts over at the keyframe. A
    // target it can't read on to ends it here, before waiting on the reads
    // ahead, which also stops the decode this target superseded.
    const fileTime = timestamp + state.origin
    if (!canReadOnTo(state, fileTime)) resetSampleIterator(state, fileTime)
    return withStreamLock(state, () =>
      shouldContinue()
        ? preseekWithState(state, timestamp, maxDimension, shouldContinue)
        : Promise.resolve(null),
    )
  }

  return withStreamLock(state, () => preseekWithState(state, timestamp, maxDimension))
}

/**
 * Batch-decode multiple timestamps for the same source using mediabunny's
 * optimized samplesAtTimestamps() pipeline. This decodes each packet at
 * most once (unlike individual getSample/preseek calls which may re-seek
 * the decoder for each timestamp).
 *
 * Timestamps MUST be sorted ascending for the optimization to apply.
 */
async function batchPreseek(
  src: string,
  timestamps: number[],
  blob?: Blob,
  sourceMetadata?: ObjectUrlSourceMetadata,
  shouldContinue: () => boolean = () => true,
  maxDimension?: number,
): Promise<Map<number, ImageBitmap>> {
  const results = new Map<number, ImageBitmap>()
  if (!shouldContinue()) return results
  const state = await getExtractor(src, { blob, sourceMetadata })
  if (!state || timestamps.length === 0 || !shouldContinue()) return results

  return withStreamLock(state, async () => {
    try {
      // samplesAtTimestamps uses an optimized pipeline that shares decoder
      // state across the batch — each packet decoded at most once.
      const iterator = state.sink.samplesAtTimestamps(
        timestamps.map((timestamp) => timestamp + state.origin),
      )
      let i = 0
      try {
        for await (const sample of iterator) {
          if (!shouldContinue()) break
          const timestamp = timestamps[i]
          i++

          if (!sample) {
            continue
          }

          try {
            // Defensive: mediabunny should yield at most one sample per requested
            // timestamp, but an over-producing iterator must not leak the extra
            // VideoSample while the stream is being torn down.
            if (timestamp === undefined) continue
            const bitmap = renderSampleToBitmap(state, sample, maxDimension)
            if (bitmap) results.set(timestamp, bitmap)
          } finally {
            sample.close?.()
          }
        }
      } finally {
        await iterator.return?.()
      }
    } catch {
      // Batch decode failed — return whatever we got
    }
    return results
  })
}

const cancelledBatchRequestIds = new Set<string>()

// Signal worker is alive.
self.postMessage({ type: 'ready' })

self.onmessage = async (event: MessageEvent) => {
  const msg = event.data

  // Eagerly load mediabunny WASM so first preseek doesn't pay the cold start
  if (msg.type === 'warmup') {
    void getMediabunny()
    return
  }

  // Register keyframe index for a source (sent once per source from main thread)
  if (msg.type === 'set_keyframes') {
    if (msg.src && Array.isArray(msg.keyframeTimestamps)) {
      keyframeIndexBySrc.set(msg.src, msg.keyframeTimestamps)
    }
    return
  }

  if (msg.type === 'release_keyframes') {
    keyframeIndexBySrc.delete(msg.src)
    return
  }

  if (msg.type === 'active_cancel') {
    const src = String(msg.src ?? '')
    if (src) {
      activePreviewCancelBeforeBySrc.set(
        src,
        Math.max(activePreviewCancelBeforeBySrc.get(src) ?? 0, Number(msg.generation) || 0),
      )
    }
    return
  }

  if (msg.type === 'batch_cancel') {
    cancelledBatchRequestIds.add(String(msg.id))
    return
  }

  // Batch preseek: decode multiple timestamps via optimized pipeline
  if (msg.type === 'batch_preseek') {
    if (msg.keyframeTimestamps && !keyframeIndexBySrc.has(msg.src)) {
      keyframeIndexBySrc.set(msg.src, msg.keyframeTimestamps)
    }
    try {
      const sorted = [...msg.timestamps].sort((a: number, b: number) => a - b)
      const requestId = String(msg.id)
      const bitmaps = await batchPreseek(
        msg.src,
        sorted,
        msg.blob,
        msg.sourceMetadata,
        () => !cancelledBatchRequestIds.has(requestId),
        msg.maxDimension,
      )
      const wasCancelled = cancelledBatchRequestIds.delete(requestId)
      const transfer: Transferable[] = []
      const entries: Array<{ timestamp: number; bitmap: ImageBitmap }> = []
      for (const [ts, bitmap] of bitmaps) {
        if (wasCancelled) {
          bitmap.close()
          continue
        }
        entries.push({ timestamp: ts, bitmap })
        transfer.push(bitmap)
      }
      self.postMessage(
        { type: 'batch_preseek_done', id: msg.id, success: !wasCancelled, entries },
        { transfer },
      )
    } catch (error) {
      cancelledBatchRequestIds.delete(String(msg.id))
      self.postMessage({
        type: 'batch_preseek_done',
        id: msg.id,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    return
  }

  if (msg.type !== 'preseek' && msg.type !== 'active_preseek') return

  const isActivePreviewRequest = msg.type === 'active_preseek'

  // Accept inline keyframe data on first preseek for a source
  if (msg.keyframeTimestamps && !keyframeIndexBySrc.has(msg.src)) {
    keyframeIndexBySrc.set(msg.src, msg.keyframeTimestamps)
  }

  try {
    const decodeStartedAt = performance.now()
    const bitmap = await preseek(
      msg.src,
      msg.timestamp,
      msg.maxDimension,
      msg.blob,
      msg.sourceMetadata,
      isActivePreviewRequest
        ? () => Number(msg.generation) >= (activePreviewCancelBeforeBySrc.get(msg.src) ?? 0)
        : undefined,
    )
    if (isActivePreviewRequest) {
      self.postMessage({
        type: 'debug',
        step: 'active_decode_complete',
        ms: performance.now() - decodeStartedAt,
      })
    }
    if (bitmap) {
      self.postMessage(
        { type: 'preseek_done', id: msg.id, success: true, timestamp: msg.timestamp, bitmap },
        { transfer: [bitmap] },
      )
    } else {
      self.postMessage({
        type: 'preseek_done',
        id: msg.id,
        success: false,
        timestamp: msg.timestamp,
      })
    }
  } catch (error) {
    self.postMessage({
      type: 'preseek_done',
      id: msg.id,
      success: false,
      timestamp: msg.timestamp,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

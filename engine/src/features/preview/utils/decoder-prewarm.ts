/**
 * Main-thread manager for the decoder prewarm Web Worker pool.
 *
 * Sends pre-seek requests to background workers that run mediabunny WASM
 * decode off the main thread. Workers return decoded ImageBitmaps that
 * the render loop can draw directly — zero main-thread WASM work.
 *
 * Pool size scales with hardware concurrency: min 3, max 6.
 * Each worker loads its own mediabunny WASM instance (~2MB), so we cap
 * at 6 to avoid excessive memory pressure. 3 covers transition pairs
 * (left + right clips) plus a spare; extra workers help when multiple
 * transitions or jump preseeks overlap.
 *
 * This eliminates the 300-500ms keyframe seek stall when occluded variable-
 * speed clips become visible mid-playback.
 */

import { createLogger } from '@/shared/logging/logger'
import {
  getObjectUrlBlob,
  getObjectUrlDirectFileMetadata,
  getObjectUrlSourceMetadata,
  isLiveObjectUrl,
} from '@/infrastructure/browser/object-url-registry'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { updateMedia } from '@/infrastructure/storage'
import {
  getKeyframeTimestamps,
  registerKeyframeIndex,
} from '@/shared/utils/keyframe-index-registry'
import { nearestKeyframeBefore } from '@/shared/utils/mp4-keyframe-parser'
import { recordGpuDecoderChoice } from '@/infrastructure/gpu-shared/gpu-status'

const log = createLogger('DecoderPrewarm')
const MAX_CACHED_BITMAPS_PER_SOURCE = 6
const MAX_CACHED_BITMAP_PIXELS_PER_SOURCE = 12_000_000
const MAX_CACHED_BITMAP_SOURCES = 4
const MAX_FALLBACK_BITMAPS_PER_SOURCE = 2
const MAX_FALLBACK_BITMAP_SOURCES = 4
const MAX_INFLIGHT_PER_WORKER = 1
const MAX_WAITING_BATCHES_PER_WORKER = 2
/** As many as a worker keeps open (`MAX_EXTRACTORS_PER_WORKER` there). */
const MAX_ASSIGNED_SOURCES_PER_WORKER = 8
const MAX_KEYFRAME_INDEXES_PER_WORKER = 64
const MAX_ACTIVE_PREVIEW_INFLIGHT = 2
const MAX_QUEUED_ACTIVE_PREVIEW_SOURCES = 2
const PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS = 1 / 240
/** Min 3 (transition pair + spare), max 6 (memory cap ~12MB WASM) */
const WORKER_POOL_SIZE = Math.max(
  3,
  Math.min(6, Math.floor((navigator.hardwareConcurrency ?? 4) / 2)),
)

export interface DecoderPrewarmMetricsSnapshot {
  requests: number
  cacheHits: number
  inflightReuses: number
  workerPosts: number
  workerSuccesses: number
  workerFailures: number
  queuedRequests: number
  supersededRequests: number
  waitRequests: number
  waitMatches: number
  waitResolved: number
  waitTimeouts: number
  cacheSources: number
  cacheBitmaps: number
  cacheSourceEvictions: number
  poolSize: number
  activeWorkerReady: boolean
  activeRequests: number
  activeCacheHits: number
  activeWorkerPosts: number
  activeCancellations: number
  activeSupersededRequests: number
  activeLookaheadPosts: number
  activeExtractorCount: number
  activeExtractorPeak: number
  activeReadyNotifications: number
  activeWorkerRestarts: number
  activeLastInitMs: number
  activeLastDecodeMs: number
  fallbackRequests: number
  fallbackCacheHits: number
  fallbackBitmaps: number
  fallbackSourceEvictions: number
  fallbackReadyNotifications: number
  exactFallbackReplacements: number
}

interface PoolWorker {
  worker: Worker
  inflightCount: number
  /** Batches for its sources that wait for it, oldest first. */
  waitingBatches: WaitingBatch[]
}

interface WaitingBatch {
  start: () => void
  drop: () => void
}

let workerPool: PoolWorker[] = []
let poolInitialized = false
let requestId = 0
const pendingRequests = new Map<
  string,
  {
    resolve: (bitmap: ImageBitmap | null) => void
  }
>()
const pendingBatchRequests = new Map<
  string,
  {
    resolve: (bitmaps: Map<number, ImageBitmap>) => void
    cancel: () => void
  }
>()

/** Cache of pre-decoded bitmaps keyed by video source URL. Multiple entries per source. */
type CachedBitmapEntry = {
  bitmap: ImageBitmap
  timestamp: number
  /** The size limit it was decoded at, which capped it where its source is larger. */
  maxDimension?: number
}
const bitmapCache = new Map<string, CachedBitmapEntry[]>()
const bitmapCacheCapacityBySrc = new Map<string, number>()
type CachedFallbackBitmapEntry = CachedBitmapEntry & { proxyTimestamp: number }
const fallbackBitmapCache = new Map<string, CachedFallbackBitmapEntry[]>()
const unavailableBlobUrls = new Set<string>()

type InflightPreseek = {
  timestamp: number
  promise: Promise<ImageBitmap | null>
  /** The preview's size limit it decodes at, when it didn't ask for its own. */
  previewLimit?: number
}

type QueuedPreseek = {
  src: string
  /** One request's timestamps, decoded together: as one batch where there are several. */
  timestamps: number[]
  resolve: (bitmaps: Map<number, ImageBitmap>) => void
  inflightEntries: InflightPreseek[]
}

export interface ActivePreviewPreseekRequest {
  src: string
  timestamp: number
  lookaheadTimestamps?: number[]
}

type ActivePreviewRequestState = {
  src: string
  timestamp: number
  lookaheadTimestamps: number[]
  promise: Promise<ImageBitmap | null>
  resolve: (bitmap: ImageBitmap | null) => void
  settled: boolean
  inflightEntry: InflightPreseek
}

type ActivePreviewInflightState = ActivePreviewRequestState & {
  id: string
  generation: number
  cancelled: boolean
}

const decoderPrewarmMetrics: DecoderPrewarmMetricsSnapshot = {
  requests: 0,
  cacheHits: 0,
  inflightReuses: 0,
  workerPosts: 0,
  workerSuccesses: 0,
  workerFailures: 0,
  queuedRequests: 0,
  supersededRequests: 0,
  waitRequests: 0,
  waitMatches: 0,
  waitResolved: 0,
  waitTimeouts: 0,
  cacheSources: 0,
  cacheBitmaps: 0,
  cacheSourceEvictions: 0,
  poolSize: 0,
  activeWorkerReady: false,
  activeRequests: 0,
  activeCacheHits: 0,
  activeWorkerPosts: 0,
  activeCancellations: 0,
  activeSupersededRequests: 0,
  activeLookaheadPosts: 0,
  activeExtractorCount: 0,
  activeExtractorPeak: 0,
  activeReadyNotifications: 0,
  activeWorkerRestarts: 0,
  activeLastInitMs: 0,
  activeLastDecodeMs: 0,
  fallbackRequests: 0,
  fallbackCacheHits: 0,
  fallbackBitmaps: 0,
  fallbackSourceEvictions: 0,
  fallbackReadyNotifications: 0,
  exactFallbackReplacements: 0,
}

/** In-flight preseek promises keyed by source URL — lets the render engine await
 *  a pending worker decode instead of falling through to a blocking main-thread decode. */
const inflightPreseekBySrc = new Map<string, InflightPreseek[]>()
/** One latest waiting request per source, capped to one queue-width per worker. */
const queuedPreseekBySrc = new Map<string, QueuedPreseek>()
let activePreviewWorker: Worker | null = null
let frameMaxDimension: number | null = null
/** Per source, the longest side its frames last showed at and the frame that showed them. */
const shownSizeBySrc = new Map<string, { size: number; frame: number }>()
const MAX_SHOWN_SOURCES = 64
/** Above the render size a source's limit rises in steps, so a push-in doesn't drop its cache every frame. */
const SHOWN_SIZE_STEP = 256
let activePreviewGeneration = 0
const activePreviewInflightById = new Map<string, ActivePreviewInflightState>()
const queuedActivePreviewRequestsBySrc = new Map<string, ActivePreviewRequestState>()
let activePreviewScrubSession = false
let latestActivePreviewTimelineFrame: number | null = null
let activePreviewRequestVersion = 0
let activePreviewSettleTimer: ReturnType<typeof setTimeout> | null = null
const latestActivePreviewTimestampsBySrc = new Map<string, number[]>()
const activePreviewReadyListeners = new Set<(src: string, timestamp: number) => void>()

// Dev: expose cache for debugging. Guard `window` — this module is also pulled
// into worker bundles (e.g. via the export deps barrel), where `window` is
// undefined and touching it throws at module-eval time.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__PREWARM_CACHE__ = bitmapCache
}

function handleWorkerMessage(worker: Worker, event: MessageEvent): void {
  const msg = event.data
  if (msg.type === 'debug') {
    if (msg.step === 'active_extractors' && Number.isFinite(msg.count)) {
      decoderPrewarmMetrics.activeExtractorCount = Math.max(0, Number(msg.count))
      decoderPrewarmMetrics.activeExtractorPeak = Math.max(
        decoderPrewarmMetrics.activeExtractorPeak,
        decoderPrewarmMetrics.activeExtractorCount,
      )
    }
    if (msg.step === 'active_init_complete' && Number.isFinite(msg.ms)) {
      decoderPrewarmMetrics.activeLastInitMs = Math.max(0, Number(msg.ms))
    }
    if (msg.step === 'active_decode_complete' && Number.isFinite(msg.ms)) {
      decoderPrewarmMetrics.activeLastDecodeMs = Math.max(0, Number(msg.ms))
    }
    return
  }
  if (msg.type === 'decoder_choice') {
    recordGpuDecoderChoice(String(msg.codec), msg.hardware === true)
    return
  }
  if (msg.type === 'keyframes_extracted') {
    // Its URL can be revoked while the worker reads the file.
    if (msg.src.startsWith('blob:') && !isLiveObjectUrl(msg.src)) {
      worker.postMessage({ type: 'release_keyframes', src: msg.src })
      return
    }
    // Worker extracted keyframes for a source that had none.
    // Register in main-thread registry for the export/edit overlay path.
    registerKeyframeIndex(msg.src, msg.keyframeTimestamps)
    noteWorkerHoldsKeyframes(worker, msg.src)
    // URL and session media have no workspace record to update.
    const source = getObjectUrlSourceMetadata(msg.src)
    if (source?.mediaId && source.storageType !== 'url' && source.storageType !== 'memory') {
      void updateMedia(source.mediaId, { keyframeTimestamps: msg.keyframeTimestamps }).catch(
        (error) => log.debug('Could not persist the keyframe index', error),
      )
    }
    return
  }
  if (msg.type === 'preseek_done') {
    const pending = pendingRequests.get(msg.id)
    if (pending) {
      pendingRequests.delete(msg.id)
      pending.resolve(msg.bitmap ?? null)
    } else {
      closeUnclaimedBitmap(msg.bitmap)
    }
  } else if (msg.type === 'batch_preseek_done') {
    const pending = pendingBatchRequests.get(msg.id)
    if (pending) {
      pendingBatchRequests.delete(msg.id)
      const results = new Map<number, ImageBitmap>()
      if (msg.success && Array.isArray(msg.entries)) {
        for (const entry of msg.entries) {
          results.set(entry.timestamp, entry.bitmap)
        }
      }
      pending.resolve(results)
    } else if (Array.isArray(msg.entries)) {
      for (const entry of msg.entries) {
        closeUnclaimedBitmap(entry?.bitmap)
      }
    }
  }
}

function closeUnclaimedBitmap(bitmap: unknown): void {
  if (!bitmap || typeof (bitmap as ImageBitmap).close !== 'function') {
    return
  }

  try {
    ;(bitmap as ImageBitmap).close()
  } catch {
    // Ignore close errors.
  }
}

function createPoolWorker(): PoolWorker | null {
  try {
    const w = new Worker(new URL('../workers/decoder-prewarm-worker.ts', import.meta.url), {
      type: 'module',
    })
    keyframeSrcsByWorker.set(w, new Set())
    w.onmessage = (event) => handleWorkerMessage(w, event)
    w.onerror = (error) => {
      log.warn('Decoder prewarm worker error', {
        message: error.message,
        filename: error.filename,
        lineno: error.lineno,
      })
    }
    w.addEventListener('messageerror', (e) => {
      log.warn('Decoder prewarm worker message error', { data: e.data })
    })
    // Eagerly load mediabunny WASM so first preseek doesn't pay cold start
    w.postMessage({ type: 'warmup' })
    return { worker: w, inflightCount: 0, waitingBatches: [] }
  } catch (error) {
    log.warn('Failed to create decoder prewarm worker', { error })
    return null
  }
}

function ensureWorkerPool(): void {
  if (poolInitialized) return
  poolInitialized = true
  log.info(`Creating decoder prewarm worker pool (size: ${WORKER_POOL_SIZE})`)
  for (let i = 0; i < WORKER_POOL_SIZE; i++) {
    const pw = createPoolWorker()
    if (pw) workerPool.push(pw)
  }
  decoderPrewarmMetrics.poolSize = workerPool.length
}

function ensureActivePreviewWorker(): Worker | null {
  if (activePreviewWorker) return activePreviewWorker
  const poolWorker = createPoolWorker()
  if (!poolWorker) return null
  activePreviewWorker = poolWorker.worker
  decoderPrewarmMetrics.activeWorkerReady = true
  return activePreviewWorker
}

/**
 * Eagerly spawn the worker pool (each worker preloads mediabunny WASM on
 * creation) so the first real preseek of a session doesn't pay worker spawn +
 * WASM load on top of the decode. Safe to call repeatedly — the pool is a
 * module singleton. Called from the preview's idle-time warmup alongside the
 * fast-scrub renderer.
 */
export function warmDecoderPrewarmWorkerPool(): void {
  if (typeof Worker === 'undefined') return
  ensureWorkerPool()
  ensureActivePreviewWorker()
}

/**
 * The longest side, in pixels, the preview shows decoded frames at: the size it
 * renders at. Frames decoded from then on are drawn, sent and cached at that
 * size rather than the source's, which for a 4K source in a 1080p preview is a
 * quarter of the pixels, and lets the per-source cache hold more than one.
 * Null decodes at the source's size. A larger size drops the frames cached
 * smaller, which would show soft.
 */
export function setPredecodedFrameMaxDimension(maxDimension: number | null): void {
  const next =
    maxDimension !== null && Number.isFinite(maxDimension) && maxDimension >= 1
      ? Math.round(maxDimension)
      : null
  if (next === frameMaxDimension) return
  const grew = frameMaxDimension !== null && (next === null || next > frameMaxDimension)
  frameMaxDimension = next
  if (!grew) return
  for (const entries of bitmapCache.values()) {
    for (const entry of entries) entry.bitmap.close()
  }
  bitmapCache.clear()
  bitmapCacheCapacityBySrc.clear()
}

/**
 * Notes that the preview shows `src` with its frame's longest side `longestSide`
 * pixels long at `frame`, in the pixels it renders. A clip zoomed in, cropped to
 * fill or pushed in shows more than the render size, and its frames are decoded
 * that large from then on, so it scrubs as sharp as it plays. Items showing one
 * source on one frame take the largest. A larger size drops the frames cached
 * at the smaller one.
 */
export function notePredecodedFrameShownSize(
  src: string,
  longestSide: number,
  frame: number,
): void {
  if (!Number.isFinite(longestSide) || longestSide <= 0) return
  const before = getPredecodedFrameMaxDimension(src)
  const previous = shownSizeBySrc.get(src)
  shownSizeBySrc.delete(src)
  shownSizeBySrc.set(src, {
    size: previous?.frame === frame ? Math.max(previous.size, longestSide) : longestSide,
    frame,
  })
  while (shownSizeBySrc.size > MAX_SHOWN_SOURCES) {
    shownSizeBySrc.delete(shownSizeBySrc.keys().next().value!)
  }
  const after = getPredecodedFrameMaxDimension(src)
  if (before === null || after === null || after <= before) return
  const entries = bitmapCache.get(src)
  if (!entries) return
  // Every frame capped below the new size goes, not only those at the size
  // before: one decoded larger since, or for reverse playback, is as soft.
  const outgrown = entries.filter((entry) => isDecodedBelow(entry, after))
  const retained = entries.filter((entry) => !outgrown.includes(entry))
  if (retained.length > 0) bitmapCache.set(src, retained)
  else bitmapCache.delete(src)
  for (const entry of outgrown) replaceOutgrownFrame(src, entry.timestamp, entry.bitmap)
}

/** Whether `limit` capped `bitmap`; one at a source's smaller size is whole. */
function isCappedAt(bitmap: ImageBitmap, limit: number): boolean {
  return Math.abs(Math.max(bitmap.width, bitmap.height) - limit) <= 1
}

/** Whether `entry` was capped below `limit`, its source's size limit now (null for none). */
function isDecodedBelow(entry: CachedBitmapEntry, limit: number | null): boolean {
  return (
    entry.maxDimension !== undefined &&
    (limit === null || entry.maxDimension < limit) &&
    isCappedAt(entry.bitmap, entry.maxDimension)
  )
}

/**
 * A frame its source now shows larger than it was decoded. A held scrub's
 * target stays shown as its fallback, which keeps the frame presented, while
 * the source's targets decode again at the new size; any other frame goes.
 * The targets go as one request, as the scheduler asks for them: one by one,
 * each would replace the last waiting for the source's worker.
 */
function replaceOutgrownFrame(src: string, timestamp: number, bitmap: ImageBitmap): boolean {
  if (!isActivePreviewSourceTarget(src, timestamp)) {
    bitmap.close()
    return false
  }
  cacheActivePreviewFallbackBitmap(src, timestamp, timestamp, bitmap)
  backgroundPreseekGroup(src, latestActivePreviewTimestampsBySrc.get(src)!)
  return true
}

/** The longest side frames of `src` are decoded at, or the render size's without one. */
export function getPredecodedFrameMaxDimension(src?: string): number | null {
  if (frameMaxDimension === null) return null
  const shown = src === undefined ? 0 : (shownSizeBySrc.get(src)?.size ?? 0)
  if (shown <= frameMaxDimension) return frameMaxDimension
  return Math.ceil(shown / SHOWN_SIZE_STEP) * SHOWN_SIZE_STEP
}

/**
 * Each source decodes on one pool worker, so it opens its demuxer and decoder
 * once and a preseek after another reads on from the same stream. Insertion
 * order is the least recently used first.
 */
const workerBySrc = new Map<string, PoolWorker>()

/** The worker `src` decodes on, assigned to the one with the fewest sources at first use. */
function getSourceWorker(src: string): PoolWorker | null {
  ensureWorkerPool()
  const assigned = workerBySrc.get(src)
  if (assigned) {
    workerBySrc.delete(src)
    workerBySrc.set(src, assigned)
    return assigned
  }
  if (workerPool.length === 0) return null
  const sourceCounts = new Map<PoolWorker, number>()
  for (const pw of workerBySrc.values()) sourceCounts.set(pw, (sourceCounts.get(pw) ?? 0) + 1)
  let best = workerPool[0]!
  for (const pw of workerPool) {
    const count = sourceCounts.get(pw) ?? 0
    const bestCount = sourceCounts.get(best) ?? 0
    if (count < bestCount || (count === bestCount && pw.inflightCount < best.inflightCount)) {
      best = pw
    }
  }
  workerBySrc.set(src, best)
  // A worker keeps a handful of sources open; one forgotten here is opened again where it's next assigned.
  while (workerBySrc.size > workerPool.length * MAX_ASSIGNED_SOURCES_PER_WORKER) {
    workerBySrc.delete(workerBySrc.keys().next().value!)
  }
  return best
}

function hasWorkerCapacity(src: string): boolean {
  const pw = getSourceWorker(src)
  return pw !== null && pw.inflightCount < MAX_INFLIGHT_PER_WORKER
}

function acquireWorker(src: string): PoolWorker | null {
  const pw = getSourceWorker(src)
  if (!pw || pw.inflightCount >= MAX_INFLIGHT_PER_WORKER) return null
  pw.inflightCount++
  return pw
}

function releaseWorker(pw: PoolWorker): void {
  pw.inflightCount = Math.max(0, pw.inflightCount - 1)
  drainQueuedPreseeks()
  if (pw.inflightCount < MAX_INFLIGHT_PER_WORKER) pw.waitingBatches.shift()?.start()
}

/** Starts a batch once its source's worker is free, or drops it as a saturated pool would. */
function waitForSourceWorker(
  src: string,
  start: () => void,
  drop: () => void,
  signal?: AbortSignal,
): void {
  const pw = getSourceWorker(src)
  if (!pw) {
    drop()
    return
  }
  const onAbort = () => {
    const index = pw.waitingBatches.indexOf(waiting)
    if (index >= 0) pw.waitingBatches.splice(index, 1)
    drop()
  }
  const waiting: WaitingBatch = {
    start: () => {
      signal?.removeEventListener('abort', onAbort)
      start()
    },
    drop: () => {
      signal?.removeEventListener('abort', onAbort)
      drop()
    },
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  pw.waitingBatches.push(waiting)
  if (pw.waitingBatches.length > MAX_WAITING_BATCHES_PER_WORKER) {
    pw.waitingBatches.shift()!.drop()
  }
}

function findClosestBitmapEntry(
  src: string,
  timestamp: number,
  toleranceSeconds: number,
  anySize: boolean,
): CachedBitmapEntry | null {
  const entries = bitmapCache.get(src)
  if (!entries || entries.length === 0) return null

  // Map insertion order is our source-level LRU. A cache hit keeps the active
  // clip resident across Edit/Color/Animate workspace switches.
  bitmapCache.delete(src)
  bitmapCache.set(src, entries)

  // Growing the limit drops the frames capped below it, but reverse playback
  // caches its own smaller ones under a limit that hasn't grown.
  const limit = getPredecodedFrameMaxDimension(src)
  let best: CachedBitmapEntry | null = null
  let bestDist = Infinity
  for (const entry of entries) {
    if (!anySize && isDecodedBelow(entry, limit)) continue
    const dist = Math.abs(entry.timestamp - timestamp)
    if (dist <= toleranceSeconds && dist < bestDist) {
      bestDist = dist
      best = entry
    }
  }

  return best
}

function findMatchingInflightPreseek(
  src: string,
  timestamp: number,
  toleranceSeconds: number,
  exclude?: InflightPreseek[],
): InflightPreseek | null {
  const entries = inflightPreseekBySrc.get(src)
  if (!entries || entries.length === 0) return null

  const limit = getPredecodedFrameMaxDimension(src)
  let best: InflightPreseek | null = null
  let bestDist = Infinity
  for (const entry of entries) {
    if (exclude?.includes(entry)) continue
    if (limit !== null && entry.previewLimit !== undefined && entry.previewLimit < limit) continue
    const dist = Math.abs(entry.timestamp - timestamp)
    if (dist <= toleranceSeconds && dist < bestDist) {
      bestDist = dist
      best = entry
    }
  }

  return best
}

function getBitmapPixelCount(bitmap: ImageBitmap): number {
  const width = Number(bitmap.width)
  const height = Number(bitmap.height)
  return Number.isFinite(width) && Number.isFinite(height) ? width * height : 0
}

function trimCachedBitmapEntries(
  src: string,
  entries: CachedBitmapEntry[],
  capacity: number,
): void {
  // The frame a held scrub waits on stays: lookahead frames cached after it,
  // two of which fill the budget at 4K, mustn't push it out.
  const targets = activePreviewScrubSession
    ? latestActivePreviewTimestampsBySrc.get(src)
    : undefined
  const isTarget = (entry: CachedBitmapEntry) =>
    targets?.some(
      (target) => Math.abs(target - entry.timestamp) <= PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
    ) ?? false
  let cachedPixels = entries.reduce((sum, entry) => sum + getBitmapPixelCount(entry.bitmap), 0)
  while (
    entries.length > capacity ||
    (entries.length > 1 && cachedPixels > MAX_CACHED_BITMAP_PIXELS_PER_SOURCE)
  ) {
    const index = entries.findIndex((entry) => !isTarget(entry))
    if (index < 0) return
    const [old] = entries.splice(index, 1)
    cachedPixels -= getBitmapPixelCount(old!.bitmap)
    old!.bitmap.close()
  }
}

function removeMatchingFallbackBitmaps(src: string, timestamp: number): void {
  const fallbackEntries = fallbackBitmapCache.get(src)
  if (!fallbackEntries) return

  const retained: CachedFallbackBitmapEntry[] = []
  for (const entry of fallbackEntries) {
    if (Math.abs(entry.timestamp - timestamp) <= PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS) {
      entry.bitmap.close()
      decoderPrewarmMetrics.exactFallbackReplacements += 1
    } else {
      retained.push(entry)
    }
  }
  if (retained.length > 0) fallbackBitmapCache.set(src, retained)
  else fallbackBitmapCache.delete(src)
}

function ensureBitmapCacheSourceCapacity(src: string): void {
  // A held scrub over more stacked sources than the cap presents only once
  // every source's target is cached, so those stay. Past the cap, they keep
  // their targets alone. Once the targets move on or the scrub ends, the next
  // frame cached, from any source, brings the cache back to the cap.
  const holdsTarget = (candidate: string) =>
    bitmapCache
      .get(candidate)!
      .some((entry) => isActivePreviewSourceTarget(candidate, entry.timestamp))
  while (
    bitmapCache.size >
    (bitmapCache.has(src) ? MAX_CACHED_BITMAP_SOURCES : MAX_CACHED_BITMAP_SOURCES - 1)
  ) {
    const oldestSrc = [...bitmapCache.keys()].find(
      (candidate) => candidate !== src && !holdsTarget(candidate),
    )
    if (!oldestSrc) {
      for (const [candidate, entries] of bitmapCache) {
        const targets = entries.filter((entry) =>
          isActivePreviewSourceTarget(candidate, entry.timestamp),
        )
        for (const entry of entries) if (!targets.includes(entry)) entry.bitmap.close()
        if (targets.length > 0) {
          bitmapCache.set(candidate, targets)
        } else {
          bitmapCache.delete(candidate)
          bitmapCacheCapacityBySrc.delete(candidate)
        }
      }
      return
    }

    const oldestEntries = bitmapCache.get(oldestSrc)
    bitmapCache.delete(oldestSrc)
    bitmapCacheCapacityBySrc.delete(oldestSrc)
    for (const entry of oldestEntries ?? []) entry.bitmap.close()
    decoderPrewarmMetrics.cacheSourceEvictions += 1
  }
}

function replaceDuplicateCachedBitmap(entries: CachedBitmapEntry[], timestamp: number): void {
  const duplicateIndex = entries.findIndex(
    (entry) => Math.abs(entry.timestamp - timestamp) <= PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
  )
  if (duplicateIndex < 0) return
  const [duplicate] = entries.splice(duplicateIndex, 1)
  duplicate?.bitmap.close()
}

/** Caches a decoded frame, and returns whether it kept it; one it didn't keep is closed. */
function cachePredecodedBitmap(
  src: string,
  timestamp: number,
  bitmap: ImageBitmap,
  requestedCapacity = MAX_CACHED_BITMAPS_PER_SOURCE,
  previewLimit?: number,
  maxDimension = previewLimit,
): boolean {
  // Decoded at a limit the source outgrew while it was in flight.
  const limit = getPredecodedFrameMaxDimension(src)
  if (
    previewLimit !== undefined &&
    limit !== null &&
    previewLimit < limit &&
    isCappedAt(bitmap, previewLimit)
  ) {
    return replaceOutgrownFrame(src, timestamp, bitmap)
  }
  ensureBitmapCacheSourceCapacity(src)
  const pastCap =
    bitmapCache.size > MAX_CACHED_BITMAP_SOURCES ||
    (bitmapCache.size === MAX_CACHED_BITMAP_SOURCES && !bitmapCache.has(src))
  if (pastCap && !isActivePreviewSourceTarget(src, timestamp)) {
    bitmap.close()
    return false
  }

  const capacity = Math.max(
    MAX_CACHED_BITMAPS_PER_SOURCE,
    Math.round(requestedCapacity),
    bitmapCacheCapacityBySrc.get(src) ?? 0,
  )
  bitmapCacheCapacityBySrc.set(src, capacity)
  const entries = bitmapCache.get(src) ?? []
  replaceDuplicateCachedBitmap(entries, timestamp)
  const entry: CachedBitmapEntry = { bitmap, timestamp, maxDimension }
  entries.push(entry)
  trimCachedBitmapEntries(src, entries, capacity)
  bitmapCache.delete(src)
  bitmapCache.set(src, entries)
  removeMatchingFallbackBitmaps(src, timestamp)
  const activeTargets = latestActivePreviewTimestampsBySrc.get(src)
  if (
    activePreviewScrubSession &&
    activeTargets?.some(
      (target) => Math.abs(target - timestamp) <= PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
    )
  ) {
    decoderPrewarmMetrics.activeReadyNotifications += 1
    for (const listener of activePreviewReadyListeners) listener(src, timestamp)
  }
  return entries.includes(entry)
}

export function cacheActivePreviewFallbackBitmap(
  src: string,
  timestamp: number,
  proxyTimestamp: number,
  bitmap: ImageBitmap,
): void {
  decoderPrewarmMetrics.fallbackRequests += 1
  // A held scrub's target keeps its fallback until its own frame replaces it:
  // with neither, the frame can't be presented until the next seek.
  const holdsTarget = (candidate: string) =>
    fallbackBitmapCache
      .get(candidate)!
      .some((entry) => isActivePreviewSourceTarget(candidate, entry.timestamp))
  if (!fallbackBitmapCache.has(src) && fallbackBitmapCache.size >= MAX_FALLBACK_BITMAP_SOURCES) {
    const oldestSrc = [...fallbackBitmapCache.keys()].find((candidate) => !holdsTarget(candidate))
    if (oldestSrc) {
      const oldestEntries = fallbackBitmapCache.get(oldestSrc)
      fallbackBitmapCache.delete(oldestSrc)
      for (const entry of oldestEntries ?? []) entry.bitmap.close()
      decoderPrewarmMetrics.fallbackSourceEvictions += 1
    }
  }

  const entries = fallbackBitmapCache.get(src) ?? []
  const duplicateIndex = entries.findIndex(
    (entry) => Math.abs(entry.timestamp - timestamp) <= PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
  )
  if (duplicateIndex >= 0) entries.splice(duplicateIndex, 1)[0]?.bitmap.close()
  entries.push({ bitmap, timestamp, proxyTimestamp })
  while (entries.length > MAX_FALLBACK_BITMAPS_PER_SOURCE) {
    const index = entries.findIndex((entry) => !isActivePreviewSourceTarget(src, entry.timestamp))
    if (index < 0) break
    entries.splice(index, 1)[0]!.bitmap.close()
  }
  fallbackBitmapCache.delete(src)
  fallbackBitmapCache.set(src, entries)

  const activeTargets = latestActivePreviewTimestampsBySrc.get(src)
  if (
    activePreviewScrubSession &&
    activeTargets?.some(
      (target) => Math.abs(target - timestamp) <= PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
    )
  ) {
    decoderPrewarmMetrics.fallbackReadyNotifications += 1
    for (const listener of activePreviewReadyListeners) listener(src, timestamp)
  }
}

export function getCachedActivePreviewFallbackBitmap(
  src: string,
  timestamp: number,
  toleranceSeconds = PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
): ImageBitmap | null {
  const entries = fallbackBitmapCache.get(src)
  if (!entries || entries.length === 0) return null
  fallbackBitmapCache.delete(src)
  fallbackBitmapCache.set(src, entries)
  let best: CachedFallbackBitmapEntry | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const entry of entries) {
    const distance = Math.abs(entry.timestamp - timestamp)
    if (distance <= toleranceSeconds && distance < bestDistance) {
      best = entry
      bestDistance = distance
    }
  }
  if (best) decoderPrewarmMetrics.fallbackCacheHits += 1
  return best?.bitmap ?? null
}

function addInflightPreseek(src: string, entry: InflightPreseek): void {
  const entries = inflightPreseekBySrc.get(src) ?? []
  entries.push(entry)
  inflightPreseekBySrc.set(src, entries)
}

function removeInflightPreseek(src: string, entry: InflightPreseek): void {
  const entries = inflightPreseekBySrc.get(src)
  if (!entries || entries.length === 0) return

  const filtered = entries.filter((candidate) => candidate !== entry)
  if (filtered.length === 0) {
    inflightPreseekBySrc.delete(src)
    return
  }

  inflightPreseekBySrc.set(src, filtered)
}

/** Queues the timestamps of one request as its source's latest, resolving each one's frame. */
function queueLatestPreseeks(
  src: string,
  timestamps: number[],
): Array<Promise<ImageBitmap | null>> {
  let resolve!: (bitmaps: Map<number, ImageBitmap>) => void
  const promise = new Promise<Map<number, ImageBitmap>>((resolvePromise) => {
    resolve = resolvePromise
  })
  const inflightEntries = timestamps.map((timestamp): InflightPreseek => ({
    timestamp,
    promise: promise.then((bitmaps) => bitmaps.get(timestamp) ?? null),
  }))

  const existing = queuedPreseekBySrc.get(src)
  if (existing) {
    queuedPreseekBySrc.delete(src)
    for (const entry of existing.inflightEntries) removeInflightPreseek(src, entry)
    decoderPrewarmMetrics.supersededRequests += 1
    // Duplicate consumers may be waiting on the old queued promise. Forward
    // them to the replacement decode instead of resolving a transient blank.
    void promise.then((bitmaps) => {
      const replacement = bitmaps.values().next().value
      const forwarded = new Map<number, ImageBitmap>()
      for (const timestamp of existing.timestamps) {
        const bitmap = bitmaps.get(timestamp) ?? replacement
        if (bitmap) forwarded.set(timestamp, bitmap)
      }
      existing.resolve(forwarded)
    })
  }

  const maxQueuedPreseeks = Math.max(1, workerPool.length)
  if (queuedPreseekBySrc.size >= maxQueuedPreseeks) {
    const oldest = queuedPreseekBySrc.values().next().value as QueuedPreseek | undefined
    if (oldest) {
      queuedPreseekBySrc.delete(oldest.src)
      for (const entry of oldest.inflightEntries) removeInflightPreseek(oldest.src, entry)
      decoderPrewarmMetrics.supersededRequests += 1
      oldest.resolve(new Map())
    }
  }

  queuedPreseekBySrc.set(src, { src, timestamps, resolve, inflightEntries })
  for (const entry of inflightEntries) addInflightPreseek(src, entry)
  decoderPrewarmMetrics.queuedRequests += 1
  void promise.finally(() => {
    for (const entry of inflightEntries) removeInflightPreseek(src, entry)
  })
  return inflightEntries.map((entry) => entry.promise)
}

function drainQueuedPreseeks(): void {
  for (const queued of [...queuedPreseekBySrc.values()]) {
    if (!hasWorkerCapacity(queued.src)) continue
    queuedPreseekBySrc.delete(queued.src)
    // Avoid matching the queued promise against itself when the real worker
    // request starts. Other same-source in-flight work remains reusable.
    for (const entry of queued.inflightEntries) removeInflightPreseek(queued.src, entry)
    const [timestamp] = queued.timestamps
    // The worker is free, so a batch starts at once rather than waiting where lookahead does.
    const decoded =
      queued.timestamps.length > 1
        ? backgroundBatchPreseek(queued.src, queued.timestamps)
        : startBackgroundPreseek(queued.src, timestamp!, false).then(
            (bitmap) => new Map<number, ImageBitmap>(bitmap ? [[timestamp!, bitmap]] : []),
          )
    void decoded.then(queued.resolve, () => {
      queued.resolve(new Map())
    })
  }
}

/**
 * Pre-decode a video frame in a background Web Worker.
 * Returns the decoded ImageBitmap or null on failure.
 * The bitmap is also cached by source URL for the render loop to use.
 */
/** Cache of fetched blobs to avoid re-fetching for the same source. */
const blobByUrl = new Map<string, Blob>()

/** The sources whose keyframe index each worker holds, least recently used first. */
const keyframeSrcsByWorker = new Map<Worker, Set<string>>()

function noteWorkerHoldsKeyframes(worker: Worker, src: string): void {
  const held = keyframeSrcsByWorker.get(worker)
  if (!held) return
  held.delete(src)
  held.add(src)
  // Remote and proxy URLs go without a revocation notice, so only this drops their indexes.
  if (held.size > MAX_KEYFRAME_INDEXES_PER_WORKER) {
    releaseWorkerKeyframes(worker, held.keys().next().value!)
  }
}

function releaseWorkerKeyframes(worker: Worker, src: string): void {
  if (keyframeSrcsByWorker.get(worker)?.delete(src)) {
    worker.postMessage({ type: 'release_keyframes', src })
  }
}

/**
 * The keyframe index to post to `worker` with a request for `src`, if it doesn't
 * hold it yet. Without it the worker reads the whole file for its own.
 */
function takeKeyframesForWorker(worker: Worker, src: string): number[] | undefined {
  const held = keyframeSrcsByWorker.get(worker)?.has(src)
  const keyframeTimestamps = held ? undefined : getKeyframeTimestamps(src)
  if (held || keyframeTimestamps) noteWorkerHoldsKeyframes(worker, src)
  return keyframeTimestamps
}

// A revoked blob URL can never be drawn or fetched again, and re-resolving the
// same media mints a new URL — so every cache entry keyed by the old URL is
// unreachable. Drop it (and its bitmaps) instead of retaining the Blob for the
// lifetime of the session.
blobUrlManager.onRevoke((url) => {
  const hadBlob = blobByUrl.delete(url)
  const hadBitmap = bitmapCache.has(url) || fallbackBitmapCache.has(url)
  unavailableBlobUrls.delete(url)
  for (const worker of keyframeSrcsByWorker.keys()) releaseWorkerKeyframes(worker, url)
  if (hadBlob || hadBitmap) {
    clearPredecodedCache(url)
  }
})

function getDirectSourceMetadata(src: string) {
  return getObjectUrlDirectFileMetadata(src) ?? undefined
}

function getKnownBlobForUrl(src: string): Blob | null {
  const cachedBlob = blobByUrl.get(src)
  if (cachedBlob) {
    unavailableBlobUrls.delete(src)
    return cachedBlob
  }

  const registeredBlob = getObjectUrlBlob(src)
  if (!registeredBlob) {
    return null
  }

  blobByUrl.set(src, registeredBlob)
  unavailableBlobUrls.delete(src)
  return registeredBlob
}

async function resolveBlobForUrl(src: string): Promise<Blob | null> {
  const knownBlob = getKnownBlobForUrl(src)
  if (knownBlob) {
    return knownBlob
  }
  if (!src.startsWith('blob:') || unavailableBlobUrls.has(src)) {
    return null
  }

  // If the URL is a `blob:` URL but not registered with blobUrlManager /
  // object-url-registry, it is structurally unreachable from our JS:
  // `blobUrlManager.acquire()` is the only place we create blob URLs, and
  // it registers every one. Calling `fetch(src)` on an unregistered URL
  // would always fail with ERR_FILE_NOT_FOUND — and Chrome logs that
  // network failure to DevTools *before* our .catch runs, producing a
  // red console line we cannot suppress.
  //
  // This case is almost always a false positive: a timeline item briefly
  // holding a stale `src` from a previous render cycle. The next render
  // pass rebinds to a fresh URL, and prewarm retries then. True "media
  // missing" failures surface on the real playback path via
  // `<video>.onerror`, which knows the mediaId and can present a proper
  // relink / error UI — prewarm is not the right layer to detect them.
  //
  // Track the URL in `unavailableBlobUrls` so we don't re-check the
  // registry repeatedly in the same session for a known-stale URL.
  unavailableBlobUrls.add(src)
  return null
}

function createActivePreviewRequestState({
  src,
  timestamp,
  lookaheadTimestamps = [],
}: ActivePreviewPreseekRequest): ActivePreviewRequestState {
  let resolve!: (bitmap: ImageBitmap | null) => void
  const promise = new Promise<ImageBitmap | null>((resolvePromise) => {
    resolve = resolvePromise
  })
  const state: ActivePreviewRequestState = {
    src,
    timestamp,
    lookaheadTimestamps: [...new Set(lookaheadTimestamps)]
      .filter(
        (candidate) =>
          Number.isFinite(candidate) &&
          candidate >= 0 &&
          Math.abs(candidate - timestamp) > PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
      )
      .slice(0, 3),
    promise,
    resolve,
    settled: false,
    inflightEntry: { timestamp, promise },
  }
  addInflightPreseek(src, state.inflightEntry)
  return state
}

function settleActivePreviewRequest(
  request: ActivePreviewRequestState,
  bitmap: ImageBitmap | null,
): void {
  if (request.settled) return
  request.settled = true
  removeInflightPreseek(request.src, request.inflightEntry)
  request.resolve(bitmap)
}

/**
 * Whether the held-scrub worker's open stream reaches `timestamp` by reading on
 * from `target`: it's ahead in the same group of pictures. Decoding it again in
 * the pool, from that keyframe, only competes with the stream.
 */
function isOnActiveStream(src: string, target: number, timestamp: number): boolean {
  if (timestamp <= target) return false
  const keyframes = getKeyframeTimestamps(src)
  if (!keyframes?.length) return false
  return nearestKeyframeBefore(keyframes, timestamp) === nearestKeyframeBefore(keyframes, target)
}

function scheduleMissingActivePreviewLookahead(
  src: string,
  target: number,
  timestamps: number[],
): void {
  const missing = timestamps.filter(
    (timestamp) =>
      !isOnActiveStream(src, target, timestamp) &&
      !getCachedPredecodedBitmap(src, timestamp, PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS),
  )
  if (missing.length === 0) return
  decoderPrewarmMetrics.activeLookaheadPosts += 1
  void backgroundBatchPreseek(src, missing)
}

function drainQueuedActivePreviewRequests(): void {
  while (
    activePreviewInflightById.size < MAX_ACTIVE_PREVIEW_INFLIGHT &&
    queuedActivePreviewRequestsBySrc.size > 0
  ) {
    const entry = queuedActivePreviewRequestsBySrc.entries().next().value as
      | [string, ActivePreviewRequestState]
      | undefined
    if (!entry) return
    const [src, request] = entry
    queuedActivePreviewRequestsBySrc.delete(src)
    startActivePreviewRequest(request)
  }
}

/**
 * Cancels the source's held-scrub requests a new target replaces. The newest
 * stays live when the worker's stream passes its target on the way to
 * `nextTimestamp`: showing it costs the next one only a draw, and a drag faster
 * than decoding still shows frames.
 */
function cancelSupersededActivePreviewRequests(src: string, nextTimestamp?: number): void {
  let newest: ActivePreviewInflightState | null = null
  for (const inflight of activePreviewInflightById.values()) {
    if (inflight.src !== src || inflight.cancelled) continue
    if (!newest || inflight.generation > newest.generation) newest = inflight
  }
  const kept =
    newest && nextTimestamp !== undefined && isOnActiveStream(src, newest.timestamp, nextTimestamp)
      ? newest
      : null

  let cancelledAny = false
  for (const [id, inflight] of activePreviewInflightById) {
    if (inflight.src !== src || inflight.cancelled || inflight === kept) continue
    inflight.cancelled = true
    // Its slot goes to the next target at once, which the worker reads on to
    // or restarts for, ending this decode either way. Its late reply finds no
    // owner and closes its bitmap.
    activePreviewInflightById.delete(id)
    decoderPrewarmMetrics.activeCancellations += 1
    settleActivePreviewRequest(inflight, null)
    cancelledAny = true
  }
  if (!cancelledAny) return

  // The worker stops the source's reads older than this generation at their
  // next frame, without closing the stream the next target may read on from.
  activePreviewWorker?.postMessage({
    type: 'active_cancel',
    src,
    generation: kept ? kept.generation : ++activePreviewGeneration,
  })
}

function startActivePreviewRequest(request: ActivePreviewRequestState): void {
  const worker = ensureActivePreviewWorker()
  if (!worker) {
    settleActivePreviewRequest(request, null)
    drainQueuedActivePreviewRequests()
    return
  }

  const id = `active-preview-${++requestId}`
  const generation = ++activePreviewGeneration
  const inflight: ActivePreviewInflightState = {
    ...request,
    id,
    generation,
    cancelled: false,
  }
  activePreviewInflightById.set(id, inflight)

  let timeoutId: ReturnType<typeof setTimeout> | null = null
  const finish = (bitmap: ImageBitmap | null) => {
    if (timeoutId !== null) clearTimeout(timeoutId)
    pendingRequests.delete(id)
    if (activePreviewInflightById.get(id) !== inflight) {
      closeUnclaimedBitmap(bitmap)
      return
    }
    activePreviewInflightById.delete(id)

    const wasCancelled = inflight.cancelled
    if (bitmap && !wasCancelled) {
      decoderPrewarmMetrics.workerSuccesses += 1
      cachePredecodedBitmap(
        inflight.src,
        inflight.timestamp,
        bitmap,
        undefined,
        inflight.inflightEntry.previewLimit,
      )
    } else if (bitmap) {
      closeUnclaimedBitmap(bitmap)
    } else if (!wasCancelled) {
      decoderPrewarmMetrics.workerFailures += 1
    }

    const resolvedBitmap = wasCancelled
      ? null
      : (getCachedPredecodedBitmap(
          inflight.src,
          inflight.timestamp,
          PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
        ) ??
        getCachedActivePreviewFallbackBitmap(
          inflight.src,
          inflight.timestamp,
          PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
        ))
    settleActivePreviewRequest(inflight, resolvedBitmap)

    if (resolvedBitmap && inflight.lookaheadTimestamps.length > 0) {
      scheduleMissingActivePreviewLookahead(
        inflight.src,
        inflight.timestamp,
        inflight.lookaheadTimestamps,
      )
    }
    drainQueuedActivePreviewRequests()
  }

  timeoutId = setTimeout(() => {
    if (!inflight.cancelled) {
      inflight.cancelled = true
      decoderPrewarmMetrics.activeCancellations += 1
      settleActivePreviewRequest(inflight, null)
      worker.postMessage({
        type: 'active_cancel',
        src: inflight.src,
        generation: inflight.generation + 1,
      })
    }
    finish(null)
  }, 5000)
  pendingRequests.set(id, { resolve: finish })

  const sourceMetadata = getDirectSourceMetadata(inflight.src)
  const postRequest = (blob?: Blob) => {
    if (!pendingRequests.has(id)) return
    decoderPrewarmMetrics.workerPosts += 1
    decoderPrewarmMetrics.activeWorkerPosts += 1
    const maxDimension = getPredecodedFrameMaxDimension(inflight.src) ?? undefined
    inflight.inflightEntry.previewLimit = maxDimension
    const keyframeTimestamps = takeKeyframesForWorker(worker, inflight.src)
    worker.postMessage(
      blob
        ? {
            type: 'active_preseek',
            id,
            generation,
            src: inflight.src,
            timestamp: inflight.timestamp,
            blob,
            keyframeTimestamps,
            sourceMetadata,
            maxDimension,
          }
        : {
            type: 'active_preseek',
            id,
            generation,
            src: inflight.src,
            timestamp: inflight.timestamp,
            keyframeTimestamps,
            sourceMetadata,
            maxDimension,
          },
    )
  }
  const failRequest = () => pendingRequests.get(id)?.resolve(null)

  if (sourceMetadata) {
    postRequest()
    return
  }
  const cachedBlob = getKnownBlobForUrl(inflight.src)
  if (cachedBlob) {
    postRequest(cachedBlob)
    return
  }
  if (!inflight.src.startsWith('blob:')) {
    postRequest()
    return
  }
  if (unavailableBlobUrls.has(inflight.src)) {
    failRequest()
    return
  }
  void resolveBlobForUrl(inflight.src).then((blob) => {
    if (blob) postRequest(blob)
    else failRequest()
  })
}

/**
 * Decode the current held-scrub target on a worker reserved for active preview
 * interaction. The worker keeps one stream per source and reads on from it to a
 * target in the same group of pictures; a target elsewhere restarts it. A new
 * target cancels the ones it replaces, and the worker is never restarted
 * merely because the pointer moved.
 */
export function activePreviewPreseek(
  request: ActivePreviewPreseekRequest,
): Promise<ImageBitmap | null> {
  decoderPrewarmMetrics.activeRequests += 1
  activePreviewRequestVersion += 1
  if (activePreviewSettleTimer !== null) {
    clearTimeout(activePreviewSettleTimer)
    activePreviewSettleTimer = null
  }
  latestActivePreviewTimestampsBySrc.set(request.src, [request.timestamp])
  const cached = getCachedPredecodedBitmap(
    request.src,
    request.timestamp,
    PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
  )
  if (cached) {
    cancelSupersededActivePreviewRequests(request.src)
    // The cancelled requests' slots go to a source waiting behind them.
    drainQueuedActivePreviewRequests()
    decoderPrewarmMetrics.activeCacheHits += 1
    if (request.lookaheadTimestamps?.length) {
      scheduleMissingActivePreviewLookahead(
        request.src,
        request.timestamp,
        request.lookaheadTimestamps,
      )
    }
    return Promise.resolve(cached)
  }

  for (const inflight of activePreviewInflightById.values()) {
    if (
      !inflight.cancelled &&
      inflight.src === request.src &&
      Math.abs(inflight.timestamp - request.timestamp) <= PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS
    ) {
      decoderPrewarmMetrics.inflightReuses += 1
      return inflight.promise
    }
  }
  const queuedForSource = queuedActivePreviewRequestsBySrc.get(request.src)
  if (
    queuedForSource &&
    Math.abs(queuedForSource.timestamp - request.timestamp) <=
      PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS
  ) {
    decoderPrewarmMetrics.inflightReuses += 1
    return queuedForSource.promise
  }

  cancelSupersededActivePreviewRequests(request.src, request.timestamp)
  const next = createActivePreviewRequestState(request)
  if (queuedForSource) {
    decoderPrewarmMetrics.activeSupersededRequests += 1
    settleActivePreviewRequest(queuedForSource, null)
    queuedActivePreviewRequestsBySrc.delete(request.src)
  }
  queuedActivePreviewRequestsBySrc.set(request.src, next)
  while (queuedActivePreviewRequestsBySrc.size > MAX_QUEUED_ACTIVE_PREVIEW_SOURCES) {
    const oldest = queuedActivePreviewRequestsBySrc.entries().next().value as
      | [string, ActivePreviewRequestState]
      | undefined
    if (!oldest) break
    queuedActivePreviewRequestsBySrc.delete(oldest[0])
    decoderPrewarmMetrics.activeSupersededRequests += 1
    settleActivePreviewRequest(oldest[1], null)
  }

  drainQueuedActivePreviewRequests()
  return next.promise
}

export function setActivePreviewRenderTarget(frame: number | null): void {
  latestActivePreviewTimelineFrame = frame
  activePreviewScrubSession = frame !== null
  if (frame === null) latestActivePreviewTimestampsBySrc.clear()
}

export function settleActivePreviewRenderTarget(frame: number): void {
  if (!activePreviewScrubSession || latestActivePreviewTimelineFrame !== frame) return
  if (!isActivePreviewFrameExactDecodeReady(frame)) return
  if (activePreviewSettleTimer !== null) clearTimeout(activePreviewSettleTimer)
  const requestVersion = activePreviewRequestVersion
  activePreviewSettleTimer = setTimeout(() => {
    activePreviewSettleTimer = null
    if (
      requestVersion === activePreviewRequestVersion &&
      latestActivePreviewTimelineFrame === frame
    ) {
      setActivePreviewRenderTarget(null)
    }
  }, 160)
}

function setActivePreviewSourceTargets(src: string, timestamps: number[]): void {
  latestActivePreviewTimestampsBySrc.set(src, [...new Set(timestamps)])
}

export function replaceActivePreviewSourceTargets(bySource: Map<string, number[]>): void {
  latestActivePreviewTimestampsBySrc.clear()
  for (const [src, timestamps] of bySource) {
    setActivePreviewSourceTargets(src, timestamps)
  }
}

export function isActivePreviewFrameSuperseded(frame: number): boolean {
  return (
    activePreviewScrubSession &&
    latestActivePreviewTimelineFrame !== null &&
    latestActivePreviewTimelineFrame !== frame
  )
}

export function isActivePreviewFrameCurrent(frame: number): boolean {
  return (
    activePreviewScrubSession &&
    latestActivePreviewTimelineFrame !== null &&
    latestActivePreviewTimelineFrame === frame
  )
}

export function isActivePreviewFrameDecodeReady(frame: number): boolean {
  if (!isActivePreviewFrameCurrent(frame)) return true
  if (latestActivePreviewTimestampsBySrc.size === 0) return true
  for (const [src, timestamps] of latestActivePreviewTimestampsBySrc) {
    for (const timestamp of timestamps) {
      if (
        !getCachedPredecodedBitmap(src, timestamp, PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS) &&
        !getCachedActivePreviewFallbackBitmap(
          src,
          timestamp,
          PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
        )
      ) {
        return false
      }
    }
  }
  return true
}

function isActivePreviewFrameExactDecodeReady(frame: number): boolean {
  if (!isActivePreviewFrameCurrent(frame)) return true
  if (latestActivePreviewTimestampsBySrc.size === 0) return true
  for (const [src, timestamps] of latestActivePreviewTimestampsBySrc) {
    for (const timestamp of timestamps) {
      if (!getCachedPredecodedBitmap(src, timestamp, PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS)) {
        return false
      }
    }
  }
  return true
}

export function isActivePreviewSourceTarget(
  src: string,
  timestamp: number,
  toleranceSeconds = PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
): boolean {
  if (!activePreviewScrubSession) return false
  const latestTimestamps = latestActivePreviewTimestampsBySrc.get(src)
  return (
    latestTimestamps?.some((target) => Math.abs(target - timestamp) <= toleranceSeconds) ?? false
  )
}

export function subscribeActivePreviewReady(
  listener: (src: string, timestamp: number) => void,
): () => void {
  activePreviewReadyListeners.add(listener)
  return () => activePreviewReadyListeners.delete(listener)
}

export function isActivePreviewTargetSuperseded(
  src: string,
  timestamp: number,
  toleranceSeconds = PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
): boolean {
  if (!activePreviewScrubSession) return false
  const latestTimestamps = latestActivePreviewTimestampsBySrc.get(src)
  return (
    latestTimestamps !== undefined && !isActivePreviewSourceTarget(src, timestamp, toleranceSeconds)
  )
}

export function backgroundPreseek(src: string, timestamp: number): Promise<ImageBitmap | null> {
  return startBackgroundPreseek(src, timestamp, true)
}

/**
 * Pre-decodes the timestamps one frame shows `src` at, as one batch where
 * several aren't cached or on their way. Queued behind its worker, they're the
 * source's latest request together, which a newer one replaces: preseeks of
 * them one by one would replace each other, and a batch would wait with
 * lookahead and could be dropped for it. Resolves each timestamp's frame.
 */
export function backgroundPreseekGroup(
  src: string,
  timestamps: number[],
): Array<Promise<ImageBitmap | null>> {
  // A time only the source's waiting request holds is missing: a group waits
  // for the worker too, and replaces that request.
  const queued = queuedPreseekBySrc.get(src)?.inflightEntries
  const missing = timestamps.filter(
    (timestamp) =>
      !getCachedPredecodedBitmap(src, timestamp, PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS) &&
      !findMatchingInflightPreseek(src, timestamp, PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS, queued),
  )
  if (missing.length < 2) return timestamps.map((timestamp) => backgroundPreseek(src, timestamp))

  decoderPrewarmMetrics.requests += missing.length
  let decoded: Array<Promise<ImageBitmap | null>>
  if (hasWorkerCapacity(src)) {
    const batch = backgroundBatchPreseek(src, missing)
    decoded = missing.map((timestamp) => batch.then((bitmaps) => bitmaps.get(timestamp) ?? null))
  } else if (workerPool.length > 0) {
    decoded = queueLatestPreseeks(src, missing)
  } else {
    decoded = missing.map(() => Promise.resolve(null))
  }
  return timestamps.map((timestamp) => {
    const index = missing.indexOf(timestamp)
    return index >= 0 ? decoded[index]! : backgroundPreseek(src, timestamp)
  })
}

function startBackgroundPreseek(
  src: string,
  timestamp: number,
  countRequest: boolean,
): Promise<ImageBitmap | null> {
  if (countRequest) {
    decoderPrewarmMetrics.requests += 1
  }

  // Cache and inflight-reuse hits need zero worker capacity — check them before
  // the saturation guard so a saturated pool still serves already-decoded frames.
  const cachedBitmap = getCachedPredecodedBitmap(
    src,
    timestamp,
    PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
  )
  if (cachedBitmap) {
    decoderPrewarmMetrics.cacheHits += 1
    return Promise.resolve(cachedBitmap)
  }

  const inflightMatch = findMatchingInflightPreseek(
    src,
    timestamp,
    PRESEEK_REQUEST_REUSE_TOLERANCE_SECONDS,
  )
  if (inflightMatch) {
    decoderPrewarmMetrics.inflightReuses += 1
    return inflightMatch.promise
  }

  // Genuinely new decode work: retain only the latest target per source when
  // every worker is busy. The bounded queue prevents stale scrub/playback
  // requests from growing without limit while still using the next free worker.
  const pw = acquireWorker(src)
  if (!pw) {
    return workerPool.length > 0 ? queueLatestPreseeks(src, [timestamp])[0]! : Promise.resolve(null)
  }

  const id = `preseek-${++requestId}`
  const previewLimit = getPredecodedFrameMaxDimension(src) ?? undefined
  const promise = new Promise<ImageBitmap | null>((resolve) => {
    const timeout = setTimeout(() => {
      pendingRequests.delete(id)
      releaseWorker(pw)
      resolve(null)
    }, 5000)

    pendingRequests.set(id, {
      resolve: (bitmap) => {
        clearTimeout(timeout)
        releaseWorker(pw)
        if (bitmap) {
          decoderPrewarmMetrics.workerSuccesses += 1
          resolve(
            cachePredecodedBitmap(src, timestamp, bitmap, undefined, previewLimit) ? bitmap : null,
          )
        } else {
          decoderPrewarmMetrics.workerFailures += 1
          resolve(null)
        }
      },
    })

    // Send the blob directly to avoid slow UrlSource fetch in the worker.
    // Blobs are transferred via structured clone — fast and avoids re-fetch.
    const w = pw.worker

    const sourceMetadata = getDirectSourceMetadata(src)
    const postRequest = (blob?: Blob) => {
      if (!pendingRequests.has(id)) {
        return
      }
      decoderPrewarmMetrics.workerPosts += 1
      const keyframeTimestamps = takeKeyframesForWorker(w, src)
      w.postMessage(
        blob
          ? {
              type: 'preseek',
              id,
              src,
              timestamp,
              blob,
              keyframeTimestamps,
              sourceMetadata,
              maxDimension: previewLimit,
            }
          : {
              type: 'preseek',
              id,
              src,
              timestamp,
              keyframeTimestamps,
              sourceMetadata,
              maxDimension: previewLimit,
            },
      )
    }

    const failRequest = () => {
      const pending = pendingRequests.get(id)
      if (!pending) {
        return
      }
      pendingRequests.delete(id)
      pending.resolve(null)
    }

    if (sourceMetadata) {
      postRequest()
    } else {
      const cachedBlob = getKnownBlobForUrl(src)
      if (cachedBlob) {
        postRequest(cachedBlob)
      } else if (src.startsWith('blob:')) {
        if (unavailableBlobUrls.has(src)) {
          failRequest()
          return
        }

        void resolveBlobForUrl(src).then((blob) => {
          if (blob) {
            postRequest(blob)
            return
          }
          failRequest()
        })
      } else {
        postRequest()
      }
    }
  })
  const inflightEntry: InflightPreseek = { timestamp, promise, previewLimit }
  addInflightPreseek(src, inflightEntry)
  void promise.finally(() => {
    removeInflightPreseek(src, inflightEntry)
  })
  return promise
}

/**
 * Batch pre-decode multiple timestamps for the same source in a single worker call.
 * Uses mediabunny's samplesAtTimestamps() which shares decoder state across the
 * batch — each packet decoded at most once. Much more efficient than individual
 * backgroundPreseek() calls when multiple timestamps are needed for the same source.
 *
 * All returned bitmaps are also cached in the per-source bitmap cache.
 */
export function backgroundBatchPreseek(
  src: string,
  timestamps: number[],
  options: {
    signal?: AbortSignal
    cacheCapacity?: number
    maxDimension?: number
  } = {},
): Promise<Map<number, ImageBitmap>> {
  const { signal, cacheCapacity } = options
  const previewLimit =
    options.maxDimension === undefined
      ? (getPredecodedFrameMaxDimension(src) ?? undefined)
      : undefined
  const maxDimension = options.maxDimension ?? previewLimit
  if (signal?.aborted) return Promise.resolve(new Map())
  const uniqueTimestamps = [...new Set(timestamps)].sort((a, b) => a - b)
  if (uniqueTimestamps.length === 0) return Promise.resolve(new Map())
  // For single timestamps, fall back to the simpler path
  if (
    uniqueTimestamps.length === 1 &&
    !signal &&
    cacheCapacity === undefined &&
    options.maxDimension === undefined
  ) {
    return backgroundPreseek(src, uniqueTimestamps[0]!).then((bitmap) => {
      const map = new Map<number, ImageBitmap>()
      if (bitmap) map.set(uniqueTimestamps[0]!, bitmap)
      return map
    })
  }

  const promise = new Promise<Map<number, ImageBitmap>>((resolve) => {
    const start = () => {
      const pw = acquireWorker(src)
      if (!pw) {
        resolve(new Map())
        return
      }
      const id = `batch-preseek-${++requestId}`

      let settled = false
      let requestPosted = false
      let requestCancelled = false
      const settleCaller = (bitmaps: Map<number, ImageBitmap>) => {
        if (settled) return
        settled = true
        resolve(bitmaps)
      }
      const timeout = setTimeout(() => {
        pendingBatchRequests.delete(id)
        releaseWorker(pw)
        signal?.removeEventListener('abort', cancel)
        if (requestPosted) pw.worker.postMessage({ type: 'batch_cancel', id })
        settleCaller(new Map())
      }, 8000)

      const finishRequest = (bitmaps: Map<number, ImageBitmap>) => {
        clearTimeout(timeout)
        signal?.removeEventListener('abort', cancel)
        releaseWorker(pw)
        const kept = new Map<number, ImageBitmap>()
        if (requestCancelled) {
          for (const bitmap of bitmaps.values()) bitmap.close()
        } else {
          for (const [ts, bitmap] of bitmaps) {
            if (cachePredecodedBitmap(src, ts, bitmap, cacheCapacity, previewLimit, maxDimension)) {
              kept.set(ts, bitmap)
            }
          }
        }
        settleCaller(kept)
      }
      const cancel = () => {
        if (requestCancelled) return
        requestCancelled = true
        if (requestPosted) {
          pw.worker.postMessage({ type: 'batch_cancel', id })
        } else {
          pendingBatchRequests.delete(id)
          clearTimeout(timeout)
          releaseWorker(pw)
        }
        settleCaller(new Map())
      }
      pendingBatchRequests.set(id, { resolve: finishRequest, cancel })
      signal?.addEventListener('abort', cancel, { once: true })

      const w = pw.worker
      const sourceMetadata = getDirectSourceMetadata(src)
      const postRequest = (blob?: Blob) => {
        if (signal?.aborted) {
          cancel()
          return
        }
        if (!pendingBatchRequests.has(id)) {
          return
        }
        requestPosted = true
        decoderPrewarmMetrics.workerPosts += 1
        const keyframeTimestamps = takeKeyframesForWorker(w, src)
        const msg = blob
          ? {
              type: 'batch_preseek',
              id,
              src,
              timestamps: uniqueTimestamps,
              keyframeTimestamps,
              blob,
              sourceMetadata,
              maxDimension,
            }
          : {
              type: 'batch_preseek',
              id,
              src,
              timestamps: uniqueTimestamps,
              keyframeTimestamps,
              sourceMetadata,
              maxDimension,
            }
        w.postMessage(msg)
      }

      const failRequest = () => {
        const pending = pendingBatchRequests.get(id)
        if (!pending) {
          return
        }
        pendingBatchRequests.delete(id)
        pending.resolve(new Map())
      }

      if (sourceMetadata) {
        postRequest()
      } else {
        const cachedBlob = getKnownBlobForUrl(src)
        if (cachedBlob) {
          postRequest(cachedBlob)
        } else if (src.startsWith('blob:')) {
          if (unavailableBlobUrls.has(src)) {
            failRequest()
            return
          }

          void resolveBlobForUrl(src).then((blob) => {
            if (blob) {
              postRequest(blob)
              return
            }
            failRequest()
          })
        } else {
          postRequest()
        }
      }
    }
    if (hasWorkerCapacity(src)) start()
    else waitForSourceWorker(src, start, () => resolve(new Map()), signal)
  })

  for (const timestamp of uniqueTimestamps) {
    const inflightEntry: InflightPreseek = {
      timestamp,
      promise: promise.then((bitmaps) => bitmaps.get(timestamp) ?? null),
      previewLimit,
    }
    addInflightPreseek(src, inflightEntry)
    void inflightEntry.promise.finally(() => {
      removeInflightPreseek(src, inflightEntry)
    })
  }

  return promise
}

/**
 * Get a pre-decoded bitmap from the cache for a video source.
 * Returns the bitmap if it exists and is for a nearby timestamp, and was
 * decoded at the size its source's frames are decoded at now, or with
 * `anySize` smaller, as reverse playback decodes them.
 */
export function getCachedPredecodedBitmap(
  src: string,
  timestamp: number,
  toleranceSeconds = 0.5,
  anySize = false,
): ImageBitmap | null {
  return findClosestBitmapEntry(src, timestamp, toleranceSeconds, anySize)?.bitmap ?? null
}

export async function waitForInflightPredecodedBitmap(
  src: string,
  timestamp: number,
  toleranceSeconds = 0.5,
  maxWaitMs = 12,
  anySize = false,
): Promise<ImageBitmap | null> {
  decoderPrewarmMetrics.waitRequests += 1
  const inflight = findMatchingInflightPreseek(src, timestamp, toleranceSeconds)
  if (!inflight) return null
  decoderPrewarmMetrics.waitMatches += 1

  let resolved: ImageBitmap | null = null
  if (maxWaitMs <= 0) {
    resolved = await inflight.promise
    if (resolved) {
      decoderPrewarmMetrics.waitResolved += 1
    }
  } else {
    resolved = await new Promise<ImageBitmap | null>((resolve) => {
      const timeoutId = setTimeout(() => {
        decoderPrewarmMetrics.waitTimeouts += 1
        resolve(null)
      }, maxWaitMs)

      void inflight.promise
        .then((bitmap) => {
          clearTimeout(timeoutId)
          if (bitmap) {
            decoderPrewarmMetrics.waitResolved += 1
          }
          resolve(bitmap)
        })
        .catch(() => {
          clearTimeout(timeoutId)
          resolve(null)
        })
    })
  }

  if (!resolved) {
    return getCachedPredecodedBitmap(src, timestamp, toleranceSeconds, anySize)
  }

  // A superseded worker request may resolve after its consumer has moved to a
  // newer target. Only return a bitmap that is indexed at the requested source
  // timestamp; never draw an unverified worker result as an exact scrub frame.
  return getCachedPredecodedBitmap(src, timestamp, toleranceSeconds, anySize)
}

/**
 * Clear cached bitmaps for a source.
 */
function clearPredecodedCache(src?: string): void {
  if (src) {
    const entries = bitmapCache.get(src)
    if (entries) {
      for (const entry of entries) entry.bitmap.close()
    }
    bitmapCache.delete(src)
    bitmapCacheCapacityBySrc.delete(src)
    const fallbackEntries = fallbackBitmapCache.get(src)
    for (const entry of fallbackEntries ?? []) entry.bitmap.close()
    fallbackBitmapCache.delete(src)
    blobByUrl.delete(src)
    unavailableBlobUrls.delete(src)
  } else {
    for (const entries of bitmapCache.values()) {
      for (const entry of entries) entry.bitmap.close()
    }
    bitmapCache.clear()
    bitmapCacheCapacityBySrc.clear()
    for (const entries of fallbackBitmapCache.values()) {
      for (const entry of entries) entry.bitmap.close()
    }
    fallbackBitmapCache.clear()
    blobByUrl.clear()
    unavailableBlobUrls.clear()
  }
}

/**
 * Cache sizes are derived at snapshot time instead of being recomputed (spread
 * + reduce over every cached source) on each decoded frame.
 */
function refreshCacheMetrics(): void {
  decoderPrewarmMetrics.cacheSources = bitmapCache.size
  decoderPrewarmMetrics.cacheBitmaps = [...bitmapCache.values()].reduce(
    (sum, sourceEntries) => sum + sourceEntries.length,
    0,
  )
  decoderPrewarmMetrics.fallbackBitmaps = [...fallbackBitmapCache.values()].reduce(
    (sum, sourceEntries) => sum + sourceEntries.length,
    0,
  )
}

/**
 * Dispose all workers in the pool and clean up.
 */
export function disposePrewarmWorker(): void {
  for (const inflight of activePreviewInflightById.values()) {
    pendingRequests.delete(inflight.id)
    settleActivePreviewRequest(inflight, null)
  }
  activePreviewInflightById.clear()
  for (const queued of queuedActivePreviewRequestsBySrc.values()) {
    settleActivePreviewRequest(queued, null)
  }
  queuedActivePreviewRequestsBySrc.clear()
  activePreviewWorker?.terminate()
  activePreviewWorker = null
  activePreviewGeneration = 0
  activePreviewRequestVersion = 0
  if (activePreviewSettleTimer !== null) clearTimeout(activePreviewSettleTimer)
  activePreviewSettleTimer = null
  activePreviewScrubSession = false
  latestActivePreviewTimelineFrame = null
  latestActivePreviewTimestampsBySrc.clear()
  activePreviewReadyListeners.clear()
  shownSizeBySrc.clear()
  decoderPrewarmMetrics.activeWorkerReady = false
  for (const pw of workerPool) {
    pw.worker.terminate()
    for (const waiting of pw.waitingBatches.splice(0)) waiting.drop()
  }
  workerPool = []
  workerBySrc.clear()
  keyframeSrcsByWorker.clear()
  poolInitialized = false
  decoderPrewarmMetrics.poolSize = 0
  for (const queued of queuedPreseekBySrc.values()) {
    queued.resolve(new Map())
  }
  queuedPreseekBySrc.clear()
  for (const pending of pendingRequests.values()) {
    pending.resolve(null)
  }
  pendingRequests.clear()
  for (const pending of pendingBatchRequests.values()) {
    pending.resolve(new Map())
  }
  pendingBatchRequests.clear()
  inflightPreseekBySrc.clear()
  clearPredecodedCache()
}

export function getDecoderPrewarmMetricsSnapshot(): DecoderPrewarmMetricsSnapshot {
  refreshCacheMetrics()
  return { ...decoderPrewarmMetrics }
}

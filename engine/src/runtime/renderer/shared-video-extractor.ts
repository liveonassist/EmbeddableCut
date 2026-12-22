import type { NetworkPurpose } from '@/infrastructure/remote-media/network-scheduler'
import { createLogger } from '@/shared/logging/logger'
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '@/shared/projects/defaults'
import { getPredecodedFrameMaxDimension } from './deps/preview-contract'
import {
  openVideoSource,
  VideoFrameExtractor,
  type OpenedVideoSource,
  type CaptureFrameOptions,
  type CaptureFrameResult,
  type DrawFrameCaptureResult,
  type VideoDrawContinuationCheck,
} from './canvas-video-extractor'

const log = createLogger('SharedVideoExtractorPool')

export type VideoFrameFailureKind = 'none' | 'no-sample' | 'decode-error'

export interface VideoFrameSource {
  init(): Promise<boolean>
  drawFrame(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<boolean>
  drawFrameWithCapture(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<DrawFrameCaptureResult>
  captureFrame(
    timestamp: number,
    shouldContinue?: VideoDrawContinuationCheck,
    options?: CaptureFrameOptions,
  ): Promise<CaptureFrameResult>
  getLastFailureKind(): VideoFrameFailureKind
  getDimensions(): { width: number; height: number }
  getDuration(): number
  /** True unless an opaque track has started by this source time. */
  getCanBeTransparent(sourceTime: number): boolean
  prewarmBatch(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamps: number[],
    x: number,
    y: number,
    width: number,
    height: number,
  ): Promise<number>
  isBatchPrewarmAvailable(): boolean
  dispose(): void
}

interface SourceLane {
  extractor: VideoFrameExtractor
  initialized: boolean
  initPromise: Promise<boolean> | null
  /** Serializes drawFrame calls to prevent concurrent mutable-state corruption. */
  drawLock: Promise<void> | null
  /** EmbeddableCut: the source time last asked of it. */
  timestamp: number | null
  /** The frame (`beginFrame`) that last read it; 0 before any. */
  lastFrame: number
  /** Reads running or waiting on it, which the idle close leaves alone. */
  reads: number
  idleTimer: ReturnType<typeof setTimeout> | null
}

interface SourceState {
  src: string
  lanes: SourceLane[]
  /** The demuxer its lanes share, opened by the first. */
  opened: Promise<OpenedVideoSource | null> | null
  itemLaneById: Map<string, number>
  /** EmbeddableCut: the source time each item last asked for. */
  itemTimestamps: Map<string, number>
  /** Closes it once no item has used it for the grace period. */
  pruneTimer: ReturnType<typeof setTimeout> | null
  /** Opens it again after its open failed (`retryFailedOpen`). */
  openRetryTimer: ReturnType<typeof setTimeout> | null
  /** How long the next retry waits; 0 before any. */
  openRetryDelayMs: number
  laneAssignments: number[]
  sourceInitPromise: Promise<boolean> | null
  sourceInitAttempted: boolean
  sourceReady: boolean
  lastUsed: number
  /** EmbeddableCut: the frame (`beginFrame`) that last read it; 0 before any. */
  lastFrame: number
  activeOperations: number
  dimensions: { width: number; height: number }
  duration: number
}

const DEFAULT_MAX_LANES_PER_SOURCE = 4
/** EmbeddableCut: source times this close are the same frame. */
const SAME_FRAME_SECONDS = 1e-4
const DEFAULT_MAX_ACTIVE_SOURCES = Number.POSITIVE_INFINITY
const PREVIEW_MAX_ACTIVE_SOURCES = 6
/**
 * A lane's open stream holds its decoder and the frames it decoded ahead. One
 * nothing read for this long gives them up, and its next read starts again at
 * the keyframe.
 */
const IDLE_LANE_CLOSE_MS = 10_000
/**
 * How long the preview keeps a source no item uses, and the pool once no
 * renderer holds it: an edit that rebuilds the renderers releases every item
 * and registers them again straight away, and kept, their decoders read on
 * instead of opening the file again and decoding from the keyframe.
 */
const PREVIEW_RELEASE_GRACE_MS = 2000
/** The preview's first retry of a failed open; each one after waits twice as long, up to the cap. */
const PREVIEW_OPEN_RETRY_MS = 1000
const MAX_OPEN_RETRY_MS = 60_000

export interface SharedVideoExtractorPoolStats {
  registeredBindings: number
  sourceStates: number
  initializedSources: number
  lanes: number
  activeOperations: number
  peakInitializedSources: number
  sourceEvictions: number
  lanesCreated: number
}

interface SharedVideoExtractorPoolOptions {
  /** How long a source no item uses stays open; it closes at once by default. */
  idleSourceGraceMs?: number
  /** How long after a failed open to try again, doubling each time; never by default. */
  openRetryMs?: number
  maxLanesPerSource?: number
  maxActiveSources?: number
  logFrameFailuresAsDebug?: boolean
  onStatsChange?: (stats: SharedVideoExtractorPoolStats) => void
  /** EmbeddableCut: what the pool decodes for; the preview's by default. */
  purpose?: NetworkPurpose
  /** The longest side frames are captured at (`VideoFrameExtractor`); the source's by default. */
  frameMaxDimension?: (src: string) => number | null
}

export interface SharedPreviewVideoExtractorPoolLease {
  pool: SharedVideoExtractorPool
  release(): void
}

type PreviewExtractorDebugGlobal = typeof globalThis & {
  __PREVIEW_VIDEO_EXTRACTOR_STATS__?: SharedVideoExtractorPoolStats & { leases: number }
}

let sharedPreviewPoolState:
  | {
      pool: SharedVideoExtractorPool
      leases: number
      disposeTimer: ReturnType<typeof setTimeout> | null
    }
  | undefined
const SHOULD_PUBLISH_PREVIEW_EXTRACTOR_STATS =
  import.meta.env.DEV || import.meta.env.MODE === 'perf'

function bindingKey(itemId: string, src: string): string {
  return `${itemId}\u0000${src}`
}

function publishSharedPreviewPoolStats(): void {
  if (!SHOULD_PUBLISH_PREVIEW_EXTRACTOR_STATS) return
  if (!sharedPreviewPoolState) return
  ;(globalThis as PreviewExtractorDebugGlobal).__PREVIEW_VIDEO_EXTRACTOR_STATS__ = {
    ...sharedPreviewPoolState.pool.getStats(),
    leases: sharedPreviewPoolState.leases,
  }
}

/**
 * Preview canvases (main overlay, scopes, transitions, comparisons) render the
 * same project media. Share their decoder lanes so compatible renderer
 * instances do not each open the same source independently.
 */
export function acquireSharedPreviewVideoExtractorPool(): SharedPreviewVideoExtractorPoolLease {
  if (!sharedPreviewPoolState) {
    const pool = new SharedVideoExtractorPool({
      maxLanesPerSource: DEFAULT_MAX_LANES_PER_SOURCE,
      maxActiveSources: PREVIEW_MAX_ACTIVE_SOURCES,
      logFrameFailuresAsDebug: true,
      idleSourceGraceMs: PREVIEW_RELEASE_GRACE_MS,
      openRetryMs: PREVIEW_OPEN_RETRY_MS,
      frameMaxDimension: getPredecodedFrameMaxDimension,
      onStatsChange: SHOULD_PUBLISH_PREVIEW_EXTRACTOR_STATS
        ? publishSharedPreviewPoolStats
        : undefined,
    })
    sharedPreviewPoolState = { pool, leases: 0, disposeTimer: null }
  }

  const state = sharedPreviewPoolState
  if (state.disposeTimer !== null) {
    clearTimeout(state.disposeTimer)
    state.disposeTimer = null
  }
  state.leases += 1
  state.pool.setFrameRenderers(state.leases)
  publishSharedPreviewPoolStats()

  let released = false
  return {
    pool: state.pool,
    release() {
      if (released) return
      released = true
      if (sharedPreviewPoolState !== state) return
      state.leases = Math.max(0, state.leases - 1)
      if (state.leases === 0) {
        state.disposeTimer = setTimeout(() => {
          if (sharedPreviewPoolState !== state || state.leases > 0) return
          state.pool.dispose()
          sharedPreviewPoolState = undefined
          delete (globalThis as PreviewExtractorDebugGlobal).__PREVIEW_VIDEO_EXTRACTOR_STATS__
        }, PREVIEW_RELEASE_GRACE_MS)
        return
      }
      state.pool.setFrameRenderers(state.leases)
      publishSharedPreviewPoolStats()
    },
  }
}

class SharedItemVideoSource implements VideoFrameSource {
  constructor(
    private readonly pool: SharedVideoExtractorPool,
    private readonly itemId: string,
    private readonly src: string,
  ) {}

  init(): Promise<boolean> {
    return this.pool.initSource(this.src)
  }

  drawFrame(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<boolean> {
    return this.pool.drawItemFrame(
      this.itemId,
      this.src,
      ctx,
      timestamp,
      x,
      y,
      width,
      height,
      shouldContinue,
    )
  }

  drawFrameWithCapture(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<DrawFrameCaptureResult> {
    return this.pool.drawItemFrameWithCapture(
      this.itemId,
      this.src,
      ctx,
      timestamp,
      x,
      y,
      width,
      height,
      shouldContinue,
    )
  }

  captureFrame(
    timestamp: number,
    shouldContinue?: VideoDrawContinuationCheck,
    options?: CaptureFrameOptions,
  ): Promise<CaptureFrameResult> {
    return this.pool.captureItemFrame(this.itemId, this.src, timestamp, shouldContinue, options)
  }

  getLastFailureKind(): VideoFrameFailureKind {
    return this.pool.getItemLastFailureKind(this.itemId, this.src)
  }

  getDimensions(): { width: number; height: number } {
    return this.pool.getItemDimensions(this.itemId, this.src)
  }

  getDuration(): number {
    return this.pool.getItemDuration(this.itemId, this.src)
  }

  getCanBeTransparent(sourceTime: number): boolean {
    return this.pool.getItemCanBeTransparent(this.itemId, this.src, sourceTime)
  }

  prewarmBatch(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamps: number[],
    x: number,
    y: number,
    width: number,
    height: number,
  ): Promise<number> {
    return this.pool.prewarmItemBatch(this.itemId, this.src, ctx, timestamps, x, y, width, height)
  }

  isBatchPrewarmAvailable(): boolean {
    return this.pool.isItemBatchPrewarmAvailable(this.itemId, this.src)
  }

  // Shared lanes are owned/disposed by the pool.
  dispose(): void {}
}

export class SharedVideoExtractorPool {
  private readonly maxLanesPerSource: number
  private readonly maxActiveSources: number
  private readonly idleSourceGraceMs: number
  private readonly openRetryMs: number
  private readonly logFrameFailuresAsDebug: boolean
  private readonly purpose: NetworkPurpose
  private readonly frameMaxDimension?: (src: string) => number | null
  private readonly onStatsChange?: (stats: SharedVideoExtractorPoolStats) => void
  private sourceStates = new Map<string, SourceState>()
  private itemSources = new Map<string, string>()
  private itemWrappers = new Map<string, SharedItemVideoSource>()
  private itemRefCounts = new Map<string, number>()
  private laneIdCounter = 0
  private peakInitializedSources = 0
  private sourceEvictions = 0
  private lanesCreated = 0
  /** EmbeddableCut: the frame being rendered, once a renderer marks frames. */
  private currentFrame = 0
  /** Whether a source was read since the frame began. */
  private frameRead = false
  private frameRenderers = 1
  private readonly recoveryListeners = new Set<(src: string) => void>()

  constructor(options: SharedVideoExtractorPoolOptions = {}) {
    this.maxLanesPerSource = Math.max(1, options?.maxLanesPerSource ?? DEFAULT_MAX_LANES_PER_SOURCE)
    this.maxActiveSources = Math.max(1, options.maxActiveSources ?? DEFAULT_MAX_ACTIVE_SOURCES)
    this.idleSourceGraceMs = options.idleSourceGraceMs ?? 0
    this.openRetryMs = options.openRetryMs ?? 0
    this.logFrameFailuresAsDebug = options?.logFrameFailuresAsDebug === true
    this.purpose = options.purpose ?? 'preview'
    this.frameMaxDimension = options.frameMaxDimension
    this.onStatsChange = options.onStatsChange
  }

  getOrCreateItemExtractor(itemId: string, src: string): VideoFrameSource {
    const key = bindingKey(itemId, src)
    const existing = this.itemWrappers.get(key)
    if (existing) {
      this.itemRefCounts.set(key, (this.itemRefCounts.get(key) ?? 0) + 1)
      this.notifyStatsChanged()
      return existing
    }

    this.itemSources.set(key, src)
    this.ensureSourceState(src)

    const wrapper = new SharedItemVideoSource(this, itemId, src)
    this.itemWrappers.set(key, wrapper)
    this.itemRefCounts.set(key, 1)
    this.notifyStatsChanged()
    return wrapper
  }

  /**
   * EmbeddableCut: starts a rendered frame. From then on, a source read in this
   * frame or the one before isn't evicted for the cap: a frame showing more
   * sources than the cap would otherwise close some and reopen them every
   * frame, each reopen decoding from a keyframe. The previous frame counts too,
   * so a frame whose reads run in turn doesn't evict the ones it hasn't reached.
   * A frame that read nothing, as a preview frame superseded before it started
   * does, doesn't count.
   */
  beginFrame(): void {
    if (this.currentFrame > 0 && !this.frameRead) return
    this.currentFrame += 1
    this.frameRead = false
  }

  /**
   * EmbeddableCut: how many renderers mark frames on the pool, as the preview's
   * share one. The pool keeps what its last 2 × renderers frames read, across
   * all of them: a read doesn't say which renderer asked, since items of one
   * source share a binding. Renderers at similar rates keep their last two
   * frames each, and the scope and transition renderers read the main one's
   * sources anyway. A source only a much slower renderer reads, past the cap,
   * reopens on its frames.
   */
  // Called on the shared preview pool's lease state, which static tracing misses
  // fallow-ignore-next-line unused-class-member
  setFrameRenderers(count: number): void {
    this.frameRenderers = Math.max(1, count)
  }

  async initSource(src: string): Promise<boolean> {
    const state = this.ensureSourceState(src)
    if (state.sourceReady) return true
    if (state.sourceInitAttempted) return false
    if (state.sourceInitPromise) return state.sourceInitPromise

    state.sourceInitPromise = (async () => {
      this.touchSource(state)
      this.ensurePrimaryLane(state)
      const ready = await this.ensureLaneInitialized(state, 0)
      state.sourceInitAttempted = true
      state.sourceReady = ready
      if (ready) {
        state.openRetryDelayMs = 0
        this.evictExcessActiveSources(src)
        this.peakInitializedSources = Math.max(
          this.peakInitializedSources,
          [...this.sourceStates.values()].filter((candidate) => candidate.sourceReady).length,
        )
      } else {
        this.retryFailedOpen(state)
      }
      this.notifyStatsChanged()
      return ready
    })().finally(() => {
      state.sourceInitPromise = null
    })

    return state.sourceInitPromise
  }

  /**
   * Calls `listener` with each source a retry opened after its open failed:
   * no item's init asked for it, so their renderers learn of it here.
   */
  onSourceRecovered(listener: (src: string) => void): () => void {
    this.recoveryListeners.add(listener)
    return () => {
      this.recoveryListeners.delete(listener)
    }
  }

  releaseItem(itemId: string, src?: string): void {
    const keys = src
      ? [bindingKey(itemId, src)]
      : [...this.itemSources.keys()].filter((key) => key.startsWith(`${itemId}\u0000`))

    for (const key of keys) {
      const boundSrc = this.itemSources.get(key)
      if (!boundSrc) continue
      const refCount = this.itemRefCounts.get(key) ?? 0
      if (refCount > 1) {
        this.itemRefCounts.set(key, refCount - 1)
        continue
      }

      this.unassignItem(itemId, boundSrc)
      this.itemWrappers.get(key)?.dispose()
      this.itemSources.delete(key)
      this.itemWrappers.delete(key)
      this.itemRefCounts.delete(key)
      this.pruneIdleSource(boundSrc)
    }
    this.notifyStatsChanged()
  }

  async drawItemFrame(
    itemId: string,
    src: string,
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<boolean> {
    if (shouldContinue && !shouldContinue()) return false
    const state = this.ensureSourceState(src)
    return this.withSourceOperation(state, itemId, async () => {
      const sourceReady = await this.initSource(src)
      if (!sourceReady) return false

      // Serialize drawFrame calls per lane to prevent concurrent mutable-state corruption
      // inside VideoFrameExtractor (ensureSampleForTimestamp / recoverAndPrime).
      const lane = await this.getInitializedLaneForItem(state, itemId, timestamp)
      if (!lane) return false
      return this.readLane(lane, () =>
        lane.extractor.drawFrame(ctx, timestamp, x, y, width, height, shouldContinue),
      )
    })
  }

  async drawItemFrameWithCapture(
    itemId: string,
    src: string,
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<DrawFrameCaptureResult> {
    if (shouldContinue && !shouldContinue()) {
      return { success: false, capturedFrame: null, capturedSourceTime: null }
    }
    const state = this.ensureSourceState(src)
    return this.withSourceOperation(state, itemId, async () => {
      const sourceReady = await this.initSource(src)
      if (!sourceReady) {
        return { success: false, capturedFrame: null, capturedSourceTime: null }
      }

      const lane = await this.getInitializedLaneForItem(state, itemId, timestamp)
      if (!lane) return { success: false, capturedFrame: null, capturedSourceTime: null }
      return this.readLane(lane, () =>
        lane.extractor.drawFrameWithCapture(ctx, timestamp, x, y, width, height, shouldContinue),
      )
    })
  }

  async captureItemFrame(
    itemId: string,
    src: string,
    timestamp: number,
    shouldContinue?: VideoDrawContinuationCheck,
    options?: CaptureFrameOptions,
  ): Promise<CaptureFrameResult> {
    if (shouldContinue && !shouldContinue()) {
      return { success: false, frame: null, sourceTime: null }
    }
    const state = this.ensureSourceState(src)
    return this.withSourceOperation(state, itemId, async () => {
      const sourceReady = await this.initSource(src)
      if (!sourceReady) {
        return { success: false, frame: null, sourceTime: null }
      }

      const lane = await this.getInitializedLaneForItem(state, itemId, timestamp)
      if (!lane) return { success: false, frame: null, sourceTime: null }
      return this.readLane(lane, () =>
        lane.extractor.captureFrame(timestamp, shouldContinue, options),
      )
    })
  }

  /**
   * EmbeddableCut: decodes the frame at which `itemId` will first show, so its
   * lane is there when that frame renders. It does nothing where a lane already
   * reads on to that frame, or where it would take a lane or an open source
   * from what the last frames showed. A failure is left for the item's own read
   * to meet and report.
   */
  async readAhead(
    itemId: string,
    src: string,
    timestamp: number,
    shouldContinue: VideoDrawContinuationCheck,
  ): Promise<void> {
    const state = this.ensureSourceState(src)
    if (this.findLaneBehind(state, timestamp, 'any') >= 0 || !this.hasSpareLane(state)) return
    const othersShown = [...this.sourceStates.values()].filter(
      (other) => other !== state && other.sourceReady && this.isInRecentFrame(other),
    )
    if (othersShown.length >= this.maxActiveSources) return

    await this.withSourceOperation(state, itemId, async () => {
      if (!(await this.initSource(src))) return
      const lane = await this.getInitializedLaneForItem(state, itemId, timestamp)
      if (!lane) return
      await this.readLane(lane, async () => {
        const { success, frame } = await lane.extractor.captureFrame(timestamp, shouldContinue, {
          raw: true,
        })
        frame?.close()
        if (!success) lane.extractor.closeStream()
      })
    })
  }

  getItemLastFailureKind(itemId: string, src: string): VideoFrameFailureKind {
    const extractor = this.getExtractorForItem(itemId, src)
    return extractor?.getLastFailureKind() ?? 'none'
  }

  getItemDimensions(itemId: string, src: string): { width: number; height: number } {
    const extractor = this.getExtractorForItem(itemId, src)
    return (
      extractor?.getDimensions() ??
      this.sourceStates.get(src)?.dimensions ?? {
        width: DEFAULT_PROJECT_WIDTH,
        height: DEFAULT_PROJECT_HEIGHT,
      }
    )
  }

  getItemDuration(itemId: string, src: string): number {
    const extractor = this.getExtractorForItem(itemId, src)
    return extractor?.getDuration() ?? this.sourceStates.get(src)?.duration ?? 0
  }

  getItemCanBeTransparent(itemId: string, src: string, sourceTime: number): boolean {
    const extractor = this.getExtractorForItem(itemId, src)
    return extractor?.getCanBeTransparent(sourceTime) ?? true
  }

  /**
   * Batch prewarm via the first lane's extractor. samplesAtTimestamps creates
   * its own independent decode pipeline, so it doesn't conflict with the
   * persistent samples() iterator used by drawFrame.
   */
  async prewarmItemBatch(
    itemId: string,
    src: string,
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamps: number[],
    x: number,
    y: number,
    width: number,
    height: number,
  ): Promise<number> {
    const state = this.ensureSourceState(src)
    return this.withSourceOperation(state, itemId, async () => {
      if (!(await this.initSource(src))) return -1
      const extractor = this.getExtractorForItem(itemId, src)
      if (!extractor) return -1
      return extractor.prewarmBatch(ctx, timestamps, x, y, width, height)
    })
  }

  isItemBatchPrewarmAvailable(itemId: string, src: string): boolean {
    const extractor = this.getExtractorForItem(itemId, src)
    return extractor?.isBatchPrewarmAvailable() ?? false
  }

  getStats(): SharedVideoExtractorPoolStats {
    let initializedSources = 0
    let lanes = 0
    let activeOperations = 0
    for (const state of this.sourceStates.values()) {
      if (state.sourceReady) initializedSources += 1
      lanes += state.lanes.length
      activeOperations += state.activeOperations
    }
    return {
      registeredBindings: this.itemWrappers.size,
      sourceStates: this.sourceStates.size,
      initializedSources,
      lanes,
      activeOperations,
      peakInitializedSources: this.peakInitializedSources,
      sourceEvictions: this.sourceEvictions,
      lanesCreated: this.lanesCreated,
    }
  }

  dispose(): void {
    for (const state of this.sourceStates.values()) {
      if (state.pruneTimer) clearTimeout(state.pruneTimer)
      this.disposeSourceLanes(state)
    }
    this.recoveryListeners.clear()
    this.sourceStates.clear()
    this.itemSources.clear()
    this.itemWrappers.clear()
    this.itemRefCounts.clear()
    this.notifyStatsChanged()
  }

  private ensureSourceState(src: string): SourceState {
    let state = this.sourceStates.get(src)
    if (state?.pruneTimer) {
      clearTimeout(state.pruneTimer)
      state.pruneTimer = null
      // The grace keeps an open decoder. A failed open is tried again, as it was
      // when the source closed at once.
      if (state.sourceInitAttempted && !state.sourceReady) this.disposeSourceLanes(state)
    }
    if (!state) {
      state = {
        src,
        lanes: [],
        opened: null,
        itemLaneById: new Map<string, number>(),
        itemTimestamps: new Map<string, number>(),
        pruneTimer: null,
        openRetryTimer: null,
        openRetryDelayMs: 0,
        laneAssignments: [],
        sourceInitPromise: null,
        sourceInitAttempted: false,
        sourceReady: false,
        lastUsed: performance.now(),
        lastFrame: 0,
        activeOperations: 0,
        dimensions: { width: DEFAULT_PROJECT_WIDTH, height: DEFAULT_PROJECT_HEIGHT },
        duration: 0,
      }
      this.sourceStates.set(src, state)
      this.notifyStatsChanged()
    }
    return state
  }

  private createLane(state: SourceState): SourceLane {
    const extractorId = `shared-video-${++this.laneIdCounter}`
    this.lanesCreated += 1
    return {
      extractor: new VideoFrameExtractor(state.src, extractorId, {
        logFrameFailuresAsDebug: this.logFrameFailuresAsDebug,
        purpose: this.purpose,
        frameMaxDimension: this.frameMaxDimension,
        openSource: () => this.openSource(state),
      }),
      initialized: false,
      initPromise: null,
      drawLock: null,
      timestamp: null,
      lastFrame: 0,
      reads: 0,
      idleTimer: null,
    }
  }

  private openSource(state: SourceState): Promise<OpenedVideoSource | null> {
    state.opened ??= openVideoSource(state.src, this.purpose, (message, data, level) => {
      const logData = { src: state.src, ...data }
      if (this.logFrameFailuresAsDebug) log.debug(message, logData)
      else if (level === 'error') log.error(message, logData)
      else log.warn(message, logData)
    })
    return state.opened
  }

  /** Runs `read` after the lane's earlier reads, which share its decoder state. */
  private readLane<T>(lane: SourceLane, read: () => Promise<T>): Promise<T> {
    lane.reads += 1
    if (lane.idleTimer !== null) {
      clearTimeout(lane.idleTimer)
      lane.idleTimer = null
    }
    const result = (lane.drawLock ?? Promise.resolve()).then(read)
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    lane.drawLock = settled
    void settled.then(() => {
      lane.reads -= 1
      if (lane.reads > 0) return
      lane.idleTimer = setTimeout(() => {
        lane.idleTimer = null
        if (lane.reads === 0) lane.extractor.closeStream()
      }, IDLE_LANE_CLOSE_MS)
    })
    return result
  }

  private async ensureLaneInitialized(state: SourceState, laneIndex: number): Promise<boolean> {
    if (laneIndex < 0 || laneIndex >= state.lanes.length) return false
    const lane = state.lanes[laneIndex]!
    if (lane.initialized) return true
    if (lane.initPromise) return lane.initPromise

    lane.initPromise = lane.extractor
      .init()
      .then((ok) => {
        lane.initialized = ok
        if (ok) {
          state.dimensions = lane.extractor.getDimensions()
          state.duration = lane.extractor.getDuration()
        }
        return ok
      })
      .catch((error) => {
        log.warn('Shared lane initialization failed', { laneIndex, src: state.src, error })
        lane.initialized = false
        return false
      })
      .finally(() => {
        lane.initPromise = null
      })

    return lane.initPromise
  }

  private async getInitializedLaneForItem(
    state: SourceState,
    itemId: string,
    timestamp: number,
  ): Promise<SourceLane | null> {
    this.ensurePrimaryLane(state)
    let laneIndex = this.getLaneIndexForFrame(state, itemId, timestamp)
    let laneReady = await this.ensureLaneInitialized(state, laneIndex)

    if (!laneReady && laneIndex !== 0) {
      laneIndex = 0
      laneReady = await this.ensureLaneInitialized(state, laneIndex)
    }

    return laneReady ? (state.lanes[laneIndex] ?? null) : null
  }

  /**
   * EmbeddableCut: the lane to read `timestamp` from. Items showing the same frame, as a clip and a
   * blurred copy of it behind do, read it from one lane, so it's decoded once.
   */
  private getLaneIndexForFrame(state: SourceState, itemId: string, timestamp: number): number {
    const isSameFrame = (other: number | null | undefined) =>
      typeof other === 'number' && Math.abs(other - timestamp) <= SAME_FRAME_SECONDS
    const assigned = state.itemLaneById.get(itemId)

    if (assigned === undefined || !isSameFrame(state.lanes[assigned]?.timestamp)) {
      const atFrame = state.lanes.findIndex((lane) => isSameFrame(lane.timestamp))
      if (atFrame >= 0) {
        this.assignItemToLane(state, itemId, atFrame)
      } else if (assigned !== undefined && this.hasLaneMovedOn(state, itemId, assigned)) {
        // Sharing it now would seek it back and forth between the two.
        this.unassignItem(itemId, state.src)
      }
    }

    const laneIndex = this.getAssignedLaneIndex(state, itemId, timestamp)
    state.lanes[laneIndex]!.timestamp = timestamp
    state.lanes[laneIndex]!.lastFrame = this.currentFrame
    state.itemTimestamps.set(itemId, timestamp)
    return laneIndex
  }

  /** Whether other items took a shared lane to another time, and there's a lane to move to. */
  private hasLaneMovedOn(state: SourceState, itemId: string, laneIndex: number): boolean {
    return (
      state.laneAssignments[laneIndex]! > 1 &&
      state.lanes[laneIndex]!.timestamp !== state.itemTimestamps.get(itemId) &&
      this.hasSpareLane(state)
    )
  }

  private hasSpareLane(state: SourceState): boolean {
    return (
      state.lanes.length < this.maxLanesPerSource ||
      state.laneAssignments.includes(0) ||
      state.lanes.some((lane) => this.isLaneFree(lane))
    )
  }

  /**
   * Whether the items that read a lane have left the frame. An export's lanes
   * free up at the cut. The preview also reads ahead of the frame it shows and
   * shares its pool between renderers, so there a lane frees up once the frames
   * `beginFrame` counts as recent are past.
   */
  private isLaneFree(lane: SourceLane): boolean {
    const recentFrames = this.purpose === 'export' ? 1 : 2 * this.frameRenderers
    return lane.reads === 0 && lane.lastFrame <= this.currentFrame - recentFrames
  }

  /**
   * The lane among `lanes` that reads on to `timestamp` soonest, or -1: the
   * piece after a cut then reads on from where the one before it stopped,
   * instead of decoding again from a keyframe.
   */
  private findLaneBehind(state: SourceState, timestamp: number, lanes: 'any' | 'free'): number {
    let closest = -1
    let shortest = VideoFrameExtractor.FORWARD_JUMP_RESTART_SECONDS
    state.lanes.forEach((lane, index) => {
      if (lane.timestamp === null || (lanes === 'free' && !this.isLaneFree(lane))) return
      const ahead = timestamp - lane.timestamp
      if (ahead < 0 || ahead > shortest) return
      closest = index
      shortest = ahead
    })
    return closest
  }

  /** Takes a free lane from the items that left it, for `itemId`. */
  private takeOverLane(state: SourceState, itemId: string, laneIndex: number): void {
    for (const [leftId, index] of state.itemLaneById) {
      if (index === laneIndex) this.unassignItem(leftId, state.src)
    }
    this.assignItemToLane(state, itemId, laneIndex)
  }

  private assignItemToLane(state: SourceState, itemId: string, laneIndex: number): void {
    this.unassignItem(itemId, state.src)
    state.itemLaneById.set(itemId, laneIndex)
    state.laneAssignments[laneIndex] = (state.laneAssignments[laneIndex] ?? 0) + 1
  }

  private getAssignedLaneIndex(state: SourceState, itemId: string, timestamp: number): number {
    this.ensurePrimaryLane(state)
    const existing = state.itemLaneById.get(itemId)
    if (existing !== undefined) return existing

    const behind = this.findLaneBehind(state, timestamp, 'free')
    if (behind >= 0) {
      this.takeOverLane(state, itemId, behind)
      return behind
    }

    let bestLane = 0
    let bestAssignments = Number.POSITIVE_INFINITY
    for (let i = 0; i < state.laneAssignments.length; i += 1) {
      const assignments = state.laneAssignments[i] ?? 0
      if (assignments < bestAssignments) {
        bestAssignments = assignments
        bestLane = i
      }
    }

    // Scale to a few lanes per source so simultaneous transition draws can
    // advance independent decode timelines without per-clip duplication.
    if (bestAssignments > 0 && state.lanes.length < this.maxLanesPerSource) {
      bestLane = state.lanes.length
      state.lanes.push(this.createLane(state))
      state.laneAssignments.push(0)
    } else if (bestAssignments > 0) {
      const oldest = state.lanes.reduce((a, b) => (b.lastFrame < a.lastFrame ? b : a))
      if (this.isLaneFree(oldest)) {
        bestLane = state.lanes.indexOf(oldest)
        this.takeOverLane(state, itemId, bestLane)
        return bestLane
      }
    }

    this.assignItemToLane(state, itemId, bestLane)
    return bestLane
  }

  private getExtractorForItem(itemId: string, src: string): VideoFrameExtractor | null {
    const state = this.sourceStates.get(src)
    if (!state) return null

    const laneIndex = state.itemLaneById.get(itemId) ?? 0
    const lane = state.lanes[laneIndex] ?? state.lanes[0]
    return lane?.extractor ?? null
  }

  private unassignItem(itemId: string, src: string): void {
    const state = this.sourceStates.get(src)
    if (!state) return

    state.itemTimestamps.delete(itemId)
    const laneIndex = state.itemLaneById.get(itemId)
    if (laneIndex !== undefined) {
      state.itemLaneById.delete(itemId)
      const prev = state.laneAssignments[laneIndex] ?? 0
      state.laneAssignments[laneIndex] = Math.max(0, prev - 1)
    }
  }

  private pruneIdleSource(src: string): void {
    const state = this.sourceStates.get(src)
    if (!state) return
    if (state.itemLaneById.size > 0) return
    if (this.hasWrapperForSource(src)) return

    const prune = () => {
      state.pruneTimer = null
      if (this.sourceStates.get(src) !== state || this.hasWrapperForSource(src)) return
      this.disposeSourceLanes(state)
      this.sourceStates.delete(src)
      this.notifyStatsChanged()
    }
    if (this.idleSourceGraceMs <= 0) {
      prune()
      return
    }
    if (state.pruneTimer) clearTimeout(state.pruneTimer)
    state.pruneTimer = setTimeout(prune, this.idleSourceGraceMs)
  }

  private hasWrapperForSource(src: string): boolean {
    for (const wrapperSrc of this.itemSources.values()) {
      if (wrapperSrc === src) return true
    }
    return false
  }

  private ensurePrimaryLane(state: SourceState): void {
    if (state.lanes.length > 0) return
    state.lanes.push(this.createLane(state))
    state.laneAssignments.push(0)
    this.notifyStatsChanged()
  }

  private touchSource(state: SourceState): void {
    state.lastUsed = performance.now()
  }

  private async withSourceOperation<T>(
    state: SourceState,
    itemId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    state.activeOperations += 1
    this.touchSource(state)
    state.lastFrame = this.currentFrame
    // Before anything is awaited: both sides of a transition ask at once, and
    // the incoming one picks a lane knowing the outgoing one still reads its own.
    const assigned = state.lanes[state.itemLaneById.get(itemId) ?? -1]
    if (assigned) assigned.lastFrame = this.currentFrame
    this.frameRead = true
    this.notifyStatsChanged()
    try {
      return await run()
    } finally {
      state.activeOperations = Math.max(0, state.activeOperations - 1)
      this.touchSource(state)
      this.evictExcessActiveSources(state.src)
      this.notifyStatsChanged()
    }
  }

  private evictExcessActiveSources(excludeSrc?: string): void {
    const active = [...this.sourceStates.values()].filter((state) => state.sourceReady)
    if (active.length <= this.maxActiveSources) return

    const candidates = active
      .filter(
        (state) =>
          state.src !== excludeSrc &&
          state.activeOperations === 0 &&
          !state.sourceInitPromise &&
          !this.isInRecentFrame(state),
      )
      .sort((a, b) => a.lastUsed - b.lastUsed)

    let activeCount = active.length
    for (const state of candidates) {
      if (activeCount <= this.maxActiveSources) break
      this.disposeSourceLanes(state)
      this.sourceEvictions += 1
      activeCount -= 1
    }
  }

  private isInRecentFrame(state: SourceState): boolean {
    return state.lastFrame > 0 && state.lastFrame > this.currentFrame - 2 * this.frameRenderers
  }

  /**
   * Opens a source again a while after its open failed, as a failure may pass:
   * a network read, a file not yet readable. Until then its inits answer false
   * at once, and each failure doubles the wait, so a source that never opens
   * costs an attempt now and then. It stops once no item uses the source.
   */
  private retryFailedOpen(state: SourceState): void {
    if (this.openRetryMs <= 0 || state.openRetryTimer) return
    const delay = state.openRetryDelayMs || this.openRetryMs
    state.openRetryDelayMs = Math.min(delay * 2, MAX_OPEN_RETRY_MS)
    state.openRetryTimer = setTimeout(() => {
      state.openRetryTimer = null
      if (this.sourceStates.get(state.src) !== state || !this.hasWrapperForSource(state.src)) return
      this.disposeSourceLanes(state)
      void this.initSource(state.src).then((ready) => {
        if (!ready) return
        for (const listener of this.recoveryListeners) listener(state.src)
      })
    }, delay)
  }

  private disposeSourceLanes(state: SourceState): void {
    if (state.openRetryTimer) {
      clearTimeout(state.openRetryTimer)
      state.openRetryTimer = null
    }
    for (const lane of state.lanes) {
      if (lane.idleTimer !== null) clearTimeout(lane.idleTimer)
      lane.extractor.dispose()
    }
    void state.opened?.then((opened) => opened?.input.dispose())
    state.opened = null
    state.lanes = []
    state.itemLaneById.clear()
    state.laneAssignments = []
    state.sourceInitPromise = null
    state.sourceReady = false
    state.sourceInitAttempted = false
    this.notifyStatsChanged()
  }

  private notifyStatsChanged(): void {
    this.onStatsChange?.(this.getStats())
  }
}

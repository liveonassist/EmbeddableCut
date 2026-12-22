/**
 * Video frame extractor using mediabunny for precise frame access.
 *
 * This replaces HTML5 video element seeking which is slow and imprecise.
 * Benefits:
 * - Precise frame-by-frame access (no seek delays)
 * - Pre-decoded frames for instant access
 * - No 500ms timeout fallbacks needed
 */

import type { NetworkPurpose } from '@/infrastructure/remote-media/network-scheduler'
import {
  createMediabunnyInputSource,
  MEDIA_INPUT_FORMAT_OPTIONS,
} from '@/infrastructure/browser/mediabunny-input-source'
import { getMediaTimeOrigin } from '@/infrastructure/browser/media-time-origin'
import { ensureProResDecoderRegistered } from '@/infrastructure/browser/register-prores-decoder'
import { createLogger } from '@/shared/logging/logger'
import { getAdaptiveStreamStart } from '@/shared/utils/keyframe-index-registry'
import { acquireScratchCanvas, releaseScratchCanvas } from './scratch-canvas-pool'

const log = createLogger('VideoFrameExtractor')

/** Types for dynamically imported mediabunny module */
interface MediabunnySink {
  samples(
    startTimestamp?: number,
    endTimestamp?: number,
  ): AsyncGenerator<MediabunnySample, void, unknown>
  samplesAtTimestamps(
    timestamps: Iterable<number> | AsyncIterable<number>,
  ): AsyncGenerator<MediabunnySample | null, void, unknown>
}

interface MediabunnyPacketSink {
  getKeyPacket(
    timestamp: number,
    options: { verifyKeyPackets: boolean },
  ): Promise<{ data: Uint8Array } | null>
}

interface MediabunnySample {
  timestamp: number
  duration?: number
  /** Clockwise turn the frame takes for display; `draw` applies it. */
  rotation?: 0 | 90 | 180 | 270
  draw?: (
    context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => void
  toVideoFrame(): VideoFrame | null
  close(): void
}

interface MediabunnyInput {
  getFormat(): Promise<{ mimeType: string }>
  getPrimaryVideoTrack(): Promise<MediabunnyVideoTrack | null>
  getPrimaryAudioTrack(): Promise<{ getFirstTimestamp(): Promise<number> } | null>
  computeDuration(): Promise<number>
  dispose(): void
}

interface MediabunnyVideoTrack {
  duration: number
  codec: string | null
  getDecoderConfig(): Promise<VideoDecoderConfig | null>
  getFirstTimestamp(): Promise<number>
  getFirstTimestampOrNull(): Promise<number | null>
  displayWidth: number
  displayHeight: number
  canDecode?: () => Promise<boolean>
  /** True if the track's samples may carry an alpha channel (e.g. VP9/VP8/AV1 with alpha, ProRes 4444). */
  canBeTransparent?: () => Promise<boolean>
}

export interface DrawFrameCaptureResult {
  success: boolean
  capturedFrame: ImageBitmap | VideoFrame | null
  capturedSourceTime: number | null
}

export interface CaptureFrameResult {
  success: boolean
  frame: ImageBitmap | VideoFrame | null
  sourceTime: number | null
  /** For a raw capture: how far clockwise the frame turns for display. */
  rotation?: 0 | 90 | 180 | 270
}

export interface CaptureFrameOptions {
  /**
   * The decoded frame itself, unturned, with its rotation beside it, instead
   * of a bitmap drawn upright: a GPU path converts and turns it itself, which
   * spares a draw onto a 2D canvas.
   */
  raw?: boolean
}

/**
 * Cooperative cancellation probe for long sample walks. Return false to abort
 * a blocking seek; the draw resolves as a plain miss with no failure
 * bookkeeping (no 3-strikes counting, no recovery attempt, no warning).
 */
export type VideoDrawContinuationCheck = () => boolean

const DRAW_CANCELLED = Symbol('video-frame-draw-cancelled')

/**
 * A source's demuxer, opened once for every extractor that reads it: each one
 * parsed the container's index again otherwise, about 29 MB for a four-hour
 * MP4. Whoever opens it disposes `input`.
 */
export interface OpenedVideoSource {
  input: MediabunnyInput
  videoTrack: MediabunnyVideoTrack
  /** The file timestamp of source time 0 (`getMediaTimeOrigin`). */
  timeOrigin: number
  /** In source time. */
  duration: number
  /** In source time; Infinity when the track has no picture. */
  firstSampleTime: number
  canBeTransparent: boolean
}

type InitFailureReporter = (
  message: string,
  data: Record<string, unknown>,
  level: 'warn' | 'error',
) => void

/** Opens `src` for decoding, or null where it has no video track this browser decodes. */
export async function openVideoSource(
  src: string,
  purpose: NetworkPurpose,
  reportFailure: InitFailureReporter,
): Promise<OpenedVideoSource | null> {
  let input: MediabunnyInput | null = null
  try {
    const [mb] = await Promise.all([import('mediabunny'), ensureProResDecoderRegistered()])
    const source = createMediabunnyInputSource(mb, src, { read: { purpose } })

    // Prefer direct file-backed reads for OPFS / file handles, with BlobSource
    // fallback for in-memory blob URLs we manage locally.
    input = new mb.Input({
      formats: mb.ALL_FORMATS,
      formatOptions: MEDIA_INPUT_FORMAT_OPTIONS,
      source,
    }) as unknown as MediabunnyInput

    const videoTrack = await input.getPrimaryVideoTrack()
    if (!videoTrack) {
      reportFailure('No video track found', {}, 'warn')
      input.dispose()
      return null
    }

    // Bail out if the track is genuinely undecodable. ProRes decodes through the
    // registered @mediabunny/prores decoder, so canDecode() reports it as decodable
    // and VideoSampleSink handles it like any other codec.
    if (typeof videoTrack.canDecode === 'function' && !(await videoTrack.canDecode())) {
      reportFailure('Video track is not decodable via mediabunny/WebCodecs', {}, 'warn')
      input.dispose()
      return null
    }

    // Resolve alpha capability once (codec/container-level signal). VideoSampleSink
    // decodes and merges alpha side-data automatically, so a transparent source
    // draws with real alpha — occlusion culling must know this to avoid hiding
    // the layers beneath a full-canvas transparent overlay.
    // NOTE: this is a *capability* signal ("may contain alpha"), not per-frame
    // truth. A fully-opaque clip in an alpha-capable container (VP8/VP9/AV1 with
    // alpha, ProRes 4444) will conservatively disable occlusion culling for the
    // layers beneath it — identical output, just a little more work. Opaque H.264
    // reports false, so the common case (plain video base track) keeps culling.
    const canBeTransparent =
      typeof videoTrack.canBeTransparent === 'function'
        ? await videoTrack.canBeTransparent().catch(() => true)
        : false

    const timeOrigin = await getMediaTimeOrigin(input)
    const [end, first] = await Promise.all([
      input.computeDuration(),
      videoTrack.getFirstTimestampOrNull().catch(() => null),
    ])
    return {
      input,
      videoTrack,
      timeOrigin,
      duration: end - timeOrigin,
      // An edit list can leave a gap before the first picture, even on an opaque track.
      firstSampleTime: (first ?? Infinity) - timeOrigin,
      canBeTransparent,
    }
  } catch (error) {
    reportFailure('Failed to initialize', { error }, 'error')
    input?.dispose()
    return null
  }
}

/** Whether an H.264 packet's picture is an IDR, which nothing after it refers past. */
function isAvcIdr(data: Uint8Array, config: VideoDecoderConfig | null): boolean {
  const isIdr = (offset: number) => (data[offset]! & 0x1f) === 5
  if (!config?.description) {
    for (let i = 0; i + 3 < data.length; i += 1) {
      if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && isIdr(i + 3)) return true
    }
    return false
  }
  // avcC: each NAL unit follows its length, whose own size the fifth byte holds.
  const { description } = config
  const avcC = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description)
  const lengthSize = (avcC[4]! & 3) + 1
  for (let at = 0; at + lengthSize < data.length;) {
    let length = 0
    for (let i = 0; i < lengthSize; i += 1) length = length * 256 + data[at + i]!
    if (isIdr(at + lengthSize)) return true
    at += lengthSize + length
  }
  return false
}

export class VideoFrameExtractor {
  private static readonly TIMESTAMP_EPSILON = 1e-4
  private static readonly LOOKAHEAD_TOLERANCE_SECONDS = 0.05
  private static readonly STREAM_BACKTRACK_SECONDS = 1.0
  /** Forward jump threshold: restart stream instead of reading through samples */
  static readonly FORWARD_JUMP_RESTART_SECONDS = 3.0

  private sink: MediabunnySink | null = null
  private packetSink: MediabunnyPacketSink | null = null
  private input: MediabunnyInput | null = null
  /** Whether this extractor opened `input`, and so disposes it. */
  private ownsInput = false
  private videoTrack: MediabunnyVideoTrack | null = null
  private duration: number = 0
  /**
   * The file timestamp of source time 0 (`getMediaTimeOrigin`). Callers speak
   * source time; the sink and every sample held here speak file time.
   */
  private timeOrigin = 0
  private firstSampleTime = Infinity
  private ready: boolean = false
  /**
   * Whether the decoded source can carry alpha (resolved once during init).
   * Consumed by occlusion culling so a full-canvas transparent video never
   * culls the layers beneath it. Defaults to false (opaque) until init runs.
   */
  private canBeTransparent: boolean = false
  private drawFailureCount = 0
  private sampleIterator: AsyncGenerator<MediabunnySample, void, unknown> | null = null
  private currentSample: MediabunnySample | null = null
  private nextSample: MediabunnySample | null = null
  private iteratorDone = false
  private streamGeneration = 0
  private disposed = false
  private lastRequestedTimestamp: number | null = null
  private sampleLoopError: unknown = null
  private lastFailureKind: 'none' | 'no-sample' | 'decode-error' = 'none'
  /**
   * Cached VideoFrame from the current sample.  Kept alive between draws so
   * that repeated draws of the same sample (common during transitions past the
   * clip's timeline end) reuse the same VideoFrame instead of calling
   * toVideoFrame() after a previous close() has invalidated the sample data.
   */
  private cachedVideoFrame: VideoFrame | null = null
  private cachedVideoFrameSample: MediabunnySample | null = null

  constructor(
    private src: string,
    private itemId: string,
    private options: {
      logFrameFailuresAsDebug?: boolean
      /** EmbeddableCut: what the frames are for, which sets a URL source's network priority. */
      purpose?: NetworkPurpose
      /**
       * The longest side, in pixels, frames of a source are captured at; the
       * source's when absent or null. The preview captures at the size it shows.
       */
      frameMaxDimension?: (src: string) => number | null
      /** The source opened for others too, which this extractor reads but leaves open. */
      openSource?: () => Promise<OpenedVideoSource | null>
    } = {},
  ) {}

  /**
   * Initialize the extractor - must be called before drawFrame()
   */
  async init(): Promise<boolean> {
    this.disposed = false
    const opened = this.options.openSource
      ? await this.options.openSource()
      : await openVideoSource(this.src, this.options.purpose ?? 'preview', (message, data, level) =>
          this.logInitFailure(message, { itemId: this.itemId, ...data }, level),
        )
    if (!opened) return false
    if (this.disposed) {
      if (!this.options.openSource) opened.input.dispose()
      return false
    }
    try {
      const mb = await import('mediabunny')
      this.input = opened.input
      this.ownsInput = !this.options.openSource
      this.videoTrack = opened.videoTrack
      this.canBeTransparent = opened.canBeTransparent
      this.timeOrigin = opened.timeOrigin
      this.duration = opened.duration
      this.firstSampleTime = opened.firstSampleTime

      this.sink = new mb.VideoSampleSink(
        this.videoTrack as unknown as ConstructorParameters<typeof mb.VideoSampleSink>[0],
      )

      this.packetSink = new mb.EncodedPacketSink(
        this.videoTrack as unknown as ConstructorParameters<typeof mb.EncodedPacketSink>[0],
      )

      this.ready = true
      log.debug('Initialized', {
        itemId: this.itemId,
        duration: this.duration,
        width: this.videoTrack.displayWidth,
        height: this.videoTrack.displayHeight,
      })

      return true
    } catch (error) {
      this.logInitFailure('Failed to initialize', { itemId: this.itemId, error }, 'error')
      return false
    }
  }

  private logInitFailure(message: string, data: Record<string, unknown>, level: 'warn' | 'error') {
    if (this.options.logFrameFailuresAsDebug) {
      log.debug(message, data)
      return
    }

    if (level === 'error') {
      log.error(message, data)
    } else {
      log.warn(message, data)
    }
  }

  /**
   * Draw a frame at the specified timestamp directly to canvas.
   * Properly manages VideoSample lifecycle by closing immediately after draw.
   */
  async drawFrame(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<boolean> {
    if (!this.ready || !this.sink) {
      return false
    }

    const maxTime = Math.max(0, this.duration - 0.001)
    const clampedTime = Math.max(0, Math.min(timestamp, maxTime)) + this.timeOrigin
    let lastError: unknown = this.sampleLoopError

    try {
      await this.ensureSampleForTimestamp(clampedTime, shouldContinue)
      const drawOk = this.drawCurrentSample(ctx, x, y, width, height)
      if (drawOk) {
        this.drawFailureCount = 0
        this.lastFailureKind = 'none'
        return true
      }

      lastError = this.sampleLoopError
      return this.reportDrawFailure(timestamp, clampedTime, lastError)
    } catch (error) {
      if (error === DRAW_CANCELLED) return false
      lastError = error
      this.sampleLoopError = error

      const recovered = await this.recoverAndPrime(clampedTime, error, shouldContinue)
      if (recovered) {
        const drawOk = this.drawCurrentSample(ctx, x, y, width, height)
        if (drawOk) {
          this.drawFailureCount = 0
          this.lastFailureKind = 'none'
          return true
        }
        lastError = this.sampleLoopError
      }

      this.lastFailureKind = this.lastFailureKind === 'no-sample' ? 'no-sample' : 'decode-error'
      return this.reportDrawFailure(timestamp, clampedTime, lastError)
    }
  }

  async drawFrameWithCapture(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamp: number,
    x: number,
    y: number,
    width: number,
    height: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<DrawFrameCaptureResult> {
    const success = await this.drawFrame(ctx, timestamp, x, y, width, height, shouldContinue)
    if (!success) {
      return {
        success: false,
        capturedFrame: null,
        capturedSourceTime: null,
      }
    }

    return {
      success: true,
      // At least as large as it was just drawn, as a zoomed-in clip is.
      capturedFrame: this.captureCurrentOrientedFrame(Math.max(width, height)),
      capturedSourceTime: this.currentSample
        ? this.currentSample.timestamp - this.timeOrigin
        : null,
    }
  }

  async captureFrame(
    timestamp: number,
    shouldContinue?: VideoDrawContinuationCheck,
    options: CaptureFrameOptions = {},
  ): Promise<CaptureFrameResult> {
    const duration = this.duration
    const clampedTime =
      (duration > 0
        ? Math.max(0, Math.min(timestamp, duration - VideoFrameExtractor.TIMESTAMP_EPSILON))
        : Math.max(0, timestamp)) + this.timeOrigin

    this.sampleLoopError = null
    this.lastFailureKind = 'none'

    try {
      await this.ensureSampleForTimestamp(clampedTime, shouldContinue)
      if (!this.currentSample || !this.currentSampleCoversTimestamp(clampedTime)) {
        this.lastFailureKind = 'no-sample'
        return { success: false, frame: null, sourceTime: null }
      }

      if (options.raw) {
        const frame = this.cloneCurrentVideoFrame()
        return {
          success: frame !== null,
          frame,
          sourceTime: this.currentSample.timestamp - this.timeOrigin,
          rotation: this.currentSample.rotation ?? 0,
        }
      }
      return {
        success: true,
        frame: this.captureCurrentOrientedFrame(),
        sourceTime: this.currentSample.timestamp - this.timeOrigin,
      }
    } catch (error) {
      if (error === DRAW_CANCELLED) {
        return { success: false, frame: null, sourceTime: null }
      }
      this.sampleLoopError = error
      this.lastFailureKind = 'decode-error'
      return { success: false, frame: null, sourceTime: null }
    }
  }

  private async ensureSampleForTimestamp(
    timestamp: number,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<void> {
    if (!this.sink) return
    if (shouldContinue && !shouldContinue()) throw DRAW_CANCELLED

    // Use a forward sample stream instead of samplesAtTimestamps/getSample.
    // Mediabunny's timestamp-based path can flush decoders at GOP boundaries;
    // for some files that leads to repeated "key frame required after flush".
    if (!this.sampleIterator) {
      await this.resetSampleIterator(timestamp, 'init')
    } else if (
      this.lastRequestedTimestamp !== null &&
      timestamp + VideoFrameExtractor.TIMESTAMP_EPSILON < this.lastRequestedTimestamp &&
      !this.currentSampleCoversTimestamp(timestamp)
    ) {
      // Timeline time moved backward for this clip. Restart stream.
      await this.resetSampleIterator(timestamp, 'backward')
    } else if (
      this.lastRequestedTimestamp !== null &&
      timestamp - this.lastRequestedTimestamp > VideoFrameExtractor.FORWARD_JUMP_RESTART_SECONDS
    ) {
      // Large forward jump — restart stream at new position instead of reading
      // through hundreds of samples. Faster than sequential iteration.
      await this.resetSampleIterator(timestamp, 'backward')
    }

    this.lastRequestedTimestamp = timestamp

    while (true) {
      if (shouldContinue && !shouldContinue()) throw DRAW_CANCELLED
      const candidate = await this.peekNextSample()
      if (shouldContinue && !shouldContinue()) throw DRAW_CANCELLED
      if (!candidate) break
      if (candidate.timestamp <= timestamp + VideoFrameExtractor.TIMESTAMP_EPSILON) {
        // Moving to a new sample — release the cached VideoFrame first
        // so it's closed before the old sample is closed.
        this.closeCachedVideoFrame()
        this.closeSample(this.currentSample)
        this.currentSample = candidate
        this.nextSample = null
        continue
      }

      // If this is the first sample after stream start/restart and it's only
      // slightly ahead of the requested timestamp, use it to avoid false misses
      // caused by timestamp quantization/drift.
      if (
        !this.currentSample &&
        candidate.timestamp - timestamp <= VideoFrameExtractor.LOOKAHEAD_TOLERANCE_SECONDS
      ) {
        this.currentSample = candidate
        this.nextSample = null
      }
      break
    }
  }

  private currentSampleCoversTimestamp(timestamp: number): boolean {
    const sample = this.currentSample
    if (!sample) {
      return false
    }

    if (sample.timestamp > timestamp + VideoFrameExtractor.TIMESTAMP_EPSILON) {
      return false
    }

    if (
      typeof sample.duration !== 'number' ||
      !Number.isFinite(sample.duration) ||
      sample.duration <= 0
    ) {
      return true
    }

    return sample.timestamp + sample.duration >= timestamp - VideoFrameExtractor.TIMESTAMP_EPSILON
  }

  private async peekNextSample(): Promise<MediabunnySample | null> {
    if (this.nextSample) {
      return this.nextSample
    }
    if (!this.sampleIterator || this.iteratorDone) {
      return null
    }

    const iterator = this.sampleIterator
    const generation = this.streamGeneration
    const nextResult = await iterator.next()
    if (this.disposed || generation !== this.streamGeneration || iterator !== this.sampleIterator) {
      if (!nextResult.done) this.closeSample(nextResult.value)
      return null
    }
    if (nextResult.done) {
      this.iteratorDone = true
      return null
    }

    this.nextSample = nextResult.value
    return this.nextSample
  }

  private async resetSampleIterator(
    startTimestamp: number,
    reason: 'init' | 'backward' | 'recover',
  ): Promise<void> {
    this.closeStreamState()
    const generation = this.streamGeneration
    const startsAtIdr = await this.decodesFromIdr(startTimestamp)
    if (!this.sink || generation !== this.streamGeneration) return

    // Otherwise use keyframe index for precise backtrack; fall back to fixed
    // 1.0s. The index holds source times.
    const adaptiveStart = startsAtIdr
      ? null
      : getAdaptiveStreamStart(this.src, startTimestamp - this.timeOrigin)
    const streamStart = startsAtIdr
      ? startTimestamp + VideoFrameExtractor.TIMESTAMP_EPSILON
      : adaptiveStart !== null
        ? adaptiveStart + this.timeOrigin
        : Math.max(this.timeOrigin, startTimestamp - VideoFrameExtractor.STREAM_BACKTRACK_SECONDS)
    if (reason === 'recover') {
      log.debug('Restarting mediabunny sample stream', {
        itemId: this.itemId,
        reason,
        startTimestamp,
        streamStart,
        adaptive: adaptiveStart !== null,
      })
    }

    this.sampleIterator = this.sink.samples(streamStart, Infinity)
    this.iteratorDone = false
    this.lastRequestedTimestamp = null
  }

  /**
   * Whether the key packet the frame at `timestamp` decodes from is an H.264
   * IDR, so a stream may start at the frame itself: from an earlier start,
   * mediabunny decodes the group of pictures before it too. An open GOP's key
   * packet isn't one, and keeps the earlier start (`getAdaptiveStreamStart`).
   */
  private async decodesFromIdr(timestamp: number): Promise<boolean> {
    if (this.videoTrack?.codec !== 'avc' || !this.packetSink) return false
    try {
      const [packet, config] = await Promise.all([
        this.packetSink.getKeyPacket(timestamp + VideoFrameExtractor.TIMESTAMP_EPSILON, {
          verifyKeyPackets: true,
        }),
        this.videoTrack.getDecoderConfig(),
      ])
      return packet !== null && isAvcIdr(packet.data, config)
    } catch {
      // The stream reads the same packets, and reports what's wrong with them.
      return false
    }
  }

  private drawCurrentSample(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
  ): boolean {
    const sample = this.currentSample
    if (!sample) {
      this.lastFailureKind = 'no-sample'
      return false
    }

    try {
      // Phone videos commonly store landscape pixels with 90/270 degree
      // rotation metadata. VideoSample.draw() honors that metadata, while a
      // raw VideoFrame draw does not.
      if (typeof sample.draw !== 'function') {
        this.lastFailureKind = 'decode-error'
        return false
      }
      sample.draw(ctx, x, y, width, height)
      return true
    } catch (error) {
      // Draw failed — discard the cached frame so next attempt gets a fresh one
      this.closeCachedVideoFrame()
      this.sampleLoopError = error
      this.lastFailureKind = 'decode-error'
      return false
    }
  }

  private getOrCreateCurrentVideoFrame(): VideoFrame | null {
    const sample = this.currentSample
    if (!sample) {
      this.lastFailureKind = 'no-sample'
      return null
    }

    // Reuse cached VideoFrame if we're drawing the same sample again.
    // This is critical for transitions: the outgoing clip is rendered past
    // its timeline end, which means the sample iterator is exhausted and
    // the same last sample is drawn for many consecutive frames. Calling
    // toVideoFrame() after a previous VideoFrame was closed can return an
    // empty/invalidated frame because the decoded buffer was released.
    let videoFrame = this.cachedVideoFrame
    if (!videoFrame || this.cachedVideoFrameSample !== sample) {
      this.closeCachedVideoFrame()
      videoFrame = sample.toVideoFrame()
      if (!videoFrame) {
        this.sampleLoopError = new Error('Decoded sample could not be converted to VideoFrame')
        this.lastFailureKind = 'decode-error'
        return null
      }
      this.cachedVideoFrame = videoFrame
      this.cachedVideoFrameSample = sample
    }

    return videoFrame
  }

  private cloneCurrentVideoFrame(): VideoFrame | null {
    const videoFrame = this.getOrCreateCurrentVideoFrame()
    if (!videoFrame) {
      return null
    }

    try {
      return videoFrame.clone()
    } catch (error) {
      this.sampleLoopError = error
      return null
    }
  }

  private captureCurrentOrientedFrame(drawnLongestSide = 0): ImageBitmap | VideoFrame | null {
    const sample = this.currentSample
    if (!sample) {
      this.lastFailureKind = 'no-sample'
      return null
    }

    const sourceWidth = Math.round(this.videoTrack?.displayWidth ?? 0)
    const sourceHeight = Math.round(this.videoTrack?.displayHeight ?? 0)
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      return this.cloneCurrentVideoFrame()
    }

    if (typeof sample.draw !== 'function') return this.cloneCurrentVideoFrame()
    const limit = this.options.frameMaxDimension?.(this.src) ?? null
    const maxDimension = limit === null ? null : Math.max(limit, Math.ceil(drawnLongestSide))
    const scale =
      maxDimension === null ? 1 : Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight))
    const width = Math.max(1, Math.round(sourceWidth * scale))
    const height = Math.max(1, Math.round(sourceHeight * scale))
    // EmbeddableCut: a scratch canvas, not a new one at source size (up to 4K)
    // for every captured scrub frame.
    let scratch: ReturnType<typeof acquireScratchCanvas> = null
    try {
      scratch = acquireScratchCanvas(width, height)
      if (!scratch) return this.cloneCurrentVideoFrame()
      sample.draw(scratch.ctx, 0, 0, width, height)
      // Hands over the canvas's pixels, where createImageBitmap copied them again.
      return scratch.canvas.transferToImageBitmap()
    } catch (error) {
      this.sampleLoopError = error
      return this.cloneCurrentVideoFrame()
    } finally {
      if (scratch) releaseScratchCanvas(scratch.canvas)
    }
  }

  private closeCachedVideoFrame(): void {
    if (this.cachedVideoFrame) {
      try {
        this.cachedVideoFrame.close()
      } catch {
        // Ignore close errors
      }
      this.cachedVideoFrame = null
      this.cachedVideoFrameSample = null
    }
  }

  private async recoverAndPrime(
    timestamp: number,
    error: unknown,
    shouldContinue?: VideoDrawContinuationCheck,
  ): Promise<boolean> {
    const message = error instanceof Error ? error.message : String(error)
    const looksRecoverable = /key frame|configure\(\)|flush\(\)|InvalidStateError|decode/i.test(
      message,
    )
    if (!looksRecoverable) {
      return false
    }

    try {
      await this.resetSampleIterator(timestamp, 'recover')
      await this.ensureSampleForTimestamp(timestamp, shouldContinue)
      return this.currentSample !== null
    } catch (recoveryError) {
      if (recoveryError === DRAW_CANCELLED) throw recoveryError
      this.sampleLoopError = recoveryError
      this.lastFailureKind = 'decode-error'
      return false
    }
  }

  /**
   * Ends the decoder stream and the frames it decoded ahead, keeping the
   * source open: the next draw restarts at its keyframe.
   */
  // Called by the shared extractor pool's idle close, which static tracing misses
  // fallow-ignore-next-line unused-class-member
  closeStream(): void {
    this.closeStreamState()
  }

  private closeStreamState(): void {
    const iterator = this.sampleIterator
    this.sampleIterator = null
    this.streamGeneration += 1
    if (iterator) {
      void iterator.return().catch(() => {})
    }
    this.iteratorDone = true
    this.lastRequestedTimestamp = null
    this.sampleLoopError = null
    // Close cached VideoFrame before closing the sample it references
    this.closeCachedVideoFrame()
    this.closeSample(this.currentSample)
    this.closeSample(this.nextSample)
    this.currentSample = null
    this.nextSample = null
  }

  private closeSample(sample: MediabunnySample | null): void {
    if (!sample) return
    try {
      sample.close()
    } catch {
      // Ignore close errors
    }
  }

  private reportDrawFailure(timestamp: number, clampedTime: number, error: unknown): boolean {
    this.drawFailureCount += 1
    const shouldWarn = this.drawFailureCount <= 3 || this.drawFailureCount % 20 === 0
    const logData = {
      itemId: this.itemId,
      timestamp,
      clampedTime,
      duration: this.duration,
      failures: this.drawFailureCount,
      reason: this.lastFailureKind,
      error: error instanceof Error ? error.message : String(error),
    }

    if (shouldWarn && !this.options.logFrameFailuresAsDebug) {
      log.warn('Mediabunny frame extraction failed', logData)
    } else {
      log.debug('Mediabunny frame extraction failed', logData)
    }
    return false
  }

  getLastFailureKind(): 'none' | 'no-sample' | 'decode-error' {
    return this.lastFailureKind
  }

  /**
   * Whether samplesAtTimestamps has been disabled for this source due to
   * decoder errors (falls back to the safe samples() streaming path).
   */
  private batchDisabled = false

  /**
   * Batch-prewarm multiple timestamps using mediabunny's optimized
   * samplesAtTimestamps() pipeline. This decodes each packet at most
   * once when timestamps are sorted ascending.
   *
   * Used for background scrub prewarm where multiple nearby frames are
   * decoded speculatively. Does NOT update the streaming samples() iterator
   * state — the two paths are independent.
   *
   * Returns the number of successfully decoded frames. Returns -1 if
   * batch mode has been disabled for this source (caller should fall back
   * to sequential drawFrame calls).
   */
  async prewarmBatch(
    ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
    timestamps: number[],
    x: number,
    y: number,
    width: number,
    height: number,
  ): Promise<number> {
    if (this.batchDisabled || !this.ready || !this.sink || timestamps.length === 0) {
      return -1
    }

    let decoded = 0
    try {
      const fileTimes = timestamps.map((timestamp) => timestamp + this.timeOrigin)
      for await (const sample of this.sink.samplesAtTimestamps(fileTimes)) {
        if (!sample) continue
        try {
          if (typeof sample.draw === 'function') {
            sample.draw(ctx, x, y, width, height)
            decoded++
          }
        } finally {
          sample.close()
        }
      }
      return decoded
    } catch (error) {
      // "key frame required after flush" or similar decoder error —
      // disable batch mode for this source permanently.
      const message = error instanceof Error ? error.message : String(error)
      const isDecoderFlushError = /key frame|flush|InvalidStateError/i.test(message)
      if (isDecoderFlushError) {
        log.warn('Disabling batch prewarm for source (decoder flush error)', {
          itemId: this.itemId,
          error: message,
          decoded,
        })
        this.batchDisabled = true
      }
      return decoded > 0 ? decoded : -1
    }
  }

  /**
   * Whether batch prewarm (samplesAtTimestamps) is available for this source.
   */
  isBatchPrewarmAvailable(): boolean {
    return !this.batchDisabled && this.ready && this.sink !== null
  }

  /**
   * Get video dimensions
   */
  getDimensions(): { width: number; height: number } {
    if (!this.videoTrack) {
      return { width: 1920, height: 1080 }
    }
    return {
      width: this.videoTrack.displayWidth,
      height: this.videoTrack.displayHeight,
    }
  }

  /**
   * Get video duration in seconds
   */
  getDuration(): number {
    return this.duration
  }

  /**
   * Whether the source may carry alpha (resolved during init). Used by occlusion
   * culling so a full-canvas transparent video does not cull the layers below it.
   * A source that is not ready (init failed or still pending) cannot paint any
   * pixels, so it must never be treated as an opaque occluder either — otherwise
   * a full-canvas video that failed to init would cull every layer beneath it
   * and the frame would render as a black card.
   */
  // Called via the shared extractor pool (shared-video-extractor.ts getItemCanBeTransparent), which static tracing misses
  // fallow-ignore-next-line unused-class-member
  getCanBeTransparent(sourceTime: number): boolean {
    return this.canBeTransparent || !this.ready || sourceTime < this.firstSampleTime
  }

  /**
   * Clean up resources
   */
  dispose(): void {
    this.disposed = true
    this.closeStreamState()

    try {
      // mediabunny Input lifecycle API is dispose(); close() is not guaranteed.
      if (this.ownsInput) this.input?.dispose()
    } catch {
      // Ignore dispose errors
    }
    this.sink = null
    this.packetSink = null
    this.input = null
    this.videoTrack = null
    this.ready = false
    this.drawFailureCount = 0
    this.lastFailureKind = 'none'
  }
}

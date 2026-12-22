import type { VideoItem } from '@/types/timeline'
import type { CaptureFrameResult } from './canvas-video-extractor'
import type { RenderTimelineSpan } from './render-span'
import { resolveVideoRenderSourceTimeSeconds } from './render-span'
import type { VideoFrameSource } from './shared-video-extractor'

/**
 * What every window may hold together: 86 raw 8-bit 4:2:0 frames of 1080p, or
 * 21 of 4K; as bitmaps 32 and 8.
 */
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024
/** The longest window, x264's default keyframe interval. */
const MAX_WINDOW_FRAMES = 250
/** An item's first window, all that a single frame grab decodes. */
const FIRST_WINDOW_FRAMES = 4
const FIRST_WINDOW_MAX_BYTES = 96 * 1024 * 1024
const MIN_WINDOW_FRAMES = 2

export interface ReversedVideoFrame {
  /** The cache's to close. Stays open until the item's next request. */
  frame: ImageBitmap | VideoFrame
  /** `frame` is the decoded one, unturned, for a GPU path to convert. */
  raw: boolean
  /** How far clockwise a raw frame turns for display. */
  rotation: NonNullable<CaptureFrameResult['rotation']>
}

interface CachedFrame extends ReversedVideoFrame {
  bytes: number
}

interface ItemWindow {
  raw: boolean
  /** Frames by the source time asked for, null where none decoded. */
  frames: Map<number, CachedFrame | null>
  /** The earliest source time in it, which plays last. */
  startTime: number
  frameBytes: number
  /** Settles once every frame is in. */
  building: Promise<void> | null
  /** The cache's request counts when this window was started and last read. */
  started: number
  read: number
  /** The frame and source time last asked of it. */
  lastFrame: number
  lastTime: number
}

export interface ReverseVideoFrameRequest {
  item: VideoItem
  extractor: VideoFrameSource
  frame: number
  renderSpan: RenderTimelineSpan
  fps: number
  /** Takes decoded frames as they are, where the item's can be copied. */
  raw?: boolean
  /** Whether windows may grow past the first; not where frames are sought at random. */
  lookAhead: boolean
}

/**
 * Export-only cache for reversed clips.
 *
 * Rendering a reversed clip naively asks the decoder for source timestamps in
 * descending order, and each one restarts it at the keyframe before. This
 * cache decodes a window of coming output frames in ascending source order and
 * serves them back in timeline order. An item played on from its first window
 * gets the longest its share of the bytes holds, towards a whole GOP, so few
 * restarts are left; frames are let go as they pass.
 */
export class ReverseVideoFrameCache {
  private readonly windows = new Map<string, ItemWindow>()
  private readonly bitmapItems = new Set<string>()
  private requests = 0

  constructor(private readonly maxBytes = DEFAULT_MAX_BYTES) {}

  async getFrame(request: ReverseVideoFrameRequest): Promise<ReversedVideoFrame | null> {
    const { id } = request.item
    const time = this.sourceTimeAt(request, request.frame)
    let window = this.windows.get(id)
    while (window?.building) {
      await window.building
      window = this.windows.get(id)
    }
    const raw = request.raw === true && !this.bitmapItems.has(id)
    if (!window || window.raw !== raw || !window.frames.has(time)) {
      window = this.startWindow(request, raw, time, window)
      await window.building
    }
    const cached = window.frames.get(time) ?? null
    window.read = ++this.requests
    // A clip shown twice in one frame reads two times of its window by turns.
    this.releaseAfter(window, Math.max(time, window.lastTime))
    window.lastFrame = request.frame
    window.lastTime = time
    return cached
  }

  /** Serves `itemId` bitmaps from now on: its raw frames are none the GPU path converts. */
  useBitmaps(itemId: string): void {
    this.bitmapItems.add(itemId)
  }

  dispose(): void {
    for (const window of this.windows.values()) this.closeFrames(window)
    this.windows.clear()
    this.bitmapItems.clear()
  }

  private startWindow(
    request: ReverseVideoFrameRequest,
    raw: boolean,
    time: number,
    previous: ItemWindow | undefined,
  ): ItemWindow {
    const { item, extractor, renderSpan } = request
    const { width, height } = extractor.getDimensions()
    const bitmapBytes = Math.max(1, width * height * 4)
    const frameBytes = previous?.raw === raw ? previous.frameBytes : bitmapBytes
    // Playing on from the last window, not seeking.
    const playsOn =
      request.lookAhead &&
      previous !== undefined &&
      time < previous.startTime &&
      request.frame > previous.lastFrame &&
      request.frame - previous.lastFrame <= FIRST_WINDOW_FRAMES
    const share = this.shareBytes(item.id, previous)
    const [maxFrames, maxBytes] = playsOn
      ? [MAX_WINDOW_FRAMES, share]
      : [FIRST_WINDOW_FRAMES, Math.min(share, FIRST_WINDOW_MAX_BYTES)]
    const length = Math.max(
      MIN_WINDOW_FRAMES,
      Math.min(maxFrames, Math.floor(maxBytes / frameBytes)),
    )
    const endFrame = Math.min(renderSpan.from + renderSpan.durationInFrames, request.frame + length)
    const times = new Set([time])
    for (let frame = request.frame + 1; frame < endFrame; frame++) {
      times.add(this.sourceTimeAt(request, frame))
    }
    const ascending = [...times].sort((a, b) => a - b)

    const window: ItemWindow = {
      raw,
      frames: new Map(),
      startTime: ascending[0]!,
      frameBytes,
      building: null,
      started: this.requests,
      read: this.requests,
      lastFrame: request.frame,
      lastTime: time,
    }
    this.windows.set(item.id, window)
    window.building = this.fillWindow(window, request, ascending).finally(() => {
      window.building = null
      // Its last frame may still be on its way to the canvas or the GPU until here.
      if (previous) this.closeFrames(previous)
      if (this.windows.get(item.id) !== window) this.closeFrames(window)
    })
    return window
  }

  private async fillWindow(
    window: ItemWindow,
    { item, extractor }: ReverseVideoFrameRequest,
    times: number[],
  ): Promise<void> {
    let last: { sourceTime: number | null; cached: CachedFrame } | null = null
    for (const time of times) {
      if (this.windows.get(item.id) !== window) return
      const result = await extractor.captureFrame(
        time,
        undefined,
        window.raw ? { raw: true } : undefined,
      )
      if (!result.success || !result.frame) {
        window.frames.set(time, null)
        continue
      }
      // Slowed or held, neighbouring times show one source frame.
      if (last && result.sourceTime !== null && last.sourceTime === result.sourceTime) {
        result.frame.close()
        window.frames.set(time, last.cached)
        continue
      }
      const cached: CachedFrame | null = window.raw
        ? await this.copyRaw(result, item.id)
        : {
            frame: result.frame,
            raw: false,
            rotation: 0,
            bytes: window.frameBytes,
          }
      window.frames.set(time, cached)
      if (!cached) continue
      window.frameBytes = cached.bytes
      last = { sourceTime: result.sourceTime, cached }
    }
  }

  /**
   * A copy of a raw capture, which it closes: a hardware decoder stops once
   * enough of its own output frames are held. Null, and bitmaps from then on,
   * for a frame whose pixels only the browser can read.
   */
  private async copyRaw(captured: CaptureFrameResult, itemId: string): Promise<CachedFrame | null> {
    const source = captured.frame
    try {
      if (!(source instanceof VideoFrame) || !source.format || !source.visibleRect) {
        throw new Error('No pixels to copy')
      }
      const data = new ArrayBuffer(source.allocationSize())
      const layout = await source.copyTo(data)
      const bytes = data.byteLength
      // `transfer` isn't in TypeScript's types yet.
      const init = {
        format: source.format,
        codedWidth: source.visibleRect.width,
        codedHeight: source.visibleRect.height,
        displayWidth: source.displayWidth,
        displayHeight: source.displayHeight,
        timestamp: source.timestamp,
        colorSpace: source.colorSpace,
        layout,
        transfer: [data],
      }
      const frame = new VideoFrame(data, init)
      return { frame, raw: true, rotation: captured.rotation ?? 0, bytes }
    } catch {
      this.useBitmaps(itemId)
      return null
    } finally {
      source?.close()
    }
  }

  /**
   * How much `itemId`'s next window may hold: an equal share for each item
   * still playing. Longer windows of the others give up what plays last.
   */
  private shareBytes(itemId: string, previous: ItemWindow | undefined): number {
    const others = [...this.windows].filter(([id]) => id !== itemId)
    const playing = others.filter(([id, window]) => {
      // Not read since this item's last window began, so it's off screen.
      if (!previous || window.building || window.read > previous.started) return true
      this.closeFrames(window)
      this.windows.delete(id)
      return false
    })
    const share = this.maxBytes / (playing.length + 1)
    for (const [, window] of playing) {
      if (!window.building) this.trim(window, share)
    }
    return share
  }

  private trim(window: ItemWindow, maxBytes: number): void {
    const descending = [...window.frames.keys()].sort((a, b) => b - a)
    const kept = Math.max(MIN_WINDOW_FRAMES, Math.floor(maxBytes / window.frameBytes))
    if (descending.length <= kept) return
    window.startTime = descending[kept - 1]!
    this.release(window, descending.slice(kept))
  }

  private releaseAfter(window: ItemWindow, time: number): void {
    this.release(
      window,
      [...window.frames.keys()].filter((candidate) => candidate > time),
    )
  }

  /** Drops `times`, closing the frames no other time still shows. */
  private release(window: ItemWindow, times: number[]): void {
    if (times.length === 0) return
    const dropped = times.map((time) => window.frames.get(time))
    for (const time of times) window.frames.delete(time)
    const kept = new Set(window.frames.values())
    for (const cached of new Set(dropped)) {
      if (cached && !kept.has(cached)) cached.frame.close()
    }
  }

  private closeFrames(window: ItemWindow): void {
    this.release(window, [...window.frames.keys()])
  }

  private sourceTimeAt(request: ReverseVideoFrameRequest, frame: number): number {
    const time = resolveVideoRenderSourceTimeSeconds(
      request.item,
      request.renderSpan,
      frame,
      request.fps,
    )
    const duration = request.extractor.getDuration()
    return duration > 0 ? Math.max(0, Math.min(time, duration - 1e-4)) : time
  }
}

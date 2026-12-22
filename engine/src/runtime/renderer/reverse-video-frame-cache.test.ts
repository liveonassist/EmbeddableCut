import { describe, expect, it, vi } from 'vite-plus/test'
import type { VideoItem } from '@/types/timeline'
import type { VideoFrameSource } from './shared-video-extractor'
import { ReverseVideoFrameCache, type ReverseVideoFrameRequest } from './reverse-video-frame-cache'

function makeVideoFrame() {
  return { close: vi.fn() } as unknown as VideoFrame
}

function makeExtractor(): VideoFrameSource & {
  captureOrder: number[]
  closedFrames: VideoFrame[]
} {
  const closedFrames: VideoFrame[] = []
  const extractor = {
    captureOrder: [] as number[],
    closedFrames,
    async init() {
      return true
    },
    async drawFrame() {
      return false
    },
    async drawFrameWithCapture() {
      return { success: false, capturedFrame: null, capturedSourceTime: null }
    },
    async captureFrame(timestamp: number) {
      extractor.captureOrder.push(Math.round(timestamp * 30))
      const frame = makeVideoFrame()
      closedFrames.push(frame)
      return { success: true, frame, sourceTime: timestamp }
    },
    getLastFailureKind() {
      return 'none' as const
    },
    getDimensions() {
      return { width: 1920, height: 1080 }
    },
    getDuration() {
      return 10
    },
    getCanBeTransparent() {
      return false
    },
    async prewarmBatch() {
      return -1
    },
    isBatchPrewarmAvailable() {
      return false
    },
    dispose() {},
  }
  return extractor
}

function makeReversedItem(overrides: Partial<VideoItem> = {}): VideoItem {
  return {
    id: 'clip-1',
    type: 'video',
    src: 'file.mp4',
    from: 0,
    durationInFrames: 10,
    sourceStart: 0,
    sourceEnd: 10,
    sourceFps: 30,
    sourceDuration: 300,
    speed: 1,
    isReversed: true,
    transform: {
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      rotation: 0,
      opacity: 1,
    },
    ...overrides,
  } as VideoItem
}

function requestFor(
  extractor: VideoFrameSource,
  frame: number,
  item = makeReversedItem(),
): ReverseVideoFrameRequest {
  return {
    item,
    extractor,
    frame,
    renderSpan: { from: 0, durationInFrames: item.durationInFrames, sourceStart: 0 },
    fps: 30,
    lookAhead: true,
  }
}

const closedCount = (frames: VideoFrame[]) =>
  frames.filter((frame) => vi.mocked(frame.close).mock.calls.length > 0).length

describe('ReverseVideoFrameCache', () => {
  it('decodes a reversed export window in ascending source order', async () => {
    const cache = new ReverseVideoFrameCache()
    const extractor = makeExtractor()

    expect(await cache.getFrame(requestFor(extractor, 0))).not.toBeNull()
    expect(extractor.captureOrder).toEqual([6, 7, 8, 9])

    await cache.getFrame(requestFor(extractor, 1))
    expect(extractor.captureOrder).toEqual([6, 7, 8, 9])

    cache.dispose()
    for (const cachedFrame of extractor.closedFrames) {
      expect(cachedFrame.close).toHaveBeenCalledTimes(1)
    }
  })

  it('looks further ahead once a clip plays on, within its bytes', async () => {
    const frameBytes = 1920 * 1080 * 4
    const cache = new ReverseVideoFrameCache(frameBytes * 20)
    const extractor = makeExtractor()
    const item = makeReversedItem({ durationInFrames: 60, sourceEnd: 60 })

    let mostOpen = 0
    for (let frame = 0; frame < 60; frame++) {
      const shown = await cache.getFrame(requestFor(extractor, frame, item))
      expect(shown!.frame.close).not.toHaveBeenCalled()
      mostOpen = Math.max(
        mostOpen,
        extractor.closedFrames.length - closedCount(extractor.closedFrames),
      )
    }

    // Windows of 4, 20, 20 and 16 frames, each starting over at its earliest.
    const restarts = extractor.captureOrder.filter(
      (source, index, order) => index > 0 && source < order[index - 1]!,
    )
    expect(restarts).toEqual([36, 16, 0])
    expect(extractor.captureOrder).toHaveLength(60)
    // The frame last shown stays open until the next is.
    expect(mostOpen).toBeLessThanOrEqual(21)
  })

  it('keeps to the first window where frames are sought', async () => {
    const cache = new ReverseVideoFrameCache()
    const extractor = makeExtractor()
    const item = makeReversedItem({ durationInFrames: 60, sourceEnd: 60 })

    await cache.getFrame(requestFor(extractor, 0, item))
    await cache.getFrame(requestFor(extractor, 30, item))
    expect(extractor.captureOrder).toEqual([56, 57, 58, 59, 26, 27, 28, 29])

    await cache.getFrame({ ...requestFor(extractor, 34, item), lookAhead: false })
    expect(extractor.captureOrder.slice(8)).toEqual([22, 23, 24, 25])
  })

  it('splits its bytes between the clips playing', async () => {
    const frameBytes = 1920 * 1080 * 4
    const cache = new ReverseVideoFrameCache(frameBytes * 20)
    const [first, second] = [makeExtractor(), makeExtractor()]
    const items = ['first', 'second'].map((id) =>
      makeReversedItem({ id, durationInFrames: 60, sourceEnd: 60 }),
    )
    const open = (extractor: ReturnType<typeof makeExtractor>) =>
      extractor.closedFrames.length - closedCount(extractor.closedFrames)

    for (let frame = 0; frame < 5; frame++) {
      await cache.getFrame(requestFor(first, frame, items[0]))
    }
    expect(open(first)).toBe(20)

    for (let frame = 5; frame < 20; frame++) {
      await Promise.all([
        cache.getFrame(requestFor(first, frame, items[0])),
        cache.getFrame(requestFor(second, frame, items[1])),
      ])
      expect(open(first) + open(second)).toBeLessThanOrEqual(24)
    }
    expect(second.captureOrder.slice(4, 14)).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50])
  })

  it('shows a slowed clip the frame each time falls in, decoded once', async () => {
    const cache = new ReverseVideoFrameCache()
    const extractor = makeExtractor()
    const capture = extractor.captureFrame.bind(extractor)
    extractor.captureFrame = async (time) => {
      const captured = await capture(time)
      return { ...captured, sourceTime: Math.floor(time * 30 + 1e-3) }
    }
    const item = makeReversedItem({ speed: 0.5, durationInFrames: 20 })

    const shown = []
    for (let frame = 0; frame < 4; frame++) {
      shown.push((await cache.getFrame(requestFor(extractor, frame, item)))!.frame)
    }
    // Source frames 9, 8.5, 8 and 7.5.
    expect(shown[1]).toBe(shown[2])
    expect(new Set(shown).size).toBe(3)
  })

  it('copies raw frames, and closes the decoder’s own', async () => {
    const created: FakeVideoFrame[] = []
    class FakeVideoFrame {
      readonly format: string | null = 'I420'
      readonly visibleRect = { x: 0, y: 0, width: 4, height: 2 }
      readonly close = vi.fn()
      constructor() {
        created.push(this)
      }
      allocationSize() {
        return 12
      }
      async copyTo() {
        return []
      }
    }
    vi.stubGlobal('VideoFrame', FakeVideoFrame)
    try {
      const extractor = makeExtractor()
      const decoded: FakeVideoFrame[] = []
      let format: string | null = 'I420'
      extractor.captureFrame = async (time) => {
        const frame = Object.assign(new FakeVideoFrame(), { format })
        decoded.push(frame)
        return {
          success: true,
          frame: frame as unknown as VideoFrame,
          sourceTime: time,
          rotation: 90,
        }
      }
      const cache = new ReverseVideoFrameCache()

      const copied = await cache.getFrame({ ...requestFor(extractor, 0), raw: true })
      expect(copied).toMatchObject({ raw: true, rotation: 90 })
      expect(decoded).toHaveLength(4)
      expect(decoded).not.toContain(copied!.frame)
      for (const frame of decoded) expect(frame.close).toHaveBeenCalledTimes(1)

      // A frame kept on the GPU has no format to copy: the item gets bitmaps.
      format = null
      const opaque = makeReversedItem({ id: 'opaque' })
      expect(await cache.getFrame({ ...requestFor(extractor, 0, opaque), raw: true })).toBeNull()
      expect(
        await cache.getFrame({ ...requestFor(extractor, 1, opaque), raw: true }),
      ).toMatchObject({ raw: false })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

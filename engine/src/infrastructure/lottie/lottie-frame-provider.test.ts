// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  LottieExportProvider,
  mapTimelineFrameToLottieFrame,
  isRenderableLottieSrc,
} from './lottie-frame-provider'
import {
  registerObjectUrl,
  unregisterObjectUrl,
} from '@/infrastructure/browser/object-url-registry'

// Each dotlottie instance loads when a test says so.
const dotLottie = vi.hoisted(() => ({
  instances: [] as Array<{ src?: string; load: () => void; destroyed: boolean }>,
}))
vi.mock('@lottiefiles/dotlottie-web', () => ({
  DotLottie: class {
    static setWasmUrl() {}
    isLoaded = false
    private readonly state: { src?: string; load: () => void; destroyed: boolean }
    private onLoad: (() => void) | null = null
    constructor(config: { src?: string }) {
      this.state = {
        src: config.src,
        destroyed: false,
        load: () => {
          this.isLoaded = true
          this.onLoad?.()
        },
      }
      dotLottie.instances.push(this.state)
    }
    addEventListener(type: string, listener: () => void) {
      if (type === 'load') this.onLoad = listener
    }
    setFrame() {}
    destroy() {
      this.state.destroyed = true
    }
  },
}))

// Base input: project fps === animation fps and totalFrames 100, so 1 project
// frame maps to 1 lottie frame at speed 1 (elapsed === localFrame).
const base = {
  projectFps: 30,
  speed: 1,
  totalFrames: 100,
  frameRate: 30,
  loop: false,
}

describe('mapTimelineFrameToLottieFrame', () => {
  it('maps 1:1 when fps match and speed is 1', () => {
    expect(mapTimelineFrameToLottieFrame({ ...base, localFrame: 0 })).toBe(0)
    expect(mapTimelineFrameToLottieFrame({ ...base, localFrame: 42 })).toBe(42)
  })

  it('holds the final frame past the end when not looping', () => {
    // maxFrame = 99; segLen defaults to 99.
    expect(mapTimelineFrameToLottieFrame({ ...base, localFrame: 250 })).toBe(99)
  })

  it('wraps within the animation when looping', () => {
    // 100 frames (0..99), so the loop period is 100: frame 120 wraps to 120 % 100 = 20.
    expect(mapTimelineFrameToLottieFrame({ ...base, loop: true, localFrame: 120 })).toBe(20)
  })

  it('reaches the final frame before wrapping (no skipped last frame)', () => {
    // 10 frames (0..9): the last frame must render, then wrap back to 0.
    const tiny = { ...base, totalFrames: 10, loop: true }
    expect(mapTimelineFrameToLottieFrame({ ...tiny, localFrame: 9 })).toBe(9)
    expect(mapTimelineFrameToLottieFrame({ ...tiny, localFrame: 10 })).toBe(0)
  })

  it('scales by speed', () => {
    expect(mapTimelineFrameToLottieFrame({ ...base, speed: 2, localFrame: 10 })).toBe(20)
    // speed 0 freezes at the start frame.
    expect(mapTimelineFrameToLottieFrame({ ...base, speed: 0, localFrame: 50 })).toBe(0)
  })

  it('reverses playback from the segment end', () => {
    expect(mapTimelineFrameToLottieFrame({ ...base, reversed: true, localFrame: 0 })).toBe(99)
    expect(mapTimelineFrameToLottieFrame({ ...base, reversed: true, localFrame: 10 })).toBe(89)
  })

  it('confines playback to an in/out segment', () => {
    const seg = { ...base, segmentStart: 20, segmentEnd: 60 }
    expect(mapTimelineFrameToLottieFrame({ ...seg, localFrame: 0 })).toBe(20)
    expect(mapTimelineFrameToLottieFrame({ ...seg, localFrame: 15 })).toBe(35)
    // Past segment end without loop, holds segEnd.
    expect(mapTimelineFrameToLottieFrame({ ...seg, localFrame: 500 })).toBe(60)
    // Loop wraps within [20, 60] (41 frames): elapsed 50 → 20 + (50 % 41) = 29.
    expect(mapTimelineFrameToLottieFrame({ ...seg, loop: true, localFrame: 50 })).toBe(29)
  })

  it('freezes on a zero-length segment (poster frame)', () => {
    expect(
      mapTimelineFrameToLottieFrame({ ...base, segmentStart: 30, segmentEnd: 30, localFrame: 99 }),
    ).toBe(30)
  })

  it('ping-pong bounces at the segment ends', () => {
    const pp = { ...base, loop: true, loopMode: 'pingpong' as const }
    // segLen 99, period 198. At elapsed 99 it hits the far end (99).
    expect(mapTimelineFrameToLottieFrame({ ...pp, localFrame: 99 })).toBe(99)
    // At elapsed 150 it is on the way back: 198 - 150 = 48.
    expect(mapTimelineFrameToLottieFrame({ ...pp, localFrame: 150 })).toBe(48)
  })

  it('returns 0 for degenerate inputs', () => {
    expect(mapTimelineFrameToLottieFrame({ ...base, totalFrames: 0, localFrame: 10 })).toBe(0)
    expect(mapTimelineFrameToLottieFrame({ ...base, frameRate: 0, localFrame: 10 })).toBe(0)
  })
})

describe('isRenderableLottieSrc', () => {
  it('rejects empty/nullish sources', () => {
    expect(isRenderableLottieSrc('')).toBe(false)
    expect(isRenderableLottieSrc(undefined)).toBe(false)
    expect(isRenderableLottieSrc(null)).toBe(false)
  })

  it('accepts non-blob sources (http/data) without a registry check', () => {
    expect(isRenderableLottieSrc('https://cdn.example.com/a.lottie')).toBe(true)
    expect(isRenderableLottieSrc('data:application/json,{}')).toBe(true)
  })

  it('accepts a live blob URL but rejects a stale/unregistered one', () => {
    const liveUrl = 'blob:http://localhost/live-123'
    const staleUrl = 'blob:http://localhost/stale-456'
    registerObjectUrl(liveUrl, new Blob(['{}'], { type: 'application/json' }))

    expect(isRenderableLottieSrc(liveUrl)).toBe(true)
    // Never registered (e.g. persisted into a project or revoked after delete).
    expect(isRenderableLottieSrc(staleUrl)).toBe(false)

    unregisterObjectUrl(liveUrl)
    expect(isRenderableLottieSrc(liveUrl)).toBe(false)
  })
})

describe('LottieExportProvider', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        constructor(
          readonly width: number,
          readonly height: number,
        ) {}
      },
    )
  })

  afterEach(() => {
    dotLottie.instances.length = 0
    vi.unstubAllGlobals()
  })

  const settles = (promise: Promise<void>) =>
    Promise.race([
      promise.then(() => 'settled'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 50)),
    ])
  const loaded = async (count: number) => {
    await vi.waitFor(() => expect(dotLottie.instances).toHaveLength(count))
    return dotLottie.instances[count - 1]!
  }

  it('settles a preload whose renderer was released before it loaded', async () => {
    const provider = new LottieExportProvider()
    const preload = provider.preload('anim', 'https://x/a.json', 64, 64)
    await loaded(1)

    provider.release('anim')
    expect(await settles(preload)).toBe('settled')
    expect(provider.get('anim')).toBeUndefined()
  })

  it('installs nothing from a rebuild of a key released while it loaded', async () => {
    const provider = new LottieExportProvider()
    const preload = provider.preload('anim', 'https://x/a.json', 64, 64, undefined, 'plain')
    ;(await loaded(1)).load()
    await preload
    const rebuild = provider.rebuild('anim', 'https://x/a.json', 64, 64, '{}', 'recoloured')
    const rebuilt = await loaded(2)

    provider.release('anim')
    rebuilt.load()
    await rebuild
    expect(provider.get('anim')).toBeUndefined()
    expect(rebuilt.destroyed).toBe(true)
  })

  it('lists a key whose first renderer is still loading, so releasing what it lists voids it', async () => {
    const provider = new LottieExportProvider()
    const rebuild = provider.rebuild('anim', 'https://x/a.json', 64, 64, undefined, 'plain')
    const building = await loaded(1)

    for (const key of [...provider.keys()]) provider.release(key)
    building.load()
    await rebuild
    expect(provider.get('anim')).toBeUndefined()
    expect(building.destroyed).toBe(true)
  })

  it('installs nothing from a rebuild still loading when it is destroyed', async () => {
    const provider = new LottieExportProvider()
    const rebuild = provider.rebuild('anim', 'https://x/a.json', 64, 64, undefined, 'plain')
    const building = await loaded(1)

    provider.destroy()
    building.load()
    await rebuild
    expect(provider.get('anim')).toBeUndefined()
    expect(building.destroyed).toBe(true)
  })
})

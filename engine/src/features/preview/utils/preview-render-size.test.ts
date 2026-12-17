import { describe, expect, it } from 'vite-plus/test'
import { canKeepPreviewRenderSize, getRealtimePreviewRenderSize } from './preview-render-size'

describe('getRealtimePreviewRenderSize', () => {
  it('renders a 4K project near the visible device-pixel size', () => {
    expect(
      getRealtimePreviewRenderSize(
        { width: 3840, height: 2160 },
        { width: 984, height: 554 },
        1,
        1.5,
      ),
    ).toEqual({ width: 1504, height: 846 })
  })

  it('renders a 1080p project at the panel size, not the project size', () => {
    expect(
      getRealtimePreviewRenderSize(
        { width: 1920, height: 1080 },
        { width: 640, height: 360 },
        1,
        1,
      ),
    ).toEqual({ width: 640, height: 360 })
    expect(
      getRealtimePreviewRenderSize(
        { width: 1920, height: 1080 },
        { width: 640, height: 360 },
        1,
        2,
      ),
    ).toEqual({ width: 1280, height: 720 })
  })

  it('scales the size by the preview quality', () => {
    expect(
      getRealtimePreviewRenderSize(
        { width: 1920, height: 1080 },
        { width: 1280, height: 720 },
        0.5,
        1,
      ),
    ).toEqual({ width: 640, height: 360 })
  })

  it('does not upscale projects smaller than the panel', () => {
    expect(
      getRealtimePreviewRenderSize(
        { width: 1280, height: 720 },
        { width: 1600, height: 900 },
        1,
        2,
      ),
    ).toEqual({ width: 1280, height: 720 })
  })

  it('caps a large fullscreen preview to roughly 1080p', () => {
    const result = getRealtimePreviewRenderSize(
      { width: 3840, height: 2160 },
      { width: 3000, height: 1688 },
      1,
      2,
    )
    expect(result.width * result.height).toBeLessThanOrEqual(1920 * 1080 * 1.02)
    expect(result.width / result.height).toBeCloseTo(16 / 9, 2)
  })
})

describe('canKeepPreviewRenderSize', () => {
  const current = { width: 960, height: 540 }

  it('keeps a size through small panel changes either way', () => {
    expect(canKeepPreviewRenderSize(current, { width: 992, height: 558 })).toBe(true)
    expect(canKeepPreviewRenderSize(current, { width: 800, height: 450 })).toBe(true)
  })

  it('rebuilds when the panel grows past a bucket or shrinks by more than a fifth', () => {
    expect(canKeepPreviewRenderSize(current, { width: 1024, height: 576 })).toBe(false)
    expect(canKeepPreviewRenderSize(current, { width: 736, height: 414 })).toBe(false)
  })

  it('rebuilds for a lower quality or a different shape', () => {
    expect(canKeepPreviewRenderSize(current, { width: 480, height: 270 })).toBe(false)
    expect(canKeepPreviewRenderSize(current, { width: 960, height: 960 })).toBe(false)
  })
})

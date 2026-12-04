// @vitest-environment node
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { ShapeItem, TextItem, TimelineItem } from '@/types/timeline'
import type { ItemKeyframes } from '@/types/keyframe'

vi.mock('@/infrastructure/gpu-shared/gpu-readback', () => ({ copyImageToTexture: vi.fn() }))

const { GpuLayerCache } = await import('./gpu-layer-cache')

const text = (extra: Partial<TextItem> = {}): TextItem =>
  ({
    id: 'title',
    type: 'text',
    trackId: 't1',
    from: 0,
    durationInFrames: 30,
    label: 'title',
    text: 'Hello',
    color: '#ffffff',
    ...extra,
  }) as TextItem

const shape = (extra: Partial<ShapeItem> = {}): ShapeItem =>
  ({
    id: 'box',
    type: 'shape',
    trackId: 't1',
    from: 0,
    durationInFrames: 30,
    label: 'box',
    shapeType: 'rectangle',
    fillColor: '#ff0000',
    ...extra,
  }) as ShapeItem

function fakeDevice() {
  const textures: Array<{ destroyed: boolean; destroy(): void }> = []
  const device = {
    createTexture: vi.fn(() => {
      const texture = {
        destroyed: false,
        destroy() {
          this.destroyed = true
        },
      }
      textures.push(texture)
      return texture
    }),
  } as unknown as GPUDevice
  return { device, textures }
}

const canvas = { width: 64, height: 36 } as OffscreenCanvas

describe('GpuLayerCache', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 })
  })

  it('keeps only items that draw the same on every frame', () => {
    const cache = new GpuLayerCache(fakeDevice().device)
    expect(cache.signatureOf(text(), undefined, false)).not.toBeNull()
    expect(cache.signatureOf(shape(), undefined, false)).not.toBeNull()

    const keyframes = { itemId: 'title', properties: [] } as ItemKeyframes
    expect(cache.signatureOf(text(), keyframes, false)).toBeNull()
    expect(cache.signatureOf(text(), undefined, true)).toBeNull()
    expect(
      cache.signatureOf(text({ transformParent: { parentId: 'p' } } as never), undefined, false),
    ).toBeNull()
    expect(
      cache.signatureOf(text({ textMotion: { preset: 'typewriter' } } as never), undefined, false),
    ).toBeNull()
    expect(
      cache.signatureOf({ ...shape(), type: 'video' } as unknown as TimelineItem, undefined, false),
    ).toBeNull()
  })

  it('serves a layer while its item shows unchanged, and redraws it once it changes', () => {
    const { device, textures } = fakeDevice()
    const cache = new GpuLayerCache(device)
    const first = cache.signatureOf(text(), undefined, false)!
    const uploaded = cache.put('title', first, canvas)
    cache.endFrame()
    expect(cache.get('title', first)).toBe(uploaded)
    cache.endFrame()

    const edited = cache.signatureOf(text({ text: 'Goodbye' }), undefined, false)!
    expect(cache.get('title', edited)).toBeNull()
    cache.put('title', edited, canvas)
    expect(textures[0]!.destroyed).toBe(true)
  })

  it('drops a layer as soon as a frame doesn’t draw its item', () => {
    const { device, textures } = fakeDevice()
    const cache = new GpuLayerCache(device)
    const signature = cache.signatureOf(shape(), undefined, false)!
    cache.put('box', signature, canvas)
    cache.endFrame()
    cache.endFrame()
    expect(textures[0]!.destroyed).toBe(true)
    expect(cache.get('box', signature)).toBeNull()
  })
})

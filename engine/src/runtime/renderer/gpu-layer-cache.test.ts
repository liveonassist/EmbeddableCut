// @vitest-environment node
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { ImageItem, ShapeItem, TextItem, TimelineItem } from '@/types/timeline'
import type { ItemKeyframes } from '@/types/keyframe'
import type { ItemEffect } from '@/types/effects'
import type { PreparedFrameItem } from './frame-render-tasks'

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

const image = (extra: Partial<ImageItem> = {}): ImageItem =>
  ({
    id: 'logo',
    type: 'image',
    trackId: 't1',
    from: 0,
    durationInFrames: 30,
    label: 'logo.png',
    mediaId: 'logo',
    src: 'blob:logo',
    ...extra,
  }) as ImageItem

const effect = (gpuEffectType: string, params: Record<string, number> = {}): ItemEffect => ({
  id: gpuEffectType,
  enabled: true,
  effect: { type: 'gpu-effect', gpuEffectType, params },
})

const layer = (item: TimelineItem, effects: ItemEffect[], x = 0): PreparedFrameItem => ({
  item,
  transform: {
    x,
    y: 0,
    width: 64,
    height: 36,
    rotation: 0,
    opacity: 1,
    cornerRadius: 0,
    anchorX: 32,
    anchorY: 18,
  },
  trackOrder: 0,
  effects,
  masks: [],
})

const canvas = { width: 64, height: 36 } as OffscreenCanvas

describe('GpuLayerCache', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 })
  })

  it('keeps only items that draw the same on every frame', () => {
    const cache = new GpuLayerCache(fakeDevice().device)
    expect(cache.signatureOf(layer(text(), []), undefined)).not.toBeNull()
    expect(cache.signatureOf(layer(shape(), []), undefined)).not.toBeNull()

    const keyframes = { itemId: 'title', properties: [] } as ItemKeyframes
    expect(cache.signatureOf(layer(text(), []), keyframes)).toBeNull()
    expect(
      cache.signatureOf(
        layer(text({ transformParent: { parentId: 'p' } } as never), []),
        undefined,
      ),
    ).toBeNull()
    expect(
      cache.signatureOf(
        layer(text({ textMotion: { preset: 'typewriter' } } as never), []),
        undefined,
      ),
    ).toBeNull()
    expect(
      cache.signatureOf(
        layer({ ...shape(), type: 'video' } as unknown as TimelineItem, []),
        undefined,
      ),
    ).toBeNull()
  })

  it('keeps a layer whose effects don’t change over time, and stills only with effects', () => {
    const cache = new GpuLayerCache(fakeDevice().device)
    const blur = effect('gpu-gaussian-blur', { radius: 6 })
    expect(cache.signatureOf(layer(text(), [blur]), undefined)).not.toBeNull()
    expect(cache.signatureOf(layer(image(), [blur]), undefined)).not.toBeNull()
    expect(cache.signatureOf(layer(text(), [blur, effect('gpu-grain')]), undefined)).toBeNull()
    expect(cache.signatureOf(layer(text(), [effect('an-extension-effect')]), undefined)).toBeNull()

    expect(cache.signatureOf(layer(image(), []), undefined)).toBeNull()
    expect(cache.signatureOf(layer(image({ label: 'loop.gif' }), [blur]), undefined)).toBeNull()

    expect(
      cache.signatureOf(layer(text(), [effect('gpu-gaussian-blur', { radius: 7 })]), undefined),
    ).not.toBe(cache.signatureOf(layer(text(), [blur]), undefined))
  })

  it('serializes each effect of a layer once, however large its params', () => {
    const cache = new GpuLayerCache(fakeDevice().device)
    // A 33³ LUT travels in its params as about 187 KiB of base64.
    const lutData = 'A'.repeat(187_000)
    const lut: ItemEffect = {
      id: 'lut',
      enabled: true,
      effect: { type: 'gpu-effect', gpuEffectType: 'gpu-lut', params: { lutData } },
    }
    const signature = cache.signatureOf(layer(text({ effects: [lut] }), [lut]), undefined)!
    expect(signature.length).toBeLessThan(2 * lutData.length)
  })

  it('serves a layer while its item shows unchanged, and redraws it once it changes', () => {
    const { device, textures } = fakeDevice()
    const cache = new GpuLayerCache(device)
    const first = cache.signatureOf(layer(text(), []), undefined)!
    const uploaded = cache.put('title', first, canvas)
    cache.endFrame()
    expect(cache.get('title', first)).toBe(uploaded)
    cache.endFrame()

    // Dragged in a preview: its transform comes resolved, with the override.
    expect(cache.get('title', cache.signatureOf(layer(text(), [], 40), undefined)!)).toBeNull()

    const edited = cache.signatureOf(layer(text({ text: 'Goodbye' }), []), undefined)!
    expect(cache.get('title', edited)).toBeNull()
    cache.put('title', edited, canvas)
    expect(textures[0]!.destroyed).toBe(true)
  })

  it('keeps a layer only once it shows unchanged on two frames in a row', () => {
    const cache = new GpuLayerCache(fakeDevice().device)
    const brightness = (amount: number) =>
      cache.signatureOf(layer(text(), [effect('gpu-brightness', { amount })]), undefined)!

    // A ramp on an adjustment layer above changes the title's effects each frame.
    for (const amount of [0.1, 0.2, 0.3]) {
      expect(cache.isSteady('title', brightness(amount))).toBe(false)
      cache.endFrame()
    }
    // Held at its last value, it's kept from the second frame.
    expect(cache.isSteady('title', brightness(0.3))).toBe(true)
  })

  it('tells a layer that holds still from one being edited', () => {
    const { device, textures } = fakeDevice()
    const cache = new GpuLayerCache(device)
    const resting = cache.signatureOf(layer(text(), []), undefined)!
    expect(cache.observe('title', resting)).toBe(true)
    cache.put('title', resting, canvas)
    cache.endFrame()
    expect(cache.observe('title', resting)).toBe(true)
    cache.endFrame()

    // Each move of a drag draws it differently from the frame before.
    const dragged = (x: number) => cache.signatureOf(layer(text(), [], x), undefined)!
    expect(cache.observe('title', dragged(10))).toBe(false)
    expect(textures[0]!.destroyed).toBe(true)
    cache.endFrame()
    expect(cache.observe('title', dragged(20))).toBe(false)
    cache.endFrame()
    // Released, it's kept again from the next frame it's drawn.
    expect(cache.observe('title', dragged(20))).toBe(true)
    expect(cache.get('title', dragged(20))).toBeNull()
  })

  it('drops a layer as soon as a frame doesn’t draw its item', () => {
    const { device, textures } = fakeDevice()
    const cache = new GpuLayerCache(device)
    const signature = cache.signatureOf(layer(shape(), []), undefined)!
    cache.put('box', signature, canvas)
    cache.endFrame()
    cache.endFrame()
    expect(textures[0]!.destroyed).toBe(true)
    expect(cache.get('box', signature)).toBeNull()
  })
})

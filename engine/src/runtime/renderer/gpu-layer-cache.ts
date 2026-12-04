// SPDX-License-Identifier: MIT

import type { TimelineItem } from '@/types/timeline'
import type { ItemKeyframes } from '@/types/keyframe'
import { copyImageToTexture } from '@/infrastructure/gpu-shared/gpu-readback'

/**
 * Layers drawn on a 2D canvas for a frame composed on the GPU, kept as
 * textures while their items stay on screen unchanged. Uploading a 2D canvas
 * costs a full-frame readback on a device that reads back, which for a static
 * title would be paid on every frame it shows.
 *
 * Only items whose pixels can't change from frame to frame are kept: text and
 * shapes with no keyframes (which also hold expressions and links), no
 * transform parent, no effects and no text motion. An entry is dropped as soon
 * as its item isn't drawn in a frame, so a run of captions holds one texture
 * each only while it shows.
 */
export class GpuLayerCache {
  private readonly entries = new Map<string, { signature: string; texture: GPUTexture }>()
  private drawn = new Set<string>()

  constructor(private readonly device: GPUDevice) {}

  /** The signature `item` is cached under, or null when it may change between frames. */
  signatureOf(
    item: TimelineItem,
    keyframes: ItemKeyframes | undefined,
    hasEffects: boolean,
  ): string | null {
    if (item.type !== 'text' && item.type !== 'shape') return null
    if (keyframes || item.transformParent || hasEffects) return null
    if (item.type === 'text' && item.textMotion) return null
    return JSON.stringify(item)
  }

  get(itemId: string, signature: string): GPUTexture | null {
    const entry = this.entries.get(itemId)
    if (!entry || entry.signature !== signature) return null
    this.drawn.add(itemId)
    return entry.texture
  }

  /** Uploads `canvas` as the layer `itemId` draws while its signature holds. */
  put(itemId: string, signature: string, canvas: OffscreenCanvas): GPUTexture {
    this.entries.get(itemId)?.texture.destroy()
    const texture = this.device.createTexture({
      label: 'gpu-layer-cache',
      size: [canvas.width, canvas.height],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    })
    copyImageToTexture(
      this.device,
      canvas,
      { texture },
      { width: canvas.width, height: canvas.height },
    )
    this.entries.set(itemId, { signature, texture })
    this.drawn.add(itemId)
    return texture
  }

  /** Drops the layers of items the frame just composited didn't draw. */
  endFrame(): void {
    for (const [itemId, entry] of this.entries) {
      if (this.drawn.has(itemId)) continue
      entry.texture.destroy()
      this.entries.delete(itemId)
    }
    this.drawn = new Set()
  }

  destroy(): void {
    for (const entry of this.entries.values()) entry.texture.destroy()
    this.entries.clear()
  }
}

// SPDX-License-Identifier: MIT

import type { ItemKeyframes } from '@/types/keyframe'
import type { PreparedFrameItem } from './frame-render-tasks'
import { isTimeInvariantGpuEffect } from '@/infrastructure/gpu-effects/registry'
import { copyImageToTexture } from '@/infrastructure/gpu-shared/gpu-readback'
import { isAnimatedImage } from './render-engine-predicates'

/**
 * Layers of a frame composed on the GPU, kept as textures while their items
 * stay on screen unchanged. Uploading a 2D canvas costs a full-frame readback
 * on a device that reads back, which for a static title would be paid on
 * every frame it shows, and an effect chain runs again for nothing.
 *
 * Only items whose pixels can't change from frame to frame are kept: text and
 * shapes with no keyframes (which also hold expressions and links), no
 * transform parent and no text motion, and still images with effects; their
 * effects, the adjustment layers' included, must all be `timeInvariant`, and
 * are part of the signature. A layer is kept once it shows unchanged on two
 * frames in a row (`isSteady`). An entry is dropped as soon as its item isn't
 * drawn in a frame, so a run of captions holds one texture each only while it
 * shows.
 */
export class GpuLayerCache {
  private readonly entries = new Map<string, { signature: string; texture: GPUTexture }>()
  private drawn = new Set<string>()
  /** The signature each item missed under, this frame and the one before. */
  private missed = new Map<string, string>()
  private lastMissed = new Map<string, string>()

  constructor(private readonly device: GPUDevice) {}

  /**
   * The signature a prepared item is cached under, or null when it may change
   * between frames. It holds the item and transform as a frame draws them, so
   * a preview's transform, corner-pin and path-vertex overrides show.
   */
  signatureOf(
    { item, transform, effects }: Pick<PreparedFrameItem, 'item' | 'transform' | 'effects'>,
    keyframes: ItemKeyframes | undefined,
  ): string | null {
    if (keyframes || item.transformParent) return null
    if (item.type === 'text') {
      if (item.textMotion) return null
    } else if (item.type === 'image') {
      // A plain image's upload is cached already (GpuMediaUploads); its effects aren't.
      if (effects.length === 0 || isAnimatedImage(item)) return null
    } else if (item.type !== 'shape') {
      return null
    }
    const invariant = effects.every(
      (effect) =>
        effect.effect.type === 'gpu-effect' &&
        isTimeInvariantGpuEffect(effect.effect.gpuEffectType),
    )
    // `effects` holds the item's own as drawn, which can carry a LUT's
    // base64, so the item's copy stays out of the key.
    return invariant ? JSON.stringify([{ ...item, effects: undefined }, transform, effects]) : null
  }

  get(itemId: string, signature: string): GPUTexture | null {
    const entry = this.entries.get(itemId)
    if (!entry || entry.signature !== signature) return null
    this.drawn.add(itemId)
    return entry.texture
  }

  /**
   * Whether a layer that just missed is worth keeping: it missed under the
   * same signature the frame before too. A layer whose effects change every
   * frame (an animated adjustment above it, an audio pulse) would otherwise be
   * copied into the cache on every frame and never served from it.
   */
  isSteady(itemId: string, signature: string): boolean {
    this.missed.set(itemId, signature)
    return this.lastMissed.get(itemId) === signature
  }

  /**
   * Notes that the frame shows `itemId` drawn as `signature`, whether or not
   * the frame draws it from here. False when the last frame that showed it
   * drew it differently, as while it's being edited: then each frame would
   * upload it again.
   */
  observe(itemId: string, signature: string): boolean {
    const entry = this.entries.get(itemId)
    if (entry?.signature === signature) {
      this.drawn.add(itemId)
      return true
    }
    const lastMissed = this.lastMissed.get(itemId)
    this.missed.set(itemId, signature)
    if (entry) {
      entry.texture.destroy()
      this.entries.delete(itemId)
      return false
    }
    return lastMissed === undefined || lastMissed === signature
  }

  /** Uploads `canvas` as the layer `itemId` draws while its signature holds. */
  put(itemId: string, signature: string, canvas: OffscreenCanvas): GPUTexture {
    const texture = this.store(itemId, signature, canvas.width, canvas.height, 'rgba8unorm')
    copyImageToTexture(
      this.device,
      canvas,
      { texture },
      { width: canvas.width, height: canvas.height },
    )
    return texture
  }

  /**
   * Copies `source`, a layer rendered on the GPU, as the layer `itemId` draws
   * while its signature holds. The copy is submitted, so `source` may be reused.
   */
  putTexture(itemId: string, signature: string, source: GPUTexture): GPUTexture {
    const texture = this.store(itemId, signature, source.width, source.height, source.format)
    const encoder = this.device.createCommandEncoder({ label: 'gpu-layer-cache' })
    encoder.copyTextureToTexture(
      { texture: source },
      { texture },
      { width: source.width, height: source.height },
    )
    this.device.queue.submit([encoder.finish()])
    return texture
  }

  private store(
    itemId: string,
    signature: string,
    width: number,
    height: number,
    format: GPUTextureFormat,
  ): GPUTexture {
    this.entries.get(itemId)?.texture.destroy()
    const texture = this.device.createTexture({
      label: 'gpu-layer-cache',
      size: [width, height],
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    })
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
    this.lastMissed = this.missed
    this.missed = new Map()
  }

  destroy(): void {
    for (const entry of this.entries.values()) entry.texture.destroy()
    this.entries.clear()
  }
}

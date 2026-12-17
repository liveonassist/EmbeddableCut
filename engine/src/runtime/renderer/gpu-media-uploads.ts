// SPDX-License-Identifier: MIT

import { copyImageToTexture } from '@/infrastructure/gpu-shared/gpu-readback'
import {
  VideoFrameUploader,
  type FrameRotation,
} from '@/infrastructure/gpu-media/video-frame-upload'
import type { GpuTexturePool } from '@/infrastructure/gpu-compositor'

/** A texture holding a frame or image, and its size. */
export interface MediaTexture {
  texture: GPUTexture
  width: number
  height: number
  /** Hands the texture back once the work reading it is submitted; a cached image's is a no-op. */
  release(): void
}

/**
 * How a renderer that composes whole frames on the GPU gets media there.
 * Decoded frames go through `VideoFrameUploader`, skipping a 2D canvas. Still
 * images stay while drawn: an image's pixels don't change, and uploading
 * it on a device that reads back costs a canvas readback every frame.
 */
export class GpuMediaUploads {
  private readonly video: VideoFrameUploader
  private readonly images = new Map<ImageBitmap | HTMLImageElement, GPUTexture>()
  private readonly drawn = new Set<GPUTexture>()

  constructor(
    private readonly device: GPUDevice,
    private readonly pool: GpuTexturePool,
  ) {
    this.video = new VideoFrameUploader(device, pool)
  }

  /** `frame` as a texture, or null where only the browser's own drawing converts it. */
  async uploadFrame(frame: VideoFrame, rotation: FrameRotation): Promise<MediaTexture | null> {
    const uploaded = await this.video.upload(frame, rotation)
    if (!uploaded) return null
    return { ...uploaded, release: () => this.pool.release(uploaded.texture) }
  }

  /**
   * A still image's texture, uploaded on first use. Null for sources that can
   * change (canvases, video) and images larger than the device's textures.
   */
  imageTexture(source: unknown, width: number, height: number): MediaTexture | null {
    const still =
      (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) ||
      (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement)
    if (!still || width < 1 || height < 1) return null
    const maxDimension = this.device.limits.maxTextureDimension2D
    if (width > maxDimension || height > maxDimension) return null
    const image = source as ImageBitmap | HTMLImageElement
    let texture = this.images.get(image)
    if (!texture) {
      texture = this.device.createTexture({
        label: 'gpu-media-image',
        size: [width, height],
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      })
      copyImageToTexture(this.device, image, { texture }, { width, height })
      this.images.set(image, texture)
    }
    this.drawn.add(texture)
    return { texture, width, height, release: () => {} }
  }

  endFrame(): void {
    for (const [image, texture] of this.images) {
      if (this.drawn.has(texture)) continue
      texture.destroy()
      this.images.delete(image)
    }
    this.drawn.clear()
  }

  destroy(): void {
    this.video.destroy()
    for (const texture of this.images.values()) texture.destroy()
    this.images.clear()
    this.drawn.clear()
  }
}

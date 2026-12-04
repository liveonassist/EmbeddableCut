// SPDX-License-Identifier: MIT

/** Anything the GPU pipelines take an image from. */
export type GpuImageSource =
  | OffscreenCanvas
  | HTMLCanvasElement
  | HTMLVideoElement
  | HTMLImageElement
  | ImageBitmap
  | VideoFrame

/**
 * The pixel size of an image source as it's displayed. Safe in a worker, which
 * has no `HTMLVideoElement` or `HTMLImageElement` to test against: an
 * `instanceof` there throws, and an export's effects were dropped for it.
 */
export function imageSourceSize(source: GpuImageSource): { width: number; height: number } {
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight }
  }
  if (typeof VideoFrame !== 'undefined' && source instanceof VideoFrame) {
    return { width: source.displayWidth, height: source.displayHeight }
  }
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight }
  }
  const sized = source as HTMLCanvasElement | OffscreenCanvas | ImageBitmap
  return { width: sized.width, height: sized.height }
}

// SPDX-License-Identifier: MIT

import type { VideoItem } from '@/types/timeline'
import { calculateContainedMediaDrawLayout } from './canvas-item-renderer/media-draw'
import type { CanvasSettings, ItemTransform } from './canvas-item-renderer/types'
import { notePredecodedFrameShownSize } from './deps/preview-contract'

/**
 * The longest side, in canvas pixels, of `item`'s whole source frame where it's
 * drawn: its box at this frame, keyframed scale included, and a crop stretched
 * to fill it. A frame decoded at this size shows pixel for pixel; one the
 * source can't match is decoded at the source's own size.
 */
export function getVideoShownLongestSide(
  item: Pick<VideoItem, 'crop'>,
  transform: Pick<ItemTransform, 'x' | 'y' | 'width' | 'height'>,
  canvas: CanvasSettings,
  source: { width: number; height: number },
): number {
  const { mediaRect } = calculateContainedMediaDrawLayout(
    source.width,
    source.height,
    transform,
    canvas,
    item.crop,
  )
  return Math.max(mediaRect.width, mediaRect.height)
}

/**
 * Whether `frame` was decoded large enough to show `item` as sharp as a fresh
 * decode: as large as it shows, or as the source if that's smaller.
 */
export function isDecodedLargeEnough(
  frame: ImageBitmap | VideoFrame,
  item: Pick<VideoItem, 'crop'>,
  transform: Pick<ItemTransform, 'x' | 'y' | 'width' | 'height'>,
  canvas: CanvasSettings,
  source: { width: number; height: number },
): boolean {
  const decoded =
    'displayWidth' in frame
      ? Math.max(frame.displayWidth, frame.displayHeight)
      : Math.max(frame.width, frame.height)
  const needed = Math.min(
    getVideoShownLongestSide(item, transform, canvas, source),
    Math.max(source.width, source.height),
  )
  return decoded >= Math.floor(needed) - 1
}

/**
 * Tells the preview's decoders how large `item` shows at the preview frame
 * `frame`, for the frames of `src`: the source it draws from, which for a
 * nested clip may not be its own `src`.
 */
export function notePreviewVideoShownSize(
  item: VideoItem,
  transform: ItemTransform,
  canvas: CanvasSettings,
  frame: number,
  decodedSize?: { width: number; height: number },
  src = item.src,
): void {
  const width = item.sourceWidth ?? decodedSize?.width
  const height = item.sourceHeight ?? decodedSize?.height
  if (!src || !width || !height) return
  notePredecodedFrameShownSize(
    src,
    getVideoShownLongestSide(item, transform, canvas, { width, height }),
    frame,
  )
}

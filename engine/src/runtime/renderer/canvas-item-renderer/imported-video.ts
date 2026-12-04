// SPDX-License-Identifier: MIT

import type { TimelineItem } from '@/types/timeline'
import { importsExternalFramesOnly } from '@/infrastructure/gpu-media/external-image-upload'
import type { ItemRenderContext } from './types'

/**
 * Whether a video or image item without effects goes to the GPU directly, as
 * media with GPU effects does, instead of through a 2D canvas: always when the
 * renderer composes whole frames on the GPU, and otherwise for video where
 * drawing a frame onto a canvas reads it back to the CPU but importing it
 * doesn't (Firefox on Windows and macOS).
 */
export function rendersPlainMediaOnGpu(item: TimelineItem, rctx: ItemRenderContext): boolean {
  if (item.type !== 'video' && item.type !== 'image') return false
  if (rctx.gpuMediaUploads) return true
  if (item.type !== 'video') return false
  const device = rctx.gpuPipeline?.getDevice()
  return !!device && importsExternalFramesOnly(device)
}

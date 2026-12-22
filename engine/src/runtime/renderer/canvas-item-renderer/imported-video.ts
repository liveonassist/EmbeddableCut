// SPDX-License-Identifier: MIT

import type { TimelineItem } from '@/types/timeline'
import { importsExternalFramesOnly } from '@/infrastructure/gpu-media/external-image-upload'
import type { ItemRenderContext } from './types'

/**
 * Whether a video, image or compound clip without effects goes to the GPU
 * directly, as media with GPU effects does, instead of through a 2D canvas:
 * always when the renderer composes whole frames on the GPU, and otherwise for
 * video where drawing a frame onto a canvas reads it back to the CPU but
 * importing it doesn't (Firefox on Windows and macOS). A compound clip does
 * only in an export: a preview's children come from `<video>` elements and
 * worker frames, which the 2D path waits for.
 */
export function rendersPlainMediaOnGpu(item: TimelineItem, rctx: ItemRenderContext): boolean {
  if (item.type === 'composition') return rctx.renderMode !== 'preview' && !!rctx.gpuMediaUploads
  if (item.type !== 'video' && item.type !== 'image') return false
  if (rctx.gpuMediaUploads) return true
  if (item.type !== 'video') return false
  const device = rctx.gpuPipeline?.getDevice()
  return !!device && importsExternalFramesOnly(device)
}

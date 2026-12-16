// SPDX-License-Identifier: MIT

import type { ItemEffect } from '@/types/effects'
import type { TimelineItem } from '@/types/timeline'
import { getGpuEffect, isBuiltInGpuEffect } from '@/infrastructure/gpu-effects/registry'
import { getAnimatedCrop, getAnimatedTransform } from './canvas-keyframes'
import { getAdjustmentLayerEffects } from './canvas-effects'
import { getItemRenderTimelineSpan, resolveVideoRenderSourceTimeSeconds } from './render-span'
import {
  calculateContainedMediaDrawLayout,
  hasCropFeather,
} from './canvas-item-renderer/media-draw'
import type { ItemRenderContext } from './canvas-item-renderer/types'
import type { VideoFrameSource } from './shared-video-extractor'

type OcclusionContext = Pick<
  ItemRenderContext,
  | 'canvasSettings'
  | 'renderMode'
  | 'imageElements'
  | 'adjustmentLayers'
  | 'keyframesMap'
  | 'getCurrentItemSnapshot'
  | 'getCurrentKeyframes'
  | 'getPreviewCornerPinOverride'
  | 'getPreviewEffectsOverride'
  | 'getLiveItemSnapshotById'
> & {
  videoExtractors: ReadonlyMap<
    string,
    Pick<VideoFrameSource, 'getCanBeTransparent' | 'getDimensions'>
  >
}

interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

// Keep disjoint holes, not a sum of areas: overlaps must never pay for a gap elsewhere.
function subtractCoverage(holes: Bounds[], rect: Bounds): Bounds[] {
  const remaining: Bounds[] = []
  for (const hole of holes) {
    const left = Math.max(hole.left, rect.left)
    const top = Math.max(hole.top, rect.top)
    const right = Math.min(hole.right, rect.right)
    const bottom = Math.min(hole.bottom, rect.bottom)
    if (!(left < right && top < bottom)) {
      remaining.push(hole)
      continue
    }
    if (hole.top < top) remaining.push({ ...hole, bottom: top })
    if (bottom < hole.bottom) remaining.push({ ...hole, top: bottom })
    if (hole.left < left) remaining.push({ left: hole.left, top, right: left, bottom })
    if (right < hole.right) remaining.push({ left: right, top, right: hole.right, bottom })
  }
  return remaining
}

function preservesCoverage(effects: ItemEffect[] | undefined, fullCanvas: boolean): boolean {
  if (!effects) return true
  for (const { enabled, effect } of effects) {
    if (!enabled) continue
    const id = effect.gpuEffectType
    if (!isBuiltInGpuEffect(id)) return false
    // Color grades retain alpha. Blurs can sample transparent neighbors at a split.
    const category = getGpuEffect(id)?.category
    if (category !== 'color' && !(fullCanvas && category === 'blur')) return false
  }
  return true
}

/** One front-to-back scan of the visible, unmasked items in a single frame. */
export function createFrameOcclusionTest(frame: number, ctx: OcclusionContext) {
  const canvas = ctx.canvasSettings
  const preview = ctx.renderMode === 'preview'
  let holes: Bounds[] = [{ left: 0, top: 0, right: canvas.width, bottom: canvas.height }]

  return (baseItem: TimelineItem, trackOrder: number): boolean => {
    const item = ctx.getCurrentItemSnapshot?.(baseItem) ?? baseItem
    if (item.type !== 'video' && item.type !== 'image') return false
    if (item.blendMode && item.blendMode !== 'normal') return false
    if (item.cornerPin || (preview && ctx.getPreviewCornerPinOverride?.(item.id))) return false

    let source: { width: number; height: number } | undefined
    if (item.type === 'video') {
      const extractor = ctx.videoExtractors.get(item.id)
      if (!extractor) return false
      const time = resolveVideoRenderSourceTimeSeconds(
        item,
        getItemRenderTimelineSpan(item),
        frame,
        canvas.fps,
      )
      if (extractor.getCanBeTransparent(time)) return false
      source = extractor.getDimensions()
    } else {
      source = ctx.imageElements.get(item.id)
    }
    if (!source || source.width <= 0 || source.height <= 0) return false

    const keyframes = ctx.getCurrentKeyframes?.(item.id) ?? ctx.keyframesMap.get(item.id)
    const transform = getAnimatedTransform(item, keyframes, frame, canvas)
    if (transform.opacity !== 1 || transform.cornerRadius > 0 || transform.rotation % 180 !== 0) {
      return false
    }
    const crop = getAnimatedCrop(item, keyframes, frame, canvas)
    if (item.type === 'image' && crop) return false
    if (
      transform.rotation % 360 !== 0 ||
      item.transform?.flipHorizontal ||
      item.transform?.flipVertical
    ) {
      // A mirrored crop or off-center pivot can move the viewport away from its layout rect.
      if (
        crop ||
        transform.anchorX !== transform.width / 2 ||
        transform.anchorY !== transform.height / 2
      ) {
        return false
      }
    }
    const {
      mediaRect: media,
      viewportRect: clip,
      featherPixels,
    } = calculateContainedMediaDrawLayout(source.width, source.height, transform, canvas, crop)
    if (hasCropFeather(featherPixels)) return false

    // The clip rounds outwards, but the fitted media can end inside it. Two
    // antialiased edges meeting inside a pixel need not make that pixel opaque.
    const bounds = {
      left: Math.ceil(Math.max(media.x, clip.x)),
      top: Math.ceil(Math.max(media.y, clip.y)),
      right: Math.floor(Math.min(media.x + media.width, clip.x + clip.width)),
      bottom: Math.floor(Math.min(media.y + media.height, clip.y + clip.height)),
    }
    // Preserve the single-layer rounding allowance, never extend it to a seam.
    const tolerance = crop ? 0 : 1
    const fullCanvas =
      bounds.left <= tolerance &&
      bounds.top <= tolerance &&
      bounds.right >= canvas.width - tolerance &&
      bounds.bottom >= canvas.height - tolerance
    const effects = (preview ? ctx.getPreviewEffectsOverride?.(item.id) : undefined) ?? item.effects
    if (!preservesCoverage(effects, fullCanvas)) return false
    if (ctx.adjustmentLayers.length > 0) {
      const adjustmentEffects = getAdjustmentLayerEffects(
        trackOrder,
        ctx.adjustmentLayers,
        frame,
        preview ? ctx.getPreviewEffectsOverride : undefined,
        preview ? ctx.getLiveItemSnapshotById : undefined,
        ctx.getCurrentKeyframes,
      )
      if (!preservesCoverage(adjustmentEffects, fullCanvas)) return false
    }

    if (fullCanvas) return true
    // Unlike a video track, a loaded image doesn't tell us whether it carries alpha.
    if (item.type !== 'video') return false
    holes = subtractCoverage(holes, bounds)
    return holes.length === 0
  }
}

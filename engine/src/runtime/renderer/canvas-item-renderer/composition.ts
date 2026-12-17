/**
 * Composition (sub-comp / pre-comp) rendering and related occlusion helpers.
 */

import type { CompositionItem, ShapeItem } from '@/types/timeline'
import { doesMaskAffectTrack } from '@/shared/utils/mask-scope'
import {
  applyPreviewPathVerticesToShape,
  hasCornerPin,
  resolveTransitionFrameState,
} from '@/runtime/renderer/deps/composition-runtime-contract'
import { createFrameOcclusionTest } from '../frame-occlusion'
import { getAnimatedTransform } from '../canvas-keyframes'
import {
  renderEffectsFromMaskedSource,
  getAdjustmentLayerEffects,
  combineEffects,
} from '../canvas-effects'
import { applyMasks, buildPreparedMask, type MaskCanvasSettings } from '../canvas-masks'
import {
  getItemRenderTimelineSpan,
  getRenderTimelineSourceStart,
  resolveCompositionSourceFrame,
  type RenderTimelineSpan,
} from '../render-span'
import type { CanvasSettings, ItemRenderContext, ItemTransform, SubCompRenderData } from './types'
import { log } from './shared'
import { drawContainedMediaSource } from './media-draw'
import { resolveSubCompRenderDataForInstance } from './composition-instance'
import { getCanvasRenderScale, scaleShapeItemForCanvas } from '../canvas-render-scale'
import { acquireScratchCanvas, releaseScratchCanvas } from '../scratch-canvas-pool'

/**
 * Render a CompositionItem by rendering all its sub-composition items to an
 * offscreen canvas and then drawing the result at the item's transform position.
 *
 * Uses pre-computed SubCompRenderData from rctx for O(1) lookups instead of
 * per-frame sorting, filtering, and linear searches.
 */
export async function renderCompositionItem(
  ctx: OffscreenCanvasRenderingContext2D,
  item: CompositionItem,
  transform: ItemTransform,
  frame: number,
  rctx: ItemRenderContext,
  renderSpan?: RenderTimelineSpan,
): Promise<void> {
  const subData = resolveSubCompRenderDataForInstance(item, rctx)
  if (!subData) {
    if (frame === 0) {
      log.warn('renderCompositionItem: no subCompRenderData found', {
        compositionId: item.compositionId.substring(0, 8),
        mapSize: rctx.subCompRenderData.size,
        mapKeys: Array.from(rctx.subCompRenderData.keys()).map((k) => k.substring(0, 8)),
      })
    }
    return
  }

  // Calculate the local frame within the sub-composition.
  // sourceStart accounts for trim (left-edge drag) and IO marker offsets —
  // it tells us how many frames into the sub-comp to start playing.
  const effectiveRenderSpan = renderSpan ?? getItemRenderTimelineSpan(item)
  const sourceOffset = getRenderTimelineSourceStart(item, effectiveRenderSpan)
  const localFrame = resolveCompositionSourceFrame(
    item,
    frame,
    rctx.fps,
    subData.fps,
    effectiveRenderSpan,
  )
  if (localFrame < 0 || localFrame >= subData.durationInFrames) {
    if (frame < 5) {
      log.warn('renderCompositionItem: localFrame out of range', {
        frame,
        itemFrom: effectiveRenderSpan.from,
        sourceOffset,
        localFrame,
        durationInFrames: subData.durationInFrames,
      })
    }
    return
  }

  const renderScale = getCanvasRenderScale(rctx.canvasSettings)
  const subRenderWidth = Math.max(2, Math.round(item.compositionWidth * renderScale.x))
  const subRenderHeight = Math.max(2, Math.round(item.compositionHeight * renderScale.y))
  // EmbeddableCut: canvases at the sub-comp's size come from the scratch pool,
  // which keeps them at it. Frame-sized pool canvases were resized to it and
  // back each frame, each resize reallocating and clearing the bitmap.
  const subContent = acquireScratchCanvas(subRenderWidth, subRenderHeight)
  if (!subContent) return
  const { canvas: subContentCanvas, ctx: subContentCtx } = subContent

  try {
    // Use the sub-composition's authored dimensions for canvas settings
    // so transforms and positioning inside the sub-composition are correct.
    const subCanvasSettings: CanvasSettings = {
      width: subRenderWidth,
      height: subRenderHeight,
      logicalWidth: item.compositionWidth,
      logicalHeight: item.compositionHeight,
      fps: subData.fps,
    }
    const subMaskSettings: MaskCanvasSettings = {
      width: subRenderWidth,
      height: subRenderHeight,
      logicalWidth: item.compositionWidth,
      logicalHeight: item.compositionHeight,
      fps: subData.fps,
    }

    // Use a scoped render context with sub-canvas settings so that
    // rotation centers, clipping, and draw dimensions are relative to the
    // sub-composition canvas, not the main canvas.
    const subRctx = createSubCompositionRenderContext(rctx, subData, subCanvasSettings)

    // Resolve all active masks up front so each item can be masked only by
    // shapes on higher tracks.
    const activeSubMasks: Array<{
      path?: Path2D
      bitmapMask?: OffscreenCanvas
      inverted: boolean
      feather: number
      opacity: number
      maskType: 'clip' | 'alpha'
      trackOrder: number
    }> = []
    for (const track of subData.sortedTracks) {
      if (!track.visible) continue

      for (const subItem of track.items) {
        if (localFrame < subItem.from || localFrame >= subItem.from + subItem.durationInFrames) {
          continue
        }
        if (subItem.type !== 'shape' || !subItem.isMask) {
          continue
        }

        const subItemKeyframes = subData.keyframesMap.get(subItem.id)
        const subItemTransform = getAnimatedTransform(
          subItem,
          subItemKeyframes,
          localFrame,
          subCanvasSettings,
        )
        const effectiveMaskItem =
          rctx.renderMode === 'preview'
            ? applyPreviewPathVerticesToShape(subItem, rctx.getPreviewPathVerticesOverride)
            : subItem
        activeSubMasks.push({
          ...buildPreparedMask(effectiveMaskItem, subItemTransform, subMaskSettings),
          trackOrder: track.order,
        })
      }
    }

    const subAdjustmentLayers = subData.adjustmentLayers ?? []
    const occlusionCutoffOrder = findSubCompOcclusionCutoffOrder(
      subData,
      localFrame,
      subRctx,
      activeSubMasks,
    )

    let renderedSubItems = 0
    for (const track of subData.sortedTracks) {
      if (!track.visible) continue
      if (occlusionCutoffOrder !== null && track.order > occlusionCutoffOrder) continue

      const applicableMasks = activeSubMasks.filter((mask) =>
        doesMaskAffectTrack(mask.trackOrder, track.order),
      )

      const transitions = track.transitionWindows?.length
        ? resolveTransitionFrameState({
            transitionWindows: track.transitionWindows,
            frame: localFrame,
          })
        : null

      for (const subItem of track.items) {
        if (transitions?.transitionClipIds.has(subItem.id)) continue
        // Check if item is visible at this local frame
        if (localFrame < subItem.from || localFrame >= subItem.from + subItem.durationInFrames) {
          continue
        }
        if (subItem.type === 'shape' && subItem.isMask) {
          continue
        }
        // Adjustment layers are applied via getAdjustmentLayerEffects; they
        // are not renderable visible content themselves.
        if (subItem.type === 'adjustment' || subItem.type === 'controller') {
          continue
        }

        const subItemKeyframes = subData.keyframesMap.get(subItem.id)
        const subItemTransform = getAnimatedTransform(
          subItem,
          subItemKeyframes,
          localFrame,
          subCanvasSettings,
        )

        if (frame === 0) {
          log.info('Rendering sub-comp item', {
            itemId: subItem.id.substring(0, 8),
            type: subItem.type,
            localFrame,
            subItemFrom: subItem.from,
            subItemDuration: subItem.durationInFrames,
            hasExtractor: rctx.videoExtractors.has(subItem.id),
            hasImage: rctx.imageElements.has(subItem.id),
            hasGif: rctx.gifFramesMap.has(subItem.id),
          })
        }

        const itemEffects =
          (rctx.renderMode === 'preview'
            ? rctx.getPreviewEffectsOverride?.(subItem.id)
            : undefined) ?? subItem.effects
        const adjEffects = getAdjustmentLayerEffects(
          track.order,
          subAdjustmentLayers,
          localFrame,
          rctx.renderMode === 'preview' ? rctx.getPreviewEffectsOverride : undefined,
          rctx.renderMode === 'preview' ? rctx.getLiveItemSnapshotById : undefined,
        )
        const combinedEffects = combineEffects(itemEffects, adjEffects)
        const hasEffects = combinedEffects.length > 0

        if (!hasEffects && applicableMasks.length === 0) {
          await rctx.renderItem(subContentCtx, subItem, subItemTransform, localFrame, subRctx)
        } else if (!hasEffects) {
          const maskedItem = acquireScratchCanvas(subRenderWidth, subRenderHeight)
          if (!maskedItem) continue
          const { canvas: maskedItemCanvas, ctx: maskedItemCtx } = maskedItem
          try {
            await rctx.renderItem(
              maskedItemCtx,
              subItem,
              subItemTransform,
              localFrame,
              subRctx,
              0,
              undefined,
              applicableMasks,
            )
            if (hasCornerPin(subItem.cornerPin)) {
              subContentCtx.drawImage(maskedItemCanvas, 0, 0)
            } else {
              applyMasks(subContentCtx, maskedItemCanvas, applicableMasks, subMaskSettings)
            }
          } finally {
            releaseScratchCanvas(maskedItemCanvas)
          }
        } else {
          const effectSource = acquireScratchCanvas(subRenderWidth, subRenderHeight)
          if (!effectSource) continue
          const { canvas: itemCanvas, ctx: itemCtx } = effectSource
          try {
            await rctx.renderItem(
              itemCtx,
              subItem,
              subItemTransform,
              localFrame,
              subRctx,
              0,
              undefined,
              applicableMasks,
            )
            const { source, poolCanvases } = await renderEffectsFromMaskedSource(
              rctx.canvasPool,
              itemCanvas,
              combinedEffects,
              hasCornerPin(subItem.cornerPin) ? [] : applicableMasks,
              localFrame,
              subMaskSettings,
              rctx.gpuPipeline,
            )
            subContentCtx.drawImage(source, 0, 0)
            for (const poolCanvas of poolCanvases) {
              rctx.canvasPool.release(poolCanvas)
            }
          } finally {
            releaseScratchCanvas(itemCanvas)
          }
        }
        renderedSubItems++
      }

      if (!transitions) continue
      for (const transition of transitions.activeTransitions) {
        const { canvas, ctx: transitionCtx } = subRctx.canvasPool.acquire()
        try {
          await subRctx.renderTransition(
            transitionCtx,
            transition,
            localFrame,
            subRctx,
            track.order,
            applicableMasks,
          )
          if (
            applicableMasks.length &&
            !hasCornerPin(transition.leftClip.cornerPin) &&
            !hasCornerPin(transition.rightClip.cornerPin)
          ) {
            applyMasks(subContentCtx, canvas, applicableMasks, subMaskSettings)
          } else {
            subContentCtx.drawImage(canvas, 0, 0)
          }
        } finally {
          subRctx.canvasPool.release(canvas)
        }
        renderedSubItems++
      }
    }

    if (frame === 0) {
      log.info('Sub-comp render complete', {
        compositionId: item.compositionId.substring(0, 8),
        localFrame,
        renderedSubItems,
        trackCount: subData.sortedTracks.length,
      })
    }

    // Crop the flattened sub-composition in wrapper space before parent-level
    // effects, masks, and corner pinning are applied. EmbeddableCut: straight
    // from the content canvas; a full-size copy of it was drawn here instead.
    drawContainedMediaSource(
      ctx,
      subContentCanvas,
      subContentCanvas.width,
      subContentCanvas.height,
      transform,
      rctx.canvasSettings,
      item.crop,
      undefined,
      rctx.canvasPool,
      'fill',
    )
  } finally {
    releaseScratchCanvas(subContentCanvas)
  }
}

/**
 * Scope item-property animation lookups to the composition currently being
 * rendered. Root preview keyframes do not contain the keyframes authored on
 * items inside a compound clip.
 */
export function createSubCompositionRenderContext(
  rctx: ItemRenderContext,
  subData: SubCompRenderData,
  canvasSettings: CanvasSettings,
): ItemRenderContext {
  const itemsById =
    subData.itemsById ??
    new Map(
      subData.sortedTracks.flatMap((track) => track.items.map((item) => [item.id, item] as const)),
    )
  canvasSettings.getExpressionItem = (itemId) => itemsById.get(itemId)
  canvasSettings.getExpressionKeyframes = (itemId) => subData.keyframesMap.get(itemId)
  return {
    ...rctx,
    fps: subData.fps,
    canvasSettings,
    adjustmentLayers: subData.adjustmentLayers ?? [],
    getCurrentItemSnapshot: undefined,
    // Transition participants need cleared canvases at the compound's size.
    canvasPool: {
      width: canvasSettings.width,
      height: canvasSettings.height,
      acquire() {
        const entry = acquireScratchCanvas(canvasSettings.width, canvasSettings.height)
        if (!entry) throw new Error('Failed to acquire a composition canvas')
        return entry
      },
      release: releaseScratchCanvas,
    },
    keyframesMap: subData.keyframesMap,
    getCurrentKeyframes: (itemId) =>
      subData.keyframesMap.get(itemId) ?? rctx.getCurrentKeyframes?.(itemId),
  }
}

export function hasActiveTrackTransition(
  track: SubCompRenderData['sortedTracks'][number],
  frame: number,
): boolean {
  return (
    track.transitionWindows?.some(
      ({ startFrame, endFrame }) => frame >= startFrame && frame < endFrame,
    ) ?? false
  )
}

export function findSubCompOcclusionCutoffOrder(
  subData: SubCompRenderData,
  localFrame: number,
  rctx: ItemRenderContext,
  activeMasks: Array<{ trackOrder: number }> = [],
): number | null {
  const addOccluder = createFrameOcclusionTest(localFrame, rctx)
  for (const track of [...subData.sortedTracks].sort((a, b) => a.order - b.order)) {
    if (!track.visible) continue
    if (hasActiveTrackTransition(track, localFrame)) continue
    if (activeMasks.some((mask) => doesMaskAffectTrack(mask.trackOrder, track.order))) {
      continue
    }
    for (const item of track.items) {
      if (localFrame < item.from || localFrame >= item.from + item.durationInFrames) continue
      if (addOccluder(item, track.order)) return track.order
    }
  }
  return null
}

/**
 * One prepared sub-composition mask: the mask shape, its resolved transform and
 * the fields the mask pass reads.
 */
export interface ActiveSubCompMask {
  shape: ShapeItem
  transform: ItemTransform
  path?: Path2D
  bitmapMask?: OffscreenCanvas
  inverted: boolean
  feather: number
  opacity: number
  maskType: 'clip' | 'alpha'
  trackOrder: number
}

export function getActiveSubCompMasks(
  subData: SubCompRenderData,
  localFrame: number,
  subCanvasSettings: CanvasSettings,
  rctx: ItemRenderContext,
): ActiveSubCompMask[] {
  const subMaskSettings: MaskCanvasSettings = {
    width: subCanvasSettings.width,
    height: subCanvasSettings.height,
    logicalWidth: subCanvasSettings.logicalWidth,
    logicalHeight: subCanvasSettings.logicalHeight,
    fps: subCanvasSettings.fps,
  }
  const activeMasks: ActiveSubCompMask[] = []
  for (const track of subData.sortedTracks) {
    if (!track.visible) continue
    for (const subItem of track.items) {
      if (localFrame < subItem.from || localFrame >= subItem.from + subItem.durationInFrames) {
        continue
      }
      if (subItem.type !== 'shape' || !subItem.isMask) continue
      const effectiveMaskItem =
        rctx.renderMode === 'preview'
          ? applyPreviewPathVerticesToShape(subItem, rctx.getPreviewPathVerticesOverride)
          : subItem
      const maskTransform = getAnimatedTransform(
        subItem,
        subData.keyframesMap.get(subItem.id),
        localFrame,
        subCanvasSettings,
      )
      activeMasks.push({
        ...buildPreparedMask(effectiveMaskItem, maskTransform, subMaskSettings),
        shape: scaleShapeItemForCanvas(effectiveMaskItem, subMaskSettings),
        transform: maskTransform,
        trackOrder: track.order,
      })
    }
  }
  return activeMasks
}

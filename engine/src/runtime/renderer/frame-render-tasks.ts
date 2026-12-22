import type { TimelineItem } from '@/types/timeline'
import type { ItemKeyframes } from '@/types/keyframe'
import type { ItemEffect } from '@/types/effects'
import type { ResolvedTransform } from '@/types/transform'
import { createLogger } from '@/shared/logging/logger'
import { doesMaskAffectTrack } from '@/shared/utils/mask-scope'
import { getAnimatedTransform } from './canvas-keyframes'
import { resolveAnimatedColorEffects } from '@/runtime/renderer/deps/keyframes-contract'
import {
  combineEffects,
  getAdjustmentLayerEffects,
  getGpuEffectInstances,
  needsWebGpu,
  renderEffectsFromMaskedSource,
  type AdjustmentLayerWithTrackOrder,
} from './canvas-effects'
import {
  applyPreviewPathVerticesToItem,
  hasCornerPin,
} from '@/runtime/renderer/deps/composition-runtime-contract'
import type { CanvasPool } from './canvas-pool'
import type { MaskCanvasSettings, PreparedMask } from './canvas-masks'
import type { ActiveTransition } from './canvas-transitions'
import {
  renderItem,
  renderItemGpuEffectsToTexture,
  renderPreviewVideoGpuEffectsToCanvas,
  renderPreviewVideoGpuEffectsToTexture,
  renderTransitionToCanvas,
  type CanvasSettings,
  type ItemRenderContext,
} from './canvas-item-renderer'
import { rendersPlainMediaOnGpu } from './canvas-item-renderer/imported-video'
import type { GpuPipelineManager } from './gpu-pipeline-manager'
import type { RenderedTaskResult } from './frame-mask-helpers'

function getLog() {
  return createLogger('ClientRenderEngine')
}

/**
 * Renders a transition to a pooled Canvas2D surface (the non-GPU fallback path),
 * applying the masks scoped to the transition's track. Extracted verbatim from
 * `renderFrame`.
 */
export async function renderTransitionFallbackCanvas(
  task: { transition: ActiveTransition; trackOrder: number },
  deps: {
    frame: number
    activeMasks: PreparedMask[]
    itemRenderContext: ItemRenderContext
    canvasPool: CanvasPool
  },
): Promise<RenderedTaskResult> {
  const { frame, activeMasks, itemRenderContext, canvasPool } = deps
  const transitionMasks = activeMasks.filter((mask) =>
    doesMaskAffectTrack(mask.trackOrder, task.trackOrder),
  )
  const { canvas: trCanvas, ctx: trCtx } = canvasPool.acquire()
  await renderTransitionToCanvas(
    trCtx,
    task.transition,
    frame,
    itemRenderContext,
    task.trackOrder,
    transitionMasks,
  )
  return { source: trCanvas, poolCanvases: [trCanvas] }
}

export interface FrameItemRenderDeps {
  frame: number
  canvasSettings: CanvasSettings
  maskSettings: MaskCanvasSettings
  renderMode: 'export' | 'preview'
  activeMasks: PreparedMask[]
  adjustmentLayers: AdjustmentLayerWithTrackOrder[]
  gpu: GpuPipelineManager
  itemRenderContext: ItemRenderContext
  canvasPool: CanvasPool
  getCurrentItem: <TItem extends TimelineItem>(item: TItem) => TItem
  getCurrentKeyframes: (itemId: string) => ItemKeyframes | undefined
  getPreviewTransformOverride?: (itemId: string) => Partial<ResolvedTransform> | undefined
  getPreviewCornerPinOverride?: (itemId: string) => TimelineItem['cornerPin'] | undefined
  getPreviewEffectsOverride?: (itemId: string) => ItemEffect[] | undefined
  getLiveItemSnapshot?: (itemId: string) => TimelineItem | undefined
}

/** An item as a frame draws it: live, animated, with its effects and the masks over its track. */
export interface PreparedFrameItem {
  item: TimelineItem
  transform: ReturnType<typeof getAnimatedTransform>
  trackOrder: number
  /** Enabled effects, the adjustment layers' above the item's own. */
  effects: ItemEffect[]
  masks: PreparedMask[]
}

/** Resolves what `renderPreparedItem` draws for `baseItem` at the deps' frame. */
export function prepareFrameItem(
  baseItem: TimelineItem,
  trackOrder: number,
  deps: FrameItemRenderDeps,
): PreparedFrameItem {
  const {
    frame,
    canvasSettings,
    renderMode,
    activeMasks,
    adjustmentLayers,
    getCurrentItem,
    getCurrentKeyframes,
    getPreviewCornerPinOverride,
    getPreviewEffectsOverride,
    getLiveItemSnapshot,
  } = deps

  const item = getCurrentItem(baseItem)
  // Get animated transform
  const itemKeyframes = getCurrentKeyframes(item.id)
  const transform = getAnimatedTransform(item, itemKeyframes, frame, canvasSettings)

  // Apply corner pin and path preview overrides during interactive drag
  let effectiveItem = item
  if (renderMode === 'preview') {
    const cornerPinOverride = getPreviewCornerPinOverride?.(item.id)
    if (cornerPinOverride !== undefined) {
      effectiveItem = { ...item, cornerPin: cornerPinOverride }
    }
    effectiveItem = applyPreviewPathVerticesToItem(
      effectiveItem,
      deps.itemRenderContext.getPreviewPathVerticesOverride,
    )
  }

  // Get effects (preview override → item effects + adjustment layer effects)
  const baseItemEffects =
    (renderMode === 'preview' ? getPreviewEffectsOverride?.(item.id) : undefined) ??
    effectiveItem.effects
  const itemEffects = resolveAnimatedColorEffects(
    baseItemEffects,
    getCurrentKeyframes(effectiveItem.id),
    frame - effectiveItem.from,
  )
  const adjEffects = getAdjustmentLayerEffects(
    trackOrder,
    adjustmentLayers,
    frame,
    renderMode === 'preview' ? getPreviewEffectsOverride : undefined,
    renderMode === 'preview' ? getLiveItemSnapshot : undefined,
    getCurrentKeyframes,
  )
  return {
    item: effectiveItem,
    transform,
    trackOrder,
    effects: combineEffects(itemEffects, adjEffects),
    masks: activeMasks.filter((mask) => doesMaskAffectTrack(mask.trackOrder, trackOrder)),
  }
}

/** How `renderPreparedItem` renders a layer for the frame to composite. */
export interface LayerRenderOptions {
  /** Draw the masks over the item's track into the layer, rather than leave them to the compositor. */
  bakeMasks: boolean
  /** The layer may come back as a texture, its GPU effects run texture to texture. */
  gpuTexture: boolean
  /** With `gpuTexture`, video and images may go to the GPU without a 2D canvas. */
  directMedia: boolean
}

/**
 * Renders one timeline item with its transform, preview overrides, masks, and
 * effects (direct-GPU, preview-GPU, or pooled Canvas2D paths), as a canvas or
 * texture for the frame to composite. Mutates
 * `deps.itemRenderContext.gpuPipeline` lazily.
 */
export function renderItemWithEffects(
  baseItem: TimelineItem,
  trackOrder: number,
  deps: FrameItemRenderDeps,
  options: LayerRenderOptions,
): Promise<RenderedTaskResult> {
  return renderPreparedItem(prepareFrameItem(baseItem, trackOrder, deps), deps, options)
}

/** `renderItemWithEffects` for an item already prepared. */
export async function renderPreparedItem(
  prepared: PreparedFrameItem,
  deps: FrameItemRenderDeps,
  { bakeMasks, gpuTexture, directMedia }: LayerRenderOptions,
): Promise<RenderedTaskResult> {
  const { frame, canvasSettings, maskSettings, gpu, itemRenderContext, canvasPool } = deps
  const { item: effectiveItem, transform, effects: combinedEffects } = prepared
  const renderMasks = bakeMasks ? prepared.masks : []

  // NOTE: The HTMLVideoElement importExternalTexture path stays disabled because
  // textureSampleBaseClampToEdge produces subtly different edge pixel values
  // compared to canvas 2D's drawImage (different YUV→RGB conversion at
  // chroma subsampling boundaries). Spatial effects like halftone amplify
  // this into a visible bright edge. The standard canvas 2D → GPU path
  // below handles video correctly with negligible extra cost (~1-2ms).

  // DOM-video GPU-effect fast path FIRST. It self-gates to null unless we're in
  // preview mode with a DOM video provider installed (i.e. playback), the clip
  // is a simple video (no crop/rotation/opacity/cornerRadius/flip/cornerPin) and
  // has only gpu-effects. In that case it applies the effects directly to the
  // Player's live <video> element — the same zero-copy source the on-screen
  // preview uses. The direct-to-texture path below sources frames via mediabunny
  // decode, which can't track a playing video, so during playback it must not
  // win for video: scopes (and any capture re-rendering through this path) would
  // otherwise freeze on effect clips while non-effect clips kept updating.
  // Outside playback (no provider) this returns null and the mediabunny path runs
  // exactly as before, and export (renderMode !== 'preview') is unaffected.
  if (renderMasks.length === 0 && combinedEffects.length > 0 && gpuTexture) {
    const directGpuTexture = gpu.texturePool
      ? renderPreviewVideoGpuEffectsToTexture(
          effectiveItem,
          transform,
          combinedEffects,
          frame,
          itemRenderContext,
          gpu.texturePool,
        )
      : null
    if (directGpuTexture) return { gpuTexture: directGpuTexture, poolCanvases: [] }
  } else if (renderMasks.length === 0 && combinedEffects.length > 0) {
    const directGpuCanvas = renderPreviewVideoGpuEffectsToCanvas(
      effectiveItem,
      transform,
      combinedEffects,
      frame,
      itemRenderContext,
    )
    if (directGpuCanvas) return { source: directGpuCanvas, poolCanvases: [] }
  }

  const canRenderDirectGpuEffects =
    directMedia &&
    gpuTexture &&
    gpu.texturePool &&
    itemRenderContext.gpuPipeline &&
    itemRenderContext.gpuMediaPipeline &&
    renderMasks.length === 0 &&
    // EmbeddableCut: plain media too, when frames compose on the GPU or a 2D canvas would read video back (Firefox).
    (rendersPlainMediaOnGpu(effectiveItem, itemRenderContext) ||
      (combinedEffects.length > 0 &&
        (effectiveItem.type === 'video' || effectiveItem.type === 'image'))) &&
    combinedEffects.every((effect) => effect.enabled && effect.effect.type === 'gpu-effect')
  if (canRenderDirectGpuEffects && gpu.texturePool) {
    const outputTexture = gpu.texturePool.acquire(canvasSettings.width, canvasSettings.height)
    let renderedDirect = false
    try {
      renderedDirect = await renderItemGpuEffectsToTexture(
        effectiveItem,
        transform,
        combinedEffects,
        frame,
        itemRenderContext,
        outputTexture,
        gpu.texturePool,
      )
      if (renderedDirect) {
        return { gpuTexture: outputTexture, poolCanvases: [] }
      }
    } finally {
      if (!renderedDirect) {
        gpu.texturePool.release(outputTexture)
      }
    }
  }

  // === PERFORMANCE: Use pooled canvas instead of creating new one ===
  const { canvas: itemCanvas, ctx: itemCtx } = canvasPool.acquire()

  // Render based on item type
  await renderItem(
    itemCtx,
    effectiveItem,
    transform,
    frame,
    itemRenderContext,
    0,
    undefined,
    renderMasks,
  )

  // EmbeddableCut: when the frame composes on the GPU, a drawn layer's GPU
  // effects run texture to texture: one upload, where going through a 2D
  // canvas reads the result back only for the compositor to upload it again.
  const effectsPipeline = itemRenderContext.gpuPipeline
  if (
    gpuTexture &&
    effectsPipeline &&
    gpu.texturePool &&
    renderMasks.length === 0 &&
    combinedEffects.length > 0 &&
    combinedEffects.every((effect) => effect.enabled && effect.effect.type === 'gpu-effect')
  ) {
    const outputTexture = gpu.texturePool.acquire(canvasSettings.width, canvasSettings.height)
    const instances = getGpuEffectInstances(combinedEffects, frame / maskSettings.fps)
    if (effectsPipeline.applyEffectsToTexture(itemCanvas, instances, outputTexture)) {
      canvasPool.release(itemCanvas)
      return { gpuTexture: outputTexture, poolCanvases: [] }
    }
    gpu.texturePool.release(outputTexture)
  }

  // Apply effects (per-item — GPU effects applied here for both preview and export)
  if (combinedEffects.length > 0) {
    const hasGpu = combinedEffects.some((e) => e.enabled && e.effect.type === 'gpu-effect')
    if (hasGpu && !itemRenderContext.gpuPipeline) {
      itemRenderContext.gpuPipeline = await gpu.ensureEffects()
      if (!itemRenderContext.gpuPipeline && combinedEffects.some(needsWebGpu)) {
        getLog().warn('GPU pipeline init failed — skipping effects without a canvas fallback')
      }
    }
    const { source, poolCanvases } = await renderEffectsFromMaskedSource(
      canvasPool,
      itemCanvas,
      combinedEffects,
      hasCornerPin(effectiveItem.cornerPin) ? [] : renderMasks,
      frame,
      maskSettings,
      itemRenderContext.gpuPipeline,
    )
    canvasPool.release(itemCanvas)
    return { source, poolCanvases }
  }

  return { source: itemCanvas, poolCanvases: [itemCanvas] }
}

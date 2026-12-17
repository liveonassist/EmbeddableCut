// SPDX-License-Identifier: MIT

import { shallow } from '$lib/store.svelte'
import { useVideoConfig } from '../../hooks/use-player-compat.svelte'
import { interpolate, useSequenceContext } from '@/runtime/composition-runtime/deps/player'
import {
  useGizmoStore,
  useItemGizmoPreview,
  type ItemPropertiesPreview,
} from '@/runtime/composition-runtime/deps/stores'
import { useMaskEditorStore, useMediaLibraryStore } from '@/runtime/composition-runtime/deps/stores'
import type { TimelineItem } from '@/types/timeline'
import type { ResolvedTransform, CanvasSettings, CropSettings } from '@/types/transform'
import {
  toTransformStyle,
  getSourceDimensions,
} from '@/runtime/composition-runtime/utils/transform-resolver'
import { getShapePath, rotatePath } from '@/runtime/composition-runtime/utils/shape-path'
import { hasCornerPin } from '@/runtime/composition-runtime/utils/corner-pin'
import { useCompositionSpace } from '../../contexts/composition-space-context'
import { useRuntimeItemKeyframes } from './use-runtime-item-keyframes.svelte'
import { useKeyframesContext } from '../../contexts/keyframes-context-core'
import { useVisualFreezeFrame } from './use-visual-freeze-frame.svelte'
import type { MaskInfo } from '../item-types'
import type { CSSProperties } from '../../../style-object'
import { useStoreSelector } from '../../../use-sync-external-store.svelte'
import {
  applyTransformOverride,
  resolveItemTransformAtFrame,
  resolveItemTransformAtRelativeFrame,
} from '@/runtime/composition-runtime/utils/frame-scene'
import { hasFrameDependentProperties } from '@/runtime/composition-runtime/utils/frame-dependence'
import { applyPreviewPathVerticesToShape } from '@/runtime/composition-runtime/utils/preview-path-override'
import {
  expandTextTransformToFitContent,
  hasTextLayoutPreview,
} from '@/runtime/composition-runtime/utils/text-layout'
import { trackFontLoads } from '../../hooks/track-font-loads.svelte'
import {
  resolveAnimatedCrop,
  resolveAnimatedTextItem,
} from '@/runtime/composition-runtime/deps/keyframes'
import { worldToLocalTransform } from '@/shared/utils/transform-parenting'
import {
  type ItemTransformDependencyPlan,
  useLiveTransformDependencySignature,
} from '../../contexts/live-item-transform-context.svelte'

type ItemPreviews = ReturnType<typeof useGizmoStore.getState>['preview']

/**
 * Consolidated visual state for an item.
 * Single source of truth for all rendering-related state.
 */
export interface ItemVisualState {
  /** Resolved transform (handles: unified preview > gizmo preview > keyframes > base) */
  transform: ResolvedTransform
  /** CSS style for positioning (from toTransformStyle) */
  transformStyle: CSSProperties
  /** Combined fade opacity (from fadeIn/fadeOut) */
  fadeOpacity: number
  /** Final opacity (transform.opacity * fadeOpacity) */
  finalOpacity: number
  /** Source-relative crop after keyframe interpolation */
  animatedCrop: CropSettings | undefined

  /** Combined CSS filter string (legacy — always empty, effects render via GPU) */
  cssFilter: string
  /** Scanlines effect (legacy — always null, effects render via GPU) */
  scanlinesEffect: null
  /** Halftone styles (legacy — always null, effects render via GPU) */
  halftoneStyles: null
  /** Vignette style (legacy — always null, effects render via GPU) */
  vignetteStyle: null

  /** Mask clip-path style (for CSS clip-path masks) */
  maskClipPath: string | null
  /** Mask type (for SVG mask or clip-path branching) */
  maskType: 'clip' | 'alpha' | 'svg-mask' | null
  /** Whether mask is inverted */
  maskInvert: boolean
  /** Mask feather amount */
  maskFeather: number
  /** Mask/matte strength, normalized to 0-1. */
  maskOpacity: number
  /** SVG mask ID (for SVG mask reference) */
  svgMaskId: string | null
  /** SVG mask paths with stroke info (for SVG mask definition) */
  svgMaskPaths: Array<{ path: string; strokeWidth: number }> | null

  /** Properties preview for content components */
  propertiesPreview: ItemPropertiesPreview | undefined
}

/**
 * Consolidated hook for all visual state of a timeline item.
 *
 * Replaces:
 * - TransformWrapper's 5+ selectors
 * - EffectWrapper's selectors
 * - MaskWrapper's selectors
 *
 * Uses granular selectors for each piece of state to avoid creating
 * new object references that would cause infinite loops. Every field of the
 * result is a reactive getter.
 */
export function useItemVisualState(
  itemInput: () => TimelineItem & { _sequenceFrameOffset?: number },
  masksInput: () => MaskInfo[] | undefined = () => [],
  options: () => { transformDependencyPlan?: ItemTransformDependencyPlan } = () => ({}),
): ItemVisualState {
  const videoConfig = useVideoConfig()
  const compositionSpace = useCompositionSpace()
  const renderWidth = $derived(videoConfig.width)
  const renderHeight = $derived(videoConfig.height)
  const fps = $derived(videoConfig.fps)
  const projectWidth = $derived(compositionSpace.current?.projectWidth ?? renderWidth)
  const projectHeight = $derived(compositionSpace.current?.projectHeight ?? renderHeight)
  const scaleX = $derived(compositionSpace.current?.scaleX ?? 1)
  const scaleY = $derived(compositionSpace.current?.scaleY ?? 1)
  const uniformScale = $derived(compositionSpace.current?.scale ?? 1)
  const sequenceContext = useSequenceContext()
  const logicalCanvas = $derived<CanvasSettings>({
    width: projectWidth,
    height: projectHeight,
    fps,
  })
  const renderCanvas = $derived<CanvasSettings>({ width: renderWidth, height: renderHeight, fps })
  const item = $derived(itemInput())
  const masks = $derived(masksInput() ?? [])
  const itemId = $derived(item.id)

  // Calculate frame relative to item start for keyframe interpolation.
  // When items share a Sequence (e.g., split clips via StableVideoSequence),
  // localFrame is relative to the shared Sequence's `from` (group.minFrom),
  // but keyframes are stored relative to item.from.
  // _sequenceFrameOffset = item.from - group.minFrom, so:
  // relativeFrame = localFrame - _sequenceFrameOffset = localFrame - (item.from - group.minFrom)
  const sequenceFrameOffset = $derived(item._sequenceFrameOffset ?? 0)
  // During overlay playback the GPU overlay composites the visible frames, so
  // freeze the (occluded) per-item visual derivation at the last frame before
  // playback. Mount/visibility and video sync keep using the live frame.
  // Read straight from the sequence: every derived between the clock and the
  // fade is one more node each animated item updates per frame.
  const visualFrame = useVisualFreezeFrame(
    () => (sequenceContext?.localFrame ?? 0) - sequenceFrameOffset,
  )

  // === GRANULAR SELECTORS ===
  // Using individual selectors to avoid creating new object references
  const gizmo = useItemGizmoPreview(
    () => itemId,
    () => ({ imperativeTranslate: true }),
  )
  const activeGizmo = $derived(gizmo.activeGizmo)
  const previewTransform = $derived(gizmo.previewTransform)
  const itemPreview = $derived(gizmo.itemPreview)
  const transformParentId = $derived(item.transformParent?.parentItemId)
  const exactDependencyPreviewItemIdState = useStoreSelector(useGizmoStore, (state) => {
    const active = state.activeGizmo
    if (!active || active.mode !== 'translate' || !state.previewTransform) return null
    const plan = options().transformDependencyPlan
    if (!plan) return active.itemId === transformParentId ? active.itemId : null
    if (plan.linearTranslateSourceItemIds.has(active.itemId)) return null
    return plan.hasExpressionDependencies || plan.sourceItemIds.has(active.itemId)
      ? active.itemId
      : null
  })
  const exactDependencyPreviewItemId = $derived(exactDependencyPreviewItemIdState.current)
  const exactDependencyWorldPreviewState = useStoreSelector(useGizmoStore, (state) =>
    exactDependencyPreviewItemId !== null &&
    state.activeGizmo?.itemId === exactDependencyPreviewItemId &&
    state.activeGizmo.mode === 'translate'
      ? state.previewTransform
      : null,
  )
  const exactDependencyWorldPreview = $derived(exactDependencyWorldPreviewState.current)
  // The previews of the items this one's transform and masks read, so a live
  // edit to another item leaves it alone. Without a dependency plan, or with
  // expressions (which may read any item), that is the whole map.
  const previewItemIds = $derived.by((): string[] | null => {
    const plan = options().transformDependencyPlan
    if (!plan || plan.hasExpressionDependencies) return null
    return [item.id, ...plan.sourceItemIds, ...masks.map((mask) => mask.shape.id)]
  })
  let previousItemPreviews: NonNullable<ItemPreviews> = {}
  const allItemPreviewsState = useStoreSelector(useGizmoStore, (state): ItemPreviews => {
    const ids = previewItemIds
    if (!ids) return state.preview
    const previews: NonNullable<ItemPreviews> = {}
    for (const id of ids) {
      const preview = state.preview?.[id]
      if (preview) previews[id] = preview
    }
    if (shallow(previousItemPreviews, previews)) return previousItemPreviews
    previousItemPreviews = previews
    return previews
  })
  const allItemPreviews = $derived(allItemPreviewsState.current)

  const itemKeyframesState = useRuntimeItemKeyframes(() => itemId)
  const itemKeyframes = $derived(itemKeyframesState.current)
  const keyframesContext = useKeyframesContext()
  const liveTransformDependencySignatureState = useLiveTransformDependencySignature(
    () => item,
    () => keyframesContext?.getItemKeyframes,
  )
  const liveTransformDependencySignature = $derived(liveTransformDependencySignatureState.current)
  // An item with nothing animated in its own properties or its transform
  // ancestors resolves the same at every frame, so it reads a fixed frame and
  // stays idle during playback.
  const frameDependent = $derived.by(() => {
    if (hasFrameDependentProperties(item, itemKeyframes)) return true
    const plan = options().transformDependencyPlan
    if (!plan) return !!item.transformParent
    if (plan.hasExpressionDependencies) return true
    if (!keyframesContext) return false
    for (const sourceId of plan.sourceItemIds) {
      const source = keyframesContext.getItem(sourceId)
      if (
        source &&
        hasFrameDependentProperties(source, keyframesContext.getItemKeyframes(sourceId))
      ) {
        return true
      }
    }
    return false
  })
  const transformFrame = $derived(frameDependent ? visualFrame.current : 0)
  // A text item this one's transform depends on is measured, so its box can
  // change when a web font loads, even with nothing animated.
  const hasTextSource = $derived.by(() => {
    const plan = options().transformDependencyPlan
    if (!plan || !keyframesContext) return false
    for (const sourceId of plan.sourceItemIds) {
      if (keyframesContext.getItem(sourceId)?.type === 'text') return true
    }
    return false
  })
  // getSourceDimensions falls back to the media library. Track the entry so
  // an item held at a fixed frame still follows metadata that arrives late.
  // The transform resolvers read the dimensions themselves; the crop uses
  // these.
  const mediaEntryState = useStoreSelector(useMediaLibraryStore, (state) =>
    item.mediaId ? state.mediaById[item.mediaId] : undefined,
  )
  const sourceDimensions = $derived.by(() => {
    void mediaEntryState.current
    return getSourceDimensions(item)
  })
  // The items this one's transform depends on are sized from the same
  // metadata, so a video parent probed late moves and scales it too.
  const sourceMediaIds = $derived.by((): string[] => {
    const plan = options().transformDependencyPlan
    if (!plan || !keyframesContext) return []
    const mediaIds: string[] = []
    for (const sourceId of plan.sourceItemIds) {
      const mediaId = keyframesContext.getItem(sourceId)?.mediaId
      if (mediaId) mediaIds.push(mediaId)
    }
    return mediaIds
  })
  const sourceMediaSizesState = useStoreSelector(useMediaLibraryStore, (state) =>
    sourceMediaIds
      .map((mediaId) => `${state.mediaById[mediaId]?.width}x${state.mediaById[mediaId]?.height}`)
      .join(),
  )

  const exactDependencyLocalPreview = $derived.by(() => {
    if (
      exactDependencyPreviewItemId === null ||
      !exactDependencyWorldPreview ||
      !keyframesContext
    ) {
      return null
    }

    const sourceItem = keyframesContext.getItem(exactDependencyPreviewItemId)
    if (!sourceItem) return null
    const worldPreview: ResolvedTransform = {
      x: exactDependencyWorldPreview.x,
      y: exactDependencyWorldPreview.y,
      width: exactDependencyWorldPreview.width,
      height: exactDependencyWorldPreview.height,
      anchorX: exactDependencyWorldPreview.anchorX ?? exactDependencyWorldPreview.width / 2,
      anchorY: exactDependencyWorldPreview.anchorY ?? exactDependencyWorldPreview.height / 2,
      rotation: exactDependencyWorldPreview.rotation,
      opacity: exactDependencyWorldPreview.opacity,
      cornerRadius: exactDependencyWorldPreview.cornerRadius ?? 0,
    }
    const parentId = sourceItem.transformParent?.parentItemId
    const parent = parentId ? keyframesContext.getItem(parentId) : undefined
    const parentWorld = parent
      ? resolveItemTransformAtFrame(parent, {
          canvas: logicalCanvas,
          frame: item.from + transformFrame,
          keyframes: keyframesContext.getItemKeyframes(parent.id),
          getItem: keyframesContext.getItem,
          getKeyframes: keyframesContext.getItemKeyframes,
          getPreviewTransform: (candidateId) => allItemPreviews?.[candidateId]?.transform,
        })
      : undefined

    return worldToLocalTransform(worldPreview, sourceItem.transformParent, parentWorld)
  })
  const maskIds = $derived(new Set(masks.map((mask) => mask.shape.id)))
  const previewMaskEditingItemIdState = useStoreSelector(useMaskEditorStore, (state) => {
    if (!state.editingItemId || !state.previewVertices || !maskIds.has(state.editingItemId)) {
      return null
    }
    return state.editingItemId
  })
  const previewMaskEditingItemId = $derived(previewMaskEditingItemIdState.current)
  const previewMaskVerticesState = useStoreSelector(useMaskEditorStore, (state) => {
    if (!state.editingItemId || !state.previewVertices || !maskIds.has(state.editingItemId)) {
      return null
    }
    return state.previewVertices
  })
  const previewMaskVertices = $derived(previewMaskVerticesState.current)

  // === TRANSFORM COMPUTATION ===
  // Each value below returns its previous object when nothing in it changed,
  // so the styles and effects reading it don't re-run.
  const resolvedTransform = $derived.by((): ResolvedTransform => {
    void liveTransformDependencySignature
    void sourceDimensions
    void sourceMediaSizesState.current
    // Check if this item has an active single-item gizmo preview
    const isGizmoPreviewActive = activeGizmo?.itemId === item.id && previewTransform !== null

    // Check if this item has an active unified preview transform
    const unifiedPreviewTransform = itemPreview?.transform
    const isUnifiedPreviewActive = unifiedPreviewTransform !== undefined

    // Priority: Unified preview (group/properties) > Single gizmo preview > Keyframe animation > Base
    const rootPreviewTransform = isUnifiedPreviewActive
      ? unifiedPreviewTransform
      : isGizmoPreviewActive
        ? (previewTransform ?? undefined)
        : undefined
    const getPreviewTransform = (itemId: string) =>
      activeGizmo?.itemId === itemId && previewTransform
        ? previewTransform
        : exactDependencyPreviewItemId === itemId && exactDependencyLocalPreview
          ? exactDependencyLocalPreview
          : allItemPreviews?.[itemId]?.transform
    let resolved = keyframesContext
      ? resolveItemTransformAtFrame(item, {
          canvas: logicalCanvas,
          frame: item.from + transformFrame,
          keyframes: itemKeyframes,
          previewTransform: rootPreviewTransform,
          getItem: keyframesContext.getItem,
          getKeyframes: keyframesContext.getItemKeyframes,
          getPreviewTransform,
        })
      : resolveItemTransformAtRelativeFrame(item, {
          canvas: logicalCanvas,
          relativeFrame: transformFrame,
          keyframes: itemKeyframes,
          previewTransform: rootPreviewTransform,
        })

    if (isGizmoPreviewActive && previewTransform) {
      // Gizmo interactions operate on the fully resolved world transform.
      // A parented item has already inherited its parent's delta at this
      // point, so reapplying that preview as local input inside the hierarchy
      // can leave the content behind (or move it twice) until mouseup converts
      // the committed value back to local space. Let the live world preview
      // win after hierarchy resolution so content and gizmo stay together.
      resolved = applyTransformOverride(resolved, previewTransform)
    }

    // Text is measured, so it re-fits when a web font finishes loading.
    if (item.type === 'text' || hasTextSource) trackFontLoads()
    // The frame-scene resolvers above already fit text to its local box.
    // Fit again only where the box or the measured properties can differ
    // from theirs: a parent scaled the world box, the gizmo preview replaced
    // it, or the properties preview changes what is measured.
    if (
      item.type === 'text' &&
      !hasCornerPin(item.cornerPin) &&
      (item.transformParent ||
        isGizmoPreviewActive ||
        hasTextLayoutPreview(itemPreview?.properties))
    ) {
      trackFontLoads()
      resolved = expandTextTransformToFitContent(
        resolveAnimatedTextItem(item, itemKeyframes ?? undefined, transformFrame, logicalCanvas),
        resolved,
        itemPreview?.properties,
      )
    }

    return resolved
  })
  // Deduplicated in a derived of its own: one that re-runs and returns the
  // value it had keeps its old write version, and Svelte then re-runs it on
  // every later invalidation, so only this comparison repeats, not the resolve.
  let previousTransform: ResolvedTransform | undefined
  const transform = $derived.by((): ResolvedTransform => {
    const next = resolvedTransform
    if (previousTransform && shallow(previousTransform, next)) return previousTransform
    previousTransform = next
    return next
  })

  let previousCrop: CropSettings | undefined
  const animatedCrop = $derived.by((): CropSettings | undefined => {
    if (!sourceDimensions) {
      previousCrop = item.crop
      return item.crop
    }
    const crop = resolveAnimatedCrop(
      item.crop,
      itemKeyframes ?? undefined,
      transformFrame,
      sourceDimensions,
    )
    if (previousCrop && crop && shallow(previousCrop, crop)) return previousCrop
    previousCrop = crop
    return crop
  })

  const fadeInFrames = $derived(
    Math.min((itemPreview?.properties?.fadeIn ?? item.fadeIn ?? 0) * fps, item.durationInFrames),
  )
  const fadeOutFrames = $derived(
    Math.min((itemPreview?.properties?.fadeOut ?? item.fadeOut ?? 0) * fps, item.durationInFrames),
  )
  const hasFades = $derived(fadeInFrames > 0 || fadeOutFrames > 0)

  // Fades read the live frame, but only the opacity leaves here: outside the
  // fade windows it holds still and nothing downstream re-runs.
  const fadeOpacity = $derived.by(() => {
    const hasFadeIn = fadeInFrames > 0
    const hasFadeOut = fadeOutFrames > 0
    if (!hasFadeIn && !hasFadeOut) return 1

    const fadeOutStart = item.durationInFrames - fadeOutFrames
    if (hasFadeIn && hasFadeOut) {
      if (fadeInFrames >= fadeOutStart) {
        // Fades overlap - crossfade
        const midPoint = item.durationInFrames / 2
        const peakOpacity = Math.min(1, midPoint / Math.max(fadeInFrames, 1))
        return interpolate(
          visualFrame.current,
          [0, midPoint, item.durationInFrames],
          [0, peakOpacity, 0],
          {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          },
        )
      }
      // Normal case - distinct fade in/out regions
      return interpolate(
        visualFrame.current,
        [0, fadeInFrames, fadeOutStart, item.durationInFrames],
        [0, 1, 1, 0],
        { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
      )
    }
    if (hasFadeIn) {
      return interpolate(visualFrame.current, [0, fadeInFrames], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    }
    return interpolate(visualFrame.current, [fadeOutStart, item.durationInFrames], [1, 0], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    })
  })

  // Combine transform opacity with fade opacity
  const finalOpacity = $derived(transform.opacity * fadeOpacity)

  let previousTransformStyle: CSSProperties | undefined
  const transformStyle = $derived.by((): CSSProperties => {
    const scaledResolved: ResolvedTransform = {
      ...transform,
      x: transform.x * scaleX,
      y: transform.y * scaleY,
      width: transform.width * scaleX,
      height: transform.height * scaleY,
      anchorX: transform.anchorX * scaleX,
      anchorY: transform.anchorY * scaleY,
      cornerRadius: transform.cornerRadius * uniformScale,
      opacity: finalOpacity,
    }
    const previewTransformFlags = itemPreview?.transform
    const style = toTransformStyle(scaledResolved, renderCanvas, {
      ...item.transform,
      flipHorizontal: previewTransformFlags?.flipHorizontal ?? item.transform?.flipHorizontal,
      flipVertical: previewTransformFlags?.flipVertical ?? item.transform?.flipVertical,
    }) as CSSProperties
    // A layer of its own only for what changes while it plays or is dragged:
    // one per item cost compositor memory for every still title and shape.
    if (frameDependent || hasFades || activeGizmo) style.willChange = 'transform'
    if (previousTransformStyle && shallow(previousTransformStyle, style)) {
      return previousTransformStyle
    }
    previousTransformStyle = style
    return style
  })

  // === EFFECTS COMPUTATION ===
  // Legacy CSS effects removed — all effects now render via GPU pipeline in client-render-engine

  // === MASK COMPUTATION ===
  const maskState = $derived.by(() => {
    if (!masks || masks.length === 0) {
      return {
        maskClipPath: null,
        maskType: null as 'clip' | 'alpha' | 'svg-mask' | null,
        maskInvert: false,
        maskFeather: 0,
        maskOpacity: 1,
        svgMaskId: null,
        svgMaskPaths: null,
      }
    }

    // All masks use the first mask's type settings
    const firstMask = masks[0]!
    const firstMaskShape = {
      ...firstMask.shape,
      ...allItemPreviews?.[firstMask.shape.id]?.properties,
    }
    const maskType = firstMaskShape.maskType ?? 'clip'
    // Feather only applies to alpha masks. Clip masks stay hard-edged even if
    // older item data still carries a persisted maskFeather value.
    const maskFeather = maskType === 'alpha' ? (firstMaskShape.maskFeather ?? 0) * uniformScale : 0
    const maskOpacity =
      (Math.max(0, Math.min(100, firstMaskShape.maskOpacity ?? 100)) / 100) *
      Math.max(0, Math.min(1, firstMask.transform.opacity ?? 1))
    const maskInvert = firstMaskShape.maskInvert ?? false
    const getPreviewPathVertices = (shapeId: string) =>
      previewMaskEditingItemId === shapeId ? (previewMaskVertices ?? undefined) : undefined

    // Generate paths for all masks with rotation baked in
    const maskPathsWithStroke = masks.map(({ shape, transform: maskTransform }) => {
      // Check if this mask shape has an active single-item gizmo preview
      // Note: For group transforms, masks would need their own unified preview lookup
      // which would require a different hook structure. For now, only single gizmo works.
      const isGizmoPreviewActive = activeGizmo?.itemId === shape.id && previewTransform !== null

      // Priority: Single gizmo preview > Base transform
      let resolvedMaskTransform = {
        x: maskTransform.x ?? 0,
        y: maskTransform.y ?? 0,
        width: maskTransform.width ?? projectWidth,
        height: maskTransform.height ?? projectHeight,
        rotation: maskTransform.rotation ?? 0,
        opacity: maskTransform.opacity ?? 1,
      }

      if (isGizmoPreviewActive && previewTransform) {
        resolvedMaskTransform = applyTransformOverride(
          resolvedMaskTransform as ResolvedTransform,
          previewTransform,
        )
      }

      const scaledMaskTransform = {
        ...resolvedMaskTransform,
        x: resolvedMaskTransform.x * scaleX,
        y: resolvedMaskTransform.y * scaleY,
        width: resolvedMaskTransform.width * scaleX,
        height: resolvedMaskTransform.height * scaleY,
      }
      const effectiveShape = applyPreviewPathVerticesToShape(
        { ...shape, ...allItemPreviews?.[shape.id]?.properties },
        getPreviewPathVertices,
      )

      let path = getShapePath(effectiveShape, scaledMaskTransform, {
        canvasWidth: renderWidth,
        canvasHeight: renderHeight,
      })

      // Bake rotation into path coordinates for CSS clip-path compatibility
      if (resolvedMaskTransform.rotation !== 0) {
        const centerX = renderWidth / 2 + scaledMaskTransform.x
        const centerY = renderHeight / 2 + scaledMaskTransform.y
        path = rotatePath(path, resolvedMaskTransform.rotation, centerX, centerY)
      }

      // Include stroke width for SVG mask rendering
      const strokeWidth = (effectiveShape.strokeWidth ?? 0) * uniformScale

      return { path, strokeWidth }
    })

    // Extract just the paths for combining
    const maskPaths = maskPathsWithStroke.map((m) => m.path)
    const combinedPath = maskPaths.join(' ')

    // Check if any mask has stroke (need SVG mask instead of clip-path)
    const hasStroke = maskPathsWithStroke.some((m) => m.strokeWidth > 0)

    // Determine rendering mode
    // Simple clip mode uses CSS clip-path directly (faster)
    // SVG mask needed for: inverted clip with stroke, alpha mask, feathering, or stroke
    if (
      maskType === 'clip' &&
      !maskInvert &&
      maskFeather === 0 &&
      maskOpacity === 1 &&
      !hasStroke
    ) {
      return {
        maskClipPath: `path('${combinedPath}')`,
        maskType: 'clip' as const,
        maskInvert: false,
        maskFeather: 0,
        maskOpacity: 1,
        svgMaskId: null,
        svgMaskPaths: maskPathsWithStroke,
      }
    }

    // For inverted clip without stroke, use CSS clip-path with evenodd
    if (maskType === 'clip' && maskInvert && maskOpacity === 1 && !hasStroke) {
      const invertedPath = `M 0 0 L ${renderWidth} 0 L ${renderWidth} ${renderHeight} L 0 ${renderHeight} Z ${combinedPath}`
      return {
        maskClipPath: `path(evenodd, '${invertedPath}')`,
        maskType: 'clip' as const,
        maskInvert: true,
        maskFeather: 0,
        maskOpacity: 1,
        svgMaskId: null,
        svgMaskPaths: maskPathsWithStroke,
      }
    }

    // Alpha mask, feathering, or stroke: need SVG mask
    const svgMaskId = `svg-mask-${masks.map((m) => m.shape.id).join('-')}`

    return {
      maskClipPath: null,
      maskType: 'svg-mask' as const,
      maskInvert,
      maskFeather,
      maskOpacity,
      svgMaskId,
      svgMaskPaths: maskPathsWithStroke,
    }
  })

  return {
    get transform() {
      return transform
    },
    get transformStyle() {
      return transformStyle
    },
    get fadeOpacity() {
      return fadeOpacity
    },
    get finalOpacity() {
      return finalOpacity
    },
    get animatedCrop() {
      return animatedCrop
    },
    cssFilter: '',
    scanlinesEffect: null,
    halftoneStyles: null,
    vignetteStyle: null,
    get maskClipPath() {
      return maskState.maskClipPath
    },
    get maskType() {
      return maskState.maskType
    },
    get maskInvert() {
      return maskState.maskInvert
    },
    get maskFeather() {
      return maskState.maskFeather
    },
    get maskOpacity() {
      return maskState.maskOpacity
    },
    get svgMaskId() {
      return maskState.svgMaskId
    },
    get svgMaskPaths() {
      return maskState.svgMaskPaths
    },
    // Properties preview for content components
    get propertiesPreview() {
      return itemPreview?.properties
    },
  }
}

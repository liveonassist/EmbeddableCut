// SPDX-License-Identifier: MIT

/**
 * What the native inspector asks of the engine beyond the mirror and its
 * actions. The web's properties sidebar reads resolved, keyframed values and
 * edits through helpers that take Maps, functions and live previews; this
 * file is their JSON face, built from the same helpers, so a native edit
 * previews, keyframes and undoes exactly as one made on the web.
 *
 * - `inspector.watch` sends `inspector` events: one model per section of the
 *   sidebar, resolved at the playhead as the web's inspector reads it (not
 *   while playing), and sent only when a section changes.
 * - `inspector.live` previews an edit through the gizmo store, as a drag on
 *   the web does; `inspector.commit` makes it, as one undo step.
 * - `inspector.catalog` lists what the controls offer: effects with their
 *   parameters, fonts, blend modes, presets.
 */

import { i18n } from '@/i18n'
import type { TimelineItem, TextItem, ShapeItem, VideoItem, AudioItem } from '@/types/timeline'
import type { ItemEffect, GpuEffect } from '@/types/effects'
import { EFFECT_PRESETS } from '@/types/effects'
import { BLEND_MODE_GROUPS, BLEND_MODE_LABELS, type BlendMode } from '@/types/blend-modes'
import type { TransformProperties, CropSettings } from '@/types/transform'
import type { AnimatableProperty, ItemKeyframes } from '@/types/keyframe'
import { TRANSITION_CONFIGS, type Transition } from '@/types/transition'
import type { TransitionParameterDefinition } from '@/types/transition'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { useKeyframesStore } from '@/features/timeline/stores/keyframes-store'
import { useTransitionsStore } from '@/features/timeline/stores/transitions-store'
import { useMarkersStore } from '@/features/timeline/stores/markers-store'
import { useCompositionsStore } from '@/features/timeline/stores/compositions-store'
import { useCompositionNavigationStore } from '@/features/timeline/stores/composition-navigation-store'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { useTimelineCommandStore } from '@/features/timeline/stores/timeline-command-store'
import { captureSnapshot } from '@/features/timeline/stores/commands/snapshot'
import {
  addEffect,
  addEffects,
  addKeyframes,
  applyAutoKeyframeOperations,
  asOneUndoStep,
  changeProjectSettings,
  clearAllMarkers,
  getCanvasFraming,
  markDirty,
  removeEffect,
  removeKeyframes,
  removeMarker,
  removeTransition,
  setItemEffects,
  toggleEffect,
  updateEffect,
  updateItem,
  updateItemsTransform,
  updateItemsTransformMap,
  updateMarker,
  updateTransition,
} from '@/features/timeline/stores/timeline-actions'
import {
  rateStretchItemWithoutHistory,
  resetSpeedWithRipple,
} from '@/features/timeline/stores/actions/item-edit-actions'
import {
  setCompositionCanvasSettings,
  setCompositionDuration,
} from '@/features/timeline/stores/actions/composition-editor-actions'
import { getMaxTransitionDurationForHandles } from '@/features/timeline/utils/transition-utils'
import {
  sourceToTimelineFrames,
  timelineToSourceFrames,
} from '@/features/timeline/utils/source-calculations'
import { useSelectionStore } from '@/shared/state/selection'
import { usePlaybackStore } from '@/shared/state/playback'
import { useProjectStore } from '@/features/projects/stores/project-store'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { useGizmoStore, type ItemPropertiesPreview } from '@/features/preview/stores/gizmo-store'
import { useCornerPinStore } from '@/features/preview/stores/corner-pin-store'
import { useMaskEditorStore } from '@/features/preview/stores/mask-editor-store'
import { useSpatialEffectEditorStore } from '@/features/preview/stores/spatial-effect-editor-store'
import { usePowerWindowEditorStore } from '@/features/preview/stores/power-window-editor-store'
import {
  getSourceDimensions,
  resolveTransform,
} from '@/runtime/composition-runtime/utils/transform-resolver'
import {
  resolveCornerPinForSize,
  resolveCornerPinTargetRect,
  withCornerPinReferenceSize,
} from '@/runtime/composition-runtime/utils/corner-pin'
import {
  getAutoKeyframeOperation,
  type AutoKeyframeOperation,
} from '@/features/keyframes/utils/auto-keyframe'
import { resolveAnimatedTransform } from '@/features/keyframes/utils/animated-transform-resolver'
import {
  getCropPropertyValue,
  resolveAnimatedCrop,
} from '@/features/keyframes/utils/animated-crop-resolver'
import {
  getPropertyKeyframes,
  interpolatePropertyValue,
} from '@/features/keyframes/utils/interpolation'
import {
  getTransitionBlockedMessage,
  getTransitionBlockedRanges,
} from '@/features/keyframes/utils/transition-region'
import {
  getGpuCategoriesWithEffects,
  getGpuEffect,
  getGpuEffectDefaultParams,
} from '@/infrastructure/gpu-effects/registry'
import { getSpatialPointEffectConfig } from '@/infrastructure/gpu-effects/spatial-point-editor'
import {
  getGpuEffectKeyframeProperty,
  getGpuEffectKeyframeValue,
  getResolvedGpuEffectForFrame,
} from '@/features/effects/utils/effect-keyframes'
import { getMappedSelectionEffectEntry } from '@/features/effects/utils/effect-selection'
import { transitionRegistry } from '@/shared/timeline/transitions/registry'
import { getMarkerOrdinals, resolveMarkerNames } from '@/shared/timeline/marker-names'
import { getLinkedAudioCompanion } from '@/shared/utils/linked-media'
import { getTextItemPlainText, getTextItemSpans } from '@/shared/utils/text-item-spans'
import {
  cropPixelsToRatio,
  cropSignedPixelsToRatio,
  getCropSoftnessReferenceDimension,
  normalizeCropSettings,
} from '@/shared/utils/media-crop'
import {
  AUDIO_EQ_PRESETS,
  findAudioEqPresetId,
  getAudioEqPresetById,
  resolveAudioEqSettings,
  sampleAudioEqResponseCurve,
  type AudioEqPresetId,
} from '@/shared/utils/audio-eq'
import { FONT_CATALOG } from '@/shared/typography/font-catalog'
import { getGoogleFontsCatalog } from '@/shared/typography/google-font-catalog'
import { TEXT_STYLE_PRESETS } from '@/shared/typography/text-style-presets'
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '@/shared/projects/defaults'
import { getProjectFpsOptions, formatFpsValue } from '@/features/projects/utils/project-fps'
import { commitProjectMetadataChange } from '@/features/editor/utils/project-metadata-history'
import {
  TRANSITION_CATEGORY_INFO,
  getTransitionConfigsByCategory,
} from '@/features/editor/utils/transition-ui-config'
import { getSharedTextValues } from '@/features/editor/components/properties-sidebar/clip-panel/text-section-shared-values'
import {
  EMPTY_TEXT_SHADOW,
  EMPTY_TEXT_STROKE,
  FONT_WEIGHT_OPTIONS,
  FONT_WEIGHT_VALUES,
  TEXT_EFFECT_PRESETS,
} from '@/features/editor/components/properties-sidebar/clip-panel/text-section-constants'
import {
  areTextSpansEqual,
  getSpanEditorConfigs,
  getSpanEditorEmphasis,
  getSpanEditorTypography,
} from '@/features/editor/components/properties-sidebar/clip-panel/text-section-utils'
import { useTextSectionHandlers } from '@/features/editor/components/properties-sidebar/clip-panel/use-text-section-handlers.svelte'
import { getSharedShapeValues } from '@/features/editor/components/properties-sidebar/clip-panel/shape-section-shared-values'
import { getShapeSectionControlVisibility } from '@/features/editor/components/properties-sidebar/clip-panel/shape-section-visibility'
import { SHAPE_TYPE_OPTIONS } from '@/features/editor/components/properties-sidebar/clip-panel/shape-section-constants'
import { useShapeSectionHandlers } from '@/features/editor/components/properties-sidebar/clip-panel/use-shape-section-handlers.svelte'
import { getAudioSectionItems } from '@/features/editor/components/properties-sidebar/clip-panel/audio-section-utils'
import {
  getEqPresetPlaceholder,
  hasMixedEqDisplayValues,
  resolveEqDisplayValues,
} from '@/features/editor/components/properties-sidebar/clip-panel/audio-eq-panel-values'
import {
  bandShowsGain,
  bandShowsQ,
  getAudioEqPanelBandViews,
} from '@/features/editor/components/properties-sidebar/clip-panel/audio-eq-panel-bands'
import {
  AUDIO_EQ_FILTER_TYPE_LABELS,
  AUDIO_EQ_FILTER_TYPE_PATHS,
  DEFAULT_GAIN_BAND_CONTROL_RANGES,
  buildTimelineEqPatchFromResolvedSettings,
  normalizeUiEqPatch,
  toTimelineEqPatch,
} from '@/features/editor/components/properties-sidebar/clip-panel/audio-eq-ui'
import type { AudioEqPatch } from '@/features/editor/components/properties-sidebar/clip-panel/audio-eq-types'
import {
  MOTION_PRESETS,
  applyMotionGeneratorSettings,
  countTrimmedKeyframes,
  DEFAULT_MOTION_GENERATOR_SETTINGS,
  getAnimatablePropertiesForItem,
  getMotionPresetAnchorFrame,
  motionPresetScalesBox,
  type MotionPreset,
} from '@/features/editor/deps/keyframes'
import {
  EDIT_QUICK_PRESET_IDS,
  MOTION_PRESET_PROPERTIES,
} from '@/features/editor/components/animate-workspace/animation-preset-catalogue'
import {
  collectKeyframeApplications,
  summarizeManualKeyframes,
} from '@/features/editor/components/animate-workspace/motion-clip-summary'
import {
  applyMotionPresetKeyframes,
  type MotionPresetClear,
  type MotionPresetVectorApply,
} from '@/features/timeline/stores/actions/keyframe-actions'
import type { AnimationKeyframeSource } from '@/types/keyframe'
import type { TFunction } from 'i18next'
import type { NativeMethods } from './context'

type Json = Record<string, unknown>
type Mixed<T> = T | null

const t = i18n.t.bind(i18n) as unknown as TFunction

// --- reading the editor ------------------------------------------------------

function itemsById(ids: readonly string[]): TimelineItem[] {
  const { itemById } = useItemsStore.getState()
  return ids.flatMap((id) => (itemById[id] ? [itemById[id]] : []))
}

function keyframesOf(itemId: string): ItemKeyframes | undefined {
  return useKeyframesStore.getState().keyframesByItemId[itemId] ?? undefined
}

function canvasSettings() {
  const metadata = useProjectStore.getState().currentProject?.metadata
  return {
    width: metadata?.width ?? DEFAULT_PROJECT_WIDTH,
    height: metadata?.height ?? DEFAULT_PROJECT_HEIGHT,
    fps: metadata?.fps ?? useTimelineSettingsStore.getState().fps,
  }
}

/** The frame the inspector reads, as `useThrottledFrame` keeps it: still while playing. */
const inspectorFrame = (() => {
  let frame = usePlaybackStore.getState().currentFrame
  let wasPlaying = usePlaybackStore.getState().isPlaying
  usePlaybackStore.subscribe((state) => {
    if (!state.isPlaying || wasPlaying) {
      if (!state.isPlaying) frame = state.currentFrame
    }
    wasPlaying = state.isPlaying
  })
  return () => frame
})()

/** Equal within `tolerance` across every value: that value, else null (the web's 'mixed'). */
function shared(values: number[], tolerance = 0.01): Mixed<number> {
  if (values.length === 0) return null
  const first = values[0]!
  return values.every((value) => Math.abs(value - first) < tolerance) ? first : null
}

function sharedOf<T>(values: T[]): Mixed<T> {
  if (values.length === 0) return null
  const first = values[0]!
  return values.every((value) => value === first) ? first : null
}

/** 'mixed' becomes null, so Dart reads one shape for every mixed value. */
function demixed<T>(value: T | 'mixed'): T | null {
  return value === 'mixed' ? null : value
}

function demixRecord(record: object): Json {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, value === 'mixed' ? null : value]),
  )
}

function resolvedTransformOf(item: TimelineItem, frame: number) {
  const canvas = canvasSettings()
  const base = resolveTransform(item, canvas, getSourceDimensions(item))
  const keyframes = keyframesOf(item.id)
  return keyframes ? resolveAnimatedTransform(base, keyframes, frame - item.from) : base
}

const isVisualLayout = (item: TimelineItem) => item.type !== 'audio' && item.type !== 'adjustment'
const isMediaTransform = (item: TimelineItem) =>
  item.type === 'video' || item.type === 'composition'

// --- section models ------------------------------------------------------------

function transformModel(items: TimelineItem[], frame: number): Json | null {
  const layout = items.filter(isVisualLayout)
  if (layout.length === 0) return null
  const media = layout.filter(isMediaTransform)
  const resolved = layout.map((item) => [item, resolvedTransformOf(item, frame)] as const)
  const of = (pick: (r: ReturnType<typeof resolveTransform>) => number, from = resolved) =>
    shared(
      from.map(([, r]) => pick(r)),
      0.1,
    )
  const mediaResolved = resolved.filter(([item]) => isMediaTransform(item))
  const flip = (key: 'flipHorizontal' | 'flipVertical') =>
    media.length === 0 ? false : sharedOf(media.map((item) => item.transform?.[key] ?? false))
  const explicitLock = items.find((item) => item.transform?.aspectRatioLocked !== undefined)
  const onlyTextOrShape = items.every((item) => item.type === 'text' || item.type === 'shape')
  const opacity = shared(resolved.map(([, r]) => r.opacity))
  // A drag on the canvas shows in the position fields as it happens.
  const { activeGizmo, previewTransform } = useGizmoStore.getState()
  const dragged =
    activeGizmo && previewTransform && layout.some((item) => item.id === activeGizmo.itemId)
      ? previewTransform
      : null
  return {
    itemIds: layout.map((item) => item.id),
    mediaItemIds: media.map((item) => item.id),
    x: dragged ? dragged.x : of((r) => r.x),
    y: dragged ? dragged.y : of((r) => r.y),
    width: of((r) => r.width),
    height: of((r) => r.height),
    rotation: of((r) => r.rotation),
    anchorX: media.length ? of((r) => r.anchorX, mediaResolved) : 0,
    anchorY: media.length ? of((r) => r.anchorY, mediaResolved) : 0,
    flipHorizontal: flip('flipHorizontal'),
    flipVertical: flip('flipVertical'),
    aspectLocked: explicitLock ? explicitLock.transform!.aspectRatioLocked! : !onlyTextOrShape,
    opacityRaw: opacity,
    opacity: opacity === null ? null : Math.round(opacity * 100),
    cornerRadius: shared(resolved.map(([, r]) => r.cornerRadius)),
    blendMode: sharedOf(layout.map((item) => item.blendMode ?? 'normal')),
    hasShapeMask: layout.some((item) => item.type === 'shape' && item.isMask === true),
    paintableItemIds: layout.filter((item) => item.type !== 'controller').map((item) => item.id),
  }
}

type CropEdge = 'left' | 'right' | 'top' | 'bottom'
type CropProperty = 'cropLeft' | 'cropRight' | 'cropTop' | 'cropBottom' | 'cropSoftness'
type CropItem = Extract<TimelineItem, { type: 'video' | 'composition' }>
const CROP_EDGE_PROPERTY: Record<CropEdge, Exclude<CropProperty, 'cropSoftness'>> = {
  left: 'cropLeft',
  right: 'cropRight',
  top: 'cropTop',
  bottom: 'cropBottom',
}

function cropDimensions(item: CropItem) {
  if (item.type === 'composition') {
    return {
      width: Math.max(1, item.compositionWidth),
      height: Math.max(1, item.compositionHeight),
    }
  }
  return {
    width: Math.max(1, item.sourceWidth ?? item.transform?.width ?? DEFAULT_PROJECT_WIDTH),
    height: Math.max(1, item.sourceHeight ?? item.transform?.height ?? DEFAULT_PROJECT_HEIGHT),
  }
}

function resolvedCrop(item: CropItem, frame: number) {
  const dimensions = cropDimensions(item)
  return {
    dimensions,
    crop: resolveAnimatedCrop(item.crop, keyframesOf(item.id), frame - item.from, dimensions),
  }
}

function videoModel(items: TimelineItem[], frame: number): Json | null {
  const cropItems = items.filter((item): item is CropItem => isMediaTransform(item))
  if (cropItems.length === 0) return null
  const videos = items.filter((item): item is VideoItem => item.type === 'video')
  const fps = useTimelineSettingsStore.getState().fps
  const states = new Map(cropItems.map((item) => [item.id, resolvedCrop(item, frame)]))
  const cropValue = (property: CropProperty) =>
    shared(
      cropItems.map((item) => {
        const state = states.get(item.id)!
        return getCropPropertyValue(state.crop, property, state.dimensions)
      }),
    )
  const perItem = (property: CropProperty) =>
    Object.fromEntries(
      cropItems.map((item) => {
        const state = states.get(item.id)!
        return [item.id, getCropPropertyValue(state.crop, property, state.dimensions)]
      }),
    )
  return {
    videoItemIds: videos.map((item) => item.id),
    cropItemIds: cropItems.map((item) => item.id),
    projectFps: fps,
    speed: shared(videos.map((item) => item.speed ?? 1)),
    frameRate: shared(videos.map((item) => item.frameRate ?? fps)),
    fadeIn: shared(videos.map((item) => item.fadeIn ?? 0)),
    fadeOut: shared(videos.map((item) => item.fadeOut ?? 0)),
    crop: {
      cropLeft: cropValue('cropLeft'),
      cropRight: cropValue('cropRight'),
      cropTop: cropValue('cropTop'),
      cropBottom: cropValue('cropBottom'),
      cropSoftness: cropValue('cropSoftness'),
    },
    cropValues: {
      cropLeft: perItem('cropLeft'),
      cropRight: perItem('cropRight'),
      cropTop: perItem('cropTop'),
      cropBottom: perItem('cropBottom'),
      cropSoftness: perItem('cropSoftness'),
    },
    maxWidth: Math.min(...cropItems.map((item) => cropDimensions(item).width)),
    maxHeight: Math.min(...cropItems.map((item) => cropDimensions(item).height)),
    maxSoftness: Math.max(
      1,
      ...cropItems.map((item) => {
        const { width, height } = cropDimensions(item)
        return Math.max(1, getCropSoftnessReferenceDimension(width, height))
      }),
    ),
  }
}

const EMPTY_PIN = {
  topLeft: [0, 0] as [number, number],
  topRight: [0, 0] as [number, number],
  bottomRight: [0, 0] as [number, number],
  bottomLeft: [0, 0] as [number, number],
}

function cornerPinRect(item: TimelineItem, pin = item.cornerPin) {
  return resolveCornerPinTargetRect(
    item.transform?.width ?? pin?.referenceWidth ?? 0,
    item.transform?.height ?? pin?.referenceHeight ?? 0,
    item.type === 'video' || item.type === 'image'
      ? { sourceWidth: item.sourceWidth, sourceHeight: item.sourceHeight, crop: item.crop }
      : undefined,
  )
}

function cornerPinModel(items: TimelineItem[]): Json | null {
  const paintable = items.filter((item) => isVisualLayout(item) && item.type !== 'controller')
  if (paintable.length !== 1 || items.length > 1) return null
  const item = paintable[0]!
  const rect = cornerPinRect(item)
  const pin = resolveCornerPinForSize(item.cornerPin, rect.width, rect.height) ?? EMPTY_PIN
  const corners = [pin.topLeft, pin.topRight, pin.bottomRight, pin.bottomLeft]
  const { isEditing, editingItemId } = useCornerPinStore.getState()
  return {
    itemId: item.id,
    topLeft: pin.topLeft,
    topRight: pin.topRight,
    bottomRight: pin.bottomRight,
    bottomLeft: pin.bottomLeft,
    hasAnyOffset: corners.some(([x, y]) => x !== 0 || y !== 0),
    editing: isEditing && editingItemId === item.id,
  }
}

function supportedWeights(fontFamily: string | undefined) {
  const font = fontFamily
    ? FONT_CATALOG.find((entry) => entry.family === fontFamily || entry.value === fontFamily)
    : undefined
  const options = font
    ? FONT_WEIGHT_OPTIONS.filter((weight) =>
        font.weights.includes(FONT_WEIGHT_VALUES[weight.value]),
      )
    : FONT_WEIGHT_OPTIONS
  return options.length > 0 ? options : FONT_WEIGHT_OPTIONS
}

/** Everything `useTextSectionSelection` derives, without runes. */
function textSelection(items: TimelineItem[]) {
  const textItems = items.filter((item): item is TextItem => item.type === 'text')
  const first = textItems[0]
  const firstSpans = first ? getTextItemSpans(first) : []
  const sharedSpans =
    first && textItems.every((item) => areTextSpansEqual(getTextItemSpans(item), firstSpans))
      ? firstSpans
      : undefined
  const sharedValues = getSharedTextValues(textItems)
  return {
    textItems,
    itemIds: textItems.map((item) => item.id),
    sharedValues,
    baseShadow: { ...EMPTY_TEXT_SHADOW, ...(first?.textShadow ?? {}) },
    baseStroke: { ...EMPTY_TEXT_STROKE, ...(first?.stroke ?? {}) },
    activeEditorSpans: sharedSpans ?? firstSpans,
    firstTextItem: first,
    supportedFontWeightOptions: supportedWeights(sharedValues?.fontFamily),
  }
}

function textModel(items: TimelineItem[]): Json | null {
  const selection = textSelection(items)
  const { textItems, sharedValues, firstTextItem: first } = selection
  if (!first || !sharedValues) return null
  const spans = first.textSpans?.length ? selection.activeEditorSpans : []
  const configs = getSpanEditorConfigs(spans.length, t)
  return {
    itemIds: selection.itemIds,
    onlyText: items.every((item) => item.type === 'text'),
    shared: demixRecord(sharedValues),
    hasStructuredSpans: spans.length > 0,
    activeSpanCount: selection.activeEditorSpans.length,
    spans: spans.map((span, index) => {
      const config = configs[index] ?? {
        label: t('editor.textSection.span', { count: index + 1 }),
        placeholder: t('editor.textSection.spanText', { count: index + 1 }),
        rows: 2,
        allowItalic: true,
      }
      const typography = getSpanEditorTypography(span, first)
      const emphasis = getSpanEditorEmphasis(span, first)
      return {
        text: span.text,
        label: config.label,
        placeholder: config.placeholder,
        rows: config.rows,
        allowItalic: config.allowItalic,
        fontFamily: typography.fontFamily,
        fontSize: typography.fontSize,
        fontWeight: typography.fontWeight,
        letterSpacing: typography.letterSpacing,
        color: emphasis.color,
        italic: emphasis.isItalic,
        underline: span.underline ?? first.underline ?? false,
      }
    }),
    weights: selection.supportedFontWeightOptions.map((weight) => ({
      value: weight.value,
      label: t(`editor.textSection.fontWeights.${weight.labelKey}`),
    })),
    fontPreviewText: sharedValues.text ?? getTextItemPlainText(first),
    backgroundColor: sharedValues.backgroundColor || textItems[0]?.backgroundColor || '#000000',
    hasAnyBackground: textItems.some((item) => item.backgroundColor !== undefined),
    current: {
      fontSize: first.fontSize ?? 60,
      lineHeight: first.lineHeight ?? 1.2,
      textPadding: first.textPadding ?? 16,
      backgroundRadius: first.backgroundRadius ?? 0,
      textShadowOffsetX: first.textShadow?.offsetX ?? 0,
      textShadowOffsetY: first.textShadow?.offsetY ?? 0,
      textShadowBlur: first.textShadow?.blur ?? 0,
      strokeWidth: first.stroke?.width ?? 0,
      textStyleScale: first.textStyleScale ?? 1,
    },
  }
}

function shapeSelection(items: TimelineItem[]) {
  const shapeItems = items.filter((item): item is ShapeItem => item.type === 'shape')
  const singlePathShape =
    shapeItems.length === 1 && shapeItems[0]?.shapeType === 'path' ? shapeItems[0] : null
  const pathKeyframes = singlePathShape ? keyframesOf(singlePathShape.id) : undefined
  return {
    shapeItems,
    itemIds: shapeItems.map((item) => item.id),
    sharedValues: getSharedShapeValues(shapeItems),
    singlePathShape,
    pathTopologyLocked:
      pathKeyframes?.properties.some(
        (lane) => lane.property.startsWith('pathVertex:') && lane.keyframes.length > 0,
      ) ?? false,
    selectedVertexIndex: useMaskEditorStore.getState().selectedVertexIndex,
  }
}

function shapeModel(items: TimelineItem[]): Json | null {
  const selection = shapeSelection(items)
  if (!selection.sharedValues) return null
  const { isEditing, penMode, editingItemId } = useMaskEditorStore.getState()
  const path = selection.singlePathShape
  return {
    itemIds: selection.itemIds,
    shared: demixRecord(selection.sharedValues),
    visibility: getShapeSectionControlVisibility(selection.shapeItems),
    pathItemId: path?.id ?? null,
    editingPath: !!path && isEditing && !penMode && editingItemId === path.id,
    selectedVertexIndex: selection.selectedVertexIndex,
    shapeTypes: SHAPE_TYPE_OPTIONS.map((option) => ({
      value: option.value,
      label: t(option.labelKey),
    })),
  }
}

function eqModel(audioItems: Array<VideoItem | AudioItem>): Json {
  const resolved = audioItems.map((item) => resolveAudioEqSettings(item))
  const values = resolveEqDisplayValues(null, null, resolved)
  const mixed = hasMixedEqDisplayValues(values)
  const settings = resolved[0] ?? resolveAudioEqSettings({})
  const presetId = mixed ? null : findAudioEqPresetId(settings)
  const enabled = audioItems.every((item) => item.audioEqEnabled === true)
  return {
    enabled,
    mixed,
    presetId,
    presetPlaceholder: getEqPresetPlaceholder(mixed, presetId),
    disabled: mixed || !enabled,
    outputGainDb: demixed(values.outputGainDb),
    curve: mixed
      ? []
      : sampleAudioEqResponseCurve(settings, { sampleCount: 96, maxFrequencyHz: 19000 }).map(
          (point) => [point.frequencyHz, point.gainDb],
        ),
    bands: getAudioEqPanelBandViews(values, DEFAULT_GAIN_BAND_CONTROL_RANGES).map((view) => ({
      key: view.key,
      label: view.label,
      title: view.title,
      type: view.type,
      enabled: view.enabled,
      frequencyHz: demixed(view.frequencyHz),
      gainDb: demixed(view.gainDb),
      q: demixed(view.q),
      minFrequencyHz: view.minFrequencyHz,
      maxFrequencyHz: view.maxFrequencyHz,
      showsGain: bandShowsGain(view.type),
      showsQ: bandShowsQ(view.type),
      hidden: view.hidden,
      filterOptions: view.filterOptions.map((type) => ({
        value: type,
        coerced: view.coerceFilterType(type),
        label: AUDIO_EQ_FILTER_TYPE_LABELS[type],
        glyph: AUDIO_EQ_FILTER_TYPE_PATHS[type],
      })),
      glyph: AUDIO_EQ_FILTER_TYPE_PATHS[view.type],
      typeField: view.typeField,
      enabledField: view.enabledField,
      frequencyField: view.frequencyField,
      gainField: view.gainField,
      qField: view.qField,
      resetPatch: view.resetPatch,
    })),
  }
}

function audioModel(items: TimelineItem[], frame: number): Json | null {
  // A video's sound may live on its linked audio clip, as the web's panel reads it.
  const { items: all } = useItemsStore.getState()
  const panelItems = items.flatMap((item) => {
    if (item.type === 'audio') return [item]
    if (item.type !== 'video') return []
    return [getLinkedAudioCompanion(all, item) ?? item]
  })
  const audioItems = getAudioSectionItems(panelItems)
  if (audioItems.length === 0) return null
  const volumes = audioItems.map((item) => {
    const base = item.volume ?? 0
    const lanes = getPropertyKeyframes(keyframesOf(item.id), 'volume')
    return lanes.length > 0 ? interpolatePropertyValue(lanes, frame - item.from, base) : base
  })
  const volume = shared(volumes)
  return {
    itemIds: audioItems.map((item) => item.id),
    volume: volume === null ? null : Math.round(volume * 10) / 10,
    fadeIn: shared(audioItems.map((item) => item.audioFadeIn ?? 0)),
    fadeOut: shared(audioItems.map((item) => item.audioFadeOut ?? 0)),
    pitchSemitones: shared(audioItems.map((item) => item.audioPitchSemitones ?? 0)),
    pitchCents: shared(audioItems.map((item) => item.audioPitchCents ?? 0)),
    eq: eqModel(audioItems),
  }
}

const isEffectVisual = (item: TimelineItem) => item.type !== 'audio' && item.type !== 'controller'

function effectsModel(items: TimelineItem[], frame: number): Json | null {
  const visual = items.filter(isEffectVisual)
  if (visual.length === 0) return null
  const display = visual[0]!
  const effects = display.effects ?? []
  const keyframes = keyframesOf(display.id)
  const spatial = useSpatialEffectEditorStore.getState()
  const powerWindow = usePowerWindowEditorStore.getState()
  return {
    itemIds: visual.map((item) => item.id),
    hasAdjustment: items.some((item) => item.type === 'adjustment'),
    allEnabled: effects.length > 0 && effects.every((entry) => entry.enabled),
    effects: effects.flatMap((entry) => {
      if (entry.effect.type !== 'gpu-effect') return []
      const definition = getGpuEffect(entry.effect.gpuEffectType)
      if (!definition) return []
      const resolved = getResolvedGpuEffectForFrame(entry, display, keyframes, frame)
      const params = Object.fromEntries(
        Object.entries(definition.params).map(([key, param]) => [
          key,
          resolved.params[key] ?? param.default,
        ]),
      )
      const keyframeProperties: Record<string, string> = {}
      const keyframeValues: Record<string, number> = {}
      const visible: string[] = []
      for (const [key, param] of Object.entries(definition.params)) {
        if (param.visibleWhen?.(params) ?? true) visible.push(key)
        const property = getGpuEffectKeyframeProperty(entry, key)
        const value = getGpuEffectKeyframeValue(entry, key, params[key]!)
        if (property && value !== null) {
          keyframeProperties[key] = property
          keyframeValues[key] = value
        }
      }
      const editableItemId = visual.length === 1 ? display.id : null
      return [
        {
          id: entry.id,
          type: entry.effect.gpuEffectType,
          enabled: entry.enabled,
          params,
          visible,
          keyframeProperties,
          keyframeValues,
          isDefault: Object.entries(definition.params).every(
            ([key, param]) => params[key] === param.default,
          ),
          spatial: getSpatialPointEffectConfig(definition.id) !== null,
          editingOnCanvas:
            editableItemId !== null &&
            ((spatial.editingItemId === editableItemId && spatial.editingEffectId === entry.id) ||
              (powerWindow.editingItemId === editableItemId &&
                powerWindow.editingEffectId === entry.id)),
        },
      ]
    }),
  }
}

const isAnimatedImage = (item: TimelineItem) => {
  if (item.type !== 'image') return false
  const label = item.label?.toLowerCase() ?? ''
  return label.endsWith('.gif') || label.endsWith('.webp')
}

function gifModel(items: TimelineItem[]): Json | null {
  const gifs = items.filter(isAnimatedImage)
  if (gifs.length === 0) return null
  return {
    itemIds: gifs.map((item) => item.id),
    speed: shared(gifs.map((item) => (item.type === 'image' ? (item.speed ?? 1) : 1))),
  }
}

function keyframeModel(items: TimelineItem[]): Json {
  const transitions = useTransitionsStore.getState().transitions
  return Object.fromEntries(
    items.map((item) => [
      item.id,
      getTransitionBlockedRanges(item.id, item, transitions).map((range) => ({
        start: range.start,
        end: range.end,
        message: getTransitionBlockedMessage(range),
      })),
    ]),
  )
}

function markersModel(): Json {
  const markers = useMarkersStore.getState().markers
  const names = resolveMarkerNames(markers, (index) => t('timeline.markerName', { index }))
  const ordinals = getMarkerOrdinals(markers)
  return {
    markers: [...markers]
      .sort((a, b) => a.frame - b.frame)
      .map((marker) => ({
        id: marker.id,
        frame: marker.frame,
        label: marker.label ?? null,
        color: marker.color,
        name: names.get(marker.id) ?? '',
        defaultName:
          ordinals.get(marker.id) === undefined
            ? ''
            : t('timeline.markerName', { index: ordinals.get(marker.id) }),
      })),
  }
}

function canvasModel(): Json | null {
  const project = useProjectStore.getState().currentProject
  if (!project) return null
  const compositionId = useCompositionNavigationStore.getState().activeCompositionId
  const composition = compositionId
    ? useCompositionsStore.getState().compositionById[compositionId]
    : undefined
  const layer = composition?.editorKind === 'composite-2d'
  const { width, height, fps, backgroundColor } = project.metadata
  const items = useItemsStore.getState().items
  const timelineDuration =
    items.length === 0 ? 0 : Math.max(...items.map((item) => item.from + item.durationInFrames))
  const offered = getProjectFpsOptions(fps)
  const fpsOptions = offered.some((option) => option.value === fps)
    ? offered
    : [...offered, { label: `${formatFpsValue(fps)} fps`, value: fps }]
  return {
    isLayerComposition: layer,
    width: layer && composition ? composition.width : width,
    height: layer && composition ? composition.height : height,
    projectWidth: width,
    projectHeight: height,
    backgroundColor:
      layer && composition
        ? (composition.backgroundColor ?? '#000000')
        : (backgroundColor ?? '#000000'),
    projectBackgroundColor: backgroundColor ?? '#000000',
    framing: compositionId === null ? getCanvasFraming() : null,
    fps,
    fpsLabel: `${formatFpsValue(fps)} fps`,
    fpsOptions: fpsOptions.map((option) => ({ value: option.value, label: option.label })),
    timelineDuration,
    composition: composition
      ? {
          id: composition.id,
          name: composition.name,
          editorKind: composition.editorKind ?? null,
          durationInFrames: composition.durationInFrames,
          fps: composition.fps,
        }
      : null,
  }
}

function rgbArrayToHex(value: unknown): string {
  if (!Array.isArray(value)) return '#000000'
  const [r = 0, g = 0, b = 0] = value as number[]
  const hex = (channel: number) =>
    Math.round(Math.max(0, Math.min(1, Number.isFinite(channel) ? channel : 0)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

function hexToRgbArray(hex: string): [number, number, number] {
  const normalized = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : '000000'
  return [0, 2, 4].map((at) => parseInt(normalized.slice(at, at + 2), 16) / 255) as [
    number,
    number,
    number,
  ]
}

function transitionParameterValue(
  properties: Record<string, unknown> | undefined,
  parameter: TransitionParameterDefinition,
): number | string {
  if (parameter.type === 'number') {
    const value = properties?.[parameter.key]
    return typeof value === 'number' && Number.isFinite(value)
      ? value
      : Number(parameter.defaultValue)
  }
  return rgbArrayToHex(properties?.[parameter.key] ?? parameter.defaultValue)
}

const presentationValue = (config: { id: string; direction?: string }) =>
  config.direction ? `${config.id}:${config.direction}` : config.id

function transitionModel(): Json | null {
  const id = useSelectionStore.getState().selectedTransitionId
  if (!id) return null
  const transition = useTransitionsStore.getState().transitions.find((entry) => entry.id === id)
  if (!transition || !(transition.type in TRANSITION_CONFIGS)) return { missing: true }
  const fps = useTimelineSettingsStore.getState().fps
  const { itemById } = useItemsStore.getState()
  const left = itemById[transition.leftClipId]
  const right = itemById[transition.rightClipId]
  const definition = transitionRegistry.getDefinition(transition.presentation)
  const minDuration = Math.max(1, definition?.minDuration ?? 1)
  const definitionMax = definition?.maxDuration ?? Number.POSITIVE_INFINITY
  let maxDuration: number
  if (!left || !right) {
    maxDuration = Math.max(minDuration, Math.min(transition.durationInFrames, definitionMax))
  } else {
    const adjacent = Math.abs(left.from + left.durationInFrames - right.from) <= 1
    const handleLimit = adjacent
      ? getMaxTransitionDurationForHandles(left, right, transition.alignment, fps)
      : Math.floor(Math.min(left.durationInFrames, right.durationInFrames) - 1)
    maxDuration = Math.max(
      minDuration,
      Math.max(transition.durationInFrames, Math.min(handleLimit, definitionMax)),
    )
  }
  const groups = Object.entries(getTransitionConfigsByCategory()).filter(
    ([, configs]) => configs.length > 0,
  )
  const current = groups
    .flatMap(([, configs]) => configs)
    .find((config) => config.id === transition.presentation)
  const timings = definition?.supportedTimings ?? []
  return {
    id: transition.id,
    fps,
    durationInFrames: transition.durationInFrames,
    minDuration,
    maxDuration,
    defaultDuration: Math.max(
      minDuration,
      Math.min(maxDuration, definition?.defaultDuration ?? fps),
    ),
    alignment: transition.alignment ?? 0.5,
    placements: [1, 0.5, 0].map((value) => ({
      value,
      enabled:
        !!left &&
        !!right &&
        getMaxTransitionDurationForHandles(left, right, value, fps) >= transition.durationInFrames,
    })),
    timing: transition.timing ?? null,
    timings: ['linear', 'ease-in', 'ease-out', 'ease-in-out'].filter((timing) =>
      timings.includes(timing as never),
    ),
    hasDirection: definition?.hasDirection ?? false,
    directions: definition?.directions ?? [],
    direction: transition.direction ?? definition?.directions?.[0] ?? null,
    presentation: current ? presentationValue(current) : null,
    presentationLabel: current
      ? current.direction
        ? current.description
        : current.label
      : t('editor.transitionPanel.selectPreset'),
    groups: groups.map(([category, configs]) => ({
      title: TRANSITION_CATEGORY_INFO[category]
        ? t(TRANSITION_CATEGORY_INFO[category].titleKey)
        : category,
      options: configs.map((config) => ({
        value: presentationValue(config),
        label: config.direction ? config.description : config.label,
        search: [config.id, config.label, config.description, config.direction, category]
          .filter(Boolean)
          .join(' ')
          .toLowerCase(),
      })),
    })),
    parameters: (definition?.parameters ?? []).map((parameter) => ({
      key: parameter.key,
      label: parameter.label,
      description: parameter.description ?? null,
      type: parameter.type,
      min: parameter.min ?? 0,
      max: parameter.max ?? 1,
      step: parameter.step ?? 1,
      unit: parameter.unit ?? null,
      value: transitionParameterValue(transition.properties, parameter),
      isDefault:
        transitionParameterValue(transition.properties, parameter) ===
        transitionParameterValue(undefined, parameter),
    })),
  }
}

function selectedMarkerModel(): Json | null {
  const id = useSelectionStore.getState().selectedMarkerId
  if (!id) return null
  const marker = useMarkersStore.getState().markers.find((entry) => entry.id === id)
  return marker ? { id: marker.id } : { missing: true }
}

const quickPresets = () => MOTION_PRESETS.filter((preset) => EDIT_QUICK_PRESET_IDS.has(preset.id))

/** Why a motion preset can't apply to the selection (the web's `motionReason`), or null. */
function motionReason(items: TimelineItem[], preset: MotionPreset): string | null {
  if (items.length === 0) return t('editor.animatePresets.selectClipFirst')
  for (const item of items) {
    if (item.type === 'text' && motionPresetScalesBox(preset)) {
      return t('editor.motionPresets.textIncompatible')
    }
    const properties = new Set<AnimatableProperty>(getAnimatablePropertiesForItem(item))
    if (!preset.properties.every((property) => properties.has(property))) {
      return t('editor.animatePresets.incompatibleProperty')
    }
  }
  return null
}

/** The Animation tab's Edit surface: quick presets and what's applied to the first clip. */
function animationModel(items: TimelineItem[]): Json | null {
  const visual = items.filter((item) => item.type !== 'audio')
  if (visual.length === 0) return null
  const first = visual[0]!
  const keyframes = keyframesOf(first.id) ?? null
  const manual = summarizeManualKeyframes(keyframes, t)
  const applications = collectKeyframeApplications(keyframes, t)
  const trimmed = countTrimmedKeyframes(keyframes ?? undefined, first.durationInFrames)
  return {
    itemIds: visual.map((item) => item.id),
    firstItemId: first.id,
    firstItemFrom: first.from,
    firstItemDuration: first.durationInFrames,
    presets: quickPresets().map((preset) => ({
      id: preset.id,
      label: t(`editor.motionPresets.items.${preset.labelKey}`),
      reason: motionReason(visual, preset),
    })),
    manual: {
      count: manual.keyframeCount,
      properties: manual.properties,
      firstFrame: manual.firstFrame,
    },
    trimmed,
    applications: applications.map((application) => ({
      id: application.source.applicationId,
      name: application.source.presetName,
      count: application.keyframeCount,
      firstFrame: application.firstFrame,
    })),
  }
}

/** The web's `handleApplyMotion` in its Edit-tab form: Replace mode, default settings. */
function applyQuickPreset(ids: readonly string[], presetId: string) {
  const preset = MOTION_PRESETS.find((entry) => entry.id === presetId)
  const items = itemsById(ids).filter((item) => item.type !== 'audio')
  if (!preset || items.length === 0 || motionReason(items, preset) !== null) return
  const canvas = canvasSettings()
  const clearSet = new Set<AnimatableProperty>(MOTION_PRESET_PROPERTIES)
  const payloads: Parameters<typeof applyMotionPresetKeyframes>[0] = []
  const clears: MotionPresetClear[] = []
  const vectorApplies: MotionPresetVectorApply[] = []
  const name = t(`editor.motionPresets.items.${preset.labelKey}`)
  items.forEach((item, index) => {
    const itemKeyframes = keyframesOf(item.id)
    // Replace mode: the preset anchors on the clip's pose without the
    // properties it is about to own.
    const anchorKeyframes = itemKeyframes
      ? {
          ...itemKeyframes,
          properties: itemKeyframes.properties.filter((entry) => !clearSet.has(entry.property)),
          vectorProperties: itemKeyframes.vectorProperties?.filter(
            (entry) => entry.property !== 'position' && entry.property !== 'scale',
          ),
        }
      : itemKeyframes
    const base = resolveTransform(item, canvas, getSourceDimensions(item))
    const anchorFrame = getMotionPresetAnchorFrame(
      preset.category,
      item.durationInFrames,
      canvas.fps,
    )
    const anchor = resolveAnimatedTransform(base, anchorKeyframes, anchorFrame)
    const ctx = {
      anchor,
      durationInFrames: item.durationInFrames,
      fps: canvas.fps,
      frameWidth: canvas.width,
      frameHeight: canvas.height,
    }
    const built = applyMotionGeneratorSettings(
      preset,
      preset.build(ctx),
      ctx,
      DEFAULT_MOTION_GENERATOR_SETTINGS,
      index,
    )
    if (built.length === 0) return
    const source: AnimationKeyframeSource = {
      applicationId: crypto.randomUUID(),
      kind: 'built-in-preset',
      presetId: preset.id,
      presetName: name,
    }
    const vectors = new Set(
      itemKeyframes?.vectorProperties
        ?.filter((property) => property.keyframes.length > 0)
        .map((property) => property.property) ?? [],
    )
    const controlled = new Set<AnimatableProperty>()
    const vector = (
      property: 'position' | 'scale',
      [a, b]: [AnimatableProperty, AnimatableProperty],
    ) => {
      const own = built.filter((keyframe) => keyframe.property === a || keyframe.property === b)
      if (own.length === 0) return
      const frames = [...new Set(own.map((keyframe) => keyframe.frame))]
      vectorApplies.push({
        itemId: item.id,
        property,
        keyframes: frames.map((frame) => {
          const pose = resolveAnimatedTransform(base, anchorKeyframes, frame)
          const first = own.find((k) => k.frame === frame && k.property === a)
          const second = own.find((k) => k.frame === frame && k.property === b)
          const style = first ?? second!
          const value =
            property === 'position'
              ? { x: first?.value ?? pose.x, y: second?.value ?? pose.y }
              : {
                  x: base.width === 0 ? 100 : ((first?.value ?? pose.width) / base.width) * 100,
                  y: base.height === 0 ? 100 : ((second?.value ?? pose.height) / base.height) * 100,
                }
          return { frame, value, easing: style.easing, easingConfig: style.easingConfig, source }
        }),
        replaceRange: { fromFrame: Math.min(...frames), toFrame: Math.max(...frames) },
      })
      controlled.add(a)
      controlled.add(b)
    }
    if (vectors.has('position')) vector('position', ['x', 'y'])
    if (vectors.has('scale')) vector('scale', ['width', 'height'])
    for (const keyframe of built) {
      if (!controlled.has(keyframe.property))
        payloads.push({ itemId: item.id, ...keyframe, source })
    }
    const frames = built.map((keyframe) => keyframe.frame)
    for (const property of MOTION_PRESET_PROPERTIES) {
      clears.push({
        itemId: item.id,
        property,
        fromFrame: Math.min(...frames),
        toFrame: Math.max(...frames),
      })
    }
  })
  if (payloads.length === 0 && vectorApplies.length === 0) return
  applyMotionPresetKeyframes(payloads, clears, vectorApplies)
}

function buildModels(): Record<string, Json | null> {
  const ids = useSelectionStore.getState().selectedItemIds
  const items = itemsById(ids)
  const frame = inspectorFrame()
  return {
    transform: transformModel(items, frame),
    video: videoModel(items, frame),
    cornerPin: cornerPinModel(items),
    text: textModel(items),
    shape: shapeModel(items),
    audio: audioModel(items, frame),
    effects: effectsModel(items, frame),
    gif: gifModel(items),
    keyframes: keyframeModel(items),
    canvas: canvasModel(),
    markers: markersModel(),
    transition: transitionModel(),
    marker: selectedMarkerModel(),
    animation: animationModel(items),
  }
}

interface Subscribable {
  subscribe(listener: () => void): () => void
}

/** Sends the sections that changed, coalescing a burst of store writes into one look. */
function watchInspector(send: (sections: Record<string, Json | null>) => void): () => void {
  const sent = new Map<string, string>()
  let queued = false
  const flush = () => {
    queued = false
    const changed: Record<string, Json | null> = {}
    for (const [name, model] of Object.entries(buildModels())) {
      const json = JSON.stringify(model)
      if (sent.get(name) === json) continue
      sent.set(name, json)
      changed[name] = model
    }
    if (Object.keys(changed).length > 0) send(changed)
  }
  const mark = () => {
    if (queued) return
    queued = true
    queueMicrotask(flush)
  }
  const stores: Subscribable[] = [
    useItemsStore,
    useKeyframesStore,
    useTransitionsStore,
    useMarkersStore,
    useSelectionStore,
    useProjectStore,
    useCompositionsStore,
    useCompositionNavigationStore,
    useTimelineSettingsStore,
    useMediaLibraryStore,
    useGizmoStore,
    useCornerPinStore,
    useMaskEditorStore,
    useSpatialEffectEditorStore,
    usePowerWindowEditorStore,
  ]
  const stops = stores.map((store) => store.subscribe(mark))
  let lastFrame = inspectorFrame()
  stops.push(
    usePlaybackStore.subscribe(() => {
      const frame = inspectorFrame()
      if (frame === lastFrame) return
      lastFrame = frame
      mark()
    }),
  )
  flush()
  return () => stops.forEach((stop) => stop())
}

// --- edits ----------------------------------------------------------------------

/**
 * A drag that edits the timeline itself (speed), rather than a preview:
 * the undo steps it records fold into one when it ends, as `asOneUndoStep`
 * folds a synchronous run.
 */
let liveSession: {
  before: ReturnType<typeof captureSnapshot>
  lastBefore: unknown
} | null = null

function beginSession() {
  liveSession ??= {
    before: captureSnapshot(),
    lastBefore: useTimelineCommandStore.getState().undoStack.at(-1),
  }
}

function endSession(type: string, payload?: Json) {
  const session = liveSession
  liveSession = null
  if (!session) return
  const { undoStack } = useTimelineCommandStore.getState()
  const keep = session.lastBefore
    ? undoStack.lastIndexOf(session.lastBefore as (typeof undoStack)[number]) + 1
    : 0
  useTimelineCommandStore.setState({ undoStack: undoStack.slice(0, keep) })
  useTimelineCommandStore.getState().addUndoEntry({ type, payload }, session.before)
}

const clearPreview = () => queueMicrotask(() => useGizmoStore.getState().clearPreview())

function previewProperties(ids: readonly string[], properties: ItemPropertiesPreview) {
  useGizmoStore
    .getState()
    .setPropertiesPreviewNew(Object.fromEntries(ids.map((id) => [id, properties])))
}

function previewTransforms(previews: Record<string, Partial<TransformProperties>>) {
  useGizmoStore.getState().setTransformPreview(previews)
}

/** Edits several items as one undo step, where the web would record one per item. */
function eachItem(type: string, ids: readonly string[], edit: (id: string) => void) {
  if (ids.length <= 1) {
    ids.forEach(edit)
    return
  }
  asOneUndoStep(type, () => ids.forEach(edit))
}

function autoKeyframe(
  ids: readonly string[],
  property: AnimatableProperty,
  value: (id: string) => number,
): { operations: AutoKeyframeOperation[]; fallback: string[] } {
  const frame = inspectorFrame()
  const operations: AutoKeyframeOperation[] = []
  const fallback: string[] = []
  for (const item of itemsById(ids)) {
    const operation = getAutoKeyframeOperation(
      item,
      keyframesOf(item.id),
      property,
      value(item.id),
      frame,
    )
    if (operation) operations.push(operation)
    else fallback.push(item.id)
  }
  return { operations, fallback }
}

type TransformKey = 'x' | 'y' | 'rotation' | 'anchorX' | 'anchorY' | 'opacity' | 'cornerRadius'

function setTransform(ids: string[], key: TransformKey, value: number, live: boolean) {
  if (live) {
    previewTransforms(Object.fromEntries(ids.map((id) => [id, { [key]: value }])))
    return
  }
  const { operations, fallback } = autoKeyframe(ids, key, () => value)
  asOneUndoStep('UPDATE_TRANSFORMS', () => {
    if (operations.length > 0) applyAutoKeyframeOperations(operations)
    if (fallback.length > 0) updateItemsTransform(fallback, { [key]: value })
  })
  clearPreview()
}

function setSize(
  ids: string[],
  axis: 'width' | 'height',
  value: number,
  locked: boolean,
  ratio: number | null,
  live: boolean,
) {
  const other = axis === 'width' ? 'height' : 'width'
  const linked =
    locked && ratio !== null ? Math.round(axis === 'width' ? value / ratio : value * ratio) : null
  if (live) {
    previewTransforms(
      Object.fromEntries(
        ids.map((id) => [
          id,
          linked === null ? { [axis]: value } : { [axis]: value, [other]: linked },
        ]),
      ),
    )
    return
  }
  const frame = inspectorFrame()
  const operations: AutoKeyframeOperation[] = []
  const fallback = new Map<string, Partial<TransformProperties>>()
  for (const item of itemsById(ids)) {
    const keyframes = keyframesOf(item.id)
    const own = getAutoKeyframeOperation(item, keyframes, axis, value, frame)
    const pair =
      linked === null ? null : getAutoKeyframeOperation(item, keyframes, other, linked, frame)
    if (own) operations.push(own)
    if (pair) operations.push(pair)
    const updates: Partial<TransformProperties> = {}
    if (!own) updates[axis] = value
    if (linked !== null && !pair) updates[other] = linked
    if (Object.keys(updates).length > 0) fallback.set(item.id, updates)
  }
  asOneUndoStep('UPDATE_TRANSFORMS', () => {
    if (operations.length > 0) applyAutoKeyframeOperations(operations)
    if (fallback.size > 0) updateItemsTransformMap(fallback, { operation: 'resize' })
  })
  clearPreview()
}

function resetTransform(ids: string[], what: string) {
  const canvas = canvasSettings()
  const items = itemsById(ids)
  const tolerance = 0.5
  asOneUndoStep('UPDATE_TRANSFORMS', () => {
    for (const item of items) {
      const resolved = resolveTransform(item, canvas, getSourceDimensions(item))
      const updates: Partial<TransformProperties> = {}
      if (what === 'position') {
        if (Math.abs(resolved.x) > tolerance) updates.x = 0
        if (Math.abs(resolved.y) > tolerance) updates.y = 0
      } else if (what === 'rotation') {
        if (Math.abs(resolved.rotation) > tolerance) updates.rotation = 0
      } else if (what === 'opacity') {
        if (Math.abs(resolved.opacity - 1) > 0.01) updates.opacity = 1
      } else if (what === 'cornerRadius') {
        if (resolved.cornerRadius > tolerance) updates.cornerRadius = 0
      } else if (what === 'size') {
        if (item.type === 'shape' || item.type === 'text') {
          const size = Math.min(resolved.width, resolved.height)
          if (Math.abs(resolved.width - size) > tolerance) updates.width = size
          if (Math.abs(resolved.height - size) > tolerance) updates.height = size
        } else {
          let source = getSourceDimensions(item)
          if (!source && item.mediaId) {
            const media = useMediaLibraryStore.getState().mediaById[item.mediaId]
            if (media?.width && media.height) source = { width: media.width, height: media.height }
          }
          if (source) {
            if (Math.abs(resolved.width - source.width) > tolerance) updates.width = source.width
            if (Math.abs(resolved.height - source.height) > tolerance)
              updates.height = source.height
          }
        }
      } else if (what === 'anchor') {
        if (
          isMediaTransform(item) &&
          (item.transform?.anchorX !== undefined || item.transform?.anchorY !== undefined)
        ) {
          updates.anchorX = undefined
          updates.anchorY = undefined
        }
      }
      if (Object.keys(updates).length > 0) updateItemsTransform([item.id], updates)
    }
  })
  queueMicrotask(() => {
    useGizmoStore.getState().clearPreview()
    useGizmoStore.getState().clearInteraction()
  })
}

const MIN_SPEED = 0.1
const MAX_SPEED = 10

/** The web's rate stretch: each clip's duration follows its new speed, without history. */
function stretchToSpeed(ids: readonly string[], speed: number): number {
  const clamped = Math.max(MIN_SPEED, Math.min(MAX_SPEED, Math.round(speed * 100) / 100))
  const fps = useTimelineSettingsStore.getState().fps
  for (const item of itemsById(ids)) {
    if (item.type !== 'video' && item.type !== 'audio') continue
    const current = item.speed || 1
    const sourceFps = item.sourceFps ?? fps
    const sourceFrames =
      item.sourceEnd !== undefined && item.sourceStart !== undefined
        ? item.sourceEnd - item.sourceStart
        : timelineToSourceFrames(item.durationInFrames, current, fps, sourceFps)
    const duration = Math.max(1, sourceToTimelineFrames(sourceFrames, clamped, sourceFps, fps))
    rateStretchItemWithoutHistory(item.id, item.from, duration, clamped)
  }
  return clamped
}

function setCrop(ids: string[], edge: CropEdge | 'softness', pixels: number, live: boolean) {
  const snapped = Number.isFinite(pixels) ? Math.round(pixels) : 0
  const frame = inspectorFrame()
  const crops = itemsById(ids).filter((item): item is CropItem => isMediaTransform(item))
  const build = (crop: CropSettings | undefined, dimensions: { width: number; height: number }) =>
    edge === 'softness'
      ? normalizeCropSettings({
          ...crop,
          softness: cropSignedPixelsToRatio(
            snapped,
            Math.max(1, getCropSoftnessReferenceDimension(dimensions.width, dimensions.height)),
          ),
        })
      : normalizeCropSettings({
          ...crop,
          [edge]: cropPixelsToRatio(
            snapped,
            edge === 'left' || edge === 'right' ? dimensions.width : dimensions.height,
          ),
        })
  if (live) {
    useGizmoStore.getState().setPropertiesPreviewNew(
      Object.fromEntries(
        crops.map((item) => {
          const state = resolvedCrop(item, frame)
          return [item.id, { crop: build(state.crop, state.dimensions) }]
        }),
      ),
    )
    return
  }
  const property = edge === 'softness' ? 'cropSoftness' : CROP_EDGE_PROPERTY[edge]
  const { operations, fallback } = autoKeyframe(
    crops.map((item) => item.id),
    property,
    () => snapped,
  )
  asOneUndoStep('UPDATE_ITEMS', () => {
    for (const item of crops) {
      if (fallback.includes(item.id)) {
        updateItem(item.id, { crop: build(item.crop, cropDimensions(item)) })
      }
    }
    if (operations.length > 0) applyAutoKeyframeOperations(operations)
  })
  clearPreview()
}

function eachEffect(
  ids: readonly string[],
  effectId: string,
  run: (item: TimelineItem, target: ItemEffect) => void,
) {
  const items = itemsById(ids).filter(isEffectVisual)
  const display = items[0]?.effects ?? []
  for (const item of items) {
    const target = getMappedSelectionEffectEntry(display, item.effects, effectId)
    if (target) run(item, target)
  }
}

function setEffectParams(
  ids: string[],
  effectId: string,
  updates: Record<string, number | boolean | string>,
  live: boolean,
) {
  if (live) {
    const previews: Record<string, ItemEffect[]> = {}
    eachEffect(ids, effectId, (item, target) => {
      previews[item.id] = (item.effects ?? []).map((entry) =>
        entry.id === target.id && entry.effect.type === 'gpu-effect'
          ? {
              ...entry,
              effect: { ...entry.effect, params: { ...entry.effect.params, ...updates } },
            }
          : entry,
      )
    })
    useGizmoStore.getState().setEffectsPreviewNew(previews)
    return
  }
  const frame = inspectorFrame()
  const operations: AutoKeyframeOperation[] = []
  const fallbacks: Array<[string, ItemEffect, Record<string, number | boolean | string>]> = []
  eachEffect(ids, effectId, (item, target) => {
    if (target.effect.type !== 'gpu-effect') return
    const rest = { ...updates }
    for (const [key, value] of Object.entries(updates)) {
      const keyframeValue = getGpuEffectKeyframeValue(target, key, value)
      const property = getGpuEffectKeyframeProperty(target, key)
      if (keyframeValue === null || !property) continue
      const operation = getAutoKeyframeOperation(
        item,
        keyframesOf(item.id),
        property,
        keyframeValue,
        frame,
      )
      if (operation) {
        operations.push(operation)
        delete rest[key]
      }
    }
    if (Object.keys(rest).length > 0) fallbacks.push([item.id, target, rest])
  })
  asOneUndoStep('UPDATE_EFFECT', () => {
    if (operations.length > 0) applyAutoKeyframeOperations(operations)
    for (const [itemId, target, rest] of fallbacks) {
      const effect = target.effect as GpuEffect
      updateEffect(itemId, target.id, {
        effect: { ...effect, params: { ...effect.params, ...rest } },
      })
    }
  })
  clearPreview()
}

function moveEffect(ids: string[], effectId: string, direction: number) {
  const updates: Array<{ itemId: string; effects: ItemEffect[] }> = []
  eachEffect(ids, effectId, (item, target) => {
    const effects = item.effects ?? []
    const index = effects.findIndex((entry) => entry.id === target.id)
    const swap = index + direction
    if (index < 0 || swap < 0 || swap >= effects.length) return
    const reordered = [...effects]
    ;[reordered[index], reordered[swap]] = [reordered[swap]!, reordered[index]!]
    updates.push({ itemId: item.id, effects: reordered })
  })
  if (updates.length > 0) setItemEffects(updates)
}

/** The web's keyframe toggle: removes the playhead's keyframes if every item has one, else adds. */
function toggleKeyframe(ids: string[], property: AnimatableProperty, values: Json, value: number) {
  const frame = inspectorFrame()
  const states = itemsById(ids).map((item) => {
    const lane = keyframesOf(item.id)?.properties.find((entry) => entry.property === property)
    const relative = frame - item.from
    return { item, relative, at: lane?.keyframes.find((keyframe) => keyframe.frame === relative) }
  })
  if (states.length > 0 && states.every((state) => state.at)) {
    removeKeyframes(
      states.map((state) => ({ itemId: state.item.id, property, keyframeId: state.at!.id })),
    )
    return
  }
  addKeyframes(
    states
      .filter((state) => !state.at)
      .map((state) => ({
        itemId: state.item.id,
        property,
        frame: state.relative,
        value:
          typeof values[state.item.id] === 'number' ? (values[state.item.id] as number) : value,
      })),
  )
}

function textHandlers(ids: string[]) {
  const params = {
    ...textSelection(itemsById(ids)),
    canvas: canvasSettings(),
    setPropertiesPreviewNew: useGizmoStore.getState().setPropertiesPreviewNew,
    clearPreview: useGizmoStore.getState().clearPreview,
  }
  return useTextSectionHandlers(() => params) as unknown as Record<
    string,
    (...args: unknown[]) => void
  >
}

function shapeHandlers(ids: string[]) {
  const params = {
    ...shapeSelection(itemsById(ids)),
    setPropertiesPreviewNew: useGizmoStore.getState().setPropertiesPreviewNew,
    clearPreview: useGizmoStore.getState().clearPreview,
  }
  return useShapeSectionHandlers(() => params) as unknown as Record<
    string,
    (...args: unknown[]) => void
  >
}

function applyCanvasBackground(color: string) {
  const compositionId = useCompositionNavigationStore.getState().activeCompositionId
  const composition = compositionId
    ? useCompositionsStore.getState().compositionById[compositionId]
    : undefined
  if (compositionId && composition?.editorKind === 'composite-2d') {
    setCompositionCanvasSettings(compositionId, { backgroundColor: color })
    return
  }
  const project = useProjectStore.getState().currentProject
  if (!project) return
  void commitProjectMetadataChange({
    project,
    updates: { backgroundColor: color },
    command: { type: 'UPDATE_PROJECT_METADATA', payload: { fields: ['backgroundColor'] } },
    updateProject: useProjectStore.getState().updateProject,
    markDirty,
  })
}

function applyCanvasSize(size: { width: number; height: number }) {
  const compositionId = useCompositionNavigationStore.getState().activeCompositionId
  const composition = compositionId
    ? useCompositionsStore.getState().compositionById[compositionId]
    : undefined
  if (compositionId && composition?.editorKind === 'composite-2d') {
    setCompositionCanvasSettings(compositionId, size)
    return
  }
  changeProjectSettings(size)
}

function updateSelectedTransition(updates: Partial<Transition>) {
  const id = useSelectionStore.getState().selectedTransitionId
  if (id) updateTransition(id, updates)
}

type Op = (args: Json, live: boolean) => void
const ids = (args: Json) => (args.itemIds as string[] | undefined) ?? []
const num = (args: Json, key = 'value') => Number(args[key])
/** JSON has no `undefined`: a null from the shell clears a field, as `undefined` does on the web. */
const cleared = (updates: unknown): Json =>
  Object.fromEntries(
    Object.entries((updates ?? {}) as Json).map(([key, value]) => [key, value ?? undefined]),
  )

/** Every edit the native inspector makes, by name: `inspector.live` and `inspector.commit` run them. */
const OPS: Record<string, Op> = {
  'transform.set': (args, live) =>
    setTransform(ids(args), args.key as TransformKey, num(args), live),
  'transform.size': (args, live) =>
    setSize(
      ids(args),
      args.axis as 'width' | 'height',
      num(args),
      args.locked === true,
      typeof args.ratio === 'number' ? args.ratio : null,
      live,
    ),
  'transform.reset': (args) => resetTransform(ids(args), String(args.what)),
  'transform.flip': (args) =>
    updateItemsTransform(ids(args), { [String(args.axis)]: args.value === true }),
  'transform.aspectLock': (args) =>
    updateItemsTransform(ids(args), { aspectRatioLocked: args.value === true }),
  'item.set': (args, live) => {
    const updates = cleared(args.updates) as Partial<TimelineItem>
    if (live) {
      previewProperties(ids(args), updates as ItemPropertiesPreview)
      return
    }
    eachItem('UPDATE_ITEMS', ids(args), (id) => updateItem(id, updates))
    clearPreview()
  },
  'item.volume': (args, live) => {
    const value = num(args)
    if (live) {
      previewProperties(ids(args), { volume: value })
      return
    }
    const { operations, fallback } = autoKeyframe(ids(args), 'volume', () => value)
    asOneUndoStep('UPDATE_ITEMS', () => {
      if (operations.length > 0) applyAutoKeyframeOperations(operations)
      fallback.forEach((id) => updateItem(id, { volume: value }))
    })
    clearPreview()
  },
  'item.pitch': (args, live) => {
    const field = args.field as 'audioPitchSemitones' | 'audioPitchCents'
    const value = num(args)
    previewProperties(ids(args), { [field]: value })
    if (live) return
    eachItem('UPDATE_ITEMS', ids(args), (id) => updateItem(id, { [field]: value }))
    // The audio graph swaps from preview to the stored pitch once the commit lands.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => useGizmoStore.getState().clearPreviewForItems(ids(args))),
    )
  },
  'item.eq': (args, live) => {
    const patch = args.patch as AudioEqPatch
    if (live) {
      previewProperties(ids(args), normalizeUiEqPatch(patch) as ItemPropertiesPreview)
      return
    }
    const updates = toTimelineEqPatch(patch)
    eachItem('UPDATE_ITEMS', ids(args), (id) => updateItem(id, updates))
    queueMicrotask(() => useGizmoStore.getState().clearPreviewForItems(ids(args)))
  },
  'item.eqPreset': (args) => {
    const preset = getAudioEqPresetById(args.presetId as AudioEqPresetId)
    if (!preset) return
    const patch = buildTimelineEqPatchFromResolvedSettings(preset.settings)
    eachItem('UPDATE_ITEMS', ids(args), (id) => updateItem(id, patch))
    queueMicrotask(() => useGizmoStore.getState().clearPreviewForItems(ids(args)))
  },
  'video.speed': (args, live) => {
    beginSession()
    const speed = stretchToSpeed(ids(args), num(args))
    if (!live) endSession('RATE_STRETCH_ITEM', { ids: ids(args), newSpeed: speed })
  },
  'motion.quickPreset': (args) => applyQuickPreset(ids(args), String(args.presetId)),
  'video.resetSpeed': (args) => resetSpeedWithRipple(ids(args)),
  'gif.speed': (args, live) => {
    beginSession()
    const speed = Math.max(MIN_SPEED, Math.min(MAX_SPEED, Math.round(num(args) * 100) / 100))
    for (const item of itemsById(ids(args))) {
      if (isAnimatedImage(item)) {
        rateStretchItemWithoutHistory(item.id, item.from, item.durationInFrames, speed)
      }
    }
    if (!live) endSession('RATE_STRETCH_ITEM', { ids: ids(args), newSpeed: speed })
  },
  'video.frameRate': (args, live) => {
    const fps = useTimelineSettingsStore.getState().fps
    const value = num(args)
    const frameRate = value >= fps ? undefined : Math.max(1, value)
    if (live) {
      previewProperties(ids(args), { frameRate })
      return
    }
    eachItem('UPDATE_ITEMS', ids(args), (id) => updateItem(id, { frameRate }))
    clearPreview()
  },
  'crop.set': (args, live) =>
    setCrop(ids(args), args.edge as CropEdge | 'softness', num(args), live),
  'cornerPin.set': (args) => {
    const item = itemsById(ids(args))[0]
    if (!item) return
    const corner = args.corner as keyof typeof EMPTY_PIN
    const current = item.cornerPin ?? EMPTY_PIN
    const next: [number, number] = [...current[corner]]
    next[Number(args.axis) as 0 | 1] = num(args)
    const rect = cornerPinRect(item, current)
    updateItem(item.id, {
      cornerPin: withCornerPinReferenceSize(
        { ...current, [corner]: next },
        rect.width,
        rect.height,
      ),
    })
  },
  'cornerPin.reset': (args) => {
    const item = itemsById(ids(args))[0]
    if (item) updateItem(item.id, { cornerPin: undefined })
  },
  'cornerPin.edit': (args) => {
    const store = useCornerPinStore.getState()
    if (args.value === true) store.startEditing(String(args.itemId))
    else store.stopEditing()
  },
  'shape.editPath': (args) => {
    const store = useMaskEditorStore.getState()
    if (args.value === true) store.startEditing(String(args.itemId))
    else store.stopEditing()
  },
  text: (args, live) => {
    const handler = textHandlers(ids(args))[String(args.handler)]
    if (!handler) return
    const values = (args.args as unknown[]) ?? []
    // `handleTextChange` reads its value from an input event.
    const call = () =>
      String(args.handler) === 'handleTextChange'
        ? handler({ currentTarget: { value: values[0] } })
        : handler(...values)
    if (live) call()
    else asOneUndoStep('UPDATE_ITEMS', call)
  },
  shape: (args, live) => {
    const handler = shapeHandlers(ids(args))[String(args.handler)]
    if (!handler) return
    const call = () => handler(...((args.args as unknown[]) ?? []))
    if (live) call()
    else asOneUndoStep('UPDATE_ITEMS', call)
  },
  'effect.param': (args, live) =>
    setEffectParams(
      ids(args),
      String(args.effectId),
      args.updates as Record<string, number | boolean | string>,
      live,
    ),
  'effect.add': (args) => {
    const type = String(args.type)
    const params = getGpuEffectDefaultParams(type)
    const targets = ids(args)
    eachItem('ADD_EFFECT', targets, (id) =>
      addEffect(id, { type: 'gpu-effect', gpuEffectType: type, params }),
    )
    if (type === 'gpu-power-window' && targets.length === 1) {
      const added = itemsById(targets)[0]?.effects?.at(-1)
      if (added?.effect.type === 'gpu-effect' && added.effect.gpuEffectType === type) {
        useSpatialEffectEditorStore.getState().stopEditing()
        usePowerWindowEditorStore.getState().startEditing(targets[0]!, added.id)
      }
    }
  },
  'effect.preset': (args) => {
    const preset = EFFECT_PRESETS.find((entry) => entry.id === args.presetId)
    if (preset) addEffects(ids(args).map((itemId) => ({ itemId, effects: preset.effects })))
  },
  'effect.toggle': (args) =>
    asOneUndoStep('TOGGLE_EFFECT', () =>
      eachEffect(ids(args), String(args.effectId), (item, target) =>
        toggleEffect(item.id, target.id),
      ),
    ),
  'effect.toggleAll': (args) => {
    const items = itemsById(ids(args)).filter(isEffectVisual)
    const display = items[0]?.effects ?? []
    const enable = !(display.length > 0 && display.every((entry) => entry.enabled))
    asOneUndoStep('TOGGLE_EFFECT', () => {
      for (const entry of display) {
        eachEffect(ids(args), entry.id, (item, target) => {
          if (target.enabled !== enable) toggleEffect(item.id, target.id)
        })
      }
    })
  },
  'effect.move': (args) => moveEffect(ids(args), String(args.effectId), num(args, 'direction')),
  'effect.remove': (args) =>
    asOneUndoStep('REMOVE_EFFECT', () =>
      eachEffect(ids(args), String(args.effectId), (item, target) =>
        removeEffect(item.id, target.id),
      ),
    ),
  'effect.reset': (args) =>
    asOneUndoStep('UPDATE_EFFECT', () =>
      eachEffect(ids(args), String(args.effectId), (item, target) => {
        if (target.effect.type !== 'gpu-effect') return
        updateEffect(item.id, target.id, {
          effect: {
            ...target.effect,
            params: getGpuEffectDefaultParams(target.effect.gpuEffectType),
          },
        })
      }),
    ),
  'effect.editOnCanvas': (args) => {
    const spatial = useSpatialEffectEditorStore.getState()
    const powerWindow = usePowerWindowEditorStore.getState()
    if (args.value !== true) {
      spatial.stopEditing()
      powerWindow.stopEditing()
      return
    }
    const item = itemsById(ids(args))[0]
    const entry = item?.effects?.find((effect) => effect.id === args.effectId)
    if (!item || entry?.effect.type !== 'gpu-effect') return
    if (entry.effect.gpuEffectType === 'gpu-power-window') {
      spatial.stopEditing()
      powerWindow.startEditing(item.id, entry.id)
    } else {
      powerWindow.stopEditing()
      spatial.startEditing(item.id, entry.id)
    }
  },
  'keyframe.toggle': (args) =>
    toggleKeyframe(
      ids(args),
      args.property as AnimatableProperty,
      (args.values as Json | undefined) ?? {},
      num(args),
    ),
  'canvas.size': (args) =>
    applyCanvasSize({ width: num(args, 'width'), height: num(args, 'height') }),
  'canvas.background': (args, live) => {
    const color = String(args.value)
    if (live) {
      useGizmoStore.getState().setCanvasBackgroundPreview(color)
      return
    }
    useGizmoStore.getState().clearCanvasBackgroundPreview()
    applyCanvasBackground(color)
  },
  'canvas.duration': (args) => {
    const id = useCompositionNavigationStore.getState().activeCompositionId
    if (id) setCompositionDuration(id, num(args))
  },
  'transition.set': (args, live) => {
    beginSession()
    updateSelectedTransition(args.updates as Partial<Transition>)
    if (!live) endSession('UPDATE_TRANSITION')
  },
  'transition.presentation': (args) => {
    const id = useSelectionStore.getState().selectedTransitionId
    const transition = useTransitionsStore.getState().transitions.find((entry) => entry.id === id)
    if (!id || !transition) return
    const [presentation, direction] = String(args.value).split(':') as [string, string | undefined]
    const next = transitionRegistry.getDefinition(presentation)
    const directions = next?.directions ?? []
    const nextDirection =
      direction ??
      (transition.direction && directions.includes(transition.direction)
        ? transition.direction
        : undefined) ??
      directions[0]
    const updates: Partial<Transition> = {
      presentation: presentation as Transition['presentation'],
      direction: next?.hasDirection ? (nextDirection as Transition['direction']) : undefined,
    }
    if (transition.presentation !== presentation) {
      updates.properties = next?.parameters?.length
        ? Object.fromEntries(next.parameters.map((p) => [p.key, p.defaultValue]))
        : undefined
    }
    const timings = next?.supportedTimings ?? []
    const fallback = ['linear', 'ease-in', 'ease-out', 'ease-in-out'].find((timing) =>
      timings.includes(timing as never),
    )
    if (fallback && next && transition.timing && !timings.includes(transition.timing)) {
      updates.timing = fallback as Transition['timing']
    }
    updateTransition(id, updates)
  },
  'transition.parameter': (args, live) => {
    const id = useSelectionStore.getState().selectedTransitionId
    const transition = useTransitionsStore.getState().transitions.find((entry) => entry.id === id)
    const definition = transition
      ? transitionRegistry.getDefinition(transition.presentation)
      : undefined
    const parameter = definition?.parameters?.find((entry) => entry.key === args.key)
    if (!id || !transition || !parameter) return
    const value =
      args.reset === true
        ? Array.isArray(parameter.defaultValue)
          ? [...parameter.defaultValue]
          : parameter.defaultValue
        : parameter.type === 'color' && parameter.valueFormat === 'rgb-array'
          ? hexToRgbArray(String(args.value))
          : args.value
    beginSession()
    updateTransition(id, {
      properties: { ...(transition.properties ?? {}), [parameter.key]: value },
    })
    if (!live) endSession('UPDATE_TRANSITION')
  },
  'transition.remove': () => {
    const id = useSelectionStore.getState().selectedTransitionId
    if (!id) return
    removeTransition(id)
    useSelectionStore.getState().clearSelection()
  },
  'marker.set': (args) => updateMarker(String(args.id), cleared(args.updates)),
  'marker.remove': (args) => {
    removeMarker(String(args.id))
    if (useSelectionStore.getState().selectedMarkerId === args.id) {
      useSelectionStore.getState().clearSelection()
    }
  },
  'marker.select': (args) => {
    useSelectionStore.getState().selectMarker(String(args.id))
    usePlaybackStore.getState().setCurrentFrame(num(args, 'frame'))
  },
  'marker.clearAll': () => {
    clearAllMarkers()
    useSelectionStore.getState().clearSelection()
  },
}

/** What the controls offer, for the whole session. */
function catalog(): Json {
  return {
    blendModes: BLEND_MODE_GROUPS.map((group) => ({
      label: group.label,
      modes: group.modes.map((mode: BlendMode) => ({
        value: mode,
        label: BLEND_MODE_LABELS[mode],
      })),
    })),
    fonts: FONT_CATALOG.map((font) => ({
      value: font.value,
      label: font.label,
      family: font.family,
      weights: font.weights,
    })),
    textStylePresets: TEXT_STYLE_PRESETS.map((preset) => ({ id: preset.id, label: preset.label })),
    textEffectPresets: TEXT_EFFECT_PRESETS.map((preset) => ({
      id: preset.id,
      label: t(`editor.textSection.effectPresets.${preset.labelKey}`),
    })),
    effectCategories: getGpuCategoriesWithEffects().map(({ category, effects }) => ({
      category,
      label: t(`effects.categories.${category}`, { defaultValue: category }),
      effects: effects.map((definition) => ({
        id: definition.id,
        name: definition.name,
        params: Object.entries(definition.params).map(([key, param]) => ({
          key,
          type: param.type,
          label: t(`effects.params.${key}`, { defaultValue: param.label ?? key }),
          default: param.default,
          min: param.min ?? 0,
          max: param.max ?? 1,
          step: param.step ?? 0.01,
          animatable: param.animatable === true,
          options: (param.options ?? []).map((option) => ({
            value: option.value,
            label: t(`effects.options.${option.value}`, { defaultValue: option.label }),
          })),
        })),
      })),
    })),
    effectPresets: EFFECT_PRESETS.map((preset) => ({ id: preset.id, name: preset.name })),
    eqPresets: AUDIO_EQ_PRESETS.map((preset) => ({ id: preset.id, label: preset.label })),
  }
}

export const inspectorMethods: NativeMethods = ({ emit }) => {
  let stop: (() => void) | null = null
  return {
    'inspector.catalog': () => catalog(),
    /** Every font the text tools offer: the bundled ones and Google's. */
    'inspector.fonts': async () =>
      (await getGoogleFontsCatalog()).map((font) => ({
        value: font.value,
        label: font.label,
        family: font.family,
        weights: font.weights,
      })),
    /** Starts (or restarts) the models; the first event holds every section. */
    'inspector.watch': () => {
      stop?.()
      stop = watchInspector((sections) => emit('inspector', sections))
      return null
    },
    'inspector.unwatch': () => {
      stop?.()
      stop = null
      return null
    },
    'inspector.live': (params) => {
      const { op, args } = params as { op: string; args?: Json }
      OPS[op]?.(args ?? {}, true)
      return null
    },
    'inspector.commit': (params) => {
      const { op, args } = params as { op: string; args?: Json }
      const run = OPS[op]
      if (!run) throw new Error(`No inspector edit ${op}`)
      run(args ?? {}, false)
      return null
    },
    /** Drops a live edit's preview without committing it. */
    'inspector.cancel': () => {
      useGizmoStore.getState().clearPreview()
      useGizmoStore.getState().clearCanvasBackgroundPreview()
      return null
    },
  }
}

// SPDX-License-Identifier: MIT

import { untrack } from 'svelte'
import {
  useCompositionsStore,
  useItemsStore,
  useTransitionsStore,
  type SubComposition,
} from '@/features/preview/deps/timeline-store'
import { usePlaybackStore } from '@/shared/state/playback'
import { useGizmoStore } from '@/features/preview/stores/gizmo-store'
import type { ItemEffect } from '@/types/effects'
import type { CompositionItem, TimelineItem } from '@/types/timeline'
import type { Transition } from '@/types/transition'
import {
  resolveTransitionWindows,
  type ResolvedTransitionWindow,
} from '@/shared/timeline/transitions/transition-planner'
import { hasCornerPin, resolveTrackRenderState } from '@/features/preview/deps/composition-runtime'
import { mapTimelineFrameToSubCompositionFrame } from '@/features/preview/utils/render-pump-preseek'
import { isTextMotionActive } from '@/shared/typography/text-motion'

function hasEnabledGpuEffect(effects: ItemEffect[] | undefined): boolean {
  return effects?.some((e) => e.enabled && e.effect.type === 'gpu-effect') ?? false
}

function hasRenderableBlendMode(item: TimelineItem): boolean {
  if (item.type === 'shape' && item.isMask) return false
  return item.blendMode !== undefined && item.blendMode !== 'normal'
}

/**
 * Motion text (per-glyph animation) can only render through the canvas/GPU
 * path, never the DOM Player — so any text item carrying a `textMotion` slot
 * must keep the continuous overlay on. Frame-independent (presence-based):
 * used for sub-composition items where mapping the outer frame to the inner
 * timeline is non-trivial; the top-level scan below refines this to the active
 * motion window via {@link isTextMotionActive}.
 */
function hasTextMotionSpec(item: TimelineItem): boolean {
  return (
    item.type === 'text' &&
    item.textMotion !== undefined &&
    (item.textMotion.in !== undefined ||
      item.textMotion.out !== undefined ||
      item.textMotion.loop !== undefined)
  )
}

/** A held frame rate only renders through the canvas path, which decodes the held frames. */
function hasClipFrameRate(item: TimelineItem): boolean {
  return item.type === 'video' && item.frameRate !== undefined
}

function needsRenderedOverlayPath(item: TimelineItem): boolean {
  return (
    hasEnabledGpuEffect(item.effects) ||
    hasRenderableBlendMode(item) ||
    hasCornerPin(item.cornerPin) ||
    hasTextMotionSpec(item) ||
    hasClipFrameRate(item)
  )
}

function subCompositionNeedsRenderedOverlayPath(
  subComp: SubComposition,
  compositionById?: Record<string, SubComposition>,
  visited: Set<string> = new Set(),
): boolean {
  if (visited.has(subComp.id)) return false
  visited.add(subComp.id)
  return subComp.items.some((subItem) => {
    if (needsRenderedOverlayPath(subItem)) return true
    if (subItem.type === 'composition' && compositionById) {
      const nested = compositionById[subItem.compositionId]
      if (nested && subCompositionNeedsRenderedOverlayPath(nested, compositionById, visited)) {
        return true
      }
    }
    return false
  })
}

interface SubCompositionTransitionPlan {
  windows: ResolvedTransitionWindow[]
  wrappers: CompositionItem[]
}

const subCompositionTransitionPlans = new WeakMap<SubComposition, SubCompositionTransitionPlan>()

function getSubCompositionTransitionPlan(subComp: SubComposition): SubCompositionTransitionPlan {
  const cached = subCompositionTransitionPlans.get(subComp)
  if (cached) return cached

  const visibleTrackIds = subComp.tracks.length
    ? resolveTrackRenderState(subComp.tracks).visibleTrackIds
    : null
  const clips = subComp.items.filter(
    (item) =>
      (!visibleTrackIds || visibleTrackIds.has(item.trackId)) &&
      (item.type === 'composition' || item.type === 'video' || item.type === 'image'),
  )
  const plan = {
    windows: subComp.transitions.length
      ? resolveTransitionWindows(subComp.transitions, new Map(clips.map((item) => [item.id, item])))
      : [],
    wrappers: clips.filter((item) => item.type === 'composition'),
  }
  subCompositionTransitionPlans.set(subComp, plan)
  return plan
}

function subCompositionHasTransitions(
  compositionId: string,
  compositionById: Record<string, SubComposition>,
  visited: Set<string> = new Set(),
): boolean {
  const subComp = compositionById[compositionId]
  if (!subComp || visited.has(compositionId)) return false
  visited.add(compositionId)
  const { windows, wrappers } = getSubCompositionTransitionPlan(subComp)
  return (
    windows.length > 0 ||
    wrappers.some((item) =>
      subCompositionHasTransitions(item.compositionId, compositionById, visited),
    )
  )
}

function hasNestedTransitionInWindow(
  item: CompositionItem,
  { startFrame, endFrameExclusive }: ContinuousPreviewOverlayFrameWindow,
  fps: number,
  compositionById: Record<string, SubComposition>,
  path: Set<string> = new Set(),
): boolean {
  const firstFrame = Math.ceil(Math.max(item.from, startFrame))
  const lastFrame = Math.ceil(Math.min(item.from + item.durationInFrames, endFrameExclusive)) - 1
  if (firstFrame > lastFrame) return false

  const subComp = compositionById[item.compositionId]
  if (!subComp || path.has(subComp.id)) return false

  // The lookahead may include skipped source frames. A one-frame query maps exactly.
  const first = mapTimelineFrameToSubCompositionFrame(item, firstFrame, fps, subComp.fps)
  const last = mapTimelineFrameToSubCompositionFrame(item, lastFrame, fps, subComp.fps)
  if (first === null || last === null) return false
  const localStart = Math.max(0, Math.min(first, last))
  const localEnd = Math.min(subComp.durationInFrames, Math.max(first, last) + 1)
  if (localStart >= localEnd) return false

  const { windows, wrappers } = getSubCompositionTransitionPlan(subComp)
  if (
    windows.some(({ startFrame, endFrame }) =>
      rangesOverlap(localStart, localEnd, startFrame, endFrame),
    )
  ) {
    return true
  }

  path.add(subComp.id)
  const localWindow = { startFrame: localStart, endFrameExclusive: localEnd }
  const active = wrappers.some((wrapper) =>
    hasNestedTransitionInWindow(wrapper, localWindow, subComp.fps, compositionById, path),
  )
  path.delete(subComp.id)
  return active
}

const PLAYBACK_OVERLAY_LOOKAHEAD_SECONDS = 0.25

const PLAYBACK_OVERLAY_HOLD_SECONDS = 0.1

const SCRUB_OVERLAY_RADIUS_SECONDS = 0.08

export interface ContinuousPreviewOverlayFrameWindow {
  startFrame: number
  endFrameExclusive: number
}

interface ContinuousPreviewOverlayWindowOptions {
  forceTransitionFrames?: boolean
  checkTransitions?: boolean
  fps?: number
}

export interface ContinuousPreviewOverlayIndex {
  candidateItems: TimelineItem[]
  transitionWindows: ResolvedTransitionWindow[]
  nestedTransitionItems: CompositionItem[]
}

interface ContinuousPreviewOverlayFrameWindowInput {
  frame: number
  fps: number
  isPlaying: boolean
  isPreviewing: boolean
  playbackRate: number
}

export function getContinuousPreviewOverlayFrameWindow({
  frame,
  fps,
  isPlaying,
  isPreviewing,
  playbackRate,
}: ContinuousPreviewOverlayFrameWindowInput): ContinuousPreviewOverlayFrameWindow {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30
  const lookaheadFrames = isPlaying
    ? Math.max(1, Math.ceil(safeFps * PLAYBACK_OVERLAY_LOOKAHEAD_SECONDS))
    : isPreviewing
      ? Math.max(1, Math.ceil(safeFps * SCRUB_OVERLAY_RADIUS_SECONDS))
      : 0
  const holdFrames = isPlaying
    ? Math.max(1, Math.ceil(safeFps * PLAYBACK_OVERLAY_HOLD_SECONDS))
    : isPreviewing
      ? lookaheadFrames
      : 0
  const isReversePlayback = isPlaying && playbackRate < 0

  return {
    startFrame: frame - (isReversePlayback ? lookaheadFrames : holdFrames),
    endFrameExclusive: frame + (isReversePlayback ? holdFrames : lookaheadFrames) + 1,
  }
}

function rangesOverlap(
  startFrame: number,
  endFrameExclusive: number,
  otherStartFrame: number,
  otherEndFrameExclusive: number,
): boolean {
  return startFrame < otherEndFrameExclusive && endFrameExclusive > otherStartFrame
}

function isTextMotionActiveInWindow(
  item: Extract<TimelineItem, { type: 'text' }>,
  startFrame: number,
  endFrameExclusive: number,
): boolean {
  const textMotion = item.textMotion
  if (!textMotion) return false
  const firstFrame = Math.max(item.from, Math.ceil(startFrame))
  const lastFrameExclusive = Math.min(
    item.from + item.durationInFrames,
    Math.ceil(endFrameExclusive),
  )
  for (let frame = firstFrame; frame < lastFrameExclusive; frame += 1) {
    if (isTextMotionActive(textMotion, frame - item.from, 0, item.durationInFrames)) {
      return true
    }
  }
  return false
}

/**
 * Windowed overlay-content check shared by the per-frame overlay predicates:
 * enabled GPU effects (preview-overridden), non-normal blend modes, corner
 * pins, and text motion active inside `[startFrame, endFrameExclusive)`.
 */
function itemNeedsWindowedOverlayContent(
  item: TimelineItem,
  startFrame: number,
  endFrameExclusive: number,
  previewEffectsByItemId?: ReadonlyMap<string, ItemEffect[]>,
): boolean {
  const effectiveEffects = previewEffectsByItemId?.get(item.id) ?? item.effects
  if (hasEnabledGpuEffect(effectiveEffects)) return true
  if (hasRenderableBlendMode(item)) return true
  if (hasCornerPin(item.cornerPin)) return true
  if (hasClipFrameRate(item)) return true
  // Keep the continuous GPU overlay on while a text clip's motion window is
  // active — otherwise playback falls to the DOM Player, which cannot render
  // per-glyph motion (fps is unused by isTextMotionActive).
  if (
    item.type === 'text' &&
    item.textMotion !== undefined &&
    isTextMotionActiveInWindow(item, startFrame, endFrameExclusive)
  ) {
    return true
  }
  return false
}

function getPreviewEffectsByItemId(
  preview: ReturnType<typeof useGizmoStore.getState>['preview'],
): ReadonlyMap<string, ItemEffect[]> | undefined {
  if (!preview) return undefined
  const effectsByItemId = new Map<string, ItemEffect[]>()
  for (const [itemId, itemPreview] of Object.entries(preview)) {
    if (Array.isArray(itemPreview.effects)) effectsByItemId.set(itemId, itemPreview.effects)
  }
  return effectsByItemId
}

function haveSamePreviewEffects(
  a: ReadonlyMap<string, ItemEffect[]> | undefined,
  b: ReadonlyMap<string, ItemEffect[]> | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b || a.size !== b.size) return false
  for (const [itemId, effects] of a) {
    if (b.get(itemId) !== effects) return false
  }
  return true
}

export function buildContinuousPreviewOverlayIndex(
  items: TimelineItem[],
  transitions: Transition[],
  previewEffectsByItemId?: ReadonlyMap<string, ItemEffect[]>,
  compositionById?: Record<string, SubComposition>,
): ContinuousPreviewOverlayIndex {
  const candidateItems = items.filter((item) => {
    const effectiveEffects = previewEffectsByItemId?.get(item.id) ?? item.effects
    if (hasEnabledGpuEffect(effectiveEffects)) return true
    if (hasRenderableBlendMode(item)) return true
    if (hasCornerPin(item.cornerPin)) return true
    if (hasTextMotionSpec(item)) return true
    if (hasClipFrameRate(item)) return true
    if (item.type === 'composition' && compositionById) {
      const subComp = compositionById[item.compositionId]
      return Boolean(subComp && subCompositionNeedsRenderedOverlayPath(subComp, compositionById))
    }
    return false
  })
  const clipsById = new Map(items.map((item) => [item.id, item]))

  return {
    candidateItems,
    transitionWindows: resolveTransitionWindows(transitions, clipsById),
    nestedTransitionItems: compositionById
      ? items.filter(
          (item): item is CompositionItem =>
            item.type === 'composition' &&
            subCompositionHasTransitions(item.compositionId, compositionById),
        )
      : [],
  }
}

export function shouldForceContinuousPreviewOverlayFromIndex(
  index: ContinuousPreviewOverlayIndex,
  window: ContinuousPreviewOverlayFrameWindow,
  previewEffectsByItemId?: ReadonlyMap<string, ItemEffect[]>,
  compositionById?: Record<string, SubComposition>,
  options: ContinuousPreviewOverlayWindowOptions = {},
): boolean {
  const { startFrame, endFrameExclusive } = window
  if (
    !Number.isFinite(startFrame) ||
    !Number.isFinite(endFrameExclusive) ||
    endFrameExclusive <= startFrame
  ) {
    return false
  }

  if (options.checkTransitions !== false) {
    for (const transitionWindow of index.transitionWindows) {
      if (
        !rangesOverlap(
          startFrame,
          endFrameExclusive,
          transitionWindow.startFrame,
          transitionWindow.endFrame,
        )
      ) {
        continue
      }
      if (options.forceTransitionFrames) return true
      if (
        transitionWindow.leftClip.type === 'composition' ||
        transitionWindow.rightClip.type === 'composition' ||
        hasCornerPin(transitionWindow.leftClip.cornerPin) ||
        hasCornerPin(transitionWindow.rightClip.cornerPin)
      ) {
        return true
      }
    }
  }

  if (
    compositionById &&
    index.nestedTransitionItems.some((item) =>
      hasNestedTransitionInWindow(item, window, options.fps ?? 30, compositionById),
    )
  ) {
    return true
  }

  return index.candidateItems.some((item) => {
    if (
      !rangesOverlap(startFrame, endFrameExclusive, item.from, item.from + item.durationInFrames)
    ) {
      return false
    }
    if (
      itemNeedsWindowedOverlayContent(item, startFrame, endFrameExclusive, previewEffectsByItemId)
    ) {
      return true
    }
    if (item.type === 'composition' && compositionById) {
      const subComp = compositionById[item.compositionId]
      return Boolean(subComp && subCompositionNeedsRenderedOverlayPath(subComp, compositionById))
    }
    return false
  })
}

/**
 * Frame-independent scan: does the timeline contain ANY content that can only
 * be shown through the GPU overlay (enabled GPU effects, non-normal blend modes,
 * corner pin, text motion, a held frame rate or a nested transition) — anywhere?
 *
 * This is an inventory helper only. Presentation routing must remain bounded to
 * the playhead so one effected clip cannot force the expensive renderer across
 * an otherwise ordinary long timeline.
 */
export function timelineHasContinuousOverlayContent(
  items: TimelineItem[],
  compositionById?: Record<string, SubComposition>,
): boolean {
  return items.some((item) => {
    if (needsRenderedOverlayPath(item)) return true
    if (item.type === 'composition' && compositionById) {
      const subComp = compositionById[item.compositionId]
      if (subComp && subCompositionNeedsRenderedOverlayPath(subComp, compositionById)) return true
      if (subCompositionHasTransitions(item.compositionId, compositionById)) return true
    }
    return false
  })
}

/**
 * Detects whether the composition renderer overlay should stay active
 * outside of scrub-driven updates.
 *
 * Returns true when any of these conditions exist:
 * - GPU effects enabled on any item
 * - Non-normal blend modes
 * - An active compound clip whose sub-composition contains rendered-only content
 * - A visual transition at the current frame inside a compound clip
 */
export function shouldForceContinuousPreviewOverlay(
  items: TimelineItem[],
  transitionsOrCount: Transition[] | number,
  frame: number,
  previewEffectsByItemId?: ReadonlyMap<string, ItemEffect[]>,
  compositionById?: Record<string, SubComposition>,
  options: ContinuousPreviewOverlayWindowOptions = {},
): boolean {
  return shouldForceContinuousPreviewOverlayInWindow(
    items,
    transitionsOrCount,
    { startFrame: frame, endFrameExclusive: frame + 1 },
    previewEffectsByItemId,
    compositionById,
    options,
  )
}

export function shouldForceContinuousPreviewOverlayInWindow(
  items: TimelineItem[],
  transitionsOrCount: Transition[] | number,
  window: ContinuousPreviewOverlayFrameWindow,
  previewEffectsByItemId?: ReadonlyMap<string, ItemEffect[]>,
  compositionById?: Record<string, SubComposition>,
  options: ContinuousPreviewOverlayWindowOptions = {},
): boolean {
  const { startFrame, endFrameExclusive } = window
  if (
    !Number.isFinite(startFrame) ||
    !Number.isFinite(endFrameExclusive) ||
    endFrameExclusive <= startFrame
  ) {
    return false
  }

  if (Array.isArray(transitionsOrCount) && transitionsOrCount.length > 0) {
    const clipMap = new Map<string, TimelineItem>()
    for (const item of items) {
      clipMap.set(item.id, item)
    }

    for (const transitionWindow of resolveTransitionWindows(transitionsOrCount, clipMap)) {
      if (
        rangesOverlap(
          startFrame,
          endFrameExclusive,
          transitionWindow.startFrame,
          transitionWindow.endFrame,
        )
      ) {
        if (options.forceTransitionFrames) {
          return true
        }
        if (
          transitionWindow.leftClip.type === 'composition' ||
          transitionWindow.rightClip.type === 'composition'
        ) {
          return true
        }
        if (
          hasCornerPin(transitionWindow.leftClip.cornerPin) ||
          hasCornerPin(transitionWindow.rightClip.cornerPin)
        ) {
          return true
        }
        // Multiple transitions on different tracks can cover the same
        // frame; keep checking later windows so a corner-pinned or
        // composition participant on a sibling track still wins.
        continue
      }
    }
  }

  return items.some((item) => {
    if (
      !rangesOverlap(startFrame, endFrameExclusive, item.from, item.from + item.durationInFrames)
    ) {
      return false
    }
    if (
      itemNeedsWindowedOverlayContent(item, startFrame, endFrameExclusive, previewEffectsByItemId)
    ) {
      return true
    }
    if (item.type === 'composition' && compositionById) {
      const subComp = compositionById[item.compositionId]
      if (subComp && subCompositionNeedsRenderedOverlayPath(subComp, compositionById)) return true
      return hasNestedTransitionInWindow(item, window, options.fps ?? 30, compositionById)
    }
    return false
  })
}

export function useGpuEffectsOverlay(getFps: () => number) {
  const fps = $derived(getFps())
  let needsOverlay = $state.raw(false)
  const setNeedsOverlay = (
    next: typeof needsOverlay | ((prev: typeof needsOverlay) => typeof needsOverlay),
  ) => {
    needsOverlay =
      typeof next === 'function'
        ? (next as (prev: typeof needsOverlay) => typeof needsOverlay)(untrack(() => needsOverlay))
        : next
  }
  let shouldWarmRenderer = $state.raw(false)
  const setShouldWarmRenderer = (
    next:
      | typeof shouldWarmRenderer
      | ((prev: typeof shouldWarmRenderer) => typeof shouldWarmRenderer),
  ) => {
    shouldWarmRenderer =
      typeof next === 'function'
        ? (next as (prev: typeof shouldWarmRenderer) => typeof shouldWarmRenderer)(
            untrack(() => shouldWarmRenderer),
          )
        : next
  }

  $effect(() =>
    untrack(() => {
      const checkInventory = () => {
        const items = useItemsStore.getState().items
        const compositionById = useCompositionsStore.getState().compositionById
        const next = timelineHasContinuousOverlayContent(items, compositionById)
        setShouldWarmRenderer((prev) => (prev === next ? prev : next))
      }

      checkInventory()
      const unsubItems = useItemsStore.subscribe(checkInventory)
      const unsubCompositions = useCompositionsStore.subscribe(checkInventory)
      return () => {
        unsubItems()
        unsubCompositions()
      }
    }),
  )

  $effect(() => {
    void [fps]

    let indexedItems: TimelineItem[] | null = null
    let indexedTransitions: Transition[] | null = null
    let indexedCompositions: Record<string, SubComposition> | null = null
    let indexedPreview: ReturnType<typeof useGizmoStore.getState>['preview'] | undefined
    let previewEffectsByItemId: ReadonlyMap<string, ItemEffect[]> | undefined
    let overlayIndex: ContinuousPreviewOverlayIndex | null = null

    const getOverlayIndex = () => {
      const items = useItemsStore.getState().items
      const transitions = useTransitionsStore.getState().transitions
      const compositionById = useCompositionsStore.getState().compositionById
      const preview = useGizmoStore.getState().preview
      // A gizmo drag replaces the preview on every pointer move, but only its
      // effects feed the index.
      let effectsChanged = false
      if (preview !== indexedPreview) {
        indexedPreview = preview
        const nextEffects = getPreviewEffectsByItemId(preview)
        if (!haveSamePreviewEffects(previewEffectsByItemId, nextEffects)) {
          previewEffectsByItemId = nextEffects
          effectsChanged = true
        }
      }
      if (
        overlayIndex &&
        !effectsChanged &&
        indexedItems === items &&
        indexedTransitions === transitions &&
        indexedCompositions === compositionById
      ) {
        return { compositionById, overlayIndex, previewEffectsByItemId }
      }

      overlayIndex = buildContinuousPreviewOverlayIndex(
        items,
        transitions,
        previewEffectsByItemId,
        compositionById,
      )
      indexedItems = items
      indexedTransitions = transitions
      indexedCompositions = compositionById
      return { compositionById, overlayIndex, previewEffectsByItemId }
    }

    const check = () => {
      const playback = usePlaybackStore.getState()
      const isPreviewing = playback.previewFrame !== null
      const frame = playback.previewFrame ?? playback.currentFrame
      const frameWindow = getContinuousPreviewOverlayFrameWindow({
        frame,
        fps,
        isPlaying: playback.isPlaying,
        isPreviewing,
        playbackRate: playback.playbackRate,
      })
      const { compositionById, overlayIndex, previewEffectsByItemId } = getOverlayIndex()

      setNeedsOverlay((prev) => {
        // Pre-arm shortly before rendered-only content and retain it briefly
        // after the boundary. Ordinary frames outside this bounded window stay
        // on the browser Player instead of paying the continuous render-pump cost.
        const next =
          shouldForceContinuousPreviewOverlayFromIndex(
            overlayIndex,
            frameWindow,
            previewEffectsByItemId,
            compositionById,
            { checkTransitions: false, fps },
          ) ||
          // Root transition pre-rendering has its own runway and buffer ownership.
          // Only route an actual transition frame here so effect lookahead does
          // not turn the pre-render runway itself into presented overlay frames.
          shouldForceContinuousPreviewOverlayFromIndex(
            overlayIndex,
            { startFrame: frame, endFrameExclusive: frame + 1 },
            previewEffectsByItemId,
            compositionById,
            { forceTransitionFrames: isPreviewing || playback.isPlaying, fps },
          )
        return prev === next ? prev : next
      })
    }
    check()
    const unsubItems = useItemsStore.subscribe(check)
    const unsubTransitions = useTransitionsStore.subscribe(check)
    const unsubCompositions = useCompositionsStore.subscribe(check)
    const unsubGizmo = useGizmoStore.subscribe((state, prev) => {
      if (
        state.preview === prev.preview &&
        state.colorGradeBypassed === prev.colorGradeBypassed &&
        state.colorGradeComparisonMode === prev.colorGradeComparisonMode
      ) {
        return
      }
      check()
    })
    const unsubPlayback = usePlaybackStore.subscribe((state, prev) => {
      if (
        state.currentFrame === prev.currentFrame &&
        state.previewFrame === prev.previewFrame &&
        state.isPlaying === prev.isPlaying &&
        state.playbackRate === prev.playbackRate
      ) {
        return
      }
      check()
    })
    return () => {
      unsubItems()
      unsubTransitions()
      unsubCompositions()
      unsubGizmo()
      unsubPlayback()
    }
  })

  return {
    get needsOverlay() {
      return needsOverlay
    },
    get shouldWarmRenderer() {
      return shouldWarmRenderer
    },
  }
}

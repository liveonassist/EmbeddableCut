// SPDX-License-Identifier: MIT

import type { CompositionInputProps } from '@/types/export'
import type { TimelineItem } from '@/types/timeline'
import type { ResolvedTransitionWindow } from '@/shared/timeline/transitions/transition-planner'
import { resolveTransitionWindows } from '@/shared/timeline/transitions/transition-planner'
import { shouldForceContinuousPreviewOverlay } from '../hooks/use-gpu-effects-overlay.svelte'
import { useCompositionsStore } from '@/features/preview/deps/timeline-store'
import { hasCornerPin } from '@/features/preview/deps/composition-runtime'

interface UsePreviewTransitionModelParams {
  fps: number
  transitions: CompositionInputProps['transitions']
  fastScrubScaledTracks: CompositionInputProps['tracks']
  fastScrubPreviewItems: TimelineItem[]
}

interface BuildPreviewTransitionDataParams {
  fps: number
  transitions: CompositionInputProps['transitions']
  fastScrubScaledTracks: CompositionInputProps['tracks']
}

function formatTransitionFingerprint(
  transition: NonNullable<CompositionInputProps['transitions']>[number],
): string {
  return [
    transition.id,
    transition.type,
    transition.leftClipId,
    transition.rightClipId,
    transition.trackId ?? '',
    transition.durationInFrames,
    transition.alignment ?? 0.5,
    transition.presentation ?? '',
    transition.direction ?? '',
    transition.timing ?? '',
    JSON.stringify(transition.bezierPoints ?? null),
    JSON.stringify(transition.properties ?? null),
  ].join(':')
}

export function usePreviewTransitionModel(params: () => UsePreviewTransitionModelParams) {
  const { fps, transitions, fastScrubScaledTracks, fastScrubPreviewItems } = $derived(params())
  const {
    playbackTransitionFingerprint,
    playbackTransitionWindows,
    playbackTransitionLookaheadFrames,
    playbackTransitionCooldownFrames,
    pausedTransitionPrearmFrames,
    playingComplexTransitionPrearmFrames,
    playbackTransitionPrerenderRunwayFrames,
    playbackTransitionComplexStartFrames,
    playbackTransitionOverlayWindows,
  } = $derived.by(() => {
    return buildPreviewTransitionData({
      fps,
      transitions,
      fastScrubScaledTracks,
    })
  })

  const transitionWindowUsesDomProvider = (
    window: ResolvedTransitionWindow<TimelineItem> | null,
  ) => {
    if (!window) return true
    return !playbackTransitionComplexStartFrames.has(window.startFrame)
  }

  const getTransitionWindowByStartFrame = (startFrame: number | null) => {
    if (startFrame === null) return null
    return playbackTransitionWindows.find((window) => window.startFrame === startFrame) ?? null
  }

  const getTransitionCooldownForWindow = (window: ResolvedTransitionWindow<TimelineItem>) => {
    const leftOriginId = window.leftClip.originId
    const rightOriginId = window.rightClip.originId

    if (leftOriginId && rightOriginId && leftOriginId === rightOriginId) {
      return Math.max(12, Math.round(fps * 0.5))
    }

    return playbackTransitionCooldownFrames
  }

  const getTransitionWindowForFrame = (frame: number) => {
    return (
      playbackTransitionWindows.find(
        (window) =>
          frame >= window.startFrame &&
          frame < window.endFrame + getTransitionCooldownForWindow(window),
      ) ?? null
    )
  }

  const getActiveTransitionWindowForFrame = (frame: number) => {
    return (
      playbackTransitionWindows.find(
        (window) => frame >= window.startFrame && frame < window.endFrame,
      ) ?? null
    )
  }

  const shouldPreserveHighFidelityBackwardPreview = (frame: number | null) => {
    if (frame === null) return false
    if (getTransitionWindowForFrame(frame) !== null) {
      return true
    }
    const compositionById = useCompositionsStore.getState().compositionById
    return shouldForceContinuousPreviewOverlay(
      fastScrubPreviewItems,
      (transitions ?? []).length,
      frame,
      undefined,
      compositionById,
      { fps },
    )
  }

  return {
    get playbackTransitionFingerprint() {
      return playbackTransitionFingerprint
    },
    get playbackTransitionWindows() {
      return playbackTransitionWindows
    },
    get playbackTransitionLookaheadFrames() {
      return playbackTransitionLookaheadFrames
    },
    get playbackTransitionCooldownFrames() {
      return playbackTransitionCooldownFrames
    },
    get pausedTransitionPrearmFrames() {
      return pausedTransitionPrearmFrames
    },
    get playingComplexTransitionPrearmFrames() {
      return playingComplexTransitionPrearmFrames
    },
    get playbackTransitionPrerenderRunwayFrames() {
      return playbackTransitionPrerenderRunwayFrames
    },
    get playbackTransitionComplexStartFrames() {
      return playbackTransitionComplexStartFrames
    },
    transitionWindowUsesDomProvider,
    getTransitionWindowByStartFrame,
    getTransitionCooldownForWindow,
    getTransitionWindowForFrame,
    getActiveTransitionWindowForFrame,
    get playbackTransitionOverlayWindows() {
      return playbackTransitionOverlayWindows
    },
    shouldPreserveHighFidelityBackwardPreview,
  }
}

export function buildPreviewTransitionData({
  fps,
  transitions,
  fastScrubScaledTracks,
}: BuildPreviewTransitionDataParams) {
  const safeTransitions = transitions ?? []
  const playbackTransitionFingerprint = safeTransitions
    .map((transition) => formatTransitionFingerprint(transition))
    .join('|')

  const clipMap = new Map<string, TimelineItem>()
  for (const track of fastScrubScaledTracks) {
    for (const item of track.items as TimelineItem[]) {
      clipMap.set(item.id, item)
    }
  }
  const playbackTransitionWindows = resolveTransitionWindows(safeTransitions, clipMap)
  const playbackTransitionLookaheadFrames = Math.max(2, Math.round(fps * 0.25))
  const playbackTransitionCooldownFrames = Math.max(2, Math.round(fps * 0.1))
  const pausedTransitionPrearmFrames = Math.max(
    playbackTransitionLookaheadFrames,
    Math.round(fps * 3),
  )
  const playingComplexTransitionPrearmFrames = Math.max(
    playbackTransitionLookaheadFrames,
    Math.round(fps * 1.5),
  )
  const playbackTransitionPrerenderRunwayFrames = 8

  const hasExpensiveVisuals = (item: TimelineItem) =>
    item.effects?.some((effect) => effect.enabled) ||
    (!(item.type === 'shape' && item.isMask) &&
      item.blendMode !== undefined &&
      item.blendMode !== 'normal')
  const needsRenderedTransition = (item: TimelineItem) =>
    item.type === 'composition' ||
    hasExpensiveVisuals(item) ||
    hasCornerPin(item.cornerPin) ||
    Math.abs((item.speed ?? 1) - 1) > 0.001

  const playbackTransitionComplexStartFrames = new Set<number>()
  const playbackTransitionOverlayWindows = playbackTransitionWindows.map((window) => {
    if (needsRenderedTransition(window.leftClip) || needsRenderedTransition(window.rightClip)) {
      playbackTransitionComplexStartFrames.add(window.startFrame)
    }

    const leftOriginId = window.leftClip.originId
    const rightOriginId = window.rightClip.originId
    const isSameOrigin = leftOriginId && rightOriginId && leftOriginId === rightOriginId
    const cooldownFrames = isSameOrigin
      ? Math.max(12, Math.round(fps * 0.5))
      : playbackTransitionCooldownFrames

    return {
      startFrame: window.startFrame,
      endFrame: window.endFrame,
      cooldownFrames,
    }
  })

  return {
    playbackTransitionFingerprint,
    playbackTransitionWindows,
    playbackTransitionLookaheadFrames,
    playbackTransitionCooldownFrames,
    pausedTransitionPrearmFrames,
    playingComplexTransitionPrearmFrames,
    playbackTransitionPrerenderRunwayFrames,
    playbackTransitionComplexStartFrames,
    playbackTransitionOverlayWindows,
  }
}

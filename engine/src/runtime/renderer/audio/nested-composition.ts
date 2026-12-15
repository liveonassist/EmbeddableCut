/**
 * Expands pre-composition audio into parent-timeline segments, mapping each
 * nested item's visible window into parent frames.
 */

import type { ResolvedAudioEqSettings } from '@/types/audio'
import type { ClipRangeTrim, CompositionInputProps } from '@/types/export'
import type { Keyframe as VolumeKeyframe } from '@/types/keyframe'
import type {
  AudioItem,
  CompositionItem,
  TimelineItem,
  TimelineTrack,
  VideoItem,
} from '@/types/timeline'
import { sourceToTimelineFrames } from '@/runtime/renderer/deps/timeline-frame-contract'
import {
  buildNestedWrapper,
  mapNestedItemWindow,
  resolveCompositionWrapper,
  type CompositionWrapperTiming,
  type NestedItemWindow,
} from '@/runtime/composition-runtime/utils/nested-audio-timing'
import { useCompositionsStore } from '@/runtime/renderer/deps/timeline-compositions-contract'
import { getPropertyKeyframes } from '@/runtime/renderer/deps/keyframes-contract'
import { getMediaAudioCodecById } from '@/runtime/renderer/deps/media-library-contract'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import {
  getLinkedCompositionAudioCompanion,
  getLinkedVideoIdsWithAudio,
  isCompositionAudioItem,
} from '@/shared/utils/linked-media'
import { appendResolvedAudioEqSources, getAudioEqSettings } from '@/shared/utils/audio-eq'
import { getAudioPitchShiftSemitones } from '@/shared/utils/audio-pitch'
import type { AudioSegment } from './types'
import { buildClipFadeSpan } from './clip-fades'

type NestedSubComposition = {
  items: TimelineItem[]
  tracks: TimelineTrack[]
  keyframes?: CompositionInputProps['keyframes']
  durationInFrames: number
}

type AppendCompositionAudioSegmentsParams = {
  segments: AudioSegment[]
  track: CompositionInputProps['tracks'][number]
  compositionItem: CompositionItem | (AudioItem & { compositionId: string })
  subComp: NestedSubComposition
  fps: number
  audioEqStages?: ResolvedAudioEqSettings[]
  audioPitchShiftSemitones?: number
  visited?: Set<string>
}

/** Everything one nested expansion resolves once and reuses for every item. */
interface NestedExpansionContext {
  segments: AudioSegment[]
  track: CompositionInputProps['tracks'][number]
  trackVolume: number
  trackMuted: boolean
  subComp: NestedSubComposition
  fps: number
  visited: Set<string>
  wrapper: CompositionWrapperTiming
  wrapperAudioEqStages: ResolvedAudioEqSettings[]
  wrapperAudioPitchShiftSemitones: number
  linkedSubCompVideoIds: Set<string>
}

/** The gains, mute state and source fps a nested item contributes to a segment. */
interface NestedItemMix {
  volume: number
  trackVolume: number
  muted: boolean
  sourceFps: number
}

function resolveNestedExpansionContext(
  params: AppendCompositionAudioSegmentsParams,
): NestedExpansionContext {
  return {
    segments: params.segments,
    track: params.track,
    trackVolume:
      (params.track.volume ?? 0) +
      (params.compositionItem.type === 'audio' ? (params.compositionItem.volume ?? 0) : 0),
    trackMuted: params.track.muted ?? false,
    subComp: params.subComp,
    fps: params.fps,
    visited: params.visited ?? new Set<string>(),
    wrapper: resolveCompositionWrapper(params.compositionItem, params.fps),
    wrapperAudioEqStages: appendResolvedAudioEqSources(
      params.audioEqStages,
      getAudioEqSettings(params.compositionItem),
    ),
    wrapperAudioPitchShiftSemitones:
      (params.audioPitchShiftSemitones ?? 0) + getAudioPitchShiftSemitones(params.compositionItem),
    linkedSubCompVideoIds: getLinkedVideoIdsWithAudio(params.subComp.items),
  }
}

function isNestedCompositionItem(
  subItem: TimelineItem,
): subItem is CompositionItem | (AudioItem & { compositionId: string }) {
  return subItem.type === 'composition' || isCompositionAudioItem(subItem)
}

function isNestedMediaItem(subItem: TimelineItem): subItem is VideoItem | AudioItem {
  return subItem.type === 'video' || subItem.type === 'audio'
}

/** Volumes are dB offsets — sum them so nested levels accumulate correctly. */
function withNestedTrackMix(
  context: NestedExpansionContext,
  subTrack: TimelineTrack | undefined,
): CompositionInputProps['tracks'][number] {
  return {
    ...context.track,
    muted: context.trackMuted || (subTrack?.muted ?? false),
    volume: context.trackVolume + (subTrack?.volume ?? 0),
  }
}

function resolveNestedItemMix(
  context: NestedExpansionContext,
  subItem: VideoItem | AudioItem,
  subTrack: TimelineTrack | undefined,
): NestedItemMix {
  const trackVolume = context.trackVolume + (subTrack?.volume ?? 0)
  return {
    volume: (subItem.volume ?? 0) + trackVolume,
    trackVolume,
    muted: context.trackMuted || (subTrack?.muted ?? false),
    sourceFps: subItem.sourceFps ?? context.fps,
  }
}

/** Volume keyframes the nested item animates, or undefined when it has none. */
function findNestedVolumeKeyframes(
  subComp: NestedSubComposition,
  itemId: string,
): VolumeKeyframe[] | undefined {
  const itemKeyframes = subComp.keyframes?.find((keyframe) => keyframe.itemId === itemId)
  const volumeKeyframes = getPropertyKeyframes(itemKeyframes, 'volume')
  return volumeKeyframes.length > 0 ? volumeKeyframes : undefined
}

/** A nested item's fades in parent frames, and how much of the item its window hides. */
interface NestedItemFades {
  fadeInFrames: number
  fadeOutFrames: number
  hidden: ClipRangeTrim
}

/**
 * Fades are authored in the wrapper's source fps and run over the whole nested
 * item: the part of a fade that falls outside the visible window never plays.
 */
function resolveNestedFadeFrames(
  subItem: VideoItem | AudioItem,
  window: NestedItemWindow,
  wrapper: CompositionWrapperTiming,
  fps: number,
): NestedItemFades {
  const { wrapperSpeed, wrapperSourceFps } = wrapper
  const rawFadeInFrames = sourceToTimelineFrames(
    (subItem.audioFadeIn ?? 0) * wrapperSourceFps,
    wrapperSpeed,
    wrapperSourceFps,
    fps,
  )
  const rawFadeOutFrames = sourceToTimelineFrames(
    (subItem.audioFadeOut ?? 0) * wrapperSourceFps,
    wrapperSpeed,
    wrapperSourceFps,
    fps,
  )
  const clippedStartFrames = sourceToTimelineFrames(
    window.overlapStart - subItem.from,
    wrapperSpeed,
    wrapperSourceFps,
    fps,
  )
  const clippedEndFrames = sourceToTimelineFrames(
    subItem.from + subItem.durationInFrames - window.overlapEnd,
    wrapperSpeed,
    wrapperSourceFps,
    fps,
  )
  return {
    fadeInFrames: rawFadeInFrames,
    fadeOutFrames: rawFadeOutFrames,
    hidden: { start: clippedStartFrames, end: clippedEndFrames },
  }
}

/** The nested item's source, read from the pre-resolved blob URL when it has one. */
function resolveNestedItemSource(
  subItem: VideoItem | AudioItem,
  linkedSubCompVideoIds: Set<string>,
): string {
  if (subItem.type === 'video' && linkedSubCompVideoIds.has(subItem.id)) return ''
  const blobUrl = subItem.mediaId ? blobUrlManager.get(subItem.mediaId) : null
  return blobUrl ?? subItem.src ?? ''
}

function appendNestedComposition(
  context: NestedExpansionContext,
  subItem: CompositionItem | (AudioItem & { compositionId: string }),
  window: NestedItemWindow,
  subTrack: TimelineTrack | undefined,
): void {
  if (
    subItem.type === 'composition' &&
    getLinkedCompositionAudioCompanion(context.subComp.items, subItem)
  ) {
    return
  }
  if (context.visited.has(subItem.compositionId)) return

  const nestedSubComp = useCompositionsStore.getState().getComposition(subItem.compositionId)
  if (!nestedSubComp) return

  const nestedVisited = new Set(context.visited)
  nestedVisited.add(subItem.compositionId)
  appendCompositionAudioSegments({
    segments: context.segments,
    track: withNestedTrackMix(context, subTrack),
    compositionItem: buildNestedWrapper(subItem, window, context.wrapper),
    subComp: nestedSubComp,
    fps: context.fps,
    audioEqStages: appendResolvedAudioEqSources(context.wrapperAudioEqStages, subTrack?.audioEq),
    audioPitchShiftSemitones: context.wrapperAudioPitchShiftSemitones,
    visited: nestedVisited,
  })
}

function buildNestedItemAudioSegment(params: {
  context: NestedExpansionContext
  subItem: VideoItem | AudioItem
  subTrack: TimelineTrack | undefined
  window: NestedItemWindow
  src: string
  fades: NestedItemFades
  speed: number
  volumeKeyframes?: VolumeKeyframe[]
}): AudioSegment {
  const { context, subItem, subTrack, window, src, fades, speed, volumeKeyframes } = params
  const mix = resolveNestedItemMix(context, subItem, subTrack)
  return {
    itemId: subItem.id,
    trackId: context.track.id,
    src,
    startFrame: window.effectiveStart,
    durationFrames: window.effectiveDuration,
    sourceStartFrame: window.effectiveSourceStart,
    sourceFps: mix.sourceFps,
    volume: mix.volume,
    trackVolume: mix.trackVolume,
    fadeInFrames: Math.max(0, fades.fadeInFrames - fades.hidden.start),
    fadeOutFrames: Math.max(0, fades.fadeOutFrames - fades.hidden.end),
    fadeInCurve: subItem.audioFadeInCurve ?? 0,
    fadeOutCurve: subItem.audioFadeOutCurve ?? 0,
    fadeInCurveX: subItem.audioFadeInCurveX ?? 0.52,
    fadeOutCurveX: subItem.audioFadeOutCurveX ?? 0.52,
    pitchShiftSemitones:
      context.wrapperAudioPitchShiftSemitones + getAudioPitchShiftSemitones(subItem),
    audioEqStages: appendResolvedAudioEqSources(
      context.wrapperAudioEqStages,
      subTrack?.audioEq,
      getAudioEqSettings(subItem),
    ),
    contentStartOffsetFrames: 0,
    contentEndOffsetFrames: 0,
    fadeInDelayFrames: 0,
    fadeOutLeadFrames: 0,
    clipFadeSpans: [
      buildClipFadeSpan({
        startFrame: 0,
        durationInFrames: window.effectiveDuration,
        cut: fades.hidden,
        fadeInFrames: fades.fadeInFrames,
        fadeOutFrames: fades.fadeOutFrames,
        fadeInCurve: subItem.audioFadeInCurve,
        fadeOutCurve: subItem.audioFadeOutCurve,
        fadeInCurveX: subItem.audioFadeInCurveX,
        fadeOutCurveX: subItem.audioFadeOutCurveX,
      }),
    ],
    speed,
    isReversed: subItem.isReversed === true,
    muted: mix.muted,
    type: subItem.type as 'video' | 'audio',
    audioCodec: getMediaAudioCodecById(subItem.mediaId),
    volumeKeyframes,
    itemFrom: window.effectiveStart,
  }
}

function appendNestedMediaSegment(
  context: NestedExpansionContext,
  subItem: TimelineItem,
  window: NestedItemWindow,
  subTrack: TimelineTrack | undefined,
): void {
  if (!isNestedMediaItem(subItem)) return

  const src = resolveNestedItemSource(subItem, context.linkedSubCompVideoIds)
  if (!src) return

  context.segments.push(
    buildNestedItemAudioSegment({
      context,
      subItem,
      subTrack,
      window,
      src,
      fades: resolveNestedFadeFrames(subItem, window, context.wrapper, context.fps),
      speed: (subItem.speed ?? 1) * context.wrapper.wrapperSpeed,
      volumeKeyframes: findNestedVolumeKeyframes(context.subComp, subItem.id),
    }),
  )
}

export function appendCompositionAudioSegments(params: AppendCompositionAudioSegmentsParams): void {
  const context = resolveNestedExpansionContext(params)

  for (const subItem of context.subComp.items) {
    const subTrack = context.subComp.tracks.find((candidate) => candidate.id === subItem.trackId)
    const window = mapNestedItemWindow(subItem, context.wrapper, context.fps)
    if (!window) continue

    if (isNestedCompositionItem(subItem)) {
      appendNestedComposition(context, subItem, window, subTrack)
      continue
    }

    appendNestedMediaSegment(context, subItem, window, subTrack)
  }
}

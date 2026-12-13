// SPDX-License-Identifier: MIT

import type { AudioItem, CompositionItem, TimelineItem, TimelineTrack } from '@/types/timeline'
import { isCompositionAudioItem } from '@/shared/utils/linked-media'
import {
  buildNestedWrapper,
  mapNestedItemWindow,
  resolveCompositionWrapper,
} from './nested-audio-timing'

const DUCKING_DEFAULT_ATTACK_SEC = 0.08

const DUCKING_DEFAULT_RELEASE_SEC = 0.25

export interface DuckingSource {
  itemId: string
  trackId: string
  /** Audible span on the timeline, in project frames. */
  startFrame: number
  endFrame: number
  /** Attenuation while audible, dB (negative). */
  duckDb: number
  attackFrames: number
  releaseFrames: number
  /** Restrict ducking to these tracks (default: every other track). */
  targetTrackIds?: string[]
}

type ResolveComposition = (
  id: string,
) => { tracks: TimelineTrack[]; items: TimelineItem[] } | undefined

/** Map one item to a duck source, or null when it cannot duck anything. */
function duckingSourceFromItem(
  item: TimelineItem,
  trackId: string,
  fps: number,
  /** Parent-timeline window, for items reached through a pre-composition. */
  window?: { startFrame: number; endFrame: number },
): DuckingSource | null {
  const ducking = item.audioDucking
  if (!ducking || !(ducking.duckOthersDb < 0)) return null
  const carriesAudio = item.type === 'audio' || (item.type === 'video' && !item.embeddedAudioMuted)
  if (!carriesAudio) return null
  return {
    itemId: item.id,
    trackId,
    startFrame: window?.startFrame ?? item.from,
    endFrame: window?.endFrame ?? item.from + item.durationInFrames,
    duckDb: ducking.duckOthersDb,
    attackFrames: (ducking.attackSec ?? DUCKING_DEFAULT_ATTACK_SEC) * fps,
    releaseFrames: (ducking.releaseSec ?? DUCKING_DEFAULT_RELEASE_SEC) * fps,
    ...(ducking.targetTrackIds ? { targetTrackIds: ducking.targetTrackIds } : {}),
  }
}

/**
 * Collect duck sources nested inside a pre-composition, in PARENT timeline frames.
 *
 * The mix expands nested composition audio, so a source living one level down is
 * audible; scanning only the root tracks would leave it audible but not ducking,
 * making the same arrangement sound different at root level and inside a
 * pre-comp. The window mapping is shared with `appendCompositionAudioSegments`
 * so the two cannot disagree about where a nested item sits.
 */
function collectNestedDuckingSources(
  compositionItem: CompositionItem | (AudioItem & { compositionId: string }),
  rootTrackId: string,
  fps: number,
  visited: ReadonlySet<string>,
  resolve: ResolveComposition,
): DuckingSource[] {
  if (visited.has(compositionItem.compositionId)) return []
  const subComp = resolve(compositionItem.compositionId)
  if (!subComp) return []

  const wrapper = resolveCompositionWrapper(compositionItem, fps)
  const nestedVisited = new Set(visited)
  nestedVisited.add(compositionItem.compositionId)

  const sources: DuckingSource[] = []
  for (const subItem of subComp.items) {
    const subTrack = subComp.tracks.find((candidate) => candidate.id === subItem.trackId)
    // Export mixes hidden nested tracks unless they are explicitly muted.
    if (subTrack?.muted === true) continue

    const window = mapNestedItemWindow(subItem, wrapper, fps)
    if (!window) continue

    // A composition-backed audio item can duck independently of its children.
    const source = duckingSourceFromItem(subItem, rootTrackId, fps, {
      startFrame: window.effectiveStart,
      endFrame: window.effectiveEnd,
    })
    if (source) sources.push(source)
    if (subItem.type === 'composition' || isCompositionAudioItem(subItem)) {
      sources.push(
        ...collectNestedDuckingSources(
          buildNestedWrapper(subItem, window, wrapper),
          rootTrackId,
          fps,
          nestedVisited,
          resolve,
        ),
      )
    }
  }
  return sources
}

/** Collect duck-source windows from composition items carrying `audioDucking`. */
export function buildDuckingSources(
  tracks: TimelineTrack[],
  fps: number,
  resolve: ResolveComposition,
): DuckingSource[] {
  const sources: DuckingSource[] = []
  for (const track of tracks) {
    if (track.visible === false || track.muted) continue
    for (const item of track.items ?? []) {
      const source = duckingSourceFromItem(item, track.id, fps)
      if (source) sources.push(source)
      if (item.type === 'composition' || isCompositionAudioItem(item)) {
        sources.push(...collectNestedDuckingSources(item, track.id, fps, new Set(), resolve))
      }
    }
  }
  return sources
}

/** Piecewise duck gain of one source at a timeline frame, in dB (0 = no duck). */
function duckingSourceGainDb(frame: number, source: DuckingSource): number {
  if (frame < source.startFrame || frame > source.endFrame + source.releaseFrames) return 0
  if (frame < source.startFrame + source.attackFrames) {
    const progress = (frame - source.startFrame) / source.attackFrames
    return source.duckDb * progress
  }
  if (frame <= source.endFrame) return source.duckDb
  const progress = (frame - source.endFrame) / source.releaseFrames
  return source.duckDb * (1 - progress)
}

// A merged segment keeps only its first item and track IDs. Losing either can
// duck a source with its own envelope or misroute a track-specific release.
export function canShareDuckingTarget(left: TimelineItem, right: TimelineItem): boolean {
  return left.trackId === right.trackId && !left.audioDucking && !right.audioDucking
}

export function ducksTarget(source: DuckingSource, itemId: string, trackId: string): boolean {
  return (
    source.itemId !== itemId && (!source.targetTrackIds || source.targetTrackIds.includes(trackId))
  )
}

export function duckingGainAtFrame(sources: readonly DuckingSource[], frame: number): number {
  let db = 0
  for (const source of sources) {
    db = Math.min(db, duckingSourceGainDb(frame, source))
  }
  return db === 0 ? 1 : Math.pow(10, db / 20)
}

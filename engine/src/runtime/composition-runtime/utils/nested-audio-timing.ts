// SPDX-License-Identifier: MIT

import type { AudioItem, CompositionItem, TimelineItem } from '@/types/timeline'
import { timelineToSourceFrames, sourceToTimelineFrames } from '../deps/timeline'

/** The wrapper composition item's timing, resolved once per expansion. */
export interface CompositionWrapperTiming {
  compFrom: number
  wrapperSpeed: number
  wrapperSourceFps: number
  sourceOffset: number
  wrapperSourceEnd: number
}

export function resolveCompositionWrapper(
  compositionItem: { from: number; durationInFrames: number } & Partial<{
    speed: number
    sourceFps: number
    sourceStart: number
    trimStart: number
    sourceEnd: number
  }>,
  fps: number,
): CompositionWrapperTiming {
  const wrapperSpeed = compositionItem.speed ?? 1
  const wrapperSourceFps = compositionItem.sourceFps ?? fps
  const sourceOffset = compositionItem.sourceStart ?? compositionItem.trimStart ?? 0
  return {
    compFrom: compositionItem.from,
    wrapperSpeed,
    wrapperSourceFps,
    sourceOffset,
    wrapperSourceEnd:
      compositionItem.sourceEnd ??
      sourceOffset +
        timelineToSourceFrames(
          compositionItem.durationInFrames,
          wrapperSpeed,
          fps,
          wrapperSourceFps,
        ),
  }
}

/** One nested item's visible window, expressed in PARENT timeline frames. */
export interface NestedItemWindow {
  overlapStart: number
  overlapEnd: number
  effectiveStart: number
  effectiveEnd: number
  effectiveDuration: number
  effectiveSourceStart: number
}

/**
 * Map a sub-composition item into parent-timeline coordinates, honouring the
 * wrapper's trim, speed and source fps. Returns null when the item falls
 * entirely outside the wrapper's visible source range.
 *
 * Shared on purpose. The audio mix and the ducking-source scan both have to
 * agree on where a nested item sits, and a second implementation is how they
 * would silently drift apart — a source could be expanded into the mix while
 * not being seen as a duck source, which is precisely the bug this fixes.
 */
export function mapNestedItemWindow(
  subItem: TimelineItem,
  wrapper: CompositionWrapperTiming,
  fps: number,
): NestedItemWindow | null {
  const { compFrom, wrapperSpeed, wrapperSourceFps, sourceOffset, wrapperSourceEnd } = wrapper
  const overlapStart = Math.max(subItem.from, sourceOffset)
  const overlapEnd = Math.min(subItem.from + subItem.durationInFrames, wrapperSourceEnd)
  if (overlapEnd <= overlapStart) return null

  const effectiveStart =
    compFrom +
    sourceToTimelineFrames(overlapStart - sourceOffset, wrapperSpeed, wrapperSourceFps, fps)
  const effectiveEnd =
    compFrom +
    sourceToTimelineFrames(overlapEnd - sourceOffset, wrapperSpeed, wrapperSourceFps, fps)
  const effectiveDuration = Math.max(1, effectiveEnd - effectiveStart)

  const baseSourceStart = subItem.sourceStart ?? subItem.trimStart ?? 0
  const effectiveSourceStart =
    baseSourceStart +
    timelineToSourceFrames(
      overlapStart - subItem.from,
      subItem.speed ?? 1,
      wrapperSourceFps,
      subItem.sourceFps ?? wrapperSourceFps,
    )

  return {
    overlapStart,
    overlapEnd,
    effectiveStart,
    effectiveEnd,
    effectiveDuration,
    effectiveSourceStart,
  }
}

/**
 * Rebuild a nested composition item as a wrapper expressed in PARENT coordinates.
 *
 * Shared with the duck-source scan for the same reason the window mapping is: the
 * `sourceEnd` remap in particular is easy to omit, and omitting it makes a
 * clipped intermediate composition report a different window on each side.
 */
export function buildNestedWrapper(
  subItem: TimelineItem,
  window: NestedItemWindow,
  wrapper: CompositionWrapperTiming,
): CompositionItem | (AudioItem & { compositionId: string }) {
  const { wrapperSpeed, wrapperSourceFps } = wrapper
  return {
    ...subItem,
    from: window.effectiveStart,
    durationInFrames: window.effectiveDuration,
    speed: (subItem.speed ?? 1) * wrapperSpeed,
    sourceStart: window.effectiveSourceStart,
    sourceFps: subItem.sourceFps ?? wrapperSourceFps,
    ...(subItem.sourceEnd !== undefined && {
      sourceEnd: Math.max(
        window.effectiveSourceStart + 1,
        subItem.sourceEnd -
          timelineToSourceFrames(
            subItem.from + subItem.durationInFrames - window.overlapEnd,
            subItem.speed ?? 1,
            wrapperSourceFps,
            subItem.sourceFps ?? wrapperSourceFps,
          ),
      ),
    }),
  } as CompositionItem | (AudioItem & { compositionId: string })
}

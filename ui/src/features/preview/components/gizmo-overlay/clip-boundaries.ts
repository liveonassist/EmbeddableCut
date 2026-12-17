// SPDX-License-Identifier: MIT

import type { TimelineItem } from '@/types/timeline'

const boundariesByItems = new WeakMap<readonly TimelineItem[], Float64Array>()

/** Every clip start and end, sorted, kept for as long as the items array is. */
function getClipBoundaries(items: readonly TimelineItem[]): Float64Array {
  let boundaries = boundariesByItems.get(items)
  if (!boundaries) {
    const frames = new Set<number>()
    for (const item of items) {
      frames.add(item.from)
      frames.add(item.from + item.durationInFrames)
    }
    boundaries = Float64Array.from(frames).sort()
    boundariesByItems.set(items, boundaries)
  }
  return boundaries
}

/** Whether moving the playhead between two frames crossed a clip's start or end. */
export function crossesClipBoundary(
  items: readonly TimelineItem[],
  previousFrame: number,
  frame: number,
): boolean {
  const boundaries = getClipBoundaries(items)
  const lo = Math.min(previousFrame, frame)
  const hi = Math.max(previousFrame, frame)
  let low = 0
  let high = boundaries.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (boundaries[mid]! <= lo) low = mid + 1
    else high = mid
  }
  return low < boundaries.length && boundaries[low]! <= hi
}

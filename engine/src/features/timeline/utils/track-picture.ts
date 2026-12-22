// SPDX-License-Identifier: MIT

import type { TimelineItem } from '@/types/timeline'

/** Whether an item is drawn itself, rather than heard or only acting on what's below it. */
function hasPicture(item: TimelineItem): boolean {
  if (item.type === 'shape') return !item.isMask
  return item.type !== 'audio' && item.type !== 'adjustment' && item.type !== 'controller'
}

/** What a track of `items` shows of its own at `frame`, if anything. */
export function findPictureAt(
  items: readonly TimelineItem[],
  frame: number,
): TimelineItem | undefined {
  return items.find(
    (item) => hasPicture(item) && frame >= item.from && frame < item.from + item.durationInFrames,
  )
}

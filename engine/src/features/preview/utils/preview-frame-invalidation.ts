import type { CompositionInputProps } from '@/types/export'
import {
  getDirectPropertyLinks,
  getPropertyExpressions,
  type ItemKeyframes,
} from '@/types/keyframe'
import type { TimelineItem } from '@/types/timeline'
import type { Transition } from '@/types/transition'
import { normalizeFrameRanges, type FrameRange } from '@/shared/utils/frame-invalidation'

function indexItemsById(items: readonly TimelineItem[]): Map<string, TimelineItem> {
  return new Map(items.map((item) => [item.id, item]))
}

function indexKeyframesByItemId(
  keyframes: ItemKeyframes[] | undefined,
): Map<string, ItemKeyframes> {
  if (!keyframes || keyframes.length === 0) return new Map()
  return new Map(keyframes.map((entry) => [entry.itemId, entry]))
}

function getItemFrameRange(item: TimelineItem | undefined): FrameRange | null {
  if (!item) return null
  const startFrame = Math.trunc(item.from)
  const endFrame = Math.trunc(item.from + item.durationInFrames)
  if (!Number.isFinite(startFrame) || !Number.isFinite(endFrame) || endFrame <= startFrame) {
    return null
  }
  return { startFrame, endFrame }
}

/**
 * Adds the items a changed one moves or drives: its transform children, the
 * followers of its property links, and every item with an expression, which can
 * read any item.
 */
function addDependentItemIds(
  changedItemIds: Set<string>,
  items: readonly TimelineItem[],
  keyframes: readonly ItemKeyframes[],
): void {
  if (changedItemIds.size === 0) return
  const dependentsBySourceId = new Map<string, string[]>()
  const addDependent = (sourceId: string, itemId: string) => {
    const dependents = dependentsBySourceId.get(sourceId)
    if (dependents) dependents.push(itemId)
    else dependentsBySourceId.set(sourceId, [itemId])
  }

  for (const item of items) {
    const parentId = item.transformParent?.parentItemId
    if (parentId) addDependent(parentId, item.id)
  }
  for (const entry of keyframes) {
    for (const link of getDirectPropertyLinks(entry)) {
      if (link.enabled) addDependent(link.sourceItemId, entry.itemId)
    }
    if (getPropertyExpressions(entry).some((expression) => expression.enabled)) {
      changedItemIds.add(entry.itemId)
    }
  }

  // A Set visits what's added while it's iterated, so this follows whole chains.
  for (const itemId of changedItemIds) {
    for (const dependentId of dependentsBySourceId.get(itemId) ?? []) {
      changedItemIds.add(dependentId)
    }
  }
}

export function collectVisualInvalidationRanges({
  previousTracks,
  nextTracks,
  ...rest
}: {
  previousTracks: CompositionInputProps['tracks']
  nextTracks: CompositionInputProps['tracks']
  previousKeyframes?: ItemKeyframes[]
  nextKeyframes?: ItemKeyframes[]
  transitions?: readonly Transition[]
}): FrameRange[] {
  if (previousTracks === nextTracks && rest.previousKeyframes === rest.nextKeyframes) {
    return []
  }
  return collectItemInvalidationRanges({
    previousItems: previousTracks.flatMap((track) => track.items as TimelineItem[]),
    nextItems: nextTracks.flatMap((track) => track.items as TimelineItem[]),
    ...rest,
  })
}

/** The frames that show an item differently between two states of a timeline. */
export function collectItemInvalidationRanges({
  previousItems,
  nextItems,
  previousKeyframes,
  nextKeyframes,
  transitions = [],
}: {
  previousItems: readonly TimelineItem[]
  nextItems: readonly TimelineItem[]
  previousKeyframes?: ItemKeyframes[]
  nextKeyframes?: ItemKeyframes[]
  transitions?: readonly Transition[]
}): FrameRange[] {
  const previousItemsById = indexItemsById(previousItems)
  const nextItemsById = indexItemsById(nextItems)
  const previousKeyframesByItemId = indexKeyframesByItemId(previousKeyframes)
  const nextKeyframesByItemId = indexKeyframesByItemId(nextKeyframes)
  const changedItemIds = new Set<string>()

  for (const [itemId, previousItem] of previousItemsById) {
    if (nextItemsById.get(itemId) !== previousItem) {
      changedItemIds.add(itemId)
    }
  }
  for (const [itemId, nextItem] of nextItemsById) {
    if (previousItemsById.get(itemId) !== nextItem) {
      changedItemIds.add(itemId)
    }
  }
  for (const [itemId, previousKeyframe] of previousKeyframesByItemId) {
    if (nextKeyframesByItemId.get(itemId) !== previousKeyframe) {
      changedItemIds.add(itemId)
    }
  }
  for (const [itemId, nextKeyframe] of nextKeyframesByItemId) {
    if (previousKeyframesByItemId.get(itemId) !== nextKeyframe) {
      changedItemIds.add(itemId)
    }
  }

  addDependentItemIds(changedItemIds, nextItems, nextKeyframes ?? [])

  const ranges: FrameRange[] = []
  for (const itemId of changedItemIds) {
    const previousRange = getItemFrameRange(previousItemsById.get(itemId))
    if (previousRange) {
      ranges.push(previousRange)
    }
    const nextRange = getItemFrameRange(nextItemsById.get(itemId))
    if (nextRange) {
      ranges.push(nextRange)
    }
  }

  // Around a cut, a transition shows each clip past its own end.
  for (const transition of transitions) {
    if (!changedItemIds.has(transition.leftClipId) && !changedItemIds.has(transition.rightClipId)) {
      continue
    }
    for (const itemsById of [previousItemsById, nextItemsById]) {
      const cut = itemsById.get(transition.rightClipId)?.from
      if (cut === undefined) continue
      ranges.push({
        startFrame: cut - transition.durationInFrames,
        endFrame: cut + transition.durationInFrames,
      })
    }
  }

  return normalizeFrameRanges(ranges)
}

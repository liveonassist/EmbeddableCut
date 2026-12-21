import type { TimelineItem } from '@/types/timeline'
import { splitTimelineItem, useItemsStore } from '../items-store'
import { useTransitionsStore } from '../transitions-store'

export interface SplitResultEntry {
  originalId: string
  originalLinkedGroupId: string | undefined
  result: {
    leftItem: TimelineItem
    rightItem: TimelineItem
  }
}

export function remapTransitionsAfterSplit(splitResults: SplitResultEntry[]): void {
  if (splitResults.length === 0) {
    return
  }

  const splitRightByOriginalId = new Map(
    splitResults.map((entry) => [entry.originalId, entry.result.rightItem.id]),
  )

  // The piece at a clip's end may itself have been split since.
  const getLastPieceId = (id: string): string => {
    let lastId = id
    for (let next = splitRightByOriginalId.get(id); next; next = splitRightByOriginalId.get(next)) {
      lastId = next
    }
    return lastId
  }

  const updatedTransitions = useTransitionsStore.getState().transitions.map((transition) => {
    const leftClipId = getLastPieceId(transition.leftClipId)
    return leftClipId === transition.leftClipId ? transition : { ...transition, leftClipId }
  })

  useTransitionsStore.getState().setTransitions(updatedTransitions)
}

/** Splits each of `items` that runs through `splitFrame`, writing nothing. */
export function splitEach(items: TimelineItem[], splitFrame: number): SplitResultEntry[] {
  return items.flatMap((item) => {
    const result = splitTimelineItem(item, splitFrame)
    return result
      ? [{ originalId: item.id, originalLinkedGroupId: item.linkedGroupId, result }]
      : []
  })
}

/**
 * `items` with the halves of the split clips that were linked to each other
 * still linked, each side of the cut to its own. A clip split without the
 * others in its group leaves it.
 */
function relinkSplitHalves(
  items: TimelineItem[],
  splitResults: SplitResultEntry[],
): TimelineItem[] {
  const linkedSplitResults = splitResults.filter((entry) => !!entry.originalLinkedGroupId)
  if (linkedSplitResults.length === 0) {
    return items
  }

  const leftLinkedGroupId = linkedSplitResults.length > 1 ? crypto.randomUUID() : undefined
  const rightLinkedGroupId = linkedSplitResults.length > 1 ? crypto.randomUUID() : undefined
  const linkedGroupIdByHalfId = new Map(
    linkedSplitResults.flatMap(({ result }) => [
      [result.leftItem.id, leftLinkedGroupId],
      [result.rightItem.id, rightLinkedGroupId],
    ]),
  )

  return items.map((item) =>
    linkedGroupIdByHalfId.has(item.id)
      ? { ...item, linkedGroupId: linkedGroupIdByHalfId.get(item.id) }
      : item,
  )
}

/** Both halves of every split, linked as {@link relinkSplitHalves} links them. */
export function getRelinkedHalves(splitResults: SplitResultEntry[]): TimelineItem[] {
  return relinkSplitHalves(getHalves(splitResults), splitResults)
}

export function getHalves(splitResults: SplitResultEntry[]): TimelineItem[] {
  return splitResults.flatMap(({ result }) => [result.leftItem, result.rightItem])
}

/**
 * Writes the pieces of split clips to the store at once: a piece with an id
 * the store has replaces that item, and new ones follow every item, in order.
 */
export function writeSplitPieces(
  pieceById: ReadonlyMap<string, TimelineItem>,
  removedIds: ReadonlySet<string> = new Set(),
): void {
  const { items, itemById, setItems } = useItemsStore.getState()
  setItems([
    ...items
      .filter((item) => !removedIds.has(item.id))
      .map((item) => pieceById.get(item.id) ?? item),
    ...[...pieceById.values()].filter((piece) => !itemById[piece.id]),
  ])
}

export function applySplitBookkeeping(splitResults: SplitResultEntry[]): void {
  if (splitResults.length === 0) {
    return
  }

  remapTransitionsAfterSplit(splitResults)
  const { items, setItems } = useItemsStore.getState()
  setItems(relinkSplitHalves(items, splitResults))
}

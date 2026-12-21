import type { TimelineItem } from '@/types/timeline'
import { toast } from '@/shared/notifications'
import { useItemsStore } from '../../items-store'
import { useTransitionsStore } from '../../transitions-store'
import { useTimelineSettingsStore } from '../../timeline-settings-store'
import { useSelectionStore } from '@/shared/state/selection'
import { execute, applyTransitionRepairs } from '../shared'
import { getLinkedItemsForEdit } from '../linked-edit'
import { getUniqueLinkedItemAnchorIds } from '../../../utils/linked-items'
import { repairTransitions } from '../../../utils/transition-auto-repair'
import {
  applySplitBookkeeping,
  getHalves,
  getRelinkedHalves,
  remapTransitionsAfterSplit,
  splitEach,
  writeSplitPieces,
  type SplitResultEntry,
} from '../split-bookkeeping'
import { isLinkedSelectionEnabled, isInTransitionOverlap } from './shared'
import { emitUiSound } from '@/shared/ui/ui-sound'

export function splitItem(
  id: string,
  splitFrame: number,
): { leftItem: TimelineItem; rightItem: TimelineItem } | null {
  const items = useItemsStore.getState().items
  const itemsToSplit = getLinkedItemsForEdit(items, id, isLinkedSelectionEnabled())

  for (const item of itemsToSplit) {
    // Bounds check first — out-of-range splits are a silent no-op (handled by _splitItem),
    // must not fall through to transition zone check which would false-positive.
    if (splitFrame <= item.from || splitFrame >= item.from + item.durationInFrames) {
      return null
    }
    const relativeFrame = splitFrame - item.from
    if (isInTransitionOverlap(item.id, relativeFrame, item.durationInFrames)) {
      toast.warning('Cannot split inside a transition zone')
      emitUiSound('error')
      return null
    }
  }

  const result = execute(
    'SPLIT_ITEM',
    () => {
      const itemsStore = useItemsStore.getState()
      const splitResults = itemsToSplit
        .map((item) => ({
          originalId: item.id,
          originalLinkedGroupId: item.linkedGroupId,
          result: itemsStore._splitItem(item.id, splitFrame),
        }))
        .filter((entry): entry is SplitResultEntry => entry.result !== null)

      const anchorResult = splitResults.find((entry) => entry.originalId === id)?.result ?? null
      if (!anchorResult) return null

      applySplitBookkeeping(splitResults)

      // Keep selection anchored to the split clip for immediate downstream
      // adjacency/transition detection across all split entry points.
      useSelectionStore
        .getState()
        .selectItems(splitResults.map((entry) => entry.result.leftItem.id))

      useTimelineSettingsStore.getState().markDirty()
      return anchorResult
    },
    { id, splitFrame },
  )

  if (result) emitUiSound('confirm')
  return result
}

/**
 * Splits clips, each with what's linked to it, writing all their pieces to the
 * store at once on `commit`. It only writes sooner where the store has to be
 * up to date: for a cut that changes a transition, or to look up what's linked
 * to a clip the earlier pieces may count as linked to.
 */
export function createSplitBatch() {
  const pieceById = new Map<string, TimelineItem>()
  const getClip = (id: string) => pieceById.get(id) ?? useItemsStore.getState().itemById[id]

  const commit = () => {
    if (pieceById.size === 0) return
    writeSplitPieces(pieceById)
    pieceById.clear()
  }

  const getIdsToSplit = (anchorId: string): string[] => {
    const read = () =>
      getLinkedItemsForEdit(useItemsStore.getState().items, anchorId, isLinkedSelectionEnabled())
    const linkedItems = read()
    const anchor = getClip(anchorId)
    const mayHaveChanged =
      linkedItems.some((item) => pieceById.has(item.id)) ||
      // Clips without a group are linked by being in the same place.
      [...pieceById.values()].some(
        (piece) =>
          piece.from === anchor?.from && piece.durationInFrames === anchor.durationInFrames,
      )
    if (mayHaveChanged) commit()
    return (mayHaveChanged ? read() : linkedItems).map((item) => item.id)
  }

  const changesTransition = (splitIds: ReadonlySet<string>): boolean =>
    useTransitionsStore.getState().transitions.some((transition) => {
      if (splitIds.has(transition.leftClipId)) return true
      if (!splitIds.has(transition.rightClipId)) return false
      const clips = [getClip(transition.leftClipId), getClip(transition.rightClipId)]
      const { valid } = repairTransitions(
        [transition.rightClipId],
        clips.filter((clip) => clip !== undefined),
        [transition],
        undefined,
        useTimelineSettingsStore.getState().fps,
      )
      return valid.length === 0
    })

  /**
   * Splits a clip and what's linked to it at each of `splitFrames` where all of
   * them can be. The frames go from last to first, so each clip's id stays with
   * its first piece.
   *
   * @returns what each cut made, in the order they were cut.
   */
  const splitAtFrames = (anchorId: string, splitFrames: number[]): SplitResultEntry[][] => {
    const cuts: SplitResultEntry[][] = []
    const ids = getIdsToSplit(anchorId)
    const splitIds = new Set(ids)

    for (const frame of splitFrames) {
      const clips = ids.flatMap((id) => getClip(id) ?? [])
      const canSplitFrame =
        clips.length === ids.length &&
        clips.every(
          (clip) =>
            frame > clip.from &&
            frame < clip.from + clip.durationInFrames &&
            !isInTransitionOverlap(clip.id, frame - clip.from, clip.durationInFrames),
        )
      if (!canSplitFrame) continue

      const splitResults = splitEach(clips, frame)
      const areAllSplit = splitResults.length === clips.length
      const halves = areAllSplit ? getRelinkedHalves(splitResults) : getHalves(splitResults)
      for (const half of halves) pieceById.set(half.id, half)
      if (!areAllSplit) continue
      cuts.push(splitResults)

      if (!changesTransition(splitIds)) continue
      commit()
      remapTransitionsAfterSplit(splitResults)
      for (const { result } of splitResults) {
        applyTransitionRepairs([result.leftItem.id, result.rightItem.id])
      }
    }

    return cuts
  }

  return { splitAtFrames, commit }
}

/**
 * Split every item crossing a timeline frame in a single undo operation.
 * Used by playhead-based "split across all tracks" shortcuts.
 */
export function splitAllItemsAtFrame(splitFrame: number): number {
  const items = useItemsStore.getState().items
  const overlappingItemIds = items
    .filter((item) => splitFrame > item.from && splitFrame < item.from + item.durationInFrames)
    .map((item) => item.id)
  const anchorIds = getUniqueLinkedItemAnchorIds(items, overlappingItemIds)

  if (anchorIds.length === 0) return 0

  let splitCount = 0

  execute(
    'SPLIT_ALL_ITEMS_AT_FRAME',
    () => {
      const pieceById = new Map<string, TimelineItem>()
      const splitResults: SplitResultEntry[] = []
      let splitIds: string[] = []

      for (const anchorId of anchorIds) {
        const itemsToSplit = getLinkedItemsForEdit(
          items,
          anchorId,
          isLinkedSelectionEnabled(),
        ).filter((item) => !pieceById.has(item.id))
        if (itemsToSplit.length === 0) continue

        let blockedByTransition = false
        const canSplitGroup = itemsToSplit.every((item) => {
          if (splitFrame <= item.from || splitFrame >= item.from + item.durationInFrames) {
            return false
          }

          const relativeFrame = splitFrame - item.from
          if (isInTransitionOverlap(item.id, relativeFrame, item.durationInFrames)) {
            blockedByTransition = true
            return false
          }

          return true
        })

        if (!canSplitGroup) {
          if (blockedByTransition) {
            toast.warning('Cannot split inside a transition zone')
            emitUiSound('error')
          }
          continue
        }

        const groupResults = splitEach(itemsToSplit, splitFrame)
        const isAnchorSplit = groupResults.some((entry) => entry.originalId === anchorId)
        const halves = isAnchorSplit ? getRelinkedHalves(groupResults) : getHalves(groupResults)
        for (const half of halves) pieceById.set(half.id, half)
        if (!isAnchorSplit) continue

        splitResults.push(...groupResults)
        splitIds = groupResults.map((entry) => entry.originalId)
        splitCount += 1
      }

      if (pieceById.size > 0) writeSplitPieces(pieceById)
      if (splitCount > 0) {
        remapTransitionsAfterSplit(splitResults)
        useSelectionStore.getState().selectItems(splitIds)
        useTimelineSettingsStore.getState().markDirty()
      }
    },
    { ids: anchorIds, splitFrame },
  )

  if (splitCount > 0) emitUiSound('confirm')
  return splitCount
}

/**
 * Split a clip at multiple frames in one undo operation.
 * Frames must be in absolute timeline space.
 * Splits from last to first so the original item ID stays valid.
 * Clears fadeIn/fadeOut on inner cuts so only the outermost edges keep fades.
 */
export function splitItemAtFrames(id: string, splitFrames: number[]): number {
  if (splitFrames.length === 0) return 0

  const sorted = [...splitFrames].sort((a, b) => b - a)
  let splitCount = 0

  execute(
    'SPLIT_ITEM_MULTI',
    () => {
      if (!useItemsStore.getState().itemById[id]) return

      const batch = createSplitBatch()
      const cuts = batch.splitAtFrames(id, sorted)
      batch.commit()
      splitCount = cuts.length

      // Clear fades on inner split edges:
      // - Every right piece gets fadeIn cleared (it's an inner cut, not the clip's original start)
      // - Every right piece except the last (outermost) gets fadeOut cleared
      // - The left piece (original ID) gets fadeOut cleared (its right edge is an inner cut)
      if (splitCount > 0) {
        const fadesById = new Map<string, { fadeIn?: number; fadeOut?: number }>()
        cuts.forEach((cut, index) => {
          for (const { originalId, result } of cut) {
            fadesById.set(originalId, { fadeOut: 0 })
            fadesById.set(
              result.rightItem.id,
              index === 0 ? { fadeIn: 0 } : { fadeIn: 0, fadeOut: 0 },
            )
          }
        })
        const { items, setItems } = useItemsStore.getState()
        setItems(
          items.map((item) => {
            const fades = fadesById.get(item.id)
            return fades ? { ...item, ...fades } : item
          }),
        )
      }

      useTimelineSettingsStore.getState().markDirty()
    },
    { id, splitFrames: sorted },
  )

  return splitCount
}

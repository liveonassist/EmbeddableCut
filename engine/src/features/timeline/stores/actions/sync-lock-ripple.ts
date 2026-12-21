import { useItemsStore } from '../items-store'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import { isTrackSyncLockEnabled } from '../../utils/track-sync-lock'
import type { PreviewItemUpdate } from '../../utils/item-edit-preview'
import {
  applySplitBookkeeping,
  getRelinkedHalves,
  remapTransitionsAfterSplit,
  splitEach,
  writeSplitPieces,
  type SplitResultEntry,
} from './split-bookkeeping'

export interface RipplePropagationResult {
  affectedIds: string[]
  removedIds: string[]
}

interface TimeInterval {
  start: number
  end: number
}

interface PreviewTrackItemState {
  id: string
  trackId: string
  from: number
  durationInFrames: number
}

function uniqueIds(ids: string[]): string[] {
  return Array.from(new Set(ids))
}

function normalizeIntervals(intervals: TimeInterval[]): TimeInterval[] {
  const sorted = intervals
    .map((interval) => ({
      start: Math.max(0, Math.round(interval.start)),
      end: Math.max(0, Math.round(interval.end)),
    }))
    .filter((interval) => interval.end > interval.start)
    .sort((left, right) => left.start - right.start)

  if (sorted.length === 0) {
    return []
  }

  const merged: TimeInterval[] = [sorted[0]!]
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index]!
    const previous = merged[merged.length - 1]!
    if (current.start <= previous.end) {
      previous.end = Math.max(previous.end, current.end)
      continue
    }
    merged.push({ ...current })
  }

  return merged
}

function getCandidateTrackIdsFromState(
  items: TimelineItem[],
  tracks: TimelineTrack[],
  editedTrackIds: Set<string>,
): string[] {
  const trackIds = new Set<string>()

  for (const track of tracks) {
    if (!editedTrackIds.has(track.id) && isTrackSyncLockEnabled(track)) {
      trackIds.add(track.id)
    }
  }

  for (const item of items) {
    if (editedTrackIds.has(item.trackId)) continue
    if (trackIds.has(item.trackId)) continue

    const track = tracks.find((candidate) => candidate.id === item.trackId)
    if (isTrackSyncLockEnabled(track)) {
      trackIds.add(item.trackId)
    }
  }

  return [...trackIds]
}

function getCandidateTrackIds(editedTrackIds: Set<string>): string[] {
  const { items, tracks } = useItemsStore.getState()
  return getCandidateTrackIdsFromState(items, tracks, editedTrackIds)
}

function toPreviewTrackState(item: TimelineItem): PreviewTrackItemState {
  return {
    id: item.id,
    trackId: item.trackId,
    from: item.from,
    durationInFrames: item.durationInFrames,
  }
}

function setPreviewUpdate(
  updatesById: Map<string, PreviewItemUpdate>,
  itemId: string,
  updates: Omit<PreviewItemUpdate, 'id'>,
): void {
  updatesById.set(itemId, {
    ...(updatesById.get(itemId) ?? { id: itemId }),
    ...updates,
  })
}

function splitItemWithBookkeeping(
  itemId: string,
  splitFrame: number,
): { leftItem: TimelineItem; rightItem: TimelineItem } | null {
  const current = useItemsStore.getState().itemById[itemId]
  if (!current) {
    return null
  }

  const result = useItemsStore.getState()._splitItem(itemId, splitFrame)
  if (!result) {
    return null
  }

  applySplitBookkeeping([
    {
      originalId: current.id,
      originalLinkedGroupId: current.linkedGroupId,
      result,
    },
  ])

  return result
}

function buildRemovedIntervalPreviewUpdatesForTrack(
  trackItems: TimelineItem[],
  intervals: TimeInterval[],
): PreviewItemUpdate[] {
  let previewItems = trackItems
    .map(toPreviewTrackState)
    .sort((left, right) => left.from - right.from)
  const updatesById = new Map<string, PreviewItemUpdate>()

  let removedFrames = 0
  for (const interval of normalizeIntervals(intervals)) {
    const currentInterval = {
      start: interval.start - removedFrames,
      end: interval.end - removedFrames,
    }
    const intervalLength = currentInterval.end - currentInterval.start
    if (intervalLength <= 0) continue

    const nextPreviewItems: PreviewTrackItemState[] = []
    for (const item of previewItems) {
      const itemEnd = item.from + item.durationInFrames
      if (itemEnd <= currentInterval.start) {
        nextPreviewItems.push(item)
        continue
      }

      if (item.from >= currentInterval.end) {
        const updated = {
          ...item,
          from: Math.max(0, item.from - intervalLength),
        }
        nextPreviewItems.push(updated)
        setPreviewUpdate(updatesById, item.id, { from: updated.from })
        continue
      }

      const startsBeforeInterval = item.from < currentInterval.start
      const endsAfterInterval = itemEnd > currentInterval.end

      if (!startsBeforeInterval && !endsAfterInterval) {
        setPreviewUpdate(updatesById, item.id, { hidden: true })
        continue
      }

      if (startsBeforeInterval && endsAfterInterval) {
        const updated = {
          ...item,
          durationInFrames: Math.max(1, item.durationInFrames - intervalLength),
        }
        nextPreviewItems.push(updated)
        setPreviewUpdate(updatesById, item.id, {
          durationInFrames: updated.durationInFrames,
        })
        continue
      }

      if (startsBeforeInterval) {
        const updated = {
          ...item,
          durationInFrames: Math.max(1, currentInterval.start - item.from),
        }
        nextPreviewItems.push(updated)
        setPreviewUpdate(updatesById, item.id, {
          durationInFrames: updated.durationInFrames,
        })
        continue
      }

      const updated = {
        ...item,
        from: currentInterval.start,
        durationInFrames: Math.max(1, itemEnd - currentInterval.end),
      }
      nextPreviewItems.push(updated)
      setPreviewUpdate(updatesById, item.id, {
        from: updated.from,
        durationInFrames: updated.durationInFrames,
      })
    }

    previewItems = nextPreviewItems.sort((left, right) => left.from - right.from)
    removedFrames += intervalLength
  }

  return [...updatesById.values()]
}

function buildInsertedGapPreviewUpdatesForTrack(
  trackItems: TimelineItem[],
  cutFrame: number,
  amount: number,
): PreviewItemUpdate[] {
  const updatesById = new Map<string, PreviewItemUpdate>()
  for (const item of trackItems) {
    const itemEnd = item.from + item.durationInFrames
    if (itemEnd <= cutFrame) {
      continue
    }

    if (item.from >= cutFrame) {
      setPreviewUpdate(updatesById, item.id, {
        from: item.from + amount,
      })
      continue
    }

    setPreviewUpdate(updatesById, item.id, {
      durationInFrames: item.durationInFrames + amount,
    })
  }

  return [...updatesById.values()]
}

export function buildRemovedIntervalPreviewUpdatesForSyncLockedTracks(params: {
  items: TimelineItem[]
  tracks: TimelineTrack[]
  editedTrackIds: Set<string>
  intervals: TimeInterval[]
}): PreviewItemUpdate[] {
  const intervals = normalizeIntervals(params.intervals)
  if (intervals.length === 0) {
    return []
  }

  const candidateTrackIds = getCandidateTrackIdsFromState(
    params.items,
    params.tracks,
    params.editedTrackIds,
  )

  return candidateTrackIds.flatMap((trackId) =>
    buildRemovedIntervalPreviewUpdatesForTrack(
      params.items.filter((item) => item.trackId === trackId),
      intervals,
    ),
  )
}

export function buildInsertedGapPreviewUpdatesForSyncLockedTracks(params: {
  items: TimelineItem[]
  tracks: TimelineTrack[]
  editedTrackIds: Set<string>
  cutFrame: number
  amount: number
}): PreviewItemUpdate[] {
  const cutFrame = Math.max(0, Math.round(params.cutFrame))
  const amount = Math.max(0, Math.round(params.amount))
  if (amount === 0) {
    return []
  }

  const candidateTrackIds = getCandidateTrackIdsFromState(
    params.items,
    params.tracks,
    params.editedTrackIds,
  )

  return candidateTrackIds.flatMap((trackId) =>
    buildInsertedGapPreviewUpdatesForTrack(
      params.items.filter((item) => item.trackId === trackId),
      cutFrame,
      amount,
    ),
  )
}

function shiftTrackItems(
  trackId: string,
  predicate: (item: TimelineItem) => boolean,
  delta: number,
): string[] {
  if (delta === 0) {
    return []
  }

  const store = useItemsStore.getState()
  const updates = useItemsStore
    .getState()
    .items.filter((item) => item.trackId === trackId && predicate(item))
    .map((item) => ({
      id: item.id,
      from: Math.max(0, item.from + delta),
    }))

  if (updates.length > 0) {
    store._moveItems(updates)
  }

  return updates.map((update) => update.id)
}

/** How many of `sorted` are at most `value`. */
export function countUpTo(sorted: readonly number[], value: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (sorted[middle]! <= value) low = middle + 1
    else high = middle
  }
  return low
}

interface RemovedIntervalEdit extends RipplePropagationResult {
  /** The items left on the tracks, new pieces included, where they end up. */
  pieceById: Map<string, TimelineItem>
  splitResults: SplitResultEntry[]
}

/**
 * Cuts `intervals`, sorted and apart, out of one track and closes the gaps.
 * Every cut is made at the frame it was asked for, before anything moves, and
 * each piece then moves once, by the length of all the intervals ahead of it.
 */
function removeIntervalsFromTrack(
  trackItems: TimelineItem[],
  intervals: TimeInterval[],
  { pieceById, splitResults, affectedIds, removedIds }: RemovedIntervalEdit,
): void {
  const intervalEnds = intervals.map((interval) => interval.end)
  const removedFramesBefore = [0]
  for (const { start, end } of intervals) {
    removedFramesBefore.push(removedFramesBefore.at(-1)! + end - start)
  }
  const overlappingByInterval = intervals.map((): TimelineItem[] => [])

  const place = (item: TimelineItem) => {
    const index = countUpTo(intervalEnds, item.from)
    const next = intervals[index]
    const shift = removedFramesBefore[index]!
    if (next && item.from + item.durationInFrames > next.start) {
      overlappingByInterval[index]!.push(item)
      // Holds a new piece's place among them until it's cut.
      pieceById.set(item.id, item)
    } else {
      pieceById.set(item.id, shift > 0 ? { ...item, from: item.from - shift } : item)
    }
  }
  const split = (item: TimelineItem, frame: number) => {
    const splitResult = splitEach([item], frame)
    splitResults.push(...splitResult)
    const [leftItem, rightItem] = getRelinkedHalves(splitResult)
    return { leftItem: leftItem!, rightItem: rightItem! }
  }

  trackItems.forEach(place)

  intervals.forEach(({ start, end }, index) => {
    const overlapping = overlappingByInterval[index]!.sort((left, right) => left.from - right.from)
    for (const item of overlapping) {
      const endsAfter = item.from + item.durationInFrames > end
      let covered = item
      if (item.from < start) {
        const { leftItem, rightItem } = split(item, start)
        affectedIds.push(leftItem.id)
        place(leftItem)
        covered = rightItem
        if (endsAfter) affectedIds.push(rightItem.id)
      }
      if (endsAfter) {
        const { leftItem, rightItem } = split(covered, end)
        affectedIds.push(rightItem.id)
        place(rightItem)
        covered = leftItem
      }
      removedIds.push(covered.id)
      pieceById.delete(covered.id)
    }

    // The later intervals move only these and pieces listed as they were cut.
    if (index === 0) {
      affectedIds.push(...trackItems.filter((item) => item.from >= end).map((item) => item.id))
    }
  })
}

export function propagateRemovedIntervalsToSyncLockedTracks(params: {
  editedTrackIds: Set<string>
  intervals: TimeInterval[]
}): RipplePropagationResult {
  const intervals = normalizeIntervals(params.intervals)
  if (intervals.length === 0) {
    return { affectedIds: [], removedIds: [] }
  }

  const edit: RemovedIntervalEdit = {
    pieceById: new Map(),
    splitResults: [],
    affectedIds: [],
    removedIds: [],
  }
  const { itemsByTrackId } = useItemsStore.getState()
  for (const trackId of getCandidateTrackIds(params.editedTrackIds)) {
    removeIntervalsFromTrack(itemsByTrackId[trackId] ?? [], intervals, edit)
  }

  writeSplitPieces(edit.pieceById, new Set(edit.removedIds))
  remapTransitionsAfterSplit(edit.splitResults)

  return {
    affectedIds: uniqueIds(edit.affectedIds),
    removedIds: uniqueIds(edit.removedIds),
  }
}

export function propagateInsertedGapToSyncLockedTracks(params: {
  editedTrackIds: Set<string>
  cutFrame: number
  amount: number
}): RipplePropagationResult {
  const cutFrame = Math.max(0, Math.round(params.cutFrame))
  const amount = Math.max(0, Math.round(params.amount))
  if (amount === 0) {
    return { affectedIds: [], removedIds: [] }
  }

  const candidateTrackIds = getCandidateTrackIds(params.editedTrackIds)
  const affectedIds: string[] = []

  for (const trackId of candidateTrackIds) {
    const straddledItems = useItemsStore
      .getState()
      .items.filter(
        (item) =>
          item.trackId === trackId &&
          item.from < cutFrame &&
          item.from + item.durationInFrames > cutFrame,
      )
      .sort((left, right) => left.from - right.from)

    for (const straddledItem of straddledItems) {
      const current = useItemsStore.getState().itemById[straddledItem.id]
      if (!current || current.trackId !== trackId) continue
      const splitResult = splitItemWithBookkeeping(current.id, cutFrame)
      if (!splitResult) continue
      affectedIds.push(splitResult.leftItem.id, splitResult.rightItem.id)
    }

    affectedIds.push(...shiftTrackItems(trackId, (item) => item.from >= cutFrame, amount))
  }

  return {
    affectedIds: uniqueIds(affectedIds),
    removedIds: [],
  }
}

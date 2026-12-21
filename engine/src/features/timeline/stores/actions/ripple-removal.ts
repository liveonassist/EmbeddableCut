// SPDX-License-Identifier: MIT

/**
 * Ripple removal: takes items off the timeline and closes the gaps they leave.
 * A plan says what goes and what moves; applying it writes the stores, inside
 * the caller's command.
 */

import type { TimelineItem } from '@/types/timeline'
import { useEditorStore } from '@/shared/state/editor'
import { useItemsStore } from '../items-store'
import { useTransitionsStore } from '../transitions-store'
import { useKeyframesStore } from '../keyframes-store'
import { isTrackSyncLockEnabled } from '../../utils/track-sync-lock'
import { applyTransitionRepairs } from './shared'
import { expandIdsWithLinkedItems } from './linked-edit'
import { countUpTo, propagateRemovedIntervalsToSyncLockedTracks } from './sync-lock-ripple'

export interface RippleRemovalPlan {
  /** What was asked for with its linked items and captions, then what the ripple covers. */
  removeIds: string[]
  /** Every item the ripple moves, those it then covers included. */
  shiftedIds: string[]
  moves: Array<{ id: string; from: number }>
  editedTrackIds: Set<string>
  removedIntervals: Array<{ start: number; end: number }>
}

function groupByTrack<T extends { trackId: string }>(items: readonly T[]): Map<string, T[]> {
  const byTrack = new Map<string, T[]>()
  for (const item of items) {
    const trackItems = byTrack.get(item.trackId)
    if (trackItems) trackItems.push(item)
    else byTrack.set(item.trackId, [item])
  }
  return byTrack
}

/** Per track, how far an item starting at a frame moves: the length of the removed items over by then. */
function createShiftLookup(
  removedItems: readonly TimelineItem[],
): (trackId: string, from: number) => number {
  const shiftsByTrack = new Map(
    [...groupByTrack(removedItems)].map(([trackId, trackItems]) => {
      const ends = trackItems
        .map((item) => ({ end: item.from + item.durationInFrames, length: item.durationInFrames }))
        .sort((left, right) => left.end - right.end)
      const shifts = [0]
      for (const { length } of ends) shifts.push(shifts.at(-1)! + length)
      return [trackId, { ends: ends.map(({ end }) => end), shifts }]
    }),
  )
  return (trackId, from) => {
    const track = shiftsByTrack.get(trackId)
    return track ? track.shifts[countUpTo(track.ends, from)]! : 0
  }
}

/** `expandIdsWithLinkedItems` over one list of items, indexed for a lookup per item. */
function createLinkedIdLookup(
  items: readonly TimelineItem[],
  linkedSelectionEnabled: boolean,
): (ids: readonly string[]) => string[] {
  const itemById = new Map(items.map((item) => [item.id, item]))
  const itemsByGroup = new Map<string, TimelineItem[]>()
  const captionIdsByClipId = new Map<string, string[]>()
  const append = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const values = map.get(key)
    if (values) values.push(value)
    else map.set(key, [value])
  }
  // Clips linked before groups existed: the same source at the same place.
  const legacyKey = (item: TimelineItem) =>
    (item.type === 'video' || item.type === 'audio') && item.originId && item.mediaId
      ? JSON.stringify([item.originId, item.mediaId, item.from, item.durationInFrames])
      : null

  for (const item of items) {
    if (item.linkedGroupId) append(itemsByGroup, `group:${item.linkedGroupId}`, item)
    const key = legacyKey(item)
    if (key) append(itemsByGroup, `legacy:${key}`, item)
    const clipId =
      item.type === 'text'
        ? item.captionSource?.clipId
        : item.type === 'subtitle' && item.source.type === 'transcript'
          ? item.source.clipId
          : undefined
    if (clipId) append(captionIdsByClipId, clipId, item.id)
  }

  const getLinkedIds = (id: string): string[] => {
    const anchor = itemById.get(id)
    if (!anchor) return []
    if (anchor.linkedGroupId) {
      return itemsByGroup.get(`group:${anchor.linkedGroupId}`)!.map((item) => item.id)
    }
    return (itemsByGroup.get(`legacy:${legacyKey(anchor)}`) ?? [anchor])
      .filter((item) => item === anchor || item.type !== anchor.type)
      .map((item) => item.id)
  }

  return (ids) => {
    const linkedIds = new Set(linkedSelectionEnabled ? ids.flatMap(getLinkedIds) : ids)
    const captionIds = [...linkedIds].flatMap((id) => {
      const item = itemById.get(id)
      return item && item.type !== 'text' ? (captionIdsByClipId.get(id) ?? []) : []
    })
    return [...new Set([...linkedIds, ...captionIds])]
  }
}

/** The items of `stillItems` that one of `movedItems`, where it ends up, overlaps on its track. */
function findCoveredIds(
  stillItems: readonly TimelineItem[],
  movedItems: readonly TimelineItem[],
): string[] {
  const movedByTrack = new Map(
    [...groupByTrack(movedItems)].map(([trackId, trackItems]) => {
      const sorted = trackItems.toSorted((left, right) => left.from - right.from)
      const furthestEnds: number[] = []
      for (const item of sorted) {
        const end = item.from + item.durationInFrames
        furthestEnds.push(Math.max(furthestEnds.at(-1) ?? end, end))
      }
      return [trackId, { starts: sorted.map((item) => item.from), furthestEnds }]
    }),
  )
  return stillItems
    .filter((item) => {
      const moved = movedByTrack.get(item.trackId)
      if (!moved) return false
      const startingBeforeEnd = countUpTo(moved.starts, item.from + item.durationInFrames - 1)
      return startingBeforeEnd > 0 && moved.furthestEnds[startingBeforeEnd - 1]! > item.from
    })
    .map((item) => item.id)
}

/** Plans the removal of `ids` with what goes along with them, or null when there's nothing to remove. */
export function planRippleRemoval(ids: string[]): RippleRemovalPlan | null {
  const { items, tracks } = useItemsStore.getState()
  const { linkedSelectionEnabled } = useEditorStore.getState()
  const expandedIds = expandIdsWithLinkedItems(items, ids, linkedSelectionEnabled)
  if (expandedIds.length === 0) return null

  const idsToDelete = new Set(expandedIds)
  const removedItems = items.filter((item) => idsToDelete.has(item.id))
  const remainingItems = items.filter((item) => !idsToDelete.has(item.id))
  const editedTrackIds = new Set(removedItems.map((item) => item.trackId))
  const removedIntervals = removedItems.map((item) => ({
    start: item.from,
    end: item.from + item.durationInFrames,
  }))

  // Per-track: shift downstream items on the same track as each deleted item.
  // Linked counterparts and attached captions on tracks that won't be handled
  // by sync-lock ripple get shifted manually. Solo clips on unrelated tracks
  // are left in place.
  const getShift = createShiftLookup(removedItems)
  const expandRemainingIds = createLinkedIdLookup(remainingItems, linkedSelectionEnabled)
  const syncLockedTrackIds = new Set(
    [...new Set(remainingItems.map((item) => item.trackId))].filter(
      (trackId) =>
        !editedTrackIds.has(trackId) &&
        isTrackSyncLockEnabled(tracks.find((track) => track.id === trackId)),
    ),
  )
  const shiftByItemId = new Map<string, number>()
  for (const item of remainingItems) {
    const shift = getShift(item.trackId, item.from)
    if (shift <= 0) continue
    for (const relatedId of expandRemainingIds([item.id])) {
      shiftByItemId.set(relatedId, Math.max(shiftByItemId.get(relatedId) ?? 0, shift))
    }
  }
  const isShifted = (item: TimelineItem) =>
    shiftByItemId.has(item.id) && !syncLockedTrackIds.has(item.trackId)

  // Non-shifted items that would be overlapped by shifted ones are deleted
  // rather than creating overlaps, with their linked companions.
  const shiftedItems = remainingItems
    .filter(isShifted)
    .map((item) => ({ ...item, from: item.from - shiftByItemId.get(item.id)! }))
  const coveredIds = expandRemainingIds(
    findCoveredIds(
      remainingItems.filter((item) => !isShifted(item)),
      shiftedItems,
    ),
  )
  const covered = new Set(coveredIds)

  return {
    removeIds: [...expandedIds, ...coveredIds],
    shiftedIds: shiftedItems.map((item) => item.id),
    moves: shiftedItems
      .filter((item) => !covered.has(item.id))
      .map(({ id, from }) => ({ id, from })),
    editedTrackIds,
    removedIntervals,
  }
}

export function applyRippleRemoval(plan: RippleRemovalPlan): {
  removedIds: string[]
  affectedIds: string[]
} {
  const { removeIds, shiftedIds, moves, editedTrackIds, removedIntervals } = plan
  const store = useItemsStore.getState()
  store._removeItems(removeIds)
  if (moves.length > 0) {
    store._moveItems(moves)
  }

  const syncLockResult = propagateRemovedIntervalsToSyncLockedTracks({
    editedTrackIds,
    intervals: removedIntervals,
  })

  // Cascade: Remove transitions and keyframes
  const removedIds = Array.from(new Set([...removeIds, ...syncLockResult.removedIds]))
  useTransitionsStore.getState()._removeTransitionsForItems(removedIds)
  useKeyframesStore.getState()._removeKeyframesForItems(removedIds)

  // Repair transitions on moved clips (they may now overlap or gap differently)
  if (moves.length > 0) {
    applyTransitionRepairs(moves.map((move) => move.id))
  }

  // Repair transitions for surviving clips that were shifted
  const affectedIds = Array.from(new Set([...shiftedIds, ...syncLockResult.affectedIds]))
  if (affectedIds.length > 0) {
    applyTransitionRepairs(affectedIds, new Set(removedIds))
  }

  return { removedIds, affectedIds }
}

// SPDX-License-Identifier: MIT

/**
 * Undo history is kept per timeline, but the compound clips, Main while it's
 * parked, the tabs and the project's settings are shared by all of them, and
 * may have been edited from another timeline since. So undoing a command there
 * reverts what that command did, not the project to what it was.
 */

import type { ItemKeyframes } from '@/types/keyframe'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import type { Transition } from '@/types/transition'
import type { SubComposition } from '../compositions-store'
import {
  compositionReferencesComposition,
  getDirectReferencedCompositionIds,
  isCompositionWrapperItem,
} from '../../utils/composition-graph'
import type { SnapshotChange, TimelineSnapshot } from './types'

interface Content {
  items: TimelineItem[]
  transitions: Transition[]
  keyframes: ItemKeyframes[]
}

interface Place extends Content {
  tracks: TimelineTrack[]
}

type CarriedState = Pick<
  TimelineSnapshot,
  | 'items'
  | 'transitions'
  | 'keyframes'
  | 'compositions'
  | 'topLevelSequenceIds'
  | 'snapEnabled'
  | 'masterBusDb'
  | 'projectMetadata'
> & { parked: Content[] }

/** Whether two values of project data are the same; an absent field is an undefined one. */
function isSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => isSame(value, b[index]))
    )
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  return Object.keys({ ...left, ...right }).every((key) => isSame(left[key], right[key]))
}

/** `to` where the change made a difference and nothing has since, else `current`. */
function carryValue<T>(current: T, from: T, to: T): T {
  return !isSame(from, to) && isSame(current, from) ? to : current
}

function carryFields<T extends object>(current: T, from: T, to: T): T {
  const next = { ...current }
  for (const key of Object.keys({ ...from, ...to }) as (keyof T)[]) {
    const value = carryValue(current[key], from[key], to[key])
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next
}

/**
 * `current` with what the change added, removed and altered. What it adds comes
 * back as it was in `last`, the state it was last in: it may have been altered
 * between the change and its undo, or already have gone.
 */
function carryList<T>(
  current: T[],
  from: T[],
  originalTo: T[],
  last: T[],
  idOf: (value: T) => string,
  carry: (current: T, from: T, to: T) => T,
): T[] {
  if (from === originalTo) return current
  const fromById = new Map(from.map((value) => [idOf(value), value]))
  const lastById = new Map(last.map((value) => [idOf(value), value]))
  const to = originalTo.flatMap((value) => {
    const entry = fromById.has(idOf(value)) ? value : lastById.get(idOf(value))
    return entry === undefined ? [] : [entry]
  })
  if (isSame(current, from)) return to
  const toById = new Map(to.map((value) => [idOf(value), value]))
  const present = new Set(current.map(idOf))
  const next = current.flatMap((value) => {
    const before = fromById.get(idOf(value))
    const after = toById.get(idOf(value))
    if (!before) return [value]
    return after ? [before === after ? value : carry(value, before, after)] : []
  })
  to.forEach((value, index) => {
    if (!fromById.has(idOf(value)) && !present.has(idOf(value))) next.splice(index, 0, value)
  })
  return next
}

function carryContent(current: Content, from: Content, to: Content, last: Content): Content {
  return {
    items: carryList(
      current.items,
      from.items,
      to.items,
      last.items,
      (item) => item.id,
      carryFields,
    ),
    transitions: carryList(
      current.transitions,
      from.transitions,
      to.transitions,
      last.transitions,
      (transition) => transition.id,
      carryFields,
    ),
    keyframes: carryList(
      current.keyframes,
      from.keyframes,
      to.keyframes,
      last.keyframes,
      (entry) => entry.itemId,
      carryFields,
    ),
  }
}

/** The registry copies each track's items onto it, and derives them again from the items. */
function withoutItems(tracks: TimelineTrack[]): TimelineTrack[] {
  return tracks.map((track) => ({ ...track, items: [] }))
}

function carryComposition(
  current: SubComposition,
  from: SubComposition,
  to: SubComposition,
  last: Content,
): SubComposition {
  const [bareCurrent, bareFrom, bareTo] = [current, from, to].map((composition) => ({
    ...composition,
    tracks: withoutItems(composition.tracks),
  })) as [SubComposition, SubComposition, SubComposition]
  const content = carryContent(current, from, to, last)
  const carried = {
    ...carryFields(bareCurrent, bareFrom, bareTo),
    ...content,
    tracks: carryList(
      bareCurrent.tracks,
      bareFrom.tracks,
      bareTo.tracks,
      bareTo.tracks,
      (track) => track.id,
      carryFields,
    ),
  }
  // As leaving a compound clip sets it: only a Motion composition's length is authored.
  if (content.items !== current.items && current.editorKind !== 'composite-2d') {
    carried.durationInFrames = contentEnd(content.items)
  }
  return carried
}

function contentEnd(items: TimelineItem[]): number {
  return items.reduce((end, item) => Math.max(end, item.from + item.durationInFrames), 0)
}

/** A timeline parked now may have been closed then, and only in the registry. */
function contentIn(snapshot: TimelineSnapshot, compositionId: string | null): Place | undefined {
  return (
    snapshot.parked.find((timeline) => timeline.compositionId === compositionId) ??
    snapshot.compositions.find((composition) => composition.id === compositionId)
  )
}

/**
 * Of what the change removes, the compound clips nothing uses. One made by the
 * command being undone may have been put on another timeline since, or be open.
 */
function findUnused(
  removed: ReadonlySet<string>,
  compositions: SubComposition[],
  open: { compositionId: string | null; items: TimelineItem[] }[],
): Set<string> {
  const unused = new Set(removed)
  const byId = new Map(compositions.map((composition) => [composition.id, composition]))
  const keep = (id: string | null) => {
    if (id === null || !unused.delete(id)) return
    getDirectReferencedCompositionIds(byId.get(id)?.items ?? []).forEach(keep)
  }
  // The registry's copy of an open one is out of date.
  const openIds = new Set(open.map(({ compositionId }) => compositionId))
  openIds.forEach(keep)
  for (const { items } of [
    ...open,
    ...compositions.filter(({ id }) => !removed.has(id) && !openIds.has(id)),
  ]) {
    getDirectReferencedCompositionIds(items).forEach(keep)
  }
  return unused
}

/**
 * Drops, of what the change puts back, what has lost its place since: a clip
 * whose track or compound clip was deleted, or that would now nest a compound
 * clip in itself; and a transition or keyframes without their clips as they were.
 */
function dropMisplaced<T extends Content>(
  next: T,
  current: Content | undefined,
  then: Place,
  tracks: TimelineTrack[],
  compositionId: string | null,
  compositionById: Record<string, SubComposition>,
  compositionIdsThen: ReadonlySet<string>,
): T {
  const present = new Set(current?.items.map((item) => item.id))
  const trackIds = new Set(tracks.map((track) => track.id))
  const lostTrackIds = new Set(
    then.tracks.flatMap((track) => (trackIds.has(track.id) ? [] : [track.id])),
  )
  const items = next.items.filter((item) => {
    if (present.has(item.id)) return true
    if (lostTrackIds.has(item.trackId)) return false
    if (!isCompositionWrapperItem(item)) return true
    if (!(item.compositionId in compositionById)) return !compositionIdsThen.has(item.compositionId)
    return (
      compositionId === null ||
      !compositionReferencesComposition(item.compositionId, compositionId, compositionById)
    )
  })

  const itemById = new Map(items.map((item) => [item.id, item]))
  const itemThen = new Map(then.items.map((item) => [item.id, item]))
  const isWhereItWas = (id: string) => {
    const [now, before] = [itemById.get(id), itemThen.get(id)]
    return (
      now !== undefined &&
      now.from === before?.from &&
      now.durationInFrames === before.durationInFrames &&
      now.trackId === before.trackId
    )
  }
  const transitionIds = new Set(current?.transitions.map((transition) => transition.id))
  const transitions = next.transitions.filter(
    ({ id, leftClipId, rightClipId }) =>
      transitionIds.has(id) || (isWhereItWas(leftClipId) && isWhereItWas(rightClipId)),
  )
  const keyframed = new Set(current?.keyframes.map((entry) => entry.itemId))
  const keyframes = next.keyframes.filter(
    ({ itemId }) => keyframed.has(itemId) || itemById.has(itemId),
  )

  if (
    items.length === next.items.length &&
    transitions.length === next.transitions.length &&
    keyframes.length === next.keyframes.length
  ) {
    return next
  }
  return { ...next, items, transitions, keyframes }
}

/**
 * The state to undo or redo a command to, given the one now. `snapshot` is the
 * state before the command, or before its undo: a compound clip that comes
 * back does so as it was then.
 */
export function carryChange(
  current: TimelineSnapshot,
  snapshot: TimelineSnapshot,
  { from, to }: SnapshotChange,
  activeCompositionId: string | null,
): CarriedState {
  // A new frame rate rewrites every frame count, so nothing made at it can stay.
  if (from.fps !== to.fps) return { ...snapshot, parked: [...current.parked] }

  const currentById = new Map(current.compositions.map((entry) => [entry.id, entry]))
  const snapshotById = new Map(snapshot.compositions.map((entry) => [entry.id, entry]))
  const toById = new Map(to.compositions.map((entry) => [entry.id, entry]))
  const removed = new Set(
    from.compositions.flatMap(({ id }) => (currentById.has(id) && !toById.has(id) ? [id] : [])),
  )
  const carriedCompositions =
    from.compositions === to.compositions
      ? current.compositions
      : carryList(
          current.compositions,
          from.compositions,
          // What it removes is kept for now, and dropped below when nothing uses it.
          [...to.compositions, ...from.compositions.filter(({ id }) => removed.has(id))],
          snapshot.compositions,
          ({ id }) => id,
          (now, before, after) =>
            carryComposition(now, before, after, contentIn(snapshot, now.id) ?? after),
        )
  const carriedLive = carryContent(current, from, to, snapshot)
  const carriedParked = current.parked.map((timeline) => {
    const before = contentIn(from, timeline.compositionId)
    const after = contentIn(to, timeline.compositionId)
    const last = contentIn(snapshot, timeline.compositionId)
    return before && after ? carryContent(timeline, before, after, last ?? after) : timeline
  })

  const unused = findUnused(removed, carriedCompositions, [
    { compositionId: activeCompositionId, items: carriedLive.items },
    ...current.parked.map(({ compositionId }, index) => ({
      compositionId,
      items: carriedParked[index]!.items,
    })),
  ])
  const staying = carriedCompositions.filter(({ id }) => !unused.has(id))
  const byId = Object.fromEntries(
    staying.map((entry) => [
      entry.id,
      entry.id === activeCompositionId ? { ...entry, ...carriedLive } : entry,
    ]),
  )

  const idsThen = new Set([...toById.keys(), ...snapshotById.keys()])
  const live = dropMisplaced(
    carriedLive,
    current,
    to,
    snapshot.tracks,
    activeCompositionId,
    byId,
    idsThen,
  )
  const parked = carriedParked.map((content, index) => {
    const timeline = current.parked[index]!
    const { compositionId, tracks } = timeline
    const then = contentIn(to, compositionId) ?? timeline
    return dropMisplaced(content, timeline, then, tracks, compositionId, byId, idsThen)
  })
  const compositions = staying.map((entry) => {
    // Its history is the one in use, and its content is the live timeline's.
    if (entry.id === activeCompositionId) {
      const { durationInFrames } = snapshotById.get(entry.id) ?? entry
      return entry.durationInFrames === durationInFrames ? entry : { ...entry, durationInFrames }
    }
    const before = currentById.get(entry.id)
    if (entry === before) return entry
    const then = toById.get(entry.id) ?? entry
    return dropMisplaced(entry, before, then, entry.tracks, entry.id, byId, idsThen)
  })

  const returned = (id: string) => !currentById.has(id) && id in byId
  const sequenceIds = carryList(
    current.topLevelSequenceIds,
    from.topLevelSequenceIds,
    to.topLevelSequenceIds,
    snapshot.topLevelSequenceIds,
    (id) => id,
    (id) => id,
  )
  return {
    ...live,
    parked,
    compositions,
    topLevelSequenceIds: [
      ...new Set([...sequenceIds, ...snapshot.topLevelSequenceIds.filter(returned)]),
    ].filter((id) => id in byId),
    snapEnabled: carryValue(current.snapEnabled, from.snapEnabled, to.snapEnabled),
    masterBusDb: carryValue(current.masterBusDb, from.masterBusDb, to.masterBusDb),
    projectMetadata:
      current.projectId === snapshot.projectId && current.projectMetadata
        ? carryFields(
            current.projectMetadata,
            from.projectMetadata ?? current.projectMetadata,
            to.projectMetadata ?? current.projectMetadata,
          )
        : snapshot.projectMetadata,
  }
}

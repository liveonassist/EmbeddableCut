// SPDX-License-Identifier: MIT

/**
 * The timelines parked while another is open: Main behind a compound clip or a
 * sequence tab, and any compound clip between them. Undo history is kept per
 * timeline, but a command can change the parked ones too, as deleting a
 * compound clip takes its clips off Main. They may have been opened and edited
 * since, so undoing it there reverts what the command did, not the timeline.
 */

import { useCompositionNavigationStore } from '../composition-navigation-store'
import type { ParkedTimeline, TimelineSnapshot } from './types'

type Content = Pick<ParkedTimeline, 'items' | 'transitions' | 'keyframes'>

export function captureParkedTimelines(): readonly ParkedTimeline[] {
  const { mainHolder, stashStack } = useCompositionNavigationStore.getState()
  return mainHolder ? [mainHolder, ...stashStack] : stashStack
}

export function parkedTimelinesEqual(
  a: readonly ParkedTimeline[],
  b: readonly ParkedTimeline[],
): boolean {
  return a === b || (a.length === b.length && a.every((timeline, index) => timeline === b[index]))
}

/** A timeline parked now may have been closed then, and only in the registry. */
function contentIn(snapshot: TimelineSnapshot, compositionId: string | null): Content | undefined {
  return (
    snapshot.parked.find((timeline) => timeline.compositionId === compositionId) ??
    snapshot.compositions.find((composition) => composition.id === compositionId)
  )
}

/** `current` with the fields that differ between `from` and `to` as they are in `to`. */
function carryFields<T extends object>(current: T, from: T, to: T): T {
  const next = { ...current }
  for (const key of Object.keys({ ...from, ...to }) as (keyof T)[]) {
    if (from[key] === to[key] || current[key] !== from[key]) continue
    if (key in to) next[key] = to[key]
    else delete next[key]
  }
  return next
}

/** `current` with what was added, removed or changed between `from` and `to`. */
function carryList<T extends object>(
  current: T[],
  from: T[],
  to: T[],
  idOf: (value: T) => string,
): T[] {
  if (from === to) return current
  if (current === from) return to
  const fromById = new Map(from.map((value) => [idOf(value), value]))
  const toById = new Map(to.map((value) => [idOf(value), value]))
  const present = new Set(current.map(idOf))
  const kept = current.flatMap((value) => {
    const before = fromById.get(idOf(value))
    const after = toById.get(idOf(value))
    if (!before || before === after) return [value]
    return after ? [carryFields(value, before, after)] : []
  })
  const added = to.filter((value) => !fromById.has(idOf(value)) && !present.has(idOf(value)))
  return [...kept, ...added]
}

function carryTimeline<T extends ParkedTimeline>(current: T, from: Content, to: Content): T {
  const items = carryList(current.items, from.items, to.items, (item) => item.id)
  const transitions = carryList(
    current.transitions,
    from.transitions,
    to.transitions,
    (transition) => transition.id,
  )
  const keyframes = carryList(
    current.keyframes,
    from.keyframes,
    to.keyframes,
    (entry) => entry.itemId,
  )
  if (
    items === current.items &&
    transitions === current.transitions &&
    keyframes === current.keyframes
  ) {
    return current
  }

  // A clip whose track was deleted since stays gone, as it would have with it.
  const present = new Set(current.items.map((item) => item.id))
  const trackIds = new Set(current.tracks.map((track) => track.id))
  const dropped = new Set(
    items
      .filter((item) => !present.has(item.id) && !trackIds.has(item.trackId))
      .map((item) => item.id),
  )
  if (dropped.size === 0) return { ...current, items, transitions, keyframes }
  return {
    ...current,
    items: items.filter((item) => !dropped.has(item.id)),
    transitions: transitions.filter(
      ({ leftClipId, rightClipId }) => !dropped.has(leftClipId) && !dropped.has(rightClipId),
    ),
    keyframes: keyframes.filter((entry) => !dropped.has(entry.itemId)),
  }
}

/** Makes the change from one snapshot to another in the timelines parked now. */
export function carryParkedChange(from: TimelineSnapshot, to: TimelineSnapshot): void {
  const carry = <T extends ParkedTimeline>(timeline: T): T => {
    const before = contentIn(from, timeline.compositionId)
    const after = contentIn(to, timeline.compositionId)
    return before && after ? carryTimeline(timeline, before, after) : timeline
  }
  const { mainHolder, stashStack } = useCompositionNavigationStore.getState()
  const nextMainHolder = mainHolder && carry(mainHolder)
  const nextStashStack = stashStack.map(carry)
  if (nextMainHolder === mainHolder && parkedTimelinesEqual(nextStashStack, stashStack)) return
  useCompositionNavigationStore.setState({
    mainHolder: nextMainHolder,
    stashStack: nextStashStack,
  })
}

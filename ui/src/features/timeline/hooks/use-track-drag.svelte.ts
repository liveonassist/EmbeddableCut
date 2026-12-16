// SPDX-License-Identifier: MIT

import { onDestroy } from 'svelte'
import type { TimelineTrack } from '@/types/timeline'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { moveItems, moveItemsWithTrackChanges } from '@/features/timeline/stores/timeline-actions'
import { useSelectionStore } from '@/shared/state/selection'
import { DRAG_THRESHOLD_PIXELS } from '@/features/timeline/constants'
import { setGlobalCursorStyle } from '@/shared/ui/global-cursor-roots'
import {
  buildTrackContentCreateTrackMovePlan,
  buildTrackContentMoveUpdates,
  resolveTrackContentDragPlan,
} from '@/features/timeline/utils/track-content-drag'
import { createTrackDragScroll } from '../utils/track-drag-scroll'

// The timeline paints the header and clip ghosts together on animation frames.
export const trackDragOffsetRef = { current: 0 }
export const trackDropIndexRef = { current: -1 }
export const trackDragJustDroppedRef = { current: false }

/** Move contents between fixed V/A lanes, keeping the selected rows together. */
export function useTrackDrag(getTrack: () => TimelineTrack) {
  let cancel: (() => void) | undefined
  onDestroy(() => cancel?.())

  function handleDragStart(event: MouseEvent) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (!(event.currentTarget instanceof HTMLElement)) return
    if (
      event.target instanceof Element &&
      event.target.closest('button, [role="button"], a, input, textarea, select')
    ) {
      return
    }
    event.stopPropagation()
    cancel?.()

    const track = getTrack()
    const { selectTracks, selectedTrackIds, setDragState } = useSelectionStore.getState()
    const selected = selectedTrackIds.includes(track.id) ? selectedTrackIds : [track.id]
    if (selected !== selectedTrackIds) selectTracks(selected)

    const { tracks } = useItemsStore.getState()
    const plan = resolveTrackContentDragPlan({
      tracks,
      anchorTrackId: track.id,
      selectedTrackIds: selected,
    })
    if (!plan) return
    const { kind, sectionTrackIds, draggedTrackIds } = plan
    const section = new Set(sectionTrackIds)
    const rows = tracks.filter((row) => section.has(row.id))
    const firstIndex = tracks.findIndex((row) => row.id === sectionTrackIds[0])
    const startY = event.clientY
    const bounds = event.currentTarget
      .closest('[data-track-section-scroll]')
      ?.getBoundingClientRect()
    // Snapshot before the ghost transforms the anchor. Use the pointer, not
    // the row centre: only a sliver of a tall row may be available to grab.
    let firstTop = event.currentTarget.getBoundingClientRect().top
    for (const row of rows) {
      if (row.id === track.id) break
      firstTop -= row.height
    }

    const lastBottom = firstTop + rows.reduce((height, row) => height + row.height, 0)
    let y = startY
    let dragging = false
    let scroll: ReturnType<typeof createTrackDragScroll> = null
    let insertIndex = 0
    let createNew = false

    function updateTarget() {
      const offset = scroll?.offset ?? 0
      trackDragOffsetRef.current = y - startY + offset
      const pointer = y + offset
      let top = firstTop
      insertIndex = 0
      for (const row of rows) {
        if (pointer < top + row.height / 2) break
        top += row.height
        insertIndex++
      }
      trackDropIndexRef.current = firstIndex + insertIndex
      const inside = bounds && y >= bounds.top && y <= bounds.bottom
      createNew = !!inside && (kind === 'video' ? pointer < firstTop : pointer > lastBottom)
    }

    function move(e: MouseEvent) {
      y = e.clientY
      if (!dragging) {
        if (Math.abs(y - startY) <= DRAG_THRESHOLD_PIXELS) return
        dragging = true
        scroll = createTrackDragScroll(kind, startY, updateTarget)
        setGlobalCursorStyle('cursor', 'grabbing')
        setGlobalCursorStyle('userSelect', 'none')
        setDragState({
          isDragging: true,
          draggedItemIds: [],
          draggedTrackIds,
          offset: { x: 0, y: 0 },
        })
      }
      scroll?.update(y)
      updateTarget()
    }

    function finish(e: MouseEvent) {
      if (!dragging) return cleanup()
      y = e.clientY
      updateTarget()
      cleanup()
      trackDragJustDroppedRef.current = true
      requestAnimationFrame(() => {
        trackDragJustDroppedRef.current = false
      })

      const { items, tracks } = useItemsStore.getState()
      if (createNew) {
        const next = buildTrackContentCreateTrackMovePlan({ tracks, items, kind, draggedTrackIds })
        if (next?.updates.length) moveItemsWithTrackChanges(next.tracks, next.updates)
      } else {
        const updates = buildTrackContentMoveUpdates({
          sectionTrackIds,
          draggedTrackIds,
          items,
          insertIndex,
        })
        if (updates.length) moveItems(updates)
      }
    }

    function keydown(e: KeyboardEvent) {
      if (e.key === 'Escape') cleanup()
    }

    function cleanup() {
      cancel = undefined
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', finish)
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('blur', cleanup)
      if (!dragging) return
      scroll?.stop()
      trackDragOffsetRef.current = 0
      trackDropIndexRef.current = -1
      setDragState(null)
      setGlobalCursorStyle('cursor', '')
      setGlobalCursorStyle('userSelect', '')
    }

    cancel = cleanup
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', finish)
    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', cleanup)
  }

  return { handleDragStart }
}

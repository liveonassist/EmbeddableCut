// SPDX-License-Identifier: MIT

import { queryEditorElement } from '@/shared/ui/global-cursor-roots'
import type { TrackKind } from '@/features/timeline/utils/classic-tracks'

/** Scroll the lanes, not their mirrored headers. The pointer can stay still
 * while a new row moves under it, including when scrolling with the wheel. */
export function createTrackDragScroll(kind: TrackKind, startY: number, onScroll: () => void) {
  const pane = queryEditorElement(`#timeline-track-sections [data-track-section-scroll="${kind}"]`)
  if (!pane) return null

  const { top, bottom, height } = pane.getBoundingClientRect()
  const edge = Math.min(24, height / 4)
  const startTop = pane.scrollTop
  // Translated drag previews can temporarily extend the scrollable area.
  const maxTop = Math.max(0, pane.scrollHeight - pane.clientHeight)
  const maxPixelsPerMs = 0.3
  let speed = 0
  let remainder = 0
  let frame = 0
  let lastTime = 0

  function tick(time: number) {
    frame = 0
    if (!pane || !speed) return
    const elapsed = Math.max(0, Math.min(40, time - lastTime))
    lastTime = time
    // Some browsers round scrollTop to whole pixels, even at low speeds.
    const delta = speed * elapsed + remainder
    const step = Math.trunc(delta)
    remainder = delta - step
    const before = pane.scrollTop
    if (step) pane.scrollTop = Math.min(maxTop, Math.max(0, before + step))
    if (!step || pane.scrollTop !== before) frame = requestAnimationFrame(tick)
  }

  pane.addEventListener('scroll', onScroll)
  return {
    get offset() {
      return pane.scrollTop - startTop
    },
    update(y: number) {
      speed = 0
      // A horizontal clip drag that started close to an edge shouldn't scroll.
      if (!edge || (Math.abs(y - startY) < 6 && pane.scrollTop === startTop)) return
      if (y < top + edge) speed = -maxPixelsPerMs * Math.min(1, (top + edge - y) / edge)
      if (y > bottom - edge) speed = maxPixelsPerMs * Math.min(1, (y - bottom + edge) / edge)
      if (speed && !frame) {
        lastTime = performance.now()
        frame = requestAnimationFrame(tick)
      }
    },
    stop() {
      cancelAnimationFrame(frame)
      pane.removeEventListener('scroll', onScroll)
    },
  }
}

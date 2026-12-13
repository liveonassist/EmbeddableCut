// SPDX-License-Identifier: MIT

// Shift can swap axes in the browser, and a horizontal swipe often includes
// a few pixels of vertical noise. Take the dominant axis before remapping it.
export function wheelScrollDelta(event: WheelEvent, viewport: HTMLElement, axis: 'x' | 'y') {
  const { deltaMode, deltaX, deltaY } = event
  const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY
  if (deltaMode === WheelEvent.DOM_DELTA_LINE) return delta * 16
  if (deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return delta * (axis === 'x' ? viewport.clientWidth : viewport.clientHeight)
  }
  return delta
}

export function scrollToolStrip(node: HTMLElement) {
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey || node.scrollWidth <= node.clientWidth) return
    event.preventDefault()
    node.scrollLeft += wheelScrollDelta(event, node, 'x')
  }
  node.addEventListener('wheel', onWheel, { passive: false })
  return () => node.removeEventListener('wheel', onWheel)
}

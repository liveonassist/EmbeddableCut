// SPDX-License-Identifier: MIT

/**
 * The preview's gizmos (upstream's, unchanged) answer the mouse: mousedown
 * on a handle, mousemove and mouseup on the window. A browser makes mouse
 * events of a tap, but not of a drag, so on a phone a handle could be
 * selected and never moved. Here one finger is a mouse with its button
 * down, from the element it landed on, and a touch that didn't travel is a
 * click as well.
 */

/** How far a finger may wander and still have tapped. */
const TAP_SLOP = 10

export function touchAsMouse(root: HTMLElement): () => void {
  let target: Element | null = null
  let startX = 0
  let startY = 0
  let moved = false

  const fire = (type: string, touch: Touch, on: EventTarget, buttons: number) =>
    on.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: touch.clientX,
        clientY: touch.clientY,
        screenX: touch.screenX,
        screenY: touch.screenY,
        button: 0,
        buttons,
      }),
    )

  const start = (event: TouchEvent) => {
    // A second finger ends the drag rather than confusing it.
    if (event.touches.length !== 1) {
      if (target) end(event)
      return
    }
    const touch = event.touches[0]!
    target = touch.target instanceof Element ? touch.target : null
    if (!target) return
    // Ours alone: the browser would otherwise make a mousedown of it too.
    event.preventDefault()
    startX = touch.clientX
    startY = touch.clientY
    moved = false
    fire('mousemove', touch, target, 0)
    fire('mousedown', touch, target, 1)
  }

  const move = (event: TouchEvent) => {
    if (!target) return
    const touch = event.touches[0]
    if (!touch) return
    event.preventDefault()
    if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > TAP_SLOP) moved = true
    fire('mousemove', touch, target, 1)
  }

  const end = (event: TouchEvent) => {
    if (!target) return
    const touch = event.changedTouches[0]
    const on = target
    target = null
    if (!touch) return
    event.preventDefault()
    fire('mouseup', touch, on, 0)
    if (!moved) fire('click', touch, on, 0)
  }

  const options = { capture: true, passive: false } as const
  root.addEventListener('touchstart', start, options)
  root.addEventListener('touchmove', move, options)
  root.addEventListener('touchend', end, options)
  root.addEventListener('touchcancel', end, options)
  return () => {
    root.removeEventListener('touchstart', start, options)
    root.removeEventListener('touchmove', move, options)
    root.removeEventListener('touchend', end, options)
    root.removeEventListener('touchcancel', end, options)
  }
}

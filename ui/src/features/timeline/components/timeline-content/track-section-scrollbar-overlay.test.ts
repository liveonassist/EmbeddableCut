// SPDX-License-Identifier: MIT

import { cleanup, fireEvent, render } from '@testing-library/svelte'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import TrackSectionScrollbarOverlay from './track-section-scrollbar-overlay.svelte'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('keeps a short rail draggable from the current position to either end', async () => {
  const scroll = document.createElement('div')
  Object.defineProperties(scroll, {
    clientHeight: { value: 36 },
    scrollHeight: { value: 236 },
  })
  scroll.scrollTop = 100
  const { container, rerender } = render(TrackSectionScrollbarOverlay, {
    section: 'video',
    height: 35,
    scroll,
  })
  const scrollbar = container.querySelector<HTMLElement>('[role="scrollbar"]')!
  const rail = scrollbar.firstElementChild as HTMLElement
  const thumb = rail.firstElementChild as HTMLElement
  Object.defineProperty(rail, 'clientHeight', { value: 28 })
  vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 8, 28))
  await rerender({ height: 36 })
  expect(scrollbar).toHaveAttribute('aria-valuenow', '50')
  const top = Number.parseFloat(thumb.style.top)
  const height = Number.parseFloat(thumb.style.height)
  vi.spyOn(thumb, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100 + top, 8, height))

  const clientY = 100 + top + 2
  await fireEvent.pointerDown(thumb, { clientY, button: 0 })
  await fireEvent.pointerMove(window, { clientY })
  expect(scroll.scrollTop).toBe(100)
  await fireEvent.pointerMove(window, { clientY: 102 })
  expect(scroll.scrollTop).toBe(0)
  await fireEvent.pointerMove(window, { clientY: 128 - height + 2 })
  expect(scroll.scrollTop).toBe(200)
  await fireEvent.pointerUp(window)
})

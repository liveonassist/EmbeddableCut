// SPDX-License-Identifier: MIT

import { fireEvent, render } from '@testing-library/svelte'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { useLiveMasterBusDb } from '@/shared/state/mixer-live-gain'
import BusMeter from './bus-meter.svelte'

afterEach(() => vi.restoreAllMocks())

it('drags the master as one live level that every gesture clears', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: 0, y: 0, width: 20, height: 100 }),
  )
  const onVolumeChange = vi.fn()
  const { container } = render(BusMeter, {
    masterEstimate: { left: 0, right: 0, unresolvedSourceCount: 0, resolvedSourceCount: 0 },
    isPlaying: true,
    volumeDb: 0,
    muted: false,
    onVolumeChange,
    onMuteToggle: () => {},
  })
  const fader = container.querySelector<HTMLElement>('[data-fader-root]')!
  const live = useLiveMasterBusDb()

  await fireEvent.pointerDown(fader, { pointerId: 1, clientY: 0 })
  await fireEvent.pointerMove(fader, { pointerId: 1, clientY: 60 })
  const dragged = live.current
  expect(dragged).toBeLessThan(0)
  await fireEvent.pointerUp(fader, { pointerId: 1, clientY: 60 })
  expect(onVolumeChange).toHaveBeenLastCalledWith(dragged)
  expect(live.current).toBeNull()

  await fireEvent.pointerDown(fader, { pointerId: 2, clientY: 90 })
  expect(live.current).not.toBeNull()
  await fireEvent.pointerCancel(fader, { pointerId: 2 })
  expect(live.current).toBeNull()
  expect(onVolumeChange).toHaveBeenCalledTimes(1)

  await fireEvent.dblClick(fader)
  expect(onVolumeChange).toHaveBeenLastCalledWith(0)
  expect(live.current).toBeNull()
})

// SPDX-License-Identifier: MIT

import { flushSync } from 'svelte'
import { render } from '@testing-library/svelte'
import { describe, expect, it } from 'vite-plus/test'
import type { Clock } from '@/runtime/player/clock/Clock'
import SequenceHarness from './Sequence.harness.svelte'

function act(fn: () => void) {
  fn()
  flushSync()
}

describe('Sequence frame subscriptions', () => {
  it('keeps premounted children stable until the sequence becomes active', () => {
    let clock: Clock | null = null
    const childFrames: number[] = []

    render(SequenceHarness, {
      onClock: (value: Clock) => (clock = value),
      onFrame: (frame: number) => childFrames.push(frame),
    })

    expect(clock).not.toBeNull()
    expect(childFrames).toEqual([])

    act(() => clock!.seekToFrame(75))
    expect(childFrames).toEqual([-1])

    act(() => {
      clock!.seekToFrame(76)
      clock!.seekToFrame(90)
      clock!.seekToFrame(99)
    })
    expect(childFrames).toEqual([-1])

    act(() => clock!.seekToFrame(100))
    act(() => clock!.seekToFrame(101))
    expect(childFrames).toEqual([-1, 0, 1])

    act(() => clock!.seekToFrame(120))
    expect(childFrames).toHaveLength(3)
  })

  it('wakes an idle sequence when a jump lands in or passes over its range', () => {
    let clock: Clock | null = null
    const childFrames: number[] = []
    const { container } = render(SequenceHarness, {
      onClock: (value: Clock) => (clock = value),
      onFrame: (frame: number) => childFrames.push(frame),
    })

    act(() => clock!.seekToFrame(110))
    expect(childFrames).toEqual([10])

    act(() => clock!.seekToFrame(190))
    expect(container.querySelector('[data-sequence-from]')).toBeNull()

    act(() => clock!.seekToFrame(0))
    act(() => clock!.seekToFrame(119))
    expect(childFrames).toEqual([10, 19])
  })

  it('follows a sequence moved while the playhead is outside it', async () => {
    let clock: Clock | null = null
    const childFrames: number[] = []
    const { rerender } = render(SequenceHarness, {
      onClock: (value: Clock) => (clock = value),
      onFrame: (frame: number) => childFrames.push(frame),
    })

    act(() => clock!.seekToFrame(10))
    await rerender({ from: 60 })
    flushSync()
    expect(childFrames).toEqual([])

    act(() => clock!.seekToFrame(65))
    expect(childFrames).toEqual([5])

    act(() => clock!.seekToFrame(100))
    act(() => clock!.seekToFrame(101))
    expect(childFrames).toEqual([5])
  })
})

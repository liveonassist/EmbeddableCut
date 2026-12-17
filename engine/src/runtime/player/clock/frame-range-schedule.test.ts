// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import { FrameRangeSchedule, type FrameRangeEntry } from './frame-range-schedule'

function entry(...boundaries: number[]): FrameRangeEntry & { boundaries: number[]; calls: number } {
  return {
    boundaries,
    calls: 0,
    notify() {
      this.calls++
    },
  }
}

describe('FrameRangeSchedule', () => {
  it('notifies exactly the entries whose `frame < boundary` answer changed', () => {
    const schedule = new FrameRangeSchedule()
    const early = entry(0, 10, 20)
    const late = entry(100, 110, 120)
    schedule.add(early)
    schedule.add(late)

    schedule.advance(9, 10)
    expect([early.calls, late.calls]).toEqual([1, 0])

    // Inside a range, and between ranges, nothing flips.
    schedule.advance(10, 19)
    schedule.advance(20, 99)
    expect([early.calls, late.calls]).toEqual([1, 0])

    // A jump over a whole range still flips every bound it passed, once.
    schedule.advance(19, 130)
    expect([early.calls, late.calls]).toEqual([2, 1])

    // Backwards: 110 flips (frame < 110 is now true), 120 does not.
    schedule.advance(115, 105)
    expect([early.calls, late.calls]).toEqual([2, 2])
  })

  it('follows boundaries that change and entries that leave', () => {
    const schedule = new FrameRangeSchedule()
    const moved = entry(0, 10, 20)
    schedule.add(moved)
    schedule.advance(-1, 5)
    expect(moved.calls).toBe(1)

    moved.boundaries = [40, 50, 60]
    schedule.invalidate()
    schedule.advance(5, 15)
    expect(moved.calls).toBe(1)
    schedule.advance(15, 50)
    expect(moved.calls).toBe(2)

    schedule.delete(moved)
    schedule.advance(50, 0)
    expect(moved.calls).toBe(2)
  })
})

// SPDX-License-Identifier: MIT

import { getContext, setContext, untrack } from 'svelte'
import type { Clock } from '@/runtime/player/clock/Clock'
import {
  FrameRangeSchedule,
  type FrameRangeEntry,
} from '@/runtime/player/clock/frame-range-schedule'

/**
 * A Clock's transport state as runes, shared by every reader under one
 * ClockProvider: one set of clock listeners however many components read the
 * frame, and readers re-run only when a value actually changes.
 */
export class ClockState {
  readonly clock: Clock
  frame = $state(0)
  isPlaying = $state(false)
  playbackRate = $state(1)
  readonly ranges = new FrameRangeSchedule()
  private readonly unsubscribe: () => void

  constructor(clock: Clock) {
    this.clock = clock
    this.frame = clock.currentFrame
    this.isPlaying = clock.isPlaying
    this.playbackRate = clock.playbackRate

    // A plain copy: reading `frame` here would subscribe whatever effect
    // happened to move the clock.
    let lastFrame = clock.currentFrame
    const syncFrame = () => {
      const next = clock.currentFrame
      this.frame = next
      this.ranges.advance(lastFrame, next)
      lastFrame = next
    }
    const syncPlaying = () => {
      this.isPlaying = clock.isPlaying
    }
    const syncRate = () => {
      this.playbackRate = clock.playbackRate
    }
    clock.addEventListener('framechange', syncFrame)
    clock.addEventListener('seek', syncFrame)
    clock.addEventListener('play', syncPlaying)
    clock.addEventListener('pause', syncPlaying)
    clock.addEventListener('ended', syncPlaying)
    clock.addEventListener('ratechange', syncRate)
    this.unsubscribe = () => {
      clock.removeEventListener('framechange', syncFrame)
      clock.removeEventListener('seek', syncFrame)
      clock.removeEventListener('play', syncPlaying)
      clock.removeEventListener('pause', syncPlaying)
      clock.removeEventListener('ended', syncPlaying)
      clock.removeEventListener('ratechange', syncRate)
    }
  }

  dispose(): void {
    this.unsubscribe()
  }
}

const CLOCK_KEY = Symbol('embeddablecut.clock')

export function setClockContext(state: ClockState): void {
  setContext(CLOCK_KEY, state)
}

function useClockState(name: string): ClockState {
  const state = getContext<ClockState | undefined>(CLOCK_KEY)
  if (!state) {
    throw new Error(`${name} must be used within a ClockProvider`)
  }
  return state
}

export function useClock(): Clock {
  return useClockState('useClock').clock
}

export function useClockFrame(): { readonly current: number } {
  const state = useClockState('useClockFrame')
  return {
    get current() {
      return state.frame
    },
  }
}

/**
 * Subscribe to a derived Clock frame value.
 *
 * The selected value is compared with `===` before readers re-run. This lets
 * range-based consumers keep a stable value while the playhead is outside
 * their active range instead of re-running for every unrelated framechange.
 * The selector may read reactive props; it re-evaluates when they change.
 */
export function useClockFrameSelector<T>(selector: (frame: number) => T): {
  readonly current: T
} {
  const state = useClockState('useClockFrameSelector')
  const selected = $derived(selector(state.frame))
  return {
    get current() {
      return selected
    },
  }
}

export interface ClockFrameRange {
  /** First frame the reader is mounted for. */
  premountStart: number
  /** First frame the reader is active for. */
  from: number
  /** Frame after the last active one. */
  end: number
}

/**
 * The clock frame while it is inside `[from, end)`, `from - 1` while it is in
 * `[premountStart, from)`, and null outside. Unlike `useClockFrameSelector`,
 * a reader outside its active range doesn't re-run on frame changes at all:
 * the clock tells it when the playhead crosses one of its bounds, so a
 * timeline of thousands of sequences costs only the active ones per frame.
 */
export function useClockFrameRange(range: () => ClockFrameRange): {
  readonly current: number | null
} {
  const state = useClockState('useClockFrameRange')
  let crossings = $state(0)
  let crossingCount = 0
  const entry: FrameRangeEntry & { boundaries: number[] } = {
    boundaries: [Number.NaN, Number.NaN, Number.NaN],
    notify: () => {
      crossings = ++crossingCount
    },
  }
  state.ranges.add(entry)
  $effect(() => () => state.ranges.delete(entry))

  const selected = $derived.by((): number | null => {
    void crossings
    const { premountStart, from, end } = range()
    const boundaries = entry.boundaries
    if (boundaries[0] !== premountStart || boundaries[1] !== from || boundaries[2] !== end) {
      boundaries[0] = premountStart
      boundaries[1] = from
      boundaries[2] = end
      state.ranges.invalidate()
    }
    const frame = untrack(() => state.frame)
    if (frame < premountStart || frame >= end) return null
    if (frame < from) return from - 1
    return state.frame
  })
  return {
    get current() {
      return selected
    },
  }
}

export function useClockIsPlaying(): { readonly current: boolean } {
  const state = useClockState('useClockIsPlaying')
  return {
    get current() {
      return state.isPlaying
    },
  }
}

export function useClockPlaybackRate(): { readonly current: number } {
  const state = useClockState('useClockPlaybackRate')
  return {
    get current() {
      return state.playbackRate
    },
  }
}

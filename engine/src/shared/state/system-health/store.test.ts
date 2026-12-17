// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { useSystemHealthStore } from './store'

const sample = {
  frameTimeEmaMs: 12,
  frameBudgetMs: 1000 / 30,
  effectiveQuality: 1 as const,
  userQuality: 1 as const,
  adaptiveDowngrades: 0,
  stalled: false,
}

describe('recordPlaybackSample', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    useSystemHealthStore.getState().refreshSample()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the snapshot between frames and rebuilds it a few times a second', () => {
    const store = useSystemHealthStore
    const initial = store.getState().snapshot

    for (let frame = 1; frame <= 7; frame++) {
      vi.setSystemTime(100_000 + frame * 33)
      store.getState().recordPlaybackSample({ ...sample, frameTimeEmaMs: 12 + frame })
    }
    expect(store.getState().snapshot).toBe(initial)
    expect(store.getState().playback.frameTimeEmaMs).toBe(19)

    vi.setSystemTime(100_000 + 8 * 33)
    store.getState().recordPlaybackSample({ ...sample, frameTimeEmaMs: 20 })
    expect(store.getState().snapshot).not.toBe(initial)
    expect(store.getState().snapshot.cpu.frameTimeEmaMs).toBe(20)
  })

  it('rebuilds at once for a stall or a quality change', () => {
    const store = useSystemHealthStore

    vi.setSystemTime(100_010)
    store.getState().recordPlaybackSample({ ...sample, stalled: true })
    expect(store.getState().snapshot.cpu.recentStalls).toBe(1)

    vi.setSystemTime(100_020)
    store.getState().recordPlaybackSample({ ...sample, effectiveQuality: 0.5 })
    expect(store.getState().snapshot.cpu.effectiveQuality).toBe(0.5)
  })
})

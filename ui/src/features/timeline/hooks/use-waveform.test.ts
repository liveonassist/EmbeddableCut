// SPDX-License-Identifier: MIT

import { render, waitFor } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const waveformCacheMocks = vi.hoisted(() => ({
  getDisplayLevelSync: vi.fn(() => null),
  getDisplayLevel: vi.fn(async () => null),
  getFromMemoryCacheSync: vi.fn(() => null),
  subscribe: vi.fn(() => () => {}),
  prepareVisibleWaveformRange: vi.fn((..._args: unknown[]) => new Promise<never>(() => {})),
}))

vi.mock('@/features/timeline/services/waveform-cache', () => ({
  waveformCache: waveformCacheMocks,
}))

vi.mock('@/features/timeline/hooks/preview-work-budget', () => ({
  getPreviewStartupDelayMs: vi.fn(() => 0),
  schedulePreviewWork: vi.fn((task: () => void) => {
    task()
    return () => {}
  }),
}))

import WaveformProbe from './use-waveform.harness.svelte'

describe('useWaveform', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const rangeSignals = () =>
    waveformCacheMocks.prepareVisibleWaveformRange.mock.calls.map((args) => args[6] as AbortSignal)

  it('aborts a range once another replaces it, not when a zoom step leaves it as it was', async () => {
    const view = render(WaveformProbe, { endSec: 14_400, pixelsPerSecond: 0.1 })
    await waitFor(() => expect(rangeSignals()).toHaveLength(1))

    await view.rerender({ endSec: 14_400, pixelsPerSecond: 0.09 })
    expect(rangeSignals()).toHaveLength(2)
    expect(rangeSignals().map((signal) => signal.aborted)).toEqual([false, false])

    await view.rerender({ endSec: 7_200, pixelsPerSecond: 0.09 })
    expect(rangeSignals().map((signal) => signal.aborted)).toEqual([true, true, false])

    view.unmount()
    expect(rangeSignals()[2]!.aborted).toBe(true)
  })
})

// SPDX-License-Identifier: MIT

import { render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createClock } from '@/runtime/player/clock/Clock'
import { usePlaybackStore } from '@/runtime/composition-runtime/deps/stores'
import { setLiveMasterBusDb } from '@/shared/state/mixer-live-gain'
import type { TrackSidechain } from '@/types/timeline'
import {
  makeNestedAudioItem,
  makeNestedTimelineTrack,
  resetCompositionContentRuntimeState,
} from '../components/composition-content-test-helpers'
import Harness from './audio-ducking.harness.svelte'

const { masters } = vi.hoisted(() => ({ masters: [] as number[] }))

vi.mock('../components/custom-decoder-audio', async () => ({
  CustomDecoderAudio: (await import('./audio-gain.stub.svelte')).default,
}))
vi.mock('../components/pitch-corrected-audio', async () => ({
  PitchCorrectedAudio: (await import('./audio-gain.stub.svelte')).default,
}))
vi.mock('@/runtime/composition-runtime/utils/preview-audio-graph', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSharedPreviewAudioContext: () => ({}),
}))
// Records the gain the detectors' buses are summed at; they see only the clips.
vi.mock('@/runtime/composition-runtime/utils/preview-sidechains', () => ({
  PreviewSidechains: class {
    update(routes: Map<string, TrackSidechain>) {
      const ids = [...routes].flatMap(([id, { sourceTrackIds }]) => [id, ...sourceTrackIds])
      return new Map(ids.map((id) => [id, {}]))
    }
    setMaster(gain: number) {
      masters.push(gain)
    }
    reset() {}
    dispose() {}
  },
}))

afterEach(() => {
  setLiveMasterBusDb(null)
  usePlaybackStore.setState({ masterBusDb: 0 })
  resetCompositionContentRuntimeState()
})

const gain = (id: string) => Number(screen.getByTestId(id).textContent)

it('applies a dragged master once, after the sidechain detectors', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 40 })
  const sidechain: TrackSidechain = {
    enabled: true,
    sourceTrackIds: ['speech'],
    thresholdDb: -30,
    reductionDb: 12,
    attackSec: 0.08,
    releaseSec: 0.25,
  }
  const track = (id: string, overrides = {}) =>
    makeNestedTimelineTrack({
      id,
      kind: 'audio',
      items: [makeNestedAudioItem({ id: `${id}-clip`, trackId: id, from: 30 })],
      ...overrides,
    })
  render(Harness, {
    clock,
    tracks: [track('music', { sidechain }), track('speech'), track('room')],
  })
  const half = 10 ** (-6 / 20)
  const expectMix = (master: number) => {
    expect(gain('music-clip')).toBe(1)
    expect(gain('speech-clip')).toBe(1)
    expect(masters.at(-1)).toBeCloseTo(master)
    expect(gain('room-clip')).toBeCloseTo(master)
  }

  expectMix(1)
  flushSync(() => setLiveMasterBusDb(-6))
  expectMix(half)
  flushSync(() => {
    usePlaybackStore.getState().setMasterBusDb(-6)
    setLiveMasterBusDb(null)
  })
  expectMix(half)
  flushSync(() => setLiveMasterBusDb(-12))
  flushSync(() => setLiveMasterBusDb(null))
  expectMix(half)
  clock.dispose()
})

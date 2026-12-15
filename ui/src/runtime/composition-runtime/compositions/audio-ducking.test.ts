// SPDX-License-Identifier: MIT

import { render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createClock } from '@/runtime/player/clock/Clock'
import { useKeyframesStore } from '@/runtime/composition-runtime/deps/stores'
import type { ItemKeyframes } from '@/types/keyframe'
import {
  makeNestedAudioItem,
  makeNestedTimelineTrack,
  makeTestSubComposition,
  resetCompositionContentRuntimeState,
  storeTestSubComposition,
} from '../components/composition-content-test-helpers'
import Harness from './audio-ducking.harness.svelte'

vi.mock('../components/custom-decoder-audio', async () => ({
  CustomDecoderAudio: (await import('./audio-gain.stub.svelte')).default,
}))
vi.mock('../components/pitch-corrected-audio', async () => ({
  PitchCorrectedAudio: (await import('./audio-gain.stub.svelte')).default,
}))

afterEach(resetCompositionContentRuntimeState)

const gain = (id: string) => Number(screen.getByTestId(id).textContent)

it('ducks on the project clock through seeks, release and live mute changes', async () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 44 })
  const music = makeNestedTimelineTrack({
    id: 'music',
    items: [
      makeNestedAudioItem({
        id: 'bed',
        trackId: 'music',
        from: 30,
        durationInFrames: 120,
        volume: -3,
      }),
    ],
  })
  const voice = makeNestedTimelineTrack({
    id: 'speech',
    items: [
      makeNestedAudioItem({
        id: 'voice',
        trackId: 'speech',
        from: 45,
        durationInFrames: 30,
        audioDucking: { duckOthersDb: -12, attackSec: 0.2, releaseSec: 0.4 },
      }),
    ],
  })
  const { rerender } = render(Harness, { clock, tracks: [music, voice] })
  expect(gain('bed')).toBeCloseTo(10 ** (-3 / 20))
  flushSync(() => clock.seekToFrame(48))
  expect(gain('bed')).toBeCloseTo(10 ** (-9 / 20))
  flushSync(() => clock.seekToFrame(81))
  expect(gain('bed')).toBeCloseTo(10 ** (-9 / 20))
  flushSync(() => clock.seekToFrame(60))
  expect(gain('bed')).toBeCloseTo(10 ** (-15 / 20))
  expect(gain('voice')).toBe(1)
  await rerender({ clock, tracks: [music, { ...voice, muted: true }] })
  expect(gain('bed')).toBeCloseTo(10 ** (-3 / 20))
  clock.dispose()
})

it('targets nested audio by its outer track and picks up edits inside the composition', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 70 })
  const bed = makeNestedAudioItem({ id: 'bed', mediaId: undefined })
  const sub = makeTestSubComposition({
    id: 'sub',
    name: 'Mix',
    items: [bed],
    tracks: [makeNestedTimelineTrack({ id: bed.trackId, kind: 'audio', volume: -6 })],
  })
  storeTestSubComposition(sub)
  const tracks = [
    makeNestedTimelineTrack({
      id: 'music',
      items: [
        makeNestedAudioItem({
          id: 'wrapper',
          trackId: 'music',
          from: 45,
          compositionId: sub.id,
          volume: -3,
        }),
      ],
    }),
    makeNestedTimelineTrack({
      id: 'other',
      items: [makeNestedAudioItem({ id: 'other-bed', trackId: 'other', from: 45 })],
    }),
  ]
  render(Harness, { clock, tracks })
  expect(gain('bed')).toBeCloseTo(10 ** (-9 / 20))
  const voice = makeNestedAudioItem({
    id: 'voice',
    mediaId: undefined,
    from: 15,
    durationInFrames: 20,
    audioDucking: { duckOthersDb: -12, targetTrackIds: ['music'] },
  })
  flushSync(() => storeTestSubComposition({ ...sub, items: [bed, voice] }))
  expect(gain('bed')).toBeCloseTo(10 ** (-21 / 20))
  expect(gain('voice')).toBeCloseTo(10 ** (-9 / 20))
  expect(gain('other-bed')).toBe(1)
  clock.dispose()
})

it('keeps track and compound gain under volume keyframes', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 50 })
  const neutral = (itemId: string): ItemKeyframes => ({
    itemId,
    properties: [
      {
        property: 'volume',
        keyframes: [{ id: `${itemId}-volume`, frame: 0, value: 0, easing: 'linear' }],
      },
    ],
  })
  const nested = makeNestedAudioItem({ id: 'nested', mediaId: undefined, volume: -4 })
  storeTestSubComposition(
    makeTestSubComposition({
      id: 'sub',
      name: 'Stems',
      items: [nested],
      tracks: [makeNestedTimelineTrack({ id: nested.trackId, kind: 'audio', volume: -6 })],
      keyframes: [neutral(nested.id)],
    }),
  )
  useKeyframesStore.getState().setKeyframes([neutral('bed')])
  render(Harness, {
    clock,
    tracks: [
      makeNestedTimelineTrack({
        id: 'music',
        volume: -12,
        items: [makeNestedAudioItem({ id: 'bed', trackId: 'music', from: 30, volume: -3 })],
      }),
      makeNestedTimelineTrack({
        id: 'stems',
        volume: -2,
        items: [
          makeNestedAudioItem({
            id: 'wrapper',
            trackId: 'stems',
            from: 30,
            compositionId: 'sub',
            volume: -3,
          }),
        ],
      }),
    ],
  })
  // A 0 dB keyframe replaces only the clip's own level.
  expect(gain('bed')).toBeCloseTo(10 ** (-12 / 20))
  expect(gain('nested')).toBeCloseTo(10 ** (-11 / 20))
  clock.dispose()
})

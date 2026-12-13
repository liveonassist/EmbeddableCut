// SPDX-License-Identifier: MIT

import { render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createClock } from '@/runtime/player/clock/Clock'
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
  const sub = makeTestSubComposition({ id: 'sub', name: 'Mix', items: [bed] })
  storeTestSubComposition(sub)
  const tracks = [
    makeNestedTimelineTrack({
      id: 'music',
      items: [
        makeNestedAudioItem({ id: 'wrapper', trackId: 'music', from: 45, compositionId: sub.id }),
      ],
    }),
    makeNestedTimelineTrack({
      id: 'other',
      items: [makeNestedAudioItem({ id: 'other-bed', trackId: 'other', from: 45 })],
    }),
  ]
  render(Harness, { clock, tracks })
  expect(gain('bed')).toBe(1)
  const voice = makeNestedAudioItem({
    id: 'voice',
    mediaId: undefined,
    from: 15,
    durationInFrames: 20,
    audioDucking: { duckOthersDb: -12, targetTrackIds: ['music'] },
  })
  flushSync(() => storeTestSubComposition({ ...sub, items: [bed, voice] }))
  expect(gain('bed')).toBeCloseTo(10 ** (-12 / 20))
  expect(gain('voice')).toBe(1)
  expect(gain('other-bed')).toBe(1)
  clock.dispose()
})

// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vite-plus/test'
import type { TimelineTrack, TrackSidechain } from '@/types/timeline'
import { SidechainDetector } from '@/shared/utils/track-sidechain'
import { createSidechainMix } from './sidechain-mix'

const RATE = 1000
const WINDOW = 40

// Instant attack, a 25-sample hold, then 1.2 dB per sample back to unity.
const route: TrackSidechain = {
  enabled: true,
  sourceTrackIds: ['voice'],
  thresholdDb: -20,
  reductionDb: 12,
  attackSec: 0,
  releaseSec: 0.01,
}

const track = (id: string, sidechain?: TrackSidechain): TimelineTrack => ({
  id,
  name: id,
  kind: 'audio',
  order: 0,
  height: 60,
  locked: false,
  visible: true,
  muted: false,
  solo: false,
  items: [],
  sidechain,
})

const silence = () => [new Float32Array(WINDOW), new Float32Array(WINDOW)]
// The voice speaks over the last ten samples of the first window.
const speech = Float32Array.from({ length: WINDOW }, (_, i) => (i >= 30 ? 1 : 0))

describe('createSidechainMix', () => {
  it('steps an envelope through windows where only its source sounds', () => {
    const mix = createSidechainMix([track('music', route), track('voice')], RATE)!
    const first = silence()
    for (const channel of mix.input('voice', first)) channel.set(speech)
    mix.finish(first)
    const second = silence()
    for (const channel of mix.input('music', second)) channel.fill(1)
    mix.finish(second)
    const third = silence()
    for (const channel of mix.input('music', third)) channel.fill(1)
    mix.finish(third)

    const reference = new SidechainDetector(RATE, route)
    for (let i = 0; i < WINDOW; i++) reference.nextGain([[speech, speech]], i)
    const expected = (window: Float32Array[]) =>
      Float32Array.from(window[0]!, (_, i) => reference.nextGain([], i))
    // The receiver opens mid-hold, releases and comes to rest.
    expect(second[0]).toEqual(expected(second))
    expect(second[0]![0]).toBeCloseTo(10 ** (-12 / 20))
    expect(third[0]).toEqual(expected(third))
    expect(third[0]!.every((sample) => sample === 1)).toBe(true)
  })

  it('lends one zeroed buffer to whichever tracks sound in a window', () => {
    const tracks = [track('music', route), track('dialog', route), track('voice')]
    const mix = createSidechainMix(tracks, RATE)!
    const buffers = ['voice', 'music', 'dialog'].map((id) => {
      const window = silence()
      const bus = mix.input(id, window)
      expect(bus[0]!.every((sample) => sample === 0)).toBe(true)
      for (const channel of bus) channel.fill(0.5)
      mix.finish(window)
      return bus[0]!.buffer
    })
    expect(new Set(buffers).size).toBe(1)
  })
})

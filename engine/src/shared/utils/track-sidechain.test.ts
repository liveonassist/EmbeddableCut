// SPDX-License-Identifier: MIT

import { expect, it } from 'vite-plus/test'
import type { TimelineTrack, TrackSidechain } from '@/types/timeline'
import { activeSidechains, SidechainDetector } from './track-sidechain'

const track = (id: string, overrides: Partial<TimelineTrack> = {}): TimelineTrack => ({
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
  ...overrides,
})

const route = (sourceTrackIds: string[]): TrackSidechain => ({
  enabled: true,
  sourceTrackIds,
  thresholdDb: -30,
  reductionDb: 12,
  attackSec: 0.08,
  releaseSec: 0.25,
})

it('keys only from tracks the mixer can route', () => {
  const tracks = (sourceTrackIds: string[]) => [
    track('voice'),
    track('camera', { kind: 'video' }),
    track('scenes', { isGroup: true }),
    track('legacy', { kind: undefined }),
    track('music', { sidechain: route(sourceTrackIds) }),
  ]
  expect(activeSidechains(tracks(['camera'])).size).toBe(0)
  expect(activeSidechains(tracks(['camera', 'scenes'])).size).toBe(0)
  expect(activeSidechains(tracks(['camera', 'voice'])).get('music')?.sourceTrackIds).toEqual([
    'voice',
  ])
  expect(activeSidechains(tracks(['legacy'])).get('music')?.sourceTrackIds).toEqual(['legacy'])
})

it('ducks no video track, whatever it keys from', () => {
  const routes = activeSidechains([
    track('voice'),
    track('camera', { kind: 'video', sidechain: route(['voice']) }),
  ])
  expect(routes.size).toBe(0)
})

it('releases a shallower depth from that depth, not from the old reduction', () => {
  const sampleRate = 1000
  const detector = new SidechainDetector(sampleRate, { ...route([]), releaseSec: 1 })
  const loud = [[new Float32Array([1]), new Float32Array([1])]]
  const silent = [[new Float32Array(1), new Float32Array(1)]]
  for (let i = 0; i < sampleRate; i++) detector.nextGain(loud, 0)
  // Past the peak hold and a little way into the release.
  for (let i = 0; i < 50; i++) detector.nextGain(silent, 0)
  expect(detector.reductionDb).toBeGreaterThan(11)

  detector.configure({ ...route([]), reductionDb: 1, releaseSec: 1 })
  expect(detector.reductionDb).toBe(1)
  let gain = 0
  for (let i = 0; i < sampleRate; i++) gain = detector.nextGain(silent, 0)
  expect(gain).toBe(1)
})

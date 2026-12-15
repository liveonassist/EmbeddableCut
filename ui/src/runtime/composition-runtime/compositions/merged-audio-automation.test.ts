// SPDX-License-Identifier: MIT

import { render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { createClock } from '@/runtime/player/clock/Clock'
import { useGizmoStore, useKeyframesStore } from '@/runtime/composition-runtime/deps/stores'
import { interpolatePropertyValue } from '@/runtime/composition-runtime/deps/keyframes'
import { extractAudioSegments } from '@/runtime/renderer/audio/planning'
import { clearMixerLiveGains, setMixerLiveGains } from '@/shared/state/mixer-live-gain'
import type { ItemKeyframes } from '@/types/keyframe'
import type { TimelineTrack } from '@/types/timeline'
import type { Transition } from '@/types/transition'
import {
  makeNestedAudioItem,
  makeNestedTimelineTrack,
  makeNestedVideoItem,
  resetCompositionContentRuntimeState,
} from '../components/composition-content-test-helpers'
import Harness from './audio-ducking.harness.svelte'

vi.mock('../components/custom-decoder-audio', async () => ({
  CustomDecoderAudio: (await import('./audio-gain.stub.svelte')).default,
}))
vi.mock('../components/pitch-corrected-audio', async () => ({
  PitchCorrectedAudio: (await import('./audio-gain.stub.svelte')).default,
}))
vi.mock('../components/stable-video-sequence', async () => ({
  StableVideoSequence: (await import('./stable-video-sequence.stub.svelte')).default,
}))

afterEach(() => {
  clearMixerLiveGains()
  resetCompositionContentRuntimeState()
})

const TRACK_DB = -6

// Two halves of one recording, cut with the blade and left in place.
function splitAudioTrack(): TimelineTrack {
  const half = (id: string, from: number) =>
    makeNestedAudioItem({
      id,
      trackId: 'music',
      from,
      durationInFrames: 30,
      sourceStart: from,
      sourceFps: 30,
    })
  return makeNestedTimelineTrack({
    id: 'music',
    kind: 'audio',
    volume: TRACK_DB,
    items: [half('a', 0), half('b', 30)],
  })
}

function volumeKeyframes(itemId: string, points: Array<[number, number]>): ItemKeyframes {
  return {
    itemId,
    properties: [
      {
        property: 'volume',
        keyframes: points.map(([frame, value]) => ({
          id: `${itemId}-${frame}`,
          frame,
          value,
          easing: 'linear' as const,
        })),
      },
    ],
  }
}

/** Renders the timeline and reads the level of the one segment that plays clips a and b. */
function renderMerged(
  tracks: TimelineTrack[],
  keyframes: ItemKeyframes[],
  transitions: Transition[] = [],
) {
  useKeyframesStore.getState().setKeyframes(keyframes)
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 0 })
  render(Harness, { clock, tracks, transitions })
  // One segment plays both clips, so the cut stays seamless.
  expect(screen.queryByTestId('b')).toBeNull()
  const dbAt = (frame: number) => {
    flushSync(() => clock.seekToFrame(frame))
    return 20 * Math.log10(Number(screen.getByTestId('a').textContent))
  }
  return { clock, dbAt }
}

/** The level export mixes a frame at, from its own plan, which never merges keyframed clips. */
function exportLevels(
  tracks: TimelineTrack[],
  keyframes: ItemKeyframes[],
  transitions: Transition[] = [],
) {
  const segments = extractAudioSegments(
    { fps: 30, durationInFrames: 180, tracks, keyframes, transitions },
    30,
  )
  return (frame: number) => {
    const segment = segments.findLast(
      (entry) => frame >= entry.startFrame && frame < entry.startFrame + entry.durationFrames,
    )!
    const trackDb = segment.trackVolume ?? 0
    return segment.volumeKeyframes
      ? interpolatePropertyValue(
          segment.volumeKeyframes,
          frame - segment.itemFrom,
          segment.volume - trackDb,
        ) + trackDb
      : segment.volume
  }
}

describe('a continuous cut played as one segment', () => {
  it('follows only the second clip’s keyframes, counted from its own start', () => {
    const tracks = [splitAudioTrack()]
    const keyframes = [
      volumeKeyframes('b', [
        [0, -20],
        [20, -10],
      ]),
    ]
    const { clock, dbAt } = renderMerged(tracks, keyframes)
    expect(dbAt(15)).toBeCloseTo(TRACK_DB)
    expect(dbAt(30)).toBeCloseTo(-20 + TRACK_DB)
    expect(dbAt(40)).toBeCloseTo(-15 + TRACK_DB)
    const exportDbAt = exportLevels(tracks, keyframes)
    for (const frame of [0, 29, 30, 35, 50, 59]) {
      expect(dbAt(frame)).toBeCloseTo(exportDbAt(frame))
    }
    clock.dispose()
  })

  it('returns to the second clip’s own level after the first clip’s keyframes', () => {
    const tracks = [splitAudioTrack()]
    const keyframes = [volumeKeyframes('a', [[0, -20]])]
    const { clock, dbAt } = renderMerged(tracks, keyframes)
    expect(dbAt(10)).toBeCloseTo(-20 + TRACK_DB)
    expect(dbAt(45)).toBeCloseTo(TRACK_DB)
    const exportDbAt = exportLevels(tracks, keyframes)
    for (const frame of [0, 29, 30, 59]) {
      expect(dbAt(frame)).toBeCloseTo(exportDbAt(frame))
    }
    clock.dispose()
  })

  it('switches between both clips’ keyframes at the cut', () => {
    const tracks = [splitAudioTrack()]
    const keyframes = [volumeKeyframes('a', [[0, -12]]), volumeKeyframes('b', [[0, -18]])]
    const { clock, dbAt } = renderMerged(tracks, keyframes)
    expect(dbAt(29)).toBeCloseTo(-12 + TRACK_DB)
    expect(dbAt(30)).toBeCloseTo(-18 + TRACK_DB)
    const exportDbAt = exportLevels(tracks, keyframes)
    for (const frame of [0, 29, 30, 59]) {
      expect(dbAt(frame)).toBeCloseTo(exportDbAt(frame))
    }
    clock.dispose()
  })

  it('plays each clip at its own gain', () => {
    const track = splitAudioTrack()
    const [a, b] = track.items
    const tracks = [{ ...track, items: [a!, { ...b!, volume: -12 }] }]
    const { clock, dbAt } = renderMerged(tracks, [])
    expect(dbAt(29)).toBeCloseTo(TRACK_DB)
    expect(dbAt(30)).toBeCloseTo(-12 + TRACK_DB)
    const exportDbAt = exportLevels(tracks, [])
    for (const frame of [0, 29, 30, 59]) {
      expect(dbAt(frame)).toBeCloseTo(exportDbAt(frame))
    }
    clock.dispose()
  })

  it('plays each clip through its own EQ, after the bus EQ', () => {
    const track = splitAudioTrack()
    const [a, b] = track.items
    const tracks = [
      {
        ...track,
        items: [
          { ...a!, audioEqLowGainDb: -4 },
          { ...b!, audioEqHighGainDb: 6 },
        ],
      },
    ]
    const busAudioEq = { midGainDb: 3 }
    const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 0 })
    render(Harness, { clock, tracks, busAudioEq })
    // An EQ edit on one clip doesn't split the segment, so it can't open a gap in playback.
    expect(screen.queryByTestId('b')).toBeNull()
    const eqAt = (frame: number) => {
      flushSync(() => clock.seekToFrame(frame))
      return JSON.parse(screen.getByTestId('a').dataset.eq!)
    }
    expect(eqAt(29)).not.toEqual(eqAt(30))
    const segments = extractAudioSegments(
      { fps: 30, durationInFrames: 180, tracks, transitions: [], busAudioEq },
      30,
    )
    for (const frame of [0, 29, 30, 59]) {
      const segment = segments.find(
        (entry) => frame >= entry.startFrame && frame < entry.startFrame + entry.durationFrames,
      )!
      expect(eqAt(frame)).toEqual(segment.audioEqStages)
    }
    clock.dispose()
  })

  it('previews a properties drag and a volume-line drag on the clip they edit', () => {
    const { clock, dbAt } = renderMerged([splitAudioTrack()], [])
    flushSync(() => useGizmoStore.setState({ preview: { b: { properties: { volume: -9 } } } }))
    expect(dbAt(10)).toBeCloseTo(TRACK_DB)
    expect(dbAt(40)).toBeCloseTo(-9 + TRACK_DB)
    flushSync(() => {
      useGizmoStore.setState({ preview: null })
      setMixerLiveGains([{ itemId: 'b', gain: 0.5 }])
    })
    expect(dbAt(40)).toBeCloseTo(TRACK_DB + 20 * Math.log10(0.5))
    expect(dbAt(10)).toBeCloseTo(TRACK_DB)
    clock.dispose()
  })

  it('drops the live gain a volume commit leaves on its clip', async () => {
    const track = splitAudioTrack()
    const [a, b] = track.items
    const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 40 })
    const { rerender } = render(Harness, {
      clock,
      tracks: [{ ...track, items: [a!, { ...b!, volume: -6 }] }],
    })
    // A volume-line drag keeps its live gain until the committed level reaches playback.
    flushSync(() => setMixerLiveGains([{ itemId: 'b', gain: 2 }]))
    expect(20 * Math.log10(Number(screen.getByTestId('a').textContent))).toBeCloseTo(
      -6 + TRACK_DB + 20 * Math.log10(2),
    )
    await rerender({ clock, tracks: [track] })
    expect(screen.queryByTestId('b')).toBeNull()
    expect(20 * Math.log10(Number(screen.getByTestId('a').textContent))).toBeCloseTo(TRACK_DB)
    clock.dispose()
  })

  it('counts video clips’ keyframes from their own start past a transition’s pre-roll', () => {
    const clip = (id: string, mediaId: string, from: number) =>
      makeNestedVideoItem({
        id,
        trackId: 'v1',
        from,
        durationInFrames: 30,
        src: `blob:${mediaId}`,
        mediaId,
        sourceStart: from,
        sourceDuration: 300,
        sourceFps: 30,
      })
    const tracks = [
      makeNestedTimelineTrack({
        id: 'v1',
        kind: 'video',
        volume: TRACK_DB,
        items: [clip('x', 'media-x', 0), clip('a', 'media-v', 30), clip('b', 'media-v', 60)],
      }),
    ]
    const transitions: Transition[] = [
      {
        id: 'x-a',
        type: 'crossfade',
        leftClipId: 'x',
        rightClipId: 'a',
        trackId: 'v1',
        durationInFrames: 10,
        timing: 'linear',
        presentation: 'fade',
      },
    ]
    const keyframes = [
      volumeKeyframes('a', [
        [0, -20],
        [30, -10],
      ]),
      volumeKeyframes('b', [[0, -3]]),
    ]
    const { clock, dbAt } = renderMerged(tracks, keyframes, transitions)
    expect(dbAt(45)).toBeCloseTo(-15 + TRACK_DB)
    expect(dbAt(75)).toBeCloseTo(-3 + TRACK_DB)
    // Past the crossfade, where neither side scales the level.
    const exportDbAt = exportLevels(tracks, keyframes, transitions)
    for (const frame of [36, 50, 59, 60, 89]) {
      expect(dbAt(frame)).toBeCloseTo(exportDbAt(frame))
    }
    clock.dispose()
  })
})

// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import type { AudioItem } from '@/types/timeline'
import {
  buildCompoundAudioTransitionSegments,
  buildStandaloneAudioSegments,
  buildTransitionVideoAudioSegments,
  getAudioSegmentPartAt,
} from './audio-scene'

describe('audio scene', () => {
  it('merges continuous standalone audio segments', () => {
    const segments = buildStandaloneAudioSegments(
      [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'audio.mp3',
          label: 'Audio 1',
          mediaId: 'media-1',
          sourceStart: 0,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: -3,
          trackVisible: true,
        },
        {
          id: 'audio-2',
          type: 'audio',
          trackId: 'track-1',
          from: 30,
          durationInFrames: 20,
          src: 'audio.mp3',
          label: 'Audio 2',
          mediaId: 'media-1',
          sourceFps: 30,
          muted: false,
          trackVolumeDb: -3,
          trackVisible: true,
        },
      ],
      30,
    )

    expect(segments).toEqual([
      expect.objectContaining({
        itemId: 'audio-1',
        from: 0,
        durationInFrames: 50,
        trimBefore: 0,
        volumeDb: -3,
      }),
    ])
  })

  it('keeps each clip of a merged standalone segment as a part at its own level', () => {
    const clip = (id: string, from: number, durationInFrames: number, volume = 0) => ({
      id,
      type: 'audio' as const,
      trackId: 'track-1',
      from,
      durationInFrames,
      src: 'audio.mp3',
      label: id,
      mediaId: 'media-1',
      sourceStart: from,
      sourceFps: 30,
      volume,
      muted: false,
      trackVolumeDb: -3,
      trackVisible: true,
    })

    const segments = buildStandaloneAudioSegments(
      [clip('a', 0, 30), clip('b', 30, 30), clip('c', 75, 15), clip('d', 90, 10, -6)],
      30,
    )

    expect(segments).toEqual([
      expect.objectContaining({
        itemId: 'a',
        durationInFrames: 60,
        parts: [
          expect.objectContaining({
            itemId: 'a',
            startFrame: 0,
            durationInFrames: 30,
            volumeDb: -3,
          }),
          expect.objectContaining({
            itemId: 'b',
            startFrame: 30,
            durationInFrames: 30,
            volumeDb: -3,
          }),
        ],
      }),
      // A gain edit on one clip doesn't split the segment, so it can't open a gap in playback.
      expect.objectContaining({
        itemId: 'c',
        durationInFrames: 25,
        parts: [
          expect.objectContaining({
            itemId: 'c',
            startFrame: 0,
            durationInFrames: 15,
            volumeDb: -3,
          }),
          expect.objectContaining({
            itemId: 'd',
            startFrame: 15,
            durationInFrames: 10,
            volumeDb: -9,
          }),
        ],
      }),
    ])
  })

  it('keeps a continuous cut merged across pitch and EQ, each clip at its own', () => {
    const clip = (id: string, from: number, overrides: Partial<AudioItem> = {}) => ({
      id,
      type: 'audio' as const,
      trackId: 'track-1',
      from,
      durationInFrames: 30,
      src: 'audio.mp3',
      label: id,
      mediaId: 'media-1',
      sourceStart: from,
      sourceFps: 30,
      muted: false,
      trackVolumeDb: 0,
      trackAudioEq: { lowGainDb: 4 },
      trackVisible: true,
      ...overrides,
    })
    const clips = [
      clip('a', 0),
      clip('b', 30, { audioPitchSemitones: 5, audioPitchCents: -20, audioEqHighGainDb: 6 }),
    ]

    // A pitch or EQ commit on one clip can't split the segment and open a gap in playback.
    for (const segments of [
      buildStandaloneAudioSegments(clips, 30),
      buildTransitionVideoAudioSegments(clips, [], 30),
    ]) {
      expect(segments).toHaveLength(1)
      expect(segments[0]!.parts).toEqual([
        expect.objectContaining({
          itemId: 'a',
          audioPitchSemitones: 0,
          audioPitchCents: 0,
          audioEqStages: [
            expect.objectContaining({ lowGainDb: 4 }),
            expect.objectContaining({ highGainDb: 0 }),
          ],
        }),
        expect.objectContaining({
          itemId: 'b',
          audioPitchSemitones: 5,
          audioPitchCents: -20,
          audioEqStages: [
            expect.objectContaining({ lowGainDb: 4 }),
            expect.objectContaining({ highGainDb: 6 }),
          ],
        }),
      ])
    }
  })

  it('adds track gain to clip gain for standalone audio', () => {
    const segments = buildStandaloneAudioSegments(
      [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'audio.mp3',
          label: 'Audio 1',
          volume: -6,
          muted: false,
          trackVolumeDb: 4,
          trackVisible: true,
        },
      ],
      30,
    )

    expect(segments[0]?.volumeDb).toBe(-2)
  })

  it('keeps pitch settings on standalone audio segments', () => {
    const segments = buildStandaloneAudioSegments(
      [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'audio.mp3',
          label: 'Audio 1',
          audioPitchSemitones: 3,
          audioPitchCents: -25,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
        },
      ],
      30,
    )

    expect(segments[0]).toEqual(
      expect.objectContaining({
        audioPitchSemitones: 3,
        audioPitchCents: -25,
      }),
    )
  })

  it('preserves reverse timing on standalone audio segments', () => {
    const segments = buildStandaloneAudioSegments(
      [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'audio.mp3',
          label: 'Audio 1',
          sourceStart: 10,
          sourceEnd: 40,
          sourceFps: 30,
          isReversed: true,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
        },
      ],
      30,
    )

    expect(segments[0]).toEqual(
      expect.objectContaining({
        itemId: 'audio-1',
        trimBefore: 10,
        isReversed: true,
        reverseSourceEnd: 40,
      }),
    )
  })

  it('includes track and clip EQ stages on standalone audio segments', () => {
    const segments = buildStandaloneAudioSegments(
      [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'audio.mp3',
          label: 'Audio 1',
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
          trackAudioEq: { lowGainDb: 4 },
          audioEqHighGainDb: 3,
        },
      ],
      30,
    )

    expect(segments[0]?.audioEqStages).toEqual([
      expect.objectContaining({ lowGainDb: 4 }),
      expect.objectContaining({ highGainDb: 3 }),
    ])
  })

  it('expands transition video audio segments with overlap fades', () => {
    const segments = buildTransitionVideoAudioSegments(
      [
        {
          id: 'video-1',
          type: 'video',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'video.mp4',
          label: 'Video 1',
          mediaId: 'media-1',
          sourceStart: 0,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: 2,
          trackVisible: true,
        },
        {
          id: 'video-2',
          type: 'video',
          trackId: 'track-1',
          from: 20,
          durationInFrames: 30,
          src: 'video-2.mp4',
          label: 'Video 2',
          mediaId: 'media-2',
          sourceStart: 0,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: 2,
          trackVisible: true,
        },
      ],
      [
        {
          id: 'transition-1',
          type: 'crossfade',
          leftClipId: 'video-1',
          rightClipId: 'video-2',
          trackId: 'track-1',
          durationInFrames: 10,
          timing: 'linear',
          presentation: 'fade',
        },
      ],
      30,
    )

    expect(segments).toEqual([
      expect.objectContaining({
        itemId: 'video-1',
        from: 0,
        durationInFrames: 30,
        src: 'video.mp4',
        crossfadeFadeOut: 10,
      }),
      expect.objectContaining({
        itemId: 'video-2',
        from: 20,
        durationInFrames: 30,
        src: 'video-2.mp4',
        crossfadeFadeIn: 10,
      }),
    ])
  })

  it('starts the parts of a merged video segment after its transition pre-roll', () => {
    const clip = (id: string, mediaId: string, from: number) => ({
      id,
      type: 'video' as const,
      trackId: 'track-1',
      from,
      durationInFrames: 30,
      src: `${mediaId}.mp4`,
      label: id,
      mediaId,
      sourceStart: from,
      sourceDuration: 300,
      sourceFps: 30,
      muted: false,
      trackVolumeDb: 0,
      trackVisible: true,
    })

    const segments = buildTransitionVideoAudioSegments(
      [clip('x', 'media-x', 0), clip('a', 'media-1', 30), clip('b', 'media-1', 60)],
      [
        {
          id: 'transition-1',
          type: 'crossfade',
          leftClipId: 'x',
          rightClipId: 'a',
          trackId: 'track-1',
          durationInFrames: 10,
          timing: 'linear',
          presentation: 'fade',
        },
      ],
      30,
    )

    const merged = segments.find((segment) => segment.itemId === 'a')!
    expect(merged).toEqual(
      expect.objectContaining({
        from: 25,
        durationInFrames: 65,
        parts: [
          expect.objectContaining({
            itemId: 'a',
            startFrame: 5,
            durationInFrames: 30,
            volumeDb: 0,
          }),
          expect.objectContaining({
            itemId: 'b',
            startFrame: 35,
            durationInFrames: 30,
            volumeDb: 0,
          }),
        ],
      }),
    )
    expect(segments.map((segment) => segment.itemId)).not.toContain('b')
    // The pre-roll plays the first clip and the cut hands over to the next.
    expect(getAudioSegmentPartAt(merged.parts, 0)?.itemId).toBe('a')
    expect(getAudioSegmentPartAt(merged.parts, 34)?.itemId).toBe('a')
    expect(getAudioSegmentPartAt(merged.parts, 35)?.itemId).toBe('b')
  })

  it('uses original audio sources for video-backed audio segments when proxies are active', () => {
    const segments = buildTransitionVideoAudioSegments(
      [
        {
          id: 'video-1',
          type: 'video',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'proxy://video-1',
          audioSrc: 'blob://video-1',
          label: 'Video 1',
          mediaId: 'media-1',
          sourceStart: 0,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
        },
      ],
      [],
      30,
    )

    expect(segments).toEqual([
      expect.objectContaining({
        itemId: 'video-1',
        src: 'blob://video-1',
      }),
    ])
  })

  it('preserves reverse timing on video-backed audio segments', () => {
    const segments = buildTransitionVideoAudioSegments(
      [
        {
          id: 'video-1',
          type: 'video',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'video.mp4',
          label: 'Video 1',
          mediaId: 'media-1',
          sourceStart: 15,
          sourceEnd: 45,
          sourceFps: 30,
          isReversed: true,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
        },
      ],
      [],
      30,
    )

    expect(segments[0]).toEqual(
      expect.objectContaining({
        itemId: 'video-1',
        trimBefore: 15,
        isReversed: true,
        reverseSourceEnd: 45,
      }),
    )
  })

  it('expands synchronized linked audio companions around a cut-centered transition', () => {
    const segments = buildTransitionVideoAudioSegments(
      [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          src: 'audio-1.wav',
          label: 'Audio 1',
          mediaId: 'media-1',
          sourceStart: 0,
          sourceEnd: 35,
          sourceDuration: 120,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
        },
        {
          id: 'audio-2',
          type: 'audio',
          trackId: 'track-1',
          from: 30,
          durationInFrames: 30,
          src: 'audio-2.wav',
          label: 'Audio 2',
          mediaId: 'media-2',
          sourceStart: 5,
          sourceEnd: 35,
          sourceDuration: 120,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
        },
      ],
      [
        {
          id: 'transition-audio-1',
          type: 'crossfade',
          leftClipId: 'audio-1',
          rightClipId: 'audio-2',
          trackId: 'track-1',
          durationInFrames: 10,
          timing: 'linear',
          presentation: 'fade',
        },
      ],
      30,
    )

    expect(segments).toEqual([
      expect.objectContaining({
        itemId: 'audio-1',
        from: 0,
        durationInFrames: 35,
        crossfadeFadeOut: 10,
      }),
      expect.objectContaining({
        itemId: 'audio-2',
        from: 25,
        durationInFrames: 35,
        crossfadeFadeIn: 10,
      }),
    ])
  })

  it('builds compound wrapper audio transition segments with overlap fades', () => {
    const segments = buildCompoundAudioTransitionSegments(
      [
        {
          id: 'compound-audio-1',
          type: 'audio',
          trackId: 'track-1',
          from: 0,
          durationInFrames: 30,
          label: 'Compound Audio 1',
          compositionId: 'comp-1',
          sourceStart: 0,
          sourceEnd: 35,
          sourceDuration: 120,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
          src: '',
        },
        {
          id: 'compound-audio-2',
          type: 'audio',
          trackId: 'track-1',
          from: 30,
          durationInFrames: 30,
          label: 'Compound Audio 2',
          compositionId: 'comp-2',
          sourceStart: 5,
          sourceEnd: 35,
          sourceDuration: 120,
          sourceFps: 30,
          muted: false,
          trackVolumeDb: 0,
          trackVisible: true,
          src: '',
        },
      ],
      [
        {
          id: 'transition-compound-audio-1',
          type: 'crossfade',
          leftClipId: 'compound-audio-1',
          rightClipId: 'compound-audio-2',
          trackId: 'track-1',
          durationInFrames: 10,
          timing: 'linear',
          presentation: 'fade',
        },
      ],
      30,
    )

    expect(segments).toEqual([
      expect.objectContaining({
        itemId: 'compound-audio-1',
        from: 0,
        durationInFrames: 35,
        crossfadeFadeOut: 10,
      }),
      expect.objectContaining({
        itemId: 'compound-audio-2',
        from: 25,
        durationInFrames: 35,
        crossfadeFadeIn: 10,
      }),
    ])
  })
})

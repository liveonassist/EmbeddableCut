// @vitest-environment node

import { describe, expect, it, vi } from 'vite-plus/test'
import type { CompositionInputProps } from '@/types/export'
import type {
  AudioItem,
  CompositionItem,
  SubtitleSegmentItem,
  TimelineItem,
  TimelineTrack,
  TrackSidechain,
  VideoItem,
} from '@/types/timeline'
import { processAudio, processAudioWindows } from '../deps/renderer-contract'
import { useCompositionsStore } from '../deps/timeline-compositions-contract'
import { convertTimelineToComposition } from './timeline-to-composition'

// Every source decodes to a constant 0.1 on both channels.
vi.mock('mediabunny', () => {
  class UrlSource {
    constructor(readonly url: string) {}
  }

  class Input {
    async getFormat() {
      return { mimeType: 'audio/mp4' }
    }

    async getPrimaryAudioTrack() {
      return {}
    }

    async computeDuration() {
      return 60
    }

    dispose() {}
  }

  class AudioSampleSink {
    async *samples(startTime = 0, endTime = 0) {
      const sampleRate = 48000
      const start = Math.round(startTime * sampleRate)
      const numberOfFrames = Math.max(1, Math.round((endTime - startTime) * sampleRate))
      yield {
        numberOfFrames,
        numberOfChannels: 2,
        sampleRate,
        timestamp: start / sampleRate,
        copyTo(destination: Float32Array) {
          destination.fill(0.1)
        },
        close() {},
      }
    }
  }

  return { ALL_FORMATS: [], Input, UrlSource, AudioSampleSink }
})

describe('convertTimelineToComposition IO marker conversion', () => {
  it('propagates Layer Group state to child tracks and omits the container from export', () => {
    const layerGroup: TimelineTrack = {
      id: 'layer-group',
      name: 'Layer Group',
      height: 72,
      locked: true,
      visible: false,
      muted: true,
      solo: true,
      order: 0,
      items: [],
      isGroup: true,
    }
    const childTrack: TimelineTrack = {
      id: 'child-track',
      name: 'Child',
      height: 72,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 1,
      items: [],
      parentTrackId: layerGroup.id,
    }
    const childItem: VideoItem = {
      id: 'child-item',
      type: 'video',
      trackId: childTrack.id,
      from: 0,
      durationInFrames: 30,
      label: 'Child',
      src: 'blob:child',
    }

    const composition = convertTimelineToComposition(
      [layerGroup, childTrack],
      [childItem],
      [],
      30,
      1920,
      1080,
    )

    expect(composition.tracks).toHaveLength(1)
    expect(composition.tracks[0]).toMatchObject({
      id: childTrack.id,
      locked: true,
      visible: false,
      muted: true,
      solo: true,
    })
  })

  it('converts IO trims from timeline frames to source frames using source FPS', () => {
    const fps = 30
    const sourceFps = 24
    const inPoint = 100
    const outPoint = 200

    const track: TimelineTrack = {
      id: 'track-1',
      name: 'Track 1',
      height: 72,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 0,
      items: [],
    }

    const item: VideoItem = {
      id: 'item-1',
      type: 'video',
      trackId: 'track-1',
      from: 0,
      durationInFrames: 300,
      label: 'Video',
      src: 'blob:test',
      trimStart: 10,
      trimEnd: 5,
      sourceStart: 1000,
      sourceFps,
      speed: 1,
    }

    const composition = convertTimelineToComposition(
      [track],
      [item],
      [],
      fps,
      1920,
      1080,
      inPoint,
      outPoint,
    )

    const exportedItem = composition.tracks[0]!.items[0] as VideoItem

    // 100 timeline frames at 30fps = 3.333s => 80 source frames at 24fps
    expect(exportedItem.sourceStart).toBe(1080)
    expect(exportedItem.trimStart).toBe(90)
    expect(exportedItem.trimEnd).toBe(85)
    expect(exportedItem.offset).toBe(90)
    expect(exportedItem.durationInFrames).toBe(100)
    expect(composition.durationInFrames).toBe(100)
  })

  it('moves sourceEnd backward when IO range trims the start of a reversed video', () => {
    const fps = 30
    const inPoint = 30
    const outPoint = 90

    const track: TimelineTrack = {
      id: 'track-1',
      name: 'Track 1',
      height: 72,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 0,
      items: [],
    }

    const item: VideoItem = {
      id: 'item-1',
      type: 'video',
      trackId: 'track-1',
      from: 0,
      durationInFrames: 120,
      label: 'Video',
      src: 'blob:test',
      sourceStart: 100,
      sourceEnd: 220,
      sourceFps: 30,
      speed: 1,
      isReversed: true,
    }

    const composition = convertTimelineToComposition(
      [track],
      [item],
      [],
      fps,
      1920,
      1080,
      inPoint,
      outPoint,
    )

    const exportedItem = composition.tracks[0]!.items[0] as VideoItem

    expect(exportedItem.from).toBe(0)
    expect(exportedItem.durationInFrames).toBe(60)
    expect(exportedItem.isReversed).toBe(true)
    expect(exportedItem.sourceStart).toBe(130)
    expect(exportedItem.sourceEnd).toBe(190)
  })

  it('shifts and clips subtitle segment cues when IO range trims the segment', () => {
    const fps = 30
    const inPoint = 45
    const outPoint = 120

    const track: TimelineTrack = {
      id: 'track-subtitles',
      name: 'Subtitles',
      height: 72,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 0,
      items: [],
    }

    const item: SubtitleSegmentItem = {
      id: 'subtitle-1',
      type: 'subtitle',
      trackId: 'track-subtitles',
      from: 30,
      durationInFrames: 120,
      label: 'Transcript',
      mediaId: 'media-1',
      source: {
        type: 'transcript',
        mediaId: 'media-1',
        clipId: 'clip-1',
      },
      cues: [
        { id: 'cue-before', startSeconds: 0, endSeconds: 0.25, text: 'Before range' },
        { id: 'cue-overlap-start', startSeconds: 0.25, endSeconds: 1, text: 'Starts before' },
        { id: 'cue-inside', startSeconds: 1.5, endSeconds: 2, text: 'Inside' },
        { id: 'cue-overlap-end', startSeconds: 2.75, endSeconds: 4, text: 'Ends after' },
      ],
      color: '#ffffff',
    }

    const composition = convertTimelineToComposition(
      [track],
      [item],
      [],
      fps,
      1920,
      1080,
      inPoint,
      outPoint,
    )

    const exportedItem = composition.tracks[0]!.items[0] as SubtitleSegmentItem

    expect(exportedItem.from).toBe(0)
    expect(exportedItem.durationInFrames).toBe(75)
    expect(exportedItem.cues).toEqual([
      { id: 'cue-overlap-start', startSeconds: 0, endSeconds: 0.5, text: 'Starts before' },
      { id: 'cue-inside', startSeconds: 1, endSeconds: 1.5, text: 'Inside' },
      { id: 'cue-overlap-end', startSeconds: 2.25, endSeconds: 2.5, text: 'Ends after' },
    ])
  })
})

describe('convertTimelineToComposition sidechain preroll', () => {
  const track = (id: string, order: number, sidechain?: TrackSidechain): TimelineTrack => ({
    id,
    name: id,
    kind: 'audio',
    height: 72,
    locked: false,
    visible: true,
    muted: false,
    solo: false,
    order,
    items: [],
    sidechain,
  })
  const clip = (id: string, trackId: string): AudioItem => ({
    id,
    type: 'audio',
    trackId,
    from: 0,
    durationInFrames: 90,
    label: id,
    src: `blob:${id}`,
  })
  const sidechain: TrackSidechain = {
    enabled: true,
    sourceTrackIds: ['voice'],
    thresholdDb: -30,
    reductionDb: 12,
    attackSec: 0.08,
    releaseSec: 0.25,
  }
  const convert = (tracks: TimelineTrack[], inPoint?: number | null, outPoint?: number | null) =>
    convertTimelineToComposition(
      tracks,
      [clip('bed', 'music'), clip('speech', 'voice')],
      [],
      30,
      1920,
      1080,
      inPoint,
      outPoint,
      [],
      undefined,
      undefined,
      -3,
    )

  it('carries the whole timeline into a range whose sidechains can hear before it', () => {
    const tracks = [track('music', 0, sidechain), track('voice', 1)]
    const range = convert(tracks, 30, 60)
    expect(range.sidechainPreroll).toEqual({ endFrame: 30, composition: convert(tracks) })
  })

  it('carries nothing a full export or a range without routes would ignore', () => {
    const routed = [track('music', 0, sidechain), track('voice', 1)]
    expect(convert(routed).sidechainPreroll).toBeUndefined()
    expect(convert(routed, 0, 60).sidechainPreroll).toBeUndefined()
    expect(convert([track('music', 0), track('voice', 1)], 30, 60).sidechainPreroll).toBeUndefined()
  })
})

describe('convertTimelineToComposition audio fades in a range', () => {
  const track = (id: string, order: number): TimelineTrack => ({
    id,
    name: id,
    kind: 'audio',
    height: 72,
    locked: false,
    visible: true,
    muted: false,
    solo: false,
    order,
    items: [],
  })
  const tracks = [track('music', 0), track('voice', 1)]
  const clip = (id: string, trackId: string, fades: Partial<AudioItem>): AudioItem => ({
    id,
    type: 'audio',
    trackId,
    from: 0,
    durationInFrames: 180,
    label: id,
    src: `blob:${id}`,
    ...fades,
  })

  async function wholeMix(composition: CompositionInputProps) {
    return (await processAudio(composition))!.samples
  }

  async function windowedMix(composition: CompositionInputProps) {
    const windows: Float32Array[][] = []
    for await (const window of processAudioWindows(composition)) windows.push(window.samples)
    return [0, 1].map((channel) => {
      const joined = new Float32Array(windows.reduce((sum, w) => sum + w[channel]!.length, 0))
      let offset = 0
      for (const window of windows) {
        joined.set(window[channel]!, offset)
        offset += window[channel]!.length
      }
      return joined
    })
  }

  // 30 fps at 48 kHz puts every frame on a whole sample, so a range is an exact slice.
  async function expectRangeMatchesFullMix(
    items: TimelineItem[],
    inPoint: number,
    outPoint: number,
  ) {
    const convert = (rangeIn?: number, rangeOut?: number) =>
      convertTimelineToComposition(tracks, items, [], 30, 1920, 1080, rangeIn, rangeOut)
    for (const mix of [wholeMix, windowedMix]) {
      const full = await mix(convert())
      const range = await mix(convert(inPoint, outPoint))
      for (const channel of [0, 1]) {
        const expected = full[channel]!.subarray(inPoint * 1600, outPoint * 1600)
        const mismatch = expected.findIndex((sample, i) => sample !== range[channel]![i])
        expect(mismatch, `${mix.name}: first differing sample on channel ${channel}`).toBe(-1)
      }
    }
  }

  it('continues a fade-in the in-point cuts, and drops one wholly before it', async () => {
    await expectRangeMatchesFullMix(
      [
        clip('swell', 'music', { audioFadeIn: 2, audioFadeInCurve: 0.4 }),
        clip('speech', 'voice', { audioFadeIn: 0.5 }),
      ],
      30,
      180,
    )
  })

  it('ends on the fade-out the out-point cuts, and drops one wholly after it', async () => {
    await expectRangeMatchesFullMix(
      [
        clip('swell', 'music', { audioFadeOut: 2, audioFadeOutCurve: -0.4 }),
        clip('speech', 'voice', { audioFadeOut: 0.5 }),
      ],
      0,
      150,
    )
  })

  it('keeps the fades inside a compound clip the range cuts', async () => {
    const sub = {
      id: 'take',
      name: 'Take',
      width: 640,
      height: 360,
      fps: 30,
      durationInFrames: 180,
      tracks: [track('take-audio', 0)],
      items: [clip('take', 'take-audio', { audioFadeIn: 2, audioFadeOut: 2 })],
      transitions: [],
      keyframes: [],
    }
    useCompositionsStore.setState({ compositions: [sub], compositionById: { [sub.id]: sub } })
    const wrapper: CompositionItem = {
      id: 'wrapper',
      type: 'composition',
      trackId: 'music',
      from: 0,
      durationInFrames: 180,
      label: 'Take',
      compositionId: sub.id,
      compositionWidth: 640,
      compositionHeight: 360,
    }
    await expectRangeMatchesFullMix([wrapper], 30, 150)
  })
})

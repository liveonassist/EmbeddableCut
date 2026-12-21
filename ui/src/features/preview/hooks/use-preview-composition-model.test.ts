// SPDX-License-Identifier: MIT

// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import {
  buildPreviewCompositionData,
  mergeLiveItemPresentation,
  mergeLiveItemPreview,
} from './use-preview-composition-model.svelte'

describe('mergeLiveItemPreview', () => {
  it('merges live shape properties into the canvas renderer snapshot', () => {
    const shape = {
      id: 'shape-1',
      trackId: 'track-1',
      type: 'shape' as const,
      shapeType: 'path' as const,
      fillColor: '#000000',
      label: 'Path',
      from: 0,
      durationInFrames: 100,
      trimPathOffset: 0,
    }

    expect(
      mergeLiveItemPreview(shape, {
        properties: { trimPathOffset: 135, taperStartWidth: 20 },
      }),
    ).toMatchObject({ trimPathOffset: 135, taperStartWidth: 20 })
    expect(shape.trimPathOffset).toBe(0)
  })
})

describe('mergeLiveItemPresentation', () => {
  it('uses committed text styling with the live transform while retaining snapshot timing', () => {
    const snapshot = {
      id: 'text-1',
      trackId: 'track-1',
      type: 'text' as const,
      label: 'Title',
      text: 'CINEMA',
      color: '#ffffff',
      fontSize: 120,
      textSpans: [{ text: 'CINEMA', fontSize: 120 }],
      from: 10,
      durationInFrames: 100,
      transform: { x: 0, y: 0, width: 600, height: 180 },
    }
    const committed = {
      ...snapshot,
      fontSize: 84,
      textSpans: [{ text: 'CINEMA', fontSize: 84 }],
      from: 20,
      durationInFrames: 80,
      transform: { x: 20, y: 10, width: 420, height: 126 },
    }

    expect(mergeLiveItemPresentation(snapshot, committed)).toMatchObject({
      fontSize: 84,
      textSpans: [{ text: 'CINEMA', fontSize: 84 }],
      from: 10,
      durationInFrames: 100,
      transform: { x: 20, y: 10, width: 420, height: 126 },
    })
  })
})

describe('buildPreviewCompositionData', () => {
  it('uses original media for playback and fast scrubbing when proxies are disabled', () => {
    const track: TimelineTrack = {
      id: 'track-1',
      name: 'Video',
      height: 80,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 1,
      items: [
        {
          id: 'clip-1',
          trackId: 'track-1',
          type: 'video',
          mediaId: 'media-1',
          src: '',
          label: 'Clip',
          from: 10,
          durationInFrames: 60,
        },
      ],
    }

    const result = buildPreviewCompositionData({
      combinedTracks: [track],
      fps: 30,
      items: track.items,
      keyframes: [],
      transitions: [],
      resolvedUrls: new Map([['media-1', 'blob://video']]),
      useProxy: false,
      blobUrlVersion: 0,
      project: { width: 1920, height: 1080, backgroundColor: '#000000' },
      resolveProxyUrlFn: () => 'proxy://video',
    })

    expect(result.playbackVideoSourceSpans).toEqual([
      { src: 'blob://video', startFrame: 10, endFrame: 70 },
    ])
    expect(result.scrubVideoSourceSpans).toEqual([
      { src: 'blob://video', startFrame: 10, endFrame: 70 },
    ])
    expect(result.fastScrubBoundaryFrames).toEqual([10, 70])
    expect(result.fastScrubBoundarySources).toEqual([
      { frame: 10, srcs: ['blob://video'] },
      { frame: 70, srcs: ['blob://video'] },
    ])
    expect(result.totalFrames).toBe(70)
    const playbackVideoItem = result.inputProps.tracks[0]?.items[0]
    const scrubVideoItem = result.fastScrubInputProps.tracks[0]?.items[0]
    expect(playbackVideoItem?.type).toBe('video')
    expect(scrubVideoItem?.type).toBe('video')
    if (playbackVideoItem?.type === 'video' && scrubVideoItem?.type === 'video') {
      expect(playbackVideoItem.src).toBe('blob://video')
      expect(scrubVideoItem.src).toBe('blob://video')
      expect(playbackVideoItem.audioSrc).toBe('blob://video')
      expect(scrubVideoItem.audioSrc).toBe('blob://video')
    }
  })

  it('uses proxy media for playback and fast scrubbing when proxies are enabled', () => {
    const track: TimelineTrack = {
      id: 'track-1',
      name: 'Video',
      height: 80,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 1,
      items: [
        {
          id: 'clip-1',
          trackId: 'track-1',
          type: 'video',
          mediaId: 'media-1',
          src: '',
          label: 'Clip',
          from: 10,
          durationInFrames: 60,
        },
      ],
    }

    const result = buildPreviewCompositionData({
      combinedTracks: [track],
      fps: 30,
      items: track.items,
      keyframes: [],
      transitions: [],
      resolvedUrls: new Map([['media-1', 'blob://video']]),
      useProxy: true,
      blobUrlVersion: 0,
      project: { width: 1920, height: 1080, backgroundColor: '#000000' },
      resolveProxyUrlFn: () => 'proxy://video',
    })

    expect(result.playbackVideoSourceSpans).toEqual([
      { src: 'proxy://video', startFrame: 10, endFrame: 70 },
    ])
    expect(result.scrubVideoSourceSpans).toEqual([
      { src: 'proxy://video', startFrame: 10, endFrame: 70 },
    ])
    expect(result.fastScrubBoundarySources).toEqual([
      { frame: 10, srcs: ['proxy://video'] },
      { frame: 70, srcs: ['proxy://video'] },
    ])
    const playbackVideoItem = result.inputProps.tracks[0]?.items[0]
    const scrubVideoItem = result.fastScrubInputProps.tracks[0]?.items[0]
    expect(playbackVideoItem?.type).toBe('video')
    expect(scrubVideoItem?.type).toBe('video')
    if (playbackVideoItem?.type === 'video' && scrubVideoItem?.type === 'video') {
      expect(playbackVideoItem.src).toBe('proxy://video')
      expect(scrubVideoItem.src).toBe('proxy://video')
      expect(playbackVideoItem.audioSrc).toBe('blob://video')
      expect(scrubVideoItem.audioSrc).toBe('blob://video')
    }
  })

  it('resolves a lottie item src from resolvedUrls (fixes stale blob URL after reload)', () => {
    const track: TimelineTrack = {
      id: 'track-1',
      name: 'Overlay',
      height: 80,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 1,
      items: [
        {
          id: 'clip-1',
          trackId: 'track-1',
          type: 'lottie',
          mediaId: 'media-lottie',
          // Dead blob URL from a previous session, as loaded from disk.
          src: 'blob:stale-url',
          frameRate: 30,
          totalFrames: 90,
          label: 'spinner.lottie',
          from: 0,
          durationInFrames: 90,
        },
      ],
    }

    const result = buildPreviewCompositionData({
      combinedTracks: [track],
      fps: 30,
      items: track.items,
      keyframes: [],
      transitions: [],
      resolvedUrls: new Map([['media-lottie', 'blob://fresh-lottie']]),
      useProxy: false,
      blobUrlVersion: 0,
      project: { width: 1920, height: 1080, backgroundColor: '#000000' },
    })

    const lottieItem = result.inputProps.tracks[0]?.items[0]
    expect(lottieItem?.type).toBe('lottie')
    if (lottieItem && 'src' in lottieItem) {
      expect(lottieItem.src).toBe('blob://fresh-lottie')
    }
  })

  it('hands back the same clips and captions until something about them changes', () => {
    const talk: TimelineItem = {
      id: 'talk',
      trackId: 'track-1',
      type: 'video',
      mediaId: 'talk-media',
      src: '',
      label: 'Talk',
      from: 0,
      durationInFrames: 60,
      transcriptCaptions: {
        type: 'transcript',
        mediaId: 'talk-media',
        enabled: true,
        cues: [{ id: 'cue', startSeconds: 0, endSeconds: 1, text: 'Hello' }],
      },
    } as TimelineItem
    const title: TimelineItem = {
      id: 'title',
      trackId: 'track-1',
      type: 'text',
      text: 'Title',
      color: '#ffffff',
      label: 'Title',
      from: 60,
      durationInFrames: 30,
    }
    const build = (items: TimelineItem[], url: string) => {
      const track = {
        id: 'track-1',
        name: 'Video',
        height: 80,
        locked: false,
        visible: true,
        muted: false,
        solo: false,
        order: 1,
        items,
      }
      const { inputProps, fastScrubPreviewItems } = buildPreviewCompositionData({
        combinedTracks: [track],
        fps: 30,
        items,
        keyframes: [],
        transitions: [],
        resolvedUrls: new Map([['talk-media', url]]),
        useProxy: false,
        blobUrlVersion: 0,
        project: { width: 1920, height: 1080 },
        resolveProxyUrlFn: () => null,
      })
      const byId = new Map(fastScrubPreviewItems.map((item) => [item.id, item]))
      expect(inputProps.tracks[0]?.items[0]).toBe(byId.get('talk'))
      return { talk: byId.get('talk'), captions: byId.get('virtual-transcript-talk') }
    }

    const first = build([talk, title], 'blob:a')
    expect(first.captions?.type).toBe('subtitle')

    const afterTitleEdit = build([talk, { ...title, text: 'Edited' }], 'blob:a')
    expect(afterTitleEdit.talk).toBe(first.talk)
    expect(afterTitleEdit.captions).toBe(first.captions)

    const afterClipEdit = build([{ ...talk, durationInFrames: 40 }, title], 'blob:a')
    expect(afterClipEdit.talk).not.toBe(first.talk)
    expect(afterClipEdit.captions).not.toBe(first.captions)

    const afterNewUrl = build([talk, title], 'blob:b')
    expect(afterNewUrl.talk).toMatchObject({ src: 'blob:b', audioSrc: 'blob:b' })
  })

  it('falls back to default duration for empty timelines', () => {
    const result = buildPreviewCompositionData({
      combinedTracks: [],
      fps: 30,
      items: [],
      keyframes: [],
      transitions: [],
      resolvedUrls: new Map(),
      useProxy: true,
      blobUrlVersion: 0,
      project: { width: 1280, height: 720 },
    })

    expect(result.totalFrames).toBe(900)
    expect(result.playerRenderSize).toEqual({ width: 1280, height: 720 })
  })

  it('uses an already-acquired blob URL before resolvedUrls catches up', () => {
    const track: TimelineTrack = {
      id: 'track-1',
      name: 'Video',
      height: 80,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 1,
      items: [
        {
          id: 'clip-1',
          trackId: 'track-1',
          type: 'video',
          mediaId: 'media-1',
          src: '',
          label: 'Clip',
          from: 0,
          durationInFrames: 90,
        },
      ],
    }

    const result = buildPreviewCompositionData({
      combinedTracks: [track],
      fps: 30,
      items: track.items,
      keyframes: [],
      transitions: [],
      resolvedUrls: new Map(),
      useProxy: false,
      blobUrlVersion: 1,
      project: { width: 1920, height: 1080 },
      getBlobUrlFn: (mediaId) => (mediaId === 'media-1' ? 'blob://warm-audio' : null),
    })

    const playbackVideoItem = result.inputProps.tracks[0]?.items[0]
    expect(playbackVideoItem?.type).toBe('video')
    if (playbackVideoItem?.type === 'video') {
      expect(playbackVideoItem.src).toBe('blob://warm-audio')
      expect(playbackVideoItem.audioSrc).toBe('blob://warm-audio')
    }
  })

  it('preserves bus and track EQ in preview composition props', () => {
    const track: TimelineTrack = {
      id: 'track-1',
      name: 'Audio 1',
      height: 80,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 1,
      audioEq: {
        lowGainDb: 3,
        lowCutEnabled: true,
        lowCutFrequencyHz: 80,
      },
      items: [
        {
          id: 'clip-1',
          trackId: 'track-1',
          type: 'audio',
          mediaId: 'media-1',
          src: '',
          label: 'VO',
          from: 0,
          durationInFrames: 120,
        },
      ],
    }

    const busAudioEq = {
      highGainDb: -4,
      highCutEnabled: true,
      highCutFrequencyHz: 9000,
    }

    const result = buildPreviewCompositionData({
      combinedTracks: [track],
      fps: 30,
      items: track.items,
      keyframes: [],
      transitions: [],
      busAudioEq,
      resolvedUrls: new Map([['media-1', 'blob://audio']]),
      useProxy: false,
      blobUrlVersion: 0,
      project: { width: 1920, height: 1080, backgroundColor: '#000000' },
    })

    expect(result.inputProps.busAudioEq).toEqual(busAudioEq)
    expect(result.fastScrubInputProps.busAudioEq).toEqual(busAudioEq)
    expect(result.inputProps.tracks[0]?.audioEq).toEqual(track.audioEq)
    expect(result.fastScrubInputProps.tracks[0]?.audioEq).toEqual(track.audioEq)
  })
})

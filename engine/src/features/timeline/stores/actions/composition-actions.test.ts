import { beforeEach, describe, expect, it } from 'vite-plus/test'
import type { AudioItem, CompositionItem, TimelineItem, VideoItem } from '@/types/timeline'
import { useSelectionStore } from '@/shared/state/selection'
import { useProjectStore } from '@/features/timeline/deps/projects'
import {
  makeTimelineAudioItem,
  makeTimelineTrack as makeTrack,
  makeTimelineVideoItem,
  resetTimelineCompositionTestState,
  setDefaultRootTimelineTracks,
} from '@/features/timeline/test-helpers'
import { useItemsStore } from '../items-store'
import { useTransitionsStore } from '../transitions-store'
import { useKeyframesStore } from '../keyframes-store'
import { ROOT_HISTORY_CONTEXT, useTimelineCommandStore } from '../timeline-command-store'
import { setEditGuards } from '../edit-guards'
import { useTimelineSettingsStore } from '../timeline-settings-store'
import { useCompositionsStore } from '../compositions-store'
import { useCompositionNavigationStore } from '../composition-navigation-store'
import { useEditorStore } from '@/shared/state/editor'
import {
  createMotionClip,
  createPreComp,
  deleteCompoundClips,
  dissolvePreComp,
  getCompoundClipDeletionImpact,
  renameCompoundClip,
} from './composition-actions'
import { splitItem, updateItem } from './item-actions'
import { extractAudioSegments } from '@/runtime/renderer/audio/planning'

function makeVideoItem(overrides: Partial<VideoItem> = {}): VideoItem {
  return makeTimelineVideoItem({ linkedGroupId: 'group-1', ...overrides })
}

function makeAudioItem(overrides: Partial<AudioItem> = {}): AudioItem {
  return makeTimelineAudioItem({ label: 'clip.mp4', linkedGroupId: 'group-1', ...overrides })
}

describe('composition-actions split wrappers', () => {
  beforeEach(() => {
    resetTimelineCompositionTestState()
    useTimelineCommandStore.getState().clearHistory()
    useCompositionNavigationStore.getState().resetToRoot()
    useSelectionStore.getState().clearSelection()
    useTimelineSettingsStore.getState().setFps(30)
    useEditorStore.setState({ linkedSelectionEnabled: true })
    useProjectStore.getState().setCurrentProject({
      id: 'project-1',
      name: 'Project',
      description: '',
      createdAt: 0,
      updatedAt: 0,
      duration: 120,
      metadata: {
        width: 1920,
        height: 1080,
        fps: 30,
      },
    })
  })

  it('creates linked compound video and audio wrappers on paired tracks', () => {
    setDefaultRootTimelineTracks()
    useItemsStore.getState().setItems([makeVideoItem(), makeAudioItem()])

    useSelectionStore.getState().selectItems(['video-1'])

    const created = createPreComp('Compound 1')

    expect(created).toMatchObject({ type: 'composition', trackId: 'track-v1', label: 'Compound 1' })
    expect(useCompositionsStore.getState().compositions).toHaveLength(1)
    expect(
      useCompositionsStore
        .getState()
        .compositions[0]?.tracks.map((track) => `${track.name}:${track.kind}`),
    ).toEqual(['V1:video', 'A1:audio'])

    const wrapperItems = useItemsStore.getState().items
    expect(wrapperItems).toHaveLength(2)
    const visualWrapper = wrapperItems.find((item) => item.type === 'composition')
    const audioWrapper = wrapperItems.find((item) => item.type === 'audio' && item.compositionId)
    expect(visualWrapper).toMatchObject({
      trackId: 'track-v1',
      sourceStart: 0,
      sourceEnd: 60,
      sourceDuration: 60,
    })
    expect(audioWrapper).toMatchObject({
      trackId: 'track-a1',
      compositionId: visualWrapper?.compositionId,
      sourceStart: 0,
      sourceEnd: 60,
      sourceDuration: 60,
    })
    expect(audioWrapper?.linkedGroupId).toBe(visualWrapper?.linkedGroupId)
  })

  it('promotes a clip and its animation into a Motion composition', () => {
    setDefaultRootTimelineTracks()
    const video = makeVideoItem({
      motionModifiers: [
        {
          id: 'drift-1',
          type: 'float-drift',
          enabled: true,
          amplitude: 1,
          frequency: 0.5,
          phaseFrames: 0,
          seed: 4,
        },
      ],
    })
    useItemsStore.getState().setItems([video, makeAudioItem()])
    useSelectionStore.getState().selectItems([video.id])

    const created = createMotionClip('clip.mp4 Motion')

    expect(created).toMatchObject({ type: 'composition', label: 'clip.mp4 Motion' })
    const composition = useCompositionsStore
      .getState()
      .getComposition(created && 'compositionId' in created ? created.compositionId! : '')
    expect(composition?.editorKind).toBe('composite-2d')
    expect(composition?.items.find((item) => item.type === 'video')?.motionModifiers).toEqual(
      video.motionModifiers,
    )
    expect(useEditorStore.getState().workspace).toBe('motion')
  })

  it('dissolves linked compound wrappers back to original tracks', () => {
    setDefaultRootTimelineTracks()
    useItemsStore.getState().setItems([makeVideoItem(), makeAudioItem()])
    useSelectionStore.getState().selectItems(['video-1'])

    createPreComp('Compound 1')

    const visualWrapper = useItemsStore.getState().items.find((item) => item.type === 'composition')
    expect(visualWrapper).toBeDefined()

    expect(dissolvePreComp(visualWrapper!.id)).toBe(true)

    const restoredItems = useItemsStore.getState().items
    expect(restoredItems).toHaveLength(2)
    expect(restoredItems.find((item) => item.type === 'video')).toMatchObject({
      trackId: 'track-v1',
      from: 0,
      durationInFrames: 60,
    })
    expect(
      restoredItems.find((item) => item.type === 'audio' && !item.compositionId),
    ).toMatchObject({ trackId: 'track-a1', from: 0, durationInFrames: 60 })
    expect(useCompositionsStore.getState().compositions).toHaveLength(0)
  })

  it('carries ducking routes into a compound clip and back out onto new tracks', () => {
    const sidechain = {
      enabled: true,
      thresholdDb: -30,
      reductionDb: 12,
      attackSec: 0.08,
      releaseSec: 0.25,
    }
    useItemsStore.getState().setTracks([
      makeTrack({
        id: 'music',
        name: 'A1',
        kind: 'audio',
        order: 0,
        volume: -4,
        sidechain: { ...sidechain, sourceTrackIds: ['voice', 'guest'] },
      }),
      makeTrack({ id: 'voice', name: 'A2', kind: 'audio', order: 1, volume: -6 }),
      makeTrack({ id: 'guest', name: 'A3', kind: 'audio', order: 2 }),
    ])
    const clip = (label: string, trackId: string) =>
      makeAudioItem({ id: label, label, trackId, linkedGroupId: undefined })
    useItemsStore.getState().setItems([clip('bed', 'music'), clip('speech', 'voice')])
    useSelectionStore.getState().selectItems(['bed', 'speech'])

    createPreComp('Compound 1')

    const composition = useCompositionsStore.getState().compositions[0]!
    const subTrack = (label: string) =>
      composition.tracks.find(
        (track) => track.id === composition.items.find((item) => item.label === label)?.trackId,
      )
    // The guest track stays outside the compound, so the nested route drops it.
    expect(subTrack('bed')?.sidechain).toEqual({
      ...sidechain,
      sourceTrackIds: [subTrack('speech')!.id],
    })

    // Occupy every other track so dissolving has to add a new one for the bed.
    const wrapper = useItemsStore.getState().items.find((item) => item.type === 'audio')!
    const { tracks: rootTracks, items: rootItems } = useItemsStore.getState()
    useItemsStore
      .getState()
      .setItems([
        ...rootItems,
        ...rootTracks
          .filter((track) => track.id !== wrapper.trackId)
          .map((track) => clip(`block-${track.id}`, track.id)),
      ])
    expect(dissolvePreComp(wrapper.id)).toBe(true)

    const { items, tracks } = useItemsStore.getState()
    const restoredTrack = (label: string) =>
      tracks.find((track) => track.id === items.find((item) => item.label === label)?.trackId)
    expect(restoredTrack('speech')?.id).toBe(wrapper.trackId)
    expect(rootTracks.map((track) => track.id)).not.toContain(restoredTrack('bed')?.id)
    // Out from under the wrapper's fader, the bed's new track takes it on.
    expect(restoredTrack('bed')?.volume).toBe(-4)
    expect(restoredTrack('bed')?.sidechain).toEqual({
      ...sidechain,
      sourceTrackIds: [wrapper.trackId],
    })
  })

  describe('ducked sources', () => {
    const route = {
      enabled: true,
      thresholdDb: -30,
      reductionDb: 12,
      attackSec: 0.08,
      releaseSec: 0.25,
    }
    const clip = (label: string, trackId: string, volume?: number) =>
      makeAudioItem({
        id: label,
        label,
        trackId,
        volume,
        src: `blob:${label}`,
        linkedGroupId: undefined,
      })
    const trackOf = (label: string) => {
      const { items, tracks } = useItemsStore.getState()
      return tracks.find(
        (track) => track.id === items.find((item) => item.label === label)?.trackId,
      )
    }
    const routeOf = (trackId: string) =>
      useItemsStore.getState().tracks.find((track) => track.id === trackId)?.sidechain
    const audioWrapper = () =>
      useItemsStore.getState().items.find((item) => item.type === 'audio' && item.compositionId)!

    // The gain and key track the export mixer plans for each clip.
    function plannedMix() {
      const { items, tracks } = useItemsStore.getState()
      const segments = extractAudioSegments(
        {
          fps: 30,
          tracks: tracks.map((track) => ({
            ...track,
            items: items.filter((item) => item.trackId === track.id),
          })),
        },
        30,
      )
      return Object.fromEntries(
        segments.map((segment) => [
          segment.src,
          { trackId: segment.trackId, volume: segment.volume },
        ]),
      )
    }

    it('keeps a compounded source at its planned gain and key, with both faders still live', () => {
      useItemsStore.getState().setTracks([
        makeTrack({ id: 'voice', name: 'A1', kind: 'audio', order: 0, volume: -6 }),
        makeTrack({
          id: 'music',
          name: 'A2',
          kind: 'audio',
          order: 1,
          sidechain: { ...route, sourceTrackIds: ['voice'] },
        }),
      ])
      useItemsStore.getState().setItems([clip('speech', 'voice', -20), clip('bed', 'music')])
      const original = plannedMix()
      expect(original['blob:speech']).toEqual({ trackId: 'voice', volume: -26 })

      createPreComp('Voice', ['speech'])
      expect(plannedMix()).toEqual(original)
      expect(routeOf('music')).toEqual({ ...route, sourceTrackIds: ['voice'] })

      expect(dissolvePreComp(audioWrapper().id)).toBe(true)
      expect(trackOf('speech')?.id).toBe('voice')
      expect(plannedMix()).toEqual(original)

      createPreComp('Voice', [
        useItemsStore.getState().items.find((item) => item.label === 'speech')!.id,
      ])
      useItemsStore
        .getState()
        .setTracks(
          useItemsStore
            .getState()
            .tracks.map((track) => (track.id === 'voice' ? { ...track, volume: -12 } : track)),
        )
      expect(plannedMix()['blob:speech']?.volume).toBe(-32)
      const composition = useCompositionsStore.getState().compositions[0]!
      useCompositionsStore.getState().updateComposition(composition.id, {
        tracks: composition.tracks.map((track) => ({ ...track, volume: 4 })),
      })
      expect(plannedMix()['blob:speech']?.volume).toBe(-28)
    })

    it('returns dissolved clips to the tracks they were compounded from', () => {
      useItemsStore.getState().setTracks([
        makeTrack({ id: 'voice', name: 'A1', kind: 'audio', order: 0 }),
        makeTrack({ id: 'spare', name: 'A2', kind: 'audio', order: 1 }),
        makeTrack({
          id: 'music',
          name: 'A3',
          kind: 'audio',
          order: 2,
          sidechain: { ...route, sourceTrackIds: ['voice'] },
        }),
      ])
      useItemsStore.getState().setItems([clip('speech', 'voice'), clip('bed', 'music')])

      createPreComp('Mix', ['speech', 'bed'])
      expect(dissolvePreComp(audioWrapper().id)).toBe(true)

      expect(trackOf('speech')?.id).toBe('voice')
      expect(trackOf('bed')?.id).toBe('music')
      expect(routeOf('music')).toEqual({ ...route, sourceTrackIds: ['voice'] })
    })

    it('re-keys a reused lane from the compound only where it has no routing of its own', () => {
      useItemsStore.getState().setTracks([
        makeTrack({ id: 'voice', name: 'A1', kind: 'audio', order: 0 }),
        makeTrack({ id: 'spare', name: 'A2', kind: 'audio', order: 1 }),
        makeTrack({
          id: 'music',
          name: 'A3',
          kind: 'audio',
          order: 2,
          sidechain: { ...route, sourceTrackIds: ['voice'] },
        }),
        makeTrack({
          id: 'sfx',
          name: 'A4',
          kind: 'audio',
          order: 3,
          sidechain: { ...route, sourceTrackIds: ['voice', 'foley'] },
        }),
        makeTrack({ id: 'foley', name: 'A5', kind: 'audio', order: 4 }),
      ])
      useItemsStore
        .getState()
        .setItems([clip('speech', 'voice'), clip('bed', 'music'), clip('hits', 'sfx')])
      createPreComp('Mix', ['speech', 'bed', 'hits'])

      // Taking the speech's lane sends it to the free lane above instead.
      const wrapper = audioWrapper()
      useItemsStore.getState().setItems([...useItemsStore.getState().items, clip('block', 'voice')])
      expect(dissolvePreComp(wrapper.id)).toBe(true)

      expect(trackOf('speech')?.id).toBe('spare')
      expect(routeOf('music')).toEqual({ ...route, sourceTrackIds: ['spare'] })
      // The effects lane also keys from a track outside the compound: its routing is its own.
      expect(trackOf('hits')?.id).toBe('sfx')
      expect(routeOf('sfx')).toEqual({ ...route, sourceTrackIds: ['voice', 'foley'] })
    })
  })

  it('dissolves only the selected split wrapper window and keeps sibling wrappers', () => {
    setDefaultRootTimelineTracks()
    useItemsStore.getState().setItems([makeVideoItem(), makeAudioItem()])
    useSelectionStore.getState().selectItems(['video-1'])

    const created = createPreComp('Compound 1')
    expect(created?.type).toBe('composition')
    splitItem(created!.id, 30)

    expect(dissolvePreComp(created!.id)).toBe(true)

    const items = useItemsStore.getState().items
    expect(items.find((item) => item.type === 'video' && !item.compositionId)).toMatchObject({
      trackId: 'track-v1',
      from: 0,
      durationInFrames: 30,
      sourceStart: 0,
      sourceEnd: 30,
    })
    expect(items.find((item) => item.type === 'audio' && !item.compositionId)).toMatchObject({
      trackId: 'track-a1',
      from: 0,
      durationInFrames: 30,
      sourceStart: 0,
      sourceEnd: 30,
    })
    expect(items.filter((item) => item.type === 'composition')).toHaveLength(1)
    expect(items.filter((item) => item.type === 'audio' && item.compositionId)).toHaveLength(1)
    expect(useCompositionsStore.getState().compositions).toHaveLength(1)
  })

  it('preserves internal transitions when dissolving a compound clip', () => {
    useItemsStore
      .getState()
      .setTracks([makeTrack({ id: 'track-v1', name: 'V1', kind: 'video', order: 0 })])
    useItemsStore.getState().setItems([
      makeVideoItem({
        id: 'video-1',
        trackId: 'track-v1',
        from: 0,
        durationInFrames: 60,
        sourceStart: 0,
        sourceEnd: 60,
        sourceDuration: 120,
      }),
      makeVideoItem({
        id: 'video-2',
        trackId: 'track-v1',
        from: 60,
        durationInFrames: 60,
        label: 'clip-2.mp4',
        src: 'blob:video-2',
        mediaId: 'media-2',
        linkedGroupId: undefined,
        sourceStart: 60,
        sourceEnd: 120,
        sourceDuration: 180,
      }),
    ])
    useTransitionsStore.getState().setTransitions([
      {
        id: 'transition-1',
        leftClipId: 'video-1',
        rightClipId: 'video-2',
        trackId: 'track-v1',
        type: 'crossfade',
        durationInFrames: 12,
        presentation: 'fade',
        timing: 'linear',
        alignment: 0.5,
      },
    ])
    useSelectionStore.getState().selectItems(['video-1', 'video-2'])

    const created = createPreComp('Compound 1')
    expect(created?.type).toBe('composition')
    expect(useCompositionsStore.getState().compositions[0]?.transitions).toHaveLength(1)

    expect(dissolvePreComp(created!.id)).toBe(true)

    const restoredItems = useItemsStore.getState().items.filter((item) => item.type === 'video')
    const restoredIds = new Set(restoredItems.map((item) => item.id))
    const restoredTransitions = useTransitionsStore.getState().transitions

    expect(restoredItems).toHaveLength(2)
    expect(restoredTransitions).toHaveLength(1)
    expect(restoredTransitions[0]).toMatchObject({
      type: 'crossfade',
      durationInFrames: 12,
      trackId: 'track-v1',
      timing: 'linear',
      alignment: 0.5,
    })
    expect(restoredIds.has(restoredTransitions[0]!.leftClipId)).toBe(true)
    expect(restoredIds.has(restoredTransitions[0]!.rightClipId)).toBe(true)
  })

  it('keeps a shared compound definition when dissolving one instance and another still exists', () => {
    useItemsStore
      .getState()
      .setTracks([makeTrack({ id: 'track-v1', name: 'V1', kind: 'video', order: 0 })])
    useItemsStore.getState().setItems([
      {
        id: 'comp-a-first',
        type: 'composition',
        trackId: 'track-v1',
        from: 0,
        durationInFrames: 60,
        label: 'Comp A',
        compositionId: 'comp-a',
        compositionWidth: 1920,
        compositionHeight: 1080,
        transform: { x: 0, y: 0, rotation: 0, opacity: 1 },
      },
      {
        id: 'comp-a-second',
        type: 'composition',
        trackId: 'track-v1',
        from: 80,
        durationInFrames: 60,
        label: 'Comp A',
        compositionId: 'comp-a',
        compositionWidth: 1920,
        compositionHeight: 1080,
        transform: { x: 0, y: 0, rotation: 0, opacity: 1 },
      },
    ])
    useCompositionsStore.getState().setCompositions([
      {
        id: 'comp-a',
        name: 'Comp A',
        tracks: [makeTrack({ id: 'comp-track-v1', name: 'V1', kind: 'video', order: 0 })],
        items: [makeVideoItem({ id: 'nested-video', trackId: 'comp-track-v1' })],
        transitions: [],
        keyframes: [],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 60,
      },
    ])

    expect(dissolvePreComp('comp-a-first')).toBe(true)

    expect(useCompositionsStore.getState().getComposition('comp-a')).toBeDefined()
    expect(useItemsStore.getState().items.some((item) => item.id === 'comp-a-second')).toBe(true)
    expect(
      useItemsStore
        .getState()
        .items.some((item) => item.type === 'video' && item.id !== 'comp-a-second'),
    ).toBe(true)
  })

  it('creates compound clip track with video kind when selection is a single mask shape', () => {
    useItemsStore
      .getState()
      .setTracks([makeTrack({ id: 'track-v1', name: 'V1', kind: 'video', order: 0 })])
    useItemsStore.getState().setItems([
      {
        id: 'shape-mask-1',
        type: 'shape',
        trackId: 'track-v1',
        from: 0,
        durationInFrames: 60,
        label: 'Mask',
        shapeType: 'rectangle',
        fillColor: '#ffffff',
        isMask: true,
      },
    ])
    useSelectionStore.getState().selectItems(['shape-mask-1'])

    const created = createPreComp('Compound Mask')
    expect(created).toMatchObject({ type: 'composition', trackId: 'track-v1' })

    const subComp = useCompositionsStore.getState().compositions[0]
    expect(subComp).toBeDefined()
    expect(subComp!.tracks).toHaveLength(1)
    const subTrack = subComp!.tracks[0]!
    expect(subTrack.kind).toBe('video')
    expect(subComp!.items).toHaveLength(1)
    const subItem = subComp!.items[0]!
    expect(subItem.trackId).toBe(subTrack.id)
    expect(subItem.type).toBe('shape')
    expect(subItem.type === 'shape' && subItem.isMask).toBe(true)

    useCompositionNavigationStore.getState().enterComposition(subComp!.id, 'Compound Mask')
    const loadedTracks = useItemsStore.getState().tracks
    expect(loadedTracks).toHaveLength(1)
    expect(loadedTracks[0]!.kind).toBe('video')
    expect(loadedTracks[0]!.id).toBe(subTrack.id)
    const loadedItems = useItemsStore.getState().items
    expect(loadedItems).toHaveLength(1)
    expect(loadedItems[0]!.trackId).toBe(subTrack.id)
    const loadedItem = loadedItems[0]!
    expect(loadedItem.type === 'shape' && loadedItem.isMask).toBe(true)
  })

  it('creates nested compound clips while editing inside another compound clip', () => {
    useItemsStore.getState().setTracks([])
    useItemsStore.getState().setItems([])
    useCompositionsStore.getState().setCompositions([
      {
        id: 'comp-parent',
        name: 'Parent',
        tracks: [makeTrack({ id: 'comp-track-v1', name: 'V1', kind: 'video', order: 0 })],
        items: [
          makeVideoItem({
            id: 'nested-video-1',
            trackId: 'comp-track-v1',
            from: 0,
            durationInFrames: 40,
            sourceStart: 0,
            sourceEnd: 40,
            sourceDuration: 120,
          }),
          makeVideoItem({
            id: 'nested-video-2',
            trackId: 'comp-track-v1',
            from: 40,
            durationInFrames: 40,
            label: 'nested-2.mp4',
            src: 'blob:nested-2',
            mediaId: 'media-2',
            linkedGroupId: undefined,
            sourceStart: 40,
            sourceEnd: 80,
            sourceDuration: 120,
          }),
        ],
        transitions: [],
        keyframes: [],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 80,
      },
    ])

    useCompositionNavigationStore.getState().enterComposition('comp-parent', 'Parent')
    useSelectionStore.getState().selectItems(['nested-video-1', 'nested-video-2'])

    const created = createPreComp('Nested Compound')

    expect(created).toMatchObject({ type: 'composition', label: 'Nested Compound' })
    expect(useCompositionNavigationStore.getState().activeCompositionId).toBe('comp-parent')
    expect(useCompositionsStore.getState().compositions).toHaveLength(2)
    expect(
      useItemsStore.getState().items.filter((item) => item.type === 'composition'),
    ).toHaveLength(1)
  })

  it('preserves compound audio tracks when wrapping a compound clip with linked selection off', () => {
    useEditorStore.setState({ linkedSelectionEnabled: false })
    setDefaultRootTimelineTracks()
    useItemsStore.getState().setItems([
      {
        id: 'comp-visual',
        type: 'composition',
        trackId: 'track-v1',
        from: 0,
        durationInFrames: 60,
        label: 'Compound 1',
        compositionId: 'comp-1',
        linkedGroupId: 'linked-1',
        compositionWidth: 1920,
        compositionHeight: 1080,
        transform: { x: 0, y: 0, rotation: 0, opacity: 1 },
      },
      {
        id: 'comp-audio',
        type: 'audio',
        trackId: 'track-a1',
        from: 0,
        durationInFrames: 60,
        label: 'Compound 1',
        compositionId: 'comp-1',
        linkedGroupId: 'linked-1',
        src: '',
      } satisfies AudioItem,
    ])
    useCompositionsStore.getState().setCompositions([
      {
        id: 'comp-1',
        name: 'Compound 1',
        tracks: [
          makeTrack({ id: 'comp-track-v1', name: 'V1', kind: 'video', order: 0 }),
          makeTrack({ id: 'comp-track-a1', name: 'A1', kind: 'audio', order: 1 }),
        ],
        items: [
          makeVideoItem({
            id: 'nested-video',
            trackId: 'comp-track-v1',
          }),
          makeAudioItem({
            id: 'nested-audio',
            trackId: 'comp-track-a1',
          }),
        ],
        transitions: [],
        keyframes: [],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 60,
      },
    ])

    useSelectionStore.getState().selectItems(['comp-visual'])

    const created = createPreComp('Wrapped Compound')

    expect(created).toMatchObject({ type: 'composition', label: 'Wrapped Compound' })
    expect(useCompositionsStore.getState().compositions).toHaveLength(2)

    const createdComposition = useCompositionsStore
      .getState()
      .compositions.find((composition) => composition.id === created?.compositionId)
    expect(createdComposition?.tracks.map((track) => `${track.name}:${track.kind}`)).toEqual([
      'V1:video',
      'A1:audio',
    ])
    expect(createdComposition?.items.filter((item) => item.type === 'composition')).toHaveLength(1)
    expect(
      createdComposition?.items.filter(
        (item) => item.type === 'audio' && item.compositionId === 'comp-1',
      ),
    ).toHaveLength(1)
  })

  it('deletes compound clips across the root timeline, nested compounds, and open editor state', () => {
    setDefaultRootTimelineTracks()
    useItemsStore.getState().setItems([
      {
        id: 'root-comp-a-video',
        type: 'composition',
        trackId: 'track-v1',
        from: 0,
        durationInFrames: 60,
        label: 'Comp A',
        compositionId: 'comp-a',
        compositionWidth: 1920,
        compositionHeight: 1080,
        transform: { x: 0, y: 0, rotation: 0, opacity: 1 },
      },
      {
        id: 'root-comp-a-audio',
        type: 'audio',
        trackId: 'track-a1',
        from: 0,
        durationInFrames: 60,
        label: 'Comp A',
        compositionId: 'comp-a',
        src: '',
      } satisfies AudioItem,
    ])
    useCompositionsStore.getState().setCompositions([
      {
        id: 'comp-a',
        name: 'Comp A',
        tracks: [makeTrack({ id: 'comp-a-track-v1', name: 'V1', kind: 'video', order: 0 })],
        items: [
          makeVideoItem({
            id: 'comp-a-video',
            trackId: 'comp-a-track-v1',
          }),
        ],
        transitions: [],
        keyframes: [],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 60,
      },
      {
        id: 'comp-b',
        name: 'Comp B',
        tracks: [
          makeTrack({ id: 'comp-b-track-v1', name: 'V1', kind: 'video', order: 0 }),
          makeTrack({ id: 'comp-b-track-a1', name: 'A1', kind: 'audio', order: 1 }),
        ],
        items: [
          {
            id: 'nested-comp-a-video',
            type: 'composition',
            trackId: 'comp-b-track-v1',
            from: 0,
            durationInFrames: 60,
            label: 'Comp A',
            compositionId: 'comp-a',
            compositionWidth: 1920,
            compositionHeight: 1080,
            transform: { x: 0, y: 0, rotation: 0, opacity: 1 },
          },
          {
            id: 'nested-comp-a-audio',
            type: 'audio',
            trackId: 'comp-b-track-a1',
            from: 0,
            durationInFrames: 60,
            label: 'Comp A',
            compositionId: 'comp-a',
            src: '',
          } satisfies AudioItem,
          makeVideoItem({
            id: 'comp-b-video',
            trackId: 'comp-b-track-v1',
            from: 70,
            linkedGroupId: undefined,
          }),
        ],
        transitions: [],
        keyframes: [
          {
            itemId: 'nested-comp-a-video',
            properties: [
              {
                property: 'opacity',
                keyframes: [{ id: 'kf-1', frame: 0, value: 1, easing: 'linear' }],
              },
            ],
          },
        ],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 130,
      },
    ])

    expect(getCompoundClipDeletionImpact(['comp-a'])).toEqual({
      rootReferenceCount: 2,
      nestedReferenceCount: 2,
      totalReferenceCount: 4,
    })

    useCompositionNavigationStore.getState().enterComposition('comp-b', 'Comp B')

    expect(deleteCompoundClips(['comp-a'])).toBe(true)

    expect(useCompositionNavigationStore.getState().activeCompositionId).toBe('comp-b')
    expect(useItemsStore.getState().items.some((item) => item.compositionId === 'comp-a')).toBe(
      false,
    )
    expect(useKeyframesStore.getState().keyframes).toHaveLength(0)
    expect(
      useCompositionsStore.getState().compositions.map((composition) => composition.id),
    ).toEqual(['comp-b'])
    expect(
      useCompositionsStore
        .getState()
        .compositions[0]?.items.some((item) => item.compositionId === 'comp-a'),
    ).toBe(false)

    useCompositionNavigationStore.getState().exitComposition()

    expect(useCompositionNavigationStore.getState().activeCompositionId).toBe(null)
    expect(useItemsStore.getState().items.some((item) => item.compositionId === 'comp-a')).toBe(
      false,
    )
  })

  describe('deleting a compound clip that is open', () => {
    const wrapperOf = (compositionId: string, id: string): CompositionItem => ({
      id,
      type: 'composition',
      trackId: 'track-v1',
      from: 60,
      durationInFrames: 60,
      label: compositionId,
      compositionId,
      compositionWidth: 1920,
      compositionHeight: 1080,
    })
    const mainIds = ['main-clip', 'outer-wrapper']
    const liveIds = () => useItemsStore.getState().items.map((item) => item.id)

    /** Main holds `outer`, which holds `inner`; one edit in Main, then one in `outer`. */
    function openCompoundClips(...path: string[]) {
      setDefaultRootTimelineTracks()
      const { tracks } = useItemsStore.getState()
      const composition = (id: string, items: TimelineItem[]) => ({
        id,
        name: id,
        tracks,
        items,
        transitions: [],
        keyframes: [],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 120,
      })
      const outerClip = makeVideoItem({ id: 'outer-clip' })
      useCompositionsStore
        .getState()
        .setCompositions([
          composition('outer', [outerClip, wrapperOf('inner', 'inner-wrapper')]),
          composition('inner', [makeVideoItem({ id: 'inner-clip' })]),
        ])
      useItemsStore
        .getState()
        .setItems([makeVideoItem({ id: 'main-clip' }), wrapperOf('outer', 'outer-wrapper')])
      updateItem('main-clip', { label: 'edited in Main' })
      for (const id of path) {
        useCompositionNavigationStore.getState().enterComposition(id, id)
        updateItem(`${id}-clip`, { label: `edited in ${id}` })
      }
    }

    it.each([
      ['itself open', ['outer']],
      ['a clip nested in it open', ['outer', 'inner']],
    ])('undoes to the timeline it was deleted from, with %s', (_, path) => {
      openCompoundClips(...path)

      deleteCompoundClips(['outer'])

      expect(liveIds()).toEqual(['main-clip'])
      const history = useTimelineCommandStore.getState()
      expect(history.activeContextKey).toBe(ROOT_HISTORY_CONTEXT)
      expect(history.undoStack.map((entry) => entry.command.type)).toEqual([
        'UPDATE_ITEM',
        'DELETE_COMPOUND_CLIPS',
      ])

      history.undo()
      expect(liveIds()).toEqual(mainIds)
      expect(
        useCompositionsStore.getState().compositionById['outer']?.items.map((item) => item.label),
      ).toEqual(['edited in outer', 'inner'])

      history.undo()
      expect(liveIds()).toEqual(mainIds)
      expect(useItemsStore.getState().itemById['main-clip']?.label).toBe('clip.mp4')
    })

    it('puts the timeline back when an edit guard refuses it', () => {
      openCompoundClips('outer')
      setEditGuards({ remove: () => false })

      deleteCompoundClips(['outer'])
      setEditGuards(null)

      expect(liveIds()).toEqual(mainIds)
      expect(useCompositionsStore.getState().compositionById['outer']).toBeDefined()
      expect(useTimelineCommandStore.getState().getLastCommandType()).toBe('UPDATE_ITEM')
    })
  })

  it('renames compound clips across wrapper labels and breadcrumbs', () => {
    setDefaultRootTimelineTracks()
    useItemsStore.getState().setItems([
      {
        id: 'root-comp-a-video',
        type: 'composition',
        trackId: 'track-v1',
        from: 0,
        durationInFrames: 60,
        label: 'Comp A',
        compositionId: 'comp-a',
        compositionWidth: 1920,
        compositionHeight: 1080,
        transform: { x: 0, y: 0, rotation: 0, opacity: 1 },
      },
      {
        id: 'root-comp-a-audio',
        type: 'audio',
        trackId: 'track-a1',
        from: 0,
        durationInFrames: 60,
        label: 'Comp A',
        compositionId: 'comp-a',
        src: '',
      } satisfies AudioItem,
    ])
    useCompositionsStore.getState().setCompositions([
      {
        id: 'comp-a',
        name: 'Comp A',
        tracks: [makeTrack({ id: 'comp-a-track-v1', name: 'V1', kind: 'video', order: 0 })],
        items: [
          makeVideoItem({
            id: 'comp-a-video',
            trackId: 'comp-a-track-v1',
          }),
        ],
        transitions: [],
        keyframes: [],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 60,
      },
      {
        id: 'comp-b',
        name: 'Comp B',
        tracks: [
          makeTrack({ id: 'comp-b-track-v1', name: 'V1', kind: 'video', order: 0 }),
          makeTrack({ id: 'comp-b-track-a1', name: 'A1', kind: 'audio', order: 1 }),
        ],
        items: [
          {
            id: 'nested-comp-a-video',
            type: 'composition',
            trackId: 'comp-b-track-v1',
            from: 0,
            durationInFrames: 60,
            label: 'Comp A',
            compositionId: 'comp-a',
            compositionWidth: 1920,
            compositionHeight: 1080,
            transform: { x: 0, y: 0, rotation: 0, opacity: 1 },
          },
          {
            id: 'nested-comp-a-audio',
            type: 'audio',
            trackId: 'comp-b-track-a1',
            from: 0,
            durationInFrames: 60,
            label: 'Comp A',
            compositionId: 'comp-a',
            src: '',
          } satisfies AudioItem,
        ],
        transitions: [],
        keyframes: [],
        fps: 30,
        width: 1920,
        height: 1080,
        durationInFrames: 60,
      },
    ])

    useCompositionNavigationStore.getState().enterComposition('comp-b', 'Comp B')

    expect(renameCompoundClip('comp-a', 'Renamed Comp')).toBe(true)

    expect(useCompositionsStore.getState().getComposition('comp-a')?.name).toBe('Renamed Comp')
    expect(
      useItemsStore
        .getState()
        .items.every((item) => item.compositionId !== 'comp-a' || item.label === 'Renamed Comp'),
    ).toBe(true)
    expect(
      useCompositionNavigationStore.getState().breadcrumbs.map((breadcrumb) => breadcrumb.label),
    ).toEqual(['Main Timeline', 'Comp B'])

    expect(renameCompoundClip('comp-b', 'Renamed Parent')).toBe(true)
    expect(
      useCompositionNavigationStore.getState().breadcrumbs.map((breadcrumb) => breadcrumb.label),
    ).toEqual(['Main Timeline', 'Renamed Parent'])

    useCompositionNavigationStore.getState().exitComposition()

    expect(
      useItemsStore
        .getState()
        .items.every((item) => item.compositionId !== 'comp-a' || item.label === 'Renamed Comp'),
    ).toBe(true)

    useCompositionNavigationStore.getState().enterComposition('comp-a', 'Renamed Comp')
    expect(
      useCompositionNavigationStore.getState().breadcrumbs.map((breadcrumb) => breadcrumb.label),
    ).toEqual(['Main Timeline', 'Renamed Comp'])
  })
})

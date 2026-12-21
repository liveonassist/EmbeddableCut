// @vitest-environment node

import { beforeEach, describe, expect, it } from 'vite-plus/test'
import type { AudioItem, VideoItem } from '@/types/timeline'
import type { Transition } from '@/types/transition'
import { useEditorStore } from '@/shared/state/editor'
import { useSelectionStore } from '@/shared/state/selection'
import { useKeyframesStore } from '../keyframes-store'
import { useItemsStore } from '../items-store'
import { useTimelineCommandStore } from '../timeline-command-store'
import { useTimelineSettingsStore } from '../timeline-settings-store'
import { useTransitionsStore } from '../transitions-store'
import { removeSilenceFromItems } from './edit/range-removal-actions'

function makeVideoItem(overrides: Partial<VideoItem> = {}): VideoItem {
  return {
    id: 'video-1',
    type: 'video',
    trackId: 'video-track',
    from: 0,
    durationInFrames: 300,
    label: 'clip.mp4',
    src: 'blob:video',
    mediaId: 'media-1',
    originId: 'origin-1',
    sourceStart: 0,
    sourceEnd: 300,
    sourceDuration: 300,
    sourceFps: 30,
    ...overrides,
  }
}

function makeAudioItem(overrides: Partial<AudioItem> = {}): AudioItem {
  return {
    id: 'audio-1',
    type: 'audio',
    trackId: 'audio-track',
    from: 0,
    durationInFrames: 300,
    label: 'clip.mp4',
    src: 'blob:audio',
    mediaId: 'media-1',
    originId: 'origin-1',
    sourceStart: 0,
    sourceEnd: 300,
    sourceDuration: 300,
    sourceFps: 30,
    ...overrides,
  }
}

function makeFade(overrides: Partial<Transition> = {}): Transition {
  return {
    id: 'fade',
    type: 'crossfade',
    presentation: 'fade',
    timing: 'linear',
    leftClipId: 'left',
    rightClipId: 'right',
    trackId: 'video-track',
    durationInFrames: 10,
    alignment: 0.5,
    ...overrides,
  }
}

function sourceSpans(type: 'audio' | 'video') {
  return useItemsStore
    .getState()
    .items.filter((item) => item.type === type)
    .toSorted((left, right) => left.from - right.from)
    .map((item) => ({
      from: item.from,
      durationInFrames: item.durationInFrames,
      sourceStart: item.sourceStart,
      sourceEnd: item.sourceEnd,
    }))
}

describe('removeSilenceFromItems', () => {
  beforeEach(() => {
    useTimelineCommandStore.getState().clearHistory()
    useTimelineSettingsStore.setState({ fps: 30, isDirty: false })
    useEditorStore.setState({ linkedSelectionEnabled: true })
    useItemsStore.getState().setItems([])
    useItemsStore.getState().setTracks([])
    useTransitionsStore.getState().setTransitions([])
    useKeyframesStore.getState().setKeyframes([])
    useSelectionStore.getState().clearSelection()
  })

  it('splits, removes, ripples, and restores a forward clip as one undo step', () => {
    useItemsStore.getState().setItems([makeVideoItem()])

    const result = removeSilenceFromItems(['video-1'], {
      'media-1': [{ start: 2, end: 4 }],
    })

    expect(result).toEqual({
      analyzedItemCount: 1,
      removedRangeCount: 1,
      removedItemCount: 1,
      splitCount: 2,
    })
    expect(sourceSpans('video')).toEqual([
      { from: 0, durationInFrames: 60, sourceStart: 0, sourceEnd: 60 },
      { from: 60, durationInFrames: 180, sourceStart: 120, sourceEnd: 300 },
    ])
    expect(useTimelineCommandStore.getState().getLastCommandType()).toBe('REMOVE_SILENCE')

    useTimelineCommandStore.getState().undo()
    expect(useItemsStore.getState().items).toEqual([makeVideoItem()])
  })

  it('maps source silence from sourceEnd toward sourceStart for reversed clips', () => {
    useItemsStore.getState().setItems([makeVideoItem({ isReversed: true })])

    const result = removeSilenceFromItems(['video-1'], {
      'media-1': [{ start: 2, end: 4 }],
    })

    expect(result.removedRangeCount).toBe(1)
    expect(sourceSpans('video')).toEqual([
      { from: 0, durationInFrames: 180, sourceStart: 120, sourceEnd: 300 },
      { from: 180, durationInFrames: 60, sourceStart: 0, sourceEnd: 60 },
    ])
  })

  it('reports one logical range when linked video and audio items are both removed', () => {
    useItemsStore
      .getState()
      .setItems([
        makeVideoItem({ linkedGroupId: 'group-1' }),
        makeAudioItem({ linkedGroupId: 'group-1' }),
      ])

    const result = removeSilenceFromItems(['video-1', 'audio-1'], {
      'media-1': [{ start: 2, end: 4 }],
    })

    expect(result.removedRangeCount).toBe(1)
    expect(result.removedItemCount).toBe(2)
    expect(sourceSpans('video')).toHaveLength(2)
    expect(sourceSpans('audio')).toHaveLength(2)
  })
  it('writes the clips no more often for many cuts, and keeps the transitions around them', () => {
    const cuts = 12
    const linked = {
      from: 60,
      durationInFrames: 735,
      sourceStart: 30,
      sourceEnd: 765,
      sourceDuration: 900,
      linkedGroupId: 'group-1',
    }
    const neighbour = { durationInFrames: 60, mediaId: 'other', sourceStart: 30, sourceEnd: 90 }
    useItemsStore
      .getState()
      .setItems([
        makeVideoItem({ id: 'before', originId: 'before', ...neighbour }),
        makeVideoItem(linked),
        makeAudioItem(linked),
        makeVideoItem({ id: 'after', originId: 'after', from: 795, ...neighbour }),
      ])
    useTransitionsStore
      .getState()
      .setTransitions([
        makeFade({ id: 'in', leftClipId: 'before', rightClipId: 'video-1' }),
        makeFade({ id: 'out', leftClipId: 'video-1', rightClipId: 'after' }),
      ])
    let writes = 0
    const stopCounting = useItemsStore.subscribe(() => {
      writes += 1
    })

    const result = removeSilenceFromItems(['video-1'], {
      // Fifteen frames of every sixty.
      'media-1': Array.from({ length: cuts }, (_, i) => ({ start: 2 + i * 2, end: 2.5 + i * 2 })),
    })
    stopCounting()

    expect(result).toMatchObject({ removedRangeCount: cuts, removedItemCount: cuts * 2 })
    const expectedPieces = [
      { from: 60, durationInFrames: 30, sourceStart: 30, sourceEnd: 60 },
      ...Array.from({ length: cuts - 1 }, (_, i) => ({
        from: 90 + i * 45,
        durationInFrames: 45,
        sourceStart: 75 + i * 60,
        sourceEnd: 120 + i * 60,
      })),
      { from: 585, durationInFrames: 30, sourceStart: 735, sourceEnd: 765 },
    ]
    expect(sourceSpans('audio')).toEqual(expectedPieces)
    expect(sourceSpans('video').slice(1, -1)).toEqual(expectedPieces)

    const { items, linkedItemsByItemId } = useItemsStore.getState()
    const videoPieces = items
      .filter((item) => item.type === 'video')
      .toSorted((left, right) => left.from - right.from)
      .slice(1, -1)
    for (const piece of videoPieces) {
      expect(linkedItemsByItemId[piece.id]?.map((item) => [item.type, item.from])).toEqual([
        ['video', piece.from],
        ['audio', piece.from],
      ])
    }
    expect(useTransitionsStore.getState().transitions).toEqual([
      makeFade({ id: 'in', leftClipId: 'before', rightClipId: 'video-1' }),
      makeFade({ id: 'out', leftClipId: videoPieces.at(-1)?.id, rightClipId: 'after' }),
    ])
    expect(writes).toBeLessThan(10)
  })

  it('marks the project dirty for a cut that leaves nothing silent enough to remove', () => {
    const source = { sourceDuration: 500, sourceStart: 100, sourceEnd: 400 }
    useItemsStore
      .getState()
      .setItems([
        makeVideoItem(source),
        makeVideoItem({ id: 'next', from: 300, mediaId: 'other', ...source }),
      ])
    // Reaches 60 frames into the clip, over the far end of the silence.
    useTransitionsStore
      .getState()
      .setTransitions([
        makeFade({ leftClipId: 'video-1', rightClipId: 'next', durationInFrames: 120 }),
      ])

    const result = removeSilenceFromItems(['video-1'], {
      'media-1': [{ start: 220 / 30, end: 350 / 30 }],
    })

    expect(result).toMatchObject({ splitCount: 1, removedItemCount: 0 })
    expect(useTimelineSettingsStore.getState().isDirty).toBe(true)
  })
})

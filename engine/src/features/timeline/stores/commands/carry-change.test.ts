// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  makeTimelineTrack,
  makeTimelineVideoItem,
  resetTimelineCompositionTestState,
} from '@/features/timeline/test-helpers'
import type { CompositionItem, TimelineItem } from '@/types/timeline'
import {
  createPreComp,
  deleteCompoundClips,
  renameCompoundClip,
} from '../actions/composition-actions'
import { addItem, moveItem, removeItems, updateItem } from '../actions/item-actions'
import { removeProjectItems } from '../actions/project-item-actions'
import { useCompositionNavigationStore } from '../composition-navigation-store'
import { useCompositionsStore } from '../compositions-store'
import { setEditGuards } from '../edit-guards'
import { useItemsStore } from '../items-store'
import { useKeyframesStore } from '../keyframes-store'
import { useTimelineCommandStore } from '../timeline-command-store'
import { usePlaybackStore } from '@/shared/state/playback'
import { useTransitionsStore } from '../transitions-store'

const navigation = () => useCompositionNavigationStore.getState()
const history = () => useTimelineCommandStore.getState()
const live = () => ({
  items: useItemsStore.getState().items,
  transitions: useTransitionsStore.getState().transitions,
  keyframes: useKeyframesStore.getState().keyframes,
})
const liveIds = () => live().items.map((item) => item.id)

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

/** Main and `outer` each hold a clip of `titles`; Main's has a transition and a keyframe. */
beforeEach(() => {
  resetTimelineCompositionTestState()
  const tracks = [
    makeTimelineTrack({ id: 'track-v1', name: 'V1', kind: 'video', order: 0 }),
    makeTimelineTrack({ id: 'track-v2', name: 'V2', kind: 'video', order: 1 }),
  ]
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
  const clip = (id: string) => makeTimelineVideoItem({ id, trackId: 'track-v1', from: 0 })
  useCompositionsStore
    .getState()
    .setCompositions([
      composition('outer', [clip('outer-clip'), wrapperOf('titles', 'outer-titles')]),
      composition('inner', [clip('inner-clip')]),
      composition('titles', [clip('titles-clip')]),
    ])
  useItemsStore.getState().setTracks(tracks)
  useItemsStore
    .getState()
    .setItems([
      clip('main-clip'),
      wrapperOf('titles', 'main-titles'),
      { ...wrapperOf('outer', 'main-outer'), trackId: 'track-v2' },
    ])
  useTransitionsStore.getState().setTransitions([
    {
      id: 'main-transition',
      type: 'crossfade',
      presentation: 'fade',
      timing: 'linear',
      leftClipId: 'main-clip',
      rightClipId: 'main-titles',
      trackId: 'track-v1',
      durationInFrames: 10,
    },
  ])
  useKeyframesStore.getState().setKeyframes([
    {
      itemId: 'main-titles',
      properties: [
        { property: 'opacity', keyframes: [{ id: 'k', frame: 0, value: 1, easing: 'linear' }] },
      ],
    },
  ])
})

afterEach(() => setEditGuards(null))

describe('a command that changes a parked timeline', () => {
  it.each([
    ['a compound clip', () => navigation().enterComposition('outer', 'outer')],
    ['a sequence tab', () => navigation().switchToSequence('outer')],
    [
      'a compound clip in another',
      () => {
        navigation().enterComposition('outer', 'outer')
        navigation().enterComposition('inner', 'inner')
      },
    ],
  ])('is undone and redone there too, from %s', (_, open) => {
    const main = live()
    open()

    deleteCompoundClips(['titles'])
    history().undo()
    navigation().resetToRoot()
    expect(live()).toEqual(main)
    expect(
      useCompositionsStore.getState().compositionById['outer']?.items.map((item) => item.id),
    ).toEqual(['outer-clip', 'outer-titles'])

    open()
    history().redo()
    navigation().resetToRoot()
    expect(liveIds()).toEqual(['main-clip', 'main-outer'])
    expect(live().transitions).toEqual([])
    expect(live().keyframes).toEqual([])
  })

  it('is undone without losing what was edited there since', () => {
    navigation().enterComposition('outer', 'outer')
    deleteCompoundClips(['titles'])
    navigation().exitComposition()
    updateItem('main-clip', { label: 'edited since' })
    removeProjectItems(['main-outer'])
    navigation().enterComposition('outer', 'outer')

    history().undo()
    navigation().exitComposition()

    expect(liveIds()).toEqual(['main-clip', 'main-titles'])
    expect(useItemsStore.getState().itemById['main-clip']?.label).toBe('edited since')
    expect(live().transitions).toHaveLength(1)
    expect(live().keyframes).toHaveLength(1)
  })

  it('reverts only the fields it changed of a clip that was moved since', () => {
    navigation().enterComposition('outer', 'outer')
    renameCompoundClip('titles', 'Credits')
    navigation().exitComposition()
    expect(useItemsStore.getState().itemById['main-titles']?.label).toBe('Credits')
    moveItem('main-titles', 200)
    navigation().enterComposition('outer', 'outer')

    history().undo()
    navigation().exitComposition()

    expect(useItemsStore.getState().itemById['main-titles']).toMatchObject({
      label: 'titles',
      from: 200,
    })
  })

  it('is undone in a compound clip that was closed when it ran', () => {
    navigation().enterComposition('inner', 'inner')
    deleteCompoundClips(['titles'])
    navigation().exitComposition()
    navigation().enterComposition('outer', 'outer')
    navigation().enterComposition('inner', 'inner')

    history().undo()
    navigation().exitComposition()

    expect(liveIds()).toEqual(['outer-clip', 'outer-titles'])
  })

  it("doesn't put a clip back on a track deleted since", () => {
    navigation().enterComposition('outer', 'outer')
    deleteCompoundClips(['titles'])
    navigation().exitComposition()
    const { items, tracks, setItems, setTracks } = useItemsStore.getState()
    setItems(items.filter((item) => item.trackId !== 'track-v1'))
    setTracks(tracks.filter((track) => track.id !== 'track-v1'))
    navigation().enterComposition('outer', 'outer')

    history().undo()
    navigation().exitComposition()

    expect(liveIds()).toEqual(['main-outer'])
    expect(live().transitions).toEqual([])
    expect(live().keyframes).toEqual([])
  })

  it('is shown to the edit guards, and put back there when they refuse it', () => {
    const main = live()
    const remove = vi.fn((items: readonly TimelineItem[]) =>
      items.every((item) => item.id !== 'main-titles'),
    )
    setEditGuards({ remove })
    navigation().enterComposition('outer', 'outer')

    deleteCompoundClips(['titles'])

    expect(remove).toHaveBeenCalledOnce()
    expect(history().canUndo).toBe(false)
    navigation().exitComposition()
    expect(live()).toEqual(main)
  })
})

describe('undoing in one timeline', () => {
  const itemsOf = (id: string) => useCompositionsStore.getState().compositionById[id]?.items ?? []
  const idsOf = (id: string) => itemsOf(id).map((item) => item.id)
  /** Runs `edit` in a compound clip and goes back to Main. */
  const inside = (id: string, edit: () => void) => {
    navigation().enterComposition(id, id)
    edit()
    navigation().resetToRoot()
  }

  it('keeps what was edited in the others since', () => {
    updateItem('main-clip', { label: 'first' })
    inside('outer', () => updateItem('outer-clip', { label: 'second' }))
    inside('inner', () => {
      updateItem('inner-clip', { label: 'third' })
      history().execute({ type: 'SET_MASTER' }, () =>
        usePlaybackStore.getState().setMasterBusDb(-6),
      )
    })
    renameCompoundClip('inner', 'Renamed')

    inside('outer', () => history().undo())
    expect(itemsOf('outer')[0]?.label).toBe('clip.mp4')
    expect(itemsOf('inner')[0]?.label).toBe('third')
    expect(useCompositionsStore.getState().compositionById['inner']?.name).toBe('Renamed')

    history().undo()
    history().undo()
    expect(useItemsStore.getState().itemById['main-clip']?.label).toBe('clip.mp4')
    expect(itemsOf('inner')[0]?.label).toBe('third')
    expect(usePlaybackStore.getState().masterBusDb).toBe(-6)
  })

  it('keeps a later value of the very field it changed', () => {
    inside('outer', () => renameCompoundClip('inner', 'Draft'))
    renameCompoundClip('inner', 'Final')

    inside('outer', () => history().undo())

    expect(useCompositionsStore.getState().compositionById['inner']?.name).toBe('Final')
  })

  it('redoes a compound clip with what was edited in it before the undo', () => {
    const wrapper = createPreComp('Made', ['main-clip'])!
    const made = wrapper.compositionId!
    inside(made, () => updateItem(itemsOf(made)[0]!.id, { label: 'edited inside' }))

    history().undo()
    expect(useCompositionsStore.getState().compositionById[made]).toBeUndefined()
    history().redo()

    expect(itemsOf(made).map((item) => item.label)).toEqual(['edited inside'])
  })

  it('leaves a compound clip that has been used elsewhere since', () => {
    const wrapper = createPreComp('Made', ['main-clip'])!
    const made = wrapper.compositionId!
    inside('inner', () => addItem(wrapperOf(made, 'reused')))

    history().undo()

    expect(liveIds()).toContain('main-clip')
    expect(liveIds()).not.toContain(wrapper.id)
    expect(idsOf('inner')).toEqual(['inner-clip', 'reused'])
    expect(useCompositionsStore.getState().compositionById[made]).toBeDefined()
  })

  it("doesn't put back a clip of a compound clip deleted since", () => {
    removeItems(['main-titles'])
    inside('outer', () => deleteCompoundClips(['titles']))

    history().undo()

    expect(liveIds()).toEqual(['main-clip', 'main-outer'])
    expect(live().transitions).toEqual([])
  })

  it("doesn't nest a compound clip in itself", () => {
    inside('outer', () => removeItems(['outer-titles']))
    inside('titles', () => addItem(wrapperOf('outer', 'titles-outer')))

    inside('outer', () => history().undo())

    expect(idsOf('outer')).toEqual(['outer-clip'])
    expect(idsOf('titles')).toEqual(['titles-clip', 'titles-outer'])
  })
})

// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { usePlaybackStore } from '@/shared/state/playback'
import { useSelectionStore } from '@/shared/state/selection'
import type { TimelineItem } from '@/types/timeline'
import { plain, watchState, type StatePatch } from './mirror'

const text = (id: string, from: number): TimelineItem =>
  ({
    id,
    type: 'text',
    trackId: 'track-1',
    from,
    durationInFrames: 30,
    label: id,
    text: id,
  }) as TimelineItem

const flush = () => new Promise((resolve) => queueMicrotask(() => resolve(null)))

let stop: (() => void) | null = null
afterEach(() => {
  stop?.()
  useItemsStore.getState().setItems([])
})

describe('the state mirror', () => {
  it('sends slices whole, then only the items that changed', async () => {
    useItemsStore.getState().setItems([text('a', 0), text('b', 30)])
    const patches: StatePatch[] = []
    stop = watchState(['items', 'playback'], (patch) => patches.push(patch))

    expect(patches).toHaveLength(1)
    expect(Object.keys(patches[0]!.slices.items!.upsert!)).toEqual(['a', 'b'])
    expect(patches[0]!.slices.playback!.set).toHaveProperty('currentFrame')

    const [a] = useItemsStore.getState().items
    useItemsStore.getState().setItems([a!, text('c', 60)])
    await flush()

    expect(patches).toHaveLength(2)
    expect(patches[1]).toEqual({
      rev: 2,
      slices: { items: { upsert: { c: expect.objectContaining({ id: 'c' }) }, remove: ['b'] } },
    })
  })

  it('sends writes made together as one patch, with only the fields that changed', async () => {
    const patches: StatePatch[] = []
    stop = watchState(['playback', 'selection'], (patch) => patches.push(patch))

    usePlaybackStore.getState().setCurrentFrame(12)
    usePlaybackStore.getState().setCurrentFrame(13)
    useSelectionStore.getState().setActiveTool('razor')
    await flush()

    expect(patches).toHaveLength(2)
    expect(patches[1]!.slices).toEqual({
      playback: { set: { currentFrame: 13 } },
      selection: { set: { activeTool: 'razor' } },
    })
  })
})

describe('plain', () => {
  it('turns what JSON can’t carry into what it can, and drops the rest', () => {
    expect(
      plain({
        map: new Map([['x', 1]]),
        set: new Set(['a']),
        fn: () => 1,
        blob: new Blob(['x']),
        nested: [{ ok: true, gone: () => 0 }],
      }),
    ).toEqual({ map: { x: 1 }, set: ['a'], nested: [{ ok: true }] })
  })
})

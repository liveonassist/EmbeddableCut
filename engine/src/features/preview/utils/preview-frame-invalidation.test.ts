// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import {
  collectItemInvalidationRanges,
  collectVisualInvalidationRanges,
} from './preview-frame-invalidation'
import type { CompositionInputProps } from '@/types/export'
import type { ItemKeyframes } from '@/types/keyframe'
import type { TimelineItem } from '@/types/timeline'
import type { Transition } from '@/types/transition'

function createTracks(items: TimelineItem[]): CompositionInputProps['tracks'] {
  return [
    {
      id: 'track-1',
      name: 'Track 1',
      height: 60,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 0,
      items,
    },
  ]
}

describe('collectVisualInvalidationRanges', () => {
  it('returns merged frame ranges for changed items and keyframes', () => {
    const unchangedItem = {
      id: 'item-unchanged',
      type: 'video',
      trackId: 'track-1',
      from: 200,
      durationInFrames: 30,
      src: 'blob:unchanged',
    } as TimelineItem
    const previousItem = {
      id: 'item-1',
      type: 'video',
      trackId: 'track-1',
      from: 10,
      durationInFrames: 40,
      src: 'blob:clip',
      transform: { x: 0, y: 0, width: 100, height: 60, rotation: 0, opacity: 1 },
    } as TimelineItem
    const nextItem = {
      ...previousItem,
      transform: { ...previousItem.transform!, x: 50 },
    } as TimelineItem
    const previousKeyframes: ItemKeyframes[] = [
      {
        itemId: 'item-2',
        properties: [
          {
            property: 'x',
            keyframes: [{ id: 'kf-1', frame: 0, value: 0, easing: 'linear' }],
          },
        ],
      },
    ]
    const nextKeyframes: ItemKeyframes[] = [
      {
        itemId: 'item-2',
        properties: [
          {
            property: 'x',
            keyframes: [{ id: 'kf-2', frame: 0, value: 100, easing: 'linear' }],
          },
        ],
      },
    ]
    const keyedItem = {
      id: 'item-2',
      type: 'video',
      trackId: 'track-1',
      from: 40,
      durationInFrames: 30,
      src: 'blob:keyed',
    } as TimelineItem

    expect(
      collectVisualInvalidationRanges({
        previousTracks: createTracks([previousItem, keyedItem, unchangedItem]),
        nextTracks: createTracks([nextItem, keyedItem, unchangedItem]),
        previousKeyframes,
        nextKeyframes,
      }),
    ).toEqual([{ startFrame: 10, endFrame: 70 }])
  })

  it('skips invalidation when item and keyframe references are unchanged', () => {
    const item = {
      id: 'item-1',
      type: 'video',
      trackId: 'track-1',
      from: 0,
      durationInFrames: 60,
      src: 'blob:clip',
    } as TimelineItem
    const keyframes: ItemKeyframes[] = []
    const tracks = createTracks([item])

    expect(
      collectVisualInvalidationRanges({
        previousTracks: tracks,
        nextTracks: tracks,
        previousKeyframes: keyframes,
        nextKeyframes: keyframes,
      }),
    ).toEqual([])
  })

  describe('items that follow a changed one', () => {
    const clip = (id: string, from: number, extra: Partial<TimelineItem> = {}) =>
      ({
        id,
        type: 'video',
        trackId: 'track-1',
        from,
        durationInFrames: 50,
        src: `blob:${id}`,
        ...extra,
      }) as TimelineItem
    const binding = (parentItemId: string) => ({
      parentItemId,
      childLocalReference: { x: 0, y: 0, width: 1, height: 1, rotation: 0 },
      childWorldReference: { x: 0, y: 0, width: 1, height: 1, rotation: 0 },
    })
    const rangesAfterEditing = (
      itemId: string,
      items: TimelineItem[],
      rest: { nextKeyframes?: ItemKeyframes[]; transitions?: Transition[] } = {},
    ) =>
      collectItemInvalidationRanges({
        previousItems: items,
        nextItems: items.map((item) => (item.id === itemId ? { ...item, label: 'edited' } : item)),
        previousKeyframes: rest.nextKeyframes,
        ...rest,
      })

    it('covers transform children and their children, wherever they are', () => {
      const items = [
        clip('parent', 0),
        clip('child', 100, { transformParent: binding('parent') }),
        clip('grandchild', 200, { transformParent: binding('child') }),
        clip('bystander', 300),
      ]

      expect(rangesAfterEditing('parent', items)).toEqual([
        { startFrame: 0, endFrame: 50 },
        { startFrame: 100, endFrame: 150 },
        { startFrame: 200, endFrame: 250 },
      ])
      expect(rangesAfterEditing('bystander', items)).toEqual([{ startFrame: 300, endFrame: 350 }])
    })

    it('covers followers of a property link, and any item with an expression', () => {
      const items = [clip('source', 0), clip('follower', 100), clip('scripted', 200)]
      const nextKeyframes: ItemKeyframes[] = [
        {
          itemId: 'follower',
          properties: [],
          propertyLinks: [
            {
              type: 'link',
              targetProperty: 'x',
              sourceItemId: 'source',
              sourceProperty: 'x',
              enabled: true,
              timeOffsetFrames: 0,
            },
          ],
        },
        {
          itemId: 'scripted',
          properties: [],
          expressions: [
            { type: 'expression', targetProperty: 'x', source: 'time * 10', enabled: true },
          ],
        },
      ]

      expect(rangesAfterEditing('source', items, { nextKeyframes })).toEqual([
        { startFrame: 0, endFrame: 50 },
        { startFrame: 100, endFrame: 150 },
        { startFrame: 200, endFrame: 250 },
      ])
    })

    it('covers the part of a transition past the changed clip’s end', () => {
      const items = [clip('left', 0), clip('right', 50)]
      const transitions = [
        { id: 't', leftClipId: 'left', rightClipId: 'right', durationInFrames: 10 } as Transition,
      ]

      expect(rangesAfterEditing('left', items, { transitions })).toEqual([
        { startFrame: 0, endFrame: 60 },
      ])
    })
  })
})

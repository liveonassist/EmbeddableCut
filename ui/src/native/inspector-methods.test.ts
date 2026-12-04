// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { useTimelineCommandStore } from '@/features/timeline/stores/timeline-command-store'
import { useSelectionStore } from '@/shared/state/selection'
import type { TimelineItem } from '@/types/timeline'
import type { NativeContext } from './context'
import { inspectorMethods } from './inspector-methods'

const shape = (id: string, x: number): TimelineItem =>
  ({
    id,
    type: 'shape',
    shapeType: 'rectangle',
    trackId: 'track-1',
    from: 0,
    durationInFrames: 30,
    label: id,
    fillColor: '#ffffff',
    transform: { x, y: 0, width: 100, height: 100 },
  }) as TimelineItem

const flush = () => new Promise((resolve) => queueMicrotask(() => resolve(null)))

function methods() {
  const events: Array<Record<string, unknown>> = []
  const context = {
    emit: (_event: string, payload: unknown) => events.push(payload as Record<string, unknown>),
  } as unknown as NativeContext
  return { events, call: inspectorMethods(context) }
}

afterEach(() => {
  useItemsStore.getState().setItems([])
  useSelectionStore.getState().clearSelection()
})

describe('the native inspector', () => {
  it('models the selection, mixing values that differ, and sends only what changed', async () => {
    useItemsStore.getState().setItems([shape('a', 10), shape('b', 10)])
    useSelectionStore.getState().selectItems(['a', 'b'])
    const { events, call } = methods()
    call['inspector.watch']!(null)

    const first = events.at(-1)!
    expect(first.transform).toMatchObject({ itemIds: ['a', 'b'], x: 10, width: 100 })
    expect(first).toHaveProperty('shape')

    useItemsStore.getState().setItems([shape('a', 10), shape('b', 40)])
    await flush()
    const next = events.at(-1)!
    expect(next.transform).toMatchObject({ x: null })
    expect(next).not.toHaveProperty('canvas')
    call['inspector.unwatch']!(null)
  })

  it('commits an edit to several clips as one undo step', () => {
    useItemsStore.getState().setItems([shape('a', 10), shape('b', 40)])
    const { call } = methods()
    const before = useTimelineCommandStore.getState().undoStack.length

    call['inspector.live']!({
      op: 'transform.set',
      args: { itemIds: ['a', 'b'], key: 'x', value: 5 },
    })
    expect(useTimelineCommandStore.getState().undoStack.length).toBe(before)

    call['inspector.commit']!({
      op: 'transform.set',
      args: { itemIds: ['a', 'b'], key: 'x', value: 25 },
    })
    const { itemById } = useItemsStore.getState()
    expect(itemById.a!.transform?.x).toBe(25)
    expect(itemById.b!.transform?.x).toBe(25)
    expect(useTimelineCommandStore.getState().undoStack.length).toBe(before + 1)
  })
})

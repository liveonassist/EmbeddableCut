// SPDX-License-Identifier: MIT

import { flushSync } from 'svelte'
import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import type { ShapeItem } from '@/types/timeline'
import { useGizmoStore } from '@/runtime/composition-runtime/deps/stores'
import VisualStateHarness from './use-item-visual-state.harness.svelte'

const resolves = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/runtime/composition-runtime/utils/frame-scene', async (importOriginal) => {
  const frameScene =
    await importOriginal<typeof import('@/runtime/composition-runtime/utils/frame-scene')>()
  return {
    ...frameScene,
    resolveItemTransformAtFrame: (
      ...args: Parameters<typeof frameScene.resolveItemTransformAtFrame>
    ) => {
      resolves.count++
      return frameScene.resolveItemTransformAtFrame(...args)
    },
  }
})

function shape(id: string): ShapeItem {
  return {
    id,
    type: 'shape',
    shapeType: 'rectangle',
    trackId: 'track-1',
    from: 0,
    durationInFrames: 120,
    label: id,
    fillColor: '#3b82f6',
    strokeWidth: 0,
    transform: { x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1 },
  }
}

function previewX(itemId: string, x: number) {
  useGizmoStore.getState().setTransformPreview({
    [itemId]: { x, y: 0, width: 100, height: 100, rotation: 0, opacity: 1 },
  })
  flushSync()
}

describe('useItemVisualState previews', () => {
  afterEach(() => {
    cleanup()
    useGizmoStore.getState().clearPreview()
  })

  it('re-resolves only for the previews of the items it depends on', () => {
    const own = shape('own')
    const other = shape('other')
    render(VisualStateHarness, {
      id: 'previews',
      item: own,
      items: [own, other],
      keyframes: [],
      plan: 'planned',
    })

    resolves.count = 0
    previewX(other.id, 10)
    previewX(other.id, 20)
    expect(resolves.count).toBe(0)

    previewX(own.id, 30)
    expect(resolves.count).toBe(1)
    expect(screen.getByTestId('transform-x')).toHaveTextContent('30')
  })
})

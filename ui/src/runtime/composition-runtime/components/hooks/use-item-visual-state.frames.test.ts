// SPDX-License-Identifier: MIT

import { flushSync, type ComponentProps } from 'svelte'
import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import type { ItemKeyframes } from '@/types/keyframe'
import type { ControllerItem, ShapeItem } from '@/types/timeline'
import type { ResolvedTransform } from '@/types/transform'
import { createTransformParentBinding } from '@/shared/utils/transform-parenting'
import type { CSSProperties } from '../../../style-object'
import VisualStateHarness from './use-item-visual-state.harness.svelte'

function resolvedTransform(overrides: Partial<ResolvedTransform> = {}): ResolvedTransform {
  return {
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    anchorX: 50,
    anchorY: 50,
    rotation: 0,
    opacity: 1,
    cornerRadius: 0,
    ...overrides,
  }
}

function shape(overrides: Partial<ShapeItem> = {}): ShapeItem {
  return {
    id: 'shape-1',
    type: 'shape',
    shapeType: 'rectangle',
    trackId: 'track-1',
    from: 0,
    durationInFrames: 120,
    label: 'Shape',
    fillColor: '#3b82f6',
    strokeWidth: 0,
    transform: resolvedTransform(),
    ...overrides,
  }
}

function moveX(itemId: string, from: number, to: number): ItemKeyframes {
  return {
    itemId,
    properties: [
      {
        property: 'x',
        keyframes: [
          { id: `${itemId}-from`, frame: 0, value: from, easing: 'linear' },
          { id: `${itemId}-to`, frame: 100, value: to, easing: 'linear' },
        ],
      },
    ],
  }
}

function renderAtFrames(
  props: Omit<ComponentProps<typeof VisualStateHarness>, 'onStyle' | 'frame'>,
  frames: number[],
): CSSProperties[] {
  const styles: CSSProperties[] = []
  const { rerender } = render(VisualStateHarness, {
    ...props,
    frame: frames[0],
    onStyle: (style: CSSProperties) => styles.push(style),
  })
  for (const frame of frames.slice(1)) {
    void rerender({ frame })
    flushSync()
  }
  return styles
}

describe('useItemVisualState across frames', () => {
  afterEach(() => cleanup())

  it('keeps a still item, and the plateau between its fades, idle', () => {
    const still = shape()
    expect(
      renderAtFrames(
        { id: 'still', item: still, items: [still], keyframes: [], plan: 'planned' },
        [0, 10, 50, 90],
      ),
    ).toHaveLength(1)

    const faded = shape({ fadeIn: 1, fadeOut: 1 })
    const opacities = renderAtFrames(
      { id: 'faded', item: faded, items: [faded], keyframes: [], plan: 'planned' },
      [15, 40, 60, 80, 105],
    ).map((style) => style.opacity)
    expect(opacities).toEqual([0.5, 1, 0.5])
  })

  it('follows keyframes on a transform parent', () => {
    const parent: ControllerItem = {
      id: 'parent-1',
      type: 'controller',
      controllerKind: 'null',
      trackId: 'parent-track',
      from: 0,
      durationInFrames: 120,
      label: 'Null Object',
      transform: resolvedTransform(),
    }
    const child = shape({
      transformParent: createTransformParentBinding({
        childLocal: resolvedTransform(),
        childWorld: resolvedTransform(),
        parentItemId: parent.id,
        parentWorld: resolvedTransform(),
      }),
    })
    const { rerender } = render(VisualStateHarness, {
      id: 'animated-parent',
      item: child,
      items: [parent, child],
      keyframes: [moveX(parent.id, 0, 200)],
      plan: 'planned',
      frame: 0,
    })
    expect(screen.getByTestId('transform-x')).toHaveTextContent('0')

    void rerender({ frame: 50 })
    flushSync()
    expect(screen.getByTestId('transform-x')).toHaveTextContent('100')
  })
})

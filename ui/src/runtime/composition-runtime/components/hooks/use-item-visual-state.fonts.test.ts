// SPDX-License-Identifier: MIT

import { flushSync } from 'svelte'
import { cleanup, render } from '@testing-library/svelte'
import { afterAll, afterEach, expect, it, vi } from 'vite-plus/test'
import type { ShapeItem, TextItem } from '@/types/timeline'
import type { ResolvedTransform } from '@/types/transform'
import { createTransformParentBinding } from '@/shared/utils/transform-parenting'
import type { CSSProperties } from '../../../style-object'
import VisualStateHarness from './use-item-visual-state.harness.svelte'

// A 2D context measuring `glyph.width` per character: widening it stands in for a web font
// loading.
const glyph = { width: 10 }
const fonts = new EventTarget()
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    getContext() {
      return {
        font: '',
        measureText: (text: string) => ({
          width: text.length * glyph.width,
          fontBoundingBoxAscent: 16,
          fontBoundingBoxDescent: 4,
        }),
      }
    }
  },
)
Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })

afterEach(() => cleanup())
afterAll(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'fonts')
})

function box(overrides: Partial<ResolvedTransform> = {}): ResolvedTransform {
  return {
    x: 0,
    y: 0,
    width: 400,
    height: 100,
    anchorX: 200,
    anchorY: 50,
    rotation: 0,
    opacity: 1,
    cornerRadius: 0,
    ...overrides,
  }
}

it('re-fits a still child to its text parent when a web font loads', () => {
  const title: TextItem = {
    id: 'title',
    type: 'text',
    trackId: 'text-track',
    from: 0,
    durationInFrames: 120,
    label: 'Title',
    text: 'one two three four five six seven',
    fontSize: 20,
    color: '#ffffff',
    transform: box(),
  }
  const underline: ShapeItem = {
    id: 'underline',
    type: 'shape',
    shapeType: 'rectangle',
    trackId: 'shape-track',
    from: 0,
    durationInFrames: 120,
    label: 'Underline',
    fillColor: '#3b82f6',
    strokeWidth: 0,
    transform: box({ height: 10, anchorY: 5 }),
    transformParent: createTransformParentBinding({
      childLocal: box({ height: 10, anchorY: 5 }),
      childWorld: box({ height: 10, anchorY: 5 }),
      parentItemId: 'title',
      parentWorld: box(),
    }),
  }
  const styles: CSSProperties[] = []
  render(VisualStateHarness, {
    id: 'font-load',
    item: underline,
    items: [title, underline],
    keyframes: [],
    plan: 'planned',
    onStyle: (style: CSSProperties) => styles.push(style),
  })
  expect(styles.at(-1)?.height).toBe(10)

  glyph.width = 40
  fonts.dispatchEvent(new Event('loadingdone'))
  flushSync()

  expect(styles.at(-1)?.height).toBeGreaterThan(10)
})

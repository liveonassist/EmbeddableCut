// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterAll, describe, expect, it, vi } from 'vite-plus/test'
import type { TextItem } from '@/types/timeline'
import type { ResolvedTransform } from '@/types/transform'

// A 2D context measuring 10px per character, counting its calls.
const measureText = vi.fn((text: string) => ({
  width: text.length * 10,
  fontBoundingBoxAscent: 8,
  fontBoundingBoxDescent: 2,
}))
const fonts = new EventTarget()
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    getContext() {
      return { font: '', measureText }
    }
  },
)
vi.stubGlobal('fonts', fonts)

const { expandTextTransformToFitContent } = await import('./text-layout')

afterAll(() => vi.unstubAllGlobals())

const text: TextItem = {
  id: 'text-1',
  type: 'text',
  trackId: 'track-1',
  from: 0,
  durationInFrames: 60,
  label: 'Text',
  text: 'one two three four five six seven',
  fontSize: 20,
  color: '#ffffff',
}

function box(width: number): ResolvedTransform {
  return {
    x: 0,
    y: 0,
    width,
    height: 10,
    anchorX: width / 2,
    anchorY: 5,
    rotation: 0,
    opacity: 1,
    cornerRadius: 0,
  }
}

describe('expandTextTransformToFitContent', () => {
  it('measures a text box once per width and style until a font loads', () => {
    const fitted = expandTextTransformToFitContent(text, box(200))
    const firstMeasures = measureText.mock.calls.length
    expect(firstMeasures).toBeGreaterThan(0)

    expect(expandTextTransformToFitContent(text, { ...box(200), x: 50 })).toMatchObject({
      height: fitted.height,
    })
    expect(measureText.mock.calls.length).toBe(firstMeasures)

    // Wider: fewer lines, measured afresh.
    const wider = expandTextTransformToFitContent(text, box(400))
    expect(wider.height).toBeLessThan(fitted.height)
    const afterWidth = measureText.mock.calls.length
    expect(afterWidth).toBeGreaterThan(firstMeasures)

    expandTextTransformToFitContent(text, box(200), { fontSize: 30 })
    const afterPreview = measureText.mock.calls.length
    expect(afterPreview).toBeGreaterThan(afterWidth)

    fonts.dispatchEvent(new Event('loadingdone'))
    expandTextTransformToFitContent(text, box(200))
    expect(measureText.mock.calls.length).toBeGreaterThan(afterPreview)
  })
})

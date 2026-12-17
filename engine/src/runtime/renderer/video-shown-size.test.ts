// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import type { CanvasSettings } from './canvas-item-renderer/types'
import { getVideoShownLongestSide } from './video-shown-size'

// A 1080p project rendered at a 1024 px wide panel, and a 4K source.
const canvas: CanvasSettings = {
  width: 1024,
  height: 576,
  logicalWidth: 1920,
  logicalHeight: 1080,
  fps: 30,
}
const source = { width: 3840, height: 2160 }
const fullFrame = { x: 0, y: 0, width: 1024, height: 576 }

describe('getVideoShownLongestSide', () => {
  it('is the render size for a clip that fills the frame', () => {
    expect(getVideoShownLongestSide({}, fullFrame, canvas, source)).toBe(1024)
  })

  it('grows with the clip zoomed in, whatever part of it shows', () => {
    const zoomed = { x: 300, y: -100, width: 2048, height: 1152 }
    expect(getVideoShownLongestSide({}, zoomed, canvas, source)).toBe(2048)
  })

  it('grows with a crop stretched to fill the box', () => {
    const crop = { left: 0.25, right: 0.25, top: 0.25, bottom: 0.25, refit: true }
    expect(getVideoShownLongestSide({ crop }, fullFrame, canvas, source)).toBe(2048)
  })
})

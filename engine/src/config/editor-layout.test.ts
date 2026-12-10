// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test'
import { EDITOR_LAYOUT, fitEditorSidebarWidths, fitTimelineSidebarWidth } from './editor-layout'

const RAIL = EDITOR_LAYOUT.sidebarRailWidth

describe('fitEditorSidebarWidths', () => {
  it('keeps the widths while the preview has room', () => {
    expect(fitEditorSidebarWidths(1280, { left: 320, right: 288 }, RAIL)).toEqual({
      left: 320,
      right: 288,
    })
  })

  it('takes the shortfall from each sidebar in proportion to its width above the minimum', () => {
    // 80px over: the left sidebar holds 80 above its minimum, the right 8.
    const fitted = fitEditorSidebarWidths(1132 - 80, { left: 320, right: 288 }, RAIL)
    expect(fitted.left + fitted.right + RAIL + EDITOR_LAYOUT.previewMinWidth).toBe(1052)
    expect(320 - fitted.left).toBeGreaterThan(288 - fitted.right)
  })

  it('never shrinks a sidebar below its minimum', () => {
    expect(fitEditorSidebarWidths(600, { left: 320, right: 288 }, RAIL)).toEqual({
      left: EDITOR_LAYOUT.leftSidebarMinWidth,
      right: EDITOR_LAYOUT.rightSidebarMinWidth,
    })
  })

  it('gives a closed sidebar nothing to give up', () => {
    expect(fitEditorSidebarWidths(800, { left: 400, right: 0 }, RAIL)).toEqual({
      left: 800 - RAIL - EDITOR_LAYOUT.previewMinWidth,
      right: 0,
    })
  })
})

describe('fitTimelineSidebarWidth', () => {
  const { timelineSidebarWidth: DEFAULT, timelineSidebarMinWidth: MIN } = EDITOR_LAYOUT

  it('takes the default on a roomy timeline and narrows toward the minimum on a small one', () => {
    expect(fitTimelineSidebarWidth(1600, null)).toBe(DEFAULT)
    const smaller = fitTimelineSidebarWidth(800, null)
    expect(smaller).toBeLessThan(DEFAULT)
    expect(smaller).toBeGreaterThan(MIN)
    expect(fitTimelineSidebarWidth(500, null)).toBe(MIN)
  })

  it('keeps the width the user set, unless it would take more than half the timeline', () => {
    expect(fitTimelineSidebarWidth(1600, 360)).toBe(360)
    expect(fitTimelineSidebarWidth(600, 360)).toBe(300)
    expect(fitTimelineSidebarWidth(300, 360)).toBe(MIN)
  })
})

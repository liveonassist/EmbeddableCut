// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import type { TimelineItem } from '@/types/timeline'
import { crossesClipBoundary } from './clip-boundaries'

const items = [
  { from: 0, durationInFrames: 30 },
  { from: 30, durationInFrames: 60 },
  { from: 120, durationInFrames: 10 },
] as TimelineItem[]

describe('crossesClipBoundary', () => {
  it('counts a boundary the playhead reached or passed, in either direction', () => {
    expect(crossesClipBoundary(items, 29, 30)).toBe(true)
    expect(crossesClipBoundary(items, 30, 31)).toBe(false)
    expect(crossesClipBoundary(items, 31, 89)).toBe(false)
    expect(crossesClipBoundary(items, 91, 119)).toBe(false)
    expect(crossesClipBoundary(items, 200, 100)).toBe(true)
    expect(crossesClipBoundary(items, 130, 200)).toBe(false)
  })
})

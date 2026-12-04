// @vitest-environment node
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vite-plus/test'
import { imageSourceSize } from './image-source-size'

describe('imageSourceSize', () => {
  // A worker, like Node, has no HTMLVideoElement: an `instanceof` against it
  // threw there, and the export worker dropped every GPU effect.
  it('sizes a canvas where DOM element classes are absent', () => {
    expect(typeof HTMLVideoElement).toBe('undefined')
    const canvas = { width: 640, height: 360 } as OffscreenCanvas
    expect(imageSourceSize(canvas)).toEqual({ width: 640, height: 360 })
  })
})

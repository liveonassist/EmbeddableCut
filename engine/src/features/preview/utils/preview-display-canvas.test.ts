// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import {
  copyPreviewDisplayCanvasContent,
  drawSourceToPreviewDisplayCanvas,
} from './preview-display-canvas'

type Pixels = { width: number; height: number; at: (x: number, y: number) => number }
type Rect = [number, number, number, number]

/** A 2D context that samples nearest-neighbour from a pixel function, like drawImage. */
function createSampleTarget(width: number, height: number) {
  const data = new Float64Array(width * height)
  const canvas = { width, height, at: (x: number, y: number) => data[y * width + x]! }
  const ctx = {
    canvas,
    clearRect: () => data.fill(0),
    drawImage: (source: Pixels, ...args: Rect | [...Rect, ...Rect]) => {
      const [sx, sy, sw, sh, dx, dy, dw, dh] =
        args.length === 4 ? ([0, 0, source.width, source.height, ...args] as const) : args
      for (let y = dy; y < dy + dh; y++) {
        for (let x = dx; x < dx + dw; x++) {
          const srcX = Math.floor(sx + ((x - dx + 0.5) * sw) / dw)
          const srcY = Math.floor(sy + ((y - dy + 0.5) * sh) / dh)
          data[y * width + x] = source.at(srcX, srcY)
        }
      }
    },
  }
  return { ctx, at: canvas.at }
}

describe('drawSourceToPreviewDisplayCanvas', () => {
  it('scales a paused frame up when quality recovers, repeating only the overscan', () => {
    const source: Pixels = { width: 288, height: 512, at: (x, y) => y * 288 + x }
    const display = createSampleTarget(420, 744)
    drawSourceToPreviewDisplayCanvas(
      display.ctx as unknown as CanvasRenderingContext2D,
      display.ctx.canvas as unknown as HTMLCanvasElement,
      source as unknown as OffscreenCanvas,
      { width: 416, height: 740 },
    )

    expect(display.at(0, 0)).toBe(source.at(0, 0))
    expect(display.at(419, 743)).toBe(source.at(287, 511))
    expect(display.at(3, 3)).toBe(source.at(1, 1))
    expect(display.at(416, 740)).toBe(source.at(286, 510))
  })
})

describe('copyPreviewDisplayCanvasContent', () => {
  it('scales the whole rendered image into a smaller sample, without the overscan', () => {
    // A 1280x720 render with a 2px overscan on each side: bright 64px edges
    // around a dark centre, and a different value in the overscan.
    const pad = 2
    const content = { width: 1280, height: 720 }
    const display: Pixels = {
      width: content.width + pad * 2,
      height: content.height + pad * 2,
      at: (x, y) => {
        const cx = x - pad
        const cy = y - pad
        if (cx < 0 || cy < 0 || cx >= content.width || cy >= content.height) return 0.5
        const edge = cx < 64 || cy < 64 || cx >= content.width - 64 || cy >= content.height - 64
        return edge ? 1 : 0
      },
    }
    const sample = createSampleTarget(256, 144)

    copyPreviewDisplayCanvasContent(
      display as unknown as HTMLCanvasElement,
      sample.ctx as unknown as OffscreenCanvasRenderingContext2D,
      content,
    )

    for (const [x, y] of [
      [0, 0],
      [255, 0],
      [0, 143],
      [255, 143],
      [128, 0],
      [0, 72],
    ]) {
      expect(sample.at(x!, y!)).toBe(1)
    }
    expect(sample.at(128, 72)).toBe(0)
  })
})

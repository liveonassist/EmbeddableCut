// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import { drawBlurred, type Context2D } from './canvas-blur'

interface Matrix {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

interface DrawState {
  filter: string | undefined
  transform: Matrix
  shadowOffsetX: number
  shadowOffsetY: number
  shadowBlur: number
  shadowColor: string
}

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }

/** A 2D context's drawing state, with or without `filter` on its prototype as the browser has it. */
class FakeContext {
  transform: Matrix = { ...IDENTITY }
  shadowOffsetX = 0
  shadowOffsetY = 0
  shadowBlur = 0
  shadowColor = 'rgba(0, 0, 0, 0)'
  readonly draws: DrawState[] = []
  private readonly stack: DrawState[] = []

  save() {
    this.stack.push(this.state())
  }
  restore() {
    const state = this.stack.pop()
    if (!state) return
    this.transform = state.transform
    this.shadowOffsetX = state.shadowOffsetX
    this.shadowOffsetY = state.shadowOffsetY
    this.shadowBlur = state.shadowBlur
    this.shadowColor = state.shadowColor
  }
  getTransform(): Matrix {
    return { ...this.transform }
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
    this.transform = { a, b, c, d, e, f }
  }
  scale(x: number, y: number) {
    const { a, b, c, d, e, f } = this.transform
    this.transform = { a: a * x, b: b * x, c: c * y, d: d * y, e, f }
  }
  fill() {
    this.draws.push(this.state())
  }
  state(): DrawState {
    return {
      filter: (this as { filter?: string }).filter,
      transform: { ...this.transform },
      shadowOffsetX: this.shadowOffsetX,
      shadowOffsetY: this.shadowOffsetY,
      shadowBlur: this.shadowBlur,
      shadowColor: this.shadowColor,
    }
  }
}

// An accessor on the prototype, as browsers define it.
class FakeContextWithFilter extends FakeContext {
  private currentFilter = 'none'
  get filter() {
    return this.currentFilter
  }
  set filter(value: string) {
    this.currentFilter = value
  }
}

const asContext = (ctx: FakeContext) => ctx as unknown as Context2D

function onlyDraw(ctx: FakeContext): DrawState {
  expect(ctx.draws).toHaveLength(1)
  return ctx.draws[0] as DrawState
}

describe('drawBlurred', () => {
  it('blurs through the canvas filter where there is one, and puts it back', () => {
    const ctx = new FakeContextWithFilter()
    drawBlurred(asContext(ctx), 6, '#ffffff', () => ctx.fill())
    const draw = onlyDraw(ctx)
    expect(draw.filter).toBe('blur(6px)')
    expect(draw.shadowBlur).toBe(0)
    expect(ctx.filter).toBe('none')
  })

  it('casts a shadow of the drawing back onto the canvas where there is no filter', () => {
    const ctx = new FakeContext()
    ctx.scale(2, 2)
    drawBlurred(asContext(ctx), 6, '#ff0000', () => ctx.fill())
    const draw = onlyDraw(ctx)
    // A shadow's blur is twice the Gaussian's deviation; CSS blur() names the deviation.
    expect(draw.shadowBlur).toBe(12)
    expect(draw.shadowColor).toBe('#ff0000')
    // Moved off the canvas by as many pixels as the shadow comes back, under the caller's scale.
    expect(draw.transform).toEqual({ a: 2, b: 0, c: 0, d: 2, e: -draw.shadowOffsetX, f: 0 })
    expect(draw.shadowOffsetX).toBeGreaterThan(10_000)
    expect(draw.shadowOffsetY).toBe(0)
    expect(draw.filter).toBeUndefined()
    // Nothing leaks to what's drawn next.
    expect(ctx.transform).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 })
    expect(ctx.shadowBlur).toBe(0)
  })

  it('draws plainly with no radius', () => {
    const ctx = new FakeContext()
    drawBlurred(asContext(ctx), 0, '#ffffff', () => ctx.fill())
    const draw = onlyDraw(ctx)
    expect(draw.shadowBlur).toBe(0)
    expect(draw.transform).toEqual(IDENTITY)
  })

  it('sees past a filter assigned where the browser has none', () => {
    const ctx = new FakeContext()
    ;(ctx as { filter?: string }).filter = 'none'
    drawBlurred(asContext(ctx), 4, '#ffffff', () => ctx.fill())
    expect(onlyDraw(ctx).shadowBlur).toBe(8)
  })
})

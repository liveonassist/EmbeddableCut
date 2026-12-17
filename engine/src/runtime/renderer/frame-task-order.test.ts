// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { OrderedCanvasLayers, runFrameTasks } from './frame-task-order'

function gate() {
  let open!: () => void
  let fail!: (error: Error) => void
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve
    fail = reject
  })
  return { promise, open, fail }
}

describe('runFrameTasks', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs quick tasks one at a time and starts the next beside a slow one, up to the cap', async () => {
    const gates = [gate(), gate(), gate(), gate()]
    const started: number[] = []
    const done = runFrameTasks(
      4,
      { maxConcurrent: 2, staggerMs: 8, shouldStop: () => false },
      (i) => {
        started.push(i)
        return gates[i]!.promise
      },
    )

    await vi.advanceTimersByTimeAsync(7)
    expect(started).toEqual([0])
    await vi.advanceTimersByTimeAsync(1)
    expect(started).toEqual([0, 1])
    await vi.advanceTimersByTimeAsync(50)
    expect(started).toEqual([0, 1])

    gates[1]!.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toEqual([0, 1, 2])
    gates[2]!.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toEqual([0, 1, 2, 3])

    gates[0]!.open()
    gates[3]!.open()
    expect(await done).toBe(false)
  })

  it('starts nothing once the frame is given up, and settles what it started', async () => {
    let stop = false
    const gates = [gate(), gate(), gate()]
    const started: number[] = []
    let settled = 0
    const done = runFrameTasks(
      3,
      { maxConcurrent: 3, staggerMs: 8, shouldStop: () => stop },
      async (i) => {
        started.push(i)
        await gates[i]!.promise
        settled++
      },
    )
    await vi.advanceTimersByTimeAsync(8)
    expect(started).toEqual([0, 1])
    stop = true
    await vi.advanceTimersByTimeAsync(8)
    stop = false
    gates[0]!.open()
    gates[1]!.open()
    // Back on this frame by the end, but the third task never ran.
    expect(await done).toBe(true)
    expect(started).toEqual([0, 1])
    expect(settled).toBe(2)
  })

  it('rethrows the first failure only after every started task settles', async () => {
    const slow = gate()
    let slowSettled = false
    const done = runFrameTasks(
      2,
      { maxConcurrent: 2, staggerMs: 0, shouldStop: () => false },
      async (i) => {
        if (i === 0) throw new Error('decode failed')
        await slow.promise
        slowSettled = true
      },
    )
    const outcome = done.catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(0)
    slow.open()
    expect(await outcome).toBe('decode failed')
    expect(slowSettled).toBe(true)
  })
})

describe('OrderedCanvasLayers', () => {
  it('draws layers in z-order whatever order their tasks finish in', () => {
    const ctx = {} as OffscreenCanvasRenderingContext2D
    const get = vi.fn(() => ({ ctx }))
    const drawn: string[] = []
    const layers = new OrderedCanvasLayers<string>(
      { get },
      (index, layer) => drawn.push(`${index}:${layer}`),
      () => {},
    )

    expect(layers.isNext(0)).toBe(true)
    layers.finish(2, 'title')
    layers.finish(1, 'inset')
    expect(drawn).toEqual([])
    expect(get).not.toHaveBeenCalled()

    // Task 0 drew itself into the canvas.
    layers.finish(0, null)
    expect(drawn).toEqual(['1:inset', '2:title'])
    expect(layers.isNext(3)).toBe(true)
  })

  it('drops the layers a given-up frame never drew', () => {
    const discarded: string[] = []
    const layers = new OrderedCanvasLayers<string>(
      { get: () => ({ ctx: {} as OffscreenCanvasRenderingContext2D }) },
      () => {},
      (layer) => discarded.push(layer),
    )
    layers.finish(1, 'inset')
    layers.finish(2, 'title')
    layers.discard()
    expect(discarded.sort()).toEqual(['inset', 'title'])
  })
})

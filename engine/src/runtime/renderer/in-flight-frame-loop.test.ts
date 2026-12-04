// @vitest-environment node
// SPDX-License-Identifier: MIT

import { describe, it, expect } from 'vite-plus/test'
import { runInFlightFrameLoop } from './pipelined-frame-loop'

interface FakeSample {
  frame: number
  closed: boolean
  close(): void
}

function settleLater<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** A loop whose samples arrive when the test says so, recording what reaches the encoder. */
function createLoop(
  totalFrames: number,
  options: { maxInFlight?: number; signal?: AbortSignal; failRenderAt?: number } = {},
) {
  const samples: FakeSample[] = []
  const pending = new Map<number, ReturnType<typeof settleLater<FakeSample>>>()
  const encoded: Array<{ frame: number; keyFrame: boolean; closedWhenEncoded: boolean }> = []
  let rendered = 0
  const run = runInFlightFrameLoop<FakeSample>({
    totalFrames,
    signal: options.signal,
    maxInFlight: options.maxInFlight ?? 2,
    renderFrame: async (frame) => {
      if (frame === options.failRenderAt) throw new Error(`render ${frame} failed`)
      rendered = frame + 1
      const sample = settleLater<FakeSample>()
      pending.set(frame, sample)
      return { sample: sample.promise }
    },
    encodeSample: async (sample, keyFrame) => {
      encoded.push({ frame: sample.frame, keyFrame, closedWhenEncoded: sample.closed })
    },
    onAbort: async () => {},
    onFrameProgress: () => {},
  })
  const arrive = (frame: number) => {
    const sample: FakeSample = {
      frame,
      closed: false,
      close() {
        this.closed = true
      },
    }
    samples.push(sample)
    pending.get(frame)!.resolve(sample)
  }
  return { run, arrive, samples, encoded, rendered: () => rendered }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('runInFlightFrameLoop', () => {
  it('encodes in frame order even when readbacks finish out of order', async () => {
    const loop = createLoop(4, { maxInFlight: 3 })
    await flush()
    loop.arrive(2)
    loop.arrive(0)
    loop.arrive(3)
    loop.arrive(1)
    await loop.run
    expect(loop.encoded.map((entry) => entry.frame)).toEqual([0, 1, 2, 3])
    expect(loop.encoded.map((entry) => entry.keyFrame)).toEqual([true, false, false, false])
    expect(loop.encoded.every((entry) => !entry.closedWhenEncoded)).toBe(true)
    expect(loop.samples.every((sample) => sample.closed)).toBe(true)
  })

  it('renders ahead by at most maxInFlight frames while samples are outstanding', async () => {
    const loop = createLoop(10, { maxInFlight: 2 })
    await flush()
    // Frames 0-2 render; the third waits on frame 0's sample before the fourth starts.
    expect(loop.rendered()).toBe(3)
    loop.arrive(0)
    await flush()
    expect(loop.rendered()).toBe(4)
    for (let frame = 1; frame < 10; frame++) {
      loop.arrive(frame)
      await flush()
    }
    await loop.run
    expect(loop.encoded).toHaveLength(10)
  })

  it('closes the samples still in flight when a later frame fails', async () => {
    const loop = createLoop(5, { maxInFlight: 3, failRenderAt: 2 })
    const outcome = loop.run.catch((error: Error) => error.message)
    await flush()
    loop.arrive(0)
    loop.arrive(1)
    expect(await outcome).toBe('render 2 failed')
    expect(loop.encoded).toEqual([])
    expect(loop.samples.map((sample) => sample.closed)).toEqual([true, true])
  })

  it('closes outstanding samples and reports AbortError when cancelled', async () => {
    const controller = new AbortController()
    const loop = createLoop(6, { maxInFlight: 2, signal: controller.signal })
    const outcome = loop.run.catch((error: DOMException) => error.name)
    await flush()
    controller.abort()
    loop.arrive(0)
    loop.arrive(1)
    loop.arrive(2)
    expect(await outcome).toBe('AbortError')
    expect(loop.samples.every((sample) => sample.closed)).toBe(true)
  })
})

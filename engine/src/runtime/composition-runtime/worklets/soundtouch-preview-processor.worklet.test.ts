// SPDX-License-Identifier: MIT
// @vitest-environment node

import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import type { SoundTouchPreviewProcessorMessage } from '../utils/soundtouch-preview-shared'

interface Processor {
  port: {
    onmessage: (event: { data: SoundTouchPreviewProcessorMessage }) => void
    postMessage: (message: unknown) => void
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

const SAMPLE_RATE = 48000
const MS = SAMPLE_RATE / 1000
const A4 = 440
const FOURTH = 2 ** (5 / 12)

let Processor: new () => Processor

beforeAll(async () => {
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      port = { postMessage() {} }
    },
  )
  vi.stubGlobal('registerProcessor', (_name: string, ctor: new () => Processor) => {
    Processor = ctor
  })
  await import('./soundtouch-preview-processor.worklet')
})

function appendTone(processor: Processor): void {
  const tone = new Float32Array(SAMPLE_RATE * 4)
  for (let i = 0; i < tone.length; i++) {
    tone[i] = 0.5 * Math.sin((2 * Math.PI * A4 * i) / SAMPLE_RATE)
  }
  processor.port.onmessage({
    data: {
      type: 'append-source',
      startFrame: 0,
      leftChannel: tone.slice().buffer,
      rightChannel: tone.slice().buffer,
      frameCount: tone.length,
      sampleRate: SAMPLE_RATE,
    },
  })
}

function render(processor: Processor, frames: number): Float32Array {
  const output = new Float32Array(frames)
  for (let offset = 0; offset < frames; offset += 128) {
    const left = new Float32Array(128)
    processor.process([], [[left, new Float32Array(128)]])
    output.set(left.subarray(0, frames - offset), offset)
  }
  return output
}

/** Plays a 440 Hz tone after `messages` and returns the left output. */
function play(messages: SoundTouchPreviewProcessorMessage[], frames: number): Float32Array {
  const processor = new Processor()
  appendTone(processor)
  for (const data of messages) processor.port.onmessage({ data })
  processor.port.onmessage({ data: { type: 'set-playing', playing: true } })
  return render(processor, frames)
}

/** dBFS of `frequency` in the 10 ms from `from`. */
function levelDb(samples: Float32Array, from: number, frequency: number): number {
  const length = 10 * MS
  const step = (2 * Math.PI * frequency) / SAMPLE_RATE
  let re = 0
  let im = 0
  let windowSum = 0
  for (let i = 0; i < length; i++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1))
    const sample = (samples[from + i] ?? 0) * window
    re += sample * Math.cos(step * i)
    im -= sample * Math.sin(step * i)
    windowSum += window
  }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / windowSum + 1e-12)
}

/** The largest second difference: a click stands far above a tone's. */
function sharpestBend(samples: Float32Array, from: number, to: number): number {
  let max = 0
  for (let i = from + 2; i < to; i++) {
    max = Math.max(max, Math.abs(samples[i]! - 2 * samples[i - 1]! + samples[i - 2]!))
  }
  return max
}

describe('SoundTouchPreviewProcessor', () => {
  it("switches pitch at a merged segment's cut, not after the audio it already processed", () => {
    // From 0.5 s of source, so the cut at 1 s plays 0.5 s in, mid-way through
    // audio the stretch has already processed.
    const cut = SAMPLE_RATE / 2
    const output = play(
      [
        { type: 'set-pitch', pitch: 1, cuts: [{ frame: SAMPLE_RATE, pitch: FOURTH }] },
        { type: 'seek', frame: SAMPLE_RATE / 2 },
      ],
      SAMPLE_RATE,
    )

    const before = cut - 15 * MS
    expect(levelDb(output, before, A4) - levelDb(output, before, A4 * FOURTH)).toBeGreaterThan(10)
    const after = cut + 15 * MS
    expect(levelDb(output, after, A4 * FOURTH) - levelDb(output, after, A4)).toBeGreaterThan(10)
    const steady = sharpestBend(output, cut + 200 * MS, cut + 400 * MS)
    expect(sharpestBend(output, cut - 50 * MS, cut + 50 * MS)).toBeLessThan(steady * 1.5)
  })

  it('tells the main thread once, when it first renders audio', () => {
    const processor = new Processor()
    const posted = vi.fn()
    processor.port.postMessage = posted
    processor.port.onmessage({ data: { type: 'set-playing', playing: true } })

    // Playing, but nothing to play yet.
    render(processor, 512)
    expect(posted).not.toHaveBeenCalled()

    appendTone(processor)
    render(processor, 1024)
    expect(posted.mock.calls).toEqual([[{ type: 'rendering' }]])
  })
})

// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test'
import { decodeAudioRangeFromSink } from './decode'

const RATE = 1000

/** A mono sample of `frames` frames, each holding `value`, at `timestamp` seconds. */
function sample(timestamp: number, frames: number, value: number) {
  return {
    timestamp,
    sampleRate: RATE,
    numberOfFrames: frames,
    numberOfChannels: 1,
    copyTo(target: Float32Array, options: { frameOffset: number; frameCount: number }) {
      target.fill(value, 0, options.frameCount)
    },
    close() {},
  }
}

function sinkOf(samples: ReturnType<typeof sample>[]) {
  return {
    async *samples() {
      yield* samples
    },
  } as unknown as Parameters<typeof decodeAudioRangeFromSink>[0]
}

/** Each run of equal values in `channel`, as [value, frames]. */
function runs(channel: Float32Array): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const value of channel) {
    const last = out.at(-1)
    if (last && last[0] === value) last[1]++
    else out.push([value, 1])
  }
  return out
}

describe('decodeAudioRangeFromSink', () => {
  it('puts a track that starts late where it starts', async () => {
    const decoded = await decodeAudioRangeFromSink(
      sinkOf([sample(0.5, 100, 1), sample(0.6, 100, 2)]),
      'clip',
      0,
      1,
    )
    expect(runs(decoded.samples[0]!)).toEqual([
      [0, 500],
      [1, 100],
      [2, 100],
    ])
  })

  it('drops what the first codec frame holds before the range', async () => {
    const decoded = await decodeAudioRangeFromSink(
      sinkOf([sample(0.95, 100, 1), sample(1.05, 100, 2)]),
      'clip',
      1,
      1.2,
    )
    expect(runs(decoded.samples[0]!)).toEqual([
      [1, 50],
      [2, 100],
    ])
  })

  it('drops what the last codec frame holds past the range', async () => {
    const decoded = await decodeAudioRangeFromSink(
      sinkOf([sample(0, 100, 1), sample(0.1, 100, 2)]),
      'clip',
      0,
      0.15,
    )
    expect(runs(decoded.samples[0]!)).toEqual([
      [1, 100],
      [2, 50],
    ])
  })

  it('keeps a hole in the track silent', async () => {
    const decoded = await decodeAudioRangeFromSink(
      sinkOf([sample(0, 100, 1), sample(0.3, 100, 2)]),
      'clip',
      0,
      0.4,
    )
    expect(runs(decoded.samples[0]!)).toEqual([
      [1, 100],
      [0, 200],
      [2, 100],
    ])
  })
})

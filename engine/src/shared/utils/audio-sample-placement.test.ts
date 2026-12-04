// SPDX-License-Identifier: MIT
// @vitest-environment node
import { describe, expect, it } from 'vite-plus/test'
import { PlacedStereoBinWriter, type PlacedStereoBin } from './audio-sample-placement'

const RATE = 1000

/** A stereo chunk of `frames` frames, each holding `value`. */
const chunk = (frames: number, value: number) => ({
  left: new Float32Array(frames).fill(value),
  right: new Float32Array(frames).fill(-value),
  frameCount: frames,
})

/** Writes `samples` ([timestamp, frames, value]) and returns each bin's left channel. */
async function lay(
  samples: Array<[number | null, number, number]>,
  { origin = 0, binSeconds = 1 } = {},
): Promise<{ bins: PlacedStereoBin[]; left: Float32Array[] }> {
  const bins: PlacedStereoBin[] = []
  const writer = new PlacedStereoBinWriter(origin, binSeconds, (bin) => {
    bins.push(bin)
  })
  for (const [timestamp, frames, value] of samples) {
    await writer.add(chunk(frames, value), timestamp, RATE)
  }
  expect(await writer.finish()).toBe(bins.length)
  const left = bins.map((bin) => {
    const out = new Float32Array(bin.frames)
    let at = 0
    for (const part of bin.leftChunks) {
      out.set(part, at)
      at += part.length
    }
    return out
  })
  return { bins, left }
}

/** Each run of equal values, as [value, frames]. */
function runs(channel: Float32Array): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const value of channel) {
    const last = out.at(-1)
    if (last && last[0] === value) last[1]++
    else out.push([value, 1])
  }
  return out
}

describe('PlacedStereoBinWriter', () => {
  it('cuts bins of exactly their length, so bin N starts at N bins in', async () => {
    // 300-frame chunks don't divide a 1,000-frame bin: joined whole, each bin ran long.
    const samples: Array<[number, number, number]> = [0, 1, 2, 3, 4, 5, 6].map((index) => [
      index * 0.3,
      300,
      index + 1,
    ])
    const { bins, left } = await lay(samples)
    expect(bins.map((bin) => [bin.binIndex, bin.frames])).toEqual([
      [0, 1000],
      [1, 1000],
      [2, 100],
    ])
    expect(runs(left[1]!)).toEqual([
      [4, 200],
      [5, 300],
      [6, 300],
      [7, 200],
    ])
  })

  it('places a track that starts after its source zero, and one with a hole', async () => {
    // An MKV whose sound starts 0.25 s in, and loses 0.1 s at 0.5 s.
    const { left } = await lay([
      [0.25, 250, 1],
      [0.6, 400, 2],
    ])
    expect(runs(left[0]!)).toEqual([
      [0, 250],
      [1, 250],
      [0, 100],
      [2, 400],
    ])
  })

  it('counts from the time origin, trimming what comes before it', async () => {
    // MPEG-TS from 1.4 s, its AAC priming 20 ms before its first frame.
    const { left } = await lay(
      [
        [1.38, 100, 1],
        [null, 100, 2],
      ],
      { origin: 1.4 },
    )
    expect(runs(left[0]!)).toEqual([
      [1, 80],
      [2, 100],
    ])
  })
})

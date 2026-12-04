// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test'
import { applySpeedAndPitch } from './dsp'

const RATE = 48_000
const BURST_EVERY = 1
/** Long enough that WSOLA, which skips input at high speed, can't skip a whole one. */
const BURST_LENGTH = 0.2

/** A 1 kHz burst every second, the rest silence. */
function bursts(seconds: number): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < samples.length; i++) {
    const t = i / RATE
    if (t % BURST_EVERY < BURST_LENGTH) samples[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * t)
  }
  return samples
}

/** The energy-weighted centre of each burst, in seconds, from where each should land. */
function burstCentres(samples: Float32Array, expected: number[], speed: number): number[] {
  const reach = Math.round((BURST_EVERY / 2 / speed) * RATE)
  return expected.map((at) => {
    const centre = Math.round(at * RATE)
    let energy = 0
    let moment = 0
    for (let i = Math.max(0, centre - reach); i < Math.min(samples.length, centre + reach); i++) {
      const e = samples[i]! * samples[i]!
      energy += e
      moment += e * i
    }
    return moment / energy / RATE
  })
}

describe('applySpeedAndPitch', () => {
  // WSOLA moves each sound by up to half a window, but mustn't on average:
  // that's sound out of sync with the picture.
  for (const speed of [0.25, 0.5, 0.75, 1.5, 2, 4]) {
    it(`keeps sound where the picture is at ${speed}x`, async () => {
      const input = bursts(30)
      const [output] = await applySpeedAndPitch([input], speed, 0, RATE)
      expect(output!.length).toBe(Math.floor(input.length / speed))

      const count = Math.floor(input.length / RATE / BURST_EVERY)
      const expected = Array.from(
        { length: count },
        (_, n) => (n * BURST_EVERY + BURST_LENGTH / 2) / speed,
      )
      const offsets = burstCentres(output!, expected, speed).map((at, n) => at - expected[n]!)
      const mean = offsets.reduce((sum, offset) => sum + offset, 0) / offsets.length
      // Well inside a frame: lip sync slips at about 45 ms.
      expect(Math.abs(mean)).toBeLessThan(0.01)
    })
  }

  it('lets the last sound out', async () => {
    const input = new Float32Array(RATE)
    input.fill(0.5, RATE - RATE / 20)
    const [output] = await applySpeedAndPitch([input], 0.5, 0, RATE)
    const tail = output!.subarray(output!.length - RATE / 20)
    expect(Math.max(...tail.map(Math.abs))).toBeGreaterThan(0.4)
  })
})

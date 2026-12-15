// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, expect, it, vi } from 'vite-plus/test'
import { SidechainDetector } from '@/shared/utils/track-sidechain'
import { PreviewSidechains } from './preview-sidechains'

const route = (sourceTrackIds: string[]) =>
  new Map([
    [
      'music',
      {
        enabled: true,
        sourceTrackIds,
        thresholdDb: -30,
        reductionDb: 12,
        attackSec: 0.08,
        releaseSec: 0.25,
      },
    ],
  ])

afterEach(() => vi.unstubAllGlobals())

type Processor = {
  port: { postMessage: ReturnType<typeof vi.fn>; onmessage(event: { data: unknown }): void }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}

async function loadWorklet() {
  const register =
    vi.fn<(name: string, processor: new (options: AudioWorkletNodeOptions) => Processor) => void>()
  vi.stubGlobal('registerProcessor', register)
  vi.stubGlobal('sampleRate', 48_000)
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      port = { postMessage: vi.fn() }
    },
  )
  vi.resetModules()
  await import('../worklets/sidechain.worklet')
  const [, Worklet] = register.mock.calls[0]!
  return Worklet
}

it('drives one preview gain from either input, including when signals cancel in the mix', async () => {
  const Worklet = await loadWorklet()
  const processor = new Worklet({ processorOptions: route(['host', 'guest']).get('music') })
  const positive = new Float32Array(128).fill(0.1)
  const negative = new Float32Array(128).fill(-0.1)
  const control = new Float32Array(128)
  function play(inputs: Float32Array[][], blocks: number) {
    for (let i = 0; i < blocks; i++) processor.process(inputs, [[control]])
    return 1 + control[127]!
  }
  // 30 render quanta at 48 kHz is one 80 ms attack, even with two speakers.
  expect(play([[positive], [negative]], 15)).toBeCloseTo(10 ** (-6 / 20), 5)
  expect(play([[], [negative]], 15)).toBeCloseTo(10 ** (-12 / 20), 5)
  expect(play([[positive], []], 120)).toBeCloseTo(10 ** (-12 / 20), 5)
  expect(play([[], []], 120)).toBeCloseTo(1, 5)
})

it('writes unity and reports the cleared meter while idle after a reset', async () => {
  const Worklet = await loadWorklet()
  const processor = new Worklet({ processorOptions: route(['host']).get('music') })
  const loud = [[new Float32Array(128).fill(0.5)], [], [], []]
  const control = new Float32Array(128)
  for (let i = 0; i < 30; i++) processor.process(loud, [[control]])
  expect(processor.port.postMessage).toHaveBeenLastCalledWith(expect.any(Number))
  expect(processor.port.postMessage.mock.lastCall![0]).toBeGreaterThan(0)

  processor.port.onmessage({ data: 'reset' })
  const silent: Float32Array[][] = [[], [], [], []]
  for (let i = 0; i < 13; i++) {
    control.fill(Number.NaN)
    processor.process(silent, [[control]])
    expect(control).toEqual(new Float32Array(128))
  }
  expect(processor.port.postMessage).toHaveBeenLastCalledWith(0)
})

it('starts ducking at the first sample over the threshold within an idle block', async () => {
  const Worklet = await loadWorklet()
  const settings = route(['host', 'guest']).get('music')!
  const processor = new Worklet({ processorOptions: settings })
  const guest = new Float32Array(128)
  guest.fill(0.05, 77)
  const inputs = [[new Float32Array(128)], [new Float32Array(128), guest]]
  const control = new Float32Array(128).fill(Number.NaN)
  processor.process(inputs, [[control]])

  const reference = new SidechainDetector(48_000, settings)
  const expected = new Float32Array(128)
  for (let i = 0; i < 128; i++) expected[i] = reference.nextGain(inputs, i) - 1
  expect(expected[76]).toBe(0)
  expect(expected[77]).toBeLessThan(0)
  expect(control).toEqual(expected)
})

it('routes separate dry inputs and keeps the live detector when switching speakers', async () => {
  const created: Detector[] = []
  class Detector {
    port = { postMessage: vi.fn(), close: vi.fn() }
    connect = vi.fn()
    disconnect = vi.fn()
    numberOfInputs: number
    constructor(_context: AudioContext, _name: string, options: AudioWorkletNodeOptions) {
      this.numberOfInputs = options.numberOfInputs ?? 1
      created.push(this)
    }
  }
  vi.stubGlobal('AudioWorkletNode', Detector)
  const context = {
    audioWorklet: { addModule: async () => {} },
    destination: {},
    createGain: () => ({
      gain: {},
      connect: vi.fn((node: AudioNode) => node),
      disconnect: vi.fn(),
    }),
  } as unknown as AudioContext
  const mixer = new PreviewSidechains(context, vi.fn())
  const inputs = mixer.update(route(['host', 'guest']))
  await vi.waitFor(() => expect(created).toHaveLength(1))
  const detector = created[0]!
  expect(detector.numberOfInputs).toBeGreaterThanOrEqual(2)
  expect(inputs.get('host')!.connect).toHaveBeenCalledWith(detector, 0, 0)
  expect(inputs.get('guest')!.connect).toHaveBeenCalledWith(detector, 0, 1)

  const next = mixer.update(route(['guest', 'remote']))
  expect(next.get('music')).toBe(inputs.get('music'))
  expect(next.get('guest')).toBe(inputs.get('guest'))
  expect(inputs.get('host')!.disconnect).toHaveBeenCalledWith(detector, 0, 0)
  expect(inputs.get('guest')!.disconnect).toHaveBeenCalledWith(detector, 0, 1)
  expect(next.get('guest')!.connect).toHaveBeenCalledWith(detector, 0, 0)
  expect(next.get('remote')!.connect).toHaveBeenCalledWith(detector, 0, 1)
  expect(detector.disconnect).not.toHaveBeenCalled()
  mixer.dispose()
  expect(detector.disconnect).toHaveBeenCalledOnce()
})

// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  chooseGpu,
  getGpuSelectionState,
  gpuRequestAdapterOptions,
  installGpuSelectionPolicy,
  resetGpuSelectionForTests,
  resolveGpuSelection,
} from './gpu-adapter-choice'

const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')

const INTEL = { vendor: 'intel', architecture: 'gen-12lp', device: '', description: '' }
const NVIDIA = { vendor: 'nvidia', architecture: 'ada', device: '', description: '' }

/** A browser that answers each power preference with the adapter given for it. */
function offer(byPreference: Partial<Record<GPUPowerPreference, Partial<GPUAdapterInfo>>>) {
  const requestAdapter = vi.fn(async (options?: GPURequestAdapterOptions) => {
    const info = options?.powerPreference ? byPreference[options.powerPreference] : undefined
    return info ? ({ info } as GPUAdapter) : null
  })
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter } })
  return requestAdapter
}

beforeEach(() => {
  localStorage.clear()
  resetGpuSelectionForTests()
})

afterEach(() => {
  resetGpuSelectionForTests()
  localStorage.clear()
  if (originalGpuDescriptor) Object.defineProperty(navigator, 'gpu', originalGpuDescriptor)
  else Reflect.deleteProperty(navigator, 'gpu')
})

describe('GPU selection', () => {
  it('asks nothing where both preferences get the same GPU, as on Windows Chrome', async () => {
    offer({ 'low-power': INTEL, 'high-performance': INTEL })

    const state = await resolveGpuSelection()

    expect(state.options).toHaveLength(1)
    expect(state.pending).toBeNull()
    expect(state.userCanChoose).toBe(false)
    // The default request carries no preference, so Chrome logs no warning.
    expect(gpuRequestAdapterOptions()).toBeUndefined()
  })

  it('asks once between two GPUs, and keeps the answer while the same two are offered', async () => {
    offer({ 'low-power': INTEL, 'high-performance': NVIDIA })

    const asked = await resolveGpuSelection()
    expect(asked.pending?.map((option) => option.preference)).toEqual([
      'low-power',
      'high-performance',
    ])
    expect(asked.pending?.[0]?.integrated).toBe(true)

    chooseGpu('high-performance')
    expect(getGpuSelectionState().pending).toBeNull()
    expect(gpuRequestAdapterOptions()).toEqual({ powerPreference: 'high-performance' })

    // The next session: the saved answer applies before any probe, and isn't asked again.
    resetGpuSelectionForTests()
    expect(gpuRequestAdapterOptions()).toEqual({ powerPreference: 'high-performance' })
    expect((await resolveGpuSelection()).pending).toBeNull()

    // Another pair of GPUs (a new eGPU, another machine's profile): ask again.
    resetGpuSelectionForTests()
    offer({ 'low-power': INTEL, 'high-performance': { ...NVIDIA, architecture: 'blackwell' } })
    expect((await resolveGpuSelection()).pending).toHaveLength(2)
    expect(gpuRequestAdapterOptions()).toBeUndefined()
  })

  it("applies a host's pick and never asks the user", async () => {
    offer({ 'low-power': INTEL, 'high-performance': NVIDIA })
    const chooser = vi.fn(() => 'low-power' as const)
    installGpuSelectionPolicy({ selection: chooser })

    const state = await resolveGpuSelection()

    expect(chooser).toHaveBeenCalledWith([
      expect.objectContaining({ preference: 'low-power', adapter: expect.objectContaining(INTEL) }),
      expect.objectContaining({
        preference: 'high-performance',
        adapter: expect.objectContaining(NVIDIA),
      }),
    ])
    expect(state).toMatchObject({ mode: 'host', preference: 'low-power', pending: null })
    expect(state.userCanChoose).toBe(false)
    // A user's answer can't override the host.
    chooseGpu('high-performance')
    expect(gpuRequestAdapterOptions()).toEqual({ powerPreference: 'low-power' })
  })

  it('takes a fixed preference without probing', async () => {
    const requestAdapter = offer({ 'low-power': INTEL, 'high-performance': NVIDIA })
    installGpuSelectionPolicy({ selection: 'high-performance' })

    const state = await resolveGpuSelection()

    expect(requestAdapter).not.toHaveBeenCalled()
    expect(state.options).toBeNull()
    expect(gpuRequestAdapterOptions()).toEqual({ powerPreference: 'high-performance' })
  })
})

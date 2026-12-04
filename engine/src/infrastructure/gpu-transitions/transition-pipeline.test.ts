import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { GPU_TRANSITION_REGISTRY } from './registry'
import { TransitionPipeline } from './transition-pipeline'

const originalShaderStage = globalThis.GPUShaderStage
const originalBufferUsage = globalThis.GPUBufferUsage

afterEach(() => {
  vi.restoreAllMocks()
  Object.assign(globalThis, {
    GPUShaderStage: originalShaderStage,
    GPUBufferUsage: originalBufferUsage,
  })
})

describe('TransitionPipeline device ownership', () => {
  it('reuses immutable compiled pipelines across renderer sessions on one device', () => {
    Object.assign(globalThis, { GPUShaderStage: { FRAGMENT: 1 } })
    const createRenderPipeline = vi.fn(() => ({}))
    const device = {
      createSampler: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({
        getCompilationInfo: vi.fn(() => Promise.resolve({ messages: [] })),
      })),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline,
    } as unknown as GPUDevice
    const Pipeline = TransitionPipeline as unknown as new (device: GPUDevice) => TransitionPipeline
    const initialize = (pipeline: TransitionPipeline) =>
      (pipeline as unknown as { init(): void }).init()

    const first = new Pipeline(device)
    initialize(first)
    expect(createRenderPipeline).toHaveBeenCalledTimes(GPU_TRANSITION_REGISTRY.size)

    const second = new Pipeline(device)
    initialize(second)
    expect(createRenderPipeline).toHaveBeenCalledTimes(GPU_TRANSITION_REGISTRY.size)

    const transitionId = GPU_TRANSITION_REGISTRY.keys().next().value
    expect(transitionId).toBeDefined()
    first.destroy()
    expect(second.has(transitionId!)).toBe(true)
  })
})

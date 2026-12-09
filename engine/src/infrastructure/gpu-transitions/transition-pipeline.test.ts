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
  it('compiles a transition on first use and shares it across sessions on one device', () => {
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
    const internals = (pipeline: TransitionPipeline) =>
      pipeline as unknown as {
        init(): void
        ensureTransitionPipeline(id: string, def: unknown): unknown
      }
    const [transitionId, definition] = GPU_TRANSITION_REGISTRY.entries().next().value!

    const first = new Pipeline(device)
    const second = new Pipeline(device)
    internals(first).init()
    internals(second).init()
    expect(createRenderPipeline).not.toHaveBeenCalled()

    expect(internals(first).ensureTransitionPipeline(transitionId, definition)).toBeDefined()
    expect(internals(second).ensureTransitionPipeline(transitionId, definition)).toBeDefined()
    expect(createRenderPipeline).toHaveBeenCalledTimes(1)

    first.destroy()
    expect(second.has(transitionId)).toBe(true)
  })
})

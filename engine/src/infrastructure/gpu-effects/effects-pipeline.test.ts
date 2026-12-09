import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { GPU_EFFECT_REGISTRY } from './registry'
import { EffectsPipeline } from './effects-pipeline'
import {
  getGpuRuntimeStatus,
  resetGpuRuntimeStatus,
  setGpuSafeMode,
} from '@/infrastructure/gpu-shared/gpu-status'
import {
  installGpuSelectionPolicy,
  resetGpuSelectionForTests,
} from '@/infrastructure/gpu-shared/gpu-adapter-choice'
import {
  getGpuDeviceGeneration,
  onGpuDeviceChange,
} from '@/infrastructure/gpu-shared/gpu-device-lifecycle'
import type { GpuEffectInstance } from './types'

const originalShaderStage = globalThis.GPUShaderStage
const originalBufferUsage = globalThis.GPUBufferUsage
const originalTextureUsage = globalThis.GPUTextureUsage
const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu')

afterEach(() => {
  vi.restoreAllMocks()
  EffectsPipeline.resetCachedDevice()
  resetGpuRuntimeStatus()
  Object.assign(globalThis, {
    GPUShaderStage: originalShaderStage,
    GPUBufferUsage: originalBufferUsage,
    GPUTextureUsage: originalTextureUsage,
  })
  if (originalGpuDescriptor) {
    Object.defineProperty(navigator, 'gpu', originalGpuDescriptor)
  } else {
    Reflect.deleteProperty(navigator, 'gpu')
  }
})

describe('EffectsPipeline device ownership', () => {
  it('compiles effects on first use and shares them across sessions on one device', async () => {
    Object.assign(globalThis, {
      GPUShaderStage: { FRAGMENT: 1, COMPUTE: 2 },
      GPUBufferUsage: { UNIFORM: 1, COPY_DST: 2 },
    })
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: { getPreferredCanvasFormat: () => 'rgba8unorm' },
    })
    const createRenderPipeline = vi.fn(() => ({}))
    const createComputePipeline = vi.fn(() => ({}))
    const device = {
      createSampler: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline,
      createComputePipeline,
      createBuffer: vi.fn(() => ({ destroy: vi.fn(), size: 16 })),
    } as unknown as GPUDevice
    const Pipeline = EffectsPipeline as unknown as new (device: GPUDevice) => EffectsPipeline
    const internals = (pipeline: EffectsPipeline) =>
      pipeline as unknown as {
        createPipelines(): Promise<void>
        ensureEffectPipeline(id: string, effect: unknown): void
        pipelines: Map<string, GPURenderPipeline>
        computePipelines: Map<string, GPUComputePipeline>
      }
    const effects = [...GPU_EFFECT_REGISTRY]
    const [fragmentId, fragmentEffect] = effects.find(([, effect]) => !effect.compute)!
    const [computeId, computeEffect] = effects.find(([, effect]) => effect.compute)!

    const first = new Pipeline(device)
    const second = new Pipeline(device)
    await internals(first).createPipelines()
    await internals(second).createPipelines()
    // Only the utility pipelines compile up front, once per device.
    const utilityPipelineCount = createRenderPipeline.mock.calls.length
    expect(utilityPipelineCount).toBeLessThan(GPU_EFFECT_REGISTRY.size)
    expect(createComputePipeline).not.toHaveBeenCalled()

    for (const pipeline of [first, second]) {
      internals(pipeline).ensureEffectPipeline(fragmentId, fragmentEffect)
      internals(pipeline).ensureEffectPipeline(computeId, computeEffect)
    }
    expect(createRenderPipeline).toHaveBeenCalledTimes(utilityPipelineCount + 1)
    expect(createComputePipeline).toHaveBeenCalledTimes(1)

    first.destroy()
    expect(internals(second).pipelines.has(fragmentId)).toBe(true)
    expect(internals(second).computePipelines.has(computeId)).toBe(true)
  })
})

describe('EffectsPipeline pass planning', () => {
  it('fuses adjacent color operations while preserving spatial-effect boundaries', async () => {
    Object.assign(globalThis, {
      GPUShaderStage: { FRAGMENT: 1, COMPUTE: 2 },
      GPUBufferUsage: { UNIFORM: 1, COPY_DST: 2 },
    })
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: { getPreferredCanvasFormat: () => 'rgba8unorm' },
    })

    const writeBuffer = vi.fn()
    const device = {
      queue: { writeBuffer },
      createSampler: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createComputePipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createBuffer: vi.fn((descriptor: GPUBufferDescriptor) => ({
        destroy: vi.fn(),
        size: descriptor.size,
      })),
    } as unknown as GPUDevice
    const Pipeline = EffectsPipeline as unknown as new (device: GPUDevice) => EffectsPipeline
    const pipeline = new Pipeline(device)
    await (
      pipeline as unknown as {
        createPipelines(): Promise<void>
      }
    ).createPipelines()

    const ping = {} as GPUTexture
    const pong = {} as GPUTexture
    const pingView = {} as GPUTextureView
    const pongView = {} as GPUTextureView
    Object.assign(pipeline, {
      pingTexture: ping,
      pongTexture: pong,
      pingView,
      pongView,
    })

    const beginRenderPass = vi.fn(() => ({
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }))
    const encoder = { beginRenderPass } as unknown as GPUCommandEncoder
    const run = (effects: GpuEffectInstance[]): GPUTexture =>
      (
        pipeline as unknown as {
          runEffectChain(
            encoder: GPUCommandEncoder,
            effects: GpuEffectInstance[],
            input: GPUTexture,
            output: GPUTexture,
            width: number,
            height: number,
          ): GPUTexture
        }
      ).runEffectChain(encoder, effects, ping, pong, 1920, 1080)
    const effect = (
      type: string,
      params: Record<string, number | boolean | string> = {},
    ): GpuEffectInstance => ({ id: type, type, name: type, enabled: true, params })

    const fusedOutput = run([
      effect('gpu-brightness', { amount: 0.1 }),
      effect('gpu-contrast', { amount: 1.2 }),
      effect('gpu-saturation', { amount: 0.8 }),
      effect('gpu-invert'),
    ])
    expect(beginRenderPass).toHaveBeenCalledTimes(1)
    expect(fusedOutput).toBe(pong)
    const packedBatch = writeBuffer.mock.calls[0]![2] as ArrayBuffer
    expect(new Uint32Array(packedBatch, 0, 1)[0]).toBe(4)

    beginRenderPass.mockClear()
    run([
      effect('gpu-brightness', { amount: 0.1 }),
      effect('gpu-gaussian-blur', { radius: 10, samples: 5 }),
      effect('gpu-contrast', { amount: 1.2 }),
    ])
    expect(beginRenderPass).toHaveBeenCalledTimes(3)

    // Both fused and standalone passes must receive the requested frame time.
    const hue = GPU_EFFECT_REGISTRY.get('gpu-hue-shift')!
    const glitch = GPU_EFFECT_REGISTRY.get('gpu-color-glitch')!
    const huePack = vi.spyOn(hue, 'packUniforms')
    const glitchPack = vi.spyOn(glitch, 'packUniforms')
    run([
      { ...effect('gpu-hue-shift'), timelineTimeSeconds: 5.125 },
      { ...effect('gpu-color-glitch'), timelineTimeSeconds: 5.125 },
    ])
    expect(huePack).toHaveBeenLastCalledWith({}, 1920, 1080, 5.125)
    expect(glitchPack).toHaveBeenLastCalledWith({}, 1920, 1080, 5.125)

    beginRenderPass.mockClear()
    Object.assign(pipeline, {
      colorBatchPipeline: null,
      colorBatchBindGroupLayout: null,
    })
    run([effect('gpu-brightness', { amount: 0.1 }), effect('gpu-contrast', { amount: 1.2 })])
    expect(beginRenderPass).toHaveBeenCalledTimes(2)
  })
})

describe('EffectsPipeline data textures', () => {
  it('keeps one texture per look, so two items graded differently both stay cached', async () => {
    Object.assign(globalThis, {
      GPUShaderStage: { FRAGMENT: 1, COMPUTE: 2 },
      GPUBufferUsage: { UNIFORM: 1, COPY_DST: 2 },
      GPUTextureUsage: { TEXTURE_BINDING: 4, COPY_DST: 2 },
    })
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: { getPreferredCanvasFormat: () => 'rgba8unorm' },
    })
    const writeTexture = vi.fn()
    const createTexture = vi.fn(() => ({ createView: () => ({}), destroy: vi.fn() }))
    const createBindGroup = vi.fn((descriptor: GPUBindGroupDescriptor) => descriptor)
    const device = {
      queue: { writeBuffer: vi.fn(), writeTexture },
      createSampler: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createComputePipeline: vi.fn(() => ({})),
      createBindGroup,
      createTexture,
      createBuffer: vi.fn((descriptor: GPUBufferDescriptor) => ({
        destroy: vi.fn(),
        size: descriptor.size,
      })),
    } as unknown as GPUDevice
    const Pipeline = EffectsPipeline as unknown as new (device: GPUDevice) => EffectsPipeline
    const pipeline = new Pipeline(device)
    await (pipeline as unknown as { createPipelines(): Promise<void> }).createPipelines()
    const ping = {} as GPUTexture
    const pong = {} as GPUTexture
    Object.assign(pipeline, { pingTexture: ping, pongTexture: pong, pingView: {}, pongView: {} })
    const setBindGroup = vi.fn()
    const encoder = {
      beginRenderPass: () => ({ setPipeline: vi.fn(), setBindGroup, draw: vi.fn(), end: vi.fn() }),
    } as unknown as GPUCommandEncoder
    const run = (preset: string) =>
      (
        pipeline as unknown as {
          runEffectChain(
            encoder: GPUCommandEncoder,
            effects: GpuEffectInstance[],
            input: GPUTexture,
            output: GPUTexture,
            width: number,
            height: number,
          ): GPUTexture
        }
      ).runEffectChain(
        encoder,
        [{ id: preset, type: 'gpu-gradient-map', name: '', enabled: true, params: { preset } }],
        ping,
        pong,
        1920,
        1080,
      )
    const boundTexture = () => {
      const group = setBindGroup.mock.lastCall![1] as GPUBindGroupDescriptor
      return [...group.entries].find((entry) => entry.binding === 3)!.resource
    }

    run('inferno')
    const inferno = boundTexture()
    run('viridis')
    const viridis = boundTexture()
    for (let frame = 0; frame < 3; frame++) {
      run('inferno')
      expect(boundTexture()).toBe(inferno)
      run('viridis')
      expect(boundTexture()).toBe(viridis)
    }

    expect(inferno).not.toBe(viridis)
    expect(writeTexture).toHaveBeenCalledTimes(2)
  })
})

describe('EffectsPipeline device lifecycle and GPU status', () => {
  function setupGpuNavigator(adapter: Partial<GPUAdapter> | null) {
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        getPreferredCanvasFormat: () => 'rgba8unorm',
        requestAdapter: vi.fn(async () => adapter as GPUAdapter | null),
      },
    })
  }

  function createFakeDevice(info: Partial<GPUAdapterInfo> = {}) {
    let resolveLost!: (value: GPUDeviceLostInfo) => void
    const lost = new Promise<GPUDeviceLostInfo>((resolve) => {
      resolveLost = resolve
    })
    const listeners = new Map<string, Set<(event: unknown) => void>>()
    const destroy = vi.fn(() => {
      resolveLost({ reason: 'destroyed', message: '' } as GPUDeviceLostInfo)
    })
    const device = {
      adapterInfo: {
        vendor: 'nvidia',
        architecture: 'ada',
        device: '0x2684',
        description: 'NVIDIA RTX 4090',
        ...info,
      },
      limits: {
        maxTextureDimension2D: 16384,
        maxBufferSize: 1073741824,
        maxStorageBufferBindingSize: 134217728,
      },
      lost,
      destroy,
      addEventListener: vi.fn((type: string, handler: (event: unknown) => void) => {
        let set = listeners.get(type)
        if (!set) {
          set = new Set()
          listeners.set(type, set)
        }
        set.add(handler)
      }),
    } as unknown as GPUDevice
    return {
      device,
      destroy,
      triggerLost: (lostInfo: Partial<GPUDeviceLostInfo>) =>
        resolveLost({ reason: 'unknown', message: 'TDR reset', ...lostInfo } as GPUDeviceLostInfo),
      emitUncapturedError: (error: unknown) => {
        for (const handler of listeners.get('uncapturederror') ?? []) {
          handler({ error })
        }
      },
    }
  }

  it('refuses device creation in safe mode and reports safe-mode fallback', async () => {
    const requestAdapter = vi.fn()
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: { requestAdapter },
    })
    setGpuSafeMode(true)

    const result = await EffectsPipeline.requestCachedDevice()
    expect(result).toBeNull()
    expect(requestAdapter).not.toHaveBeenCalled()
    expect(getGpuRuntimeStatus()).toMatchObject({
      safeMode: true,
      path: 'canvas2d',
      fallbackReason: 'safe-mode',
    })
  })

  it('tracks device loss (TDR) and uncaptured OOM errors without treating resetCachedDevice as TDR', async () => {
    const fake = createFakeDevice()
    setupGpuNavigator({
      info: fake.device.adapterInfo,
      requestDevice: vi.fn(async () => fake.device),
    })

    // Mock OffscreenCanvas so gpuCanvasReachesCanvas2d succeeds cleanly in jsdom.
    const OriginalOffscreen = globalThis.OffscreenCanvas
    globalThis.OffscreenCanvas = class {
      getContext(kind: string) {
        if (kind === 'webgpu') {
          return {
            configure: vi.fn(),
            getCurrentTexture: () => ({ createView: () => ({}) }),
          }
        }
        return {
          drawImage: vi.fn(),
          getImageData: () => ({ data: new Uint8ClampedArray([255, 0, 0, 255]) }),
        }
      }
    } as unknown as typeof OffscreenCanvas

    try {
      // Enhance device mock with encoder/queue needed by gpuCanvasReachesCanvas2d.
      Object.assign(fake.device, {
        createCommandEncoder: () => ({
          beginRenderPass: () => ({ end: vi.fn() }),
          finish: () => ({}),
        }),
        queue: { submit: vi.fn() },
      })

      const acquired = await EffectsPipeline.requestCachedDevice()
      expect(acquired).toBe(fake.device)
      expect(getGpuRuntimeStatus()).toMatchObject({
        path: 'webgpu',
        software: false,
        fallbackReason: null,
      })

      // Intentional reset should NOT increment deviceLostCount.
      EffectsPipeline.resetCachedDevice()
      await Promise.resolve()
      expect(fake.destroy).toHaveBeenCalledTimes(1)
      expect(getGpuRuntimeStatus().deviceLostCount).toBe(0)

      // Acquire a second device and simulate an OOM error followed by TDR device loss.
      const tdrFake = createFakeDevice({
        vendor: 'microsoft',
        description: 'Microsoft Basic Render Driver',
      })
      Object.assign(tdrFake.device, {
        createCommandEncoder: () => ({
          beginRenderPass: () => ({ end: vi.fn() }),
          finish: () => ({}),
        }),
        queue: { submit: vi.fn() },
      })
      setupGpuNavigator({
        info: tdrFake.device.adapterInfo,
        requestDevice: vi.fn(async () => tdrFake.device),
      })

      const second = await EffectsPipeline.requestCachedDevice()
      expect(second).toBe(tdrFake.device)
      expect(getGpuRuntimeStatus()).toMatchObject({
        path: 'webgpu',
        software: true,
        fallbackReason: 'software-adapter',
      })

      tdrFake.emitUncapturedError({ message: 'Out of memory allocating texture' })
      expect(getGpuRuntimeStatus()).toMatchObject({
        uncapturedErrorCount: 1,
        oomErrorCount: 1,
      })

      tdrFake.triggerLost({ reason: 'unknown', message: 'Device removed (DXGI_ERROR_DEVICE_HUNG)' })
      await Promise.resolve()
      expect(getGpuRuntimeStatus()).toMatchObject({
        path: 'canvas2d',
        fallbackReason: 'device-lost',
        deviceLostCount: 1,
      })
    } finally {
      globalThis.OffscreenCanvas = OriginalOffscreen
    }
  })
})

describe('EffectsPipeline device recovery', () => {
  const OriginalOffscreen = globalThis.OffscreenCanvas

  beforeEach(() => {
    vi.useFakeTimers()
    // gpuCanvasReachesCanvas2d draws a red WebGPU canvas into a 2D one.
    globalThis.OffscreenCanvas = class {
      getContext(kind: string) {
        if (kind === 'webgpu') {
          return { configure: vi.fn(), getCurrentTexture: () => ({ createView: () => ({}) }) }
        }
        return {
          drawImage: vi.fn(),
          getImageData: () => ({ data: new Uint8ClampedArray([255, 0, 0, 255]) }),
        }
      }
    } as unknown as typeof OffscreenCanvas
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.OffscreenCanvas = OriginalOffscreen
    resetGpuSelectionForTests()
  })

  /** A device the browser can lose; `requestAdapter` hands out a new one each time. */
  function gpuThatHandsOutDevices() {
    const devices: Array<{ device: GPUDevice; lose: () => void }> = []
    const requestAdapter = vi.fn(async () => ({
      info: { vendor: 'nvidia', architecture: 'ada', device: '', description: '' },
      requestDevice: async () => {
        let resolveLost!: (info: GPUDeviceLostInfo) => void
        const lost = new Promise<GPUDeviceLostInfo>((resolve) => (resolveLost = resolve))
        const device = {
          adapterInfo: { vendor: 'nvidia', architecture: 'ada', device: '', description: '' },
          limits: { maxTextureDimension2D: 8192, maxBufferSize: 1, maxStorageBufferBindingSize: 1 },
          lost,
          destroy: vi.fn(() => resolveLost({ reason: 'destroyed', message: '' } as GPUDeviceLostInfo)),
          addEventListener: vi.fn(),
          createCommandEncoder: () => ({
            beginRenderPass: () => ({ end: vi.fn() }),
            finish: () => ({}),
          }),
          queue: { submit: vi.fn() },
        } as unknown as GPUDevice
        devices.push({
          device,
          lose: () => resolveLost({ reason: 'unknown', message: 'DXGI_ERROR_DEVICE_HUNG' } as GPUDeviceLostInfo),
        })
        return device
      },
    }))
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: { getPreferredCanvasFormat: () => 'rgba8unorm', requestAdapter },
    })
    return { devices, requestAdapter }
  }

  it('replaces a lost device after a pause, and tells holders to rebuild and redraw', async () => {
    const { devices } = gpuThatHandsOutDevices()
    const changes: string[] = []
    const stop = onGpuDeviceChange((change) => changes.push(change.kind))
    const first = await EffectsPipeline.requestCachedDevice()
    const generation = getGpuDeviceGeneration()

    devices[0]!.lose()
    await vi.advanceTimersByTimeAsync(0)
    expect(getGpuDeviceGeneration()).toBe(generation + 1)
    expect(getGpuRuntimeStatus()).toMatchObject({ path: 'canvas2d', recovery: 'recovering' })
    // Renderers draw on Canvas2D meanwhile rather than race the recovery.
    expect(await EffectsPipeline.requestCachedDevice()).toBeNull()

    await vi.advanceTimersByTimeAsync(1000)
    const second = await EffectsPipeline.requestCachedDevice()
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
    expect(getGpuRuntimeStatus()).toMatchObject({
      path: 'webgpu',
      recovery: 'idle',
      recoveredCount: 1,
      deviceLostCount: 1,
    })
    expect(changes).toEqual(['gone', 'ready'])
    stop()
  })

  it('stops after repeated losses, until the user resets the GPU', async () => {
    const { devices } = gpuThatHandsOutDevices()
    await EffectsPipeline.requestCachedDevice()
    for (let loss = 0; loss < 4; loss++) {
      devices.at(-1)!.lose()
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(getGpuRuntimeStatus().recovery).toBe('exhausted')
    expect(await EffectsPipeline.requestCachedDevice()).toBeNull()

    EffectsPipeline.resetCachedDevice()
    expect(getGpuRuntimeStatus().recovery).toBe('idle')
    expect(await EffectsPipeline.requestCachedDevice()).not.toBeNull()
  })

  it('moves to the GPU a new selection prefers', async () => {
    const { devices, requestAdapter } = gpuThatHandsOutDevices()
    const ready = vi.fn()
    const stop = onGpuDeviceChange((change) => change.kind === 'ready' && ready())
    await EffectsPipeline.requestCachedDevice()
    expect(requestAdapter).toHaveBeenLastCalledWith(undefined)

    installGpuSelectionPolicy({ selection: 'high-performance' })
    await vi.advanceTimersByTimeAsync(0)

    expect(requestAdapter).toHaveBeenLastCalledWith({ powerPreference: 'high-performance' })
    expect(devices[0]!.device.destroy).toHaveBeenCalled()
    expect(await EffectsPipeline.requestCachedDevice()).toBe(devices[1]!.device)
    expect(getGpuRuntimeStatus()).toMatchObject({ preference: 'high-performance', deviceLostCount: 0 })
    expect(ready).toHaveBeenCalledTimes(1)
    stop()
  })
})

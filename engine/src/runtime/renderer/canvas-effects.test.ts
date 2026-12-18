import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { AdjustmentItem } from '@/types/timeline'
import type { ItemEffect } from '@/types/effects'
import type { EffectsPipeline } from '@/infrastructure/gpu-effects'

const mockFns = vi.hoisted(() => ({
  applyMasksMock: vi.fn(),
}))

vi.mock('./canvas-masks', () => ({
  applyMasks: mockFns.applyMasksMock,
}))

import {
  getAdjustmentLayerEffects,
  getGpuEffectInstances,
  renderEffectsFromMaskedSource,
  type AdjustmentLayerWithTrackOrder,
} from './canvas-effects'

function createGpuEffect(id: string, amount: number): ItemEffect {
  return {
    id,
    enabled: true,
    effect: {
      type: 'gpu-effect',
      gpuEffectType: 'gpu-blur',
      params: { amount },
    },
  }
}

function createAdjustmentLayer(
  id: string,
  trackOrder: number,
  effects: ItemEffect[],
): AdjustmentLayerWithTrackOrder {
  const layer: AdjustmentItem = {
    id,
    type: 'adjustment',
    trackId: `track-${id}`,
    from: 0,
    durationInFrames: 60,
    label: `Adjustment ${id}`,
    effects,
  }

  return { layer, trackOrder }
}

function createMock2dContext(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  return {
    canvas,
    drawImage: vi.fn(),
    clearRect: vi.fn(),
  } as unknown as OffscreenCanvasRenderingContext2D
}

describe('getAdjustmentLayerEffects', () => {
  it('prefers preview overrides for active adjustment layers in preview mode', () => {
    const committedEffect = createGpuEffect('effect-1', 0.25)
    const previewEffect = createGpuEffect('effect-1', 0.8)
    const adjustmentLayers = [createAdjustmentLayer('adj-1', 1, [committedEffect])]

    const effects = getAdjustmentLayerEffects(3, adjustmentLayers, 10, (itemId) =>
      itemId === 'adj-1' ? [previewEffect] : undefined,
    )

    expect(effects).toEqual([previewEffect])
  })

  it('falls back to committed effects when no preview override exists', () => {
    const committedEffect = createGpuEffect('effect-1', 0.25)
    const adjustmentLayers = [createAdjustmentLayer('adj-1', 1, [committedEffect])]

    const effects = getAdjustmentLayerEffects(3, adjustmentLayers, 10)

    expect(effects).toEqual([committedEffect])
  })

  it('uses the live adjustment layer snapshot when committed effects change in preview mode', () => {
    const committedEffect = createGpuEffect('effect-1', 0.25)
    const updatedEffect = createGpuEffect('effect-1', 0.8)
    const adjustmentLayers = [createAdjustmentLayer('adj-1', 1, [committedEffect])]

    const effects = getAdjustmentLayerEffects(3, adjustmentLayers, 10, undefined, (itemId) =>
      itemId === 'adj-1'
        ? {
            ...adjustmentLayers[0]!.layer,
            effects: [updatedEffect],
          }
        : undefined,
    )

    expect(effects).toEqual([updatedEffect])
  })

  it('ignores inactive or out-of-scope adjustment layers before checking overrides', () => {
    const activeEffect = createGpuEffect('active', 0.4)
    const inactiveEffect = createGpuEffect('inactive', 0.7)
    const sameTrackEffect = createGpuEffect('same-track', 0.9)
    const adjustmentLayers = [
      createAdjustmentLayer('adj-active', 1, [activeEffect]),
      {
        layer: {
          ...createAdjustmentLayer('adj-inactive', 0, [inactiveEffect]).layer,
          from: 40,
        },
        trackOrder: 0,
      },
      createAdjustmentLayer('adj-same-track', 3, [sameTrackEffect]),
    ]

    const previewLookups: string[] = []
    const effects = getAdjustmentLayerEffects(3, adjustmentLayers, 10, (itemId) => {
      previewLookups.push(itemId)
      return undefined
    })

    expect(effects).toEqual([activeEffect])
    expect(previewLookups).toEqual(['adj-active'])
  })
})

describe('renderEffectsFromMaskedSource', () => {
  beforeEach(() => {
    mockFns.applyMasksMock.mockReset()
  })

  it('pre-masks the effect source before the effect chain draws from it', async () => {
    const sourceCanvas = { width: 1920, height: 1080 } as OffscreenCanvas
    const maskedSourceCanvas = { width: 1920, height: 1080 } as OffscreenCanvas
    const effectCanvas = { width: 1920, height: 1080 } as OffscreenCanvas
    const maskedSourceCtx = createMock2dContext(maskedSourceCanvas)
    const effectCtx = createMock2dContext(effectCanvas)
    const canvasPool = {
      width: 1920,
      height: 1080,
      acquire: vi
        .fn()
        .mockReturnValueOnce({ canvas: maskedSourceCanvas, ctx: maskedSourceCtx })
        .mockReturnValueOnce({ canvas: effectCanvas, ctx: effectCtx }),
    }
    const masks = [
      {
        path: {} as Path2D,
        inverted: false,
        feather: 0,
        opacity: 1,
        maskType: 'clip' as const,
      },
    ]
    const effect = createGpuEffect('fx-1', 0.5)

    const result = await renderEffectsFromMaskedSource(
      canvasPool,
      sourceCanvas,
      [effect],
      masks,
      12,
      { width: 1920, height: 1080, fps: 30 },
    )

    expect(mockFns.applyMasksMock).toHaveBeenCalledWith(maskedSourceCtx, sourceCanvas, masks, {
      width: 1920,
      height: 1080,
      fps: 30,
    })
    expect(effectCtx.drawImage).toHaveBeenCalledWith(maskedSourceCanvas, 0, 0)
    expect(result).toEqual({
      source: effectCanvas,
      poolCanvases: [maskedSourceCanvas, effectCanvas],
    })
  })

  it('combines enabled Gaussian passes on the canvas without WebGPU', async () => {
    const source = { width: 320, height: 180 } as OffscreenCanvas
    const canvas = { width: 320, height: 180 } as OffscreenCanvas
    const filters: string[] = []
    const ctx = createMock2dContext(canvas)
    Object.setPrototypeOf(ctx, { filter: 'none' })
    ctx.save = vi.fn()
    ctx.restore = vi.fn()
    ctx.drawImage = () => filters.push(ctx.filter)
    const blur = (radius: number, enabled = true): ItemEffect => ({
      id: String(radius),
      enabled,
      effect: { type: 'gpu-effect', gpuEffectType: 'gpu-gaussian-blur', params: { radius } },
    })
    await renderEffectsFromMaskedSource(
      { width: 320, height: 180, acquire: () => ({ canvas, ctx }) },
      source,
      [blur(9), blur(30, false), blur(12)],
      [],
      0,
      { width: 320, height: 180, fps: 30 },
    )
    expect(filters).toEqual(['blur(5px)'])
  })

  it('uploads the source itself to a batching pipeline, without a canvas of its own', async () => {
    const sourceCanvas = { width: 1920, height: 1080 } as OffscreenCanvas
    const effectCanvas = { width: 1920, height: 1080 } as OffscreenCanvas
    const gpuOutput = { width: 1920, height: 1080 } as OffscreenCanvas
    const effectCtx = createMock2dContext(effectCanvas)
    const pipeline = {
      isBatching: () => true,
      applyEffectsToCanvas: vi.fn(() => gpuOutput),
    } as unknown as EffectsPipeline

    const acquire = vi.fn(() => ({ canvas: effectCanvas, ctx: effectCtx }))
    const result = await renderEffectsFromMaskedSource(
      { width: 1920, height: 1080, acquire },
      sourceCanvas,
      [createGpuEffect('fx-1', 0.5)],
      [],
      12,
      { width: 1920, height: 1080, fps: 30 },
      pipeline,
    )

    expect(pipeline.applyEffectsToCanvas).toHaveBeenCalledWith(sourceCanvas, expect.any(Array))
    expect(acquire).not.toHaveBeenCalled()
    expect(result).toEqual({ source: gpuOutput, poolCanvases: [] })
  })
})

describe('GPU effect timeline context', () => {
  it('carries frame-rate-derived time without serializing it into authored params', () => {
    const authored = createGpuEffect('timed', 0.5)
    const instances = getGpuEffectInstances([authored], 123 / 24)
    expect(instances[0]?.timelineTimeSeconds).toBe(5.125)
    expect(instances[0]?.params).not.toHaveProperty('timelineTimeSeconds')
    expect(getGpuEffectInstances([authored])[0]?.timelineTimeSeconds).toBe(0)
  })
})

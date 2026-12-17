// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import type { ItemEffect } from '@/types/effects'
import type { VideoItem } from '@/types/timeline'
import { EffectsPipeline } from '@/infrastructure/gpu-effects/effects-pipeline'
import { createGpuRenderPipelineMocks } from '@/infrastructure/gpu-test-helpers'
import { createItemRenderContext, createItemTransform } from '../canvas-item-renderer-test-helpers'
import { renderPreviewVideoGpuEffectsToCanvas } from './gpu'

const fps = 30

const brightness: ItemEffect = {
  id: 'brightness',
  enabled: true,
  effect: { type: 'gpu-effect', gpuEffectType: 'gpu-brightness', params: { brightness: 0.2 } },
}

const video = (id: string): VideoItem =>
  ({
    id,
    type: 'video',
    trackId: id,
    from: 0,
    durationInFrames: 300,
    label: `${id}.mp4`,
    mediaId: id,
    src: `blob:${id}`,
    effects: [brightness],
  }) as VideoItem

/**
 * An EffectsPipeline whose output canvases and their pool are its own, and
 * whose GPU passes are stand-ins.
 */
function createEffectsPipeline(): EffectsPipeline {
  vi.stubGlobal('GPUTextureUsage', {
    TEXTURE_BINDING: 1,
    STORAGE_BINDING: 2,
    RENDER_ATTACHMENT: 4,
    COPY_SRC: 8,
    COPY_DST: 16,
  })
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
    },
  )
  vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'rgba8unorm' } })
  const { device } = createGpuRenderPipelineMocks({
    device: {
      createTexture: vi.fn(() => ({ createView: vi.fn(), destroy: vi.fn() })),
      importExternalTexture: vi.fn(() => ({})),
    },
  })
  const Pipeline = EffectsPipeline as unknown as new (device: GPUDevice) => EffectsPipeline
  const pipeline = new Pipeline(device as unknown as GPUDevice)
  Object.assign(pipeline as unknown as Record<string, unknown>, {
    importPipeline: {},
    importBindGroupLayout: {},
    importUniformBuffer: {},
    blitPipeline: {},
    blitBindGroupLayout: {},
    configureCanvas: () => ({ getCurrentTexture: () => ({ createView: vi.fn() }) }),
    runEffectChain: (_encoder: unknown, _effects: unknown, ping: GPUTexture) => ping,
  })
  return pipeline
}

/** A preview playing from `<video>` elements ready at each frame, until taken away. */
function createPlayback() {
  const pipeline = createEffectsPipeline()
  const missing = new Set<string>()
  let frame = 0
  const rctx = createItemRenderContext({
    fps,
    canvasSettings: { width: 64, height: 36, fps },
    renderMode: 'preview',
    gpuPipeline: pipeline,
    domVideoElementProvider: (itemId) =>
      missing.has(itemId)
        ? null
        : ({
            readyState: 4,
            videoWidth: 64,
            videoHeight: 36,
            currentTime: frame / fps,
            dataset: {},
          } as unknown as HTMLVideoElement),
  })
  const transform = createItemTransform({ width: 64, height: 36 })
  /** Renders a frame's layers bottom to top, as one batch. */
  const renderFrame = (at: number, layers: VideoItem[]) => {
    frame = at
    pipeline.beginBatch()
    const canvases = layers.map((item) =>
      renderPreviewVideoGpuEffectsToCanvas(item, transform, item.effects!, at, rctx),
    )
    pipeline.endBatch()
    return canvases
  }
  return { rctx, missing, renderFrame }
}

describe('renderPreviewVideoGpuEffectsToCanvas', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('holds a layer’s frame only while no other layer has been drawn over it', () => {
    const lower = video('lower')
    const upper = video('upper')
    const { missing, renderFrame } = createPlayback()

    // The lower layer took the slow path on this frame, so the upper one took
    // the first output canvas.
    const [upperCanvas] = renderFrame(10, [upper])
    // On the next the lower one draws there, and the upper one has no video.
    missing.add(upper.id)
    const [lowerCanvas, heldUpper] = renderFrame(11, [lower, upper])

    expect(lowerCanvas).toBe(upperCanvas)
    expect(heldUpper).toBeNull()
  })

  it('keeps a held frame from layers drawn after it in the same frame', () => {
    const lower = video('lower')
    const upper = video('upper')
    const { missing, renderFrame } = createPlayback()

    renderFrame(10, [lower, upper])
    missing.add(lower.id)
    const [heldLower, upperCanvas] = renderFrame(11, [lower, upper])
    const [heldAgain] = renderFrame(12, [lower, upper])

    expect(heldLower).not.toBeNull()
    expect(upperCanvas).not.toBe(heldLower)
    expect(heldAgain).toBe(heldLower)
  })

  it('holds no frame drawn at another size or from another source', () => {
    const clip = video('clip')
    const { rctx, missing, renderFrame } = createPlayback()

    renderFrame(10, [clip])
    // As the renderer resizes, keeping its context.
    Object.assign(rctx.canvasSettings, { width: 32, height: 18 })
    missing.add(clip.id)
    expect(renderFrame(11, [clip])).toEqual([null])

    missing.delete(clip.id)
    renderFrame(12, [clip])
    const replaced = { ...clip, src: 'blob:replacement' }
    missing.add(clip.id)
    expect(renderFrame(13, [replaced])).toEqual([null])
  })
})

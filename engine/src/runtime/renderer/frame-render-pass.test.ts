// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import type { GpuTexturePool } from '@/infrastructure/gpu-compositor'
import type { ImageItem, TimelineTrack } from '@/types/timeline'
import type { ItemRenderContext } from './canvas-item-renderer'
import type { ActiveTransition } from './canvas-transitions'
import { FrameRenderPass, type FrameRenderDeps, type FrameSceneState } from './frame-render-pass'
import { GpuMediaUploads } from './gpu-media-uploads'
import {
  createItemRenderContext,
  createMockCanvasContext,
} from './canvas-item-renderer-test-helpers'

const image = (id: string, trackId: string, width = 64): ImageItem =>
  ({
    id,
    type: 'image',
    trackId,
    from: 0,
    durationInFrames: 60,
    label: `${id}.png`,
    mediaId: id,
    src: `blob:${id}`,
    transform: { x: 0, y: 0, width, height: 36, rotation: 0, opacity: 1 },
  }) as ImageItem

const track = (id: string, order: number, items: ImageItem[]) =>
  ({ id, name: id, order, visible: true, items }) as unknown as TimelineTrack

const loaded = (name: string) => ({
  source: { width: 64, height: 36, name } as unknown as ImageBitmap,
  width: 64,
  height: 36,
})

const canvasSettings = { width: 64, height: 36, fps: 30 }

function passDeps(
  tracks: TimelineTrack[],
  itemRenderContext: ItemRenderContext,
  overrides: Partial<FrameRenderDeps> = {},
): FrameRenderDeps {
  return {
    gpu: {},
    canvasPool: {
      width: 64,
      height: 36,
      acquire: () => ({
        canvas: { width: 64, height: 36 } as OffscreenCanvas,
        ctx: createMockCanvasContext(),
      }),
      release: vi.fn(),
    },
    canvasSettings,
    maskSettings: canvasSettings,
    itemRenderContext,
    adjustmentLayers: [],
    lottieItems: [],
    transitionTrackOrderById: new Map(),
    sortedTracks: tracks,
    tracksTopToBottom: [...tracks].reverse(),
    visibleTrackIds: new Set(tracks.map((t) => t.id)),
    setupGpuCompositor: async () => ({ useGpuCompositor: false, gpuCompositeOutput: null }),
    previewGpuLayerDevice: () => null,
    composeFramesOnGpu: false,
    scrubbingCache: null,
    ctx: createMockCanvasContext(),
    canvas: { width: 64, height: 36 } as OffscreenCanvas,
    renderMode: 'preview',
    scrubbingFrameCacheActive: false,
    lastRenderAborted: false,
    activePreviewFramePending: false,
    activePreviewFallbackUsed: false,
    cacheRenderedFrame: vi.fn(),
    detectFrameGpuEffects: () => false,
    discardFrameResults: vi.fn(),
    ensureFrameGpuPipelines: async () => {},
    ensureLottieOverridesFresh: async () => {},
    lottieOverridesAreStale: () => false,
    refreshFrameRenderContext: () => {},
    resolveFrameSceneState: () => ({
      activeMasks: [],
      frameScene: {
        transitionFrameState: { activeTransitions: [], transitionClipIds: new Set() },
      },
    }),
    paintBackground: vi.fn(),
    perfMarkIfEnabled: () => -1,
    getCurrentKeyframes: () => undefined,
    getCurrentItem: <T>(item: T) => item,
    getPreviewTransformOverride: undefined,
    getPreviewEffectsOverride: undefined,
    getPreviewCornerPinOverride: undefined,
    getLiveItemSnapshot: undefined,
    ...overrides,
  } as unknown as FrameRenderDeps
}

describe('FrameRenderPass.run', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('gives up a preview frame whose layers stopped launching, even once it is current again', async () => {
    const bottom = image('bottom', 'v2')
    // Half as wide: it covers nothing below it.
    const top = image('top', 'v1', 32)
    const tracks = [track('v2', 1, [bottom]), track('v1', 0, [top])]
    let latestFrame = 10
    const imageElements = new Map([[top.id, loaded('top')]])
    const itemRenderContext = createItemRenderContext({
      renderMode: 'preview',
      canvasSettings,
      imageElements,
      isActivePreviewFrameSuperseded: (frame) => frame !== latestFrame,
      // The pointer leaves for frame 11 while the bottom layer loads, past the
      // moment the top layer would start beside it, and comes back to 10.
      ensureImageItemReady: async (item) => {
        if (item.id !== bottom.id) return
        latestFrame = 11
        await new Promise((resolve) => setTimeout(resolve, 30))
        latestFrame = 10
        imageElements.set(bottom.id, loaded('bottom'))
      },
    })
    const paintBackground = vi.fn()
    const cacheRenderedFrame = vi.fn()
    const deps = passDeps(tracks, itemRenderContext, { paintBackground, cacheRenderedFrame })

    await new FrameRenderPass(deps).run(10)

    expect(deps.lastRenderAborted).toBe(true)
    expect(paintBackground).not.toHaveBeenCalled()
    expect(cacheRenderedFrame).not.toHaveBeenCalled()
  })

  it('keeps a preview frame with an animated image on the 2D canvas', async () => {
    const blur = {
      id: 'blur',
      enabled: true,
      effect: { type: 'gpu-effect', gpuEffectType: 'gpu-gaussian-blur', params: { radius: 2 } },
    } as const
    const gif = { ...image('loop', 'v1'), label: 'loop.gif', effects: [blur] } as ImageItem
    const tracks = [track('v1', 0, [gif])]
    const itemRenderContext = createItemRenderContext({
      renderMode: 'preview',
      canvasSettings,
      imageElements: new Map([[gif.id, loaded('loop')]]),
    })
    const setupGpuCompositor = vi.fn(async () => ({
      useGpuCompositor: false,
      gpuCompositeOutput: null,
    }))
    const deps = passDeps(tracks, itemRenderContext, {
      gpu: { ensureEffects: async () => null } as unknown as FrameRenderDeps['gpu'],
      setupGpuCompositor,
      previewGpuLayerDevice: () => ({}) as GPUDevice,
      composeFramesOnGpu: true,
      detectFrameGpuEffects: () => true,
    })

    await new FrameRenderPass(deps).run(10)

    // Its frame changes with the clip's time, so it's drawn and uploaded each frame.
    expect(setupGpuCompositor).toHaveBeenCalledWith({ blendModes: false, gpuLayers: false })
  })

  it.each([
    ['composes a transition the GPU draws there', 'fade', true],
    ['keeps a transition only a 2D canvas draws off the GPU', 'barnDoor', false],
  ])('%s', async (_, presentation, gpuLayers) => {
    const left = image('left', 'v1')
    const right = { ...image('right', 'v1'), from: 60 }
    const activeTransition = {
      transition: {
        id: 'cut',
        type: 'crossfade',
        presentation,
        timing: 'linear',
        leftClipId: left.id,
        rightClipId: right.id,
        trackId: 'v1',
        durationInFrames: 20,
      },
      leftClip: left,
      rightClip: right,
      progress: 0.5,
      transitionStart: 50,
      transitionEnd: 70,
      durationInFrames: 20,
      leftPortion: 10,
      rightPortion: 10,
      cutPoint: 60,
    } as ActiveTransition
    const itemRenderContext = createItemRenderContext({
      renderMode: 'preview',
      canvasSettings,
      imageElements: new Map([
        [left.id, loaded('left')],
        [right.id, loaded('right')],
      ]),
      canvasPool: {
        acquire: () => ({ canvas: {} as OffscreenCanvas, ctx: createMockCanvasContext() }),
        release: vi.fn(),
      } as unknown as ItemRenderContext['canvasPool'],
      gpuTransitionPipeline: {
        has: () => true,
        render: () => null,
      } as unknown as ItemRenderContext['gpuTransitionPipeline'],
    })
    const setupGpuCompositor = vi.fn(async () => ({
      useGpuCompositor: false,
      gpuCompositeOutput: null,
    }))
    const deps = passDeps([track('v1', 0, [left, right])], itemRenderContext, {
      transitionTrackOrderById: new Map([['cut', 0]]),
      resolveFrameSceneState: () =>
        ({
          activeMasks: [],
          frameScene: {
            transitionFrameState: {
              activeTransitions: [activeTransition],
              transitionClipIds: new Set([left.id, right.id]),
            },
          },
        }) as unknown as FrameSceneState,
      setupGpuCompositor,
      previewGpuLayerDevice: () => ({}) as GPUDevice,
    })

    // The barn door's 2D drawing clips to a Path2D.
    vi.stubGlobal(
      'Path2D',
      class {
        rect() {}
      },
    )

    await new FrameRenderPass(deps).run(60)

    // On the GPU a transition with no shader would be drawn on a 2D canvas and uploaded.
    expect(setupGpuCompositor).toHaveBeenCalledWith({ blendModes: false, gpuLayers })
  })

  it.each([
    ['one layer', 1],
    ['two layers', 2],
  ])('lets go of kept GPU layers on a plain frame of %s', async (_, plainLayers) => {
    const brightness = {
      id: 'brightness',
      enabled: true,
      effect: { type: 'gpu-effect', gpuEffectType: 'gpu-brightness', params: { brightness: 0.2 } },
    } as const
    const graded = { ...image('graded', 'v1'), effects: [brightness] } as ImageItem
    const plain = [image('plain', 'v1'), image('inset', 'v0', 32)]
      .slice(0, plainLayers)
      .map((item) => ({ ...item, from: 60 }))
    const tracks = [track('v1', 1, [graded, plain[0]!]), track('v0', 0, plain.slice(1))]
    const textures: Array<{ destroyed: boolean }> = []
    const device = {
      createTexture: () => {
        const texture = { destroyed: false, destroy: () => (texture.destroyed = true) }
        textures.push(texture)
        return texture
      },
      createCommandEncoder: () => ({ copyTextureToTexture: vi.fn(), finish: vi.fn() }),
      queue: { submit: vi.fn() },
    } as unknown as GPUDevice
    const itemRenderContext = createItemRenderContext({
      renderMode: 'preview',
      canvasSettings,
      imageElements: new Map([graded, ...plain].map((item) => [item.id, loaded(item.id)] as const)),
      gpuPipeline: {
        beginBatch: vi.fn(),
        endBatch: vi.fn(),
        applyEffectsToTexture: () => true,
      } as unknown as ItemRenderContext['gpuPipeline'],
    })
    const deps = passDeps(tracks, itemRenderContext, {
      gpu: {
        texturePool: { acquire: () => ({}), release: vi.fn() },
      } as unknown as FrameRenderDeps['gpu'],
      setupGpuCompositor: async ({ gpuLayers }) => ({
        useGpuCompositor: gpuLayers,
        gpuCompositeOutput: null,
      }),
      previewGpuLayerDevice: () => device,
      detectFrameGpuEffects: (frame) => frame < 60,
    })
    vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, RENDER_ATTACHMENT: 8, TEXTURE_BINDING: 4 })
    const pass = new FrameRenderPass(deps)

    // The graded still is kept once it shows unchanged on a second frame.
    await pass.run(10)
    await pass.run(11)
    expect(textures).toHaveLength(1)

    await pass.run(70)
    expect(textures[0]!.destroyed).toBe(true)
  })

  it.each([
    ['one layer', 1],
    ['two layers', 2],
  ])('lets go of stills a transition uploaded on a plain frame of %s', async (_, plainLayers) => {
    vi.stubGlobal('ImageBitmap', class {})
    vi.stubGlobal('GPUBufferUsage', { COPY_DST: 8, UNIFORM: 64 })
    vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, RENDER_ATTACHMENT: 8, TEXTURE_BINDING: 4 })
    const plain = [image('plain', 'v1'), image('inset', 'v0', 32)].slice(0, plainLayers)
    const tracks = [track('v1', 1, plain.slice(0, 1)), track('v0', 0, plain.slice(1))]
    const device = {
      limits: { maxTextureDimension2D: 8192 },
      createBuffer: () => ({}),
      createTexture: () => {
        const texture = { destroyed: false, destroy: () => (texture.destroyed = true) }
        return texture
      },
      queue: { copyExternalImageToTexture: vi.fn() },
    } as unknown as GPUDevice
    const gpuMediaUploads = new GpuMediaUploads(device, {} as GpuTexturePool)
    // A photo the frame before showed through a transition composed on the GPU.
    const still = gpuMediaUploads.imageTexture(new ImageBitmap(), 4000, 3000)!
    gpuMediaUploads.endFrame()
    const itemRenderContext = createItemRenderContext({
      renderMode: 'preview',
      canvasSettings,
      imageElements: new Map(plain.map((item) => [item.id, loaded(item.id)] as const)),
      gpuMediaUploads,
    })

    await new FrameRenderPass(passDeps(tracks, itemRenderContext)).run(10)

    expect((still.texture as unknown as { destroyed: boolean }).destroyed).toBe(true)
  })
})

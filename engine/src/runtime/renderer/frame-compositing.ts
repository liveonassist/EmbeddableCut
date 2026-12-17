import type { TimelineItem } from '@/types/timeline'
import { createLogger } from '@/shared/logging/logger'
import { getCompositeOperation } from '@/types/blend-mode-css'
import { doesMaskAffectTrack } from '@/shared/utils/mask-scope'
import {
  hasCornerPin,
  type FrameRenderTask,
} from '@/runtime/renderer/deps/composition-runtime-contract'
import { DEFAULT_LAYER_PARAMS, type CompositeLayer } from '@/infrastructure/gpu-compositor'
import { copyImageToTexture, readGpuCanvas } from '@/infrastructure/gpu-shared/gpu-readback'
import { applyMasks, type MaskCanvasSettings, type PreparedMask } from './canvas-masks'
import type { ActiveTransition } from './canvas-transitions'
import type { CanvasPool } from './canvas-pool'
import type { CanvasSettings } from './canvas-item-renderer'
import type { GpuPipelineManager } from './gpu-pipeline-manager'
import type { RenderedTaskResult } from './frame-mask-helpers'
import type { LayerRenderOptions } from './frame-render-tasks'

function getLog() {
  return createLogger('ClientRenderEngine')
}

export interface FrameCompositingDeps {
  useGpuCompositor: boolean
  gpu: GpuPipelineManager
  gpuCompositeOutput: { canvas: OffscreenCanvas; ctx: GPUCanvasContext } | null
  canvasSettings: CanvasSettings
  maskSettings: MaskCanvasSettings
  renderTasks: FrameRenderTask<ActiveTransition>[]
  results: Array<RenderedTaskResult | null>
  activeMasks: PreparedMask[]
  /** The 2D canvas layers are drawn into when they aren't composed on the GPU, acquired on first use. */
  content: () => { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D }
  canvasPool: CanvasPool
  getCurrentItem: <TItem extends TimelineItem>(item: TItem) => TItem
  getEffectiveBlendMode: (item: TimelineItem) => TimelineItem['blendMode']
  applyTrackScopedMasks: (
    result: RenderedTaskResult | null,
    trackOrder: number,
    skipMasks: boolean,
  ) => RenderedTaskResult | null
  renderMasksToGpuTexture: (
    masks: PreparedMask[],
  ) => { texture: GPUTexture; view: GPUTextureView } | null
  renderTransitionFallbackCanvas: (
    task: Extract<FrameRenderTask<ActiveTransition>, { type: 'transition' }>,
  ) => Promise<RenderedTaskResult>
  renderItemWithEffects: (
    baseItem: TimelineItem,
    trackOrder: number,
    options: LayerRenderOptions,
  ) => Promise<RenderedTaskResult>
}

type CompositeTask = FrameRenderTask<ActiveTransition>

interface CompositedTaskResult {
  task: CompositeTask
  result: RenderedTaskResult
  fallbackMasks: PreparedMask[]
}

interface CompositeLayerBuildTargets {
  layers: CompositeLayer[]
  layerTextures: GPUTexture[]
  layerMaskTextures: GPUTexture[]
  compositedResults: CompositedTaskResult[]
}

function hasCompositeTaskCornerPin(
  task: CompositeTask,
  getCurrentItem: FrameCompositingDeps['getCurrentItem'],
): boolean {
  return task.type === 'item'
    ? hasCornerPin(getCurrentItem(task.item).cornerPin)
    : hasCornerPin(getCurrentItem(task.transition.leftClip).cornerPin) ||
        hasCornerPin(getCurrentItem(task.transition.rightClip).cornerPin)
}

function resolveCompositeTaskInput(options: {
  task: CompositeTask
  stagedResult: RenderedTaskResult | null
  activeMasks: PreparedMask[]
  getCurrentItem: FrameCompositingDeps['getCurrentItem']
  applyTrackScopedMasks: FrameCompositingDeps['applyTrackScopedMasks']
  renderMasksToGpuTexture: FrameCompositingDeps['renderMasksToGpuTexture']
  layerMaskTextures: GPUTexture[]
}): {
  result: RenderedTaskResult
  maskInfo: { texture: GPUTexture; view: GPUTextureView } | null
  fallbackMasks: PreparedMask[]
} | null {
  const {
    task,
    stagedResult,
    activeMasks,
    getCurrentItem,
    applyTrackScopedMasks,
    renderMasksToGpuTexture,
    layerMaskTextures,
  } = options
  const taskHasCornerPin = hasCompositeTaskCornerPin(task, getCurrentItem)
  const applicableMasks = activeMasks.filter((mask) =>
    doesMaskAffectTrack(mask.trackOrder, task.trackOrder),
  )
  const shouldUseSeparateMask = task.type === 'item' && !taskHasCornerPin
  let result: RenderedTaskResult | null = shouldUseSeparateMask
    ? stagedResult
    : applyTrackScopedMasks(stagedResult, task.trackOrder, taskHasCornerPin)
  if (!result) return null

  const maskInfo =
    shouldUseSeparateMask && applicableMasks.length > 0
      ? renderMasksToGpuTexture(applicableMasks)
      : null
  if (maskInfo) layerMaskTextures.push(maskInfo.texture)
  let fallbackMasks = shouldUseSeparateMask ? applicableMasks : []
  if (shouldUseSeparateMask && applicableMasks.length > 0 && !maskInfo) {
    const maskedResult = applyTrackScopedMasks(result, task.trackOrder, false)
    if (!maskedResult) return null
    result = maskedResult
    fallbackMasks = []
  }
  return { result, maskInfo, fallbackMasks }
}

function uploadCompositeLayerTexture(options: {
  result: RenderedTaskResult
  w: number
  h: number
  device: GPUDevice
  texturePool: GpuPipelineManager['texturePool']
  layerTextures: GPUTexture[]
}): GPUTexture | null {
  const { result, w, h, device, texturePool, layerTextures } = options
  // Upload item canvas to GPU texture (pooled — no per-frame alloc)
  const tex = result.gpuTexture
  if (tex) {
    if (!result.retainTexture) layerTextures.push(tex)
    return tex
  }
  if (!result.source) return null
  const acquired = texturePool!.acquire(w, h)
  layerTextures.push(acquired)
  copyImageToTexture(device, result.source, { texture: acquired }, { width: w, height: h })
  return acquired
}

function buildCompositeLayers(options: {
  renderTasks: CompositeTask[]
  results: Array<RenderedTaskResult | null>
  activeMasks: PreparedMask[]
  canvasSettings: CanvasSettings
  getCurrentItem: FrameCompositingDeps['getCurrentItem']
  getEffectiveBlendMode: FrameCompositingDeps['getEffectiveBlendMode']
  applyTrackScopedMasks: FrameCompositingDeps['applyTrackScopedMasks']
  renderMasksToGpuTexture: FrameCompositingDeps['renderMasksToGpuTexture']
  device: GPUDevice
  texturePool: GpuPipelineManager['texturePool']
  maskManager: NonNullable<GpuPipelineManager['maskManager']>
  targets: CompositeLayerBuildTargets
}): void {
  const {
    renderTasks,
    results,
    activeMasks,
    canvasSettings,
    getCurrentItem,
    getEffectiveBlendMode,
    applyTrackScopedMasks,
    renderMasksToGpuTexture,
    device,
    texturePool,
    maskManager,
    targets,
  } = options
  const w = canvasSettings.width
  const h = canvasSettings.height
  // Layers on tracks under the same masks share one mask texture, which
  // rasterizes and uploads a full frame.
  const maskTexturesByScope = new Map<string, ReturnType<typeof renderMasksToGpuTexture>>()
  const renderScopedMasksToGpuTexture: typeof renderMasksToGpuTexture = (masks) => {
    const scope = masks.map((mask) => activeMasks.indexOf(mask)).join()
    if (!maskTexturesByScope.has(scope)) {
      maskTexturesByScope.set(scope, renderMasksToGpuTexture(masks))
    }
    return maskTexturesByScope.get(scope)!
  }
  for (let i = 0; i < results.length; i++) {
    const task = renderTasks[i]!
    const input = resolveCompositeTaskInput({
      task,
      stagedResult: results[i] ?? null,
      activeMasks,
      getCurrentItem,
      applyTrackScopedMasks,
      renderMasksToGpuTexture: renderScopedMasksToGpuTexture,
      layerMaskTextures: targets.layerMaskTextures,
    })
    if (!input) continue
    const { result, maskInfo, fallbackMasks } = input

    const blendMode =
      task.type === 'item'
        ? (getEffectiveBlendMode(getCurrentItem(task.item)) ?? 'normal')
        : 'normal'

    const tex = uploadCompositeLayerTexture({
      result,
      w,
      h,
      device,
      texturePool,
      layerTextures: targets.layerTextures,
    })
    if (!tex) continue

    targets.compositedResults.push({
      task,
      result,
      fallbackMasks,
    })

    targets.layers.push({
      params: {
        ...DEFAULT_LAYER_PARAMS,
        blendMode,
        sourceAspect: w / h,
        outputAspect: w / h,
        hasMask: Boolean(maskInfo),
      },
      textureView: tex.createView(),
      maskView: maskInfo?.view ?? maskManager.getFallbackView(),
    })
  }
}

async function compositeLayersToOutput(options: {
  compositor: NonNullable<GpuPipelineManager['compositor']>
  layers: CompositeLayer[]
  w: number
  h: number
  outputCtx: GPUCanvasContext
}): Promise<GPUTexture | null> {
  const { compositor, layers, w, h, outputCtx } = options
  if (layers.length === 0) return null
  try {
    return compositor.compositeToCanvas(layers, w, h, outputCtx)
  } catch (error) {
    getLog().warn('GPU compositor failed - using Canvas2D blend fallback', {
      error,
    })
    return null
  }
}

async function resolveFallbackRenderSource(options: {
  task: CompositeTask
  result: RenderedTaskResult
  renderTransitionFallbackCanvas: FrameCompositingDeps['renderTransitionFallbackCanvas']
  renderItemWithEffects: FrameCompositingDeps['renderItemWithEffects']
}): Promise<RenderedTaskResult | null> {
  const { task, result, renderTransitionFallbackCanvas, renderItemWithEffects } = options
  let fallbackResult = result
  if (!fallbackResult.source && task.type === 'transition') {
    fallbackResult = await renderTransitionFallbackCanvas(task)
  }
  if (!fallbackResult.source && task.type === 'item') {
    fallbackResult = await renderItemWithEffects(task.item, task.trackOrder, {
      bakeMasks: true,
      gpuTexture: false,
      directMedia: false,
    })
  }
  if (!fallbackResult.source) return null
  return fallbackResult
}

async function drawSingleFallbackResult(options: {
  task: CompositeTask
  result: RenderedTaskResult
  fallbackMasks: PreparedMask[]
  contentCtx: OffscreenCanvasRenderingContext2D
  canvasPool: CanvasPool
  maskSettings: MaskCanvasSettings
  getCurrentItem: FrameCompositingDeps['getCurrentItem']
  getEffectiveBlendMode: FrameCompositingDeps['getEffectiveBlendMode']
  renderTransitionFallbackCanvas: FrameCompositingDeps['renderTransitionFallbackCanvas']
  renderItemWithEffects: FrameCompositingDeps['renderItemWithEffects']
}): Promise<void> {
  const {
    task,
    result,
    fallbackMasks,
    contentCtx,
    canvasPool,
    maskSettings,
    getCurrentItem,
    getEffectiveBlendMode,
    renderTransitionFallbackCanvas,
    renderItemWithEffects,
  } = options
  let fallbackResult = await resolveFallbackRenderSource({
    task,
    result,
    renderTransitionFallbackCanvas,
    renderItemWithEffects,
  })
  if (!fallbackResult) return
  let fallbackSource = fallbackResult.source
  if (!fallbackSource) return
  if (fallbackMasks.length > 0) {
    const { canvas: fallbackMaskedCanvas, ctx: fallbackMaskedCtx } = canvasPool.acquire()
    applyMasks(fallbackMaskedCtx, fallbackSource, fallbackMasks, maskSettings)
    // Carry prior pool canvases forward only when `fallbackResult` is a
    // re-render (≠ `result`): those canvases are invisible to the outer
    // cleanup loop. When it's still the original `result`, the outer loop
    // already releases `result.poolCanvases`, so spreading them here would
    // double-release the same backing buffer.
    const carriedPoolCanvases = fallbackResult === result ? [] : fallbackResult.poolCanvases
    fallbackResult = {
      source: fallbackMaskedCanvas,
      poolCanvases: [...carriedPoolCanvases, fallbackMaskedCanvas],
    }
    fallbackSource = fallbackMaskedCanvas
  }
  const blendMode =
    task.type === 'item' ? getEffectiveBlendMode(getCurrentItem(task.item)) : undefined
  if (blendMode && blendMode !== 'normal') {
    contentCtx.globalCompositeOperation = getCompositeOperation(blendMode)
  }

  contentCtx.drawImage(fallbackSource, 0, 0)

  if (blendMode && blendMode !== 'normal') {
    contentCtx.globalCompositeOperation = 'source-over'
  }
  if (fallbackResult !== result) {
    for (const c of fallbackResult.poolCanvases) canvasPool.release(c)
  }
}

async function drawCompositeFallbackLoop(options: {
  compositedResults: CompositedTaskResult[]
  contentCtx: OffscreenCanvasRenderingContext2D
  canvasPool: CanvasPool
  maskSettings: MaskCanvasSettings
  getCurrentItem: FrameCompositingDeps['getCurrentItem']
  getEffectiveBlendMode: FrameCompositingDeps['getEffectiveBlendMode']
  renderTransitionFallbackCanvas: FrameCompositingDeps['renderTransitionFallbackCanvas']
  renderItemWithEffects: FrameCompositingDeps['renderItemWithEffects']
}): Promise<void> {
  // Fall back to the established Canvas2D compositor if the GPU target
  // isn't available for this frame. This preserves feature parity and
  // avoids dropping content when WebGPU canvas presentation fails.
  const {
    compositedResults,
    contentCtx,
    canvasPool,
    maskSettings,
    getCurrentItem,
    getEffectiveBlendMode,
    renderTransitionFallbackCanvas,
    renderItemWithEffects,
  } = options
  for (const { task, result, fallbackMasks } of compositedResults) {
    await drawSingleFallbackResult({
      task,
      result,
      fallbackMasks,
      contentCtx,
      canvasPool,
      maskSettings,
      getCurrentItem,
      getEffectiveBlendMode,
      renderTransitionFallbackCanvas,
      renderItemWithEffects,
    })
  }
}

function releaseCompositeResources(options: {
  results: Array<RenderedTaskResult | null>
  layerTextures: GPUTexture[]
  layerMaskTextures: GPUTexture[]
  canvasPool: CanvasPool
  texturePool: GpuPipelineManager['texturePool']
}): void {
  const { results, layerTextures, layerMaskTextures, canvasPool, texturePool } = options
  const releasedCanvases = new Set<OffscreenCanvas>()
  for (const result of results) {
    if (!result) continue
    for (const canvas of result.poolCanvases) {
      if (releasedCanvases.has(canvas)) continue
      releasedCanvases.add(canvas)
      canvasPool.release(canvas)
    }
  }
  // Always return pooled resources, including when upload, compositing, or
  // fallback rendering throws. Otherwise the pool permanently treats them
  // as in-use and allocates replacements on every later frame.
  for (const texture of new Set(layerTextures)) texturePool!.release(texture)
  for (const texture of new Set(layerMaskTextures)) texturePool!.release(texture)
}

function drawCanvas2dCompositeLoop(options: {
  renderTasks: CompositeTask[]
  results: Array<RenderedTaskResult | null>
  getCurrentItem: FrameCompositingDeps['getCurrentItem']
  getEffectiveBlendMode: FrameCompositingDeps['getEffectiveBlendMode']
  applyTrackScopedMasks: FrameCompositingDeps['applyTrackScopedMasks']
  contentCtx: OffscreenCanvasRenderingContext2D
  canvasPool: CanvasPool
  texturePool: GpuPipelineManager['texturePool']
}): void {
  const { renderTasks, results, contentCtx } = options
  // Canvas2D compositing fallback
  for (let i = 0; i < results.length; i++) {
    drawTaskResultToCanvas2d(renderTasks[i]!, results[i] ?? null, options, contentCtx)
  }
}

/**
 * Draws one task's result into `contentCtx` as Canvas2D compositing does: its
 * track's masks, then its blend mode. Releases the result's pooled canvases.
 */
export function drawTaskResultToCanvas2d(
  task: CompositeTask,
  stagedResult: RenderedTaskResult | null,
  deps: {
    getCurrentItem: FrameCompositingDeps['getCurrentItem']
    getEffectiveBlendMode: FrameCompositingDeps['getEffectiveBlendMode']
    applyTrackScopedMasks: FrameCompositingDeps['applyTrackScopedMasks']
    canvasPool: CanvasPool
    texturePool: GpuPipelineManager['texturePool']
  },
  contentCtx: OffscreenCanvasRenderingContext2D,
): void {
  const result = deps.applyTrackScopedMasks(
    stagedResult,
    task.trackOrder,
    hasCompositeTaskCornerPin(task, deps.getCurrentItem),
  )
  if (!result) return
  drawCanvas2dTaskResult({ task, result, ...deps, contentCtx })
}

function drawCanvas2dTaskResult(options: {
  task: CompositeTask
  result: RenderedTaskResult
  getCurrentItem: FrameCompositingDeps['getCurrentItem']
  getEffectiveBlendMode: FrameCompositingDeps['getEffectiveBlendMode']
  contentCtx: OffscreenCanvasRenderingContext2D
  canvasPool: CanvasPool
  texturePool: GpuPipelineManager['texturePool']
}): void {
  const {
    task,
    result,
    getCurrentItem,
    getEffectiveBlendMode,
    contentCtx,
    canvasPool,
    texturePool,
  } = options
  if (!result.source) {
    if (result.gpuTexture) texturePool?.release(result.gpuTexture)
    return
  }

  const blendMode =
    task.type === 'item' ? getEffectiveBlendMode(getCurrentItem(task.item)) : undefined
  if (blendMode && blendMode !== 'normal') {
    contentCtx.globalCompositeOperation = getCompositeOperation(blendMode)
  }

  contentCtx.drawImage(result.source, 0, 0)

  if (blendMode && blendMode !== 'normal') {
    contentCtx.globalCompositeOperation = 'source-over'
  }

  for (const c of result.poolCanvases) canvasPool.release(c)
}

export type GpuFrameCompositingDeps = Pick<
  FrameCompositingDeps,
  | 'gpu'
  | 'canvasSettings'
  | 'renderTasks'
  | 'results'
  | 'activeMasks'
  | 'canvasPool'
  | 'getCurrentItem'
  | 'getEffectiveBlendMode'
  | 'applyTrackScopedMasks'
  | 'renderMasksToGpuTexture'
>

/**
 * Composites every task's result in z-order into a texture, for a frame composed
 * on the GPU, and submits the work. Results rendered on a 2D canvas are
 * uploaded first. Null when nothing was drawn. The texture is the compositor's
 * own and is overwritten by the next frame, so read it before compositing again.
 */
export function compositeFrameResultsToTexture(deps: GpuFrameCompositingDeps): GPUTexture | null {
  const { gpu, canvasSettings, results, canvasPool } = deps
  const compositor = gpu.compositor
  const maskManager = gpu.maskManager
  if (!compositor || !maskManager || !gpu.effects) {
    throw new Error('compositeFrameResultsToTexture before the GPU compositor was set up')
  }
  const device = gpu.effects.getDevice()
  const targets: CompositeLayerBuildTargets = {
    layers: [],
    layerTextures: [],
    layerMaskTextures: [],
    compositedResults: [],
  }
  try {
    buildCompositeLayers({ ...deps, device, texturePool: gpu.texturePool, maskManager, targets })
    if (targets.layers.length === 0) return null
    const encoder = device.createCommandEncoder({ label: 'gpu-frame-composite' })
    const composited = compositor.compositeToTexture(
      targets.layers,
      canvasSettings.width,
      canvasSettings.height,
      encoder,
    )
    device.queue.submit([encoder.finish()])
    return composited?.texture ?? null
  } finally {
    releaseCompositeResources({
      results,
      layerTextures: targets.layerTextures,
      layerMaskTextures: targets.layerMaskTextures,
      canvasPool,
      texturePool: gpu.texturePool,
    })
  }
}

/** A frame's layers composited: the canvas to draw, and the GPU composite it shows, if any. */
export interface FrameComposite {
  canvas: OffscreenCanvas
  /** The compositor's straight-alpha texture, overwritten by its next composite. */
  texture: GPUTexture | null
}

/**
 * Composites all per-task render results in z-order and returns the canvas to
 * blit to the output. Uses the WebGPU blend-mode compositor when available
 * (pixel-perfect blend modes), falling back to Canvas2D `globalCompositeOperation`
 * when the GPU target isn't usable for the frame. Manages pooled GPU-texture and
 * canvas lifetimes. Extracted verbatim from `renderFrame`.
 *
 * NOTE: the WebGPU path is not exercised by the jsdom test suite — verify export
 * and preview output visually after changing this function.
 */
export async function compositeFrameResults(deps: FrameCompositingDeps): Promise<FrameComposite> {
  const {
    useGpuCompositor,
    gpu,
    gpuCompositeOutput,
    canvasSettings,
    maskSettings,
    renderTasks,
    results,
    activeMasks,
    content,
    canvasPool,
    getCurrentItem,
    getEffectiveBlendMode,
    applyTrackScopedMasks,
    renderMasksToGpuTexture,
    renderTransitionFallbackCanvas,
    renderItemWithEffects,
  } = deps

  let finalCompositeSource: OffscreenCanvas
  let compositeTexture: GPUTexture | null = null

  // Composite all results in z-order (preserved by renderTasks ordering)
  if (useGpuCompositor && gpu.compositor && gpu.maskManager && gpuCompositeOutput) {
    // GPU compositing path — pixel-perfect blend modes via WebGPU
    const device = gpu.effects!.getDevice()
    const w = canvasSettings.width
    const h = canvasSettings.height
    const targets: CompositeLayerBuildTargets = {
      layers: [],
      layerTextures: [],
      layerMaskTextures: [],
      compositedResults: [],
    }

    try {
      buildCompositeLayers({
        renderTasks,
        results,
        activeMasks,
        canvasSettings,
        getCurrentItem,
        getEffectiveBlendMode,
        applyTrackScopedMasks,
        renderMasksToGpuTexture,
        device,
        texturePool: gpu.texturePool,
        maskManager: gpu.maskManager,
        targets,
      })
      compositeTexture = await compositeLayersToOutput({
        compositor: gpu.compositor,
        layers: targets.layers,
        w,
        h,
        outputCtx: gpuCompositeOutput.ctx,
      })

      if (compositeTexture) {
        // No wait for the queue: the caller's drawImage stalls for the GPU
        // itself, and awaiting onSubmittedWorkDone stalled every frame and
        // crossed a task boundary, where the browser may present and discard
        // the canvas's texture before Canvas2D reads it (see FrameRenderPass.run).
        // EmbeddableCut: a read-back canvas holds its pixels once read.
        const read = readGpuCanvas(gpuCompositeOutput.canvas)
        if (read) await read
        finalCompositeSource = gpuCompositeOutput.canvas
      } else {
        finalCompositeSource = content().canvas
        await drawCompositeFallbackLoop({
          compositedResults: targets.compositedResults,
          contentCtx: content().ctx,
          canvasPool,
          maskSettings,
          getCurrentItem,
          getEffectiveBlendMode,
          renderTransitionFallbackCanvas,
          renderItemWithEffects,
        })
      }
    } finally {
      releaseCompositeResources({
        results,
        layerTextures: targets.layerTextures,
        layerMaskTextures: targets.layerMaskTextures,
        canvasPool,
        texturePool: gpu.texturePool,
      })
    }
  } else {
    finalCompositeSource = content().canvas
    drawCanvas2dCompositeLoop({
      renderTasks,
      results,
      getCurrentItem,
      getEffectiveBlendMode,
      applyTrackScopedMasks,
      contentCtx: content().ctx,
      canvasPool,
      texturePool: gpu.texturePool,
    })
  }

  return { canvas: finalCompositeSource, texture: compositeTexture }
}

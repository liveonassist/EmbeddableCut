/**
 * Per-frame render pass for the composition renderer.
 *
 * `renderFrame`'s body lives here verbatim: the pass owns the per-frame flow
 * (cache probe, scene/mask resolution, GPU pipeline warm-up, task execution and
 * compositing) and reads renderer-lifetime dependencies through {@link FrameRenderDeps},
 * assembled once per renderer instead of closed over per call. The four bindings
 * the prewarm/cache paths also read or write are reached through `this.deps` so
 * there is exactly one storage location for them.
 *
 * Extracted from `client-render-engine.ts` per
 * `docs/render-frame-decomposition-plan.md` (Phase B).
 */

import type { MaskCanvasSettings, PreparedMask } from './canvas-masks'
import type { CanvasSettings, ItemRenderContext } from './canvas-item-renderer/types'
import type { GpuCompositeOutput, GpuPipelineManager } from './gpu-pipeline-manager'
import type { FrameCompositionScene } from '@/runtime/composition-runtime/utils/frame-scene'
import type { ScrubbingCache } from './deps/preview-contract'
import type { AdjustmentLayerWithTrackOrder } from './canvas-effects'
import type { ActiveTransition } from './canvas-transitions'
import type { ItemKeyframes } from '@/types/keyframe'
import type { ItemEffect } from '@/types/effects'
import type { ResolvedTransform } from '@/types/transform'
import type { ImageItem, LottieItem, TimelineItem, TimelineTrack } from '@/types/timeline'
import { createLogger } from '@/shared/logging/logger'
import { recordPreviewCompositionRender } from '@/shared/logging/preview-scrub-performance'
import { createFrameOcclusionTest } from './frame-occlusion'
import {
  renderMasksToGpuTexture as renderMasksToGpuTexturePure,
  applyTrackScopedMasks as applyTrackScopedMasksPure,
  type RenderedTaskResult,
} from './frame-mask-helpers'
import {
  prepareFrameItem,
  renderPreparedItem,
  renderTransitionFallbackCanvas as renderTransitionFallbackCanvasPure,
  renderItemWithEffects as renderItemWithEffectsPure,
  type FrameItemRenderDeps,
  type LayerRenderOptions,
  type PreparedFrameItem,
} from './frame-render-tasks'
import {
  compositeFrameResults,
  compositeFrameResultsToTexture,
  drawTaskResultToCanvas2d,
} from './frame-compositing'
import { OrderedCanvasLayers, runFrameTasks } from './frame-task-order'
import { LazyPooledCanvas, type CanvasPool } from './canvas-pool'
import { GpuLayerCache } from './gpu-layer-cache'
import { getCompositeOperation } from '@/types/blend-mode-css'
import { doesMaskAffectTrack } from '@/shared/utils/mask-scope'
import {
  hasCornerPin,
  resolveFrameRenderScene,
  type FrameRenderTask,
} from '@/runtime/renderer/deps/composition-runtime-contract'
import {
  renderItem,
  renderTransitionToGpuTexture,
  resolveCurrentDomVideo,
  resolveGpuTransitionId,
} from './canvas-item-renderer'
import { resolveFrameRenderOptimization } from './render-path-optimizer'
import { isAnimatedImage, shouldRenderResolvedItemAtFrame } from './render-engine-predicates'
import { getItemRenderTimelineSpan } from './render-span'

// ---------------------------------------------------------------------------
//
// Gated on `window.__SCRUB_PERF__ = true` (off by default -> zero overhead).
// When on, every `run()` records its wall-time + which path it took
// (cache-hit / direct / full) into `window.__scrubPerf` and emits a
// `scrub.renderFrame.<path>` User Timing measure so it shows up on the
// Performance panel's Timings track. Read with:
//   window.__scrubPerf            // raw ring buffer
//   - or record a Performance profile and look for `scrub.renderFrame.*`.

interface ScrubPerfSample {
  f: number
  path: 'cache-hit' | 'direct' | 'full' | 'aborted'
  ms: number
  planMs?: number
  taskMs?: number
  gpuWaitMs?: number
  compositeMs?: number
  finalizeMs?: number
  taskCount?: number
  transitionCount?: number
  composedOnGpu?: boolean
  slowTasks?: Array<{ id: string; kind: string; ms: number }>
}
type ScrubPerfGlobal = {
  __SCRUB_PERF__?: boolean
  __scrubPerf?: ScrubPerfSample[]
}

function scrubPerfStart(): number {
  return (globalThis as ScrubPerfGlobal).__SCRUB_PERF__ ||
    import.meta.env.DEV ||
    import.meta.env.MODE === 'perf'
    ? performance.now()
    : -1
}

function recordScrubPerf(
  frame: number,
  path: ScrubPerfSample['path'],
  startMs: number,
  details: Omit<ScrubPerfSample, 'f' | 'path' | 'ms'> = {},
): void {
  if (startMs < 0) return
  const w = globalThis as ScrubPerfGlobal
  const ms = Number((performance.now() - startMs).toFixed(2))
  recordPreviewCompositionRender({ frame, path, ms, ...details })
  const buffer = (w.__scrubPerf ??= [])
  buffer.push({ f: frame, path, ms, ...details })
  if (buffer.length > 3000) buffer.shift()
  try {
    performance.measure(`scrub.renderFrame.${path}`, { start: startMs })
  } catch {
    /* User Timing unavailable — ignore */
  }
}

/** A task this slow is listed in the scrub profile, and lets the next preview task start beside it. */
const SLOW_TASK_MS = 8

/** How many of a preview frame's tasks run at once when they are slow. */
const PREVIEW_MAX_CONCURRENT_TASKS = 3

function isAnimated(item: ImageItem, rctx: ItemRenderContext): boolean {
  return isAnimatedImage(item) || (rctx.gifFramesMap.get(item.id)?.frames.length ?? 0) > 0
}

/** Logger for this pass; the tag matches the renderer's so both share one channel. */
function getLog() {
  return createLogger('ClientRenderEngine')
}

/** Masks and scene resolved for one frame by the renderer's scene helper. */
export interface FrameSceneState {
  activeMasks: PreparedMask[]
  frameScene: FrameCompositionScene
}

/**
 * Renderer-lifetime dependencies of one frame render. Assembled once in
 * `createCompositionRenderer`; nothing here is per-frame state.
 */
export interface FrameRenderDeps {
  gpu: GpuPipelineManager
  canvasPool: CanvasPool
  canvasSettings: CanvasSettings
  maskSettings: MaskCanvasSettings
  itemRenderContext: ItemRenderContext
  adjustmentLayers: AdjustmentLayerWithTrackOrder[]
  lottieItems: LottieItem[]
  transitionTrackOrderById: Map<string, number>
  sortedTracks: TimelineTrack[]
  tracksTopToBottom: TimelineTrack[]
  visibleTrackIds: Set<string>
  setupGpuCompositor: (needs: { blendModes: boolean; gpuLayers: boolean }) => Promise<{
    useGpuCompositor: boolean
    gpuCompositeOutput: GpuCompositeOutput | null
  }>
  /**
   * The device a preview frame whose layers all reach the GPU composes on, or
   * null where preview frames don't compose there (software adapters).
   */
  previewGpuLayerDevice: () => GPUDevice | null
  /** Preview frames with layers that have no GPU effects may compose on the GPU too. */
  composeFramesOnGpu: boolean
  scrubbingCache: ScrubbingCache | null
  ctx: OffscreenCanvasRenderingContext2D
  canvas: OffscreenCanvas
  /** What `resolveCompositionRendererExecutionPolicy` resolved for this renderer. */
  renderMode: 'export' | 'preview'
  scrubbingFrameCacheActive: boolean
  lastRenderAborted: boolean
  activePreviewFramePending: boolean
  activePreviewFallbackUsed: boolean
  /** Caches the frame just drawn, from its GPU composite when it has one. */
  cacheRenderedFrame: (frame: number, composite?: GPUTexture | null) => void
  detectFrameGpuEffects: (frame: number, cutoffOrder: number | null) => boolean
  discardFrameResults: (results: Array<RenderedTaskResult | null>) => void
  ensureFrameGpuPipelines: (
    hasAnyGpuEffects: boolean,
    hasActiveTransitions: boolean,
  ) => Promise<void>
  ensureLottieOverridesFresh: () => Promise<void>
  lottieOverridesAreStale: () => boolean
  refreshFrameRenderContext: (frame: number) => void
  resolveFrameSceneState: (frame: number) => FrameSceneState
  /** Fills the 2D canvas with the background, once the frame is sure to be drawn. */
  paintBackground: () => void
  perfMarkIfEnabled: (enabledMs: number) => number
  getCurrentKeyframes: (itemId: string) => ItemKeyframes | undefined
  getCurrentItem: <TItem extends TimelineItem>(item: TItem) => TItem
  getPreviewTransformOverride:
    | ((itemId: string) => Partial<ResolvedTransform> | undefined)
    | undefined
  getPreviewEffectsOverride: ((itemId: string) => ItemEffect[] | undefined) | undefined
  getPreviewCornerPinOverride:
    | ((itemId: string) => TimelineItem['cornerPin'] | undefined)
    | undefined
  getLiveItemSnapshot: ((itemId: string) => TimelineItem | undefined) | undefined
}

export class FrameRenderPass {
  private layerCache: GpuLayerCache | null = null

  constructor(private readonly deps: FrameRenderDeps) {}

  dispose(): void {
    this.layerCache?.destroy()
    this.layerCache = null
  }

  private layerCacheOn(device: GPUDevice): GpuLayerCache {
    return (this.layerCache ??= new GpuLayerCache(device))
  }

  /** The key `layerCache` keeps `prepared` under, or null where it can't keep it. */
  private layerSignature(prepared: PreparedFrameItem, layerCache: GpuLayerCache): string | null {
    // A corner pin warps the item's masks with it on its canvas.
    if (hasCornerPin(prepared.item.cornerPin)) return null
    return layerCache.signatureOf(prepared, this.deps.getCurrentKeyframes(prepared.item.id))
  }

  /**
   * Renders an item as a texture for a frame composed on the GPU: a layer
   * kept from an earlier frame, media straight to the GPU where
   * `directMedia` allows, or a 2D drawing uploaded (and kept while it can't
   * change).
   */
  private async renderGpuLayer(
    prepared: PreparedFrameItem,
    signature: string | null,
    layerCache: GpuLayerCache,
    deps: FrameItemRenderDeps,
    directMedia: boolean,
  ): Promise<RenderedTaskResult | null> {
    const { item } = prepared
    const { gpu, itemRenderContext } = deps
    // Masks go to the compositor as textures, except under a corner pin,
    // which warps them with the item on its canvas.
    const bakeMasks = hasCornerPin(item.cornerPin)
    const cached = signature ? layerCache.get(item.id, signature) : null
    if (cached) return { gpuTexture: cached, retainTexture: true, poolCanvases: [] }

    const result = await renderPreparedItem(prepared, deps, {
      bakeMasks,
      gpuTexture: true,
      directMedia,
    })
    // An image that didn't load would be kept as whatever stood in for it.
    const loaded = item.type !== 'image' || itemRenderContext.imageElements.has(item.id)
    if (!signature || !loaded || !result || !layerCache.isSteady(item.id, signature)) {
      return result
    }
    if (result.gpuTexture) {
      const texture = layerCache.putTexture(item.id, signature, result.gpuTexture)
      if (!result.retainTexture) gpu.texturePool?.release(result.gpuTexture)
      return { gpuTexture: texture, retainTexture: true, poolCanvases: result.poolCanvases }
    }
    if (!result.source) return result
    return {
      gpuTexture: layerCache.put(item.id, signature, result.source),
      retainTexture: true,
      poolCanvases: result.poolCanvases,
    }
  }

  /**
   * Whether every layer of a preview frame reaches the GPU without an upload
   * the 2D path doesn't make. In Chrome on NVIDIA under Linux, uploading a 2D
   * canvas held the main thread 4 ms for a 1158x654 preview (9 ms at 1080p),
   * where drawing a WebGPU canvas into a 2D one took 0.2 ms: so a layer drawn
   * on a 2D canvas keeps the frame there unless its GPU effects upload it
   * anyway. With `composeFramesOnGpu`, layers without effects that need no
   * canvas count too: a current `<video>` frame, a loaded still, or a layer
   * `layerCache` keeps, which costs one upload unless it changed since the
   * last frame, as while it's dragged.
   */
  private layersReachGpu(
    frame: number,
    renderTasks: ReadonlyArray<FrameRenderTask<ActiveTransition>>,
    preparedItems: ReadonlyArray<PreparedFrameItem | null>,
    signatures: ReadonlyArray<string | null>,
    activeMasks: PreparedMask[],
    layerCache: GpuLayerCache,
  ): boolean {
    const { itemRenderContext, composeFramesOnGpu } = this.deps
    // A mask rasterizes on a 2D canvas, uploaded for every layer it masks.
    let reaches = activeMasks.length === 0
    for (const [index, task] of renderTasks.entries()) {
      // A transition renders from uploads on the 2D path too, unless only a
      // 2D canvas draws it: then only this path would upload it.
      if (task.type === 'transition') {
        if (!resolveGpuTransitionId(task.transition, itemRenderContext)) reaches = false
        continue
      }
      const { item, effects } = preparedItems[index]!
      if (effects.some((effect) => effect.effect.type !== 'gpu-effect')) reaches = false
      // An animated image draws its frame at the clip's time on a 2D canvas.
      if (item.type === 'image' && isAnimated(item, itemRenderContext)) reaches = false
      const signature = signatures[index] ?? null
      // Every frame notes its kept layers, so one changing is seen as such.
      const steady = signature !== null && layerCache.observe(item.id, signature)
      if (effects.length > 0) continue
      if (!composeFramesOnGpu) {
        reaches = false
      } else if (signature) {
        if (!steady) reaches = false
      } else if (item.type === 'video') {
        const span = getItemRenderTimelineSpan(item)
        if (!resolveCurrentDomVideo(item, span, frame, itemRenderContext, false)) reaches = false
      } else if (item.type !== 'image' || !itemRenderContext.imageElements.has(item.id)) {
        reaches = false
      }
    }
    return reaches
  }

  private planFrame(frame: number, { activeMasks, frameScene }: FrameSceneState) {
    const { activeTransitions, transitionClipIds } = frameScene.transitionFrameState
    const { transitionTrackOrderById, itemRenderContext, getCurrentItem } = this.deps
    const { renderTasks, occlusionCutoffOrder } = resolveFrameRenderScene<ActiveTransition>({
      tracksByOrderDesc: this.deps.sortedTracks,
      tracksByOrderAsc: this.deps.tracksTopToBottom,
      visibleTrackIds: this.deps.visibleTrackIds,
      activeTransitions,
      getTransitionTrackOrder: (activeTransition) =>
        transitionTrackOrderById.get(activeTransition.transition.id) ?? 0,
      disableOcclusion: activeMasks.length > 0,
      shouldRenderItem: (item) =>
        shouldRenderResolvedItemAtFrame(getCurrentItem(item), frame, transitionClipIds),
      addOccluder: createFrameOcclusionTest(frame, itemRenderContext),
    })
    const hasAnyGpuEffects = this.deps.detectFrameGpuEffects(frame, occlusionCutoffOrder)
    return { activeMasks, activeTransitions, renderTasks, occlusionCutoffOrder, hasAnyGpuEffects }
  }

  async run(frame: number): Promise<void> {
    const {
      gpu,
      canvasPool,
      canvasSettings,
      maskSettings,
      itemRenderContext,
      adjustmentLayers,
      lottieItems,
      sortedTracks,
      visibleTrackIds,
      setupGpuCompositor,
      previewGpuLayerDevice,
      composeFramesOnGpu,
      scrubbingCache,
      ctx,
      canvas,
      renderMode,
      cacheRenderedFrame,
      discardFrameResults,
      ensureFrameGpuPipelines,
      ensureLottieOverridesFresh,
      lottieOverridesAreStale,
      refreshFrameRenderContext,
      resolveFrameSceneState,
      paintBackground,
      perfMarkIfEnabled,
      getCurrentKeyframes,
      getCurrentItem,
      getPreviewTransformOverride,
      getPreviewEffectsOverride,
      getPreviewCornerPinOverride,
      getLiveItemSnapshot,
    } = this.deps

    const scrubPerfStartMs = scrubPerfStart()
    this.deps.lastRenderAborted = false
    this.deps.activePreviewFramePending = false
    this.deps.activePreviewFallbackUsed = false
    itemRenderContext.previewRootTimelineFrame = frame
    const isSupersededActivePreviewFrame = () =>
      renderMode === 'preview' && itemRenderContext.isActivePreviewFrameSuperseded?.(frame) === true
    const abortActivePreviewRender = () => {
      if (!this.deps.lastRenderAborted) {
        recordScrubPerf(frame, 'aborted', scrubPerfStartMs)
      }
      this.deps.lastRenderAborted = true
    }
    const runRenderFramePrologue = async (): Promise<boolean> => {
      if (isSupersededActivePreviewFrame()) {
        abortActivePreviewRender()
        return false
      }
      if (
        itemRenderContext.isActivePreviewFrameCurrent?.(frame) &&
        itemRenderContext.isActivePreviewFrameDecodeReady?.(frame) === false
      ) {
        abortActivePreviewRender()
        return false
      }
      // 3-tier cache lookup (preview only)
      // Tier 1 (GPU texture) → Tier 3 (RAM ImageBitmap) → miss → full render
      if (
        scrubbingCache &&
        this.deps.scrubbingFrameCacheActive &&
        (await scrubbingCache.drawFrame(frame, (cached) => {
          ctx.clearRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(cached, 0, 0)
        }))
      ) {
        recordScrubPerf(frame, 'cache-hit', scrubPerfStartMs)
        return false
      }
      return true
    }
    if (!(await runRenderFramePrologue())) return

    refreshFrameRenderContext(frame)

    // Rebuild any Lottie whose text/color overrides changed since preload, so
    // live recolor/text edits show up. The sync guard keeps this ~free on the
    // hot path — the await only runs the frame after an override edit.
    if (renderMode === 'preview' && lottieItems.length > 0 && lottieOverridesAreStale()) {
      await ensureLottieOverridesFresh()
      if (isSupersededActivePreviewFrame()) {
        abortActivePreviewRender()
        return
      }
    }

    const { activeMasks, activeTransitions, renderTasks, occlusionCutoffOrder, hasAnyGpuEffects } =
      this.planFrame(frame, resolveFrameSceneState(frame))
    await ensureFrameGpuPipelines(hasAnyGpuEffects, activeTransitions.length > 0)
    if (isSupersededActivePreviewFrame()) {
      abortActivePreviewRender()
      return
    }

    /**
     * Render a single item with effects. Returns the canvas to composite
     * (and canvases to release) for deferred compositing, or composites
     * immediately in export mode.
     */
    const itemRenderDeps: FrameItemRenderDeps = {
      frame,
      canvasSettings,
      maskSettings,
      renderMode,
      activeMasks,
      adjustmentLayers,
      gpu,
      itemRenderContext,
      canvasPool,
      getCurrentItem,
      getCurrentKeyframes,
      getPreviewTransformOverride,
      getPreviewCornerPinOverride,
      getPreviewEffectsOverride,
      getLiveItemSnapshot,
    }
    const renderItemWithEffects = (
      baseItem: TimelineItem,
      trackOrder: number,
      options: LayerRenderOptions,
    ): Promise<RenderedTaskResult> =>
      renderItemWithEffectsPure(baseItem, trackOrder, itemRenderDeps, options)

    const getEffectiveBlendMode = (item: TimelineItem): TimelineItem['blendMode'] => {
      const blendMode = item.blendMode
      if (!blendMode || blendMode === 'normal') return blendMode
      return blendMode
    }

    const { shouldDirectRenderSingleTask, shouldUseDeferredGpuBatch } =
      resolveFrameRenderOptimization({
        activeMaskCount: activeMasks.length,
        activeTransitionCount: activeTransitions.length,
        hasGpuEffects: hasAnyGpuEffects,
        renderTaskCount: renderTasks.length,
      })
    const hasNonNormalBlendItem = (t: (typeof renderTasks)[number]): boolean => {
      if (t.type !== 'item') return false
      const item = getCurrentItem(t.item)
      const blendMode = getEffectiveBlendMode(item)
      return Boolean(blendMode && blendMode !== 'normal')
    }
    const hasNonNormalBlend = renderTasks.some((t) => hasNonNormalBlendItem(t))
    const preparedItems = renderTasks.map((task) =>
      task.type === 'item' ? prepareFrameItem(task.item, task.trackOrder, itemRenderDeps) : null,
    )
    // A preview frame that needs the GPU composes there when its layers all
    // reach it without uploads the 2D path doesn't make. Its layers are then
    // kept while they can't change, and media goes to the GPU directly.
    const gpuLayerDevice =
      renderMode === 'preview' &&
      renderTasks.length > 0 &&
      (hasAnyGpuEffects || activeTransitions.length > 0 || hasNonNormalBlend)
        ? previewGpuLayerDevice()
        : null
    const layerCache = gpuLayerDevice ? this.layerCacheOn(gpuLayerDevice) : null
    const layerSignatures = layerCache
      ? preparedItems.map((prepared) => prepared && this.layerSignature(prepared, layerCache))
      : []
    const composesLayersOnGpu =
      layerCache !== null &&
      this.layersReachGpu(
        frame,
        renderTasks,
        preparedItems,
        layerSignatures,
        activeMasks,
        layerCache,
      )
    const { useGpuCompositor, gpuCompositeOutput } = await setupGpuCompositor({
      blendModes: hasNonNormalBlend,
      gpuLayers: composesLayersOnGpu,
    })
    // Preview layers stay textures through their effects when the frame
    // composes on the GPU. Export's 2D path keeps drawing them on canvases:
    // it's what `composeOn: 'canvas'` and the GPU frame contract compare against.
    const preferGpuTextureOutput = useGpuCompositor && renderMode === 'preview'
    const gpuLayers = preferGpuTextureOutput ? layerCache : null
    if (shouldUseDeferredGpuBatch && itemRenderContext.gpuPipeline) {
      itemRenderContext.gpuPipeline.beginBatch()
    }

    const tryRenderDirectSingleTask = async (): Promise<boolean> => {
      if (!shouldDirectRenderSingleTask) return false
      if (isSupersededActivePreviewFrame()) {
        abortActivePreviewRender()
        return true
      }
      const prepared = preparedItems[0]
      const result = prepared
        ? await renderPreparedItem(prepared, itemRenderDeps, {
            bakeMasks: true,
            gpuTexture: false,
            directMedia: false,
          })
        : null

      if (isSupersededActivePreviewFrame() || this.deps.activePreviewFramePending) {
        discardFrameResults([result])
        abortActivePreviewRender()
        return true
      }

      paintBackground()
      if (result?.source && prepared) {
        const blendMode = getEffectiveBlendMode(prepared.item)
        if (blendMode && blendMode !== 'normal') {
          ctx.globalCompositeOperation = getCompositeOperation(blendMode)
        }
        ctx.drawImage(result.source, 0, 0)
        ctx.globalCompositeOperation = 'source-over'
      }
      discardFrameResults([result])
      this.layerCache?.endFrame()
      itemRenderContext.gpuMediaUploads?.endFrame()
      cacheRenderedFrame(frame)
      recordScrubPerf(frame, 'direct', scrubPerfStartMs)
      return true
    }
    if (await tryRenderDirectSingleTask()) return

    const scrubPerfTaskStartMs = perfMarkIfEnabled(scrubPerfStartMs)
    let scrubPerfTaskEndMs = scrubPerfTaskStartMs
    let scrubPerfGpuWaitEndMs = scrubPerfTaskStartMs
    let scrubPerfCompositeEndMs = scrubPerfTaskStartMs

    // Render tracks in order (bottom to top), with transitions at their track position
    // Track order: higher values render first (behind), lower values render last (on top)
    let skippedTracks = 0
    let compositeTexture: GPUTexture | null = null

    const scrubSlowTasks: Array<{ id: string; kind: string; ms: number }> = []
    {
      if (occlusionCutoffOrder !== null) {
        skippedTracks = sortedTracks.filter(
          (track) => visibleTrackIds.has(track.id) && (track.order ?? 0) > occlusionCutoffOrder,
        ).length
      }

      const renderMasksToGpuTexture = (masks: PreparedMask[]) =>
        renderMasksToGpuTexturePure(masks, { gpu, canvasSettings, maskSettings })

      const renderTransitionFallbackCanvas = (
        task: Extract<(typeof renderTasks)[number], { type: 'transition' }>,
      ): Promise<RenderedTaskResult> =>
        renderTransitionFallbackCanvasPure(task, {
          frame,
          activeMasks,
          itemRenderContext,
          canvasPool,
        })

      const applyTrackScopedMasks = (
        result: RenderedTaskResult | null,
        trackOrder: number,
        skipMasks: boolean,
      ): RenderedTaskResult | null =>
        applyTrackScopedMasksPure(result, trackOrder, skipMasks, {
          activeMasks,
          canvasPool,
          maskSettings,
        })

      // A preview frame that composes on a 2D canvas draws its layers into one
      // canvas in z-order as they finish; a layer with no effects or masks
      // whose layers below are in draws itself there, without a canvas of its own.
      const content = new LazyPooledCanvas(canvasPool)
      const layers =
        renderMode === 'preview' && !useGpuCompositor
          ? new OrderedCanvasLayers<RenderedTaskResult>(
              content,
              (index, result, layerCtx) =>
                drawTaskResultToCanvas2d(
                  renderTasks[index]!,
                  result,
                  {
                    getCurrentItem,
                    getEffectiveBlendMode,
                    applyTrackScopedMasks,
                    canvasPool,
                    texturePool: gpu.texturePool,
                  },
                  layerCtx,
                ),
              (result) => discardFrameResults([result]),
            )
          : null

      const renderTask = async (
        task: (typeof renderTasks)[number],
        index: number,
      ): Promise<RenderedTaskResult | null> => {
        if (task.type === 'item') {
          const prepared = preparedItems[index]!
          if (
            layers?.isNext(index) &&
            prepared.effects.length === 0 &&
            prepared.masks.length === 0 &&
            (getEffectiveBlendMode(prepared.item) ?? 'normal') === 'normal'
          ) {
            await renderItem(
              layers.context(),
              prepared.item,
              prepared.transform,
              frame,
              itemRenderContext,
            )
            return null
          }
          // The GPU draws transformed media's edges unlike a 2D canvas, as
          // export's GPU frames do, so plain preview frames send it there
          // only when they may compose there too.
          if (gpuLayers) {
            return this.renderGpuLayer(
              prepared,
              layerSignatures[index] ?? null,
              gpuLayers,
              itemRenderDeps,
              composeFramesOnGpu,
            )
          }
          const canSeparateMasks =
            useGpuCompositor && gpu.texturePool && !hasCornerPin(prepared.item.cornerPin)
          // Media goes to the GPU through the 2D path in preview, which has the
          // worker's decoded frames, held frames and cancellation.
          return renderPreparedItem(prepared, itemRenderDeps, {
            bakeMasks: !canSeparateMasks,
            gpuTexture: preferGpuTextureOutput,
            directMedia: false,
          })
        }
        const transitionMasks = activeMasks.filter((mask) =>
          doesMaskAffectTrack(mask.trackOrder, task.trackOrder),
        )
        if (
          useGpuCompositor &&
          gpu.texturePool &&
          transitionMasks.length === 0 &&
          itemRenderContext.gpuTransitionPipeline
        ) {
          const transitionTexture = gpu.texturePool.acquire(
            canvasSettings.width,
            canvasSettings.height,
          )
          const renderedToTexture = await renderTransitionToGpuTexture(
            transitionTexture,
            task.transition,
            frame,
            itemRenderContext,
            task.trackOrder,
            gpu.texturePool,
          )
          if (renderedToTexture) {
            return {
              gpuTexture: transitionTexture,
              poolCanvases: [],
            } satisfies RenderedTaskResult
          }
          gpu.texturePool.release(transitionTexture)
        }
        // Transitions: render to a dedicated canvas
        return renderTransitionFallbackCanvas(task)
      }

      const results: Array<RenderedTaskResult | null> = Array(renderTasks.length).fill(null)
      const runTask = async (index: number): Promise<void> => {
        const task = renderTasks[index]!
        const taskStartMs = perfMarkIfEnabled(scrubPerfStartMs)
        try {
          const result = await renderTask(task, index)
          if (layers) layers.finish(index, result)
          else results[index] = result
        } finally {
          if (taskStartMs >= 0) {
            const taskMs = performance.now() - taskStartMs
            if (taskMs >= SLOW_TASK_MS) {
              const currentItem = task.type === 'item' ? getCurrentItem(task.item) : null
              scrubSlowTasks.push({
                id:
                  currentItem?.id ??
                  (task.type === 'transition' ? task.transition.transition.id : 'unknown'),
                kind: currentItem?.type ?? task.type,
                ms: Number(taskMs.toFixed(2)),
              })
            }
          }
        }
      }

      let stopped = false
      try {
        try {
          // Export renders every task at once. A preview frame renders them one
          // at a time, unless one is slow (a cold decode): then the next starts
          // beside it, up to a few, so its decodes overlap. Transitions keep
          // their frame to themselves: a participant flags the shared render
          // context while it draws.
          stopped = await runFrameTasks(
            renderTasks.length,
            renderMode === 'preview'
              ? {
                  maxConcurrent: activeTransitions.length === 0 ? PREVIEW_MAX_CONCURRENT_TASKS : 1,
                  staggerMs: SLOW_TASK_MS,
                  shouldStop: isSupersededActivePreviewFrame,
                }
              : { maxConcurrent: renderTasks.length, staggerMs: 0, shouldStop: () => false },
            runTask,
          )
          scrubPerfTaskEndMs = perfMarkIfEnabled(scrubPerfStartMs)
        } finally {
          // End GPU pool mode before compositing, even if one task fails.
          if (shouldUseDeferredGpuBatch && itemRenderContext.gpuPipeline) {
            itemRenderContext.gpuPipeline.endBatch()
          }
        }

        // A frame that stopped launching layers when it was superseded is
        // incomplete, even if the pointer has come back to it since.
        if (stopped || isSupersededActivePreviewFrame() || this.deps.activePreviewFramePending) {
          discardFrameResults(results)
          layers?.discard()
          abortActivePreviewRender()
          return
        }

        // Consume pooled WebGPU canvases synchronously below. Awaiting the queue
        // here crosses a task boundary, allowing the browser to present and
        // discard a GPUCanvasContext texture before Canvas2D reads it. The first
        // drawImage performs the required GPU stall and preserves heavy effect
        // stacks without intermittent black frames.
        scrubPerfGpuWaitEndMs = perfMarkIfEnabled(scrubPerfStartMs)

        const composite = layers
          ? { canvas: content.peek(), texture: null }
          : await compositeFrameResults({
              useGpuCompositor,
              gpu,
              gpuCompositeOutput,
              canvasSettings,
              maskSettings,
              renderTasks,
              results,
              activeMasks,
              content: () => content.get(),
              canvasPool,
              getCurrentItem,
              getEffectiveBlendMode,
              applyTrackScopedMasks,
              renderMasksToGpuTexture,
              renderTransitionFallbackCanvas,
              renderItemWithEffects,
            })
        compositeTexture = composite.texture
        scrubPerfCompositeEndMs = perfMarkIfEnabled(scrubPerfStartMs)

        paintBackground()
        if (composite.canvas) ctx.drawImage(composite.canvas, 0, 0)
      } finally {
        layers?.discard()
        content.release()
        // Frames on the 2D canvas end one too, so the layers and stills they don't show go.
        this.layerCache?.endFrame()
        itemRenderContext.gpuMediaUploads?.endFrame()
      }
    }

    // Log occlusion culling stats periodically (only in development)
    if (import.meta.env.DEV && skippedTracks > 0 && frame % 30 === 0) {
      getLog().debug(`Occlusion culling: skipped ${skippedTracks} tracks at frame ${frame}`)
    }

    cacheRenderedFrame(frame, compositeTexture)
    const recordFullFramePerf = (): void => {
      if (scrubPerfStartMs < 0) return
      const scrubPerfEndMs = performance.now()
      recordScrubPerf(frame, 'full', scrubPerfStartMs, {
        planMs: Number((scrubPerfTaskStartMs - scrubPerfStartMs).toFixed(2)),
        taskMs: Number((scrubPerfTaskEndMs - scrubPerfTaskStartMs).toFixed(2)),
        gpuWaitMs: Number((scrubPerfGpuWaitEndMs - scrubPerfTaskEndMs).toFixed(2)),
        compositeMs: Number((scrubPerfCompositeEndMs - scrubPerfGpuWaitEndMs).toFixed(2)),
        finalizeMs: Number((scrubPerfEndMs - scrubPerfCompositeEndMs).toFixed(2)),
        taskCount: renderTasks.length,
        transitionCount: activeTransitions.length,
        composedOnGpu: useGpuCompositor || undefined,
        slowTasks: scrubSlowTasks.length > 0 ? scrubSlowTasks : undefined,
      })
    }
    recordFullFramePerf()
  }

  /**
   * Renders `frame` entirely on the GPU and returns its composite: straight
   * alpha, at the canvas size, without the background; null when nothing is on
   * it. Video and images go to textures directly, effects and transitions run
   * texture to texture, and anything else is drawn on a 2D canvas and uploaded.
   * The work is submitted when this resolves; the texture is the compositor's
   * and is reused by the next frame.
   */
  async runGpu(frame: number): Promise<GPUTexture | null> {
    const {
      gpu,
      canvasPool,
      canvasSettings,
      maskSettings,
      itemRenderContext,
      adjustmentLayers,
      renderMode,
      ensureFrameGpuPipelines,
      refreshFrameRenderContext,
      resolveFrameSceneState,
      getCurrentKeyframes,
      getCurrentItem,
      getPreviewEffectsOverride,
      getLiveItemSnapshot,
    } = this.deps

    itemRenderContext.previewRootTimelineFrame = frame
    refreshFrameRenderContext(frame)
    const { activeMasks, activeTransitions, renderTasks, hasAnyGpuEffects } = this.planFrame(
      frame,
      resolveFrameSceneState(frame),
    )
    // A compound clip's children composite with the pipelines a transition's sides do.
    const hasCompounds = renderTasks.some(
      (task) => task.type === 'item' && task.item.type === 'composition',
    )
    await ensureFrameGpuPipelines(hasAnyGpuEffects, activeTransitions.length > 0 || hasCompounds)

    const itemRenderDeps: FrameItemRenderDeps = {
      frame,
      canvasSettings,
      maskSettings,
      renderMode,
      activeMasks,
      adjustmentLayers,
      gpu,
      itemRenderContext,
      canvasPool,
      getCurrentItem,
      getCurrentKeyframes,
      getPreviewTransformOverride: undefined,
      getPreviewCornerPinOverride: undefined,
      getPreviewEffectsOverride,
      getLiveItemSnapshot,
    }
    if (renderTasks.length === 0) {
      this.layerCache?.endFrame()
      return null
    }

    const layerCache = this.layerCacheOn(itemRenderContext.gpuPipeline!.getDevice())
    const renderTask = async (
      task: (typeof renderTasks)[number],
    ): Promise<RenderedTaskResult | null> => {
      if (task.type === 'item') {
        const prepared = prepareFrameItem(task.item, task.trackOrder, itemRenderDeps)
        return this.renderGpuLayer(
          prepared,
          this.layerSignature(prepared, layerCache),
          layerCache,
          itemRenderDeps,
          true,
        )
      }
      const masked = activeMasks.some((mask) =>
        doesMaskAffectTrack(mask.trackOrder, task.trackOrder),
      )
      if (!masked && gpu.texturePool && itemRenderContext.gpuTransitionPipeline) {
        const texture = gpu.texturePool.acquire(canvasSettings.width, canvasSettings.height)
        if (
          await renderTransitionToGpuTexture(
            texture,
            task.transition,
            frame,
            itemRenderContext,
            task.trackOrder,
            gpu.texturePool,
          )
        ) {
          return { gpuTexture: texture, poolCanvases: [] }
        }
        gpu.texturePool.release(texture)
      }
      return renderTransitionFallbackCanvasPure(task, {
        frame,
        activeMasks,
        itemRenderContext,
        canvasPool,
      })
    }

    const batch = hasAnyGpuEffects && itemRenderContext.gpuPipeline
    if (batch) itemRenderContext.gpuPipeline!.beginBatch()
    let results: Array<RenderedTaskResult | null>
    try {
      results = await Promise.all(renderTasks.map(renderTask))
    } finally {
      if (batch) itemRenderContext.gpuPipeline!.endBatch()
    }

    const composite = compositeFrameResultsToTexture({
      gpu,
      canvasSettings,
      renderTasks,
      results,
      activeMasks,
      canvasPool,
      getCurrentItem,
      getEffectiveBlendMode: (item) => item.blendMode,
      applyTrackScopedMasks: (result, trackOrder, skipMasks) =>
        applyTrackScopedMasksPure(result, trackOrder, skipMasks, {
          activeMasks,
          canvasPool,
          maskSettings,
        }),
      renderMasksToGpuTexture: (masks) =>
        renderMasksToGpuTexturePure(masks, { gpu, canvasSettings, maskSettings }),
    })
    layerCache.endFrame()
    return composite
  }
}

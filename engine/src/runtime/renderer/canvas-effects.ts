/**
 * Canvas Effects Rendering System
 *
 * Applies GPU shader effects to canvas items for client-side export.
 */

import type { ItemKeyframes } from '@/types/keyframe'
import type { ItemEffect, GpuEffect } from '@/types/effects'
import type { AdjustmentItem, TimelineItem } from '@/types/timeline'
import { createLogger } from '@/shared/logging/logger'
import type { EffectsPipeline, GpuEffectInstance } from '@/infrastructure/gpu-effects'
import { paintFrameBlurred } from '@/infrastructure/browser/canvas-blur'
import { applyMasks, type MaskCanvasSettings } from './canvas-masks'
import type { CanvasPool } from './canvas-pool'
import { resolveAnimatedColorEffects } from '@/runtime/renderer/deps/keyframes-contract'
import {
  drawGpuOutput,
  gpuReadbackActive,
  readGpuCanvas,
} from '@/infrastructure/gpu-shared/gpu-readback'

const log = createLogger('CanvasEffects')

/**
 * Adjustment layer with its track order for scope calculation
 */
export interface AdjustmentLayerWithTrackOrder {
  layer: AdjustmentItem
  trackOrder: number
}

/**
 * Applies any track-scoped shape masks to the source canvas before running the
 * effect stack. The caller can still apply a final post-effect mask pass during
 * compositing so effect bleed is trimmed to the same shape.
 */
export async function renderEffectsFromMaskedSource(
  canvasPool: Pick<CanvasPool, 'acquire' | 'width' | 'height'>,
  sourceCanvas: OffscreenCanvas,
  effects: ItemEffect[],
  masks: EffectSourceMask[],
  frame: number,
  canvas: EffectCanvasSettings & MaskCanvasSettings,
  gpuPipeline?: EffectsPipeline | null,
): Promise<{ source: OffscreenCanvas; poolCanvases: OffscreenCanvas[] }> {
  const poolCanvases: OffscreenCanvas[] = []
  let effectSource = sourceCanvas

  if (masks.length > 0) {
    const { canvas: maskedSourceCanvas, ctx: maskedSourceCtx } = canvasPool.acquire()
    applyMasks(maskedSourceCtx, sourceCanvas, masks, canvas)
    effectSource = maskedSourceCanvas
    poolCanvases.push(maskedSourceCanvas)
  }

  if (effects.length === 0) {
    return { source: effectSource, poolCanvases }
  }

  // EmbeddableCut: a batching pipeline hands back its own output canvas, so
  // copying the source into a canvas of ours first is a wasted full-frame
  // blit, and so is clearing one. The upload snapshots the source, so the
  // caller may reuse it at once. A source of another size still goes through
  // the copy, which pads or crops it.
  if (
    gpuPipeline?.isBatching() &&
    effectSource.width === canvasPool.width &&
    effectSource.height === canvasPool.height
  ) {
    const gpuInstances = getGpuEffectInstances(effects, frame / canvas.fps)
    if (gpuInstances.length > 0) {
      try {
        const result = gpuPipeline.applyEffectsToCanvas(effectSource, gpuInstances)
        if (result) {
          // EmbeddableCut: a read-back canvas holds its pixels once read.
          const read = readGpuCanvas(result)
          if (read) await read
          return { source: result, poolCanvases }
        }
      } catch (error) {
        log.warn('GPU effects zero-copy path failed, skipping', error)
      }
    }
    const { canvas: effectCanvas, ctx: effectCtx } = canvasPool.acquire()
    poolCanvases.push(effectCanvas)
    effectCtx.drawImage(effectSource, 0, 0)
    return { source: effectCanvas, poolCanvases }
  }

  const { canvas: effectCanvas, ctx: effectCtx } = canvasPool.acquire()
  const deferredGpuCanvas = await applyAllEffectsAsync(
    effectCtx,
    effectSource,
    effects,
    frame,
    canvas,
    gpuPipeline,
  )
  poolCanvases.push(effectCanvas)
  const read = deferredGpuCanvas && readGpuCanvas(deferredGpuCanvas)
  if (read) await read

  return {
    source: deferredGpuCanvas ?? effectCanvas,
    poolCanvases,
  }
}

/**
 * Canvas settings for effect rendering
 */
interface EffectCanvasSettings {
  fps: number
  width: number
  height: number
}

export interface EffectSourceMask {
  path?: Path2D
  bitmapMask?: OffscreenCanvas
  inverted: boolean
  feather: number
  opacity: number
  maskType: 'clip' | 'alpha'
  trackOrder?: number
}

// ============================================================================
// GPU Effects
// ============================================================================

/**
 * Get GPU effects from an effects array and convert to GpuEffectInstance format.
 */
export function getGpuEffectInstances(
  effects: ItemEffect[],
  timelineTimeSeconds = 0,
): GpuEffectInstance[] {
  return effects
    .filter((e) => e.enabled && e.effect.type === 'gpu-effect')
    .map((e) => {
      const gpuEffect = e.effect as GpuEffect
      return {
        timelineTimeSeconds,
        id: e.id,
        type: gpuEffect.gpuEffectType,
        name: gpuEffect.gpuEffectType,
        enabled: true,
        params: { ...gpuEffect.params },
      }
    })
}

/**
 * Apply GPU effects to canvas via the EffectsPipeline.
 * Uses zero-copy canvas→GPU path (copyExternalImageToTexture) with GPU-rendered
 * output canvas.
 *
 * In pool mode (pipeline.isBatching()): returns the GPU output canvas without
 * drawing back. GPU work is submitted but the caller should defer compositing
 * to allow GPU pipelining across items. The first drawImage stalls, subsequent
 * ones are free.
 *
 * Outside pool mode: draws result back to ctx immediately.
 *
 * Returns the GPU output canvas if pooling (for deferred compositing), null otherwise.
 */
function applyGpuEffects(
  ctx: OffscreenCanvasRenderingContext2D,
  canvas: EffectCanvasSettings,
  gpuInstances: GpuEffectInstance[],
  pipeline: EffectsPipeline,
): OffscreenCanvas | null {
  if (gpuInstances.length === 0) return null

  try {
    const result = pipeline.applyEffectsToCanvas(ctx.canvas as OffscreenCanvas, gpuInstances)
    if (result) {
      if (pipeline.isBatching()) {
        // Pool mode: return GPU canvas for deferred compositing.
        // GPU work is submitted — defer drawImage to allow pipelining.
        return result
      }
      // Non-pool: draw back immediately
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(result, 0, 0)
      return null
    }
  } catch (error) {
    log.warn('GPU effects zero-copy path failed, skipping', error)
  }
  return null
}

// ============================================================================
// Adjustment Layer Effects
// ============================================================================

/**
 * Get effects from adjustment layers that affect a specific item.
 * An adjustment layer affects an item if:
 * 1. The adjustment layer's track order < item's track order (adjustment is visually ABOVE)
 * 2. The adjustment layer is active at the current frame
 *
 * @param itemTrackOrder - The item's track order
 * @param adjustmentLayers - All adjustment layers with their track orders
 * @param frame - Current frame number
 * @returns Combined effects from all affecting adjustment layers
 */
export function getAdjustmentLayerEffects(
  itemTrackOrder: number,
  adjustmentLayers: AdjustmentLayerWithTrackOrder[],
  frame: number,
  getPreviewEffectsOverride?: (itemId: string) => ItemEffect[] | undefined,
  getLiveItemSnapshot?: (itemId: string) => TimelineItem | undefined,
  getCurrentKeyframes?: (itemId: string) => ItemKeyframes | undefined,
): ItemEffect[] {
  if (adjustmentLayers.length === 0) return []

  return adjustmentLayers
    .map(({ layer, trackOrder }) => {
      const liveLayer = getLiveItemSnapshot?.(layer.id)
      return {
        layer: liveLayer?.type === 'adjustment' ? liveLayer : layer,
        trackOrder,
      }
    })
    .filter(({ layer, trackOrder }) => {
      // Item must be BEHIND the adjustment (higher track order = lower zIndex)
      if (itemTrackOrder <= trackOrder) return false
      // Adjustment must be active at current frame
      return frame >= layer.from && frame < layer.from + layer.durationInFrames
    })
    .sort((a, b) => a.trackOrder - b.trackOrder) // Apply in track order
    .flatMap(({ layer }) => {
      const effectiveEffects = getPreviewEffectsOverride?.(layer.id) ?? layer.effects
      const animatedEffects = resolveAnimatedColorEffects(
        effectiveEffects,
        getCurrentKeyframes?.(layer.id),
        frame - layer.from,
      )
      return animatedEffects?.filter((e) => e.enabled) ?? []
    })
}

/**
 * Combine item's own effects with adjustment layer effects.
 * Adjustment effects are applied first, then item effects.
 */
export function combineEffects(
  itemEffects: ItemEffect[] | undefined,
  adjustmentEffects: ItemEffect[],
): ItemEffect[] {
  const combined = [...adjustmentEffects]
  if (itemEffects) {
    combined.push(...itemEffects.filter((e) => e.enabled))
  }
  return combined
}

export function needsWebGpu(effect: ItemEffect): boolean {
  return effect.enabled && effect.effect.gpuEffectType !== 'gpu-gaussian-blur'
}

// Consecutive Gaussian passes add their variances. The shader's radius spans three sigma.
function canvasBlurSigma(effects: ItemEffect[]): number {
  let variance = 0
  for (const { enabled, effect } of effects) {
    if (!enabled || effect.gpuEffectType !== 'gpu-gaussian-blur') continue
    const radius = Number(effect.params.radius ?? 10)
    if (radius >= 0.5 && Number.isFinite(radius)) variance += (radius / 3) ** 2
  }
  return Math.sqrt(variance)
}

// ============================================================================
// Main Effect Application
// ============================================================================

/**
 * Apply all effects to a canvas item.
 * This is the main entry point for effect processing.
 *
 * Returns a GPU output canvas if the pipeline is batching and GPU effects
 * were applied — the caller must defer compositing until after endBatch().
 * Returns null otherwise (result is already in ctx).
 *
 * @param ctx - Canvas context where item has been drawn
 * @param sourceCanvas - Offscreen canvas containing the item content
 * @param effects - Combined effects to apply
 * @param frame - Current frame number
 * @param canvas - Canvas dimensions
 */
function applyAllEffects(
  ctx: OffscreenCanvasRenderingContext2D,
  sourceCanvas: OffscreenCanvas,
  effects: ItemEffect[],
  frame: number,
  canvas: EffectCanvasSettings,
  gpuPipeline?: EffectsPipeline | null,
): OffscreenCanvas | null {
  if (effects.length === 0) {
    // No effects - just draw source
    ctx.drawImage(sourceCanvas, 0, 0)
    return null
  }

  if (!gpuPipeline) {
    const sigma = canvasBlurSigma(effects)
    if (sigma > 0) paintFrameBlurred(ctx, sigma, (target) => target.drawImage(sourceCanvas, 0, 0))
    else ctx.drawImage(sourceCanvas, 0, 0)
    return null
  }

  ctx.drawImage(sourceCanvas, 0, 0)

  // Apply GPU shader effects (zero-copy canvas→GPU→canvas path)
  const gpuInstances = getGpuEffectInstances(effects, frame / canvas.fps)
  if (gpuInstances.length > 0) {
    const deferredCanvas = applyGpuEffects(ctx, canvas, gpuInstances, gpuPipeline)
    if (deferredCanvas) return deferredCanvas
  }

  return null
}

/**
 * Async version of applyAllEffects that properly awaits GPU effects.
 * Use this in export pipelines where async is supported.
 *
 * Returns a GPU output canvas if the pipeline is batching and GPU effects
 * were applied (for deferred compositing). Returns null otherwise.
 */
async function applyAllEffectsAsync(
  ctx: OffscreenCanvasRenderingContext2D,
  sourceCanvas: OffscreenCanvas,
  effects: ItemEffect[],
  frame: number,
  canvas: EffectCanvasSettings,
  gpuPipeline?: EffectsPipeline | null,
): Promise<OffscreenCanvas | null> {
  // EmbeddableCut: outside a batch the result is drawn straight back, which
  // with readback has to wait for the read.
  if (gpuPipeline && !gpuPipeline.isBatching() && gpuReadbackActive()) {
    ctx.drawImage(sourceCanvas, 0, 0)
    const gpuInstances = getGpuEffectInstances(effects, frame / canvas.fps)
    if (gpuInstances.length === 0) return null
    try {
      await drawGpuOutput(
        gpuPipeline,
        () => gpuPipeline.applyEffectsToCanvas(ctx.canvas as OffscreenCanvas, gpuInstances),
        (result) => {
          ctx.clearRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(result, 0, 0)
        },
      )
    } catch (error) {
      log.warn('GPU effects readback failed, skipping', error)
    }
    return null
  }
  // Both preview and export use the zero-copy canvas→GPU→canvas path.
  return applyAllEffects(ctx, sourceCanvas, effects, frame, canvas, gpuPipeline)
}

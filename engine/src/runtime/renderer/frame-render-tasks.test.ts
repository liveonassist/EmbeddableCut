import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { doesMaskAffectTrack } from '@/shared/utils/mask-scope'
import { renderTransitionToCanvas, type ItemRenderContext } from './canvas-item-renderer'
import type { CanvasPool } from './canvas-pool'
import type { PreparedMask } from './canvas-masks'
import type { ActiveTransition } from './canvas-transitions'
import type { ShapeItem } from '@/types/timeline'
import type { MaskVertex } from '@/types/masks'
import {
  prepareFrameItem,
  renderTransitionFallbackCanvas,
  type FrameItemRenderDeps,
} from './frame-render-tasks'

vi.mock('@/shared/utils/mask-scope', () => ({ doesMaskAffectTrack: vi.fn() }))
vi.mock('./canvas-item-renderer', () => ({ renderTransitionToCanvas: vi.fn() }))

function fakeCanvas(tag: string): OffscreenCanvas {
  return { tag } as unknown as OffscreenCanvas
}

function fakeMask(trackOrder: number): PreparedMask {
  return { inverted: false, feather: 0, opacity: 1, maskType: 'clip', trackOrder }
}

function fakePool(canvas: OffscreenCanvas): CanvasPool {
  return {
    acquire: () => ({ canvas, ctx: {} as OffscreenCanvasRenderingContext2D }),
  } as unknown as CanvasPool
}

const TASK = {
  transition: { id: 'tr1' } as unknown as ActiveTransition,
  trackOrder: 2,
}

describe('renderTransitionFallbackCanvas', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the transition to a pooled canvas and returns it', async () => {
    vi.mocked(doesMaskAffectTrack).mockReturnValue(false)
    const pooled = fakeCanvas('pooled')

    const result = await renderTransitionFallbackCanvas(TASK, {
      frame: 7,
      activeMasks: [],
      itemRenderContext: {} as ItemRenderContext,
      canvasPool: fakePool(pooled),
    })

    expect(result.source).toBe(pooled)
    expect(result.poolCanvases).toEqual([pooled])
    expect(renderTransitionToCanvas).toHaveBeenCalledTimes(1)
  })

  it('passes only the masks scoped to the transition track', async () => {
    // Affects track 2 only.
    vi.mocked(doesMaskAffectTrack).mockImplementation((maskOrder) => maskOrder === 2)
    const masks = [fakeMask(2), fakeMask(5)]

    await renderTransitionFallbackCanvas(TASK, {
      frame: 0,
      activeMasks: masks,
      itemRenderContext: {} as ItemRenderContext,
      canvasPool: fakePool(fakeCanvas('c')),
    })

    const passedMasks = vi.mocked(renderTransitionToCanvas).mock.calls[0]?.[5]
    expect(passedMasks).toEqual([fakeMask(2)])
  })

  it('forwards frame, transition, context, and track order', async () => {
    vi.mocked(doesMaskAffectTrack).mockReturnValue(false)
    const ctx = { marker: true } as unknown as ItemRenderContext

    await renderTransitionFallbackCanvas(TASK, {
      frame: 42,
      activeMasks: [],
      itemRenderContext: ctx,
      canvasPool: fakePool(fakeCanvas('c')),
    })

    const call = vi.mocked(renderTransitionToCanvas).mock.calls[0]
    expect(call?.[1]).toBe(TASK.transition)
    expect(call?.[2]).toBe(42)
    expect(call?.[3]).toBe(ctx)
    expect(call?.[4]).toBe(2)
  })
})

describe('prepareFrameItem', () => {
  const vertex = (x: number, y: number): MaskVertex => ({
    position: [x, y],
    inHandle: [0, 0],
    outHandle: [0, 0],
  })
  const path = {
    id: 'path',
    type: 'shape',
    trackId: 's1',
    from: 0,
    durationInFrames: 30,
    label: 'path',
    shapeType: 'path',
    fillColor: '#ffffff',
    pathVertices: [vertex(0, 0), vertex(1, 0), vertex(1, 1)],
  } as ShapeItem
  const dragged = [vertex(0, 0), vertex(0.5, 0), vertex(1, 1)]
  const deps = (renderMode: 'preview' | 'export'): FrameItemRenderDeps =>
    ({
      frame: 0,
      canvasSettings: { width: 64, height: 36, fps: 30 },
      renderMode,
      activeMasks: [],
      adjustmentLayers: [],
      itemRenderContext: { getPreviewPathVerticesOverride: () => dragged },
      getCurrentItem: <TItem>(item: TItem) => item,
      getCurrentKeyframes: () => undefined,
    }) as unknown as FrameItemRenderDeps

  it('draws a path being dragged in a preview with its dragged vertices', () => {
    // The item is what a kept layer's signature holds, so a drag redraws it.
    expect((prepareFrameItem(path, 0, deps('preview')).item as ShapeItem).pathVertices).toBe(
      dragged,
    )
    expect((prepareFrameItem(path, 0, deps('export')).item as ShapeItem).pathVertices).toBe(
      path.pathVertices,
    )
  })
})

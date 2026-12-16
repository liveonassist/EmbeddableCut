// @vitest-environment node
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vite-plus/test'
import type { ItemEffect } from '@/types/effects'
import type { TimelineTrack, VideoItem } from '@/types/timeline'
import {
  resolveFrameRenderScene,
  resolveTrackRenderState,
} from './deps/composition-runtime-contract'
import { createFrameOcclusionTest } from './frame-occlusion'
import { shouldRenderResolvedItemAtFrame } from './render-engine-predicates'

const canvas = { width: 1920, height: 1080, fps: 30 }
const blur: ItemEffect = {
  id: 'blur',
  enabled: true,
  effect: { type: 'gpu-effect', gpuEffectType: 'gpu-gaussian-blur', params: { radius: 20 } },
}

function video(id: string, overrides: Partial<VideoItem> = {}): VideoItem {
  return {
    id,
    type: 'video',
    trackId: id,
    from: 0,
    durationInFrames: 30,
    label: id,
    src: 'blob:source',
    sourceWidth: canvas.width,
    sourceHeight: canvas.height,
    transform: { width: canvas.width, height: canvas.height },
    ...overrides,
  }
}

const left = video('left', { crop: { right: 0.5 } })
const right = video('right', { crop: { left: 0.5 } })
const background = video('background', { effects: [blur] })

function context(items: VideoItem[]): Parameters<typeof createFrameOcclusionTest>[1] {
  return {
    canvasSettings: canvas,
    renderMode: 'export',
    videoExtractors: new Map(
      items.map((item) => [
        item.id,
        {
          getCanBeTransparent: () => false,
          getDimensions: () => ({ width: item.sourceWidth!, height: item.sourceHeight! }),
        },
      ]),
    ),
    imageElements: new Map(),
    adjustmentLayers: [],
    keyframesMap: new Map(),
  }
}

function covers(...items: VideoItem[]) {
  return items.some(createFrameOcclusionTest(0, context(items)))
}

describe('frame occlusion', () => {
  it('drops the blurred copy only on the frames where both foreground crops cover it', () => {
    const items = [left, right, background]
    const tracks = items.map((item, order): TimelineTrack => ({
      id: item.trackId,
      name: item.label,
      order,
      height: 60,
      items: [item],
      visible: true,
      locked: false,
      muted: false,
      solo: false,
    }))
    const state = resolveTrackRenderState(tracks)
    const ctx = context(items)
    ctx.keyframesMap.set(right.id, {
      itemId: right.id,
      properties: [
        {
          property: 'cropLeft',
          keyframes: [
            { id: 'closed', frame: 0, value: 960, easing: 'linear' },
            { id: 'gap', frame: 1, value: 961, easing: 'linear' },
          ],
        },
      ],
    })
    function plan(frame: number, transitionClipIds = new Set<string>()) {
      const { renderTasks } = resolveFrameRenderScene({
        tracksByOrderAsc: state.visibleTracksByOrderAsc,
        tracksByOrderDesc: state.visibleTracksByOrderDesc,
        visibleTrackIds: state.visibleTrackIds,
        activeTransitions: [],
        getTransitionTrackOrder: () => 0,
        disableOcclusion: false,
        shouldRenderItem: (item) => shouldRenderResolvedItemAtFrame(item, frame, transitionClipIds),
        addOccluder: createFrameOcclusionTest(frame, ctx),
      })
      return renderTasks.map((task) => task.type === 'item' && task.item.id)
    }
    expect(plan(0)).toEqual(['right', 'left'])
    expect(plan(1)).toEqual(['background', 'right', 'left'])
    expect(plan(0, new Set([right.id]))).toEqual(['background', 'left'])
  })

  it('uses the fitted video, not the transform box, and clips overscan to the canvas', () => {
    const half = (x: number) =>
      video(String(x), {
        sourceWidth: 960,
        transform: { x, width: 1920, height: 1080 },
      })
    expect(covers(half(0))).toBe(false)
    expect(covers(half(-480), half(480))).toBe(true)
    expect(covers(half(-480), half(481))).toBe(false)
    expect(
      covers(video('a', { transform: { x: -900 } }), video('b', { transform: { x: 900 } })),
    ).toBe(true)
  })

  it('fits a refitted crop into each half instead of letterboxing the entire source there', () => {
    const half = (x: number, refit: boolean) =>
      video(String(x), { transform: { x, width: 960, height: 1080 }, crop: { left: 0.5, refit } })
    expect(covers(half(-480, true), half(480, true))).toBe(true)
    expect(covers(half(-480, false), half(480, false))).toBe(false)
  })

  it('does not count overlaps twice or bridge a fractional seam', () => {
    const top = video('top', { crop: { bottom: 0.5 } })
    const corner = video('corner', { crop: { left: 0.5, top: 0.5 } })
    expect(covers(left, top)).toBe(false)
    expect(covers(left, top, corner)).toBe(true)
    expect(covers(left, { ...right, transform: { x: 0.25 } })).toBe(false)
  })

  it('keeps the single-layer rounding allowance and centered half turns', () => {
    expect(covers(video('a', { transform: { x: 1, rotation: 180 } }))).toBe(true)
    expect(covers(video('a', { transform: { x: 2 } }))).toBe(false)
  })

  it.each<Partial<VideoItem>>([
    { transform: { opacity: 0.5 } },
    { transform: { rotation: 90 } },
    { transform: { cornerRadius: 8 } },
    { blendMode: 'multiply' },
    { cornerPin: { topLeft: [1, 2], topRight: [0, 0], bottomLeft: [0, 0], bottomRight: [0, 0] } },
    { crop: { left: 0.5, softness: 0.1 } },
    { effects: [blur] },
  ])('does not rely on uncertain coverage: %o', (override) => {
    expect(covers(left, { ...right, ...override })).toBe(false)
  })

  it('allows color grades but not keying or a blur sampling across the split', () => {
    const graded = (gpuEffectType: string) => ({
      ...right,
      effects: [{ ...blur, effect: { ...blur.effect, gpuEffectType } }],
    })
    expect(covers(left, graded('gpu-saturation'))).toBe(true)
    expect(covers(left, graded('gpu-chroma-key'))).toBe(false)
    expect(covers(left, background)).toBe(true)
  })

  it('ignores alpha video, preview effects and active adjustment effects', () => {
    const ctx = context([left, right])
    const covered = () => [left, right].some(createFrameOcclusionTest(0, ctx))
    const source = ctx.videoExtractors.get(right.id)!
    source.getCanBeTransparent = () => true
    expect(covered()).toBe(false)
    source.getCanBeTransparent = () => false
    ctx.renderMode = 'preview'
    ctx.getPreviewEffectsOverride = (id) => (id === right.id ? [blur] : undefined)
    expect(covered()).toBe(false)
    ctx.getPreviewEffectsOverride = undefined
    ctx.adjustmentLayers.push({
      trackOrder: 0,
      layer: { ...background, type: 'adjustment', effects: [blur] },
    })
    expect(covered()).toBe(false)
    ctx.adjustmentLayers[0]!.layer.effects = [{ ...blur, enabled: false }]
    expect(covered()).toBe(true)
  })
})

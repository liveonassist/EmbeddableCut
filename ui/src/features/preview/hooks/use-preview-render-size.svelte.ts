// SPDX-License-Identifier: MIT

import { untrack } from 'svelte'
import type { PreviewQuality } from '@/shared/state/playback'
import { getEffectivePreviewQuality } from '@/features/preview/utils/adaptive-preview-quality'
import {
  canKeepPreviewRenderSize,
  getRealtimePreviewRenderSize,
  isSamePreviewRenderShape,
} from '@/features/preview/utils/preview-render-size'

type Size = { width: number; height: number }

// A resize drops every frame the overlay's renderers cached and renders the
// current one again, so it waits for the panel drag or quality change to settle.
const RENDER_SIZE_SETTLE_MS = 300
// Playback lowers the adaptive cap and a pause restores it; holding the
// restore keeps play/pause/play from resizing the renderer each time.
const ADAPTIVE_QUALITY_RECOVER_MS = 2000

interface UsePreviewRenderSizeParams {
  projectSize: Size
  playerSize: Size
  userQuality: PreviewQuality
  adaptiveQualityCap: PreviewQuality
  /** Whether a renderer is built, which a size change would resize. */
  hasRenderer: () => boolean
}

/**
 * The overlay's backing size: what the panel shows, at the preview quality,
 * kept through small changes and applied once a change settles.
 */
export function usePreviewRenderSize(params: () => UsePreviewRenderSizeParams) {
  const { projectSize, playerSize, userQuality, adaptiveQualityCap, hasRenderer } =
    $derived(params())

  let appliedQualityCap = $state.raw<PreviewQuality>(untrack(() => adaptiveQualityCap))
  $effect(() => {
    const cap = adaptiveQualityCap
    if (cap === untrack(() => appliedQualityCap)) return
    if (cap < untrack(() => appliedQualityCap)) {
      appliedQualityCap = cap
      return
    }
    const timeout = setTimeout(() => {
      appliedQualityCap = cap
    }, ADAPTIVE_QUALITY_RECOVER_MS)
    return () => clearTimeout(timeout)
  })

  const target = $derived(
    getRealtimePreviewRenderSize(
      projectSize,
      playerSize,
      getEffectivePreviewQuality(userQuality, appliedQualityCap),
    ),
  )
  const targetWidth = $derived(target.width)
  const targetHeight = $derived(target.height)

  let renderSize = $state.raw<Size>(untrack(() => target))
  $effect(() => {
    const next = { width: targetWidth, height: targetHeight }
    const current = untrack(() => renderSize)
    if (current.width === next.width && current.height === next.height) return
    if (canKeepPreviewRenderSize(current, next)) return
    // A new shape means a new project, whose renderer is rebuilt anyway.
    if (!isSamePreviewRenderShape(current, next) || !hasRenderer()) {
      renderSize = next
      return
    }
    const timeout = setTimeout(() => {
      renderSize = next
    }, RENDER_SIZE_SETTLE_MS)
    return () => clearTimeout(timeout)
  })

  return {
    get current() {
      return renderSize
    },
  }
}

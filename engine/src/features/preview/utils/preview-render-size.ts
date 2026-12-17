const MAX_REALTIME_PREVIEW_PIXELS = 1920 * 1080
const PREVIEW_WIDTH_BUCKET_PX = 32
/** How much wider than its target a render size may stay before it's rebuilt smaller. */
const MAX_KEPT_OVERSIZE_RATIO = 1.25

type Size = { width: number; height: number }

function even(value: number): number {
  const rounded = Math.max(2, Math.round(value))
  return rounded % 2 === 0 ? rounded : rounded + 1
}

/**
 * Resolve the overlay's backing size: the visible device-pixel size, never
 * above the project's or the realtime pixel budget, scaled by the preview
 * quality and rounded up to a width bucket. Authored project dimensions remain
 * the renderer's logical coordinate space.
 */
export function getRealtimePreviewRenderSize(
  projectSize: Size,
  playerSize: Size,
  quality = 1,
  devicePixelRatio = typeof window === 'undefined' ? 1 : Math.max(1, window.devicePixelRatio || 1),
): Size {
  const projectWidth = Math.max(2, Math.round(projectSize.width))
  const projectHeight = Math.max(2, Math.round(projectSize.height))
  const projectPixels = projectWidth * projectHeight

  const visibleWidth = Math.max(2, playerSize.width * devicePixelRatio)
  const visibleHeight = Math.max(2, playerSize.height * devicePixelRatio)
  const visibleScale = Math.min(
    1,
    Math.max(visibleWidth / projectWidth, visibleHeight / projectHeight),
  )
  const pixelBudgetScale = Math.min(1, Math.sqrt(MAX_REALTIME_PREVIEW_PIXELS / projectPixels))
  const renderScale = Math.min(visibleScale, pixelBudgetScale) * Math.min(1, Math.max(0, quality))

  const bucketedWidth = Math.min(
    projectWidth,
    Math.ceil((projectWidth * renderScale) / PREVIEW_WIDTH_BUCKET_PX) * PREVIEW_WIDTH_BUCKET_PX,
  )
  const width = even(bucketedWidth)
  const height = even((width / projectWidth) * projectHeight)
  return { width, height }
}

/** Whether two render sizes have the same aspect, give or take even-pixel rounding. */
export function isSamePreviewRenderShape(a: Size, b: Size): boolean {
  return Math.abs(a.width / a.height - b.width / b.height) <= 0.02
}

/**
 * Whether a renderer built at `current` can keep serving `target`, so small
 * resizes don't rebuild it: the same shape, and at most one width bucket
 * narrower or a quarter wider than the size it would be built at now.
 */
export function canKeepPreviewRenderSize(current: Size, target: Size): boolean {
  return (
    isSamePreviewRenderShape(current, target) &&
    current.width >= target.width - PREVIEW_WIDTH_BUCKET_PX &&
    current.width <= target.width * MAX_KEPT_OVERSIZE_RATIO
  )
}

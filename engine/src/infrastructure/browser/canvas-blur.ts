// SPDX-License-Identifier: MIT

/**
 * `ctx.filter = 'blur(…)'` where the browser has no canvas filters: WebKit
 * (Safari, WKWebView, WPE) keeps them behind a flag, and assigning one there
 * does nothing, so feathered masks came out hard-edged.
 *
 * Shapes and masks blur through a shadow instead, which the canvas spec
 * defines as a Gaussian of standard deviation `shadowBlur / 2`, the same as
 * CSS `blur()`: each draw lands far off the canvas, and only its shadow,
 * offset back, reaches it. A shadow takes its color from `shadowColor` and its
 * coverage from the drawing, so this serves one-color shapes and masks, where
 * only alpha counts. Whole frames in color blur through `paintFrameBlurred`.
 */

export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Far enough that nothing drawn there reaches the canvas, near enough for float precision. */
const SHADOW_OFFSET = 100_000

/**
 * Whether the context takes `filter`. Asked of its prototype: assigning
 * `filter` where it isn't supported leaves an own property that `in` would see.
 */
function supportsCanvasFilter(ctx: Context2D): boolean {
  return 'filter' in Object.getPrototypeOf(ctx)
}

/**
 * Runs `draw` blurred by `radius` px, as `ctx.filter = blur(radius px)` would.
 * Every draw `draw` makes must be in `color` (or a mask, whose color doesn't
 * matter), with a composite operation that leaves the canvas outside the
 * drawing alone (`source-over`, `destination-out`, `lighter`).
 */
export function drawBlurred(ctx: Context2D, radius: number, color: string, draw: () => void): void {
  if (!(radius > 0)) {
    draw()
    return
  }
  if (supportsCanvasFilter(ctx)) {
    const previous = ctx.filter
    ctx.filter = `blur(${radius}px)`
    draw()
    ctx.filter = previous
    return
  }
  ctx.save()
  // Shadow offsets are in canvas pixels, whatever the transform: move the
  // drawing by the same pixels, ahead of the transform `draw` works in.
  const { a, b, c, d, e, f } = ctx.getTransform()
  ctx.setTransform(a, b, c, d, e - SHADOW_OFFSET, f)
  ctx.shadowOffsetX = SHADOW_OFFSET
  ctx.shadowOffsetY = 0
  ctx.shadowBlur = radius * 2
  ctx.shadowColor = color
  try {
    draw()
  } finally {
    ctx.restore()
  }
}

/** Draws `mask` at the origin, blurred by `radius` px: a feathered mask. */
export function drawMaskBlurred(ctx: Context2D, mask: CanvasImageSource, radius: number): void {
  drawBlurred(ctx, radius, '#ffffff', () => ctx.drawImage(mask, 0, 0))
}

/** The Gaussian's deviation, in pixels of the reduced frame, that a frame blur runs at. */
const REDUCED_SIGMA = 2

/**
 * Runs `paint`, which draws a whole frame in canvas coordinates, and puts the
 * frame on the canvas blurred by `radius` px, replacing what was there.
 *
 * Without canvas filters the frame is painted at `REDUCED_SIGMA / radius` of
 * its size, blurred there by summing shifted copies weighted by the Gaussian
 * (with `lighter`, so they add), once across and once down, and scaled back
 * up, which smooths what's left: a close match, at a fraction of the cost of
 * blurring every pixel.
 */
export function paintFrameBlurred<C extends Context2D>(
  ctx: C,
  radius: number,
  paint: (target: C | OffscreenCanvasRenderingContext2D) => void,
): void {
  if (!(radius > 0) || supportsCanvasFilter(ctx)) {
    ctx.save()
    if (radius > 0) ctx.filter = `blur(${radius}px)`
    paint(ctx)
    ctx.restore()
    return
  }
  const { width, height } = ctx.canvas
  const scale = Math.min(1, REDUCED_SIGMA / radius)
  const sigma = radius * scale
  const frame = new OffscreenCanvas(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  )
  const pass = new OffscreenCanvas(frame.width, frame.height)
  const frameCtx = frame.getContext('2d')
  const passCtx = pass.getContext('2d')
  if (!frameCtx || !passCtx) {
    paint(ctx)
    return
  }
  frameCtx.imageSmoothingQuality = 'high'
  frameCtx.scale(frame.width / width, frame.height / height)
  paint(frameCtx)

  const reach = Math.ceil(sigma * 3)
  const weights = Array.from({ length: reach * 2 + 1 }, (_, i) =>
    Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)),
  )
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const sum = (
    target: OffscreenCanvasRenderingContext2D,
    source: OffscreenCanvas,
    across: boolean,
  ) => {
    target.setTransform(1, 0, 0, 1, 0, 0)
    target.globalCompositeOperation = 'copy'
    target.globalAlpha = 1
    target.clearRect(0, 0, source.width, source.height)
    target.globalCompositeOperation = 'lighter'
    weights.forEach((weight, i) => {
      target.globalAlpha = weight / total
      target.drawImage(source, across ? i - reach : 0, across ? 0 : i - reach)
    })
  }
  sum(passCtx, frame, true)
  sum(frameCtx, pass, false)

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalCompositeOperation = 'copy'
  ctx.globalAlpha = 1
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(frame, 0, 0, width, height)
  ctx.restore()
}

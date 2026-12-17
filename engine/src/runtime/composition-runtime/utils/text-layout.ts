import type { TextItem } from '@/types/timeline'
import type { ResolvedTransform } from '@/types/transform'
import { layoutTextBlock } from '@/shared/typography/text-block-layout'
import {
  createCanvasTextMeasurer,
  parseFontSizePx,
  type TextMeasurer,
} from '@/shared/typography/text-measurer'
import {
  resolveSpanStyles,
  resolveTextStyle,
  type ResolvedTextStyle,
} from '@/shared/typography/text-style'

export interface TextLayoutPreviewProperties {
  text?: string
  textSpans?: TextItem['textSpans']
  fontSize?: number
  letterSpacing?: number
  lineHeight?: number
  textPadding?: number
  backgroundRadius?: number
  textShadow?: TextItem['textShadow']
  stroke?: TextItem['stroke']
}

type TextMeasureContext =
  | Pick<CanvasRenderingContext2D, 'font' | 'measureText'>
  | Pick<OffscreenCanvasRenderingContext2D, 'font' | 'measureText'>

let measureCtx: TextMeasureContext | null | undefined

function getMeasureContext(): TextMeasureContext | null {
  if (measureCtx !== undefined) return measureCtx

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(1, 1)
    measureCtx = canvas.getContext('2d')
    if (measureCtx) {
      return measureCtx
    }
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas')
    measureCtx = canvas.getContext('2d')
    return measureCtx
  }

  measureCtx = null
  return measureCtx
}

/**
 * Measurer used for auto-fit height. Shares the canvas measurer (native
 * letter-spacing) when a 2D context is available so wrap points match the
 * actual render; falls back to an advance estimate in non-canvas environments.
 */
function getHeightMeasurer(): TextMeasurer {
  const ctx = getMeasureContext()
  if (ctx) {
    return createCanvasTextMeasurer(ctx as CanvasRenderingContext2D)
  }
  return {
    measure: (text, cssFont, letterSpacing) => {
      const fontSize = parseFontSizePx(cssFont)
      return text.length * fontSize * 0.6 + text.length * letterSpacing
    },
    fontMetrics: (cssFont) => {
      const fontSize = parseFontSizePx(cssFont)
      return { ascent: fontSize * 0.8, descent: fontSize * 0.2 }
    },
  }
}

/** Merge live preview overrides onto the item before measuring. */
function applyPreviewProperties(
  item: TextItem,
  previewProperties?: TextLayoutPreviewProperties,
): TextItem {
  if (!previewProperties) return item
  const hasStroke = Object.prototype.hasOwnProperty.call(previewProperties, 'stroke')
  const hasShadow = Object.prototype.hasOwnProperty.call(previewProperties, 'textShadow')
  return {
    ...item,
    text: previewProperties.text ?? item.text,
    textSpans: previewProperties.textSpans ?? item.textSpans,
    fontSize: previewProperties.fontSize ?? item.fontSize,
    letterSpacing: previewProperties.letterSpacing ?? item.letterSpacing,
    lineHeight: previewProperties.lineHeight ?? item.lineHeight,
    textPadding: previewProperties.textPadding ?? item.textPadding,
    backgroundRadius: previewProperties.backgroundRadius ?? item.backgroundRadius,
    stroke: hasStroke ? previewProperties.stroke : item.stroke,
    textShadow: hasShadow ? previewProperties.textShadow : item.textShadow,
  }
}

const TEXT_PREVIEW_LAYOUT_KEYS: ReadonlyArray<keyof TextLayoutPreviewProperties> = [
  'text',
  'textSpans',
  'fontSize',
  'letterSpacing',
  'lineHeight',
  'textPadding',
  'backgroundRadius',
  'textShadow',
  'stroke',
]

/** Whether a properties preview changes anything text expansion measures. */
export function hasTextLayoutPreview(previewProperties: object | undefined): boolean {
  return (
    !!previewProperties &&
    TEXT_PREVIEW_LAYOUT_KEYS.some((key) =>
      Object.prototype.hasOwnProperty.call(previewProperties, key),
    )
  )
}

// Wrapped content height by everything layoutTextBlock measures with, so a
// text box re-laid out at the same width and style (every frame of a playing
// keyframed box, and the preview and export resolving the same item) doesn't
// measure every word again.
const MAX_CACHED_CONTENT_HEIGHTS = 256
const contentHeights = new Map<string, number>()
let clearsOnFontLoad = false

/** A height measured before its web font loaded measured the fallback font. */
function clearContentHeightsOnFontLoad(): void {
  if (clearsOnFontLoad) return
  clearsOnFontLoad = true
  const fonts =
    typeof document !== 'undefined' ? document.fonts : (globalThis as { fonts?: FontFaceSet }).fonts
  fonts?.addEventListener?.('loadingdone', () => contentHeights.clear())
}

function measureContentHeight(item: TextItem, width: number, style: ResolvedTextStyle): number {
  clearContentHeightsOnFontLoad()
  const key = JSON.stringify([
    width,
    style.textPadding,
    style.lineHeight,
    item.spanLayout === 'inline',
    resolveSpanStyles(item).map((span) => [
      span.text,
      span.cssFont,
      span.fontSize,
      span.letterSpacing,
    ]),
  ])
  const cached = contentHeights.get(key)
  if (cached !== undefined) return cached

  // boxHeight is irrelevant to content height (vertical-align only shifts the
  // block, never its size), so pass 0 and read the wrapped content height.
  const height = layoutTextBlock(item, width, 0, getHeightMeasurer()).totalHeight
  if (contentHeights.size >= MAX_CACHED_CONTENT_HEIGHTS) {
    contentHeights.delete(contentHeights.keys().next().value!)
  }
  contentHeights.set(key, height)
  return height
}

function getTextRequiredHeight(
  item: TextItem,
  width: number,
  previewProperties?: TextLayoutPreviewProperties,
): number {
  const merged = applyPreviewProperties(item, previewProperties)
  const style = resolveTextStyle(merged)
  const contentHeight = measureContentHeight(merged, width, style)

  const strokePad = (style.stroke?.width ?? 0) * 2
  const shadowPad = style.textShadow
    ? Math.abs(style.textShadow.offsetY) + style.textShadow.blur
    : 0

  return contentHeight + style.textPadding * 2 + strokePad + shadowPad * 2
}

/**
 * Expands text height to fit wrapped content. This never shrinks the authored
 * bounds, so manual sizing still acts as a minimum box size.
 */
export function expandTextTransformToFitContent(
  item: TextItem,
  transform: ResolvedTransform,
  previewProperties?: TextLayoutPreviewProperties,
): ResolvedTransform {
  const requiredHeight = getTextRequiredHeight(item, transform.width, previewProperties)
  if (requiredHeight <= transform.height + 0.5) {
    return transform
  }

  return {
    ...transform,
    height: requiredHeight,
  }
}

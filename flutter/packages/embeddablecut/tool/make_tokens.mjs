// SPDX-License-Identifier: MIT
//
// Generates lib/src/theme/tokens.g.dart from the web editor's stylesheets, so
// the Flutter editor draws with the web's exact values: ui/src/styles/app.css
// (and the stylesheets it imports), ui/src/theme/theme.ts for THEME_TOKENS,
// Tailwind's theme.css for the type scale, shadows and easings the kit's
// classes name, and svelte-sonner's for toasts.
//
// Colors resolve as Chrome paints them: oklch, oklab, hex, rgb(), hsl(), named
// colors, var() with fallbacks, and color-mix() in oklab, converted to sRGB
// with CSS Color 4's matrices by way of D50 (as Chrome goes), clipped per
// channel and rounded to 8 bits.
//
//   node tool/make_tokens.mjs          # from flutter/packages/embeddablecut/
//
// Needs the repo's node_modules (`just web install`), and dart to format.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = resolve(here, '..')
const repo = resolve(pkg, '../../..')
const appCss = join(repo, 'ui/src/styles/app.css')
const themeTs = join(repo, 'ui/src/theme/theme.ts')
// Where the UI's dependencies resolve: a package's folder, past its exports.
const uiRequire = createRequire(join(repo, 'ui/package.json'))
const packageDir = (name) => {
  const dir = uiRequire.resolve
    .paths(name)
    .map((p) => join(p, name))
    .find((d) => existsSync(join(d, 'package.json')))
  if (!dir) throw new Error(`${name} isn't installed: run \`just web install\``)
  return dir
}
const tailwindTheme = join(packageDir('tailwindcss'), 'theme.css')
const out = join(pkg, 'lib/src/theme/tokens.g.dart')

// ---------------------------------------------------------------------------
// CSS, as far as tokens need it: blocks, declarations, imports.

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** Every block, nested ones too: `{ prelude, body, decls }`. */
function parseBlocks(css) {
  const blocks = []
  const walk = (text) => {
    let depth = 0
    let start = 0
    let open = -1
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (c === '{') {
        if (depth === 0) open = i
        depth++
      } else if (c === '}') {
        depth--
        if (depth === 0) {
          const prelude = text.slice(start, open).trim()
          const body = text.slice(open + 1, i)
          blocks.push({ prelude, body, decls: declarations(body) })
          walk(body)
          start = i + 1
        }
      } else if (c === ';' && depth === 0) {
        start = i + 1
      }
    }
  }
  walk(css)
  return blocks
}

/** The custom properties declared directly in a block body, not its nested blocks. */
function declarations(body) {
  let depth = 0
  let chunk = ''
  for (const c of body) {
    if (c === '{') depth++
    if (depth === 0) chunk += c
    if (c === '}') {
      depth--
      if (depth === 0) chunk = chunk.slice(0, chunk.lastIndexOf(';') + 1)
    }
  }
  const map = new Map()
  for (const part of splitTopLevel(chunk, ';')) {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(part)
    if (m) map.set(m[1], m[2].replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')'))
  }
  return map
}

function splitTopLevel(text, sep) {
  const parts = []
  let depth = 0
  let quote = null
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if (c === '(') depth++
    else if (c === ')') depth--
    else if (depth === 0 && (sep === ' ' ? /\s/.test(c) : c === sep)) {
      parts.push(text.slice(from, i))
      from = i + 1
    }
  }
  parts.push(text.slice(from))
  return parts.map((p) => p.trim()).filter(Boolean)
}

/** app.css with its relative @imports inlined, as the bundler sees it. */
function readWithImports(file) {
  const css = stripComments(readFileSync(file, 'utf8'))
  return css.replace(/@import\s+'(\.[^']+)'[^;]*;/g, (_, rel) =>
    readWithImports(resolve(dirname(file), rel)),
  )
}

// ---------------------------------------------------------------------------
// Color: CSS Color 4's conversions, with its matrices.

const mul = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])

const OKLAB_TO_LMS = [
  [1, 0.3963377773761749, 0.2158037573099136],
  [1, -0.1055613458156586, -0.0638541728258133],
  [1, -0.0894841775298119, -1.2914855480194092],
]
const LMS_TO_XYZ = [
  [1.2268798758459243, -0.5578149944602171, 0.2813910456659647],
  [-0.0405757452148008, 1.112286803280317, -0.0717110580655164],
  [-0.0763729366746601, -0.4214933324022432, 1.5869240198367816],
]
const XYZ_TO_LMS = [
  [0.819022437996703, 0.3619062600528904, -0.1288737815209879],
  [0.0329836539323885, 0.9292868615863434, 0.0361446663506424],
  [0.0481771893596242, 0.2642395317527308, 0.6335478284694309],
]
const LMS_TO_OKLAB = [
  [0.210454268309314, 0.7936177747023054, -0.0040720430116193],
  [1.9779985324311684, -2.42859224204858, 0.450593709617411],
  [0.0259040424655478, 0.7827717124575296, -0.8086757660831859],
]
// Chrome reaches sRGB through D50: Bradford-adapted XYZ, then Skia's sRGB
// profile, whose D50 matrix is fixed point. Measured against Chrome's canvas,
// this lands on its bytes where CSS Color 4's D65 matrix is off by one for
// out-of-gamut colors.
const D65_TO_D50 = [
  [1.0479298208405488, 0.022946793341019088, -0.05019222954313557],
  [0.029627815688159344, 0.990434484573249, -0.01707382502938514],
  [-0.009243058152591178, 0.015055144896577895, 0.7518742899580008],
]
const LIN_SRGB_TO_XYZ_D50 = [
  [0.436065674, 0.385147095, 0.143066406],
  [0.222488403, 0.716873169, 0.06060791],
  [0.013916016, 0.097076416, 0.714096069],
]

const invert = (m) => {
  const [[a, b, c], [d, e, f], [g, h, i]] = m
  const A = e * i - f * h
  const B = f * g - d * i
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  return [
    [A / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [C / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ]
}
const XYZ_D50_TO_LIN_SRGB = invert(LIN_SRGB_TO_XYZ_D50)
const D50_TO_D65 = invert(D65_TO_D50)

const gammaEncode = (c) => {
  const a = Math.abs(c)
  return Math.sign(c) * (a > 0.0031308 ? 1.055 * a ** (1 / 2.4) - 0.055 : 12.92 * a)
}
const gammaDecode = (c) => {
  const a = Math.abs(c)
  return Math.sign(c) * (a <= 0.04045 ? a / 12.92 : ((a + 0.055) / 1.055) ** 2.4)
}

const oklabToSrgb = (lab) => {
  const xyz = mul(LMS_TO_XYZ, mul(OKLAB_TO_LMS, lab).map((x) => x ** 3))
  return mul(XYZ_D50_TO_LIN_SRGB, mul(D65_TO_D50, xyz)).map(gammaEncode)
}
const srgbToOklab = (rgb) => {
  const xyz = mul(D50_TO_D65, mul(LIN_SRGB_TO_XYZ_D50, rgb.map(gammaDecode)))
  return mul(LMS_TO_OKLAB, mul(XYZ_TO_LMS, xyz).map(Math.cbrt))
}

/** A resolved color: sRGB (unclipped) plus alpha, and its oklab where it was given in oklab. */
const srgb = (r, g, b, alpha = 1) => ({ rgb: [r, g, b], alpha })
const oklab = (lab, alpha = 1) => ({ rgb: oklabToSrgb(lab), lab, alpha })
const labOf = (color) => color.lab ?? srgbToOklab(color.rgb)

const NAMED = {
  transparent: srgb(0, 0, 0, 0),
  black: srgb(0, 0, 0),
  white: srgb(1, 1, 1),
}

const number = (token, percentOf = 1) =>
  token.endsWith('%') ? (parseFloat(token) / 100) * percentOf : parseFloat(token)
const hue = (token) => {
  const value = parseFloat(token)
  if (token.endsWith('turn')) return value * 360
  if (token.endsWith('rad')) return (value * 180) / Math.PI
  if (token.endsWith('grad')) return value * 0.9
  return value
}

/** Function arguments, modern (`a b c / d`) or legacy (`a, b, c, d`) syntax. */
function channels(args) {
  const [main, slash] = splitTopLevel(args, '/')
  const parts = main.includes(',') ? splitTopLevel(main, ',') : splitTopLevel(main, ' ')
  const alpha = slash ?? (parts.length === 4 ? parts.pop() : undefined)
  return { parts, alpha: alpha === undefined ? 1 : number(alpha) }
}

function hslToSrgb(h, s, l) {
  const f = (n) => {
    const k = (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [f(0), f(8), f(4)]
}

function parseColor(raw, vars) {
  const value = raw.trim()
  const fn = /^([a-z-]+)\(([\s\S]*)\)$/i.exec(value)
  if (value.startsWith('#')) {
    let hex = value.slice(1)
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join('')
    const n = (i) => parseInt(hex.slice(i, i + 2), 16) / 255
    return srgb(n(0), n(2), n(4), hex.length === 8 ? n(6) : 1)
  }
  if (!fn) {
    const named = NAMED[value.toLowerCase()]
    if (!named) throw new Error(`Unsupported color: ${value}`)
    return named
  }
  const [, name, args] = fn
  switch (name.toLowerCase()) {
    case 'var': {
      const [ref, fallback] = splitTopLevel(args, ',')
      const found = vars(ref)
      if (found !== undefined) return parseColor(found, vars)
      if (fallback !== undefined) return parseColor(fallback, vars)
      throw new Error(`Unresolved ${value}`)
    }
    case 'oklch': {
      const { parts, alpha } = channels(args)
      const L = number(parts[0])
      const C = number(parts[1], 0.4)
      const H = (hue(parts[2]) * Math.PI) / 180
      return oklab([L, C * Math.cos(H), C * Math.sin(H)], alpha)
    }
    case 'oklab': {
      const { parts, alpha } = channels(args)
      return oklab([number(parts[0]), number(parts[1], 0.4), number(parts[2], 0.4)], alpha)
    }
    case 'rgb':
    case 'rgba': {
      const { parts, alpha } = channels(args)
      const [r, g, b] = parts.map((p) => number(p, 255) / 255)
      return srgb(r, g, b, alpha)
    }
    case 'hsl':
    case 'hsla': {
      const { parts, alpha } = channels(args)
      return srgb(...hslToSrgb(hue(parts[0]), number(parts[1]), number(parts[2])), alpha)
    }
    case 'color-mix': {
      const [space, first, second] = splitTopLevel(args, ',')
      if (space !== 'in oklab') throw new Error(`Unsupported color-mix space: ${space}`)
      const term = (t) => {
        const m = /^([\s\S]+?)\s+([\d.]+%)$/.exec(t)
        return m ? { color: parseColor(m[1], vars), p: number(m[2]) } : { color: parseColor(t, vars) }
      }
      const a = term(first)
      const b = term(second)
      const pa = a.p ?? 1 - (b.p ?? 0.5)
      const pb = b.p ?? 1 - pa
      return mixOklab(a.color, b.color, pa / (pa + pb), Math.min(1, pa + pb))
    }
    default:
      throw new Error(`Unsupported color function: ${value}`)
  }
}

/** color-mix(in oklab, a p, b): premultiplied, as CSS Color 5 specifies. */
function mixOklab(a, b, p, scale) {
  const la = labOf(a)
  const lb = labOf(b)
  const alpha = a.alpha * p + b.alpha * (1 - p)
  const lab =
    alpha === 0
      ? [0, 0, 0]
      : [0, 1, 2].map((i) => (la[i] * a.alpha * p + lb[i] * b.alpha * (1 - p)) / alpha)
  return oklab(lab, alpha * scale)
}

const byte = (c) => Math.round(Math.min(1, Math.max(0, c)) * 255)
const hex2 = (n) => n.toString(16).padStart(2, '0').toUpperCase()
const dartColor = (color) =>
  `Color(0x${hex2(byte(color.alpha))}${color.rgb.map((c) => hex2(byte(c))).join('')})`

// ---------------------------------------------------------------------------
// Lengths, durations, curves, shadows.

function px(value) {
  const v = value.trim()
  if (v.endsWith('rem')) return parseFloat(v) * 16
  if (v.endsWith('px')) return parseFloat(v)
  if (v === '0') return 0
  throw new Error(`Unsupported length: ${value}`)
}

/** `calc(a / b)`, `calc(var(--radius) - 4px)` and plain numbers: what Tailwind's theme uses. */
function calc(value, lookup) {
  const m = /^calc\(([\s\S]+)\)$/.exec(value.trim())
  const expr = m ? m[1] : value
  const terms = expr.split(/\s+([-+*/])\s+/)
  const val = (t) => {
    const v = /^var\((--[\w-]+)\)$/.exec(t)
    if (v) return lookup(v[1])
    if (/(rem|px)$/.test(t)) return px(t)
    return parseFloat(t)
  }
  let acc = val(terms[0])
  for (let i = 1; i < terms.length; i += 2) {
    const rhs = val(terms[i + 1])
    acc = { '+': acc + rhs, '-': acc - rhs, '*': acc * rhs, '/': acc / rhs }[terms[i]]
  }
  return acc
}

const ms = (value) => (value.endsWith('ms') ? parseFloat(value) : parseFloat(value) * 1000)

const cubic = (value) => {
  const m = /^cubic-bezier\(([^)]+)\)$/.exec(value.trim())
  if (!m) throw new Error(`Unsupported easing: ${value}`)
  return `Cubic(${m[1]
    .split(',')
    .map((n) => trimNum(parseFloat(n)))
    .join(', ')})`
}

/**
 * A CSS box-shadow as BoxShadows. CSS blurs with σ = blur / 2; Flutter's
 * blurRadius becomes σ = r · 0.57735 + 0.5, so r is solved for that σ.
 */
function shadows(value) {
  return splitTopLevel(value, ',').map((one) => {
    const parts = splitTopLevel(one, ' ')
    if (parts[0] === 'inset') throw new Error(`Inset shadows unsupported: ${value}`)
    const colorAt = parts.findIndex((p) => /^(rgb|oklch|#|hsl|black|white)/.test(p))
    const color = colorAt >= 0 ? parseColor(parts[colorAt], () => undefined) : srgb(0, 0, 0)
    const lengths = parts.filter((_, i) => i !== colorAt).map(px)
    const [x, y, blur = 0, spread = 0] = lengths
    const sigma = blur / 2
    const radius = sigma > 0.5 ? (sigma - 0.5) / 0.57735 : 0
    return `BoxShadow(color: ${dartColor(color)}, offset: Offset(${trimNum(x)}, ${trimNum(y)}), blurRadius: ${trimNum(radius)}, spreadRadius: ${trimNum(spread)})`
  })
}

const trimNum = (n) => {
  const s = (Math.round(n * 1e4) / 1e4).toString()
  return s.includes('.') || s.includes('e') ? s : `${s}.0`
}
const camel = (kebab) => kebab.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())

// ---------------------------------------------------------------------------
// Read.

const css = readWithImports(appCss)
const blocks = parseBlocks(css)
const block = (test) => {
  const found = blocks.filter((b) => test(b.prelude))
  if (found.length === 0) throw new Error('A block make_tokens.mjs expects is missing from app.css')
  return found
}

const themeTokens = [
  ...readFileSync(themeTs, 'utf8')
    .match(/THEME_TOKENS = \[([\s\S]*?)\]/)[1]
    .matchAll(/'([\w-]+)'/g),
].map((m) => m[1])

const dark = new Map(block((p) => /^:root,\s*:host$/.test(p))[0].decls)
const lightOverrides = block((p) => p.includes("[data-theme='light']"))[0].decls

// Tokens the light theme sets and the dark leaves to var() fallbacks, such as
// the scrollbar's: the dark theme's value is that fallback, which must agree
// wherever it's written.
for (const name of lightOverrides.keys()) {
  if (dark.has(name)) continue
  const fallbacks = new Set(
    [...css.matchAll(new RegExp(`var\\(${name},\\s*([^()]+(?:\\([^()]*\\))?)\\)`, 'g'))].map(
      (m) => m[1].trim(),
    ),
  )
  if (fallbacks.size !== 1) throw new Error(`${name} has no single fallback: ${[...fallbacks]}`)
  dark.set(name, [...fallbacks][0])
}
const light = new Map([...dark, ...lightOverrides])

const colorTokens = [...dark.keys()].filter((n) => n !== '--radius')
for (const token of themeTokens) {
  if (token !== 'radius' && !dark.has(`--${token}`)) {
    throw new Error(`THEME_TOKENS has ${token}, which app.css doesn't define`)
  }
}

const themeInline = new Map(block((p) => p === '@theme inline').flatMap((b) => [...b.decls]))
const themePlain = new Map(block((p) => p === '@theme').flatMap((b) => [...b.decls]))

const resolveIn = (theme) => (value) =>
  parseColor(value, (ref) => theme.get(ref) ?? themeInline.get(ref))

// `--color-*` in @theme inline that aren't just a token by its own name.
const derived = []
const aliases = []
for (const [name, value] of themeInline) {
  if (!name.startsWith('--color-')) continue
  const short = name.slice('--color-'.length)
  const ref = /^var\((--[\w-]+)\)$/.exec(value)
  if (ref && ref[1] === `--${short}`) continue
  if (ref) aliases.push({ name: short, target: ref[1].slice(2), value })
  else derived.push({ name: short, value, deps: [...value.matchAll(/var\(--([\w-]+)\)/g)].map((m) => m[1]) })
}

// Colors that don't change with the theme: the timeline's item hues.
const fixedColors = [...themePlain].filter(([name]) => name.startsWith('--color-'))

const eases = [...themePlain].filter(([name]) => name.startsWith('--ease-'))

// `.animate-x { animation: name 0.2s ... }` in app.css.
const animations = [
  ...css.matchAll(/\.animate-([\w-]+)\s*\{\s*animation:\s*[\w-]+\s+([\d.]+m?s)/g),
]
  .map((m) => ({ name: m[1], ms: ms(m[2]) }))
  // The first rule for each: later ones are reduced-motion overrides.
  .filter((a, i, all) => all.findIndex((b) => b.name === a.name) === i)

const radius = px(dark.get('--radius'))
const radii = [...themeInline]
  .filter(([name]) => name.startsWith('--radius-'))
  .map(([name, value]) => {
    const m = /^(?:calc\()?var\(--radius\)(?:\s*([-+])\s*([\d.]+px)\))?$/.exec(value)
    if (!m) throw new Error(`Unsupported radius: ${value}`)
    const offset = m[1] ? `${m[1] === '-' ? ' - ' : ' + '}${trimNum(px(m[2]))}` : ''
    return { name: name.slice('--radius-'.length), expr: `radius${offset}`, value }
  })

const tw = new Map(
  parseBlocks(stripComments(readFileSync(tailwindTheme, 'utf8')))
    .filter((b) => b.prelude.startsWith('@theme'))
    .flatMap((b) => [...b.decls]),
)
const twLookup = (name) => tw.get(name)

// svelte-sonner's own stylesheet: unlayered, so on the web it wins over the
// kit's Tailwind classes for toasts, and the toaster is `theme="dark"`.
const sonnerBlocks = parseBlocks(
  stripComments(
    readFileSync(join(packageDir('svelte-sonner'), 'dist/Toaster.svelte'), 'utf8')
      .split('<style>')[1]
      .split('</style>')[0],
  ),
).map((b) => ({ ...b, prelude: b.prelude.replace(/\s+/g, ' ') }))
const sonnerBlock = (prelude) => {
  const found = sonnerBlocks.find((b) => b.prelude === prelude)
  if (!found) throw new Error(`svelte-sonner has no ${prelude} rule`)
  return found
}
const plainDecl = (block, property) => {
  const m = new RegExp(`(?:^|;|\\s)${property}\\s*:\\s*([^;]+);`).exec(block.body)
  if (!m) throw new Error(`No ${property} in ${block.prelude}`)
  return m[1].trim()
}
const sonnerVars = new Map([
  ...sonnerBlock('[data-sonner-toaster]').decls,
  ...sonnerBlock("[data-sonner-toaster][data-sonner-theme='dark']").decls,
])
const sonnerColor = (value) => parseColor(value, (ref) => sonnerVars.get(ref))
const sonner = [
  ...[...sonnerBlock("[data-sonner-toaster][data-sonner-theme='dark']").decls].map(([n, v]) => ({
    name: camel(n.slice(2)),
    css: `${n}: ${v}`,
    color: sonnerColor(v),
  })),
  {
    name: 'description',
    css: '[data-description] color',
    color: sonnerColor(
      plainDecl(sonnerBlock("[data-sonner-toaster][data-sonner-theme='dark'] [data-description]"), 'color'),
    ),
  },
  {
    name: 'cancelBg',
    css: '[data-cancel] background',
    color: sonnerColor(
      plainDecl(
        sonnerBlock(
          "[data-sonner-toaster][data-sonner-theme='dark'] [data-sonner-toast][data-styled='true'] [data-cancel]",
        ),
        'background',
      ),
    ),
  },
  {
    name: 'shadow',
    css: "[data-sonner-toast][data-styled='true'] box-shadow",
    color: sonnerColor(
      splitTopLevel(plainDecl(sonnerBlock("[data-sonner-toast][data-styled='true']"), 'box-shadow'), ' ').at(-1),
    ),
  },
]
const sonnerRadius = px(sonnerVars.get('--border-radius'))

// ---------------------------------------------------------------------------
// Write.

const fields = colorTokens.map((name) => ({ token: name.slice(2), field: camel(name.slice(2)) }))
const derivedFields = derived.map((d) => ({ ...d, field: camel(d.name) }))
const allFields = [...fields.map((f) => f.field), ...derivedFields.map((d) => d.field)]

const palette = (theme, label) => {
  const resolve = resolveIn(theme)
  return [
    `  /// The ${label} theme.`,
    `  static const ${label} = EcColors(`,
    ...fields.map((f) => `    ${f.field}: ${dartColor(resolve(theme.get(`--${f.token}`)))},`),
    ...derivedFields.map((d) => `    ${d.field}: ${dartColor(resolve(d.value))},`),
    '  );',
  ]
}

/** A derived token's expression in Dart, from the tokens it reads. */
const dartDerivation = (d) => {
  const m = /^color-mix\(in oklab, var\(--([\w-]+)\) ([\d.]+)%, (\w+)\)$/.exec(d.value)
  if (!m) throw new Error(`Unsupported derived token: ${d.value}`)
  const other = dartColor(parseColor(m[3], () => undefined))
  return `cssColorMix(next.${camel(m[1])}, const ${other}, ${trimNum(parseFloat(m[2]) / 100)})`
}

const twText = [...tw]
  .filter(([n]) => /^--text-[a-z0-9]+$/.test(n))
  .map(([n, v]) => ({
    name: camel(n.slice(2)),
    size: px(v),
    height: calc(tw.get(`${n}--line-height`), twLookup),
  }))

const lines = [
  '// SPDX-License-Identifier: MIT',
  '//',
  '// GENERATED by tool/make_tokens.mjs from ui/src/styles/app.css (with the',
  "// stylesheets it imports), ui/src/theme/theme.ts and Tailwind's theme.css.",
  '// Do not edit: change the CSS and run `node tool/make_tokens.mjs`.',
  '',
  "import 'package:flutter/animation.dart';",
  "import 'package:flutter/painting.dart';",
  '',
  "import 'css_color.dart';",
  '',
  "/// `THEME_TOKENS`: the tokens a host overrides, by the web's names.",
  'const ecThemeTokens = <String>[',
  ...themeTokens.map((t) => `  '${t}',`),
  '];',
  '',
  "/// The editor's color tokens for one theme: app.css's custom properties.",
  'final class EcColors {',
  '  const EcColors({',
  ...allFields.map((f) => `    required this.${f},`),
  '  });',
  '',
  ...fields.flatMap((f) => [`  /// \`--${f.token}\``, `  final Color ${f.field};`, '']),
  ...derivedFields.flatMap((d) => [
    `  /// \`--color-${d.name}\`: \`${d.value}\``,
    `  final Color ${d.field};`,
    '',
  ]),
  ...aliases.flatMap((a) => [
    `  /// \`--color-${a.name}\`: \`${a.value}\``,
    `  Color get ${camel(a.name)} => ${camel(a.target)};`,
    '',
  ]),
  ...palette(dark, 'dark'),
  '',
  ...palette(light, 'light'),
  '',
  '  /// The token [name], as `THEME_TOKENS` names it; null for an unknown name.',
  '  Color? operator [](String name) => switch (name) {',
  ...fields.map((f) => `    '${f.token}' => ${f.field},`),
  '    _ => null,',
  '  };',
  '',
  '  /// With the token [name] set to [value]; the tokens derived from it follow.',
  '  /// An unknown name is an [ArgumentError].',
  '  EcColors withToken(String name, Color value) {',
  '    final next = switch (name) {',
  ...fields.map((f) => `      '${f.token}' => copyWith(${f.field}: value),`),
  "      _ => throw ArgumentError.value(name, 'name', 'Not a color token'),",
  '    };',
  '    return switch (name) {',
  ...derivedFields.map(
    (d) =>
      `      ${d.deps.map((dep) => `'${dep}'`).join(' || ')} => next.copyWith(${d.field}: ${dartDerivation(d)}),`,
  ),
  '      _ => next,',
  '    };',
  '  }',
  '',
  '  EcColors copyWith({',
  ...allFields.map((f) => `    Color? ${f},`),
  '  }) => EcColors(',
  ...allFields.map((f) => `    ${f}: ${f} ?? this.${f},`),
  '  );',
  '',
  '  static EcColors lerp(EcColors a, EcColors b, double t) => EcColors(',
  ...allFields.map((f) => `    ${f}: Color.lerp(a.${f}, b.${f}, t)!,`),
  '  );',
  '',
  '  @override',
  '  bool operator ==(Object other) =>',
  '      other is EcColors &&',
  ...allFields.map((f, i) => `      other.${f} == ${f}${i === allFields.length - 1 ? ';' : ' &&'}`),
  '',
  '  @override',
  '  int get hashCode => Object.hashAll([',
  ...allFields.map((f) => `    ${f},`),
  '  ]);',
  '}',
  '',
  '/// The timeline\'s item and marker hues (`@theme` in features/timeline/theme.css):',
  '/// data, not chrome, so the same in both themes.',
  'abstract final class EcFixedColors {',
  ...fixedColors.flatMap(([name, value]) => [
    `  /// \`${name}\`: \`${value}\``,
    `  static const ${camel(name.slice('--color-'.length))} = ${dartColor(parseColor(value, () => undefined))};`,
    '',
  ]),
  '}',
  '',
  "/// `--radius` and the radii app.css derives from it (`@theme inline`).",
  'final class EcRadii {',
  '  const EcRadii([this.radius = base]);',
  '',
  `  /// \`--radius: ${dark.get('--radius')}\``,
  `  static const base = ${trimNum(radius)};`,
  '',
  '  final double radius;',
  '',
  ...radii.flatMap((r) => [`  /// \`rounded-${r.name}\`: \`${r.value}\``, `  double get ${r.name} => ${r.expr};`, '']),
  "  /// Bare `rounded`: Tailwind's own `--radius`, which app.css's doesn't replace.",
  `  static const rounded = ${trimNum(px(tw.get('--radius')))};`,
  '}',
  '',
  "/// app.css's easings (`@theme`) and animation durations.",
  'abstract final class EcMotionTokens {',
  ...eases.flatMap(([name, value]) => [
    `  /// \`${name}\``,
    `  static const ${camel(name.slice(2))} = ${cubic(value)};`,
    '',
  ]),
  ...animations.flatMap((a) => [
    `  /// \`.animate-${a.name}\``,
    `  static const ${camel(a.name)} = Duration(milliseconds: ${Math.round(a.ms)});`,
    '',
  ]),
  '}',
  '',
  "/// Tailwind's defaults the kit's classes resolve to (Tailwind's theme.css).",
  'abstract final class EcTailwind {',
  `  /// \`--spacing\`: one step of \`p-1\`, \`gap-1\`, \`h-1\`.`,
  `  static const spacing = ${trimNum(px(tw.get('--spacing')))};`,
  '',
  ...twText.flatMap((t) => [
    `  /// \`${t.name.replace(/^text/, 'text-').toLowerCase()}\`: size and line height (× size).`,
    `  static const ${t.name} = (size: ${trimNum(t.size)}, height: ${trimNum(t.height)});`,
    '',
  ]),
  ...[...tw]
    .filter(([n]) => /^--(tracking|leading)-/.test(n))
    .flatMap(([n, v]) => [`  /// \`${n}: ${v}\``, `  static const ${camel(n.slice(2))} = ${trimNum(parseFloat(v))};`, '']),
  ...[...tw]
    .filter(([n]) => /^--shadow(-[a-z0-9]+)?$/.test(n) && n !== '--shadow-inner')
    .flatMap(([n, v]) => [
      `  /// \`${n}: ${v}\``,
      `  static const ${camel(n.slice(2))} = <BoxShadow>[`,
      ...shadows(v).map((s) => `    ${s},`),
      '  ];',
      '',
    ]),
  ...[...tw]
    .filter(([n]) => /^--ease-/.test(n))
    .flatMap(([n, v]) => [`  /// \`${n}\``, `  static const ${camel(n.slice(2))} = ${cubic(v)};`, '']),
  '  /// `--default-transition-duration` and timing: a bare `transition`.',
  `  static const transitionDuration = Duration(milliseconds: ${ms(tw.get('--default-transition-duration'))});`,
  `  static const transitionCurve = ${cubic(tw.get('--default-transition-timing-function'))};`,
  '',
  ...[...tw]
    .filter(([n]) => /^--breakpoint-/.test(n))
    .flatMap(([n, v]) => [`  /// \`${n}: ${v}\``, `  static const ${camel(n.slice(2))} = ${trimNum(px(v))};`, '']),
  '}',
  '',
  "/// svelte-sonner's dark toaster, which the web's toasts draw with whatever",
  '/// the theme (its stylesheet outranks the kit\'s classes).',
  'abstract final class EcSonnerColors {',
  `  /// \`--border-radius\``,
  `  static const radius = ${trimNum(sonnerRadius)};`,
  '',
  ...sonner.flatMap((s) => [
    `  /// \`${s.css}\``,
    `  static const ${s.name} = ${dartColor(s.color)};`,
    '',
  ]),
  '}',
  '',
]

writeFileSync(out, lines.join('\n'))
execFileSync('dart', ['format', out], { stdio: 'ignore' })
console.log(`${colorTokens.length} color tokens, ${derived.length} derived → ${out}`)

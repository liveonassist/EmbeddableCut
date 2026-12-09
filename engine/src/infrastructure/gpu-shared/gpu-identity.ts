// SPDX-License-Identifier: MIT

/**
 * What a GPU is: its name, and whether it's integrated.
 *
 * WebGPU's `GPUAdapterInfo` gives a vendor and an architecture (`intel`,
 * `xe-lpg`), and in Chrome leaves `device` and `description` empty unless a
 * developer flag is on. That's enough for Intel, Apple and NVIDIA, but not to
 * tell an AMD APU from a Radeon card, nor to put a name in front of a user.
 * WebGL's renderer string for the same power preference names the part
 * ("ANGLE (AMD, AMD Radeon(TM) 780M (0x000015BF) Direct3D11 …)"), so the
 * editor reads that beside it. Firefox gives a coarser family name there, and
 * Safari only "Apple GPU".
 */

import type { GpuAdapterSummary } from './gpu-status'

/** How a GPU sits in its computer. `unknown` where nothing said. */
export type GpuKind = 'integrated' | 'discrete' | 'unknown'

const renderers = new Map<string, string>()

/**
 * The GPU's name as WebGL gives it for `powerPreference`, read once per page;
 * empty where there's no WebGL or it hides the name. Reads it unmasked where
 * the plain parameter is masked (Chrome's "WebKit WebGL").
 */
export function readGpuRenderer(powerPreference?: GPUPowerPreference): string {
  const key = powerPreference ?? 'default'
  const known = renderers.get(key)
  if (known !== undefined) return known
  let renderer = ''
  // OffscreenCanvas only: every browser with WebGPU has it, workers included,
  // and a test DOM without WebGL has none to complain about.
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const gl = new OffscreenCanvas(1, 1).getContext('webgl', {
        powerPreference: key,
      }) as WebGLRenderingContext | null
      if (gl && typeof gl.getParameter === 'function') {
        const plain = String(gl.getParameter(gl.RENDERER) ?? '')
        if (plain && !/^(webkit webgl|mozilla)$/i.test(plain)) renderer = plain
        else {
          const debug = gl.getExtension('WEBGL_debug_renderer_info')
          if (debug) renderer = String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? '')
        }
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    } catch {
      renderer = ''
    }
  }
  renderers.set(key, renderer)
  return renderer
}

/**
 * The part's name from a WebGL renderer string, without the translation
 * layer around it: "AMD Radeon 780M" from Chrome's ANGLE string on Direct3D,
 * Metal, OpenGL or Vulkan, or Firefox's family name as it is.
 */
export function gpuNameFromRenderer(renderer: string): string {
  let name = renderer.trim()
  const angle = /^ANGLE \((.*)\)$/.exec(name)
  if (angle) {
    // "Vendor, Name, Backend", where Mesa's name carries commas in parentheses.
    const parts = splitTopLevel(angle[1]!)
    name = parts.length > 1 ? parts[1]! : parts[0]!
    const vulkan = /^Vulkan [\d.]+ \((.*)\)$/.exec(name)
    if (vulkan) name = vulkan[1]!
  }
  return name
    .replace(/^ANGLE Metal Renderer:\s*/i, '')
    .replace(/^Mesa\s+/i, '')
    .replace(/\s*\(0x[0-9a-f]+\)/gi, '')
    .replace(/\s+Direct3D\d+.*$/i, '')
    .replace(/\s+\((radeonsi|iris|crocus|llvmpipe|nvk|zink|ANV|RADV)[^)]*\)/gi, '')
    .replace(/\/PCIe\/SSE2$/i, '')
    .replace(/,?\s*or similar$/i, '')
    .replace(/\((R|TM)\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '(') depth++
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

const VENDOR_NAMES: Record<string, string> = {
  intel: 'Intel',
  nvidia: 'NVIDIA',
  amd: 'AMD',
  ati: 'AMD',
  apple: 'Apple',
  qualcomm: 'Qualcomm',
  arm: 'Arm',
  'img-tec': 'Imagination',
  imagination: 'Imagination',
  microsoft: 'Microsoft',
}

function architectureName(architecture: string): string {
  return architecture
    .split('-')
    .filter(Boolean)
    .map((part) =>
      /^(xe|gcn|rdna)$/i.test(part)
        ? part === 'xe'
          ? 'Xe'
          : part.toUpperCase()
        : /^(\d+)?(lp|hp|lpg|hpg)$/i.test(part)
          ? part.toUpperCase()
          : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join(' ')
}

/**
 * A name to show for an adapter: the part's name where WebGL or the adapter
 * gives one, else its vendor and architecture ("Intel Xe LPG"). Empty when the
 * browser said nothing at all.
 */
export function gpuDisplayName(adapter: GpuAdapterSummary): string {
  const named = gpuNameFromRenderer(adapter.renderer ?? '')
  // Safari says only "Apple GPU": the adapter's own words are no worse.
  if (named && !/^(apple gpu|webkit webgl)$/i.test(named)) return named
  if (adapter.description) return gpuNameFromRenderer(adapter.description)
  const vendor = VENDOR_NAMES[adapter.vendor.toLowerCase()] ?? adapter.vendor
  return [vendor, architectureName(adapter.architecture)].filter(Boolean).join(' ')
}

/**
 * Whether a GPU is integrated, from its vendor, architecture and names:
 * - Intel's are, except Arc A- and B-series cards and Iris Xe MAX (Chrome
 *   calls their architectures `gen-12hp` and `xe-2hpg`);
 * - AMD's APUs are (Radeon Graphics, the 680M/780M/890M family, Vega
 *   Graphics, the Steam Deck); Radeon RX and Pro cards aren't, and without a
 *   name the two can't be told apart;
 * - Apple Silicon, Qualcomm Adreno, Arm Mali and Imagination PowerVR always
 *   are; NVIDIA's are cards, but for Tegra.
 */
export function classifyGpu(adapter: GpuAdapterSummary): GpuKind {
  const vendor = adapter.vendor.toLowerCase()
  const name = `${adapter.renderer ?? ''} ${adapter.description}`
  if (vendor === 'apple' || /\bApple M\d/i.test(name)) return 'integrated'
  if (vendor === 'qualcomm' || /Adreno/i.test(name)) return 'integrated'
  if (vendor === 'arm' || /\b(Mali|Immortalis)\b/i.test(name)) return 'integrated'
  if (vendor === 'img-tec' || vendor === 'imagination' || /PowerVR/i.test(name)) return 'integrated'
  if (vendor === 'intel' || /\bIntel\b/i.test(name)) {
    if (/hp/i.test(adapter.architecture)) return 'discrete'
    if (/Arc(\(TM\))? [AB]\d{3}|Iris(\(R\))? Xe MAX|\bDG[12]\b/i.test(name)) return 'discrete'
    return 'integrated'
  }
  if (vendor === 'amd' || vendor === 'ati' || /\b(AMD|ATI|Radeon)\b/i.test(name)) {
    if (/\bRX\b|Radeon(\(TM\))? Pro|FirePro|Instinct|Frontier/i.test(name)) return 'discrete'
    if (
      /Radeon(\(TM\))? Graphics|Radeon(\(TM\))? \d{3,4}M\b|Vega \d+|Radeon(\(TM\))? Vega( Mobile)? Graphics|Custom GPU 0405|Van ?Gogh|gfx(90c|1035|1036|1037|1103|1150|1151|1152)/i.test(
        name,
      )
    )
      return 'integrated'
    return 'unknown'
  }
  if (vendor === 'nvidia' || /\b(NVIDIA|GeForce|Quadro)\b/i.test(name)) {
    return /Tegra|Orin|Xavier/i.test(name) ? 'integrated' : 'discrete'
  }
  return 'unknown'
}

export function looksIntegrated(adapter: GpuAdapterSummary): boolean {
  return classifyGpu(adapter) === 'integrated'
}

/**
 * Integrated in a computer that may also have a discrete GPU: Intel's and
 * AMD's, which laptops pair with NVIDIA or Radeon cards. An Apple Silicon Mac
 * or a Snapdragon laptop has no other GPU to move to.
 */
export function mayHaveFasterGpu(adapter: GpuAdapterSummary): boolean {
  if (!looksIntegrated(adapter)) return false
  const vendor = adapter.vendor.toLowerCase()
  const name = `${adapter.renderer ?? ''} ${adapter.description}`
  return (
    vendor === 'intel' ||
    vendor === 'amd' ||
    vendor === 'ati' ||
    (!vendor && /\b(Intel|AMD|Radeon)\b/i.test(name))
  )
}

/** @internal Tests only. */
export function resetGpuRenderersForTests(): void {
  renderers.clear()
}

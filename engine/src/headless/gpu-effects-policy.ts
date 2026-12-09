// SPDX-License-Identifier: MIT

/**
 * What a render does with GPU effects where WebGPU is unavailable.
 *
 * - `'require'`, the default: refuse to render. GPU effects have no Canvas2D
 *   fallback, and a server render must not quietly drop them.
 * - `'skip-if-unavailable'`: render without them, as the editor's preview does
 *   in that browser, and say so with a `WEBGPU_EFFECTS_SKIPPED` warning.
 */
export type GpuEffectsPolicy = 'require' | 'skip-if-unavailable'

export interface GpuFallbackFinding {
  code: 'WEBGPU_EFFECTS_SKIPPED' | 'WEBGPU_TRANSITION_FALLBACK'
  message: string
}

/**
 * Decides what a render without WebGPU gives up, under `policy`. Throws when
 * the render uses GPU effects and the policy requires them.
 */
export function gpuFallbackFindings(input: {
  usesGpuEffects: boolean
  hasTransitions: boolean
  gpuAvailable: boolean
  policy?: GpuEffectsPolicy
}): GpuFallbackFinding[] {
  if (input.gpuAvailable) return []
  const findings: GpuFallbackFinding[] = []
  if (input.usesGpuEffects) {
    if (input.policy !== 'skip-if-unavailable') {
      throw new Error(
        'This project uses GPU effects but WebGPU is unavailable in this environment, ' +
          'so effects cannot render. It needs Chrome with --enable-unsafe-webgpu and a ' +
          'WebGPU adapter.',
      )
    }
    findings.push({
      code: 'WEBGPU_EFFECTS_SKIPPED',
      message: 'WebGPU unavailable; GPU effects are left out, as the preview leaves them out',
    })
  }
  if (input.hasTransitions) {
    findings.push({
      code: 'WEBGPU_TRANSITION_FALLBACK',
      message: 'WebGPU unavailable; transitions will use the Canvas2D fallback',
    })
  }
  return findings
}

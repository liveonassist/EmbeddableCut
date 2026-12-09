// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import { gpuFallbackFindings } from './gpu-effects-policy'

const codes = (findings: Array<{ code: string }>) => findings.map((finding) => finding.code)

describe('gpuFallbackFindings', () => {
  it('refuses GPU effects without WebGPU unless told to skip them', () => {
    const input = { usesGpuEffects: true, hasTransitions: false, gpuAvailable: false }

    expect(() => gpuFallbackFindings(input)).toThrow(/WebGPU is unavailable/)
    expect(() => gpuFallbackFindings({ ...input, policy: 'require' })).toThrow(
      /WebGPU is unavailable/,
    )
    expect(codes(gpuFallbackFindings({ ...input, policy: 'skip-if-unavailable' }))).toEqual([
      'WEBGPU_EFFECTS_SKIPPED',
    ])
  })

  it('reports both what it skips and what falls back', () => {
    expect(
      codes(
        gpuFallbackFindings({
          usesGpuEffects: true,
          hasTransitions: true,
          gpuAvailable: false,
          policy: 'skip-if-unavailable',
        }),
      ),
    ).toEqual(['WEBGPU_EFFECTS_SKIPPED', 'WEBGPU_TRANSITION_FALLBACK'])
  })

  it('gives nothing up where WebGPU is available', () => {
    expect(
      gpuFallbackFindings({ usesGpuEffects: true, hasTransitions: true, gpuAvailable: true }),
    ).toEqual([])
  })
})

// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import { isSoftwareAdapter } from './software-adapter'

function adapterInfo(
  fields: Partial<GPUAdapterInfo> & { isFallbackAdapter?: boolean } = {},
): GPUAdapterInfo {
  return {
    vendor: '',
    architecture: '',
    device: '',
    description: '',
    ...fields,
  } as GPUAdapterInfo
}

describe('isSoftwareAdapter', () => {
  it('returns false for hardware GPU adapters across vendors', () => {
    expect(
      isSoftwareAdapter(
        adapterInfo({
          vendor: 'nvidia',
          architecture: 'ada',
          description: 'NVIDIA GeForce RTX 4090',
        }),
      ),
    ).toBe(false)
    expect(
      isSoftwareAdapter(
        adapterInfo({
          vendor: 'amd',
          architecture: 'rdna3',
          description: 'AMD Radeon RX 7900 (RADV)',
        }),
      ),
    ).toBe(false)
    expect(
      isSoftwareAdapter(
        adapterInfo({
          vendor: 'intel',
          architecture: 'xe',
          description: 'Intel(R) UHD Graphics 770',
        }),
      ),
    ).toBe(false)
    expect(
      isSoftwareAdapter(
        adapterInfo({ vendor: 'apple', architecture: 'common-3', description: 'Apple M3 Max' }),
      ),
    ).toBe(false)
  })

  it('detects SwiftShader, Mesa software rasterizers, Windows WARP, and fallback adapters', () => {
    expect(
      isSoftwareAdapter(adapterInfo({ vendor: 'google', description: 'Google SwiftShader' })),
    ).toBe(true)
    expect(isSoftwareAdapter(adapterInfo({ description: 'llvmpipe (LLVM 18.1, 256 bits)' }))).toBe(
      true,
    )
    expect(isSoftwareAdapter(adapterInfo({ description: 'lavapipe' }))).toBe(true)
    expect(
      isSoftwareAdapter(
        adapterInfo({ vendor: 'microsoft', description: 'Microsoft Basic Render Driver' }),
      ),
    ).toBe(true)
    expect(
      isSoftwareAdapter(
        adapterInfo({ vendor: 'microsoft', architecture: 'warp', description: 'D3D12 WARP' }),
      ),
    ).toBe(true)
    expect(isSoftwareAdapter(adapterInfo({ description: 'ANGLE (Microsoft, Direct3D11)' }))).toBe(
      true,
    )
    expect(isSoftwareAdapter(adapterInfo({ isFallbackAdapter: true }))).toBe(true)
  })
})

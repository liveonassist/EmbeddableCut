// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import {
  classifyGpu,
  gpuDisplayName,
  gpuNameFromRenderer,
  mayHaveFasterGpu,
  type GpuKind,
} from './gpu-identity'
import type { GpuAdapterSummary } from './gpu-status'

const adapter = (vendor: string, renderer = '', architecture = ''): GpuAdapterSummary => ({
  vendor,
  architecture,
  device: '',
  description: '',
  renderer,
})

describe('GPU identity', () => {
  // Renderer strings as Chrome (ANGLE on Direct3D, Metal, OpenGL, Vulkan) and
  // Firefox report them, with the name to show and the kind of part.
  const cases: Array<[string, string, string, GpuKind]> = [
    // AMD APUs, from Vega to Strix Point, and the Steam Deck
    [
      'amd',
      'ANGLE (AMD, AMD Radeon(TM) 780M (0x000015BF) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'AMD Radeon 780M',
      'integrated',
    ],
    [
      'amd',
      'ANGLE (AMD, AMD Radeon(TM) 890M Graphics (0x0000150E) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'AMD Radeon 890M Graphics',
      'integrated',
    ],
    [
      'amd',
      'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001681) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'AMD Radeon Graphics',
      'integrated',
    ],
    [
      'amd',
      'ANGLE (AMD, AMD Radeon(TM) Vega 8 Graphics (0x000015D8) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'AMD Radeon Vega 8 Graphics',
      'integrated',
    ],
    [
      'amd',
      'ANGLE (AMD, AMD Custom GPU 0405 (radeonsi, vangogh, LLVM 15.0.7, DRM 3.54), OpenGL 4.6)',
      'AMD Custom GPU 0405',
      'integrated',
    ],
    // AMD cards, including laptop ones named like APUs but for "RX"
    [
      'amd',
      'ANGLE (AMD, AMD Radeon RX 7600M XT (0x00007480) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'AMD Radeon RX 7600M XT',
      'discrete',
    ],
    [
      'amd',
      'ANGLE (AMD, AMD Radeon RX 7900 XTX (0x0000744C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'AMD Radeon RX 7900 XTX',
      'discrete',
    ],
    // Intel: integrated from UHD to Lunar Lake's Arc 140V; Arc A and B cards aren't
    [
      'intel',
      'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Intel UHD Graphics 620',
      'integrated',
    ],
    [
      'intel',
      'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Intel Iris Xe Graphics',
      'integrated',
    ],
    [
      'intel',
      'ANGLE (Intel, Intel(R) Arc(TM) Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Intel Arc Graphics',
      'integrated',
    ],
    [
      'intel',
      'ANGLE (Intel, Intel(R) Arc(TM) 140V GPU (16GB) (0x000064A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Intel Arc 140V GPU (16GB)',
      'integrated',
    ],
    [
      'intel',
      'ANGLE (Intel, Mesa Intel(R) Graphics (RPL-P), OpenGL 4.6 (Core Profile) Mesa 24.0.5)',
      'Intel Graphics (RPL-P)',
      'integrated',
    ],
    [
      'intel',
      'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics (0x000056A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Intel Arc A770 Graphics',
      'discrete',
    ],
    [
      'intel',
      'ANGLE (Intel, Intel(R) Arc(TM) B580 Graphics (0x0000E20B) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Intel Arc B580 Graphics',
      'discrete',
    ],
    // Apple Silicon, Snapdragon and Arm: always integrated
    [
      'apple',
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)',
      'Apple M2 Pro',
      'integrated',
    ],
    [
      'qualcomm',
      'ANGLE (Qualcomm, Qualcomm(R) Adreno(TM) X1-85 GPU (0x0C36) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Qualcomm Adreno X1-85 GPU',
      'integrated',
    ],
    ['arm', 'ANGLE (ARM, Mali-G710 MC10, OpenGL ES 3.2)', 'Mali-G710 MC10', 'integrated'],
    // NVIDIA, on Direct3D and on Vulkan
    [
      'nvidia',
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028E0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'NVIDIA GeForce RTX 4060 Laptop GPU',
      'discrete',
    ],
    [
      'nvidia',
      'ANGLE (NVIDIA, Vulkan 1.3.277 (NVIDIA GeForce RTX 4090 (0x00002684)), NVIDIA)',
      'NVIDIA GeForce RTX 4090',
      'discrete',
    ],
    // Firefox's family names say too little to tell an APU
    ['amd', 'Radeon R9 200 Series, or similar', 'Radeon R9 200 Series', 'unknown'],
  ]

  it.each(cases)('%s: %s', (vendor, renderer, name, kind) => {
    expect(gpuNameFromRenderer(renderer)).toBe(name)
    expect(gpuDisplayName(adapter(vendor, renderer))).toBe(name)
    expect(classifyGpu(adapter(vendor, renderer))).toBe(kind)
  })

  it('falls back to what WebGPU says where WebGL names nothing', () => {
    expect(classifyGpu(adapter('intel', '', 'xe-lpg'))).toBe('integrated')
    expect(classifyGpu(adapter('intel', '', 'gen-12hp'))).toBe('discrete')
    expect(classifyGpu(adapter('intel', '', 'xe-2hpg'))).toBe('discrete')
    expect(classifyGpu(adapter('nvidia', '', 'ada'))).toBe('discrete')
    // AMD's APUs share architectures with its cards.
    expect(classifyGpu(adapter('amd', '', 'rdna-3'))).toBe('unknown')
    expect(gpuDisplayName(adapter('intel', '', 'xe-lpg'))).toBe('Intel Xe LPG')
    expect(gpuDisplayName(adapter('amd', '', 'rdna-3'))).toBe('AMD RDNA 3')
    // Safari only says "Apple GPU".
    expect(gpuDisplayName(adapter('apple', 'Apple GPU', 'metal-3'))).toBe('Apple Metal 3')
    expect(gpuDisplayName(adapter(''))).toBe('')
  })

  it('advises a faster GPU only where a computer can have one', () => {
    const named = (vendor: string, renderer: string) => mayHaveFasterGpu(adapter(vendor, renderer))
    expect(
      named('intel', 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11)'),
    ).toBe(true)
    expect(named('amd', 'ANGLE (AMD, AMD Radeon(TM) 780M (0x000015BF) Direct3D11)')).toBe(true)
    expect(
      named('apple', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)'),
    ).toBe(false)
    expect(named('qualcomm', 'ANGLE (Qualcomm, Qualcomm(R) Adreno(TM) X1-85 GPU)')).toBe(false)
    expect(named('nvidia', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU)')).toBe(false)
  })
})

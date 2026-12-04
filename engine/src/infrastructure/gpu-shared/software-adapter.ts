// SPDX-License-Identifier: MIT

/**
 * Whether a WebGPU adapter rasterizes on the CPU: Chrome's SwiftShader, or
 * Mesa's llvmpipe and lavapipe. AMD and Intel GPUs also run on Mesa (RADV,
 * ANV), so "Mesa" alone means nothing.
 */
export function isSoftwareAdapter(info: GPUAdapterInfo): boolean {
  if ((info as GPUAdapterInfo & { isFallbackAdapter?: boolean }).isFallbackAdapter) return true
  const name = `${info.vendor} ${info.architecture} ${info.description}`
  return /swiftshader|llvmpipe|lavapipe|software rasterizer/i.test(name)
}

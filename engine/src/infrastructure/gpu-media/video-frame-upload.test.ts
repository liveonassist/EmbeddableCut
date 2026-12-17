// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { setReadbackDevice } from '@/infrastructure/gpu-shared/gpu-readback'
import { createGpuRenderPipelineMocks } from '@/infrastructure/gpu-test-helpers'
import { VideoFrameUploader } from './video-frame-upload'

describe('VideoFrameUploader', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['copies it', false],
    ['reads it back as planes', true],
  ])(
    'leaves a frame larger than the device’s textures to the caller where it %s',
    async (_, readback) => {
      vi.stubGlobal('GPUBufferUsage', { COPY_DST: 8, UNIFORM: 64 })
      vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 })
      vi.stubGlobal('GPUShaderStage', { FRAGMENT: 2 })
      const sizes: number[][] = []
      const texture = (width: number, height: number) => {
        sizes.push([width, height])
        return { width, height, createView: vi.fn(), destroy: vi.fn() } as unknown as GPUTexture
      }
      const { device } = createGpuRenderPipelineMocks({
        device: {
          limits: { maxTextureDimension2D: 64 },
          lost: new Promise(() => {}),
          createTexture: vi.fn(({ size: [width, height] }) => texture(width, height)),
          createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn() })),
        },
        queue: { copyExternalImageToTexture: vi.fn(), writeTexture: vi.fn() },
      })
      if (readback) setReadbackDevice(device as unknown as GPUDevice)
      const pool = { acquire: vi.fn(texture), release: vi.fn() }
      const uploader = new VideoFrameUploader(device as unknown as GPUDevice, pool)
      const frame = {
        format: 'I420',
        colorSpace: { matrix: 'bt709', transfer: 'bt709', primaries: 'bt709', fullRange: false },
        visibleRect: { x: 0, y: 0, width: 96, height: 48 },
        displayWidth: 96,
        displayHeight: 48,
        allocationSize: () => 96 * 48 * 1.5,
        copyTo: async () => [
          { offset: 0, stride: 96 },
          { offset: 96 * 48, stride: 48 },
          { offset: 96 * 48 * 1.25, stride: 48 },
        ],
      } as unknown as VideoFrame

      await expect(uploader.upload(frame, 0)).resolves.toBeNull()
      expect(sizes.every(([width, height]) => width! <= 64 && height! <= 64)).toBe(true)
    },
  )
})

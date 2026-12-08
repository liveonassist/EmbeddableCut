// SPDX-License-Identifier: MIT

import { gpuCanvasReachesCanvas2d } from '@/infrastructure/gpu-effects/canvas-readback'
import { gpuReadbackWorks } from '@/infrastructure/gpu-shared/gpu-readback'
import { isSoftwareAdapter } from '@/infrastructure/gpu-shared/software-adapter'
import { useSystemHealthStore } from './store'
import type { EnvironmentSelfTestCodecSupport, EnvironmentSelfTestResult } from './types'

const DECODE_CODECS: Record<keyof EnvironmentSelfTestCodecSupport, string> = {
  h264: 'avc1.640028',
  hevc: 'hvc1.1.6.L120.90',
  vp9: 'vp09.00.10.08',
  av1: 'av01.0.04M.08',
}

async function probeDecode(
  hardwareAcceleration: HardwareAcceleration,
): Promise<EnvironmentSelfTestCodecSupport> {
  const result: EnvironmentSelfTestCodecSupport = {
    h264: false,
    hevc: false,
    vp9: false,
    av1: false,
  }
  if (typeof VideoDecoder === 'undefined') return result
  await Promise.all(
    (Object.keys(DECODE_CODECS) as Array<keyof EnvironmentSelfTestCodecSupport>).map(
      async (key) => {
        try {
          const support = await VideoDecoder.isConfigSupported({
            codec: DECODE_CODECS[key],
            codedWidth: 1920,
            codedHeight: 1080,
            hardwareAcceleration,
          })
          result[key] = Boolean(support.supported)
        } catch {
          result[key] = false
        }
      },
    ),
  )
  return result
}

async function probeVideoEncoders(): Promise<{ h264: boolean; vp9: boolean; av1: boolean }> {
  const out = { h264: false, vp9: false, av1: false }
  if (typeof VideoEncoder === 'undefined') return out
  const configs = {
    h264: 'avc1.4D4028',
    vp9: 'vp09.00.10.08',
    av1: 'av01.0.04M.08',
  } as const
  await Promise.all(
    (Object.keys(configs) as Array<keyof typeof configs>).map(async (key) => {
      try {
        const support = await VideoEncoder.isConfigSupported({
          codec: configs[key],
          width: 1920,
          height: 1080,
          bitrate: 5_000_000,
          framerate: 30,
        })
        out[key] = Boolean(support.supported)
      } catch {
        out[key] = false
      }
    }),
  )
  return out
}

async function probeAudioEncoders(): Promise<{ aac: boolean; opus: boolean }> {
  const out = { aac: false, opus: false }
  if (typeof AudioEncoder === 'undefined') return out
  await Promise.all([
    AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: 48_000,
      numberOfChannels: 2,
      bitrate: 128_000,
    })
      .then((res) => {
        out.aac = Boolean(res.supported)
      })
      .catch(() => {}),
    AudioEncoder.isConfigSupported({
      codec: 'opus',
      sampleRate: 48_000,
      numberOfChannels: 2,
      bitrate: 128_000,
    })
      .then((res) => {
        out.opus = Boolean(res.supported)
      })
      .catch(() => {}),
  ])
  return out
}

async function probeWebGpu(): Promise<EnvironmentSelfTestResult['webgpu']> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return {
      supported: false,
      software: false,
      adapter: null,
      maxTextureDimension2D: null,
      canvas2dInterop: false,
      readbackWorks: false,
      shaderFrameMs: null,
      error: 'navigator.gpu unavailable',
    }
  }
  let device: GPUDevice | null = null
  try {
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter) {
      return {
        supported: false,
        software: false,
        adapter: null,
        maxTextureDimension2D: null,
        canvas2dInterop: false,
        readbackWorks: false,
        shaderFrameMs: null,
        error: 'No WebGPU adapter available',
      }
    }
    device = await adapter.requestDevice()
    const info = (adapter.info ?? device.adapterInfo ?? {}) as GPUAdapterInfo
    const software = isSoftwareAdapter(info)
    const canvas2dInterop = await gpuCanvasReachesCanvas2d(device)
    const readbackWorks = await gpuReadbackWorks(device)

    let shaderFrameMs: number | null = null
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(256, 256)
      const ctx = canvas.getContext('webgpu')
      if (ctx) {
        ctx.configure({
          device,
          format: navigator.gpu.getPreferredCanvasFormat(),
          alphaMode: 'premultiplied',
        })
        const t0 = performance.now()
        for (let i = 0; i < 5; i++) {
          const encoder = device.createCommandEncoder()
          encoder
            .beginRenderPass({
              colorAttachments: [
                {
                  view: ctx.getCurrentTexture().createView(),
                  loadOp: 'clear',
                  storeOp: 'store',
                  clearValue: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
                },
              ],
            })
            .end()
          device.queue.submit([encoder.finish()])
        }
        await device.queue.onSubmittedWorkDone?.()
        shaderFrameMs = Math.round(((performance.now() - t0) / 5) * 100) / 100
      }
    }

    return {
      supported: true,
      software,
      adapter: {
        vendor: info.vendor ?? '',
        architecture: info.architecture ?? '',
        device: info.device ?? '',
        description: info.description ?? '',
      },
      maxTextureDimension2D: device.limits?.maxTextureDimension2D ?? null,
      canvas2dInterop,
      readbackWorks,
      shaderFrameMs,
      error: null,
    }
  } catch (error) {
    return {
      supported: false,
      software: false,
      adapter: null,
      maxTextureDimension2D: null,
      canvas2dInterop: false,
      readbackWorks: false,
      shaderFrameMs: null,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    try {
      device?.destroy()
    } catch {
      // Ignore cleanup errors on temporary probe device.
    }
  }
}

/**
 * Runs a fast synthetic WebGPU + WebCodecs probe without disturbing the editor's
 * cached EffectsPipeline device and stores the result in `useSystemHealthStore`.
 */
export async function runEnvironmentSelfTest(): Promise<EnvironmentSelfTestResult> {
  const store = useSystemHealthStore.getState()
  store.setSelfTestRunning(true)
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
  try {
    const [webgpu, decodeHardware, decodeAny, encodeVideo, encodeAudio] = await Promise.all([
      probeWebGpu(),
      probeDecode('prefer-hardware'),
      probeDecode('no-preference'),
      probeVideoEncoders(),
      probeAudioEncoders(),
    ])
    const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const result: EnvironmentSelfTestResult = {
      ranAt: Date.now(),
      durationMs: Math.max(1, Math.round(finishedAt - startedAt)),
      webgpu,
      decodeHardware,
      decodeAny,
      encodeVideo,
      encodeAudio,
    }
    store.setSelfTestResult(result)
    return result
  } finally {
    useSystemHealthStore.getState().setSelfTestRunning(false)
  }
}

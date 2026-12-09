// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'
import { evaluateSystemHealth, type HealthEvaluationInput } from './evaluate'

function baseInput(overrides: Partial<HealthEvaluationInput> = {}): HealthEvaluationInput {
  return {
    nowMs: 10_000,
    playback: {
      frameTimeEmaMs: 12,
      frameBudgetMs: 33.3,
      effectiveQuality: 1,
      userQuality: 1,
      adaptiveDowngrades: 0,
      recentStalls: 0,
      longTaskCount: 0,
      maxLongTaskMs: 0,
      hardwareConcurrency: 8,
      ...overrides.playback,
    },
    gpu: {
      status: {
        path: 'webgpu',
        software: false,
        adapter: {
          vendor: 'nvidia',
          architecture: 'ada',
          device: '0x2684',
          description: 'NVIDIA GeForce RTX 4090',
        },
        limits: {
          maxTextureDimension2D: 16384,
          maxBufferSize: 1_000_000_000,
          maxStorageBufferBindingSize: 134_217_728,
        },
        fallbackReason: null,
        deviceLostCount: 0,
        oomErrorCount: 0,
        uncapturedErrorCount: 0,
        lastError: null,
        recentErrors: [],
        safeMode: false,
        preference: 'default',
        adapterOptions: null,
        recovery: 'idle',
        recoveredCount: 0,
        decode: { hardware: 0, other: 0, last: null },
        frameUpload: null,
        updatedAt: 10_000,
      },
      vramUsedBytes: 50_000_000,
      vramBudgetBytes: 512_000_000,
      ...overrides.gpu,
    },
    memory: {
      jsHeapUsedBytes: 200_000_000,
      jsHeapLimitBytes: 2_000_000_000,
      deviceMemoryGb: 16,
      storageUsedBytes: 100_000_000,
      storageQuotaBytes: 10_000_000_000,
      storagePersisted: true,
      recentCacheEvictions: 0,
      ...overrides.memory,
    },
    network: {
      online: true,
      stats: {
        bandwidth: 25_000_000,
        reads: {
          interactive: { active: 0, waiting: 0 },
          playback: { active: 0, waiting: 0 },
          normal: { active: 0, waiting: 0 },
          background: { active: 0, waiting: 0 },
        },
      },
      isBuffering: false,
      bufferingMs: 0,
      stallCount: 0,
      ...overrides.network,
    },
  }
}

describe('evaluateSystemHealth', () => {
  it('returns ok across all domains when healthy', () => {
    const snapshot = evaluateSystemHealth(baseInput())
    expect(snapshot.overall).toBe('ok')
    expect(snapshot.cpu.level).toBe('ok')
    expect(snapshot.gpu.level).toBe('ok')
    expect(snapshot.memory.level).toBe('ok')
    expect(snapshot.network.level).toBe('ok')
    expect(snapshot.issues).toEqual([])
  })

  it('flags Windows WARP software GPU and GPU device loss appropriately', () => {
    const warp = evaluateSystemHealth(
      baseInput({
        gpu: {
          status: {
            ...baseInput().gpu.status,
            software: true,
            fallbackReason: 'software-adapter',
            adapter: {
              vendor: 'microsoft',
              architecture: 'warp',
              device: '',
              description: 'Microsoft Basic Render Driver',
            },
          },
          vramUsedBytes: 0,
          vramBudgetBytes: 0,
        },
      }),
    )
    expect(warp.overall).toBe('degraded')
    expect(warp.gpu.level).toBe('degraded')
    expect(warp.issues.map((issue) => issue.code)).toContain('software-gpu')

    const afterLoss = (status: Partial<HealthEvaluationInput['gpu']['status']>) =>
      evaluateSystemHealth(
        baseInput({
          gpu: {
            status: {
              ...baseInput().gpu.status,
              deviceLostCount: 1,
              lastError: {
                ts: 9000,
                kind: 'device-lost',
                reason: 'unknown',
                message: 'DXGI_ERROR_DEVICE_HUNG',
              },
              ...status,
            },
            vramUsedBytes: 0,
            vramBudgetBytes: 0,
          },
        }),
      )

    // Reconnecting: the preview still draws, on the 2D canvas.
    const recovering = afterLoss({
      path: 'canvas2d',
      fallbackReason: 'device-lost',
      recovery: 'recovering',
    })
    expect(recovering.gpu.level).toBe('degraded')
    expect(recovering.issues.map((issue) => issue.code)).toContain('gpu-device-lost')

    // Gave up after repeated losses: critical until the user resets the GPU.
    const exhausted = afterLoss({
      path: 'canvas2d',
      fallbackReason: 'device-lost',
      recovery: 'exhausted',
    })
    expect(exhausted.overall).toBe('critical')
    expect(exhausted.issues.find((issue) => issue.code === 'gpu-device-lost')?.actions).toContain(
      'reset-gpu',
    )

    // Recovered: the loss stays in the counts, not as a standing issue.
    const recovered = afterLoss({ recoveredCount: 1 })
    expect(recovered.overall).toBe('ok')
  })

  it('advises on an integrated GPU only while the preview struggles, and only if allowed', () => {
    const intel = {
      ...baseInput().gpu.status,
      adapter: {
        vendor: 'intel',
        architecture: 'xe-lpg',
        device: '',
        description: 'Intel(R) Arc(TM) Graphics',
      },
    }
    const slow = { ...baseInput().playback, frameTimeEmaMs: 60 }
    const evaluate = (
      selection: { advice: boolean; userCanChoose: boolean },
      playback = slow,
      status = intel,
    ) =>
      evaluateSystemHealth(
        baseInput({
          playback,
          gpu: { status, vramUsedBytes: 0, vramBudgetBytes: 0, selection },
        }),
      ).issues.find((issue) => issue.code === 'integrated-gpu')

    // Only the OS can switch: the advice names the steps, no GPU action.
    const osOnly = evaluate({ advice: true, userCanChoose: false })
    expect(osOnly?.summary).toMatch(/Settings › System › Display › Graphics/)
    expect(osOnly?.actions).not.toContain('choose-gpu')
    // The browser offers the other GPU: point at the choice instead.
    expect(evaluate({ advice: true, userCanChoose: true })?.actions).toContain('choose-gpu')

    expect(evaluate({ advice: false, userCanChoose: false })).toBeUndefined()
    expect(evaluate({ advice: true, userCanChoose: false }, baseInput().playback)).toBeUndefined()
    // Intel's discrete Arc cards are not integrated.
    const arc = { ...intel, adapter: { ...intel.adapter, architecture: 'gen-12hp' } }
    expect(evaluate({ advice: true, userCanChoose: false }, slow, arc)).toBeUndefined()
  })

  it('applies hysteresis to slow-frames so borderline playback does not flicker', () => {
    const first = evaluateSystemHealth(
      baseInput({
        playback: {
          ...baseInput().playback,
          frameTimeEmaMs: 45, // 1.35x of 33.3ms budget -> triggers
        },
      }),
    )
    expect(first.issues.map((i) => i.code)).toContain('slow-frames')

    // At 1.15x (between 1.05x recover and 1.25x enter), issue remains active with original sinceTs.
    const held = evaluateSystemHealth(
      baseInput({
        nowMs: 12_000,
        playback: {
          ...baseInput().playback,
          frameTimeEmaMs: 38,
        },
      }),
      first.issues,
    )
    expect(held.issues.find((i) => i.code === 'slow-frames')?.sinceTs).toBe(10_000)

    // Drops below 1.05x -> clears cleanly.
    const recovered = evaluateSystemHealth(
      baseInput({
        nowMs: 14_000,
        playback: {
          ...baseInput().playback,
          frameTimeEmaMs: 30,
        },
      }),
      held.issues,
    )
    expect(recovered.issues.map((i) => i.code)).not.toContain('slow-frames')
  })

  it('flags memory, storage, and network issues with critical precedence', () => {
    const snapshot = evaluateSystemHealth(
      baseInput({
        memory: {
          ...baseInput().memory,
          jsHeapUsedBytes: 1_850_000_000,
          jsHeapLimitBytes: 2_000_000_000, // 92.5% -> critical
          storageUsedBytes: 9_500_000_000,
          storageQuotaBytes: 10_000_000_000, // 95% -> critical
        },
        network: {
          ...baseInput().network,
          online: false,
          stats: {
            bandwidth: 500_000,
            reads: {
              interactive: { active: 1, waiting: 0 },
              playback: { active: 0, waiting: 0 },
              normal: { active: 0, waiting: 0 },
              background: { active: 0, waiting: 0 },
            },
          },
        },
      }),
    )
    expect(snapshot.overall).toBe('critical')
    expect(snapshot.memory.level).toBe('critical')
    expect(snapshot.network.level).toBe('critical')
    expect(snapshot.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['heap-high', 'storage-critical', 'offline']),
    )
  })
})

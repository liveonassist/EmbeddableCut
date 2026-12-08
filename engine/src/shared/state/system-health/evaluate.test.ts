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

    const lost = evaluateSystemHealth(
      baseInput({
        gpu: {
          status: {
            ...baseInput().gpu.status,
            path: 'canvas2d',
            fallbackReason: 'device-lost',
            deviceLostCount: 1,
            lastError: {
              ts: 9000,
              kind: 'device-lost',
              reason: 'unknown',
              message: 'DXGI_ERROR_DEVICE_HUNG',
            },
          },
          vramUsedBytes: 0,
          vramBudgetBytes: 0,
        },
      }),
    )
    expect(lost.overall).toBe('critical')
    expect(lost.gpu.level).toBe('critical')
    expect(lost.issues.map((issue) => issue.code)).toContain('gpu-device-lost')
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

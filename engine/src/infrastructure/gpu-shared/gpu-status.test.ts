// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  getGpuRuntimeStatus,
  isGpuSafeMode,
  recordGpuError,
  resetGpuRuntimeStatus,
  setGpuSafeMode,
  subscribeGpuRuntimeStatus,
  updateGpuRuntimeStatus,
} from './gpu-status'

afterEach(() => {
  resetGpuRuntimeStatus()
})

describe('gpu-status', () => {
  it('updates runtime status and notifies subscribers with snapshots', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeGpuRuntimeStatus(listener)

    updateGpuRuntimeStatus({
      path: 'webgpu',
      software: true,
      fallbackReason: 'software-adapter',
      adapter: {
        vendor: 'microsoft',
        architecture: 'warp',
        device: '0x8c',
        description: 'Microsoft Basic Render Driver',
      },
      limits: {
        maxTextureDimension2D: 8192,
        maxBufferSize: 268435456,
        maxStorageBufferBindingSize: 134217728,
      },
    })

    expect(listener).toHaveBeenCalledTimes(1)
    const snapshot = getGpuRuntimeStatus()
    expect(snapshot.path).toBe('webgpu')
    expect(snapshot.software).toBe(true)
    expect(snapshot.fallbackReason).toBe('software-adapter')
    expect(snapshot.adapter?.description).toBe('Microsoft Basic Render Driver')

    // Returned snapshots are defensive copies.
    snapshot.recentErrors.push({
      ts: 1,
      kind: 'device-lost',
      reason: 'test',
      message: 'mutated',
    })
    expect(getGpuRuntimeStatus().recentErrors).toEqual([])

    unsubscribe()
  })

  it('tracks device-lost, uncaptured, and OOM counts with bounded history', () => {
    for (let i = 0; i < 25; i++) {
      recordGpuError({
        kind: i === 0 ? 'device-lost' : 'uncaptured-error',
        reason: i === 0 ? 'unknown' : 'out-of-memory',
        message: `err-${i}`,
        isOom: i > 0,
      })
    }

    const snapshot = getGpuRuntimeStatus()
    expect(snapshot.deviceLostCount).toBe(1)
    expect(snapshot.uncapturedErrorCount).toBe(24)
    expect(snapshot.oomErrorCount).toBe(24)
    expect(snapshot.recentErrors).toHaveLength(20)
    expect(snapshot.lastError?.message).toBe('err-24')
  })

  it('toggles safe mode cleanly', () => {
    expect(isGpuSafeMode()).toBe(false)
    setGpuSafeMode(true)
    expect(isGpuSafeMode()).toBe(true)
    expect(getGpuRuntimeStatus()).toMatchObject({
      safeMode: true,
      path: 'canvas2d',
      fallbackReason: 'safe-mode',
    })
    setGpuSafeMode(false)
    expect(isGpuSafeMode()).toBe(false)
  })
})

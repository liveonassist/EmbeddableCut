// SPDX-License-Identifier: MIT

import { getGlobalGpuTexturePoolStats } from '@/infrastructure/gpu-compositor/gpu-texture-pool'
import { getGpuRuntimeStatus } from '@/infrastructure/gpu-shared/gpu-status'
import { getGpuSelectionState } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
import { getNetworkStats } from '@/infrastructure/remote-media/network-scheduler'
import { create } from '@/shared/state/bound-store'
import type { PreviewQuality } from '@/shared/state/playback'
import { evaluateSystemHealth } from './evaluate'
import type { EnvironmentSelfTestResult, SystemHealthSnapshot } from './types'

const STALL_WINDOW_MS = 60_000
const EVICTION_WINDOW_MS = 60_000
const LONG_TASK_WINDOW_MS = 60_000
// Playback reports every frame; the snapshot reads the GPU, memory and network
// and re-renders the health pill, which needs nothing near that often.
const PLAYBACK_SNAPSHOT_INTERVAL_MS = 250

interface SystemHealthInternalState {
  snapshot: SystemHealthSnapshot
  selfTestRunning: boolean
  selfTestResult: EnvironmentSelfTestResult | null
  lastFlushedAt: number | null
  // Mutable ring/counter state kept out of snapshot until evaluated:
  playback: {
    frameTimeEmaMs: number
    frameBudgetMs: number
    effectiveQuality: PreviewQuality
    userQuality: PreviewQuality
    adaptiveDowngrades: number
    stallTimestamps: number[]
    longTaskEvents: Array<{ ts: number; durationMs: number }>
  }
  vramScrub: {
    bytes: number
    budgetBytes: number
  }
  memory: {
    storageUsedBytes: number | null
    storageQuotaBytes: number | null
    storagePersisted: boolean | null
    evictionTimestamps: number[]
  }
  network: {
    isBuffering: boolean
    bufferingStartedAtMs: number | null
    stallCount: number
  }
}

export interface SystemHealthActions {
  recordPlaybackSample: (sample: {
    frameTimeEmaMs: number
    frameBudgetMs: number
    effectiveQuality: PreviewQuality
    userQuality: PreviewQuality
    adaptiveDowngrades: number
    stalled: boolean
  }) => void
  recordLongTask: (durationMs: number) => void
  recordScrubVramStats: (stats: { bytes: number; budgetBytes: number }) => void
  recordCacheEviction: () => void
  recordBufferingState: (isBuffering: boolean) => void
  setStorageEstimate: (estimate: {
    usedBytes: number | null
    quotaBytes: number | null
    persisted: boolean | null
  }) => void
  setSelfTestRunning: (running: boolean) => void
  setSelfTestResult: (result: EnvironmentSelfTestResult) => void
  markCachesFlushed: () => void
  clearTransientCounts: () => void
  refreshSample: () => SystemHealthSnapshot
}

function pruneTimestamps(list: number[], nowMs: number, windowMs: number): number[] {
  const cutoff = nowMs - windowMs
  return list.filter((ts) => ts >= cutoff)
}

function readMemorySnapshot(): {
  jsHeapUsedBytes: number | null
  jsHeapLimitBytes: number | null
  deviceMemoryGb: number | null
} {
  try {
    const perf =
      typeof performance !== 'undefined'
        ? (performance as Performance & {
            memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number }
          })
        : undefined
    const jsHeapUsedBytes =
      typeof perf?.memory?.usedJSHeapSize === 'number' ? perf.memory.usedJSHeapSize : null
    const jsHeapLimitBytes =
      typeof perf?.memory?.jsHeapSizeLimit === 'number' ? perf.memory.jsHeapSizeLimit : null
    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & { deviceMemory?: number })
        : undefined
    const deviceMemoryGb = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null
    return { jsHeapUsedBytes, jsHeapLimitBytes, deviceMemoryGb }
  } catch {
    return { jsHeapUsedBytes: null, jsHeapLimitBytes: null, deviceMemoryGb: null }
  }
}

function readHardwareConcurrency(): number {
  try {
    return typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4
  } catch {
    return 4
  }
}

function readOnlineState(): boolean {
  try {
    return typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true
  } catch {
    return true
  }
}

function computeSnapshot(
  state: Pick<
    SystemHealthInternalState,
    'playback' | 'vramScrub' | 'memory' | 'network' | 'snapshot'
  >,
  nowMs: number,
): SystemHealthSnapshot {
  const gpuStatus = getGpuRuntimeStatus()
  const poolStats = getGlobalGpuTexturePoolStats()
  const mem = readMemorySnapshot()
  const longTasks = state.playback.longTaskEvents.filter(
    (entry) => entry.ts >= nowMs - LONG_TASK_WINDOW_MS,
  )
  let maxLongTaskMs = 0
  for (const entry of longTasks) {
    if (entry.durationMs > maxLongTaskMs) maxLongTaskMs = entry.durationMs
  }
  const stallTimestamps = pruneTimestamps(state.playback.stallTimestamps, nowMs, STALL_WINDOW_MS)
  const evictionTimestamps = pruneTimestamps(
    state.memory.evictionTimestamps,
    nowMs,
    EVICTION_WINDOW_MS,
  )
  const bufferingMs =
    state.network.isBuffering && state.network.bufferingStartedAtMs !== null
      ? Math.max(0, nowMs - state.network.bufferingStartedAtMs)
      : 0

  return evaluateSystemHealth(
    {
      nowMs,
      playback: {
        frameTimeEmaMs: state.playback.frameTimeEmaMs,
        frameBudgetMs: state.playback.frameBudgetMs,
        effectiveQuality: state.playback.effectiveQuality,
        userQuality: state.playback.userQuality,
        adaptiveDowngrades: state.playback.adaptiveDowngrades,
        recentStalls: stallTimestamps.length,
        longTaskCount: longTasks.length,
        maxLongTaskMs,
        hardwareConcurrency: readHardwareConcurrency(),
      },
      gpu: {
        status: gpuStatus,
        vramUsedBytes: poolStats.bytes + state.vramScrub.bytes,
        vramBudgetBytes: poolStats.budgetBytes + state.vramScrub.budgetBytes,
        selection: {
          advice: getGpuSelectionState().advice,
          userCanChoose: getGpuSelectionState().userCanChoose,
        },
      },
      memory: {
        jsHeapUsedBytes: mem.jsHeapUsedBytes,
        jsHeapLimitBytes: mem.jsHeapLimitBytes,
        deviceMemoryGb: mem.deviceMemoryGb,
        storageUsedBytes: state.memory.storageUsedBytes,
        storageQuotaBytes: state.memory.storageQuotaBytes,
        storagePersisted: state.memory.storagePersisted,
        recentCacheEvictions: evictionTimestamps.length,
      },
      network: {
        online: readOnlineState(),
        stats: getNetworkStats(),
        isBuffering: state.network.isBuffering,
        bufferingMs,
        stallCount: state.network.stallCount,
      },
    },
    state.snapshot.issues,
  )
}

function createInitialState(): SystemHealthInternalState {
  const nowMs = Date.now()
  const base: SystemHealthInternalState = {
    selfTestRunning: false,
    selfTestResult: null,
    lastFlushedAt: null,
    playback: {
      frameTimeEmaMs: 0,
      frameBudgetMs: 1000 / 30,
      effectiveQuality: 1 as PreviewQuality,
      userQuality: 1 as PreviewQuality,
      adaptiveDowngrades: 0,
      stallTimestamps: [],
      longTaskEvents: [],
    },
    vramScrub: { bytes: 0, budgetBytes: 0 },
    memory: {
      storageUsedBytes: null,
      storageQuotaBytes: null,
      storagePersisted: null,
      evictionTimestamps: [],
    },
    network: {
      isBuffering: false,
      bufferingStartedAtMs: null,
      stallCount: 0,
    },
    snapshot: {
      overall: 'ok' as const,
      cpu: {
        level: 'ok' as const,
        frameTimeEmaMs: 0,
        frameBudgetMs: 1000 / 30,
        effectiveQuality: 1 as PreviewQuality,
        userQuality: 1 as PreviewQuality,
        adaptiveDowngrades: 0,
        recentStalls: 0,
        longTaskCount: 0,
        maxLongTaskMs: 0,
        hardwareConcurrency: readHardwareConcurrency(),
      },
      gpu: {
        level: 'ok' as const,
        path: 'unknown' as const,
        software: false,
        safeMode: false,
        fallbackReason: null,
        adapter: null,
        limits: null,
        vramUsedBytes: 0,
        vramBudgetBytes: 0,
        deviceLostCount: 0,
        oomErrorCount: 0,
        uncapturedErrorCount: 0,
      },
      memory: {
        level: 'ok' as const,
        jsHeapUsedBytes: null,
        jsHeapLimitBytes: null,
        deviceMemoryGb: null,
        storageUsedBytes: null,
        storageQuotaBytes: null,
        storagePersisted: null,
        recentCacheEvictions: 0,
      },
      network: {
        level: 'ok' as const,
        online: true,
        bandwidthBytesPerSec: null,
        activeReads: 0,
        waitingReads: 0,
        readsByPriority: getNetworkStats().reads,
        isBuffering: false,
        bufferingMs: 0,
        stallCount: 0,
      },
      issues: [],
      updatedAt: nowMs,
    },
  }
  base.snapshot = computeSnapshot(base, nowMs)
  return base
}

export const useSystemHealthStore = create<SystemHealthInternalState & SystemHealthActions>()(
  (set, get) => ({
    ...createInitialState(),

    recordPlaybackSample: (sample) => {
      const nowMs = Date.now()
      const prev = get().playback
      const stallTimestamps = pruneTimestamps(prev.stallTimestamps, nowMs, STALL_WINDOW_MS)
      if (sample.stalled) stallTimestamps.push(nowMs)
      const nextPlayback = {
        ...prev,
        frameTimeEmaMs: sample.frameTimeEmaMs,
        frameBudgetMs: sample.frameBudgetMs,
        effectiveQuality: sample.effectiveQuality,
        userQuality: sample.userQuality,
        adaptiveDowngrades: sample.adaptiveDowngrades,
        stallTimestamps,
      }
      const snapshot = get().snapshot
      const due =
        sample.stalled ||
        sample.effectiveQuality !== prev.effectiveQuality ||
        sample.userQuality !== prev.userQuality ||
        Math.abs(nowMs - snapshot.updatedAt) >= PLAYBACK_SNAPSHOT_INTERVAL_MS
      if (!due) {
        set({ playback: nextPlayback })
        return
      }
      set((state) => ({
        playback: nextPlayback,
        snapshot: computeSnapshot({ ...state, playback: nextPlayback }, nowMs),
      }))
    },

    recordLongTask: (durationMs) => {
      const nowMs = Date.now()
      const prev = get().playback
      const longTaskEvents = prev.longTaskEvents
        .filter((entry) => entry.ts >= nowMs - LONG_TASK_WINDOW_MS)
        .concat({ ts: nowMs, durationMs })
        .slice(-50)
      const nextPlayback = { ...prev, longTaskEvents }
      set((state) => ({
        playback: nextPlayback,
        snapshot: computeSnapshot({ ...state, playback: nextPlayback }, nowMs),
      }))
    },

    recordScrubVramStats: (stats) => {
      const prev = get().vramScrub
      if (prev.bytes === stats.bytes && prev.budgetBytes === stats.budgetBytes) return
      const nowMs = Date.now()
      const vramScrub = { bytes: stats.bytes, budgetBytes: stats.budgetBytes }
      set((state) => ({
        vramScrub,
        snapshot: computeSnapshot({ ...state, vramScrub }, nowMs),
      }))
    },

    recordCacheEviction: () => {
      const nowMs = Date.now()
      const prev = get().memory
      const evictionTimestamps = pruneTimestamps(prev.evictionTimestamps, nowMs, EVICTION_WINDOW_MS)
      evictionTimestamps.push(nowMs)
      const nextMemory = { ...prev, evictionTimestamps }
      set((state) => ({
        memory: nextMemory,
        snapshot: computeSnapshot({ ...state, memory: nextMemory }, nowMs),
      }))
    },

    recordBufferingState: (isBuffering) => {
      const prev = get().network
      if (prev.isBuffering === isBuffering) return
      const nowMs = Date.now()
      const nextNetwork = {
        isBuffering,
        bufferingStartedAtMs: isBuffering ? nowMs : null,
        stallCount: prev.stallCount + (isBuffering ? 1 : 0),
      }
      set((state) => ({
        network: nextNetwork,
        snapshot: computeSnapshot({ ...state, network: nextNetwork }, nowMs),
      }))
    },

    setStorageEstimate: (estimate) => {
      const nowMs = Date.now()
      set((state) => {
        const memory = {
          ...state.memory,
          storageUsedBytes: estimate.usedBytes,
          storageQuotaBytes: estimate.quotaBytes,
          storagePersisted: estimate.persisted,
        }
        return {
          memory,
          snapshot: computeSnapshot({ ...state, memory }, nowMs),
        }
      })
    },

    setSelfTestRunning: (selfTestRunning) => set({ selfTestRunning }),

    setSelfTestResult: (selfTestResult) => set({ selfTestRunning: false, selfTestResult }),

    markCachesFlushed: () => {
      const nowMs = Date.now()
      set((state) => {
        const memory = { ...state.memory, evictionTimestamps: [] }
        return {
          lastFlushedAt: nowMs,
          memory,
          snapshot: computeSnapshot({ ...state, memory }, nowMs),
        }
      })
    },

    clearTransientCounts: () => {
      const nowMs = Date.now()
      set((state) => {
        const playback = { ...state.playback, stallTimestamps: [], longTaskEvents: [] }
        const memory = { ...state.memory, evictionTimestamps: [] }
        const network = { isBuffering: false, bufferingStartedAtMs: null, stallCount: 0 }
        return {
          playback,
          memory,
          network,
          snapshot: computeSnapshot({ ...state, playback, memory, network }, nowMs),
        }
      })
    },

    refreshSample: () => {
      const nowMs = Date.now()
      const current = get()
      const snapshot = computeSnapshot(current, nowMs)
      set({ snapshot })
      return snapshot
    },
  }),
)

function healthSignature(snapshot: SystemHealthSnapshot): string {
  const issues = snapshot.issues.map((issue) => `${issue.code}:${issue.level}`).join(',')
  return `${snapshot.overall}|${snapshot.cpu.level}|${snapshot.gpu.level}|${snapshot.memory.level}|${snapshot.network.level}|${issues}`
}

/**
 * Notifies `listener` whenever overall health, any domain severity, or the
 * active issue set/severity changes.
 */
export function onSystemHealthChange(
  listener: (snapshot: SystemHealthSnapshot) => void,
): () => void {
  let prevSignature = healthSignature(useSystemHealthStore.getState().snapshot)
  return useSystemHealthStore.subscribe((state) => {
    const nextSignature = healthSignature(state.snapshot)
    if (nextSignature === prevSignature) return
    prevSignature = nextSignature
    listener(state.snapshot)
  })
}

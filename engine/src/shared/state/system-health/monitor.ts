// SPDX-License-Identifier: MIT

import { subscribeGpuRuntimeStatus } from '@/infrastructure/gpu-shared/gpu-status'
import { subscribeGpuSelection } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
import { useSystemHealthStore } from './store'

const SAMPLE_INTERVAL_MS = 1500
const STORAGE_POLL_INTERVAL_MS = 15_000

let activeRefCount = 0
let stopInner: (() => void) | null = null

async function pollStorageEstimate(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return
  try {
    const [estimate, persisted] = await Promise.all([
      navigator.storage.estimate(),
      navigator.storage.persisted
        ? navigator.storage.persisted().catch(() => null)
        : Promise.resolve(null),
    ])
    useSystemHealthStore.getState().setStorageEstimate({
      usedBytes: typeof estimate.usage === 'number' ? estimate.usage : null,
      quotaBytes: typeof estimate.quota === 'number' ? estimate.quota : null,
      persisted,
    })
  } catch {
    // Ignore storage estimate rejections (private mode / restricted WebViews).
  }
}

function startMonitorInner(): () => void {
  const unsubGpu = subscribeGpuRuntimeStatus(() => {
    useSystemHealthStore.getState().refreshSample()
  })
  const unsubGpuSelection = subscribeGpuSelection(() => {
    useSystemHealthStore.getState().refreshSample()
  })

  const onNetworkEvent = () => {
    useSystemHealthStore.getState().refreshSample()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onNetworkEvent)
    window.addEventListener('offline', onNetworkEvent)
  }

  let longTaskObserver: PerformanceObserver | null = null
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      const supported = PerformanceObserver.supportedEntryTypes ?? []
      if (supported.includes('longtask')) {
        longTaskObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.duration >= 100) {
              useSystemHealthStore.getState().recordLongTask(entry.duration)
            }
          }
        })
        longTaskObserver.observe({ entryTypes: ['longtask'] })
      }
    } catch {
      longTaskObserver = null
    }
  }

  let lastStoragePollAt = 0
  const tick = () => {
    if (typeof document !== 'undefined' && document.hidden) return
    const now = Date.now()
    if (now - lastStoragePollAt >= STORAGE_POLL_INTERVAL_MS) {
      lastStoragePollAt = now
      void pollStorageEstimate()
    }
    useSystemHealthStore.getState().refreshSample()
  }

  tick()
  const intervalId = setInterval(tick, SAMPLE_INTERVAL_MS)

  return () => {
    clearInterval(intervalId)
    unsubGpu()
    unsubGpuSelection()
    longTaskObserver?.disconnect()
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onNetworkEvent)
      window.removeEventListener('offline', onNetworkEvent)
    }
  }
}

/**
 * Starts the ref-counted background system health monitor (GPU events, online
 * state, long tasks, storage estimate, and periodic sampling).
 */
export function startSystemHealthMonitor(): () => void {
  activeRefCount += 1
  if (activeRefCount === 1) {
    stopInner = startMonitorInner()
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    activeRefCount = Math.max(0, activeRefCount - 1)
    if (activeRefCount === 0) {
      stopInner?.()
      stopInner = null
    }
  }
}

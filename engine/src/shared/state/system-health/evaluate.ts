// SPDX-License-Identifier: MIT

import { looksIntegrated } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
import type { GpuRuntimeStatus } from '@/infrastructure/gpu-shared/gpu-status'
import type { NetworkStats } from '@/infrastructure/remote-media/network-scheduler'
import type { PreviewQuality } from '@/shared/state/playback'
import type {
  CpuPlaybackHealth,
  GpuVramHealth,
  HealthDomain,
  HealthIssue,
  HealthIssueCode,
  HealthLevel,
  MemoryStorageHealth,
  NetworkHealth,
  SystemHealthSnapshot,
} from './types'

export interface HealthEvaluationInput {
  nowMs: number
  playback: {
    frameTimeEmaMs: number
    frameBudgetMs: number
    effectiveQuality: PreviewQuality
    userQuality: PreviewQuality
    adaptiveDowngrades: number
    recentStalls: number
    longTaskCount: number
    maxLongTaskMs: number
    hardwareConcurrency: number
  }
  gpu: {
    status: GpuRuntimeStatus
    vramUsedBytes: number
    vramBudgetBytes: number
    /** From the GPU selection policy (`gpu-adapter-choice.ts`). */
    selection?: { advice: boolean; userCanChoose: boolean }
  }
  memory: {
    jsHeapUsedBytes: number | null
    jsHeapLimitBytes: number | null
    deviceMemoryGb: number | null
    storageUsedBytes: number | null
    storageQuotaBytes: number | null
    storagePersisted: boolean | null
    recentCacheEvictions: number
  }
  network: {
    online: boolean
    stats: NetworkStats
    isBuffering: boolean
    bufferingMs: number
    stallCount: number
  }
}

const MB = 1_000_000

function formatMb(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`
}

function formatMbps(bytesPerSec: number): string {
  return `${((bytesPerSec * 8) / 1_000_000).toFixed(1)} Mbps`
}

function domainLevelOf(issues: HealthIssue[], domain: HealthDomain): HealthLevel {
  let level: HealthLevel = 'ok'
  for (const issue of issues) {
    if (issue.domain !== domain) continue
    if (issue.level === 'critical') return 'critical'
    level = 'degraded'
  }
  return level
}

function overallLevelOf(issues: HealthIssue[]): HealthLevel {
  let level: HealthLevel = 'ok'
  for (const issue of issues) {
    if (issue.level === 'critical') return 'critical'
    level = 'degraded'
  }
  return level
}

function sumReads(stats: NetworkStats): { active: number; waiting: number } {
  let active = 0
  let waiting = 0
  for (const counts of Object.values(stats.reads)) {
    active += counts.active
    waiting += counts.waiting
  }
  return { active, waiting }
}

/**
 * Pure system-health evaluator with hysteresis so transient spikes don't
 * flicker warnings in the toolbar.
 */
export function evaluateSystemHealth(
  input: HealthEvaluationInput,
  prevIssues: readonly HealthIssue[] = [],
): SystemHealthSnapshot {
  const prevByCode = new Map<HealthIssueCode, HealthIssue>()
  for (const issue of prevIssues) {
    prevByCode.set(issue.code, issue)
  }

  const issues: HealthIssue[] = []
  const pushIssue = (draft: Omit<HealthIssue, 'sinceTs'>) => {
    issues.push({
      ...draft,
      sinceTs: prevByCode.get(draft.code)?.sinceTs ?? input.nowMs,
    })
  }

  // --- CPU / Playback ---
  const { playback } = input
  const hadSlowFrames = prevByCode.has('slow-frames')
  const slowRatio =
    playback.frameBudgetMs > 0 ? playback.frameTimeEmaMs / playback.frameBudgetMs : 0
  // Hysteresis: enter above 1.25x budget, recover below 1.05x.
  const slowThreshold = hadSlowFrames ? 1.05 : 1.25
  if (playback.frameTimeEmaMs > 0 && slowRatio >= slowThreshold) {
    pushIssue({
      code: 'slow-frames',
      domain: 'cpu',
      level: slowRatio >= 2.0 ? 'critical' : 'degraded',
      title: 'Slow preview frames',
      summary:
        'Playback is taking longer than the timeline frame budget. Lower preview resolution or use proxies to keep playback smooth.',
      detail: `Frame EMA ${playback.frameTimeEmaMs.toFixed(1)} ms vs ${playback.frameBudgetMs.toFixed(1)} ms budget (${slowRatio.toFixed(2)}x)`,
      actions: ['lower-preview-quality', 'enable-proxies', 'toggle-perf-hud'],
    })
  }

  if (playback.effectiveQuality < playback.userQuality) {
    pushIssue({
      code: 'adaptive-quality-capped',
      domain: 'cpu',
      level: 'degraded',
      title: `Preview scaled to ${Math.round(playback.effectiveQuality * 100)}%`,
      summary: 'Preview resolution was automatically reduced to keep up with frame timing.',
      detail: `Effective quality ${playback.effectiveQuality}x (requested ${playback.userQuality}x, ${playback.adaptiveDowngrades} downgrades)`,
      actions: ['enable-proxies', 'lower-preview-quality', 'toggle-perf-hud'],
    })
  }

  const stallThreshold = prevByCode.has('playback-stalls') ? 2 : 4
  if (playback.recentStalls >= stallThreshold) {
    pushIssue({
      code: 'playback-stalls',
      domain: 'cpu',
      level: playback.recentStalls >= 10 ? 'critical' : 'degraded',
      title: 'Playback frame stalls',
      summary: 'Multiple frame intervals missed their target cadence during playback or scrubbing.',
      detail: `${playback.recentStalls} stalled frames in the last 60 s (${playback.hardwareConcurrency} logical cores)`,
      actions: ['enable-proxies', 'lower-preview-quality', 'flush-caches'],
    })
  }

  if (playback.longTaskCount >= 4 && playback.maxLongTaskMs >= 250) {
    pushIssue({
      code: 'main-thread-blocked',
      domain: 'cpu',
      level: playback.maxLongTaskMs >= 500 ? 'critical' : 'degraded',
      title: 'Main thread busy',
      summary: 'Heavy UI or decoding work briefly froze the editor thread.',
      detail: `${playback.longTaskCount} long tasks (max ${Math.round(playback.maxLongTaskMs)} ms)`,
      actions: ['unload-ai-models', 'flush-caches'],
    })
  }

  // --- GPU / VRAM ---
  const gpuStatus = input.gpu.status
  const adapterLabel =
    gpuStatus.adapter?.description ||
    [gpuStatus.adapter?.vendor, gpuStatus.adapter?.architecture].filter(Boolean).join(' ') ||
    'Unknown GPU'

  if (gpuStatus.safeMode) {
    pushIssue({
      code: 'gpu-safe-mode',
      domain: 'gpu',
      level: 'degraded',
      title: 'GPU Safe Mode active',
      summary:
        'Hardware WebGPU compositing is bypassed. Video effects run on the CPU 2D canvas for stability.',
      detail: 'Safe Mode enabled (Canvas2D fallback)',
      actions: ['reset-gpu', 'toggle-safe-mode'],
    })
  } else if (gpuStatus.recovery === 'exhausted') {
    pushIssue({
      code: 'gpu-device-lost',
      domain: 'gpu',
      level: 'critical',
      title: 'GPU keeps resetting',
      summary:
        'The graphics device disconnected repeatedly (a driver reset or a Windows TDR timeout), so the preview stopped using it and draws on the 2D canvas. Reset the GPU to try it again.',
      detail: `${adapterLabel} · ${gpuStatus.deviceLostCount} device loss(es), ${gpuStatus.recoveredCount} recovered${gpuStatus.lastError ? `: ${gpuStatus.lastError.message}` : ''}`,
      actions: ['reset-gpu', 'toggle-safe-mode', 'flush-caches'],
    })
  } else if (gpuStatus.recovery === 'recovering' || gpuStatus.fallbackReason === 'device-lost') {
    pushIssue({
      code: 'gpu-device-lost',
      domain: 'gpu',
      level: 'degraded',
      title: 'GPU driver reset',
      summary:
        'The graphics device disconnected (common after a Windows TDR timeout or driver reset). The preview draws on the 2D canvas while it reconnects.',
      detail: `${adapterLabel} · ${gpuStatus.deviceLostCount} device loss(es)${gpuStatus.lastError ? `: ${gpuStatus.lastError.message}` : ''}`,
      actions: ['reset-gpu', 'toggle-safe-mode'],
    })
  } else if (gpuStatus.oomErrorCount > 0) {
    pushIssue({
      code: 'gpu-oom',
      domain: 'gpu',
      level: 'critical',
      title: 'GPU memory exhausted',
      summary: 'The GPU reported an out-of-memory error while allocating textures or buffers.',
      detail: `${adapterLabel} · ${gpuStatus.oomErrorCount} OOM error(s)`,
      actions: ['flush-caches', 'lower-preview-quality', 'toggle-safe-mode'],
    })
  } else if (gpuStatus.software || gpuStatus.fallbackReason === 'software-adapter') {
    pushIssue({
      code: 'software-gpu',
      domain: 'gpu',
      level: 'degraded',
      title: 'Software GPU detected',
      summary:
        'WebGPU is running on a CPU software rasterizer instead of hardware graphics, which can cause heavy stutter.',
      detail: `Adapter: ${adapterLabel}`,
      actions: ['toggle-safe-mode', 'lower-preview-quality', 'run-self-test'],
    })
  } else if (gpuStatus.fallbackReason === 'canvas2d-interop-failed') {
    pushIssue({
      code: 'webgpu-interop-fallback',
      domain: 'gpu',
      level: 'degraded',
      title: 'WebGPU compositing fallback',
      summary:
        'This browser cannot draw WebGPU effect canvases into the preview surface, so effects fell back to 2D canvas.',
      detail: `Adapter: ${adapterLabel} · path=${gpuStatus.path}`,
      actions: ['run-self-test', 'toggle-safe-mode'],
    })
  } else if (
    gpuStatus.fallbackReason === 'no-api' ||
    gpuStatus.fallbackReason === 'no-adapter' ||
    gpuStatus.fallbackReason === 'device-request-failed'
  ) {
    pushIssue({
      code: 'no-webgpu',
      domain: 'gpu',
      level: 'degraded',
      title: 'WebGPU unavailable',
      summary:
        'No hardware WebGPU adapter was available; effects and transitions are using the 2D canvas path.',
      detail: `Fallback reason: ${gpuStatus.fallbackReason}`,
      actions: ['run-self-test', 'lower-preview-quality'],
    })
  }

  // EmbeddableCut: the preview struggles on what looks like an integrated GPU.
  // Where the browser offers another, the user can pick it; where it doesn't
  // (Chrome on Windows always uses the GPU Windows gave it), only the OS can.
  const selection = input.gpu.selection
  const struggling = issues.some(
    (issue) =>
      issue.code === 'slow-frames' ||
      issue.code === 'adaptive-quality-capped' ||
      issue.code === 'playback-stalls',
  )
  if (
    selection?.advice &&
    struggling &&
    gpuStatus.path !== 'canvas2d' &&
    !gpuStatus.software &&
    gpuStatus.adapter &&
    looksIntegrated(gpuStatus.adapter)
  ) {
    pushIssue({
      code: 'integrated-gpu',
      domain: 'gpu',
      level: 'degraded',
      title: 'Running on integrated graphics',
      summary: selection.userCanChoose
        ? 'The preview is struggling on the integrated graphics processor. This computer has a faster one: choose it under Graphics processor in Settings.'
        : 'The preview is struggling on the integrated graphics processor. If this computer has a second, faster one, set your browser to use it. On Windows: Settings › System › Display › Graphics, choose your browser, select High performance, then restart the browser.',
      detail: `Adapter: ${adapterLabel}`,
      actions: selection.userCanChoose
        ? ['choose-gpu', 'lower-preview-quality']
        : ['lower-preview-quality', 'enable-proxies'],
    })
  }

  const vramRatio =
    input.gpu.vramBudgetBytes > 0 ? input.gpu.vramUsedBytes / input.gpu.vramBudgetBytes : 0
  const vramThreshold = prevByCode.has('vram-high') ? 0.72 : 0.85
  if (input.gpu.vramBudgetBytes > 0 && vramRatio >= vramThreshold) {
    pushIssue({
      code: 'vram-high',
      domain: 'gpu',
      level: vramRatio >= 0.95 ? 'critical' : 'degraded',
      title: 'VRAM cache near limit',
      summary:
        'GPU texture pools and scrub caches are nearly full. Flushing caches or lowering preview resolution frees graphics memory.',
      detail: `${formatMb(input.gpu.vramUsedBytes)} / ${formatMb(input.gpu.vramBudgetBytes)} (${Math.round(vramRatio * 100)}%)`,
      actions: ['flush-caches', 'lower-preview-quality'],
    })
  }

  // --- Memory / Storage ---
  const { memory } = input
  const heapRatio =
    memory.jsHeapUsedBytes !== null &&
    memory.jsHeapLimitBytes !== null &&
    memory.jsHeapLimitBytes > 0
      ? memory.jsHeapUsedBytes / memory.jsHeapLimitBytes
      : 0
  const heapThreshold = prevByCode.has('heap-high') ? 0.72 : 0.8
  if (
    memory.jsHeapUsedBytes !== null &&
    memory.jsHeapLimitBytes !== null &&
    heapRatio >= heapThreshold
  ) {
    pushIssue({
      code: 'heap-high',
      domain: 'memory',
      level: heapRatio >= 0.9 ? 'critical' : 'degraded',
      title: 'High browser memory use',
      summary:
        'JavaScript heap usage is high. Unload local AI models or flush cached preview frames to avoid tab crashes.',
      detail: `JS Heap ${formatMb(memory.jsHeapUsedBytes)} / ${formatMb(memory.jsHeapLimitBytes)} (${Math.round(heapRatio * 100)}%)`,
      actions: ['unload-ai-models', 'flush-caches'],
    })
  }

  if (memory.recentCacheEvictions >= 3) {
    pushIssue({
      code: 'cache-pressure',
      domain: 'memory',
      level: 'degraded',
      title: 'Memory cache pressure',
      summary:
        'Filmstrip and frame caches are actively evicting entries to keep memory usage under control.',
      detail: `${memory.recentCacheEvictions} memory-pressure eviction(s)`,
      actions: ['flush-caches', 'unload-ai-models'],
    })
  }

  const storageRatio =
    memory.storageUsedBytes !== null &&
    memory.storageQuotaBytes !== null &&
    memory.storageQuotaBytes > 0
      ? memory.storageUsedBytes / memory.storageQuotaBytes
      : 0
  if (memory.storageUsedBytes !== null && memory.storageQuotaBytes !== null) {
    if (storageRatio >= 0.92) {
      pushIssue({
        code: 'storage-critical',
        domain: 'memory',
        level: 'critical',
        title: 'Browser storage nearly full',
        summary:
          'Origin storage quota is almost exhausted. Exports or media imports may fail until space is freed.',
        detail: `${formatMb(memory.storageUsedBytes)} / ${formatMb(memory.storageQuotaBytes)} (${Math.round(storageRatio * 100)}%)`,
        actions: ['flush-caches'],
      })
    } else if (storageRatio >= (prevByCode.has('storage-high') ? 0.72 : 0.8)) {
      pushIssue({
        code: 'storage-high',
        domain: 'memory',
        level: 'degraded',
        title: 'Browser storage filling up',
        summary: 'Over 80% of browser storage quota is in use. Consider clearing temporary caches.',
        detail: `${formatMb(memory.storageUsedBytes)} / ${formatMb(memory.storageQuotaBytes)} (${Math.round(storageRatio * 100)}%)`,
        actions: ['flush-caches'],
      })
    }
  }

  // --- Network ---
  const { network } = input
  const readCounts = sumReads(network.stats)
  if (!network.online) {
    const hasPendingReads = readCounts.active + readCounts.waiting > 0 || network.isBuffering
    pushIssue({
      code: 'offline',
      domain: 'network',
      level: hasPendingReads ? 'critical' : 'degraded',
      title: 'Browser offline',
      summary:
        'Network connection is offline. Local media works normally, but remote URL media and model downloads cannot load.',
      detail: `navigator.onLine=false · ${readCounts.active} active, ${readCounts.waiting} waiting reads`,
      actions: ['enable-proxies'],
    })
  } else {
    const bandwidth = network.stats.bandwidth
    const hadSlowNetwork = prevByCode.has('slow-network')
    const slowNetLimit = hadSlowNetwork ? 2_200_000 : 1_500_000
    if (
      bandwidth !== null &&
      bandwidth < slowNetLimit &&
      (readCounts.active + readCounts.waiting > 0 || network.isBuffering)
    ) {
      pushIssue({
        code: 'slow-network',
        domain: 'network',
        level: 'degraded',
        title: 'Slow remote media link',
        summary:
          'Remote media bandwidth is low for smooth real-time playback. Proxies or pausing background transfers can help.',
        detail: `Estimated ${formatMbps(bandwidth)} · ${readCounts.active} active, ${readCounts.waiting} waiting`,
        actions: ['enable-proxies', 'lower-preview-quality'],
      })
    }

    if (readCounts.waiting >= 3) {
      pushIssue({
        code: 'network-congested',
        domain: 'network',
        level: 'degraded',
        title: 'Network requests queued',
        summary: 'Multiple remote media reads are waiting for bandwidth.',
        detail: `${readCounts.waiting} waiting, ${readCounts.active} active`,
        actions: ['enable-proxies'],
      })
    }

    if (network.isBuffering && network.bufferingMs >= 1500) {
      pushIssue({
        code: 'media-buffering',
        domain: 'network',
        level: 'degraded',
        title: 'Media buffering stall',
        summary: 'Video playback is waiting on remote network data.',
        detail: `Buffering for ${(network.bufferingMs / 1000).toFixed(1)} s (${network.stallCount} total stalls)`,
        actions: ['enable-proxies'],
      })
    }
  }

  const cpu: CpuPlaybackHealth = {
    level: domainLevelOf(issues, 'cpu'),
    frameTimeEmaMs: playback.frameTimeEmaMs,
    frameBudgetMs: playback.frameBudgetMs,
    effectiveQuality: playback.effectiveQuality,
    userQuality: playback.userQuality,
    adaptiveDowngrades: playback.adaptiveDowngrades,
    recentStalls: playback.recentStalls,
    longTaskCount: playback.longTaskCount,
    maxLongTaskMs: playback.maxLongTaskMs,
    hardwareConcurrency: playback.hardwareConcurrency,
  }

  const gpu: GpuVramHealth = {
    level: domainLevelOf(issues, 'gpu'),
    path: gpuStatus.path,
    software: gpuStatus.software,
    safeMode: gpuStatus.safeMode,
    fallbackReason: gpuStatus.fallbackReason,
    adapter: gpuStatus.adapter,
    limits: gpuStatus.limits,
    vramUsedBytes: input.gpu.vramUsedBytes,
    vramBudgetBytes: input.gpu.vramBudgetBytes,
    deviceLostCount: gpuStatus.deviceLostCount,
    oomErrorCount: gpuStatus.oomErrorCount,
    uncapturedErrorCount: gpuStatus.uncapturedErrorCount,
  }

  const memoryHealth: MemoryStorageHealth = {
    level: domainLevelOf(issues, 'memory'),
    jsHeapUsedBytes: memory.jsHeapUsedBytes,
    jsHeapLimitBytes: memory.jsHeapLimitBytes,
    deviceMemoryGb: memory.deviceMemoryGb,
    storageUsedBytes: memory.storageUsedBytes,
    storageQuotaBytes: memory.storageQuotaBytes,
    storagePersisted: memory.storagePersisted,
    recentCacheEvictions: memory.recentCacheEvictions,
  }

  const networkHealth: NetworkHealth = {
    level: domainLevelOf(issues, 'network'),
    online: network.online,
    bandwidthBytesPerSec: network.stats.bandwidth,
    activeReads: readCounts.active,
    waitingReads: readCounts.waiting,
    readsByPriority: network.stats.reads,
    isBuffering: network.isBuffering,
    bufferingMs: network.bufferingMs,
    stallCount: network.stallCount,
  }

  return {
    overall: overallLevelOf(issues),
    cpu,
    gpu,
    memory: memoryHealth,
    network: networkHealth,
    issues,
    updatedAt: input.nowMs,
  }
}

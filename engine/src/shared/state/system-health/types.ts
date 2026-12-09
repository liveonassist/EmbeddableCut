// SPDX-License-Identifier: MIT

import type { PlatformSupport } from '@/infrastructure/browser/platform-support'
import type {
  GpuAdapterSummary,
  GpuErrorEvent,
  GpuFallbackReason,
  GpuLimitsSummary,
  GpuPath,
} from '@/infrastructure/gpu-shared/gpu-status'
import type { NetworkPriority, NetworkStats } from '@/infrastructure/remote-media/network-scheduler'
import type { PreviewQuality } from '@/shared/state/playback'

export type HealthLevel = 'ok' | 'degraded' | 'critical'

export type HealthDomain = 'cpu' | 'gpu' | 'memory' | 'network'

export type HealthIssueCode =
  | 'slow-frames'
  | 'adaptive-quality-capped'
  | 'playback-stalls'
  | 'main-thread-blocked'
  | 'no-webgpu'
  | 'software-gpu'
  | 'webgpu-interop-fallback'
  | 'gpu-device-lost'
  | 'gpu-oom'
  | 'vram-high'
  | 'gpu-safe-mode'
  | 'integrated-gpu'
  | 'heap-high'
  | 'cache-pressure'
  | 'storage-high'
  | 'storage-critical'
  | 'storage-ephemeral'
  | 'offline'
  | 'slow-network'
  | 'network-congested'
  | 'media-buffering'

export type HealthRecoveryActionId =
  | 'enable-proxies'
  | 'lower-preview-quality'
  | 'flush-caches'
  | 'unload-ai-models'
  | 'reset-gpu'
  | 'choose-gpu'
  | 'toggle-safe-mode'
  | 'toggle-perf-hud'
  | 'run-self-test'

export interface HealthIssue {
  code: HealthIssueCode
  domain: HealthDomain
  level: Exclude<HealthLevel, 'ok'>
  title: string
  summary: string
  detail: string
  actions: HealthRecoveryActionId[]
  sinceTs: number
}

export interface CpuPlaybackHealth {
  level: HealthLevel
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

export interface GpuVramHealth {
  level: HealthLevel
  path: GpuPath
  software: boolean
  safeMode: boolean
  fallbackReason: GpuFallbackReason
  adapter: GpuAdapterSummary | null
  limits: GpuLimitsSummary | null
  vramUsedBytes: number
  vramBudgetBytes: number
  deviceLostCount: number
  oomErrorCount: number
  uncapturedErrorCount: number
}

export interface MemoryStorageHealth {
  level: HealthLevel
  jsHeapUsedBytes: number | null
  jsHeapLimitBytes: number | null
  deviceMemoryGb: number | null
  storageUsedBytes: number | null
  storageQuotaBytes: number | null
  storagePersisted: boolean | null
  recentCacheEvictions: number
}

export interface NetworkHealth {
  level: HealthLevel
  online: boolean
  bandwidthBytesPerSec: number | null
  activeReads: number
  waitingReads: number
  readsByPriority: NetworkStats['reads']
  isBuffering: boolean
  bufferingMs: number
  stallCount: number
}

export interface SystemHealthSnapshot {
  overall: HealthLevel
  cpu: CpuPlaybackHealth
  gpu: GpuVramHealth
  memory: MemoryStorageHealth
  network: NetworkHealth
  issues: HealthIssue[]
  updatedAt: number
}

export interface EnvironmentSelfTestCodecSupport {
  h264: boolean
  hevc: boolean
  vp9: boolean
  av1: boolean
}

export interface EnvironmentSelfTestResult {
  ranAt: number
  durationMs: number
  webgpu: {
    supported: boolean
    software: boolean
    adapter: GpuAdapterSummary | null
    maxTextureDimension2D: number | null
    canvas2dInterop: boolean
    readbackWorks: boolean
    shaderFrameMs: number | null
    error: string | null
  }
  decodeHardware: EnvironmentSelfTestCodecSupport
  decodeAny: EnvironmentSelfTestCodecSupport
  encodeVideo: {
    h264: boolean
    vp9: boolean
    av1: boolean
  }
  encodeAudio: {
    aac: boolean
    opus: boolean
  }
}

export interface DiagnosticsReport {
  schemaVersion: 1
  generatedAt: string
  sdkVersion: string | null
  platform: PlatformSupport
  environment: {
    userAgent: string
    language: string
    hardwareConcurrency: number
    deviceMemoryGb: number | null
    crossOriginIsolated: boolean
    screen: { width: number; height: number; devicePixelRatio: number } | null
  }
  health: SystemHealthSnapshot
  gpuRecentErrors: GpuErrorEvent[]
  previewPerf: Record<string, number | string | boolean | null> | null
  selfTest: EnvironmentSelfTestResult | null
}

export type { NetworkPriority }

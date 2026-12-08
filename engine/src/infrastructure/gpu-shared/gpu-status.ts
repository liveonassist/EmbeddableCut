// SPDX-License-Identifier: MIT

/**
 * Runtime WebGPU status, adapter metadata, fallback reason, and GPU error/loss
 * telemetry shared across pipelines, caches, system health, and the SDK.
 */

export type GpuPath = 'unknown' | 'webgpu' | 'webgpu-readback' | 'canvas2d'

export type GpuFallbackReason =
  | 'no-api'
  | 'no-adapter'
  | 'software-adapter'
  | 'canvas2d-interop-failed'
  | 'device-request-failed'
  | 'device-lost'
  | 'safe-mode'
  | null

export interface GpuAdapterSummary {
  vendor: string
  architecture: string
  device: string
  description: string
}

export interface GpuLimitsSummary {
  maxTextureDimension2D: number
  maxBufferSize: number
  maxStorageBufferBindingSize: number
}

export interface GpuErrorEvent {
  ts: number
  kind: 'device-lost' | 'uncaptured-error'
  reason: string
  message: string
}

export interface GpuRuntimeStatus {
  path: GpuPath
  software: boolean
  adapter: GpuAdapterSummary | null
  limits: GpuLimitsSummary | null
  fallbackReason: GpuFallbackReason
  deviceLostCount: number
  oomErrorCount: number
  uncapturedErrorCount: number
  lastError: GpuErrorEvent | null
  recentErrors: GpuErrorEvent[]
  safeMode: boolean
  updatedAt: number
}

const MAX_RECENT_ERRORS = 20

function createInitialStatus(): GpuRuntimeStatus {
  return {
    path: 'unknown',
    software: false,
    adapter: null,
    limits: null,
    fallbackReason: null,
    deviceLostCount: 0,
    oomErrorCount: 0,
    uncapturedErrorCount: 0,
    lastError: null,
    recentErrors: [],
    safeMode: false,
    updatedAt: Date.now(),
  }
}

let status: GpuRuntimeStatus = createInitialStatus()
const listeners = new Set<(status: GpuRuntimeStatus) => void>()

function emit(): void {
  const snapshot = getGpuRuntimeStatus()
  for (const listener of listeners) {
    listener(snapshot)
  }
}

export function getGpuRuntimeStatus(): GpuRuntimeStatus {
  return {
    ...status,
    adapter: status.adapter ? { ...status.adapter } : null,
    limits: status.limits ? { ...status.limits } : null,
    lastError: status.lastError ? { ...status.lastError } : null,
    recentErrors: status.recentErrors.map((entry) => ({ ...entry })),
  }
}

export function subscribeGpuRuntimeStatus(
  listener: (status: GpuRuntimeStatus) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function updateGpuRuntimeStatus(
  patch: Partial<
    Pick<
      GpuRuntimeStatus,
      'path' | 'software' | 'adapter' | 'limits' | 'fallbackReason' | 'safeMode'
    >
  >,
): void {
  status = {
    ...status,
    ...patch,
    updatedAt: Date.now(),
  }
  emit()
}

export function recordGpuError(
  event: Omit<GpuErrorEvent, 'ts'> & { ts?: number; isOom?: boolean },
): void {
  const entry: GpuErrorEvent = {
    ts: event.ts ?? Date.now(),
    kind: event.kind,
    reason: event.reason,
    message: event.message,
  }
  const recentErrors = [...status.recentErrors, entry].slice(-MAX_RECENT_ERRORS)
  status = {
    ...status,
    deviceLostCount: status.deviceLostCount + (event.kind === 'device-lost' ? 1 : 0),
    uncapturedErrorCount: status.uncapturedErrorCount + (event.kind === 'uncaptured-error' ? 1 : 0),
    oomErrorCount: status.oomErrorCount + (event.isOom ? 1 : 0),
    lastError: entry,
    recentErrors,
    updatedAt: entry.ts,
  }
  emit()
}

export function setGpuSafeMode(enabled: boolean): void {
  if (status.safeMode === enabled) return
  status = {
    ...status,
    safeMode: enabled,
    ...(enabled ? { path: 'canvas2d' as const, fallbackReason: 'safe-mode' as const } : {}),
    updatedAt: Date.now(),
  }
  emit()
}

export function isGpuSafeMode(): boolean {
  return status.safeMode
}

export function resetGpuRuntimeStatus(): void {
  status = createInitialStatus()
  emit()
}

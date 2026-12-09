// SPDX-License-Identifier: MIT

/**
 * Runtime WebGPU status, adapter metadata, fallback reason, and GPU error/loss
 * telemetry shared across pipelines, caches, system health, and the SDK.
 */

import type { GpuAdapterOption, GpuPreference } from './gpu-adapter-choice'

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
  /**
   * WebGL's renderer string for the same power preference, which names the
   * part where WebGPU doesn't (`gpu-identity.ts`). Absent or empty where
   * hidden.
   */
  renderer?: string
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

/**
 * After an unexpected device loss: `recovering` while a new device is
 * requested, `exhausted` once losses came too fast to keep trying (the
 * preview stays on Canvas2D until a GPU reset).
 */
export type GpuRecoveryState = 'idle' | 'recovering' | 'exhausted'

/**
 * How decoded video frames reach the GPU: `copy` (the browser copies on the
 * GPU), `import` (shared zero-copy as an external texture), `canvas` (drawn on
 * a 2D canvas first, a readback), `readback` (bytes, on a readback device).
 */
export type GpuFrameUploadPath = 'copy' | 'import' | 'canvas' | 'readback'

export interface GpuDecodeTelemetry {
  /** Preview decoders opened in hardware. */
  hardware: number
  /** Preview decoders left to the browser, where hardware decoding wasn't offered. */
  other: number
  last: { codec: string; hardware: boolean } | null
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
  /** What the current device was requested with. */
  preference: GpuPreference
  /** The GPUs the browser offered, once probed (see `probeGpuAdapterOptions`). */
  adapterOptions: GpuAdapterOption[] | null
  recovery: GpuRecoveryState
  /** Devices brought back after an unexpected loss. */
  recoveredCount: number
  decode: GpuDecodeTelemetry
  frameUpload: GpuFrameUploadPath | null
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
    preference: 'default',
    adapterOptions: null,
    recovery: 'idle',
    recoveredCount: 0,
    decode: { hardware: 0, other: 0, last: null },
    frameUpload: null,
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
    adapterOptions: status.adapterOptions
      ? status.adapterOptions.map((option) => ({ ...option, adapter: { ...option.adapter } }))
      : null,
    decode: {
      ...status.decode,
      last: status.decode.last ? { ...status.decode.last } : null,
    },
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
      | 'path'
      | 'software'
      | 'adapter'
      | 'limits'
      | 'fallbackReason'
      | 'safeMode'
      | 'preference'
      | 'adapterOptions'
      | 'recovery'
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

export function recordGpuRecovered(): void {
  status = {
    ...status,
    recovery: 'idle',
    recoveredCount: status.recoveredCount + 1,
    updatedAt: Date.now(),
  }
  emit()
}

/** How a preview decoder was opened: in hardware, or left to the browser. */
export function recordGpuDecoderChoice(codec: string, hardware: boolean): void {
  status = {
    ...status,
    decode: {
      hardware: status.decode.hardware + (hardware ? 1 : 0),
      other: status.decode.other + (hardware ? 0 : 1),
      last: { codec, hardware },
    },
    updatedAt: Date.now(),
  }
  emit()
}

/** Called per uploaded frame: only a change of path is news. */
export function recordFrameUploadPath(path: GpuFrameUploadPath): void {
  if (status.frameUpload === path) return
  status = { ...status, frameUpload: path, updatedAt: Date.now() }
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

// SPDX-License-Identifier: MIT

import { getPlatformSupport } from '@/infrastructure/browser/platform-support'
import { getGpuRuntimeStatus } from '@/infrastructure/gpu-shared/gpu-status'
import { useSystemHealthStore } from './store'
import type { DiagnosticsReport } from './types'

const cacheFlushHandlers = new Map<string, () => void | Promise<void>>()

/** Registers a named cache-flush callback invoked by recovery actions. */
export function registerCacheFlushHandler(
  id: string,
  handler: () => void | Promise<void>,
): () => void {
  cacheFlushHandlers.set(id, handler)
  return () => {
    if (cacheFlushHandlers.get(id) === handler) {
      cacheFlushHandlers.delete(id)
    }
  }
}

/** Flushes every registered in-memory/preview cache and clears cache-pressure notices. */
export async function flushRegisteredCaches(): Promise<string[]> {
  const flushed: string[] = []
  for (const [id, handler] of cacheFlushHandlers.entries()) {
    try {
      await handler()
      flushed.push(id)
    } catch {
      // Best-effort cleanup across subsystems.
    }
  }
  useSystemHealthStore.getState().markCachesFlushed()
  return flushed
}

function sanitizePreviewPerf(
  raw: Record<string, unknown> | null | undefined,
): Record<string, number | string | boolean | null> | null {
  if (!raw) return null
  const out: Record<string, number | string | boolean | null> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (
      value === null ||
      typeof value === 'number' ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    ) {
      out[key] = value
    }
  }
  return out
}

/**
 * Builds a redacted JSON-serializable diagnostics snapshot suitable for
 * attaching to bug reports or host telemetry (never contains media URLs, file
 * names, or credentials).
 */
export function buildDiagnosticsReport(options?: {
  sdkVersion?: string
  previewPerf?: Record<string, unknown> | null
}): DiagnosticsReport {
  const state = useSystemHealthStore.getState()
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined
  const scr = typeof screen !== 'undefined' ? screen : undefined

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sdkVersion: options?.sdkVersion ?? null,
    platform: getPlatformSupport(),
    environment: {
      userAgent: nav?.userAgent ?? 'unknown',
      language: nav?.language ?? 'en',
      hardwareConcurrency:
        typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 0,
      deviceMemoryGb: typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null,
      crossOriginIsolated:
        typeof globalThis !== 'undefined' &&
        Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated),
      screen: scr
        ? {
            width: scr.width,
            height: scr.height,
            devicePixelRatio:
              typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
                ? window.devicePixelRatio
                : 1,
          }
        : null,
    },
    health: state.snapshot,
    gpuRecentErrors: getGpuRuntimeStatus().recentErrors,
    previewPerf: sanitizePreviewPerf(options?.previewPerf),
    selfTest: state.selfTestResult,
  }
}

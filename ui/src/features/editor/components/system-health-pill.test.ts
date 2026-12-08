// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import {
  resetGpuRuntimeStatus,
  updateGpuRuntimeStatus,
} from '@/infrastructure/gpu-shared/gpu-status'
import { usePlaybackStore } from '@/shared/state/playback'
import { useSystemHealthStore } from '@/shared/state/system-health'
import Harness from './system-health-pill.harness.svelte'

describe('SystemHealthPill', () => {
  beforeEach(() => {
    resetGpuRuntimeStatus()
    useSystemHealthStore.getState().clearTransientCounts()
    useSystemHealthStore.getState().refreshSample()
    usePlaybackStore.setState({ previewQuality: 1, useProxy: false })
  })

  afterEach(() => {
    resetGpuRuntimeStatus()
    useSystemHealthStore.getState().clearTransientCounts()
    vi.restoreAllMocks()
  })

  it('shows a quiet icon when healthy and expands into a status pill on degraded GPU', () => {
    render(Harness)

    const trigger = screen.getByTestId('system-health-trigger')
    expect(trigger.textContent?.trim()).toBe('')

    updateGpuRuntimeStatus({
      path: 'webgpu',
      software: true,
      fallbackReason: 'software-adapter',
      adapter: {
        vendor: 'microsoft',
        architecture: 'warp',
        device: '',
        description: 'Microsoft Basic Render Driver',
      },
    })
    useSystemHealthStore.getState().refreshSample()
    flushSync()

    expect(screen.getByTestId('system-health-trigger')).toHaveTextContent('Software GPU detected')
  })

  it('opens diagnostics popover with recovery actions, developer details, and redacted report copy', async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    updateGpuRuntimeStatus({
      path: 'webgpu',
      software: true,
      fallbackReason: 'software-adapter',
      adapter: {
        vendor: 'microsoft',
        architecture: 'warp',
        device: '',
        description: 'Microsoft Basic Render Driver',
      },
      limits: {
        maxTextureDimension2D: 8192,
        maxBufferSize: 268_435_456,
        maxStorageBufferBindingSize: 134_217_728,
      },
    })
    useSystemHealthStore.getState().recordPlaybackSample({
      frameTimeEmaMs: 48,
      frameBudgetMs: 33.3,
      effectiveQuality: 1,
      userQuality: 1,
      adaptiveDowngrades: 0,
      stalled: false,
    })

    render(Harness)

    await fireEvent.click(screen.getByTestId('system-health-trigger'))

    const popover = await screen.findByTestId('system-health-popover')
    expect(popover).toHaveTextContent('Slow preview frames')
    expect(popover).toHaveTextContent('Software GPU detected')

    // One-click recovery lowers preview quality to 50%.
    await fireEvent.click(screen.getByTestId('recovery-action-slow-frames-lower-preview-quality'))
    expect(usePlaybackStore.getState().previewQuality).toBe(0.5)

    // Toggle Safe Mode from quick switch.
    await fireEvent.click(screen.getByTestId('quick-safe-mode-button'))
    await waitFor(() => {
      expect(useSystemHealthStore.getState().snapshot.gpu.safeMode).toBe(true)
    })

    // Expand developer details drawer.
    await fireEvent.click(screen.getByTestId('developer-details-toggle'))
    const devPanel = await screen.findByTestId('developer-details-panel')
    expect(devPanel).toHaveTextContent('Microsoft Basic Render Driver')
    expect(devPanel).toHaveTextContent('maxTex2D=8192')

    // Copy diagnostics report.
    await fireEvent.click(screen.getByTestId('copy-diagnostics-button'))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1)
    })
    const copiedJson = JSON.parse(writeText.mock.calls[0]![0] as string)
    expect(copiedJson.schemaVersion).toBe(1)
    expect(copiedJson.health.gpu.safeMode).toBe(true)
  })

  it('respects toolbar.health feature gating', () => {
    render(Harness, { props: { features: { 'toolbar.health': false } } })
    expect(screen.queryByTestId('system-health-trigger')).toBeNull()
  })
})

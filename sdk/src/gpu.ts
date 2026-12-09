// SPDX-License-Identifier: MIT

import { EffectsPipeline } from '@embeddablecut/engine/infrastructure/gpu-effects/effects-pipeline'
import {
  askGpuChoice,
  chooseGpu,
  getGpuSelectionState,
  installGpuSelectionPolicy,
  probeGpuAdapterOptions,
  resolveGpuSelection,
  subscribeGpuSelection,
  type GpuAdapterOption,
  type GpuChooser,
  type GpuPowerPreference,
  type GpuPreference,
  type GpuSelection,
  type GpuSelectionState,
} from '@embeddablecut/engine/infrastructure/gpu-shared/gpu-adapter-choice'
import {
  onGpuDeviceChange,
  type GpuDeviceChange,
  type GpuDeviceGoneCause,
} from '@embeddablecut/engine/infrastructure/gpu-shared/gpu-device-lifecycle'
import {
  getGpuRuntimeStatus,
  subscribeGpuRuntimeStatus,
  type GpuAdapterSummary,
  type GpuDecodeTelemetry,
  type GpuErrorEvent,
  type GpuFallbackReason,
  type GpuFrameUploadPath,
  type GpuLimitsSummary,
  type GpuPath,
  type GpuRecoveryState,
  type GpuRuntimeStatus,
} from '@embeddablecut/engine/infrastructure/gpu-shared/gpu-status'
import { EditorError } from './errors'

export type {
  GpuAdapterOption,
  GpuAdapterSummary,
  GpuChooser,
  GpuDecodeTelemetry,
  GpuDeviceChange,
  GpuDeviceGoneCause,
  GpuErrorEvent,
  GpuFallbackReason,
  GpuFrameUploadPath,
  GpuLimitsSummary,
  GpuPath,
  GpuPowerPreference,
  GpuPreference,
  GpuRecoveryState,
  GpuSelection,
  GpuSelectionState,
}

/** The editor's GPU now: what it runs on, how it got there, and what has gone wrong. */
export interface GpuStatus extends GpuRuntimeStatus {
  selection: GpuSelectionState
}

export interface GpuOptions {
  /**
   * Which GPU the editor renders on. Browsers can't list a computer's GPUs: the
   * editor can only ask for a `low-power` or a `high-performance` one, and
   * Chrome on Windows ignores that and uses the GPU Windows gave Chrome. So a
   * choice exists only where the two requests get different GPUs.
   *
   * - `ask` (the default): the browser's default GPU, or the user's saved
   *   choice; where there are two, the editor UI asks once (hosts without it
   *   listen for `gpuChoice` and call {@link GpuApi.choose}).
   * - `default`: the browser's default, never asking.
   * - `low-power` / `high-performance`: that preference, never asking.
   * - a function: called with the GPUs offered, where there are two; returns
   *   the preference to use. The user is never asked.
   */
  selection?: GpuSelection
  /**
   * Tell the user, through system health, when the preview struggles on an
   * integrated GPU, with how to move the browser to a faster one where the
   * editor can't. Default true.
   */
  advice?: boolean
}

const SELECTIONS: readonly string[] = ['ask', 'default', 'low-power', 'high-performance']
const PREFERENCES: readonly string[] = ['default', 'low-power', 'high-performance']

/** @internal */
export function assertGpuSelection(selection: unknown): asserts selection is GpuSelection {
  if (typeof selection === 'function' || SELECTIONS.includes(selection as string)) return
  throw new EditorError('GPU_SELECTION_INVALID', `Unknown GPU selection: ${String(selection)}`)
}

/**
 * The GPU the editor renders on: which one, and what happened to it.
 *
 * The editor keeps one WebGPU device for the page, which the preview,
 * effects, transitions and scopes share. When the browser loses it (a driver
 * reset, a GPU process crash), the editor draws on the 2D canvas, asks for a
 * new one after a moment, and rebuilds on it; after repeated losses it stops
 * until {@link GpuApi.reset}.
 */
export class GpuApi {
  private readonly removals: Array<() => void> = []
  private readonly advice: boolean

  /** @internal Use `editor.gpu`. */
  constructor(options: GpuOptions = {}) {
    const selection = options.selection ?? 'ask'
    assertGpuSelection(selection)
    this.advice = options.advice ?? true
    this.install(selection)
  }

  private install(selection: GpuSelection): void {
    this.removals.pop()?.()
    this.removals.push(installGpuSelectionPolicy({ selection, advice: this.advice }))
    // Probes only where the policy may have to choose; never blocks startup.
    void resolveGpuSelection()
  }

  /** The adapter, path, selection, losses and recoveries, decoders, and frame uploads. */
  status(): GpuStatus {
    return { ...getGpuRuntimeStatus(), selection: getGpuSelectionState() }
  }

  /**
   * The GPUs the browser offers for each power preference: one where it gives
   * the same GPU to both (Chrome on Windows), two where it doesn't. Asking
   * with a preference logs a warning in Chrome on Windows.
   */
  options(): Promise<GpuAdapterOption[]> {
    return probeGpuAdapterOptions()
  }

  /**
   * Changes how the editor picks its GPU, as `GpuOptions.selection` does; the
   * editor moves to another GPU if that changes which one it asks for.
   *
   * @throws {EditorError} `GPU_SELECTION_INVALID` for a selection the editor doesn't know.
   */
  select(selection: GpuSelection): void {
    assertGpuSelection(selection)
    this.install(selection)
  }

  /**
   * The user's choice, as if made in the editor's own dialog: kept for later
   * sessions while the browser offers the same GPUs. Only under `ask`.
   *
   * @throws {EditorError} `GPU_SELECTION_INVALID` outside `ask`, or for an unknown preference.
   */
  choose(preference: GpuPreference): void {
    if (getGpuSelectionState().mode !== 'ask' || !PREFERENCES.includes(preference)) {
      throw new EditorError(
        'GPU_SELECTION_INVALID',
        `The user can't choose ${String(preference)} under this GPU selection`,
      )
    }
    chooseGpu(preference)
  }

  /** Shows the editor's GPU dialog again. False where there's nothing to choose. */
  ask(): boolean {
    return askGpuChoice()
  }

  /**
   * Lets the device go and starts again on a new one: after recovery gave up,
   * or to retry WebGPU after a fallback.
   */
  reset(): void {
    EffectsPipeline.resetCachedDevice()
  }

  /** @internal Calls the editor's listeners as the GPU changes. */
  watch(listeners: {
    status: (status: GpuStatus) => void
    device: (change: GpuDeviceChange) => void
    choice: (options: GpuAdapterOption[]) => void
  }): () => void {
    let asking = getGpuSelectionState().pending !== null
    const emitStatus = () => listeners.status(this.status())
    const stops = [
      subscribeGpuRuntimeStatus(emitStatus),
      subscribeGpuSelection((state) => {
        emitStatus()
        if (state.pending && !asking) listeners.choice(state.pending)
        asking = state.pending !== null
      }),
      onGpuDeviceChange(listeners.device),
    ]
    return () => {
      for (const stop of stops) stop()
    }
  }

  /** @internal Puts the default selection back. */
  dispose(): void {
    for (const remove of this.removals.splice(0)) remove()
  }
}

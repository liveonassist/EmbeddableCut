// SPDX-License-Identifier: MIT

/**
 * Which GPU the editor asks the browser for.
 *
 * WebGPU can't list a computer's GPUs: a page asks for a `low-power` or a
 * `high-performance` adapter and gets what the browser decides. Some browsers
 * honour that (Chrome on a dual-GPU Mac); Chrome on Windows ignores it and runs
 * every page on the GPU Windows gave Chrome. So the options are what the two
 * requests return, and a choice exists only where they differ.
 *
 * Asking with a preference costs a console warning on Windows Chrome, so the
 * editor asks the browser's default unless a choice says otherwise, and probes
 * only when it may have to ask (`resolveGpuSelection`).
 */

import { isSoftwareAdapter } from './software-adapter'
import { updateGpuRuntimeStatus, type GpuAdapterSummary } from './gpu-status'

export type GpuPowerPreference = 'low-power' | 'high-performance'

/** What the editor asks the browser for: its default GPU, or one by power preference. */
export type GpuPreference = 'default' | GpuPowerPreference

/** A GPU the browser offers for one power preference. */
export interface GpuAdapterOption {
  preference: GpuPowerPreference
  adapter: GpuAdapterSummary
  /** Rasterizes on the CPU (SwiftShader, WARP, llvmpipe). */
  software: boolean
  /** Looks like an integrated GPU: Intel's other than Arc. False when unknown. */
  integrated: boolean
}

/** Picks among the GPUs the browser offers, called once per editor when there are two. */
export type GpuChooser = (
  options: readonly GpuAdapterOption[],
) => GpuPreference | Promise<GpuPreference>

/**
 * How the editor picks its GPU:
 * - `ask`: the user's saved choice, else the browser's default, asking the
 *   user once where the browser offers two different GPUs;
 * - `default`: the browser's default, never asking;
 * - `low-power` / `high-performance`: that preference, never asking;
 * - a function: the host's pick among the options, never asking.
 */
export type GpuSelection = 'ask' | GpuPreference | GpuChooser

export interface GpuSelectionPolicy {
  selection: GpuSelection
  /**
   * Advise the user, through system health, when the preview struggles on an
   * integrated GPU and there may be a faster one the browser won't offer.
   */
  advice: boolean
}

export interface GpuSelectionState {
  /** `host` when a function picks. */
  mode: 'ask' | GpuPreference | 'host'
  /** What the device is requested with now. */
  preference: GpuPreference
  /** What the browser offered, once probed; null before, or where no probe was needed. */
  options: GpuAdapterOption[] | null
  /** Options waiting for the user to choose between them. */
  pending: GpuAdapterOption[] | null
  /** The user may choose: `ask`, with two GPUs offered. */
  userCanChoose: boolean
  advice: boolean
}

const STORAGE_KEY = 'embeddablecut:gpu-choice'
const DEFAULT_POLICY: GpuSelectionPolicy = { selection: 'ask', advice: true }
const PREFERENCES: readonly GpuPreference[] = ['default', 'low-power', 'high-performance']

let policy: GpuSelectionPolicy = DEFAULT_POLICY
let hostChoice: GpuPreference | null = null
let options: GpuAdapterOption[] | null = null
let probe: Promise<GpuAdapterOption[]> | null = null
let pending: GpuAdapterOption[] | null = null
let state: GpuSelectionState = computeState()

const stateListeners = new Set<(state: GpuSelectionState) => void>()
const preferenceListeners = new Set<(preference: GpuPreference) => void>()

interface StoredChoice {
  preference: GpuPreference
  /** The options it was made between: a different pair asks again. */
  options: string
}

function readStoredChoice(): StoredChoice | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredChoice>
    if (!PREFERENCES.includes(parsed.preference as GpuPreference)) return null
    if (typeof parsed.options !== 'string') return null
    return { preference: parsed.preference as GpuPreference, options: parsed.options }
  } catch {
    return null
  }
}

function writeStoredChoice(choice: StoredChoice | null): void {
  try {
    if (choice) globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(choice))
    else globalThis.localStorage?.removeItem(STORAGE_KEY)
  } catch {
    // Storage is refused in some sandboxed frames: the choice lasts the session.
  }
}

function modeOf(selection: GpuSelection): GpuSelectionState['mode'] {
  return typeof selection === 'function' ? 'host' : selection
}

function currentPreference(): GpuPreference {
  const { selection } = policy
  if (typeof selection === 'function') return hostChoice ?? 'default'
  if (selection === 'ask') return readStoredChoice()?.preference ?? 'default'
  return selection
}

function computeState(): GpuSelectionState {
  const mode = modeOf(policy.selection)
  return {
    mode,
    preference: currentPreference(),
    options: options ? options.map(copyOption) : null,
    pending: pending ? pending.map(copyOption) : null,
    userCanChoose: mode === 'ask' && (options?.length ?? 0) > 1,
    advice: policy.advice,
  }
}

function copyOption(option: GpuAdapterOption): GpuAdapterOption {
  return { ...option, adapter: { ...option.adapter } }
}

function publish(): void {
  const before = state.preference
  state = computeState()
  for (const listener of stateListeners) listener(state)
  if (state.preference !== before) {
    for (const listener of preferenceListeners) listener(state.preference)
  }
}

/** Whether an adapter looks integrated, from what the browser tells of it. */
export function looksIntegrated(adapter: GpuAdapterSummary): boolean {
  // Chrome names Intel's discrete parts `gen-12hp` (Alchemist) and `xe-2hpg`
  // (Battlemage); its integrated ones `gen-*lp`, `xe-lpg`, `xe-2lpg` and older
  // generations. AMD's APUs share architectures with its discrete cards.
  return adapter.vendor.toLowerCase() === 'intel' && !/hp/i.test(adapter.architecture)
}

function summarize(adapter: GPUAdapter): GpuAdapterSummary {
  const info = (adapter.info ?? {}) as Partial<GPUAdapterInfo>
  return {
    vendor: info.vendor ?? '',
    architecture: info.architecture ?? '',
    device: info.device ?? '',
    description: info.description ?? '',
  }
}

function adapterKey(adapter: GpuAdapterSummary): string {
  return [adapter.vendor, adapter.architecture, adapter.device, adapter.description].join('|')
}

function optionsKey(list: readonly GpuAdapterOption[]): string {
  return list.map((option) => adapterKey(option.adapter)).join(',')
}

async function probeAdapters(): Promise<GpuAdapterOption[]> {
  const gpu = typeof navigator === 'undefined' ? undefined : navigator.gpu
  if (!gpu) return []
  const found: GpuAdapterOption[] = []
  for (const preference of ['low-power', 'high-performance'] as const) {
    let adapter: GPUAdapter | null = null
    try {
      adapter = await gpu.requestAdapter({ powerPreference: preference })
    } catch {
      adapter = null
    }
    if (!adapter) continue
    const summary = summarize(adapter)
    const key = adapterKey(summary)
    // Two adapters the browser describes identically, or not at all, can't be
    // told apart, so there's nothing to choose between.
    if (found.some((option) => adapterKey(option.adapter) === key)) continue
    found.push({
      preference,
      adapter: summary,
      software: isSoftwareAdapter(adapter.info ?? ({} as GPUAdapterInfo)),
      integrated: looksIntegrated(summary),
    })
  }
  if (found.length > 1 && found.every((option) => adapterKey(option.adapter) === '|||')) {
    return found.slice(0, 1)
  }
  return found
}

/** The GPUs the browser offers for each power preference, probed once per page. */
export function probeGpuAdapterOptions(): Promise<GpuAdapterOption[]> {
  probe ??= probeAdapters().then((found) => {
    options = found
    updateGpuRuntimeStatus({ adapterOptions: found.map(copyOption) })
    publish()
    return found
  })
  return probe
}

/** The options for `requestAdapter`: none for the browser's default. */
export function gpuRequestAdapterOptions(): GPURequestAdapterOptions | undefined {
  const preference = currentPreference()
  return preference === 'default' ? undefined : { powerPreference: preference }
}

export function getGpuSelectionState(): GpuSelectionState {
  return state
}

export function subscribeGpuSelection(listener: (state: GpuSelectionState) => void): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

/** @internal For the device owner: the preference changed, so the device may need replacing. */
export function onGpuPreferenceChange(listener: (preference: GpuPreference) => void): () => void {
  preferenceListeners.add(listener)
  return () => {
    preferenceListeners.delete(listener)
  }
}

/**
 * Installs how the editor picks its GPU; returns its removal, which puts the
 * default (`ask`, with advice) back. One policy at a time.
 */
export function installGpuSelectionPolicy(next: Partial<GpuSelectionPolicy>): () => void {
  policy = { ...DEFAULT_POLICY, ...next }
  hostChoice = null
  pending = null
  publish()
  const installed = policy
  return () => {
    if (policy !== installed) return
    policy = DEFAULT_POLICY
    hostChoice = null
    pending = null
    publish()
  }
}

/**
 * Probes what the policy needs and settles the GPU: a host's function picks,
 * `ask` applies the user's saved choice or leaves the options pending for them.
 * Fixed preferences need no probe.
 */
export async function resolveGpuSelection(): Promise<GpuSelectionState> {
  const { selection } = policy
  if (selection !== 'ask' && typeof selection !== 'function') return state
  const installed = policy
  const offered = await probeGpuAdapterOptions()
  if (policy !== installed) return state
  if (typeof selection === 'function') {
    if (offered.length < 2) return state
    let picked: GpuPreference
    try {
      picked = await selection(offered.map(copyOption))
    } catch (error) {
      console.error('EmbeddableCut: the GPU chooser threw; using the default GPU', error)
      picked = 'default'
    }
    if (policy !== installed) return state
    hostChoice = PREFERENCES.includes(picked) ? picked : 'default'
    publish()
    return state
  }
  if (offered.length < 2) return state
  const saved = readStoredChoice()
  if (saved && saved.options === optionsKey(offered)) return state
  if (saved) writeStoredChoice(null)
  pending = offered
  publish()
  return state
}

/**
 * The user's choice of GPU, kept for the next session while the browser offers
 * the same GPUs. Ignored unless the policy is `ask`.
 */
export function chooseGpu(preference: GpuPreference): void {
  if (policy.selection !== 'ask' || !PREFERENCES.includes(preference)) return
  writeStoredChoice({ preference, options: optionsKey(options ?? []) })
  pending = null
  publish()
}

/**
 * Asks the user again (the choice dialog shows while options are pending).
 * False where there's nothing for them to choose: not `ask`, or one GPU.
 */
export function askGpuChoice(): boolean {
  if (policy.selection !== 'ask' || !options || options.length < 2) return false
  pending = options
  publish()
  return true
}

/** The user closed the question without choosing: keep the current GPU this session. */
export function dismissGpuChoice(): void {
  if (!pending) return
  pending = null
  publish()
}

/** @internal Tests only: forget the probe and policy. */
export function resetGpuSelectionForTests(): void {
  policy = DEFAULT_POLICY
  hostChoice = null
  options = null
  probe = null
  pending = null
  state = computeState()
}

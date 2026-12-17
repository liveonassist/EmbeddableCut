// SPDX-License-Identifier: MIT

import { untrack } from 'svelte'

import { usePlaybackStore } from '@/shared/state/playback'

interface UseThrottledFrameOptions {
  /**
   * If true, updates during playback at throttled rate.
   * If false (default), only updates when paused/scrubbing.
   */
  updateDuringPlayback?: boolean
  /**
   * If true (default), paused scrub preview frames update subscribers live.
   * Heavy inspectors can set this false and catch up when the scrub releases.
   */
  updateDuringScrub?: boolean
  /** Update rate in ms when updateDuringPlayback is true. Default 100ms (10fps). */
  throttleMs?: number
}

/**
 * One playback-store subscription for every reader with the same options:
 * the keyframe toggles and panel sections each held their own, all run on
 * every store write of every frame.
 */
class SharedThrottledFrame {
  frame = $state.raw(0)
  /** Counts updates, so a reader can tell whether one came since it mounted. */
  updates = $state(0)
  private readers = 0
  private unsubscribe: (() => void) | null = null

  constructor(
    private readonly updateDuringPlayback: boolean,
    private readonly updateDuringScrub: boolean,
    private readonly throttleMs: number,
  ) {}

  private setFrame(frame: number) {
    this.frame = frame
    this.updates = untrack(() => this.updates) + 1
  }

  acquire(): () => void {
    this.readers += 1
    if (this.readers === 1) this.subscribe()
    return () => {
      this.readers -= 1
      if (this.readers > 0) return
      this.unsubscribe?.()
      this.unsubscribe = null
    }
  }

  private subscribe() {
    let wasPlaying = usePlaybackStore.getState().isPlaying
    let lastUpdateTime = 0

    this.unsubscribe = usePlaybackStore.subscribe((state, previousState) => {
      const isPlaying = state.isPlaying
      const currentFrame = state.currentFrame

      // Always update when playback stops (sync to final frame)
      if (wasPlaying && !isPlaying) {
        this.setFrame(currentFrame)
        wasPlaying = isPlaying
        return
      }

      wasPlaying = isPlaying

      // When paused, update immediately (scrubbing)
      if (!isPlaying) {
        if (!this.updateDuringScrub && state.previewFrame !== null) {
          return
        }
        this.setFrame(currentFrame)
        if (!this.updateDuringScrub && previousState.previewFrame !== null) {
          lastUpdateTime = performance.now()
        }
        return
      }

      // During playback - skip updates unless explicitly enabled
      if (!this.updateDuringPlayback) {
        return
      }

      // Throttled updates during playback
      const now = performance.now()
      if (now - lastUpdateTime >= this.throttleMs) {
        this.setFrame(currentFrame)
        lastUpdateTime = now
      }
    })
  }
}

const sharedFrames = new Map<string, SharedThrottledFrame>()

function getSharedFrame(
  updateDuringPlayback: boolean,
  updateDuringScrub: boolean,
  throttleMs: number,
): SharedThrottledFrame {
  const key = `${updateDuringPlayback}:${updateDuringScrub}:${throttleMs}`
  let shared = sharedFrames.get(key)
  if (!shared) {
    shared = new SharedThrottledFrame(updateDuringPlayback, updateDuringScrub, throttleMs)
    sharedFrames.set(key, shared)
  }
  return shared
}

/**
 * Returns currentFrame that only updates when paused (default).
 *
 * Updates when:
 * - Playback stops (immediately syncs to current frame)
 * - User scrubs while paused (immediate updates)
 * - Component mounts
 *
 * Does NOT update during playback by default (set updateDuringPlayback: true to enable).
 */
export function useThrottledFrame(options: () => UseThrottledFrameOptions = () => ({})): {
  readonly current: number
} {
  const {
    updateDuringPlayback = false,
    updateDuringScrub = true,
    throttleMs = 100,
  } = $derived(options())

  const shared = $derived(getSharedFrame(updateDuringPlayback, updateDuringScrub, throttleMs))
  // Until the shared frame updates, a reader shows the frame it mounted at,
  // as one with its own subscription did.
  const mounted = $derived.by(() => ({
    frame: usePlaybackStore.getState().currentFrame,
    updates: untrack(() => shared.updates),
  }))
  untrack(() => mounted)

  // `updates` moves on every paused store write, a hover included; readers
  // re-run only when the frame they see changes.
  const frame = $derived(shared.updates > mounted.updates ? shared.frame : mounted.frame)

  $effect(() => shared.acquire())

  return {
    get current() {
      return frame
    },
  }
}

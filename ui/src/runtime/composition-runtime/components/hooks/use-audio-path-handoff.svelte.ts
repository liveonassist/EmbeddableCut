// SPDX-License-Identifier: MIT

import { untrack } from 'svelte'
import { PREVIEW_AUDIO_GAIN_RAMP_SECONDS } from '@/runtime/composition-runtime/utils/preview-audio-graph'

// Past the gain ramp, with room for the audio thread to have rendered its end.
const RETIRE_AFTER_MS = PREVIEW_AUDIO_GAIN_RAMP_SECONDS * 1000 + 20

/**
 * A router's switch between playback paths. A path takes tens of milliseconds
 * to sound once mounted (a media element loads, a decode and the SoundTouch
 * worklet start), so the one being left keeps playing until the new one
 * reports it's ready. Then their gains ramp across and the old one unmounts.
 */
export function useAudioPathHandoff<P extends string>(target: () => P, initial = untrack(target)) {
  let heard = $state(initial)
  let crossfading = $state(false)

  $effect(() => {
    if (!crossfading) return
    const timer = setTimeout(() => {
      heard = untrack(target)
      crossfading = false
    }, RETIRE_AFTER_MS)
    return () => clearTimeout(timer)
  })

  return {
    mounted: (path: P) => path === heard || path === target(),
    /** The path's share of its volume. */
    gain: (path: P) => {
      if (target() === heard) return 1
      if (path === heard) return crossfading ? 0 : 1
      return crossfading ? 1 : 0
    },
    /** A path calls this once it plays the transport's position, or could while paused. */
    ready: (path: P) => {
      if (path === untrack(target) && path !== heard) crossfading = true
    },
  }
}

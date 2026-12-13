// SPDX-License-Identifier: MIT

import type { CompositionInputProps } from '@/types/export'
import { useCompositionsStore } from '@/runtime/renderer/deps/timeline-compositions-contract'
import {
  buildDuckingSources,
  duckingGainAtFrame,
  ducksTarget,
  type DuckingSource,
} from '@/runtime/composition-runtime/utils/audio-ducking'

export type { DuckingSource }

export function collectDuckingSources(
  composition: CompositionInputProps,
  fps: number,
): DuckingSource[] {
  return buildDuckingSources(
    composition.tracks,
    fps,
    useCompositionsStore.getState().getComposition,
  )
}

/**
 * Multiply the ducking envelope into one channel of a target segment.
 * `segmentStartFrame` is the absolute timeline frame of `samples[0]` (same
 * mapping as `applyAnimatedVolume`). The source item never ducks itself;
 * overlapping sources take the deepest (minimum dB) gain.
 */
export function applyDucking(
  samples: Float32Array,
  sources: readonly DuckingSource[],
  segment: { itemId: string; trackId: string },
  segmentStartFrame: number,
  fps: number,
  sampleRate: number,
): Float32Array {
  const spanFrames = (samples.length / sampleRate) * fps
  const applicable = sources.filter(
    (source) =>
      ducksTarget(source, segment.itemId, segment.trackId) &&
      source.startFrame < segmentStartFrame + spanFrames &&
      source.endFrame + source.releaseFrames > segmentStartFrame,
  )
  if (applicable.length === 0) return samples

  const output = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const frame = segmentStartFrame + (i / sampleRate) * fps
    output[i] = samples[i]! * duckingGainAtFrame(applicable, frame)
  }
  return output
}

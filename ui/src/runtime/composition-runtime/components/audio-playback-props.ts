// SPDX-License-Identifier: MIT

import type { AudioClipFadeSpan } from '@/shared/utils/audio-fade-curve'
import type { AudioSegmentPart } from '@/runtime/composition-runtime/utils/audio-scene'
import type { ResolvedAudioEqSettings } from '@/types/audio'

/**
 * Shared clip-level playback controls used by all preview audio backends.
 * Transport-specific components add source identifiers on top of this shape.
 */
export interface AudioPlaybackProps {
  itemId: string
  liveGainItemIds?: string[]
  trimBefore?: number
  sourceFps?: number
  volume?: number
  /** The track's share of `volume`, which volume keyframes don't replace. */
  trackVolumeDb?: number
  playbackRate?: number
  isReversed?: boolean
  reverseSourceEnd?: number
  muted?: boolean
  durationInFrames: number
  audioFadeIn?: number
  audioFadeOut?: number
  audioFadeInCurve?: number
  audioFadeOutCurve?: number
  audioFadeInCurveX?: number
  audioFadeOutCurveX?: number
  /** Pitch offset in whole semitones (-12 to +12), set per-clip by the user */
  audioPitchSemitones?: number
  /** Fine pitch adjustment in cents (-100 to +100), applied additively after semitones */
  audioPitchCents?: number
  /** Pre-computed total pitch shift in semitones (semitones + cents/100 + parent composition shift) */
  audioPitchShiftSemitones?: number
  audioEqStages?: ResolvedAudioEqSettings[]
  clipFadeSpans?: AudioClipFadeSpan[]
  parts?: AudioSegmentPart[]
  contentStartOffsetFrames?: number
  contentEndOffsetFrames?: number
  fadeInDelayFrames?: number
  fadeOutLeadFrames?: number
  crossfadeFadeIn?: number
  crossfadeFadeOut?: number
  volumeMultiplier?: number
  /**
   * Called once the path plays the transport's position, or could while
   * paused: a router keeps the path it's switching away from until then.
   */
  onReady?: () => void
}

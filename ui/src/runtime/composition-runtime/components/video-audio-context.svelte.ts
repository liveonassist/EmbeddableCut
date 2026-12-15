// SPDX-License-Identifier: MIT

import { select } from '$lib/store.svelte'
import { useStoreSelector } from '../../use-sync-external-store.svelte'
import { interpolate, useSequenceContext } from '@/runtime/composition-runtime/deps/player'
import { useGizmoStore } from '@/runtime/composition-runtime/deps/stores'
import { usePlaybackStore } from '@/runtime/composition-runtime/deps/stores'
import { useVideoConfig } from '../hooks/use-player-compat.svelte'
import { useRuntimeItemKeyframes } from './hooks/use-runtime-item-keyframes.svelte'
import {
  getPropertyKeyframes,
  interpolatePropertyValue,
} from '@/runtime/composition-runtime/deps/keyframes'
import type { VideoItem } from '@/types/timeline'
import {
  evaluateAudioFadeInCurve,
  evaluateAudioFadeOutCurve,
} from '@/shared/utils/audio-fade-curve'
import { routePreviewOutput } from './preview-output'
import { useDuckingGain } from '../contexts/audio-ducking-context.svelte'
import { resolvePreviewAudioEqStages } from '@/shared/utils/audio-eq'
import {
  useLiveMasterBusDb,
  useMixerLiveGain,
  clearMixerLiveGain,
} from '@/shared/state/mixer-live-gain'
import type { ResolvedAudioEqSettings } from '@/types/audio'
import {
  createPreviewClipAudioGraph,
  getSharedPreviewAudioContext,
  peekSharedPreviewAudioContext,
  rampPreviewClipEq,
  rampPreviewClipGain,
  setPreviewClipEq,
  setPreviewClipGain,
  type PreviewClipAudioGraph,
} from '@/runtime/composition-runtime/utils/preview-audio-graph'

// Track video elements that have been connected to Web Audio API
// A video element can only be connected to ONE MediaElementSourceNode ever
const connectedVideoElements = new WeakSet<HTMLVideoElement>()
const videoAudioGraphs = new WeakMap<HTMLVideoElement, PreviewClipAudioGraph>()
const videoAudioContexts = new WeakMap<HTMLVideoElement, AudioContext>()
// The EQ stages each graph last took. Volume changes every frame of a fade or
// a keyframed level; re-ramping every filter with it is wasted work.
const appliedEqStages = new WeakMap<PreviewClipAudioGraph, ReadonlyArray<ResolvedAudioEqSettings>>()

export function applyVideoElementAudioState(
  video: HTMLVideoElement,
  audioVolume: number,
  audioEqStages: ReadonlyArray<ResolvedAudioEqSettings>,
  output?: GainNode,
): void {
  // Pool creates elements muted. Keep element unmuted and control via volume/gain.
  video.muted = false
  const safeVolume = Math.max(0, audioVolume)

  // Already connected to Web Audio API: ramp gain and resume context if needed.
  if (connectedVideoElements.has(video)) {
    const graph = videoAudioGraphs.get(video)
    const audioContext = videoAudioContexts.get(video)
    if (graph) routePreviewOutput(graph, output, () => safeVolume)
    if (graph && audioContext?.state === 'running') {
      if (appliedEqStages.get(graph) !== audioEqStages) {
        rampPreviewClipEq(graph, audioEqStages)
        appliedEqStages.set(graph, audioEqStages)
      }
      rampPreviewClipGain(graph, safeVolume)
    } else if (graph) {
      // Context not running yet — direct assignment is safe (no audio output)
      setPreviewClipEq(graph, audioEqStages)
      appliedEqStages.set(graph, audioEqStages)
      setPreviewClipGain(graph, safeVolume)
    }
    if (audioContext?.state === 'suspended') {
      audioContext.resume()
    }
    return
  }

  // Always route preview video audio through the shared clip graph so future
  // EQ/SFX can be inserted in one place for video and audio clips alike.
  try {
    const graph = createPreviewClipAudioGraph({ eqStageCount: audioEqStages.length })
    if (!graph) {
      video.volume = Math.min(1, safeVolume)
      return
    }

    routePreviewOutput(graph, output, () => safeVolume)
    video.volume = 1
    const sourceNode = graph.context.createMediaElementSource(video)
    sourceNode.connect(graph.sourceInputNode)

    connectedVideoElements.add(video)
    videoAudioGraphs.set(video, graph)
    videoAudioContexts.set(video, graph.context)

    if (graph.context.state === 'suspended') {
      graph.context.resume()
    }
    setPreviewClipEq(graph, audioEqStages)
    appliedEqStages.set(graph, audioEqStages)
    rampPreviewClipGain(graph, safeVolume)
  } catch {
    // Fallback if Web Audio setup fails.
    video.volume = Math.min(1, safeVolume)
  }
}

/**
 * Pre-resume the shared AudioContext. Call on playback start so audio
 * is ready immediately when video elements begin playing. Without this,
 * the AudioContext may be suspended (browser autoplay policy) and audio
 * lags behind video by 50-100ms on cold resume.
 */
export function ensureAudioContextResumed(): void {
  const sharedPreviewContext = getSharedPreviewAudioContext()
  if (sharedPreviewContext?.state === 'suspended') {
    sharedPreviewContext.resume()
  }
}

/**
 * State of the shared preview AudioContext without creating one — `null` when
 * no context exists yet. Used by playback cold-start instrumentation.
 */
export function getPreviewAudioContextState(): AudioContextState | null {
  return peekSharedPreviewAudioContext()?.state ?? null
}

/** Expose connected-element tracking for use by video-content acquisition logic. */
export { connectedVideoElements, videoAudioContexts }

/**
 * Mute a video element's audio via Web Audio gain node. Called when pinning
 * elements for a transition — the composition's crossfade audio handles mixing,
 * so the DOM element must be silent to prevent doubling.
 * Operates directly on the gain node, bypassing component state for zero latency.
 */
function muteTransitionElement(video: HTMLVideoElement): void {
  const graph = videoAudioGraphs.get(video)
  const audioContext = videoAudioContexts.get(video)
  if (graph && audioContext && audioContext.state === 'running') {
    rampPreviewClipGain(graph, 0)
  } else if (graph) {
    setPreviewClipGain(graph, 0)
  } else {
    video.volume = 0
  }
}

/**
 * Set playback rate and play a paused element with gain at 0 (kept muted).
 * The composition's crossfade audio handles transition mixing. The DOM element
 * must play so the render loop can read pixels, but its audio stays silent.
 */
export function transitionSafePlay(video: HTMLVideoElement, targetRate: number): void {
  if (Math.abs(video.playbackRate - targetRate) > 0.01) {
    video.playbackRate = targetRate
  }

  if (!video.paused) {
    muteTransitionElement(video)
    return
  }

  // Mute before play — the element will stay muted for the duration of the transition
  muteTransitionElement(video)
  video.play().catch(() => {})
}

/**
 * Calculates video audio state with fades and preview support. Returns both
 * the final volume and resolved EQ stage chain for the clip, as getters.
 */
export function useVideoAudioState(
  item: () => VideoItem & { _sequenceFrameOffset?: number; trackVolumeDb?: number },
  muted: () => boolean,
  audioEqStages: () => ReadonlyArray<ResolvedAudioEqSettings>,
): {
  readonly audioVolume: number
  readonly output: GainNode | undefined
  readonly resolvedAudioEqStages: ResolvedAudioEqSettings[]
} {
  const videoConfig = useVideoConfig()
  // Get local frame from Sequence context (0-based within this Sequence)
  const sequenceContext = useSequenceContext()
  const itemId = $derived(item().id)
  const duckingGain = useDuckingGain(() => itemId)

  // Read preview values from unified preview system
  const itemPreview = useStoreSelector(useGizmoStore, (s) => s.preview?.[itemId])
  const preview = $derived(itemPreview.current?.properties)

  // Read master preview volume from playback store (only used during preview, not render)
  const previewMasterVolume = select(usePlaybackStore, (s) => s.volume)
  const previewMasterMuted = select(usePlaybackStore, (s) => s.muted)
  const masterBusDb = select(usePlaybackStore, (s) => s.masterBusDb)
  const liveMasterBusDb = useLiveMasterBusDb()

  const itemKeyframes = useRuntimeItemKeyframes(() => itemId)

  const stages = $derived(audioEqStages())
  const resolvedAudioEqStages = $derived(resolvePreviewAudioEqStages(stages, preview))

  // Mixer fader live gain - updated during drag without re-rendering the composition.
  // Clear when the composition re-renders with updated track volume (trackVolumeDb changes).
  const mixerGain = useMixerLiveGain(() => itemId)
  const trackVolumeDb = $derived(item().trackVolumeDb)
  $effect(() => {
    void trackVolumeDb
    clearMixerLiveGain(itemId)
  })

  const audioVolume = $derived.by(() => {
    if (muted()) return 0
    const clip = item()
    const fps = videoConfig.fps
    const sequenceFrame = sequenceContext?.localFrame ?? 0

    // Adjust frame for shared Sequences (split clips)
    // In a shared Sequence, localFrame is relative to the shared Sequence start,
    // not relative to this specific item. _sequenceFrameOffset corrects this.
    const frame = sequenceFrame - (clip._sequenceFrameOffset ?? 0)

    // Interpolate volume from keyframes if they exist, otherwise use static value
    const volumeKeyframes = getPropertyKeyframes(itemKeyframes.current, 'volume')
    const staticVolumeDb = preview?.volume ?? clip.volume ?? 0
    const itemVolumeDb =
      volumeKeyframes.length > 0
        ? interpolatePropertyValue(volumeKeyframes, frame, staticVolumeDb)
        : staticVolumeDb
    const volumeDb = itemVolumeDb + (clip.trackVolumeDb ?? 0)

    // Use preview values if available, otherwise use item's stored values
    const audioFadeIn = preview?.audioFadeIn ?? clip.audioFadeIn ?? 0
    const audioFadeOut = preview?.audioFadeOut ?? clip.audioFadeOut ?? 0
    const audioFadeInCurve = preview?.audioFadeInCurve ?? clip.audioFadeInCurve ?? 0
    const audioFadeOutCurve = preview?.audioFadeOutCurve ?? clip.audioFadeOutCurve ?? 0
    const audioFadeInCurveX = preview?.audioFadeInCurveX ?? clip.audioFadeInCurveX ?? 0.52
    const audioFadeOutCurveX = preview?.audioFadeOutCurveX ?? clip.audioFadeOutCurveX ?? 0.52

    // Calculate fade multiplier
    const fadeInFrames = Math.min(audioFadeIn * fps, clip.durationInFrames)
    const fadeOutFrames = Math.min(audioFadeOut * fps, clip.durationInFrames)

    let fadeMultiplier = 1
    const hasFadeIn = fadeInFrames > 0
    const hasFadeOut = fadeOutFrames > 0

    if (hasFadeIn || hasFadeOut) {
      const fadeOutStart = clip.durationInFrames - fadeOutFrames

      if (hasFadeIn && hasFadeOut) {
        if (fadeInFrames >= fadeOutStart) {
          // Overlapping fades
          const midPoint = clip.durationInFrames / 2
          const peakVolume = Math.min(1, midPoint / Math.max(fadeInFrames, 1))
          fadeMultiplier = interpolate(
            frame,
            [0, midPoint, clip.durationInFrames],
            [0, peakVolume, 0],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
          )
        } else {
          fadeMultiplier = interpolate(
            frame,
            [0, fadeInFrames, fadeOutStart, clip.durationInFrames],
            [0, 1, 1, 0],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
          )
        }
      } else if (hasFadeIn) {
        fadeMultiplier = evaluateAudioFadeInCurve(
          frame / fadeInFrames,
          audioFadeInCurve,
          audioFadeInCurveX,
        )
      } else {
        fadeMultiplier = evaluateAudioFadeOutCurve(
          (frame - fadeOutStart) / fadeOutFrames,
          audioFadeOutCurve,
          audioFadeOutCurveX,
        )
      }
    }

    // Convert dB to linear (0 dB = unity gain = 1.0)
    // +20dB = 10x, -20dB = 0.1x, -60dB ≈ 0.001x
    const linearVolume = Math.pow(10, volumeDb / 20)
    // Item volume with fades - allow values > 1 for volume boost (Web Audio API handles this)
    const itemVolume = Math.max(0, linearVolume * fadeMultiplier)

    // Apply master bus gain (project) then monitor volume (per-device).
    const masterBusGain = Math.pow(10, (liveMasterBusDb.current ?? masterBusDb.current) / 20)
    const effectiveMonitorVolume = previewMasterMuted.current ? 0 : previewMasterVolume.current

    return (
      itemVolume *
      duckingGain.current *
      (duckingGain.output ? 1 : masterBusGain * effectiveMonitorVolume) *
      mixerGain.current
    )
  })

  return {
    get output() {
      return duckingGain.output
    },
    get audioVolume() {
      return audioVolume
    },
    get resolvedAudioEqStages() {
      return resolvedAudioEqStages
    },
  }
}

// SPDX-License-Identifier: MIT

import { untrack } from 'svelte'
import { select } from '$lib/store.svelte'
import { useClockPlaybackRate, useSequenceContext } from '@/runtime/composition-runtime/deps/player'
import { useVideoConfig, useIsPlaying } from '../../hooks/use-player-compat.svelte'
import { useGizmoStore } from '@/runtime/composition-runtime/deps/stores'
import { usePlaybackStore } from '@/runtime/composition-runtime/deps/stores'
import { useKeyframesStore } from '@/runtime/composition-runtime/deps/stores'
import { useDuckingGain } from '../../contexts/audio-ducking-context.svelte'
import { useItemKeyframesFromContext } from '../../contexts/keyframes-context'
import {
  getPropertyKeyframes,
  interpolatePropertyValue,
} from '@/runtime/composition-runtime/deps/keyframes'
import { getAudioClipFadeMultiplier, getAudioFadeMultiplier } from '@/shared/utils/audio-fade-curve'
import { resolvePreviewAudioEqStages } from '@/shared/utils/audio-eq'
import { getAudioSegmentPartAt } from '@/runtime/composition-runtime/utils/audio-scene'
import {
  useLiveMasterBusDb,
  useMixerLiveGainProduct,
  clearMixerLiveGain,
} from '@/shared/state/mixer-live-gain'
import type { ResolvedAudioEqSettings } from '@/types/audio'
import type { AudioPlaybackProps } from '../audio-playback-props'
import { useStoreSelector } from '../../../use-sync-external-store.svelte'

/** Every field is a reactive getter. */
interface AudioPlaybackState {
  readonly frame: number
  readonly fps: number
  readonly playing: boolean
  readonly transportPlaybackRate: number
  readonly isPreviewScrubbing: boolean
  readonly resolvedVolume: number
  readonly output: GainNode | undefined
  readonly resolvedAudioEqStages: ResolvedAudioEqSettings[]
}

export function useAudioPlaybackState(props: () => AudioPlaybackProps): AudioPlaybackState {
  const itemId = () => props().itemId
  const duckingGain = useDuckingGain(itemId)
  const sequenceContext = useSequenceContext()
  const frame = $derived(sequenceContext?.localFrame ?? 0)
  const videoConfig = useVideoConfig()
  const playing = useIsPlaying()
  const transportPlaybackRate = useClockPlaybackRate()
  // Subscribe to the scrub lifecycle, not the changing preview frame itself.
  // Audio is silent while the pointer is down, so adapters can defer decode and
  // graph allocation until the scrub settles on its final frame.
  const hasPreviewFrame = select(usePlaybackStore, (state) => state.previewFrame !== null)
  const hasActiveGizmo = select(useGizmoStore, (state) => state.activeGizmo !== null)
  const isPreviewScrubbing = $derived(
    !playing.current && hasPreviewFrame.current && !hasActiveGizmo.current,
  )

  // A merged segment plays several clips; level, EQ, automation and live edits
  // follow the one under the playhead. The part changes only at a cut, so the
  // selectors below re-run there rather than every frame.
  const parts = $derived(props().parts)
  const part = $derived(parts && getAudioSegmentPartAt(parts, frame))
  const partItemId = $derived(part?.itemId ?? itemId())
  const partFrame = $derived(frame - (part?.startFrame ?? 0))

  const itemPreview = useStoreSelector(useGizmoStore, (state) => state.preview?.[partItemId])
  const preview = $derived(itemPreview.current?.properties)

  const previewMasterVolume = select(usePlaybackStore, (state) => state.volume)
  const previewMasterMuted = select(usePlaybackStore, (state) => state.muted)
  const masterBusDb = select(usePlaybackStore, (state) => state.masterBusDb)
  const liveMasterBusDb = useLiveMasterBusDb()

  const contextKeyframes = useItemKeyframesFromContext(() => partItemId)
  const storeKeyframes = useStoreSelector(
    useKeyframesStore,
    (state) => state.keyframesByItemId[partItemId],
  )
  const itemKeyframes = $derived(contextKeyframes.current ?? storeKeyframes.current)

  const mixerGain = useMixerLiveGainProduct(() => [partItemId, ...(props().liveGainItemIds ?? [])])
  // Every clip's: one that joins this segment brings the live gain its old
  // segment held over its volume commit.
  const clearItemIds = $derived(parts?.map((entry) => entry.itemId) ?? [itemId()])
  // Compared by value, as React's dependency list was.
  const clearKeyItemIds = $derived(clearItemIds.join('\0'))
  const clearKeyVolume = $derived(
    parts?.map((entry) => entry.volumeDb).join('\0') ?? `${props().volume ?? 0}`,
  )
  $effect(() => {
    void clearKeyItemIds
    void clearKeyVolume
    for (const id of untrack(() => clearItemIds)) clearMixerLiveGain(id)
  })

  const resolvedVolume = $derived.by(() => {
    const {
      volume: segmentVolume = 0,
      trackVolumeDb = 0,
      muted = false,
      durationInFrames,
      audioFadeIn = 0,
      audioFadeOut = 0,
      audioFadeInCurve = 0,
      audioFadeOutCurve = 0,
      audioFadeInCurveX = 0.52,
      audioFadeOutCurveX = 0.52,
      clipFadeSpans,
      contentStartOffsetFrames = 0,
      contentEndOffsetFrames = 0,
      fadeInDelayFrames = 0,
      fadeOutLeadFrames = 0,
      crossfadeFadeIn,
      crossfadeFadeOut,
      volumeMultiplier = 1,
    } = props()
    const fps = videoConfig.fps
    const volume = part?.volumeDb ?? segmentVolume

    // Keyframes and the properties preview set the clip's own level, so the
    // track's share of `volume` still applies on top of either.
    const volumeKeyframes = getPropertyKeyframes(itemKeyframes, 'volume')
    const staticVolumeDb = preview?.volume === undefined ? volume : preview.volume + trackVolumeDb
    const effectiveVolumeDb =
      volumeKeyframes.length > 0
        ? interpolatePropertyValue(volumeKeyframes, partFrame, staticVolumeDb - trackVolumeDb) +
          trackVolumeDb
        : staticVolumeDb

    const clipFadeMultiplier = clipFadeSpans
      ? getAudioClipFadeMultiplier(frame, clipFadeSpans)
      : getAudioFadeMultiplier({
          frame,
          durationInFrames,
          fadeInFrames: (preview?.audioFadeIn ?? audioFadeIn) * fps,
          fadeOutFrames: (preview?.audioFadeOut ?? audioFadeOut) * fps,
          contentStartOffsetFrames,
          contentEndOffsetFrames,
          fadeInDelayFrames,
          fadeOutLeadFrames,
          fadeInCurve: preview?.audioFadeInCurve ?? audioFadeInCurve,
          fadeOutCurve: preview?.audioFadeOutCurve ?? audioFadeOutCurve,
          fadeInCurveX: preview?.audioFadeInCurveX ?? audioFadeInCurveX,
          fadeOutCurveX: preview?.audioFadeOutCurveX ?? audioFadeOutCurveX,
        })

    const fadeMultiplier =
      clipFadeMultiplier *
      getAudioFadeMultiplier({
        frame,
        durationInFrames,
        fadeInFrames: crossfadeFadeIn,
        fadeOutFrames: crossfadeFadeOut,
        useEqualPower: true,
      })

    const linearVolume = Math.pow(10, effectiveVolumeDb / 20)
    const itemVolume = muted ? 0 : Math.max(0, linearVolume * fadeMultiplier)
    const masterBusGain = Math.pow(10, (liveMasterBusDb.current ?? masterBusDb.current) / 20)
    const effectiveMonitorVolume = previewMasterMuted.current ? 0 : previewMasterVolume.current

    return (
      itemVolume *
      duckingGain.current *
      (duckingGain.output ? 1 : masterBusGain * effectiveMonitorVolume) *
      Math.max(0, volumeMultiplier) *
      mixerGain.current
    )
  })

  const audioEqStages = $derived(part?.audioEqStages ?? props().audioEqStages)
  const resolvedAudioEqStages = $derived(resolvePreviewAudioEqStages(audioEqStages, preview))

  return {
    get frame() {
      return frame
    },
    get fps() {
      return videoConfig.fps
    },
    get playing() {
      return playing.current
    },
    get transportPlaybackRate() {
      return transportPlaybackRate.current
    },
    get isPreviewScrubbing() {
      return isPreviewScrubbing
    },
    get output() {
      return duckingGain.output
    },
    get resolvedVolume() {
      return resolvedVolume
    },
    get resolvedAudioEqStages() {
      return resolvedAudioEqStages
    },
  }
}

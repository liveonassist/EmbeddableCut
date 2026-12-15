<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { useGizmoStore } from '@/runtime/composition-runtime/deps/stores'
  import { useClockPlaybackRate } from '@/runtime/composition-runtime/deps/player'
  import {
    hasAudioPitchOverride,
    isAudioPitchShiftActive,
    resolvePreviewAudioPitchShiftSemitones,
  } from '@/shared/utils/audio-pitch'
  import { useStoreSelector } from '../../../use-sync-external-store.svelte'
  import { useAudioPathHandoff } from '../hooks/use-audio-path-handoff.svelte'
  import NativePitchCorrectedAudio from './native-pitch-corrected-audio.svelte'
  import DecodedPitchCorrectedAudio from './decoded-pitch-corrected-audio.svelte'
  import { PLAYBACK_RATE_TOLERANCE, type PitchCorrectedAudioProps } from './types'

  let props: PitchCorrectedAudioProps = $props()

  const playbackRate = $derived(props.playbackRate ?? 1)
  const clockPlaybackRate = useClockPlaybackRate()
  const isReverseShuttle = $derived(clockPlaybackRate.current < 0)
  // Any clip of a merged segment may be the one pitched or previewing its pitch,
  // and the whole segment plays on one path.
  const parts = $derived(props.parts ?? [props])
  // Stay on the decoded SoundTouch path while the user is actively previewing a
  // pitch change — even if the resolved shift currently lands on 0 — so crossing
  // the zero boundary during a drag doesn't tear down and re-decode the graph.
  const hasActivePitchPreview = useStoreSelector(useGizmoStore, (state) =>
    parts.some((part) => hasAudioPitchOverride(state.preview?.[part.itemId]?.properties)),
  )
  const requiresPitchCorrection = $derived(
    hasActivePitchPreview.current ||
      parts.some((part) =>
        isAudioPitchShiftActive(
          resolvePreviewAudioPitchShiftSemitones({
            base: part,
            additionalSemitones: props.audioPitchShiftSemitones,
          }),
        ),
      ),
  )
  const decodeMediaId = $derived(props.mediaId ?? `legacy-src:${props.src}`)
  const shouldUseNativePath = $derived(
    props.isReversed !== true &&
      !isReverseShuttle &&
      !requiresPitchCorrection &&
      Math.abs(playbackRate - 1) <= PLAYBACK_RATE_TOLERANCE,
  )
  // The element plays while the decoded path decodes and starts, even when
  // the decoded path is the first choice.
  const handoff = useAudioPathHandoff(() => (shouldUseNativePath ? 'native' : 'decoded'), 'native')
</script>

{#if handoff.mounted('native')}
  <NativePitchCorrectedAudio
    {...props}
    {playbackRate}
    volumeMultiplier={(props.volumeMultiplier ?? 1) * handoff.gain('native')}
    onReady={() => handoff.ready('native')}
  />
{/if}
{#if handoff.mounted('decoded')}
  <DecodedPitchCorrectedAudio
    {...props}
    mediaId={decodeMediaId}
    {playbackRate}
    volumeMultiplier={(props.volumeMultiplier ?? 1) * handoff.gain('decoded')}
    onReady={() => handoff.ready('decoded')}
  />
{/if}

<!-- SPDX-License-Identifier: MIT -->
<!--
  Custom decoder adapter for codecs that native media elements cannot decode
  or seek reliably (for example AC-3/E-AC-3, Vorbis, and PCM endian variants).

  - playbackRate === 1: keep buffered WebAudio playback from decoded bins for
    the fastest startup and scrubbing response.
  - playbackRate !== 1: use a local SoundTouch worklet path directly from
    decoded AudioBuffers, avoiding WAV/object-URL round-trips before preview.
-->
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
  import CustomDecoderBufferedAudio from '../custom-decoder-buffered-audio.svelte'
  import CustomDecoderPitchPreservedAudio from './custom-decoder-pitch-preserved-audio.svelte'
  import type { CustomDecoderAudioProps } from './types'

  let props: CustomDecoderAudioProps = $props()

  const playbackRate = $derived(props.playbackRate ?? 1)
  const transportPlaybackRate = useClockPlaybackRate()
  const isShuttleRate = $derived(Math.abs(transportPlaybackRate.current - 1) > 0.0001)
  // Any clip of a merged segment may be the one pitched or previewing its pitch,
  // and the whole segment plays on one path.
  const parts = $derived(props.parts ?? [props])
  // Stay on the SoundTouch path while a pitch preview is active so crossing the
  // zero boundary mid-drag doesn't remount between buffered and pitch-preserved.
  const hasActivePitchPreview = useStoreSelector(useGizmoStore, (state) =>
    parts.some((part) => hasAudioPitchOverride(state.preview?.[part.itemId]?.properties)),
  )
  const shouldUseBufferedPlayback = $derived(
    props.isReversed !== true &&
      !isShuttleRate &&
      Math.abs(playbackRate - 1) <= 0.0001 &&
      !hasActivePitchPreview.current &&
      !parts.some((part) =>
        isAudioPitchShiftActive(
          resolvePreviewAudioPitchShiftSemitones({
            base: part,
            additionalSemitones: props.audioPitchShiftSemitones,
          }),
        ),
      ),
  )
  const handoff = useAudioPathHandoff(() =>
    shouldUseBufferedPlayback ? 'buffered' : 'pitch-preserved',
  )
</script>

{#if handoff.mounted('buffered')}
  <CustomDecoderBufferedAudio
    {...props}
    {playbackRate}
    volumeMultiplier={(props.volumeMultiplier ?? 1) * handoff.gain('buffered')}
    onReady={() => handoff.ready('buffered')}
  />
{/if}
{#if handoff.mounted('pitch-preserved')}
  <CustomDecoderPitchPreservedAudio
    {...props}
    {playbackRate}
    volumeMultiplier={(props.volumeMultiplier ?? 1) * handoff.gain('pitch-preserved')}
    onReady={() => handoff.ready('pitch-preserved')}
  />
{/if}

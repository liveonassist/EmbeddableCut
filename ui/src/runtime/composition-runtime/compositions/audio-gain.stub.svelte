<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import type { AudioPlaybackProps } from '../components/audio-playback-props'
  import { useAudioPlaybackState } from '../components/hooks/use-audio-playback-state.svelte'

  let props: AudioPlaybackProps = $props()
  const playback = useAudioPlaybackState(() => props)
  const eq = $derived(JSON.stringify(playback.resolvedAudioEqStages))
</script>

<output data-testid={props.itemId} data-eq={eq}>{playback.resolvedVolume}</output>

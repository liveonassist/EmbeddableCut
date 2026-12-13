<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import type { AudioPlaybackProps } from '../components/audio-playback-props'
  import { useAudioPlaybackState } from '../components/hooks/use-audio-playback-state.svelte'

  let props: AudioPlaybackProps = $props()
  const playback = useAudioPlaybackState(() => props)
</script>

<output data-testid={props.itemId}>{playback.resolvedVolume}</output>

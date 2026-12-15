<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import type { Clock } from '@/runtime/player/clock/Clock'
  import ClockProvider from '@/runtime/player/clock/ClockProvider.svelte'
  import ClockBridgeInner from '@/runtime/player/clock/ClockBridgeInner.svelte'
  import { VideoConfigProvider } from '@/runtime/composition-runtime/deps/player'
  import type { AudioEqSettings } from '@/types/audio'
  import type { TimelineTrack } from '@/types/timeline'
  import type { Transition } from '@/types/transition'
  import MainComposition from './main-composition.svelte'

  let {
    clock,
    tracks,
    transitions = [],
    busAudioEq,
  }: {
    clock: Clock
    tracks: TimelineTrack[]
    transitions?: Transition[]
    busAudioEq?: AudioEqSettings
  } = $props()
</script>

<ClockProvider {clock} fps={30} durationInFrames={180}>
  <ClockBridgeInner inFrame={null} outFrame={null}>
    <VideoConfigProvider fps={30} width={1280} height={720} durationInFrames={180}>
      <MainComposition {tracks} {transitions} {busAudioEq} fps={30} />
    </VideoConfigProvider>
  </ClockBridgeInner>
</ClockProvider>

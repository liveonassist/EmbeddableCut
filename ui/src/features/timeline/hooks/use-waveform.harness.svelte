<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { useWaveform } from './use-waveform.svelte'

  let { endSec, pixelsPerSecond }: { endSec: number; pixelsPerSecond: number } = $props()

  useWaveform(() => ({
    mediaId: 'media-1',
    blobUrl: 'blob:test',
    isVisible: true,
    deferDurationSec: 14_400,
    pixelsPerSecond,
    visibleSourceStartSec: 0,
    visibleSourceEndSec: endSec,
  }))
</script>

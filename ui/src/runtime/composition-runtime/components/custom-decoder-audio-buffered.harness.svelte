<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  // Test stand-in for CustomDecoderBufferedAudio.
  let { volumeMultiplier }: { volumeMultiplier?: number } = $props()
</script>

<div data-testid="buffered" data-volume-multiplier={volumeMultiplier}></div>

<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { FADER_SCALE_MARKS, dbToFaderPercent } from './fader'
</script>

<div class="relative w-[24px] min-w-[24px] shrink-0">
  <!-- Match the label, EQ, ducking and S/M rows above the fader. -->
  <div class="absolute inset-x-0 bottom-[18px]" style:top="calc(68px + var(--duck-row))">
    {#each FADER_SCALE_MARKS as mark (mark)}
      <div
        class="absolute right-0 translate-y-1/2 text-[9px] font-mono text-muted-foreground/70 leading-none whitespace-nowrap"
        style:bottom="{dbToFaderPercent(mark)}%"
      >
        {mark}
      </div>
    {/each}
  </div>
</div>

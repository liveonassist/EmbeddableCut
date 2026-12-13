<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { t } from '$lib/i18n.svelte'
  import { TRACK_SECTION_DIVIDER_HEIGHT } from '@/features/timeline/constants'
  import { cn } from '@/shared/ui/cn'
  import type { TrackSectionDividerProps } from './types'

  let { class: className, onMouseDown, onDoubleClick, onKeyDown }: TrackSectionDividerProps = $props()
</script>

<div class={cn('group/divider relative shrink-0', className)} style:height="{TRACK_SECTION_DIVIDER_HEIGHT}px">
  <div
    aria-hidden="true"
    data-testid="track-row-section-divider"
    class="pointer-events-none absolute inset-0 z-30"
  >
    <div
      class="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-muted-foreground/50 transition-colors group-hover/divider:bg-primary group-focus-within/divider:bg-primary"
    ></div>
  </div>
  {#if onMouseDown}
    <button
      type="button"
      data-track-section-divider="true"
      class="absolute inset-0 -my-1 z-40 cursor-row-resize bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60"
      data-marquee-ignore
      tabindex={onKeyDown ? 0 : -1}
      aria-label={t('timeline.trackRow.resizeSections')}
      onmousedown={onMouseDown}
      ondblclick={onDoubleClick}
      onkeydown={onKeyDown}
      onclick={(event) => event.stopPropagation()}
    ></button>
  {/if}
</div>

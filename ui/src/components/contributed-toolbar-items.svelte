<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { findEditorUi } from '$lib/context'
  import type { ToolbarContribution } from '../extensions/contributions'
  import { Button } from './ui/button'
  import Contribution from './contribution.svelte'
  import ContributionIcon from './contribution-icon.svelte'

  let { region }: { region: ToolbarContribution['region'] } = $props()
  const editorUi = findEditorUi()
  const items = $derived(editorUi?.contributions.toolbar(region) ?? [])
</script>

{#if editorUi}
  {#each items as item (item.id)}
    {#if item.content}
      <Contribution content={item.content} context={{ editor: editorUi.editor }} class="flex items-center" />
    {:else}
      <Button
        variant="outline"
        size="icon"
        class="h-7 w-7"
        onclick={() => item.onSelect?.({ editor: editorUi.editor })}
        data-tooltip={item.label}
        data-tooltip-side={region === 'timeline' ? 'top' : 'bottom'}
        aria-label={item.label}
        data-contribution-id={item.id}
      >
        {#if item.icon}
          <ContributionIcon icon={item.icon} class="h-4 w-4" />
        {:else}
          <span class="text-[10px] font-medium leading-none">{item.label}</span>
        {/if}
      </Button>
    {/if}
  {/each}
{/if}

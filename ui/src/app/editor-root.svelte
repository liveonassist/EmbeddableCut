<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import type { Snippet } from 'svelte'
  import { setEditorUi, type EditorUi } from '$lib/context'
  import { toast } from 'svelte-sonner'
  import { onNotification } from '@/shared/notifications'
  import { GlobalTooltip } from '@/components/ui/global-tooltip'
  import { Toaster } from '@/components/ui/sonner'
  import { TooltipProvider } from '@/components/ui/tooltip'
  import {
    getGpuSelectionState,
    subscribeGpuSelection,
  } from '@/infrastructure/gpu-shared/gpu-adapter-choice'

  /**
   * The root of a mounted editor: provides the editor UI context, and mounts
   * what FreeCut's app root does — the tooltip provider, the global
   * `data-tooltip` tooltip and the toaster.
   */
  let { ui, children }: { ui: EditorUi; children?: Snippet } = $props()

  // svelte-ignore state_referenced_locally
  setEditorUi(ui)

  $effect(() => onNotification(({ level, message }) => toast[level](message)))

  // The dialog loads once there's a GPU to ask about: this root is on every page
  // of the app, and importing the dialog here brought the whole editor with it.
  let asksForGpu = $state(false)
  $effect(() => {
    const ask = ({ pending }: ReturnType<typeof getGpuSelectionState>) => {
      if (pending !== null) asksForGpu = true
    }
    ask(getGpuSelectionState())
    return subscribeGpuSelection(ask)
  })
</script>

<TooltipProvider delayDuration={300}>
  {@render children?.()}
  {#if asksForGpu}
    {#await import('@/features/editor/components/gpu-choice-dialog.svelte') then { default: GpuChoiceDialog }}
      <GpuChoiceDialog />
    {/await}
  {/if}
  <GlobalTooltip />
  <Toaster theme={ui.theme.mode} />
</TooltipProvider>

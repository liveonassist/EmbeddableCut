<!-- SPDX-License-Identifier: MIT -->
<script lang="ts" module>
  import type { GpuAdapterOption } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
  import { gpuDisplayName } from '@/infrastructure/gpu-shared/gpu-identity'

  /** What the browser says the GPU is: never more than it says (`gpu-identity.ts`). */
  export function gpuOptionName(option: GpuAdapterOption, unknown: string): string {
    return gpuDisplayName(option.adapter) || unknown
  }
</script>

<script lang="ts">
  import BatteryMedium from '@lucide/svelte/icons/battery-medium'
  import Zap from '@lucide/svelte/icons/zap'
  import { t } from '$lib/i18n.svelte'
  import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
  } from '@/components/ui/alert-dialog'
  import {
    chooseGpu,
    dismissGpuChoice,
    getGpuSelectionState,
    subscribeGpuSelection,
  } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
  import { cn } from '@/shared/ui/cn'

  /**
   * Asks which GPU to use where the browser offers two different ones (see
   * `gpu-adapter-choice.ts`). Shows while the choice is pending: once on the
   * first session with these GPUs, or when asked from the health menu.
   */
  let selection = $state.raw(getGpuSelectionState())
  $effect(() =>
    subscribeGpuSelection((next) => {
      selection = next
    }),
  )
  const pending = $derived(selection.pending)
</script>

<AlertDialog
  bind:open={
    () => pending !== null,
    (open) => {
      if (!open) dismissGpuChoice()
    }
  }
>
  <!-- Inset from narrow screens' edges, and scrolling where a short window can't fit it. -->
  <AlertDialogContent class="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-lg">
    <AlertDialogHeader>
      <AlertDialogTitle>{t('editor.gpuChoice.title')}</AlertDialogTitle>
      <AlertDialogDescription>{t('editor.gpuChoice.description')}</AlertDialogDescription>
    </AlertDialogHeader>
    <div class="grid gap-2">
      {#each pending ?? [] as option (option.preference)}
        {@const fast = option.preference === 'high-performance'}
        {@const Icon = fast ? Zap : BatteryMedium}
        <button
          type="button"
          class={cn(
            'flex items-start gap-3 rounded-md border px-3 py-2.5 text-left transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            fast ? 'border-primary/50' : 'border-border',
            selection.preference === option.preference && 'bg-secondary',
          )}
          onclick={() => chooseGpu(option.preference)}
          data-testid={`gpu-choice-${option.preference}`}
        >
          <Icon class={cn('mt-0.5 h-4 w-4 shrink-0', fast ? 'text-primary' : 'text-muted-foreground')} />
          <span class="min-w-0 space-y-0.5">
            <span class="block text-sm font-medium text-foreground">
              {t(fast ? 'editor.gpuChoice.highPerformance' : 'editor.gpuChoice.lowPower')}
            </span>
            <span
              class="block break-words font-mono text-[11px] text-muted-foreground"
              data-testid={`gpu-choice-name-${option.preference}`}
            >
              {[
                gpuOptionName(option, t('editor.gpuChoice.unknownAdapter')),
                option.integrated && t('editor.gpuChoice.integrated'),
                option.software && t('editor.gpuChoice.software'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <span class="block text-xs text-muted-foreground">
              {t(fast ? 'editor.gpuChoice.highPerformanceHint' : 'editor.gpuChoice.lowPowerHint')}
            </span>
          </span>
        </button>
      {/each}
    </div>
    <AlertDialogFooter>
      <AlertDialogCancel>{t('editor.gpuChoice.later')}</AlertDialogCancel>
    </AlertDialogFooter>
  </AlertDialogContent>
</AlertDialog>

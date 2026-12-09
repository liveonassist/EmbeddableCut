<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { t } from '$lib/i18n.svelte'
  import { Label } from '@/components/ui/label'
  import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
  import {
    chooseGpu,
    getGpuSelectionState,
    subscribeGpuSelection,
    type GpuPreference,
  } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
  import { gpuOptionName } from './gpu-choice-dialog.svelte'

  /**
   * The Settings row for the GPU, shown only where the user may choose: the
   * selection is `ask` and the browser offers two different GPUs. A host that
   * picks the GPU itself, or a browser that offers one, leaves nothing here.
   */
  let selection = $state.raw(getGpuSelectionState())
  $effect(() =>
    subscribeGpuSelection((next) => {
      selection = next
    }),
  )

  const unknown = $derived(t('editor.gpuChoice.unknownAdapter'))
  const items = $derived([
    { value: 'default' as GpuPreference, label: t('settings.general.gpuDefault') },
    ...(selection.options ?? []).map((option) => ({
      value: option.preference as GpuPreference,
      label: `${t(
        option.preference === 'high-performance'
          ? 'editor.gpuChoice.highPerformance'
          : 'editor.gpuChoice.lowPower',
      )} · ${gpuOptionName(option, unknown)}`,
    })),
  ])
</script>

{#if selection.userCanChoose}
  <!-- Wraps under its label where the dialog is too narrow for both. -->
  <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    <div class="min-w-0">
      <Label class="text-sm">{t('settings.general.gpu')}</Label>
      <p class="text-xs text-muted-foreground">{t('settings.general.gpuHint')}</p>
    </div>
    <Select
      value={selection.preference}
      onValueChange={(value) => chooseGpu(value as GpuPreference)}
    >
      <SelectTrigger class="w-full min-w-0 sm:w-56" data-testid="gpu-choice-setting">
        <SelectValue class="truncate" />
      </SelectTrigger>
      <SelectContent class="max-w-[calc(100vw-2rem)]">
        {#each items as item (item.value)}
          <SelectItem value={item.value} class="whitespace-normal break-words">
            {item.label}
          </SelectItem>
        {/each}
      </SelectContent>
    </Select>
  </div>
{/if}

<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import X from '@lucide/svelte/icons/x'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import VolumeX from '@lucide/svelte/icons/volume-x'
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw'
  import { Portal } from 'bits-ui'
  import { portalTarget } from '$lib/context'
  import { t } from '$lib/i18n.svelte'
  import { FloatingPanel } from '@/components/ui/floating-panel'
  import {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuCheckboxItem,
    DropdownMenuLabel,
  } from '@/components/ui/dropdown-menu'
  import { Switch } from '@/components/ui/switch'
  import { setTracks, useItemsStore } from '@/features/editor/deps/timeline-store'
  import { sidechainPanel, showSidechain, sidechainReduction } from '@/shared/state/sidechain.svelte'
  import { isSidechainTrack } from '@/shared/utils/track-sidechain'
  import type { TimelineTrack, TrackSidechain } from '@/types/timeline'

  let { target, tracks }: { target: TimelineTrack; tracks: TimelineTrack[] } = $props()
  const defaults = { thresholdDb: -30, reductionDb: 12, attackSec: 0.08, releaseSec: 0.25 }
  type Parameter = keyof typeof defaults
  const selectionId = $props.id()
  const portal = portalTarget()
  let sourcesOpen = $state(false)
  const sources = $derived(
    tracks.filter((track) => track.id !== target.id && isSidechainTrack(track)),
  )
  const settings = $derived(sidechainPanel.draft ?? target.sidechain)
  const selected = $derived(sources.filter((track) => settings?.sourceTrackIds.includes(track.id)))
  const names = $derived(selected.map((track) => track.name).join(', '))
  const active = $derived(selected.length > 0 && !!settings?.enabled)
  const reduction = $derived(active ? sidechainReduction.get(target.id) : 0)

  // A drag that ends where it began fires no change event, so its draft would
  // outlive an undo and be written back by the next edit.
  $effect(() => {
    void target.sidechain
    sidechainPanel.draft = undefined
  })

  function focusPanel(panel: HTMLDivElement) {
    const previous = panel.ownerDocument.activeElement
    panel.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus()
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (event.target instanceof HTMLInputElement && event.target.type === 'number') return
      if (panel.querySelector('[aria-expanded="true"]')) return
      event.stopPropagation()
      showSidechain(null)
    }
    panel.addEventListener('keydown', close)
    return {
      destroy() {
        panel.removeEventListener('keydown', close)
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
      },
    }
  }

  function commit(next?: TrackSidechain) {
    // The live draft proxies the source list; project data must be cloneable.
    const sidechain = $state.snapshot(next)
    sidechainPanel.draft = undefined
    const current = useItemsStore.getState().tracks
    setTracks(current.map((track) => track.id === target.id ? { ...track, sidechain } : track))
  }

  function toggleSource(id: string, checked: boolean) {
    const ids = new Set(settings?.sourceTrackIds)
    if (checked) ids.add(id)
    else ids.delete(id)
    const sourceTrackIds = sources.filter((track) => ids.has(track.id)).map((track) => track.id)
    commit(
      sourceTrackIds.length ? { ...defaults, enabled: true, ...settings, sourceTrackIds } : undefined,
    )
  }

  function change(key: Parameter, value: number, save: boolean) {
    if (!settings || !Number.isFinite(value)) return
    const next = { ...settings, [key]: value }
    if (save) commit(next)
    else sidechainPanel.draft = next
  }
</script>

{#snippet parameter(key: Parameter, label: string, min: number, max: number, unit: 'ms' | 'dB')}
  {@const scale = unit === 'ms' ? 1000 : 1}
  {@const value = Math.round((settings ?? defaults)[key] * scale)}
  <div class="grid grid-cols-[4.5rem_1fr_4.5rem] items-center gap-3 text-xs">
    <span class="text-muted-foreground">{label}</span>
    <input
      type="range"
      class="h-5 min-w-0 w-full cursor-pointer accent-primary disabled:cursor-not-allowed"
      aria-label={label}
      aria-valuetext="{value} {unit}"
      {min} {max} {value}
      disabled={!active}
      oninput={(event) => change(key, event.currentTarget.valueAsNumber / scale, false)}
      onchange={(event) => change(key, event.currentTarget.valueAsNumber / scale, true)}
    />
    <label class="flex items-center gap-1 font-mono tabular-nums">
      <input
        type="number"
        class="h-6 w-12 rounded border border-transparent bg-muted/40 px-1 text-right [appearance:textfield] focus:border-primary focus:outline-none [&::-webkit-inner-spin-button]:appearance-none"
        aria-label="{label} ({unit})"
        {value} {min} {max} step={1}
        disabled={!active}
        onkeydown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.valueAsNumber = value
            event.currentTarget.blur()
          }
        }}
        onchange={(event) => {
          const input = event.currentTarget
          const next = Number.isFinite(input.valueAsNumber)
            ? Math.round(Math.min(max, Math.max(min, input.valueAsNumber)))
            : value
          input.valueAsNumber = next
          if (next !== value) change(key, next / scale, true)
        }}
      />
      <span class="text-muted-foreground">{unit}</span>
    </label>
  </div>
{/snippet}

<FloatingPanel
  title={t('editor.ducking.title')}
  defaultBounds={{
    x: Math.max(8, (window.innerWidth - 332) / 2),
    y: Math.max(8, (window.innerHeight - 360) / 2),
    width: Math.min(332, window.innerWidth - 16),
    height: 352,
  }}
  storageKey="editor:sidechainPanel"
  resizable={false}
  autoHeight
>
  {#snippet headerExtra()}
    <button
      type="button"
      class="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-label={t('editor.ducking.close')}
      onclick={() => showSidechain(null)}
    ><X size={14} /></button>
  {/snippet}
  <div
    use:focusPanel
    role="region"
    aria-label={t('editor.ducking.open', { track: target.name })}
    class="max-h-[calc(100dvh-64px)] overflow-y-auto text-xs"
  >
    <div class="space-y-3 p-3">
      <div class="flex items-center gap-2">
        <span class="h-3 w-1 shrink-0 rounded-sm" style:background-color={target.color || 'var(--primary)'}></span>
        <span class="min-w-0 flex-1 truncate font-semibold" title={target.name}>{target.name}</span>
        <Switch
          aria-label={t('editor.ducking.enabled')}
          checked={active}
          disabled={!selected.length}
          onCheckedChange={(enabled) => settings && commit({ ...settings, enabled })}
        />
      </div>
      <div class="flex items-center gap-3">
        <span class="w-[4.5rem] shrink-0 text-muted-foreground">{t('editor.ducking.source')}</span>
        <DropdownMenu bind:open={sourcesOpen}>
          {#if sourcesOpen}
            <!-- Preview handles opt back into pointer events even while the menu locks the body. -->
            <Portal to={portal}>
              <div aria-hidden="true" class="pointer-events-auto fixed inset-0 z-40"></div>
            </Portal>
          {/if}
          <DropdownMenuTrigger
            disabled={!sources.length}
            aria-label={t('editor.ducking.source')}
            aria-describedby={selectionId}
            title={names}
            class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-input px-3 text-xs shadow-sm hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          >
            <span id={selectionId} class="flex-1 truncate text-left">{names || t('editor.ducking.choose')}</span>
            {#if selected.length > 1}
              <span class="font-mono text-[10px] text-primary">{selected.length}</span>
            {/if}
            <ChevronDown class="size-4 shrink-0 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-[var(--bits-dropdown-menu-anchor-width)]">
            <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">
              {t('editor.ducking.any')}
            </DropdownMenuLabel>
            {#each sources as entry (entry.id)}
              <DropdownMenuCheckboxItem
                class="gap-2 text-xs"
                checked={settings?.sourceTrackIds.includes(entry.id) ?? false}
                closeOnSelect={false}
                onCheckedChange={(checked) => toggleSource(entry.id, checked)}
              >
                <span class="min-w-0 flex-1 truncate" title={entry.name}>{entry.name}</span>
                {#if entry.muted}<VolumeX class="size-3.5 text-muted-foreground" />{/if}
              </DropdownMenuCheckboxItem>
            {/each}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {#if !sources.length}
        <p class="text-muted-foreground">{t('editor.ducking.empty')}</p>
      {:else if reduction === null}
        <p role="alert" class="text-muted-foreground">{t('editor.ducking.unavailable')}</p>
      {:else if selected.length && selected.every((track) => track.muted)}
        <p class="text-muted-foreground">{t('editor.ducking.muted')}</p>
      {/if}
    </div>
    <div class="space-y-2 border-y border-border p-3" class:opacity-50={!active}>
      {@render parameter('thresholdDb', t('editor.ducking.threshold'), -80, 0, 'dB')}
      {@render parameter('reductionDb', t('editor.ducking.amount'), 0, 60, 'dB')}
      {@render parameter('attackSec', t('editor.ducking.attack'), 0, 5000, 'ms')}
      {@render parameter('releaseSec', t('editor.ducking.release'), 0, 5000, 'ms')}
    </div>
    <div class="space-y-2 p-3">
      <div class="flex items-center justify-between">
        <span class="text-muted-foreground">{t('editor.ducking.meter')}</span>
        <span class="font-mono tabular-nums">{reduction ? `−${reduction.toFixed(1)}` : '0.0'} dB</span>
      </div>
      <div class="h-1.5 overflow-hidden rounded-sm bg-muted">
        <div class="h-full bg-primary" style:width="{Math.min(100, 100 * (reduction ?? 0) / Math.max(1, settings?.reductionDb ?? 0))}%"></div>
      </div>
      <div class="flex items-center justify-between pt-1">
        <button type="button" class="text-muted-foreground hover:text-foreground disabled:opacity-50" disabled={!settings} onclick={() => commit()}>
          {t('editor.ducking.remove')}
        </button>
        <button type="button" class="flex items-center gap-1 text-muted-foreground hover:text-foreground disabled:opacity-50" disabled={!settings} onclick={() => settings && commit({ ...settings, ...defaults })}>
          <RotateCcw size={12} />{t('editor.ducking.reset')}
        </button>
      </div>
    </div>
  </div>
</FloatingPanel>

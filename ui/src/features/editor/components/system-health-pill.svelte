<!-- SPDX-License-Identifier: MIT -->
<script lang="ts" module>
  import type { HealthLevel, SystemHealthSnapshot } from '@/shared/state/system-health'

  function formatMb(bytes: number | null): string {
    if (bytes === null) return 'n/a'
    return `${Math.round(bytes / 1_000_000)} MB`
  }

  function formatPercent(used: number | null, total: number | null): string {
    if (used === null || total === null || total <= 0) return 'n/a'
    return `${Math.round((used / total) * 100)}%`
  }

  function formatMbps(bytesPerSec: number | null): string {
    if (bytesPerSec === null) return 'Idle'
    return `${((bytesPerSec * 8) / 1_000_000).toFixed(1)} Mbps`
  }

  function levelBadgeClass(level: HealthLevel): string {
    if (level === 'critical') return 'bg-destructive/15 text-destructive border-destructive/40'
    if (level === 'degraded') return 'bg-primary/15 text-primary border-primary/40'
    return 'bg-secondary text-secondary-foreground border-border'
  }

  function dotClass(level: HealthLevel): string {
    if (level === 'critical') return 'bg-destructive'
    if (level === 'degraded') return 'bg-primary'
    return 'bg-muted-foreground'
  }

  function gpuModeSummary(snapshot: SystemHealthSnapshot): string {
    const { gpu } = snapshot
    if (gpu.safeMode) return 'Safe Mode (2D)'
    if (gpu.path === 'canvas2d') return 'Canvas2D'
    if (gpu.path === 'webgpu-readback') return gpu.software ? 'WebGPU SW (RB)' : 'WebGPU (RB)'
    if (gpu.path === 'webgpu') return gpu.software ? 'WebGPU SW' : 'WebGPU HW'
    return 'Idle'
  }
</script>

<script lang="ts">
  import Activity from '@lucide/svelte/icons/activity'
  import Check from '@lucide/svelte/icons/check'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import Copy from '@lucide/svelte/icons/copy'
  import Gauge from '@lucide/svelte/icons/gauge'
  import Loader2 from '@lucide/svelte/icons/loader-circle'
  import ShieldAlert from '@lucide/svelte/icons/shield-alert'
  import Wrench from '@lucide/svelte/icons/wrench'
  import { select } from '$lib/store.svelte'
  import { t } from '$lib/i18n.svelte'
  import { toast } from 'svelte-sonner'
  import { Button } from '@/components/ui/button'
  import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
  } from '@/components/ui/collapsible'
  import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
  import { useDebugStore } from '@/features/editor/stores/debug-store'
  import { EffectsPipeline } from '@/infrastructure/gpu-effects/effects-pipeline'
  import { getGpuRuntimeStatus, setGpuSafeMode } from '@/infrastructure/gpu-shared/gpu-status'
  import { askGpuChoice } from '@/infrastructure/gpu-shared/gpu-adapter-choice'
  import { localInferenceRuntimeRegistry } from '@/shared/state/local-inference'
  import { usePlaybackStore } from '@/shared/state/playback'
  import {
    buildDiagnosticsReport,
    flushRegisteredCaches,
    runEnvironmentSelfTest,
    startSystemHealthMonitor,
    useSystemHealthStore,
    type HealthRecoveryActionId,
  } from '@/shared/state/system-health'
  import { cn } from '@/shared/ui/cn'
  import { useFeatures } from '../../../extensions/feature-gate.svelte'

  const healthSnapshot = select(useSystemHealthStore, (s) => s.snapshot)
  const selfTestRunning = select(useSystemHealthStore, (s) => s.selfTestRunning)
  const selfTestResult = select(useSystemHealthStore, (s) => s.selfTestResult)
  const showPerfPanel = select(useDebugStore, (s) => s.showPreviewPerfPanel)
  const useProxy = select(usePlaybackStore, (s) => s.useProxy)
  const previewQuality = select(usePlaybackStore, (s) => s.previewQuality)

  const features = useFeatures()
  const healthMode = $derived(features.mode('toolbar.health'))

  let open = $state(false)
  let devDetailsOpen = $state(false)
  let copied = $state(false)
  let busyAction = $state<string | null>(null)
  let copyTimer: number | undefined
  let hasNotifiedDegradation = false

  const snapshot = $derived(healthSnapshot.current)
  const primaryIssue = $derived(snapshot.issues[0] ?? null)
  const extraIssueCount = $derived(Math.max(0, snapshot.issues.length - 1))
  const gpuErrors = $derived(getGpuRuntimeStatus().recentErrors)

  $effect(() => {
    const overall = snapshot.overall
    const issue = primaryIssue
    if (healthMode !== 'on' || hasNotifiedDegradation || overall === 'ok' || !issue) return
    hasNotifiedDegradation = true
    if (open) return
    const notify = overall === 'critical' ? toast.error : toast.warning
    notify(issue.title, {
      id: 'system-health-first-degradation',
      description: issue.summary,
      duration: 10_000,
      action: {
        label: t('editor.diagnostics.openHealth'),
        onClick: () => {
          open = true
        },
      },
    })
  })

  $effect(() => {
    const stopMonitor = startSystemHealthMonitor()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (healthMode !== 'on') return
      const isD = event.code === 'KeyD' || event.key.toLowerCase() === 'd'
      if (!(event.altKey && event.shiftKey && isD)) return
      event.preventDefault()
      open = !open
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      stopMonitor()
      window.removeEventListener('keydown', handleKeyDown)
      if (copyTimer !== undefined) window.clearTimeout(copyTimer)
    }
  })

  function isActionRelevant(action: HealthRecoveryActionId): boolean {
    if (action === 'enable-proxies') return !useProxy.current
    if (action === 'lower-preview-quality') return previewQuality.current > 0.5
    return true
  }

  async function runRecoveryAction(action: HealthRecoveryActionId) {
    busyAction = action
    try {
      switch (action) {
        case 'enable-proxies':
          if (!usePlaybackStore.getState().useProxy) {
            usePlaybackStore.getState().toggleUseProxy()
          }
          break
        case 'lower-preview-quality':
          usePlaybackStore.getState().setPreviewQuality(0.5)
          break
        case 'flush-caches':
          await flushRegisteredCaches()
          break
        case 'unload-ai-models':
          await localInferenceRuntimeRegistry.unloadAll()
          break
        case 'reset-gpu':
          setGpuSafeMode(false)
          EffectsPipeline.resetCachedDevice()
          break
        case 'choose-gpu':
          open = false
          askGpuChoice()
          break
        case 'toggle-safe-mode': {
          const nextSafeMode = !snapshot.gpu.safeMode
          setGpuSafeMode(nextSafeMode)
          EffectsPipeline.resetCachedDevice()
          if (nextSafeMode) {
            if (usePlaybackStore.getState().previewQuality > 0.5) {
              usePlaybackStore.getState().setPreviewQuality(0.5)
            }
            if (!usePlaybackStore.getState().useProxy) {
              usePlaybackStore.getState().toggleUseProxy()
            }
          }
          break
        }
        case 'toggle-perf-hud':
          useDebugStore.getState().togglePreviewPerfPanel()
          break
        case 'run-self-test':
          await runEnvironmentSelfTest()
          break
      }
      useSystemHealthStore.getState().refreshSample()
    } finally {
      busyAction = null
    }
  }

  async function handleCopyReport() {
    const previewPerf =
      (window as unknown as { __PREVIEW_PERF__?: Record<string, unknown> }).__PREVIEW_PERF__ ??
      null
    const report = buildDiagnosticsReport({ previewPerf })
    const json = JSON.stringify(report, null, 2)
    try {
      await navigator.clipboard?.writeText(json)
    } catch {
      // Ignore clipboard failures in restricted headless environments.
    }
    copied = true
    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => {
      copied = false
      copyTimer = undefined
    }, 2000)
  }

  const adapterLabel = $derived(
    snapshot.gpu.adapter?.description ||
      [snapshot.gpu.adapter?.vendor, snapshot.gpu.adapter?.architecture]
        .filter(Boolean)
        .join(' / ') ||
      'None',
  )
</script>

<Popover bind:open>
  <PopoverTrigger>
    {#snippet child({ props })}
      {#if snapshot.overall === 'ok' || !primaryIssue}
        <Button
          {...props}
          variant="outline"
          size="icon"
          class={cn('h-7 w-7', open && 'border-primary/60 text-primary')}
          data-tooltip={open ? undefined : t('editor.diagnostics.tooltip')}
          data-tooltip-side="bottom"
          aria-label={t('editor.diagnostics.title')}
          data-testid="system-health-trigger"
        >
          <Activity class="h-4 w-4" />
        </Button>
      {:else}
        <Button
          {...props}
          variant="outline"
          size="sm"
          class={cn(
            'h-7 gap-1.5 px-2.5 text-xs font-medium bg-secondary border-border text-foreground hover:bg-accent',
            open && 'border-primary/60',
          )}
          data-tooltip={open ? undefined : t('editor.diagnostics.tooltip')}
          data-tooltip-side="bottom"
          aria-label={t('editor.diagnostics.title')}
          data-testid="system-health-trigger"
        >
          <span
            class={cn('h-2 w-2 shrink-0 rounded-full', dotClass(snapshot.overall))}
            aria-hidden="true"
          ></span>
          <span class="max-w-[160px] truncate @max-[1000px]/toolbar:hidden">{primaryIssue.title}</span>
          {#if extraIssueCount > 0}
            <span class="font-mono text-[11px] text-muted-foreground">+{extraIssueCount}</span>
          {/if}
        </Button>
      {/if}
    {/snippet}
  </PopoverTrigger>

  <PopoverContent
    align="end"
    sideOffset={8}
    class="flex w-[392px] max-w-[92vw] max-h-[calc(var(--bits-popover-content-available-height)-8px)] flex-col p-0 bg-popover border-border text-popover-foreground"
    data-testid="system-health-popover"
  >
    <!-- Header; the notices between it and the footer scroll in what height the window leaves. -->
    <div
      class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-panel-header px-3 py-2.5 rounded-t-md"
    >
      <div class="flex items-center gap-2 min-w-0">
        <Activity class="h-4 w-4 shrink-0 text-primary" />
        <span class="text-xs font-semibold tracking-tight">{t('editor.diagnostics.title')}</span>
        <span
          class={cn(
            'inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none',
            levelBadgeClass(snapshot.overall),
          )}
          data-testid="system-health-level"
        >
          {t(`editor.diagnostics.status.${snapshot.overall}`)}
        </span>
      </div>

      <Button
        variant="outline"
        size="sm"
        class={cn(
          'h-6 gap-1 px-2 text-[11px]',
          showPerfPanel.current && 'border-primary text-primary',
        )}
        onclick={() => useDebugStore.getState().togglePreviewPerfPanel()}
        data-testid="toggle-perf-hud-button"
      >
        <Gauge class="h-3 w-3" />
        {showPerfPanel.current
          ? t('editor.diagnostics.perfHudActive')
          : t('editor.diagnostics.perfHud')}
      </Button>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-2.5 space-y-2">
      <!-- Plain-English Status & Recovery Notices -->
      {#if snapshot.issues.length === 0}
        <div
          class="rounded-md border border-border bg-card px-3 py-2.5 text-xs text-card-foreground"
        >
          <p>{t('editor.diagnostics.healthySummary')}</p>
          <p class="mt-1 font-mono text-[11px] text-muted-foreground">
            {gpuModeSummary(snapshot)}
            {#if adapterLabel !== 'None'}
              {` · ${adapterLabel}`}
            {/if}
          </p>
        </div>
      {:else}
        <div class="space-y-2" data-testid="system-health-issues">
          {#each snapshot.issues as issue (issue.code)}
            <div class="rounded-md border border-border bg-card p-2.5 space-y-2">
              <div class="flex items-start justify-between gap-2">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span
                    class={cn('h-2 w-2 shrink-0 rounded-full', dotClass(issue.level))}
                    aria-hidden="true"
                  ></span>
                  <span class="text-xs font-semibold text-foreground">{issue.title}</span>
                </div>
                <span class="font-mono text-[11px] uppercase text-muted-foreground shrink-0">
                  {issue.domain}
                </span>
              </div>
              <p class="text-xs leading-relaxed text-card-foreground">{issue.summary}</p>
              <p class="font-mono text-[11px] text-muted-foreground break-words">{issue.detail}</p>
              {#if issue.actions.some(isActionRelevant)}
                <div class="flex flex-wrap gap-1.5 pt-0.5">
                  {#each issue.actions.filter(isActionRelevant) as action (action)}
                    <Button
                      variant="secondary"
                      size="sm"
                      class="h-6 px-2 text-[11px]"
                      disabled={busyAction !== null}
                      onclick={() => void runRecoveryAction(action)}
                      data-testid={`recovery-action-${issue.code}-${action}`}
                    >
                      {#if action === 'toggle-safe-mode'}
                        {snapshot.gpu.safeMode
                          ? t('editor.diagnostics.exitSafeMode')
                          : t('editor.diagnostics.safeMode')}
                      {:else}
                        {t(`editor.diagnostics.actions.${action}`)}
                      {/if}
                    </Button>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      <!-- 4-Domain Compact Status Grid (IBM Plex Mono) -->
      <div class="grid grid-cols-2 gap-1.5">
        <div class="rounded-md border border-border bg-muted px-2.5 py-1.5">
          <div class="text-[11px] font-medium text-muted-foreground">CPU / Playback</div>
          <div class="mt-0.5 font-mono text-[11px] text-foreground">
            {snapshot.cpu.frameTimeEmaMs > 0
              ? `${snapshot.cpu.frameTimeEmaMs.toFixed(1)}/${snapshot.cpu.frameBudgetMs.toFixed(0)}ms`
              : `${snapshot.cpu.hardwareConcurrency} cores`}
            {` · ${Math.round(snapshot.cpu.effectiveQuality * 100)}%`}
          </div>
        </div>

        <div class="rounded-md border border-border bg-muted px-2.5 py-1.5">
          <div class="text-[11px] font-medium text-muted-foreground">GPU / VRAM</div>
          <div class="mt-0.5 font-mono text-[11px] text-foreground truncate">
            {gpuModeSummary(snapshot)}
            {#if snapshot.gpu.vramBudgetBytes > 0}
              {` · ${formatMb(snapshot.gpu.vramUsedBytes)}`}
            {/if}
          </div>
        </div>

        <div class="rounded-md border border-border bg-muted px-2.5 py-1.5">
          <div class="text-[11px] font-medium text-muted-foreground">Memory / Storage</div>
          <div class="mt-0.5 font-mono text-[11px] text-foreground truncate">
            {snapshot.memory.jsHeapUsedBytes !== null
              ? `Heap ${formatMb(snapshot.memory.jsHeapUsedBytes)}`
              : snapshot.memory.deviceMemoryGb !== null
                ? `${snapshot.memory.deviceMemoryGb} GB RAM`
                : 'Heap n/a'}
            {` · Disk ${formatPercent(snapshot.memory.storageUsedBytes, snapshot.memory.storageQuotaBytes)}`}
          </div>
        </div>

        <div class="rounded-md border border-border bg-muted px-2.5 py-1.5">
          <div class="text-[11px] font-medium text-muted-foreground">Network</div>
          <div class="mt-0.5 font-mono text-[11px] text-foreground truncate">
            {snapshot.network.online
              ? `${formatMbps(snapshot.network.bandwidthBytesPerSec)} · ${snapshot.network.activeReads + snapshot.network.waitingReads} req`
              : 'Offline'}
          </div>
        </div>
      </div>

      <!-- Safe Mode quick switch when GPU is degraded or safe mode is active -->
      {#if snapshot.gpu.level !== 'ok' || snapshot.gpu.safeMode}
        <div class="flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-2">
          <div class="flex items-center gap-2 min-w-0">
            <ShieldAlert class="h-3.5 w-3.5 shrink-0 text-primary" />
            <span class="text-xs text-card-foreground truncate">
              {snapshot.gpu.safeMode
                ? 'Safe Mode active (CPU 2D canvas)'
                : 'Switch to 2D Safe Mode if preview stutters'}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            class="h-6 shrink-0 px-2 text-[11px]"
            onclick={() => void runRecoveryAction('toggle-safe-mode')}
            data-testid="quick-safe-mode-button"
          >
            {snapshot.gpu.safeMode
              ? t('editor.diagnostics.exitSafeMode')
              : t('editor.diagnostics.safeMode')}
          </Button>
        </div>
      {/if}

      <!-- Collapsible Developer Details -->
      <Collapsible bind:open={devDetailsOpen}>
        <CollapsibleTrigger>
          {#snippet child({ props })}
            <button
              {...props}
              type="button"
              class="flex w-full items-center justify-between rounded-md border border-border bg-muted px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
              data-testid="developer-details-toggle"
            >
              <span class="flex items-center gap-1.5">
                <Wrench class="h-3.5 w-3.5 text-muted-foreground" />
                {t('editor.diagnostics.developerDetails')}
              </span>
              <ChevronDown
                class={cn('h-3.5 w-3.5 transition-transform', devDetailsOpen && 'rotate-180')}
              />
            </button>
          {/snippet}
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div
            class="mt-1.5 rounded-md border border-border bg-card p-2.5 font-mono text-[11px] leading-relaxed text-card-foreground space-y-1"
            data-testid="developer-details-panel"
          >
            <div>Adapter: {adapterLabel}</div>
            <div>
              WebGPU: path={snapshot.gpu.path} sw={String(snapshot.gpu.software)} fallback={snapshot.gpu.fallbackReason ?? 'none'}
            </div>
            <div>
              Limits: maxTex2D={snapshot.gpu.limits?.maxTextureDimension2D ?? 'n/a'} · maxBuf={formatMb(snapshot.gpu.limits?.maxBufferSize ?? null)}
            </div>
            <div>
              GPU Errors: lost={snapshot.gpu.deviceLostCount} oom={snapshot.gpu.oomErrorCount} uncaptured={snapshot.gpu.uncapturedErrorCount}
            </div>
            <div>
              Playback: stalls={snapshot.cpu.recentStalls} longTasks={snapshot.cpu.longTaskCount} (max {Math.round(snapshot.cpu.maxLongTaskMs)}ms)
            </div>
            <div>
              Storage: {formatMb(snapshot.memory.storageUsedBytes)} / {formatMb(snapshot.memory.storageQuotaBytes)} (persisted={String(snapshot.memory.storagePersisted)})
            </div>
            {#if gpuErrors.length > 0}
              <div class="pt-1 border-t border-border text-destructive">
                Last GPU error: [{gpuErrors[gpuErrors.length - 1]!.kind}] {gpuErrors[gpuErrors.length - 1]!.message}
              </div>
            {/if}
          </div>
        </CollapsibleContent>
      </Collapsible>

      <!-- Self-Test Result -->
      {#if selfTestResult.current}
        {@const test = selfTestResult.current}
        <div
          class="rounded-md border border-border bg-card p-2.5 font-mono text-[11px] space-y-1"
          data-testid="self-test-result"
        >
          <div class="flex items-center justify-between text-foreground font-medium">
            <span>Environment Self-Test</span>
            <span>{test.durationMs}ms</span>
          </div>
          <div class="text-card-foreground">
            WebGPU: {test.webgpu.supported
              ? `${test.webgpu.software ? 'SW' : 'HW'} · interop=${test.webgpu.canvas2dInterop} · readback=${test.webgpu.readbackWorks}${test.webgpu.shaderFrameMs !== null ? ` · ${test.webgpu.shaderFrameMs}ms/pass` : ''}`
              : `Unavailable (${test.webgpu.error ?? 'none'})`}
          </div>
          <div class="text-muted-foreground">
            HW Decode: H264={test.decodeHardware.h264 ? 'ok' : 'no'} HEVC={test.decodeHardware.hevc ? 'ok' : 'no'} VP9={test.decodeHardware.vp9 ? 'ok' : 'no'} AV1={test.decodeHardware.av1 ? 'ok' : 'no'}
          </div>
          <div class="text-muted-foreground">
            Encode: H264={test.encodeVideo.h264 ? 'ok' : 'no'} VP9={test.encodeVideo.vp9 ? 'ok' : 'no'} AAC={test.encodeAudio.aac ? 'ok' : 'wasm'}
          </div>
        </div>
      {/if}
    </div>

    <!-- Footer -->
    <div
      class="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-panel-header px-3 py-2 rounded-b-md"
    >
      <Button
        variant="outline"
        size="sm"
        class="h-7 gap-1.5 px-2.5 text-xs"
        disabled={selfTestRunning.current}
        onclick={() => void runEnvironmentSelfTest()}
        data-testid="run-self-test-button"
      >
        {#if selfTestRunning.current}
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
          {t('editor.diagnostics.runningSelfTest')}
        {:else}
          {t('editor.diagnostics.runSelfTest')}
        {/if}
      </Button>

      <Button
        variant="secondary"
        size="sm"
        class="h-7 gap-1.5 px-2.5 text-xs"
        onclick={() => void handleCopyReport()}
        data-testid="copy-diagnostics-button"
      >
        {#if copied}
          <Check class="h-3.5 w-3.5 text-primary" />
          {t('editor.diagnostics.copiedReport')}
        {:else}
          <Copy class="h-3.5 w-3.5" />
          {t('editor.diagnostics.copyReport')}
        {/if}
      </Button>
    </div>
  </PopoverContent>
</Popover>

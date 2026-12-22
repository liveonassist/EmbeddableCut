<!-- SPDX-License-Identifier: MIT -->
<script module lang="ts">
  import { EDITOR_LAYOUT_CSS_VALUES } from '@/config/editor-layout'

  interface PlaybackControlsProps {
    totalFrames: number
    fps: number
  }

  const btnSize = `width: ${EDITOR_LAYOUT_CSS_VALUES.toolbarButtonSize}; height: ${EDITOR_LAYOUT_CSS_VALUES.toolbarButtonSize}`
</script>

<!--
  @component
  Transport controls with:
  - Play/Pause toggle
  - Frame navigation (previous/next)
  - Skip to start/end
  - Frame capture, of the whole picture or one track
  - Volume control
-->
<script lang="ts">
  import { untrack } from 'svelte'
  import { select } from '$lib/store.svelte'
  import { t } from '$lib/i18n.svelte'
  import { Button } from '@/components/ui/button'
  import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
  } from '@/components/ui/dropdown-menu'
  import { Separator } from '@/components/ui/separator'
  import Play from '@lucide/svelte/icons/play'
  import Pause from '@lucide/svelte/icons/pause'
  import SkipBack from '@lucide/svelte/icons/skip-back'
  import SkipForward from '@lucide/svelte/icons/skip-forward'
  import ChevronLeft from '@lucide/svelte/icons/chevron-left'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import Zap from '@lucide/svelte/icons/zap'
  import Camera from '@lucide/svelte/icons/camera'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import Loader2 from '@lucide/svelte/icons/loader-circle'
  import { usePlaybackStore } from '@/shared/state/playback'
  import { usePreviewBridgeStore } from '@/shared/state/preview-bridge'
  import { useItemsStore } from '@/features/preview/deps/timeline-store'
  import { findPictureAt } from '@/features/preview/deps/timeline-utils'
  import { saveFrame } from '@/features/preview/utils/save-frame'
  import type { TimelineItem, TimelineTrack } from '@/types/timeline'
  import { useFeatures } from '../../../extensions/feature-gate.svelte'
  import MonitorVolumeControl from './monitor-volume-control.svelte'
  let { totalFrames, fps }: PlaybackControlsProps = $props()

  let isSavingFrame = $state.raw(false)
  const setIsSavingFrame = (next: typeof isSavingFrame | ((prev: typeof isSavingFrame) => typeof isSavingFrame)) => {
    isSavingFrame = typeof next === 'function' ? (next as (prev: typeof isSavingFrame) => typeof isSavingFrame)(untrack(() => isSavingFrame)) : next
  }

  // Use granular selectors - Zustand v5 best practice
  // NOTE: Don't subscribe to currentFrame - only needed in click handlers
  // Read from store directly when needed to avoid re-renders every frame
  const isPlaying = select(usePlaybackStore, (s) => s.isPlaying)
  const useProxy = select(usePlaybackStore, (s) => s.useProxy)
  const togglePlayPause = usePlaybackStore.getState().togglePlayPause
  const setCurrentFrame = usePlaybackStore.getState().setCurrentFrame
  const setPreviewFrame = usePlaybackStore.getState().setPreviewFrame
  const toggleUseProxy = usePlaybackStore.getState().toggleUseProxy
  const setDisplayedFrame = usePreviewBridgeStore.getState().setDisplayedFrame

  // Note: Automatic playback loop is now handled by Composition Player
  // The Player controls frame advancement via frameupdate events

  // Note: totalFrames is the count, so valid frame indices are [0, totalFrames - 1]
  const lastValidFrame = $derived(Math.max(0, totalFrames - 1))

  const commitTimelineSeek = (frame: number) => {
    // Transport seeks should exit hover-scrub state so Player rendering
    // follows the actual playhead immediately.
    setPreviewFrame(null)
    setDisplayedFrame(null)
    setCurrentFrame(frame)
  }

  const handleGoToStart = () => commitTimelineSeek(0)
  const handleGoToEnd = () => commitTimelineSeek(lastValidFrame)
  const handlePreviousFrame = () => {
    const currentFrame = usePlaybackStore.getState().currentFrame
    commitTimelineSeek(Math.max(0, currentFrame - 1))
  }
  const handleNextFrame = () => {
    const currentFrame = usePlaybackStore.getState().currentFrame
    commitTimelineSeek(Math.min(lastValidFrame, currentFrame + 1))
  }

  const features = useFeatures()
  const saveTrackFrameMode = $derived(features.mode('track.save-frame'))
  let picturesAtPlayhead = $state.raw<{ track: TimelineTrack; item: TimelineItem }[]>([])

  const listPicturesAtPlayhead = () => {
    const { previewFrame, currentFrame } = usePlaybackStore.getState()
    const { tracks, itemsByTrackId } = useItemsStore.getState()
    picturesAtPlayhead = tracks.flatMap((track) => {
      const item = findPictureAt(itemsByTrackId[track.id] ?? [], previewFrame ?? currentFrame)
      return item ? [{ track, item }] : []
    })
  }

  const handleSaveFrame = async (track?: TimelineTrack) => {
    if (isSavingFrame) return

    setIsSavingFrame(true)
    try {
      await saveFrame({ fps, totalFrames, track })
    } finally {
      setIsSavingFrame(false)
    }
  }
</script>

<!-- Transport Controls -->
<div class="flex items-center gap-0.5 flex-shrink-0">
  <Button
    variant="ghost"
    size="icon"
    class="flex-shrink-0"
    style={btnSize}
    onclick={handleGoToStart}
    data-tooltip={t('preview.controls.goToStartTooltip')}
    aria-label={t('preview.controls.goToStart')}
  >
    <SkipBack class="w-3.5 h-3.5" />
  </Button>
  <Button
    variant="ghost"
    size="icon"
    class="flex-shrink-0"
    style={btnSize}
    onclick={handlePreviousFrame}
    data-tooltip={t('preview.controls.prevFrameTooltip')}
    aria-label={t('preview.controls.prevFrame')}
  >
    <ChevronLeft class="w-3.5 h-3.5" />
  </Button>
  <Button
    size="icon"
    class="flex-shrink-0"
    style={btnSize}
    onclick={togglePlayPause}
    data-tooltip={isPlaying.current ? t('preview.controls.pauseTooltip') : t('preview.controls.playTooltip')}
    aria-label={isPlaying.current ? t('preview.player.pause') : t('preview.player.play')}
  >
    {#if isPlaying.current}
      <Pause class="w-3.5 h-3.5" />
    {:else}
      <Play class="w-3.5 h-3.5 ml-0.5" />
    {/if}
  </Button>
  <Button
    variant="ghost"
    size="icon"
    class="flex-shrink-0"
    style={btnSize}
    onclick={handleNextFrame}
    data-tooltip={t('preview.controls.nextFrameTooltip')}
    aria-label={t('preview.controls.nextFrame')}
  >
    <ChevronRight class="w-3.5 h-3.5" />
  </Button>
  <Button
    variant="ghost"
    size="icon"
    class="flex-shrink-0"
    style={btnSize}
    onclick={handleGoToEnd}
    data-tooltip={t('preview.controls.goToEndTooltip')}
    aria-label={t('preview.controls.goToEnd')}
  >
    <SkipForward class="w-3.5 h-3.5" />
  </Button>
  <MonitorVolumeControl buttonStyle={btnSize} />
</div>
<!-- Save frame — hidden at narrow widths -->
<div class="hidden @min-[440px]:flex items-center gap-0.5 flex-shrink-0">
  <Separator orientation="vertical" class="h-4 flex-shrink-0" />
  <Button
    variant="ghost"
    size="icon"
    class="flex-shrink-0"
    style={btnSize}
    onclick={() => {
      void handleSaveFrame()
    }}
    disabled={isSavingFrame}
    data-tooltip={isSavingFrame
      ? t('preview.controls.savingFrameTooltip')
      : t('preview.controls.saveFrameTooltip')}
    aria-label={isSavingFrame ? t('preview.controls.savingFrame') : t('preview.controls.saveFrame')}
  >
    {#if isSavingFrame}
      <Loader2 class="w-3.5 h-3.5 animate-spin" />
    {:else}
      <Camera class="w-3.5 h-3.5" />
    {/if}
  </Button>
  {#if saveTrackFrameMode !== 'hidden'}
    <DropdownMenu onOpenChange={(open) => open && listPicturesAtPlayhead()}>
      <DropdownMenuTrigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon"
            class="w-4 flex-shrink-0"
            style="height: {EDITOR_LAYOUT_CSS_VALUES.toolbarButtonSize}"
            disabled={isSavingFrame || saveTrackFrameMode === 'locked'}
            data-tooltip={t('preview.controls.saveTrackFrame')}
            aria-label={t('preview.controls.saveTrackFrame')}
          >
            <ChevronDown class="w-3 h-3" />
          </Button>
        {/snippet}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" class="w-56">
        <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">
          {t('preview.controls.saveTrackFrame')}
        </DropdownMenuLabel>
        {#each picturesAtPlayhead as { track, item } (track.id)}
          <DropdownMenuItem class="gap-2 text-xs" onSelect={() => void handleSaveFrame(track)}>
            <span class="font-mono font-semibold">{track.name}</span>
            <span class="min-w-0 truncate text-muted-foreground">{item.label}</span>
          </DropdownMenuItem>
        {:else}
          <DropdownMenuItem disabled class="text-xs">
            {t('preview.controls.noTrackPicture')}
          </DropdownMenuItem>
        {/each}
      </DropdownMenuContent>
    </DropdownMenu>
  {/if}
</div>
<!-- Proxy toggle — hidden at narrow widths -->
<div class="hidden @min-[440px]:flex items-center gap-0.5 flex-shrink-0">
  <Separator orientation="vertical" class="h-4 flex-shrink-0" />
  <Button
    variant="ghost"
    size="icon"
    style={btnSize}
    class={`flex-shrink-0 ${
      useProxy.current
        ? 'text-green-500 hover:text-green-400 hover:bg-green-500/10'
        : 'text-muted-foreground hover:text-foreground'
    }`}
    onclick={toggleUseProxy}
    data-tooltip={useProxy.current
      ? t('preview.controls.proxyPlaybackOn')
      : t('preview.controls.proxyPlaybackOff')}
    aria-label={useProxy.current
      ? t('preview.controls.disableProxyPlayback')
      : t('preview.controls.enableProxyPlayback')}
  >
    <Zap class="w-3.5 h-3.5" />
  </Button>
</div>

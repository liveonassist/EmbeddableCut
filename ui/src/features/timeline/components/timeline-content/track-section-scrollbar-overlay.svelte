<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { withPerfMeasure } from '@/shared/logging/perf-marks'
  import { setGlobalCursorStyle } from '@/shared/ui/global-cursor-roots'
  import { wheelScrollDelta } from '../../utils/wheel-scroll'
  import type { TrackScrollbarSection } from './types'

  interface TrackSectionScrollbarOverlayProps {
    section: TrackScrollbarSection
    height: number
    scroll?: HTMLDivElement | null
  }

  /**
   * Scrollbar that tracks scroll position imperatively via DOM manipulation.
   * No reactive state for scrollTop — thumb updates bypass the update cycle.
   */
  let { section, height, scroll }: TrackSectionScrollbarOverlayProps = $props()

  let scrollbar = $state<HTMLDivElement | null>(null)
  let railEl = $state<HTMLDivElement | null>(null)
  let thumbEl = $state<HTMLDivElement | null>(null)
  let dragOffset = 0
  let detachDragListeners: (() => void) | null = null
  // Cache layout-derived values so drag/scroll handlers use current values
  // without needing updates
  let layout = { thumbHeight: 0, maxThumbTravel: 0, overflowHeight: 0 }

  // Compute layout metrics and update thumb size/position imperatively
  function updateThumbLayout() {
    const element = scroll
    const thumb = thumbEl
    if (!element || !thumb) return

    const clientHeight = element.clientHeight
    const scrollHeight = element.scrollHeight
    const overflowHeight = scrollHeight - clientHeight
    // The rail is already inset. Leave room to drag even in a short pane.
    const railHeight = railEl?.clientHeight ?? 0
    const minimum = Math.min(24, railHeight / 2)
    const thumbHeight = overflowHeight > 0
      ? Math.max(minimum, (clientHeight / scrollHeight) * railHeight)
      : 0
    layout = { thumbHeight, maxThumbTravel: railHeight - thumbHeight, overflowHeight }
    thumb.style.height = `${thumbHeight}px`
    if (scrollbar) scrollbar.style.visibility = thumbHeight > 0 ? '' : 'hidden'
    updateThumbPosition()
  }

  // Update thumb position only (cheaper — called on scroll)
  function updateThumbPosition() {
    const element = scroll
    const thumb = thumbEl
    if (!element || !thumb) return

    const { maxThumbTravel, overflowHeight } = layout
    if (overflowHeight <= 0 || maxThumbTravel <= 0) return

    const progress = Math.min(1, Math.max(0, element.scrollTop / overflowHeight))
    thumb.style.top = `${progress * maxThumbTravel}px`
    scrollbar?.setAttribute('aria-valuenow', String(Math.round(progress * 100)))
  }

  // Listen for scroll + resize, update thumb imperatively (no state)
  $effect(() => {
    const element = scroll
    void [thumbEl, railEl, scrollbar]
    if (!element) return

    return untrack(() => {
      let scrollFrameId = 0
      const scheduleThumbUpdate = () => {
        if (scrollFrameId !== 0) return
        scrollFrameId = window.requestAnimationFrame(() => {
          scrollFrameId = 0
          withPerfMeasure('tl.raf.scrollThumb', updateThumbPosition)
        })
      }

      // Full layout recalc on resize
      const resizeObserver = new ResizeObserver(() => {
        updateThumbLayout()
      })
      resizeObserver.observe(element)
      const contentElement = element.firstElementChild
      if (contentElement instanceof HTMLElement) {
        resizeObserver.observe(contentElement)
      }

      element.addEventListener('scroll', scheduleThumbUpdate, { passive: true })

      // Initial layout
      updateThumbLayout()

      return () => {
        if (scrollFrameId !== 0) cancelAnimationFrame(scrollFrameId)
        element.removeEventListener('scroll', scheduleThumbUpdate)
        resizeObserver.disconnect()
      }
    })
  })

  // Also recalc on height prop change
  $effect(() => {
    void height
    untrack(updateThumbLayout)
  })

  function syncScrollFromClientY(clientY: number) {
    const rail = railEl
    const scrollElement = scroll
    const { maxThumbTravel, overflowHeight } = layout
    if (!rail || !scrollElement || maxThumbTravel <= 0 || overflowHeight <= 0) return

    const railRect = rail.getBoundingClientRect()
    const nextThumbTop = Math.max(
      0,
      Math.min(maxThumbTravel, clientY - railRect.top - dragOffset),
    )

    scrollElement.scrollTop = (nextThumbTop / maxThumbTravel) * overflowHeight
  }

  function attachWheel(node: HTMLDivElement) {
    const handleWheel = (event: WheelEvent) => {
      if (!scroll) return
      event.preventDefault()
      scroll.scrollTop += wheelScrollDelta(event, scroll, 'y')
    }
    node.addEventListener('wheel', handleWheel, { passive: false })
    return () => node.removeEventListener('wheel', handleWheel)
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (!scroll) return
    const step = scroll.clientHeight
    switch (event.key) {
      case 'ArrowUp': scroll.scrollTop -= 16; break
      case 'ArrowDown': scroll.scrollTop += 16; break
      case 'PageUp': scroll.scrollTop -= step; break
      case 'PageDown': scroll.scrollTop += step; break
      case 'Home': scroll.scrollTop = 0; break
      case 'End': scroll.scrollTop = scroll.scrollHeight; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  function stopDragging() {
    if (detachDragListeners) {
      detachDragListeners()
      detachDragListeners = null
    }
    setGlobalCursorStyle('userSelect', '')
  }

  $effect(() => stopDragging)

  function handlePointerDown(event: PointerEvent) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()

    const thumbRect = thumbEl?.getBoundingClientRect()
    const pointerStartedOnThumb =
      !!thumbRect && event.clientY >= thumbRect.top && event.clientY <= thumbRect.bottom

    dragOffset =
      pointerStartedOnThumb && thumbRect ? event.clientY - thumbRect.top : layout.thumbHeight / 2

    if (!pointerStartedOnThumb) syncScrollFromClientY(event.clientY)

    const handlePointerMove = (moveEvent: PointerEvent) => {
      moveEvent.preventDefault()
      syncScrollFromClientY(moveEvent.clientY)
    }

    const handlePointerUp = () => {
      stopDragging()
    }

    setGlobalCursorStyle('userSelect', 'none')
    window.addEventListener('pointermove', handlePointerMove, { passive: false })
    window.addEventListener('pointerup', handlePointerUp, { passive: true })
    window.addEventListener('pointercancel', handlePointerUp, { passive: true })

    detachDragListeners = () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
    }
  }
</script>

{#if height > 0}
  <div
    bind:this={scrollbar}
    {@attach attachWheel}
    class="relative shrink-0 touch-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
    style:height={section === 'single'
      ? `${height}px`
      : `var(--timeline-${section}-pane-height, ${height}px)`}
    role="scrollbar"
    aria-label="{section} track section scrollbar"
    aria-controls="timeline-track-sections"
    aria-orientation="vertical"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={0}
    tabindex={0}
    onkeydown={handleKeyDown}
    onpointerdown={handlePointerDown}
  >
    <div bind:this={railEl} class="absolute inset-y-1 inset-x-0.5 rounded-sm bg-secondary/70">
      <div
        bind:this={thumbEl}
        class="absolute inset-x-0 rounded-sm bg-muted-foreground/55 hover:bg-muted-foreground/70 transition-colors cursor-grab active:cursor-grabbing active:bg-muted-foreground/75"
      ></div>
    </div>
  </div>
{/if}

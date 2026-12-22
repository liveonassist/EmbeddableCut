// SPDX-License-Identifier: MIT

import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { TimelineTrack } from '@/types/timeline'

import { useItemsStore } from '@/features/timeline/stores/items-store'
import { usePlaybackStore } from '@/shared/state/playback'
import { trackDropIndexRef } from '../hooks/use-track-drag.svelte'
import TrackHeader from './track-header.svelte'

const saveFrame = vi.hoisted(() => vi.fn())
vi.mock('@/features/timeline/deps/preview-ui', () => ({ saveFrame }))

function makeTrack(overrides: Partial<TimelineTrack> = {}): TimelineTrack {
  return {
    id: 'track-1',
    name: 'V1',
    kind: 'video',
    height: 72,
    locked: false,
    visible: true,
    muted: false,
    solo: false,
    volume: 0,
    order: 0,
    items: [],
    ...overrides,
  }
}

function headerProps(track: TimelineTrack, onToggleDisabled = vi.fn()) {
  return {
    track,
    isActive: false,
    isSelected: false,
    canDeleteTrack: true,
    canDeleteEmptyTracks: true,
    onToggleLock: () => undefined,
    onToggleSyncLock: () => undefined,
    onToggleDisabled,
    onToggleSolo: () => undefined,
    onSelect: () => undefined,
    onCloseGaps: () => undefined,
    onAddVideoTrack: () => undefined,
    onAddAudioTrack: () => undefined,
    onDeleteTrack: () => undefined,
    onDeleteEmptyTracks: () => undefined,
  }
}

function renderTrackHeader(track: TimelineTrack, onToggleDisabled = vi.fn()) {
  const renderResult = render(TrackHeader, headerProps(track, onToggleDisabled))

  return { ...renderResult, onToggleDisabled }
}

describe('TrackHeader', () => {
  beforeEach(() => {
    useItemsStore.getState().setItems([])
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('moves a lane above an initially hidden neighbour by holding at the pane edge', async () => {
    vi.useFakeTimers()
    const store = useItemsStore.getState()
    store.setTracks([makeTrack({ id: 'upper', name: 'V2' }), makeTrack({ order: 1 })])
    const lower = useItemsStore.getState().tracks[1]!
    store.setItems([
      {
        id: 'clip',
        type: 'video',
        trackId: lower.id,
        from: 0,
        durationInFrames: 90,
        label: 'clip.mp4',
        src: 'blob:clip',
        mediaId: 'media',
      },
    ])
    const { container } = renderTrackHeader(lower)
    const header = container.querySelector<HTMLElement>('[data-track-id] > div')!
    const pane = document.createElement('div')
    container.id = 'timeline-track-sections'
    pane.dataset.trackSectionScroll = 'video'
    container.append(pane)
    const height = lower.height
    Object.defineProperties(pane, {
      clientHeight: { value: height },
      scrollHeight: { value: 2 * height + 24 },
    })
    pane.scrollTop = height + 24
    pane.getBoundingClientRect = header.getBoundingClientRect = () =>
      new DOMRect(0, 100, 200, height)

    await fireEvent.mouseDown(header, { clientY: 100 + height / 2 })
    await fireEvent.mouseMove(window, { clientY: 101 })
    expect(trackDropIndexRef.current).toBe(1)
    vi.advanceTimersByTime(3 * height)
    await fireEvent.scroll(pane)
    expect(trackDropIndexRef.current).toBe(0)
    await fireEvent.mouseUp(window, { clientY: 101 })
    expect(useItemsStore.getState().items[0]?.trackId).toBe('upper')
    const releasedAt = pane.scrollTop
    vi.advanceTimersByTime(200)
    expect(pane.scrollTop).toBe(releasedAt)
  })

  it.each([
    [89, false],
    [90, true],
  ])('saves a picture of the track where it has one: at %i, disabled is %s', async (frame, off) => {
    useItemsStore.getState().setItems([
      {
        id: 'clip',
        type: 'video',
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'clip.mp4',
        src: 'blob:clip',
        mediaId: 'media',
      },
    ])
    usePlaybackStore.setState({ currentFrame: frame, previewFrame: null })
    saveFrame.mockClear()
    const track = makeTrack()
    const { container } = renderTrackHeader(track)

    await fireEvent.contextMenu(container.querySelector('[data-track-id="track-1"]')!)
    const entry = await screen.findByRole('menuitem', { name: 'Save Track Frame at Playhead' })
    expect(entry.hasAttribute('data-disabled')).toBe(off)
    await fireEvent.keyDown(entry, { key: 'Enter' })

    if (off) expect(saveFrame).not.toHaveBeenCalled()
    else expect(saveFrame).toHaveBeenCalledWith({ fps: 30, totalFrames: 90, track })
  })

  it('renders a unified disable control for video tracks', async () => {
    const { onToggleDisabled } = renderTrackHeader(
      makeTrack({ kind: 'video', visible: true, muted: false }),
    )

    expect(screen.getByRole('button', { name: 'Disable track' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hide track' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mute track' })).not.toBeInTheDocument()

    await fireEvent.click(screen.getByRole('button', { name: 'Disable track' }))

    expect(onToggleDisabled).toHaveBeenCalledTimes(1)
  })

  it('derives the disable state from audio mute status', () => {
    const { container } = renderTrackHeader(
      makeTrack({ id: 'track-2', name: 'A1', kind: 'audio', muted: true }),
    )

    expect(screen.getByRole('button', { name: 'Enable track' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show track' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unmute track' })).not.toBeInTheDocument()
    expect(container.querySelector('[data-track-id="track-2"]')).toHaveAttribute(
      'data-track-disabled',
      'true',
    )
  })

  it('calls onToggleDisabled when clicking Enable track on a muted audio track', async () => {
    const onToggleDisabled = vi.fn()
    renderTrackHeader(
      makeTrack({ id: 'track-3', name: 'A2', kind: 'audio', muted: true }),
      onToggleDisabled,
    )

    await fireEvent.click(screen.getByRole('button', { name: 'Enable track' }))

    expect(onToggleDisabled).toHaveBeenCalledTimes(1)
  })

  it('renders sync lock enabled by default and toggles the label when disabled', async () => {
    const { rerender } = render(TrackHeader, headerProps(makeTrack()))

    expect(screen.getByRole('button', { name: 'Disable sync lock' })).toBeInTheDocument()

    await rerender({ track: makeTrack({ syncLock: false }) })

    expect(screen.getByRole('button', { name: 'Enable sync lock' })).toBeInTheDocument()
  })
})

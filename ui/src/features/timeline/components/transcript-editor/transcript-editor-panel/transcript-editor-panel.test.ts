// SPDX-License-Identifier: MIT

import { flushSync } from 'svelte'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { VideoItem } from '@/types/timeline'
import type { MediaTranscript } from '@/types/storage'
import { useClipboardStore } from '@/shared/state/clipboard'
import { renderHook } from '@/features/timeline/test/render-hook.svelte'
import { useEditingShortcuts } from '@/features/timeline/hooks/shortcuts/use-editing-shortcuts.svelte'
import { useClipboardShortcuts } from '@/features/timeline/hooks/shortcuts/use-clipboard-shortcuts.svelte'
import { handleTranscriptClipboardCopy } from '@/features/timeline/utils/transcript-copy-bridge'
import { usePlaybackStore } from '@/shared/state/playback'
import { useSelectionStore } from '@/shared/state/selection'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { useTranscriptIgnoreStore } from '@/features/timeline/stores/transcript-ignore-store'

const transcript: MediaTranscript = {
  id: 'media-1',
  mediaId: 'media-1',
  model: 'whisper-tiny',
  quantization: 'q8',
  text: 'Hello world again',
  segments: [
    {
      text: 'Hello world again',
      start: 0,
      end: 1.5,
      words: [
        { text: 'Hello', start: 0, end: 0.4 },
        { text: 'world', start: 0.5, end: 0.9 },
        { text: 'again', start: 1, end: 1.4 },
      ],
    },
  ],
  createdAt: 0,
  updatedAt: 0,
} as unknown as MediaTranscript

vi.mock('@/features/timeline/deps/media-transcription-service', () => ({
  cancelMediaTranscriptionJob: vi.fn(),
  runMediaTranscriptionJob: vi.fn(),
  mediaTranscriptionService: {
    getTranscript: vi.fn(async () => transcript),
    syncExistingTranscriptCaptions: vi.fn(),
    onTranscriptChanged: vi.fn(() => () => {}),
  },
}))

const { TranscriptEditorPanel } = await import('./index')

function makeVideoItem(overrides: Partial<VideoItem> = {}): VideoItem {
  return {
    id: 'clip-1',
    type: 'video',
    trackId: 'track-1',
    from: 0,
    durationInFrames: 60,
    label: 'clip.mp4',
    src: 'blob:test',
    mediaId: 'media-1',
    sourceStart: 0,
    sourceEnd: 60,
    sourceDuration: 60,
    sourceFps: 30,
    ...overrides,
  }
}

describe('TranscriptEditorPanel', () => {
  beforeEach(() => {
    HTMLElement.prototype.setPointerCapture ??= () => {}
    useTimelineSettingsStore.setState({ fps: 30 })
    useItemsStore.getState().setItems([makeVideoItem()])
    useSelectionStore.setState({ selectedItemIds: ['clip-1'] })
    useTranscriptIgnoreStore.getState().clear()
    usePlaybackStore.setState({ currentFrame: 0 })
  })

  afterEach(() => {
    useClipboardStore.getState().clearItemsClipboard()
    cleanup()
  })

  it('renders the selected clip transcript as words without extra spacing', async () => {
    const { container } = render(TranscriptEditorPanel, { active: true })

    await vi.waitFor(() => expect(container.querySelector('[data-token-index="0"]')).not.toBeNull())

    const paragraph = container.querySelector('[data-token-index="0"]')!.parentElement!
    expect(paragraph.textContent).toBe('Hello world again')
    expect(screen.getByText('Hello').tagName).toBe('SPAN')
  })

  it('highlights the word at the playhead, within a paragraph and across them', async () => {
    useItemsStore.getState().setItems([makeVideoItem(), makeVideoItem({ id: 'clip-2', from: 60 })])
    useSelectionStore.setState({ selectedItemIds: ['clip-1', 'clip-2'] })
    const { container } = render(TranscriptEditorPanel, { active: true })
    await vi.waitFor(() => expect(container.querySelector('[data-token-index="5"]')).not.toBeNull())
    const highlightedAt = (frame: number) => {
      usePlaybackStore.setState({ currentFrame: frame })
      flushSync()
      return [...container.querySelectorAll<HTMLElement>('.bg-yellow-300')].map(
        (word) => word.dataset.tokenIndex,
      )
    }

    expect([0, 16, 76, 50, 0].map(highlightedAt)).toEqual([['0'], ['1'], ['4'], [], ['0']])
  })

  it('copies timed words instead of footage, leaving media copy as an explicit choice', async () => {
    render(TranscriptEditorPanel, { active: true })
    await fireEvent.pointerDown(await screen.findByText('world'), { pointerId: 1 })
    await fireEvent.click(screen.getByRole('button', { name: 'Copy media' }))
    expect(useClipboardStore.getState().itemsClipboard?.items[0]?.type).toBe('video')
    expect(handleTranscriptClipboardCopy(false)).toBe(true)
    expect(useClipboardStore.getState().itemsClipboard).toBeNull()
    expect(useClipboardStore.getState().captionWords).toMatchObject([
      { itemId: 'clip-1', text: 'world', sourceStart: 0.5, sourceEnd: 0.9 },
    ])
    await fireEvent.click(screen.getByRole('button', { name: 'Copy media' }))
    expect(useClipboardStore.getState().captionWords).toBeNull()
  })

  it('marks the selected words for deletion with Backspace', async () => {
    const { container } = render(TranscriptEditorPanel, { active: true })

    await vi.waitFor(() => expect(container.querySelector('[data-token-index="1"]')).not.toBeNull())

    const word = container.querySelector<HTMLElement>('[data-token-index="1"]')!
    await fireEvent.pointerDown(word, { pointerId: 1 })
    flushSync()
    expect(word.className).toContain('bg-primary')

    const region = screen.getByRole('region')
    await fireEvent.keyDown(region, { key: 'Backspace' })
    flushSync()

    expect(Object.keys(useTranscriptIgnoreStore.getState().ranges)).toEqual(['media-1'])
    expect(word.className).toContain('line-through')
  })

  it('reviews all uses of marked media before rippling through other tracks', async ({
    onTestFinished,
  }) => {
    const shortcuts = renderHook(() => {
      useEditingShortcuts(() => ({}))
      useClipboardShortcuts()
    })
    onTestFinished(shortcuts.unmount)
    useItemsStore.getState().setItems([
      makeVideoItem({ trackId: 'V4' }),
      makeVideoItem({ id: 'repeat', trackId: 'V4', from: 60 }),
      makeVideoItem({
        id: 'other',
        trackId: 'V1',
        mediaId: 'other',
        from: 15,
        durationInFrames: 12,
      }),
    ])
    render(TranscriptEditorPanel, { active: true })
    await fireEvent.pointerDown(await screen.findByText('world'), { pointerId: 1 })
    const region = screen.getByRole('region')
    const before = useItemsStore.getState().items
    await fireEvent.keyDown(region, { key: 'Delete', code: 'Delete' })
    await fireEvent.keyDown(region, { key: 'Enter', ctrlKey: true })
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('including unselected clips')
    expect(dialog.textContent).toContain('sync-locked tracks')
    expect(dialog.textContent).toContain('0:00.500 – 0:00.900')
    expect(dialog.textContent).toContain('select a caption on the timeline')
    await fireEvent.pointerLeave(region)
    dialog.focus()
    flushSync()
    await fireEvent.keyDown(dialog, { key: 'Delete', code: 'Delete' })
    await fireEvent.keyDown(dialog, { key: 'Backspace', code: 'Backspace', ctrlKey: true })
    await fireEvent.keyDown(dialog, { key: 'x', code: 'KeyX', ctrlKey: true })
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(useItemsStore.getState().items).toBe(before)
    expect(useTranscriptIgnoreStore.getState().ranges).toHaveProperty('media-1')
    expect(useClipboardStore.getState().itemsClipboard).toBeNull()

    await fireEvent.click(within(region).getByRole('button', { name: 'Delete marked media' }))
    const review = await screen.findByRole('alertdialog')
    await fireEvent.click(within(review).getByRole('button', { name: 'Delete marked media' }))
    const { items } = useItemsStore.getState()
    expect(items.some((item) => item.id === 'other')).toBe(false)
    expect(items.reduce((frames, item) => frames + item.durationInFrames, 0)).toBe(96)
    expect(useTranscriptIgnoreStore.getState().ranges).toEqual({})
  })

  it('does not touch the clipboard or timeline until a media cut is confirmed', async () => {
    render(TranscriptEditorPanel, { active: true })
    await fireEvent.pointerDown(await screen.findByText('world'), { pointerId: 1 })
    expect(handleTranscriptClipboardCopy(false)).toBe(true)
    const captions = useClipboardStore.getState().captionWords
    const before = useItemsStore.getState().items
    expect(handleTranscriptClipboardCopy(true)).toBe(true)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('selected words')
    expect(dialog.textContent).toContain('0.400 s total')
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(useItemsStore.getState().items).toBe(before)
    expect(useClipboardStore.getState().captionWords).toBe(captions)

    await fireEvent.click(screen.getByRole('button', { name: 'Cut media' }))
    const review = await screen.findByRole('alertdialog')
    await fireEvent.click(within(review).getByRole('button', { name: 'Cut media' }))
    expect(useClipboardStore.getState().itemsClipboard?.items[0]?.durationInFrames).toBe(12)
    expect(useItemsStore.getState().items.map((item) => item.durationInFrames)).toEqual([15, 33])
  })

  it('dismisses a pending delete if the marks change before confirmation', async () => {
    render(TranscriptEditorPanel, { active: true })
    await fireEvent.pointerDown(await screen.findByText('world'), { pointerId: 1 })
    await fireEvent.click(screen.getByRole('button', { name: 'Mark media for deletion' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Delete marked media' }))
    await screen.findByRole('alertdialog')
    useTranscriptIgnoreStore.getState().ignore({ 'media-1': [{ start: 0, end: 0.4 }] })
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(useTranscriptIgnoreStore.getState().ranges['media-1']).toHaveLength(2)
    expect(useItemsStore.getState().items[0]?.durationInFrames).toBe(60)
  })

  it('invalidates confirmation when the ripple context changes', async () => {
    render(TranscriptEditorPanel, { active: true })
    await fireEvent.pointerDown(await screen.findByText('world'), { pointerId: 1 })
    await fireEvent.click(screen.getByRole('button', { name: 'Cut media' }))
    const dialog = await screen.findByRole('alertdialog')
    const confirm = within(dialog).getByRole('button', { name: 'Cut media' })
    const { items, setItems } = useItemsStore.getState()
    setItems([...items, makeVideoItem({ id: 'other', trackId: 'V2' })])
    confirm.click()
    flushSync()
    expect(useClipboardStore.getState().itemsClipboard).toBeNull()
    expect(useItemsStore.getState().items).toHaveLength(2)
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('keeps the word selection through an edit to another clip', async () => {
    const { container } = render(TranscriptEditorPanel, { active: true })
    await vi.waitFor(() => expect(container.querySelector('[data-token-index="1"]')).not.toBeNull())
    const word = container.querySelector<HTMLElement>('[data-token-index="1"]')!
    await fireEvent.pointerDown(word, { pointerId: 1 })
    flushSync()

    useItemsStore
      .getState()
      .setItems([makeVideoItem(), makeVideoItem({ id: 'clip-2', mediaId: 'media-2', from: 60 })])
    flushSync()

    expect(word.className).toContain('bg-primary')
  })
})

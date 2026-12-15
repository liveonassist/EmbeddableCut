// SPDX-License-Identifier: MIT

import { fireEvent, render, screen, within } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { AudioItem } from '@/types/timeline'
import { useGizmoStore } from '@/features/editor/deps/preview'
import { useItemsStore } from '@/features/editor/deps/timeline-store'
import { setTimelineState } from '@/features/editor/deps/timeline-test-helpers-contract'
import AudioSection from './audio-section.svelte'

vi.mock('@/features/editor/deps/keyframes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/editor/deps/keyframes')>()),
  // A Svelte component is a function of its anchor and props; this one renders nothing.
  KeyframeToggle: () => {},
}))

vi.mock('../components', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components')>()),
  SliderInput: (await import('./audio-section-slider-input.stub.svelte')).default,
}))

const CLIP: AudioItem = {
  id: 'clip-1',
  type: 'audio',
  trackId: 'track-1',
  from: 0,
  durationInFrames: 90,
  label: 'tone.wav',
  src: 'blob:audio',
  mediaId: 'media-1',
}

describe('AudioSection gain', () => {
  const frames: FrameRequestCallback[] = []
  const runFrame = () => {
    for (const callback of frames.splice(0)) callback(performance.now())
  }

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback),
    )
    vi.stubGlobal('cancelAnimationFrame', () => {})
    setTimelineState({ items: [CLIP], fps: 30 })
    useGizmoStore.setState({ preview: null })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    frames.length = 0
  })

  it('keeps the live gain until its commit has reached the preview', async () => {
    const view = render(AudioSection, { items: [CLIP] })
    const gain = within(screen.getByText('Gain').parentElement!).getByRole('slider')

    await fireEvent.input(gain, { target: { value: '-12' } })
    await fireEvent.change(gain, { target: { value: '-12' } })
    // As the clip panel does, hand the section the committed clip.
    await view.rerender({ items: [useItemsStore.getState().itemById[CLIP.id]!] })

    // The preview takes the timeline a frame late, and playback prefers the
    // live value to it: dropped any sooner, the clip plays its old level.
    const preview = () => useGizmoStore.getState().preview?.[CLIP.id]?.properties
    expect(preview()).toEqual({ volume: -12 })
    runFrame()
    expect(preview()).toEqual({ volume: -12 })
    runFrame()
    expect(preview()).toBeUndefined()
  })
})

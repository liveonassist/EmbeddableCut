// SPDX-License-Identifier: MIT

import { flushSync } from 'svelte'
import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { usePlaybackStore } from '@/shared/state/playback'
import ThrottledFrameReader from './use-throttled-frame.harness.svelte'

function setPlayback(state: { currentFrame?: number; isPlaying?: boolean }) {
  usePlaybackStore.setState(state)
  flushSync()
}

describe('useThrottledFrame', () => {
  beforeEach(() => {
    usePlaybackStore.setState({ currentFrame: 0, isPlaying: false, previewFrame: null })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shares one store subscription and holds each reader while playing', () => {
    const subscribe = vi.spyOn(usePlaybackStore, 'subscribe')
    render(ThrottledFrameReader, { id: 'first' })
    render(ThrottledFrameReader, { id: 'second' })
    expect(subscribe).toHaveBeenCalledTimes(1)

    setPlayback({ currentFrame: 5 })
    expect(screen.getByTestId('first')).toHaveTextContent('5')
    expect(screen.getByTestId('second')).toHaveTextContent('5')

    setPlayback({ isPlaying: true })
    setPlayback({ currentFrame: 30 })
    render(ThrottledFrameReader, { id: 'late' })
    setPlayback({ currentFrame: 60 })
    expect(screen.getByTestId('first')).toHaveTextContent('5')
    expect(screen.getByTestId('late')).toHaveTextContent('30')

    setPlayback({ isPlaying: false })
    expect(screen.getByTestId('first')).toHaveTextContent('60')
    expect(screen.getByTestId('late')).toHaveTextContent('60')
  })

  it('leaves readers alone when a paused store write keeps their frame', () => {
    const reads: number[] = []
    render(ThrottledFrameReader, { id: 'reader', onRead: (frame: number) => reads.push(frame) })

    usePlaybackStore.setState({ previewFrame: 40 })
    usePlaybackStore.setState({ previewFrame: 41 })
    flushSync()
    expect(reads).toEqual([0])

    setPlayback({ currentFrame: 7 })
    expect(reads).toEqual([0, 7])
  })
})

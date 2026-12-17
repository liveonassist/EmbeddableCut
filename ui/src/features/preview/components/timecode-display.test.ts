// SPDX-License-Identifier: MIT

import { flushSync } from 'svelte'
import { fireEvent, render, screen } from '@testing-library/svelte'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { usePlaybackStore } from '@/shared/state/playback'
import { usePreviewBridgeStore } from '@/shared/state/preview-bridge'
import TimecodeDisplay from './timecode-display.svelte'

function resetPlaybackStore() {
  localStorage.clear()

  usePlaybackStore.setState({
    currentFrame: 12,
    currentFrameEpoch: 0,
    isPlaying: false,
    playbackRate: 1,
    loop: false,
    volume: 1,
    muted: false,
    zoom: -1,
    previewFrame: null,
    previewFrameEpoch: 0,
    frameUpdateEpoch: 0,
    previewItemId: null,
    useProxy: true,
    previewQuality: 1,
  })
  usePreviewBridgeStore.setState({
    displayedFrame: null,
    captureFrame: null,
    captureFrameImageData: null,
    captureCanvasSource: null,
  })
}

describe('TimecodeDisplay', () => {
  beforeEach(() => {
    resetPlaybackStore()
  })

  it('rewrites the time only when the shown frame changes', () => {
    render(TimecodeDisplay, { props: { fps: 30, totalFrames: 1000 } })
    const currentTime = screen.getByRole('button').querySelector('span')!
    const observer = new MutationObserver(() => undefined)
    observer.observe(currentTime, { childList: true, characterData: true, subtree: true })

    usePlaybackStore.setState({ volume: 0.5 })
    usePlaybackStore.setState({ frameUpdateEpoch: 1 })
    flushSync()
    expect(observer.takeRecords()).toHaveLength(0)

    usePlaybackStore.setState({ currentFrame: 13 })
    flushSync()
    expect(observer.takeRecords().length).toBeGreaterThan(0)
    expect(currentTime).toHaveTextContent('00:00:13')
    observer.disconnect()
  })

  it('keeps the same reserved width when toggling between SMPTE and frames', async () => {
    render(TimecodeDisplay, { props: { fps: 30, totalFrames: 1000 } })

    const button = screen.getByRole('button')
    const [currentTime, , totalTime] = button.querySelectorAll('span')

    expect(button).toHaveStyle({ '--timecode-width': 'calc(17ch + 0.75rem)' })
    expect(button).toHaveTextContent('00:00:12')
    expect(button).toHaveTextContent('00:33:09')

    await fireEvent.click(button)

    expect(button).toHaveStyle({ '--timecode-width': 'calc(17ch + 0.75rem)' })
    expect(currentTime).not.toHaveStyle({ width: '11ch' })
    expect(totalTime).not.toHaveStyle({ width: '11ch' })
    expect(button).toHaveTextContent('0012')
    expect(button).toHaveTextContent('0999')
  })

  it('reserves enough width for hour-long SMPTE values', () => {
    render(TimecodeDisplay, { props: { fps: 30, totalFrames: 180_001 } })

    expect(screen.getByRole('button')).toHaveStyle({
      '--timecode-width': 'calc(23ch + 0.75rem)',
    })
  })

  it('shows the skim preview frame in the timecode readout', () => {
    render(TimecodeDisplay, { props: { fps: 30, totalFrames: 1000 } })

    const button = screen.getByRole('button')
    expect(button).toHaveTextContent('00:00:12')

    usePlaybackStore.getState().setPreviewFrame(48)
    flushSync()

    expect(button).toHaveTextContent('00:01:18')
  })

  it('prefers the displayed overlay frame when fast scrub owns presentation', () => {
    render(TimecodeDisplay, { props: { fps: 30, totalFrames: 1000 } })

    const button = screen.getByRole('button')
    usePlaybackStore.setState({
      currentFrame: 12,
      currentFrameEpoch: 1,
      previewFrame: 48,
      previewFrameEpoch: 2,
    })
    flushSync()
    usePreviewBridgeStore.getState().setDisplayedFrame(50)
    flushSync()

    expect(button).toHaveTextContent('00:01:20')
  })
})

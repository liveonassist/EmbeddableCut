// SPDX-License-Identifier: MIT

import { render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { createClock } from '@/runtime/player/clock/Clock'
import { MAX_PREMOUNTED_CLIPS } from '@/runtime/player/video/VideoSourcePool'
import {
  makeNestedTimelineTrack,
  makeNestedVideoItem,
  makeParentCompositionItem,
  makeTestSubComposition,
  resetCompositionContentRuntimeState,
  storeTestSubComposition,
} from '../components/composition-content-test-helpers'
import Harness from './audio-ducking.harness.svelte'

vi.mock('../components/custom-decoder-audio', async () => ({
  CustomDecoderAudio: (await import('./audio-gain.stub.svelte')).default,
}))
vi.mock('../components/pitch-corrected-audio', async () => ({
  PitchCorrectedAudio: (await import('./audio-gain.stub.svelte')).default,
}))
vi.mock('../components/video-content', async () => ({
  VideoContent: (await import('./video-content.stub.svelte')).default,
}))

afterEach(() => {
  vi.restoreAllMocks()
  resetCompositionContentRuntimeState()
})

it('keeps a premounted video clip hidden on a visible track until its first frame', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 40 })
  const track = makeNestedTimelineTrack({
    id: 'v1',
    items: [makeNestedVideoItem({ id: 'clip', trackId: 'v1', from: 60, durationInFrames: 60 })],
  })
  render(Harness, { clock, tracks: [track] })

  const picture = screen.getByTestId('picture-clip')
  expect(getComputedStyle(picture).visibility).toBe('hidden')
  flushSync(() => clock.seekToFrame(60))
  expect(getComputedStyle(picture).visibility).toBe('visible')
  clock.dispose()
})

it('keeps a premounted clip inside a compound clip hidden until its first frame', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 40 })
  const sub = makeTestSubComposition({
    id: 'sub',
    name: 'Compound',
    durationInFrames: 120,
    items: [makeNestedVideoItem({ id: 'nested', from: 60, durationInFrames: 60 })],
  })
  storeTestSubComposition(sub)
  vi.spyOn(blobUrlManager, 'get').mockReturnValue('blob:video')
  const track = makeNestedTimelineTrack({
    id: 'v1',
    items: [
      makeParentCompositionItem({ compositionId: sub.id, trackId: 'v1', durationInFrames: 120 }),
    ],
  })
  const { unmount } = render(Harness, { clock, tracks: [track] })

  const picture = screen.getByTestId('picture-nested')
  expect(getComputedStyle(picture).visibility).toBe('hidden')
  flushSync(() => clock.seekToFrame(60))
  expect(getComputedStyle(picture).visibility).toBe('visible')
  unmount()
  clock.dispose()
})

it('keeps a premounting placement of a compound clip off the element another placement shows', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 40 })
  const sub = makeTestSubComposition({
    id: 'sub',
    name: 'Compound',
    durationInFrames: 90,
    items: [makeNestedVideoItem({ id: 'nested', from: 30, durationInFrames: 30 })],
  })
  storeTestSubComposition(sub)
  vi.spyOn(blobUrlManager, 'get').mockReturnValue('blob:video')
  const placement = (id: string, trackId: string, from: number) =>
    makeParentCompositionItem({ id, compositionId: sub.id, trackId, from, durationInFrames: 90 })
  // The second placement's clip premounts while the first's plays.
  const tracks = [
    makeNestedTimelineTrack({ id: 'v1', order: 0, items: [placement('first', 'v1', 0)] }),
    makeNestedTimelineTrack({ id: 'v2', order: 1, items: [placement('second', 'v2', 30)] }),
  ]
  const { unmount } = render(Harness, { clock, tracks })

  const [shown, premounted] = screen.getAllByTestId('picture-nested')
  expect(getComputedStyle(shown!).visibility).toBe('visible')
  expect(getComputedStyle(premounted!).visibility).toBe('hidden')
  expect(premounted!.dataset.poolClipId).not.toBe(shown!.dataset.poolClipId)
  unmount()
  clock.dispose()
})

it('keeps one element for a compound clip across a split of its placement', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 40 })
  const sub = makeTestSubComposition({
    id: 'sub',
    name: 'Compound',
    durationInFrames: 90,
    items: [makeNestedVideoItem({ id: 'nested', from: 30, durationInFrames: 30 })],
  })
  storeTestSubComposition(sub)
  vi.spyOn(blobUrlManager, 'get').mockReturnValue('blob:video')
  const half = (id: string, from: number) =>
    makeParentCompositionItem({
      id,
      originId: 'left',
      compositionId: sub.id,
      trackId: 'v1',
      from,
      durationInFrames: 45,
      sourceStart: from,
    })
  const track = makeNestedTimelineTrack({ id: 'v1', items: [half('left', 0), half('right', 45)] })
  const { unmount } = render(Harness, { clock, tracks: [track] })

  const beforeCut = screen.getByTestId('picture-nested').dataset.poolClipId
  flushSync(() => clock.seekToFrame(50))
  expect(screen.getByTestId('picture-nested').dataset.poolClipId).toBe(beforeCut)
  unmount()
  clock.dispose()
})

it('premounts only as many video clips as the pool allows, the nearest cuts first', () => {
  const clock = createClock({ fps: 30, durationInFrames: 180, initialFrame: 0 })
  const cuts = Array.from({ length: MAX_PREMOUNTED_CLIPS + 1 }, (_, index) => 40 + index)
  // Listed farthest first, so the clips premount in that order and nearer ones displace them.
  const track = makeNestedTimelineTrack({
    id: 'v1',
    items: cuts
      .toReversed()
      .map((from) =>
        makeNestedVideoItem({ id: `clip-${from}`, trackId: 'v1', from, durationInFrames: 1 }),
      ),
  })
  const { unmount } = render(Harness, { clock, tracks: [track] })

  const farthest = cuts.at(-1)!
  for (const from of cuts.slice(0, -1)) {
    expect(getComputedStyle(screen.getByTestId(`picture-clip-${from}`)).visibility).toBe('hidden')
  }
  expect(screen.queryByTestId(`picture-clip-${farthest}`)).toBeNull()
  // Past the budget, a clip mounts at its cut.
  flushSync(() => clock.seekToFrame(farthest))
  expect(getComputedStyle(screen.getByTestId(`picture-clip-${farthest}`)).visibility).toBe(
    'visible',
  )
  unmount()
  clock.dispose()
})

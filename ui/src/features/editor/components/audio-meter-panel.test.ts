// SPDX-License-Identifier: MIT

import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, expect, it } from 'vite-plus/test'
import {
  setTracks,
  useItemsStore,
  useTimelineCommandStore,
} from '@/features/editor/deps/timeline-store'
import { useEditorStore } from '@/shared/state/editor/store'
import type { TimelineTrack } from '@/types/timeline'
import AudioMeterPanel from './audio-meter-panel.svelte'

const track = (name: string, order: number): TimelineTrack => ({
  id: name,
  name,
  order,
  kind: 'audio',
  height: 72,
  visible: true,
  muted: false,
  locked: false,
  solo: false,
  volume: -6,
  items: [],
})

const voice = () => useItemsStore.getState().tracks.find((t) => t.id === 'Voice')!
const route = () => useItemsStore.getState().tracks.find((t) => t.id === 'Music')?.sidechain
const undo = () => flushSync(() => useTimelineCommandStore.getState().undo())
const redo = () => flushSync(() => useTimelineCommandStore.getState().redo())

// A mixer edit made after another track command must not leak into that
// command's undo snapshot, which holds the same track objects.
async function renderMixerAfterRouting() {
  useItemsStore.getState().setTracks([track('Voice', 0), track('Music', 1)])
  useEditorStore.getState().setMixerFloating(true)
  render(AudioMeterPanel)
  const music = useItemsStore.getState().tracks.find((t) => t.id === 'Music')!
  flushSync(() =>
    setTracks([
      voice(),
      {
        ...music,
        sidechain: {
          enabled: true,
          sourceTrackIds: ['Voice'],
          thresholdDb: -30,
          reductionDb: 12,
          attackSec: 0.08,
          releaseSec: 0.25,
        },
      },
    ]),
  )
  await screen.findByRole('button', { name: 'Mute Voice' })
}

afterEach(() => {
  useEditorStore.getState().setMixerFloating(false)
  useItemsStore.getState().setTracks([])
  useTimelineCommandStore.getState().clearHistory()
})

it('replaces the meters with the docked mixer in the same render', async () => {
  render(AudioMeterPanel)
  await fireEvent.keyDown(screen.getByRole('button', { name: 'Panel mode' }), { key: 'Enter' })
  const mixer = await screen.findByRole('menuitem', { name: 'Mixer' })
  flushSync(() => mixer.click())

  expect(screen.getByRole('complementary', { name: 'Audio mixer' })).toBeInTheDocument()
  expect(screen.queryByRole('complementary', { name: 'Audio meter' })).toBeNull()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Panel mode' })).toHaveFocus())
})

it('docks the mixer when selected from Meters with a floating mixer open', async () => {
  useEditorStore.getState().setMixerFloating(true)
  render(AudioMeterPanel)
  const meters = screen.getByRole('complementary', { name: 'Audio meter' })
  await fireEvent.keyDown(meters.querySelector('button')!, { key: 'Enter' })
  await fireEvent.click(await screen.findByRole('menuitem', { name: 'Mixer' }))

  expect(meters).not.toBeInTheDocument()
  expect(screen.getByRole('complementary', { name: 'Audio mixer' })).toBeInTheDocument()
  expect(useEditorStore.getState().mixerFloating).toBe(false)
})

it('undoes and redoes a fader drag in step with the command before it', async () => {
  await renderMixerAfterRouting()
  const fader = document.querySelector<HTMLDivElement>(
    '[data-track-id="Voice"][data-fader-root="true"]',
  )!
  Object.assign(fader, {
    getBoundingClientRect: () => ({ top: 20, bottom: 220, height: 200 }),
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
  })

  // On this 200px track, clientY 103.3 is −18 dB.
  await fireEvent.pointerDown(fader, { pointerId: 1, clientY: 140 })
  await fireEvent.pointerMove(fader, { pointerId: 1, clientY: 120 })
  await fireEvent.pointerMove(fader, { pointerId: 1, clientY: 103.3 })
  expect(voice().volume).toBe(-6)
  await fireEvent.pointerUp(fader, { pointerId: 1, clientY: 103.3 })
  expect(voice().volume).toBe(-18)

  undo()
  expect(voice().volume).toBe(-6)
  expect(route()).toBeDefined()
  undo()
  expect(voice().volume).toBe(-6)
  expect(route()).toBeUndefined()
  redo()
  expect(voice().volume).toBe(-6)
  expect(route()).toBeDefined()
  redo()
  expect(voice().volume).toBe(-18)
})

it.each(['Mute', 'Solo'] as const)(
  'undoes and redoes %s in step with the command before it',
  async (control) => {
    const flag = () => (control === 'Mute' ? voice().muted : voice().solo)
    await renderMixerAfterRouting()
    const button = screen.getByRole('button', { name: `${control} Voice` })

    await fireEvent.click(button)
    expect(flag()).toBe(true)
    expect(button).toHaveAttribute('aria-pressed', 'true')

    undo()
    expect(flag()).toBe(false)
    expect(route()).toBeDefined()
    undo()
    expect(flag()).toBe(false)
    expect(route()).toBeUndefined()
    redo()
    expect(flag()).toBe(false)
    redo()
    expect(flag()).toBe(true)
    expect(button).toHaveAttribute('aria-pressed', 'true')
  },
)

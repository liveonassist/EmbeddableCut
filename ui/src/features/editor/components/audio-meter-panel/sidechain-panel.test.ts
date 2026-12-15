// SPDX-License-Identifier: MIT

import { fireEvent, render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, expect, it } from 'vite-plus/test'
import {
  setTracks,
  useItemsStore,
  useTimelineCommandStore,
} from '@/features/editor/deps/timeline-store'
import { showSidechain, sidechainPanel } from '@/shared/state/sidechain.svelte'
import type { TimelineTrack } from '@/types/timeline'
import AudioMeterPanel from '../audio-meter-panel.svelte'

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
  items: [],
})

afterEach(() => {
  showSidechain(null)
  useItemsStore.getState().setTracks([])
  useTimelineCommandStore.getState().clearHistory()
})

it('selects multiple speakers without closing the menu and undoes one selection at a time', async () => {
  const tracks = [track('Host', 0), track('Guest', 1), track('Music', 2)]
  useItemsStore.getState().setTracks(tracks)
  const route = () => useItemsStore.getState().tracks.find((t) => t.id === 'Music')?.sidechain
  render(AudioMeterPanel)
  flushSync(() => showSidechain('Music'))
  const trigger = await screen.findByRole('button', { name: 'Duck when' })
  await fireEvent.keyDown(trigger, { key: 'Enter' })
  const host = await screen.findByRole('menuitemcheckbox', { name: 'Host' })
  const guest = screen.getByRole('menuitemcheckbox', { name: 'Guest' })
  expect(screen.queryByRole('menuitemcheckbox', { name: 'Music' })).toBeNull()
  await fireEvent.click(host)
  await fireEvent.click(guest)
  expect(route()?.sourceTrackIds).toEqual(['Host', 'Guest'])
  expect(guest).toHaveAttribute('aria-checked', 'true')
  expect(trigger).toHaveTextContent('Host, Guest')
  await fireEvent.click(host)
  expect(route()?.sourceTrackIds).toEqual(['Guest'])
  flushSync(() => useTimelineCommandStore.getState().undo())
  expect(route()?.sourceTrackIds).toEqual(['Host', 'Guest'])
  expect(host).toHaveAttribute('aria-checked', 'true')
  await fireEvent.click(guest)
  await fireEvent.click(host)
  expect(route()).toBeUndefined()
})

it('previews a drag without writing it to the project, then undoes it as a single track edit', async () => {
  const voice = track('Voice', 0)
  const music = track('Music', 1)
  music.sidechain = {
    enabled: true,
    sourceTrackIds: [voice.id],
    thresholdDb: -30,
    reductionDb: 12,
    attackSec: 0.08,
    releaseSec: 0.25,
  }
  useItemsStore.getState().setTracks([voice, music])
  const route = () => useItemsStore.getState().tracks.find((t) => t.id === music.id)?.sidechain
  render(AudioMeterPanel)
  flushSync(() => showSidechain(music.id))
  const amount = await screen.findByRole('slider', { name: 'Reduction' })
  await fireEvent.input(amount, { target: { value: '16' } })
  await fireEvent.input(amount, { target: { value: '20' } })
  expect(sidechainPanel.draft?.reductionDb).toBe(20)
  expect(route()?.reductionDb).toBe(12)
  await fireEvent.change(amount, { target: { value: '20' } })
  expect(sidechainPanel.draft).toBeUndefined()
  expect(structuredClone(route())).toEqual({ ...music.sidechain, reductionDb: 20 })
  flushSync(() => useTimelineCommandStore.getState().undo())
  expect(route()?.reductionDb).toBe(12)
  expect(amount).toHaveValue('12')
  await fireEvent.input(amount, { target: { value: '16' } })
  await fireEvent.input(amount, { target: { value: '12' } })
  flushSync(() => useTimelineCommandStore.getState().redo())
  expect(sidechainPanel.draft).toBeUndefined()
  expect(amount).toHaveValue('20')
})

it('preserves bypass and settings when one source is deleted and clears the last route', async () => {
  const voice = track('Voice', 0)
  const guest = track('Guest', 1)
  const music = track('Music', 2)
  music.sidechain = {
    enabled: true,
    sourceTrackIds: [voice.id, guest.id],
    thresholdDb: -35,
    reductionDb: 18,
    attackSec: 0.01,
    releaseSec: 0.2,
  }
  useItemsStore.getState().setTracks([voice, guest, music])
  const receiver = () => useItemsStore.getState().tracks.find((t) => t.id === music.id)!
  render(AudioMeterPanel)
  flushSync(() => showSidechain(music.id))
  await fireEvent.click(await screen.findByRole('switch', { name: 'Enable ducking' }))
  expect(receiver().sidechain).toEqual({ ...music.sidechain, enabled: false })
  flushSync(() => setTracks([guest, receiver()]))
  expect(receiver().sidechain).toEqual({
    ...music.sidechain,
    enabled: false,
    sourceTrackIds: [guest.id],
  })
  const trigger = screen.getByRole('button', { name: 'Duck when' })
  expect(trigger).toHaveTextContent('Guest')
  flushSync(() => setTracks([receiver()]))
  expect(receiver().sidechain).toBeUndefined()
  expect(trigger).toBeDisabled()
  flushSync(() => useTimelineCommandStore.getState().undo())
  expect(trigger).toHaveTextContent('Guest')
  flushSync(() => useTimelineCommandStore.getState().undo())
  expect(receiver().sidechain).toEqual({ ...music.sidechain, enabled: false })
  expect(trigger).toHaveTextContent('Voice, Guest')
})

it('lists and honours exactly the tracks the engine can key from', async () => {
  const voice = track('Voice', 0)
  const camera: TimelineTrack = { ...track('Camera', 1), kind: 'video' }
  const legacy: TimelineTrack = { ...track('Legacy', 2), kind: undefined }
  const music = track('Music', 3)
  const keyedFrom = (sourceTrackIds: string[]) => [
    voice,
    camera,
    legacy,
    {
      ...music,
      sidechain: {
        enabled: true,
        sourceTrackIds,
        thresholdDb: -30,
        reductionDb: 12,
        attackSec: 0.08,
        releaseSec: 0.25,
      },
    },
  ]
  useItemsStore.getState().setTracks(keyedFrom([camera.id]))
  render(AudioMeterPanel)
  flushSync(() => showSidechain(music.id))
  const toggle = await screen.findByRole('switch', { name: 'Enable ducking' })
  const trigger = screen.getByRole('button', { name: 'Duck when' })
  expect(toggle).not.toBeChecked()
  expect(trigger).not.toHaveTextContent('Camera')
  flushSync(() => useItemsStore.getState().setTracks(keyedFrom([camera.id, voice.id])))
  expect(toggle).toBeChecked()
  expect(trigger).toHaveTextContent(/^Voice$/)
  await fireEvent.keyDown(trigger, { key: 'Enter' })
  const options = await screen.findAllByRole('menuitemcheckbox')
  expect(options.map((option) => option.textContent?.trim())).toEqual(['Voice', 'Legacy'])
})

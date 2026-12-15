// SPDX-License-Identifier: MIT

import { getContext, setContext } from 'svelte'
import { select } from '$lib/store.svelte'
import { useClock, useClockFrameSelector } from '@/runtime/composition-runtime/deps/player'
import { useCompositionsStore, usePlaybackStore } from '@/runtime/composition-runtime/deps/stores'
import { getSharedPreviewAudioContext } from '@/runtime/composition-runtime/utils/preview-audio-graph'
import { PreviewSidechains } from '@/runtime/composition-runtime/utils/preview-sidechains'
import { activeSidechains } from '@/shared/utils/track-sidechain'
import { useLiveMasterBusDb } from '@/shared/state/mixer-live-gain'
import { sidechainPanel, sidechainReduction } from '@/shared/state/sidechain.svelte'
import {
  buildDuckingSources,
  duckingGainAtFrame,
  ducksTarget,
  type DuckingSource,
} from '@/runtime/composition-runtime/utils/audio-ducking'
import type { TimelineTrack } from '@/types/timeline'

const DUCKING = Symbol('audio-ducking')
const ROOT_TRACK = Symbol('audio-ducking-root-track')

interface DuckingContext {
  readonly frame: number
  outputFor(itemId: string, rootTrackId?: string): GainNode | undefined
  sourcesFor(itemId: string, rootTrackId?: string): DuckingSource[]
}

export function provideAudioDucking(tracks: () => TimelineTrack[], fps: () => number) {
  const compositions = select(useCompositionsStore, (state) => state.compositionById)
  const sources = $derived(buildDuckingSources(tracks(), fps(), (id) => compositions.current[id]))
  const trackIds = $derived.by(() => {
    const ids = new Map<string, string>()
    for (const track of tracks()) {
      for (const item of track.items) ids.set(item.id, track.id)
    }
    return ids
  })
  const clock = useClock()
  const frame = useClockFrameSelector((frame) => frame)
  const routes = $derived.by(() => {
    const { trackId, draft } = sidechainPanel
    const current = tracks()
    return activeSidechains(
      draft
        ? current.map((track) => (track.id === trackId ? { ...track, sidechain: draft } : track))
        : current,
    )
  })
  const enabled = $derived(routes.size > 0)
  const monitor = select(usePlaybackStore, (s) => (s.muted ? 0 : s.volume))
  const masterBusDb = select(usePlaybackStore, (s) => s.masterBusDb)
  const liveMasterBusDb = useLiveMasterBusDb()
  const master = $derived(
    monitor.current * 10 ** ((liveMasterBusDb.current ?? masterBusDb.current) / 20),
  )
  let inputs = $state.raw<Map<string, GainNode>>()
  $effect(() => {
    if (!enabled) return
    const context = getSharedPreviewAudioContext()
    if (!context) return
    const mixer = new PreviewSidechains(context, (id, db) => sidechainReduction.set(id, db))
    $effect(() => mixer.setMaster(master))
    $effect(() => {
      inputs = mixer.update(routes)
    })
    const reset = () => mixer.reset()
    clock.addEventListener('seek', reset)
    clock.addEventListener('pause', reset)
    return () => {
      clock.removeEventListener('pause', reset)
      clock.removeEventListener('seek', reset)
      mixer.dispose()
      inputs = undefined
      sidechainReduction.clear()
    }
  })
  setContext<DuckingContext>(DUCKING, {
    get frame() {
      return frame.current
    },
    outputFor(itemId, rootTrackId) {
      if (!inputs) return undefined
      const trackId = rootTrackId ?? trackIds.get(itemId)
      return trackId ? inputs.get(trackId) : undefined
    },
    sourcesFor(itemId, rootTrackId) {
      if (!sources.length) return sources
      const trackId = rootTrackId ?? trackIds.get(itemId)
      return trackId ? sources.filter((source) => ducksTarget(source, itemId, trackId)) : []
    },
  })
}

// Export mixes all descendants onto the outermost wrapper's track.
export function inheritDuckingTrack(trackId: () => string) {
  if (!getContext(ROOT_TRACK)) setContext(ROOT_TRACK, trackId)
}

export function useDuckingGain(itemId: () => string) {
  const context = getContext<DuckingContext | undefined>(DUCKING)
  const rootTrack = getContext<(() => string) | undefined>(ROOT_TRACK)
  const output = $derived(context?.outputFor(itemId(), rootTrack?.()))
  const sources = $derived(context?.sourcesFor(itemId(), rootTrack?.()))
  const gain = $derived(context && sources?.length ? duckingGainAtFrame(sources, context.frame) : 1)
  return {
    get output() {
      return output
    },
    get current() {
      return gain
    },
  }
}

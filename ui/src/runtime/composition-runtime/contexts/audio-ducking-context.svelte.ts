// SPDX-License-Identifier: MIT

import { getContext, setContext } from 'svelte'
import { select } from '$lib/store.svelte'
import { useClockFrameSelector } from '@/runtime/composition-runtime/deps/player'
import { useCompositionsStore } from '@/runtime/composition-runtime/deps/stores'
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
  const frame = useClockFrameSelector((frame) => frame)
  setContext<DuckingContext>(DUCKING, {
    get frame() {
      return frame.current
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
  const sources = $derived(context?.sourcesFor(itemId(), rootTrack?.()))
  const gain = $derived(context && sources?.length ? duckingGainAtFrame(sources, context.frame) : 1)
  return {
    get current() {
      return gain
    },
  }
}

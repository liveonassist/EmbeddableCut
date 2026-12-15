/**
 * Track Actions - Operations on timeline tracks.
 */

import { remapSidechainSources } from '@/shared/utils/track-sidechain'
import type { TimelineTrack } from '@/types/timeline'
import { useItemsStore } from '../items-store'
import { useTimelineSettingsStore } from '../timeline-settings-store'
import { execute } from './shared'

export function setTracks(tracks: TimelineTrack[]): void {
  execute(
    'SET_TRACKS',
    () => {
      const ids = new Set(tracks.map((track) => track.id))
      useItemsStore.getState().setTracks(
        tracks.map((track) => {
          if (!track.sidechain) return track
          const sidechain = remapSidechainSources(track.sidechain, track.id, (id) =>
            ids.has(id) ? [id] : [],
          )
          return sidechain === track.sidechain ? track : { ...track, sidechain }
        }),
      )
      useTimelineSettingsStore.getState().markDirty()
    },
    { count: tracks.length },
  )
}

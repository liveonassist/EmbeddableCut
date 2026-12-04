// SPDX-License-Identifier: MIT

/**
 * EmbeddableCut: where addText puts its item. A title is meant to sit over
 * whatever plays at its frame, so, like the editor's "add text", it keeps the
 * frame asked for and takes a layer of its own above the footage. The shared
 * addItem would instead slide it along its track to the next gap, after the
 * footage it was meant to cover.
 */
import type { TextItem, TimelineTrack } from '@/types/timeline'

import { useItemsStore } from '@/features/timeline/stores/items-store'
import { addItem, addItemOnNewTrack } from '@/features/timeline/stores/timeline-actions'
import { createOverlayLayerTrack } from '@/features/timeline/utils/new-track-zone-media'
import { requireTrack, tracks } from './edit-op-support'

function isFree(trackId: string, from: number, end: number): boolean {
  return !useItemsStore
    .getState()
    .items.some(
      (item) =>
        item.trackId === trackId && item.from < end && item.from + item.durationInFrames > from,
    )
}

function topVideoTrack(): TimelineTrack | undefined {
  return tracks()
    .filter((track) => !track.isGroup && (track.kind ?? 'video') === 'video')
    .sort((a, b) => a.order - b.order)[0]
}

/**
 * Adds `item` at exactly its `from`. A requested track must be a video track
 * with room there: a caller that names one and gets the text somewhere else has
 * a bug it can't see. Otherwise the text goes on the top video track when
 * that's free for its span, so captions in a row share one, and on a new track
 * above it when not.
 *
 * @returns the track the item went on.
 */
export function placeText(item: Omit<TextItem, 'trackId'>, requestedTrackId?: string): string {
  const end = item.from + item.durationInFrames
  if (requestedTrackId) {
    const track = requireTrack(requestedTrackId)
    if ((track.kind ?? 'video') !== 'video')
      throw new Error(`trackId: track "${requestedTrackId}" is not video`)
    if (!isFree(track.id, item.from, end)) {
      throw new Error(
        `trackId: track "${track.id}" already has an item between frames ${item.from} and ${end}`,
      )
    }
    addItem({ ...item, trackId: track.id })
    return track.id
  }

  const top = topVideoTrack()
  if (top && !top.locked && top.visible !== false && isFree(top.id, item.from, end)) {
    addItem({ ...item, trackId: top.id })
    return top.id
  }
  const layer = createOverlayLayerTrack({ tracks: tracks(), activeTrackId: top?.id ?? null })
  if (!layer) throw new Error('addText: no track to put the text on')
  addItemOnNewTrack({ ...item, trackId: layer.trackId }, layer.tracks)
  return layer.trackId
}

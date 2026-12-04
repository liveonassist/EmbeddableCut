// SPDX-License-Identifier: MIT

/**
 * What the native timeline asks of the engine beyond the mirror and its
 * actions. On the web these steps live in UI code: the track header's
 * toggles and the track list's edits (`use-timeline-tracks.svelte.ts`,
 * `timeline.svelte`, over `setTracks`, which the action allowlist leaves out
 * as it replaces the whole list), track content moves and heights
 * (`use-track-drag`, `use-track-height-resize`), media drops
 * (`timeline-track.svelte`'s `handleDrop`) and the clipboard
 * (`use-clipboard-shortcuts`, over a store the allowlist doesn't carry).
 * Here they're the same steps, by name.
 */

import { EditorError } from '@embeddablecut/sdk'
import {
  addItem,
  addItems,
  moveItems,
  moveItemsWithTrackChanges,
  removeItems,
  setTracks,
  updateTransition,
} from '@/features/timeline/stores/timeline-actions'
import {
  applyTrackSizePreset,
  commitTrackHeights,
  resetTrackHeights,
} from '@/features/timeline/stores/actions/track-height-actions'
import { flushTrackHeightOverrides } from '@/features/timeline/utils/track-heights'
import { resizeAllTracksInList, resizeTrackInList } from '@/features/timeline/utils/track-resize'
import {
  buildTrackContentCreateTrackMovePlan,
  buildTrackContentMoveUpdates,
  resolveTrackContentDragPlan,
} from '@/features/timeline/utils/track-content-drag'
import { planTrackMediaDropPlacements } from '@/features/timeline/utils/track-media-drop'
import {
  buildDroppedMediaTimelineItems,
  getDroppedMediaDurationInFrames,
} from '@/features/timeline/utils/dropped-media'
import {
  applyResolvedTimelineDrop,
  resolveDroppedMediaEntriesFromPayload,
  type DroppedMediaEntry,
} from '@/features/timeline/utils/drop-execution'
import { isDroppableMediaType } from '@/features/timeline/utils/drag-drop-preview'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { useTransitionsStore } from '@/features/timeline/stores/transitions-store'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { resolveMediaUrl } from '@/features/media-library/utils/media-resolver'
import { getMediaType } from '@/features/media-library/utils/validation'
import { useProjectStore } from '@/features/projects/stores/project-store'
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '@/shared/projects/defaults'
import { mapWithConcurrency } from '@/shared/utils/async-utils'
import { useClipboardStore } from '@/shared/state/clipboard'
import { usePlaybackStore } from '@/shared/state/playback'
import { i18n } from '@/i18n'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import {
  createClassicTrack,
  getAdjacentTrackOrder,
  getTrackKind,
} from '@/features/timeline/utils/classic-tracks'
import { getEmptyTrackIdsForRemoval } from '@/features/timeline/utils/track-removal'
import { isTrackSyncLockActive } from '@/features/timeline/utils/track-sync-lock'
import { useSelectionStore } from '@/shared/state/selection'
import type { TrackSizePreset } from '@/shared/state/editor'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import type { NativeMethods } from './context'

type TrackToggle = 'lock' | 'syncLock' | 'disabled' | 'solo'

/** One toggle's new fields, as `useTimelineTracks` computes them. */
function toggled(track: TimelineTrack, toggle: TrackToggle): Partial<TimelineTrack> {
  switch (toggle) {
    case 'lock':
      return { locked: !track.locked }
    case 'syncLock':
      return { syncLock: !isTrackSyncLockActive(track) }
    case 'solo':
      return { solo: !track.solo }
    case 'disabled': {
      // Video tracks hide, audio tracks mute, and a track of neither kind
      // does both, so the control stays deterministic.
      const kind = getTrackKind(track)
      if (kind === 'video') return { visible: track.visible === false }
      if (kind === 'audio') return { muted: !track.muted }
      const disabled = track.visible === false || track.muted
      return { visible: disabled, muted: !disabled }
    }
  }
}

function sortedTracks(): TimelineTrack[] {
  return [...useItemsStore.getState().tracks].sort((a, b) => a.order - b.order)
}

/** timeline.svelte's `syncTrackSelectionAfterRemoval`. */
function syncSelectionAfterRemoval(removed: string[], fallback: string | null): void {
  const removedIds = new Set(removed)
  const selection = useSelectionStore.getState()
  const remaining = selection.selectedTrackIds.filter((id) => !removedIds.has(id))
  if (remaining.length > 0) {
    selection.selectTracks(remaining)
    return
  }
  if (selection.activeTrackId && !removedIds.has(selection.activeTrackId)) return
  selection.setActiveTrack(fallback)
}

function removeTracks(trackIds: string[]): void {
  const tracks = useItemsStore.getState().tracks
  const ids = new Set(trackIds)
  if (ids.size === 0) return
  if (ids.size >= tracks.length) {
    throw new EditorError('OPERATION_FAILED', 'Cannot remove all tracks')
  }
  setTracks(tracks.filter((track) => !ids.has(track.id)))
  const fallback = sortedTracks().find((track) => !ids.has(track.id))?.id ?? null
  syncSelectionAfterRemoval(trackIds, fallback)
}

/** What the shell shows after a drop or a paste. */
interface Notice {
  type: 'success' | 'warning' | 'error'
  message: string
  description?: string
}

/** `MULTI_DROP_METADATA_CONCURRENCY` */
const DROP_CONCURRENCY = 3

/**
 * Media dropped on a track at a frame: `timeline-track.svelte`'s `handleDrop`
 * for a library drag (`media-items`), placing each where the web would.
 */
async function dropMedia(mediaIds: string[], trackId: string, frame: number): Promise<Notice[]> {
  const notices: Notice[] = []
  const mediaById = useMediaLibraryStore.getState().mediaById
  const payload = {
    type: 'media-items',
    items: mediaIds.flatMap((id) => {
      const media = mediaById[id]
      const mediaType = media ? getMediaType(media.mimeType) : 'unknown'
      if (!media || !isDroppableMediaType(mediaType)) return []
      return [{ mediaId: id, mediaType, fileName: media.fileName, duration: media.duration }]
    }),
  }
  const entries: DroppedMediaEntry[] = resolveDroppedMediaEntriesFromPayload(
    payload,
    useMediaLibraryStore.getState().mediaItems,
    console,
  )
  if (entries.length === 0) return notices

  const fps = useTimelineSettingsStore.getState().fps
  const { plannedItems, tracks } = planTrackMediaDropPlacements({
    entries: entries.map((entry) => ({
      payload: entry,
      label: entry.label,
      mediaType: entry.mediaType,
      durationInFrames: getDroppedMediaDurationInFrames(entry.media, entry.mediaType, fps),
      hasLinkedAudio: entry.mediaType === 'video' && !!entry.media.audioCodec,
    })),
    dropFrame: Math.max(0, frame),
    tracks: useItemsStore.getState().tracks,
    existingItems: useItemsStore.getState().items,
    dropTargetTrackId: trackId,
  })
  const project = useProjectStore.getState().currentProject
  const resolved = await mapWithConcurrency(plannedItems, DROP_CONCURRENCY, async (planned) => {
    const { entry, placements } = planned
    const blobUrl = await resolveMediaUrl(entry.payload.mediaId)
    if (!blobUrl) return null
    const primary = placements.find((p) => p.mediaType !== 'audio') ?? placements[0]!
    const linkedAudio = placements.find((p) => p.mediaType === 'audio')
    return buildDroppedMediaTimelineItems({
      media: entry.payload.media,
      mediaId: entry.payload.mediaId,
      mediaType: entry.mediaType,
      label: entry.label,
      timelineFps: fps,
      blobUrl,
      thumbnailUrl: null,
      canvasWidth: project?.metadata.width ?? DEFAULT_PROJECT_WIDTH,
      canvasHeight: project?.metadata.height ?? DEFAULT_PROJECT_HEIGHT,
      placement: {
        primary: {
          trackId: primary.trackId,
          from: primary.from,
          durationInFrames: primary.durationInFrames,
        },
        linkedAudio: linkedAudio
          ? {
              trackId: linkedAudio.trackId,
              from: linkedAudio.from,
              durationInFrames: linkedAudio.durationInFrames,
            }
          : undefined,
      },
      linkVideoAudio: planned.linkVideoAudio,
    })
  })
  const t = i18n.t.bind(i18n)
  applyResolvedTimelineDrop({
    addItem,
    addItems,
    currentTracks: useItemsStore.getState().tracks,
    dropResult: { items: resolved.flatMap((items) => items ?? []), tracks },
    emptyMessage: t('timeline.track.unableToAddDroppedMediaItems'),
    notify: {
      error: (message, options) =>
        notices.push({ type: 'error', message, description: options?.description }),
      warning: (message) => notices.push({ type: 'warning', message }),
    },
    partialFailureLabel: t('timeline.track.droppedMediaItems'),
    requestedCount: entries.length,
    setTracks,
  })
  return notices
}

/** use-clipboard-shortcuts' Copy and Cut: a transition's settings, or the clips. */
function copySelection(cut: boolean): Notice | null {
  const { selectedTransitionId, selectedItemIds, clearItemSelection } = useSelectionStore.getState()
  const clipboard = useClipboardStore.getState()
  if (!cut && selectedTransitionId) {
    const transition = useTransitionsStore
      .getState()
      .transitions.find((candidate) => candidate.id === selectedTransitionId)
    if (!transition) return null
    clipboard.copyTransition({
      presentation: transition.presentation,
      direction: transition.direction,
      timing: transition.timing,
      durationInFrames: transition.durationInFrames,
    })
    return { type: 'success', message: 'Copied transition settings' }
  }
  const items = useItemsStore.getState().items.filter((item) => selectedItemIds.includes(item.id))
  if (items.length === 0) return null
  clipboard.copyItems(items, usePlaybackStore.getState().currentFrame, cut ? 'cut' : 'copy')
  if (cut) {
    removeItems(selectedItemIds)
    clearItemSelection()
  }
  const verb = cut ? 'Cut' : 'Copied'
  return {
    type: 'success',
    message: items.length === 1 ? `${verb} 1 item` : `${verb} ${items.length} items`,
  }
}

/**
 * use-clipboard-shortcuts' Paste: transition settings onto the selected
 * transition, or the clips at the playhead on the active track (each on its
 * own when they came from several), in the next free space.
 */
function paste(): Notice | null {
  const { selectedTransitionId, activeTrackId, selectItems } = useSelectionStore.getState()
  const { transitionClipboard, itemsClipboard } = useClipboardStore.getState()
  if (selectedTransitionId && transitionClipboard) {
    updateTransition(selectedTransitionId, {
      presentation: transitionClipboard.presentation,
      direction: transitionClipboard.direction,
      timing: transitionClipboard.timing,
      durationInFrames: transitionClipboard.durationInFrames,
    })
    return { type: 'success', message: 'Pasted transition settings' }
  }
  if (!itemsClipboard || itemsClipboard.items.length === 0) return null
  const currentFrame = usePlaybackStore.getState().currentFrame
  const { items: storeItems, tracks } = useItemsStore.getState()
  const pasteItems = itemsClipboard.items
  const preserveSourceTracks = new Set(pasteItems.map((item) => item.trackId)).size > 1
  const overlaps = (trackId: string, from: number, duration: number) =>
    storeItems.some(
      (item) =>
        item.trackId === trackId &&
        from < item.from + item.durationInFrames &&
        from + duration > item.from,
    )
  const nextFree = (trackId: string, from: number, duration: number) => {
    let candidate = from
    const trackItems = storeItems
      .filter((item) => item.trackId === trackId)
      .sort((a, b) => a.from - b.from)
    for (const item of trackItems) {
      const end = item.from + item.durationInFrames
      if (candidate < end && candidate + duration > item.from) candidate = end
    }
    return candidate
  }
  const linkedGroups = new Map<string, string>()
  const newItems: TimelineItem[] = []
  const usedTrackIds = new Set<string>()
  for (const data of pasteItems) {
    const id = crypto.randomUUID()
    let trackId = preserveSourceTracks ? data.trackId : activeTrackId
    if (!trackId || !tracks.some((t) => t.id === trackId)) trackId = data.trackId
    if (!tracks.some((t) => t.id === trackId) && tracks.length > 0) trackId = tracks[0]!.id
    const duration = data.durationInFrames
    const from = overlaps(trackId, currentFrame, duration)
      ? nextFree(trackId, currentFrame, duration)
      : currentFrame
    let linkedGroupId: string | undefined
    if (data.linkedGroupId) {
      linkedGroupId = linkedGroups.get(data.linkedGroupId) ?? crypto.randomUUID()
      linkedGroups.set(data.linkedGroupId, linkedGroupId)
    }
    newItems.push({ ...data, id, from, trackId, originId: id, linkedGroupId } as TimelineItem)
    usedTrackIds.add(trackId)
  }
  addItems(newItems)
  selectItems(newItems.map((item) => item.id))
  if (itemsClipboard.copyType === 'cut') useClipboardStore.getState().clearItemsClipboard()
  const title = newItems.length === 1 ? 'Pasted 1 item' : `Pasted ${newItems.length} items`
  const activeTrack = activeTrackId ? tracks.find((t) => t.id === activeTrackId) : null
  const usedTracks = tracks.filter((track) => usedTrackIds.has(track.id))
  const named = activeTrack ?? (usedTracks.length === 1 ? usedTracks[0] : null)
  if (!named) return { type: 'success', message: title }
  const label = activeTrack ? 'Active Track' : 'Track'
  return {
    type: 'success',
    message: title,
    description: `${label}: ${named.name.replace(/^Track\s+/i, '')}`,
  }
}

export const timelineMethods: NativeMethods = () => ({
  /** Flips a track header's lock, sync lock, enable or solo. */
  'timeline.toggleTrack': (params) => {
    const { trackId, toggle } = params as { trackId: string; toggle: TrackToggle }
    const tracks = useItemsStore.getState().tracks
    const track = tracks.find((candidate) => candidate.id === trackId)
    if (!track) throw new EditorError('OPERATION_FAILED', `No track ${trackId}`)
    const updates = toggled(track, toggle)
    setTracks(
      tracks.map((candidate) =>
        candidate.id === trackId ? { ...candidate, ...updates } : candidate,
      ),
    )
    return null
  },

  /**
   * Adds a video track over the others or an audio track under the audio
   * section, as the header's Add track menu does, and makes it active.
   */
  'timeline.addTrack': (params) => {
    const { kind } = params as { kind: 'video' | 'audio' }
    const tracks = useItemsStore.getState().tracks
    let track: TimelineTrack
    if (kind === 'video') {
      track = createClassicTrack({ tracks, kind: 'video', order: 0 })
      const minOrder = tracks.length > 0 ? Math.min(...tracks.map((t) => t.order ?? 0)) : 0
      track = { ...track, order: minOrder - 1 }
      setTracks([track, ...tracks])
    } else {
      const sorted = sortedTracks()
      const anchor =
        sorted.findLast((t) => getTrackKind(t) === 'audio') ??
        sorted.findLast((t) => getTrackKind(t) === 'video') ??
        sorted.at(-1) ??
        null
      track = createClassicTrack({
        tracks,
        kind: 'audio',
        order: anchor ? getAdjacentTrackOrder(tracks, anchor, 'below') : 0,
      })
      setTracks([...tracks, track])
    }
    useSelectionStore.getState().setActiveTrack(track.id)
    return track.id
  },

  /** Removes tracks, never the last one, keeping a track active. */
  'timeline.removeTracks': (params) => {
    removeTracks((params as { trackIds: string[] }).trackIds)
    return null
  },

  /** A track menu's Delete Empty Tracks (keeps [contextTrackId] if all are empty). */
  'timeline.removeEmptyTracks': (params) => {
    const { contextTrackId } = params as { contextTrackId: string }
    const ids = getEmptyTrackIdsForRemoval(
      useItemsStore.getState().tracks,
      useItemsStore.getState().itemsByTrackId,
      contextTrackId,
    )
    if (ids.length > 0) removeTracks(ids)
    return null
  },

  /** The Track size menu: every track's height from the preset. */
  'timeline.applyTrackSizePreset': (params) => {
    applyTrackSizePreset((params as { preset: TrackSizePreset }).preset)
    return null
  },
  /** Library media dropped on a track at a frame, placed as the web places it. */
  'timeline.dropMedia': (params) => {
    const { mediaIds, trackId, frame } = params as {
      mediaIds: string[]
      trackId: string
      frame: number
    }
    return dropMedia(mediaIds, trackId, frame)
  },

  /**
   * A track header dragged to [insertIndex] among its section's lanes: the
   * lanes stay, their clips move (`use-track-drag`). [createNew] moves them
   * onto a new track past the section's end.
   */
  'timeline.moveTrackContents': (params) => {
    const { trackId, selectedTrackIds, insertIndex, createNew } = params as {
      trackId: string
      selectedTrackIds: string[]
      insertIndex: number
      createNew?: boolean
    }
    const { tracks, items } = useItemsStore.getState()
    const plan = resolveTrackContentDragPlan({ tracks, anchorTrackId: trackId, selectedTrackIds })
    if (!plan) return null
    if (createNew) {
      const created = buildTrackContentCreateTrackMovePlan({
        tracks,
        items,
        kind: plan.kind,
        draggedTrackIds: plan.draggedTrackIds,
      })
      if (created && created.updates.length > 0) {
        moveItemsWithTrackChanges(created.tracks, created.updates)
      }
      return null
    }
    const updates = buildTrackContentMoveUpdates({
      sectionTrackIds: plan.sectionTrackIds,
      draggedTrackIds: plan.draggedTrackIds,
      items,
      insertIndex,
    })
    if (updates.length > 0) moveItems(updates)
    return null
  },

  /**
   * A track's height (or every track's), as the row resize handle sets it: a
   * local view preference kept per project, with no undo step.
   */
  'timeline.setTrackHeight': (params) => {
    const { trackId, height, all } = params as { trackId: string; height: number; all?: boolean }
    const tracks = useItemsStore.getState().tracks
    const next = all
      ? resizeAllTracksInList(tracks, height)
      : resizeTrackInList(tracks, trackId, height)
    if (next !== tracks) commitTrackHeights(next)
    flushTrackHeightOverrides()
    return null
  },

  /** A double click on the resize handle: back to the Track size preset. */
  'timeline.resetTrackHeights': (params) => {
    const { trackId, all } = params as { trackId: string; all?: boolean }
    resetTrackHeights(trackId, all === true)
    flushTrackHeightOverrides()
    return null
  },

  'timeline.copy': () => copySelection(false),
  'timeline.cut': () => copySelection(true),
  'timeline.paste': () => paste(),
})

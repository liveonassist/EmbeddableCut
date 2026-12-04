// SPDX-License-Identifier: MIT

/**
 * The engine's state, mirrored to a native shell that draws its own UI. Each
 * slice is sent whole once, then only what changed: a keyed slice per id,
 * compared by identity (the stores replace what they change), and a plain
 * slice per field. Changes made together are sent together, once the writes
 * that caused them are done.
 */

import { useItemsStore } from '@/features/timeline/stores/items-store'
import { useTransitionsStore } from '@/features/timeline/stores/transitions-store'
import { useKeyframesStore } from '@/features/timeline/stores/keyframes-store'
import { useMarkersStore } from '@/features/timeline/stores/markers-store'
import { useCompositionsStore } from '@/features/timeline/stores/compositions-store'
import { useCompositionNavigationStore } from '@/features/timeline/stores/composition-navigation-store'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { useTimelineCommandStore } from '@/features/timeline/stores/timeline-command-store'
import { useSelectionStore } from '@/shared/state/selection'
import { usePlaybackStore } from '@/shared/state/playback'
import { useEditorStore } from '@/shared/state/editor'
import { useProjectStore } from '@/features/projects/stores/project-store'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { useSettingsStore } from '@/features/settings/stores/settings-store'

interface Subscribable<S> {
  getState(): S
  subscribe(listener: (state: S, previous: S) => void): () => void
}

/** Reads one slice: either fields compared one by one, or records compared per key. */
interface SliceSpec {
  stores: Array<Subscribable<unknown>>
  read: () => Record<string, unknown>
  keyed?: boolean
}

const fieldsOf =
  <S>(store: Subscribable<S>, pick: (state: S) => Record<string, unknown>) =>
  () =>
    pick(store.getState())

const SLICES = {
  /** Every timeline item of the timeline being edited, by id. */
  items: {
    stores: [useItemsStore],
    read: () => useItemsStore.getState().itemById,
    keyed: true,
  },
  /** Keyframes, by the id of the item they animate. */
  keyframes: {
    stores: [useKeyframesStore],
    read: () => useKeyframesStore.getState().keyframesByItemId,
    keyed: true,
  },
  /** Sub-compositions (pre-comps, compound clips, sequences), by id. */
  compositions: {
    stores: [useCompositionsStore],
    read: () => useCompositionsStore.getState().compositionById,
    keyed: true,
  },
  /** The project's media, by id. */
  media: {
    stores: [useMediaLibraryStore],
    read: () => useMediaLibraryStore.getState().mediaById,
    keyed: true,
  },
  timeline: {
    stores: [
      useItemsStore,
      useTransitionsStore,
      useMarkersStore,
      useTimelineSettingsStore,
      useTimelineCommandStore,
    ],
    read: () => {
      const items = useItemsStore.getState()
      const markers = useMarkersStore.getState()
      const settings = useTimelineSettingsStore.getState()
      const history = useTimelineCommandStore.getState()
      return {
        tracks: items.tracks,
        maxItemEndFrame: items.maxItemEndFrame,
        transitions: useTransitionsStore.getState().transitions,
        markers: markers.markers,
        inPoint: markers.inPoint,
        outPoint: markers.outPoint,
        fps: settings.fps,
        snapEnabled: settings.snapEnabled,
        audioSkimmingEnabled: settings.audioSkimmingEnabled,
        isDirty: settings.isDirty,
        isTimelineLoading: settings.isTimelineLoading,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
      }
    },
  },
  navigation: {
    stores: [useCompositionNavigationStore],
    read: fieldsOf(useCompositionNavigationStore, (s) => ({
      breadcrumbs: s.breadcrumbs,
      activeCompositionId: s.activeCompositionId,
    })),
  },
  selection: {
    stores: [useSelectionStore],
    read: fieldsOf(useSelectionStore, (s) => ({
      selectedItemIds: s.selectedItemIds,
      selectedMarkerId: s.selectedMarkerId,
      selectedTransitionId: s.selectedTransitionId,
      selectedTrackIds: s.selectedTrackIds,
      activeTrackId: s.activeTrackId,
      selectionType: s.selectionType,
      activeTool: s.activeTool,
      editKeyframePanelOpen: s.editKeyframePanelOpen,
      expandedKeyframeLanes: s.expandedKeyframeLanes,
    })),
  },
  playback: {
    stores: [usePlaybackStore],
    read: fieldsOf(usePlaybackStore, (s) => ({
      currentFrame: s.currentFrame,
      isPlaying: s.isPlaying,
      playbackRate: s.playbackRate,
      loop: s.loop,
      volume: s.volume,
      muted: s.muted,
      masterBusDb: s.masterBusDb,
      busAudioEq: s.busAudioEq ?? null,
      previewFrame: s.previewFrame,
      useProxy: s.useProxy,
      previewQuality: s.previewQuality,
    })),
  },
  editor: {
    stores: [useEditorStore],
    read: fieldsOf(useEditorStore, (s) => ({
      linkedSelectionEnabled: s.linkedSelectionEnabled,
      sourcePatchVideoEnabled: s.sourcePatchVideoEnabled,
      sourcePatchAudioEnabled: s.sourcePatchAudioEnabled,
      sourcePatchVideoTrackId: s.sourcePatchVideoTrackId,
      sourcePatchAudioTrackId: s.sourcePatchAudioTrackId,
      trackSizePreset: s.trackSizePreset,
      colorScopesOpen: s.colorScopesOpen,
    })),
  },
  project: {
    stores: [useProjectStore],
    read: fieldsOf(useProjectStore, (s) => ({ project: s.currentProject })),
  },
  mediaStatus: {
    stores: [useMediaLibraryStore],
    read: fieldsOf(useMediaLibraryStore, (s) => ({
      isLoading: s.isLoading,
      importingIds: s.importingIds,
      error: s.error,
      notification: s.notification,
      brokenMediaIds: s.brokenMediaIds,
      proxyStatus: s.proxyStatus,
      proxyProgress: s.proxyProgress,
      transcriptStatus: s.transcriptStatus,
      transcriptProgress: s.transcriptProgress,
    })),
  },
  settings: {
    stores: [useSettingsStore as unknown as Subscribable<unknown>],
    read: () => useSettingsStore.getState() as unknown as Record<string, unknown>,
  },
} satisfies Record<string, SliceSpec>

export type SliceName = keyof typeof SLICES

/** What changed in one slice: whole fields, or keyed records added, replaced and removed. */
export interface SlicePatch {
  set?: Record<string, unknown>
  upsert?: Record<string, unknown>
  remove?: string[]
}

export interface StatePatch {
  /** Counts patches, so a shell can tell it missed one and ask again. */
  rev: number
  slices: Partial<Record<SliceName, SlicePatch>>
}

/**
 * Mirrors `names` through `send`, starting with a patch that holds them whole.
 * Returns what stops it.
 */
export function watchState(
  names: readonly SliceName[],
  send: (patch: StatePatch) => void,
): () => void {
  const sent = new Map<SliceName, Record<string, unknown>>()
  const dirty = new Set<SliceName>()
  let rev = 0
  let queued = false

  const flush = () => {
    queued = false
    const slices: StatePatch['slices'] = {}
    for (const name of dirty) {
      const spec: SliceSpec = SLICES[name]
      const next = spec.read()
      const previous = sent.get(name)
      const patch = spec.keyed ? diffKeyed(previous, next) : diffFields(previous, next)
      sent.set(name, next)
      if (patch) slices[name] = patch
    }
    dirty.clear()
    if (Object.keys(slices).length > 0) send({ rev: ++rev, slices })
  }
  const mark = (name: SliceName) => {
    dirty.add(name)
    if (queued) return
    queued = true
    queueMicrotask(flush)
  }

  const stops: Array<() => void> = []
  for (const name of names) {
    const spec: SliceSpec = SLICES[name]
    for (const store of spec.stores) stops.push(store.subscribe(() => mark(name)))
    dirty.add(name)
  }
  flush()
  return () => {
    for (const stop of stops) stop()
    dirty.clear()
  }
}

function diffKeyed(
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): SlicePatch | null {
  if (previous === next) return null
  const upsert: Record<string, unknown> = {}
  const remove: string[] = []
  for (const [id, value] of Object.entries(next)) {
    if (previous?.[id] !== value) upsert[id] = plain(value)
  }
  if (previous) for (const id of Object.keys(previous)) if (!(id in next)) remove.push(id)
  if (Object.keys(upsert).length === 0 && remove.length === 0) return null
  return {
    ...(Object.keys(upsert).length > 0 ? { upsert } : {}),
    ...(remove.length > 0 ? { remove } : {}),
  }
}

function diffFields(
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): SlicePatch | null {
  const set: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(next)) {
    if (typeof value === 'function') continue
    if (previous && Object.is(previous[field], value)) continue
    set[field] = plain(value)
  }
  return Object.keys(set).length > 0 ? { set } : null
}

/**
 * What JSON can carry: Maps become objects, Sets arrays, and functions,
 * Blobs and elements are left out.
 */
export function plain(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? undefined : value
  }
  if (value instanceof Map) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of value) {
      const converted = plain(entry)
      if (converted !== undefined) out[String(key)] = converted
    }
    return out
  }
  if (value instanceof Set) return [...value].map(plain)
  if (Array.isArray(value)) return value.map((entry) => plain(entry) ?? null)
  if (typeof Blob !== 'undefined' && value instanceof Blob) return undefined
  if (typeof Node !== 'undefined' && value instanceof Node) return undefined
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    const converted = plain(entry)
    if (converted !== undefined) out[key] = converted
  }
  return out
}

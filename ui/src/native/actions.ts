// SPDX-License-Identifier: MIT

/**
 * The engine's actions, callable by name from a native shell that draws its
 * own UI (`actions.invoke`). They are the same functions the web editor's
 * components call, so an edit made natively ripples, links, snaps and undoes
 * exactly as one made on the web.
 *
 * Not a public contract: the page and the shell that loads it ship together.
 * Hosts edit through `timeline.apply` and its schema'd operations.
 */

import * as timelineActions from '@/features/timeline/stores/timeline-actions'
import { useSelectionStore } from '@/shared/state/selection'
import { usePlaybackStore } from '@/shared/state/playback'
import { useEditorStore } from '@/shared/state/editor'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { useTimelineCommandStore } from '@/features/timeline/stores/timeline-command-store'
import { useCompositionNavigationStore } from '@/features/timeline/stores/composition-navigation-store'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { useSettingsStore } from '@/features/settings/stores/settings-store'
import { EditorError } from '@embeddablecut/sdk'
import { plain } from './mirror'

type Action = (...args: never[]) => unknown

/** A store whose state holds its actions, as the engine's zustand stores do. */
interface ActionStore {
  getState(): object
}

const stores: Record<string, ActionStore> = {
  selection: useSelectionStore,
  playback: usePlaybackStore,
  editor: useEditorStore,
  timelineSettings: useTimelineSettingsStore,
  history: useTimelineCommandStore,
  navigation: useCompositionNavigationStore,
  media: useMediaLibraryStore,
  settings: useSettingsStore,
}

/**
 * Timeline exports that aren't edits: internals of the command system, and
 * readers whose results don't cross a bridge (the mirror carries state).
 */
const NOT_TIMELINE_ACTIONS = new Set(['execute', 'getLogger', 'setTracks', 'asOneUndoStep'])

/** `<namespace>.<name>`: `timeline.splitItem`, `selection.selectItems`, `playback.seek`… */
function resolveAction(name: string): Action | null {
  const dot = name.indexOf('.')
  if (dot <= 0) return null
  const namespace = name.slice(0, dot)
  const member = name.slice(dot + 1)
  if (namespace === 'timeline') {
    if (NOT_TIMELINE_ACTIONS.has(member) || !Object.hasOwn(timelineActions, member)) return null
    const action = (timelineActions as Record<string, unknown>)[member]
    return typeof action === 'function' ? (action as Action) : null
  }
  const store = Object.hasOwn(stores, namespace) ? stores[namespace] : undefined
  if (!store) return null
  const state = store.getState() as Record<string, unknown>
  const action = Object.hasOwn(state, member) ? state[member] : undefined
  return typeof action === 'function' ? (action as Action) : null
}

/** Runs one action and returns what it gave back, made fit for JSON. */
export async function invokeAction(name: string, args: unknown[] = []): Promise<unknown> {
  const action = resolveAction(name)
  if (!action) throw new EditorError('OPERATION_FAILED', `No action ${name}`)
  const result = await (action as (...args: unknown[]) => unknown)(...args)
  return plain(result) ?? null
}

/** Every action name a shell can call, for `editor.describe`-style discovery and tests. */
export function actionNames(): string[] {
  const names = Object.entries(timelineActions)
    .filter(([member, value]) => typeof value === 'function' && !NOT_TIMELINE_ACTIONS.has(member))
    .map(([member]) => `timeline.${member}`)
  for (const [namespace, store] of Object.entries(stores)) {
    for (const [member, value] of Object.entries(store.getState())) {
      if (typeof value === 'function') names.push(`${namespace}.${member}`)
    }
  }
  return names.sort()
}

// SPDX-License-Identifier: MIT

/**
 * The media sidebar's tabs: its built-in ones and the `media` panels hosts and
 * extensions contribute, in one order, and which of them is open. A built-in
 * tab open is the editor store's `activeTab` (persisted per workspace); a
 * contributed one is held here, so the host can open either before the
 * sidebar has rendered.
 */

import type { EditorSidebarTab } from '@/config/editor-workspaces'
import { useEditorStore } from '@/shared/state/editor'
import type { PanelContribution } from './contributions'
import type { FeatureGate } from './feature-gate.svelte'
import type { FeatureId, FeatureMode } from './features'
import { DEFAULT_ORDER, type ContributionRegistry } from './registry.svelte'

/**
 * The built-in tabs, top to bottom, with the `order` a contributed `media`
 * panel is placed against: below 100 puts it first, and on a tie the
 * built-in tab comes first.
 */
export const MEDIA_SIDEBAR_TABS: ReadonlyArray<{ id: EditorSidebarTab; order: number }> = [
  { id: 'media', order: 100 },
  { id: 'text', order: 200 },
  { id: 'shapes', order: 300 },
  { id: 'effects', order: 400 },
  { id: 'transitions', order: 500 },
  { id: 'lottie', order: 600 },
  { id: 'transcript', order: 700 },
  { id: 'ai', order: 800 },
]

const TAB_FEATURES: Record<EditorSidebarTab, FeatureId[]> = {
  media: ['sidebar.media'],
  text: ['sidebar.text'],
  shapes: ['sidebar.shapes'],
  effects: ['sidebar.effects'],
  transitions: ['sidebar.transitions'],
  lottie: ['sidebar.stickers'],
  transcript: ['sidebar.transcript', 'ai.transcript'],
  ai: ['sidebar.ai', 'ai.generate'],
}

export type MediaSidebarTab =
  | { kind: 'built-in'; id: EditorSidebarTab; order: number }
  | { kind: 'panel'; id: string; order: number; panel: PanelContribution }

const isBuiltIn = (id: string): id is EditorSidebarTab => Object.hasOwn(TAB_FEATURES, id)

/** The media sidebar's tabs and which is open, for the sidebar and the host's `openPanel`. */
export class MediaPanels {
  #panelId = $state<string | null>(null)
  #mounted = $state.raw<ReadonlySet<string>>(new Set())

  constructor(
    private readonly contributions: Pick<ContributionRegistry, 'panels'>,
    private readonly features?: Pick<FeatureGate, 'mode'>,
  ) {}

  /** The contributed `media` panels, in their order. */
  get panels(): PanelContribution[] {
    return this.contributions.panels('media')
  }

  /** Every tab in its place, hidden built-in ones included. */
  get tabs(): MediaSidebarTab[] {
    const tabs: MediaSidebarTab[] = [
      ...MEDIA_SIDEBAR_TABS.map(({ id, order }) => ({ kind: 'built-in' as const, id, order })),
      ...this.panels.map((panel) => ({
        kind: 'panel' as const,
        id: panel.id,
        order: panel.order ?? DEFAULT_ORDER,
        panel,
      })),
    ]
    // Stable: built-in tabs win ties, and panels keep the registry's order.
    return tabs.sort((a, b) => a.order - b.order)
  }

  /** The open contributed panel, or null while a built-in tab is. */
  get panel(): PanelContribution | null {
    const id = this.#panelId
    return id === null ? null : (this.panels.find((panel) => panel.id === id) ?? null)
  }

  /** Contributed panels opened so far: each mounts on first open, then stays. */
  get mounted(): ReadonlySet<string> {
    return this.#mounted
  }

  /** How the host's feature switches show a built-in tab. */
  mode(tab: EditorSidebarTab): FeatureMode {
    return this.features?.mode(TAB_FEATURES[tab]) ?? 'on'
  }

  /**
   * Opens the sidebar on the tab `id` names: a built-in tab's (which a
   * contributed panel's id can't shadow here) or a contributed `media`
   * panel's. False, and nothing changes, when no tab the user could open has
   * that id: unknown, or a built-in one the host hid or locked.
   */
  open(id: string): boolean {
    if (isBuiltIn(id)) {
      if (this.mode(id) !== 'on') return false
      this.select({ kind: 'built-in', id })
      return true
    }
    if (!this.panels.some((panel) => panel.id === id)) return false
    this.select({ kind: 'panel', id })
    return true
  }

  /** Shows `tab` and opens the sidebar, as a click on it does. */
  select(tab: { kind: 'built-in'; id: EditorSidebarTab } | { kind: 'panel'; id: string }): void {
    if (tab.kind === 'built-in') {
      this.#panelId = null
      useEditorStore.getState().setActiveTab(tab.id)
    } else {
      this.#panelId = tab.id
      if (!this.#mounted.has(tab.id)) this.#mounted = new Set([...this.#mounted, tab.id])
    }
    useEditorStore.getState().setLeftSidebarOpen(true)
  }
}

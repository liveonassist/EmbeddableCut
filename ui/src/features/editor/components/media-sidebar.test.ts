// SPDX-License-Identifier: MIT
// @vitest-environment jsdom

import { tick } from 'svelte'
import { fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { EditorUi } from '$lib/context'
import { i18n } from '$lib/i18n.svelte'
import type { PanelContribution } from '../../../extensions/contributions'
import { FeatureGate } from '../../../extensions/feature-gate.svelte'
import { MediaPanels } from '../../../extensions/media-panels.svelte'
import { useEditorStore } from '@/shared/state/editor'
import MediaSidebarHarness from './media-sidebar.harness.svelte'

function fakeUi(panels: PanelContribution[]): EditorUi {
  const editor = { id: 'fake-editor', mediaSources: { url: true, local: true } }
  return {
    editor,
    contributions: {
      panels: (region: PanelContribution['region']) => panels.filter((p) => p.region === region),
    },
    theme: {},
    portalTarget: document.body,
  } as unknown as EditorUi
}

describe('MediaSidebar contributed panels', () => {
  beforeEach(() => {
    useEditorStore.setState({ activeTab: 'text', leftSidebarOpen: true })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('adds a contributed media panel as a tab and renders it when selected', async () => {
    const renderPanel = vi.fn((container: HTMLElement, context: { editor: unknown }) => {
      container.textContent = `Notes for ${(context.editor as { id: string }).id}`
    })
    render(MediaSidebarHarness, {
      props: {
        ui: fakeUi([
          { id: 'notes', title: 'Notes', region: 'media', content: { render: renderPanel } },
          {
            id: 'side',
            title: 'Inspector only',
            region: 'inspector',
            content: { render: vi.fn() },
          },
        ]),
      },
    })

    const tab = screen.getByRole('button', { name: 'Notes' })
    expect(screen.queryByRole('button', { name: 'Inspector only' })).toBeNull()
    // Mounted on first open, like the Lottie tab.
    expect(renderPanel).not.toHaveBeenCalled()

    await fireEvent.click(tab)

    expect(renderPanel).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Notes for fake-editor')).toBeVisible()
    expect(tab.className).toContain('bg-primary')
    // The header names the contributed panel, and the built-in tab is hidden.
    expect(screen.getAllByText('Notes').length).toBeGreaterThan(0)
    expect(useEditorStore.getState().activeTab).toBe('text')

    // Selecting a built-in tab again hides the panel but keeps it mounted.
    const shapesTab = document.querySelector<HTMLElement>(
      `[data-tooltip="${i18n.t('editor.mediaSidebar.shapes')}"]`,
    )!
    await fireEvent.click(shapesTab)
    expect(screen.getByText('Notes for fake-editor').closest('[data-panel-id]')).toHaveClass(
      'hidden',
    )
    expect(useEditorStore.getState().activeTab).toBe('shapes')
    expect(renderPanel).toHaveBeenCalledTimes(1)
  })
})

describe('MediaSidebar tab order', () => {
  beforeEach(() => {
    useEditorStore.setState({ activeTab: 'media', leftSidebarOpen: true })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  const panel = (id: string, order?: number): PanelContribution => ({
    id,
    title: id,
    region: 'media',
    order,
    content: { render: (container) => void (container.textContent = `${id} content`) },
  })

  /** The rail's tabs top to bottom: built-in ones by label, contributed ones by title. */
  const rail = () =>
    [...screen.getByRole('button', { name: 'first' }).parentElement!.children].map(
      (button) => (button as HTMLElement).dataset.tooltip,
    )

  it('places contributed panels among the built-in tabs by order, after them by default', () => {
    render(MediaSidebarHarness, {
      props: {
        ui: fakeUi([panel('last'), panel('between', 250), panel('first', 0), panel('tie', 100)]),
      },
    })

    const label = (key: string) => i18n.t(key)
    expect(rail()).toEqual([
      'first',
      label('editor.mediaSidebar.media'),
      // A tie goes to the built-in tab.
      'tie',
      label('editor.mediaSidebar.text'),
      'between',
      label('editor.mediaSidebar.shapes'),
      label('editor.mediaSidebar.effects'),
      label('editor.mediaSidebar.transitions'),
      label('lottieBrowser.tabLabel'),
      label('transcript.tabLabel'),
      label('editor.mediaSidebar.ai'),
      'last',
    ])
  })

  it('opens the tab the host asks for, from the first render', async () => {
    useEditorStore.setState({ leftSidebarOpen: false })
    const ui = fakeUi([panel('first', 0)])
    ui.features = new FeatureGate(ui.editor, { 'sidebar.ai': false })
    ui.mediaPanels = new MediaPanels(ui.contributions, ui.features)
    expect(ui.mediaPanels.open('first')).toBe(true)
    render(MediaSidebarHarness, { props: { ui } })

    expect(useEditorStore.getState().leftSidebarOpen).toBe(true)
    expect(screen.getByText('first content')).toBeVisible()
    expect(screen.getByRole('button', { name: 'first' }).className).toContain('bg-primary')

    expect(ui.mediaPanels.open('text')).toBe(true)
    await tick()
    expect(useEditorStore.getState().activeTab).toBe('text')
    expect(screen.getByText('first content').closest('[data-panel-id]')).toHaveClass('hidden')

    // Neither a tab the host hid nor one that doesn't exist opens.
    expect(ui.mediaPanels.open('ai')).toBe(false)
    expect(ui.mediaPanels.open('missing')).toBe(false)
    expect(useEditorStore.getState().activeTab).toBe('text')
    ui.features.dispose()
  })
})

describe('MediaSidebar feature switches', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('leaves out hidden tabs, disables locked ones, and never shows either as active', () => {
    // The persisted tab is one the host hides.
    useEditorStore.setState({ activeTab: 'ai', leftSidebarOpen: true })
    const ui = fakeUi([])
    ui.features = new FeatureGate(ui.editor, { ai: false, 'sidebar.media': 'locked' })
    render(MediaSidebarHarness, { props: { ui } })

    const tab = (key: string) =>
      document.querySelector<HTMLButtonElement>(`[data-tooltip="${i18n.t(key)}"]`)
    expect(tab('editor.mediaSidebar.ai')).toBeNull()
    expect(tab('transcript.tabLabel')).toBeNull()
    expect(tab('editor.mediaSidebar.media')).toBeDisabled()
    // The first tab left on stands in for the hidden one.
    expect(tab('editor.mediaSidebar.text')!.className).toContain('bg-primary')
    ui.features.dispose()
  })
})

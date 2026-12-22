<!-- SPDX-License-Identifier: MIT -->
<script lang="ts" module>
  import type { EditorWorkspaceId } from '@/config/editor-workspaces'
  import { importExportDialog } from '@/features/editor/deps/export-contract'
  import {
    importBundleExportDialog,
    importBundleExportService,
  } from '@/features/editor/deps/project-bundle'

  function workspaceTimelineSizeStorageKey(workspace: EditorWorkspaceId): string {
    return `editor:workspaceTimelineSize:${workspace}`
  }

  function loadWorkspaceTimelineSize(workspace: EditorWorkspaceId): number | null {
    try {
      const raw = localStorage.getItem(workspaceTimelineSizeStorageKey(workspace))
      if (raw === null) return null
      const parsed = Number(raw)
      return Number.isFinite(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  function saveWorkspaceTimelineSize(workspace: EditorWorkspaceId, size: number): void {
    try {
      localStorage.setItem(workspaceTimelineSizeStorageKey(workspace), String(size))
    } catch {
      /* noop */
    }
  }

  function preloadExportDialog() {
    return importExportDialog()
  }

  function preloadBundleExportDialog() {
    return importBundleExportDialog()
  }

  // Host inspector panels are `w-72`.
  const INSPECTOR_PANEL_WIDTH = 288
</script>

<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { Pane } from 'paneforge'
  import { toast } from 'svelte-sonner'
  import { EditorError } from '@embeddablecut/sdk'
  import { select } from '$lib/store.svelte'
  import { t } from '$lib/i18n.svelte'
  import { createLogger } from '@/shared/logging/logger'
  import { i18n } from '@/i18n'
  import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable'
  import { cn } from '$lib/cn'
  import ErrorBoundary from '@/components/error-boundary.svelte'
  import Contribution from '@/components/contribution.svelte'
  import type { PanelContribution, ReplaceableSlot } from '../../../../extensions/contributions'
  import {
    actionHandler,
    runAction,
    type ActionContext,
    type SaveTrigger,
  } from '../../../../extensions/actions.svelte'
  import ContributionIcon from '@/components/contribution-icon.svelte'
  import Toolbar from '../toolbar.svelte'
  import MediaSidebar from '../media-sidebar.svelte'
  import PropertiesSidebar from '../properties-sidebar/index.svelte'
  import Feature from '@/components/feature.svelte'
  import PreviewArea from '../preview-area.svelte'
  import { MotionPreviewArea, MotionTimelineDock } from '../compose-workspace/compose-layout'
  import InteractionLockRegion from '../interaction-lock-region.svelte'
  import AudioMeterPanel from '../audio-meter-panel.svelte'
  import EditorDialogHost from './editor-dialog-host.svelte'
  import TimelineDialogHost from './timeline-dialog-host.svelte'
  import { importTimeline } from '@/features/editor/deps/timeline-ui'
  import { useEditorHotkeys } from '@/features/editor/hooks/use-editor-hotkeys.svelte'
  import { useAutoSave } from '../../hooks/use-auto-save.svelte'
  import {
    useTimelineShortcuts,
    useTransitionBreakageNotifications,
  } from '@/features/editor/deps/timeline-hooks'
  import { toggleSnap, useTimelineSettingsStore } from '@/features/editor/deps/timeline-store'
  import { useSettingsStore } from '@/features/editor/deps/settings'
  import { useMaskEditorStore } from '@/features/editor/deps/preview'
  import { usePlaybackStore } from '@/shared/state/playback'
  import { useEditorStore } from '@/shared/state/editor'
  import { clearPreviewAudioCache } from '@/features/editor/deps/composition-runtime'
  import {
    importExportsDialog,
    RenderQueuePersistence,
    RenderQueueRunner,
    useRenderQueueStore,
  } from '@/features/editor/deps/export-contract'
  import {
    fitEditorSidebarWidths,
    getEditorLayout,
    getEditorLayoutCssVars,
  } from '@/config/editor-layout'
  import { EDITOR_WORKSPACE_TIMELINE_SIZE } from '@/config/editor-workspaces'
  import { IoDragReadout } from '@/shared/timeline/io-range'
  import { maybeEditorUi } from '../../editor-ui'
  import { useFeatures } from '../../../../extensions/feature-gate.svelte'
  import type { EditorProject } from './types'

  const logger = createLogger('Editor')

  /** Project metadata of the open project; its timeline is already in the stores. */
  interface LoadedEditorProps {
    projectId: string
    project: EditorProject
  }

  let { projectId, project }: LoadedEditorProps = $props()

  const editorUi = maybeEditorUi()
  const contributions = editorUi?.contributions ?? null
  const hostActions = editorUi?.actions

  let exportDialogOpen = $state(false)
  let bundleExportDialogOpen = $state(false)
  let renderQueueOpen = $state(false)
  const renderQueueActiveCount = select(
    useRenderQueueStore,
    (s) => s.jobs.filter((j) => j.status === 'queued' || j.status === 'rendering').length,
  )
  let bundleFileHandle = $state.raw<FileSystemFileHandle | undefined>()
  const editorDensity = select(useSettingsStore, (s) => s.editorDensity)
  const snapEnabledPreference = select(useSettingsStore, (s) => s.snapEnabled)
  const editorLayout = $derived(getEditorLayout(editorDensity.current))
  const editorLayoutCssVars = $derived(
    Object.entries(getEditorLayoutCssVars(editorLayout))
      .map(([name, value]) => `${name}: ${value}`)
      .join('; '),
  )
  const propertiesFullColumn = select(useEditorStore, (s) => s.propertiesFullColumn)
  const mediaFullColumn = select(useEditorStore, (s) => s.mediaFullColumn)
  const workspace = select(useEditorStore, (s) => s.workspace)
  const isMaskEditingActive = select(useMaskEditorStore, (s) => s.isEditing)
  const isDirty = select(useTimelineSettingsStore, (s) => s.isDirty)
  let timelinePanel: Pane | undefined = $state()
  let previousWorkspace = useEditorStore.getState().workspace

  // Guard against concurrent saves (e.g., spamming Ctrl+S)
  let isSaving = false

  const replacement = (slot: ReplaceableSlot) => contributions?.replacement(slot) ?? null
  const bottomPanels = $derived(contributions?.panels('bottom') ?? [])
  const inspectorPanels = $derived(contributions?.panels('inspector') ?? [])
  const features = useFeatures()

  // Preload export dialogs during idle time so they open instantly.
  $effect(() => {
    const id = requestIdleCallback(() => {
      // Best-effort idle preloads: swallow rejections (offline chunk load, or
      // the dynamic import racing test-environment teardown).
      void preloadExportDialog().catch(() => {})
      void preloadBundleExportDialog().catch(() => {})
    })
    return () => cancelIdleCallback(id)
  })

  // Prewarm effect preview thumbnails during idle time without making the
  // effects feature part of the initial editor chunk.
  $effect(() => {
    const id = requestIdleCallback(() => {
      void import('@/features/editor/deps/effects-contract')
        .then((module) => module.prewarmEffectPreviews())
        .catch(() => {})
    })
    return () => cancelIdleCallback(id)
  })

  // Clear stale scrub preview from previous editor sessions, and stop
  // playback when leaving the editor. A non-null previewFrame puts preview
  // into "scrubbing" mode, which can defer media URL resolution during
  // project open. The project itself stays open: the SDK owns it.
  $effect(() => {
    void projectId
    usePlaybackStore.getState().setPreviewFrame(null)
    return () => {
      const playbackStore = usePlaybackStore.getState()
      playbackStore.setPreviewFrame(null)
      playbackStore.pause()
      clearPreviewAudioCache()
    }
  })

  $effect(() => {
    useEditorStore.getState().syncSidebarLayout(editorLayout)
  })

  // Apply the per-workspace timeline split when switching workspaces:
  // snapshot the outgoing workspace's split, then restore the incoming
  // workspace's saved split (or its preset default on first visit).
  $effect(() => {
    const nextWorkspace = workspace.current
    const layout = editorLayout
    if (previousWorkspace === nextWorkspace) return
    const outgoing = previousWorkspace
    previousWorkspace = nextWorkspace

    // Workspace switches should not carry transient scrub/hover preview
    // frames across surfaces. Color scopes intentionally skip previewFrame
    // samples, so a stale Edit preview frame can make them appear frozen.
    usePlaybackStore.getState().setPreviewFrame(null)

    // The timeline pane is unmounted in Color; it remounts on the next tick.
    const pane = timelinePanel
    if (!pane) return

    saveWorkspaceTimelineSize(outgoing, pane.getSize())

    const targetSize =
      loadWorkspaceTimelineSize(nextWorkspace) ??
      EDITOR_WORKSPACE_TIMELINE_SIZE[nextWorkspace] ??
      layout.timelineDefaultSize
    pane.resize(Math.min(layout.timelineMaxSize, Math.max(layout.timelineMinSize, targetSize)))
  })

  $effect(() => {
    const preference = snapEnabledPreference.current
    const { snapEnabled } = useTimelineSettingsStore.getState()
    if (snapEnabled !== preference) {
      toggleSnap()
    }
  })

  $effect(() => {
    if (!isMaskEditingActive.current) return
    const activeElement = document.activeElement
    if (activeElement instanceof HTMLElement) {
      activeElement.blur()
    }
  })

  // The editor's own save. A project loaded from a document has no workspace
  // to save to: the host keeps it, through `toDocument()` or a save handler.
  async function saveToWorkspace(): Promise<boolean> {
    try {
      await editorUi?.editor.save()
      return true
    } catch (error) {
      if (error instanceof EditorError && error.code === 'NO_PROJECT') return false
      throw error
    }
  }

  // The host saves instead. The project is clean afterwards only if nothing
  // changed while the host's save was in flight.
  async function saveThroughHost(
    save: (runDefault: ActionContext['runDefault']) => void | Promise<void>,
  ) {
    let changed = false
    const stopListening = editorUi!.editor.on('change', () => {
      changed = true
    })
    try {
      await save(async () => {
        await saveToWorkspace()
      })
    } finally {
      stopListening()
    }
    if (!changed) useTimelineSettingsStore.getState().markClean()
  }

  // Save the project (with guard against concurrent saves). The editor
  // announces only its own saves: a host's handler knows where it saved, and
  // says so itself.
  async function handleSave(trigger: SaveTrigger = 'user'): Promise<void> {
    const action = hostActions?.current.save
    await guardedSave(async () => {
      if (!action || !editorUi) return saveToWorkspace()
      const editor = editorUi.editor
      await saveThroughHost((runDefault) => actionHandler(action)({ editor, trigger, runDefault }))
      return false
    })
  }

  async function handleSaveAs(): Promise<void> {
    const action = hostActions?.current.saveAs
    if (!action || !editorUi) return
    const editor = editorUi.editor
    await guardedSave(async () => {
      await saveThroughHost((runDefault) => action.run({ editor, runDefault }))
      return false
    })
  }

  /** Runs a save unless one is running; `save` resolves whether to announce it. */
  async function guardedSave(save: () => Promise<boolean>): Promise<void> {
    if (isSaving) {
      return
    }

    isSaving = true

    try {
      if (!(await save())) return
      logger.debug('Project saved successfully')
      toast.success(i18n.t('editor.editor.projectSaved'))
    } catch (error) {
      logger.error('Failed to save project:', error)
      toast.error(i18n.t('editor.editor.projectSaveFailed'))
      throw error // Re-throw so callers know save failed
    } finally {
      isSaving = false
    }
  }

  function openExportDialog() {
    void preloadExportDialog()
    exportDialogOpen = true
  }

  function handleExport() {
    // Pause playback when opening export dialog
    usePlaybackStore.getState().pause()
    const action = hostActions?.current.exportVideo
    if (action && editorUi) {
      void runAction(actionHandler(action), {
        editor: editorUi.editor,
        runDefault: async () => openExportDialog(),
      })
      return
    }
    openExportDialog()
  }

  function handleOpenRenderQueue() {
    void importExportsDialog()
    renderQueueOpen = true
  }

  async function handleExportBundle() {
    const action = hostActions?.current.exportBundle
    if (action && editorUi) {
      await runAction(actionHandler(action), { editor: editorUi.editor, runDefault: exportBundle })
      return
    }
    await exportBundle()
  }

  async function exportBundle() {
    void preloadBundleExportDialog()

    // Show native save picker BEFORE opening the modal dialog to avoid
    // focus-loss conflicts between the native picker and the dialog.
    if (typeof window.showSaveFilePicker === 'function') {
      const safeName = project.name
        .replace(/[<>:"/\\|?*]/g, '_')
        .replace(/\s+/g, '_')
        .substring(0, 100)
      try {
        bundleFileHandle = await window.showSaveFilePicker({
          suggestedName: `${safeName}.embeddablecut.zip`,
          types: [
            {
              description: i18n.t('editor.editor.projectBundle'),
              // Chrome refuses an extension over 16 characters, as the whole one is.
              accept: { 'application/zip': ['.zip'] },
            },
          ],
        })
      } catch (error) {
        // User cancelled the picker - don't open the dialog
        if (error instanceof DOMException && error.name === 'AbortError') return
        // It can't open here, as in a cross-origin iframe: download the bundle instead.
        logger.warn('Save picker unavailable:', error)
        bundleFileHandle = undefined
      }
      // The browser lets the page ask only right after the pick.
      const { requestMediaAccess } = await importBundleExportService()
      await requestMediaAccess(projectId)
    } else {
      bundleFileHandle = undefined
    }

    bundleExportDialogOpen = true
  }

  // Enable keyboard shortcuts
  useEditorHotkeys(() => ({
    onSave: () => void handleSave().catch(() => {}),
    onExport: handleExport,
  }))
  useTimelineShortcuts()
  useAutoSave(() => ({ isDirty: isDirty.current, onSave: () => handleSave('auto') }))

  // Enable transition breakage notifications
  useTransitionBreakageNotifications()

  const timelineDuration = 30
  const isColorWorkspace = $derived(workspace.current === 'color')
  const isMotionWorkspace = $derived(workspace.current === 'motion')
  // Color replaces the default editor shell. Motion deliberately keeps it and
  // swaps the preview/timeline surfaces while retaining the shared sidebars.
  const hidesDefaultSidebars = $derived(isColorWorkspace)

  let editorWidth = $state(0)
  let editorHeight = $state(0)
  // Allow for the fixed toolbar, tabs, ruler and navigator before the A/V
  // split. Paneforge keys saved splits by constraints, so use a few sizes
  // rather than a new split for every pixel of editor height.
  const timelineDefaultSize = $derived.by(() => {
    if (!editorHeight || isMotionWorkspace || replacement('timeline')) {
      return editorLayout.timelineDefaultSize
    }
    if (editorHeight < 850) return 46
    if (editorHeight < 1000) return 40
    if (editorHeight < 1200) return 34
    return editorLayout.timelineDefaultSize
  })
  const leftSidebarOpen = select(useEditorStore, (s) => s.leftSidebarOpen)
  const rightSidebarOpen = select(useEditorStore, (s) => s.rightSidebarOpen)
  const leftSidebarWidth = select(useEditorStore, (s) => s.sidebarWidth)
  const rightSidebarWidth = select(useEditorStore, (s) => s.rightSidebarWidth)
  const showsMediaSidebar = $derived(
    !hidesDefaultSidebars && !replacement('media-sidebar') && features.mode('sidebar') !== 'hidden',
  )
  const showsPropertiesSidebar = $derived(
    !hidesDefaultSidebars &&
      !replacement('properties-sidebar') &&
      features.mode('inspector') !== 'hidden',
  )
  // On a narrow editor the sidebars shrink toward their minimums before the
  // preview does; a wide one leaves them as the user sized them. A closed
  // sidebar keeps its width uncapped, so its content slides out whole.
  const sidebarMaxWidths = $derived.by(() => {
    if (editorWidth === 0) return { left: undefined, right: undefined }
    const leftOpen = showsMediaSidebar && leftSidebarOpen.current
    const rightOpen = showsPropertiesSidebar && rightSidebarOpen.current
    const fitted = fitEditorSidebarWidths(
      editorWidth,
      {
        left: leftOpen ? leftSidebarWidth.current : 0,
        right: rightOpen ? rightSidebarWidth.current : 0,
      },
      (showsMediaSidebar ? editorLayout.sidebarRailWidth : 0) +
        inspectorPanels.length * INSPECTOR_PANEL_WIDTH,
      editorLayout,
    )
    return {
      left: leftOpen ? fitted.left : undefined,
      right: rightOpen ? fitted.right : undefined,
    }
  })

  // Too narrow for the properties sidebar beside a usable preview: close it,
  // and open it again once there's room, unless the user opened it meanwhile.
  const isNarrowEditor = $derived(
    editorWidth > 0 && editorWidth < editorLayout.propertiesAutoCollapseWidth,
  )
  let propertiesAutoCollapsed = false
  $effect(() => {
    const narrow = isNarrowEditor
    const store = useEditorStore.getState()
    if (narrow && store.rightSidebarOpen) {
      store.setRightSidebarOpen(false)
      propertiesAutoCollapsed = true
    } else if (!narrow && propertiesAutoCollapsed) {
      propertiesAutoCollapsed = false
      store.setRightSidebarOpen(true)
    }
  })
  $effect(() => {
    if (rightSidebarOpen.current) propertiesAutoCollapsed = false
  })

  // Loaded on first use; a loader in the script lets static analysis see the import.
  const loadColorTimelineNavigator = () => import('../color-timeline-navigator.svelte')
  const loadColorGradingDock = () => import('../color-grading-dock.svelte')
</script>

{#snippet slot(name: ReplaceableSlot, fallback: Snippet)}
  {@const piece = replacement(name)}
  {#if piece && editorUi}
    <Contribution
      content={piece}
      context={{ editor: editorUi.editor }}
      class="flex min-h-0 min-w-0"
    />
  {:else}
    {@render fallback()}
  {/if}
{/snippet}

{#snippet mediaSidebar()}
  <InteractionLockRegion locked={isMaskEditingActive.current}>
    <ErrorBoundary level="feature">
      {@render slot('media-sidebar', mediaSidebarDefault)}
    </ErrorBoundary>
  </InteractionLockRegion>
{/snippet}

{#snippet mediaSidebarDefault()}
  <Feature id="sidebar"><MediaSidebar maxWidth={sidebarMaxWidths.left} /></Feature>
{/snippet}

{#snippet propertiesSidebar()}
  <InteractionLockRegion locked={isMaskEditingActive.current}>
    <ErrorBoundary level="feature">
      {@render slot('properties-sidebar', propertiesSidebarDefault)}
    </ErrorBoundary>
  </InteractionLockRegion>
  <!-- Host inspector panels stack in a column beside the properties sidebar. -->
  {#if inspectorPanels.length > 0}
    <InteractionLockRegion locked={isMaskEditingActive.current}>
      <aside class="flex h-full w-72 shrink-0 flex-col overflow-hidden border-l border-border bg-background">
        {#each inspectorPanels as panel (panel.id)}
          <section
            class="flex min-h-0 flex-1 flex-col border-b border-border last:border-b-0"
            aria-label={panel.title}
            data-panel-id={panel.id}
          >
            {@render contributedPanel(panel)}
          </section>
        {/each}
      </aside>
    </InteractionLockRegion>
  {/if}
{/snippet}

{#snippet contributedPanel(panel: PanelContribution)}
  {#if editorUi}
    <div class="panel-header flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-xs font-medium">
      {#if panel.icon}<ContributionIcon icon={panel.icon} class="h-3.5 w-3.5 text-muted-foreground" />{/if}
      <span class="truncate">{panel.title}</span>
    </div>
    <ErrorBoundary level="component">
      <Contribution
        content={panel.content}
        context={{ editor: editorUi.editor }}
        class="min-h-0 flex-1 overflow-auto"
      />
    </ErrorBoundary>
  {/if}
{/snippet}

{#snippet propertiesSidebarDefault()}
  <Feature id="inspector"><PropertiesSidebar maxWidth={sidebarMaxWidths.right} /></Feature>
{/snippet}

{#snippet toolbarDefault()}
  <Toolbar
    {projectId}
    {project}
    onSave={handleSave}
    onSaveAs={hostActions?.current.saveAs ? handleSaveAs : undefined}
    onExport={handleExport}
    onExportBundle={handleExportBundle}
    onOpenRenderQueue={handleOpenRenderQueue}
    renderQueueCount={renderQueueActiveCount.current}
  />
{/snippet}

{#snippet previewDefault()}
  <PreviewArea {project} />
{/snippet}

{#snippet timelineDefault()}
  {#await importTimeline() then { default: Timeline }}
    <Timeline duration={timelineDuration} />
  {/await}
{/snippet}

<div
  class="h-full bg-background flex flex-col overflow-hidden"
  style={editorLayoutCssVars}
  role="application"
  aria-label={t('editor.editor.appLabel')}
>
  <!-- Top Toolbar -->
  <InteractionLockRegion locked={isMaskEditingActive.current}>
    {@render slot('toolbar', toolbarDefault)}
  </InteractionLockRegion>

  <!-- Main Layout: Full-height sidebar + vertical split -->
  <div class="flex-1 flex overflow-hidden" bind:clientWidth={editorWidth} bind:clientHeight={editorHeight}>
    <!-- Left Sidebar - Media Library (full column mode) -->
    {#if mediaFullColumn.current && !hidesDefaultSidebars}
      {@render mediaSidebar()}
    {/if}


    <!-- Right side: Preview/Properties + Timeline -->
    {#if isColorWorkspace}
      <div class="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ErrorBoundary level="feature">
            {@render slot('preview', previewDefault)}
          </ErrorBoundary>
        </div>
        {#await loadColorTimelineNavigator() then { default: ColorTimelineNavigator }}
          <ColorTimelineNavigator />
        {/await}
        <InteractionLockRegion
          locked={isMaskEditingActive.current}
          class="h-[37%] min-h-[288px] max-h-[39vh] shrink-0"
        >
          <ErrorBoundary level="feature">
            {#await loadColorGradingDock() then { default: ColorGradingDock }}
              <ColorGradingDock />
            {/await}
          </ErrorBoundary>
        </InteractionLockRegion>
      </div>
    {:else}
      <ResizablePanelGroup direction="vertical" class="flex-1 min-w-0" autoSaveId="editor:timeline-layout">
        <!-- Top - Preview + Properties (inline mode) -->
        <ResizablePanel
          defaultSize={100 - timelineDefaultSize}
          minSize={100 - editorLayout.timelineMaxSize}
          maxSize={100 - editorLayout.timelineMinSize}
        >
          <div class="h-full flex overflow-hidden relative">
            <!-- Left Sidebar - Media Library (inline with preview) -->
            {#if !mediaFullColumn.current}
              {@render mediaSidebar()}
            {/if}

            <!-- Center - Preview -->
            <ErrorBoundary level="feature">
              {#if isMotionWorkspace}
                <MotionPreviewArea {project} />
              {:else}
                {@render slot('preview', previewDefault)}
              {/if}
            </ErrorBoundary>

            <!-- Right Sidebar - Properties (inline with preview) -->
            {#if !propertiesFullColumn.current}
              {@render propertiesSidebar()}
            {/if}
          </div>
        </ResizablePanel>

        <!-- The kit's 4px grab zone sits under both panels; lift it above them and widen it. -->
        <ResizableHandle
          withHandle
          class={cn(
            'z-10 data-[direction=vertical]:after:h-3',
            isMaskEditingActive.current && 'pointer-events-none opacity-60',
          )}
        />

        <!-- Bottom - Timeline -->
        <ResizablePanel
          bind:this={timelinePanel}
          defaultSize={timelineDefaultSize}
          minSize={editorLayout.timelineMinSize}
          maxSize={editorLayout.timelineMaxSize}
        >
          <InteractionLockRegion locked={isMaskEditingActive.current} class="h-full">
            <ErrorBoundary level="feature">
              <div class="h-full flex overflow-hidden">
                <div class="min-w-0 flex-1">
                  {#if isMotionWorkspace}
                    <MotionTimelineDock {project} />
                  {:else}
                    {@render slot('timeline', timelineDefault)}
                  {/if}
                </div>
                {#each bottomPanels as panel (panel.id)}
                  <section
                    class="flex h-full w-72 shrink-0 flex-col overflow-hidden border-l border-border"
                    aria-label={panel.title}
                    data-panel-id={panel.id}
                  >
                    {@render contributedPanel(panel)}
                  </section>
                {/each}
                <AudioMeterPanel />
              </div>
            </ErrorBoundary>
          </InteractionLockRegion>
        </ResizablePanel>
      </ResizablePanelGroup>
    {/if}

    <!-- Right Sidebar - Properties (full column mode) -->
    {#if propertiesFullColumn.current && !hidesDefaultSidebars}
      {@render propertiesSidebar()}
    {/if}
  </div>

  <!-- Export Dialog -->
  {#if exportDialogOpen}
    {#await importExportDialog() then { default: ExportDialog }}
      <ExportDialog
        open={exportDialogOpen}
        onClose={() => (exportDialogOpen = false)}
        onOpenRenderQueue={handleOpenRenderQueue}
      />
    {/await}
  {/if}

  <!-- Exports + render queue dialog -->
  {#if renderQueueOpen}
    {#await importExportsDialog() then { ExportsDialog }}
      <ExportsDialog open={renderQueueOpen} onClose={() => (renderQueueOpen = false)} {projectId} />
    {/await}
  {/if}

  <!-- Bundle Export Dialog -->
  {#if bundleExportDialogOpen}
    {#await importBundleExportDialog() then { default: BundleExportDialog }}
      <BundleExportDialog
        open={bundleExportDialogOpen}
        onClose={() => {
          bundleExportDialogOpen = false
          bundleFileHandle = undefined
        }}
        {projectId}
        onBeforeExport={() => handleSave('export')}
        fileHandle={bundleFileHandle}
      />
    {/await}
  {/if}

  <!-- Restores/persists the per-project queue, and drains it serially. -->
  <RenderQueuePersistence {projectId} />
  <RenderQueueRunner />

  <EditorDialogHost {projectId} />
  <TimelineDialogHost />

  <!-- Single global cursor-readout for IO (in/out) drags across all surfaces. -->
  <IoDragReadout />
</div>

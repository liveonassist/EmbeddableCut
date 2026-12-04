<!-- SPDX-License-Identifier: MIT -->
<!--
  The program preview a native shell shows: the web editor's own, gizmos and
  all, so moving, scaling, rotating and editing on the canvas behave as they
  do on the web. Everything around it is the shell's. Notices go to the
  shell as `notification` events rather than a toaster in here.
-->
<script lang="ts">
  import type { Editor } from '@embeddablecut/sdk'
  import { setEditorUi } from '$lib/context'
  import { select, shallow } from '$lib/store.svelte'
  import { TooltipProvider } from '@/components/ui/tooltip'
  import { GlobalTooltip } from '@/components/ui/global-tooltip'
  import { VideoPreview } from '@/features/preview/components/video-preview'
  import { useProjectStore } from '@/features/projects/stores/project-store'
  import { ContributionRegistry } from '../extensions/registry.svelte'
  import type { ThemeController } from '../theme/theme'

  let {
    editor,
    theme,
    portalTarget,
  }: { editor: Editor; theme: ThemeController; portalTarget: HTMLElement } = $props()

  // svelte-ignore state_referenced_locally
  setEditorUi({ editor, theme, portalTarget, contributions: new ContributionRegistry(editor) })

  const project = select(
    useProjectStore,
    (s) => ({
      width: s.currentProject?.metadata.width ?? 1920,
      height: s.currentProject?.metadata.height ?? 1080,
      backgroundColor: s.currentProject?.metadata.backgroundColor,
    }),
    shallow,
  )

  let width = $state(0)
  let height = $state(0)
</script>

<svelte:head>
  <style>
    /* Fingers: the gizmo draws its handles at the web's size and takes them
       across 44px, so a handle is as easy to catch as any native control. */
    #preview * {
      touch-action: none;
    }
    @media (pointer: coarse) {
      [data-gizmo^='scale-'],
      [data-gizmo^='crop-']:not([data-gizmo='crop-outline']),
      [data-gizmo='rotate'] {
        overflow: visible;
      }
      [data-gizmo^='scale-']::before,
      [data-gizmo^='crop-']:not([data-gizmo='crop-outline'])::before,
      [data-gizmo='rotate']::before {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        width: 44px;
        height: 44px;
        transform: translate(-50%, -50%);
      }
    }
  </style>
</svelte:head>

<TooltipProvider delayDuration={300}>
  <div
    class="relative h-full w-full overflow-hidden bg-preview-surround"
    bind:clientWidth={width}
    bind:clientHeight={height}
  >
    {#if width > 0 && height > 0}
      <VideoPreview project={project.current} containerSize={{ width, height }} chrome="edit" />
    {/if}
  </div>
  <GlobalTooltip />
</TooltipProvider>

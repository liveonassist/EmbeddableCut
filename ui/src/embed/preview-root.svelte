<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { select, shallow } from '$lib/store.svelte'
  import { useProjectStore } from '@/features/projects/stores/project-store'
  import { VideoPreview } from '@/features/preview/components/video-preview'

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

<div
  class="relative h-full w-full overflow-hidden bg-preview-letterbox"
  data-embedded-preview
  bind:clientWidth={width}
  bind:clientHeight={height}
>
  <VideoPreview project={project.current} containerSize={{ width, height }} chrome="none" />
</div>

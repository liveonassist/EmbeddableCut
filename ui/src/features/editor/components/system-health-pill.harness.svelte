<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import type { Editor } from '@embeddablecut/sdk'
  import { setEditorUi, type EditorUi } from '$lib/context'
  import Feature from '@/components/feature.svelte'
  import { FeatureGate } from '../../../extensions/feature-gate.svelte'
  import type { EditorFeatures } from '../../../extensions/features'
  import SystemHealthPill from './system-health-pill.svelte'

  let { features }: { features?: EditorFeatures } = $props()

  // svelte-ignore state_referenced_locally
  if (features) {
    const gate = new FeatureGate({} as Editor, features)
    setEditorUi({
      editor: {} as Editor,
      contributions: {} as EditorUi['contributions'],
      features: gate,
      theme: { mode: 'dark' } as EditorUi['theme'],
      portalTarget: document.body,
    })
  }
</script>

<Feature id="toolbar.health">
  <SystemHealthPill />
</Feature>

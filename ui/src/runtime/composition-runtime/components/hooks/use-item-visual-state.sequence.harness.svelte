<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import type { Snippet } from 'svelte'
  import { setSequenceContext } from '@/runtime/composition-runtime/deps/player'

  // Test harness: a sequence context at `frame` (0 unless given).
  let { frame = 0, children }: { frame?: number; children: Snippet } = $props()

  setSequenceContext({
    from: 0,
    parentFrom: 0,
    get localFrame() {
      return frame
    },
    durationInFrames: 120,
  })
</script>

{@render children()}

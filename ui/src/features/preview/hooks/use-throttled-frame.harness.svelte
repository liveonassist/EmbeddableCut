<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { useThrottledFrame } from './use-throttled-frame.svelte'

  // Test harness: one throttled-frame reader, rendering its frame and
  // reporting each time a reader of it re-runs.
  let { id, onRead }: { id: string; onRead?: (frame: number) => void } = $props()

  const frame = useThrottledFrame()
  $effect.pre(() => {
    const current = frame.current
    untrack(() => onRead?.(current))
  })
</script>

<output data-testid={id}>{frame.current}</output>

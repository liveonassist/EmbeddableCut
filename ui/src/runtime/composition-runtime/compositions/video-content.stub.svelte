<!-- SPDX-License-Identifier: MIT -->
<!--
  Stands in for a clip's picture: these tests look at whether it shows and which
  pooled element it asks for, not what it draws.
-->
<script lang="ts">
  let { item }: { item: { id: string; _poolClipId?: string } } = $props()
</script>

<div data-testid="picture-{item.id}" data-pool-clip-id={item._poolClipId}></div>

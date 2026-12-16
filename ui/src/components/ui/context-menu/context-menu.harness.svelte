<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuTrigger,
  } from '.'

  let { onSelect, onDelete }: { onSelect?: () => void; onDelete?: () => void } = $props()
</script>

<ContextMenu>
  <ContextMenuTrigger>Clip</ContextMenuTrigger>
  <ContextMenuContent>
    <ContextMenuLabel>Clip</ContextMenuLabel>
    <ContextMenuItem {onSelect}>Split</ContextMenuItem>
    <ContextMenuItem disabled onclick={onDelete}>Delete</ContextMenuItem>
  </ContextMenuContent>
</ContextMenu>

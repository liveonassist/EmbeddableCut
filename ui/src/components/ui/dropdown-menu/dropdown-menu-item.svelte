<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui'
  import { cn } from '$lib/cn'

  type Props = DropdownMenuPrimitive.ItemProps & { inset?: boolean }

  let { ref = $bindable(null), class: className, inset, disabled, onclick, ...rest }: Props = $props()
</script>

<DropdownMenuPrimitive.Item
  bind:ref
  {disabled}
  onclick={disabled ? undefined : onclick}
  class={cn(
    'relative flex select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none transition-colors focus:bg-accent focus:text-accent-foreground data-[disabled]:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0',
    inset && 'pl-8',
    className,
  )}
  {...rest}
/>

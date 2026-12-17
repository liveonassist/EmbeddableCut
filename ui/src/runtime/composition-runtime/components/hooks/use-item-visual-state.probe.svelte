<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  import { untrack } from 'svelte'
  import type { ItemKeyframes } from '@/types/keyframe'
  import type { TimelineItem } from '@/types/timeline'
  import { buildItemTransformDependencyPlan } from '../../contexts/live-item-transform-context.svelte'
  import type { CSSProperties } from '../../../style-object'
  import { useItemVisualState } from './use-item-visual-state.svelte'

  // Test probe: renders the resolved transform x, optionally with a dependency
  // plan, and reports each transform style its readers re-run for.
  let {
    item,
    items,
    keyframes,
    plan,
    onStyle,
  }: {
    item: TimelineItem
    items: TimelineItem[]
    keyframes: ItemKeyframes[]
    plan: 'none' | 'imperative-parent' | 'planned'
    onStyle?: (style: CSSProperties) => void
  } = $props()

  const transformDependencyPlan = $derived(
    plan === 'none'
      ? undefined
      : plan === 'imperative-parent'
        ? buildItemTransformDependencyPlan(
            item,
            (itemId) => (itemId === item.transformParent?.parentItemId ? items.find((i) => i.id === itemId) : undefined),
            () => undefined,
          )
        : buildItemTransformDependencyPlan(
            item,
            (itemId) => items.find((candidate) => candidate.id === itemId),
            (itemId) => keyframes.find((candidate) => candidate.itemId === itemId),
          ),
  )
  const visual = useItemVisualState(
    () => item,
    () => [],
    () => ({ transformDependencyPlan }),
  )

  $effect.pre(() => {
    const style = visual.transformStyle
    untrack(() => onStyle?.(style))
  })
</script>

<output data-testid="transform-x">{visual.transform.x}</output>

// SPDX-License-Identifier: MIT

import type { ItemKeyframes } from '@/types/keyframe'
import type { TimelineItem } from '@/types/timeline'
import { hasKeyframeAnimation } from '../deps/keyframes'

/**
 * Whether an item's own transform, crop, text or shape properties can differ
 * between two frames: keyframes (with property links and expressions), named
 * motion layers and procedural modifiers. With none of them the item resolves
 * the same at every frame, so a reader may evaluate it at any fixed frame.
 * Fades and transform ancestors are for the caller to add.
 */
export function hasFrameDependentProperties(
  item: TimelineItem,
  keyframes: ItemKeyframes | undefined,
): boolean {
  return (
    hasKeyframeAnimation(keyframes) ||
    !!item.motionLayers?.some((layer) => layer.enabled) ||
    !!item.motionModifiers?.some((modifier) => modifier.enabled)
  )
}

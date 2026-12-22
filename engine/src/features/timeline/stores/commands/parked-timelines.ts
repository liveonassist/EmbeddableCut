// SPDX-License-Identifier: MIT

/**
 * The timelines parked while another is open: Main behind a compound clip or a
 * sequence tab, and any compound clip between them.
 */

import { useCompositionNavigationStore } from '../composition-navigation-store'
import type { ParkedTimeline } from './types'

export function captureParkedTimelines(): readonly ParkedTimeline[] {
  const { mainHolder, stashStack } = useCompositionNavigationStore.getState()
  return mainHolder ? [mainHolder, ...stashStack] : stashStack
}

export function parkedTimelinesEqual(
  a: readonly ParkedTimeline[],
  b: readonly ParkedTimeline[],
): boolean {
  return a === b || (a.length === b.length && a.every((timeline, index) => timeline === b[index]))
}

/** Puts back what {@link captureParkedTimelines} gave, with new content. */
export function restoreParkedTimelines(content: readonly Partial<ParkedTimeline>[]): void {
  const { mainHolder, stashStack } = useCompositionNavigationStore.getState()
  const stashed = mainHolder ? content.slice(1) : content
  useCompositionNavigationStore.setState({
    mainHolder: mainHolder && { ...mainHolder, ...content[0] },
    stashStack: stashStack.map((stash, index) => ({ ...stash, ...stashed[index] })),
  })
}

// SPDX-License-Identifier: MIT

import { useGizmoStore } from '@/features/editor/deps/preview'

/**
 * Drops the items' live previews once a commit to them has reached playback.
 * Playback reads previews from the store as they change but takes the timeline
 * a frame late (`useRafDeferredValue`), so a preview cleared any sooner leaves
 * a playing clip on its old value for that frame: at a gain commit, an audible
 * jump. Two frames, since the first runs this callback before the one the
 * preview requests after the commit.
 */
export function clearPreviewAfterCommit(itemIds: string[]): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => useGizmoStore.getState().clearPreviewForItems(itemIds)),
  )
}

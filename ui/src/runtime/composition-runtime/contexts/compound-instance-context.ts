// SPDX-License-Identifier: MIT

import { getContext, setContext } from 'svelte'

const COMPOUND_INSTANCE_KEY = Symbol('embeddablecut.compound-instance')
const ROOT = { current: '' }

/**
 * Provided by `CompositionContent`: which placement of each compound clip
 * around an item it renders in. Two placements of one compound render its
 * items with the same ids; the halves of a split placement share a path, as
 * they share an `originId`.
 */
export function setCompoundInstancePath(path: { readonly current: string }): void {
  setContext(COMPOUND_INSTANCE_KEY, path)
}

/** Reactive: read `.current`. Empty outside any compound clip. */
export function useCompoundInstancePath(): { readonly current: string } {
  return getContext<{ readonly current: string } | undefined>(COMPOUND_INSTANCE_KEY) ?? ROOT
}

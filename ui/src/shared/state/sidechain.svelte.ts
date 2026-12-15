// SPDX-License-Identifier: MIT

import { SvelteMap } from 'svelte/reactivity'

import type { TrackSidechain } from '@/types/timeline'

export const sidechainPanel = $state<{
  trackId: string | null
  draft?: TrackSidechain
}>({ trackId: null })

export function showSidechain(trackId: string | null) {
  sidechainPanel.draft = undefined
  sidechainPanel.trackId = trackId
}

// A null reading means the browser couldn't start the live detector.
export const sidechainReduction = new SvelteMap<string, number | null>()

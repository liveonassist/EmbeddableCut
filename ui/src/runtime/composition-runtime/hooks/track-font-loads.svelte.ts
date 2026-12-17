// SPDX-License-Identifier: MIT

import { createSubscriber } from 'svelte/reactivity'

const subscribe = createSubscriber((update) => {
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined
  if (!fonts?.addEventListener) return
  fonts.addEventListener('loadingdone', update)
  return () => fonts.removeEventListener('loadingdone', update)
})

/**
 * Re-runs the calling derived or effect when the page finishes loading web
 * fonts, for values measured with them: text measured before its font loaded
 * measured the fallback.
 */
export function trackFontLoads(): void {
  subscribe()
}

// SPDX-License-Identifier: MIT

/**
 * `requestIdleCallback` where the browser has none: WebKit (Safari, WKWebView,
 * WPE) never shipped it, and the editor's components call it unguarded, as
 * upstream's do. The fallback runs the callback on the next task, with a
 * deadline of the spec's longest idle period from when it starts.
 */

const IDLE_PERIOD_MS = 50

interface IdleCallbackGlobal {
  requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number
  cancelIdleCallback?: (handle: number) => void
}

/** Installs the fallback on `target` (the page's global) unless it has its own. */
export function installIdleCallbackFallback(target: IdleCallbackGlobal = globalThis): void {
  if (typeof target.requestIdleCallback === 'function') return
  target.requestIdleCallback = (callback) =>
    setTimeout(() => {
      const start = performance.now()
      callback({
        didTimeout: false,
        timeRemaining: () => Math.max(0, IDLE_PERIOD_MS - (performance.now() - start)),
      })
    }, 1) as unknown as number
  target.cancelIdleCallback = (handle) => clearTimeout(handle)
}

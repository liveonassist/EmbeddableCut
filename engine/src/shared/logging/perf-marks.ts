/**
 * Thin wrappers over the User Timing API (`performance.mark` / `performance.measure`).
 *
 * Entries land on the "Timings" / "User Timing" track in Chrome DevTools
 * Performance, so named timeline hotspots show up as labeled bars instead of
 * minified flame-chart frames. Safe in production — the underlying APIs are
 * noop-fast browser primitives.
 */

const HAS_PERF =
  typeof performance !== 'undefined' &&
  typeof performance.mark === 'function' &&
  typeof performance.measure === 'function'

/**
 * Measure the synchronous duration of `fn` under `name`. Shows up as a
 * single labeled entry on the User Timing track.
 *
 * Opt-in: records only when `window.__TL_PERF__` is truthy. Each call leaves a
 * `performance.measure` entry in the buffer (the marks are cleared, the measure
 * is not — that's what `__DEBUG__.perfSummary()` reads), so leaving it always-on
 * grows the User Timing buffer unbounded over a session. Gating it keeps
 * normal use zero-overhead; enable before profiling:
 * `window.__TL_PERF__ = true`.
 */
let perfMeasureCounter = 0

export function withPerfMeasure<T>(name: string, fn: () => T): T {
  if (!HAS_PERF || !(globalThis as { __TL_PERF__?: boolean }).__TL_PERF__) return fn()
  const unique = ++perfMeasureCounter
  const startMark = `${name}:s:${unique}`
  const endMark = `${name}:e:${unique}`
  try {
    performance.mark(startMark)
  } catch {
    return fn()
  }
  try {
    return fn()
  } finally {
    try {
      performance.mark(endMark)
      performance.measure(name, startMark, endMark)
      performance.clearMarks(startMark)
      performance.clearMarks(endMark)
    } catch {
      // ignore
    }
  }
}

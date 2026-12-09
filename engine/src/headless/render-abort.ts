// SPDX-License-Identifier: MIT

/**
 * How a render stops when its caller's `AbortSignal` aborts: with the same
 * `AbortError` the export engine throws from its frame loop, whichever step
 * it was in.
 */
function renderCancelled(): DOMException {
  return new DOMException('Render cancelled', 'AbortError')
}

export function throwIfRenderAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw renderCancelled()
}

/**
 * Runs a step that prepares a render and resolves with it, or rejects as soon
 * as `signal` aborts. An aborted signal doesn't start the step. A step already
 * running finishes on its own, unobserved: the steps this wraps (fonts
 * settling, codec and GPU probes, resolving media URLs) hold nothing a
 * cancelled render would have to release, and some take seconds.
 */
export async function abortableStep<T>(
  signal: AbortSignal | undefined,
  step: () => Promise<T>,
): Promise<T> {
  throwIfRenderAborted(signal)
  if (!signal) return step()
  let onAbort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(renderCancelled())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([step(), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

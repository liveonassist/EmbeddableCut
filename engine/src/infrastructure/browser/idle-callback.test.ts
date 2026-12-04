// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { installIdleCallbackFallback } from './idle-callback'

describe('installIdleCallbackFallback', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('keeps the browser’s own', () => {
    const own = vi.fn()
    const target = { requestIdleCallback: own }
    installIdleCallbackFallback(target)
    expect(target.requestIdleCallback).toBe(own)
  })

  it('runs callbacks on a later task with an idle deadline, and cancels them', () => {
    const target: Parameters<typeof installIdleCallbackFallback>[0] = {}
    installIdleCallbackFallback(target)
    const ran = vi.fn<(deadline: IdleDeadline) => void>()
    const cancelled = vi.fn()
    target.requestIdleCallback!(ran)
    target.cancelIdleCallback!(target.requestIdleCallback!(cancelled))
    expect(ran).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(ran).toHaveBeenCalledOnce()
    expect(cancelled).not.toHaveBeenCalled()
    const deadline = ran.mock.lastCall?.[0] as IdleDeadline
    expect(deadline.didTimeout).toBe(false)
    expect(deadline.timeRemaining()).toBeGreaterThan(0)
    expect(deadline.timeRemaining()).toBeLessThanOrEqual(50)
  })
})

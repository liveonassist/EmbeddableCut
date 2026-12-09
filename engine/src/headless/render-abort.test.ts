// SPDX-License-Identifier: MIT
// @vitest-environment node

import { describe, expect, it, vi } from 'vite-plus/test'
import { abortableStep } from './render-abort'

const nameOf = (error: unknown) => (error as { name?: string }).name

describe('abortableStep', () => {
  it("doesn't start a step once the render is cancelled", async () => {
    const step = vi.fn(async () => 'ran')

    const error = await abortableStep(AbortSignal.abort(), step).catch((e: unknown) => e)

    expect(nameOf(error)).toBe('AbortError')
    expect(step).not.toHaveBeenCalled()
  })

  it('rejects as soon as the signal aborts, without waiting for the step', async () => {
    const controller = new AbortController()
    const stepNeverSettles = new Promise<string>(() => {})

    const result = abortableStep(controller.signal, () => stepNeverSettles).catch((e: unknown) => e)
    controller.abort()

    expect(nameOf(await result)).toBe('AbortError')
  })

  it("settles with the step's result or failure while the signal holds", async () => {
    const signal = new AbortController().signal

    expect(await abortableStep(signal, async () => 42)).toBe(42)
    await expect(
      abortableStep(signal, async () => {
        throw new Error('no fonts')
      }),
    ).rejects.toThrow('no fonts')
    expect(await abortableStep(undefined, async () => 'no signal')).toBe('no signal')
  })
})

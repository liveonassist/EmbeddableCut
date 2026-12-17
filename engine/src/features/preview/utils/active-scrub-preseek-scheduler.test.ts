// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { createActiveScrubPreseekScheduler } from './active-scrub-preseek-scheduler'
import {
  backgroundPreseek,
  disposePrewarmWorker,
  getCachedPredecodedBitmap,
  isActivePreviewFrameCurrent,
  setActivePreviewRenderTarget,
} from './decoder-prewarm'
import {
  clearObjectUrlRegistry,
  registerObjectUrl,
} from '@/infrastructure/browser/object-url-registry'

type WorkerMessage = {
  type: string
  id?: string
  src?: string
  timestamp?: number
  timestamps?: number[]
}

let workers: WorkerStub[] = []

class WorkerStub {
  onmessage: ((event: MessageEvent) => void) | null = null
  readonly addEventListener = vi.fn()
  readonly terminate = vi.fn()
  readonly unanswered: WorkerMessage[] = []
  constructor() {
    workers.push(this)
  }
  postMessage(message: WorkerMessage) {
    this.unanswered.push(message)
  }
}

const bitmap = () => ({ close: vi.fn() }) as unknown as ImageBitmap

/** Decodes every frame posted to a worker, and those posted as they finish, in order. */
async function decodeEverythingPosted(): Promise<Array<[string, number]>> {
  const decoded: Array<[string, number]> = []
  for (let round = 0; round < 10; round += 1) {
    const posted = workers.flatMap((worker) =>
      worker.unanswered.splice(0).map((message) => ({ worker, message })),
    )
    if (posted.length === 0) break
    for (const { worker, message } of posted) {
      if (message.type === 'batch_preseek') {
        for (const timestamp of message.timestamps!) decoded.push([message.src!, timestamp])
        const entries = message.timestamps!.map((timestamp) => ({ timestamp, bitmap: bitmap() }))
        worker.onmessage?.({
          data: { type: 'batch_preseek_done', id: message.id, success: true, entries },
        } as MessageEvent)
      } else if (message.type === 'preseek' || message.type === 'active_preseek') {
        decoded.push([message.src!, message.timestamp!])
        worker.onmessage?.({
          data: { type: 'preseek_done', id: message.id, success: true, bitmap: bitmap() },
        } as MessageEvent)
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return decoded
}

beforeEach(() => {
  workers = []
  vi.stubGlobal('Worker', WorkerStub)
})

afterEach(() => {
  disposePrewarmWorker()
  clearObjectUrlRegistry()
  vi.unstubAllGlobals()
})

describe('active scrub preseek scheduler', () => {
  it('decodes every time a stacked source shows on the pool, leaving none to the main thread', async () => {
    registerObjectUrl('blob:top', new Blob(['top']))
    registerObjectUrl('blob:repeated', new Blob(['repeated']))
    const requestFrame = vi.fn()
    const scheduler = createActiveScrubPreseekScheduler({
      fps: 30,
      useProxy: false,
      collectSourceTimes: () =>
        new Map([
          ['blob:top', [5]],
          ['blob:repeated', [2, 3, 4]],
        ]),
      getPlaybackState: () => ({ currentFrame: 30, previewFrame: 30, isPlaying: false }),
      isEffectDisposed: () => false,
      isMounted: () => true,
      isRenderInFlight: () => false,
      clearOffscreenRenderedFrameIf: () => {},
      requestFrame,
      pumpRenderLoop: () => {},
    })
    // The repeated source's worker is still on a frame from before the drag.
    void backgroundPreseek('blob:repeated', 1)

    setActivePreviewRenderTarget(30)
    scheduler.schedule(30, 0, 0, true)
    const decoded = await decodeEverythingPosted()

    expect(decoded.filter(([src]) => src === 'blob:repeated')).toEqual([
      ['blob:repeated', 1],
      ['blob:repeated', 2],
      ['blob:repeated', 3],
      ['blob:repeated', 4],
    ])
    for (const timestamp of [2, 3, 4]) {
      expect(getCachedPredecodedBitmap('blob:repeated', timestamp, 0)).not.toBeNull()
    }
    expect(isActivePreviewFrameCurrent(30)).toBe(true)
    expect(requestFrame).not.toHaveBeenCalled()
  })

  it('keeps a time the next frame still shows when its request replaces a waiting one', async () => {
    registerObjectUrl('blob:top', new Blob(['top']))
    registerObjectUrl('blob:repeated', new Blob(['repeated']))
    let targetFrame = 30
    const requestFrame = vi.fn()
    const scheduler = createActiveScrubPreseekScheduler({
      fps: 30,
      useProxy: false,
      collectSourceTimes: (frame) =>
        new Map([
          ['blob:top', [frame / 10]],
          ['blob:repeated', frame === 30 ? [2, 3] : [3, 4]],
        ]),
      getPlaybackState: () => ({
        currentFrame: targetFrame,
        previewFrame: targetFrame,
        isPlaying: false,
      }),
      isEffectDisposed: () => false,
      isMounted: () => true,
      isRenderInFlight: () => false,
      clearOffscreenRenderedFrameIf: () => {},
      requestFrame,
      pumpRenderLoop: () => {},
    })
    void backgroundPreseek('blob:repeated', 1)

    setActivePreviewRenderTarget(30)
    scheduler.schedule(30, 1, 0, true)
    // The drag moves on while the repeated source's times still wait for its worker.
    targetFrame = 31
    setActivePreviewRenderTarget(31)
    scheduler.schedule(31, 1, 33, true)
    const decoded = await decodeEverythingPosted()

    expect(decoded.filter(([src]) => src === 'blob:repeated')).toEqual([
      ['blob:repeated', 1],
      ['blob:repeated', 3],
      ['blob:repeated', 4],
    ])
    expect(isActivePreviewFrameCurrent(31)).toBe(true)
    expect(requestFrame).not.toHaveBeenCalled()
  })
})

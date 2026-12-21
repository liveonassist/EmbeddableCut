// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  activePreviewPreseek,
  backgroundBatchPreseek,
  backgroundPreseek,
  cacheActivePreviewFallbackBitmap,
  disposePrewarmWorker,
  getCachedActivePreviewFallbackBitmap,
  getCachedPredecodedBitmap,
  getDecoderPrewarmMetricsSnapshot,
  getPredecodedFrameMaxDimension,
  isActivePreviewFrameCurrent,
  isActivePreviewFrameDecodeReady,
  isActivePreviewSourceTarget,
  notePredecodedFrameShownSize,
  replaceActivePreviewSourceTargets,
  setActivePreviewRenderTarget,
  setPredecodedFrameMaxDimension,
  settleActivePreviewRenderTarget,
  waitForInflightPredecodedBitmap,
  warmDecoderPrewarmWorkerPool,
} from './decoder-prewarm'
import {
  clearObjectUrlRegistry,
  registerObjectUrl,
} from '@/infrastructure/browser/object-url-registry'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import {
  clearKeyframeIndex,
  getKeyframeTimestamps,
  registerKeyframeIndex,
} from '@/shared/utils/keyframe-index-registry'

type MockWorkerMessage = {
  type: string
  id?: string
  timestamp?: number
  timestamps?: number[]
  generation?: number
  blob?: Blob
  src?: string
  sourceMetadata?: {
    storageType: 'opfs'
    opfsPath: string
    fileSize?: number
  }
  maxDimension?: number
  keyframeTimestamps?: number[]
}

class MockWorker {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly addEventListener = vi.fn()
  readonly terminate = vi.fn()
  readonly postMessage = vi.fn((message: MockWorkerMessage) => {
    if (!autoRespondPreseek) return

    if (message.type === 'batch_preseek') {
      queueMicrotask(() => {
        this.onmessage?.({
          data: {
            type: 'batch_preseek_done',
            id: message.id,
            success: true,
            entries: (message.timestamps ?? []).map((timestamp) => ({
              timestamp,
              bitmap: mockBitmap,
            })),
          },
        } as MessageEvent)
      })
      return
    }

    if (message.type !== 'preseek' && message.type !== 'active_preseek') return

    queueMicrotask(() => {
      this.onmessage?.({
        data: {
          type: 'preseek_done',
          id: message.id,
          success: true,
          timestamp: message.timestamp,
          bitmap: mockBitmap,
        },
      } as MessageEvent)
    })
  })
}

let createdWorkers: MockWorker[] = []
let fetchMock: ReturnType<typeof vi.fn>
let mockBitmap: ImageBitmap
let autoRespondPreseek = true

function getGeneralWorkers(): MockWorker[] {
  return createdWorkers.slice(0, getDecoderPrewarmMetricsSnapshot().poolSize)
}

beforeEach(() => {
  createdWorkers = []
  mockBitmap = { close: vi.fn() } as unknown as ImageBitmap
  fetchMock = vi.fn()
  autoRespondPreseek = true

  vi.stubGlobal('fetch', fetchMock)
  class WorkerStub extends MockWorker {
    constructor() {
      super()
      createdWorkers.push(this)
    }
  }

  vi.stubGlobal('Worker', WorkerStub as unknown as typeof Worker)
})

function keyframePosts(src: string) {
  return createdWorkers.flatMap((worker, index) =>
    worker.postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.src === src && message.type !== 'active_cancel')
      .map(({ type, keyframeTimestamps }) => ({ worker: index, type, keyframeTimestamps })),
  )
}

afterEach(() => {
  disposePrewarmWorker()
  blobUrlManager.releaseAll()
  setPredecodedFrameMaxDimension(null)
  clearObjectUrlRegistry()
  clearKeyframeIndex()
  vi.unstubAllGlobals()
})

describe('decoder prewarm', () => {
  it('uses registered object URL blobs without re-fetching them', async () => {
    const blob = new Blob(['video'])
    registerObjectUrl('blob:clip-1', blob)

    const bitmap = await backgroundPreseek('blob:clip-1', 1)
    const preseekPosts = createdWorkers
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'preseek')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(preseekPosts).toHaveLength(1)
    expect(preseekPosts[0]).toMatchObject({
      type: 'preseek',
      src: 'blob:clip-1',
      timestamp: 1,
      blob,
    })
    expect(bitmap).toBe(mockBitmap)
  })

  it('prefers direct OPFS metadata over cloning blobs into the worker', async () => {
    const blob = new Blob(['video'])
    registerObjectUrl('blob:clip-opfs', blob, {
      storageType: 'opfs',
      opfsPath: 'content/aa/bb/data',
      fileSize: blob.size,
    })

    const bitmap = await backgroundPreseek('blob:clip-opfs', 2)
    const preseekPosts = createdWorkers
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'preseek')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(preseekPosts).toHaveLength(1)
    expect(preseekPosts[0]).toMatchObject({
      type: 'preseek',
      src: 'blob:clip-opfs',
      timestamp: 2,
      sourceMetadata: {
        storageType: 'opfs',
        opfsPath: 'content/aa/bb/data',
        fileSize: blob.size,
      },
    })
    expect(preseekPosts[0]?.blob).toBeUndefined()
    expect(bitmap).toBe(mockBitmap)
  })

  it('fails fast for unregistered blob URLs without ever calling fetch', async () => {
    // Any blob: URL that isn't in the object-url registry is, by
    // construction, unreachable from our JS — `blobUrlManager` is the
    // only place we create blob URLs, and it always registers. Calling
    // fetch() in that case would produce an uncatchable ERR_FILE_NOT_FOUND
    // in the DevTools console (Chrome logs network errors before the JS
    // .catch runs). The module now bails silently instead.
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    const firstResult = await backgroundPreseek('blob:stale', 1)
    const secondResult = await backgroundPreseek('blob:stale', 2)
    const preseekPosts = createdWorkers
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'preseek')

    expect(firstResult).toBeNull()
    expect(secondResult).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(preseekPosts).toHaveLength(0)
  })

  it('cancels stale comparison batches through their abort signal', async () => {
    autoRespondPreseek = false
    registerObjectUrl('blob:comparison', new Blob(['comparison']))
    const controller = new AbortController()

    const pending = backgroundBatchPreseek('blob:comparison', [1], {
      signal: controller.signal,
    })
    const worker = getGeneralWorkers()[0]!
    const batchPost = worker.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.type === 'batch_preseek')
    expect(batchPost?.id).toBeTruthy()

    controller.abort()

    await expect(pending).resolves.toEqual(new Map())
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'batch_cancel',
      id: batchPost?.id,
    })
  })

  it('exposes comparison batch frames to renderer inflight waits', async () => {
    registerObjectUrl('blob:comparison-ready', new Blob(['comparison']))
    const controller = new AbortController()

    const batch = backgroundBatchPreseek('blob:comparison-ready', [3], {
      signal: controller.signal,
    })
    const waited = waitForInflightPredecodedBitmap('blob:comparison-ready', 3, 1 / 240, 100)

    await expect(waited).resolves.toBe(mockBitmap)
    await expect(batch).resolves.toEqual(new Map([[3, mockBitmap]]))
  })

  it('passes transient reverse-window sizing to the optimized batch decoder', async () => {
    registerObjectUrl('blob:reverse-window', new Blob(['reverse-window']))

    await backgroundBatchPreseek('blob:reverse-window', [3, 2, 1], {
      cacheCapacity: 28,
      maxDimension: 720,
    })

    const batchPost = getGeneralWorkers()
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.type === 'batch_preseek')
    expect(batchPost).toMatchObject({
      type: 'batch_preseek',
      src: 'blob:reverse-window',
      timestamps: [1, 2, 3],
      maxDimension: 720,
    })
    expect(getDecoderPrewarmMetricsSnapshot().cacheBitmaps).toBe(3)
  })

  it('serves reverse playback its smaller frames, and an exact read none', async () => {
    setPredecodedFrameMaxDimension(1920)
    registerObjectUrl('blob:reversed', new Blob(['reversed']))
    const reverseFrame = { close: vi.fn(), width: 720, height: 405 } as unknown as ImageBitmap
    mockBitmap = reverseFrame
    await backgroundBatchPreseek('blob:reversed', [1], { cacheCapacity: 28, maxDimension: 720 })

    expect(getCachedPredecodedBitmap('blob:reversed', 1, 0, true)).toBe(reverseFrame)
    expect(getCachedPredecodedBitmap('blob:reversed', 1, 0)).toBeNull()
  })

  it('warmDecoderPrewarmWorkerPool eagerly spawns the pool exactly once', () => {
    warmDecoderPrewarmWorkerPool()

    expect(createdWorkers.length).toBeGreaterThan(0)
    for (const worker of createdWorkers) {
      // Each worker preloads mediabunny WASM on creation.
      expect(worker.postMessage).toHaveBeenCalledWith({ type: 'warmup' })
    }

    const spawnedCount = createdWorkers.length
    warmDecoderPrewarmWorkerPool()
    expect(createdWorkers.length).toBe(spawnedCount)
  })

  it('isolates active preview decoding on a dedicated warm worker', async () => {
    warmDecoderPrewarmWorkerPool()
    const poolSize = getGeneralWorkers().length
    const activeWorker = createdWorkers[poolSize]
    expect(activeWorker).toBeDefined()

    registerObjectUrl('blob:active', new Blob(['active']))
    await expect(activePreviewPreseek({ src: 'blob:active', timestamp: 4 })).resolves.toBe(
      mockBitmap,
    )

    expect(
      getGeneralWorkers().some((worker) =>
        worker.postMessage.mock.calls.some(
          ([message]) => (message as MockWorkerMessage).type === 'active_preseek',
        ),
      ),
    ).toBe(false)
    expect(activeWorker!.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'active_preseek',
        src: 'blob:active',
        timestamp: 4,
      }),
    )
  })

  it('posts the latest held-scrub target at once, ahead of the decodes it supersedes', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()
    const activeWorker = createdWorkers[getGeneralWorkers().length]!
    registerObjectUrl('blob:drag', new Blob(['drag']))

    const stale = activePreviewPreseek({ src: 'blob:drag', timestamp: 10 })
    const middle = activePreviewPreseek({ src: 'blob:drag', timestamp: 20 })
    const latest = activePreviewPreseek({ src: 'blob:drag', timestamp: 30 })

    await expect(stale).resolves.toBeNull()
    await expect(middle).resolves.toBeNull()
    const messages = activeWorker.postMessage.mock.calls.map(
      ([message]) => message as MockWorkerMessage,
    )
    const posts = messages.filter((message) => message.type === 'active_preseek')
    const cancels = messages.filter((message) => message.type === 'active_cancel')
    expect(posts.map((message) => message.timestamp)).toEqual([10, 20, 30])
    expect(cancels).toHaveLength(2)
    // Each cancel stops the reads before it in the worker, never the target after it.
    for (const [index, cancel] of cancels.entries()) {
      expect(cancel.generation).toBeGreaterThan(posts[index]!.generation!)
      expect(cancel.generation).toBeLessThanOrEqual(posts[index + 1]!.generation!)
    }
    expect(activeWorker.terminate).not.toHaveBeenCalled()

    const lateBitmap = { close: vi.fn() } as unknown as ImageBitmap
    activeWorker.onmessage?.({
      data: {
        type: 'preseek_done',
        id: posts[0]!.id,
        success: true,
        timestamp: 10,
        bitmap: lateBitmap,
      },
    } as MessageEvent)
    expect(lateBitmap.close).toHaveBeenCalledOnce()

    activeWorker.onmessage?.({
      data: {
        type: 'preseek_done',
        id: posts[2]!.id,
        success: true,
        timestamp: 30,
        bitmap: mockBitmap,
      },
    } as MessageEvent)
    await expect(latest).resolves.toBe(mockBitmap)
    expect(getDecoderPrewarmMetricsSnapshot()).toMatchObject({
      activeCancellations: 2,
      activeSupersededRequests: 0,
      cacheSources: 1,
      cacheBitmaps: 1,
    })
  })

  it('delivers a target while the worker reads on through it, until a target past its keyframe', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()
    const activeWorker = createdWorkers[getGeneralWorkers().length]!
    registerObjectUrl('blob:steps', new Blob(['steps']))
    registerKeyframeIndex('blob:steps', [0, 6])
    const activeMessages = (type: string) =>
      activeWorker.postMessage.mock.calls
        .map(([message]) => message as MockWorkerMessage)
        .filter((message) => message.type === type)
    const reply = (post: MockWorkerMessage, bitmap: ImageBitmap) =>
      activeWorker.onmessage?.({
        data: {
          type: 'preseek_done',
          id: post.id,
          success: true,
          timestamp: post.timestamp,
          bitmap,
        },
      } as MessageEvent)

    const first = activePreviewPreseek({ src: 'blob:steps', timestamp: 1 })
    const second = activePreviewPreseek({ src: 'blob:steps', timestamp: 1.1 })
    expect(activeMessages('active_cancel')).toHaveLength(0)
    const firstBitmap = { close: vi.fn() } as unknown as ImageBitmap
    reply(activeMessages('active_preseek')[0]!, firstBitmap)
    await expect(first).resolves.toBe(firstBitmap)

    // Past the next keyframe the worker restarts, which ends the read in flight.
    const jump = activePreviewPreseek({ src: 'blob:steps', timestamp: 7 })
    await expect(second).resolves.toBeNull()
    const posts = activeMessages('active_preseek')
    expect(posts.map((message) => message.timestamp)).toEqual([1, 1.1, 7])
    expect(activeMessages('active_cancel')[0]!.generation).toBeGreaterThan(posts[1]!.generation!)

    reply(posts[2]!, mockBitmap)
    await expect(jump).resolves.toBe(mockBitmap)
    expect(firstBitmap.close).not.toHaveBeenCalled()
  })

  it('starts a waiting source once a cache hit frees the slots', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()
    const activeWorker = createdWorkers[getGeneralWorkers().length]!
    registerObjectUrl('blob:a', new Blob(['a']))
    registerObjectUrl('blob:b', new Blob(['b']))
    registerKeyframeIndex('blob:a', [0, 6])
    const posts = () =>
      activeWorker.postMessage.mock.calls
        .map(([message]) => message as MockWorkerMessage)
        .filter((message) => message.type === 'active_preseek')

    const cached = activePreviewPreseek({ src: 'blob:a', timestamp: 2 })
    activeWorker.onmessage?.({
      data: { type: 'preseek_done', id: posts()[0]!.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)
    await cached

    // Two nearby targets of A fill both slots, so B waits.
    void activePreviewPreseek({ src: 'blob:a', timestamp: 3 })
    void activePreviewPreseek({ src: 'blob:a', timestamp: 3.1 })
    const waiting = activePreviewPreseek({ src: 'blob:b', timestamp: 5 })
    expect(posts().map((message) => message.src)).toEqual(['blob:a', 'blob:a', 'blob:a'])

    await expect(activePreviewPreseek({ src: 'blob:a', timestamp: 2 })).resolves.toBe(mockBitmap)
    const bPost = posts().find((message) => message.src === 'blob:b')
    expect(bPost).toBeDefined()
    activeWorker.onmessage?.({
      data: { type: 'preseek_done', id: bPost!.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)
    await expect(waiting).resolves.toBe(mockBitmap)
  })

  it('keeps two source decodes live for compound and transition previews', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()
    const activeWorker = createdWorkers[getGeneralWorkers().length]!
    registerObjectUrl('blob:left', new Blob(['left']))
    registerObjectUrl('blob:right', new Blob(['right']))

    const left = activePreviewPreseek({ src: 'blob:left', timestamp: 3 })
    const right = activePreviewPreseek({ src: 'blob:right', timestamp: 7 })
    const posts = activeWorker.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'active_preseek')

    expect(posts.map((message) => [message.src, message.timestamp])).toEqual([
      ['blob:left', 3],
      ['blob:right', 7],
    ])
    expect(
      activeWorker.postMessage.mock.calls
        .map(([message]) => message as MockWorkerMessage)
        .filter((message) => message.type === 'active_cancel'),
    ).toHaveLength(0)

    for (const post of posts) {
      activeWorker.onmessage?.({
        data: {
          type: 'preseek_done',
          id: post.id,
          success: true,
          timestamp: post.timestamp,
          bitmap: mockBitmap,
        },
      } as MessageEvent)
    }

    await expect(left).resolves.toBe(mockBitmap)
    await expect(right).resolves.toBe(mockBitmap)
  })

  it('decodes at the preview size, and drops frames cached smaller when it grows', async () => {
    registerObjectUrl('blob:sized', new Blob(['sized']))
    setPredecodedFrameMaxDimension(1280)
    await backgroundPreseek('blob:sized', 1)
    const preseek = getGeneralWorkers()
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.type === 'preseek')
    expect(preseek?.maxDimension).toBe(1280)

    setPredecodedFrameMaxDimension(640)
    expect(getCachedPredecodedBitmap('blob:sized', 1, 0)).toBe(mockBitmap)
    setPredecodedFrameMaxDimension(1920)
    expect(getCachedPredecodedBitmap('blob:sized', 1, 0)).toBeNull()
    expect(mockBitmap.close).toHaveBeenCalledOnce()
  })

  it('decodes a source shown larger than the preview at the size it shows', async () => {
    setPredecodedFrameMaxDimension(1044)
    registerObjectUrl('blob:zoomed', new Blob(['zoomed']))
    const bitmapAt = (longestSide: number) =>
      ({
        close: vi.fn(),
        width: longestSide,
        height: (longestSide * 9) / 16,
      }) as unknown as ImageBitmap

    mockBitmap = bitmapAt(1044)
    await backgroundPreseek('blob:zoomed', 1)
    expect(getPredecodedFrameMaxDimension('blob:zoomed')).toBe(1044)

    // Zoomed to 200%: the limit rises in steps, and the frame capped below it goes.
    notePredecodedFrameShownSize('blob:zoomed', 2088, 10)
    expect(getPredecodedFrameMaxDimension('blob:zoomed')).toBe(2304)
    expect(getPredecodedFrameMaxDimension('blob:other')).toBe(1044)
    expect(getCachedPredecodedBitmap('blob:zoomed', 1, 0)).toBeNull()
    expect(mockBitmap.close).toHaveBeenCalledOnce()

    mockBitmap = bitmapAt(2304)
    await backgroundPreseek('blob:zoomed', 2)
    const posted = getGeneralWorkers()
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'preseek')
    expect(posted.map((message) => message.maxDimension)).toEqual([1044, 2304])

    // Another item of the source on the same frame, smaller, leaves the size; the next
    // frame's size replaces it, and a smaller one keeps the larger frames cached.
    notePredecodedFrameShownSize('blob:zoomed', 500, 10)
    expect(getPredecodedFrameMaxDimension('blob:zoomed')).toBe(2304)
    notePredecodedFrameShownSize('blob:zoomed', 1044, 11)
    expect(getPredecodedFrameMaxDimension('blob:zoomed')).toBe(1044)
    expect(getCachedPredecodedBitmap('blob:zoomed', 2, 0)).toBe(mockBitmap)

    // Grown past that larger size, the frame decoded at it is too small as well.
    notePredecodedFrameShownSize('blob:zoomed', 3000, 12)
    expect(getPredecodedFrameMaxDimension('blob:zoomed')).toBe(3072)
    expect(getCachedPredecodedBitmap('blob:zoomed', 2, 0)).toBeNull()
    expect(mockBitmap.close).toHaveBeenCalledOnce()
  })

  it('shows a held-scrub frame its source outgrew until it decodes again at the new size', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()
    setPredecodedFrameMaxDimension(1024)
    registerObjectUrl('blob:zoom', new Blob(['zoom']))
    setActivePreviewRenderTarget(30)
    replaceActivePreviewSourceTargets(new Map([['blob:zoom', [1]]]))
    const activeWorker = createdWorkers[getGeneralWorkers().length]!
    const bitmapAt = (longestSide: number) =>
      ({
        close: vi.fn(),
        width: longestSide,
        height: (longestSide * 9) / 16,
      }) as unknown as ImageBitmap
    const posts = (type: string) =>
      createdWorkers.flatMap((worker) =>
        worker.postMessage.mock.calls
          .map(([message]) => message as MockWorkerMessage)
          .filter((message) => message.type === type)
          .map((message) => ({ worker, message })),
      )

    const target = activePreviewPreseek({ src: 'blob:zoom', timestamp: 1 })
    const small = bitmapAt(1024)
    activeWorker.onmessage?.({
      data: {
        type: 'preseek_done',
        id: posts('active_preseek')[0]!.message.id,
        success: true,
        bitmap: small,
      },
    } as MessageEvent)
    await expect(target).resolves.toBe(small)

    // Drawing finds the clip zoomed to 200%: the frame that made it ready stays shown.
    notePredecodedFrameShownSize('blob:zoom', 2048, 30)
    expect(small.close).not.toHaveBeenCalled()
    expect(getCachedPredecodedBitmap('blob:zoom', 1, 0)).toBeNull()
    expect(getCachedActivePreviewFallbackBitmap('blob:zoom', 1)).toBe(small)
    expect(isActivePreviewFrameDecodeReady(30)).toBe(true)

    const redecode = posts('preseek')[0]!
    expect(redecode.message).toMatchObject({ timestamp: 1, maxDimension: 2048 })
    const sharp = bitmapAt(2048)
    redecode.worker.onmessage?.({
      data: { type: 'preseek_done', id: redecode.message.id, success: true, bitmap: sharp },
    } as MessageEvent)
    await vi.waitFor(() => expect(getCachedPredecodedBitmap('blob:zoom', 1, 0)).toBe(sharp))
    expect(small.close).toHaveBeenCalledOnce()
  })

  it('decodes again together the held-scrub frames of one source it outgrew, showing each meanwhile', async () => {
    autoRespondPreseek = false
    setPredecodedFrameMaxDimension(1024)
    registerObjectUrl('blob:repeated', new Blob(['repeated']))
    const targets = [1, 2, 3, 4]
    setActivePreviewRenderTarget(30)
    replaceActivePreviewSourceTargets(new Map([['blob:repeated', targets]]))
    const bitmapAt = (longestSide: number) =>
      ({
        close: vi.fn(),
        width: longestSide,
        height: (longestSide * 9) / 16,
      }) as unknown as ImageBitmap

    const decoded = backgroundBatchPreseek('blob:repeated', targets)
    const batch = getGeneralWorkers()
      .flatMap((worker) => worker.postMessage.mock.calls.map(([message]) => ({ worker, message })))
      .find(({ message }) => (message as MockWorkerMessage).type === 'batch_preseek')!
    const small = targets.map(() => bitmapAt(1024))
    batch.worker.onmessage?.({
      data: {
        type: 'batch_preseek_done',
        id: (batch.message as MockWorkerMessage).id,
        success: true,
        entries: targets.map((timestamp, index) => ({ timestamp, bitmap: small[index] })),
      },
    } as MessageEvent)
    await decoded

    // Drawing finds the repeated clip zoomed to 200%, which outgrows all four.
    autoRespondPreseek = true
    mockBitmap = bitmapAt(2048)
    notePredecodedFrameShownSize('blob:repeated', 2048, 30)
    expect(isActivePreviewFrameDecodeReady(30)).toBe(true)

    await vi.waitFor(() => {
      for (const timestamp of targets) {
        expect(getCachedPredecodedBitmap('blob:repeated', timestamp, 0)).toBe(mockBitmap)
      }
    })
    for (const bitmap of small) expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('decodes again a held-scrub frame that arrives smaller than its source now shows', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()
    setPredecodedFrameMaxDimension(1024)
    registerObjectUrl('blob:late', new Blob(['late']))
    setActivePreviewRenderTarget(30)
    replaceActivePreviewSourceTargets(new Map([['blob:late', [1]]]))
    const activeWorker = createdWorkers[getGeneralWorkers().length]!
    const posts = (type: string) =>
      createdWorkers
        .flatMap((worker) =>
          worker.postMessage.mock.calls.map(([message]) => message as MockWorkerMessage),
        )
        .filter((message) => message.type === type)

    const target = activePreviewPreseek({ src: 'blob:late', timestamp: 1 })
    expect(posts('active_preseek')[0]!.maxDimension).toBe(1024)
    notePredecodedFrameShownSize('blob:late', 2048, 30)
    const small = { close: vi.fn(), width: 1024, height: 576 } as unknown as ImageBitmap
    activeWorker.onmessage?.({
      data: {
        type: 'preseek_done',
        id: posts('active_preseek')[0]!.id,
        success: true,
        bitmap: small,
      },
    } as MessageEvent)

    await expect(target).resolves.toBe(small)
    expect(getCachedPredecodedBitmap('blob:late', 1, 0)).toBeNull()
    expect(posts('preseek')).toEqual([
      expect.objectContaining({ timestamp: 1, maxDimension: 2048 }),
    ])
  })

  it('keeps the held-scrub target cached when 4K lookahead frames fill the budget', async () => {
    autoRespondPreseek = false
    const bitmap4k = () => ({ close: vi.fn(), width: 3840, height: 2160 }) as unknown as ImageBitmap
    registerObjectUrl('blob:4k', new Blob(['4k']))
    setActivePreviewRenderTarget(60)
    replaceActivePreviewSourceTargets(new Map([['blob:4k', [2]]]))

    const target = bitmap4k()
    const targetRequest = activePreviewPreseek({ src: 'blob:4k', timestamp: 2 })
    const activeWorker = createdWorkers.at(-1)!
    const post = activeWorker.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.type === 'active_preseek')!
    activeWorker.onmessage?.({
      data: { type: 'preseek_done', id: post.id, success: true, timestamp: 2, bitmap: target },
    } as MessageEvent)
    await expect(targetRequest).resolves.toBe(target)

    const lookahead = backgroundBatchPreseek('blob:4k', [2.1, 2.2])
    const batch = getGeneralWorkers()
      .flatMap((worker) => worker.postMessage.mock.calls.map(([message]) => ({ worker, message })))
      .find(({ message }) => (message as MockWorkerMessage).type === 'batch_preseek')!
    batch.worker.onmessage?.({
      data: {
        type: 'batch_preseek_done',
        id: (batch.message as MockWorkerMessage).id,
        success: true,
        entries: [
          { timestamp: 2.1, bitmap: bitmap4k() },
          { timestamp: 2.2, bitmap: bitmap4k() },
        ],
      },
    } as MessageEvent)
    await lookahead

    expect(getCachedPredecodedBitmap('blob:4k', 2, 0)).toBe(target)
    expect(target.close).not.toHaveBeenCalled()
  })

  it('globally bounds decoded bitmap rings across recently active sources', async () => {
    for (let index = 0; index < 6; index += 1) {
      const src = `blob:bounded-${index}`
      registerObjectUrl(src, new Blob([src]))
      await backgroundPreseek(src, index)
    }

    expect(getDecoderPrewarmMetricsSnapshot()).toMatchObject({
      cacheSources: 4,
      cacheBitmaps: 4,
      cacheSourceEvictions: 2,
    })
  })

  it('keeps the held-scrub target of every stacked source cached at once, past the cap', async () => {
    const sources = Array.from({ length: 6 }, (_, index) => `blob:stacked-${index}`)
    for (const src of [...sources, 'blob:earlier']) registerObjectUrl(src, new Blob([src]))
    await backgroundPreseek('blob:earlier', 1)
    setActivePreviewRenderTarget(30)
    replaceActivePreviewSourceTargets(new Map(sources.map((src) => [src, [1]])))

    for (const src of sources) await backgroundPreseek(src, 1)
    // Past the cap, a source keeps only its target, and a frame it drops isn't handed out.
    await expect(backgroundBatchPreseek(sources[0]!, [1.1, 1.2])).resolves.toEqual(new Map())

    expect(sources.filter((src) => getCachedPredecodedBitmap(src, 1, 0) !== null)).toEqual(sources)
    expect(getCachedPredecodedBitmap('blob:earlier', 1, 0)).toBeNull()
    expect(getCachedPredecodedBitmap(sources[0]!, 1.1, 0)).toBeNull()

    // Released, reverse playback over the same sources gets frames it can draw.
    setActivePreviewRenderTarget(null)
    mockBitmap = { close: vi.fn() } as unknown as ImageBitmap
    const reverse = await backgroundBatchPreseek(sources[0]!, [0.9, 0.8], {
      cacheCapacity: 28,
      maxDimension: 720,
    })
    expect([...reverse.keys()]).toEqual([0.8, 0.9])
    expect(mockBitmap.close).not.toHaveBeenCalled()
    expect(getCachedPredecodedBitmap(sources[0]!, 0.9, 0)).toBe(mockBitmap)
    expect(getDecoderPrewarmMetricsSnapshot().cacheSources).toBe(4)
  })

  it('presents a bounded fallback first and replaces it with the exact decoded frame', async () => {
    const fallbackBitmap = { close: vi.fn() } as unknown as ImageBitmap
    registerObjectUrl('blob:fallback', new Blob(['fallback']))
    setActivePreviewRenderTarget(44)
    replaceActivePreviewSourceTargets(new Map([['blob:fallback', [2]]]))

    cacheActivePreviewFallbackBitmap('blob:fallback', 2, 2.2, fallbackBitmap)
    expect(isActivePreviewFrameDecodeReady(44)).toBe(true)
    expect(getCachedActivePreviewFallbackBitmap('blob:fallback', 2)).toBe(fallbackBitmap)

    await activePreviewPreseek({ src: 'blob:fallback', timestamp: 2 })

    expect(fallbackBitmap.close).toHaveBeenCalledOnce()
    expect(getCachedActivePreviewFallbackBitmap('blob:fallback', 2)).toBeNull()
    expect(getDecoderPrewarmMetricsSnapshot().exactFallbackReplacements).toBeGreaterThan(0)
  })

  it('keeps the held-scrub fallback of every stacked source, past the cap', () => {
    const sources = Array.from({ length: 6 }, (_, index) => `blob:stand-in-${index}`)
    setActivePreviewRenderTarget(30)
    replaceActivePreviewSourceTargets(new Map(sources.map((src) => [src, [1]])))

    const fallbacks = sources.map((src) => {
      const bitmap = { close: vi.fn() } as unknown as ImageBitmap
      cacheActivePreviewFallbackBitmap(src, 1, 1, bitmap)
      return bitmap
    })

    expect(isActivePreviewFrameDecodeReady(30)).toBe(true)
    for (const bitmap of fallbacks) expect(bitmap.close).not.toHaveBeenCalled()
  })

  it('keeps the active session alive after fallback presentation until exact settlement', async () => {
    const fallbackBitmap = { close: vi.fn() } as unknown as ImageBitmap
    registerObjectUrl('blob:settle', new Blob(['settle']))
    setActivePreviewRenderTarget(45)
    replaceActivePreviewSourceTargets(new Map([['blob:settle', [3]]]))
    cacheActivePreviewFallbackBitmap('blob:settle', 3, 3, fallbackBitmap)

    settleActivePreviewRenderTarget(45)
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(isActivePreviewFrameCurrent(45)).toBe(true)

    await activePreviewPreseek({ src: 'blob:settle', timestamp: 3 })
    settleActivePreviewRenderTarget(45)
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(isActivePreviewFrameCurrent(45)).toBe(false)
    expect(getCachedActivePreviewFallbackBitmap('blob:settle', 3)).toBeNull()
  })

  it('gates an active composition until every exact source target is cached', async () => {
    registerObjectUrl('blob:gate', new Blob(['gate']))
    setActivePreviewRenderTarget(100)
    replaceActivePreviewSourceTargets(new Map([['blob:gate', [3]]]))

    expect(isActivePreviewFrameDecodeReady(100)).toBe(false)
    expect(isActivePreviewSourceTarget('blob:gate', 3)).toBe(true)
    expect(isActivePreviewSourceTarget('blob:gate', 4)).toBe(false)
    await activePreviewPreseek({ src: 'blob:gate', timestamp: 3 })
    expect(isActivePreviewFrameDecodeReady(100)).toBe(true)
    expect(isActivePreviewFrameDecodeReady(101)).toBe(true)
  })

  it('runs a queued speculative preseek when a saturated worker becomes free', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()

    const poolSize = getGeneralWorkers().length
    expect(poolSize).toBeGreaterThan(0)

    const inflightPromises: ReturnType<typeof backgroundPreseek>[] = []
    for (let index = 0; index < poolSize; index += 1) {
      const src = `blob:busy-${index}`
      registerObjectUrl(src, new Blob([`video-${index}`]))
      inflightPromises.push(backgroundPreseek(src, index))
    }

    // A duplicate request for an already-inflight src/timestamp needs no extra
    // worker capacity — even with the pool saturated it must reuse the promise.
    const duplicateResult = backgroundPreseek('blob:busy-0', 0)
    expect(duplicateResult).toBe(inflightPromises[0])

    registerObjectUrl('blob:overflow', new Blob(['overflow']))
    const overflowResult = backgroundPreseek('blob:overflow', 999)
    const duplicateOverflowResult = backgroundPreseek('blob:overflow', 999)
    expect(duplicateOverflowResult).toBe(overflowResult)

    const initialPosts = createdWorkers
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'preseek')
    expect(initialPosts).toHaveLength(poolSize)

    createdWorkers[0]!.onmessage?.({
      data: { type: 'preseek_done', id: initialPosts[0]!.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)

    await vi.waitFor(() => {
      const queuedPost = createdWorkers
        .flatMap((worker) => worker.postMessage.mock.calls)
        .map(([message]) => message as MockWorkerMessage)
        .find((message) => message.type === 'preseek' && message.src === 'blob:overflow')
      expect(queuedPost).toBeDefined()
    })

    const queuedWorker = createdWorkers.find((worker) =>
      worker.postMessage.mock.calls.some(
        ([message]) =>
          (message as MockWorkerMessage).type === 'preseek' &&
          (message as MockWorkerMessage).src === 'blob:overflow',
      ),
    )!
    const queuedPost = queuedWorker.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.type === 'preseek' && message.src === 'blob:overflow')!
    queuedWorker.onmessage?.({
      data: { type: 'preseek_done', id: queuedPost.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)

    await expect(overflowResult).resolves.toBe(mockBitmap)
    const overflowPosts = createdWorkers
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'preseek' && message.src === 'blob:overflow')
    expect(overflowPosts).toHaveLength(1)
  })

  it('decodes each source on one pool worker, which a batch waits for when busy', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()
    registerObjectUrl('blob:a', new Blob(['a']))
    registerObjectUrl('blob:b', new Blob(['b']))
    const postsFor = (src: string) =>
      getGeneralWorkers().flatMap((worker) =>
        worker.postMessage.mock.calls
          .map(([message]) => message as MockWorkerMessage)
          .filter((message) => message.src === src)
          .map((message) => ({ worker, message })),
      )
    const reply = ({ worker, message }: ReturnType<typeof postsFor>[number]) =>
      worker.onmessage?.({
        data:
          message.type === 'batch_preseek'
            ? { type: 'batch_preseek_done', id: message.id, success: true, entries: [] }
            : { type: 'preseek_done', id: message.id, success: true, bitmap: mockBitmap },
      } as MessageEvent)

    const a = backgroundPreseek('blob:a', 1)
    const b = backgroundPreseek('blob:b', 1)
    reply(postsFor('blob:a')[0]!)
    reply(postsFor('blob:b')[0]!)
    await Promise.all([a, b])

    void backgroundPreseek('blob:b', 2)
    const [first, second] = postsFor('blob:b')
    expect(second!.worker).toBe(first!.worker)

    const batch = backgroundBatchPreseek('blob:b', [3, 4])
    expect(postsFor('blob:b')).toHaveLength(2)
    reply(second!)
    await vi.waitFor(() => expect(postsFor('blob:b')).toHaveLength(3))
    const batchPost = postsFor('blob:b')[2]!
    expect(batchPost.worker).toBe(first!.worker)
    reply(batchPost)
    await expect(batch).resolves.toEqual(new Map())
  })

  it('forwards superseded same-source waiters to the latest decode', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()

    for (let index = 0; index < getGeneralWorkers().length; index += 1) {
      const src = `blob:busy-${index}`
      registerObjectUrl(src, new Blob([`video-${index}`]))
      void backgroundPreseek(src, index)
    }

    registerObjectUrl('blob:latest', new Blob(['latest']))
    const stale = backgroundPreseek('blob:latest', 10)
    const duplicateStale = backgroundPreseek('blob:latest', 10)
    expect(duplicateStale).toBe(stale)
    const latest = backgroundPreseek('blob:latest', 11)

    const busyPost = createdWorkers[0]!.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.type === 'preseek')!
    createdWorkers[0]!.onmessage?.({
      data: { type: 'preseek_done', id: busyPost.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)

    await vi.waitFor(() => {
      const latestPosts = createdWorkers
        .flatMap((worker) => worker.postMessage.mock.calls)
        .map(([message]) => message as MockWorkerMessage)
        .filter((message) => message.type === 'preseek' && message.src === 'blob:latest')
      expect(latestPosts.map((message) => message.timestamp)).toEqual([11])
    })

    const latestWorker = createdWorkers.find((worker) =>
      worker.postMessage.mock.calls.some(
        ([message]) => (message as MockWorkerMessage).src === 'blob:latest',
      ),
    )!
    const latestPost = latestWorker.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.src === 'blob:latest')!
    latestWorker.onmessage?.({
      data: { type: 'preseek_done', id: latestPost.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)

    await expect(Promise.all([stale, duplicateStale, latest])).resolves.toEqual([
      mockBitmap,
      mockBitmap,
      mockBitmap,
    ])
  })
  it('forwards a supersession chain to a synchronously retried target', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()

    for (let index = 0; index < getGeneralWorkers().length; index += 1) {
      const src = `blob:busy-${index}`
      registerObjectUrl(src, new Blob([`video-${index}`]))
      void backgroundPreseek(src, index)
    }

    registerObjectUrl('blob:retry', new Blob(['retry']))
    const stale = backgroundPreseek('blob:retry', 10)
    const newer = backgroundPreseek('blob:retry', 11)
    const retry = backgroundPreseek('blob:retry', 10)
    expect(retry).not.toBe(stale)

    const busyPost = createdWorkers[0]!.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.type === 'preseek')!
    createdWorkers[0]!.onmessage?.({
      data: { type: 'preseek_done', id: busyPost.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)

    await vi.waitFor(() => {
      const retryPosts = createdWorkers
        .flatMap((worker) => worker.postMessage.mock.calls)
        .map(([message]) => message as MockWorkerMessage)
        .filter((message) => message.type === 'preseek' && message.src === 'blob:retry')
      expect(retryPosts.map((message) => message.timestamp)).toEqual([10])
    })

    const retryWorker = createdWorkers.find((worker) =>
      worker.postMessage.mock.calls.some(
        ([message]) => (message as MockWorkerMessage).src === 'blob:retry',
      ),
    )!
    const retryPost = retryWorker.postMessage.mock.calls
      .map(([message]) => message as MockWorkerMessage)
      .find((message) => message.src === 'blob:retry')!
    retryWorker.onmessage?.({
      data: { type: 'preseek_done', id: retryPost.id, success: true, bitmap: mockBitmap },
    } as MessageEvent)

    await expect(Promise.all([stale, newer, retry])).resolves.toEqual([
      mockBitmap,
      mockBitmap,
      mockBitmap,
    ])
  })
  it('evicts the oldest sources when the bounded waiting queue is full', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()

    const poolSize = getGeneralWorkers().length
    for (let index = 0; index < poolSize; index += 1) {
      const src = `blob:busy-${index}`
      registerObjectUrl(src, new Blob([`video-${index}`]))
      void backgroundPreseek(src, index)
    }

    const queued = Array.from({ length: poolSize + 2 }, (_, index) => {
      const src = `blob:queued-${index}`
      registerObjectUrl(src, new Blob([`queued-${index}`]))
      return { src, promise: backgroundPreseek(src, index + 100) }
    })
    await expect(queued[0]!.promise).resolves.toBeNull()
    await expect(queued[1]!.promise).resolves.toBeNull()

    const busyPosts = createdWorkers
      .flatMap((worker) => worker.postMessage.mock.calls)
      .map(([message]) => message as MockWorkerMessage)
      .filter((message) => message.type === 'preseek' && message.src?.startsWith('blob:busy-'))
    for (let index = 0; index < poolSize; index += 1) {
      createdWorkers[index]!.onmessage?.({
        data: {
          type: 'preseek_done',
          id: busyPosts[index]!.id,
          success: true,
          bitmap: mockBitmap,
        },
      } as MessageEvent)
    }

    await vi.waitFor(() => {
      const queuedPosts = createdWorkers
        .flatMap((worker) => worker.postMessage.mock.calls)
        .map(([message]) => message as MockWorkerMessage)
        .filter((message) => message.type === 'preseek' && message.src?.startsWith('blob:queued-'))
      // Each runs on its own source's worker, so they're posted as those free.
      expect(queuedPosts.map((message) => message.src).sort()).toEqual(
        queued.slice(2).map(({ src }) => src),
      )
    })
  })

  it('clears active and queued requests on disposal before a clean restart', async () => {
    autoRespondPreseek = false
    warmDecoderPrewarmWorkerPool()

    const allOldWorkers = [...createdWorkers]
    const oldWorkers = getGeneralWorkers()
    const active = oldWorkers.map((_, index) => {
      const src = `blob:busy-${index}`
      registerObjectUrl(src, new Blob([`video-${index}`]))
      return backgroundPreseek(src, index)
    })
    registerObjectUrl('blob:restart', new Blob(['restart']))
    const queued = backgroundPreseek('blob:restart', 5)

    disposePrewarmWorker()

    await expect(queued).resolves.toBeNull()
    await expect(Promise.all(active)).resolves.toEqual(oldWorkers.map(() => null))
    for (const worker of allOldWorkers) {
      expect(worker.terminate).toHaveBeenCalledOnce()
      expect(
        worker.postMessage.mock.calls.some(
          ([message]) => (message as MockWorkerMessage).src === 'blob:restart',
        ),
      ).toBe(false)
    }

    autoRespondPreseek = true
    const oldWorkerCount = createdWorkers.length
    warmDecoderPrewarmWorkerPool()
    await expect(backgroundPreseek('blob:restart', 5)).resolves.toBe(mockBitmap)
    const restartedWorkers = createdWorkers.slice(oldWorkerCount)
    expect(
      restartedWorkers.some((worker) =>
        worker.postMessage.mock.calls.some(
          ([message]) => (message as MockWorkerMessage).src === 'blob:restart',
        ),
      ),
    ).toBe(true)
  })

  it('closes bitmaps from late worker replies after a request is no longer pending', () => {
    warmDecoderPrewarmWorkerPool()

    const worker = createdWorkers[0]!
    worker.onmessage?.({
      data: {
        type: 'preseek_done',
        id: 'missing-request',
        success: true,
        bitmap: mockBitmap,
      },
    } as MessageEvent)

    expect(mockBitmap.close).toHaveBeenCalledTimes(1)
  })

  it('sends the keyframe index once to each worker that reads the source, and again to new ones', async () => {
    const src = 'https://media.test/a.mkv'
    registerKeyframeIndex(src, [0, 2])

    await activePreviewPreseek({ src, timestamp: 1 })
    await backgroundPreseek(src, 3)
    await backgroundBatchPreseek(src, [4, 5])
    await activePreviewPreseek({ src, timestamp: 6 })
    const held = createdWorkers.indexOf(
      createdWorkers.find((worker) =>
        worker.postMessage.mock.calls.some(([message]) => message.type === 'active_preseek'),
      )!,
    )
    const pool = held === 0 ? 1 : 0
    expect(keyframePosts(src).filter((post) => post.worker === held)).toEqual([
      { worker: held, type: 'active_preseek', keyframeTimestamps: [0, 2] },
      { worker: held, type: 'active_preseek', keyframeTimestamps: undefined },
    ])
    expect(keyframePosts(src).filter((post) => post.worker !== held)).toEqual([
      { worker: pool, type: 'preseek', keyframeTimestamps: [0, 2] },
      { worker: pool, type: 'batch_preseek', keyframeTimestamps: undefined },
    ])

    disposePrewarmWorker()
    createdWorkers = []
    await backgroundPreseek(src, 3)
    expect(keyframePosts(src)).toEqual([{ worker: 0, type: 'preseek', keyframeTimestamps: [0, 2] }])
  })

  it('drops a revoked source’s keyframe index from the workers that hold it', async () => {
    const src = blobUrlManager.acquire('media-a', new Blob(['a']))
    registerKeyframeIndex(src, [0, 2])
    await backgroundPreseek(src, 1)

    blobUrlManager.invalidate('media-a')
    expect(keyframePosts(src).map((post) => post.type)).toEqual(['preseek', 'release_keyframes'])

    // The worker may still have been reading the file for an index of its own.
    createdWorkers[0]!.onmessage?.({
      data: { type: 'keyframes_extracted', src, keyframeTimestamps: [0, 2] },
    } as MessageEvent)
    expect(keyframePosts(src).at(-1)?.type).toBe('release_keyframes')
    expect(getKeyframeTimestamps(src)).toBeUndefined()
  })

  it('sends an index again once a worker dropped it for newer sources', async () => {
    const sources = Array.from({ length: 65 }, (_, index) => `https://media.test/${index}.mkv`)
    for (const src of sources) {
      registerKeyframeIndex(src, [0, 2])
      await activePreviewPreseek({ src, timestamp: 1 })
    }
    expect(keyframePosts(sources[0]!).map((post) => post.type)).toEqual([
      'active_preseek',
      'release_keyframes',
    ])

    await activePreviewPreseek({ src: sources[0]!, timestamp: 3 })
    expect(keyframePosts(sources[0]!).at(-1)?.keyframeTimestamps).toEqual([0, 2])
  })
})

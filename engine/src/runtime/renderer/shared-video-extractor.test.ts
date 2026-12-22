import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  acquireSharedPreviewVideoExtractorPool,
  SharedVideoExtractorPool,
} from './shared-video-extractor'
import { openVideoSource } from './canvas-video-extractor'

const extractorState = vi.hoisted(() => ({
  instances: [] as Array<{
    src: string
    init: ReturnType<typeof vi.fn>
    drawFrame: ReturnType<typeof vi.fn>
    drawFrameWithCapture: ReturnType<typeof vi.fn>
    captureFrame: ReturnType<typeof vi.fn>
    getLastFailureKind: ReturnType<typeof vi.fn>
    getDimensions: ReturnType<typeof vi.fn>
    getDuration: ReturnType<typeof vi.fn>
    prewarmBatch: ReturnType<typeof vi.fn>
    isBatchPrewarmAvailable: ReturnType<typeof vi.fn>
    closeStream: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
  }>,
  opened: [] as Array<{ src: string; input: { dispose: ReturnType<typeof vi.fn> } }>,
}))

vi.mock('./canvas-video-extractor', () => ({
  openVideoSource: vi.fn(async (src: string) => {
    const opened = { src, input: { dispose: vi.fn() } }
    extractorState.opened.push(opened)
    return opened
  }),
  VideoFrameExtractor: Object.assign(
    vi.fn(function VideoFrameExtractorMock(
      this: Record<string, unknown>,
      src: string,
      _id: string,
      options: { openSource?: () => Promise<unknown> } = {},
    ) {
      const instance = {
        src,
        init: vi.fn(async () => (await options.openSource?.()) !== null),
        drawFrame: vi.fn(async () => true),
        drawFrameWithCapture: vi.fn(async () => ({
          success: true,
          capturedFrame: null,
          capturedSourceTime: 0,
        })),
        captureFrame: vi.fn(async () => ({ success: true, frame: null, sourceTime: 0 })),
        getLastFailureKind: vi.fn(() => 'none'),
        getDimensions: vi.fn(() => ({ width: 1920, height: 1080 })),
        getDuration: vi.fn(() => 120),
        prewarmBatch: vi.fn(async () => 1),
        isBatchPrewarmAvailable: vi.fn(() => true),
        closeStream: vi.fn(),
        dispose: vi.fn(),
      }
      extractorState.instances.push(instance)
      Object.assign(this, instance)
    }),
    { FORWARD_JUMP_RESTART_SECONDS: 3 },
  ),
}))

/** The source times each lane was asked for, in the order the lanes opened. */
const timesByLane = () =>
  extractorState.instances.map((instance) => instance.drawFrame.mock.calls.map((call) => call[1]))

/** Draws `[itemId, sourceTime]` reads of one source, all at once, as a frame does. */
async function drawFrameOf(pool: SharedVideoExtractorPool, reads: Array<[string, number]>) {
  pool.beginFrame()
  await Promise.all(
    reads.map(([itemId, time]) =>
      pool
        .getOrCreateItemExtractor(itemId, 'blob:source')
        .drawFrame({} as CanvasRenderingContext2D, time, 0, 0, 1, 1),
    ),
  )
}

describe('SharedVideoExtractorPool', () => {
  beforeEach(() => {
    extractorState.instances = []
    extractorState.opened = []
  })

  it('opens a source once for all its lanes, and closes it with them', async () => {
    const pool = new SharedVideoExtractorPool({ maxLanesPerSource: 3 })
    const ctx = {} as CanvasRenderingContext2D
    const items = ['a', 'b', 'c'].map((id) => pool.getOrCreateItemExtractor(id, 'blob:source'))

    await Promise.all(items.map((item, index) => item.drawFrame(ctx, index * 10, 0, 0, 1, 1)))

    expect(extractorState.instances).toHaveLength(3)
    expect(extractorState.opened).toHaveLength(1)
    for (const id of ['a', 'b', 'c']) pool.releaseItem(id)
    await vi.waitFor(() => expect(extractorState.opened[0]!.input.dispose).toHaveBeenCalledOnce())
  })

  it('closes the stream of a lane nothing has read for a while', async () => {
    vi.useFakeTimers()
    try {
      const pool = new SharedVideoExtractorPool()
      const ctx = {} as CanvasRenderingContext2D
      const item = pool.getOrCreateItemExtractor('item', 'blob:source')

      await item.drawFrame(ctx, 1, 0, 0, 1, 1)
      await vi.advanceTimersByTimeAsync(9_000)
      await item.drawFrame(ctx, 2, 0, 0, 1, 1)
      await vi.advanceTimersByTimeAsync(9_000)
      expect(extractorState.instances[0]!.closeStream).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1_000)
      expect(extractorState.instances[0]!.closeStream).toHaveBeenCalledOnce()
      expect(extractorState.instances[0]!.dispose).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('disposes source lanes after the last item using that source is released', async () => {
    const pool = new SharedVideoExtractorPool({ maxLanesPerSource: 2 })
    const ctx = {} as CanvasRenderingContext2D

    const first = pool.getOrCreateItemExtractor('item-1', 'blob:source')
    const second = pool.getOrCreateItemExtractor('item-2', 'blob:source')

    await first.drawFrame(ctx, 0, 0, 0, 1, 1)
    await second.drawFrame(ctx, 1, 0, 0, 1, 1)

    expect(extractorState.instances).toHaveLength(2)

    pool.releaseItem('item-1')

    expect(extractorState.instances[0]!.dispose).not.toHaveBeenCalled()
    expect(extractorState.instances[1]!.dispose).not.toHaveBeenCalled()

    pool.releaseItem('item-2')

    expect(extractorState.instances[0]!.dispose).toHaveBeenCalledTimes(1)
    expect(extractorState.instances[1]!.dispose).toHaveBeenCalledTimes(1)
  })

  it('reads items showing the same frame from one lane, whichever asks first', async () => {
    const pool = new SharedVideoExtractorPool()
    const ctx = {} as CanvasRenderingContext2D
    const clip = pool.getOrCreateItemExtractor('clip', 'blob:source')
    const blurredCopy = pool.getOrCreateItemExtractor('copy', 'blob:source')

    for (const [first, second, timestamp] of [
      [clip, blurredCopy, 0],
      [clip, blurredCopy, 1],
      [blurredCopy, clip, 2],
    ] as const) {
      await first.drawFrame(ctx, timestamp, 0, 0, 1, 1)
      await second.drawFrame(ctx, timestamp, 0, 0, 1, 1)
    }

    expect(extractorState.instances).toHaveLength(1)
  })

  it('parts items whose frames part, and reunites them', async () => {
    const pool = new SharedVideoExtractorPool()
    const ctx = {} as CanvasRenderingContext2D
    const clip = pool.getOrCreateItemExtractor('clip', 'blob:source')
    const copy = pool.getOrCreateItemExtractor('copy', 'blob:source')
    const timesRead = (instance: number) =>
      extractorState.instances[instance]!.drawFrame.mock.calls.map((call) => call[1])

    for (const [clipTime, copyTime] of [
      [0, 0],
      [1, 8],
      [2, 9],
      [3, 3],
    ] as const) {
      await clip.drawFrame(ctx, clipTime, 0, 0, 1, 1)
      await copy.drawFrame(ctx, copyTime, 0, 0, 1, 1)
    }

    expect(timesRead(0)).toEqual([0, 0, 1, 2, 3, 3])
    expect(timesRead(1)).toEqual([8, 9])
  })

  it('reads on from the lane a finished piece left, at each cut of an export', async () => {
    const pool = new SharedVideoExtractorPool({ purpose: 'export' })

    // A split, a jump within the reach of a lane, one past it, and one back.
    for (const read of [
      ['a', 0],
      ['a', 1],
      ['b', 1.1],
      ['c', 4],
      ['d', 9],
      ['e', 5],
    ] as Array<[string, number]>) {
      await drawFrameOf(pool, [read])
    }

    expect(timesByLane()).toEqual([[0, 1, 1.1, 4, 5], [9]])
  })

  it('leaves the outgoing clip of a transition its lane, whichever side asks first', async () => {
    const pool = new SharedVideoExtractorPool({ purpose: 'export' })

    await drawFrameOf(pool, [['out', 1]])
    await drawFrameOf(pool, [
      ['in', 2],
      ['out', 1.1],
    ])
    await drawFrameOf(pool, [
      ['out', 1.2],
      ['in', 2.1],
    ])
    await drawFrameOf(pool, [['in', 2.2]])
    // The next one reads on from the lane the first clip left.
    await drawFrameOf(pool, [
      ['in', 2.3],
      ['next', 3],
    ])

    expect(timesByLane()).toEqual([
      [1, 1.1, 1.2, 3],
      [2, 2.1, 2.2, 2.3],
    ])
  })

  it('takes the lane unread longest once every lane is open', async () => {
    const pool = new SharedVideoExtractorPool({ purpose: 'export', maxLanesPerSource: 2 })

    for (const [frame, time] of [0, 50, 100, 20].entries()) {
      await drawFrameOf(pool, [[`item-${frame}`, time]])
    }

    expect(timesByLane()).toEqual([
      [0, 100],
      [50, 20],
    ])
  })

  it('keeps each clip its lane as the preview scrubs back and forth over a cut', async () => {
    const pool = new SharedVideoExtractorPool()

    for (const [itemId, time] of [
      ['a', 0.9],
      ['a', 1],
      ['b', 1.1],
      ['b', 1.2],
      ['b', 1.3],
      ['a', 1],
      ['a', 0.9],
      ['a', 1],
      ['b', 1.1],
    ] as Array<[string, number]>) {
      await drawFrameOf(pool, [[itemId, time]])
    }

    expect(timesByLane()).toEqual([
      [0.9, 1, 1, 0.9, 1],
      [1.1, 1.2, 1.3, 1.1],
    ])
  })

  it('reads ahead on a lane of its own, only where none reads on and one is spare', async () => {
    const pool = new SharedVideoExtractorPool({ purpose: 'export', maxLanesPerSource: 2 })
    const readAhead = (itemId: string, time: number) => {
      pool.getOrCreateItemExtractor(itemId, 'blob:source')
      return pool.readAhead(itemId, 'blob:source', time, () => true)
    }
    const timesReadAhead = () =>
      extractorState.instances.map((instance) =>
        instance.captureFrame.mock.calls.map((call) => call[0]),
      )

    await drawFrameOf(pool, [['a', 1]])
    await readAhead('split', 2)
    expect(timesReadAhead()).toEqual([[]])

    await readAhead('far', 30)
    expect(timesReadAhead()).toEqual([[], [30]])
    await drawFrameOf(pool, [['far', 30]])
    expect(timesByLane()).toEqual([[1], [30]])

    await drawFrameOf(pool, [
      ['a', 1.1],
      ['far', 30.1],
    ])
    await readAhead('later', 60)
    expect(timesReadAhead()).toEqual([[], [30]])
  })

  it('opens no source to read ahead past the bound the last frames fill', async () => {
    const pool = new SharedVideoExtractorPool({ purpose: 'export', maxActiveSources: 2 })
    const ctx = {} as CanvasRenderingContext2D
    const shown = ['blob:first', 'blob:second'].map((src, index) =>
      pool.getOrCreateItemExtractor(`item-${index}`, src),
    )
    pool.getOrCreateItemExtractor('next', 'blob:next')

    pool.beginFrame()
    for (const source of shown) await source.drawFrame(ctx, 0, 0, 0, 1, 1)
    await pool.readAhead('next', 'blob:next', 5, () => true)

    expect(extractorState.opened.map(({ src }) => src)).toEqual(['blob:first', 'blob:second'])
  })

  it('restarts the stream a failed read ahead leaves, for the read that reports it', async () => {
    const pool = new SharedVideoExtractorPool({ purpose: 'export' })
    const item = pool.getOrCreateItemExtractor('item', 'blob:source')
    await item.init()
    const [lane] = extractorState.instances
    lane!.captureFrame.mockResolvedValueOnce({ success: false, frame: null, sourceTime: null })

    await pool.readAhead('item', 'blob:source', 5, () => true)

    expect(lane!.closeStream).toHaveBeenCalledOnce()
  })

  it('keeps registered sources allocation-free until one is initialized', async () => {
    const pool = new SharedVideoExtractorPool({ maxActiveSources: 2 })
    const first = pool.getOrCreateItemExtractor('item-1', 'blob:first')
    pool.getOrCreateItemExtractor('item-2', 'blob:second')
    pool.getOrCreateItemExtractor('item-3', 'blob:third')

    expect(extractorState.instances).toHaveLength(0)
    expect(pool.getStats()).toEqual(
      expect.objectContaining({
        registeredBindings: 3,
        sourceStates: 3,
        initializedSources: 0,
        lanes: 0,
        activeOperations: 0,
      }),
    )

    await first.init()

    expect(extractorState.instances).toHaveLength(1)
    expect(extractorState.instances[0]!.src).toBe('blob:first')
    expect(pool.getStats().initializedSources).toBe(1)
  })

  it('evicts least-recently-used decoder lanes beyond the active source bound', async () => {
    const pool = new SharedVideoExtractorPool({ maxActiveSources: 2 })
    const first = pool.getOrCreateItemExtractor('item-1', 'blob:first')
    const second = pool.getOrCreateItemExtractor('item-2', 'blob:second')
    const third = pool.getOrCreateItemExtractor('item-3', 'blob:third')

    await first.init()
    await second.init()
    await third.init()

    expect(extractorState.instances).toHaveLength(3)
    const disposed = extractorState.instances.filter(
      (instance) => instance.dispose.mock.calls.length > 0,
    )
    expect(disposed).toHaveLength(1)
    const wrapperBySource = new Map([
      ['blob:first', first],
      ['blob:second', second],
      ['blob:third', third],
    ])
    expect(wrapperBySource.get(disposed[0]!.src)?.getDuration()).toBe(120)
    expect(wrapperBySource.get(disposed[0]!.src)?.getDimensions()).toEqual({
      width: 1920,
      height: 1080,
    })
    expect(pool.getStats()).toEqual(
      expect.objectContaining({
        initializedSources: 2,
        lanes: 2,
        peakInitializedSources: 2,
        sourceEvictions: 1,
      }),
    )

    const ctx = {} as CanvasRenderingContext2D
    await wrapperBySource.get(disposed[0]!.src)!.drawFrame(ctx, 42.25, 0, 0, 1, 1)
    const reopened = extractorState.instances.findLast(
      (instance) => instance.src === disposed[0]!.src,
    )
    expect(reopened).not.toBe(disposed[0])
    expect(reopened?.drawFrame).toHaveBeenCalledWith(ctx, 42.25, 0, 0, 1, 1, undefined)
    expect(pool.getStats().initializedSources).toBe(2)
    expect(pool.getStats().sourceEvictions).toBe(2)
  })

  it('keeps open every source the last frames read, past the bound', async () => {
    const pool = new SharedVideoExtractorPool({ maxActiveSources: 2 })
    const sources = ['blob:first', 'blob:second', 'blob:third'].map((src, index) =>
      pool.getOrCreateItemExtractor(`item-${index}`, src),
    )
    const ctx = {} as CanvasRenderingContext2D
    const renderFrame = async (frame: number, shown: typeof sources) => {
      pool.beginFrame()
      for (const source of shown) await source.drawFrame(ctx, frame / 30, 0, 0, 1, 1)
    }

    // Drawn in turn, as the preview's tasks are: the bound alone would close
    // and reopen a source on every draw.
    for (let frame = 0; frame < 5; frame++) await renderFrame(frame, sources)
    expect(extractorState.instances).toHaveLength(3)
    expect(pool.getStats()).toEqual(
      expect.objectContaining({ initializedSources: 3, sourceEvictions: 0 }),
    )

    // Once a source leaves the frames, the pool trims back to the bound.
    for (let frame = 5; frame < 8; frame++) await renderFrame(frame, sources.slice(0, 2))
    expect(pool.getStats()).toEqual(
      expect.objectContaining({ initializedSources: 2, sourceEvictions: 1 }),
    )
    expect(
      extractorState.instances.find((instance) => instance.src === 'blob:third')?.dispose,
    ).toHaveBeenCalled()
  })

  it('counts only frames that read, as preview frames superseded before they start do not', async () => {
    const pool = new SharedVideoExtractorPool({ maxActiveSources: 2 })
    const sources = ['blob:first', 'blob:second', 'blob:third'].map((src, index) =>
      pool.getOrCreateItemExtractor(`item-${index}`, src),
    )
    const ctx = {} as CanvasRenderingContext2D

    pool.beginFrame()
    for (const source of sources) await source.drawFrame(ctx, 0, 0, 0, 1, 1)
    for (let superseded = 0; superseded < 3; superseded++) pool.beginFrame()
    pool.beginFrame()
    for (const source of sources) await source.drawFrame(ctx, 1, 0, 0, 1, 1)

    expect(extractorState.instances).toHaveLength(3)
    expect(pool.getStats().sourceEvictions).toBe(0)
  })

  it('keeps open the sources each preview renderer read in its last frames', async () => {
    vi.useFakeTimers()
    try {
      const main = acquireSharedPreviewVideoExtractorPool()
      const scopes = acquireSharedPreviewVideoExtractorPool()
      const ctx = {} as CanvasRenderingContext2D
      const shown = Array.from({ length: 7 }, (_, index) =>
        main.pool.getOrCreateItemExtractor(`item-${index}`, `blob:source-${index}`),
      )

      // The scopes' frames fall between the main renderer's, and read less.
      for (let frame = 0; frame < 4; frame++) {
        main.pool.beginFrame()
        for (const source of shown) await source.drawFrame(ctx, frame / 30, 0, 0, 1, 1)
        scopes.pool.beginFrame()
        await shown[0]!.drawFrame(ctx, frame / 30, 0, 0, 1, 1)
      }

      expect(extractorState.instances).toHaveLength(7)
      expect(main.pool.getStats().sourceEvictions).toBe(0)
      shown.forEach((_, index) => main.pool.releaseItem(`item-${index}`))
      scopes.release()
      main.release()
      await vi.runAllTimersAsync()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shares preview bindings across renderer leases, and keeps them a moment past the last', async () => {
    vi.useFakeTimers()
    try {
      const firstLease = acquireSharedPreviewVideoExtractorPool()
      const secondLease = acquireSharedPreviewVideoExtractorPool()
      const first = firstLease.pool.getOrCreateItemExtractor('item-1', 'blob:shared')
      const second = secondLease.pool.getOrCreateItemExtractor('item-1', 'blob:shared')

      expect(first).toBe(second)
      expect(extractorState.instances).toHaveLength(0)

      await first.init()
      expect(extractorState.instances).toHaveLength(1)

      firstLease.pool.releaseItem('item-1', 'blob:shared')
      firstLease.release()
      secondLease.pool.releaseItem('item-1', 'blob:shared')
      secondLease.release()
      expect(extractorState.instances[0]!.dispose).not.toHaveBeenCalled()

      // A renderer rebuilt straight away, as an edit rebuilds them, reads on from the same lane.
      const rebuilt = acquireSharedPreviewVideoExtractorPool()
      await rebuilt.pool
        .getOrCreateItemExtractor('item-1', 'blob:shared')
        .drawFrame({} as CanvasRenderingContext2D, 1, 0, 0, 1, 1)
      expect(extractorState.instances).toHaveLength(1)

      rebuilt.pool.releaseItem('item-1', 'blob:shared')
      rebuilt.release()
      await vi.advanceTimersByTimeAsync(2000)
      expect(extractorState.instances[0]!.dispose).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens a source again for a renderer rebuilt straight after its open failed', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(openVideoSource).mockResolvedValueOnce(null)
      const lease = acquireSharedPreviewVideoExtractorPool()
      expect(await lease.pool.getOrCreateItemExtractor('item-1', 'blob:flaky').init()).toBe(false)
      lease.pool.releaseItem('item-1', 'blob:flaky')
      lease.release()

      const rebuilt = acquireSharedPreviewVideoExtractorPool()
      expect(await rebuilt.pool.getOrCreateItemExtractor('item-1', 'blob:flaky').init()).toBe(true)

      rebuilt.pool.releaseItem('item-1', 'blob:flaky')
      rebuilt.release()
      await vi.runAllTimersAsync()
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens a failed source again a while later, waiting longer after each failure', async () => {
    vi.useFakeTimers()
    try {
      const opens = vi.mocked(openVideoSource)
      opens.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null)
      const attempts = () => opens.mock.calls.filter(([src]) => src === 'blob:failing').length
      const pool = new SharedVideoExtractorPool({ openRetryMs: 1000 })
      const recovered = vi.fn()
      pool.onSourceRecovered(recovered)
      const item = pool.getOrCreateItemExtractor('item', 'blob:failing')

      expect(await item.init()).toBe(false)
      // Asked again before the retry, it answers without opening.
      expect(await item.init()).toBe(false)
      await vi.advanceTimersByTimeAsync(999)
      expect(attempts()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempts()).toBe(2)
      await vi.advanceTimersByTimeAsync(1999)
      expect(attempts()).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempts()).toBe(3)
      expect(recovered).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(4000)
      expect(attempts()).toBe(4)
      expect(recovered).toHaveBeenCalledExactlyOnceWith('blob:failing')
      expect(await item.init()).toBe(true)
      pool.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops opening a failed source again once it is released, or the pool disposed', async () => {
    vi.useFakeTimers()
    try {
      const opens = vi.mocked(openVideoSource)
      opens.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null)
      const attempts = (src: string) => opens.mock.calls.filter((call) => call[0] === src).length
      const pool = new SharedVideoExtractorPool({ openRetryMs: 1000, idleSourceGraceMs: 5000 })
      await pool.getOrCreateItemExtractor('released', 'blob:released').init()
      await pool.getOrCreateItemExtractor('kept', 'blob:kept').init()

      pool.releaseItem('released')
      await vi.advanceTimersByTimeAsync(1000)
      expect(attempts('blob:released')).toBe(1)
      expect(attempts('blob:kept')).toBe(2)

      pool.dispose()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(attempts('blob:kept')).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

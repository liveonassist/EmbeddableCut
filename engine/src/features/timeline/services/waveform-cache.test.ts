// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const getLevelMock = vi.fn()
const deleteMock = vi.fn()
const getCachedRangeMock = vi.fn()
const saveRangeMock = vi.fn()

vi.mock('./waveform-opfs-storage', () => ({
  chooseLevelForZoom: vi.fn(() => 0),
  WAVEFORM_LEVELS: [500, 100, 25, 10],
  waveformOPFSStorage: {
    getLevel: getLevelMock,
    getCachedRange: getCachedRangeMock,
    saveRange: saveRangeMock,
    delete: deleteMock,
  },
}))

vi.mock('@/infrastructure/storage', () => ({
  getWaveform: vi.fn(async () => undefined),
  getWaveformRecord: vi.fn(async () => undefined),
  getWaveformMeta: vi.fn(async () => undefined),
  getWaveformBins: vi.fn(async () => []),
  saveWaveformBin: vi.fn(async () => undefined),
  saveWaveformMeta: vi.fn(async () => undefined),
  deleteWaveform: vi.fn(async () => undefined),
}))

class FakeWorker extends EventTarget {
  static all: FakeWorker[] = []
  readonly posted: Array<{ type: string; requestId: string; startTimeSec?: number }> = []
  terminated = false

  constructor() {
    super()
    FakeWorker.all.push(this)
  }

  postMessage(message: FakeWorker['posted'][number]) {
    this.posted.push(message)
  }

  terminate() {
    this.terminated = true
  }

  reply(requestId: string, message: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent('message', { data: { requestId, ...message } }))
  }

  complete(requestId: string) {
    this.reply(requestId, {
      type: 'init',
      duration: 1,
      channels: 1,
      stereo: false,
      totalSamples: 2,
    })
    this.reply(requestId, { type: 'chunk', startIndex: 0, peaks: new Float32Array([0.5, 1]) })
    this.reply(requestId, { type: 'complete', maxPeak: 1 })
  }

  requests() {
    return this.posted.filter((message) => message.type === 'generate')
  }

  aborted() {
    return this.posted.filter((message) => message.type === 'abort').map((m) => m.requestId)
  }
}

describe('waveformCache', () => {
  beforeEach(() => {
    getLevelMock.mockReset()
    getCachedRangeMock.mockReset()
    getCachedRangeMock.mockResolvedValue(null)
    saveRangeMock.mockReset()
    saveRangeMock.mockResolvedValue(undefined)
    deleteMock.mockReset()
  })

  afterEach(async () => {
    const { waveformCache } = await import('./waveform-cache')
    waveformCache.clearAll()
  })

  it('preserves stereo channel metadata when loading from OPFS', async () => {
    getLevelMock.mockResolvedValue({
      sampleRate: 500,
      peaks: new Float32Array([0.8, 0.2, 1.0, 0.3]),
      channels: 2,
    })

    const { waveformCache } = await import('./waveform-cache')
    const waveform = await waveformCache.getWaveform('media-stereo', 'blob:unused')

    expect(waveform.channels).toBe(2)
    expect(waveform.stereo).toBe(true)
    expect(waveform.duration).toBeCloseTo(0.004, 6)
    expect(waveform.peaks[0]).toBeCloseTo(0.8, 6)
    expect(waveform.peaks[1]).toBeCloseTo(0.2, 6)
    expect(waveform.peaks[2]).toBeCloseTo(1, 6)
    expect(waveform.peaks[3]).toBeCloseTo(0.3, 6)
  })

  it('loads persisted waveform data without requiring a blob URL', async () => {
    getLevelMock.mockResolvedValue({
      sampleRate: 500,
      peaks: new Float32Array([0.5, 0.25]),
      channels: 1,
    })

    const { waveformCache } = await import('./waveform-cache')
    const waveform = await waveformCache.getCachedWaveform('media-cached')

    expect(waveform).not.toBeNull()
    expect(waveform?.duration).toBeCloseTo(0.004, 6)
    expect(waveform?.peaks[0]).toBeCloseTo(0.5, 6)
    expect(waveform?.peaks[1]).toBeCloseTo(0.25, 6)
  })

  it('hydrates visible waveform ranges from the range cache before decoding', async () => {
    getCachedRangeMock.mockResolvedValue({
      duration: 120,
      channels: 1,
      sampleRate: 100,
      startSample: 100,
      peaks: new Float32Array(12000),
    })

    const { waveformCache } = await import('./waveform-cache')
    const waveform = await waveformCache.prepareVisibleWaveformRange(
      'media-range',
      'blob:unused',
      1,
      3,
      300,
    )

    expect(getCachedRangeMock).toHaveBeenCalledWith('media-range', 100, 1, 3)
    expect(waveform?.sampleRate).toBe(100)
    expect(waveform?.isComplete).toBe(false)
    expect(waveform?.duration).toBe(120)
  })

  it('finishes released generations after visible ones, most recently released first', async () => {
    getLevelMock.mockResolvedValue(null)
    const { waveformCache } = await import('./waveform-cache')
    const started: string[] = []
    const finish = new Map<string, () => void>()
    vi.spyOn(
      waveformCache as unknown as { generateWaveform: (mediaId: string) => Promise<unknown> },
      'generateWaveform',
    ).mockImplementation(
      (mediaId) =>
        new Promise((resolve) => {
          started.push(mediaId)
          finish.set(mediaId, () => resolve({ isComplete: true }))
        }),
    )
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    const requests = ['running', 'passed-1', 'passed-2', 'visible'].map((mediaId) =>
      waveformCache.getWaveform(mediaId, `blob:${mediaId}`),
    )
    await settle()
    expect(started).toEqual(['running'])

    // Scrolling past releases them; the running decode carries on.
    for (const mediaId of ['running', 'passed-1', 'passed-2']) waveformCache.release(mediaId)

    for (const mediaId of ['running', 'visible', 'passed-2', 'passed-1']) {
      finish.get(mediaId)?.()
      await settle()
    }
    expect(started).toEqual(['running', 'visible', 'passed-2', 'passed-1'])
    await expect(Promise.all(requests)).resolves.toHaveLength(4)
  })

  describe('worker requests', () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('read whole')
    })

    beforeEach(() => {
      vi.useFakeTimers()
      vi.stubGlobal('Worker', FakeWorker)
      vi.stubGlobal('fetch', fetchMock)
      fetchMock.mockClear()
      getLevelMock.mockResolvedValue(null)
      vi.restoreAllMocks()
      FakeWorker.all = []
    })

    afterEach(async () => {
      const { waveformCache } = await import('./waveform-cache')
      waveformCache.dispose()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })

    /** Asks for a long clip's range and another clip's full waveform, both on one worker. */
    async function startRangeAndFull() {
      const { waveformCache } = await import('./waveform-cache')
      const range = waveformCache.prepareVisibleWaveformRange('long', 'blob:long', 0, 14_400, 1)
      const full = waveformCache.getWaveform('other', 'blob:other')
      const fullSettled = vi.fn()
      full.then(fullSettled, fullSettled)
      await vi.advanceTimersByTimeAsync(0)
      const worker = FakeWorker.all[0]!
      const idOf = (kind: 'range' | 'full') =>
        worker.requests().find((m) => (m.startTimeSec !== undefined) === (kind === 'range'))!
          .requestId
      return { range, full, fullSettled, worker, rangeId: idOf('range'), fullId: idOf('full') }
    }

    it('lets a decode that keeps advancing run however long it takes', async () => {
      const { range, full, worker, rangeId, fullId } = await startRangeAndFull()

      for (let elapsed = 0; elapsed < 200_000; elapsed += 20_000) {
        await vi.advanceTimersByTimeAsync(20_000)
        worker.reply(rangeId, { type: 'alive' })
        worker.reply(fullId, { type: 'alive' })
      }
      worker.complete(rangeId)
      worker.complete(fullId)

      expect((await range)?.peaks).toEqual(new Float32Array([0.5, 1]))
      expect((await full).isComplete).toBe(true)
      expect(worker.terminated).toBe(false)
    })

    it('cancels only the stalled request while the worker still answers another', async () => {
      const { range, full, worker, rangeId, fullId } = await startRangeAndFull()

      for (let elapsed = 0; elapsed < 40_000; elapsed += 10_000) {
        await vi.advanceTimersByTimeAsync(10_000)
        worker.reply(fullId, { type: 'alive' })
      }

      await expect(range).resolves.toBeNull()
      expect(worker.aborted()).toEqual([rangeId])
      expect(worker.terminated).toBe(false)

      worker.complete(fullId)
      expect((await full).isComplete).toBe(true)
    })

    it('rejects every request at once when the worker stops answering, without reading files whole', async () => {
      const { range, full, fullSettled, worker, rangeId, fullId } = await startRangeAndFull()
      worker.reply(rangeId, { type: 'alive' })
      await vi.advanceTimersByTimeAsync(10_000)
      worker.reply(fullId, { type: 'alive' })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(fullSettled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(10_000)

      await expect(range).resolves.toBeNull()
      await expect(full).rejects.toThrow('Worker timeout')
      expect(worker.terminated).toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()

      const { waveformCache } = await import('./waveform-cache')
      const retry = waveformCache.getWaveform('other', 'blob:other')
      await vi.advanceTimersByTimeAsync(0)
      const fresh = FakeWorker.all[1]!
      fresh.complete(fresh.requests()[0]!.requestId)
      expect((await retry).isComplete).toBe(true)
    })

    it('decodes on the main thread only small local files the worker cannot', async () => {
      const { registerObjectUrl, registerRemoteUrl, clearObjectUrlRegistry, unregisterRemoteUrl } =
        await import('@/infrastructure/browser/object-url-registry')
      const { waveformCache } = await import('./waveform-cache')
      registerObjectUrl('blob:small', { size: 1024 } as Blob)
      registerObjectUrl('blob:large', { size: 1024 ** 3 } as Blob)
      registerRemoteUrl('https://media.test/a.mp4', { remote: { cacheKey: 'a' }, duration: 60 })

      for (const url of ['blob:small', 'blob:large', 'https://media.test/a.mp4']) {
        const failed = expect(waveformCache.getWaveform(url, url)).rejects.toThrow(
          url === 'blob:small' ? 'read whole' : 'cannot decode',
        )
        await vi.advanceTimersByTimeAsync(0)
        const worker = FakeWorker.all[0]!
        worker.reply(worker.requests().at(-1)!.requestId, {
          type: 'error',
          error: 'cannot decode',
        })
        await failed
      }
      expect(fetchMock.mock.calls).toEqual([['blob:small', expect.anything()]])

      clearObjectUrlRegistry()
      unregisterRemoteUrl('https://media.test/a.mp4')
    })

    it('stops decoding a range once every caller waiting for it has aborted', async () => {
      const { waveformCache } = await import('./waveform-cache')
      const callers = [new AbortController(), new AbortController()]
      const ranges = callers.map(({ signal }) =>
        waveformCache.prepareVisibleWaveformRange(
          'long',
          'blob:long',
          0,
          600,
          1,
          undefined,
          signal,
        ),
      )
      await vi.advanceTimersByTimeAsync(0)
      const worker = FakeWorker.all[0]!
      expect(worker.requests()).toHaveLength(1)

      callers[0]!.abort()
      expect(worker.aborted()).toEqual([])
      callers[1]!.abort()
      expect(worker.aborted()).toEqual([worker.requests()[0]!.requestId])
      await expect(Promise.all(ranges)).resolves.toEqual([null, null])

      void waveformCache.prepareVisibleWaveformRange('long', 'blob:long', 0, 600, 1)
      await vi.advanceTimersByTimeAsync(0)
      expect(worker.requests()).toHaveLength(2)
    })
  })
})

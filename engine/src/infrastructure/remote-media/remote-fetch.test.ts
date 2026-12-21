// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  REMOTE_BLOCK_SIZE,
  cacheKeyForUrl,
  createRemoteFetch as createRemoteFetchFor,
  type RemoteRequestMetadata,
  seedRemoteMediaCache,
  setRemoteMediaCacheBudget,
  setRemoteUrlHooks,
} from './remote-fetch'
import { NetworkScheduler, getNetworkScheduler, setNetworkScheduler } from './network-scheduler'

const createRemoteFetch = (metadata: RemoteRequestMetadata) =>
  createRemoteFetchFor(metadata, { purpose: 'export' })

const FILE_SIZE = REMOTE_BLOCK_SIZE * 3 + 1234
const file = new Uint8Array(FILE_SIZE).map((_, i) => i % 251)

class MemoryCache {
  readonly entries = new Map<string, Response>()
  async match(request: string | Request) {
    return this.entries.get(typeof request === 'string' ? request : request.url)?.clone()
  }
  async put(url: string, response: Response) {
    this.entries.set(url, response)
  }
  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url))
  }
  async delete(request: Request) {
    return this.entries.delete(request.url)
  }
}

let cache: MemoryCache
let requests: Array<{ url: string; range: string | null; auth: string | null }>
let refuse: Set<string>

function serve(input: RequestInfo | URL, init?: RequestInit, ranges = true): Response {
  const url = String(input)
  const headers = new Headers(init?.headers)
  requests.push({ url, range: headers.get('Range'), auth: headers.get('Authorization') })
  if (refuse.has(url)) return new Response(null, { status: 403 })
  const match = ranges ? /^bytes=(\d+)-(\d*)$/.exec(headers.get('Range') ?? '') : null
  if (!match) return new Response(file.slice(), { status: 200 })
  const start = Number(match[1])
  const end = Math.min(match[2] ? Number(match[2]) : FILE_SIZE - 1, FILE_SIZE - 1)
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: { 'Content-Range': `bytes ${start}-${end}/${FILE_SIZE}` },
  })
}

beforeEach(() => {
  cache = new MemoryCache()
  requests = []
  refuse = new Set()
  vi.stubGlobal('caches', { open: async () => cache, delete: async () => true })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => serve(input, init)),
  )
})

afterEach(() => {
  setNetworkScheduler(null)
  setRemoteUrlHooks(null)
  setRemoteMediaCacheBudget(2 * 1024 ** 3)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// toEqual walks a megabyte of bytes for seconds; this compares them directly.
function sameBytes(actual: Uint8Array, expected: Uint8Array): boolean {
  return actual.length === expected.length && actual.every((byte, i) => byte === expected[i])
}

async function read(remoteFetch: typeof fetch, url: string, start: number, end: number) {
  const response = await remoteFetch(url, { headers: { Range: `bytes=${start}-${end}` } })
  return { response, bytes: new Uint8Array(await response.arrayBuffer()) }
}

describe('remote media fetch', () => {
  it('answers a range from whole blocks and serves repeats from the cache', async () => {
    const remoteFetch = createRemoteFetch({ cacheKey: 'clip' })
    const start = REMOTE_BLOCK_SIZE - 10
    const end = REMOTE_BLOCK_SIZE * 2 + 10

    const first = await read(remoteFetch, 'https://cdn.test/clip.mp4', start, end)
    expect(first.response.status).toBe(206)
    expect(first.response.headers.get('Content-Range')).toBe(`bytes ${start}-${end}/${FILE_SIZE}`)
    expect(sameBytes(first.bytes, file.slice(start, end + 1))).toBe(true)
    // The first block tells the size; the rest of the range comes as one aligned run.
    const runs = [
      `bytes=0-${REMOTE_BLOCK_SIZE - 1}`,
      `bytes=${REMOTE_BLOCK_SIZE}-${REMOTE_BLOCK_SIZE * 3 - 1}`,
    ]
    expect(requests.map((r) => r.range)).toEqual(runs)

    const second = await read(remoteFetch, 'https://cdn.test/clip.mp4', start + 5, end - 5)
    expect(sameBytes(second.bytes, file.slice(start + 5, end - 4))).toBe(true)
    expect(requests.map((r) => r.range)).toEqual(runs)
  })

  it('keeps cache hits when a signed URL is renewed', async () => {
    const key = cacheKeyForUrl('https://cdn.test/clip.mp4?sig=one')
    await read(createRemoteFetch({ cacheKey: key }), 'https://cdn.test/clip.mp4?sig=one', 0, 99)

    const renewed = createRemoteFetch({
      cacheKey: cacheKeyForUrl('https://cdn.test/clip.mp4?sig=two'),
    })
    const { bytes } = await read(renewed, 'https://cdn.test/clip.mp4?sig=two', 0, 99)

    expect(bytes).toEqual(file.slice(0, 100))
    expect(requests).toHaveLength(1)
  })

  it('reads the last block of a file to its end', async () => {
    const remoteFetch = createRemoteFetch({ cacheKey: 'clip' })
    const { bytes, response } = await read(
      remoteFetch,
      'https://cdn.test/clip.mp4',
      FILE_SIZE - 100,
      FILE_SIZE + 500,
    )

    expect(bytes).toEqual(file.slice(FILE_SIZE - 100))
    expect(response.headers.get('Content-Range')).toBe(
      `bytes ${FILE_SIZE - 100}-${FILE_SIZE - 1}/${FILE_SIZE}`,
    )
  })

  it('sends the host headers, follows the current URL, and renews once on refusal', async () => {
    refuse.add('https://cdn.test/old.mp4')
    const renew = vi.fn(async () => 'https://cdn.test/new.mp4')
    setRemoteUrlHooks({ currentUrl: () => 'https://cdn.test/old.mp4', renew })
    const remoteFetch = createRemoteFetch({
      cacheKey: 'clip',
      headers: { Authorization: 'Bearer t' },
    })

    const { bytes } = await read(remoteFetch, 'https://cdn.test/stale.mp4', 0, 9)

    expect(bytes).toEqual(file.slice(0, 10))
    expect(renew).toHaveBeenCalledOnce()
    expect(requests.map((r) => [r.url, r.auth])).toEqual([
      ['https://cdn.test/old.mp4', 'Bearer t'],
      ['https://cdn.test/new.mp4', 'Bearer t'],
    ])
  })

  it('reads the files an asset references where they are, each cached apart', async () => {
    const renew = vi.fn(async () => 'https://cdn2.test/vod/master.m3u8?sig=new')
    setRemoteUrlHooks({ currentUrl: () => 'https://cdn.test/vod/master.m3u8?sig=old', renew })
    const remoteFetch = createRemoteFetch({ cacheKey: 'stream' })

    await read(remoteFetch, 'https://cdn.test/vod/master.m3u8?sig=old', 0, 9)
    await read(remoteFetch, 'https://cdn.test/vod/720p/1.ts', 0, 9)
    await read(remoteFetch, 'https://cdn.test/vod/720p/2.ts', 0, 9)
    await read(remoteFetch, 'https://cdn.test/vod/720p/1.ts', 0, 9)
    refuse.add('https://cdn.test/vod/720p/3.ts?t=1')
    await read(remoteFetch, 'https://cdn.test/vod/720p/3.ts?t=1', 0, 9)

    expect(requests.map((r) => r.url)).toEqual([
      'https://cdn.test/vod/master.m3u8?sig=old',
      'https://cdn.test/vod/720p/1.ts',
      'https://cdn.test/vod/720p/2.ts',
      'https://cdn.test/vod/720p/3.ts?t=1',
      'https://cdn2.test/vod/720p/3.ts?t=1',
    ])
    // Playlists are never cached, as a live one grows.
    expect([...cache.entries.keys()].filter((url) => url.endsWith('/0'))).toEqual([
      `https://embeddablecut.invalid/remote-media/${encodeURIComponent('stream/720p/1.ts')}/0`,
      `https://embeddablecut.invalid/remote-media/${encodeURIComponent('stream/720p/2.ts')}/0`,
      `https://embeddablecut.invalid/remote-media/${encodeURIComponent('stream/720p/3.ts')}/0`,
    ])
  })

  it('serves an asset seeded from local bytes without fetching it', async () => {
    await seedRemoteMediaCache('upload', new Blob([file]))

    const { bytes } = await read(
      createRemoteFetch({ cacheKey: 'upload' }),
      'https://cdn.test/u.mp4',
      5,
      FILE_SIZE - 1,
    )

    expect(sameBytes(bytes, file.slice(5))).toBe(true)
    expect(requests).toHaveLength(0)
  })

  it('passes a server without range support through uncached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => serve(input, init, false)),
    )
    const remoteFetch = createRemoteFetch({ cacheKey: 'clip' })

    const { response, bytes } = await read(remoteFetch, 'https://cdn.test/clip.mp4', 0, 9)

    expect(response.status).toBe(200)
    expect(bytes).toHaveLength(FILE_SIZE)
    expect([...cache.entries.keys()].some((url) => url.endsWith('/0'))).toBe(false)
  })

  it('evicts the least recently used asset past the budget', async () => {
    const start = Date.now() + 3_600_000
    vi.useFakeTimers({ toFake: ['Date'] })
    setRemoteMediaCacheBudget(REMOTE_BLOCK_SIZE * 1.5)
    vi.setSystemTime(start)
    // Use is recorded once a run's blocks are stored, just after the reader has them.
    const used = (key: string) =>
      vi.waitFor(() =>
        expect(cache.entries.has(`https://embeddablecut.invalid/remote-media/${key}/usage`)).toBe(
          true,
        ),
      )
    await read(createRemoteFetch({ cacheKey: 'old' }), 'https://cdn.test/old.mp4', 0, 9)
    await used('old')
    vi.setSystemTime(start + 60_000)
    await read(createRemoteFetch({ cacheKey: 'new' }), 'https://cdn.test/new.mp4', 0, 9)

    await vi.waitFor(() => {
      const blocks = [...cache.entries.keys()].filter((url) => url.endsWith('/0'))
      expect(blocks).toEqual(['https://embeddablecut.invalid/remote-media/new/0'])
    })
  })

  it('counts a read served from the cache as use', async () => {
    const start = Date.now() + 2 * 3_600_000
    vi.useFakeTimers({ toFake: ['Date'] })
    setRemoteMediaCacheBudget(REMOTE_BLOCK_SIZE * 2.5)
    const readAt = async (minute: number, key: string) => {
      const now = start + minute * 60_000
      vi.setSystemTime(now)
      await read(createRemoteFetch({ cacheKey: key }), `https://cdn.test/${key}.mp4`, 0, 9)
      await vi.waitFor(async () => {
        const usage = await cache.match(`https://embeddablecut.invalid/remote-media/${key}/usage`)
        expect(await usage?.json()).toMatchObject({ lastUsed: now })
      })
    }
    await readAt(0, 'reused')
    await readAt(1, 'once')
    await readAt(2, 'reused')
    expect(requests).toHaveLength(2)
    await readAt(3, 'latest')

    await vi.waitFor(() => {
      const blocks = [...cache.entries.keys()].filter((url) => url.endsWith('/0'))
      expect(blocks).toEqual([
        'https://embeddablecut.invalid/remote-media/reused/0',
        'https://embeddablecut.invalid/remote-media/latest/0',
      ])
    })
  })

  it('drops only the oldest blocks of an asset larger than the budget, after other assets', async () => {
    const start = Date.now() + 3 * 3_600_000
    vi.useFakeTimers({ toFake: ['Date'] })
    setRemoteMediaCacheBudget(REMOTE_BLOCK_SIZE * 2.5)
    vi.setSystemTime(start)
    await read(createRemoteFetch({ cacheKey: 'other' }), 'https://cdn.test/other.mp4', 0, 9)
    const remoteFetch = createRemoteFetch({ cacheKey: 'large' })
    await read(remoteFetch, 'https://cdn.test/large.mp4', 0, 9)
    vi.setSystemTime(start + 60_000)
    await read(remoteFetch, 'https://cdn.test/large.mp4', 0, FILE_SIZE - 1)

    await vi.waitFor(() => {
      const blocks = [...cache.entries.keys()].filter((url) => /\/\d+$/.test(url))
      expect(blocks).toEqual(
        [1, 2, 3].map((i) => `https://embeddablecut.invalid/remote-media/large/${i}`),
      )
    })
  })

  it('stops fetching when the reader cancels an open-ended read', async () => {
    const remoteFetch = createRemoteFetch({ cacheKey: 'clip' })
    const response = await remoteFetch('https://cdn.test/clip.mp4', {
      headers: { Range: 'bytes=0-' },
    })
    const reader = response.body!.getReader()
    await reader.read()
    await reader.cancel()

    expect(response.headers.get('Content-Range')).toBe(`bytes 0-${FILE_SIZE - 1}/${FILE_SIZE}`)
    expect(requests.map((r) => r.range)).toEqual([`bytes=0-${REMOTE_BLOCK_SIZE - 1}`])
  })

  it('fetches no block the reader never asked for', async () => {
    const remoteFetch = createRemoteFetch({ cacheKey: 'clip' })
    const response = await remoteFetch('https://cdn.test/clip.mp4', {
      headers: { Range: 'bytes=0-' },
    })
    // As mediabunny reads an open-ended range: up to its prefetch target,
    // then it stops reading and cancels. Taking a block isn't asking for the next.
    const reader = response.body!.getReader()
    await reader.read()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await reader.cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(requests.map((r) => r.range)).toEqual([`bytes=0-${REMOTE_BLOCK_SIZE - 1}`])
  })

  it('keeps a run in flight when its reader aborts, so nobody fetches it again', async () => {
    let releaseRun!: () => void
    const runHeld = new Promise<void>((resolve) => (releaseRun = resolve))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = serve(input, init)
        if (requests.length > 1) {
          await runHeld
          init?.signal?.throwIfAborted()
        }
        return response
      }),
    )
    const remoteFetch = createRemoteFetch({ cacheKey: 'clip' })
    const controller = new AbortController()
    const response = await remoteFetch('https://cdn.test/clip.mp4', {
      headers: { Range: 'bytes=0-' },
      signal: controller.signal,
    })
    const reader = response.body!.getReader()
    await reader.read()
    const ahead = reader.read()
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    // As mediabunny does once it has its bytes, while the stream reads ahead.
    controller.abort()
    releaseRun()
    await ahead
    await reader.cancel()

    const { bytes } = await read(remoteFetch, 'https://cdn.test/clip.mp4', 0, FILE_SIZE - 1)
    expect(sameBytes(bytes, file)).toBe(true)
    expect(requests).toHaveLength(2)
  })

  it('fails a read whose server goes away mid-file, rather than asking again', async () => {
    const remoteFetch = createRemoteFetch({ cacheKey: 'clip' })
    await read(remoteFetch, 'https://cdn.test/clip.mp4', 0, 9)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        requests.push({ url: 'down', range: null, auth: null })
        throw new TypeError('Failed to fetch')
      }),
    )

    const response = await remoteFetch('https://cdn.test/clip.mp4', {
      headers: { Range: `bytes=${REMOTE_BLOCK_SIZE}-` },
    })
    await expect(response.arrayBuffer()).rejects.toThrow('Failed to fetch')
    expect(requests.filter((r) => r.url === 'down')).toHaveLength(1)
  })

  describe('streaming a long file', () => {
    const BLOCKS = 20
    let runs: string[]
    let signals: Map<string, AbortSignal>
    /** Blocks the server sends only once their promise resolves. */
    let held: Map<number, Promise<void>>
    let failFrom: number

    beforeEach(() => {
      runs = []
      signals = new Map()
      held = new Map()
      failFrom = Infinity
      const size = BLOCKS * REMOTE_BLOCK_SIZE
      cache.entries.set(
        'https://embeddablecut.invalid/remote-media/clip/size',
        new Response(String(size)),
      )
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range')!)!
          let block = Number(range[1]) / REMOTE_BLOCK_SIZE
          const end = (Number(range[2]) + 1) / REMOTE_BLOCK_SIZE
          runs.push(`${block}-${end - 1}`)
          signals.set(runs.at(-1)!, init!.signal!)
          if (block >= failFrom) throw new TypeError('Failed to fetch')
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              await held.get(block)
              controller.enqueue(new Uint8Array(REMOTE_BLOCK_SIZE))
              if (++block === end) controller.close()
            },
          })
          return new Response(body, { status: 206 })
        }),
      )
    })

    const hold = (block: number): (() => void) => {
      let arrive!: () => void
      held.set(block, new Promise<void>((resolve) => (arrive = resolve)))
      return arrive
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
    /** A link that never has room for a background read beside the export's own. */
    const useNarrowLink = () =>
      setNetworkScheduler(new NetworkScheduler({ bandwidth: REMOTE_BLOCK_SIZE / 2, now: () => 0 }))

    async function openStream(signal?: AbortSignal) {
      const response = await createRemoteFetch({ cacheKey: 'clip' })('https://cdn.test/clip.mp4', {
        headers: { Range: 'bytes=0-' },
        signal,
      })
      const reader = response.body!.getReader()
      const take = async (blocks: number) => {
        for (let i = 0; i < blocks; i++) expect((await reader.read()).done).toBe(false)
      }
      return { reader, take }
    }

    it('fetches one run ahead while the blocks before it still arrive', async () => {
      const arrive = hold(11)
      const { reader, take } = await openStream()

      await take(11)
      await vi.waitFor(() => expect(runs).toEqual(['0-3', '4-7', '8-11', '12-15']))
      const last = reader.read()
      await settle()
      expect(runs).toHaveLength(4)

      arrive()
      await last
      await take(1)
      await vi.waitFor(() => expect(runs.slice(4)).toEqual(['16-19']))
      await take(7)
      expect((await reader.read()).done).toBe(true)
      expect(runs).toHaveLength(5)
    })

    it('fetches no run ahead for a reader that stops nine blocks in', async () => {
      // As far as mediabunny reads ahead of a seek.
      const { reader, take } = await openStream()
      for (let i = 0; i < 9; i++) {
        await take(1)
        await settle()
      }
      await reader.cancel()
      await settle()

      expect(runs).toEqual(['0-3', '4-7', '8-11'])
    })

    it('gives the link to another read before a run nobody has reached', async () => {
      // Room for two: the reader's own run and one more.
      setNetworkScheduler(new NetworkScheduler({ bandwidth: REMOTE_BLOCK_SIZE, now: () => 0 }))
      const arrive = [hold(11), hold(12)]
      const { reader, take } = await openStream()
      await take(11)
      await vi.waitFor(() => expect(signals.has('12-15')).toBe(true))

      await getNetworkScheduler().admit({ read: { purpose: 'import' } })

      expect(signals.get('12-15')!.aborted).toBe(true)
      expect(signals.get('8-11')!.aborted).toBe(false)
      for (const release of arrive) release()
      await reader.cancel()
    })

    it.each(['cancels', 'aborts'])(
      'drops a run ahead still waiting when its reader %s',
      async (how) => {
        useNarrowLink()
        const arrive = hold(11)
        const controller = new AbortController()
        const { reader, take } = await openStream(controller.signal)
        await take(11)
        expect(getNetworkScheduler().stats().reads.background.waiting).toBe(1)

        if (how === 'cancels') await reader.cancel()
        else controller.abort()
        arrive()
        await settle()

        expect(runs).toEqual(['0-3', '4-7', '8-11'])
        expect(getNetworkScheduler().stats().reads.background).toEqual({ active: 0, waiting: 0 })
      },
    )

    it('fetches each block once when it catches up with a run still waiting for the link', async () => {
      useNarrowLink()
      const { reader, take } = await openStream()
      await take(BLOCKS)

      expect((await reader.read()).done).toBe(true)
      expect(runs).toEqual(['0-3', '4-7', '8-11', '12-15', '16-19'])
    })

    it('fetches each block once for two readers streaming side by side', async () => {
      const streams = await Promise.all([openStream(), openStream()])
      await Promise.all(streams.map(({ take }) => take(BLOCKS)))

      const fetched = runs.flatMap((run) => {
        const [from, to] = run.split('-').map(Number)
        return Array.from({ length: to! - from! + 1 }, (_, i) => from! + i)
      })
      expect(fetched.sort((a, b) => a - b)).toEqual(Array.from({ length: BLOCKS }, (_, i) => i))
    })

    it('reports a failed run ahead only to a reader that reaches it', async () => {
      failFrom = 12
      const { reader, take } = await openStream()
      await take(10)
      await vi.waitFor(() => expect(runs).toContain('12-15'))

      await take(2)
      await expect(reader.read()).rejects.toThrow('Failed to fetch')
      await settle()
      expect(runs).toEqual(['0-3', '4-7', '8-11', '12-15'])
    })
  })

  describe('on a slow link', () => {
    const CHUNK = REMOTE_BLOCK_SIZE / 4
    let allow: (chunks: number) => void
    let allowed: () => void
    let sent: number

    // Serves bodies a chunk at a time, as `allow` lets them through.
    beforeEach(() => {
      setNetworkScheduler(new NetworkScheduler({ bandwidth: REMOTE_BLOCK_SIZE }))
      cache.entries.set(
        'https://embeddablecut.invalid/remote-media/clip/size',
        new Response(String(FILE_SIZE)),
      )
      let budget = 0
      let wake: (() => void) | null = null
      sent = 0
      allowed = () => {
        budget = Infinity
        wake?.()
      }
      allow = (chunks) => {
        budget += chunks
        wake?.()
      }
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const served = serve(input, init)
          const bytes = new Uint8Array(await served.arrayBuffer())
          const signal = init?.signal
          let offset = 0
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              while (budget <= 0 && !signal?.aborted) {
                await new Promise<void>((resolve) => {
                  wake = resolve
                  signal?.addEventListener('abort', () => resolve(), { once: true })
                })
              }
              if (signal?.aborted) {
                controller.error(signal.reason)
                return
              }
              budget--
              sent++
              controller.enqueue(bytes.slice(offset, offset + CHUNK))
              offset += CHUNK
              if (offset >= bytes.length) controller.close()
            },
          })
          return new Response(body, { status: 206, headers: served.headers })
        }),
      )
    })
    it('hands over each block as soon as it arrives', async () => {
      const response = await createRemoteFetchFor({ cacheKey: 'clip' }, { purpose: 'export' })(
        'https://cdn.test/clip.mp4',
        { headers: { Range: 'bytes=0-' } },
      )
      const reader = response.body!.getReader()
      allow(4)

      const { value } = await reader.read()
      expect(sameBytes(value!, file.slice(0, REMOTE_BLOCK_SIZE))).toBe(true)
      expect(sent).toBe(4)
      allowed()
      await reader.cancel()
    })

    it('cuts a background run for a preview read, and resumes after the blocks it completed', async () => {
      const response = await createRemoteFetchFor({ cacheKey: 'clip' }, { purpose: 'filmstrip' })(
        'https://cdn.test/clip.mp4',
        { headers: { Range: 'bytes=0-' } },
      )
      const whole = response.arrayBuffer()
      allow(6)
      await vi.waitFor(() => expect(sent).toBe(6))

      const preview = await getNetworkScheduler().admit({ read: { purpose: 'preview' } })
      allowed()
      await new Promise((resolve) => setTimeout(resolve, 20))
      // Held while the preview read has the link.
      expect(requests).toHaveLength(1)
      preview.release()

      expect(sameBytes(new Uint8Array(await whole), file)).toBe(true)
      const end = REMOTE_BLOCK_SIZE * 4 - 1
      expect(requests.map((r) => r.range)).toEqual([
        `bytes=0-${end}`,
        `bytes=${REMOTE_BLOCK_SIZE}-${end}`,
      ])
    })
  })
})

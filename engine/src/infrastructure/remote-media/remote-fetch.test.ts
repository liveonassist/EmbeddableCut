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

// SPDX-License-Identifier: MIT

/**
 * The fetch every read of remote media goes through, on the main thread and
 * in workers alike: mediabunny's `UrlSource` calls it for each range it wants.
 *
 * It adds the host's headers, follows a renewed URL, and answers ranges from
 * a block cache in Cache Storage. That cache is shared by every worker and
 * tab, so preview, waveforms, filmstrips and export download each byte once,
 * and it's keyed by the asset's stable cache key, so a renewed signed URL
 * still hits it. Servers that ignore `Range` are passed through uncached.
 */

import {
  fetchPriorityOf,
  getNetworkScheduler,
  type NetworkClaim,
  type NetworkRead,
  type NetworkTicket,
} from './network-scheduler'

/** What a context needs to read one remote asset. Structured-cloneable, so it travels to workers. */
export interface RemoteRequestMetadata {
  /** Stable identity of the bytes: the asset's key, else its URL without the query. */
  cacheKey: string
  headers?: Record<string, string>
  credentials?: RequestCredentials
  /** Turns the block cache off for this asset (e.g. content the host forbids storing). */
  noCache?: boolean
  /** The media library's id for the asset, which the host's network rules name. */
  mediaId?: string
}

/** Hooks only the main thread installs: the current URL of an asset, and renewal on refusal. */
export interface RemoteUrlHooks {
  currentUrl(cacheKey: string): string | null
  renew(cacheKey: string): Promise<string | null>
}

const CACHE_NAME = 'embeddablecut-remote-media-v1'
/** Block size the cache stores and fetches in; small requests read ahead to a block's end. */
export const REMOTE_BLOCK_SIZE = 1 << 20
/**
 * Most blocks one network request fetches while streaming. Measured on the
 * remote media e2e: 1, 2 and 4 read the same bytes, in 7, 4 and 3 requests.
 */
const RUN_BLOCKS = 4
/**
 * A response read past this many blocks is a stream, whose next run is
 * fetched while the last one arrives. A seek ends before it: mediabunny asks
 * for more than 8 MiB, nine blocks, only once 4 MiB of it are used.
 */
const STREAMING_BLOCKS = 2 * RUN_BLOCKS

let hooks: RemoteUrlHooks | null = null
let budgetBytes = 2 * 1024 ** 3
let lastBudgetCheck = 0
const lastTouched = new Map<string, number>()

/** Installs URL renewal for this context (the main thread, through the media resolver). */
export function setRemoteUrlHooks(next: RemoteUrlHooks | null): void {
  hooks = next
}

/** The cache key for a URL with no asset key: the URL without its (often signed) query. */
export function cacheKeyForUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url
  }
}

/** Where one request goes, and the cache key its bytes are stored under. */
interface RemoteTarget {
  url: string
  cacheKey: string
  /**
   * For a file the asset references, its path relative to the asset's
   * directory, so it moves with the asset when the asset's URL is renewed.
   */
  relative?: string
}

/** A referenced file's URL beside a renewed asset URL, keeping the file's own query. */
function rebase(target: RemoteTarget, renewed: string): string | null {
  if (target.relative === undefined) return null
  try {
    const moved = new URL(target.relative, renewed)
    return `${moved.origin}${moved.pathname}${new URL(target.url).search}`
  } catch {
    return null
  }
}

/**
 * Takes the origin-wide lock on one block, so readers in other workers and
 * tabs that reach it wait for its bytes instead of fetching them again.
 * Resolves with its release, or `null` when `ifAvailable` and it's held.
 */
function holdBlockLock(
  cacheKey: string,
  index: number,
  ifAvailable: boolean,
): Promise<(() => void) | null> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks) return Promise.resolve(() => {})
  return new Promise((resolve, reject) => {
    locks
      .request(`embeddablecut-remote-media:${cacheKey}:${index}`, { ifAvailable }, (lock) => {
        if (!lock) {
          resolve(null)
          return
        }
        return new Promise<void>((release) => {
          let released = false
          resolve(() => {
            if (released) return
            released = true
            release()
          })
        })
      })
      .catch(reject)
  })
}

function isPlaylist(url: string): boolean {
  try {
    return /\.m3u8?$/i.test(new URL(url).pathname)
  } catch {
    return false
  }
}

function parseRange(header: string | null): { start: number; end: number | null } | null {
  const match = header ? /^bytes=(\d+)-(\d*)$/.exec(header.trim()) : null
  if (!match) return null
  return { start: Number(match[1]), end: match[2] ? Number(match[2]) : null }
}

function totalFromContentRange(header: string | null): number | null {
  const match = header ? /\/(\d+)$/.exec(header) : null
  return match ? Number(match[1]) : null
}

function blockUrl(cacheKey: string, index: number): string {
  return `https://embeddablecut.invalid/remote-media/${encodeURIComponent(cacheKey)}/${index}`
}

function sizeUrl(cacheKey: string): string {
  return `https://embeddablecut.invalid/remote-media/${encodeURIComponent(cacheKey)}/size`
}

/** Per-asset usage, `{ bytes, lastUsed }`, which eviction reads. */
function usageUrl(cacheKey: string): string {
  return `https://embeddablecut.invalid/remote-media/${encodeURIComponent(cacheKey)}/usage`
}

/**
 * Caps the block cache; past it, whole assets go, least recently used first,
 * and the asset being stored loses only its oldest blocks. Default 2 GiB.
 */
export function setRemoteMediaCacheBudget(bytes: number): void {
  budgetBytes = bytes
}

/** Records use of an asset, at most once a minute unless it stored new bytes. */
async function touch(cache: Cache, cacheKey: string, storedBytes: number): Promise<void> {
  const now = Date.now()
  if (storedBytes === 0 && now - (lastTouched.get(cacheKey) ?? 0) < 60_000) return
  lastTouched.set(cacheKey, now)
  try {
    await recordUsage(cache, cacheKey, storedBytes)
  } catch {
    // Only eviction reads it; the media is there without it.
  }
}

async function recordUsage(cache: Cache, cacheKey: string, addedBytes: number): Promise<void> {
  const previous = await cache.match(usageUrl(cacheKey))
  const usage = previous ? ((await previous.json()) as { bytes: number }) : { bytes: 0 }
  await cache.put(
    usageUrl(cacheKey),
    Response.json({ bytes: usage.bytes + addedBytes, lastUsed: Date.now() }),
  )
  // Best effort across contexts: concurrent writers can undercount a little.
  if (addedBytes === 0 || Date.now() - lastBudgetCheck < 10_000) return
  lastBudgetCheck = Date.now()
  const usages: Array<{ prefix: string; bytes: number; lastUsed: number }> = []
  for (const request of await cache.keys()) {
    if (!request.url.endsWith('/usage')) continue
    const entry = (await (await cache.match(request))?.json()) as
      | { bytes?: number; lastUsed?: number }
      | undefined
    if (!Number.isFinite(entry?.bytes) || !Number.isFinite(entry?.lastUsed)) continue
    usages.push({
      prefix: request.url.slice(0, -'usage'.length),
      bytes: entry!.bytes!,
      lastUsed: entry!.lastUsed!,
    })
  }
  let total = usages.reduce((sum, entry) => sum + entry.bytes, 0)
  if (total <= budgetBytes) return
  const keys = await cache.keys()
  const storing = usageUrl(cacheKey).slice(0, -'usage'.length)
  for (const entry of usages.sort((a, b) => a.lastUsed - b.lastUsed)) {
    if (total <= budgetBytes) return
    if (entry.prefix === storing) continue
    await Promise.all(
      keys.filter((r) => r.url.startsWith(entry.prefix)).map((r) => cache.delete(r)),
    )
    total -= entry.bytes
  }
  if (total <= budgetBytes) return
  // Larger than the budget by itself. Keys come in the order they were stored.
  const blocks = keys.filter((r) => r.url.startsWith(storing) && /\/\d+$/.test(r.url))
  const excess = blocks.splice(0, Math.ceil((total - budgetBytes) / REMOTE_BLOCK_SIZE))
  await Promise.all(excess.map((r) => cache.delete(r)))
  await cache.put(
    usageUrl(cacheKey),
    Response.json({ bytes: blocks.length * REMOTE_BLOCK_SIZE, lastUsed: Date.now() }),
  )
}

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME)
  } catch {
    // Opaque origins and some private modes refuse Cache Storage.
    return null
  }
}

async function cachedSize(cache: Cache, cacheKey: string): Promise<number | null> {
  const response = await cache.match(sizeUrl(cacheKey))
  if (!response) return null
  const size = Number(await response.text())
  return Number.isFinite(size) ? size : null
}

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  // Blocks fetched ahead may never be read; their failures aren't anyone's to handle.
  promise.catch(() => {})
  return { promise, resolve, reject }
}

/**
 * A `fetch` for one remote asset. Pass it as `UrlSource`'s `fetchFn`.
 *
 * @param metadata what to send and how to cache; see {@link RemoteRequestMetadata}.
 * @param read what the reads are for, which sets their priority; see {@link NetworkRead}.
 */
export function createRemoteFetch(
  metadata: RemoteRequestMetadata,
  read: NetworkRead,
): typeof fetch {
  const scheduler = getNetworkScheduler()
  // The first URL read is the asset's own. Any other is a file it references,
  // as an HLS playlist references its variants and segments: each of those is
  // cached under its own path, and read where it is rather than at the asset's
  // current URL.
  let rootPath: string | null = null
  const locate = (url: string): RemoteTarget => {
    const path = cacheKeyForUrl(url)
    rootPath ??= path
    if (path === rootPath) {
      return { url: hooks?.currentUrl(metadata.cacheKey) ?? url, cacheKey: metadata.cacheKey }
    }
    const directory = rootPath.slice(0, rootPath.lastIndexOf('/') + 1)
    if (!path.startsWith(directory)) return { url, cacheKey: path }
    const relative = path.slice(directory.length)
    return { url, cacheKey: `${metadata.cacheKey}/${relative}`, relative }
  }

  const network = async (
    target: RemoteTarget,
    init: RequestInit,
    claim: NetworkClaim,
  ): Promise<Response> => {
    const headers = new Headers(init.headers)
    for (const [name, value] of Object.entries(metadata.headers ?? {})) headers.set(name, value)
    const send = (url: string) =>
      fetch(url, {
        ...init,
        headers,
        credentials: metadata.credentials ?? init.credentials,
        priority: fetchPriorityOf(scheduler.priorityOf(claim)),
      })
    const response = await send(target.url)
    if ((response.status === 401 || response.status === 403) && hooks) {
      const renewed = await hooks.renew(metadata.cacheKey)
      const retry =
        renewed && (target.cacheKey === metadata.cacheKey ? renewed : rebase(target, renewed))
      if (retry && retry !== target.url) return send(retry)
    }
    return response
  }

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null
    const target = locate(request ? request.url : String(input))
    const requestInit: RequestInit = {
      method: init?.method ?? request?.method ?? 'GET',
      headers: init?.headers ?? request?.headers,
      signal: init?.signal ?? request?.signal,
    }
    let cancelled = false
    const orphaned = () => cancelled || requestInit.signal?.aborted === true
    const claim: NetworkClaim = { read, mediaId: metadata.mediaId, orphaned }
    const range = parseRange(new Headers(requestInit.headers).get('Range'))
    // A playlist can grow while it's read (a live stream's does), so its
    // bytes are never cached; they're small and read once per input.
    const cache =
      metadata.noCache || requestInit.method !== 'GET' || !range || isPlaylist(target.url)
        ? null
        : await openCache()
    if (!cache || !range) {
      // Uncached reads wait their turn to start, but aren't tracked past their headers.
      const ticket = await scheduler.admit(claim, requestInit.signal)
      try {
        return await network(target, requestInit, claim)
      } finally {
        ticket.release()
      }
    }
    const { cacheKey } = target

    let size = await cachedSize(cache, cacheKey)
    // Blocks a run in progress delivers to this reader, resolved as each one
    // completes: `null` when the run was cut before it.
    const arriving = new Map<number, Deferred<Uint8Array | null>>()

    const cachedBlock = async (index: number): Promise<Uint8Array | null> => {
      const hit = await cache.match(blockUrl(cacheKey, index))
      if (!hit) return null
      void touch(cache, cacheKey, 0)
      return new Uint8Array(await hit.arrayBuffer())
    }

    // Fetches blocks `from..to` with one request, holding `ticket` and the
    // blocks' locks, and stores and delivers each block as it completes.
    // Resolves once the response starts: with it, if it isn't a 206 for the
    // caller to pass on.
    const startRun = (
      from: number,
      to: number,
      ticket: NetworkTicket,
      locks: Array<() => void>,
    ): Promise<Response | null> => {
      const blocks: Array<Deferred<Uint8Array | null>> = []
      for (let index = from; index <= to; index++) {
        const block = deferred<Uint8Array | null>()
        blocks.push(block)
        arriving.set(index, block)
      }
      // A run fills the shared cache, so one reader's abort must not stop it:
      // mediabunny aborts as soon as it has its bytes, often while the stream
      // is still fetching ahead, and the next reader would download it again.
      // Only the scheduler stops a run, for a more urgent read.
      const controller = new AbortController()
      let stopAtBoundary = false
      ticket.onYield = (how) => {
        if (how === 'now') controller.abort()
        else stopAtBoundary = true
      }
      const head = deferred<Response | null>()
      void (async () => {
        let index = from
        let storedBytes = 0
        let failure: unknown = null
        const stores: Array<Promise<void>> = []
        const complete = (bytes: Uint8Array<ArrayBuffer>) => {
          blocks[index - from]!.resolve(bytes)
          // Only a whole block, or the file's last one, is stored.
          const isLast = size !== null && index * REMOTE_BLOCK_SIZE + bytes.length >= size
          const unlock = locks[index - from]!
          if (bytes.length === REMOTE_BLOCK_SIZE || isLast) {
            storedBytes += bytes.length
            // The lock holds until the block is stored, so a reader waiting on it finds it.
            stores.push(cache.put(blockUrl(cacheKey, index), new Response(bytes)).finally(unlock))
          } else {
            unlock()
          }
          index++
        }
        try {
          const headers = new Headers(requestInit.headers)
          headers.set(
            'Range',
            `bytes=${from * REMOTE_BLOCK_SIZE}-${(to + 1) * REMOTE_BLOCK_SIZE - 1}`,
          )
          const response = await network(
            target,
            { ...requestInit, headers, signal: controller.signal },
            claim,
          )
          if (response.status !== 206) {
            head.resolve(response)
            return
          }
          if (size === null) {
            size = totalFromContentRange(response.headers.get('Content-Range'))
            if (size !== null) stores.push(cache.put(sizeUrl(cacheKey), new Response(String(size))))
          }
          head.resolve(null)
          const reader = response.body!.getReader()
          let block = new Uint8Array(REMOTE_BLOCK_SIZE)
          let filled = 0
          read: while (index <= to) {
            const { done, value } = await reader.read()
            if (done) break
            ticket.received(value.length)
            let offset = 0
            while (offset < value.length) {
              const take = Math.min(REMOTE_BLOCK_SIZE - filled, value.length - offset)
              block.set(value.subarray(offset, offset + take), filled)
              filled += take
              offset += take
              if (filled < REMOTE_BLOCK_SIZE) continue
              complete(block)
              block = new Uint8Array(REMOTE_BLOCK_SIZE)
              filled = 0
              if (stopAtBoundary || index > to) {
                void reader.cancel().catch(() => {})
                break read
              }
            }
          }
          // A short last block: the file's end, or a server that sent too little.
          if (filled > 0 && index <= to) complete(block.slice(0, filled))
          if (index <= to && !stopAtBoundary && !controller.signal.aborted) {
            failure = new Error('Range request returned too little')
          }
        } catch (error) {
          if (!controller.signal.aborted) failure = error
        } finally {
          head.resolve(null)
          for (let rest = index; rest <= to; rest++) {
            const block = blocks[rest - from]!
            // A failure stays for the reader to find; a cut block is asked for again.
            if (failure) {
              block.reject(failure)
            } else {
              block.resolve(null)
              if (arriving.get(rest) === block) arriving.delete(rest)
            }
            locks[rest - from]!()
          }
          ticket.release()
          await Promise.allSettled(stores)
          await touch(cache, cacheKey, storedBytes)
        }
      })()
      return head.promise
    }

    // Starts a run at block `index` once the scheduler lets `runClaim` use the
    // link. Resolves with the block if another reader fetched it meanwhile, or
    // with a response to pass on. `unwanted` marks a run ahead of the reader:
    // it's dropped if that holds before it starts, or another reader has its block.
    const requestRun = async (
      index: number,
      last: number,
      runClaim: NetworkClaim,
      unwanted?: () => boolean,
    ): Promise<Uint8Array | Response | null> => {
      const ticket = await scheduler.admit(runClaim, requestInit.signal)
      let started = false
      const locks: Array<() => void> = []
      try {
        const first = await holdBlockLock(cacheKey, index, unwanted !== undefined)
        if (!first) return null
        locks.push(first)
        // Another reader (a worker, another tab) may have fetched it meanwhile.
        const fetchedMeanwhile = await cachedBlock(index)
        if (fetchedMeanwhile) return fetchedMeanwhile
        let end = index
        const most = Math.min(RUN_BLOCKS, ticket.maxBlocks)
        while (end < last && end - index + 1 < most && !arriving.has(end + 1)) {
          if (await cache.match(blockUrl(cacheKey, end + 1))) break
          // A block another reader is fetching ends the run: it'll be in the cache.
          const lock = await holdBlockLock(cacheKey, end + 1, true)
          if (!lock) break
          locks.push(lock)
          end++
        }
        if (unwanted?.()) return null
        started = true
        return await startRun(index, end, ticket, locks)
      } finally {
        if (!started) {
          for (const unlock of locks) unlock()
          ticket.release()
        }
      }
    }

    // Block `index` for this reader: from a run in progress, the cache, or a
    // new run. A run cut for a more urgent read keeps the blocks it completed;
    // the rest are asked for again.
    const obtain = async (index: number, last: number): Promise<Uint8Array | Response> => {
      for (;;) {
        const coming = arriving.get(index)
        const delivered = coming ? await coming.promise : null
        if (coming && arriving.get(index) === coming) arriving.delete(index)
        const block = delivered ?? (await cachedBlock(index))
        if (block) return block
        if (requestInit.signal?.aborted) throw requestInit.signal.reason
        const got = await requestRun(index, last, claim)
        if (got) return got
      }
    }

    const firstBlock = Math.floor(range.start / REMOTE_BLOCK_SIZE)
    if (size === null) {
      // First read of this asset: one block tells us its size.
      const first = await obtain(firstBlock, firstBlock)
      if (first instanceof Response) return first
      if (!arriving.has(firstBlock)) {
        const settled = deferred<Uint8Array | null>()
        settled.resolve(first)
        arriving.set(firstBlock, settled)
      }
    }
    if (size === null) return network(target, requestInit, claim)
    const total: number = size
    const lastByte = Math.min(range.end ?? total - 1, total - 1)
    if (range.start > lastByte) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } })
    }
    const lastBlock = Math.floor(lastByte / REMOTE_BLOCK_SIZE)

    // The body streams block by block, so a reader that cancels after the
    // bytes it needs (as mediabunny does with open-ended reads) fetches no more.
    // A high-water mark of 0 pulls a block only when the reader asks for it:
    // the default pulls the next as each is taken, and a reader that stops
    // there started a run it never wanted.
    let next = firstBlock
    // Fetches the run after those arriving, so a stream doesn't wait a round
    // trip for each. Nobody waits for it until the reader gets there, so till
    // then it's background, and the reader's own blocks come first. If it's
    // still held back by then, the reader asks for itself.
    let aheadFrom = 0
    const lookAhead = async (): Promise<void> => {
      let from = next + 1
      while (arriving.has(from)) from++
      if (from > lastBlock) return
      aheadFrom = from
      const got = await requestRun(
        from,
        lastBlock,
        { ...claim, orphaned: () => orphaned() || next < from },
        () => orphaned() || next >= from,
      )
      if (got instanceof Response) await got.body?.cancel()
    }
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          if (next > lastBlock) {
            controller.close()
            return
          }
          const streaming = next - firstBlock > STREAMING_BLOCKS && arriving.has(next)
          // One run ahead at a time: the next waits until the reader reaches the last.
          if (streaming && next >= aheadFrom) void lookAhead().catch(() => {})
          let block: Uint8Array | Response
          try {
            block = await obtain(next, lastBlock)
          } catch (error) {
            cancelled = true
            controller.error(error)
            return
          }
          if (block instanceof Response) {
            void block.body?.cancel().catch(() => {})
            controller.error(new Error(`Range request failed: HTTP ${block.status}`))
            return
          }
          const blockStart = next * REMOTE_BLOCK_SIZE
          const from = Math.max(range.start, blockStart) - blockStart
          const to = Math.min(lastByte + 1, blockStart + block.length) - blockStart
          next++
          if (to > from) controller.enqueue(block.subarray(from, to))
        },
        cancel() {
          // Runs in progress carry on into the cache, as background reads.
          cancelled = true
          arriving.clear()
        },
      },
      { highWaterMark: 0 },
    )
    return new Response(body, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${range.start}-${lastByte}/${total}`,
        'Content-Length': String(lastByte - range.start + 1),
        'Accept-Ranges': 'bytes',
      },
    })
  }) as typeof fetch
}

/** Empties the remote media block cache (every asset, every tab). */
export async function clearRemoteMediaCache(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME)
}

/**
 * Stores bytes the page already has as a remote asset's blocks, so reading
 * it at its URL fetches nothing: a file the host just uploaded, say.
 */
export async function seedRemoteMediaCache(cacheKey: string, bytes: Blob): Promise<void> {
  const cache = await openCache()
  if (!cache) return
  for (let index = 0; index * REMOTE_BLOCK_SIZE < bytes.size; index++) {
    const block = bytes.slice(index * REMOTE_BLOCK_SIZE, (index + 1) * REMOTE_BLOCK_SIZE)
    await cache.put(blockUrl(cacheKey, index), new Response(block))
  }
  await cache.put(sizeUrl(cacheKey), new Response(String(bytes.size)))
  await recordUsage(cache, cacheKey, bytes.size)
}

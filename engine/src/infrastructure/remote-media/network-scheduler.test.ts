// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  NetworkScheduler,
  type NetworkClaim,
  type NetworkPurpose,
  type NetworkSchedulerOptions,
  type NetworkTicket,
} from './network-scheduler'

const MiB = 1 << 20
const schedulers: NetworkScheduler[] = []

function create(options: NetworkSchedulerOptions = {}): NetworkScheduler {
  const scheduler = new NetworkScheduler(options)
  schedulers.push(scheduler)
  return scheduler
}

const claim = (purpose: NetworkPurpose, mediaId?: string): NetworkClaim => ({
  read: { purpose },
  mediaId,
})

/** Whether `promise` has settled, after pending microtasks run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false
  void promise.then(
    () => (done = true),
    () => (done = true),
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  return done
}

afterEach(() => {
  for (const scheduler of schedulers.splice(0)) scheduler.dispose()
  vi.useRealTimers()
})

describe('network scheduler', () => {
  it('holds background reads behind a preview read on a slow link, then lets them go', async () => {
    const scheduler = create({ bandwidth: 1 * MiB })
    const preview = await scheduler.admit(claim('preview'))
    const filmstrip = scheduler.admit(claim('filmstrip'))

    expect(await settled(filmstrip)).toBe(false)
    expect(scheduler.stats().reads.background).toEqual({ active: 0, waiting: 1 })
    preview.release()
    expect(await settled(filmstrip)).toBe(true)
  })

  it('lets every read run at once on a link with room for them', async () => {
    const scheduler = create({ bandwidth: 100 * MiB })
    await scheduler.admit(claim('preview'))

    const reads = ['filmstrip', 'waveform', 'export'].map((purpose) =>
      scheduler.admit(claim(purpose as NetworkPurpose)),
    )
    expect(await Promise.all(reads.map(settled))).toEqual([true, true, true])
  })

  it('holds nothing before the bandwidth is known', async () => {
    const scheduler = create()
    await scheduler.admit(claim('preview'))
    expect(await settled(scheduler.admit(claim('filmstrip')))).toBe(true)
  })

  it('cuts a running background transfer for a preview read, at a block boundary when it is close', async () => {
    let now = 0
    const scheduler = create({ bandwidth: 4 * MiB, now: () => now })
    const far = await scheduler.admit(claim('filmstrip'))
    const near = await scheduler.admit(claim('waveform'))
    const yields: string[] = []
    far.onYield = (how) => yields.push(`far:${how}`)
    near.onYield = (how) => yields.push(`near:${how}`)
    far.received(100 * 1024)
    near.received(MiB - 50 * 1024)

    const preview = scheduler.admit(claim('preview'))

    expect(await settled(preview)).toBe(true)
    expect(yields.sort()).toEqual(['far:now', 'near:boundary'])
    // Yielded transfers no longer count against the link.
    expect(scheduler.stats().reads.background.active).toBe(0)
  })

  it('lets a held read through after a while, a block at a time and uncut', async () => {
    vi.useFakeTimers()
    const scheduler = create({ bandwidth: 1 * MiB })
    await scheduler.admit(claim('preview'))
    const held = scheduler.admit(claim('filmstrip'))
    const later = scheduler.admit(claim('waveform'))

    await vi.advanceTimersByTimeAsync(4000)
    const ticket = await held
    expect(ticket.maxBlocks).toBe(1)
    // One at a time: the next waits for this one to end.
    expect(await Promise.race([later.then(() => true), Promise.resolve(false)])).toBe(false)

    const onYield = vi.fn()
    ticket.onYield = onYield
    await scheduler.admit(claim('preview'))
    expect(onYield).not.toHaveBeenCalled()
    ticket.release()
    expect((await later).maxBlocks).toBe(1)
  })

  it('reads ahead nobody waits for as background', async () => {
    const scheduler = create({ bandwidth: 1 * MiB })
    let cancelled = false
    const ahead = await scheduler.admit({ ...claim('preview'), orphaned: () => cancelled })
    const onYield = vi.fn()
    ahead.onYield = onYield

    cancelled = true
    await scheduler.admit(claim('playback'))

    expect(onYield).toHaveBeenCalledWith('now')
  })

  it('follows the latest rule that matches a read, until it is removed', () => {
    const scheduler = create()
    const hero = claim('filmstrip', 'hero')

    const filmstrips = scheduler.addRule({ purposes: ['filmstrip'], priority: 'normal' })
    const heroFirst = scheduler.addRule({ media: ['hero'], priority: 'interactive' })
    expect(scheduler.priorityOf(hero)).toBe('interactive')
    expect(scheduler.priorityOf(claim('filmstrip', 'other'))).toBe('normal')
    expect(scheduler.priorityOf(claim('waveform', 'other'))).toBe('background')

    heroFirst()
    expect(scheduler.priorityOf(hero)).toBe('normal')
    filmstrips()
    expect(scheduler.priorityOf(hero)).toBe('background')
  })

  it('shares demand and rules with the other contexts on the origin', async () => {
    const name = `network-test-${Math.random()}`
    const page = create({ bandwidth: 1 * MiB, channel: new BroadcastChannel(name) })
    const worker = create({ bandwidth: 1 * MiB, channel: new BroadcastChannel(name) })

    page.addRule({ media: ['hero'], priority: 'playback' })
    await vi.waitFor(() => expect(worker.priorityOf(claim('filmstrip', 'hero'))).toBe('playback'))

    const preview = await page.admit(claim('preview'))
    await vi.waitFor(() => expect(worker.stats().reads.interactive.active).toBe(1))
    const filmstrip = worker.admit(claim('filmstrip'))
    expect(await settled(filmstrip)).toBe(false)

    preview.release()
    await vi.waitFor(async () => expect(await settled(filmstrip)).toBe(true))
  })

  it('counts a media element buffering as a read in flight', async () => {
    const scheduler = create({ bandwidth: 1 * MiB })
    const element = {}
    scheduler.setMediaDemand(element, claim('playback'))
    const filmstrip = scheduler.admit(claim('filmstrip'))
    expect(await settled(filmstrip)).toBe(false)

    scheduler.setMediaDemand(element, null)
    expect(await settled(filmstrip)).toBe(true)
  })

  it('measures bandwidth from body bytes, leaving out the wait for the first', async () => {
    let now = 0
    const scheduler = create({ now: () => now })
    const ticket: NetworkTicket = await scheduler.admit(claim('export'))

    now = 300 // headers took 300 ms
    for (let i = 0; i < 4; i++) {
      ticket.received(MiB / 4)
      now += 200
    }
    ticket.received(MiB / 4)
    ticket.release()

    // A mebibyte after the first chunk, over the 800 ms after it.
    expect(scheduler.stats().bandwidth).toBeCloseTo(MiB / 0.8, -3)
  })
})

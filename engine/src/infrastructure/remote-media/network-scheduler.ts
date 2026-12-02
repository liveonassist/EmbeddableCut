// SPDX-License-Identifier: MIT

/**
 * Decides when each network read of remote media may start, so what the user
 * is waiting on gets the link first.
 *
 * Every read names its purpose, and each purpose has a priority. A read waits
 * only while more urgent reads anywhere on the origin (this page, its
 * workers, other tabs) need the link, and only as far as the measured
 * bandwidth calls for: lower reads keep as many transfers as the link carries
 * while the most urgent waiting read still gets a block within its budget.
 * A fast link lets everything run at once; a slow one holds background reads
 * back, and cuts those already running, until the urgent reads finish. A read
 * held back long enough runs anyway, a block at a time, so background work
 * always finishes.
 *
 * Contexts share their demand, bandwidth samples and host rules over a
 * BroadcastChannel; a context that stops reporting is forgotten.
 */

/** How urgently a read is needed, most urgent first. */
export type NetworkPriority = 'interactive' | 'playback' | 'normal' | 'background'

/** What a read of remote media is for. */
export type NetworkPurpose =
  /** Frames the preview shows now: scrubbing, seeking, edit overlays. */
  | 'preview'
  /** Media decoded or buffered ahead of playback. */
  | 'playback'
  /** Exports and frame renders. */
  | 'export'
  /** Probing added media: its index, metadata and thumbnail. */
  | 'import'
  /** Whole-file jobs: transcription, scene detection, proxies, bundles. */
  | 'analysis'
  | 'filmstrip'
  | 'waveform'

/** Priorities by rank: a higher index is more urgent. */
export const NETWORK_PRIORITIES: readonly NetworkPriority[] = [
  'background',
  'normal',
  'playback',
  'interactive',
]

export const DEFAULT_NETWORK_PRIORITIES: Readonly<Record<NetworkPurpose, NetworkPriority>> = {
  preview: 'interactive',
  playback: 'playback',
  export: 'normal',
  import: 'normal',
  analysis: 'normal',
  filmstrip: 'background',
  waveform: 'background',
}

/**
 * What a reader is reading for. Mutable: a long-lived source (a decoder kept
 * open across requests) changes its purpose between reads.
 */
export interface NetworkRead {
  purpose: NetworkPurpose
}

/** Gives reads that match it a priority. A field left out matches anything. */
export interface NetworkRule {
  media?: readonly string[]
  purposes?: readonly NetworkPurpose[]
  priority: NetworkPriority
}

/** One read asking for the link. */
export interface NetworkClaim {
  read: NetworkRead
  mediaId?: string
  /** True once nobody waits for the bytes: they're read ahead into the cache, as background. */
  orphaned?: () => boolean
}

/** Leave to use the link, held for one transfer. */
export interface NetworkTicket {
  /** Most blocks the transfer may fetch: one, for a read let through after waiting long. */
  readonly maxBlocks: number
  /** Reports body bytes as they arrive; the bandwidth estimate is made from them. */
  received(bytes: number): void
  /**
   * Set by the transfer: called once when a more urgent read needs the link.
   * `'now'` aborts it; `'boundary'` stops it after the block in progress,
   * which finishes within the urgent read's budget.
   */
  onYield: ((how: 'now' | 'boundary') => void) | null
  release(): void
}

export interface NetworkStats {
  /** Estimated bandwidth of the link, in bytes per second, or `null` before anything is measured. */
  bandwidth: number | null
  /** Reads on the whole origin, by priority: transferring now, and waiting for the link. */
  reads: Record<NetworkPriority, { active: number; waiting: number }>
}

interface ChannelLike {
  postMessage(message: unknown): void
  onmessage: ((event: MessageEvent) => void) | null
  close(): void
}

export interface NetworkSchedulerOptions {
  /** Where contexts share their state; `null` keeps this one to itself. */
  channel?: ChannelLike | null
  now?: () => number
  /** Bandwidth assumed before anything is measured, in bytes per second. */
  bandwidth?: number | null
}

/** The block size remote-fetch transfers in, which the bandwidth arithmetic counts in. */
const BLOCK_BYTES = 1 << 20
/**
 * How long a block may take for a waiting read of each rank, while lower
 * reads share the link. Lower reads are cut down to what keeps it.
 */
const BLOCK_BUDGET_MS = [Infinity, 2000, 500, 150]
/** A read held back this long runs anyway, a block at a time and one per context. */
const MAX_HOLD_MS = 4000
const SAMPLE_MS = 500
const SAMPLE_FRESH_MS = 2000
const ESTIMATE_HALF_LIFE_MS = 10_000
const HEARTBEAT_MS = 1000
const PEER_TTL_MS = 3000
const MEDIA_DEMAND_TTL_MS = 15_000

type Counts = [number, number, number, number]

interface Peer {
  waiting: Counts
  active: Counts
  rate: number | null
  rateAt: number
  rules: TimedRule[]
  seenAt: number
}

interface TimedRule extends NetworkRule {
  at: number
}

interface StateMessage {
  type: 'state'
  id: string
  waiting: Counts
  active: Counts
  rate: number | null
  /** How long ago `rate` was measured. */
  rateAge: number
  rules: TimedRule[]
}

interface Waiter {
  claim: NetworkClaim
  since: number
  resolve(ticket: NetworkTicket): void
  cleanup(): void
}

interface Transfer {
  claim: NetworkClaim
  aged: boolean
  yielded: boolean
  inBody: boolean
  bytes: number
  ticket: NetworkTicket
}

const zero = (): Counts => [0, 0, 0, 0]

function matches(rule: NetworkRule, claim: NetworkClaim): boolean {
  if (rule.purposes && !rule.purposes.includes(claim.read.purpose)) return false
  if (rule.media && (claim.mediaId === undefined || !rule.media.includes(claim.mediaId)))
    return false
  return true
}

export class NetworkScheduler {
  private readonly id = Math.random().toString(36).slice(2)
  private readonly channel: ChannelLike | null
  private readonly now: () => number
  private readonly waiting: Waiter[] = []
  private readonly transfers = new Set<Transfer>()
  private readonly mediaDemand = new Map<object, { claim: NetworkClaim; at: number }>()
  private readonly peers = new Map<string, Peer>()
  private rules: TimedRule[] = []
  private ruleClock = 0
  private estimate: number | null
  private estimateAt: number
  private localRate: number | null = null
  private localRateAt = 0
  private windowStart: number
  private windowBytes = 0
  private busyMs = 0
  private busySince = 0
  private bodies = 0
  private publishQueued = false
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private agingTimer: ReturnType<typeof setTimeout> | null = null
  private lastPublishedIdle = true

  constructor(options: NetworkSchedulerOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.channel = options.channel ?? null
    this.estimate = options.bandwidth ?? null
    this.estimateAt = this.now()
    this.windowStart = this.now()
    if (this.channel) {
      this.channel.onmessage = (event) => this.receive(event.data)
      this.channel.postMessage({ type: 'hello', id: this.id })
    }
  }

  /** The priority `claim` reads at now, after the host's rules. */
  priorityOf(claim: NetworkClaim): NetworkPriority {
    return NETWORK_PRIORITIES[this.rankOf(claim)]!
  }

  /** Waits until `claim` may use the link. Rejects with the signal's reason if it aborts first. */
  admit(claim: NetworkClaim, signal?: AbortSignal | null): Promise<NetworkTicket> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiting.indexOf(waiter)
        if (index < 0) return
        this.waiting.splice(index, 1)
        reject(signal!.reason)
        this.changed()
      }
      const waiter: Waiter = {
        claim,
        since: this.now(),
        resolve,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiting.push(waiter)
      this.changed()
    })
  }

  /** Adds a rule; later rules win over earlier ones. Returns its removal. */
  addRule(rule: NetworkRule): () => void {
    const timed: TimedRule = {
      media: rule.media ? [...rule.media] : undefined,
      purposes: rule.purposes ? [...rule.purposes] : undefined,
      priority: rule.priority,
      // Ordered across contexts by wall clock; the counter breaks ties within one.
      at: Date.now() + (this.ruleClock++ % 1000) / 1000,
    }
    this.rules = [...this.rules, timed]
    this.changed()
    return () => {
      if (!this.rules.includes(timed)) return
      this.rules = this.rules.filter((entry) => entry !== timed)
      this.changed()
    }
  }

  /**
   * Counts a media element's own buffering as a read in flight (`null` ends
   * it), so reads this scheduler holds get out of the way of what the
   * browser fetches for it.
   */
  setMediaDemand(element: object, claim: NetworkClaim | null): void {
    if (claim) this.mediaDemand.set(element, { claim, at: this.now() })
    else if (!this.mediaDemand.delete(element)) return
    this.changed()
  }

  stats(): NetworkStats {
    const { waiting, active } = this.demand()
    const reads = {} as NetworkStats['reads']
    NETWORK_PRIORITIES.forEach((priority, rank) => {
      reads[priority] = { active: active[rank]!, waiting: waiting[rank]! }
    })
    return { bandwidth: this.estimate, reads }
  }

  dispose(): void {
    if (this.heartbeat) clearInterval(this.heartbeat)
    if (this.agingTimer) clearTimeout(this.agingTimer)
    this.channel?.close()
  }

  private rankOf(claim: NetworkClaim): number {
    if (claim.orphaned?.()) return 0
    let priority = DEFAULT_NETWORK_PRIORITIES[claim.read.purpose]
    for (const rule of this.allRules()) if (matches(rule, claim)) priority = rule.priority
    return NETWORK_PRIORITIES.indexOf(priority)
  }

  private allRules(): TimedRule[] {
    const now = this.now()
    const remote = [...this.peers.values()].filter((peer) => now - peer.seenAt <= PEER_TTL_MS)
    if (!remote.some((peer) => peer.rules.length)) return this.rules
    return [...this.rules, ...remote.flatMap((peer) => peer.rules)].sort((a, b) => a.at - b.at)
  }

  private localDemand(): { waiting: Counts; active: Counts } {
    const waiting = zero()
    const active = zero()
    for (const waiter of this.waiting) waiting[this.rankOf(waiter.claim)]!++
    for (const transfer of this.transfers) {
      // A yielded transfer is winding down: it no longer counts against the link.
      if (!transfer.yielded) active[this.rankOf(transfer.claim)]!++
    }
    const now = this.now()
    for (const [element, entry] of this.mediaDemand) {
      if (now - entry.at > MEDIA_DEMAND_TTL_MS) this.mediaDemand.delete(element)
      else active[this.rankOf(entry.claim)]!++
    }
    return { waiting, active }
  }

  private demand(): { waiting: Counts; active: Counts } {
    const { waiting, active } = this.localDemand()
    const now = this.now()
    for (const [id, peer] of this.peers) {
      if (now - peer.seenAt > PEER_TTL_MS) {
        this.peers.delete(id)
        continue
      }
      for (let rank = 0; rank < 4; rank++) {
        waiting[rank]! += peer.waiting[rank]!
        active[rank]! += peer.active[rank]!
      }
    }
    return { waiting, active }
  }

  /**
   * Whether one more transfer at `rank` (or, with `running`, one already
   * running) fits beside the more urgent reads. Gives the most urgent rank
   * waiting on it, or -1 when nothing more urgent wants the link.
   */
  private fits(
    rank: number,
    demand: { waiting: Counts; active: Counts },
    running: boolean,
  ): { ok: boolean; top: number } {
    let higher = 0
    let top = -1
    for (let r = rank + 1; r < 4; r++) {
      const n = demand.waiting[r]! + demand.active[r]!
      if (n > 0) {
        higher += n
        top = r
      }
    }
    if (higher === 0 || this.estimate === null) return { ok: true, top }
    // Transfers share the link about evenly, so a block for the urgent read
    // takes `BLOCK_BYTES * streams / bandwidth`: allow as many as keep that in budget.
    const streams = Math.max(
      1,
      Math.floor((this.estimate * BLOCK_BUDGET_MS[top]!) / 1000 / BLOCK_BYTES),
    )
    let lower = running ? 0 : 1
    for (let r = 0; r <= rank; r++) lower += demand.active[r]!
    return { ok: higher + lower <= streams, top }
  }

  private changed(): void {
    this.pump()
    this.queuePublish()
  }

  private pump(): void {
    const now = this.now()
    this.waiting.sort((a, b) => this.rankOf(b.claim) - this.rankOf(a.claim) || a.since - b.since)
    let nextAging = Infinity
    for (const waiter of [...this.waiting]) {
      const rank = this.rankOf(waiter.claim)
      if (this.fits(rank, this.demand(), false).ok) {
        this.start(waiter, false)
      } else if (now - waiter.since >= MAX_HOLD_MS) {
        if (![...this.transfers].some((transfer) => transfer.aged)) this.start(waiter, true)
      } else {
        nextAging = Math.min(nextAging, waiter.since + MAX_HOLD_MS - now)
      }
    }
    if (this.agingTimer) clearTimeout(this.agingTimer)
    this.agingTimer = null
    if (this.waiting.length) {
      // An aged read may also be waiting for the aged transfer before it to end, which pumps.
      const delay = Number.isFinite(nextAging) ? nextAging : MAX_HOLD_MS
      this.agingTimer = setTimeout(() => this.changed(), Math.max(0, delay))
      ;(this.agingTimer as { unref?: () => void }).unref?.()
    }
    this.yieldExcess()
  }

  private start(waiter: Waiter, aged: boolean): void {
    this.waiting.splice(this.waiting.indexOf(waiter), 1)
    waiter.cleanup()
    let released = false
    const transfer: Transfer = {
      claim: waiter.claim,
      aged,
      yielded: false,
      inBody: false,
      bytes: 0,
      ticket: {
        maxBlocks: aged ? 1 : Infinity,
        onYield: null,
        received: (bytes) => this.received(transfer, bytes),
        release: () => {
          if (released) return
          released = true
          this.endBody(transfer)
          this.transfers.delete(transfer)
          this.changed()
        },
      },
    }
    this.transfers.add(transfer)
    waiter.resolve(transfer.ticket)
  }

  /** Cuts this context's transfers that no longer fit beside more urgent reads, least urgent first. */
  private yieldExcess(): void {
    if (this.estimate === null) return
    const running = [...this.transfers]
      .filter((transfer) => !transfer.aged && !transfer.yielded)
      .map((transfer) => ({ transfer, rank: this.rankOf(transfer.claim) }))
      .sort((a, b) => a.rank - b.rank)
    for (const { transfer, rank } of running) {
      const demand = this.demand()
      const { ok, top } = this.fits(rank, demand, true)
      if (ok) continue
      transfer.yielded = true
      const streams = Math.max(
        1,
        demand.active.reduce((sum, n) => sum + n, 0),
      )
      const remaining = BLOCK_BYTES - (transfer.bytes % BLOCK_BYTES)
      const finishMs = (remaining * streams * 1000) / this.estimate
      transfer.ticket.onYield?.(
        transfer.inBody && finishMs <= BLOCK_BUDGET_MS[top]! ? 'boundary' : 'now',
      )
    }
  }

  private received(transfer: Transfer, bytes: number): void {
    const now = this.now()
    transfer.bytes += bytes
    if (!transfer.inBody) {
      // Time to the first byte is the server's and the round trip's, not the
      // link's: the clock starts at the first chunk, so its bytes don't count.
      transfer.inBody = true
      if (this.bodies++ === 0) this.busySince = now
      return
    }
    this.windowBytes += bytes
    this.sample(now)
  }

  private endBody(transfer: Transfer): void {
    if (!transfer.inBody) return
    transfer.inBody = false
    const now = this.now()
    if (--this.bodies === 0) this.busyMs += now - this.busySince
    this.sample(now)
  }

  private sample(now: number): void {
    if (now - this.windowStart < SAMPLE_MS) return
    const busy = this.busyMs + (this.bodies > 0 ? now - this.busySince : 0)
    if (this.bodies > 0) this.busySince = now
    const bytes = this.windowBytes
    this.windowStart = now
    this.windowBytes = 0
    this.busyMs = 0
    if (busy < 50 || bytes < 64 * 1024) return
    this.localRate = (bytes * 1000) / busy
    this.localRateAt = now
    this.updateEstimate()
    this.queuePublish()
  }

  /**
   * The link carries at least what every context is receiving at once. The
   * estimate holds its peak, decaying toward newer samples, since reads that
   * don't fill the link measure less than it carries.
   */
  private updateEstimate(): void {
    const now = this.now()
    let sum =
      this.localRate !== null && now - this.localRateAt <= SAMPLE_FRESH_MS ? this.localRate : 0
    for (const peer of this.peers.values()) {
      if (peer.rate !== null && now - peer.rateAt <= SAMPLE_FRESH_MS) sum += peer.rate
    }
    if (sum <= 0) return
    const decayed =
      this.estimate === null
        ? 0
        : this.estimate * 0.5 ** ((now - this.estimateAt) / ESTIMATE_HALF_LIFE_MS)
    this.estimate = Math.max(sum, decayed)
    this.estimateAt = now
  }

  private receive(message: unknown): void {
    if (!message || typeof message !== 'object') return
    const data = message as StateMessage | { type: 'hello'; id: string }
    if (data.id === this.id) return
    if (data.type === 'hello') {
      if (!this.idle()) this.publish()
      return
    }
    if (data.type !== 'state') return
    const now = this.now()
    this.peers.set(data.id, {
      waiting: data.waiting,
      active: data.active,
      rate: data.rate,
      rateAt: now - data.rateAge,
      rules: data.rules,
      seenAt: now,
    })
    if (data.rate !== null) this.updateEstimate()
    this.pump()
  }

  private idle(): boolean {
    return (
      !this.waiting.length && !this.transfers.size && !this.mediaDemand.size && !this.rules.length
    )
  }

  private queuePublish(): void {
    if (!this.channel || this.publishQueued) return
    this.publishQueued = true
    queueMicrotask(() => {
      this.publishQueued = false
      // One last report of an idle context clears what peers hold for it.
      const idle = this.idle()
      if (idle && this.lastPublishedIdle) return
      this.lastPublishedIdle = idle
      this.publish()
    })
  }

  private publish(): void {
    if (!this.channel) return
    const { waiting, active } = this.localDemand()
    const age = this.now() - this.localRateAt
    const fresh = this.localRate !== null && age <= SAMPLE_FRESH_MS
    const message: StateMessage = {
      type: 'state',
      id: this.id,
      waiting,
      active,
      rate: fresh ? this.localRate : null,
      rateAge: fresh ? age : 0,
      rules: this.rules,
    }
    this.channel.postMessage(message)
    // Peers forget a context that goes quiet, so report while there's something to report.
    if (this.idle()) {
      if (this.heartbeat) clearInterval(this.heartbeat)
      this.heartbeat = null
    } else {
      this.heartbeat ??= setInterval(() => this.publish(), HEARTBEAT_MS)
      ;(this.heartbeat as { unref?: () => void }).unref?.()
    }
  }
}

let scheduler: NetworkScheduler | null = null

function connectionPrior(): number | null {
  const connection = (globalThis.navigator as { connection?: { downlink?: number } } | undefined)
    ?.connection
  // Chromium caps `downlink` at 10 Mbps, so only a lower figure says anything.
  const downlink = connection?.downlink
  return downlink && downlink < 10 ? (downlink * 1e6) / 8 : null
}

/** This context's scheduler, which every remote read goes through. */
export function getNetworkScheduler(): NetworkScheduler {
  if (!scheduler) {
    let channel: ChannelLike | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      const broadcast = new BroadcastChannel('embeddablecut-network')
      ;(broadcast as { unref?: () => void }).unref?.()
      channel = broadcast
    }
    scheduler = new NetworkScheduler({ channel, bandwidth: connectionPrior() })
  }
  return scheduler
}

/** Replaces this context's scheduler, for tests. */
export function setNetworkScheduler(next: NetworkScheduler | null): void {
  scheduler?.dispose()
  scheduler = next
}

/** Gives reads matching `rule` its priority in every context of the origin. Returns its removal. */
export function addNetworkRule(rule: NetworkRule): () => void {
  return getNetworkScheduler().addRule(rule)
}

export function getNetworkStats(): NetworkStats {
  return getNetworkScheduler().stats()
}

/** The fetch priority hint for a priority. */
export function fetchPriorityOf(priority: NetworkPriority): RequestPriority {
  if (priority === 'interactive' || priority === 'playback') return 'high'
  return priority === 'background' ? 'low' : 'auto'
}

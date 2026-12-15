// SPDX-License-Identifier: MIT

import type { TimelineTrack, TrackSidechain } from '@/types/timeline'

/**
 * Whether a track can duck or key a sidechain. The mixer routes audio tracks
 * only, so a route a document gives a video track could be neither seen nor
 * removed there.
 */
export function isSidechainTrack(track: TimelineTrack): boolean {
  return !track.isGroup && track.kind !== 'video'
}

export function activeSidechains(tracks: readonly TimelineTrack[]): Map<string, TrackSidechain> {
  const routes = new Map<string, TrackSidechain>()
  const ids = new Set(tracks.filter(isSidechainTrack).map((track) => track.id))
  for (const { id, sidechain } of tracks) {
    if (!sidechain?.enabled || sidechain.reductionDb <= 0 || !ids.has(id)) continue
    const sourceTrackIds = sidechain.sourceTrackIds.filter((key) => key !== id && ids.has(key))
    if (sourceTrackIds.length) routes.set(id, { ...sidechain, sourceTrackIds })
  }
  return routes
}

/** Points a sidechain at its sources' new track IDs, dropping any that resolve to none. */
export function remapSidechainSources(
  sidechain: TrackSidechain,
  trackId: string,
  resolve: (sourceTrackId: string) => readonly string[],
): TrackSidechain | undefined {
  const sourceTrackIds = [...new Set(sidechain.sourceTrackIds.flatMap(resolve))].filter(
    (id) => id !== trackId,
  )
  if (!sourceTrackIds.length) return undefined
  const unchanged =
    sourceTrackIds.length === sidechain.sourceTrackIds.length &&
    sourceTrackIds.every((id, i) => id === sidechain.sourceTrackIds[i])
  return unchanged ? sidechain : { ...sidechain, sourceTrackIds }
}

// Keep a peak across zero crossings, even for bass notes. Attack and release
// then describe the time to traverse the full reduction range in dB.
const PEAK_HOLD_SEC = 0.025

export class SidechainDetector {
  private readonly holdSamples: number
  private remaining = 0
  private threshold = 0
  private depth = 0
  private attackStep = 0
  private releaseStep = 0
  private reduction = 0
  private gain = 1

  constructor(
    private readonly sampleRate: number,
    settings: TrackSidechain,
  ) {
    this.holdSamples = Math.round(sampleRate * PEAK_HOLD_SEC)
    this.configure(settings)
  }

  configure(settings: TrackSidechain) {
    this.threshold = 10 ** (settings.thresholdDb / 20)
    this.depth = settings.reductionDb
    this.attackStep = this.depth / Math.max(1, settings.attackSec * this.sampleRate)
    this.releaseStep = this.depth / Math.max(1, settings.releaseSec * this.sampleRate)
    // A shallower depth takes effect at once: releasing the excess at the new
    // depth's rate could hold the track down for minutes.
    if (this.reduction > this.depth) {
      this.reduction = this.depth
      this.gain = 10 ** (-this.depth / 20)
    }
  }

  reset() {
    this.remaining = 0
    this.reduction = 0
    this.gain = 1
  }

  /** Puts it in the deepest state any audio could leave: holding at full reduction. */
  saturate() {
    this.remaining = this.holdSamples
    this.reduction = this.depth
    this.gain = 10 ** (-this.depth / 20)
    return this
  }

  /** Whether the two will give the same gain for every sample from here on. */
  matches(other: SidechainDetector) {
    return this.remaining === other.remaining && this.reduction === other.reduction
  }

  get reductionDb() {
    return this.reduction
  }

  /** Neither holding nor reducing: silence leaves it as it is. */
  get idle() {
    return this.remaining === 0 && this.reduction === 0
  }

  // Test each dry track independently: summing would let quiet voices add up
  // or opposite polarities cancel. Advance just one envelope per sample.
  private triggered(inputs: Float32Array[][], i: number): boolean {
    for (const channels of inputs) {
      if (
        Math.abs(channels[0]?.[i] ?? 0) >= this.threshold ||
        Math.abs(channels[1]?.[i] ?? 0) >= this.threshold
      )
        return true
    }
    return false
  }

  nextGain(inputs: Float32Array[][], i: number): number {
    if (this.triggered(inputs, i)) {
      this.remaining = this.holdSamples
    } else if (this.remaining > 0) {
      this.remaining--
    }
    const next =
      this.remaining > 0
        ? Math.min(this.depth, this.reduction + this.attackStep)
        : Math.max(0, this.reduction - this.releaseStep)
    if (next !== this.reduction) {
      this.reduction = next
      this.gain = 10 ** (-next / 20)
    }
    return this.gain
  }
}

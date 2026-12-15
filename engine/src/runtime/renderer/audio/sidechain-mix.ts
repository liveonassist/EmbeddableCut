// SPDX-License-Identifier: MIT

import type { TimelineTrack, TrackSidechain } from '@/types/timeline'
import { activeSidechains, SidechainDetector } from '@/shared/utils/track-sidechain'

function participantsOf(routes: Map<string, TrackSidechain>): Set<string> {
  const participants = new Set<string>()
  for (const [target, settings] of routes) {
    participants.add(target)
    for (const sourceId of settings.sourceTrackIds) participants.add(sourceId)
  }
  return participants
}

/** The separate buses a mix of these tracks holds beside the main one. */
export function countSidechainBuses(tracks: TimelineTrack[]): number {
  return participantsOf(activeSidechains(tracks)).size
}

export function createSidechainMix(
  tracks: TimelineTrack[],
  sampleRate: number,
  warmed?: ReadonlyMap<string, SidechainDetector>,
) {
  const routes = activeSidechains(tracks)
  if (!routes.size) return null

  const participants = participantsOf(routes)
  const detectors = new Map<string, SidechainDetector>()
  for (const [target, settings] of routes) {
    detectors.set(target, warmed?.get(target) ?? new SidechainDetector(sampleRate, settings))
  }

  // Only participating tracks need a separate bus. Detectors outlive the
  // window buffers so a release can run across a chunk boundary or a gap.
  // Finished windows return their zeroed buffers to a shared pool, so storage
  // follows the most buses one window holds, not every track the export meets.
  const pool: Float32Array[][] = []
  const held: Float32Array[][] = []
  const buses = new Map<string, Float32Array[]>()
  return {
    input(trackId: string, mix: Float32Array[]) {
      if (!participants.has(trackId)) return mix
      let bus = buses.get(trackId)
      if (!bus) {
        const length = mix[0]!.length
        let buffer = pool.pop()
        if (!buffer || buffer[0]!.length < length) buffer = mix.map(() => new Float32Array(length))
        held.push(buffer)
        bus = buffer.map((channel) => channel.subarray(0, length))
        buses.set(trackId, bus)
      }
      return bus
    },
    finish(mix: Float32Array[]) {
      // Tap the post-fader signal before sidechaining, never the return.
      // This also makes reciprocal routes independent of track order.
      const length = mix[0]!.length
      for (const id of participants) {
        const target = buses.get(id)
        const detector = detectors.get(id)
        const inputs: Float32Array[][] = []
        for (const sourceId of routes.get(id)?.sourceTrackIds ?? []) {
          const bus = buses.get(sourceId)
          if (bus) inputs.push(bus)
        }
        // Silence leaves a detector at rest unchanged, so it needn't be stepped.
        const resting = !inputs.length && (!detector || detector.idle)
        if (!target && resting) continue
        for (let i = 0; i < length; i++) {
          const gain = resting ? 1 : detector!.nextGain(inputs, i)
          if (target) {
            mix[0]![i]! += target[0]![i]! * gain
            mix[1]![i]! += target[1]![i]! * gain
          }
        }
      }
      for (const bus of buses.values()) {
        for (const channel of bus) channel.fill(0)
      }
      pool.push(...held)
      held.length = 0
      buses.clear()
    },
  }
}

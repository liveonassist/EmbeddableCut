// SPDX-License-Identifier: MIT

import {
  DEFAULT_NETWORK_PRIORITIES,
  NETWORK_PRIORITIES,
  addNetworkRule,
  getNetworkStats,
  type NetworkPriority,
  type NetworkPurpose,
  type NetworkStats,
} from '@embeddablecut/engine/infrastructure/remote-media/network-scheduler'
import { EditorError } from './errors'

export type { NetworkPriority, NetworkPurpose, NetworkStats }

/** Which reads of URL media a priority applies to. A field left out matches every read. */
export interface NetworkTarget {
  /** Media library ids, as `media.list()` gives them. */
  media?: string | readonly string[]
  purpose?: NetworkPurpose | readonly NetworkPurpose[]
}

export interface NetworkOptions {
  /**
   * Each purpose's priority, in place of the editor's own. Rules from
   * {@link NetworkApi.prioritize} win over these.
   */
  priorities?: Partial<Record<NetworkPurpose, NetworkPriority>>
}

function list<T>(value: T | readonly T[] | undefined): readonly T[] | undefined {
  if (value === undefined) return undefined
  return Array.isArray(value) ? (value as readonly T[]) : [value as T]
}

/**
 * How the editor shares the network between its reads of URL media.
 *
 * The editor ranks each read by what it's for: what the preview shows now
 * first, then what playback needs next, then exports, imports and analysis,
 * then filmstrips and waveforms. On a link too slow for all of them at once,
 * a read waits for more urgent ones, and on a fast link nothing waits. Rules
 * here change a read's priority where the host knows better, as for the clip
 * a reviewer is about to watch.
 */
export class NetworkApi {
  private readonly removals = new Set<() => void>()

  /** @internal Use `editor.network`. */
  constructor(options: NetworkOptions = {}) {
    for (const [purpose, priority] of Object.entries(options.priorities ?? {})) {
      this.prioritize({ purpose: purpose as NetworkPurpose }, priority)
    }
  }

  /**
   * Gives the reads that match `target` a priority, until the returned
   * function removes the rule. Rules apply in every worker and tab of the
   * page's origin, and the latest that matches a read wins.
   *
   * ```ts
   * // The reviewer opened this clip: its filmstrip and frames come first.
   * const release = editor.network.prioritize({ media: clipId }, 'interactive')
   * // Waveforms only matter on this host once everything else has loaded.
   * editor.network.prioritize({ purpose: 'waveform' }, 'background')
   * ```
   *
   * @throws {EditorError} `NETWORK_RULE_INVALID` for a priority or purpose the editor doesn't know.
   */
  prioritize(target: NetworkTarget, priority: NetworkPriority): () => void {
    const purposes = list(target.purpose)
    if (!NETWORK_PRIORITIES.includes(priority)) {
      throw new EditorError('NETWORK_RULE_INVALID', `Unknown network priority: ${String(priority)}`)
    }
    const unknown = purposes?.find((purpose) => !(purpose in DEFAULT_NETWORK_PRIORITIES))
    if (unknown !== undefined) {
      throw new EditorError('NETWORK_RULE_INVALID', `Unknown network purpose: ${String(unknown)}`)
    }
    const remove = addNetworkRule({ media: list(target.media), purposes, priority })
    const release = () => {
      if (!this.removals.delete(release)) return
      remove()
    }
    this.removals.add(release)
    return release
  }

  /** The measured bandwidth, and the reads transferring and waiting at each priority. */
  stats(): NetworkStats {
    return getNetworkStats()
  }

  /** @internal Removes this editor's rules. */
  dispose(): void {
    for (const release of [...this.removals]) release()
  }
}

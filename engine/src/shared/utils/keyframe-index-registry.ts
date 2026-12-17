/**
 * Main-thread keyframe index registry.
 *
 * Maps video source URLs (blob: or http:) to their parsed keyframe
 * timestamp arrays. Populated by media-resolver when blob URLs are
 * created; consumed by VideoFrameExtractor for adaptive backtracking.
 *
 * The prewarm worker receives keyframe data via postMessage and stores
 * its own per-source copy — it does not use this registry.
 */

import { nearestKeyframeBefore } from './mp4-keyframe-parser'

/** Source URL → sorted keyframe timestamps in seconds */
const registry = new Map<string, number[]>()

/**
 * Register a keyframe index for a source URL.
 * Called when resolveMediaUrl() creates a blob URL for a media item.
 */
export function registerKeyframeIndex(srcUrl: string, timestamps: number[]): void {
  registry.set(srcUrl, timestamps)
}

/**
 * Remove a keyframe index when a source URL is revoked.
 * If no srcUrl given, clears the entire registry.
 */
export function clearKeyframeIndex(srcUrl?: string): void {
  if (srcUrl) {
    registry.delete(srcUrl)
  } else {
    registry.clear()
  }
}

/**
 * Get raw keyframe timestamps for a source URL (for forwarding to workers).
 */
export function getKeyframeTimestamps(srcUrl: string): number[] | undefined {
  return registry.get(srcUrl)
}

/**
 * Compute the optimal stream start position for seeking to `targetTimestamp`.
 *
 * If a keyframe index exists for the source, returns the nearest keyframe
 * timestamp at or before the target (with a small safety margin).
 * If no index exists, returns null — callers should fall back to their
 * default fixed backtrack (e.g. 1.0 second).
 *
 * @param srcUrl - Video source URL
 * @param targetTimestamp - Desired timestamp in seconds
 * @param marginSeconds - Safety margin before the keyframe (default 0.05s)
 * @returns Stream start timestamp in seconds, or null if no index available
 */
export function getAdaptiveStreamStart(
  srcUrl: string,
  targetTimestamp: number,
  marginSeconds = 0.05,
): number | null {
  const timestamps = registry.get(srcUrl)
  if (!timestamps || timestamps.length === 0) return null

  const keyframeTime = nearestKeyframeBefore(timestamps, targetTimestamp)
  if (keyframeTime === null) return null

  // Starting just before the keyframe makes mediabunny decode from the one
  // before it, a whole group of pictures early, which about doubles a restart
  // on a long GOP (1080p, 6 s: 270 ms against 120 ms in Chrome). It's kept
  // for Firefox: decoding open-GOP H.264 from a keyframe that isn't an IDR,
  // it showed frames off a sequential decode's for the rest of that group,
  // and exact ones from the earlier start. Chrome and WebKit were exact from
  // either.
  return Math.max(0, keyframeTime - marginSeconds)
}

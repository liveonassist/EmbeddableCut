// SPDX-License-Identifier: MIT

/**
 * What a native timeline draws clips with, from the engine's own caches, so
 * its filmstrips and waveforms are the web timeline's: extracted once,
 * cached in the workspace, and shared with the preview.
 */

import {
  filmstripCache,
  type Filmstrip,
  type FilmstripFrame,
} from '@/features/timeline/services/filmstrip-cache'
import { waveformCache } from '@/features/timeline/services/waveform-cache'
import { resolveMediaUrl } from '@/features/media-library/utils/media-resolver'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { EditorError } from '@embeddablecut/sdk'

/** Hands bytes to the shell and returns their reference (the loopback sink's id). */
export type Upload = (blob: Blob, fileName?: string) => Promise<{ ref?: string; size?: number }>

export interface FilmstripUpdate {
  mediaId: string
  isComplete: boolean
  progress: number
  /** Frames new since the last update, packed one after another in `ref`'s bytes. */
  frames: Array<{ index: number; timestamp: number; offset: number; length: number }>
  ref: string | null
}

/**
 * A frame as JPEG bytes. Frames still being extracted are bitmaps without a
 * URL until they're saved; those are encoded here, as the web timeline
 * draws them straight from the bitmap.
 */
async function frameBytes(frame: FilmstripFrame): Promise<Blob | null> {
  if (frame.url) return (await fetch(frame.url)).blob()
  const bitmap = frame.bitmap
  if (!bitmap || bitmap.width === 0) return null
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
}

function durationOf(mediaId: string): number {
  const media = useMediaLibraryStore.getState().mediaById[mediaId]
  if (!media) throw new EditorError('MEDIA_NOT_FOUND', `No media ${mediaId}`)
  return media.duration
}

/**
 * Follows a media file's filmstrip, extracting it if need be, and sends each
 * batch of new frames once. Returns what stops following.
 */
export function followFilmstrip(
  mediaId: string,
  upload: Upload,
  send: (update: FilmstripUpdate) => void,
): () => void {
  const sent = new Set<number>()
  let stopped = false
  let chain = Promise.resolve()

  const deliver = (filmstrip: Filmstrip) => {
    // Updates arrive faster than frames upload; each waits for the last, and
    // takes only what's still new by then.
    chain = chain.then(async () => {
      if (stopped) return
      const fresh = filmstrip.frames.filter((frame) => !sent.has(frame.index))
      const parts: Blob[] = []
      const frames: FilmstripUpdate['frames'] = []
      let offset = 0
      for (const frame of fresh) {
        try {
          const blob = await frameBytes(frame)
          if (!blob) continue
          parts.push(blob)
          frames.push({ index: frame.index, timestamp: frame.timestamp, offset, length: blob.size })
          offset += blob.size
          sent.add(frame.index)
        } catch {
          // Evicted between the update and now; a later update brings it back.
        }
      }
      if (stopped) return
      const ref =
        parts.length > 0
          ? ((await upload(new Blob(parts, { type: 'image/jpeg' }))).ref ?? null)
          : null
      send({ mediaId, isComplete: filmstrip.isComplete, progress: filmstrip.progress, frames, ref })
    })
  }

  const unsubscribe = filmstripCache.subscribe(mediaId, deliver)
  void resolveMediaUrl(mediaId)
    .then((url) => {
      if (!stopped && url) return filmstripCache.getFilmstrip(mediaId, url, durationOf(mediaId))
      return undefined
    })
    .catch(() => {
      // A media file that can't be read has no filmstrip; its clip says so.
    })

  return () => {
    stopped = true
    unsubscribe()
  }
}

export interface WaveformResult {
  /** Peaks per second per channel, interleaved when `channels` is 2. */
  sampleRate: number
  channels: number
  duration: number
  maxPeak: number
  /** Little-endian float32 peaks. */
  ref: string | null
  size: number
}

/**
 * A media file's waveform at the resolution nearest `pixelsPerSecond`,
 * generated first if it never was.
 */
export async function readWaveform(
  mediaId: string,
  pixelsPerSecond: number,
  upload: Upload,
): Promise<WaveformResult> {
  const url = await resolveMediaUrl(mediaId)
  if (!url) throw new EditorError('MEDIA_NOT_FOUND', `Media ${mediaId} can't be read`)
  const full = await waveformCache.getWaveform(mediaId, url)
  const level = (await waveformCache.getWaveformLevel(mediaId, pixelsPerSecond)) ?? {
    peaks: full.peaks,
    sampleRate: full.sampleRate,
    channels: full.channels,
  }
  const bytes = new Blob([level.peaks.slice().buffer as ArrayBuffer], {
    type: 'application/octet-stream',
  })
  const { ref } = await upload(bytes)
  return {
    sampleRate: level.sampleRate,
    channels: level.channels,
    duration: full.duration,
    maxPeak: full.maxPeak,
    ref: ref ?? null,
    size: bytes.size,
  }
}

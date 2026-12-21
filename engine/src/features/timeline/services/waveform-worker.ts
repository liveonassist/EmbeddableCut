/**
 * Waveform Processing Worker
 *
 * Handles audio sample extraction and waveform generation off the main thread.
 * Uses mediabunny for hardware-accelerated audio decoding.
 * Sends progressive updates as samples are processed.
 */

import {
  createMediabunnyInputSource,
  MEDIA_INPUT_FORMAT_OPTIONS,
} from '@/infrastructure/browser/mediabunny-input-source'
import { getMediaTimeOrigin } from '@/infrastructure/browser/media-time-origin'
import type { ObjectUrlSourceMetadata } from '@/infrastructure/browser/object-url-registry'
import { ensureAc3DecoderRegistered, isAc3AudioCodec } from '@/shared/utils/ac3-decoder'

interface WaveformRequest {
  type: 'generate'
  requestId: string
  blobUrl: string
  blob?: Blob
  sourceMetadata?: ObjectUrlSourceMetadata
  samplesPerSecond: number
  binDurationSec?: number
  startTimeSec?: number
  endTimeSec?: number
}

export interface WaveformProgressResponse {
  type: 'progress'
  requestId: string
  progress: number
}

/** Sent about once a second while the request reads or decodes, so a slow one isn't taken for hung. */
export interface WaveformAliveResponse {
  type: 'alive'
  requestId: string
}

export interface WaveformInitResponse {
  type: 'init'
  requestId: string
  duration: number
  channels: number
  sampleRate: number
  totalSamples: number
  stereo: boolean
}

export interface WaveformChunkResponse {
  type: 'chunk'
  requestId: string
  startIndex: number
  peaks: Float32Array
}

export interface WaveformCompleteResponse {
  type: 'complete'
  requestId: string
  maxPeak: number
}

export interface WaveformErrorResponse {
  type: 'error'
  requestId: string
  error: string
}

type WaveformWorkerMessage = WaveformRequest | { type: 'abort'; requestId: string }
export type WaveformWorkerResponse =
  | WaveformProgressResponse
  | WaveformAliveResponse
  | WaveformInitResponse
  | WaveformChunkResponse
  | WaveformCompleteResponse
  | WaveformErrorResponse

const ALIVE_INTERVAL_MS = 1000

interface ActiveRequest {
  aborted: boolean
  input?: { dispose(): void }
}

// Track active requests for abort support
const activeRequests = new Map<string, ActiveRequest>()

async function getMediabunny() {
  return import('mediabunny')
}

self.onmessage = async (event: MessageEvent<WaveformWorkerMessage>) => {
  const { type } = event.data

  if (type === 'abort') {
    const state = activeRequests.get(event.data.requestId)
    if (state) {
      state.aborted = true
      // Ends a read or a decode that would never get back to checking the flag.
      state.input?.dispose()
    }
    return
  }

  if (type !== 'generate') return

  const {
    requestId,
    blobUrl,
    blob,
    sourceMetadata,
    samplesPerSecond,
    binDurationSec = 30,
    startTimeSec,
    endTimeSec,
  } = event.data
  const state: ActiveRequest = { aborted: false }
  activeRequests.set(requestId, state)

  let lastAliveAt = performance.now()
  const reportAlive = () => {
    const now = performance.now()
    if (now - lastAliveAt < ALIVE_INTERVAL_MS) return
    lastAliveAt = now
    self.postMessage({ type: 'alive', requestId } as WaveformAliveResponse)
  }

  try {
    // Send initial progress
    self.postMessage({ type: 'progress', requestId, progress: 5 } as WaveformProgressResponse)

    // Load mediabunny. Register AC-3 decoder lazily only for matching codecs.
    const mediabunny = await getMediabunny()
    const { Input, AudioSampleSink, ALL_FORMATS } = mediabunny

    if (state.aborted) throw new Error('Aborted')

    // Create input from blob URL
    const source = createMediabunnyInputSource(mediabunny, blobUrl, {
      read: { purpose: 'waveform' },
      metadata: sourceMetadata,
      fallbackBlob: blob,
    })
    // Opening a file with no index, or seeking in it, reads far before any sample comes out.
    source.on('read', reportAlive)
    const input = new Input({
      source,
      formats: ALL_FORMATS,
      formatOptions: MEDIA_INPUT_FORMAT_OPTIONS,
    })
    state.input = input

    // Get primary audio track
    const audioTrack = await input.getPrimaryAudioTrack()
    if (!audioTrack) {
      throw new Error('No audio track found')
    }

    const audioCodec = typeof audioTrack.codec === 'string' ? audioTrack.codec : undefined
    if (isAc3AudioCodec(audioCodec)) {
      await ensureAc3DecoderRegistered()
    }

    self.postMessage({ type: 'progress', requestId, progress: 10 } as WaveformProgressResponse)

    // Get audio metadata
    const trackSampleRate = audioTrack.sampleRate || 0
    const fallbackSampleRate = trackSampleRate > 0 ? trackSampleRate : 48000
    const channels = audioTrack.numberOfChannels || 1
    // Peaks are laid out in source time; the sink reads file time.
    const origin = await getMediaTimeOrigin(input)
    const duration = (await audioTrack.computeDuration()) - origin
    const decodeStartTime = Math.max(
      0,
      Math.min(duration, Number.isFinite(startTimeSec) ? (startTimeSec as number) : 0),
    )
    const decodeEndTime = Math.max(
      decodeStartTime,
      Math.min(duration, Number.isFinite(endTimeSec) ? (endTimeSec as number) : duration),
    )
    const decodeDuration = Math.max(0.001, decodeEndTime - decodeStartTime)

    if (state.aborted) throw new Error('Aborted')

    // Create audio sample sink
    const sink = new AudioSampleSink(audioTrack)

    const stereo = channels >= 2
    const numOutputSamples = Math.max(1, Math.ceil(duration * samplesPerSecond))
    const peakCount = numOutputSamples * (stereo ? 2 : 1)
    const peaks = new Float32Array(peakCount)
    const binSampleCount = Math.max(
      1,
      Math.round(samplesPerSecond * binDurationSec * (stereo ? 2 : 1)),
    )
    let processedEndTimeSec = 0
    const outputChannelCount = stereo ? 2 : 1
    const rangeOutputStart = Math.max(
      0,
      Math.min(peakCount, Math.floor(decodeStartTime * samplesPerSecond) * outputChannelCount),
    )
    const rangeOutputEnd = Math.max(
      rangeOutputStart,
      Math.min(peakCount, Math.ceil(decodeEndTime * samplesPerSecond) * outputChannelCount),
    )
    let nextChunkStart = rangeOutputStart
    let maxPeak = 0

    self.postMessage({ type: 'progress', requestId, progress: 20 } as WaveformProgressResponse)
    self.postMessage({
      type: 'init',
      requestId,
      duration,
      channels,
      sampleRate: samplesPerSecond,
      totalSamples: peakCount,
      stereo,
    } as WaveformInitResponse)

    const emitChunk = (start: number, end: number) => {
      if (end <= start) return
      const chunk = peaks.slice(start, end)
      self.postMessage(
        {
          type: 'chunk',
          requestId,
          startIndex: start,
          peaks: chunk,
        } as WaveformChunkResponse,
        { transfer: [chunk.buffer] },
      )
    }

    // Decoded channels are copied into buffers reused across samples, grown as
    // needed: a fresh array per channel per sample was ~340k for an hour of stereo.
    const channelData: Float32Array[] = []
    let lastProgress = 20

    // Process samples
    for await (const sample of sink.samples(decodeStartTime + origin, decodeEndTime + origin)) {
      try {
        if (state.aborted) {
          throw new Error('Aborted')
        }

        // Avoid toAudioBuffer() in workers (AudioBuffer is not available in worker globals).
        const frameCount = sample.numberOfFrames
        const channelCount = Math.max(1, sample.numberOfChannels)
        const sampleData = sample as {
          sampleRate?: number
          timestamp?: number
          duration?: number
        }
        const sampleRate =
          sampleData.sampleRate && sampleData.sampleRate > 0
            ? sampleData.sampleRate
            : fallbackSampleRate
        const sampleDurationSec =
          sampleData.duration && sampleData.duration > 0
            ? sampleData.duration
            : frameCount / sampleRate
        // Frames before zero (AAC's priming) fall outside the range below.
        const sampleTimestampSec = Number.isFinite(sampleData.timestamp)
          ? (sampleData.timestamp as number) - origin
          : processedEndTimeSec
        const channelsToCopy = stereo ? Math.min(2, channelCount) : channelCount
        for (let c = 0; c < channelsToCopy; c++) {
          let ch = channelData[c]
          if (!ch || ch.length < frameCount) {
            ch = new Float32Array(frameCount)
            channelData[c] = ch
          }
          sample.copyTo(ch, { planeIndex: c, format: 'f32-planar' })
        }

        for (let i = 0; i < frameCount; i++) {
          const frameTimeSec = sampleTimestampSec + i / sampleRate
          if (frameTimeSec < decodeStartTime || frameTimeSec >= decodeEndTime) {
            continue
          }
          const outputIndex = Math.min(
            numOutputSamples - 1,
            Math.floor(frameTimeSec * samplesPerSecond),
          )

          if (stereo) {
            // Timeline stereo display only needs the first two channels. Avoid
            // copying surround channels for 5.1/7.1 sources during waveform prep.
            const lPeak = Math.abs(channelData[0]![i] ?? 0)
            const rPeak = Math.abs(channelData[Math.min(1, channelsToCopy - 1)]![i] ?? 0)
            const lIdx = outputIndex * 2
            const rIdx = outputIndex * 2 + 1
            if (lPeak > peaks[lIdx]!) {
              peaks[lIdx] = lPeak
              if (lPeak > maxPeak) maxPeak = lPeak
            }
            if (rPeak > peaks[rIdx]!) {
              peaks[rIdx] = rPeak
              if (rPeak > maxPeak) maxPeak = rPeak
            }
          } else {
            // Mono: mix all channels
            let sum = 0
            for (let c = 0; c < channelCount; c++) {
              sum += channelData[c]![i] ?? 0
            }
            const peak = Math.abs(sum / channelCount)
            if (peak > peaks[outputIndex]!) {
              peaks[outputIndex] = peak
              if (peak > maxPeak) maxPeak = peak
            }
          }
        }

        processedEndTimeSec = Math.max(processedEndTimeSec, sampleTimestampSec + sampleDurationSec)

        // Flush full bins that can no longer change.
        const completedOutputExclusive = Math.min(
          rangeOutputEnd,
          Math.floor(processedEndTimeSec * samplesPerSecond) * outputChannelCount,
        )
        while (nextChunkStart + binSampleCount <= completedOutputExclusive) {
          const end = nextChunkStart + binSampleCount
          emitChunk(nextChunkStart, end)
          nextChunkStart = end
        }

        // Update progress (20-80% range for sample extraction)
        const progress =
          20 +
          Math.min(
            60,
            Math.round(
              ((processedEndTimeSec - decodeStartTime) / Math.max(decodeDuration, 0.001)) * 60,
            ),
          )
        // Only when it moves: every sample (an AAC packet is 21 ms) woke the
        // main thread, ~170k times for an hour, for 61 distinct values.
        if (progress !== lastProgress) {
          lastProgress = progress
          self.postMessage({ type: 'progress', requestId, progress } as WaveformProgressResponse)
        }
        reportAlive()
      } finally {
        // Always close the sample to prevent resource leaks
        sample.close()
      }
    }

    if (state.aborted) throw new Error('Aborted')

    self.postMessage({ type: 'progress', requestId, progress: 80 } as WaveformProgressResponse)

    // Flush remaining tail.
    if (nextChunkStart < rangeOutputEnd) {
      emitChunk(nextChunkStart, rangeOutputEnd)
    }

    self.postMessage({ type: 'progress', requestId, progress: 90 } as WaveformProgressResponse)
    self.postMessage({ type: 'progress', requestId, progress: 95 } as WaveformProgressResponse)

    // Send completion marker with peak stats.
    const response: WaveformCompleteResponse = {
      type: 'complete',
      requestId,
      maxPeak,
    }
    self.postMessage(response)
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Unknown error'
    if (!state.aborted) {
      self.postMessage({ type: 'error', requestId, error } as WaveformErrorResponse)
    }
  } finally {
    state.input?.dispose()
    activeRequests.delete(requestId)
  }
}

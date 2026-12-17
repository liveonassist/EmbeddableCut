/**
 * Audio Decode Worker
 *
 * Runs the expensive full-audio decode off the main thread: mediabunny decode →
 * downmix to stereo → downsample → Int16. Decoded bins are streamed back as
 * transferable Int16 PCM so the main thread only has to persist them and wrap
 * the assembled result in an AudioBuffer (a cheap memcpy).
 *
 * AudioBuffer / OfflineAudioContext are unavailable in workers, so all DSP runs
 * on plain TypedArrays via the shared audio-decode-dsp module.
 */

import {
  createMediabunnyInputSource,
  MEDIA_INPUT_FORMAT_OPTIONS,
} from '@/infrastructure/browser/mediabunny-input-source'
import { getMediaTimeOrigin } from '@/infrastructure/browser/media-time-origin'
import type { RemoteRequestMetadata } from '@/infrastructure/remote-media/remote-fetch'
import { writeDecodedPreviewAudioToRoot } from '@/infrastructure/storage/workspace-fs/decoded-preview-audio'
import { createLogger } from '@/shared/logging/logger'
import { ensureAc3DecoderRegistered, isAc3AudioCodec } from '@/shared/utils/ac3-decoder'
import { PlacedStereoBinWriter } from '@/shared/utils/audio-sample-placement'
import {
  buildDownsampledStereo,
  downmixToStereo,
  int16ToFloat32Into,
  produceDecodedBin,
  type DecodedAudioBinData,
} from './audio-decode-dsp'
import type {
  AudioAssembleBinsRequest,
  AudioAssembledResponse,
  AudioDecodeBinResponse,
  AudioDecodeCompleteResponse,
  AudioDecodeErrorResponse,
  AudioDecodeWindowResponse,
  AudioDecodeWorkerMessage,
} from './audio-decode-worker.types'

const log = createLogger('AudioDecodeWorker')

interface DecodeSampleData {
  numberOfFrames?: number
  numberOfChannels?: number
  sampleRate?: number
  timestamp?: number
  duration?: number
  copyTo: (destination: Float32Array, options: { planeIndex: number; format: 'f32-planar' }) => void
  close: () => void
}

function extractStereoChunk(sample: DecodeSampleData): {
  left: Float32Array
  right: Float32Array
  frameCount: number
} | null {
  const frameCount = Math.max(0, sample.numberOfFrames ?? 0)
  const channelCount = Math.max(1, sample.numberOfChannels ?? 1)
  if (frameCount === 0) {
    return null
  }
  const channels: Float32Array[] = []
  for (let c = 0; c < channelCount; c++) {
    const channelData = new Float32Array(frameCount)
    sample.copyTo(channelData, { planeIndex: c, format: 'f32-planar' })
    channels.push(channelData)
  }
  const { left, right } = downmixToStereo(channels, frameCount)
  return { left, right, frameCount }
}

async function persistBinToWorkspace(
  root: FileSystemDirectoryHandle,
  mediaId: string,
  bin: DecodedAudioBinData,
): Promise<void> {
  await writeDecodedPreviewAudioToRoot(root, {
    id: `${mediaId}:bin:${bin.binIndex}`,
    mediaId,
    kind: 'bin',
    binIndex: bin.binIndex,
    left: bin.left.buffer as ArrayBuffer,
    right: bin.right.buffer as ArrayBuffer,
    frames: bin.frames,
    sampleRate: bin.sampleRate,
    createdAt: Date.now(),
  })
}

async function decode(
  message: Extract<AudioDecodeWorkerMessage, { type: 'decode' }>,
): Promise<void> {
  const {
    requestId,
    mediaId,
    src,
    sourceMetadata,
    fallbackBlob,
    binDurationSec,
    storageSampleRate,
    workspaceRoot,
  } = message

  const mb = await import('mediabunny')
  const input = new mb.Input({
    formats: mb.ALL_FORMATS,
    formatOptions: MEDIA_INPUT_FORMAT_OPTIONS,
    source: createMediabunnyInputSource(mb, src, {
      read: { purpose: 'playback' },
      metadata: sourceMetadata ?? null,
      fallbackBlob: fallbackBlob ?? null,
    }),
  })

  try {
    const audioTrack = await input.getPrimaryAudioTrack()
    if (!audioTrack) {
      throw new Error(`No audio track found for media ${mediaId}`)
    }

    const audioCodec = typeof audioTrack.codec === 'string' ? audioTrack.codec : undefined
    if (isAc3AudioCodec(audioCodec)) {
      await ensureAc3DecoderRegistered()
    }

    const sink = new mb.AudioSampleSink(audioTrack)

    // Persist the bin (when we own the workspace handle) BEFORE transferring its
    // buffers to the main thread — transfer neuters the ArrayBuffers, so the
    // write must read them first.
    const bins = new PlacedStereoBinWriter(
      await getMediaTimeOrigin(input),
      binDurationSec,
      async ({ binIndex, leftChunks, rightChunks, frames, sampleRate }) => {
        const bin = produceDecodedBin(
          binIndex,
          leftChunks,
          rightChunks,
          frames,
          sampleRate,
          storageSampleRate,
        )
        if (workspaceRoot) {
          await persistBinToWorkspace(workspaceRoot, mediaId, bin)
        }

        const response: AudioDecodeBinResponse = {
          type: 'bin',
          requestId,
          binIndex: bin.binIndex,
          frames: bin.frames,
          sampleRate: bin.sampleRate,
          left: bin.left.buffer as ArrayBuffer,
          right: bin.right.buffer as ArrayBuffer,
        }
        self.postMessage(response, { transfer: [response.left, response.right] })
      },
    )

    for await (const sample of sink.samples() as AsyncIterable<DecodeSampleData>) {
      try {
        const chunk = extractStereoChunk(sample)
        if (!chunk) {
          continue
        }
        await bins.add(
          chunk,
          Number.isFinite(sample.timestamp) ? Number(sample.timestamp) : null,
          sample.sampleRate && sample.sampleRate > 0 ? sample.sampleRate : 48000,
        )
      } finally {
        sample.close()
      }
    }
    const binIndex = await bins.finish()

    const complete: AudioDecodeCompleteResponse = {
      type: 'complete',
      requestId,
      totalBins: binIndex,
    }
    self.postMessage(complete)
  } finally {
    input.dispose()
  }
}

/**
 * Decode a single playback window for fast preview start. Mirrors the
 * main-thread decodeAudioWindow but uses AudioSampleSink (AudioBuffer is not
 * available in workers) and returns Float32 stereo for direct playback.
 */
function getDecodeSampleEndTime(sample: DecodeSampleData): number | null {
  if (
    !Number.isFinite(sample.timestamp) ||
    !Number.isFinite(sample.duration) ||
    Number(sample.duration) <= 0
  ) {
    return null
  }
  return Number(sample.timestamp) + Number(sample.duration)
}

/**
 * A source opened for its playback windows. Playback asks for a window every
 * couple of seconds, and opening the source for each parsed its container's
 * index again, which for a long MP4 is tens of megabytes.
 */
interface WindowSource {
  input: InstanceType<typeof import('mediabunny').Input>
  sink: InstanceType<typeof import('mediabunny').AudioSampleSink>
  origin: number
  /** Windows decoding from it, which keep it open. */
  users: number
  idleTimer: ReturnType<typeof setTimeout> | null
}

const WINDOW_SOURCE_IDLE_MS = 30_000
const MAX_WINDOW_SOURCES = 2
/** Least recently used first. */
const windowSources = new Map<string, Promise<WindowSource>>()

function windowSourceKey(
  mediaId: string,
  src: string | Blob,
  remote: RemoteRequestMetadata | undefined,
): string {
  // A Blob arrives as a new copy with every message; the media and its size name it.
  const source = typeof src === 'string' ? src : `blob:${src.size}`
  // A host can renew a URL's headers without changing the URL, and an input
  // keeps reading with the headers it was opened with.
  return `${mediaId}\u0000${source}\u0000${JSON.stringify(remote ?? null)}`
}

async function openWindowSource(
  message: Extract<AudioDecodeWorkerMessage, { type: 'decode-window' }>,
): Promise<WindowSource> {
  const mb = await import('mediabunny')
  const input = new mb.Input({
    formats: mb.ALL_FORMATS,
    formatOptions: MEDIA_INPUT_FORMAT_OPTIONS,
    source: createMediabunnyInputSource(mb, message.src, {
      read: { purpose: 'playback' },
      metadata: message.sourceMetadata ?? null,
      fallbackBlob: message.fallbackBlob ?? null,
    }),
  })
  try {
    const audioTrack = await input.getPrimaryAudioTrack()
    if (!audioTrack) {
      throw new Error(`No audio track found for media ${message.mediaId}`)
    }

    const audioCodec = typeof audioTrack.codec === 'string' ? audioTrack.codec : undefined
    if (isAc3AudioCodec(audioCodec)) {
      await ensureAc3DecoderRegistered()
    }

    return {
      input,
      sink: new mb.AudioSampleSink(audioTrack),
      origin: await getMediaTimeOrigin(input),
      users: 0,
      idleTimer: null,
    }
  } catch (error) {
    input.dispose()
    throw error
  }
}

async function acquireWindowSource(
  message: Extract<AudioDecodeWorkerMessage, { type: 'decode-window' }>,
): Promise<{ source: WindowSource; release: () => void }> {
  const key = windowSourceKey(message.mediaId, message.src, message.sourceMetadata?.remote)
  let opening = windowSources.get(key)
  if (opening) {
    windowSources.delete(key)
  } else {
    opening = openWindowSource(message)
    void opening.catch(() => {
      if (windowSources.get(key) === opening) windowSources.delete(key)
    })
  }
  windowSources.set(key, opening)
  while (windowSources.size > MAX_WINDOW_SOURCES) {
    const [oldestKey, oldest] = windowSources.entries().next().value!
    windowSources.delete(oldestKey)
    // One in use closes when its last window releases it.
    void oldest.then(
      (source) => {
        if (source.users === 0) source.input.dispose()
      },
      () => {},
    )
  }

  const source = await opening
  source.users += 1
  if (source.idleTimer !== null) {
    clearTimeout(source.idleTimer)
    source.idleTimer = null
  }
  return {
    source,
    release: () => {
      source.users -= 1
      if (source.users > 0) return
      if (windowSources.get(key) !== opening) {
        source.input.dispose()
        return
      }
      source.idleTimer = setTimeout(() => {
        if (source.users > 0 || windowSources.get(key) !== opening) return
        windowSources.delete(key)
        source.input.dispose()
      }, WINDOW_SOURCE_IDLE_MS)
    },
  }
}

async function decodeWindow(
  message: Extract<AudioDecodeWorkerMessage, { type: 'decode-window' }>,
): Promise<void> {
  const { requestId, mediaId, startTime, durationSeconds, storageSampleRate } = message
  const mode = message.mode ?? 'targeted'

  const { source, release } = await acquireWindowSource(message)
  try {
    const { sink, origin } = source
    // The window is asked for and answered in source time; the sink reads file time.
    const safeStartTime = Math.max(0, startTime) + origin
    const targetCoverageEndTime = safeStartTime + Math.max(0.5, durationSeconds)

    let sliceStartTime: number | null = null
    let coverageEndTime = safeStartTime
    let sampleRate = 48000
    let totalFrames = 0
    const leftChunks: Float32Array[] = []
    const rightChunks: Float32Array[] = []
    const seenSampleKeys = new Set<string>()

    const append = (sample: DecodeSampleData) => {
      const timestamp = Number.isFinite(sample.timestamp)
        ? (sample.timestamp as number)
        : coverageEndTime
      const duration = Number.isFinite(sample.duration) ? (sample.duration as number) : 0

      const dedupeKey = `${timestamp}:${duration}`
      if (seenSampleKeys.has(dedupeKey)) {
        return
      }
      const chunk = extractStereoChunk(sample)
      if (!chunk) {
        return
      }
      seenSampleKeys.add(dedupeKey)

      if (sliceStartTime === null) {
        sliceStartTime = timestamp
      }
      coverageEndTime = Math.max(coverageEndTime, timestamp + duration)
      if (sample.sampleRate && sample.sampleRate > 0) {
        sampleRate = sample.sampleRate
      }

      leftChunks.push(chunk.left)
      rightChunks.push(chunk.right)
      totalFrames += chunk.frameCount
    }

    if (mode === 'sequential') {
      // Some custom decoders can only advance from the beginning. Decode and
      // discard early samples, retaining Float32 chunks only for this window.
      for await (const sample of sink.samples() as AsyncIterable<DecodeSampleData>) {
        try {
          const sampleStartTime = Number.isFinite(sample.timestamp)
            ? Number(sample.timestamp)
            : null
          const sampleEndTime = getDecodeSampleEndTime(sample)
          if (sampleEndTime !== null && sampleEndTime <= safeStartTime) {
            continue
          }
          if (sampleStartTime !== null && sampleStartTime >= targetCoverageEndTime) {
            break
          }
          append(sample)
        } finally {
          sample.close()
        }
        if (coverageEndTime >= targetCoverageEndTime) {
          break
        }
      }
    } else {
      const initialSample = (await sink.getSample(safeStartTime)) as DecodeSampleData | null
      let initialSampleEndTime: number | null = null
      if (initialSample) {
        try {
          append(initialSample)
          initialSampleEndTime = getDecodeSampleEndTime(initialSample)
        } finally {
          initialSample.close()
        }
      }

      const iteratorStartTime =
        initialSampleEndTime === null
          ? safeStartTime
          : Math.max(safeStartTime, initialSampleEndTime)
      if (coverageEndTime < targetCoverageEndTime) {
        for await (const sample of sink.samples(
          iteratorStartTime,
          targetCoverageEndTime,
        ) as AsyncIterable<DecodeSampleData>) {
          try {
            append(sample)
          } finally {
            sample.close()
          }
          if (coverageEndTime >= targetCoverageEndTime) {
            break
          }
        }
      }
    }

    if (totalFrames <= 0 || sliceStartTime === null) {
      throw new Error(`Audio window decode produced no output for media ${mediaId}`)
    }

    const ds = buildDownsampledStereo(
      leftChunks,
      rightChunks,
      totalFrames,
      sampleRate,
      storageSampleRate,
    )
    const response: AudioDecodeWindowResponse = {
      type: 'window',
      requestId,
      startTime: sliceStartTime - origin,
      frames: ds.frames,
      sampleRate: ds.sampleRate,
      left: ds.left.buffer as ArrayBuffer,
      right: ds.right.buffer as ArrayBuffer,
    }
    self.postMessage(response, { transfer: [response.left, response.right] })
  } finally {
    release()
  }
}

/** Reassemble persisted Int16 bins into Float32 stereo channels off-thread. */
function assembleBins(message: AudioAssembleBinsRequest): void {
  const { requestId, totalFrames, bins } = message
  const left = new Float32Array(totalFrames)
  const right = new Float32Array(totalFrames)

  let offset = 0
  for (const bin of bins) {
    int16ToFloat32Into(new Int16Array(bin.left), left, offset)
    int16ToFloat32Into(new Int16Array(bin.right), right, offset)
    offset += bin.frames
  }

  const response: AudioAssembledResponse = {
    type: 'assembled',
    requestId,
    frames: totalFrames,
    left: left.buffer as ArrayBuffer,
    right: right.buffer as ArrayBuffer,
  }
  self.postMessage(response, { transfer: [response.left, response.right] })
}

self.onmessage = async (event: MessageEvent<AudioDecodeWorkerMessage>) => {
  const message = event.data

  try {
    if (message.type === 'decode') {
      await decode(message)
    } else if (message.type === 'decode-window') {
      await decodeWindow(message)
    } else if (message.type === 'assemble-bins') {
      assembleBins(message)
    }
  } catch (err) {
    log.warn('Audio decode worker failed', {
      mediaId: 'mediaId' in message ? message.mediaId : undefined,
      type: message.type,
      err,
    })
    const response: AudioDecodeErrorResponse = {
      type: 'error',
      requestId: message.requestId,
      error: err instanceof Error ? err.message : String(err),
    }
    self.postMessage(response)
  }
}

export {}

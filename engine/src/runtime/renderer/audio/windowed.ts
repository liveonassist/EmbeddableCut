/**
 * Windowed mixing for long, non-stateful audio timelines: fixed-size chunks
 * are decoded, mixed and yielded in order, so memory stays bounded.
 */

import type { CompositionInputProps } from '@/types/export'
import { createLogger } from '@/shared/logging/logger'
import {
  evaluateAudioFadeInCurve,
  evaluateAudioFadeOutCurve,
  type AudioClipFadeSpan,
} from '@/shared/utils/audio-fade-curve'
import { ensureAc3DecoderRegistered, isAc3AudioCodec } from '@/shared/utils/ac3-decoder'
import {
  createMediabunnyInputSource,
  MEDIA_INPUT_FORMAT_OPTIONS,
} from '@/infrastructure/browser/mediabunny-input-source'
import { getMediaTimeOrigin } from '@/infrastructure/browser/media-time-origin'
import { resolveMediaUrls } from '@/runtime/renderer/deps/media-library-contract'
import { activeSidechains, SidechainDetector } from '@/shared/utils/track-sidechain'
import type { AudioProcessingConfig, AudioSegment, DecodedAudio } from './types'
import { decodeAudioFromSource, decodeAudioRangeFromSink } from './decode'
import { applyAnimatedVolume, applyVolume, dbToGain, resample } from './dsp'
import { applyDucking, collectDuckingSources, type DuckingSource } from './ducking'
import { downmixToOutputChannels, softClipAudioMix } from './mixdown'
import { createSidechainMix } from './sidechain-mix'
import { processAudioSegment } from './pipeline'
import { resolveSubCompMediaUrls } from './media-urls'
import { extractAudioSegments, supportsWindowedAudioSegment } from './planning'

const log = createLogger('CanvasAudio/windowed')

const STREAMING_AUDIO_CHUNK_SECONDS = 30
const MAX_IDLE_AUDIO_DECODER_SESSIONS = 8

type FramesToSamples = (frames: number | undefined) => number

function applyClipFadeSpanToWindow(
  output: Float32Array,
  span: AudioClipFadeSpan,
  segmentOffsetSamples: number,
  toSamples: FramesToSamples,
): void {
  // A clip cut by an export range has its span start before the segment.
  const spanStart = Math.sign(span.startFrame) * toSamples(Math.abs(span.startFrame))
  const spanEnd = spanStart + toSamples(span.durationInFrames)
  const fadeInSamples = Math.min(spanEnd - spanStart, toSamples(span.fadeInFrames))
  const fadeOutSamples = Math.min(spanEnd - spanStart, toSamples(span.fadeOutFrames))

  for (let i = 0; i < output.length; i++) {
    const globalIndex = segmentOffsetSamples + i
    if (globalIndex < spanStart || globalIndex >= spanEnd) continue
    if (fadeInSamples > 0 && globalIndex < spanStart + fadeInSamples) {
      const progress = (globalIndex - spanStart) / Math.max(1, fadeInSamples)
      output[i] =
        output[i]! * evaluateAudioFadeInCurve(progress, span.fadeInCurve, span.fadeInCurveX)
    }
    const fadeOutStart = spanEnd - fadeOutSamples
    if (fadeOutSamples > 0 && globalIndex >= fadeOutStart) {
      const progress = (globalIndex - fadeOutStart) / Math.max(1, fadeOutSamples)
      output[i] =
        output[i]! * evaluateAudioFadeOutCurve(progress, span.fadeOutCurve, span.fadeOutCurveX)
    }
  }
}

function applyClipFadeSpansToWindow(
  output: Float32Array,
  segment: AudioSegment,
  segmentOffsetSamples: number,
  toSamples: FramesToSamples,
): void {
  for (const span of segment.clipFadeSpans ?? []) {
    applyClipFadeSpanToWindow(output, span, segmentOffsetSamples, toSamples)
  }
}

function applyBasicFadesToWindow(
  output: Float32Array,
  segment: AudioSegment,
  segmentOffsetSamples: number,
  totalSegmentSamples: number,
  toSamples: FramesToSamples,
): void {
  const contentStart =
    toSamples(segment.contentStartOffsetFrames) + toSamples(segment.fadeInDelayFrames)
  const contentEnd = Math.max(
    contentStart,
    totalSegmentSamples -
      toSamples(segment.contentEndOffsetFrames) -
      toSamples(segment.fadeOutLeadFrames),
  )
  const fadeInSamples = toSamples(segment.fadeInFrames)
  const fadeOutSamples = toSamples(segment.fadeOutFrames)
  const fadeOutStart = Math.max(contentStart, contentEnd - fadeOutSamples)

  for (let i = 0; i < output.length; i++) {
    const globalIndex = segmentOffsetSamples + i
    if (globalIndex < contentStart || globalIndex >= contentEnd) {
      output[i] = 0
    } else if (fadeInSamples > 0 && globalIndex < contentStart + fadeInSamples) {
      const progress = (globalIndex - contentStart) / fadeInSamples
      output[i] =
        output[i]! * evaluateAudioFadeInCurve(progress, segment.fadeInCurve, segment.fadeInCurveX)
    } else if (fadeOutSamples > 0 && globalIndex >= fadeOutStart) {
      const progress = (globalIndex - fadeOutStart) / fadeOutSamples
      output[i] =
        output[i]! *
        evaluateAudioFadeOutCurve(progress, segment.fadeOutCurve, segment.fadeOutCurveX)
    }
  }
}

function applyCrossfadesToWindow(
  output: Float32Array,
  segment: AudioSegment,
  segmentOffsetSamples: number,
  totalSegmentSamples: number,
  toSamples: FramesToSamples,
): void {
  const crossfadeIn = toSamples(segment.crossfadeFadeInFrames)
  const crossfadeOut = toSamples(segment.crossfadeFadeOutFrames)
  const fadeOutStart = totalSegmentSamples - crossfadeOut
  for (let i = 0; i < output.length; i++) {
    const globalIndex = segmentOffsetSamples + i
    if (crossfadeIn > 0 && globalIndex < crossfadeIn) {
      output[i] = output[i]! * Math.sin(((globalIndex / crossfadeIn) * Math.PI) / 2)
    }
    if (crossfadeOut > 0 && globalIndex >= fadeOutStart) {
      output[i] =
        output[i]! * Math.cos((((globalIndex - fadeOutStart) / crossfadeOut) * Math.PI) / 2)
    }
  }
}

function applyWindowedSegmentFades(
  samples: Float32Array,
  segment: AudioSegment,
  segmentOffsetSamples: number,
  totalSegmentSamples: number,
  sampleRate: number,
  fps: number,
): Float32Array {
  const output = new Float32Array(samples)
  const toSamples: FramesToSamples = (frames) =>
    Math.max(0, Math.floor(((frames ?? 0) / fps) * sampleRate))

  if (segment.clipFadeSpans?.length) {
    applyClipFadeSpansToWindow(output, segment, segmentOffsetSamples, toSamples)
  } else {
    applyBasicFadesToWindow(output, segment, segmentOffsetSamples, totalSegmentSamples, toSamples)
  }
  applyCrossfadesToWindow(output, segment, segmentOffsetSamples, totalSegmentSamples, toSamples)

  return output
}

interface AudioWindowIntersection {
  segmentStart: number
  segmentLength: number
  intersectionStart: number
  intersectionEnd: number
}

interface WindowedAudioDecoderPool {
  decode: (
    segment: AudioSegment,
    startTime: number,
    endTime: number,
    continues: boolean,
  ) => Promise<DecodedAudio | null>
  release: (src: string) => Promise<void>
  endWindow: () => Promise<void>
  dispose: () => Promise<void>
}

async function createWindowedAudioDecoderPool(): Promise<WindowedAudioDecoderPool> {
  const mb = await import('mediabunny')
  type Session = {
    input: InstanceType<typeof mb.Input>
    /** Null for a file that has no audio stream, such as a silent video. */
    sink: InstanceType<typeof mb.AudioSampleSink> | null
    /** In source time; `origin` is where it starts in the file's. */
    duration: number
    origin: number
  }
  const sessions = new Map<string, Promise<Session>>()
  const idleSources = new Set<string>()
  let activeSources = new Set<string>()
  let nextWindowSources = new Set<string>()

  const release = async (src: string): Promise<void> => {
    const session = sessions.get(src)
    sessions.delete(src)
    idleSources.delete(src)
    const opened = await session?.catch(() => undefined)
    opened?.input.dispose()
  }

  const trimIdleSources = async (limit: number): Promise<void> => {
    for (const src of idleSources) {
      if (idleSources.size <= limit) break
      await release(src)
    }
  }

  const getSession = async (src: string, continues: boolean): Promise<Session> => {
    const existing = sessions.get(src)
    if (continues) {
      activeSources.add(src)
      nextWindowSources.add(src)
    }
    idleSources.delete(src)
    if (!activeSources.has(src)) {
      if (idleSources.size === MAX_IDLE_AUDIO_DECODER_SESSIONS) {
        await trimIdleSources(MAX_IDLE_AUDIO_DECODER_SESSIONS - 1)
      }
      idleSources.add(src)
    }
    if (existing) {
      sessions.delete(src)
      sessions.set(src, existing)
      return existing
    }
    const created = (async () => {
      const input = new mb.Input({
        formats: mb.ALL_FORMATS,
        formatOptions: MEDIA_INPUT_FORMAT_OPTIONS,
        source: createMediabunnyInputSource(mb, src, { read: { purpose: 'export' } }),
      })
      try {
        const track = await input.getPrimaryAudioTrack()
        if (!track) return { input, sink: null, duration: 0, origin: 0 }
        const origin = await getMediaTimeOrigin(input)
        return {
          input,
          sink: new mb.AudioSampleSink(track),
          duration: (await input.computeDuration()) - origin,
          origin,
        }
      } catch (error) {
        input.dispose()
        throw error
      }
    })()
    sessions.set(src, created)
    return created
  }

  return {
    async decode(segment, startTime, endTime, continues) {
      try {
        const session = await getSession(segment.src, continues)
        if (!session.sink) return null
        return await decodeAudioRangeFromSink(
          session.sink,
          segment.itemId,
          Math.max(0, startTime) + session.origin,
          Math.min(session.duration, endTime) + session.origin,
        )
      } catch (error) {
        log.warn('Persistent audio decoder failed; retrying with isolated decoder', {
          itemId: segment.itemId,
          error,
        })
        return decodeAudioFromSource(
          segment.src,
          segment.itemId,
          startTime,
          endTime,
          segment.audioCodec,
        )
      }
    },
    release,
    async endWindow() {
      // Keep clips that cross a window edge out of the LRU so stacked clips do
      // not evict one another before the next window can use them.
      activeSources = nextWindowSources
      nextWindowSources = new Set()
      idleSources.clear()
      for (const src of sessions.keys()) {
        if (!activeSources.has(src)) idleSources.add(src)
      }
      await trimIdleSources(MAX_IDLE_AUDIO_DECODER_SESSIONS)
    },
    async dispose() {
      await Promise.all([...sessions.keys()].map(release))
    },
  }
}

function resolveAudioWindowIntersection(
  segment: AudioSegment,
  chunkStart: number,
  chunkEnd: number,
  sampleRate: number,
  fps: number,
): AudioWindowIntersection | null {
  const segmentStart = Math.floor((segment.startFrame / fps) * sampleRate)
  const segmentLength = Math.max(0, Math.ceil((segment.durationFrames / fps) * sampleRate))
  const intersectionStart = Math.max(chunkStart, segmentStart)
  const intersectionEnd = Math.min(chunkEnd, segmentStart + segmentLength)
  if (intersectionEnd <= intersectionStart) return null
  return { segmentStart, segmentLength, intersectionStart, intersectionEnd }
}

function collectLastWindowedDecoderUses(
  segments: AudioSegment[],
  totalSamples: number,
  chunkSamples: number,
  sampleRate: number,
  fps: number,
): Map<string, { segment: AudioSegment; chunkStart: number }> {
  const lastUses = new Map<string, { segment: AudioSegment; chunkStart: number }>()
  for (const segment of segments) {
    if (!supportsWindowedAudioSegment(segment)) continue
    const intersection = resolveAudioWindowIntersection(segment, 0, totalSamples, sampleRate, fps)
    if (!intersection) continue

    const chunkStart = Math.floor((intersection.intersectionEnd - 1) / chunkSamples) * chunkSamples
    // Within the last window, release after the last segment in mix order.
    if (chunkStart >= (lastUses.get(segment.src)?.chunkStart ?? -1)) {
      lastUses.set(segment.src, { segment, chunkStart })
    }
  }
  return lastUses
}

async function processAudioWindowChannels(
  decoded: DecodedAudio,
  segment: AudioSegment,
  intersection: AudioWindowIntersection,
  sampleRate: number,
  fps: number,
  duckingSources: readonly DuckingSource[] = [],
): Promise<Float32Array[]> {
  let processed = decoded.samples
  const decodedSegmentOffset = Math.floor(
    ((intersection.intersectionStart - intersection.segmentStart) / sampleRate) *
      decoded.sampleRate,
  )
  const decodedSegmentLength = Math.ceil(
    (intersection.segmentLength / sampleRate) * decoded.sampleRate,
  )
  const { volumeKeyframes } = segment
  if (volumeKeyframes?.length) {
    processed = applyAnimatedVolume(
      processed,
      volumeKeyframes,
      segment.volume,
      (intersection.intersectionStart / sampleRate) * fps,
      segment.itemFrom,
      fps,
      decoded.sampleRate,
      segment.trackVolume,
    )
  }
  for (let channel = 0; channel < processed.length; channel++) {
    let samples = processed[channel]!
    if (!volumeKeyframes?.length && segment.volume !== 0) {
      samples = applyVolume(samples, segment.volume)
    }
    samples = applyWindowedSegmentFades(
      samples,
      segment,
      decodedSegmentOffset,
      decodedSegmentLength,
      decoded.sampleRate,
      fps,
    )
    if (duckingSources.length > 0) {
      samples = applyDucking(
        samples,
        duckingSources,
        segment,
        (intersection.intersectionStart / sampleRate) * fps,
        fps,
        decoded.sampleRate,
      )
    }
    if (decoded.sampleRate !== sampleRate) {
      samples = await resample(samples, decoded.sampleRate, sampleRate)
    }
    processed[channel] = samples
  }
  return processed
}

function mixAudioWindowChannels(
  mixed: Float32Array[],
  processed: Float32Array[],
  destinationOffset: number,
  requestedFrames: number,
): void {
  const downmixed = downmixToOutputChannels(processed, mixed.length)
  for (let channel = 0; channel < mixed.length; channel++) {
    const source = downmixed[channel]!
    const destination = mixed[channel]!
    const framesToMix = Math.min(
      requestedFrames,
      source.length,
      destination.length - destinationOffset,
    )
    for (let i = 0; i < framesToMix; i++) {
      destination[destinationOffset + i] = destination[destinationOffset + i]! + source[i]!
    }
  }
}

async function mixSegmentIntoAudioWindow(params: {
  segment: AudioSegment
  mixed: () => Float32Array[]
  chunkStart: number
  chunkEnd: number
  hasNextWindow: boolean
  sampleRate: number
  fps: number
  decoderPool: WindowedAudioDecoderPool
  duckingSources: readonly DuckingSource[]
}): Promise<void> {
  const {
    segment,
    mixed,
    chunkStart,
    chunkEnd,
    hasNextWindow,
    sampleRate,
    fps,
    decoderPool,
    duckingSources,
  } = params
  const intersection = resolveAudioWindowIntersection(
    segment,
    chunkStart,
    chunkEnd,
    sampleRate,
    fps,
  )
  if (!intersection) return

  const segmentOffset = intersection.intersectionStart - intersection.segmentStart
  const requestedFrames = intersection.intersectionEnd - intersection.intersectionStart
  const sourceStartTime = segment.sourceStartFrame / segment.sourceFps + segmentOffset / sampleRate
  const decoded = await decoderPool.decode(
    segment,
    sourceStartTime,
    sourceStartTime + requestedFrames / sampleRate,
    hasNextWindow && intersection.segmentStart + intersection.segmentLength > chunkEnd,
  )
  if (!decoded) return
  const processed = await processAudioWindowChannels(
    decoded,
    segment,
    intersection,
    sampleRate,
    fps,
    duckingSources,
  )
  mixAudioWindowChannels(
    mixed(),
    processed,
    intersection.intersectionStart - chunkStart,
    requestedFrames,
  )
}

interface WholeSegment {
  samples: Float32Array[]
  startSample: number
}

/** Mixes the window's slice of a segment processed whole, dropping it after its last. */
async function mixWholeSegmentIntoAudioWindow(
  segment: AudioSegment,
  wholeSegments: Map<AudioSegment, WholeSegment | null>,
  config: AudioProcessingConfig,
  duckingSources: readonly DuckingSource[],
  window: { mixed: () => Float32Array[]; chunkStart: number; chunkEnd: number },
): Promise<void> {
  const { chunkStart, chunkEnd } = window
  const startSample = Math.floor((segment.startFrame / config.fps) * config.sampleRate)
  if (startSample >= chunkEnd) return
  let whole = wholeSegments.get(segment)
  if (whole === undefined) {
    whole = await processAudioSegment(segment, config, duckingSources).then(
      (processed) => ({
        samples: downmixToOutputChannels(processed.samples, config.channels),
        startSample: processed.startSample,
      }),
      (error) => {
        // As the full-segment mixer does, an undecodable clip is left silent.
        log.error('Failed to process audio segment', { itemId: segment.itemId, error })
        return null
      },
    )
    wholeSegments.set(segment, whole)
  }
  if (!whole) return
  const segmentEnd = whole.startSample + (whole.samples[0]?.length ?? 0)
  // A missing entry means “not decoded yet” when the next window visits this clip.
  if (segmentEnd <= chunkEnd) wholeSegments.set(segment, null)
  const from = Math.max(chunkStart, whole.startSample)
  const to = Math.min(chunkEnd, segmentEnd)
  if (from >= to) return
  const mixed = window.mixed()
  for (let channel = 0; channel < mixed.length; channel++) {
    const source = whole.samples[channel]!
    const destination = mixed[channel]!
    for (let i = from; i < to; i++) {
      destination[i - chunkStart] = destination[i - chunkStart]! + source[i - whole.startSample]!
    }
  }
}

interface AudioWindowMix {
  segments: AudioSegment[]
  totalSamples: number
  config: AudioProcessingConfig
  decoderPool: WindowedAudioDecoderPool
  duckingSources: readonly DuckingSource[]
  wholeSegments: Map<AudioSegment, WholeSegment | null>
  lastDecoderUses: Map<string, { segment: AudioSegment; chunkStart: number }>
}

/** Mixes each segment's share of one window into the buffers `mixed` gives for it. */
async function mixAudioWindow(
  mix: AudioWindowMix,
  chunkStart: number,
  chunkEnd: number,
  mixed: (segment: AudioSegment) => Float32Array[],
): Promise<void> {
  const { config, decoderPool, duckingSources } = mix
  for (const segment of mix.segments) {
    if (!supportsWindowedAudioSegment(segment)) {
      await mixWholeSegmentIntoAudioWindow(segment, mix.wholeSegments, config, duckingSources, {
        mixed: () => mixed(segment),
        chunkStart,
        chunkEnd,
      })
      continue
    }
    await mixSegmentIntoAudioWindow({
      segment,
      mixed: () => mixed(segment),
      chunkStart,
      chunkEnd,
      hasNextWindow: chunkEnd < mix.totalSamples,
      sampleRate: config.sampleRate,
      fps: config.fps,
      decoderPool,
      duckingSources,
    })
    const lastUse = mix.lastDecoderUses.get(segment.src)
    if (lastUse?.segment === segment && lastUse.chunkStart === chunkStart) {
      await decoderPool.release(segment.src)
    }
  }
  await decoderPool.endWindow()
}

/**
 * The range's detectors as a full export leaves them at its first sample. The
 * timeline before the in-point is mixed on the same window grid as a full
 * export, so the detectors hear identical samples.
 *
 * Detector updates are monotone, so a detector started at rest and one started
 * at full reduction bound the true state from below and above; once they meet,
 * every start agrees. Until they have met by the in-point, the run starts twice
 * as far back, down to the timeline's first sample, which is exact.
 */
async function warmSidechainDetectors(
  composition: CompositionInputProps,
  chunkSamples: number,
  signal?: AbortSignal,
): Promise<Map<string, SidechainDetector> | undefined> {
  const preroll = composition.sidechainPreroll
  const routes = activeSidechains(composition.tracks)
  if (!preroll || routes.size === 0) return undefined

  const sampleRate = 48_000
  const { fps, durationInFrames = 0 } = preroll.composition
  const end = Math.round((preroll.endFrame / fps) * sampleRate)
  if (end <= 0) return undefined

  // Planning reads only the media of the segment's own item, so only the
  // sources' media is resolved.
  const sources = new Set([...routes.values()].flatMap((route) => route.sourceTrackIds))
  const sourceTracks = preroll.composition.tracks.filter((track) => sources.has(track.id))
  const itemIds = new Set(sourceTracks.flatMap((track) => track.items.map((item) => item.id)))
  const history: CompositionInputProps = {
    ...preroll.composition,
    tracks: await resolveMediaUrls(preroll.composition.tracks, {
      useProxy: false,
      signal,
      itemIds,
    }),
  }
  await resolveSubCompMediaUrls({ ...history, tracks: sourceTracks })

  const segments = extractAudioSegments(history, fps).filter(
    (segment) =>
      !segment.muted &&
      sources.has(segment.trackId) &&
      Math.floor((segment.startFrame / fps) * sampleRate) < end,
  )
  if (segments.some((segment) => isAc3AudioCodec(segment.audioCodec))) {
    await ensureAc3DecoderRegistered()
  }
  const duckingSources = collectDuckingSources(history, fps)
  const config: AudioProcessingConfig = {
    sampleRate,
    channels: 2,
    fps,
    totalFrames: durationInFrames,
  }
  const length = Math.max(end, Math.ceil((durationInFrames / fps) * sampleRate))
  const lastWindow = Math.floor((end - 1) / chunkSamples)
  const lastDecoderUses = collectLastWindowedDecoderUses(
    segments,
    end,
    chunkSamples,
    sampleRate,
    fps,
  )

  const decoderPool = await createWindowedAudioDecoderPool()
  try {
    for (let span = 1; ; span *= 2) {
      const firstWindow = Math.max(0, lastWindow - span)
      const detectors = new Map(
        [...routes].map(([id, settings]) => {
          const low = new SidechainDetector(sampleRate, settings)
          const high =
            firstWindow > 0 ? new SidechainDetector(sampleRate, settings).saturate() : null
          return [id, { low, high }]
        }),
      )
      const mix: AudioWindowMix = {
        // A clip processed whole is decoded when the first window reaches it,
        // so one that ended before this run's first window is left out. Its
        // processed length can pass the planned one by resampling's rounding.
        segments: segments.filter(
          (segment) =>
            supportsWindowedAudioSegment(segment) ||
            Math.floor(((segment.startFrame + segment.durationFrames) / fps) * sampleRate) +
              sampleRate >
              firstWindow * chunkSamples,
        ),
        totalSamples: length,
        config,
        decoderPool,
        duckingSources,
        wholeSegments: new Map(),
        lastDecoderUses,
      }
      for (let window = firstWindow; window <= lastWindow; window++) {
        if (signal?.aborted) throw new DOMException('Audio processing cancelled', 'AbortError')
        const chunkStart = window * chunkSamples
        const chunkEnd = Math.min(chunkStart + chunkSamples, length)
        const buses = new Map<string, Float32Array[]>()
        await mixAudioWindow(mix, chunkStart, chunkEnd, (segment) => {
          let bus = buses.get(segment.trackId)
          if (!bus) {
            bus = [new Float32Array(chunkEnd - chunkStart), new Float32Array(chunkEnd - chunkStart)]
            buses.set(segment.trackId, bus)
          }
          return bus
        })

        const steps = Math.min(chunkEnd, end) - chunkStart
        for (const [id, pair] of detectors) {
          const inputs: Float32Array[][] = []
          for (const sourceId of routes.get(id)!.sourceTrackIds) {
            const bus = buses.get(sourceId)
            if (bus) inputs.push(bus)
          }
          for (let i = 0; i < steps; i++) {
            pair.low.nextGain(inputs, i)
            if (!pair.high) continue
            pair.high.nextGain(inputs, i)
            if (pair.high.matches(pair.low)) pair.high = null
          }
        }
      }
      if (firstWindow === 0 || [...detectors.values()].every((pair) => !pair.high)) {
        log.debug('Warmed sidechain detectors', { windows: lastWindow - firstWindow + 1 })
        return new Map([...detectors].map(([id, pair]) => [id, pair.low]))
      }
    }
  } finally {
    await decoderPool.dispose()
  }
}

function applyAudioWindowMasterGain(mixed: Float32Array[], masterGain: number): void {
  for (const channel of mixed) {
    for (let i = 0; i < channel.length; i++) channel[i] = channel[i]! * masterGain
  }
}

/**
 * Mix long, non-stateful audio timelines in fixed windows. Every yielded chunk
 * begins exactly where the previous one ended, including silent windows.
 */
export async function* processAudioWindows(
  composition: CompositionInputProps,
  signal?: AbortSignal,
): AsyncGenerator<{ samples: Float32Array[]; sampleRate: number; channels: number }> {
  const { fps, durationInFrames = 0 } = composition
  // Ordering contract: sub-composition media URLs must be resolved before
  // extractAudioSegments runs, or nested items read as src-less and their audio
  // is silently dropped from the mix.
  await resolveSubCompMediaUrls(composition)

  const segments = extractAudioSegments(composition, fps).filter((segment) => !segment.muted)
  if (segments.length === 0) throw new Error('Audio timeline has no audible segments')

  if (segments.some((segment) => isAc3AudioCodec(segment.audioCodec))) {
    await ensureAc3DecoderRegistered()
  }

  const sampleRate = 48_000
  const channels = 2
  const totalSamples = Math.ceil((durationInFrames / fps) * sampleRate)
  const chunkSamples = STREAMING_AUDIO_CHUNK_SECONDS * sampleRate
  const masterGain =
    typeof composition.masterBusDb === 'number' && composition.masterBusDb !== 0
      ? dbToGain(composition.masterBusDb)
      : 1

  const duckingSources = collectDuckingSources(composition, fps)
  const sidechains = createSidechainMix(
    composition.tracks,
    sampleRate,
    await warmSidechainDetectors(composition, chunkSamples, signal),
  )
  // EmbeddableCut: speed, reverse, pitch and EQ carry state across the whole
  // clip, so such a segment is processed whole when the first window reaches
  // it and held only until its last; the rest of the timeline stays windowed.
  const config: AudioProcessingConfig = {
    sampleRate,
    channels,
    fps,
    totalFrames: durationInFrames,
  }
  const lastDecoderUses = collectLastWindowedDecoderUses(
    segments,
    totalSamples,
    chunkSamples,
    sampleRate,
    fps,
  )
  const decoderPool = await createWindowedAudioDecoderPool()
  const mix: AudioWindowMix = {
    segments,
    totalSamples,
    config,
    decoderPool,
    duckingSources,
    wholeSegments: new Map(),
    lastDecoderUses,
  }
  try {
    for (let chunkStart = 0; chunkStart < totalSamples; chunkStart += chunkSamples) {
      if (signal?.aborted) throw new DOMException('Audio processing cancelled', 'AbortError')

      const chunkLength = Math.min(chunkSamples, totalSamples - chunkStart)
      const chunkEnd = chunkStart + chunkLength
      const output = [new Float32Array(chunkLength), new Float32Array(chunkLength)]

      // Fetched only once a segment reaches this window, so a sidechain bus
      // isn't zeroed and mixed for a track that is silent here.
      await mixAudioWindow(
        mix,
        chunkStart,
        chunkEnd,
        (segment) => sidechains?.input(segment.trackId, output) ?? output,
      )
      sidechains?.finish(output)
      softClipAudioMix(output)
      applyAudioWindowMasterGain(output, masterGain)

      yield { samples: output, sampleRate, channels }
    }
  } finally {
    await decoderPool.dispose()
  }
}

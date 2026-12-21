/**
 * Per-sample DSP: gain, animated volume, fades, time-stretch and resampling.
 */

import type { Keyframe as VolumeKeyframe } from '@/types/keyframe'
import { createLogger } from '@/shared/logging/logger'
import { interpolatePropertyValue } from '@/runtime/renderer/deps/keyframes-contract'
import {
  evaluateAudioFadeInCurve,
  evaluateAudioFadeOutCurve,
  type AudioClipFadeSpan,
} from '@/shared/utils/audio-fade-curve'
import {
  getAudioPitchRatioFromSemitones,
  isAudioPitchShiftActive,
} from '@/shared/utils/audio-pitch'

const log = createLogger('CanvasAudio/dsp')

/**
 * Convert dB to linear gain.
 */
export function dbToGain(db: number): number {
  return Math.pow(10, db / 20)
}

/**
 * Apply volume (in dB) to audio samples.
 */
export function applyVolume(samples: Float32Array, volumeDb: number): Float32Array {
  const gain = dbToGain(volumeDb)
  const output = new Float32Array(samples.length)

  for (let i = 0; i < samples.length; i++) {
    output[i] = samples[i]! * gain
  }

  return output
}

/**
 * Apply animated volume envelope from keyframes to audio samples.
 * Interpolates dB value per-frame and applies per-sample gain.
 *
 * @param channels - Audio samples, one array of the same length per channel
 * @param volumeKeyframes - Volume keyframes (frame-relative to item start)
 * @param staticVolumeDb - Static volume dB fallback, including `trackVolumeDb`
 * @param segmentStartFrame - Timeline frame where this segment starts
 * @param itemFrom - Timeline frame where the original item starts
 * @param fps - Frames per second
 * @param sampleRate - Audio sample rate
 * @param trackVolumeDb - Track and wrapper gain, applied on top of the keyframed level
 */
export function applyAnimatedVolume(
  channels: Float32Array[],
  volumeKeyframes: VolumeKeyframe[],
  staticVolumeDb: number,
  segmentStartFrame: number,
  itemFrom: number,
  fps: number,
  sampleRate: number,
  trackVolumeDb = 0,
): Float32Array[] {
  const outputs = channels.map((samples) => new Float32Array(samples.length))
  const sampleCount = channels[0]?.length ?? 0
  const clipVolumeDb = staticVolumeDb - trackVolumeDb
  const firstFrame = volumeKeyframes[0]?.frame ?? 0
  const lastFrame = volumeKeyframes.at(-1)?.frame ?? 0
  // Time only moves forward, so the pair of keyframes around it does too.
  let next = 1
  let surrounding = volumeKeyframes.slice(0, 2)

  for (let i = 0; i < sampleCount; i++) {
    // Convert sample index to timeline frame
    const timelineFrame = segmentStartFrame + (i / sampleRate) * fps
    // Convert to item-relative frame for keyframe interpolation
    const relativeFrame = timelineFrame - itemFrom
    const between = relativeFrame > firstFrame && relativeFrame < lastFrame
    while (between && volumeKeyframes[next]!.frame <= relativeFrame) {
      next++
      surrounding = volumeKeyframes.slice(next - 1, next + 1)
    }
    const keyframes = between ? surrounding : volumeKeyframes
    const db = interpolatePropertyValue(keyframes, relativeFrame, clipVolumeDb) + trackVolumeDb
    const gain = dbToGain(db)
    for (let c = 0; c < channels.length; c++) {
      outputs[c]![i] = channels[c]![i]! * gain
    }
  }

  return outputs
}

/**
 * Apply fade in/out to audio samples.
 *
 * @param samples - Audio samples
 * @param fadeInSamples - Number of samples for fade in
 * @param fadeOutSamples - Number of samples for fade out
 * @param useEqualPower - Use equal-power (sin/cos) fades for smoother crossfades
 */
export function applyFades(
  samples: Float32Array,
  fadeInSamples: number,
  fadeOutSamples: number,
  useEqualPower: boolean = false,
  fadeInCurve: number = 0,
  fadeOutCurve: number = 0,
  fadeInCurveX: number = 0.52,
  fadeOutCurveX: number = 0.52,
  contentStartOffsetSamples: number = 0,
  contentEndOffsetSamples: number = 0,
  fadeInDelaySamples: number = 0,
  fadeOutLeadSamples: number = 0,
): Float32Array {
  const output = new Float32Array(samples.length)
  output.set(samples)
  const contentStart = Math.max(
    0,
    Math.min(contentStartOffsetSamples + Math.max(0, fadeInDelaySamples), output.length),
  )
  const contentEnd = Math.max(
    contentStart,
    output.length - Math.max(0, contentEndOffsetSamples + Math.max(0, fadeOutLeadSamples)),
  )
  const contentLength = Math.max(0, contentEnd - contentStart)

  // Apply fade in
  if (fadeInSamples > 0) {
    for (let i = 0; i < contentStart && i < output.length; i++) {
      output[i] = 0
    }
    for (let i = 0; i < fadeInSamples && i < contentLength; i++) {
      const sampleIndex = contentStart + i
      const progress = i / fadeInSamples
      const gain = useEqualPower
        ? Math.sin((progress * Math.PI) / 2)
        : evaluateAudioFadeInCurve(progress, fadeInCurve, fadeInCurveX)
      output[sampleIndex] = output[sampleIndex]! * gain
    }
  }

  // Apply fade out
  if (fadeOutSamples > 0) {
    const fadeOutStart = Math.max(contentStart, contentEnd - fadeOutSamples)
    for (let i = 0; i < fadeOutSamples; i++) {
      const sampleIndex = fadeOutStart + i
      if (sampleIndex < contentStart || sampleIndex >= contentEnd) continue

      const progress = i / fadeOutSamples
      const gain = useEqualPower
        ? Math.cos((progress * Math.PI) / 2)
        : evaluateAudioFadeOutCurve(progress, fadeOutCurve, fadeOutCurveX)
      output[sampleIndex] = output[sampleIndex]! * gain
    }
    for (let i = contentEnd; i < output.length; i++) {
      output[i] = 0
    }
  }

  return output
}

export function applyClipFadeSpans(
  samples: Float32Array,
  fadeSpans: AudioClipFadeSpan[] | undefined,
  sampleRate: number,
  fps: number,
): Float32Array {
  if (!fadeSpans || fadeSpans.length === 0) return samples

  const output = new Float32Array(samples.length)
  output.set(samples)

  for (const span of fadeSpans) {
    // A span can reach past the buffer on either side (a clip cut by an export
    // range), so curves run from the span's own ends and only the writes clamp.
    const spanStart = Math.floor((span.startFrame / fps) * sampleRate)
    const spanEnd = Math.floor(((span.startFrame + span.durationInFrames) / fps) * sampleRate)
    const spanLength = Math.max(0, spanEnd - spanStart)
    if (spanLength === 0) continue
    const writeStart = Math.max(0, spanStart)
    const writeEnd = Math.min(output.length, spanEnd)

    const fadeInSamples = Math.max(
      0,
      Math.min(spanLength, Math.floor(((span.fadeInFrames ?? 0) / fps) * sampleRate)),
    )
    const fadeOutSamples = Math.max(
      0,
      Math.min(spanLength, Math.floor(((span.fadeOutFrames ?? 0) / fps) * sampleRate)),
    )

    const fadeInEnd = Math.min(writeEnd, spanStart + fadeInSamples)
    for (let sampleIndex = writeStart; sampleIndex < fadeInEnd; sampleIndex++) {
      const progress = (sampleIndex - spanStart) / Math.max(1, fadeInSamples)
      const gain = evaluateAudioFadeInCurve(progress, span.fadeInCurve, span.fadeInCurveX)
      output[sampleIndex] = output[sampleIndex]! * gain
    }

    const fadeOutStart = spanEnd - fadeOutSamples
    const fadeOutWriteStart = Math.max(writeStart, fadeOutStart)
    for (let sampleIndex = fadeOutWriteStart; sampleIndex < writeEnd; sampleIndex++) {
      const progress = (sampleIndex - fadeOutStart) / Math.max(1, fadeOutSamples)
      const gain = evaluateAudioFadeOutCurve(progress, span.fadeOutCurve, span.fadeOutCurveX)
      output[sampleIndex] = output[sampleIndex]! * gain
    }
  }

  return output
}

/** What `stretchLeadFrames` reads of the processor, which the untyped port doesn't declare. */
interface StretchProcessorInternals {
  rate: number
  stretch: {
    tempo: number
    seekLength: number
    seekWindowLength: number
    overlapLength: number
    inputChunkSize: number
  }
}

/** Input frames the time-stretch filter wants buffered before it processes any. */
const FILTER_BATCH_FRAMES = 8192 * 2

/**
 * How far, in input frames, the stretcher's output runs ahead of `input / speed`.
 * WSOLA copies each window 1:1 from the best match in a seek range that starts
 * at its nominal position, after crossfading in over one overlap: on average the
 * input it reads is half that range ahead, less the overlap, plus half a
 * window's slip, `(step / 2) * (1 - tempo)`. Negative: behind.
 * Only the stretch sees its own tempo; a pitch shift transposes before it
 * (rate < 1), which scales its frames, or after it.
 */
function stretchLeadFrames(processor: StretchProcessorInternals): number {
  const { tempo, seekLength, seekWindowLength, overlapLength } = processor.stretch
  const step = seekWindowLength - overlapLength
  const lead = seekLength / 2 - overlapLength + (step / 2) * (1 - tempo)
  return processor.rate > 1 ? lead : lead * processor.rate
}

/**
 * Apply speed change to audio with pitch preservation using the local time-stretch processor.
 * Processes all channels together through a single processor instance so that
 * WSOLA overlap windows are consistent across channels (prevents phase drift
 * between L/R that causes a hollow sound).
 *
 * @param channels - Input audio channels (mono or stereo)
 * @param speed - Playback rate (1.0 = normal, 2.0 = double speed, 0.5 = half speed)
 * @param sampleRate - Sample rate for the audio
 * @returns Processed channels with the same channel count
 */
export async function applySpeedAndPitch(
  channels: Float32Array[],
  speed: number,
  pitchShiftSemitones: number,
  sampleRate: number,
): Promise<Float32Array[]> {
  const requiresTimeStretch =
    Math.abs(speed - 1) > 0.0001 || isAudioPitchShiftActive(pitchShiftSemitones)
  if (!requiresTimeStretch) return channels
  if (channels.length === 0 || channels[0]!.length === 0) return channels

  const numChannels = channels.length
  const samplesPerChannel = channels[0]!.length

  log.debug('Applying speed/pitch change with time-stretch processor', {
    speed,
    pitchShiftSemitones,
    sampleRate,
    numChannels,
  })

  try {
    const timeStretch = await import('@/infrastructure/audio/time-stretch')
    const st = new timeStretch.TimeStretchProcessor()

    st.tempo = speed
    st.pitch = getAudioPitchRatioFromSemitones(pitchShiftSemitones)
    st.rate = 1.0

    // Silence ahead of the input puts the stretcher's output where it belongs
    // (`stretchLeadFrames`). Silence after it flushes the input through: the
    // filter stops processing once less than FILTER_BATCH_FRAMES of it are left.
    const internals = st as unknown as StretchProcessorInternals
    const lead = stretchLeadFrames(internals)
    const padFrames = Math.max(0, Math.round(lead))
    const dropFrames = Math.max(0, Math.round(-lead / speed))
    const tailFrames = FILTER_BATCH_FRAMES + internals.stretch.inputChunkSize * 2

    // The processor consumes interleaved stereo. Interleave all channels
    // (for mono, duplicate to stereo so it gets valid input).
    const stereoInput = new Float32Array((padFrames + samplesPerChannel + tailFrames) * 2)
    const left = channels[0]!
    const right = numChannels >= 2 ? channels[1]! : left
    for (let i = 0; i < samplesPerChannel; i++) {
      stereoInput[(padFrames + i) * 2] = left[i]!
      stereoInput[(padFrames + i) * 2 + 1] = right[i]!
    }

    let inputOffset = 0
    const source = {
      extract: (target: Float32Array, numFrames: number): number => {
        const samplesToRead = Math.min(numFrames * 2, stereoInput.length - inputOffset)
        if (samplesToRead <= 0) return 0

        for (let i = 0; i < samplesToRead; i++) {
          target[i] = stereoInput[inputOffset + i]!
        }
        inputOffset += samplesToRead
        return samplesToRead / 2
      },
    }

    const filter = new timeStretch.TimeStretchFilter(source, st)

    const expectedOutputLength = Math.floor(samplesPerChannel / speed)
    const stereoOutput = new Float32Array(expectedOutputLength * 2)

    let outputOffset = 0
    let toDrop = dropFrames * 2
    const chunkSize = 4096
    const chunk = new Float32Array(chunkSize * 2)

    while (outputOffset < stereoOutput.length) {
      const framesExtracted = filter.extract(chunk, chunkSize)
      if (framesExtracted === 0) break

      const dropped = Math.min(toDrop, framesExtracted * 2)
      toDrop -= dropped
      const samplesToWrite = Math.min(
        framesExtracted * 2 - dropped,
        stereoOutput.length - outputOffset,
      )
      for (let i = 0; i < samplesToWrite; i++) {
        stereoOutput[outputOffset + i] = chunk[dropped + i]!
      }
      outputOffset += samplesToWrite
    }

    // De-interleave back to separate channels
    const actualOutputLength = Math.floor(outputOffset / 2)
    const outputChannels: Float32Array[] = []

    // Always extract both L and R from the interleaved output
    const outLeft = new Float32Array(actualOutputLength)
    const outRight = new Float32Array(actualOutputLength)
    for (let i = 0; i < actualOutputLength; i++) {
      outLeft[i] = stereoOutput[i * 2]!
      outRight[i] = stereoOutput[i * 2 + 1]!
    }

    if (numChannels >= 2) {
      outputChannels.push(outLeft, outRight)
      // Pass through any additional channels beyond stereo (rare)
      for (let c = 2; c < numChannels; c++) {
        outputChannels.push(outLeft) // duplicate left for extra channels
      }
    } else {
      // Mono source: return left channel only
      outputChannels.push(outLeft)
    }

    log.debug('Time-stretch processing complete', {
      inputLength: samplesPerChannel,
      outputLength: actualOutputLength,
      expectedLength: expectedOutputLength,
      speed,
      numChannels,
    })

    return outputChannels
  } catch (error) {
    log.warn('Time-stretch processing failed, falling back to simple resampling', {
      error,
      speed,
      pitchShiftSemitones,
    })

    if (isAudioPitchShiftActive(pitchShiftSemitones)) {
      log.warn('Independent export pitch shift was skipped because time-stretch processing failed')
    }

    // Fallback: simple resampling per-channel (speed only, pitch shift omitted)
    const outputLength = Math.floor(samplesPerChannel / speed)
    return channels.map((samples) => {
      const output = new Float32Array(outputLength)
      for (let i = 0; i < outputLength; i++) {
        const sourceIndex = i * speed
        const index0 = Math.floor(sourceIndex)
        const index1 = Math.min(index0 + 1, samples.length - 1)
        const fraction = sourceIndex - index0
        output[i] = samples[index0]! * (1 - fraction) + samples[index1]! * fraction
      }
      return output
    })
  }
}

/**
 * Resample audio to target sample rate using OfflineAudioContext for high-quality
 * sinc interpolation (matches browser-native resampling quality).
 */
export async function resample(
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate: number,
): Promise<Float32Array> {
  if (sourceSampleRate === targetSampleRate) return samples

  const duration = samples.length / sourceSampleRate
  const offlineCtx = new OfflineAudioContext(
    1,
    Math.ceil(duration * targetSampleRate),
    targetSampleRate,
  )

  const buffer = offlineCtx.createBuffer(1, samples.length, sourceSampleRate)
  buffer.getChannelData(0).set(samples)

  const source = offlineCtx.createBufferSource()
  source.buffer = buffer
  source.connect(offlineCtx.destination)
  source.start(0)

  const rendered = await offlineCtx.startRendering()
  return rendered.getChannelData(0)
}

export function reverseAudioChannels(channels: Float32Array[]): Float32Array[] {
  return channels.map((samples) => {
    const reversed = new Float32Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
      reversed[i] = samples[samples.length - 1 - i] ?? 0
    }
    return reversed
  })
}

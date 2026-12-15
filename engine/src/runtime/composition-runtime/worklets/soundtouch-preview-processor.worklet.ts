import { TimeStretchFilter, TimeStretchProcessor } from '@/infrastructure/audio/time-stretch'
import {
  SOUND_TOUCH_PREVIEW_PROCESSOR_NAME,
  type SoundTouchPitchCut,
  type SoundTouchPreviewProcessorMessage,
  type SoundTouchRenderingMessage,
} from '../utils/soundtouch-preview-shared'
import { QueuedStereoBufferSource } from '../utils/soundtouch-preview-source'

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor(options?: unknown)
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean
}

declare function registerProcessor(
  name: string,
  processorCtor: new (options?: unknown) => AudioWorkletProcessor,
): void

const PITCH_CUT_CROSSFADE_FRAMES = 512

class SoundTouchPreviewProcessor extends AudioWorkletProcessor {
  private readonly source = new QueuedStereoBufferSource()
  private readonly processor = new TimeStretchProcessor()
  private readonly filter = new TimeStretchFilter(
    this.source as {
      extract: (target: Float32Array, numFrames: number, sourcePosition?: number) => number
    },
    this.processor,
  )
  private scratch = new Float32Array(256)
  private playing = false
  private tempo = 1
  private pitch = 1
  private pitchBeforeCuts = 1
  private pitchCuts: SoundTouchPitchCut[] = []
  /** The source frame the output has reached. */
  private position = 0
  private direction: -1 | 1 = 1
  private readonly fadeTail = new Float32Array(PITCH_CUT_CROSSFADE_FRAMES * 2)
  private fadeTailFrames = 0
  private fadeTailOffset = 0
  private reportedRendering = false

  constructor() {
    super()
    this.applySettings()
    this.port.onmessage = (event: MessageEvent<SoundTouchPreviewProcessorMessage>) => {
      this.handleMessage(event.data)
    }
  }

  private applySettings(): void {
    this.processor.tempo = Math.max(0.01, this.tempo)
    this.processor.pitch = Math.max(0.01, this.pitch)
    this.processor.rate = 1
  }

  private seek(frame: number, direction: -1 | 1): void {
    this.source.setReadDirection(direction, frame)
    this.filter.sourcePosition = direction < 0 ? 0 : frame
    this.position = frame
    this.direction = direction
  }

  private pitchAt(frame: number): number {
    let pitch = this.pitchBeforeCuts
    for (const cut of this.pitchCuts) {
      if (cut.frame > frame) break
      pitch = cut.pitch
    }
    return pitch
  }

  // SoundTouch works thousands of frames ahead of the output, so a pitch set at
  // a cut would be heard only once the old pitch's queue had played. Restart
  // from the cut at the new pitch instead, with the old pitch's next frames
  // fading out under it so the restart doesn't click.
  private cutToPitch(pitch: number): void {
    this.fadeTailFrames = this.filter.extract(this.fadeTail, PITCH_CUT_CROSSFADE_FRAMES)
    this.fadeTailOffset = 0
    this.seek(Math.round(this.position), this.direction)
    this.pitch = pitch
    this.applySettings()
  }

  private handleMessage(message: SoundTouchPreviewProcessorMessage): void {
    switch (message.type) {
      case 'append-source': {
        const leftChannel = new Float32Array(message.leftChannel)
        const rightChannel = new Float32Array(message.rightChannel)
        this.source.append({
          startFrame: message.startFrame,
          leftChannel,
          rightChannel,
          frameCount: message.frameCount,
        })
        break
      }
      case 'seek':
        this.seek(Math.max(0, Math.floor(message.frame)), message.direction === -1 ? -1 : 1)
        this.fadeTailFrames = 0
        this.pitch = this.pitchAt(this.position)
        this.applySettings()
        break
      case 'set-tempo':
        this.tempo = message.tempo
        this.applySettings()
        break
      case 'set-pitch':
        this.pitchBeforeCuts = message.pitch
        this.pitchCuts = message.cuts ?? []
        this.pitch = this.pitchAt(this.position)
        this.applySettings()
        break
      case 'set-playing':
        this.playing = message.playing
        break
      case 'reset':
        this.source.clear()
        this.seek(0, 1)
        this.fadeTailFrames = 0
        this.playing = false
        break
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0]
    if (!output || output.length === 0) {
      return true
    }

    const leftOutput = output[0]
    if (!leftOutput) {
      return true
    }
    const rightOutput = output[1] ?? leftOutput
    leftOutput.fill(0)
    rightOutput.fill(0)

    if (!this.playing || this.source.frameCount === 0) {
      return true
    }

    const pitch = this.pitchAt(this.position)
    if (pitch !== this.pitch) this.cutToPitch(pitch)

    const requiredSamples = leftOutput.length * 2
    if (this.scratch.length < requiredSamples) {
      this.scratch = new Float32Array(requiredSamples)
    }

    const framesExtracted = this.filter.extract(this.scratch, leftOutput.length)
    if (framesExtracted > 0 && !this.reportedRendering) {
      this.reportedRendering = true
      this.port.postMessage({ type: 'rendering' } satisfies SoundTouchRenderingMessage)
    }
    const isMono = rightOutput === leftOutput
    for (let i = 0; i < framesExtracted; i++) {
      leftOutput[i] = this.scratch[i * 2] ?? 0
      if (!isMono) {
        rightOutput[i] = this.scratch[i * 2 + 1] ?? 0
      }
    }
    this.position += this.direction * framesExtracted * Math.max(0.01, this.tempo)

    for (let i = 0; i < leftOutput.length && this.fadeTailOffset < this.fadeTailFrames; i++) {
      const fade = ((this.fadeTailOffset + 0.5) / this.fadeTailFrames) * (Math.PI / 2)
      const tailGain = Math.cos(fade)
      const gain = Math.sin(fade)
      const tailIndex = this.fadeTailOffset * 2
      leftOutput[i] = (leftOutput[i] ?? 0) * gain + (this.fadeTail[tailIndex] ?? 0) * tailGain
      if (!isMono) {
        rightOutput[i] =
          (rightOutput[i] ?? 0) * gain + (this.fadeTail[tailIndex + 1] ?? 0) * tailGain
      }
      this.fadeTailOffset++
    }

    return true
  }
}

registerProcessor(SOUND_TOUCH_PREVIEW_PROCESSOR_NAME, SoundTouchPreviewProcessor)

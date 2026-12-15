// SPDX-License-Identifier: MIT

import { SidechainDetector } from '@/shared/utils/track-sidechain'
import type { TrackSidechain } from '@/types/timeline'

declare const sampleRate: number
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof SidechainProcessor): void

class SidechainProcessor extends AudioWorkletProcessor {
  private readonly detector: SidechainDetector
  private threshold: number
  private untilMeter = 0
  private lastReduction = 0
  private disposed = false

  constructor(options: { processorOptions: TrackSidechain }) {
    super()
    this.detector = new SidechainDetector(sampleRate, options.processorOptions)
    this.threshold = 10 ** (options.processorOptions.thresholdDb / 20)
    this.port.onmessage = ({ data }: MessageEvent<TrackSidechain | 'reset' | 'dispose'>) => {
      if (data === 'dispose') this.disposed = true
      else if (data === 'reset') this.detector.reset()
      else {
        this.detector.configure(data)
        this.threshold = 10 ** (data.thresholdDb / 20)
      }
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.disposed) return false
    const control = outputs[0]![0]!
    // AudioParam inputs add to the return's unity gain. Silence or a
    // disconnected worklet therefore leaves the program audible.
    // The shared context keeps running while paused, so skip the per-sample
    // detector when the block can't wake it. The buffer may hold stale data.
    if (this.detector.idle && !this.reaches(inputs)) {
      control.fill(0)
    } else {
      for (let i = 0; i < control.length; i++) {
        control[i] = this.detector.nextGain(inputs, i) - 1
      }
    }
    this.untilMeter -= control.length
    if (this.untilMeter <= 0) {
      this.untilMeter = sampleRate / 30
      if (this.lastReduction !== this.detector.reductionDb) {
        this.lastReduction = this.detector.reductionDb
        this.port.postMessage(this.lastReduction)
      }
    }
    return true
  }

  // Mirrors SidechainDetector's per-sample trigger test over the whole block.
  private reaches(inputs: Float32Array[][]): boolean {
    // A missing channel reads as 0, which a threshold of 0 still triggers on.
    if (!(this.threshold > 0)) return true
    for (const channels of inputs) {
      for (let c = 0; c < Math.min(2, channels.length); c++) {
        const samples = channels[c]!
        for (let i = 0; i < samples.length; i++) {
          if (Math.abs(samples[i]!) >= this.threshold) return true
        }
      }
    }
    return false
  }
}

registerProcessor('track-sidechain', SidechainProcessor)

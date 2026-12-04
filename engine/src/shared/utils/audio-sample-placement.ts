// SPDX-License-Identifier: MIT

/**
 * Where decoded audio goes: each codec frame at its timestamp, counted from
 * the source's time origin, so the sound keeps the picture's clock. Joining
 * frames end to end from the first instead moves a track that starts late (an
 * MKV or MPEG-TS whose sound begins after zero) or has a hole early by the
 * gap, and keeps AAC's priming frame, which the timestamps put before zero.
 */

/** A difference this small is a timestamp's rounding, not a gap or an overlap. */
const TOLERANCE_FRAMES = 2

export interface AudioSamplePlacement {
  /** Silence owed before the sample. */
  silenceFrames: number
  /** The sample's leading frames that land on what's already written, or before zero. */
  skipFrames: number
}

/**
 * Places a sample starting `at` frames from zero after `written` frames.
 * The first is placed exactly: a frame early is trimmed, one late is preceded
 * by silence.
 */
export function placeAudioSample(
  at: number,
  written: number,
  first: boolean,
): AudioSamplePlacement {
  const tolerance = first ? 0 : TOLERANCE_FRAMES
  const overlap = written - at
  return {
    silenceFrames: -overlap > tolerance ? -overlap : 0,
    skipFrames: overlap > tolerance ? overlap : 0,
  }
}

export interface StereoChunk {
  left: Float32Array
  right: Float32Array
  frameCount: number
}

export interface PlacedStereoBin {
  binIndex: number
  leftChunks: Float32Array[]
  rightChunks: Float32Array[]
  frames: number
  sampleRate: number
}

/**
 * Lays decoded stereo samples out by timestamp and cuts them into bins of
 * exactly `binSeconds`, so bin N starts at N × `binSeconds`: a reader that
 * loads bins from the middle places them by index.
 */
export class PlacedStereoBinWriter {
  private sampleRate: number | null = null
  private binCapacity = 0
  private binIndex = 0
  private leftChunks: Float32Array[] = []
  private rightChunks: Float32Array[] = []
  private binFrames = 0
  private written = 0
  private started = false

  constructor(
    /** The file timestamp of source time 0. */
    private readonly origin: number,
    private readonly binSeconds: number,
    private readonly emit: (bin: PlacedStereoBin) => Promise<void> | void,
  ) {}

  /** `timestamp` in the file's time; null continues where the last sample ended. */
  async add(chunk: StereoChunk, timestamp: number | null, sampleRate: number): Promise<void> {
    if (this.sampleRate === null) {
      this.sampleRate = sampleRate
      this.binCapacity = Math.max(1, Math.round(this.binSeconds * sampleRate))
    }
    const at =
      timestamp === null ? this.written : Math.round((timestamp - this.origin) * this.sampleRate)
    const { silenceFrames, skipFrames } = placeAudioSample(at, this.written, !this.started)
    this.started = true
    if (silenceFrames > 0) await this.append(null, null, silenceFrames)
    if (skipFrames < chunk.frameCount) {
      await this.append(
        chunk.left.subarray(skipFrames, chunk.frameCount),
        chunk.right.subarray(skipFrames, chunk.frameCount),
        chunk.frameCount - skipFrames,
      )
    }
  }

  /** Emits the last, partial bin; returns how many bins there were. */
  async finish(): Promise<number> {
    if (this.binFrames > 0) await this.flush()
    return this.binIndex
  }

  /** Null channels append silence. */
  private async append(
    left: Float32Array | null,
    right: Float32Array | null,
    frames: number,
  ): Promise<void> {
    let offset = 0
    while (offset < frames) {
      const take = Math.min(frames - offset, this.binCapacity - this.binFrames)
      this.leftChunks.push(left ? left.subarray(offset, offset + take) : new Float32Array(take))
      this.rightChunks.push(right ? right.subarray(offset, offset + take) : new Float32Array(take))
      this.binFrames += take
      this.written += take
      offset += take
      if (this.binFrames === this.binCapacity) await this.flush()
    }
  }

  private async flush(): Promise<void> {
    const bin: PlacedStereoBin = {
      binIndex: this.binIndex++,
      leftChunks: this.leftChunks,
      rightChunks: this.rightChunks,
      frames: this.binFrames,
      sampleRate: this.sampleRate ?? 0,
    }
    this.leftChunks = []
    this.rightChunks = []
    this.binFrames = 0
    await this.emit(bin)
  }
}

export const SOUND_TOUCH_PREVIEW_PROCESSOR_NAME = 'embeddablecut-soundtouch-preview'

export interface SoundTouchAppendSourceMessage {
  type: 'append-source'
  startFrame: number
  leftChannel: ArrayBuffer
  rightChannel: ArrayBuffer
  frameCount: number
  sampleRate: number
}

export interface SoundTouchSeekMessage {
  type: 'seek'
  frame: number
  direction?: -1 | 1
}

export interface SoundTouchSetTempoMessage {
  type: 'set-tempo'
  tempo: number
}

/** Where a later clip of a merged segment starts, in source frames, and its pitch. */
export interface SoundTouchPitchCut {
  frame: number
  pitch: number
}

export interface SoundTouchSetPitchMessage {
  type: 'set-pitch'
  /** The pitch before the first cut. */
  pitch: number
  /** Ascending by frame. */
  cuts?: SoundTouchPitchCut[]
}

export interface SoundTouchSetPlayingMessage {
  type: 'set-playing'
  playing: boolean
}

export interface SoundTouchResetMessage {
  type: 'reset'
}

/** From the processor, once: it has rendered audio, so a router can fade over to it. */
export interface SoundTouchRenderingMessage {
  type: 'rendering'
}

export type SoundTouchPreviewProcessorMessage =
  | SoundTouchAppendSourceMessage
  | SoundTouchSeekMessage
  | SoundTouchSetTempoMessage
  | SoundTouchSetPitchMessage
  | SoundTouchSetPlayingMessage
  | SoundTouchResetMessage

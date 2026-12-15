// SPDX-License-Identifier: MIT

import { createRawSnippet } from 'svelte'
import { render, screen, waitFor } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { DEFAULT_AUDIO_EQ_SETTINGS } from '@/shared/utils/audio-eq'
import SoundTouchWorkletAudio from './soundtouch-worklet-audio.svelte'

const playbackStateMocks = vi.hoisted(() => ({
  current: {
    frame: 0,
    fps: 30,
    playing: false,
    transportPlaybackRate: 1,
    resolvedVolume: 1,
    resolvedAudioEqStages: [] as (typeof DEFAULT_AUDIO_EQ_SETTINGS)[],
  },
}))

const previewGraphMocks = vi.hoisted(() => ({
  createPreviewClipAudioGraph: vi.fn(() => ({
    context: {
      state: 'running' as const,
      currentTime: 0,
      sampleRate: 48000,
      resume: vi.fn(() => Promise.resolve()),
      audioWorklet: {},
    },
    sourceInputNode: {},
    outputGainNode: {
      gain: {
        value: 1,
      },
    },
    eqStageNodes: [],
    dispose: vi.fn(),
  })),
  rampPreviewClipEq: vi.fn(),
  rampPreviewClipGain: vi.fn(),
}))

const soundTouchWorkletMocks = vi.hoisted(() => ({
  ensureSoundTouchPreviewWorkletLoaded: vi.fn(),
  prepareAudioBufferForSoundTouchPreview: vi.fn(async () => ({
    leftChannel: new Float32Array(0),
    rightChannel: new Float32Array(0),
    frameCount: 0,
    sampleRate: 48000,
  })),
}))
const workletNodeMocks = vi.hoisted(() => ({
  messages: [] as unknown[],
  receive: (_data: unknown) => {},
}))

// React re-ran the hook on every render; here each read re-reads the props so
// a rerender picks up the current mock state.
vi.mock('./hooks/use-audio-playback-state.svelte', () => ({
  useAudioPlaybackState: vi.fn(
    (props: () => Record<string, unknown>) =>
      new Proxy(
        {},
        {
          get: (_target, key: string) => {
            void { ...props() }
            return playbackStateMocks.current[key as keyof typeof playbackStateMocks.current]
          },
        },
      ),
  ),
}))
vi.mock('@/runtime/composition-runtime/utils/preview-audio-graph', () => ({
  createPreviewClipAudioGraph: previewGraphMocks.createPreviewClipAudioGraph,
  rampPreviewClipEq: previewGraphMocks.rampPreviewClipEq,
  rampPreviewClipGain: previewGraphMocks.rampPreviewClipGain,
}))
vi.mock('@/runtime/composition-runtime/utils/soundtouch-preview-worklet', () => ({
  ensureSoundTouchPreviewWorkletLoaded: soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded,
  prepareAudioBufferForSoundTouchPreview:
    soundTouchWorkletMocks.prepareAudioBufferForSoundTouchPreview,
  SOUND_TOUCH_PREVIEW_PROCESSOR_NAME: 'soundtouch-preview-processor',
}))
const gizmoState = vi.hoisted(() => ({
  activeGizmo: null,
  preview: null as Record<string, { properties: Record<string, number> }> | null,
}))
vi.mock('@/runtime/composition-runtime/deps/stores', () => ({
  useGizmoStore: {
    getState: () => gizmoState,
    subscribe: () => () => {},
  },
  usePlaybackStore: {
    getState: () => ({ isPlaying: false, previewFrame: null }),
  },
}))

const fallback = createRawSnippet(() => ({ render: () => '<div data-testid="fallback"></div>' }))

function makeAudioBuffer(durationSeconds = 2): AudioBuffer {
  const sampleRate = 48000
  const length = sampleRate * durationSeconds
  return {
    duration: durationSeconds,
    numberOfChannels: 2,
    length,
    sampleRate,
    getChannelData: () => new Float32Array(length),
  } as unknown as AudioBuffer
}

describe('SoundTouchWorkletAudio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    playbackStateMocks.current = {
      frame: 0,
      fps: 30,
      playing: false,
      transportPlaybackRate: 1,
      resolvedVolume: 1,
      resolvedAudioEqStages: [],
    }
    gizmoState.preview = null
    workletNodeMocks.messages = []
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        port = {
          postMessage: (message: unknown) => {
            workletNodeMocks.messages.push(message)
          },
          onmessage: null as ((event: { data: unknown }) => void) | null,
        }
        constructor() {
          workletNodeMocks.receive = (data) => this.port.onmessage?.({ data })
        }
        connect() {}
        disconnect() {}
      },
    )
  })

  it('does not render fallback while the worklet is still loading', async () => {
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockReturnValue(
      new Promise<boolean>(() => {}),
    )

    render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(),
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1.5,
      fallback,
    })

    await waitFor(() => {
      expect(soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded).toHaveBeenCalledTimes(1)
    })

    expect(screen.queryByTestId('fallback')).toBeNull()
  })

  it('keeps the preview graph alive while EQ stages change', async () => {
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockReturnValue(
      new Promise<boolean>(() => {}),
    )

    const { rerender } = render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(),
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1.5,
      volumeMultiplier: 1,
      fallback,
    })

    await waitFor(() => {
      expect(previewGraphMocks.createPreviewClipAudioGraph).toHaveBeenCalledTimes(1)
    })

    playbackStateMocks.current = {
      ...playbackStateMocks.current,
      resolvedAudioEqStages: [DEFAULT_AUDIO_EQ_SETTINGS],
    }

    await rerender({
      audioBuffer: makeAudioBuffer(),
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1.5,
      volumeMultiplier: 1.01,
      fallback,
    })

    await waitFor(() => {
      expect(previewGraphMocks.rampPreviewClipEq).toHaveBeenLastCalledWith(expect.anything(), [
        DEFAULT_AUDIO_EQ_SETTINGS,
      ])
    })

    expect(previewGraphMocks.createPreviewClipAudioGraph).toHaveBeenCalledTimes(1)
    expect(soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded).toHaveBeenCalledTimes(1)
  })

  it('renders fallback after the worklet path fails', async () => {
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockResolvedValue(false)

    render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(),
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1.5,
      fallback,
    })

    await waitFor(() => {
      expect(screen.getByTestId('fallback')).toBeInTheDocument()
    })
  })

  it('runs reverse shuttle through SoundTouch with stable pitch and signed source direction', async () => {
    playbackStateMocks.current = {
      ...playbackStateMocks.current,
      frame: 300,
      playing: true,
      transportPlaybackRate: -4,
    }
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockResolvedValue(true)

    render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(12),
      itemId: 'nested-audio-1',
      durationInFrames: 600,
      playbackRate: 1,
    })

    await waitFor(() => {
      expect(workletNodeMocks.messages).toContainEqual({
        type: 'set-tempo',
        tempo: 4,
      })
      expect(workletNodeMocks.messages).toContainEqual({
        type: 'seek',
        frame: 480000,
        direction: -1,
      })
      expect(workletNodeMocks.messages).toContainEqual({
        type: 'set-pitch',
        pitch: 1,
        cuts: [],
      })
      expect(workletNodeMocks.messages).toContainEqual({
        type: 'set-playing',
        playing: true,
      })
    })
  })

  it("gives the worklet a merged segment's later clip pitch preview from its cut before the playhead reaches it", async () => {
    gizmoState.preview = { 'item-2': { properties: { audioPitchSemitones: 5 } } }
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockResolvedValue(true)

    render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(12),
      itemId: 'item-1',
      durationInFrames: 240,
      playbackRate: 1,
      trimBefore: 30,
      sourceFps: 30,
      parts: [
        {
          itemId: 'item-1',
          startFrame: 0,
          durationInFrames: 90,
          volumeDb: 0,
          audioPitchSemitones: 0,
          audioPitchCents: 0,
          audioEqStages: [],
        },
        {
          itemId: 'item-2',
          startFrame: 90,
          durationInFrames: 150,
          volumeDb: 0,
          audioPitchSemitones: 0,
          audioPitchCents: 0,
          audioEqStages: [],
        },
      ],
    })

    // Item 2 starts 4 s into its source: 1 s trimmed, then item 1's 3 s.
    await waitFor(() => {
      expect(workletNodeMocks.messages).toContainEqual({
        type: 'set-pitch',
        pitch: 1,
        cuts: [{ frame: 4 * 48000, pitch: 2 ** (5 / 12) }],
      })
    })
  })

  it("gives the worklet each clip's own committed pitch from its cut, under its preview", async () => {
    // The preview sets semitones only, so item 2 keeps its committed cents.
    gizmoState.preview = { 'item-2': { properties: { audioPitchSemitones: 4 } } }
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockResolvedValue(true)

    render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(12),
      itemId: 'item-1',
      durationInFrames: 240,
      playbackRate: 1,
      trimBefore: 30,
      sourceFps: 30,
      audioPitchSemitones: 2,
      audioPitchCents: 0,
      parts: [
        {
          itemId: 'item-1',
          startFrame: 0,
          durationInFrames: 90,
          volumeDb: 0,
          audioPitchSemitones: 2,
          audioPitchCents: 0,
          audioEqStages: [],
        },
        {
          itemId: 'item-2',
          startFrame: 90,
          durationInFrames: 150,
          volumeDb: 0,
          audioPitchSemitones: -3,
          audioPitchCents: 50,
          audioEqStages: [],
        },
      ],
    })

    await waitFor(() => {
      expect(workletNodeMocks.messages).toContainEqual({
        type: 'set-pitch',
        pitch: 2 ** (2 / 12),
        cuts: [{ frame: 4 * 48000, pitch: 2 ** (4.5 / 12) }],
      })
    })
  })

  it('reports ready while playing only once the worklet renders', async () => {
    playbackStateMocks.current = { ...playbackStateMocks.current, frame: 30, playing: true }
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockResolvedValue(true)
    const onReady = vi.fn()

    render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(4),
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
      onReady,
    })

    await waitFor(() => {
      expect(workletNodeMocks.messages).toContainEqual(
        expect.objectContaining({ type: 'append-source' }),
      )
    })
    expect(onReady).not.toHaveBeenCalled()

    workletNodeMocks.receive({ type: 'rendering' })
    expect(onReady).toHaveBeenCalled()
  })

  it('reports ready while paused once a decoded window holds the playhead', async () => {
    playbackStateMocks.current = { ...playbackStateMocks.current, frame: 90 }
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockResolvedValue(true)
    const onReady = vi.fn()
    const props = {
      itemId: 'item-1',
      durationInFrames: 240,
      playbackRate: 1,
      onReady,
    }

    // The playhead is 3 s in; the first window runs 0-2 s.
    const { rerender } = render(SoundTouchWorkletAudio, {
      ...props,
      audioBuffer: makeAudioBuffer(2),
      sourceStartOffsetSec: 0,
    })
    await waitFor(() => {
      expect(workletNodeMocks.messages).toContainEqual(
        expect.objectContaining({ type: 'append-source', startFrame: 0 }),
      )
    })
    expect(onReady).not.toHaveBeenCalled()

    await rerender({ ...props, audioBuffer: makeAudioBuffer(2), sourceStartOffsetSec: 2 })
    await waitFor(() => {
      expect(onReady).toHaveBeenCalled()
    })
  })

  it('reads an authored reversed clip backwards without reversing its buffer on the UI thread', async () => {
    playbackStateMocks.current = {
      ...playbackStateMocks.current,
      frame: 90,
      playing: true,
      transportPlaybackRate: 1,
    }
    soundTouchWorkletMocks.ensureSoundTouchPreviewWorkletLoaded.mockResolvedValue(true)

    render(SoundTouchWorkletAudio, {
      audioBuffer: makeAudioBuffer(12),
      itemId: 'reversed-audio-1',
      durationInFrames: 360,
      playbackRate: 1,
      isReversed: true,
      reverseSourceEnd: 360,
    })

    await waitFor(() => {
      expect(workletNodeMocks.messages).toContainEqual(
        expect.objectContaining({
          type: 'seek',
          direction: -1,
        }),
      )
    })
  })
})

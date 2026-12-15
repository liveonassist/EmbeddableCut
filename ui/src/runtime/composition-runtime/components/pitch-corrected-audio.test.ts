// SPDX-License-Identifier: MIT

import { render, waitFor } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { DEFAULT_AUDIO_EQ_SETTINGS } from '@/shared/utils/audio-eq'

const audioDecodeMocks = vi.hoisted(() => ({
  getOrDecodeAudio: vi.fn(),
  getOrDecodeAudioSliceForPlayback: vi.fn(),
}))
const clockRateMocks = vi.hoisted(() => ({ current: 1 }))

vi.mock('@/runtime/composition-runtime/deps/player', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/runtime/composition-runtime/deps/player')>()),
  useClockPlaybackRate: () => ({
    get current() {
      return clockRateMocks.current
    },
  }),
}))

const playbackStateMocks = vi.hoisted(() => ({
  current: {
    frame: 0,
    fps: 30,
    playing: false,
    resolvedVolume: 1,
    resolvedAudioEqStages: [] as (typeof DEFAULT_AUDIO_EQ_SETTINGS)[],
  } as {
    frame: number
    fps: number
    playing: boolean
    transportPlaybackRate?: number
    isPreviewScrubbing?: boolean
    resolvedVolume: number
    resolvedAudioEqStages: (typeof DEFAULT_AUDIO_EQ_SETTINGS)[]
  },
}))

const previewAudioMocks = vi.hoisted(() => {
  const state: { current: HTMLAudioElement | null } = { current: null }
  const createAudio = () =>
    ({
      volume: 1,
      muted: false,
      playbackRate: 1,
      currentTime: 0,
      readyState: 4,
      paused: true,
      seeking: false,
      play: vi.fn().mockImplementation(function (this: { paused: boolean }) {
        this.paused = false
        return Promise.resolve()
      }),
      pause: vi.fn().mockImplementation(function (this: { paused: boolean }) {
        this.paused = true
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as HTMLAudioElement

  return {
    state,
    acquirePreviewAudioElement: vi.fn(() => {
      const audio = createAudio()
      state.current = audio
      return audio
    }),
    releasePreviewAudioElement: vi.fn(),
    markPreviewAudioElementUsesWebAudio: vi.fn(),
  }
})

const previewGraphMocks = vi.hoisted(() => {
  const sourceNode = {
    connect: vi.fn(),
    disconnect: vi.fn(),
  }

  const graph = {
    context: {
      state: 'running' as const,
      currentTime: 0,
      resume: vi.fn(() => Promise.resolve()),
      createMediaElementSource: vi.fn(() => sourceNode),
    },
    sourceInputNode: {},
    outputGainNode: {
      gain: {
        value: 1,
      },
    },
    eqStageNodes: [],
    dispose: vi.fn(),
  }

  return {
    graph,
    sourceNode,
    createPreviewClipAudioGraph: vi.fn(() => graph),
    rampPreviewClipEq: vi.fn(),
    rampPreviewClipGain: vi.fn(),
    setPreviewClipGain: vi.fn(),
    PREVIEW_AUDIO_GAIN_RAMP_SECONDS: 0.008,
  }
})

const storeMocks = vi.hoisted(() => {
  const gizmoState: {
    activeGizmo: null
    preview: Record<string, { properties: Record<string, number> }> | null
  } = { activeGizmo: null, preview: null }
  const useGizmoStore = Object.assign(
    vi.fn((selector?: (state: typeof gizmoState) => unknown) =>
      selector ? selector(gizmoState) : gizmoState,
    ),
    {
      getState: () => gizmoState,
      subscribe: () => () => {},
    },
  )

  return {
    gizmoState,
    useGizmoStore,
    usePlaybackStore: {
      getState: () => ({ isPlaying: false, previewFrame: null }),
    },
  }
})

vi.mock('@/runtime/composition-runtime/utils/audio-decode-cache', () => audioDecodeMocks)
// React re-ran the hook on every render; here each read re-reads the props so
// a rerender picks up the current mock state.
vi.mock('./hooks/use-audio-playback-state.svelte', () => ({
  useAudioPlaybackState: vi.fn(
    (props: () => Record<string, unknown>) =>
      new Proxy(
        {},
        {
          get: (_target, key: string) => {
            const { volumeMultiplier = 1 } = { ...props() } as { volumeMultiplier?: number }
            if (key === 'resolvedVolume') {
              return playbackStateMocks.current.resolvedVolume * volumeMultiplier
            }
            return playbackStateMocks.current[key as keyof typeof playbackStateMocks.current]
          },
        },
      ),
  ),
}))
vi.mock('@/runtime/composition-runtime/utils/preview-audio-element-pool', () => previewAudioMocks)
vi.mock('@/runtime/composition-runtime/utils/preview-audio-graph', () => previewGraphMocks)
vi.mock('@/runtime/composition-runtime/deps/stores', () => storeMocks)
const soundTouchMocks = vi.hoisted(() => ({ reportReady: () => {} }))
vi.mock('./soundtouch-worklet-audio.svelte', async () => {
  const { default: Stub } = await import('./pitch-corrected-audio.harness.svelte')
  return {
    default: (anchor: never, props: { onReady?: () => void }) => {
      soundTouchMocks.reportReady = () => props.onReady?.()
      return Stub(anchor, props as never)
    },
  }
})

import { PitchCorrectedAudio } from './pitch-corrected-audio'

function makeAudioBuffer(durationSeconds = 8): AudioBuffer {
  const sampleRate = 22050
  const length = sampleRate * durationSeconds
  return {
    duration: durationSeconds,
    numberOfChannels: 2,
    length,
    sampleRate,
    getChannelData: () => new Float32Array(length),
  } as unknown as AudioBuffer
}

function makePart(itemId: string, startFrame: number, audioPitchSemitones: number) {
  return {
    itemId,
    startFrame,
    durationInFrames: 60,
    volumeDb: 0,
    audioPitchSemitones,
    audioPitchCents: 0,
    audioEqStages: [],
  }
}

describe('PitchCorrectedAudio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clockRateMocks.current = 1
    storeMocks.gizmoState.preview = null
    playbackStateMocks.current = {
      frame: 0,
      fps: 30,
      playing: false,
      resolvedVolume: 1,
      resolvedAudioEqStages: [],
    }
  })

  it('keeps 1x playback on the native preview path', async () => {
    render(PitchCorrectedAudio, {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
    })

    await waitFor(() => {
      expect(previewAudioMocks.acquirePreviewAudioElement).toHaveBeenCalledWith('blob:audio')
    })

    expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).not.toHaveBeenCalled()
    expect(audioDecodeMocks.getOrDecodeAudio).not.toHaveBeenCalled()
    expect(document.querySelector('[data-testid="pitch"]')).toBeNull()
  })

  it('keeps the native preview graph alive while EQ stages change', async () => {
    const { rerender } = render(PitchCorrectedAudio, {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
      volumeMultiplier: 1,
    })

    await waitFor(() => {
      expect(previewGraphMocks.createPreviewClipAudioGraph).toHaveBeenCalledTimes(1)
    })

    playbackStateMocks.current = {
      ...playbackStateMocks.current,
      resolvedAudioEqStages: [DEFAULT_AUDIO_EQ_SETTINGS],
    }

    await rerender({
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
      volumeMultiplier: 1.01,
    })

    await waitFor(() => {
      expect(previewGraphMocks.rampPreviewClipEq).toHaveBeenLastCalledWith(
        previewGraphMocks.graph,
        [DEFAULT_AUDIO_EQ_SETTINGS],
      )
    })

    expect(previewGraphMocks.createPreviewClipAudioGraph).toHaveBeenCalledTimes(1)
    expect(previewAudioMocks.acquirePreviewAudioElement).toHaveBeenCalledTimes(1)
  })

  it('uses playback-first decode for stretched clips with media ids', async () => {
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(2),
      startTime: 4,
      isComplete: false,
    })
    audioDecodeMocks.getOrDecodeAudio.mockReturnValue(new Promise<AudioBuffer>(() => {}))

    render(PitchCorrectedAudio, {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 240,
      playbackRate: 1.5,
      trimBefore: 120,
      sourceFps: 30,
    })

    await waitFor(() => {
      expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledWith(
        'media-1',
        'blob:audio',
        {
          minReadySeconds: 2,
          waitTimeoutMs: 6000,
          targetTimeSeconds: 4,
        },
      )
    })

    await waitFor(() => {
      expect(document.querySelector('[data-testid="pitch"]')).toHaveAttribute(
        'data-frames',
        String(22050 * 2),
      )
      expect(document.querySelector('[data-testid="pitch"]')).toHaveAttribute('data-offset', '4')
    })

    expect(audioDecodeMocks.getOrDecodeAudio).not.toHaveBeenCalled()
  })

  it('defers decoded pitch audio until an active preview scrub settles', async () => {
    playbackStateMocks.current.isPreviewScrubbing = true
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(2),
      startTime: 0,
      isComplete: false,
    })
    audioDecodeMocks.getOrDecodeAudio.mockReturnValue(new Promise<AudioBuffer>(() => {}))

    const { rerender } = render(PitchCorrectedAudio, {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 240,
      playbackRate: 1.5,
    })

    await Promise.resolve()
    expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).not.toHaveBeenCalled()
    expect(audioDecodeMocks.getOrDecodeAudio).not.toHaveBeenCalled()

    playbackStateMocks.current.isPreviewScrubbing = false
    await rerender({
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 241,
      playbackRate: 1.5,
    })

    await waitFor(() => {
      expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledTimes(1)
      expect(audioDecodeMocks.getOrDecodeAudio).not.toHaveBeenCalled()
    })
  })

  it('uses a synthetic decode key when pitch correction is needed without a media id', async () => {
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(2),
      startTime: 0,
      isComplete: false,
    })
    audioDecodeMocks.getOrDecodeAudio.mockReturnValue(new Promise<AudioBuffer>(() => {}))

    render(PitchCorrectedAudio, {
      src: 'blob:audio',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1.25,
    })

    await waitFor(() => {
      expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledWith(
        'legacy-src:blob:audio',
        'blob:audio',
        expect.objectContaining({
          minReadySeconds: 2,
          waitTimeoutMs: 6000,
        }),
      )
    })

    expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
  })

  it('uses the decoded path for pitch-only shifts at 1x playback', async () => {
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(2),
      startTime: 0,
      isComplete: false,
    })
    audioDecodeMocks.getOrDecodeAudio.mockReturnValue(new Promise<AudioBuffer>(() => {}))

    render(PitchCorrectedAudio, {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
      audioPitchSemitones: 4,
    })

    await waitFor(() => {
      expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledTimes(1)
    })

    expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
  })

  it('uses the decoded path while a later clip of a merged segment previews its pitch', async () => {
    storeMocks.gizmoState.preview = { 'item-2': { properties: { audioPitchSemitones: 0 } } }
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(2),
      startTime: 0,
      isComplete: false,
    })
    audioDecodeMocks.getOrDecodeAudio.mockReturnValue(new Promise<AudioBuffer>(() => {}))

    render(PitchCorrectedAudio, {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
      parts: [makePart('item-1', 0, 0), makePart('item-2', 60, 0)],
    })

    await waitFor(() => {
      expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledTimes(1)
    })
    expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
  })

  it('stays on the decoded path when a later clip of a merged segment commits its pitch', async () => {
    playbackStateMocks.current.playing = true
    storeMocks.gizmoState.preview = { 'item-2': { properties: { audioPitchSemitones: 5 } } }
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(2),
      startTime: 0,
      isComplete: false,
    })
    const props = {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
      parts: [makePart('item-1', 0, 0), makePart('item-2', 60, 0)],
    }
    const { rerender } = render(PitchCorrectedAudio, props)
    await waitFor(() => {
      expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
    })
    soundTouchMocks.reportReady()
    await waitFor(() => {
      expect(previewAudioMocks.releasePreviewAudioElement).toHaveBeenCalledTimes(1)
    })

    // The commit reaches playback, and then the preview it replaces clears.
    await rerender({ ...props, parts: [makePart('item-1', 0, 0), makePart('item-2', 60, 5)] })
    storeMocks.gizmoState.preview = null
    await rerender({ ...props, parts: [makePart('item-1', 0, 0), makePart('item-2', 60, 5)] })

    expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
    expect(previewAudioMocks.acquirePreviewAudioElement).toHaveBeenCalledTimes(1)
    expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledTimes(1)
  })

  it('keeps the playing element until the decoded path is ready, then fades it out', async () => {
    playbackStateMocks.current.playing = true
    let resolveSlice: (slice: unknown) => void = () => {}
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockReturnValue(
      new Promise((resolve) => (resolveSlice = resolve)),
    )
    const props = {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
    }
    const { rerender } = render(PitchCorrectedAudio, props)
    await waitFor(() => {
      expect(previewAudioMocks.acquirePreviewAudioElement).toHaveBeenCalledTimes(1)
    })

    await rerender({ ...props, audioPitchSemitones: 4 })
    await waitFor(() => {
      expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledTimes(1)
    })
    // The decode is covered by the element already playing, not a new one.
    expect(previewAudioMocks.acquirePreviewAudioElement).toHaveBeenCalledTimes(1)

    resolveSlice({ buffer: makeAudioBuffer(2), startTime: 0, isComplete: false })
    await waitFor(() => {
      expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
    })
    expect(previewAudioMocks.releasePreviewAudioElement).not.toHaveBeenCalled()

    soundTouchMocks.reportReady()
    await waitFor(() => {
      expect(previewGraphMocks.rampPreviewClipGain).toHaveBeenLastCalledWith(
        previewGraphMocks.graph,
        0,
      )
    })
    await waitFor(() => {
      expect(previewAudioMocks.releasePreviewAudioElement).toHaveBeenCalledTimes(1)
    })
  })

  it('keeps the decoded path until the element that replaces it plays', async () => {
    playbackStateMocks.current.playing = true
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(2),
      startTime: 0,
      isComplete: false,
    })
    const props = {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'item-1',
      durationInFrames: 120,
      playbackRate: 1,
      audioPitchSemitones: 4,
    }
    const { rerender } = render(PitchCorrectedAudio, props)
    await waitFor(() => {
      expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
    })
    soundTouchMocks.reportReady()
    await waitFor(() => {
      expect(previewAudioMocks.releasePreviewAudioElement).toHaveBeenCalledTimes(1)
    })

    await rerender({ ...props, audioPitchSemitones: 0 })
    await waitFor(() => {
      expect(previewAudioMocks.acquirePreviewAudioElement).toHaveBeenCalledTimes(2)
    })
    const audio = previewAudioMocks.state.current!
    await waitFor(() => {
      expect(audio.play).toHaveBeenCalled()
    })
    expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()

    const onPlaying = vi
      .mocked(audio.addEventListener)
      .mock.calls.find(([type]) => type === 'playing')?.[1] as () => void
    onPlaying()
    await waitFor(() => {
      expect(document.querySelector('[data-testid="pitch"]')).toBeNull()
    })
  })

  it('uses a reverse-ready decoded window for transient reverse shuttle', async () => {
    clockRateMocks.current = -4
    playbackStateMocks.current = {
      ...playbackStateMocks.current,
      frame: 300,
      playing: true,
      transportPlaybackRate: -4,
    }
    audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mockResolvedValue({
      buffer: makeAudioBuffer(6),
      startTime: 6,
      isComplete: false,
    })
    audioDecodeMocks.getOrDecodeAudio.mockReturnValue(new Promise<AudioBuffer>(() => {}))

    render(PitchCorrectedAudio, {
      src: 'blob:audio',
      mediaId: 'media-1',
      itemId: 'nested-audio-1',
      durationInFrames: 600,
      playbackRate: 1,
    })

    await waitFor(() => {
      expect(audioDecodeMocks.getOrDecodeAudioSliceForPlayback).toHaveBeenCalledTimes(1)
    })
    const reverseOptions = audioDecodeMocks.getOrDecodeAudioSliceForPlayback.mock.calls[0]?.[2]
    expect(reverseOptions?.targetTimeSeconds).toBeCloseTo(10, 4)
    expect(reverseOptions?.preRollSeconds).toBe(4)
    expect(document.querySelector('[data-testid="pitch"]')).toBeInTheDocument()
  })
})

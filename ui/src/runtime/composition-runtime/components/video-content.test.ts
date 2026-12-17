// SPDX-License-Identifier: MIT

import { flushSync } from 'svelte'
import { act, render, waitFor } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { shouldIssueCoalescedReverseVideoSeek } from '@/runtime/composition-runtime/utils/video-sync-plan'
import { VideoContent } from './video-content'
import { sequenceFrame } from './video-content.test-state.svelte'

const testState = vi.hoisted(() => ({
  preloadSourceMock: vi.fn(() => Promise.resolve()),
  acquireForClipMock: vi.fn(),
  releaseClipMock: vi.fn(),
  registerDomVideoElementMock: vi.fn(),
  unregisterDomVideoElementMock: vi.fn(),
  pool: null as {
    preloadSource: ReturnType<typeof vi.fn>
    acquireForClip: ReturnType<typeof vi.fn>
    releaseClip: ReturnType<typeof vi.fn>
  } | null,
  playbackState: {
    currentFrame: 0,
    isPlaying: true,
    previewFrame: null as number | null,
    volume: 1,
    muted: false,
  },
  gizmoState: {
    activeGizmo: null,
    preview: null as Record<string, unknown> | null,
  },
  clock: Object.assign(new EventTarget(), {
    currentFrame: 0,
    onFrameChange: () => () => {},
  }),
}))

testState.pool = {
  preloadSource: testState.preloadSourceMock,
  acquireForClip: testState.acquireForClipMock,
  releaseClip: testState.releaseClipMock,
}

const {
  preloadSourceMock,
  acquireForClipMock,
  releaseClipMock,
  registerDomVideoElementMock,
  unregisterDomVideoElementMock,
  playbackState,
  gizmoState,
} = testState

function createStoreHook<TState extends object>(state: TState) {
  const hook = ((selector?: (value: TState) => unknown) =>
    selector ? selector(state) : state) as ((selector?: (value: TState) => unknown) => unknown) & {
    getState: () => TState
    subscribe: () => () => void
  }
  hook.getState = () => state
  hook.subscribe = () => () => {}
  return hook
}

function createMockVideoElement(): HTMLVideoElement & { readonly currentTimeReads: number } {
  const element = document.createElement('video')
  let currentTimeValue = 0
  let pausedValue = true
  let currentTimeReads = 0

  Object.defineProperty(element, 'readyState', {
    configurable: true,
    get: () => 4,
  })
  Object.defineProperty(element, 'videoWidth', {
    configurable: true,
    get: () => 1920,
  })
  Object.defineProperty(element, 'duration', {
    configurable: true,
    get: () => 120,
  })
  Object.defineProperty(element, 'currentTime', {
    configurable: true,
    get: () => {
      currentTimeReads++
      return currentTimeValue
    },
    set: (value: number) => {
      currentTimeValue = value
    },
  })
  Object.defineProperty(element, 'paused', {
    configurable: true,
    get: () => pausedValue,
  })

  element.play = vi.fn(async () => {
    pausedValue = false
  })
  element.pause = vi.fn(() => {
    pausedValue = true
  })
  element.requestVideoFrameCallback = vi.fn(() => 1)
  element.cancelVideoFrameCallback = vi.fn()
  Object.defineProperty(element, 'currentTimeReads', {
    get: () => currentTimeReads,
  })

  return element as HTMLVideoElement & { readonly currentTimeReads: number }
}

vi.mock('./video-content/video-content-shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./video-content/video-content-shared')>()),
  supportsRVFC: true,
}))

vi.mock('@/runtime/composition-runtime/deps/player', async () => {
  const { sequenceFrame } = await import('./video-content.test-state.svelte')
  return {
    useSequenceContext: () => ({
      get localFrame() {
        return sequenceFrame.current
      },
      from: 0,
      durationInFrames: 120,
      parentFrom: 0,
    }),
    useVideoSourcePool: () => testState.pool!,
    useClock: () => testState.clock,
    useClockPlaybackRate: () => ({ current: 1 }),
    interpolate: () => 0,
    isVideoPoolAbortError: () => false,
  }
})

vi.mock('@/runtime/composition-runtime/deps/stores', () => ({
  usePlaybackStore: createStoreHook(testState.playbackState),
  useGizmoStore: createStoreHook(testState.gizmoState),
}))

vi.mock('../hooks/use-player-compat.svelte', () => ({
  useVideoConfig: () => ({ fps: 30, width: 1280, height: 720, durationInFrames: 120 }),
  useIsPlaying: () => ({
    get current() {
      return testState.playbackState.isPlaying
    },
  }),
}))

vi.mock('../contexts/keyframes-context', () => ({
  useItemKeyframesFromContext: () => ({ current: null }),
}))

vi.mock('@/runtime/composition-runtime/deps/keyframes', () => ({
  getPropertyKeyframes: () => [],
  interpolatePropertyValue: (_keyframes: unknown, _frame: number, fallback: number) => fallback,
}))

vi.mock('@/runtime/composition-runtime/utils/dom-video-element-registry', () => ({
  registerDomVideoElement: testState.registerDomVideoElementMock,
  unregisterDomVideoElement: testState.unregisterDomVideoElementMock,
}))

vi.mock('./video-audio-context.svelte', () => ({
  applyVideoElementAudioState: vi.fn(),
  useVideoAudioState: vi.fn(() => ({ audioVolume: 1, resolvedAudioEqStages: [] })),
  connectedVideoElements: new WeakSet<HTMLVideoElement>(),
  videoAudioContexts: new WeakMap<HTMLVideoElement, AudioContext>(),
  ensureAudioContextResumed: vi.fn(),
}))

describe('VideoContent pooled handoff', () => {
  beforeEach(() => {
    preloadSourceMock.mockClear()
    acquireForClipMock.mockClear()
    releaseClipMock.mockClear()
    registerDomVideoElementMock.mockClear()
    unregisterDomVideoElementMock.mockClear()
    playbackState.currentFrame = 0
    playbackState.isPlaying = true
    playbackState.previewFrame = null
    playbackState.volume = 1
    playbackState.muted = false
    gizmoState.activeGizmo = null
    gizmoState.preview = null
    sequenceFrame.current = 0
  })

  it('keeps the acquired pool element when only itemId changes on the same pool lane', async () => {
    const pooledElement = createMockVideoElement()
    acquireForClipMock.mockReturnValue(pooledElement)

    const { rerender } = render(VideoContent, {
      item: {
        id: 'clip-a',
        type: 'video',
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'Clip A',
        src: 'blob:test',
        _poolClipId: 'group-origin-1',
      },
      muted: false,
      safeTrimBefore: 0,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })

    await waitFor(() => {
      expect(acquireForClipMock).toHaveBeenCalledTimes(1)
      expect(registerDomVideoElementMock).toHaveBeenCalledWith('clip-a', pooledElement)
    })

    await rerender({
      item: {
        id: 'clip-b',
        type: 'video',
        trackId: 'track-1',
        from: 30,
        durationInFrames: 60,
        label: 'Clip B',
        src: 'blob:test',
        _poolClipId: 'group-origin-1',
      },
      muted: false,
      safeTrimBefore: 30,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })

    await waitFor(() => {
      expect(unregisterDomVideoElementMock).toHaveBeenCalledWith('clip-a', pooledElement)
      expect(registerDomVideoElementMock).toHaveBeenCalledWith('clip-b', pooledElement)
    })

    expect(acquireForClipMock).toHaveBeenCalledTimes(1)
    expect(releaseClipMock).not.toHaveBeenCalled()
  })

  it('leaves an element in the container of a clip that took it since', async () => {
    const element = createMockVideoElement()
    acquireForClipMock.mockReturnValue(element)
    const props = (id: string) => ({
      item: {
        id,
        type: 'video' as const,
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: id,
        src: 'blob:test',
        _poolClipId: 'group-origin-shared',
      },
      muted: false,
      safeTrimBefore: 0,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })
    const first = render(VideoContent, props('clip-first'))
    await waitFor(() => expect(element.parentElement?.dataset.itemId).toBe('clip-first'))
    render(VideoContent, props('clip-second'))
    await waitFor(() => expect(element.parentElement?.dataset.itemId).toBe('clip-second'))

    first.unmount()
    expect(element.parentElement?.dataset.itemId).toBe('clip-second')
  })

  it('keeps a decoder pre-warm single-flight and restores its paused source time', async () => {
    vi.useFakeTimers()
    playbackState.isPlaying = false
    const pooledElement = createMockVideoElement()
    let resolvePlay!: () => void
    pooledElement.play = vi.fn(() => {
      Object.defineProperty(pooledElement, 'paused', {
        configurable: true,
        get: () => false,
      })
      return new Promise<void>((resolve) => {
        resolvePlay = resolve
      })
    })
    acquireForClipMock.mockReturnValue(pooledElement)

    const rendered = render(VideoContent, {
      item: {
        id: 'clip-a',
        type: 'video',
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'Clip A',
        src: 'blob:test',
        _poolClipId: 'group-origin-1',
      },
      muted: false,
      safeTrimBefore: 0,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(pooledElement.play).toHaveBeenCalledTimes(1)
    const preWarmStartTime = pooledElement.currentTime

    // play() can emit canplay while its promise is still pending. That signal
    // must not start another warm or leave the element on a decoded-ahead frame.
    pooledElement.currentTime = 0.25
    pooledElement.dispatchEvent(new Event('canplay'))
    await act(async () => {
      resolvePlay()
      await Promise.resolve()
    })

    expect(pooledElement.pause).toHaveBeenCalled()
    expect(pooledElement.currentTime).toBe(preWarmStartTime)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(pooledElement.play).toHaveBeenCalledTimes(1)
    rendered.unmount()
    vi.useRealTimers()
  })

  it('never plays a visibly presented paused video to warm its decoder', async () => {
    vi.useFakeTimers()
    playbackState.isPlaying = false
    const pooledElement = createMockVideoElement()
    pooledElement.getClientRects = vi.fn(() => ({ length: 1 }) as unknown as DOMRectList)
    acquireForClipMock.mockReturnValue(pooledElement)

    const rendered = render(VideoContent, {
      item: {
        id: 'clip-visible',
        type: 'video',
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'Visible clip',
        src: 'blob:test',
        _poolClipId: 'group-origin-visible',
      },
      muted: false,
      safeTrimBefore: 0,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(pooledElement.isConnected).toBe(true)
    expect(pooledElement.play).not.toHaveBeenCalled()
    rendered.unmount()
    vi.useRealTimers()
  })
})

describe('coalesced reverse video seeking', () => {
  it('keeps only one browser seek in flight and accepts the newest target after settlement', () => {
    expect(
      shouldIssueCoalescedReverseVideoSeek({
        seeking: false,
        seekInFlight: false,
        currentTime: 8,
        targetTime: 7.5,
      }),
    ).toBe(true)
    expect(
      shouldIssueCoalescedReverseVideoSeek({
        seeking: true,
        seekInFlight: true,
        currentTime: 8,
        targetTime: 6,
      }),
    ).toBe(false)
    expect(
      shouldIssueCoalescedReverseVideoSeek({
        seeking: false,
        seekInFlight: false,
        currentTime: 6.0005,
        targetTime: 6,
      }),
    ).toBe(false)
  })
})

describe('playing video sync with requestVideoFrameCallback', () => {
  function playFrames(frames: number[]) {
    for (const frame of frames) {
      sequenceFrame.current = frame
      flushSync()
    }
  }

  it('leaves frames to the callback once the element plays, until a seek or a pause', async () => {
    sequenceFrame.current = 0
    playbackState.isPlaying = true
    const element = createMockVideoElement()
    acquireForClipMock.mockReturnValue(element)
    render(VideoContent, {
      item: {
        id: 'clip-playing',
        type: 'video',
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'Playing clip',
        src: 'blob:test',
        _poolClipId: 'group-origin-playing',
      },
      muted: false,
      safeTrimBefore: 0,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })
    await waitFor(() => expect(element.paused).toBe(false))
    playFrames([1, 2])

    const settledReads = element.currentTimeReads
    playFrames([3, 4, 5, 6])
    expect(element.currentTimeReads).toBe(settledReads)

    testState.clock.dispatchEvent(new Event('seek'))
    playFrames([40])
    expect(element.currentTimeReads).toBeGreaterThan(settledReads)

    // Paused under it, the element is played again on the next frame.
    element.pause()
    element.dispatchEvent(new Event('pause'))
    vi.mocked(element.play).mockClear()
    playFrames([41])
    expect(element.play).toHaveBeenCalledTimes(1)
  })

  it('moves the frame callback to an element that replaces the source on the same lane', async () => {
    sequenceFrame.current = 0
    playbackState.isPlaying = true
    const sourceElement = createMockVideoElement()
    const proxyElement = createMockVideoElement()
    acquireForClipMock.mockClear()
    acquireForClipMock.mockReturnValueOnce(sourceElement).mockReturnValueOnce(proxyElement)
    const props = (src: string) => ({
      item: {
        id: 'clip-renewed',
        type: 'video' as const,
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'Renewed clip',
        src,
        _poolClipId: 'group-origin-renewed',
      },
      muted: false,
      safeTrimBefore: 0,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })
    const { rerender } = render(VideoContent, props('blob:source'))
    await waitFor(() => expect(sourceElement.requestVideoFrameCallback).toHaveBeenCalled())

    await rerender(props('blob:proxy'))
    await waitFor(() => expect(acquireForClipMock).toHaveBeenCalledTimes(2))
    flushSync()

    expect(proxyElement.requestVideoFrameCallback).toHaveBeenCalled()
    expect(sourceElement.cancelVideoFrameCallback).toHaveBeenCalled()
  })

  it('keeps a premounted element paused at its in-point when it can play', async () => {
    sequenceFrame.current = -1
    playbackState.isPlaying = true
    const element = createMockVideoElement()
    acquireForClipMock.mockReturnValue(element)
    render(VideoContent, {
      item: {
        id: 'clip-premounted',
        type: 'video',
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'Premounted clip',
        src: 'blob:test',
        _poolClipId: 'group-origin-premounted',
      },
      muted: false,
      safeTrimBefore: 300,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })
    await waitFor(() => expect(acquireForClipMock).toHaveBeenCalled())

    element.dispatchEvent(new Event('canplay'))
    expect(element.play).not.toHaveBeenCalled()
    expect(element.currentTime).toBeCloseTo(10)

    playFrames([0])
    expect(element.play).toHaveBeenCalledTimes(1)
    expect(element.currentTime).toBeCloseTo(10)
  })

  it('seeks a premounted element when playback jumps past its first frame', async () => {
    sequenceFrame.current = -1
    playbackState.isPlaying = true
    const element = createMockVideoElement()
    acquireForClipMock.mockReturnValue(element)
    render(VideoContent, {
      item: {
        id: 'clip-jumped',
        type: 'video',
        trackId: 'track-1',
        from: 0,
        durationInFrames: 90,
        label: 'Jumped clip',
        src: 'blob:test',
        _poolClipId: 'group-origin-jumped',
      },
      muted: false,
      safeTrimBefore: 300,
      playbackRate: 1,
      sourceFps: 30,
      audioEqStages: [],
    })
    await waitFor(() => expect(acquireForClipMock).toHaveBeenCalled())
    expect(element.currentTime).toBeCloseTo(10)

    playFrames([30])
    expect(element.currentTime).toBeCloseTo(11)
    expect(element.play).toHaveBeenCalledTimes(1)
  })
})

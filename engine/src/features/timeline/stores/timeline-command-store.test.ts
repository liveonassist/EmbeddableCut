// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

// Undo/redo history is restored into the domain stores, and restoring project
// metadata writes it back through storage — mock the storage write only.
const indexedDbMocks = vi.hoisted(() => ({
  updateProject: vi.fn(),
}))

vi.mock('@/infrastructure/storage', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    ...indexedDbMocks,
  }
})

import { useProjectStore } from '@/features/timeline/deps/projects'
import { usePlaybackStore } from '@/shared/state/playback'
import {
  makeTimelineAudioItem,
  makeTimelineTrack,
  resetTimelineCompositionTestState,
  setTimelineState,
} from '../test-helpers'
import { useItemsStore } from './items-store'
import { useKeyframesStore } from './keyframes-store'
import { useMarkersStore } from './markers-store'
import { useTransitionsStore } from './transitions-store'
import { useTimelineCommandStore } from './timeline-command-store'
import { captureSnapshot } from './commands/snapshot'
import { useTimelineSettingsStore } from './timeline-settings-store'
import { rateStretchItemWithoutHistory } from './actions/item-edit-actions'
import { updateItem } from './actions/item-actions'

describe('timeline-command-store undo/redo', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetTimelineCompositionTestState()
  })

  it('undos and redos an item update', () => {
    setTimelineState({
      tracks: [
        {
          id: 'track-a1',
          name: 'A1',
          kind: 'audio',
          height: 80,
          locked: false,
          visible: true,
          muted: false,
          solo: false,
          order: 0,
          items: [],
        },
      ],
      items: [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-a1',
          from: 0,
          durationInFrames: 90,
          label: 'voiceover.wav',
          src: 'blob:audio',
          mediaId: 'media-a1',
          volume: 0,
        },
      ],
    })

    updateItem('audio-1', { volume: -9.5 })
    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(-9.5)

    useTimelineCommandStore.getState().undo()
    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(0)

    useTimelineCommandStore.getState().redo()
    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(-9.5)
  })

  it('keeps the clips an undo leaves alone', () => {
    const track = {
      id: 'track-a1',
      name: 'A1',
      kind: 'audio' as const,
      height: 80,
      locked: false,
      visible: true,
      muted: false,
      solo: false,
      order: 0,
      items: [],
    }
    const clip = (id: string, from: number) => ({
      id,
      type: 'audio' as const,
      trackId: 'track-a1',
      from,
      durationInFrames: 90,
      label: `${id}.wav`,
      src: 'blob:audio',
      mediaId: 'media-a1',
      volume: 0,
    })
    setTimelineState({ tracks: [track], items: [clip('audio-1', 0), clip('audio-2', 90)] })
    const untouched = useItemsStore.getState().itemById['audio-2']

    updateItem('audio-1', { volume: -9.5 })
    useTimelineCommandStore.getState().undo()

    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(0)
    expect(useItemsStore.getState().itemById['audio-2']).toBe(untouched)
  })

  it('leaves a saved project unsaved after an undo or a redo, but not after neither', () => {
    const { undo, redo } = useTimelineCommandStore.getState()
    const { markClean } = useTimelineSettingsStore.getState()
    const isDirty = () => useTimelineSettingsStore.getState().isDirty
    setTimelineState({ items: [makeTimelineAudioItem({ volume: 0 })] })
    updateItem('audio-1', { volume: -9.5 })

    markClean()
    redo()
    expect(isDirty()).toBe(false)

    undo()
    expect(isDirty()).toBe(true)

    markClean()
    undo()
    expect(isDirty()).toBe(false)

    redo()
    expect(isDirty()).toBe(true)
  })

  it('leaves the playhead where it is on undo and redo', () => {
    setTimelineState({
      tracks: [
        {
          id: 'track-a1',
          name: 'A1',
          kind: 'audio',
          height: 80,
          locked: false,
          visible: true,
          muted: false,
          solo: false,
          order: 0,
          items: [],
        },
      ],
      items: [
        {
          id: 'audio-1',
          type: 'audio',
          trackId: 'track-a1',
          from: 0,
          durationInFrames: 90,
          label: 'voiceover.wav',
          src: 'blob:audio',
          mediaId: 'media-a1',
          volume: 0,
        },
      ],
    })
    usePlaybackStore.getState().setCurrentFrame(12)
    updateItem('audio-1', { volume: -9.5 })

    usePlaybackStore.getState().setCurrentFrame(60)
    useTimelineCommandStore.getState().undo()
    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(0)
    expect(usePlaybackStore.getState().currentFrame).toBe(60)

    usePlaybackStore.getState().setCurrentFrame(75)
    useTimelineCommandStore.getState().redo()
    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(-9.5)
    expect(usePlaybackStore.getState().currentFrame).toBe(75)
  })

  it('undos and redos current project metadata changes through the shared history', async () => {
    useProjectStore.setState({
      projects: [
        {
          id: 'project-1',
          name: 'Test Project',
          description: '',
          createdAt: 1,
          updatedAt: 1,
          duration: 0,
          metadata: {
            width: 1920,
            height: 1080,
            fps: 30,
            backgroundColor: '#000000',
          },
        },
      ],
      currentProject: {
        id: 'project-1',
        name: 'Test Project',
        description: '',
        createdAt: 1,
        updatedAt: 1,
        duration: 0,
        metadata: {
          width: 1920,
          height: 1080,
          fps: 30,
          backgroundColor: '#000000',
        },
      },
    })

    const beforeSnapshot = captureSnapshot()
    useProjectStore.setState((state) => ({
      currentProject: state.currentProject
        ? {
            ...state.currentProject,
            metadata: {
              ...state.currentProject.metadata,
              width: 1280,
              height: 720,
            },
          }
        : null,
      projects: state.projects.map((project) =>
        project.id === 'project-1'
          ? {
              ...project,
              metadata: {
                ...project.metadata,
                width: 1280,
                height: 720,
              },
            }
          : project,
      ),
    }))
    useTimelineCommandStore
      .getState()
      .addUndoEntry(
        { type: 'UPDATE_PROJECT_METADATA', payload: { fields: ['width', 'height'] } },
        beforeSnapshot,
      )

    expect(useProjectStore.getState().currentProject?.metadata).toMatchObject({
      width: 1280,
      height: 720,
    })

    useTimelineCommandStore.getState().undo()
    expect(useProjectStore.getState().currentProject?.metadata).toMatchObject({
      width: 1920,
      height: 1080,
    })

    useTimelineCommandStore.getState().redo()
    expect(useProjectStore.getState().currentProject?.metadata).toMatchObject({
      width: 1280,
      height: 720,
    })

    await Promise.resolve()
    expect(indexedDbMocks.updateProject).toHaveBeenCalledWith(
      'project-1',
      expect.objectContaining({
        metadata: expect.objectContaining({
          width: 1280,
          height: 720,
        }),
      }),
    )
  })

  it('collapses multiple rate-stretch preview steps into one undo entry when committed once', () => {
    useItemsStore.getState().setTracks([
      {
        id: 'track-v1',
        name: 'V1',
        kind: 'video',
        height: 80,
        locked: false,
        visible: true,
        muted: false,
        solo: false,
        order: 0,
        items: [],
      },
    ])
    useItemsStore.getState().setItems([
      {
        id: 'video-1',
        type: 'video',
        trackId: 'track-v1',
        from: 0,
        durationInFrames: 120,
        label: 'clip.mp4',
        src: 'blob:video',
        mediaId: 'media-v1',
        sourceStart: 0,
        sourceEnd: 120,
        sourceDuration: 120,
        sourceFps: 30,
        speed: 1,
      },
    ])

    const beforeSnapshot = captureSnapshot()

    rateStretchItemWithoutHistory('video-1', 0, 96, 1.25)
    rateStretchItemWithoutHistory('video-1', 0, 80, 1.5)
    useTimelineCommandStore
      .getState()
      .addUndoEntry(
        { type: 'RATE_STRETCH_ITEM', payload: { ids: ['video-1'], newSpeed: 1.5 } },
        beforeSnapshot,
      )

    expect(useTimelineCommandStore.getState().undoStack).toHaveLength(1)
    expect(useItemsStore.getState().itemById['video-1']).toMatchObject({
      durationInFrames: 80,
      speed: 1.5,
    })

    useTimelineCommandStore.getState().undo()

    expect(useItemsStore.getState().itemById['video-1']).toMatchObject({
      durationInFrames: 120,
      speed: 1,
    })
  })
})

describe('a command that throws', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetTimelineCompositionTestState()
    setTimelineState({ items: [makeTimelineAudioItem({ volume: 0 })], inPoint: 10, outPoint: 40 })
    // One step to undo and one to redo, on a saved project.
    updateItem('audio-1', { volume: -3 })
    updateItem('audio-1', { volume: -6 })
    useTimelineCommandStore.getState().undo()
    useTimelineSettingsStore.getState().markClean()
  })

  const execute = (action: () => void) =>
    useTimelineCommandStore.getState().execute({ type: 'TEST' }, action)
  const history = () => {
    const { undoStack, redoStack, canUndo, canRedo } = useTimelineCommandStore.getState()
    return { undoStack, redoStack, canUndo, canRedo }
  }

  const updateItemWithoutHistory = (updates: { volume: number }) =>
    useItemsStore.getState()._updateItem('audio-1', updates)

  function editEveryStore() {
    updateItemWithoutHistory({ volume: -20 })
    useItemsStore.getState().setTracks([makeTimelineTrack({ id: 'new', name: 'V1', order: 0 })])
    useTransitionsStore.getState()._addTransition('audio-1', 'audio-2', 'new')
    useKeyframesStore.getState()._addKeyframe('audio-1', 'volume', 0, 1)
    useMarkersStore.getState().setInOutPoints(null, null)
    useTimelineSettingsStore.getState().setFps(60)
    useTimelineSettingsStore.getState().markDirty()
  }

  it('leaves the timeline, the history and the dirty flag as they were', () => {
    const before = captureSnapshot()
    const historyBefore = history()

    expect(() =>
      execute(() => {
        editEveryStore()
        throw new Error('half way')
      }),
    ).toThrow('half way')

    expect(captureSnapshot()).toEqual(before)
    expect(useKeyframesStore.getState().keyframesByItemId).toEqual({})
    expect(history()).toEqual(historyBefore)
    expect(useTimelineSettingsStore.getState().isDirty).toBe(false)

    useTimelineCommandStore.getState().redo()
    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(-6)
  })

  it('takes the steps of the commands inside it along', () => {
    const before = captureSnapshot()
    const historyBefore = history()

    expect(() =>
      execute(() => {
        updateItem('audio-1', { volume: -20 })
        throw new Error('after a nested command')
      }),
    ).toThrow('after a nested command')

    expect(captureSnapshot()).toEqual(before)
    expect(history()).toEqual(historyBefore)
  })

  it('only undoes its own edits when the command around it carries on', () => {
    execute(() => {
      updateItemWithoutHistory({ volume: -20 })
      expect(() =>
        execute(() => {
          updateItemWithoutHistory({ volume: -30 })
          throw new Error('nested')
        }),
      ).toThrow('nested')
    })

    expect(useItemsStore.getState().itemById['audio-1']?.volume).toBe(-20)
    expect(history().undoStack).toHaveLength(2)
  })

  it('is rolled back in full while the listener that made it throw still throws', () => {
    const before = captureSnapshot()
    const historyBefore = history()
    const stopThrowing = useItemsStore.subscribe(() => {
      throw new Error('the UI broke')
    })
    let shownVolume: number | undefined
    const stopShowing = useItemsStore.subscribe((state) => {
      shownVolume = state.itemById['audio-1']?.volume
    })

    expect(() => execute(editEveryStore)).toThrow('the UI broke')
    stopThrowing()
    stopShowing()

    expect(captureSnapshot()).toEqual(before)
    expect(history()).toEqual(historyBefore)
    expect(useTimelineSettingsStore.getState().isDirty).toBe(false)
    expect(shownVolume).toBe(-3)
  })
})

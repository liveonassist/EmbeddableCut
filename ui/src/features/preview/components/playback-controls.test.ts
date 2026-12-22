// SPDX-License-Identifier: MIT

import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { usePlaybackStore } from '@/shared/state/playback'
import { usePreviewBridgeStore } from '@/shared/state/preview-bridge'
import { useItemsStore } from '@/features/preview/deps/timeline-store'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import {
  importMediaLibraryService,
  useMediaLibraryStore,
} from '@/features/preview/deps/media-library-contract'
import PlaybackControls from './playback-controls.svelte'

const sonnerMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}))

vi.mock('svelte-sonner', () => ({
  toast: sonnerMocks,
}))

describe('PlaybackControls frame capture', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()

    vi.stubGlobal(
      'ResizeObserver',
      class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )

    usePlaybackStore.setState({
      currentFrame: 12,
      previewFrame: null,
      isPlaying: false,
      volume: 1,
      useProxy: true,
    })
    usePreviewBridgeStore.setState({
      displayedFrame: null,
      captureFrame: null,
      captureFrameImageData: null,
      captureCanvasSource: async () =>
        ({
          width: 1920,
          height: 1080,
          convertToBlob: async () => new Blob(['frame-bytes'], { type: 'image/png' }),
        }) as unknown as OffscreenCanvas,
    })

    useMediaLibraryStore.setState({
      currentProjectId: 'project-1',
      mediaItems: [],
      mediaById: {},
      selectedMediaIds: [],
      notification: null,
    })

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:frame-download'),
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })

  it('captures the current frame, downloads it, and saves it to the media library', async () => {
    const savedMedia = {
      id: 'captured-frame-1',
      storageType: 'opfs' as const,
      opfsPath: 'content/ca/pt/captured-frame-1/data',
      fileName: 'frame-12.png',
      fileSize: 11,
      mimeType: 'image/png',
      duration: 0,
      width: 1920,
      height: 1080,
      fps: 0,
      codec: 'png',
      bitrate: 0,
      thumbnailId: 'thumbnail-1',
      tags: ['frame-capture'],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    const { mediaLibraryService } = await importMediaLibraryService()
    const importGeneratedImageSpy = vi
      .spyOn(mediaLibraryService, 'importGeneratedImage')
      .mockResolvedValue(savedMedia)

    render(PlaybackControls, { props: { totalFrames: 1000, fps: 30 } })

    await fireEvent.click(screen.getByRole('button', { name: 'Save frame' }))

    await waitFor(() => {
      expect(importGeneratedImageSpy).toHaveBeenCalledTimes(1)
    })

    const [importedFile, projectId, options] = importGeneratedImageSpy.mock.calls[0] ?? []
    expect(importedFile).toBeInstanceOf(File)
    expect((importedFile as File).name).toBe('frame-012-00-00-00-12.png')
    expect(projectId).toBe('project-1')
    expect(options).toEqual(
      expect.objectContaining({
        width: 1920,
        height: 1080,
        tags: ['frame-capture'],
        codec: 'png',
      }),
    )

    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1)
    expect(useMediaLibraryStore.getState().mediaItems[0]?.id).toBe('captured-frame-1')
    expect(sonnerMocks.success).toHaveBeenCalledTimes(1)
    expect(sonnerMocks.error).not.toHaveBeenCalled()
  })

  it('saves one track, of those with a picture at the playhead', async () => {
    const track = (id: string, name: string, order: number) =>
      ({
        id,
        name,
        kind: id.startsWith('a') ? 'audio' : 'video',
        order,
        height: 48,
      }) as TimelineTrack
    const clip = (type: string, trackId: string, from: number, extra = {}) =>
      ({
        id: `${type}-${trackId}`,
        type,
        trackId,
        from,
        durationInFrames: 30,
        label: `${type} ${trackId}`,
        ...extra,
      }) as TimelineItem
    useItemsStore
      .getState()
      .setTracks([
        track('v4', 'V4', 0),
        track('v3', 'V3', 1),
        track('v2', 'V2', 2),
        track('v1', 'V1', 3),
        track('a1', 'A1', 4),
      ])
    useItemsStore
      .getState()
      .setItems([
        clip('shape', 'v4', 0, { shapeType: 'rectangle', isMask: true }),
        clip('text', 'v3', 13),
        clip('image', 'v2', 0),
        clip('video', 'v1', 0),
        clip('audio', 'a1', 0),
      ])
    const captureCanvasSource = vi.fn(usePreviewBridgeStore.getState().captureCanvasSource!)
    usePreviewBridgeStore.setState({ captureCanvasSource })
    const { mediaLibraryService } = await importMediaLibraryService()
    const save = vi
      .spyOn(mediaLibraryService, 'importGeneratedImage')
      .mockResolvedValue({ id: 'still', fileName: 'still.png' } as never)
    render(PlaybackControls, { props: { totalFrames: 1000, fps: 30 } })

    await fireEvent.keyDown(screen.getByRole('button', { name: "Save one track's frame" }), {
      key: 'Enter',
    })
    const tracks = await screen.findAllByRole('menuitem')
    expect(tracks.map((entry) => entry.textContent)).toEqual([
      expect.stringMatching(/V2.*image v2/),
      expect.stringMatching(/V1.*video v1/),
    ])
    await fireEvent.keyDown(tracks[0]!, { key: 'Enter' })

    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(captureCanvasSource).toHaveBeenCalledWith({ fullResolution: true, trackId: 'v2' })
    expect((save.mock.calls[0]![0] as File).name).toBe('frame-012-00-00-00-12-V2.png')
  })
})

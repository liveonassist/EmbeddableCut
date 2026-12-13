// SPDX-License-Identifier: MIT
// @vitest-environment node

import { expect, it, vi } from 'vite-plus/test'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { makeTimelineVideoItem, setDefaultRootTimelineTracks } from '../../../test-helpers'
import { useItemsStore } from '../../items-store'
import { useTimelineSettingsStore } from '../../timeline-settings-store'
import { insertFreezeFrame } from './freeze-frame-actions'

const media = vi.hoisted(() => ({
  url: 'https://cdn.test/game.ts?signature=fresh',
  open: vi.fn(),
  dispose: vi.fn(),
  getCanvas: vi.fn(async () => ({
    canvas: { width: 1920, height: 1080, convertToBlob: async () => new Blob(['png']) },
  })),
}))

vi.mock('@/features/timeline/deps/media-library-store', () => ({
  useMediaLibraryStore: {
    getState: () => ({
      currentProjectId: 'project',
      mediaById: { game: { id: 'game', fps: 30, storageType: 'url' } },
      prependMediaItem: vi.fn(),
    }),
  },
}))
vi.mock('@/features/timeline/deps/media-library-resolver', () => ({
  resolveMediaUrl: async () => media.url,
}))
vi.mock('@/features/timeline/deps/media-library-service', () => ({
  importMediaLibraryService: async () => ({
    mediaLibraryService: { importGeneratedImage: async () => ({ id: 'still' }) },
  }),
}))
vi.mock('mediabunny', () => ({
  ALL_FORMATS: [],
  UrlSource: class {
    constructor(url: string, options: unknown) {
      media.open(url, options)
    }
  },
  Input: class {
    getFormat = async () => ({ mimeType: 'video/mp2t' })
    getPrimaryVideoTrack = async () => ({ getFirstTimestamp: async () => 7200 })
    dispose = media.dispose
  },
  CanvasSink: class {
    getCanvas = media.getCanvas
  },
}))

it('freezes a trimmed broadcast through its resolved range reader at the source timestamp', async () => {
  setDefaultRootTimelineTracks()
  useTimelineSettingsStore.setState({ fps: 30 })
  const clip = makeTimelineVideoItem({
    mediaId: 'game',
    src: 'https://cdn.test/game.ts?signature=expired',
    sourceStart: 60,
    sourceEnd: 120,
  })
  useItemsStore.getState().setItems([clip])

  try {
    expect(await insertFreezeFrame(clip.id, 30)).toBe(true)
    expect(media.open).toHaveBeenCalledWith(
      media.url,
      expect.objectContaining({ fetchFn: expect.any(Function) }),
    )
    expect(media.getCanvas).toHaveBeenCalledWith(7203)
    expect(media.dispose).toHaveBeenCalledOnce()
    expect(useItemsStore.getState().items.find((item) => item.type === 'image')).toMatchObject({
      from: 30,
      sourceWidth: 1920,
      sourceHeight: 1080,
    })
  } finally {
    blobUrlManager.release('still')
  }
})

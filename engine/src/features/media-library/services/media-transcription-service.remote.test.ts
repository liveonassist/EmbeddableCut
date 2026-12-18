// SPDX-License-Identifier: MIT
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { REMOTE_BLOCK_SIZE } from '@/infrastructure/remote-media/remote-fetch'
import { saveTranscript } from '@/infrastructure/storage'
import type { MediaMetadata } from '@/types/storage'
import { useMediaLibraryStore } from '../stores/media-library-store'
import { BrowserTranscriber, TranscribeStream } from '../transcription/browser-transcriber'
import { mediaTranscriptionService } from './media-transcription-service'
import { resetRemoteMedia, setRemoteMediaResolver } from './remote-media'

vi.mock('@/infrastructure/storage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMedia: async () => undefined,
  saveTranscript: vi.fn(),
}))

const media: MediaMetadata = {
  id: 'stream',
  storageType: 'url',
  remote: { key: 'library:stream', url: 'https://cdn.test/clip.mp4?sig=expired' },
  fileName: 'Your stream',
  fileSize: 4,
  mimeType: 'video/mp4',
  duration: 1,
  width: 16,
  height: 9,
  fps: 30,
  codec: 'avc1',
  audioCodec: 'aac',
  bitrate: 1,
  tags: [],
  createdAt: 0,
  updatedAt: 0,
}

beforeEach(() => {
  useMediaLibraryStore.setState({ mediaItems: [media], mediaById: { [media.id]: media } })
  vi.spyOn(TranscribeStream.prototype, 'collect').mockResolvedValue([
    { text: 'Goal!', start: 0, end: 1 },
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  setRemoteMediaResolver(null)
  resetRemoteMedia()
  blobUrlManager.releaseAll()
  useMediaLibraryStore.setState({ mediaItems: [], mediaById: {} })
})

describe('transcription of library-only URL media', () => {
  it('reads the signed source through the host, renewing a refused URL before decoding', async () => {
    setRemoteMediaResolver(async (asset, reason) => ({
      url: `https://cdn.test/clip.mp4?sig=${reason}`,
      headers: { 'X-Asset': asset.remote!.key! },
    }))
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async () => undefined,
        put: async () => {},
        keys: async () => [],
      }),
    })
    const requests: [string, string | null, string | null][] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers)
      requests.push([url, headers.get('X-Asset'), headers.get('Range')])
      if (requests.length === 1) return new Response(null, { status: 403 })
      return new Response('clip', { status: 206, headers: { 'Content-Range': 'bytes 0-3/4' } })
    })
    const transcribe = vi.spyOn(BrowserTranscriber.prototype, 'transcribe')

    await mediaTranscriptionService.transcribeMedia(media.id)

    const firstBlock = `bytes=0-${REMOTE_BLOCK_SIZE - 1}`
    expect(requests).toEqual([
      ['https://cdn.test/clip.mp4?sig=open', 'library:stream', firstBlock],
      ['https://cdn.test/clip.mp4?sig=refused', 'library:stream', firstBlock],
    ])
    const file = transcribe.mock.calls[0]![0]
    expect(file.name).toBe(media.fileName)
    expect(file.type).toBe(media.mimeType)
    expect(await file.text()).toBe('clip')
    expect(saveTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ mediaId: media.id, text: 'Goal!' }),
    )
  })

  it('stops the source download when cancelled before decoding', async () => {
    let started!: (signal: AbortSignal) => void
    const downloading = new Promise<AbortSignal>((resolve) => {
      started = resolve
    })
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      const signal = init.signal!
      started(signal)
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
      })
    })
    const result = mediaTranscriptionService.transcribeMedia(media.id)
    const signal = await downloading
    mediaTranscriptionService.cancelTranscription(media.id)

    expect(signal.aborted).toBe(true)
    await expect(result).rejects.toThrow('Transcription cancelled')
    expect(saveTranscript).not.toHaveBeenCalled()
  })
})

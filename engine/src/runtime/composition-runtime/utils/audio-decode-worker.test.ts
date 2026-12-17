// SPDX-License-Identifier: MIT
// @vitest-environment node

import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import type { ObjectUrlSourceMetadata } from '@/infrastructure/browser/object-url-registry'
import type { AudioDecodeWindowRequest } from './audio-decode-worker.types'

const sources = vi.hoisted(() => ({ opened: [] as Array<ObjectUrlSourceMetadata | null> }))

vi.mock('@/infrastructure/browser/mediabunny-input-source', () => ({
  createMediabunnyInputSource: (
    _mediabunny: unknown,
    _src: string,
    options: { metadata: ObjectUrlSourceMetadata | null },
  ) => {
    sources.opened.push(options.metadata)
    return {}
  },
  MEDIA_INPUT_FORMAT_OPTIONS: {},
}))
vi.mock('@/infrastructure/browser/media-time-origin', () => ({
  getMediaTimeOrigin: async () => 0,
}))
vi.mock('mediabunny', () => {
  class Input {
    async getPrimaryAudioTrack() {
      return { codec: 'aac' }
    }
    dispose() {}
  }
  class AudioSampleSink {
    async getSample(timestamp: number) {
      return {
        numberOfFrames: 4800,
        numberOfChannels: 2,
        sampleRate: 48000,
        timestamp,
        duration: 1,
        copyTo: (destination: Float32Array) => destination.fill(0.5),
        close() {},
      }
    }
  }
  return { ALL_FORMATS: [], AudioSampleSink, Input }
})

const postMessage = vi.fn()
let receive: (data: AudioDecodeWindowRequest) => Promise<void>

beforeAll(async () => {
  const worker = { postMessage } as unknown as {
    onmessage: (event: { data: unknown }) => Promise<void>
  }
  vi.stubGlobal('self', worker)
  await import('./audio-decode-worker')
  receive = (data) => worker.onmessage({ data })
})

function playbackWindow(authorization: string, startTime: number): AudioDecodeWindowRequest {
  return {
    type: 'decode-window',
    requestId: `window-${startTime}`,
    mediaId: 'media-remote',
    src: 'https://media.example/clip.mp4',
    sourceMetadata: {
      storageType: 'url',
      remote: {
        cacheKey: 'https://media.example/clip.mp4',
        headers: { Authorization: authorization },
      },
    },
    startTime,
    durationSeconds: 0.5,
    storageSampleRate: 22050,
  }
}

describe('audio decode worker', () => {
  it('opens a remote source again once its host renews the headers at the same URL', async () => {
    await receive(playbackWindow('Bearer first', 0))
    await receive(playbackWindow('Bearer first', 2))
    await receive(playbackWindow('Bearer renewed', 4))

    expect(postMessage.mock.calls.map(([message]) => message.type)).toEqual([
      'window',
      'window',
      'window',
    ])
    expect(sources.opened.map((metadata) => metadata?.remote?.headers)).toEqual([
      { Authorization: 'Bearer first' },
      { Authorization: 'Bearer renewed' },
    ])
  })
})

// SPDX-License-Identifier: MIT
// @vitest-environment node

import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'

const SOURCE_FPS = 30

const stream = vi.hoisted(() => ({ failNextRead: false }))

vi.mock('@/infrastructure/browser/mediabunny-input-source', () => ({
  createMediabunnyInputSource: () => ({}),
  MEDIA_INPUT_FORMAT_OPTIONS: {},
}))
vi.mock('@/infrastructure/browser/media-time-origin', () => ({
  getMediaTimeOrigin: async () => 0,
}))
vi.mock('mediabunny', () => {
  class Input {
    async getPrimaryVideoTrack() {
      return { canDecode: async () => true }
    }
    dispose() {}
  }
  // Ends after a read that throws, as mediabunny's sample iterators do.
  class VideoSampleSink {
    samples(start: number) {
      let index = Math.floor(start * SOURCE_FPS + 1e-6)
      let ended = false
      return {
        async next() {
          if (ended) return { value: undefined, done: true }
          if (stream.failNextRead) {
            stream.failNextRead = false
            ended = true
            throw new TypeError('Failed to fetch')
          }
          const timestamp = index++ / SOURCE_FPS
          return {
            value: {
              timestamp,
              duration: 1 / SOURCE_FPS,
              displayWidth: 4,
              displayHeight: 4,
              draw: (ctx: { canvas: { drawn: number } }) => {
                ctx.canvas.drawn = timestamp
              },
              close() {},
            },
            done: false,
          }
        },
        async return() {
          ended = true
          return { value: undefined, done: true }
        },
      }
    }
  }
  return { ALL_FORMATS: [], Input, VideoSampleSink }
})

class OffscreenCanvasStub {
  drawn: number | null = null
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext() {
    return { canvas: this }
  }
  transferToImageBitmap() {
    return { drawn: this.drawn }
  }
}

const postMessage = vi.fn()
let receive: (data: unknown) => Promise<void>

beforeAll(async () => {
  const worker = { postMessage } as unknown as {
    onmessage: (event: { data: unknown }) => Promise<void>
  }
  vi.stubGlobal('self', worker)
  vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub)
  await import('./decoder-prewarm-worker')
  receive = (data) => worker.onmessage({ data })
})

async function preseek(frame: number) {
  postMessage.mockClear()
  await receive({
    type: 'preseek',
    id: `frame-${frame}`,
    src: 'blob:clip',
    timestamp: frame / SOURCE_FPS,
    keyframeTimestamps: [0],
  })
  return postMessage.mock.calls
    .map(([message]) => message)
    .find((message) => message.type === 'preseek_done')
}

describe('decoder prewarm worker', () => {
  it('starts a stream again after a read on it failed, not drawing its last frame', async () => {
    expect((await preseek(0)).bitmap).toEqual({ drawn: 0 })

    stream.failNextRead = true
    expect((await preseek(1)).success).toBe(false)

    expect((await preseek(4)).bitmap).toEqual({ drawn: 4 / SOURCE_FPS })
  })
})

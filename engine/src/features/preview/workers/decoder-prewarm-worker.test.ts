// SPDX-License-Identifier: MIT
// @vitest-environment node

import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'

const SOURCE_FPS = 30

const stream = vi.hoisted(() => ({ failNextRead: false, keyPacketReads: 0 }))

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
  class EncodedPacketSink {
    async getFirstKeyPacket() {
      stream.keyPacketReads += 1
      return { timestamp: 0 }
    }
    async getNextKeyPacket(packet: { timestamp: number }) {
      return packet.timestamp < 4 ? { timestamp: packet.timestamp + 2 } : null
    }
  }
  return { ALL_FORMATS: [], EncodedPacketSink, Input, VideoSampleSink }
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

async function preseek(frame: number, src = 'blob:clip', keyframeTimestamps?: number[]) {
  postMessage.mockClear()
  await receive({
    type: 'preseek',
    id: `frame-${frame}`,
    src,
    timestamp: frame / SOURCE_FPS,
    keyframeTimestamps,
  })
  return postMessage.mock.calls
    .map(([message]) => message)
    .find((message) => message.type === 'preseek_done')
}

describe('decoder prewarm worker', () => {
  it('starts a stream again after a read on it failed, not drawing its last frame', async () => {
    expect((await preseek(0, 'blob:clip', [0])).bitmap).toEqual({ drawn: 0 })

    stream.failNextRead = true
    expect((await preseek(1)).success).toBe(false)

    expect((await preseek(4)).bitmap).toEqual({ drawn: 4 / SOURCE_FPS })
  })

  it('indexes a source after its first frame, and keeps the index until told to drop it', async () => {
    const extracted = () =>
      postMessage.mock.calls.findIndex(([message]) => message.type === 'keyframes_extracted')
    const reopen = async () => {
      // A worker keeps 8 sources open.
      for (let other = 0; other < 8; other++) await preseek(0, `blob:other-${other}`, [0])
      stream.keyPacketReads = 0
      await preseek(0, 'blob:unindexed')
    }

    await preseek(0, 'blob:unindexed')
    await vi.waitFor(() => expect(extracted()).toBeGreaterThan(-1))
    expect(postMessage.mock.calls[extracted()]![0].keyframeTimestamps).toEqual([0, 2, 4])
    expect(
      postMessage.mock.calls.findIndex(([message]) => message.type === 'preseek_done'),
    ).toBeLessThan(extracted())

    await reopen()
    await Promise.resolve()
    expect(stream.keyPacketReads).toBe(0)

    await receive({ type: 'release_keyframes', src: 'blob:unindexed' })
    await reopen()
    await vi.waitFor(() => expect(stream.keyPacketReads).toBe(1))
  })
})

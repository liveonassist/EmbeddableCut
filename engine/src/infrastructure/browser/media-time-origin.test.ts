// SPDX-License-Identifier: MIT
// @vitest-environment node
import { describe, expect, it } from 'vite-plus/test'
import { getMediaTimeOrigin } from './media-time-origin'

function input(
  mimeType: string,
  { video, audio }: { video?: number; audio?: number },
): Parameters<typeof getMediaTimeOrigin>[0] {
  const track = (first: number | undefined) =>
    first === undefined ? null : { getFirstTimestamp: async () => first }
  return {
    getFormat: async () => ({ mimeType }),
    getPrimaryVideoTrack: async () => track(video),
    getPrimaryAudioTrack: async () => track(audio),
  }
}

describe('getMediaTimeOrigin', () => {
  it("counts MPEG-TS from its first frame, AAC's priming before it", async () => {
    expect(await getMediaTimeOrigin(input('video/MP2T', { video: 1.4, audio: 1.379 }))).toBe(1.4)
  })

  it('counts an MPEG-TS without a picture from its first sound', async () => {
    expect(await getMediaTimeOrigin(input('video/MP2T', { audio: 3600.5 }))).toBe(3600.5)
  })

  it("keeps every other container's timestamps, as the browser plays them", async () => {
    // An MP4 whose edit list delays its picture, and a Matroska file muxed from TS.
    expect(await getMediaTimeOrigin(input('video/mp4', { video: 0.5, audio: 0.48 }))).toBe(0)
    expect(await getMediaTimeOrigin(input('video/x-matroska', { video: 1.4 }))).toBe(0)
  })
})

// SPDX-License-Identifier: MIT

/**
 * Where a source's time zero sits among its file's timestamps. Source time (a
 * clip's `sourceStart`, a media item's duration, a keyframe's time) counts
 * from here, so every reader adds it before asking the file for a time and
 * takes it off what the file answers.
 *
 * An MPEG-TS file's timestamps start wherever the muxer's clock stood: 1.4 s
 * from ffmpeg, anywhere at all from a broadcast or a camera. Players start it
 * at its first frame, so its zero is its first video frame (its first sound,
 * with no picture). Every other container's timestamps count from the file's
 * zero, as Chrome's `<video>` counts them: an MP4's edit list delaying its
 * picture is the file's intent, and the preview plays it that way.
 */

interface OriginTrack {
  getFirstTimestamp(): Promise<number>
}

interface OriginInput {
  getFormat(): Promise<{ mimeType: string }>
  getPrimaryVideoTrack(): Promise<OriginTrack | null>
  getPrimaryAudioTrack(): Promise<OriginTrack | null>
}

const origins = new WeakMap<object, Promise<number>>()

export function getMediaTimeOrigin(input: OriginInput): Promise<number> {
  let origin = origins.get(input)
  if (!origin) {
    origin = readOrigin(input)
    origins.set(input, origin)
  }
  return origin
}

async function readOrigin(input: OriginInput): Promise<number> {
  const format = await input.getFormat()
  if (format.mimeType.toLowerCase() !== 'video/mp2t') return 0
  const track = (await input.getPrimaryVideoTrack()) ?? (await input.getPrimaryAudioTrack())
  if (!track) return 0
  const first = await track.getFirstTimestamp()
  return Number.isFinite(first) ? first : 0
}

// SPDX-License-Identifier: MIT

// Converts media the page can't decode into media it can, before a render.
// Headless Chrome on Linux decodes HEVC only through VA-API, so on most render
// hosts an iPhone's HEVC clip doesn't decode, and a render of it froze on one
// frame. The machine's ffmpeg decodes it into H.264 at near-lossless quality,
// keeping its timestamps, frame rate and bit depth, and the page renders that.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import { endingWithProcess } from './children.mjs'

const execFileAsync = promisify(execFile)

/** Long enough for a feature-length source; a render's own timeout still bounds it. */
const CONFORM_TIMEOUT_MS = 4 * 60 * 60_000

/** The pixel format a conformed picture keeps: 10-bit stays 10-bit (H.264 High 10, which Chrome decodes). */
async function conformedPixelFormat(input) {
  const { stdout } = await endingWithProcess(
    execFileAsync(
      'ffprobe',
      [
        ...['-v', 'error', '-select_streams', 'v:0'],
        ...['-show_entries', 'stream=pix_fmt', '-of', 'csv=p=0', input],
      ],
      { timeout: 60_000 },
    ),
  )
  return /1[0-6](le|be)?$/.test(stdout.trim()) ? 'yuv420p10le' : 'yuv420p'
}

function conformArgs({ input, out, video, audio, pixelFormat, container }) {
  const videoArgs = {
    none: ['-vn'],
    copy: ['-map', '0:v:0?', '-c:v', 'copy'],
    // CRF 12 is visually lossless; veryfast keeps a long source from costing more than its render.
    encode: [
      ...['-map', '0:v:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12'],
      ...['-pix_fmt', pixelFormat],
    ],
  }[video]
  const audioArgs = {
    none: ['-an'],
    copy: ['-map', '0:a:0?', '-c:a', 'copy'],
    encode: ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '320k'],
  }[audio]
  return [
    ...['-v', 'error', '-y', '-i', input, ...videoArgs, ...audioArgs],
    // The render reads the source at its own timestamps, frame for frame.
    ...['-copyts', '-fps_mode', 'passthrough'],
    ...(container === 'mpegts' ? ['-f', 'mpegts'] : ['-movflags', '+faststart', '-f', 'mp4']),
    out,
  ]
}

/**
 * Writes `input` (a path or URL) to `out` as an MP4 the page decodes: each of
 * `video` and `audio` is `'none'` (the source has no such track), `'copy'`
 * (the page decodes it) or `'encode'` (to H.264 or AAC, where the source has
 * one). A track to copy that the container can't hold is encoded instead.
 *
 * `container` `'mpegts'` writes MPEG-TS instead, for an MPEG-TS source: its
 * time counts from its first frame, wherever its timestamps start, and kept
 * in MP4 those timestamps would count from zero.
 *
 * @throws {Error} with `code` `MEDIA_UNDECODABLE` when ffmpeg can't convert it.
 */
export async function conformMedia({ input, out, video, audio, container = 'mp4' }) {
  try {
    let pixelFormat = null
    const run = async (tracks) => {
      if (tracks.video === 'encode') pixelFormat ??= await conformedPixelFormat(input)
      await endingWithProcess(
        execFileAsync('ffmpeg', conformArgs({ input, out, pixelFormat, container, ...tracks }), {
          timeout: CONFORM_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
        }),
      )
    }
    try {
      await run({ video, audio })
    } catch (error) {
      if (video !== 'copy' && audio !== 'copy') throw error
      // The container can't hold every codec the page decodes.
      await run({
        video: video === 'copy' ? 'encode' : video,
        audio: audio === 'copy' ? 'encode' : audio,
      })
    }
  } catch (error) {
    await fs.promises.rm(out, { force: true })
    // ffmpeg names its input, which for a URL asset is a signed URL: not one for a log.
    const detail = String(error?.stderr || error?.message || error)
      .trim()
      .split('\n')
      .at(-1)
      .replaceAll(input, 'the source')
    throw Object.assign(new Error(`ffmpeg can't convert it either: ${detail}`), {
      code: 'MEDIA_UNDECODABLE',
    })
  }
}

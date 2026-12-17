// SPDX-License-Identifier: MIT

// Encodes a render's video with ffmpeg instead of the browser: the page sends
// each composed frame's pixels, ffmpeg encodes them with the machine's
// hardware encoder (NVENC, VA-API) or a software one (x264, x265, SVT-AV1,
// libvpx), and the browser's file, now just audio and subtitles, is muxed in
// at the end. Chrome's own H.264 encoder measured about 10 dB below NVENC and
// x264 at the same bitrate, at much the same speed.
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import { endWithProcess, endingWithProcess } from './children.mjs'

const execFileAsync = promisify(execFile)

/** Encoders `auto` tries for each codec, best first: hardware, then software. */
const CANDIDATES = {
  avc: ['h264_nvenc', 'h264_vaapi', 'libx264'],
  hevc: ['hevc_nvenc', 'hevc_vaapi', 'libx265'],
  av1: ['av1_nvenc', 'av1_vaapi', 'libsvtav1'],
  vp9: ['vp9_vaapi', 'libvpx-vp9'],
  vp8: ['libvpx'],
}

/** The codec each encoder writes. */
const CODEC_OF = Object.fromEntries(
  Object.entries(CANDIDATES).flatMap(([codec, names]) => names.map((name) => [name, codec])),
)

const VAAPI_DEVICE = process.env.EMBEDDABLECUT_VAAPI_DEVICE ?? '/dev/dri/renderD128'

const PIXEL_FORMATS = { I420: 'yuv420p', RGBA: 'rgba', RGBX: 'rgb0', BGRA: 'bgra', BGRX: 'bgr0' }

const MUXERS = { mp4: 'mp4', mov: 'mov', mkv: 'matroska', webm: 'webm' }

const isVaapi = (name) => name.endsWith('_vaapi')

/** The stage that takes frames to what the encoder reads, as limited-range BT.709 4:2:0. */
function videoFilter(name, pixelFormat) {
  const toYuv =
    pixelFormat === 'yuv420p' ? [] : ['scale=out_color_matrix=bt709:out_range=tv', 'format=yuv420p']
  const upload = isVaapi(name) ? ['format=nv12', 'hwupload'] : []
  const stages = [...toYuv, ...upload]
  return stages.length ? ['-vf', stages.join(',')] : []
}

/** Rate control at `bitrate`, with a keyframe every two seconds as the browser's encoder sets. */
function encoderArgs(name, bitrate, fps, fast) {
  const gop = ['-g', String(Math.max(1, Math.round(fps * 2)))]
  const capped = ['-b:v', `${bitrate}`, '-maxrate', `${Math.round(bitrate * 1.5)}`]
  const buffer = ['-bufsize', `${bitrate * 2}`]
  if (name.endsWith('_nvenc'))
    return ['-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', ...capped, ...buffer, ...gop]
  if (isVaapi(name)) return ['-rc_mode', 'VBR', ...capped, ...gop]
  // A shared worker can see every core on the host. Letting x264 size its
  // thread pool from that count can stall the frame pipe for seconds.
  if (fast && name === 'libx264')
    return [
      '-preset',
      'faster',
      '-threads',
      '6',
      '-x264-params',
      'rc-lookahead=6:sync-lookahead=0',
      ...capped,
      ...buffer,
      ...gop,
    ]
  if (name === 'libx264' || name === 'libx265')
    return ['-preset', 'medium', ...capped, ...buffer, ...gop]
  if (name === 'libsvtav1') return ['-preset', '8', '-b:v', `${bitrate}`, ...gop]
  return ['-b:v', `${bitrate}`, '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', ...gop]
}

const COLOR_TAGS = [
  ...['-color_range', 'tv', '-colorspace', 'bt709'],
  ...['-color_primaries', 'bt709', '-color_trc', 'bt709'],
]

/** Whether ffmpeg can encode with `name` here: one tiny frame, through the same filters. */
async function canEncode(name) {
  try {
    await execFileAsync(
      'ffmpeg',
      [
        ...['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=30'],
        ...(isVaapi(name) ? ['-vaapi_device', VAAPI_DEVICE] : []),
        ...videoFilter(name, 'rgba'),
        ...['-frames:v', '1', '-c:v', name, '-f', 'null', '-'],
      ],
      { timeout: 15_000 },
    )
    return true
  } catch {
    return false
  }
}

/**
 * The ffmpeg encoder `spec` names for `codec` (the export's: `avc`, `hevc`,
 * ...), or null for the browser's. `auto` is the first of the codec's
 * candidates this machine can use, else the browser's; a named encoder must
 * write `codec` and work here.
 *
 * @throws {Error} with `code` `ENCODER_UNAVAILABLE` or `ENCODER_MISMATCH`.
 */
export async function resolveEncoder(spec, codec) {
  if (spec === 'webcodecs') return null
  if (spec === 'auto') {
    for (const name of CANDIDATES[codec] ?? []) if (await canEncode(name)) return name
    return null
  }
  if (CODEC_OF[spec] !== codec) {
    throw Object.assign(new Error(`${spec} doesn't write ${codec}`), { code: 'ENCODER_MISMATCH' })
  }
  if (!(await canEncode(spec))) {
    throw Object.assign(new Error(`ffmpeg can't encode with ${spec} on this machine`), {
      code: 'ENCODER_UNAVAILABLE',
    })
  }
  return spec
}

/** The last lines a failed ffmpeg printed, for its error. */
function collectTail(stream) {
  const lines = []
  stream.setEncoding('utf8')
  stream.on('data', (text) => {
    lines.push(...text.split('\n').filter(Boolean))
    lines.splice(0, Math.max(0, lines.length - 12))
  })
  return () => lines.join('\n')
}

/**
 * An ffmpeg that encodes raw frames to `file`, started on the first frame,
 * which says the pixel format and size. `write` resolves once ffmpeg has
 * taken a frame, so the page waits on a slow encoder rather than memory
 * filling up.
 */
export function createVideoEncoder({ name, fps, bitrate, file, fast = false }) {
  let child = null
  let exited = null
  let tail = () => ''
  let frames = 0
  let failed = null
  const start = ({ format, width, height }) => {
    const pixelFormat = PIXEL_FORMATS[format]
    if (!pixelFormat) throw new Error(`Frames in ${format} can't be encoded`)
    child = endWithProcess(
      spawn(
        'ffmpeg',
        [
          ...['-v', 'error', '-y'],
          ...(fast && name === 'libx264' ? ['-threads', '1', '-filter_threads', '1'] : []),
          ...['-f', 'rawvideo', '-pix_fmt', pixelFormat],
          ...['-s', `${width}x${height}`, '-r', String(fps)],
          ...(pixelFormat === 'yuv420p' ? COLOR_TAGS : []),
          ...['-i', 'pipe:0'],
          ...(isVaapi(name) ? ['-vaapi_device', VAAPI_DEVICE] : []),
          ...videoFilter(name, pixelFormat),
          ...['-c:v', name, ...encoderArgs(name, bitrate, fps, fast), ...COLOR_TAGS, '-an'],
          // NUT keeps the 1/fps time base; Matroska's milliseconds made a 24 fps
          // MP4's frames alternate 41 and 42 ms.
          ...['-flags', '+global_header', '-f', 'nut', file],
        ],
        { stdio: ['pipe', 'ignore', 'pipe'] },
      ),
    )
    tail = collectTail(child.stderr)
    exited = new Promise((resolve) =>
      child.on('close', (code, signal) => resolve({ code, signal })),
    )
    child.stdin.on('error', () => {})
  }
  const failure = async () => {
    const { code, signal } = await exited
    failed ??= new Error(`ffmpeg (${name}) exited with ${signal ?? code}: ${tail()}`)
    return failed
  }
  return {
    get frames() {
      return frames
    },
    /** Why ffmpeg stopped, once a write or `finish` found it had: the page only sees an HTTP error. */
    get failure() {
      return failed
    },
    async write(frame) {
      if (!child) {
        try {
          start(frame)
        } catch (error) {
          failed = error
          throw error
        }
      }
      if (child.exitCode !== null) throw await failure()
      frames++
      if (!child.stdin.write(frame.bytes)) {
        await Promise.race([
          new Promise((resolve) => child.stdin.once('drain', resolve)),
          exited.then(async () => {
            throw await failure()
          }),
        ])
      }
    },
    /** Ends the stream and waits for the file. */
    async finish() {
      if (!child) return
      child.stdin.end()
      const { code } = await exited
      if (code !== 0) throw await failure()
    },
    /** Stops ffmpeg, if it started, for a render that failed. */
    kill() {
      child?.kill('SIGKILL')
    },
  }
}

/**
 * Muxes the encoded video with the browser's file (audio and subtitles, or
 * nothing when `rest` is null) into `out`, a `container` file, copying every
 * stream: MP4 and MOV get their index up front, and soft subtitles as
 * mov_text, which is what they carry.
 */
export async function muxVideo({ video, rest, out, container, codec }) {
  const mp4Like = container === 'mp4' || container === 'mov'
  await endingWithProcess(
    execFileAsync(
      'ffmpeg',
      [
        ...['-v', 'error', '-y', '-i', video],
        ...(rest ? ['-i', rest] : []),
        ...['-map', '0:v'],
        ...(rest ? ['-map', '1:a?', '-map', '1:s?'] : []),
        ...['-c', 'copy'],
        ...(rest && mp4Like ? ['-c:s', 'mov_text'] : []),
        ...(mp4Like ? ['-movflags', '+faststart'] : []),
        ...(mp4Like && codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
        ...['-f', MUXERS[container] ?? container, out],
      ],
      { timeout: 30 * 60_000, maxBuffer: 1024 * 1024 },
    ),
  )
}

/** Removes files a failed render left, ignoring ones it never wrote. */
export async function removeFiles(...files) {
  await Promise.all(files.filter(Boolean).map((file) => fs.promises.rm(file, { force: true })))
}

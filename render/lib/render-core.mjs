// Shared headless render core used by the render CLIs: settings, range,
// media resolution, the harness/media servers, and the per-page render call.
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import {
  loadProject,
  collectMediaIds,
  resolveMediaFiles,
  resolveMediaFile,
  readMediaMetadata,
} from './workspace.mjs'
import { createMediaServer } from '../media-server.mjs'
import { createHarnessServer } from '../server.mjs'
import { normalizeRenderInput, renderRequestSchema, validate } from './contract.mjs'
import { createVideoEncoder, muxVideo, removeFiles } from './encoder.mjs'
import { conformMedia } from './conform.mjs'
import { HttpError } from './http-security.mjs'
import { probeGpu } from './page-session.mjs'
import { HARNESS_DIST } from './paths.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The export codec each `--codec` names. */
export const CODEC_MAP = {
  h264: 'avc',
  avc: 'avc',
  h265: 'hevc',
  hevc: 'hevc',
  vp9: 'vp9',
  vp8: 'vp8',
  av1: 'av1',
}
const DEFAULT_CONTAINER = { avc: 'mp4', hevc: 'mp4', vp9: 'webm', vp8: 'webm', av1: 'webm' }
const VIDEO_BITRATE_BY_QUALITY = {
  low: 2_500_000,
  medium: 5_000_000,
  high: 10_000_000,
  ultra: 20_000_000,
}

/** Build ClientExportSettings from a job's options (same keys as the CLI flags). */
const AUDIO_CODEC_BY_CONTAINER = { mp3: 'mp3', wav: 'pcm-s16' }

/** Effective frame size: project metadata unless --resolution overrides it. */
function resolveFrameSize(meta, resolution) {
  if (!resolution) return { width: meta.width ?? 1920, height: meta.height ?? 1080 }
  const match = /^(\d+)x(\d+)$/.exec(resolution)
  if (!match) throw new Error(`Invalid resolution "${resolution}" (expected WxH, e.g. 1920x1080)`)
  return { width: Number(match[1]), height: Number(match[2]) }
}

function assertRenderableFormat(fps, width, height) {
  if (!Number.isFinite(fps) || fps < 1 || fps > 240)
    throw new Error('Effective fps must be between 1 and 240')
  if (![width, height].every((value) => Number.isInteger(value) && value >= 16 && value <= 16384)) {
    throw new Error('Effective resolution dimensions must be integers between 16 and 16384')
  }
}

function buildAudioOnlySettings({ container = 'mp3', quality, width, height, fps }) {
  return {
    mode: 'audio',
    codec: 'avc',
    audioCodec: AUDIO_CODEC_BY_CONTAINER[container] ?? 'aac',
    container,
    quality,
    resolution: { width, height },
    fps,
    audioBitrate: 192_000,
  }
}

function buildVideoSettings({ codecInput, codecOption, container, quality, width, height, fps }) {
  const codec = CODEC_MAP[codecInput]
  if (!codec) throw new Error(`Unknown codec "${codecOption}" (use h264|h265|vp9|vp8|av1)`)
  const effectiveContainer = container ?? DEFAULT_CONTAINER[codec]
  return {
    mode: 'video',
    codec,
    audioCodec: effectiveContainer === 'webm' ? 'opus' : 'aac',
    container: effectiveContainer,
    quality,
    resolution: { width, height },
    fps,
    videoBitrate: VIDEO_BITRATE_BY_QUALITY[quality] ?? 10_000_000,
    audioBitrate: 192_000,
  }
}

/**
 * Video is 4:2:0, which has no odd sizes: x264 refuses them, and the browser's
 * H.264 encoder falls back to VP9. An odd side grows by one, as the editor's
 * export rounds it (`validateSettings`).
 */
function evenFrameSize({ width, height }) {
  const even = { width: width + (width % 2), height: height + (height % 2) }
  if (even.width === width && even.height === height) return { size: even, warnings: [] }
  const message = `${width}x${height} has an odd side, which 4:2:0 video can't encode; rendering ${even.width}x${even.height}`
  return { size: even, warnings: [{ code: 'RESOLUTION_ADJUSTED', message }] }
}

function buildSettings(project, opts) {
  const meta = project.metadata ?? {}
  const fps = opts.fps ? Number(opts.fps) : (meta.fps ?? 30)
  const requested = resolveFrameSize(meta, opts.resolution)
  assertRenderableFormat(fps, requested.width, requested.height)
  if (opts.audioOnly) {
    const common = { quality: opts.quality ?? 'high', ...requested, fps }
    return {
      settings: buildAudioOnlySettings({ container: opts.container, ...common }),
      warnings: [],
    }
  }
  const { size, warnings } = evenFrameSize(requested)
  const settings = buildVideoSettings({
    codecInput: (opts.codec ?? 'h264').toLowerCase(),
    codecOption: opts.codec,
    container: opts.container,
    quality: opts.quality ?? 'high',
    ...size,
    fps,
  })
  return { settings, warnings }
}

/** Compute the render range (frames) from a job's in/out-sec/duration (seconds). */
function computeRange(opts, fps) {
  const inV = opts.inSec
  const outV = opts.outSec
  const hasRange = inV !== undefined || outV !== undefined || opts.duration !== undefined
  if (!hasRange) return { hasRange: false, inPoint: null, outPoint: null }
  const inSec = inV !== undefined ? Number(inV) : 0
  const outSec =
    outV !== undefined
      ? Number(outV)
      : opts.duration !== undefined
        ? inSec + Number(opts.duration)
        : undefined
  return {
    hasRange: true,
    inPoint: Math.round(inSec * fps),
    outPoint: outSec !== undefined ? Math.round(outSec * fps) : null,
  }
}

async function ensureHarnessReachable(url) {
  try {
    const res = await fetch(url, { method: 'HEAD' })
    if (res.ok) return
  } catch {
    // fall through
  }
  throw new Error(`Dev harness not reachable at ${url}. Start it with: npm run dev`)
}

/**
 * Start the harness + media servers (media resolved dynamically from the
 * workspace). Default: standalone server over built dist/. devUrl: drive a
 * running Vite dev server + cross-origin media server. Omit `workspace` for the
 * edit path (no rendering): no media server is started and `mediaUrlOf` is a
 * no-op.
 */
export async function startHarness({
  workspace,
  devUrl,
  build,
  resolveAdditionalMedia,
  extensions = [],
}) {
  const resolveMedia =
    workspace || resolveAdditionalMedia
      ? (mediaId) =>
          resolveAdditionalMedia?.(mediaId) ??
          (workspace ? resolveMediaFile(workspace, mediaId) : null)
      : undefined
  if (devUrl) {
    if (extensions.length) throw new Error('Extensions need the built harness, not --harness-url')
    await ensureHarnessReachable(devUrl)
    if (!resolveMedia)
      return { harnessUrl: devUrl, mediaUrlOf: () => undefined, closeServers: async () => {} }
    const mediaServer = await createMediaServer(resolveMedia)
    return {
      harnessUrl: devUrl,
      mediaUrlOf: (id) => mediaServer.url(id),
      closeServers: () => mediaServer.close(),
    }
  }
  const distDir = HARNESS_DIST
  if (!fs.existsSync(path.join(distDir, 'headless.html'))) {
    if (build) {
      execSync('npm run build', { cwd: REPO_ROOT, stdio: 'inherit' })
    } else {
      throw new Error(
        'Harness not built: dist/headless.html is missing. Run `npm run build` (or pass build:true / --build).',
      )
    }
  }
  const server = await createHarnessServer({ distDir, resolveMedia, extensions })
  return {
    harnessUrl: server.harnessUrl,
    mediaUrlOf: (id) => server.mediaUrl(id),
    extensionUrls: server.extensionUrls,
    createOutput: server.createOutput,
    createFrames: server.createFrames,
    serveFile: server.serveFile,
    closeServers: () => server.close(),
  }
}

/**
 * Resolve the media a project references to `{ mediaId, url, metadata }` entries
 * the harness can consume. `range` ({ inFrame, outFrame }) limits collection to
 * media overlapping a slice; pass null for the whole project. Shared by the
 * render, frame-grab, and layout-dump paths (no browser involved).
 */
export function resolveProjectMedia(workspace, project, mediaUrlOf, range = null, extraMedia = []) {
  // Media a project document supplies itself (its URL assets) needs nothing from the workspace.
  const supplied = new Set(extraMedia.map((entry) => entry.mediaId))
  const mediaIds = collectMediaIds(project, range).filter((id) => !supplied.has(id))
  if (!workspace) {
    return {
      media: extraMedia,
      missing: mediaIds,
      mediaResolved: extraMedia.length,
      mediaTotal: mediaIds.length + extraMedia.length,
    }
  }
  // URL media is read where it lives, by the page, exactly as the editor reads it.
  const remote = new Map()
  for (const id of mediaIds) {
    const metadata = readMediaMetadata(workspace, id)
    if (metadata?.storageType === 'url' && metadata.remote?.url) remote.set(id, metadata)
  }
  const { files, missing } = resolveMediaFiles(
    workspace,
    mediaIds.filter((id) => !remote.has(id)),
  )
  const media = [
    ...[...files.keys()].map((id) => ({
      mediaId: id,
      url: mediaUrlOf(id),
      metadata: readMediaMetadata(workspace, id) ?? undefined,
    })),
    ...[...remote].map(([id, metadata]) => ({ mediaId: id, url: metadata.remote.url, metadata })),
    ...extraMedia,
  ]
  return {
    media,
    missing,
    mediaResolved: files.size + remote.size + extraMedia.length,
    mediaTotal: mediaIds.length + extraMedia.length,
  }
}

/** Load a project from a job's `project` id/path or inline `projectObject`. */
export function loadJobProject(workspace, jobArgs) {
  if (!jobArgs.project && !jobArgs.projectObject) throw new Error('Job missing "project"')
  return jobArgs.projectObject
    ? { project: jobArgs.projectObject, projectJsonPath: '(inline)' }
    : loadProject(workspace, jobArgs.project)
}

/** Resolve everything needed to render one job (no browser involved). */
export function prepareJob(workspace, jobArgs, mediaUrlOf, extraMedia = []) {
  jobArgs = validate(renderRequestSchema, normalizeRenderInput(jobArgs))
  const { project, projectJsonPath } = loadJobProject(workspace, jobArgs)
  const { settings, warnings } = buildSettings(project, jobArgs)
  const { hasRange, inPoint, outPoint } = computeRange(jobArgs, settings.fps)

  const range = hasRange
    ? { inFrame: inPoint ?? 0, outFrame: outPoint ?? Number.POSITIVE_INFINITY }
    : null
  const { media, missing, mediaResolved, mediaTotal } = resolveProjectMedia(
    workspace,
    project,
    mediaUrlOf,
    range,
    extraMedia,
  )

  const outName = `${(project.name ?? 'embeddablecut-export').replace(/[^\w.-]+/g, '_')}.${settings.container}`
  const outPath = path.resolve(jobArgs.out ?? path.join('render', 'output', outName))

  return {
    project,
    projectJsonPath,
    settings,
    hasRange,
    inPoint,
    outPoint,
    media,
    missing,
    mediaResolved,
    mediaTotal,
    outPath,
    strict: jobArgs.strict === true,
    warnings,
  }
}

export class MissingMediaError extends Error {
  constructor(mediaIds) {
    super(`Referenced media source(s) not found on disk: ${mediaIds.join(', ')}`)
    this.name = 'MissingMediaError'
    this.code = 'MISSING_MEDIA'
    this.mediaIds = mediaIds
  }
}

class MediaUnreachableError extends Error {
  constructor(failures) {
    super(
      `URL media the page can't read: ${failures.map((f) => `${f.mediaId} (${f.reason})`).join(', ')}`,
    )
    this.name = 'MediaUnreachableError'
    this.code = 'MEDIA_UNREACHABLE'
    this.failures = failures
  }
}

/**
 * Reads the first byte of each URL asset from the page, where the render
 * reads them, as the render would: a URL that expired, is refused or is gone
 * otherwise renders as black frames and silence, with nothing to say so.
 */
async function findUnreachableMedia(page, media) {
  const remote = media
    .filter((entry) => entry.metadata?.storageType === 'url')
    .map((entry) => ({ mediaId: entry.mediaId, url: entry.metadata.remote?.url ?? entry.url }))
  if (remote.length === 0) return []
  return page.evaluate(
    (entries) =>
      Promise.all(
        entries.map(async ({ mediaId, url }) => {
          try {
            const response = await fetch(url, { headers: { Range: 'bytes=0-0' } })
            await response.body?.cancel()
            return response.ok ? null : { mediaId, reason: `HTTP ${response.status}` }
          } catch (error) {
            return { mediaId, reason: String(error?.message ?? error) }
          }
        }),
      ).then((results) => results.filter(Boolean)),
    remote,
  )
}

/** Where the page reads an entry's media from. */
const pageUrlOf = (entry) =>
  entry.metadata?.storageType === 'url' ? (entry.metadata.remote?.url ?? entry.url) : entry.url

/** What converting a source does with a track the page reads as `track`. */
const conformTrack = (track) => (track === null ? 'none' : track.decodable ? 'copy' : 'encode')

/**
 * Replaces each video or audio source the page can't decode (`probeDecodability`)
 * with one ffmpeg converts for it (`conformMedia`), written in `dir` and served
 * by `serveFile`. `cache` keeps conversions across a crashed attempt's retry.
 * A source the page can't read at all is converted whole, and one whose
 * picture it can't find (an asset with a size) gets one.
 *
 * @returns {Promise<{ media: object[], converted: string[] }>} The job's media, and the ids converted.
 * @throws {Error} with `code` `MEDIA_UNDECODABLE` when ffmpeg can't convert one.
 */
async function conformUndecodableMedia(page, media, { serveFile, dir, cache }) {
  const timed = media.filter((entry) => /^(video|audio)\//.test(entry.metadata?.mimeType ?? ''))
  if (timed.length === 0) return { media, converted: [] }
  const verdicts = await page.evaluate(
    (entries) => window.embeddablecut.probeDecodability(entries),
    timed.map((entry) => ({ mediaId: entry.mediaId, url: pageUrlOf(entry) })),
  )
  const plans = new Map()
  for (const verdict of verdicts) {
    const metadata = timed.find((entry) => entry.mediaId === verdict.mediaId).metadata
    // The page lists only tracks it knows: MPEG-2 video in MPEG-TS isn't one.
    const pictureUnseen = verdict.video === null && metadata.width > 0
    const plan = verdict.error
      ? { video: 'encode', audio: 'encode' }
      : {
          video: pictureUnseen ? 'encode' : conformTrack(verdict.video),
          audio: conformTrack(verdict.audio),
        }
    // MPEG-TS stays MPEG-TS, whose time counts from its first frame, as the source's does.
    plan.container = /^video\/mp2t$/i.test(verdict.container ?? '') ? 'mpegts' : 'mp4'
    if (plan.video === 'encode' || plan.audio === 'encode') plans.set(verdict.mediaId, plan)
  }
  if (plans.size === 0) return { media, converted: [] }
  fs.mkdirSync(dir, { recursive: true })
  const replaced = []
  for (const entry of media) {
    const plan = plans.get(entry.mediaId)
    if (!plan) {
      replaced.push(entry)
      continue
    }
    const input = pageUrlOf(entry)
    const key = `${entry.mediaId}\n${input}`
    if (!cache.has(key)) {
      const out = path.join(dir, `${cache.size}.${plan.container === 'mpegts' ? 'ts' : 'mp4'}`)
      const converting = conformMedia({ input, out, ...plan }).then(() => out)
      converting.catch(() => cache.delete(key))
      cache.set(key, converting)
    }
    let file
    try {
      file = await cache.get(key)
    } catch (error) {
      throw Object.assign(new Error(`Media ${entry.mediaId} can't be decoded: ${error.message}`), {
        code: 'MEDIA_UNDECODABLE',
      })
    }
    const { remote: _remote, ...metadata } = entry.metadata
    const mimeType = plan.container === 'mpegts' ? 'video/mp2t' : 'video/mp4'
    replaced.push({
      mediaId: entry.mediaId,
      url: serveFile(file, mimeType),
      metadata: {
        ...metadata,
        storageType: 'memory',
        mimeType,
        ...(plan.video === 'encode' ? { codec: 'avc1.640033' } : {}),
        ...(plan.audio === 'encode' ? { audioCodec: 'aac' } : {}),
      },
    })
  }
  return { media: replaced, converted: [...plans.keys()] }
}

class GpuRequiredError extends HttpError {
  constructor() {
    super(
      422,
      'GPU_REQUIRED',
      'This project uses GPU effects, but this renderer has no WebGPU adapter.',
    )
    this.name = 'GpuRequiredError'
  }
}

function projectUsesGpuEffects(project) {
  const timeline = project?.timeline
  if (!timeline) return false
  const timelines = [timeline, ...(timeline.compositions ?? [])]
  return timelines.some((entry) =>
    (entry.items ?? []).some((item) => item.effects?.some((effect) => effect.enabled)),
  )
}

/** Refuses a GPU-effect job up front when the page has no WebGPU (`probeGpu`). */
function assertGpuForJob(job, gpu) {
  if (!gpu.available && projectUsesGpuEffects(job.project)) {
    throw new GpuRequiredError()
  }
}

export function outputPathForContainer(requestedPath, container) {
  const extension = path.extname(requestedPath)
  return `${extension ? requestedPath.slice(0, -extension.length) : requestedPath}.${container}`
}

function effectiveContainerOf(summary) {
  const container = summary.effectiveSettings?.container
  if (!container) throw new Error('Render summary omitted effectiveSettings.container')
  return container
}

function warningMessage(warning) {
  return typeof warning === 'string' ? warning : warning.message
}

/** Files a render to `out` writes beside it, each moved or removed by the end. */
export const partialFilesOf = (out, attempt = 1) => {
  // A retry's own files: the attempt it replaces may still be winding down.
  const tag = attempt > 1 ? `.${attempt}` : ''
  return {
    rest: `${out}${tag}.partial`,
    video: `${out}${tag}.video.partial`,
    muxed: `${out}${tag}.muxed.partial`,
    /** A directory of media converted for the page (`conformUndecodableMedia`), shared by retries. */
    media: `${out}.media.partial`,
  }
}

/**
 * Renders through the harness server: the page writes its file as it encodes,
 * and, with `videoEncoder`, sends its frames to that ffmpeg encoder instead,
 * its file then holding only audio and subtitles to mux in. Everything is
 * written beside `job.outPath` and moved there whole, so a failed render
 * leaves nothing.
 */
async function renderToFile(
  page,
  job,
  payload,
  { createOutput, createFrames, videoEncoder, fastEncode, attempt, assertCurrent },
) {
  const files = partialFilesOf(job.outPath, attempt)
  const output = await createOutput(files.rest)
  const encoder =
    videoEncoder && job.settings.mode === 'video'
      ? createVideoEncoder({
          name: videoEncoder,
          fast: fastEncode,
          fps: job.settings.fps,
          bitrate: job.settings.videoBitrate,
          file: files.video,
        })
      : null
  const frames = encoder ? createFrames((frame) => encoder.write(frame)) : null
  let summary
  try {
    summary = await page.evaluate((input) => window.embeddablecut.renderProject(input), {
      ...payload,
      outputUrl: output.url,
      ...(frames ? { framesUrl: frames.url } : {}),
    })
    await frames?.flush()
    await encoder?.finish()
    assertCurrent()
    // A harness from before output streams ignores `outputUrl` and offers a download instead.
    const written = (await fs.promises.stat(files.rest)).size
    if (written !== summary.fileSize) {
      throw new Error(`The page reported ${summary.fileSize} bytes but wrote ${written}`)
    }
    const container = effectiveContainerOf(summary)
    const outputPath = outputPathForContainer(job.outPath, container)
    // The page writes the whole file for both packet copies and WebCodecs.
    if (!encoder?.frames) {
      await fs.promises.rename(files.rest, outputPath)
      return {
        summary: { ...summary, videoEncoder: summary.videoCopied ? 'copy' : 'webcodecs' },
        outputPath,
      }
    }
    await muxVideo({
      video: files.video,
      rest: written > 0 ? files.rest : null,
      out: files.muxed,
      container,
      codec: summary.effectiveSettings.codec,
    })
    assertCurrent()
    await fs.promises.rename(files.muxed, outputPath)
    await removeFiles(files.rest, files.video)
    const fileSize = (await fs.promises.stat(outputPath)).size
    return {
      summary: {
        ...summary,
        fileSize,
        mimeType: summary.mimeType.split(';', 1)[0],
        videoEncoder,
      },
      outputPath,
    }
  } catch (error) {
    encoder?.kill()
    await removeFiles(files.rest, files.video, files.muxed)
    throw encoder?.failure ?? error
  } finally {
    frames?.close()
    await output.close()
  }
}

/**
 * Render one prepared job through an already-loaded harness page; saves to
 * job.outPath, its extension following the container the render used. With
 * `createOutput` (the harness server's), the page writes the file there as
 * it encodes; otherwise (a dev server) it arrives as a download once done.
 */
export async function renderJob(
  page,
  job,
  {
    setProgressLabel,
    onWarn,
    allowMissingMedia = false,
    createOutput,
    createFrames,
    videoEncoder = null,
    fastEncode = false,
    conform = null,
    attempt = 1,
    abandoned = () => false,
    downloadTimeoutMs = 30 * 60_000,
  } = {},
) {
  // An attempt given up for a retry stops at its next step, and never writes the output.
  const assertCurrent = () => {
    if (abandoned()) throw new Error('Abandoned for a retry')
  }
  const warn = onWarn ?? ((m) => console.warn(m))
  if (job.missing.length > 0) {
    if (!allowMissingMedia) throw new MissingMediaError(job.missing)
  }
  assertGpuForJob(job, await probeGpu(page))
  const unreachable = await findUnreachableMedia(page, job.media)
  if (unreachable.length > 0 && !allowMissingMedia) throw new MediaUnreachableError(unreachable)
  const preparationWarnings = [...(job.warnings ?? [])]
  if (conform) {
    const unreachableIds = new Set(unreachable.map((failure) => failure.mediaId))
    const reachable = job.media.filter((entry) => !unreachableIds.has(entry.mediaId))
    const { media, converted } = await conformUndecodableMedia(page, reachable, conform)
    if (converted.length > 0) {
      job = {
        ...job,
        media: [...media, ...job.media.filter((entry) => unreachableIds.has(entry.mediaId))],
        // A lone converted clip would otherwise be copied as converted, not encoded as asked.
        settings: { ...job.settings, smartCopy: false },
      }
      preparationWarnings.push({
        code: 'MEDIA_CONVERTED',
        message: `Converted ${converted.length} source(s) this browser can't decode: ${converted.join(', ')}`,
        details: { mediaIds: converted },
      })
    }
  }
  if (unreachable.length > 0) {
    preparationWarnings.push({
      code: 'MEDIA_UNREACHABLE',
      message: new MediaUnreachableError(unreachable).message,
      details: { media: unreachable },
    })
  }
  if (job.missing.length > 0)
    preparationWarnings.push({
      code: 'MISSING_MEDIA',
      message: `${job.missing.length} media source(s) not found on disk: ${job.missing.join(', ')}`,
      details: { mediaIds: job.missing },
    })
  // audioCodecSupported=false on media WITHOUT any audio track is a metadata
  // authoring bug (seen with external registration scripts) — only warn when
  // there is an actual audio track that can't be decoded.
  const unsupportedAudio = job.media.filter(
    (m) => m.metadata?.audioCodecSupported === false && m.metadata?.audioCodec,
  )
  if (unsupportedAudio.length > 0) {
    const list = unsupportedAudio
      .map((m) => `${m.metadata.fileName ?? m.mediaId} (${m.metadata.audioCodec ?? 'unknown'})`)
      .join(', ')
    preparationWarnings.push({
      code: 'UNSUPPORTED_AUDIO',
      message: `Audio may be silent (codec not decodable headlessly): ${list}`,
      details: {
        media: unsupportedAudio.map((m) => ({
          mediaId: m.mediaId,
          fileName: m.metadata.fileName,
          audioCodec: m.metadata.audioCodec ?? 'unknown',
        })),
      },
    })
  }

  setProgressLabel?.(path.basename(job.outPath))
  fs.mkdirSync(path.dirname(job.outPath), { recursive: true })
  const payload = {
    project: job.project,
    settings: job.settings,
    media: job.media,
    renderWholeProject: !job.hasRange,
    inPoint: job.inPoint,
    outPoint: job.outPoint,
    strict: job.strict,
  }
  let summary
  let outputPath
  if (createOutput) {
    assertCurrent()
    ;({ summary, outputPath } = await renderToFile(page, job, payload, {
      createOutput,
      createFrames,
      videoEncoder,
      fastEncode,
      attempt,
      assertCurrent,
    }))
  } else {
    const downloadPromise = page.waitForEvent('download', { timeout: downloadTimeoutMs })
    downloadPromise.catch(() => {})
    summary = await page.evaluate((input) => window.embeddablecut.renderProject(input), payload)
    const download = await downloadPromise
    outputPath = outputPathForContainer(job.outPath, effectiveContainerOf(summary))
    await download.saveAs(outputPath)
  }
  const warnings = [...preparationWarnings, ...(summary.warnings ?? [])]
  for (const warning of warnings)
    warn(`  WARNING [${warning.code ?? 'UNKNOWN'}]: ${warningMessage(warning)}`)
  return { ...summary, fileName: path.basename(outputPath), outputPath, warnings }
}

/**
 * Reads an EmbeddableCut project document in the page, under the SDK's schema
 * rules. Returns the page's verdict as is; `acceptProjectDocument` turns it
 * into a job's project or a refusal. They're apart so a service can run the
 * read on its page queue and refuse outside it: a refused document is the
 * client's error, not the page's.
 */
export function readProjectDocumentInPage(page, document) {
  return page.evaluate((value) => window.embeddablecut.readDocument(value), document)
}

/**
 * The project, the media its URL assets supply, and its local assets (whose
 * bytes a bundle or the workspace supplies), from a document the page read.
 *
 * @throws {HttpError} 400 with the schema error's code, or 422
 *   `EXTENSION_MISSING` when the document needs an extension this renderer
 *   hasn't installed.
 */
export function acceptProjectDocument(read) {
  if (!read.ok) {
    const error = new HttpError(
      read.code === 'EXTENSION_MISSING' ? 422 : 400,
      read.code,
      read.message,
    )
    error.fields = read.issues ?? []
    throw error
  }
  return {
    project: read.project,
    extraMedia: read.remoteMedia,
    localMedia: read.localMedia,
    warnings: read.warnings,
  }
}

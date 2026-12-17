// The render CLI: one project to one file, in headless Chrome.
//
// Renders a project bundle (`editor.toBundle()`), a project document
// (`editor.toDocument()`, its media at URLs) or a project in a workspace
// folder, driving the real engine through the window.embeddablecut harness.
// It's a tool for a host's own service to run: one render per process,
// progress and the result as JSON lines with --json, and an exit code that
// says what went wrong. Run with --help for the options.
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { listProjects } from './lib/workspace.mjs'
import { parseArgs, chromeLaunchArgs, chromeLaunchTarget } from './lib/cli.mjs'
import { BundleError, readBundle } from './lib/bundle.mjs'
import { resolveEncoder } from './lib/encoder.mjs'
import {
  CODEC_MAP,
  acceptProjectDocument,
  partialFilesOf,
  prepareJob,
  readProjectDocumentInPage,
  renderJob,
  startHarness,
} from './lib/render-core.mjs'
import { installExtensions, probeGpu } from './lib/page-session.mjs'
import {
  ContractValidationError,
  normalizeRenderInput,
  renderRequestSchema,
  validate,
} from './lib/contract.mjs'

/** What the process exits with, so a caller can tell a bad job from a bad machine. */
const EXIT = Object.freeze({
  ok: 0,
  failed: 1,
  invalid: 2,
  noGpu: 3,
  crashed: 4,
  timedOut: 5,
  /** 128 + the signal's number, as a shell reports a process the signal ended. */
  hungUp: 129,
  interrupted: 130,
  terminated: 143,
})

const OPTIONS = new Set([
  'input',
  'media-urls',
  'workspace',
  'project',
  'out',
  'codec',
  'container',
  'resolution',
  'fps',
  'quality',
  'in',
  'out-sec',
  'duration',
  'audio-only',
  'strict',
  'allow-missing-media',
  'gpu',
  'encoder',
  'timeout',
  'json',
  'extension',
  'list',
  'head',
  'build',
  'harness-url',
  'help',
])

const HELP = `Usage:
  embeddablecut-render --input <project.zip|document.json> --out <file> [options]
  embeddablecut-render --workspace <dir> --project <id|project.json> --out <file> [options]
  embeddablecut-render --workspace <dir> --list [--json]

Input:
  --input <file>          A project bundle (editor.toBundle()) or document (editor.toDocument())
  --workspace <dir>       An editor workspace folder: its projects, and a document's local media
  --media-urls <file>     JSON of asset id -> URL (or { url, expiresAt }): fresh URLs for the
                          input's URL assets, as signed for this render

Output:
  --out <file>            The file; its extension follows the container the render used
  --codec <c>             h264|h265|vp9|vp8|av1 (default h264, falling back where unsupported)
  --container <c>         mp4|webm|mov|mkv, or mp3|wav|m4a with --audio-only
  --resolution <WxH>  --fps <n>  --quality low|medium|high|ultra
  --in <s>  --out-sec <s>  --duration <s>   Render only a slice
  --audio-only

Behaviour:
  --gpu auto|hardware     hardware: fail unless frames compose on a hardware GPU
  --encoder <e>           auto (default): the best ffmpeg encoder here for the codec, NVENC or
                          VA-API before x264/x265/SVT-AV1/libvpx; auto-fast: same but for H.264
                          prefer WebCodecs over x264 and use x264 faster as the last resort;
                          webcodecs: the browser's; or one by name (h264_nvenc, libx264, ...)
  --strict                Fail on any project validation warning
  --allow-missing-media   Render missing media as gaps, with a warning
  --timeout <s>           Give up after this long (default 1800)
  --json                  Progress, warnings and the result as JSON lines on stdout
  --extension <a.js,...>  Extension modules to install first (or EMBEDDABLECUT_EXTENSIONS)
  --head  --build  --harness-url <url>   Debugging and development

Exit codes:
  0 rendered   1 the render failed   2 bad arguments or input   3 no usable GPU
  4 Chrome crashed, twice   5 timed out   129 SIGHUP, 130 SIGINT, 143 SIGTERM (CANCELLED)
`

/** Arguments that aren't the render job's own. */
const DRIVER_OPTIONS = [
  'input',
  'media-urls',
  'workspace',
  'gpu',
  'encoder',
  'timeout',
  'json',
  'extension',
  'list',
  'head',
  'build',
  'harness-url',
  'help',
  'allow-missing-media',
  '_',
]

class RenderCliError extends Error {
  constructor(exitCode, code, message) {
    super(message)
    this.exitCode = exitCode
    this.code = code
  }
}

class ChromeCrashedError extends RenderCliError {
  constructor(reason) {
    super(EXIT.crashed, 'CHROME_CRASHED', `Chrome ${reason}`)
  }
}

/** Reads `--input`: a bundle's document and embedded media, or a document file's JSON. */
async function readInput(file) {
  if (!fs.existsSync(file))
    throw new RenderCliError(EXIT.invalid, 'INPUT_NOT_FOUND', `${file} not found`)
  const head = Buffer.alloc(2)
  const handle = await fs.promises.open(file, 'r')
  try {
    await handle.read(head, 0, 2, 0)
  } finally {
    await handle.close()
  }
  if (head.toString('latin1') === 'PK') return readBundle(file)
  try {
    return { document: JSON.parse(await fs.promises.readFile(file, 'utf8')), media: new Map() }
  } catch {
    throw new RenderCliError(EXIT.invalid, 'INPUT_INVALID', `${file} is neither a bundle nor JSON`)
  }
}

/**
 * Points the input's URL assets at the URLs a host signed for this render:
 * the page reads a URL asset from its record, and has no resolver to renew
 * one that expired while the job waited.
 */
async function applyMediaUrls(document, file) {
  let urls
  try {
    urls = JSON.parse(await fs.promises.readFile(file, 'utf8'))
  } catch {
    throw new RenderCliError(EXIT.invalid, 'MEDIA_URLS_INVALID', `${file} isn't a JSON object`)
  }
  if (!urls || typeof urls !== 'object' || Array.isArray(urls)) {
    throw new RenderCliError(EXIT.invalid, 'MEDIA_URLS_INVALID', `${file} isn't a JSON object`)
  }
  const assets = new Map((document.assets ?? []).map((asset) => [asset.id, asset]))
  for (const [id, value] of Object.entries(urls)) {
    const asset = assets.get(id)
    if (asset?.source?.type !== 'url') {
      throw new RenderCliError(
        EXIT.invalid,
        'MEDIA_URLS_INVALID',
        `No URL asset ${id} in the input`,
      )
    }
    const { url, expiresAt } = typeof value === 'string' ? { url: value } : (value ?? {})
    if (typeof url !== 'string' || !URL.canParse(url)) {
      throw new RenderCliError(EXIT.invalid, 'MEDIA_URLS_INVALID', `Asset ${id} needs a URL`)
    }
    const { expiresAt: _stale, ...source } = asset.source
    asset.source = { ...source, url, ...(expiresAt === undefined ? {} : { expiresAt }) }
  }
}

function createReporter(json) {
  let lastPercent = -1
  let lineOpen = false
  const endLine = () => {
    if (lineOpen) process.stdout.write('\n')
    lineOpen = false
  }
  const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
  return {
    progress(progress) {
      const percent = Math.floor(progress?.progress ?? 0)
      if (percent === lastPercent) return
      lastPercent = percent
      if (json) emit({ type: 'progress', phase: progress?.phase ?? 'render', percent })
      else {
        process.stdout.write(`\r  ${(progress?.phase ?? 'render').padEnd(10)} ${percent}%   `)
        lineOpen = true
      }
    },
    info(message, fields = {}) {
      if (json) emit({ type: 'info', message, ...fields })
      else {
        endLine()
        console.log(message)
      }
    },
    warning(warning) {
      if (json) emit({ type: 'warning', ...warning })
      else {
        endLine()
        console.warn(`  WARNING [${warning.code ?? 'UNKNOWN'}]: ${warning.message}`)
      }
    },
    result(result) {
      if (json) emit({ type: 'result', ok: true, ...result })
      else {
        endLine()
        console.log(
          `Done: ${result.out}  (${result.mimeType}, ${(result.fileSize / 1e6).toFixed(2)} MB, ${result.durationSeconds.toFixed(2)} s)`,
        )
      }
    },
    error(error) {
      if (json) emit({ type: 'error', code: error.code ?? 'RENDER_FAILED', message: error.message })
      else {
        endLine()
        console.error(`Render failed: ${error.message}`)
      }
    },
  }
}

/** Refuses a machine whose GPU can't do what `--gpu` asks. */
function assertGpuPolicy(policy, gpu) {
  if (policy !== 'hardware') return
  if (!gpu.available || gpu.software) {
    const found = gpu.available ? `a software adapter (${gpu.description || gpu.vendor})` : 'none'
    throw new RenderCliError(
      EXIT.noGpu,
      'GPU_UNAVAILABLE',
      `--gpu hardware, but WebGPU found ${found}`,
    )
  }
}

/**
 * One attempt: a fresh Chrome renders the job. Rejects with ChromeCrashedError
 * when Chrome or the page dies under it, which the caller may retry.
 */
async function renderOnce({
  args,
  jobArgs,
  input,
  harness,
  reporter,
  onBrowser,
  videoEncoderFor,
  conformCache,
  attempt: attemptNumber,
}) {
  const browser = await chromium.launch({
    ...chromeLaunchTarget(),
    headless: !args.head,
    args: chromeLaunchArgs(),
    // The CLI's own handlers stop the render and clean up; Playwright's exited first on SIGINT.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  let abandoned = false
  onBrowser(browser)
  let crash
  const crashed = new Promise((_, reject) => {
    crash = (reason) => reject(new ChromeCrashedError(reason))
  })
  crashed.catch(() => {})
  let closing = false
  browser.on('disconnected', () => {
    if (!closing) crash('exited')
  })
  let page
  const attempt = (async () => {
    const context = await browser.newContext({ acceptDownloads: true })
    page = await context.newPage()
    page.on('crash', () => crash('crashed rendering the page'))
    page.on('pageerror', (error) => {
      if (!args.json) console.error('  [pageerror]', error.message)
    })
    await page.exposeBinding('__embeddablecutProgress', (_source, progress) =>
      reporter.progress(progress),
    )
    await page.goto(harness.harnessUrl, { waitUntil: 'load', timeout: 60_000 })
    await page.waitForFunction(() => Boolean(window.embeddablecut?.ready), { timeout: 30_000 })
    await installExtensions(page, harness.extensionUrls)

    const gpu = await probeGpu(page)
    assertGpuPolicy(args.gpu ?? 'auto', gpu)

    let extraMedia = []
    if (input) {
      const read = await readProjectDocumentInPage(page, input.document).then((verdict) => {
        try {
          return acceptProjectDocument(verdict)
        } catch (error) {
          // The issues say what to fix; the message alone only says that something is wrong.
          const issues = (error.fields ?? []).map((issue) => `${issue.path}: ${issue.message}`)
          const detail = issues.length ? `: ${issues.slice(0, 5).join('; ')}` : ''
          const more = issues.length > 5 ? ` (and ${issues.length - 5} more)` : ''
          const message = issues.length ? error.message.replace(/\.$/, '') : error.message
          throw new RenderCliError(EXIT.invalid, error.code, `${message}${detail}${more}`)
        }
      })
      for (const warning of read.warnings ?? []) reporter.warning(warning)
      jobArgs = { ...jobArgs, projectObject: read.project }
      const embedded = read.localMedia
        .filter(({ mediaId }) => input.media.has(mediaId))
        .map((entry) => ({ ...entry, url: harness.mediaUrlOf(entry.mediaId) }))
      extraMedia = [...read.extraMedia, ...embedded]
    }
    const job = prepareJob(args.workspace, jobArgs, harness.mediaUrlOf, extraMedia)
    const videoEncoder = await videoEncoderFor(page, job.settings)
    reporter.info(
      `${job.project.name ?? job.project.id} -> ${job.settings.codec}/${job.settings.container} ` +
        `${job.settings.resolution.width}x${job.settings.resolution.height}@${job.settings.fps}` +
        ` on ${gpu.available ? `${gpu.vendor || '?'} ${gpu.architecture || gpu.description || ''}`.trim() : 'no GPU'}` +
        `${gpu.software ? ' (software)' : ''}` +
        `, encoding with ${videoEncoder ?? 'the browser'}`,
      { gpu, videoEncoder: videoEncoder ?? 'webcodecs' },
    )
    const summary = await renderJob(page, job, {
      allowMissingMedia: Boolean(args['allow-missing-media']),
      createOutput: harness.createOutput,
      createFrames: harness.createFrames,
      videoEncoder,
      fastEncode: args.encoder === 'auto-fast',
      conform: {
        serveFile: harness.serveFile,
        dir: partialFilesOf(jobArgs.out).media,
        cache: conformCache,
      },
      attempt: attemptNumber,
      abandoned: () => abandoned,
      onWarn: () => {},
    })
    return { summary, gpu }
  })()
  try {
    return await Promise.race([attempt, crashed])
  } catch (error) {
    if (error instanceof RenderCliError) throw error
    // A page call that fails because Chrome went away, or lost its GPU, is the crash, not its own error.
    if (!browser.isConnected()) throw new ChromeCrashedError('exited')
    const lost = await page?.evaluate(() => window.embeddablecut.gpuLost()).catch(() => null)
    if (lost) throw new ChromeCrashedError(`lost its GPU: ${lost}`)
    throw error
  } finally {
    abandoned = true
    closing = true
    await browser.close().catch(() => {})
    attempt.catch(() => {})
  }
}

function classify(error) {
  if (error instanceof RenderCliError) return error
  if (error instanceof ContractValidationError) {
    const fields = error.fields.map((field) => `${field.path}: ${field.message}`).join('; ')
    return new RenderCliError(EXIT.invalid, error.code, `${error.message}: ${fields}`)
  }
  if (error instanceof BundleError)
    return new RenderCliError(EXIT.invalid, error.code, error.message)
  if (error?.code === 'MEDIA_UNREACHABLE')
    return new RenderCliError(EXIT.invalid, error.code, error.message)
  if (error?.code === 'MISSING_MEDIA' || error?.code === 'MEDIA_UNDECODABLE')
    return new RenderCliError(EXIT.invalid, error.code, error.message)
  if (error?.code === 'GPU_REQUIRED' || error?.code === 'ENCODER_UNAVAILABLE')
    return new RenderCliError(EXIT.noGpu, error.code, error.message)
  if (error?.code === 'ENCODER_MISMATCH')
    return new RenderCliError(EXIT.invalid, error.code, error.message)
  return new RenderCliError(
    EXIT.failed,
    error?.code ?? 'RENDER_FAILED',
    error?.message ?? String(error),
  )
}

function list(args) {
  const projects = listProjects(args.workspace)
  if (args.json) {
    console.log(JSON.stringify({ projects }))
    return
  }
  if (projects.length === 0) console.log('No projects found in workspace.')
  for (const project of projects) {
    console.log(
      `  ${project.id}  ${project.name}  (updated ${new Date(project.updatedAt).toISOString()})`,
    )
  }
}

async function main(argv) {
  const args = parseArgs(argv, { allowed: OPTIONS })
  if (args.help) {
    console.log(HELP)
    return EXIT.ok
  }
  if (args.workspace && !fs.existsSync(args.workspace)) {
    throw new RenderCliError(
      EXIT.invalid,
      'WORKSPACE_NOT_FOUND',
      `Workspace not found: ${args.workspace}`,
    )
  }
  if (args.list) {
    if (!args.workspace) throw new RenderCliError(EXIT.invalid, 'USAGE', '--list needs --workspace')
    list(args)
    return EXIT.ok
  }
  if (Boolean(args.input) === Boolean(args.project)) {
    throw new RenderCliError(
      EXIT.invalid,
      'USAGE',
      'Give --input <file>, or --workspace and --project',
    )
  }
  if (args.project && !args.workspace) {
    throw new RenderCliError(EXIT.invalid, 'USAGE', '--project needs --workspace')
  }
  if (!args.out) throw new RenderCliError(EXIT.invalid, 'USAGE', 'Missing --out <file>')
  if (args.gpu !== undefined && !['auto', 'hardware'].includes(args.gpu)) {
    throw new RenderCliError(EXIT.invalid, 'USAGE', '--gpu is auto or hardware')
  }
  const timeoutSeconds = args.timeout === undefined ? 1800 : Number(args.timeout)
  if (!(timeoutSeconds > 0))
    throw new RenderCliError(EXIT.invalid, 'USAGE', '--timeout is seconds, above 0')

  const reporter = createReporter(Boolean(args.json))
  if (args['media-urls'] && !args.input) {
    throw new RenderCliError(EXIT.invalid, 'USAGE', '--media-urls needs --input')
  }
  const input = args.input ? await readInput(args.input) : null
  if (args['media-urls']) await applyMediaUrls(input.document, args['media-urls'])
  const jobOptions = Object.fromEntries(
    Object.entries(args).filter(([key]) => !DRIVER_OPTIONS.includes(key)),
  )
  // The document is read in the page; until then the job's project is a placeholder.
  const jobArgs = validate(
    renderRequestSchema,
    normalizeRenderInput(input ? { ...jobOptions, projectObject: {} } : jobOptions),
  )
  const out = path.resolve(args.out)
  const harness = await startHarness({
    workspace: args.workspace,
    devUrl: args['harness-url'],
    build: args.build,
    resolveAdditionalMedia: (mediaId) => {
      const entry = input?.media.get(mediaId)
      if (!entry) return null
      const asset = input.document.assets?.find((candidate) => candidate.id === mediaId)
      return { ...entry, contentType: asset?.mimeType }
    },
    extensions: String(args.extension ?? process.env.EMBEDDABLECUT_EXTENSIONS ?? '')
      .split(',')
      .map((file) => file.trim())
      .filter(Boolean),
  })
  // Which encoder a codec gets is the machine's answer, asked once, and asked now: an
  // encoder's probe (NVENC's takes 0.7 s) overlaps Chrome starting.
  const encoderChoices = new Map()
  const encoderFor = (codec) => {
    if (!encoderChoices.has(codec)) {
      const choice = resolveEncoder(
        args.encoder === 'auto-fast' ? 'auto' : (args.encoder ?? 'auto'),
        codec,
      )
      choice.catch(() => {})
      encoderChoices.set(codec, choice)
    }
    return encoderChoices.get(codec)
  }
  const requestedCodec = CODEC_MAP[String(args.codec ?? 'h264').toLowerCase()]
  if (!args['audio-only'] && requestedCodec) encoderFor(requestedCodec)
  const videoEncoderFor = async (page, settings) => {
    if (settings.mode !== 'video') return null
    const encoder = await encoderFor(settings.codec)
    if (args.encoder !== 'auto-fast' || encoder !== 'libx264') return encoder
    // Skip the raw frame pipe only when the page can encode the requested
    // H.264 output. Otherwise the browser could silently switch codecs.
    const supported = await page.evaluate(
      (options) => window.embeddablecut.getSupportedCodecs(options),
      { ...settings.resolution, bitrate: settings.videoBitrate },
    )
    return supported.includes(settings.codec) ? null : encoder
  }
  let browser
  /** Why the render was stopped, as the error to end with, once it has been. */
  let stopped = null
  const stop = (error) => {
    stopped ??= error
    void browser?.close().catch(() => {})
  }
  // Media converted for the page, kept for a retry after a crash.
  const conformCache = new Map()
  // The deadline stops the render by closing its Chrome; a render that finished first stands.
  const timer = setTimeout(
    () =>
      stop(new RenderCliError(EXIT.timedOut, 'TIMED_OUT', `No result after ${timeoutSeconds} s`)),
    timeoutSeconds * 1000,
  )
  // A host cancels a job with a signal: it ends as cancelled, never as a crash to retry.
  for (const [signal, exitCode] of [
    ['SIGTERM', EXIT.terminated],
    ['SIGINT', EXIT.interrupted],
    ['SIGHUP', EXIT.hungUp],
  ]) {
    process.once(signal, () =>
      stop(new RenderCliError(exitCode, 'CANCELLED', `Cancelled by ${signal}`)),
    )
  }
  const run = async () => {
    // A crash is the machine's, not the job's: a fresh Chrome gets one more try.
    for (let attempt = 1; ; attempt++) {
      if (stopped) throw stopped
      try {
        return await renderOnce({
          args,
          jobArgs: { ...jobArgs, out },
          input,
          harness,
          reporter,
          videoEncoderFor,
          conformCache,
          attempt,
          onBrowser: (launched) => {
            browser = launched
            if (stopped) void launched.close().catch(() => {})
          },
        })
      } catch (error) {
        if (stopped) throw stopped
        if (!(error instanceof ChromeCrashedError) || attempt === 2) throw error
        reporter.warning({ code: 'CHROME_CRASHED', message: `${error.message}; retrying once` })
      }
    }
  }
  try {
    const { summary, gpu } = await run()
    for (const warning of summary.warnings ?? []) reporter.warning(warning)
    reporter.result({
      out: summary.outputPath,
      mimeType: summary.mimeType,
      fileSize: summary.fileSize,
      durationSeconds: summary.durationSeconds,
      effectiveSettings: summary.effectiveSettings,
      videoEncoder: summary.videoEncoder,
      gpu,
    })
    return EXIT.ok
  } catch (error) {
    // A render cut short leaves no Chrome behind, and no half-written file.
    await browser?.close().catch(() => {})
    await Promise.all(
      [1, 2]
        .flatMap((attempt) => Object.values(partialFilesOf(out, attempt)))
        .map((file) => fs.promises.rm(file, { force: true, recursive: true })),
    )
    throw error
  } finally {
    clearTimeout(timer)
    await harness.closeServers()
    await fs.promises.rm(partialFilesOf(out).media, { force: true, recursive: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const json = process.argv.includes('--json')
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      const failure = classify(error)
      createReporter(json).error(failure)
      process.exit(failure.exitCode)
    },
  )
}

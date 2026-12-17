// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { CompositionInputProps } from '@/types/export'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import type { Transition } from '@/types/transition'
import {
  useCompositionsStore,
  type SubComposition,
} from '@/runtime/renderer/deps/timeline-compositions-contract'
import {
  createCompositionRenderer,
  type CompositionRendererInstance as CompositionRenderer,
  type CompositionRendererInputOptions,
  type CompositionRendererOptions,
} from './client-render-engine'
import { SharedVideoExtractorPool } from './shared-video-extractor'
import { VideoFrameExtractor } from './canvas-video-extractor'
import {
  gifFrameCache,
  type CachedGifFrames,
} from '@/runtime/renderer/deps/timeline-gif-cache-contract'

// A Lottie's spec resolves once a test lets its source through, and an
// animation draws its source as its label.
const lottie = vi.hoisted(() => ({
  specs: [] as Array<{ src: string; resolve: () => void }>,
  through: new Set<string>(),
}))
vi.mock('@/infrastructure/lottie/lottie-text', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveLottieRenderSpec: (src: string) =>
    new Promise((resolve) => {
      const spec = { src, resolve: () => resolve({ data: null, themeData: null, slots: null }) }
      if (lottie.through.has(src)) spec.resolve()
      else lottie.specs.push(spec)
    }),
}))
vi.mock('@lottiefiles/dotlottie-web', () => ({
  DotLottie: class {
    static setWasmUrl() {}
    isLoaded = false
    private onLoad: (() => void) | null = null
    constructor(
      private readonly config: {
        canvas: { getContext(kind: '2d'): { clearRect(): void; fillText(text: string): void } }
        src?: string
      },
    ) {
      queueMicrotask(() => {
        this.isLoaded = true
        this.onLoad?.()
      })
    }
    addEventListener(type: string, listener: () => void) {
      if (type === 'load') this.onLoad = listener
    }
    setFrame() {
      const ctx = this.config.canvas.getContext('2d')
      ctx.clearRect()
      ctx.fillText(`lottie:${this.config.src}`)
    }
    destroy() {}
  },
}))

// A media id resolves to its URL here, or to none, as the library resolves one
// it doesn't hold. Resolutions wait in `held` while it's set.
const media = vi.hoisted(() => ({
  urls: new Map<string, string>(),
  held: null as Array<() => void> | null,
}))
vi.mock('@/runtime/renderer/deps/media-library-contract', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveMediaUrl: (mediaId: string) =>
    new Promise((resolve) => {
      const go = () => resolve(media.urls.get(mediaId) ?? '')
      if (media.held) media.held.push(go)
      else go()
    }),
}))

/** Finishes every held media resolution and holds no more. */
function resolveHeldMedia() {
  const held = media.held ?? []
  media.held = null
  for (const go of held) go()
}

function resolveLottieSpecs(src: string) {
  lottie.through.add(src)
  for (const spec of lottie.specs.filter((candidate) => candidate.src === src)) spec.resolve()
}

// The renderer draws into fake canvases that keep what was painted on them as
// labels in paint order: a fill's colour and size, a text run, an image's
// source. Copying a canvas, a bitmap or an image copies its labels, so a
// frame's labels are what it shows, however the renderer composed it.

class FakeCanvas {
  content: string[] = []
  private size: { width: number; height: number }
  private context: unknown = null

  constructor(width: number, height: number) {
    this.size = { width, height }
  }

  get width() {
    return this.size.width
  }

  set width(width: number) {
    this.size.width = width
    this.content = []
  }

  get height() {
    return this.size.height
  }

  set height(height: number) {
    this.size.height = height
    this.content = []
  }

  getContext(kind: string) {
    // A Tier 1 hit is blitted through a WebGPU canvas, which draws no labels.
    if (kind === 'webgpu') {
      return { configure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) }
    }
    if (kind !== '2d') return null
    return (this.context ??= createRecordingContext(this))
  }
}

class FakeImage {
  /** Every source an image was loaded from, in order. */
  static loads: string[] = []
  /** Loads wait here while set, until `loadHeldImages`. */
  static held: Array<{ src: string; load: () => void }> | null = null
  crossOrigin: string | null = null
  naturalWidth = 320
  naturalHeight = 180
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private source = ''

  get src() {
    return this.source
  }

  set src(src: string) {
    this.source = src
    FakeImage.loads.push(src)
    const load = () => this.onload?.()
    if (FakeImage.held) FakeImage.held.push({ src, load })
    else setTimeout(load, 0)
  }

  removeAttribute() {}
}

interface FakeBitmap {
  content: string[]
  width: number
  height: number
  close(): void
}

function labelsOf(source: unknown): string[] {
  if (source instanceof FakeCanvas) return [...source.content]
  if (source instanceof FakeImage) return [`image:${source.src}`]
  if (source && typeof source === 'object' && 'content' in source) {
    return [...(source as FakeBitmap).content]
  }
  return ['unknown']
}

function createRecordingContext(canvas: FakeCanvas) {
  const state: Record<string | symbol, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    direction: 'ltr',
    letterSpacing: '0px',
    filter: 'none',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'low',
    lineWidth: 1,
    shadowBlur: 0,
    shadowColor: 'transparent',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  }
  const methods: Record<string, unknown> = {
    canvas,
    clearRect: () => {
      canvas.content = []
    },
    reset: () => {
      canvas.content = []
    },
    fillRect: (x: number, y: number, width: number, height: number) => {
      const label = `fill:${String(state.fillStyle)}:${width}x${height}`
      const covers = x <= 0 && y <= 0 && width >= canvas.width && height >= canvas.height
      if (covers && state.globalAlpha === 1) canvas.content = [label]
      else canvas.content.push(label)
    },
    fill: () => {
      canvas.content.push(`fill:${String(state.fillStyle)}`)
    },
    fillText: (text: string) => {
      canvas.content.push(`text:${text}`)
    },
    drawImage: (source: unknown) => {
      canvas.content.push(...labelsOf(source))
    },
    measureText: (text: string) => ({
      width: text.length * 10,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: text.length * 10,
      actualBoundingBoxAscent: 8,
      actualBoundingBoxDescent: 2,
      fontBoundingBoxAscent: 8,
      fontBoundingBoxDescent: 2,
    }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, is2D: true, isIdentity: true }),
    getImageData: (_x: number, _y: number, width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
  }
  return new Proxy(methods, {
    get: (target, key) => {
      if (key in target) return target[key as string]
      if (key in state) return state[key]
      return () => {}
    },
    set: (_target, key, value) => {
      state[key] = value
      return true
    },
  })
}

const track = (
  id: string,
  order: number,
  items: TimelineItem[],
  flags: Partial<TimelineTrack> = {},
): TimelineTrack => ({
  id,
  name: id,
  order,
  height: 60,
  locked: false,
  visible: true,
  muted: false,
  solo: false,
  items,
  ...flags,
})

const shape = (
  id: string,
  trackId: string,
  from: number,
  durationInFrames: number,
  fillColor: string,
): TimelineItem =>
  ({
    id,
    type: 'shape',
    trackId,
    from,
    durationInFrames,
    label: id,
    shapeType: 'rectangle',
    fillColor,
    transform: { x: 0, y: 0, width: 200, height: 100 },
  }) as TimelineItem

const image = (
  id: string,
  trackId: string,
  from: number,
  durationInFrames: number,
  src: string,
): TimelineItem =>
  ({
    id,
    type: 'image',
    trackId,
    from,
    durationInFrames,
    label: id,
    mediaId: `media-${id}`,
    src,
  }) as TimelineItem

const video = (id: string, src: string): TimelineItem =>
  ({ id, type: 'video', trackId: 'v1', from: 0, durationInFrames: 60, src }) as TimelineItem

const animation = (src: string): TimelineItem =>
  ({
    id: 'anim',
    type: 'lottie',
    trackId: 'v1',
    from: 0,
    durationInFrames: 60,
    label: 'anim',
    src,
    sourceWidth: 320,
    sourceHeight: 180,
  }) as TimelineItem

/** A compound clip of `composition`, which fills its frame with one colour. */
const compound = {
  id: 'compound',
  type: 'composition',
  trackId: 'v1',
  from: 0,
  durationInFrames: 60,
  label: 'Compound',
  compositionId: 'comp',
  compositionWidth: 640,
  compositionHeight: 360,
} as TimelineItem

const composition = (fillColor: string): SubComposition =>
  ({
    id: 'comp',
    name: 'Compound',
    width: 640,
    height: 360,
    fps: 30,
    durationInFrames: 60,
    tracks: [track('inner', 0, [])],
    items: [shape('inner-shape', 'inner', 0, 60, fillColor)],
    transitions: [],
    keyframes: [],
  }) as unknown as SubComposition

const text = (id: string, trackId: string, words: string): TimelineItem =>
  ({
    id,
    type: 'text',
    trackId,
    from: 0,
    durationInFrames: 120,
    label: id,
    text: words,
    color: '#ffffff',
    fontSize: 40,
    transform: { x: 0, y: 0, width: 400, height: 80 },
  }) as TimelineItem

const crossfade = (durationInFrames: number): Transition => ({
  id: 'fade',
  type: 'crossfade',
  presentation: 'fade',
  timing: 'linear',
  leftClipId: 'a',
  rightClipId: 'b',
  trackId: 'v1',
  durationInFrames,
})

const input = (
  tracks: TimelineTrack[],
  extra: Partial<CompositionInputProps> = {},
): CompositionInputProps => ({ fps: 30, width: 640, height: 360, tracks, ...extra })

/** Gives the scrub cache a device, so frames are cached in its GPU tier too. */
function giveScrubCacheGpu(
  cache: NonNullable<ReturnType<CompositionRenderer['getScrubbingCache']>>,
) {
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 })
  vi.stubGlobal('GPUShaderStage', { FRAGMENT: 1 })
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 1, COPY_DST: 2 })
  Object.defineProperty(navigator, 'gpu', {
    configurable: true,
    value: { getPreferredCanvasFormat: () => 'rgba8unorm' },
  })
  const pass = { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createBuffer: () => ({ destroy() {} }),
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: () => ({}) }),
    queue: { copyExternalImageToTexture() {}, writeBuffer() {}, submit() {} },
  } as unknown as GPUDevice
  cache.setGpuDevice(device, 640, 360)
}

/** Finishes the held loads of `src`, or every held load and holds no more. */
function loadHeldImages(src?: string) {
  const held = FakeImage.held ?? []
  const loading = src === undefined ? held : held.filter((entry) => entry.src === src)
  FakeImage.held = src === undefined ? null : held.filter((entry) => !loading.includes(entry))
  for (const { load } of loading) load()
}

/**
 * Decodes each video as a label of its source and source frame, drawn and
 * captured. A source has a duration only once it's open, as the pool's do.
 * Sources in `holdOpening` or `holdDecoding` wait there until `release`.
 */
function decodeVideosAsLabels() {
  const opened = new Set<string>()
  const waiting: Array<() => void> = []
  const decoder = {
    holdOpening: new Set<string>(),
    holdDecoding: new Set<string>(),
    waiting: () => waiting.length,
    release() {
      decoder.holdOpening.clear()
      decoder.holdDecoding.clear()
      for (const go of waiting.splice(0)) go()
    },
  }
  const after = (held: boolean, go: () => void) => (held ? waiting.push(go) : go())
  const pool = SharedVideoExtractorPool.prototype
  vi.spyOn(pool, 'initSource').mockImplementation(
    (src) =>
      new Promise((resolve) =>
        after(decoder.holdOpening.has(src), () => {
          opened.add(src)
          resolve(true)
        }),
      ),
  )
  vi.spyOn(pool, 'getItemDimensions').mockReturnValue({ width: 640, height: 360 })
  vi.spyOn(pool, 'getItemDuration').mockImplementation((_itemId, src) => (opened.has(src) ? 10 : 0))
  vi.spyOn(pool, 'drawItemFrame').mockResolvedValue(true)
  vi.spyOn(pool, 'drawItemFrameWithCapture').mockImplementation(
    (_itemId, src, ctx, timestamp) =>
      new Promise((resolve) =>
        after(decoder.holdDecoding.has(src), () => {
          opened.add(src)
          const frame = {
            content: [`video:${src}@${Math.round(timestamp * 30)}`],
            width: 640,
            height: 360,
            close() {},
          } as FakeBitmap as unknown as ImageBitmap
          ctx.drawImage(frame, 0, 0)
          resolve({ success: true, capturedFrame: frame, capturedSourceTime: timestamp })
        }),
      ),
  )
  return decoder
}

/** Waits for the frame just rendered to reach the scrub cache's RAM tier. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * A preview renderer that reads items live, as the editor's does: an edit
 * changes what the live snapshots return straight away, and reaches the
 * renderer's own input only through `updateInput`.
 */
async function createPreview(
  initial: CompositionInputProps,
  options: CompositionRendererOptions = {},
) {
  let timeline = initial
  const canvas = new FakeCanvas(640, 360)
  const renderer = await createCompositionRenderer(
    initial,
    canvas as unknown as OffscreenCanvas,
    canvas.getContext('2d') as unknown as OffscreenCanvasRenderingContext2D,
    {
      mode: 'preview',
      getLiveItemSnapshot: (itemId) =>
        timeline.tracks.flatMap((candidate) => candidate.items).find(({ id }) => id === itemId),
      ...options,
    },
  )
  return {
    renderer,
    canvas,
    /** Changes what the live snapshots return, ahead of the renderer's input. */
    change(next: CompositionInputProps) {
      timeline = next
    },
    edit(next: CompositionInputProps, inputOptions?: CompositionRendererInputOptions) {
      timeline = next
      return renderer.updateInput(next, inputOptions)
    },
    /** The frame's labels, once it's rendered and cached. */
    async frame(frame: number) {
      await renderer.renderFrame(frame)
      await settle()
      return canvas.content
    },
  }
}

describe('updateInput', () => {
  beforeEach(() => {
    vi.stubGlobal('OffscreenCanvas', FakeCanvas)
    vi.stubGlobal('Image', FakeImage)
    vi.stubGlobal(
      'Path2D',
      class {
        constructor(readonly d?: string) {}
      },
    )
    vi.stubGlobal('createImageBitmap', async (source: FakeCanvas): Promise<FakeBitmap> => ({
      content: labelsOf(source),
      width: source.width,
      height: source.height,
      close() {},
    }))
    useCompositionsStore.getState().setCompositions([])
  })

  afterEach(() => {
    delete (navigator as { gpu?: unknown }).gpu
    FakeImage.held = null
    FakeImage.loads.length = 0
    media.urls.clear()
    media.held = null
    lottie.specs.length = 0
    lottie.through.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('caches frames, so a stale one would show if an edit left it', async () => {
    const preview = await createPreview(input([track('v1', 0, [shape('s', 'v1', 0, 60, 'red')])]))
    await preview.frame(10)
    const cache = preview.renderer.getScrubbingCache()!
    expect(cache.getStats().tier3Size).toBe(1)

    await preview.frame(10)
    expect(cache.getStats().tier3Hits).toBe(1)
  })

  it('shows a split, a deleted and an added clip', async () => {
    const preview = await createPreview(input([track('v1', 0, [shape('s', 'v1', 0, 60, 'red')])]))
    expect(await preview.frame(40)).toEqual(['fill:#000000:640x360', 'fill:red'])

    preview.edit(
      input([track('v1', 0, [shape('s', 'v1', 0, 30, 'red'), shape('s2', 'v1', 30, 30, 'blue')])]),
    )
    expect(await preview.frame(40)).toEqual(['fill:#000000:640x360', 'fill:blue'])

    preview.edit(input([track('v1', 0, [shape('s', 'v1', 0, 30, 'red')])]))
    expect(await preview.frame(40)).toEqual(['fill:#000000:640x360'])

    preview.edit(
      input([track('v1', 0, [shape('s', 'v1', 0, 30, 'red'), shape('s3', 'v1', 35, 20, 'lime')])]),
    )
    expect(await preview.frame(40)).toEqual(['fill:#000000:640x360', 'fill:lime'])
  })

  it('follows track mute, solo and visibility', async () => {
    const tracks = (top: Partial<TimelineTrack>, bottom: Partial<TimelineTrack> = {}) =>
      input([
        track('top', 0, [shape('t', 'top', 0, 60, 'red')], top),
        track('bottom', 1, [shape('b', 'bottom', 0, 60, 'blue')], bottom),
      ])
    const preview = await createPreview(tracks({}))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:blue', 'fill:red'])

    preview.edit(tracks({ muted: true }))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:blue', 'fill:red'])

    preview.edit(tracks({}, { solo: true }))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:blue'])

    preview.edit(tracks({}, { visible: false }))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:red'])
  })

  it('paints a clip moved to another track at that track', async () => {
    const preview = await createPreview(
      input([
        track('top', 0, [shape('moved', 'top', 0, 60, 'red')]),
        track('bottom', 1, [shape('b', 'bottom', 0, 60, 'blue')]),
        track('lowest', 2, []),
      ]),
    )
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:blue', 'fill:red'])

    preview.edit(
      input([
        track('top', 0, []),
        track('bottom', 1, [shape('b', 'bottom', 0, 60, 'blue')]),
        track('lowest', 2, [shape('moved', 'lowest', 0, 60, 'red')]),
      ]),
    )
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:red', 'fill:blue'])
  })

  it('adds, lengthens and removes a transition', async () => {
    const clips = [image('a', 'v1', 0, 60, 'blob:a'), image('b', 'v1', 60, 60, 'blob:b')]
    const timeline = (transitions: Transition[]) => input([track('v1', 0, clips)], { transitions })
    const preview = await createPreview(timeline([]))
    expect(await preview.frame(55)).toEqual(['fill:#000000:640x360', 'image:blob:a'])
    expect(await preview.frame(45)).toEqual(['fill:#000000:640x360', 'image:blob:a'])

    preview.edit(timeline([crossfade(20)]))
    expect(await preview.frame(55)).toEqual(
      expect.arrayContaining(['image:blob:a', 'image:blob:b']),
    )
    expect(await preview.frame(45)).toEqual(['fill:#000000:640x360', 'image:blob:a'])

    preview.edit(timeline([crossfade(40)]))
    expect(await preview.frame(45)).toEqual(
      expect.arrayContaining(['image:blob:a', 'image:blob:b']),
    )

    preview.edit(timeline([]))
    expect(await preview.frame(55)).toEqual(['fill:#000000:640x360', 'image:blob:a'])
    expect(await preview.frame(45)).toEqual(['fill:#000000:640x360', 'image:blob:a'])
  })

  it('loads an image again when its source changes', async () => {
    const preview = await createPreview(
      input([track('v1', 0, [image('a', 'v1', 0, 60, 'blob:old')])]),
    )
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'image:blob:old'])

    preview.edit(input([track('v1', 0, [image('a', 'v1', 0, 60, 'blob:new')])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'image:blob:new'])
  })

  it('keeps a replaced image when the old one finishes loading last', async () => {
    FakeImage.held = []
    const preview = await createPreview(
      input([track('v1', 0, [image('a', 'v1', 0, 60, 'blob:old')])]),
    )

    preview.edit(input([track('v1', 0, [image('a', 'v1', 0, 60, 'blob:new')])]))
    await settle()
    loadHeldImages('blob:new')
    await settle()
    loadHeldImages()
    await settle()
    expect(await preview.frame(20)).toEqual(['fill:#000000:640x360', 'image:blob:new'])
  })

  it('keeps the image an id came back with, not the one it left with still loading', async () => {
    FakeImage.held = []
    const preview = await createPreview(
      input([track('v1', 0, [image('a', 'v1', 0, 60, 'blob:old')])]),
    )

    preview.edit(input([track('v1', 0, [])]))
    preview.edit(input([track('v1', 0, [image('a', 'v1', 0, 60, 'blob:new')])]))
    await settle()
    loadHeldImages('blob:new')
    await settle()
    loadHeldImages()
    await settle()
    expect(await preview.frame(20)).toEqual(['fill:#000000:640x360', 'image:blob:new'])
  })

  it("keeps a replaced animation when the old one's frames arrive last", async () => {
    const pending = new Map<string, (frames: CachedGifFrames) => void>()
    vi.spyOn(gifFrameCache, 'getGifFrames').mockImplementation(
      (_mediaId, src) => new Promise((resolve) => pending.set(src, resolve)),
    )
    const gifFrames = (src: string) =>
      ({
        frames: [{ content: [`gif:${src}`], width: 320, height: 180, close() {} }],
        blobs: [],
        durations: [100],
        cumulativeDelays: [0, 100],
        totalDuration: 100,
        width: 320,
        height: 180,
        sizeBytes: 0,
        lastAccessed: 0,
        isComplete: true,
      }) as unknown as CachedGifFrames
    const gif = (src: string) =>
      ({ ...image('a', 'v1', 0, 60, src), label: 'a.gif' }) as TimelineItem
    const preview = await createPreview(input([track('v1', 0, [gif('blob:old')])]))
    await settle()

    preview.edit(input([track('v1', 0, [gif('blob:new')])]))
    await settle()
    pending.get('blob:new')?.(gifFrames('blob:new'))
    await settle()
    pending.get('blob:old')?.(gifFrames('blob:old'))
    await settle()
    expect(await preview.frame(20)).toEqual(['fill:#000000:640x360', 'gif:blob:new'])
  })

  it('keeps a replaced Lottie when the old one finishes loading last', async () => {
    const preview = await createPreview(input([track('v1', 0, [animation('https://x/old.json')])]))
    const inFlight = preview.renderer.renderFrame(10)
    await settle()

    preview.edit(input([track('v1', 0, [animation('https://x/new.json')])]))
    resolveLottieSpecs('https://x/old.json')
    await settle()
    resolveLottieSpecs('https://x/new.json')
    await inFlight
    expect(await preview.frame(20)).toEqual([
      'fill:#000000:640x360',
      'text:lottie:https://x/new.json',
    ])
  })

  it('keeps the Lottie an id came back with, not the one it left with still loading', async () => {
    const preview = await createPreview(input([track('v1', 0, [animation('https://x/old.json')])]))
    const inFlight = preview.renderer.renderFrame(10)
    await settle()

    preview.edit(input([track('v1', 0, [])]))
    preview.edit(input([track('v1', 0, [animation('https://x/new.json')])]))
    resolveLottieSpecs('https://x/old.json')
    await settle()
    resolveLottieSpecs('https://x/new.json')
    await inFlight
    expect(await preview.frame(20)).toEqual([
      'fill:#000000:640x360',
      'text:lottie:https://x/new.json',
    ])
  })

  it('moves a video to its new source and keeps the decoders of the others', async () => {
    const register = vi.spyOn(SharedVideoExtractorPool.prototype, 'getOrCreateItemExtractor')
    const release = vi.spyOn(SharedVideoExtractorPool.prototype, 'releaseItem')
    const preview = await createPreview(
      input([track('v1', 0, [video('kept', 'blob:kept'), video('proxied', 'blob:source')])]),
    )
    const tier2 = vi.spyOn(preview.renderer.getScrubbingCache()!, 'invalidateVideoFrames')
    register.mockClear()

    preview.edit(
      input([track('v1', 0, [video('kept', 'blob:kept'), video('proxied', 'blob:proxy')])]),
    )
    expect(register.mock.calls).toEqual([['proxied', 'blob:proxy']])
    expect(release.mock.calls).toEqual([['proxied', 'blob:source']])
    expect(tier2.mock.calls).toEqual([['proxied']])

    preview.edit(input([track('v1', 0, [video('kept', 'blob:kept')])]))
    expect(register.mock.calls).toEqual([['proxied', 'blob:proxy']])
    expect(release.mock.calls).toEqual([
      ['proxied', 'blob:source'],
      ['proxied', 'blob:proxy'],
    ])
  })

  it("shows a video's new source when a decode of the old one finishes last", async () => {
    const decoder = decodeVideosAsLabels()
    const preview = await createPreview(input([track('v1', 0, [video('clip', 'blob:old')])]))
    decoder.holdDecoding.add('blob:old')
    const inFlight = preview.renderer.renderFrame(10)
    await vi.waitFor(() => expect(decoder.waiting()).toBe(1))

    preview.edit(input([track('v1', 0, [video('clip', 'blob:new')])]))
    decoder.release()
    await inFlight
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'video:blob:new@10'])
  })

  it("shows a video's new source when the old one opens last", async () => {
    const decoder = decodeVideosAsLabels()
    const preview = await createPreview(input([track('v1', 0, [video('clip', 'blob:old')])]))
    decoder.holdOpening.add('blob:old')
    const preloading = preview.renderer.preload({ priorityFrame: 10 })
    await vi.waitFor(() => expect(decoder.waiting()).toBe(1))

    preview.edit(input([track('v1', 0, [video('clip', 'blob:new')])]))
    decoder.release()
    await preloading
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'video:blob:new@10'])
  })

  it("shows a video's new source when a live item moved it before the input", async () => {
    decodeVideosAsLabels()
    const preview = await createPreview(input([track('v1', 0, [video('clip', 'blob:old')])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'video:blob:old@10'])

    const next = input([track('v1', 0, [video('clip', 'blob:new')])])
    // A prewarm reads the live item, as a frame in flight does, and moves the
    // video to its new source before the input does.
    preview.change(next)
    await preview.renderer.prewarmFrame(10)
    preview.edit(next)
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'video:blob:new@10'])
  })

  it('shows a video whose source opens on a retry after the clip gave up on it', async () => {
    decodeVideosAsLabels()
    // The pool opens the source itself, and its first open fails.
    vi.mocked(SharedVideoExtractorPool.prototype.initSource).mockRestore()
    vi.spyOn(VideoFrameExtractor.prototype, 'init')
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    const preview = await createPreview(input([track('v1', 0, [video('clip', 'blob:flaky')])]))
    vi.useFakeTimers()
    try {
      const frame = async (at: number) => {
        await preview.renderer.renderFrame(at)
        await vi.advanceTimersByTimeAsync(0)
        return preview.canvas.content
      }
      // With nothing to draw, the frame keeps the preview's last picture.
      expect(await frame(0)).toEqual([])
      // Each frame asks again, until the clip stops asking.
      for (const at of [1, 2, 3, 4]) await frame(at)

      await vi.advanceTimersByTimeAsync(1000)
      expect(await frame(0)).toEqual(['fill:#000000:640x360', 'video:blob:flaky@0'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells a renderer when a source of its videos opens on a retry, and no other', async () => {
    decodeVideosAsLabels()
    vi.mocked(SharedVideoExtractorPool.prototype.initSource).mockRestore()
    vi.spyOn(VideoFrameExtractor.prototype, 'init')
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    const failing = await createPreview(input([track('v1', 0, [video('clip', 'blob:late')])]))
    const opening = await createPreview(input([track('v1', 0, [video('clip', 'blob:ready')])]))
    const recovered = { failing: vi.fn(), opening: vi.fn() }
    failing.renderer.onSourceRecovered(recovered.failing)
    opening.renderer.onSourceRecovered(recovered.opening)
    vi.useFakeTimers()
    try {
      await failing.renderer.renderFrame(0)
      await opening.renderer.renderFrame(0)
      expect(failing.canvas.content).toEqual([])
      expect(opening.canvas.content).toEqual(['fill:#000000:640x360', 'video:blob:ready@0'])

      await vi.advanceTimersByTimeAsync(1000)
      expect(recovered.failing).toHaveBeenCalledTimes(1)
      expect(recovered.opening).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("draws a clip's new media once its id resolves, and never the old media", async () => {
    decodeVideosAsLabels()
    for (const version of ['a', 'b']) {
      media.urls
        .set(`media-clip-${version}`, `blob:clip-${version}`)
        .set(`media-still-${version}`, `blob:still-${version}`)
        .set(`media-anim-${version}`, `https://x/anim-${version}.json`)
      resolveLottieSpecs(`https://x/anim-${version}.json`)
    }
    // Replaced media keeps the clip's id, and its URL is empty until it resolves.
    const timeline = (version: string) =>
      input([
        track('v1', 0, [
          { ...video('clip', ''), durationInFrames: 20, mediaId: `media-clip-${version}` },
          { ...image('still', 'v1', 20, 20, ''), mediaId: `media-still-${version}` },
          { ...animation(''), from: 40, durationInFrames: 20, mediaId: `media-anim-${version}` },
        ]),
      ])
    // Within a second of each other, so the video's frames are decoded, not skipped.
    const frames = async () => [
      await preview.frame(30),
      await preview.frame(10),
      await preview.frame(50),
    ]
    const preview = await createPreview(timeline('a'))
    expect(await frames()).toEqual([
      ['fill:#000000:640x360', 'image:blob:still-a'],
      ['fill:#000000:640x360', 'video:blob:clip-a@10'],
      ['fill:#000000:640x360', 'text:lottie:https://x/anim-a.json'],
    ])

    preview.edit(timeline('b'))
    expect(await frames()).toEqual([
      ['fill:#000000:640x360', 'image:blob:still-b'],
      ['fill:#000000:640x360', 'video:blob:clip-b@10'],
      ['fill:#000000:640x360', 'text:lottie:https://x/anim-b.json'],
    ])

    // Media whose id resolves to nothing shows nothing, and the video's frame is held.
    preview.edit(timeline('c'))
    expect(await preview.frame(30)).toEqual(['fill:#000000:640x360'])
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360'])
    expect(preview.renderer.wasLastRenderAborted()).toBe(true)
    expect(await preview.frame(50)).toEqual(['fill:#000000:640x360'])
  })

  it('paints a new background colour', async () => {
    const tracks = [track('v1', 0, [])]
    const preview = await createPreview(input(tracks, { backgroundColor: '#112233' }))
    expect(await preview.frame(10)).toEqual(['fill:#112233:640x360'])

    preview.edit(input(tracks, { backgroundColor: '#445566' }))
    expect(await preview.frame(10)).toEqual(['fill:#445566:640x360'])
  })

  it('scrubs back to a frame cached in the GPU tier over the new background', async () => {
    const tracks = [track('v1', 0, [shape('s', 'v1', 0, 60, 'red')])]
    const preview = await createPreview(input(tracks, { backgroundColor: '#112233' }))
    const cache = preview.renderer.getScrubbingCache()!
    giveScrubCacheGpu(cache)
    await preview.frame(10)
    await preview.frame(11)
    expect(await preview.frame(10)).toEqual([])
    expect(cache.getStats().tier1Hits).toBe(1)

    preview.edit(input(tracks, { backgroundColor: '#445566' }))
    expect(await preview.frame(11)).toEqual(['fill:#445566:640x360', 'fill:red'])
    expect(await preview.frame(10)).toEqual(['fill:#445566:640x360', 'fill:red'])
    expect(cache.getStats().tier1Hits).toBe(1)
  })

  it('drops and restores text as the DOM draws it or not', async () => {
    const timeline = input([
      track('titles', 0, [text('title', 'titles', 'Hello')]),
      track('v1', 1, [shape('s', 'v1', 0, 60, 'blue')]),
    ])
    const preview = await createPreview(timeline)
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:blue', 'text:Hello'])

    preview.edit(timeline, { renderText: false })
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:blue'])

    preview.edit(timeline, { renderText: true })
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:blue', 'text:Hello'])
  })

  it('shows a compound clip added by an edit and the edits made inside it', async () => {
    useCompositionsStore.getState().setCompositions([composition('red')])
    const preview = await createPreview(input([track('v1', 0, [])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360'])

    preview.edit(input([track('v1', 0, [compound])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:red'])

    useCompositionsStore.getState().setCompositions([composition('lime')])
    preview.edit(input([track('v1', 0, [{ ...compound }])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:lime'])
  })

  it('shows the videos of a compound clip with an effect that an edit added', async () => {
    decodeVideosAsLabels()
    media.urls.set('media-saved', 'blob:saved')
    useCompositionsStore.getState().setCompositions([
      {
        ...composition('red'),
        tracks: [track('top', 0, []), track('bottom', 1, [])],
        items: [
          // Saved with no source: its media's URL is resolved when it's drawn.
          { ...video('saved', ''), trackId: 'bottom', mediaId: 'media-saved' },
          { ...video('imported', 'blob:imported'), trackId: 'top' },
        ],
      } as SubComposition,
    ])
    const preview = await createPreview(input([track('v1', 0, [])]))
    await preview.renderer.preload()

    const dither = { type: 'gpu-effect', gpuEffectType: 'gpu-dither', params: {} } as const
    preview.edit(
      input([
        track('v1', 0, [{ ...compound, effects: [{ id: 'fx', enabled: true, effect: dither }] }]),
      ]),
    )
    expect(await preview.frame(10)).toEqual([
      'fill:#000000:640x360',
      'video:blob:saved@10',
      'video:blob:imported@10',
    ])
  })

  it("keeps a compound's edit when a preload begun before it finishes after", async () => {
    useCompositionsStore.getState().setCompositions([composition('red')])
    // Preload waits for this image, off screen, until the edit is made.
    FakeImage.held = []
    const preview = await createPreview(
      input([track('v1', 0, [compound]), track('v2', 1, [image('a', 'v2', 100, 60, 'blob:a')])]),
    )
    const preloading = preview.renderer.preload()

    useCompositionsStore.getState().setCompositions([composition('lime')])
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:lime'])
    loadHeldImages()
    await preloading
    expect(await preview.frame(11)).toEqual(['fill:#000000:640x360', 'fill:lime'])
  })

  it('shows the new source of an image or Lottie a compound clip keeps under its id', async () => {
    const withMedia = (imageSrc: string, lottieSrc: string): SubComposition =>
      ({
        ...composition('red'),
        tracks: [track('animations', 0, []), track('stills', 1, [])],
        items: [
          image('still', 'stills', 0, 60, imageSrc),
          { ...animation(lottieSrc), trackId: 'animations' },
        ],
      }) as SubComposition
    resolveLottieSpecs('https://x/old.json')
    resolveLottieSpecs('https://x/new.json')
    useCompositionsStore.getState().setCompositions([withMedia('blob:old', 'https://x/old.json')])
    const preview = await createPreview(input([track('v1', 0, [compound])]))
    expect(await preview.frame(10)).toEqual([
      'fill:#000000:640x360',
      'image:blob:old',
      'text:lottie:https://x/old.json',
    ])

    useCompositionsStore.getState().setCompositions([withMedia('blob:new', 'https://x/new.json')])
    expect(await preview.frame(11)).toEqual([
      'fill:#000000:640x360',
      'image:blob:new',
      'text:lottie:https://x/new.json',
    ])
  })

  it("keeps a compound's new media when a frame begun on the old draws it after", async () => {
    const decoder = decodeVideosAsLabels()
    resolveLottieSpecs('https://x/old.json')
    resolveLottieSpecs('https://x/new.json')
    media.urls.set('media-old', 'blob:old-clip').set('media-new', 'blob:new-clip')
    const withMedia = (version: 'old' | 'new'): SubComposition =>
      ({
        ...composition('red'),
        tracks: [
          track('stills', 0, []),
          track('animations', 1, []),
          track('swapped', 2, []),
          track('held', 3, []),
        ],
        items: [
          { ...image('still', 'stills', 0, 60, `blob:${version}`), mediaId: undefined },
          { ...animation(`https://x/${version}.json`), trackId: 'animations' },
          { ...video('swapped', ''), trackId: 'swapped', mediaId: `media-${version}` },
          { ...video('held', 'blob:held'), trackId: 'held' },
        ],
      }) as SubComposition
    useCompositionsStore.getState().setCompositions([withMedia('old')])
    // Its effect keeps the frame's GPU-effect scan from binding the compound's videos.
    const dither = { type: 'gpu-effect', gpuEffectType: 'gpu-dither', params: {} } as const
    const timeline = input([
      track('v1', 0, [{ ...compound, effects: [{ id: 'fx', enabled: true, effect: dither }] }]),
    ])
    const preview = await createPreview(timeline)
    // The frame draws the lowest clip first, and waits for its decode.
    decoder.holdDecoding.add('blob:held')
    const inFlight = preview.renderer.renderFrame(10)
    await vi.waitFor(() => expect(decoder.waiting()).toBe(1))

    useCompositionsStore.getState().setCompositions([withMedia('new')])
    preview.edit(timeline)
    decoder.release()
    await inFlight
    expect(preview.renderer.wasLastRenderAborted()).toBe(true)
    expect(await preview.frame(10)).toEqual([
      'fill:#000000:640x360',
      'video:blob:held@10',
      'video:blob:new-clip@10',
      'text:lottie:https://x/new.json',
      'image:blob:new',
    ])
  })

  it("keeps a compound's new media when a preload that collected the old finishes after", async () => {
    decodeVideosAsLabels()
    resolveLottieSpecs('https://x/old.json')
    resolveLottieSpecs('https://x/new.json')
    media.urls.set('media-old', 'blob:old-clip').set('media-new', 'blob:new-clip')
    const withMedia = (version: 'old' | 'new'): SubComposition =>
      ({
        ...composition('red'),
        items: [
          { ...image('still', 'inner', 0, 20, `blob:${version}`), mediaId: undefined },
          {
            ...video('clip', ''),
            trackId: 'inner',
            from: 20,
            durationInFrames: 20,
            mediaId: `media-${version}`,
          },
          {
            ...animation(`https://x/${version}.json`),
            trackId: 'inner',
            from: 40,
            durationInFrames: 20,
          },
        ],
      }) as SubComposition
    useCompositionsStore.getState().setCompositions([withMedia('old')])
    const preview = await createPreview(input([track('v1', 0, [compound])]))
    // Preload collects the still and the animation, then waits for the clip's URL.
    media.held = []
    const preloading = preview.renderer.preload()
    await vi.waitFor(() => expect(media.held).toHaveLength(1))

    useCompositionsStore.getState().setCompositions([withMedia('new')])
    // A frame past the compound clip refreshes it.
    await preview.frame(70)
    resolveHeldMedia()
    await preloading
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'image:blob:new'])
    expect(await preview.frame(30)).toEqual(['fill:#000000:640x360', 'video:blob:new-clip@10'])
    expect(await preview.frame(50)).toEqual([
      'fill:#000000:640x360',
      'text:lottie:https://x/new.json',
    ])
  })

  it('shows the new media of a video a compound clip keeps under its id', async () => {
    decodeVideosAsLabels()
    media.urls.set('media-old', 'blob:old').set('media-new', 'blob:new')
    const withVideo = (mediaId: string): SubComposition =>
      ({
        ...composition('red'),
        items: [{ ...video('clip', ''), trackId: 'inner', mediaId }],
      }) as SubComposition
    useCompositionsStore.getState().setCompositions([withVideo('media-old')])
    const preview = await createPreview(input([track('v1', 0, [compound])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'video:blob:old@10'])

    useCompositionsStore.getState().setCompositions([withVideo('media-new')])
    expect(await preview.frame(11)).toEqual(['fill:#000000:640x360', 'video:blob:new@11'])
  })

  it('neither caches nor reports as rendered a frame its input or size changed under', async () => {
    const timeline = (top: Partial<TimelineTrack>) =>
      input([
        track('top', 0, [shape('s', 'top', 0, 60, 'red')], top),
        track('v1', 1, [image('a', 'v1', 0, 60, 'blob:a')]),
      ])
    FakeImage.held = []
    const preview = await createPreview(timeline({}))
    let inFlight = preview.renderer.renderFrame(10)
    await settle()
    preview.edit(timeline({ visible: false }))
    loadHeldImages()
    await inFlight
    expect(preview.renderer.wasLastRenderAborted()).toBe(true)
    await settle()
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'image:blob:a'])
    expect(preview.renderer.wasLastRenderAborted()).toBe(false)

    FakeImage.held = []
    preview.edit(input([track('v1', 0, [image('b', 'v1', 0, 60, 'blob:b')])]))
    inFlight = preview.renderer.renderFrame(11)
    await settle()
    preview.renderer.resize(320, 180)
    loadHeldImages()
    await inFlight
    expect(preview.renderer.wasLastRenderAborted()).toBe(true)
  })

  it('reports a frame rendered across a live edit as rendered', async () => {
    FakeImage.held = []
    const preview = await createPreview(
      input([track('v1', 0, [image('a', 'v1', 0, 60, 'blob:a')])]),
    )
    const inFlight = preview.renderer.renderFrame(10)
    await settle()
    preview.renderer.invalidateFrameCache({ frames: [10] })
    loadHeldImages()
    await inFlight
    expect(preview.renderer.wasLastRenderAborted()).toBe(false)
  })

  it('lets go of the media of a compound clip it no longer reaches', async () => {
    const release = vi.spyOn(SharedVideoExtractorPool.prototype, 'releaseItem')
    useCompositionsStore.getState().setCompositions([
      {
        id: 'comp',
        name: 'Compound',
        width: 640,
        height: 360,
        fps: 30,
        durationInFrames: 200,
        tracks: [track('inner', 0, [])],
        items: [
          image('inner-image', 'inner', 0, 60, 'blob:inner'),
          {
            id: 'inner-video',
            type: 'video',
            trackId: 'inner',
            from: 100,
            durationInFrames: 60,
            src: 'blob:inner-video',
          } as TimelineItem,
        ],
        transitions: [],
        keyframes: [],
      } as unknown as SubComposition,
    ])
    const compound = {
      id: 'compound',
      type: 'composition',
      trackId: 'v1',
      from: 0,
      durationInFrames: 200,
      label: 'Compound',
      compositionId: 'comp',
      compositionWidth: 640,
      compositionHeight: 360,
    } as TimelineItem
    const preview = await createPreview(input([track('v1', 0, [compound])]))
    await preview.renderer.preload({ priorityFrame: 500 })
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'image:blob:inner'])

    preview.edit(input([track('v1', 0, [])]))
    expect(release).toHaveBeenCalledWith('inner-video', 'blob:inner-video')
    preview.edit(input([track('v1', 0, [compound])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'image:blob:inner'])
    expect(FakeImage.loads.filter((src) => src === 'blob:inner')).toHaveLength(2)
  })

  it('renders at a new size without a frame cached at the old one', async () => {
    const preview = await createPreview(input([track('v1', 0, [shape('s', 'v1', 0, 60, 'red')])]))
    expect(await preview.frame(10)).toEqual(['fill:#000000:640x360', 'fill:red'])

    preview.renderer.resize(320, 180)
    expect(preview.canvas.width).toBe(320)
    expect(await preview.frame(10)).toEqual(['fill:#000000:320x180', 'fill:red'])
  })

  it('refuses an input only a new renderer can take', async () => {
    const tracks = [track('v1', 0, [])]
    const preview = await createPreview(input(tracks))

    expect(preview.renderer.updateInput(input(tracks, { fps: 25 }))).toBe(false)
    expect(preview.renderer.updateInput(input(tracks, { width: 1280 }))).toBe(false)
    expect(preview.renderer.updateInput(input(tracks), { useProxyMedia: true })).toBe(false)
    expect(preview.renderer.updateInput(input(tracks))).toBe(true)
  })
})

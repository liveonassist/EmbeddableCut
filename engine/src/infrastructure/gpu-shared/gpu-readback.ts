// SPDX-License-Identifier: MIT

/**
 * EmbeddableCut: WebGPU output read back through a buffer, for browsers where
 * a WebGPU canvas drawn into a 2D canvas comes out blank. Headless Chrome is
 * one on every adapter, and so is Chrome on NVIDIA under Linux, where it turns
 * WebGPU interop off.
 *
 * Once a device reads back, `configureGpuCanvas` hands its pipelines a
 * stand-in context instead of the canvas's WebGPU one: they render into a
 * texture it owns, and `readGpuCanvas` copies that into the same canvas as 2D
 * pixels. The canvas a pipeline returns is then an ordinary 2D canvas, which
 * every caller already knows how to draw, upload and mask, once it is read.
 */

/**
 * When the renderer may read back: `never` (the editor, whose preview draws GPU
 * canvases where nothing waits for a read), `fallback` where a WebGPU canvas
 * can't be drawn (headless rendering), or `always` (tests of this path).
 */
export type GpuReadbackPolicy = 'never' | 'fallback' | 'always'

let readbackPolicy: GpuReadbackPolicy = 'never'
let readbackDevice: GPUDevice | null = null
const contexts = new WeakMap<OffscreenCanvas, ReadbackCanvasContext>()

/** Sets when the next device may read back; a device already chosen keeps its way. */
export function setGpuReadbackPolicy(policy: GpuReadbackPolicy): void {
  readbackPolicy = policy
}

export function gpuReadbackPolicy(): GpuReadbackPolicy {
  return readbackPolicy
}

/** Makes `device`'s canvases read back from now on, until it is lost. */
export function setReadbackDevice(device: GPUDevice): void {
  readbackDevice = device
  void device.lost.then(() => {
    if (readbackDevice === device) readbackDevice = null
  })
}

/** Whether `device` reads back, and so uploads through `copyImageToTexture`'s bytes. */
export function readsBack(device: GPUDevice): boolean {
  return device === readbackDevice
}

/** Whether GPU canvases are read back, so a caller must await `readGpuCanvas` before drawing one. */
export function gpuReadbackActive(): boolean {
  return readbackDevice !== null
}

/**
 * A configured context for `canvas`: its own WebGPU context, or with readback
 * on, a stand-in whose texture `readGpuCanvas` copies into the canvas.
 */
export function configureGpuCanvas(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  config: GPUCanvasConfiguration,
): GPUCanvasContext | null {
  if (config.device !== readbackDevice || !(canvas instanceof OffscreenCanvas)) {
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null
    context?.configure(config)
    return context
  }
  let context = contexts.get(canvas)
  if (!context) {
    const context2d = canvas.getContext('2d')
    if (!context2d) return null
    context = new ReadbackCanvasContext(canvas, context2d)
    contexts.set(canvas, context)
  }
  context.configure(config)
  return context as unknown as GPUCanvasContext
}

/**
 * Copies what was last rendered into `canvas` into its 2D pixels. Null when
 * there is nothing to wait for: a WebGPU canvas, or one already read, so the
 * caller can draw at once without crossing a task.
 */
export function readGpuCanvas(canvas: OffscreenCanvas): Promise<void> | null {
  return contexts.get(canvas)?.read() ?? null
}

const exclusiveRuns = new WeakMap<object, Promise<unknown>>()

/**
 * Runs `render`, waits for its canvas to be read and hands it to `draw`. With
 * readback on that spans an await, so runs for the same `owner`, whose single
 * output canvas they share, take turns. Without it, render and draw happen in
 * one synchronous step, as a WebGPU canvas needs.
 *
 * @returns whether `render` produced a canvas.
 */
export function drawGpuOutput(
  owner: object,
  render: () => OffscreenCanvas | null,
  draw: (canvas: OffscreenCanvas) => void,
): Promise<boolean> {
  const run = async () => {
    const canvas = render()
    if (!canvas) return false
    const read = readGpuCanvas(canvas)
    if (read) await read
    draw(canvas)
    return true
  }
  if (!gpuReadbackActive()) return run()
  const previous = exclusiveRuns.get(owner) ?? Promise.resolve()
  const next = previous.then(run, run)
  exclusiveRuns.set(
    owner,
    next.catch(() => {}),
  )
  return next
}

/**
 * Whether readback works on `device`: renders a known color through a
 * stand-in context and reads it back.
 */
export async function gpuReadbackWorks(device: GPUDevice): Promise<boolean> {
  try {
    const canvas = new OffscreenCanvas(4, 4)
    const context2d = canvas.getContext('2d', { willReadFrequently: true })
    if (!context2d) return false
    const context = new ReadbackCanvasContext(canvas, context2d)
    context.configure({ device, format: 'bgra8unorm', alphaMode: 'premultiplied' })
    const encoder = device.createCommandEncoder()
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            // Premultiplied half-transparent orange: reads back as (255, 128, 0, 128).
            clearValue: { r: 0.5, g: 0.25, b: 0, a: 0.5 },
          },
        ],
      })
      .end()
    device.queue.submit([encoder.finish()])
    await context.read()
    const [red, green, blue, alpha] = context2d.getImageData(3, 3, 1, 1).data
    return red! > 240 && Math.abs(green! - 128) < 8 && blue! < 16 && Math.abs(alpha! - 128) < 8
  } catch {
    return false
  }
}

/** What `copyImageToTexture` takes: `copyExternalImageToTexture`'s sources. */
export type CopyableImage = GPUCopyExternalImageSource

/**
 * `device.queue.copyExternalImageToTexture`, except on a device that reads
 * back. Copying a canvas or frame there needs an image the GPU process shares
 * between 2D raster and WebGPU, which a GPU process with neither GL nor
 * hardware Vulkan (a container on SwiftShader) can't create: the device is
 * lost. So the pixels come up the way readback takes them down, as bytes, and
 * a pass writes them into `texture` in its own format.
 */
export function copyImageToTexture(
  device: GPUDevice,
  source: CopyableImage,
  destination: { texture: GPUTexture; premultipliedAlpha?: boolean },
  size: { width: number; height: number },
): void {
  if (device !== readbackDevice) {
    device.queue.copyExternalImageToTexture({ source, flipY: false }, destination, size)
    return
  }
  uploaderFor(device).upload(source, destination, size)
}

const UPLOAD_SHADER = /* wgsl */ `
override premultiply: bool = false;
@group(0) @binding(0) var source: texture_2d<f32>;

@vertex fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corners = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(corners[index], 0.0, 1.0);
}

@fragment fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let color = textureLoad(source, vec2i(position.xy), 0);
  if (premultiply) {
    return vec4f(color.rgb * color.a, color.a);
  }
  return color;
}
`

/** Uploads through a 2D canvas's bytes and a staging texture; one per device. */
class CpuUploader {
  private readonly canvas = new OffscreenCanvas(1, 1)
  private readonly context = this.canvas.getContext('2d', { willReadFrequently: true })!
  private staging: GPUTexture | null = null
  private readonly pipelines = new Map<string, GPURenderPipeline>()

  constructor(private readonly device: GPUDevice) {}

  upload(
    source: CopyableImage,
    destination: { texture: GPUTexture; premultipliedAlpha?: boolean },
    { width, height }: { width: number; height: number },
  ): void {
    if (width < 1 || height < 1) return
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    } else {
      this.context.clearRect(0, 0, width, height)
    }
    // copyExternalImageToTexture copies the source's top-left `size`, unscaled.
    this.context.drawImage(source as CanvasImageSource, 0, 0)
    const pixels = this.context.getImageData(0, 0, width, height).data

    if (!this.staging || this.staging.width < width || this.staging.height < height) {
      this.staging?.destroy()
      this.staging = this.device.createTexture({
        label: 'cpu-upload-staging',
        size: [
          Math.max(width, this.staging?.width ?? 0),
          Math.max(height, this.staging?.height ?? 0),
        ],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
      })
    }
    this.device.queue.writeTexture(
      { texture: this.staging },
      pixels,
      { bytesPerRow: width * 4, rowsPerImage: height },
      [width, height],
    )

    const { texture, premultipliedAlpha = false } = destination
    const pipeline = this.pipelineFor(texture.format, premultipliedAlpha)
    const encoder = this.device.createCommandEncoder({ label: 'cpu-upload' })
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: texture.createView(), loadOp: 'load', storeOp: 'store' }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: this.staging.createView() }],
      }),
    )
    pass.setScissorRect(0, 0, Math.min(width, texture.width), Math.min(height, texture.height))
    pass.draw(3)
    pass.end()
    this.device.queue.submit([encoder.finish()])
  }

  private pipelineFor(format: GPUTextureFormat, premultiply: boolean): GPURenderPipeline {
    const key = `${format}:${premultiply}`
    let pipeline = this.pipelines.get(key)
    if (!pipeline) {
      const module = this.device.createShaderModule({ label: 'cpu-upload', code: UPLOAD_SHADER })
      pipeline = this.device.createRenderPipeline({
        label: 'cpu-upload',
        layout: 'auto',
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: {
          module,
          entryPoint: 'fragmentMain',
          targets: [{ format }],
          constants: { premultiply: premultiply ? 1 : 0 },
        },
        primitive: { topology: 'triangle-list' },
      })
      this.pipelines.set(key, pipeline)
    }
    return pipeline
  }
}

const uploaders = new WeakMap<GPUDevice, CpuUploader>()

function uploaderFor(device: GPUDevice): CpuUploader {
  let uploader = uploaders.get(device)
  if (!uploader) uploaders.set(device, (uploader = new CpuUploader(device)))
  return uploader
}

const ROW_ALIGNMENT = 256

/**
 * Stands in for a canvas's WebGPU context: the pipelines only configure it and
 * render into `getCurrentTexture()`.
 */
class ReadbackCanvasContext {
  private config: GPUCanvasConfiguration | null = null
  private texture: GPUTexture | null = null
  private staging: GPUTexture | null = null
  private imageData: ImageData | null = null
  private rendered = false
  private reading: Promise<void> | null = null

  constructor(
    readonly canvas: OffscreenCanvas,
    private readonly context2d: OffscreenCanvasRenderingContext2D,
  ) {}

  configure(config: GPUCanvasConfiguration): void {
    const previous = this.config
    this.config = config
    if (previous?.device !== config.device || previous.format !== config.format) {
      this.texture?.destroy()
      this.texture = null
    }
  }

  unconfigure(): void {
    this.config = null
    this.texture?.destroy()
    this.texture = null
  }

  getConfiguration(): GPUCanvasConfiguration | null {
    return this.config
  }

  getCurrentTexture(): GPUTexture {
    const config = this.config
    if (!config) throw new Error('getCurrentTexture() on an unconfigured readback context')
    const { width, height } = this.canvas
    if (!this.texture || this.texture.width !== width || this.texture.height !== height) {
      this.texture?.destroy()
      this.texture = config.device.createTexture({
        label: 'readback-canvas',
        size: [width, height],
        format: config.format,
        usage:
          (config.usage ?? 0) |
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      })
    }
    this.rendered = true
    return this.texture
  }

  /**
   * Queues the copy of what's rendered so far at once, so later rendering into
   * the texture can't reach it, and puts the pixels in the canvas in the order
   * the copies were queued.
   */
  read(): Promise<void> | null {
    if (!this.rendered) return this.reading
    this.rendered = false
    const previous = this.reading
    // An earlier read may not have put its pixels yet, so this one fills its own.
    const copied = this.copyOut(previous === null)
    const reading = (async () => {
      const pixels = await copied
      if (previous) await previous.catch(() => {})
      this.context2d.putImageData(pixels, 0, 0)
    })()
    this.reading = reading
    void reading.finally(() => {
      if (this.reading === reading) this.reading = null
    })
    return reading
  }

  /** Converts the texture to straight-alpha RGBA, copies it to a buffer and maps it. */
  private async copyOut(reusePixels: boolean): Promise<ImageData> {
    const { device, alphaMode = 'opaque' } = this.config!
    const texture = this.texture!
    const { width, height } = texture
    if (!this.staging || this.staging.width !== width || this.staging.height !== height) {
      this.staging?.destroy()
      this.staging = device.createTexture({
        label: 'readback-staging',
        size: [width, height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      })
    }
    const bytesPerRow = Math.ceil((width * 4) / ROW_ALIGNMENT) * ROW_ALIGNMENT
    const buffer = acquireBuffer(device, bytesPerRow * height)
    const encoder = device.createCommandEncoder({ label: 'readback' })
    const converter = converterFor(device, alphaMode === 'premultiplied')
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.staging.createView(), loadOp: 'clear', storeOp: 'store' }],
    })
    pass.setPipeline(converter)
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: converter.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: texture.createView() }],
      }),
    )
    pass.draw(3)
    pass.end()
    encoder.copyTextureToBuffer({ texture: this.staging }, { buffer, bytesPerRow }, [width, height])
    device.queue.submit([encoder.finish()])

    try {
      await buffer.mapAsync(GPUMapMode.READ)
      let image = this.imageData
      if (!reusePixels || !image || image.width !== width || image.height !== height) {
        image = new ImageData(width, height)
        if (reusePixels) this.imageData = image
      }
      const pixels = image.data
      const mapped = new Uint8Array(buffer.getMappedRange())
      const rowBytes = width * 4
      if (bytesPerRow === rowBytes) {
        pixels.set(mapped.subarray(0, rowBytes * height))
      } else {
        for (let y = 0; y < height; y++) {
          pixels.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + rowBytes), y * rowBytes)
        }
      }
      buffer.unmap()
      releaseBuffer(device, buffer)
      return image
    } catch (error) {
      buffer.destroy()
      throw error
    }
  }
}

// Mapped buffers can't be written again until unmapped, and several reads are
// in flight at once in a frame, so each takes a free buffer of its size.
const freeBuffers = new WeakMap<GPUDevice, GPUBuffer[]>()
const MAX_FREE_BUFFERS = 16

function acquireBuffer(device: GPUDevice, size: number): GPUBuffer {
  const free = freeBuffers.get(device) ?? []
  const index = free.findIndex((buffer) => buffer.size === size)
  if (index >= 0) return free.splice(index, 1)[0]!
  return device.createBuffer({
    label: 'readback',
    size,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  })
}

function releaseBuffer(device: GPUDevice, buffer: GPUBuffer): void {
  let free = freeBuffers.get(device)
  if (!free) freeBuffers.set(device, (free = []))
  free.push(buffer)
  if (free.length > MAX_FREE_BUFFERS) free.shift()!.destroy()
}

// 2D canvas pixels are straight alpha; the pipelines render premultiplied.
const CONVERT_SHADER = /* wgsl */ `
override premultiplied: bool = true;
@group(0) @binding(0) var source: texture_2d<f32>;

@vertex fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corners = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(corners[index], 0.0, 1.0);
}

@fragment fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let color = textureLoad(source, vec2i(position.xy), 0);
  if (!premultiplied) {
    return vec4f(color.rgb, 1.0);
  }
  if (color.a <= 0.0) {
    return vec4f(0.0);
  }
  return vec4f(color.rgb / color.a, color.a);
}
`

const converters = new WeakMap<GPUDevice, Map<boolean, GPURenderPipeline>>()

function converterFor(device: GPUDevice, premultiplied: boolean): GPURenderPipeline {
  let byMode = converters.get(device)
  if (!byMode) converters.set(device, (byMode = new Map()))
  let pipeline = byMode.get(premultiplied)
  if (!pipeline) {
    const module = device.createShaderModule({ label: 'readback-convert', code: CONVERT_SHADER })
    pipeline = device.createRenderPipeline({
      label: 'readback-convert',
      layout: 'auto',
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [{ format: 'rgba8unorm' }],
        constants: { premultiplied: premultiplied ? 1 : 0 },
      },
      primitive: { topology: 'triangle-list' },
    })
    byMode.set(premultiplied, pipeline)
  }
  return pipeline
}

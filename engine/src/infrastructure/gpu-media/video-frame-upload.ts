// SPDX-License-Identifier: MIT

/**
 * Decoded video frames onto the GPU as straight-alpha RGBA, oriented for
 * display, without drawing them on a 2D canvas.
 *
 * A software-decoded frame lives in CPU memory as YUV planes. Drawing it on a
 * 2D canvas converts all of it to RGB on the CPU first (5 ms for 1080p, 8-10
 * ms when scaled), and a canvas that has to reach the GPU is then read back
 * again. Copying the planes out costs 1.6 ms; the conversion and the rotation
 * a phone video asks for then run in one GPU pass. Chroma is read nearest,
 * as Chrome's software path does, so the result matches its `drawImage` to
 * within 2 levels on SDR sources.
 *
 * Devices that share images with the GPU process copy the frame directly,
 * which is cheaper again for hardware-decoded frames. Frames this can't
 * convert exactly (10-bit, HDR) return null, and callers fall back to the
 * browser's own conversion.
 */

import { readsBack } from '@/infrastructure/gpu-shared/gpu-readback'
import { uploadExternalImage } from './external-image-upload'

export type FrameRotation = 0 | 90 | 180 | 270

interface TexturePool {
  acquire(width: number, height: number): GPUTexture
  release(texture: GPUTexture): void
}

/** An uploaded frame. Release it with the pool it came from once the GPU work using it is submitted. */
export interface UploadedVideoFrame {
  texture: GPUTexture
  width: number
  height: number
}

/** How a pixel format's planes are laid out, for the formats converted here. */
interface FormatLayout {
  /** Planes in `copyTo` order: texture format and subsampling of each. */
  planes: Array<{ format: GPUTextureFormat; bytesPerTexel: number; shiftX: number; shiftY: number }>
  kind: 'yuv-planar' | 'yuv-semiplanar' | 'rgb'
  alpha: boolean
}

const R8 = { format: 'r8unorm', bytesPerTexel: 1 } as const
const PLANE_LAYOUTS: Partial<Record<VideoPixelFormat, FormatLayout>> = {
  I420: {
    kind: 'yuv-planar',
    alpha: false,
    planes: [
      { ...R8, shiftX: 0, shiftY: 0 },
      { ...R8, shiftX: 1, shiftY: 1 },
      { ...R8, shiftX: 1, shiftY: 1 },
    ],
  },
  I420A: {
    kind: 'yuv-planar',
    alpha: true,
    planes: [
      { ...R8, shiftX: 0, shiftY: 0 },
      { ...R8, shiftX: 1, shiftY: 1 },
      { ...R8, shiftX: 1, shiftY: 1 },
      { ...R8, shiftX: 0, shiftY: 0 },
    ],
  },
  I422: {
    kind: 'yuv-planar',
    alpha: false,
    planes: [
      { ...R8, shiftX: 0, shiftY: 0 },
      { ...R8, shiftX: 1, shiftY: 0 },
      { ...R8, shiftX: 1, shiftY: 0 },
    ],
  },
  I444: {
    kind: 'yuv-planar',
    alpha: false,
    planes: [
      { ...R8, shiftX: 0, shiftY: 0 },
      { ...R8, shiftX: 0, shiftY: 0 },
      { ...R8, shiftX: 0, shiftY: 0 },
    ],
  },
  NV12: {
    kind: 'yuv-semiplanar',
    alpha: false,
    planes: [
      { ...R8, shiftX: 0, shiftY: 0 },
      { format: 'rg8unorm', bytesPerTexel: 2, shiftX: 1, shiftY: 1 },
    ],
  },
  RGBA: {
    kind: 'rgb',
    alpha: true,
    planes: [{ format: 'rgba8unorm', bytesPerTexel: 4, shiftX: 0, shiftY: 0 }],
  },
  RGBX: {
    kind: 'rgb',
    alpha: false,
    planes: [{ format: 'rgba8unorm', bytesPerTexel: 4, shiftX: 0, shiftY: 0 }],
  },
  BGRA: {
    kind: 'rgb',
    alpha: true,
    planes: [{ format: 'bgra8unorm', bytesPerTexel: 4, shiftX: 0, shiftY: 0 }],
  },
  BGRX: {
    kind: 'rgb',
    alpha: false,
    planes: [{ format: 'bgra8unorm', bytesPerTexel: 4, shiftX: 0, shiftY: 0 }],
  },
}

/** Luma weights (Kr, Kb) of each YUV matrix. */
const MATRIX_WEIGHTS: Partial<Record<VideoMatrixCoefficients, [number, number]>> = {
  bt709: [0.2126, 0.0722],
  bt470bg: [0.299, 0.114],
  smpte170m: [0.299, 0.114],
}

const SDR_TRANSFERS = new Set<string>(['bt709', 'smpte170m', 'iec61966-2-1'])
const SDR_PRIMARIES = new Set<string>(['bt709', 'bt470bg', 'smpte170m'])

const KIND_CODE = { 'yuv-planar': 0, 'yuv-semiplanar': 1, rgb: 2 } as const

const CONVERT_SHADER = /* wgsl */ `
struct Params {
  // Source visible size, in luma texels.
  sourceSize: vec2u,
  // Chroma subsampling shifts.
  chromaShift: vec2u,
  kind: u32,
  hasAlpha: u32,
  fullRange: u32,
  rotation: u32,
  // Kr, Kb.
  weights: vec2f,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var plane0: texture_2d<f32>;
@group(0) @binding(2) var plane1: texture_2d<f32>;
@group(0) @binding(3) var plane2: texture_2d<f32>;
@group(0) @binding(4) var plane3: texture_2d<f32>;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(corner * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}

// The source texel a display pixel shows: rotation turns the stored frame
// clockwise for display.
fn sourceTexel(display: vec2u) -> vec2u {
  let size = params.sourceSize;
  switch params.rotation {
    case 90u: { return vec2u(display.y, size.y - 1u - display.x); }
    case 180u: { return vec2u(size.x - 1u - display.x, size.y - 1u - display.y); }
    case 270u: { return vec2u(size.x - 1u - display.y, display.x); }
    default: { return display; }
  }
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let texel = sourceTexel(vec2u(position.xy));
  if (params.kind == 2u) {
    let color = textureLoad(plane0, texel, 0);
    return vec4f(color.rgb, select(1.0, color.a, params.hasAlpha == 1u));
  }

  let chroma = texel >> params.chromaShift;
  var y = textureLoad(plane0, texel, 0).r;
  var u: f32;
  var v: f32;
  if (params.kind == 1u) {
    let uv = textureLoad(plane1, chroma, 0).rg;
    u = uv.x;
    v = uv.y;
  } else {
    u = textureLoad(plane1, chroma, 0).r;
    v = textureLoad(plane2, chroma, 0).r;
  }
  var alpha = 1.0;
  if (params.hasAlpha == 1u) {
    alpha = textureLoad(plane3, texel, 0).r;
  }

  if (params.fullRange == 1u) {
    u = u - 128.0 / 255.0;
    v = v - 128.0 / 255.0;
  } else {
    y = (y - 16.0 / 255.0) * (255.0 / 219.0);
    u = (u - 128.0 / 255.0) * (255.0 / 224.0);
    v = (v - 128.0 / 255.0) * (255.0 / 224.0);
  }
  let kr = params.weights.x;
  let kb = params.weights.y;
  let r = y + 2.0 * (1.0 - kr) * v;
  let b = y + 2.0 * (1.0 - kb) * u;
  let g = (y - kr * r - kb * b) / (1.0 - kr - kb);
  return vec4f(clamp(vec3f(r, g, b), vec3f(0.0), vec3f(1.0)), alpha);
}
`

const PARAMS_SIZE = 48

/**
 * What `copyTo` would take for this frame, or null when it can't be converted
 * here exactly: an unsupported format, HDR or wide gamut, or an unknown matrix.
 */
function resolveConversion(
  frame: VideoFrame,
): { layout: FormatLayout; weights: [number, number]; fullRange: boolean } | null {
  const layout = frame.format ? PLANE_LAYOUTS[frame.format] : undefined
  if (!layout) return null
  const { matrix, transfer, primaries, fullRange } = frame.colorSpace
  // Chrome tone-maps HDR and wide-gamut frames when it draws them; only SDR
  // frames convert by matrix alone.
  if (transfer && !SDR_TRANSFERS.has(transfer)) return null
  if (primaries && !SDR_PRIMARIES.has(primaries)) return null
  if (layout.kind === 'rgb') return { layout, weights: [0, 0], fullRange: true }
  const weights = MATRIX_WEIGHTS[matrix ?? 'bt709']
  if (!weights) return null
  return { layout, weights, fullRange: fullRange === true }
}

interface StagingPlanes {
  textures: GPUTexture[]
  key: string
}

export class VideoFrameUploader {
  private pipeline: GPURenderPipeline | null = null
  private readonly params: GPUBuffer
  private readonly blank: GPUTexture
  private readonly staging = new Map<string, StagingPlanes>()
  private readonly freeBuffers: ArrayBuffer[] = []

  constructor(
    private readonly device: GPUDevice,
    private readonly pool: TexturePool,
  ) {
    this.params = device.createBuffer({
      label: 'video-frame-upload-params',
      size: PARAMS_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    this.blank = device.createTexture({
      label: 'video-frame-upload-blank',
      size: [1, 1],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    })
  }

  /**
   * Uploads `frame`, turned by `rotation` for display, into a texture from the
   * pool. Null when it can't here, as for a frame larger than the device's
   * textures; the frame stays the caller's to close.
   */
  async upload(frame: VideoFrame, rotation: FrameRotation): Promise<UploadedVideoFrame | null> {
    const maxDimension = this.device.limits.maxTextureDimension2D
    if (frame.displayWidth > maxDimension || frame.displayHeight > maxDimension) return null
    if (!readsBack(this.device)) return rotation === 0 ? this.copyFrame(frame) : null
    const conversion = resolveConversion(frame)
    if (!conversion) return null
    const { visibleRect } = frame
    if (!visibleRect) return null
    const width = visibleRect.width
    const height = visibleRect.height
    // Non-square pixels would need scaling to their display size.
    if (frame.displayWidth !== width || frame.displayHeight !== height) return null
    const { layout } = conversion

    const buffer = this.takeBuffer(frame.allocationSize())
    let planeLayouts: PlaneLayout[]
    try {
      planeLayouts = await frame.copyTo(buffer)
    } catch {
      this.freeBuffers.push(buffer)
      return null
    }

    // From here to submit nothing awaits, so the shared staging planes and
    // uniforms belong to this upload until its pass is queued.
    const planes = this.stagingPlanes(layout, width, height)
    planes.textures.forEach((texture, index) => {
      this.device.queue.writeTexture(
        { texture },
        buffer,
        { offset: planeLayouts[index]!.offset, bytesPerRow: planeLayouts[index]!.stride },
        [texture.width, texture.height],
      )
    })
    this.freeBuffers.push(buffer)

    const turned = rotation === 90 || rotation === 270
    const outWidth = turned ? height : width
    const outHeight = turned ? width : height
    const output = this.pool.acquire(outWidth, outHeight)
    this.convert(planes.textures, layout, conversion, width, height, rotation, output)
    return { texture: output, width: outWidth, height: outHeight }
  }

  destroy(): void {
    for (const { textures } of this.staging.values())
      for (const texture of textures) texture.destroy()
    this.staging.clear()
    this.params.destroy()
    this.blank.destroy()
  }

  private copyFrame(frame: VideoFrame): UploadedVideoFrame | null {
    const width = frame.displayWidth
    const height = frame.displayHeight
    if (width < 1 || height < 1) return null
    const output = this.pool.acquire(width, height)
    uploadExternalImage(this.device, frame, output, { width, height })
    return { texture: output, width, height }
  }

  private takeBuffer(size: number): ArrayBuffer {
    const index = this.freeBuffers.findIndex((buffer) => buffer.byteLength === size)
    if (index >= 0) return this.freeBuffers.splice(index, 1)[0]!
    // Several layers upload at once; keep a few buffers of each size.
    if (this.freeBuffers.length > 8) this.freeBuffers.shift()
    return new ArrayBuffer(size)
  }

  private stagingPlanes(layout: FormatLayout, width: number, height: number): StagingPlanes {
    const key = `${layout.planes.map((plane) => `${plane.format}>${plane.shiftX}${plane.shiftY}`).join(',')}@${width}x${height}`
    let planes = this.staging.get(key)
    if (!planes) {
      planes = {
        key,
        textures: layout.planes.map((plane) =>
          this.device.createTexture({
            label: 'video-frame-upload-plane',
            size: [Math.ceil(width / 2 ** plane.shiftX), Math.ceil(height / 2 ** plane.shiftY)],
            format: plane.format,
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          }),
        ),
      }
      this.staging.set(key, planes)
    }
    return planes
  }

  private convert(
    planes: GPUTexture[],
    layout: FormatLayout,
    conversion: NonNullable<ReturnType<typeof resolveConversion>>,
    width: number,
    height: number,
    rotation: FrameRotation,
    output: GPUTexture,
  ): void {
    const chroma = layout.planes[1] ?? layout.planes[0]!
    const params = new ArrayBuffer(PARAMS_SIZE)
    new Uint32Array(params, 0, 8).set([
      width,
      height,
      chroma.shiftX,
      chroma.shiftY,
      KIND_CODE[layout.kind],
      layout.alpha ? 1 : 0,
      conversion.fullRange ? 1 : 0,
      rotation,
    ])
    new Float32Array(params, 32, 2).set(conversion.weights)
    this.device.queue.writeBuffer(this.params, 0, params)

    const pipeline = this.pipelineFor()
    const view = (index: number) => (planes[index] ?? this.blank).createView()
    const bindGroup = this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: view(0) },
        { binding: 2, resource: view(1) },
        { binding: 3, resource: view(2) },
        {
          binding: 4,
          resource: layout.alpha && layout.kind !== 'rgb' ? view(3) : this.blank.createView(),
        },
      ],
    })
    const encoder = this.device.createCommandEncoder({ label: 'video-frame-upload' })
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: output.createView(), loadOp: 'clear', storeOp: 'store' }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindGroup)
    pass.draw(3)
    pass.end()
    this.device.queue.submit([encoder.finish()])
  }

  private pipelineFor(): GPURenderPipeline {
    if (this.pipeline) return this.pipeline
    const module = this.device.createShaderModule({
      label: 'video-frame-upload',
      code: CONVERT_SHADER,
    })
    const texture = { sampleType: 'float' } as const
    const bindGroupLayout = this.device.createBindGroupLayout({
      label: 'video-frame-upload',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture },
      ],
    })
    this.pipeline = this.device.createRenderPipeline({
      label: 'video-frame-upload',
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    })
    return this.pipeline
  }
}

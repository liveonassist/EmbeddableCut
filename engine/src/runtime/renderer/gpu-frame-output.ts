// SPDX-License-Identifier: MIT

/**
 * The last stage of a frame composed on the GPU: the composite, over the
 * background and scaled to the export size, converted to I420 on the GPU and
 * read back as a `VideoFrame` for the encoder.
 *
 * Handing the encoder I420 spares it converting RGBA on the CPU, and the
 * readback is 1.5 bytes a pixel instead of 4. The frame is limited-range
 * BT.709, which every encoder assumes: Firefox's tags its output limited
 * whatever range its frames carry, so full-range frames lost contrast there.
 *
 * Each read holds a staging buffer of its own until it resolves, so several
 * frames can be in flight: the next frame renders while this one copies back.
 */

const WORKGROUP = 8

const GPU_FRAME_COLOR_SPACE: VideoColorSpaceInit = {
  matrix: 'bt709',
  primaries: 'bt709',
  transfer: 'bt709',
  fullRange: false,
}

const CONVERT_SHADER = /* wgsl */ `
struct Params {
  sourceSize: vec2f,
  outputSize: vec2u,
  // Plane strides and offsets in 4-byte words.
  lumaStride: u32,
  chromaStride: u32,
  uOffset: u32,
  vOffset: u32,
  background: vec4f,
  // Composite texels per output pixel.
  scale: vec2f,
  resample: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var composite: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var<storage, read_write> planes: array<u32>;

const KR = 0.2126;
const KB = 0.0722;
const KG = 1.0 - KR - KB;

// The composite at output pixel (x, y), straight alpha over the opaque background.
fn colorAt(x: u32, y: u32) -> vec3f {
  var color: vec4f;
  if (params.resample == 0u) {
    color = textureLoad(composite, vec2u(x, y), 0);
  } else {
    let center = (vec2f(f32(x), f32(y)) + 0.5) * params.scale;
    // Shrinking by more than 2x, average four bilinear taps across the
    // footprint so detail isn't skipped.
    let reach = max(params.scale * 0.25, vec2f(0.0));
    let inverse = 1.0 / params.sourceSize;
    color = (
      textureSampleLevel(composite, linearSampler, (center + vec2f(-reach.x, -reach.y)) * inverse, 0.0) +
      textureSampleLevel(composite, linearSampler, (center + vec2f(reach.x, -reach.y)) * inverse, 0.0) +
      textureSampleLevel(composite, linearSampler, (center + vec2f(-reach.x, reach.y)) * inverse, 0.0) +
      textureSampleLevel(composite, linearSampler, (center + vec2f(reach.x, reach.y)) * inverse, 0.0)
    ) * 0.25;
  }
  return mix(params.background.rgb, color.rgb, color.a);
}

fn luma(rgb: vec3f) -> f32 {
  return KR * rgb.r + KG * rgb.g + KB * rgb.b;
}

fn byte(value: f32) -> u32 {
  return u32(clamp(round(value * 255.0), 0.0, 255.0));
}

@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn lumaMain(@builtin(global_invocation_id) id: vec3u) {
  let x0 = id.x * 4u;
  let y = id.y;
  if (x0 >= params.outputSize.x || y >= params.outputSize.y) { return; }
  var word = 0u;
  for (var i = 0u; i < 4u; i++) {
    let x = min(x0 + i, params.outputSize.x - 1u);
    word |= byte((16.0 + 219.0 * luma(colorAt(x, y))) / 255.0) << (8u * i);
  }
  planes[y * params.lumaStride + id.x] = word;
}

@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn chromaMain(@builtin(global_invocation_id) id: vec3u) {
  let chromaSize = (params.outputSize + 1u) / 2u;
  let cx0 = id.x * 4u;
  let cy = id.y;
  if (cx0 >= chromaSize.x || cy >= chromaSize.y) { return; }
  let last = params.outputSize - 1u;
  var uWord = 0u;
  var vWord = 0u;
  for (var i = 0u; i < 4u; i++) {
    let cx = min(cx0 + i, chromaSize.x - 1u);
    let x = cx * 2u;
    let y = cy * 2u;
    let rgb = (
      colorAt(x, y) + colorAt(min(x + 1u, last.x), y) +
      colorAt(x, min(y + 1u, last.y)) + colorAt(min(x + 1u, last.x), min(y + 1u, last.y))
    ) * 0.25;
    let yValue = luma(rgb);
    uWord |= byte((128.0 + 224.0 * (rgb.b - yValue) / (2.0 * (1.0 - KB))) / 255.0) << (8u * i);
    vWord |= byte((128.0 + 224.0 * (rgb.r - yValue) / (2.0 * (1.0 - KR))) / 255.0) << (8u * i);
  }
  planes[params.uOffset + cy * params.chromaStride + id.x] = uWord;
  planes[params.vOffset + cy * params.chromaStride + id.x] = vWord;
}

// Opaque RGBA, one pixel per word, for a frame grab.
@compute @workgroup_size(${WORKGROUP}, ${WORKGROUP})
fn rgbaMain(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.outputSize.x || id.y >= params.outputSize.y) { return; }
  let rgb = colorAt(id.x, id.y);
  planes[id.y * params.outputSize.x + id.x] =
    byte(rgb.r) | (byte(rgb.g) << 8u) | (byte(rgb.b) << 16u) | (255u << 24u);
}
`

interface PlaneGeometry {
  lumaStride: number
  chromaStride: number
  chromaHeight: number
  uOffset: number
  vOffset: number
  byteLength: number
}

/** I420 planes with rows padded to whole 4-byte words, which the shader writes one at a time. */
function planeGeometry(width: number, height: number): PlaneGeometry {
  const lumaStride = Math.ceil(width / 4) * 4
  const chromaStride = Math.ceil(Math.ceil(width / 2) / 4) * 4
  const chromaHeight = Math.ceil(height / 2)
  const uOffset = lumaStride * height
  const vOffset = uOffset + chromaStride * chromaHeight
  return {
    lumaStride,
    chromaStride,
    chromaHeight,
    uOffset,
    vOffset,
    byteLength: vOffset + chromaStride * chromaHeight,
  }
}

/** `#rrggbb` (or `#rgb`) as linear-in-sRGB-bytes 0..1 components; black otherwise. */
export function parseBackgroundColor(color: string): [number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1]
  if (!hex) return [0, 0, 0]
  const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex
  return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16) / 255) as [
    number,
    number,
    number,
  ]
}

export interface GpuFrameOutputOptions {
  /** Size of the composites this reads. */
  sourceWidth: number
  sourceHeight: number
  /** Size of the frames it hands the encoder. */
  outputWidth: number
  outputHeight: number
  background: [number, number, number]
}

export class GpuFrameOutput {
  private readonly geometry: PlaneGeometry
  private readonly planes: GPUBuffer
  private readonly params: GPUBuffer
  private readonly lumaPipeline: GPUComputePipeline
  private readonly chromaPipeline: GPUComputePipeline
  private readonly rgbaPipeline: GPUComputePipeline
  private readonly sampler: GPUSampler
  private readonly free: GPUBuffer[] = []
  private blank: GPUTexture | null = null

  constructor(
    private readonly device: GPUDevice,
    private readonly options: GpuFrameOutputOptions,
  ) {
    const { outputWidth, outputHeight, sourceWidth, sourceHeight } = options
    this.geometry = planeGeometry(outputWidth, outputHeight)
    this.planes = device.createBuffer({
      label: 'gpu-frame-output-planes',
      size: this.geometry.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    })

    const scaleX = sourceWidth / outputWidth
    const scaleY = sourceHeight / outputHeight
    const resample = scaleX !== 1 || scaleY !== 1
    const params = new ArrayBuffer(64)
    new Float32Array(params, 0, 2).set([sourceWidth, sourceHeight])
    new Uint32Array(params, 8, 6).set([
      outputWidth,
      outputHeight,
      this.geometry.lumaStride / 4,
      this.geometry.chromaStride / 4,
      this.geometry.uOffset / 4,
      this.geometry.vOffset / 4,
    ])
    new Float32Array(params, 32, 6).set([...options.background, 1, scaleX, scaleY])
    new Uint32Array(params, 56, 1).set([resample ? 1 : 0])
    this.params = device.createBuffer({
      label: 'gpu-frame-output-params',
      size: params.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    device.queue.writeBuffer(this.params, 0, params)

    const module = device.createShaderModule({ label: 'gpu-frame-output', code: CONVERT_SHADER })
    const layout = device.createPipelineLayout({
      bindGroupLayouts: [
        device.createBindGroupLayout({
          label: 'gpu-frame-output',
          entries: [
            { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
            { binding: 2, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
            { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          ],
        }),
      ],
    })
    this.lumaPipeline = device.createComputePipeline({
      label: 'gpu-frame-output-luma',
      layout,
      compute: { module, entryPoint: 'lumaMain' },
    })
    this.chromaPipeline = device.createComputePipeline({
      label: 'gpu-frame-output-chroma',
      layout,
      compute: { module, entryPoint: 'chromaMain' },
    })
    this.rgbaPipeline = device.createComputePipeline({
      label: 'gpu-frame-output-rgba',
      layout,
      compute: { module, entryPoint: 'rgbaMain' },
    })
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
  }

  /**
   * The composite over the background as opaque RGBA, for a frame grab. A
   * grab doesn't go through `readFrame`'s I420: drawing a VideoFrame built
   * from it isn't reliable everywhere (Chrome without a GPU reads its BT.709
   * tag as BT.601), where an encoder takes it as it is.
   */
  async readImageData(composite: GPUTexture | null): Promise<ImageData> {
    const { outputWidth: width, outputHeight: height } = this.options
    const size = width * height * 4
    const pixels = this.device.createBuffer({
      label: 'gpu-frame-output-rgba',
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    })
    const staging = this.device.createBuffer({
      label: 'gpu-frame-output-rgba-staging',
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    })
    try {
      const encoder = this.device.createCommandEncoder({ label: 'gpu-frame-output-rgba' })
      const pass = encoder.beginComputePass()
      pass.setPipeline(this.rgbaPipeline)
      pass.setBindGroup(0, this.bindGroup(composite ?? this.blankTexture(), pixels))
      pass.dispatchWorkgroups(Math.ceil(width / WORKGROUP), Math.ceil(height / WORKGROUP))
      pass.end()
      encoder.copyBufferToBuffer(pixels, 0, staging, 0, size)
      this.device.queue.submit([encoder.finish()])
      await staging.mapAsync(GPUMapMode.READ)
      const data = new Uint8ClampedArray(staging.getMappedRange().slice(0))
      staging.unmap()
      return new ImageData(data, width, height)
    } finally {
      pixels.destroy()
      staging.destroy()
    }
  }

  /**
   * Queues the conversion of `composite` (straight alpha, at the source size;
   * null for a frame with nothing on it) and resolves with the frame once it
   * is read back. Everything the GPU needs is submitted before this returns,
   * so the textures it reads may be reused at once.
   */
  readFrame(
    composite: GPUTexture | null,
    timing: { timestamp: number; duration: number },
  ): Promise<VideoFrame> {
    const staging =
      this.free.pop() ??
      this.device.createBuffer({
        label: 'gpu-frame-output-staging',
        size: this.geometry.byteLength,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      })
    this.submitConversion(composite ?? this.blankTexture(), staging)
    return this.collect(staging, timing)
  }

  destroy(): void {
    this.planes.destroy()
    this.params.destroy()
    this.blank?.destroy()
    for (const buffer of this.free) buffer.destroy()
  }

  private async collect(
    staging: GPUBuffer,
    timing: { timestamp: number; duration: number },
  ): Promise<VideoFrame> {
    try {
      await staging.mapAsync(GPUMapMode.READ)
      const { geometry, options } = this
      const frame = new VideoFrame(new Uint8Array(staging.getMappedRange()), {
        format: 'I420',
        codedWidth: options.outputWidth,
        codedHeight: options.outputHeight,
        timestamp: timing.timestamp,
        duration: timing.duration,
        layout: [
          { offset: 0, stride: geometry.lumaStride },
          { offset: geometry.uOffset, stride: geometry.chromaStride },
          { offset: geometry.vOffset, stride: geometry.chromaStride },
        ],
        colorSpace: GPU_FRAME_COLOR_SPACE,
      })
      staging.unmap()
      return frame
    } finally {
      this.free.push(staging)
    }
  }

  private submitConversion(composite: GPUTexture, staging: GPUBuffer): void {
    const { options, geometry } = this
    const bindGroup = this.bindGroup(composite, this.planes)
    const encoder = this.device.createCommandEncoder({ label: 'gpu-frame-output' })
    const pass = encoder.beginComputePass()
    pass.setBindGroup(0, bindGroup)
    pass.setPipeline(this.lumaPipeline)
    pass.dispatchWorkgroups(
      Math.ceil(geometry.lumaStride / 4 / WORKGROUP),
      Math.ceil(options.outputHeight / WORKGROUP),
    )
    pass.setPipeline(this.chromaPipeline)
    pass.dispatchWorkgroups(
      Math.ceil(geometry.chromaStride / 4 / WORKGROUP),
      Math.ceil(geometry.chromaHeight / WORKGROUP),
    )
    pass.end()
    encoder.copyBufferToBuffer(this.planes, 0, staging, 0, geometry.byteLength)
    this.device.queue.submit([encoder.finish()])
  }

  private bindGroup(composite: GPUTexture, output: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.lumaPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: composite.createView() },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: { buffer: output } },
      ],
    })
  }

  private blankTexture(): GPUTexture {
    this.blank ??= this.device.createTexture({
      label: 'gpu-frame-output-blank',
      size: [this.options.sourceWidth, this.options.sourceHeight],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    })
    return this.blank
  }
}

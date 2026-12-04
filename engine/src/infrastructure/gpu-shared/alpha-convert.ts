// SPDX-License-Identifier: MIT

/**
 * Converts a texture between straight and premultiplied alpha, texel for
 * texel. The compositor's layers are straight alpha; passes written for 2D
 * canvases (transitions) take and give premultiplied.
 */

const SHADER = /* wgsl */ `
override premultiply: bool = true;

@group(0) @binding(0) var source: texture_2d<f32>;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(corner * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let color = textureLoad(source, vec2u(position.xy), 0);
  if (premultiply) {
    return vec4f(color.rgb * color.a, color.a);
  }
  if (color.a <= 0.0) {
    return vec4f(0.0);
  }
  return vec4f(min(color.rgb / color.a, vec3f(1.0)), color.a);
}
`

const pipelines = new WeakMap<GPUDevice, Map<boolean, GPURenderPipeline>>()

function pipelineFor(device: GPUDevice, premultiply: boolean): GPURenderPipeline {
  let byMode = pipelines.get(device)
  if (!byMode) pipelines.set(device, (byMode = new Map()))
  let pipeline = byMode.get(premultiply)
  if (!pipeline) {
    const module = device.createShaderModule({ label: 'alpha-convert', code: SHADER })
    pipeline = device.createRenderPipeline({
      label: 'alpha-convert',
      layout: 'auto',
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [{ format: 'rgba8unorm' }],
        constants: { premultiply: premultiply ? 1 : 0 },
      },
      primitive: { topology: 'triangle-list' },
    })
    byMode.set(premultiply, pipeline)
  }
  return pipeline
}

/**
 * Records into `encoder` a pass writing `source`, converted to `mode` alpha,
 * over `target` (both rgba8unorm, of one size).
 */
export function encodeAlphaConversion(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  source: GPUTexture,
  target: GPUTexture,
  mode: 'premultiply' | 'unpremultiply',
): void {
  const pipeline = pipelineFor(device, mode === 'premultiply')
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
  })
  pass.setPipeline(pipeline)
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: source.createView() }],
    }),
  )
  pass.draw(3)
  pass.end()
}

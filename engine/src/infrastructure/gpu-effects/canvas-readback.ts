// SPDX-License-Identifier: MIT

/**
 * Whether what a device renders into a WebGPU canvas can be drawn into a 2D
 * canvas. The renderer composites every GPU effect and transition that way
 * (`drawImage(gpuCanvas)`), and headless Chrome hands back a transparent image
 * there on hardware Vulkan and on software adapters alike: a device that
 * passes `requestDevice()` can still render all of them black. Draws one known
 * pixel through that path and reads it back.
 */
export async function gpuCanvasReachesCanvas2d(device: GPUDevice): Promise<boolean> {
  try {
    const gpuCanvas = new OffscreenCanvas(2, 2)
    const gpuContext = gpuCanvas.getContext('webgpu')
    if (!gpuContext) return false
    gpuContext.configure({
      device,
      format: navigator.gpu.getPreferredCanvasFormat(),
      alphaMode: 'premultiplied',
    })
    const encoder = device.createCommandEncoder()
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: gpuContext.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 1, g: 0, b: 0, a: 1 },
          },
        ],
      })
      .end()
    device.queue.submit([encoder.finish()])

    const context2d = new OffscreenCanvas(2, 2).getContext('2d', { willReadFrequently: true })
    if (!context2d) return false
    context2d.drawImage(gpuCanvas, 0, 0)
    const [red, green, , alpha] = context2d.getImageData(1, 1, 1, 1).data
    return red! > 200 && green! < 50 && alpha! > 200
  } catch {
    return false
  }
}

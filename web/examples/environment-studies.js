import shader from './environment-studies.wgsl?raw'

export async function createEnvironmentStudy(canvas, scene) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU is unavailable')
  const device = await adapter.requestDevice()
  try {
    const format = navigator.gpu.getPreferredCanvasFormat()
    const context = canvas.getContext('webgpu')
    context.configure({ device, format, alphaMode: 'opaque' })
    const module = device.createShaderModule({ code: shader })
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
    })
    const uniform = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniform } }],
    })
    const settings = new ArrayBuffer(16)
    const dimensions = new Float32Array(settings, 0, 2)
    const switches = new Uint32Array(settings, 8, 2)
    switches[0] = scene
    return {
      draw(stylized) {
        const width = Math.min(1400, Math.round(canvas.clientWidth * window.devicePixelRatio))
        const height = Math.round((width * canvas.clientHeight) / canvas.clientWidth)
        if (!width || !height) return
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width
          canvas.height = height
        }
        dimensions.set([width, height])
        switches[1] = Number(stylized)
        device.queue.writeBuffer(uniform, 0, settings)
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: context.getCurrentTexture().createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            },
          ],
        })
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, bindGroup)
        pass.draw(3)
        pass.end()
        device.queue.submit([encoder.finish()])
      },
      dispose() {
        context.unconfigure()
        device.destroy()
      },
    }
  } catch (error) {
    device.destroy()
    throw error
  }
}

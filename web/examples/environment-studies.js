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
    let waterPipeline, indexBuffer, indexCount, depthTexture
    if (scene === 1) {
      waterPipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module, entryPoint: 'waterVertex' },
        fragment: { module, entryPoint: 'waterFragment', targets: [{ format }] },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      })
      const columns = 320,
        rows = 256
      const indices = new Uint32Array(columns * rows * 6)
      let offset = 0
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const a = y * (columns + 1) + x,
            b = a + columns + 1
          indices.set([a, b, a + 1, a + 1, b, b + 1], offset)
          offset += 6
        }
      }
      indexCount = indices.length
      indexBuffer = device.createBuffer({
        size: indices.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      })
      device.queue.writeBuffer(indexBuffer, 0, indices)
    }
    const uniform = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniform } }],
    })
    const waterGroup =
      waterPipeline &&
      device.createBindGroup({
        layout: waterPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniform } }],
      })
    const settings = new ArrayBuffer(32)
    const dimensions = new Float32Array(settings, 0, 2)
    const switches = new Uint32Array(settings, 8, 4)
    switches[0] = scene
    return {
      draw(stylized, geometric = false, scattering = false, sunElevation = 65) {
        const width = Math.min(1400, Math.round(canvas.clientWidth * window.devicePixelRatio))
        const height = Math.round((width * canvas.clientHeight) / canvas.clientWidth)
        if (!width || !height) return
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width
          canvas.height = height
        }
        if (
          waterPipeline &&
          (!depthTexture || depthTexture.width !== width || depthTexture.height !== height)
        ) {
          depthTexture?.destroy()
          depthTexture = device.createTexture({
            size: [width, height],
            format: 'depth24plus',
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          })
        }
        dimensions.set([width, height])
        switches[1] = Number(stylized)
        switches[2] = Number(geometric)
        switches[3] = Number(scattering)
        new Float32Array(settings, 24, 1)[0] = sunElevation
        device.queue.writeBuffer(uniform, 0, settings)
        const encoder = device.createCommandEncoder()
        const view = context.getCurrentTexture().createView()
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view,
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
        if (waterPipeline) {
          const water = encoder.beginRenderPass({
            colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
            depthStencilAttachment: {
              view: depthTexture.createView(),
              depthClearValue: 1,
              depthLoadOp: 'clear',
              depthStoreOp: 'discard',
            },
          })
          water.setPipeline(waterPipeline)
          water.setBindGroup(0, waterGroup)
          water.setIndexBuffer(indexBuffer, 'uint32')
          water.drawIndexed(indexCount)
          water.end()
        }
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

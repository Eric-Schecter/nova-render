import { createRippleField } from './ripple-field.js'
import { createGroveMesh } from './grove-mesh.js'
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
    let field, waveBuffer, lastStep
    if (scene === 1) {
      field = createRippleField()
      waveBuffer = device.createBuffer({
        size: field.heights.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      })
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
    let plantPipeline, plantBuffer, plantCount
    if (scene === 3) {
      plantPipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: {
          module,
          entryPoint: 'plantVertex',
          buffers: [
            {
              arrayStride: 36,
              attributes: [0, 1, 2].map((i) => ({
                shaderLocation: i,
                offset: i * 12,
                format: 'float32x3',
              })),
            },
          ],
        },
        fragment: { module, entryPoint: 'plantFragment', targets: [{ format }] },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      })
      const mesh = createGroveMesh()
      plantCount = mesh.length / 9
      plantBuffer = device.createBuffer({
        size: mesh.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      })
      device.queue.writeBuffer(plantBuffer, 0, mesh)
    }
    const uniform = device.createBuffer({
      size: 64,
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
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 1, resource: { buffer: waveBuffer } },
        ],
      })
    const plantGroup =
      plantPipeline &&
      device.createBindGroup({
        layout: plantPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniform } }],
      })
    const settings = new ArrayBuffer(64)
    const plantFlags = new Uint32Array(settings, 28, 2)
    const time = new Float32Array(settings, 36, 1)
    const dimensions = new Float32Array(settings, 0, 2)
    const switches = new Uint32Array(settings, 8, 4)
    switches[0] = scene
    return {
      drop(u, v) {
        const vertical = (1 - 2 * v) * 0.36
        if (vertical >= 0.035) return
        const scale = (0.88 * Math.hypot(1, 0.035)) / (0.035 - vertical)
        field.drop(
          (((1 - 2 * u) * 0.36 * canvas.width) / canvas.height) * scale,
          -5 + (scale * (1 + 0.035 * vertical)) / Math.hypot(1, 0.035),
        )
      },
      draw(
        stylized,
        geometric = false,
        scattering = false,
        sunElevation = 65,
        detailed = false,
        low = false,
        seconds = 0,
        contactFoam = true,
        waterOutput = 0,
        refraction = true,
        reflection = true,
      ) {
        const widthLimit = scene === 1 && geometric === 2 ? 1920 : 1400
        const width = Math.min(widthLimit, Math.round(canvas.clientWidth * window.devicePixelRatio))
        const height = Math.round((width * canvas.clientHeight) / canvas.clientWidth)
        if (!width || !height) return
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width
          canvas.height = height
        }
        if (
          (waterPipeline || plantPipeline) &&
          (!depthTexture || depthTexture.width !== width || depthTexture.height !== height)
        ) {
          depthTexture?.destroy()
          depthTexture = device.createTexture({
            size: [width, height],
            format: 'depth24plus',
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          })
        }
        if (geometric === 2) {
          const now = performance.now()
          lastStep = Math.max(lastStep ?? now, now - 100)
          while (now - lastStep >= 1000 / 60) {
            field.step()
            lastStep += 1000 / 60
          }
          device.queue.writeBuffer(waveBuffer, 0, field.heights)
        } else lastStep = undefined
        dimensions.set([width, height])
        plantFlags.set([Number(detailed), Number(low)])
        new Uint32Array(settings, 40, 4).set([Number(contactFoam),waterOutput,Number(refraction),Number(reflection)])
        time[0] = seconds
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
        if (waterPipeline || (detailed && plantPipeline)) {
          const water = encoder.beginRenderPass({
            colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
            depthStencilAttachment: {
              view: depthTexture.createView(),
              depthClearValue: 1,
              depthLoadOp: 'clear',
              depthStoreOp: 'discard',
            },
          })
          if (plantPipeline) {
            water.setPipeline(plantPipeline)
            water.setBindGroup(0, plantGroup)
            water.setVertexBuffer(0, plantBuffer)
            water.draw(plantCount)
          } else {
            water.setPipeline(waterPipeline)
            water.setBindGroup(0, waterGroup)
            water.setIndexBuffer(indexBuffer, 'uint32')
            water.drawIndexed(indexCount)
          }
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

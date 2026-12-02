const shadingModes = [
  'pbr',
  'toon',
  'cel',
  'line',
  'ink',
  'manga',
  'watercolor',
  'paint',
  'pixel',
  'paper',
]
import { loadGLB } from '../src/ModelData.js'
import { modelVertexFloats } from '../src/ModelVertex.js'
import shader from './skin-study.wgsl?raw'

export async function createSkinStudy(canvas, directory) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw Error('WebGPU is unavailable')
  const device = await adapter.requestDevice()
  const owned = []
  let targets = []
  const dispose = () => {
    for (const resource of [...owned, ...targets]) resource.destroy()
    device.destroy()
  }
  try {
    const format = navigator.gpu.getPreferredCanvasFormat()
    const context = canvas.getContext('webgpu')
    context.configure({ device, format, alphaMode: 'opaque' })
    const model = await loadGLB(directory + 'LeePerrySmith.glb', { pack: false })
    const vertices = device.createBuffer({
      size: model.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    })
    const uniform = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    owned.push(vertices, uniform)
    device.queue.writeBuffer(vertices, 0, model.vertices)
    const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
    async function upload(name, format) {
      const response = await fetch(directory + name)
      if (!response.ok) throw Error('Failed to load ' + name)
      const bitmap = await createImageBitmap(await response.blob(), {
        colorSpaceConversion: 'none',
      })
      try {
        const size = [bitmap.width, bitmap.height]
        const image = device.createTexture({
          size,
          format,
          usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT,
        })
        owned.push(image)
        device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: image }, size)
        return image.createView()
      } finally {
        bitmap.close()
      }
    }
    const [base, normal] = await Promise.all([
      upload('Map-COL.jpg', 'rgba8unorm-srgb'),
      upload('Infinite-Level_02_Tangent_SmoothUV.jpg', 'rgba8unorm'),
    ])
    const module = device.createShaderModule({ code: shader })
    const buffer = { buffer: uniform }
    const hdr = { format: 'rgba16float' }
    const [lighting, horizontal, composite] = await Promise.all([
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: {
          module,
          entryPoint: 'model',
          buffers: [
            {
              arrayStride: modelVertexFloats * 4,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 16, format: 'float32x3' },
                { shaderLocation: 2, offset: 32, format: 'float32x2' },
              ],
            },
          ],
        },
        fragment: { module, entryPoint: 'light', targets: [hdr, hdr, hdr, hdr] },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      ...['horizontal', 'composite'].map((entryPoint) =>
        device.createRenderPipelineAsync({
          layout: 'auto',
          vertex: { module, entryPoint: 'fullscreen' },
          fragment: {
            module,
            entryPoint,
            targets: [entryPoint === 'horizontal' ? hdr : { format }],
          },
        }),
      ),
    ])
    function bind(pipeline, bindings) {
      return device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: bindings.map(([binding, resource]) => ({ binding, resource })),
      })
    }
    const lightingGroup = bind(lighting, [
      [0, buffer],
      [1, base],
      [2, normal],
      [3, sampler],
    ])
    let size = [],
      views,
      horizontalGroup,
      compositeGroup
    const attachment = (view) => ({
      view,
      clearValue: [0, 0, 0, 0],
      loadOp: 'clear',
      storeOp: 'store',
    })
    const count = model.vertices.length / modelVertexFloats
    function draw({ yaw = 0.25, mode = 'sss', radius = 1, angle = 0.8, warmth = 0.85 } = {}) {
      const pixelRatio = Math.min(2, window.devicePixelRatio || 1)
      const w = Math.round(canvas.clientWidth * pixelRatio),
        h = Math.round(canvas.clientHeight * pixelRatio)
      if (!w || !h) return
      if (size[0] !== w || size[1] !== h) {
        size = [w, h]
        canvas.width = w
        canvas.height = h
        for (const texture of targets) texture.destroy()
        targets = [
          'rgba16float',
          'rgba16float',
          'rgba16float',
          'rgba16float',
          'rgba16float',
          'depth24plus',
        ].map((format) =>
          device.createTexture({
            size,
            format,
            usage:
              GPUTextureUsage.RENDER_ATTACHMENT |
              (format === 'depth24plus' ? 0 : GPUTextureUsage.TEXTURE_BINDING),
          }),
        )
        views = targets.map((texture) => texture.createView())
        horizontalGroup = bind(horizontal, [
          [0, buffer],
          [4, views[0]],
          [6, views[2]],
        ])
        compositeGroup = bind(composite, [
          [0, buffer],
          [5, views[1]],
          [6, views[2]],
          [7, views[4]],
          [8, views[3]],
        ])
      }
      const zoom = Math.min(1, h / w) * 0.91
      device.queue.writeBuffer(
        uniform,
        0,
        new Float32Array([
          Math.cos(yaw),
          0,
          -Math.sin(yaw),
          zoom,
          0,
          1,
          0,
          0,
          Math.sin(yaw),
          0,
          Math.cos(yaw),
          0,
          Math.sin(angle),
          0.48,
          Math.cos(angle),
          mode === 'sss' ? radius : 0,
          w / h,
          h,
          Math.max(0, shadingModes.indexOf(mode)),
          warmth,
        ]),
      )
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: views.slice(0, 4).map(attachment),
        depthStencilAttachment: {
          view: views[5],
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard',
        },
      })
      pass.setPipeline(lighting)
      pass.setBindGroup(0, lightingGroup)
      pass.setVertexBuffer(0, vertices)
      pass.draw(count)
      pass.end()
      function post(pipeline, group, target) {
        const pass = encoder.beginRenderPass({ colorAttachments: [attachment(target)] })
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.draw(3)
        pass.end()
      }
      post(horizontal, horizontalGroup, views[4])
      post(composite, compositeGroup, context.getCurrentTexture().createView())
      device.queue.submit([encoder.finish()])
    }
    return { draw, dispose }
  } catch (e) {
    dispose()
    throw e
  }
}

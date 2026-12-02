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
  let disposed = false
  const dispose = () => {
    disposed = true
    for (const resource of [...owned, ...targets]) resource.destroy()
    device.destroy()
  }
  try {
    const format = navigator.gpu.getPreferredCanvasFormat()
    const context = canvas.getContext('webgpu')
    context.configure({ device, format, alphaMode: 'opaque' })
    const uniform = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    owned.push(uniform)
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
    function textureFromPixels(image, fallback, format) {
      const { width, height, pixels } = image ?? {
        width: 1,
        height: 1,
        pixels: new Uint8Array(fallback),
      }
      const texture = device.createTexture({
        size: [width, height],
        format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      })
      owned.push(texture)
      device.queue.writeTexture({ texture }, pixels, { bytesPerRow: width * 4 }, [width, height])
      return texture.createView()
    }

    function modelResources(model, ranges) {
      const vertices = device.createBuffer({
        size: model.vertices.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      })
      owned.push(vertices)
      device.queue.writeBuffer(vertices, 0, model.vertices)
      const groups = ranges.map(({ first, count, base, normal, tint, scan }) => {
        const settings = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })
        owned.push(settings)
        device.queue.writeBuffer(settings, 0, new Float32Array([...tint, scan ? 1 : 0]))
        const group = bind(lighting, [
          [0, buffer],
          [1, base],
          [2, normal],
          [3, sampler],
          [9, { buffer: settings }],
        ])
        return { first, count, group }
      })
      return { vertices, groups }
    }

    const [scan, base, normal] = await Promise.all([
      loadGLB(directory + 'LeePerrySmith.glb', { pack: false }),
      upload('Map-COL.jpg', 'rgba8unorm-srgb'),
      upload('Infinite-Level_02_Tangent_SmoothUV.jpg', 'rgba8unorm'),
    ])
    const models = new Map([
      [
        'scan',
        modelResources(scan, [
          {
            first: 0,
            count: scan.vertices.length / modelVertexFloats,
            base,
            normal,
            tint: [1, 1, 1],
            scan: true,
          },
        ]),
      ],
    ])
    let portraitLoad
    async function loadPortrait(url) {
      if (models.has('anime')) return
      portraitLoad ??= (async () => {
        const model = await loadGLB(url, { pack: false })
        if (disposed) return
        const slots = model.materials.map(() => [])
        const stride = modelVertexFloats * 3
        for (let i = 0; i < model.vertices.length; i += stride)
          slots[Math.max(0, model.vertices[i + 3] - 1)].push(i)
        const grouped = new Float32Array(model.vertices.length)
        const ranges = []
        let offset = 0
        for (const [slot, triangles] of slots.entries()) {
          if (!triangles.length) continue
          const first = offset / modelVertexFloats
          for (const start of triangles) {
            grouped.set(model.vertices.subarray(start, start + stride), offset)
            offset += stride
          }
          const material = model.materials[slot]
          ranges.push({
            first,
            count: triangles.length * 3,
            tint: material.baseColor.slice(0, 3),
            base: textureFromPixels(
              material.baseColorTexture,
              [255, 255, 255, 255],
              'rgba8unorm-srgb',
            ),
            normal: textureFromPixels(material.normalTexture, [128, 128, 255, 255], 'rgba8unorm'),
          })
        }
        models.set('anime', modelResources({ vertices: grouped }, ranges))
      })()
      try {
        await portraitLoad
      } catch (e) {
        portraitLoad = undefined
        throw e
      }
    }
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
    function draw({
      model = 'scan',
      yaw = 0.25,
      mode = 'sss',
      radius = 1,
      angle = 0.8,
      warmth = 0.85,
    } = {}) {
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
      const selected = models.get(model)
      if (!selected) return
      const portrait = model === 'anime'
      const zoom = Math.min(1, h / w) * (portrait ? 2.6 : 0.91)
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
          portrait ? -0.67 : 0,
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
      pass.setVertexBuffer(0, selected.vertices)
      for (const { group, first, count } of selected.groups) {
        pass.setBindGroup(0, group)
        pass.draw(count, 1, first)
      }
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
    return { draw, dispose, loadPortrait }
  } catch (e) {
    dispose()
    throw e
  }
}

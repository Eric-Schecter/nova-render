import { oceanGrid, oceanDetail } from './OceanGeometry.js'
import { OceanSurface, decodeOceanSamples, frameBytes, oceanCapabilities } from './OceanSurface.js'
import { mirrorOceanScene } from './OceanVessel.js'
export { oceanCapabilities }

const cache = new WeakMap()
function shaders(device, directory) {
  const url = directory.replace(/\/?$/, '/') + 'ocean.json'
  if (!cache.has(device)) cache.set(device, new Map())
  const entries = cache.get(device)
  if (!entries.has(url))
    entries.set(
      url,
      fetch(url)
        .then((r) => {
          if (!r.ok) throw Error('Missing precompiled ocean shader: ' + url)
          return r.json()
        })
        .catch((e) => {
          entries.delete(url)
          throw e
        }),
    )
  return entries.get(url)
}

function upload(device, data, usage, label) {
  const buffer = device.createBuffer({
    label,
    size: data.byteLength,
    usage: usage | GPUBufferUsage.COPY_DST,
  })
  device.queue.writeBuffer(buffer, 0, data)
  return buffer
}
function module(device, code, label) {
  return device.createShaderModule({ code, label: 'Ocean ' + label })
}
// Owns only water resources. No canvas, adapter request, command submission or
// present is needed when inserted into a caller's frame.
export function createOceanPass(device, { shaderDirectory = '/generated/', shader } = {}) {
  const surface = new OceanSurface()
  let disposed = false,
    gpu,
    grid,
    shadow,
    snapshot,
    mirror,
    profile,
    queryPipeline,
    pendingFrame
  const check = () => {
    if (disposed) throw Error('Ocean pass disposed')
  }
  const getCode = () => shader ?? shaders(device, shaderDirectory)
  function releaseMirror() {
    mirror?.color.destroy()
    mirror?.depth.destroy()
    mirror = null
  }
  function release() {
    releaseMirror()
    profile?.texture.destroy()
    profile = null
    pendingFrame = null
    grid?.vertices.destroy()
    grid?.indices.destroy()
    grid = null
    shadow?.destroy()
    shadow = null
    snapshot?.destroy()
    snapshot = null
    if (gpu) {
      for (const r of [
        gpu.constants,
        gpu.casterUniform,
        gpu.mirrorUniform,
        gpu.detail,
        gpu.blankCube,
        gpu.white,
        gpu.empty,
      ])
        r.destroy()
      gpu = null
    }
  }
  function allocate() {
    const visibility = GPUShaderStage.FRAGMENT
    const layout = device.createBindGroupLayout({
      label: 'Ocean surface',
      entries: [
        {
          binding: 0,
          visibility: visibility | GPUShaderStage.VERTEX,
          buffer: { minBindingSize: frameBytes },
        },
        { binding: 1, visibility, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility, texture: {} },
        { binding: 3, visibility, sampler: {} },
        { binding: 4, visibility, texture: { viewDimension: 'cube' } },
        { binding: 5, visibility, texture: { sampleType: 'depth' } },
        { binding: 6, visibility, sampler: { type: 'comparison' } },
        { binding: 9, visibility, texture: {} },
        { binding: 10, visibility, texture: { sampleType: 'unfilterable-float' } },
        { binding: 11, visibility, texture: {} },
      ],
    })
    const uniform = (label, size) =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    return {
      layout,
      plan: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      pipelines: new Map(),
      constants: uniform('Ocean frame', frameBytes),
      casterUniform: uniform('Ocean caster uniforms', 384),
      mirrorUniform: uniform('Ocean reflected camera', 384),
      empty: device.createTexture({
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      }),
      detail: oceanDetail(device),
      blankCube: device.createTexture({
        size: [1, 1, 6],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      }),
      white: device.createTexture({
        size: [1, 1],
        format: 'depth32float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      }),
      sampler: device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
      }),
      compare: device.createSampler({
        compare: 'less-equal',
        magFilter: 'linear',
        minFilter: 'linear',
      }),
    }
  }
  function pipeline(key, make) {
    const store = gpu.pipelines
    if (!store.has(key))
      store.set(
        key,
        device.createRenderPipelineAsync(make()).catch((e) => {
          store.delete(key)
          throw e
        }),
      )
    return store.get(key)
  }
  function prepareVessel(viewport, caster, reflected, hdr) {
    const chart = surface.vessel?.hullProfile
    if (
      profile &&
      (profile.pixels !== chart?.pixels ||
        profile.texture.width !== chart.width ||
        profile.texture.height !== chart.height)
    ) {
      profile.texture.destroy()
      profile = null
    }
    if (chart && !profile) {
      const { width, height, pixels } = chart
      const texture = device.createTexture({
        label: 'Hull breadth',
        size: [width, height],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      })
      device.queue.writeTexture({ texture }, pixels, { bytesPerRow: width }, [width, height])
      profile = { pixels, texture }
    }
    const width = Math.ceil(viewport.width / 3),
      height = Math.ceil(viewport.height / 3)
    if (mirror && (!reflected || mirror.color.width !== width || mirror.color.height !== height))
      releaseMirror()
    if (!reflected) return
    if (!mirror) {
      const target = (format) =>
        device.createTexture({
          label: 'Ocean mirror ' + format,
          size: [width, height],
          format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        })
      mirror = { color: target('rgba16float'), depth: target('depth32float') }
    }
    const scene = mirrorOceanScene(caster.uniform, surface.settings.seaLevel)
    // Match the ocean's radiometric output even for an app-owned HDR pass.
    scene[63] = +hdr
    device.queue.writeBuffer(gpu.mirrorUniform, 0, scene)
  }
  async function prepare(frame) {
    check()
    pendingFrame = null
    if (!surface.settings.enabled) return
    const { color, depth, resolveTarget, model, environmentTexture, sky = true } = frame
    const { width, height, sampleCount: count } = color
    if (
      ![1, 4].includes(count) ||
      !['depth24plus', 'depth32float'].includes(depth.format) ||
      depth.width !== width ||
      depth.height !== height ||
      depth.sampleCount !== count
    )
      throw Error('Ocean requires matching color and depth textures (1x or 4x)')
    const viewport = frame.viewport ?? { x: 0, y: 0, width, height }
    if (
      ![viewport.x, viewport.y, viewport.width, viewport.height].every(Number.isFinite) ||
      viewport.width <= 0 ||
      viewport.height <= 0 ||
      viewport.x < 0 ||
      viewport.y < 0 ||
      viewport.x + viewport.width > width ||
      viewport.y + viewport.height > height
    )
      throw Error('Ocean viewport must fit inside the targets')
    if (
      resolveTarget &&
      (count !== 4 ||
        resolveTarget.sampleCount !== 1 ||
        resolveTarget.format !== color.format ||
        resolveTarget.width !== width ||
        resolveTarget.height !== height)
    )
      throw Error('Ocean resolve target must match the multisampled color attachment')
    const sampled = frame.depthSource
    if (
      sampled &&
      (sampled === depth ||
        sampled.width !== width ||
        sampled.height !== height ||
        sampled.sampleCount !== 1 ||
        !(sampled.usage & GPUTextureUsage.TEXTURE_BINDING) ||
        !['depth32float', 'depth24plus', 'r32float'].includes(sampled.format))
    )
      throw Error(
        'Ocean needs a separate sampleable single-sample opaque depth snapshot of matching size',
      )
    const code = await getCode()
    check()
    if (!surface.settings.enabled) return
    gpu ??= allocate()
    const inputs = model?.oceanInputs()
    const env = environmentTexture ?? inputs?.environment
    const reflect =
      surface.settings.reflections &&
      surface.vessel?.reflection &&
      inputs?.caster?.reflectionPipeline
    const {
      uniform,
      matrix,
      extent,
      size,
      caster: casts,
    } = surface.frame(frame, viewport, env?.mipLevelCount, !!inputs?.caster, !!reflect)
    const caster = casts && inputs.caster
    const drawSky = sky && !inputs?.environment
    const copy =
      count === 1 && depth.format === 'depth32float' && depth.usage & GPUTextureUsage.COPY_SRC
    if (!sampled && !copy && !(depth.usage & GPUTextureUsage.TEXTURE_BINDING))
      throw Error('Ocean needs sampleable scene depth, depth32float COPY_SRC or depthSource')
    const stages = (pair, name, buffers = []) => ({
      vertex: { module: module(device, pair.vert, name + ' VS'), entryPoint: name + 'VS', buffers },
      fragment: {
        module: module(device, pair.frag, name + ' PS'),
        entryPoint: name + 'PS',
        targets: [{ format: color.format }],
      },
    })
    const surfacePipeline = (name, background) =>
      pipeline([name, count, color.format, depth.format].join('/'), () => ({
        label: name,
        layout: gpu.plan,
        ...stages(
          background ? code.sky : code.water,
          name,
          background
            ? []
            : [
                {
                  arrayStride: 12,
                  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
                },
              ],
        ),
        multisample: { count },
        depthStencil: {
          format: depth.format,
          depthWriteEnabled: !background,
          depthCompare: background ? 'equal' : 'less',
        },
      }))
    const [water, skyPipeline, mirrorPipeline, casterPipeline, depthPipeline] = await Promise.all([
      surfacePipeline('Ocean', false),
      drawSky && surfacePipeline('OceanSky', true),
      reflect && inputs.caster.reflectionPipeline(),
      caster &&
        pipeline('caster', () => ({
          label: 'Ocean caster',
          layout: device.createPipelineLayout({ bindGroupLayouts: [caster.layout] }),
          vertex: {
            module: module(device, code.caster.vert, 'caster VS'),
            entryPoint: 'OceanCasterVS',
          },
          fragment: {
            module: module(device, code.caster.frag, 'caster PS'),
            entryPoint: 'OceanCasterPS',
            targets: [],
          },
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
        })),
      !copy &&
        !sampled &&
        pipeline('depth' + count, () => {
          const resolve = stages(count === 4 ? code.multisampleDepth : code.depth, 'OceanDepth')
          resolve.fragment.targets = [{ format: 'r32float' }]
          return {
            layout: device.createPipelineLayout({
              bindGroupLayouts: [
                device.createBindGroupLayout({
                  entries: [
                    {
                      binding: 0,
                      visibility: GPUShaderStage.FRAGMENT,
                      texture: { sampleType: 'unfilterable-float', multisampled: count === 4 },
                    },
                  ],
                }),
              ],
            }),
            ...resolve,
          }
        }),
    ])
    check()
    if (!surface.settings.enabled || !gpu) return
    const s = surface.settings
    if (grid?.quality !== s.quality || grid.extent !== extent) {
      grid?.vertices.destroy()
      grid?.indices.destroy()
      const { vertices, indices } = oceanGrid(s.quality, extent)
      grid = {
        quality: s.quality,
        extent,
        count: indices.length,
        vertices: upload(device, vertices, GPUBufferUsage.VERTEX, 'Ocean rings'),
        indices: upload(device, indices, GPUBufferUsage.INDEX, 'Ocean indices'),
      }
    }
    if (shadow && (!caster || shadow.width !== size)) {
      shadow.destroy()
      shadow = null
    }
    if (caster && !shadow)
      shadow = device.createTexture({
        label: 'Ocean sun occlusion',
        size: [size, size],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
    const format = copy ? 'depth32float' : 'r32float'
    if (
      snapshot &&
      (sampled ||
        snapshot.width !== width ||
        snapshot.height !== height ||
        snapshot.format !== format)
    ) {
      snapshot.destroy()
      snapshot = null
    }
    if (!sampled && !snapshot)
      snapshot = device.createTexture({
        label: 'Ocean opaque depth',
        size: [width, height],
        format,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          (copy ? GPUTextureUsage.COPY_DST : GPUTextureUsage.RENDER_ATTACHMENT),
      })
    if (caster) {
      const scene = caster.uniform.slice()
      scene.set(matrix)
      device.queue.writeBuffer(gpu.casterUniform, 0, scene)
    }
    prepareVessel(viewport, inputs?.caster, mirrorPipeline, frame.hdr ?? true)
    device.queue.writeBuffer(gpu.constants, 0, uniform)
    const bindings = [
      { buffer: gpu.constants },
      (sampled || snapshot).createView(),
      gpu.detail.createView(),
      gpu.sampler,
      (env || gpu.blankCube).createView({ dimension: 'cube' }),
      (shadow || gpu.white).createView(),
      gpu.compare,
      (mirror?.color || gpu.empty).createView(),
      (mirror?.depth || gpu.white).createView(),
      (profile?.texture || gpu.empty).createView(),
    ]
    const bind = device.createBindGroup({
      layout: gpu.layout,
      // 7 and 8 belong to the wave-query kernel.
      entries: bindings.map((resource, index) => ({
        binding: index < 7 ? index : index + 2,
        resource,
      })),
    })
    pendingFrame = {
      reflected: mirrorPipeline && { pipeline: mirrorPipeline, caster: inputs.caster },
      water,
      bind,
      viewport,
      skyPipeline,
      caster,
      casterPipeline,
      depthPipeline,
      color,
      depth,
      resolveTarget,
      copy: copy && !sampled,
    }
  }
  function encode(encoder, timestamp = () => undefined) {
    check()
    if (!surface.settings.enabled) return
    if (!pendingFrame) throw Error('Call await ocean.prepare(frame) before encoding')
    const {
      reflected,
      water,
      bind,
      viewport,
      skyPipeline,
      caster,
      casterPipeline,
      depthPipeline,
      color,
      depth,
      resolveTarget,
      copy,
    } = pendingFrame
    pendingFrame = null
    if (caster) {
      const pass = encoder.beginRenderPass({
        label: 'Ocean shadow',
        timestampWrites: timestamp('ocean shadow'),
        colorAttachments: [],
        depthStencilAttachment: {
          view: shadow.createView(),
          depthLoadOp: 'clear',
          depthClearValue: 1,
          depthStoreOp: 'store',
        },
      })
      pass.setPipeline(casterPipeline)
      caster.draw(pass, gpu.casterUniform)
      pass.end()
    }
    if (reflected) {
      const pass = encoder.beginRenderPass({
        label: 'Ocean planar reflection',
        timestampWrites: timestamp('ocean reflection'),
        colorAttachments: [
          {
            view: mirror.color.createView(),
            loadOp: 'clear',
            clearValue: [0, 0, 0, 0],
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: mirror.depth.createView(),
          depthLoadOp: 'clear',
          depthClearValue: 1,
          depthStoreOp: 'store',
        },
      })
      pass.setPipeline(reflected.pipeline)
      reflected.caster.draw(pass, gpu.mirrorUniform)
      pass.end()
    }
    if (copy)
      encoder.copyTextureToTexture({ texture: depth }, { texture: snapshot }, [
        depth.width,
        depth.height,
      ])
    if (depthPipeline) {
      const pass = encoder.beginRenderPass({
        label: 'Ocean depth',
        timestampWrites: timestamp('ocean depth'),
        colorAttachments: [
          {
            view: snapshot.createView(),
            loadOp: 'clear',
            clearValue: [1, 0, 0, 1],
            storeOp: 'store',
          },
        ],
      })
      pass.setPipeline(depthPipeline)
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: depthPipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: depth.createView() }],
        }),
      )
      pass.draw(3)
      pass.end()
    }
    const pass = encoder.beginRenderPass({
      label: 'Ocean surface',
      timestampWrites: timestamp('ocean surface'),
      colorAttachments: [
        {
          view: color.createView(),
          resolveTarget: resolveTarget?.createView(),
          loadOp: 'load',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depth.createView(),
        depthLoadOp: 'load',
        depthStoreOp: 'store',
      },
    })
    pass.setViewport(viewport.x, viewport.y, viewport.width, viewport.height, 0, 1)
    pass.setBindGroup(0, bind)
    if (skyPipeline) {
      pass.setPipeline(skyPipeline)
      pass.draw(3)
    }
    pass.setPipeline(water)
    pass.setVertexBuffer(0, grid.vertices)
    pass.setIndexBuffer(grid.indices, 'uint32')
    pass.drawIndexed(grid.count)
    pass.end()
  }
  async function sampleOceanGPU(positions) {
    check()
    const query = surface.query(
      positions,
      Math.min(
        device.limits.maxStorageBufferBindingSize / 48,
        device.limits.maxComputeWorkgroupsPerDimension * 64,
      ),
    )
    if (!query) return []
    const { args, points, count } = query
    const code = await getCode()
    check()
    const pipeline = await (queryPipeline ??= device.createComputePipelineAsync({
      layout: 'auto',
      compute: { module: module(device, code.query, 'query'), entryPoint: 'OceanQueryCS' },
    }))
    check()
    const size = count * 48
    const uniforms = upload(device, args, GPUBufferUsage.UNIFORM, 'Ocean probe settings')
    const input = upload(device, points, GPUBufferUsage.STORAGE, 'Ocean probe positions')
    const output = device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    })
    const read = device.createBuffer({
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
    try {
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [uniforms, input, output].map((buffer, i) => ({
            binding: [0, 7, 8][i],
            resource: { buffer },
          })),
        }),
      )
      pass.dispatchWorkgroups(Math.ceil(count / 64))
      pass.end()
      encoder.copyBufferToBuffer(output, 0, read, 0, size)
      device.queue.submit([encoder.finish()])
      await read.mapAsync(GPUMapMode.READ)
      const data = new Float32Array(read.getMappedRange())
      return decodeOceanSamples(data)
    } finally {
      for (const b of [uniforms, input, output, read]) b.destroy()
    }
  }
  return {
    setOcean(value) {
      check()
      surface.setOcean(value)
      if (!surface.settings.enabled) release()
    },
    setOceanVessel(value) {
      check()
      surface.setOceanVessel(value)
    },
    setOceanDisturbances(values) {
      check()
      surface.setOceanDisturbances(values)
    },
    setOceanTime(value) {
      check()
      surface.setOceanTime(value)
    },
    get enabled() {
      return surface.settings.enabled
    },
    getOceanSettings() {
      check()
      return structuredClone(surface.settings)
    },
    getOceanCapabilities: oceanCapabilities,
    sampleOcean(x, z) {
      check()
      return surface.sampleOcean(x, z)
    },
    sampleOceanBatch(positions) {
      check()
      return surface.sampleOceanBatch(positions)
    },
    sampleOceanGPU,
    prepare,
    encode,
    async render(encoder, frame) {
      await prepare(frame)
      encode(encoder)
    },
    dispose() {
      if (!disposed) {
        disposed = true
        release()
        queryPipeline = null
      }
    },
  }
}

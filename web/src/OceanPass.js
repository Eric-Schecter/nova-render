import { cameraBasis } from './Camera.js'
import { defaultDirectionalLight, copyDirectionalLight } from './Lighting.js'
import { defaultEnvironment } from './EnvironmentData.js'
import { oceanGrid, oceanQuality, oceanDetail } from './OceanGeometry.js'
import {
  defaultOceanSettings,
  copyOceanSettings,
  buildOceanWaves,
  translateOceanWaves,
  sampleOceanAt,
  sampleOceanBatchAt,
} from './OceanWaves.js'

const frameBytes = 33 * 16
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

export function oceanCapabilities() {
  return {
    supported: true,
    backend: 'webgpu',
    quality: Object.keys(oceanQuality),
    maxWaves: 8,
    modes: ['raster', 'hybrid'],
    displacement: 'gerstner',
    directionalShadows: true,
    environment: true,
    reflections: 'environment',
    depthFormats: ['depth32float', 'depth24plus'],
    sampleCounts: [1, 4],
    gpuQueries: true,
    underwater: false,
    refraction: false,
    screenSpaceReflections: false,
    wakes: false,
  }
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
const unit = (a) => a.map((x) => x / Math.hypot(...a))
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
function projection(c, forward, L, level, size) {
  // Sun-aligned orthographic box, snapped in light space for stable penumbrae.
  const r = Math.max(38, Math.min(240, Math.abs(c.position[1] - level) * 2.2 + 30))
  const [x, y, z] = L,
    right = unit(Math.abs(y) > 0.99 ? [0, z, -y] : [z, 0, -x])
  const up = [y * right[2] - z * right[1], z * right[0] - x * right[2], x * right[1] - y * right[0]]
  const focus = [
    c.position[0] + forward[0] * r * 0.59,
    level,
    c.position[2] + forward[2] * r * 0.59,
  ]
  const step = (2 * r) / size
  const rows = [right, up, L].map((v, j) => {
    const scale = j === 2 ? -0.25 / r : 1 / r
    const center = dot(focus, v)
    return [
      ...v.map((n) => n * scale),
      (j === 2 ? 0.5 : 0) - scale * (j === 2 ? center : Math.round(center / step) * step),
    ]
  })
  const matrix = new Float32Array(16)
  for (let j = 0; j < 3; ++j) for (let k = 0; k < 4; ++k) matrix[k * 4 + j] = rows[j][k]
  matrix[15] = 1
  for (const row of rows) row[3] += dot(row, c.position)
  return { matrix, rows, r }
}

// Owns only water resources. No canvas, adapter request, command submission or
// present is needed when inserted into a caller's frame.
export function createOceanPass(device, { shaderDirectory = '/generated/' } = {}) {
  let settings = defaultOceanSettings(),
    time = 0,
    waves = buildOceanWaves(settings, 0)
  let disposed = false,
    gpu,
    grid,
    shadow,
    snapshot,
    queryPipeline,
    pendingFrame
  const check = () => {
    if (disposed) throw Error('Ocean pass disposed')
  }
  const getCode = () => shaders(device, shaderDirectory)
  function release() {
    pendingFrame = null
    grid?.vertices.destroy()
    grid?.indices.destroy()
    grid = null
    shadow?.destroy()
    shadow = null
    snapshot?.destroy()
    snapshot = null
    if (gpu) {
      for (const r of [gpu.constants, gpu.casterUniform, gpu.detail, gpu.blankCube, gpu.white])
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
  async function prepare(frame) {
    check()
    pendingFrame = null
    if (!settings.enabled) return
    const {
      color,
      depth,
      resolveTarget,
      model,
      environmentTexture,
      environment = defaultEnvironment(),
      hdr = true,
      sky = true,
      shadows = {},
    } = frame
    const { c, right, up, forward } = cameraBasis(frame.camera)
    const light = copyDirectionalLight(frame.light ?? defaultDirectionalLight())
    const L = unit(light.direction)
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
    if (!settings.enabled) return
    gpu ??= allocate()
    const inputs = model?.oceanInputs()
    const env = environmentTexture ?? inputs?.environment
    const receiveShadows = settings.receiveShadows ?? shadows.enabled
    const caster =
      receiveShadows &&
      frame.light?.castShadow !== false &&
      light.intensity > 0 &&
      L[1] > 0.001 &&
      inputs?.caster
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
    const surface = (name, background) =>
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
    const [water, skyPipeline, casterPipeline, depthPipeline] = await Promise.all([
      surface('Ocean', false),
      drawSky && surface('OceanSky', true),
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
    if (!settings.enabled || !gpu) return
    const s = settings
    const half =
      c.projection === 'orthographic'
        ? c.orthographicHeight / 2
        : Math.tan((c.verticalFov * Math.PI) / 360)
    const tanX = (half * viewport.width) / viewport.height
    const frustumRadius =
      c.projection === 'orthographic'
        ? Math.hypot(c.farPlane, tanX, half)
        : c.farPlane * Math.hypot(1, tanX, half)
    const extent = Math.max(64, 2 ** Math.ceil(Math.log2(frustumRadius + 1)))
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
    const size = oceanQuality[s.quality][2]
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
    const { matrix, rows, r } = projection(c, forward, L, s.seaLevel, size)
    if (caster) {
      const scene = caster.uniform.slice()
      scene.set(matrix)
      device.queue.writeBuffer(gpu.casterUniform, 0, scene)
    }
    const angle = ((environment.rotation ?? 0) * Math.PI) / 180
    // Scale foam down for small models. Reduce the three UV origins independently
    // so detail remains world-locked even after sailing far from the origin.
    const scale = Math.max(0.05, Math.min(1, s.waveLength / 12))
    const [wx, wz] = s.windDirection
    const u = ((wx * c.position[0] + wz * c.position[2]) * 0.071) / scale
    const v = ((wx * c.position[2] - wz * c.position[0]) * 0.071) / scale
    const t = (time * s.waveSpeed) % 1000
    const uniform = new Float32Array(frameBytes / 4)
    uniform.set(translateOceanWaves(waves, c.position[0], c.position[2]))
    uniform.set(
      [
        ...right,
        tanX,
        ...up,
        half,
        ...forward,
        s.seaLevel - c.position[1],
        c.nearPlane,
        c.farPlane,
        +(c.projection === 'orthographic'),
        c.exposure,
        ...L,
        light.intensity,
        ...light.color,
        (shadows.bias ?? 0.002) / (4 * r),
        ...s.deepColor,
        +s.reflections,
        ...s.shallowColor,
        +s.sunGlitter,
        ...s.absorption,
        caster ? Math.max(0.01, shadows.softness ?? 1) / size : 0,
        ...s.fogColor,
        +hdr,
        ...s.windDirection,
        scale,
        Math.min(0.6, Math.sqrt(s.windSpeed) * 0.078),
        Math.sin(angle),
        Math.cos(angle),
        env ? (environment.intensity ?? 1) : -1,
        env ? env.mipLevelCount - 1 : 0,
        (v * 5.07 + t * 0.016) % 1,
        (u * 5.07 - t * 0.067) % 1,
        +s.foam,
        0.00145,
        ...rows.flat(),
        (u - 0.031 * t) % 1,
        (v + 0.008 * t) % 1,
        ((0.79 * u + 0.61 * v) * 2.37 - t * 0.05) % 1,
        ((0.79 * v - 0.61 * u) * 2.37 - t * 0.027) % 1,
      ],
      64,
    )
    device.queue.writeBuffer(gpu.constants, 0, uniform)
    const bindings = [
      { buffer: gpu.constants },
      (sampled || snapshot).createView(),
      gpu.detail.createView(),
      gpu.sampler,
      (env || gpu.blankCube).createView({ dimension: 'cube' }),
      (shadow || gpu.white).createView(),
      gpu.compare,
    ]
    const bind = device.createBindGroup({
      layout: gpu.layout,
      entries: bindings.map((resource, binding) => ({ binding, resource })),
    })
    pendingFrame = {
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
    if (!settings.enabled) return
    if (!pendingFrame) throw Error('Call await ocean.prepare(frame) before encoding')
    const {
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
    if (
      !Array.isArray(positions) ||
      positions.some((p) => p?.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
    )
      throw Error('Expected finite [x,z] positions')
    if (!positions.length) return []
    if (
      positions.length >
      Math.min(
        device.limits.maxStorageBufferBindingSize / 48,
        device.limits.maxComputeWorkgroupsPerDimension * 64,
      )
    )
      throw Error('Ocean sample batch exceeds device limits')
    const args = new Float32Array(frameBytes / 4)
    // Match the camera-relative vertex path for a vessel far from the origin.
    const [x, z] = positions[0]
    args.set(translateOceanWaves(waves, x, z))
    args.set([positions.length, settings.seaLevel], 64)
    const points = Float32Array.from(positions.flatMap((p) => [p[0] - x, p[1] - z]))
    const code = await getCode()
    check()
    const pipeline = await (queryPipeline ??= device.createComputePipelineAsync({
      layout: 'auto',
      compute: { module: module(device, code.query, 'query'), entryPoint: 'OceanQueryCS' },
    }))
    check()
    const size = positions.length * 48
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
      pass.dispatchWorkgroups(Math.ceil(positions.length / 64))
      pass.end()
      encoder.copyBufferToBuffer(output, 0, read, 0, size)
      device.queue.submit([encoder.finish()])
      await read.mapAsync(GPUMapMode.READ)
      const data = new Float32Array(read.getMappedRange())
      return positions.map((_, i) => {
        const vec = (k) => Array.from(data.subarray(12 * i + k, 12 * i + k + 3))
        return { height: data[12 * i + 3], normal: vec(4), velocity: vec(8), displacement: vec(0) }
      })
    } finally {
      for (const b of [uniforms, input, output, read]) b.destroy()
    }
  }
  return {
    setOcean(value) {
      check()
      const next = copyOceanSettings(value, settings)
      waves = buildOceanWaves(next, time)
      settings = next
      if (!next.enabled) release()
    },
    setOceanTime(value) {
      check()
      waves = buildOceanWaves(settings, value)
      time = value
    },
    get enabled() {
      return settings.enabled
    },
    getOceanSettings() {
      check()
      return structuredClone(settings)
    },
    getOceanCapabilities: oceanCapabilities,
    sampleOcean(x, z) {
      check()
      return sampleOceanAt(waves, settings.seaLevel, x, z)
    },
    sampleOceanBatch(positions) {
      check()
      return sampleOceanBatchAt(waves, settings.seaLevel, positions)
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

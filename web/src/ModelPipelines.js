import { canUseHalfReflections } from './RasterPipeline.js'

export const modelTextureBinding = (i) => (i < 5 ? i + 2 : i + 23)
export const gBufferBindings = [17, 18, 19, 20, 21, 22, 23, 24, 31, 33, 34]
export const halfGBufferBindings = [...gBufferBindings, 32]

// The preview and the full scene can use different model views. Share only
// fixed raster passes, with one compatible entry per pass and device.
const rasterPipelines = new WeakMap()
const rasterSources = new WeakMap()

// Snapshot only builds already submitted on this device. No network requests
// or future warm-ups can extend the lifetime of a finished import.
export function afterRasterBuilds(device, callback) {
  const entries = rasterPipelines.get(device)
  if (!entries?.size) return callback()
  void Promise.allSettled(Array.from(entries.values(), (entry) => entry.pending)).then(callback)
}

// These layouts depend on the texture binding count, never on the bound
// textures, mesh buffers or viewport size. The same descriptors serve both
// explicit warm-up and the normal on-demand draw.
export function createModelPipelines(device, textureCount, shaderURL, hasSheen, shaderAssets) {
  // A renderer owns one device and shader directory. Keep only the fixed
  // preview passes across view changes, including their in-flight fetches.
  const localSources = new Map()
  function aaShader(name, shared = false) {
    // Bundled programs belong to this caller, never to the device URL cache.
    if (shaderAssets && Object.hasOwn(shaderAssets, name)) return Promise.resolve(shaderAssets[name])
    const path = shaderURL.slice(0, shaderURL.lastIndexOf('/') + 1) + name + '.json'
    if (shared && !rasterSources.has(device)) rasterSources.set(device, new Map())
    const sources = shared ? rasterSources.get(device) : localSources
    if (!sources.has(path)) {
      sources.set(
        path,
        fetch(path)
          .then((response) => {
            if (!response.ok) throw Error('Missing raster shader ' + name)
            return response.json().then(({ vert, frag, directionalFrag }) => ({ vert, frag, directionalFrag }))
          })
          .catch((error) => {
            sources.delete(path)
            throw error
          }),
      )
    }
    return sources.get(path)
  }
  const layout = device.createBindGroupLayout({
    entries: [
      {
        binding: 15,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', minBindingSize: 384 },
      },
      { binding: 16, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', minBindingSize: 384 },
      },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ...Array.from({ length: textureCount }, (_, i) => ({
        binding: modelTextureBinding(i),
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float' },
      })),
      { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      {
        binding: 8,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float', viewDimension: 'cube' },
      },
      {
        binding: 9,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float', viewDimension: 'cube' },
      },
      { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 11, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 12, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      {
        binding: 14,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'read-only-storage' },
      },
    ],
  })
  const makeGBufferLayout = (bindings) =>
    device.createBindGroupLayout({
      entries: bindings.map((binding) => ({
        binding,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float' },
      })),
    })
  const gBufferLayout = makeGBufferLayout(gBufferBindings)
  const opaqueColorLayout = makeGBufferLayout([17])
  const halfGBufferLayout = canUseHalfReflections(device.limits)
    ? makeGBufferLayout(halfGBufferBindings)
    : null
  const probeLayout = device.createBindGroupLayout({
    entries: [
      { binding: 25, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 26, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
    ],
  })
  async function pipelineFor(
    shader,
    sky = false,
    samples = 1,
    motion = false,
    aa = false,
    gbuffer = false,
    deferred = false,
    oit = false,
    hybridShadow = false,
    probe = false,
    halfReflection = false,
    halfCombine = false,
    noDepth = false,
  ) {
    const vertex = device.createShaderModule({ code: shader.vert }),
      fragment = device.createShaderModule({ code: shader.frag })
    const surfaceLayout = halfCombine ? halfGBufferLayout : gBufferLayout
    // Submit both modules and the pipeline together. Only a failed build
    // needs the extra round trip for source diagnostics.
    return device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({
        bindGroupLayouts: probe
          ? [layout, surfaceLayout, probeLayout]
          : deferred || hybridShadow || halfReflection
            ? [layout, surfaceLayout]
            : oit
              ? [layout, opaqueColorLayout]
              : [layout],
      }),
      vertex: {
        module: vertex,
        entryPoint:
          deferred || hybridShadow || halfReflection
            ? 'SkyVSMain'
            : motion
              ? sky
                ? 'SkyVSMain'
                : 'MotionVSMain'
              : sky
                ? 'SkyVSMain'
                : 'VSMain',
      },
      fragment: {
        module: fragment,
        entryPoint: halfReflection
          ? halfReflection === 'ao'
            ? 'HybridAOPSMain'
            : 'HybridReflectionPSMain'
          : hybridShadow
            ? 'HybridShadowPSMain'
            : oit
              ? 'OITPSMain'
              : deferred
                ? 'DeferredPSMain'
                : gbuffer
                  ? 'GBufferPSMain'
                  : motion
                    ? sky
                      ? 'SkyMotionPSMain'
                      : 'MotionPSMain'
                    : sky
                      ? 'SkyPSMain'
                      : 'PSMain',
        targets: Array.from({ length: oit ? 2 : gbuffer ? 7 : hybridShadow ? 4 : 1 }, (_, i) => ({
          ...(oit
            ? {
                blend:
                  i === 0
                    ? {
                        color: { srcFactor: 'one', dstFactor: 'one' },
                        alpha: { srcFactor: 'one', dstFactor: 'one' },
                      }
                    : {
                        color: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' },
                        alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' },
                      },
              }
            : {}),
          format: aa ? 'rgba16float' : navigator.gpu.getPreferredCanvasFormat(),
        })),
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      multisample: { count: samples },
      ...(halfReflection || noDepth
        ? {}
        : {
            depthStencil: {
              format: 'depth32float',
              depthWriteEnabled: !sky && !deferred && !oit && !hybridShadow,
              depthCompare:
                sky || deferred || hybridShadow ? 'always' : oit ? 'less-equal' : 'less',
            },
          }),
    }).catch(async (error) => {
      const diagnostics = await Promise.all([vertex.getCompilationInfo(), fragment.getCompilationInfo()])
      const errors = diagnostics.flatMap((info) => info.messages.filter((m) => m.type === 'error'))
      if (errors.length) throw Error(errors.map((e) => e.message).join('\n'), { cause: error })
      throw error
    })
  }
  function sharedPipeline(key, source, ...options) {
    let entries = rasterPipelines.get(device)
    if (!entries) {
      entries = new Map()
      rasterPipelines.set(device, entries)
    }
    // Only the material texture count varies in these explicit layouts.
    const entry = entries.get(key)
    if (entry && entry.textureCount === textureCount &&
        entry.vert === source.vert && entry.frag === source.frag) return entry.pending
    const pending = pipelineFor(source, ...options)
    entries.set(key, { vert: source.vert, frag: source.frag, textureCount, pending })
    pending.catch(() => {
      if (entries.get(key)?.pending === pending) entries.delete(key)
    })
    return pending
  }

  // A disabled local light contributes no records. Keep the two cache
  // slots distinct so an in-flight grid warm-up cannot overwrite a live pass.
  function rasterKey(key, lights) {
    const local = lights?.some((light) => light.enabled && light.type !== 'directional')
    return hasSheen || local || key === 'gbuffer' ? key : key + 'Directional'
  }

  async function rasterPass(key, lights) {
    const slot = rasterKey(key, lights)
    const variant = async (name) => {
      const shader = await aaShader(hasSheen ? name : name + '-no-sheen', true)
      // Existing shader bundles have only the all-light fragment program.
      return slot !== key && shader.directionalFrag
        ? { vert: shader.vert, frag: shader.directionalFrag }
        : shader
    }
    switch (key) {
      case 'model1':
      case 'model4':
        return sharedPipeline(slot, await variant('model-aa'), false, key === 'model4' ? 4 : 1, false, true)
      case 'gbuffer':
        return sharedPipeline(key, await aaShader('model-gbuffer', true), false, 1, false, true, true)
      case 'rasterDeferred':
        return sharedPipeline(slot, await variant('model-deferred-raster'),
          false, 1, false, true, false, true)
      case 'oit':
        return sharedPipeline(slot, await variant('model-oit'),
          false, 1, false, true, false, false, true)
      default:
        throw Error('Unknown model raster pass: ' + key)
    }
  }
  return {
    layout, gBufferLayout, opaqueColorLayout, halfGBufferLayout, probeLayout,
    pipelineFor, sharedPipeline, aaShader, rasterPass, rasterKey,
  }
}

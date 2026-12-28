import { defaultHybrid, copyHybrid, hybridCapabilities } from './Hybrid.js'
import {
  defaultRasterSettings,
  copyRasterSettings,
  rasterCapabilities,
  canUseDeferred,
  canUseHalfReflections,
  halfReflectionTextureLimit,
  deferredLimits,
  gBufferViews,
} from './RasterPipeline.js'
export { modelRasterPipelines, gBufferViews } from './RasterPipeline.js'
import { copyFog, copyShadows } from './Atmosphere.js'
import { materialTextureKeys, packMaterials, validateMaterial, materialCapabilities } from './MaterialData.js'
export { loadMaterialImage, toonPreset } from './MaterialData.js'
import {
  cameraBasis,
  copyViewCamera,
  cameraFromOrbit,
  copyViewport,
  resolveViewport,
} from './Camera.js'
import { createViewportSurface } from './ViewportSurface.js'
export { cameraFromOrbit } from './Camera.js'
import { defaultPostProcessing, copyPostProcessing } from './PostProcessing.js'
import { createAntiAliasingView } from './AntiAliasingView.js'
import { defaultAmbientOcclusion, copyAmbientOcclusion } from './AmbientOcclusion.js'
import { defaultPathTracing, validatePathTracing } from './PathView.js'
import { defaultEnvironment, copyEnvironment, loadEnvironmentFile } from './EnvironmentData.js'
import { attachParameterPanel } from './ParameterPanel.js'
import { defaultDirectionalLight, copyDirectionalLight, copySceneLights } from './Lighting.js'
import { attachOrbitControls } from './OrbitControls.js'
import { afterRasterBuilds, createModelPipelines } from './ModelPipelines.js'
import { createModelView } from './ModelView.js'
import { SceneData } from './SceneData.js'
import { validateCamera, emptyModelData } from './ModelData.js'
import { createOceanPass } from './OceanPass.js'
import { copyClearColor, resizeCanvas, triangleStages, validateRenderScale } from './RendererCommon.js'
export { attachOrbitControls, createOceanPass, createModelView, createModelPipelines }
// Bind the canvas only after adapter and device negotiation. Once a canvas
// has a context, a different API needs a fresh canvas.
export async function createRenderer({
  canvas, shaderDirectory = '/generated/', gpuTiming = false, powerPreference, deferredDisplay,
  backend = 'auto',
}) {
  if (!['auto', 'webgpu', 'webgl2'].includes(backend))
    throw Error('Invalid backend. Expected auto, webgpu or webgl2.')
  if (!canvas?.getContext) throw Error('A canvas is required')
  if (powerPreference !== undefined && !['high-performance', 'low-power'].includes(powerPreference))
    throw Error('Invalid GPU power preference')
  let gpuFailure
  if (backend !== 'webgl2') {
    let gpu
    try {
      gpu = await openWebGPU(canvas, gpuTiming, powerPreference)
    } catch (error) {
      if (backend === 'webgpu') throw error
      gpuFailure = error
    }
    if (gpu) return new Renderer(canvas, gpu.device, gpu.context, shaderDirectory, gpuTiming, deferredDisplay)
  }
  const { createWebGL2Renderer } = await import('./WebGL2Renderer.js')
  try {
    return createWebGL2Renderer(canvas, powerPreference, gpuFailure?.message)
  } catch (error) {
    if (!gpuFailure) throw error
    throw new AggregateError([gpuFailure, error],
      `WebGPU initialization failed (${gpuFailure.message}). WebGL 2 initialization failed (${error.message}).`)
  }
}

async function openWebGPU(canvas, gpuTiming, powerPreference) {
  if (!navigator.gpu)
    throw Error('WebGPU is unavailable. Use a supported browser over HTTPS or localhost.')
  const adapter = await navigator.gpu.requestAdapter(powerPreference ? { powerPreference } : undefined)
  if (!adapter) throw Error('No WebGPU adapter available')
  const requiredLimits = canUseDeferred(adapter.limits) ? { ...deferredLimits } : {}
  if (canUseHalfReflections(adapter.limits))
    requiredLimits.maxSampledTexturesPerShaderStage = halfReflectionTextureLimit
  // Point and line raster expansion can exceed the default WebGPU storage limit.
  for (const limit of ['maxBufferSize', 'maxStorageBufferBindingSize'])
    requiredLimits[limit] = Math.min(adapter.limits[limit], 512 * 1024 * 1024)
  const device = await adapter.requestDevice({ requiredLimits, requiredFeatures: gpuTiming && adapter.features.has('timestamp-query') ? ['timestamp-query'] : [] })
  try {
    const context = canvas.getContext('webgpu')
    if (!context) throw Error('Cannot create a WebGPU canvas context')
    return { device, context }
  } catch (error) {
    device.destroy()
    throw error
  }
}
class Renderer {
  #canvas
  #device
  #context
  #outputContext
  #surface
  #surfaceFrame = false
  #sceneCanvas = { width: 1, height: 1 }
  #viewCamera
  #viewport = null
  #renderScale = 1
  #pipeline
  #triangleShader
  #triangleAA = {}
  #aaView
  #ocean
  #hybrid = defaultHybrid()
  getHybrid() {
    this.#check()
    return copyHybrid(this.#hybrid)
  }
  getHybridHistoryFrames() {
    this.#check()
    return this.#renderMode === 'hybrid' &&
      this.#hasHybridTemporalHistory() &&
      this.#hybrid.view === 'final' &&
      this.#rasterSettings.view === 'final'
      ? this.#aaView?.getHistoryFrames() || 0
      : 0
  }
  resetHybridHistory() {
    this.#check()
    this.#resetAA()
    this.#continuePathTracing()
  }
  setHybrid(value) {
    this.#check()
    const next = copyHybrid({ ...this.#hybrid, ...value })
    if (next.halfResolutionReflections && !canUseHalfReflections(this.#device.limits))
      throw Error('Half-resolution Hybrid reflections require 21 sampled textures per shader stage')
    this.#hybrid = next
    this.#resetAA()
    this.#continuePathTracing()
    this.#parameterPanel?.refresh()
  }
  getHybridCapabilities() {
    this.#check()
    const caps = hybridCapabilities(!!this.#model?.skinned)
    caps.halfResolutionReflections = caps.supported && canUseHalfReflections(this.#device.limits)
    caps.sparseShadowFallback = caps.supported && canUseDeferred(this.#device.limits)
    return canUseDeferred(this.#device.limits)
      ? caps
      : {
          ...caps,
          supported: false,
          reason: `Hybrid requires ${deferredLimits.maxColorAttachmentBytesPerSample} color bytes per sample and ${deferredLimits.maxSampledTexturesPerShaderStage} sampled textures per shader stage.`,
        }
  }
  #sceneOutlines = null
  #hasSceneOutlines() {
    return !!this.#sceneModel && !!this.#sceneOutlines
  }
  #rasterSettings = defaultRasterSettings()
  getRasterSettings() {
    this.#check()
    return { ...this.#rasterSettings }
  }
  getRasterCapabilities() {
    this.#check()
    return {
      ...rasterCapabilities(canUseDeferred(this.#device.limits)),
      materialDeferredRequired: this.#requiresDeferredMaterialPass(),
    }
  }
  setRasterSettings(value) {
    this.#check()
    const next = copyRasterSettings({ ...this.#rasterSettings, ...value })
    if (next.pipeline === 'deferred' && !canUseDeferred(this.#device.limits))
      throw Error(
        `Deferred requires ${deferredLimits.maxColorAttachmentBytesPerSample} color bytes per sample and ${deferredLimits.maxSampledTexturesPerShaderStage} sampled textures per shader stage`,
      )
    if (this.#renderMode === 'hybrid' && next.pipeline !== 'deferred')
      throw Error('Hybrid requires Deferred raster visibility')
    if (next.pipeline === 'deferred' && this.#aaSettings.method === 'msaa')
      throw Error('Deferred MSAA is not supported')
    if (next.pipeline === 'deferred' && this.#aoSettings.enabled)
      throw Error('Deferred cannot use the separate BVH AO preview path')
    this.#rasterSettings = next
    this.#resetAA()
    this.#parameterPanel?.refresh()
  }
  #frameId = 0
  #timedFrame = null
  getRasterPassTiming() {
    if (!this.#timedFrame) return null
    const timing = this.#aaView?.getPassTiming()
    return timing ? { ...timing, ...structuredClone(this.#timedFrame) } : null
  }
  getMaterialCapabilities() {
    this.#check()
    return materialCapabilities()
  }
  #hasRasterTransparency(data = this.#model?.data) {
    return !!data?.hasTransmission || !!data?.materials?.some((m) => m.alphaMode === 'BLEND')
  }
  #hasAlpha(data = this.#model?.data) {
    return data?.materials?.some((m) => (m.alphaMode || 'OPAQUE') !== 'OPAQUE') || false
  }
  #validateMaterials(data) {
    if (this.#renderMode === 'hybrid' && data.animation)
      throw Error('Hybrid currently requires static geometry')
    if (this.#hasAlpha(data) && (this.#renderMode === 'ray-tracing' || this.#aoSettings.enabled))
      throw Error('Alpha materials currently require raster rendering')
    if (
      this.#hasRasterTransparency(data) &&
      (['msaa', 'taa'].includes(this.#aaSettings.method) || this.#aaSettings.split)
    )
      throw Error('Raster transparency does not support MSAA, TAA or AA split')
  }
  #postSettings = defaultPostProcessing()
  #postRemaining = 0
  getPostProcessing() {
    this.#check()
    return { ...this.#postSettings }
  }
  setPostProcessing(value) {
    this.#check()
    const next = copyPostProcessing({ ...this.#postSettings, ...value })
    if (next.enabled !== this.#postSettings.enabled) this.#resetAA()
    this.#postSettings = next
    this.#aaView?.setPostProcessing(next)
    this.#postRemaining = next.enabled && next.autoExposure ? 480 : 0
  }
  #aaRemaining = 0
  #aaSettings = { method: 'off', historyWeight: 0.9, zoom: 1, split: false, textureFiltering: true }
  #resetAA() {
    this.#aaView?.resetHistory()
    this.#aaRemaining = this.#hybrid.probeGI ? 52 : 32
    if (this.#postSettings.enabled && this.#postSettings.autoExposure) this.#postRemaining = 480
  }
  #probesActive() {
    return (
      this.#renderMode === 'hybrid' &&
      this.#hybrid.probeGI &&
      this.#hybrid.view === 'final' &&
      this.#rasterSettings.view === 'final' &&
      this.#aaRemaining > 0
    )
  }
  #hasHybridTemporalHistory() {
    const h = this.#hybrid
    return (
      h.temporalReconstruction ||
      (h.ambientOcclusion && h.halfResolutionAO) ||
      (h.shadows && h.shadowTemporalReconstruction) ||
      (h.reflections &&
        h.halfResolutionReflections &&
        h.reflectionDenoising &&
        h.reflectionHitReprojection)
    )
  }
  #taaActive() {
    return (
      (this.#renderMode === 'raster' ||
        (this.#renderMode === 'hybrid' &&
          this.#hasHybridTemporalHistory() &&
          this.#hybrid.view === 'final')) &&
      !this.#aoSettings.enabled &&
      this.#rasterSettings.view === 'final' &&
      (this.#aaSettings.method === 'taa' || this.#renderMode === 'hybrid') &&
      this.#aaRemaining > 0
    )
  }
  getAntiAliasing() {
    this.#check()
    return { ...this.#aaSettings }
  }
  getAntiAliasingHistoryFrames() {
    return this.#aaSettings.method === 'taa' && this.#rasterSettings.view === 'final'
      ? this.#aaView?.getHistoryFrames() || 0
      : 0
  }
  setAntiAliasing(value) {
    this.#check()
    const next = { ...this.#aaSettings, ...value }
    if (this.#renderMode === 'hybrid' && (['msaa', 'taa'].includes(next.method) || next.split))
      throw Error('Hybrid supports Off/FXAA/SMAA/SSAA without AA split')
    if (
      !['off', 'fxaa', 'smaa', 'msaa', 'ssaa', 'taa'].includes(next.method) ||
      !Number.isFinite(next.historyWeight) ||
      next.historyWeight < 0 ||
      next.historyWeight > 0.98 ||
      !Number.isFinite(next.zoom) ||
      next.zoom < 1 ||
      next.zoom > 8 ||
      typeof next.split !== 'boolean' ||
      typeof next.textureFiltering !== 'boolean'
    )
      throw Error('Invalid AA settings')
    if (this.#ocean.enabled && next.split) throw Error('Ocean does not support AA split')
    if (this.#viewportGrid.enabled && (next.method === 'msaa' || next.split))
      throw Error('Viewport grid does not support MSAA or AA split')
    if (this.#rasterSettings.pipeline === 'deferred' && next.method === 'msaa')
      throw Error('Deferred MSAA is not supported')
    if (this.#hasRasterTransparency() && (['msaa', 'taa'].includes(next.method) || next.split))
      throw Error('Raster transparency does not support MSAA, TAA or AA split')
    this.#aaSettings = next
    this.#aaView?.setAntiAliasing(next)
    this.#resetAA()
    this.#parameterPanel?.refresh()
  }
  #requiresDeferredMaterialPass() {
    return (
      this.#renderMode === 'raster' &&
      this.#lighting === 'pbr' &&
      !!this.#model?.useDeferredMaterialLayers
    )
  }
  #useHalfShadows() {
    return (
      this.#sceneModel &&
      this.#renderMode === 'raster' &&
      this.#lighting === 'pbr' &&
      this.#shadowSettings.enabled &&
      this.#shadowSettings.halfResolution &&
      this.#aaSettings.method !== 'msaa' &&
      this.#rasterSettings.view === 'final' &&
      canUseDeferred(this.#device.limits) &&
      (this.#lights?.some(
        (light) =>
          light.enabled && light.castShadow && light.type !== 'rectangle' && light.intensity > 0,
      ) ??
        true)
    )
  }
  // Compiles only the requested single-sample raster passes. The draw still
  // chooses its own graph and shader variant from the real scene.
  async prepareRasterPipelines({
    forward = true, deferred = false, transparency = false, sheen = false,
  } = {}) {
    this.#check()
    if (![forward, deferred, transparency, sheen].every((value) => typeof value === 'boolean'))
      throw Error('Raster warm-up flags must be boolean')
    if (deferred && !canUseDeferred(this.#device.limits))
      throw Error('Deferred raster is unavailable')
    if (this.#aaSettings.method !== 'smaa')
      throw Error('Raster preview warm-up requires SMAA')
    // Serialize view creation, not compilation, with setScene and drawFrame.
    const view = await this.#enqueue(() => this.#ensureAAView())
    this.#check()
    const { rasterPass } = createModelPipelines(
      this.#device, materialTextureKeys.length, this.#shaderDirectory.replace(/\/?$/, '/') + 'model.json', sheen,
    )
    const lights = this.#lights
    // Prioritize the preview over the independent deferred and transparency passes.
    await Promise.all([view.prepareSMAA(transparency), forward && rasterPass('model1', lights)])
    this.#check()
    await Promise.all([
      deferred && rasterPass('gbuffer'),
      deferred && rasterPass('rasterDeferred', lights),
      transparency && rasterPass('oit', lights),
    ])
  }
  async #ensureAAView() {
    if (!this.#aaView) {
      const scene = {
          get ocean() {
            return owner.#ocean.enabled && owner.#rasterSettings.view === 'final' &&
              (!this.hybrid || this.hybrid.view === 'final') ? owner.#ocean : null
          },
          oceanFrame: () => {
            const sun = this.#lights === null ? this.#directionalLight :
              this.#lights.find(l => l.enabled && l.type === 'directional')
            return {
              camera: this.getViewCamera(), model: this.#model,
              light: sun ?? { ...this.#directionalLight, intensity: 0 },
              shadows: this.#shadowSettings,
              environment: this.#environmentSettings, hdr: this.#postSettings.enabled,
            }
          },
          get hybrid() {
            return owner.#renderMode === 'hybrid' ? owner.#hybrid : null
          },
          get shadowLightCount() {
            return owner.#lights?.length ?? 1
          },
          get profileShadows() {
            return owner.#shadowDiagnostics && owner.#sceneModel && owner.#renderMode === 'raster' &&
              owner.#shadowSettings.enabled && owner.#rasterSettings.view === 'final' &&
              owner.#lighting === 'pbr' && this.raster.pipeline === 'deferred'
          },
          get halfShadows() {
            return owner.#useHalfShadows()
          },
          get raster() {
            if (this.ocean && !owner.#model) return { ...owner.#rasterSettings, pipeline: 'forward' }
            return owner.#useHalfShadows() || owner.#requiresDeferredMaterialPass() || owner.#hasViewportGrid()
              ? { ...owner.#rasterSettings, pipeline: 'deferred' }
              : owner.#rasterSettings
          },
          get outlines() {
            return owner.#hasSceneOutlines() ? owner.#sceneOutlines : null
          },
          get alphaBlend() {
            return owner.#hasRasterTransparency()
          },
          get encoded() {
            return !owner.#model && !this.ocean
          },
          get solidBackground() {
            return !this.ocean && !(owner.#environment && owner.#environmentSettings.showBackground) && !owner.#hasViewportGrid()
          },
          clear: () =>
            this.#clear.map((v, i) =>
              i === 3 || !this.#model ? v : v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
            ),
          prepare: async (w, h, settings, frames, passes) => {
            if (this.#model)
              this.#model.setHybrid(this.#renderMode === 'hybrid' ? this.#hybrid : null)
            if (this.#model)
              this.#model.setOutlines(
                this.#hasSceneOutlines() ? this.#sceneOutlines : null,
                this.#sceneData.drawInstanceIds,
              )
            if (this.#model)
              await this.#model.prepareAA(
                this.getViewCamera(),
                w,
                h,
                this.#lighting,
                this.#directionalLight,
                this.#environmentSettings,
                frames,
                this.#postSettings,
                scene.raster,
                scene.halfShadows,
                passes,
              )
            else if (
              !this.#ocean.enabled && passes.some((pass) => pass.program === -1) &&
              !this.#triangleAA[passes.some((pass) => pass.ms) ? 4 : 1]
            ) {
              const count = passes.some((pass) => pass.ms) ? 4 : 1,
                shader = this.#triangleShader
              this.#triangleAA[count] = await this.#device.createRenderPipelineAsync({
                layout: 'auto',
                vertex: {
                  module: this.#device.createShaderModule({ code: shader.vert }),
                  entryPoint: 'VSMain',
                },
                fragment: {
                  module: this.#device.createShaderModule({ code: shader.frag }),
                  entryPoint: 'PSMain',
                  targets: [{ format: 'rgba16float' }],
                },
                primitive: { topology: 'triangle-list' },
                multisample: { count },
                depthStencil: {
                  format: 'depth32float',
                  depthWriteEnabled: false,
                  depthCompare: 'always',
                },
              })
            }
          },
          draw: (pass, motion, count, program, gbuffers, outlineGroup) => {
            if (this.#model)
              this.#model.drawAA(pass, motion, count, this.#environmentSettings, program, gbuffers, outlineGroup)
            else if (!this.#ocean.enabled) {
              pass.setPipeline(this.#triangleAA[count])
              pass.draw(3)
            }
          },
          sparseShadows: (encoder, guides, fallback) =>
            this.#model.dispatchSparseShadows(encoder, guides, fallback),
          writeReflectionReprojection: (uniforms) =>
            this.#model?.writeReflectionReprojection(uniforms),
          finish: () => this.#model?.finishAA(),
        },
        owner = this
      const view = await createAntiAliasingView({
        canvas: this.#sceneCanvas,
        shaderDirectory: this.#shaderDirectory,
        device: this.#device,
        context: this.#context,
        scene,
        deferredDisplay: this.#deferredDisplay,
      })
      if (this.#disposed) {
        view.dispose()
        this.#check()
      }
      this.#aaView = view
      this.#aaView.setAntiAliasing(this.#aaSettings)
      this.#aaView.setPostProcessing(this.#postSettings)
    }
    return this.#aaView
  }
  async #drawAA(width, height, onSubmitted, overlap) {
    if (this.#requiresDeferredMaterialPass() && !canUseDeferred(this.#device.limits))
      throw Error('Fabric sheen requires deferred WebGPU support')
    if (!this.#model && !this.#ocean.enabled && this.#rasterSettings.pipeline === 'deferred')
      throw Error('Deferred requires a model or scene')
    if (!this.#aaView) await this.#ensureAAView()
    const timedFrame = this.#device.features.has('timestamp-query') ? {
      frameId: this.#frameId,
      rasterShadows: this.#renderMode === 'raster' && this.#sceneModel
        ? { ...this.#shadowSettings, halfResolution: this.#useHalfShadows() }
        : null,
    } : null
    await this.#aaView.drawFrame(width, height, onSubmitted, overlap)
    this.#timedFrame = timedFrame
    this.#aaRemaining = Math.max(0, this.#aaRemaining - 1)
    this.#postRemaining = Math.max(0, this.#postRemaining - 1)
  }
  #renderMode = 'raster'
  #pathSettings = defaultPathTracing()
  #aoSettings = defaultAmbientOcclusion()
  #continuous = true
  #pathFrame = 0
  #pathError
  #animationLastTime
  #configured = false
  #disposed = false
  #lost
  #clear = [0.025, 0.035, 0.055, 1]
  #parameterPanel
  #orbitControls
  #viewOrbit
  #renderTail = Promise.resolve()
  #lighting = 'unlit'
  #lights = null
  #directionalLight = defaultDirectionalLight()
  #environment
  #sceneData = new SceneData()
  #sceneGeometry = new WeakMap()
  #sceneModel
  #modelURL
  #environmentURL
  #environmentSettings = defaultEnvironment()
  #fogSettings = copyFog()
  #viewportGrid = {
    enabled: false, elevation: 0, minorSpacing: 1, majorSpacing: 10, lineWidth: 1,
    minorColor: [0.18, 0.18, 0.18, 0.32], majorColor: [0.24, 0.24, 0.24, 0.65],
  }
  setViewportGrid(value) {
    this.#check()
    const next = { ...this.#viewportGrid, ...value }
    const color = (rgba) => Array.isArray(rgba) && rgba.length === 4 &&
      rgba.every((c) => Number.isFinite(c) && c >= 0 && c <= 1)
    if (typeof next.enabled !== 'boolean' ||
        ![next.elevation, next.minorSpacing, next.majorSpacing, next.lineWidth].every(Number.isFinite) ||
        next.minorSpacing < 0.0001 || next.majorSpacing < next.minorSpacing ||
        next.lineWidth < 0.25 || next.lineWidth > 4 || !color(next.minorColor) || !color(next.majorColor))
      throw Error('Invalid viewport grid settings')
    if (next.enabled && (!canUseDeferred(this.#device.limits) || this.#aaSettings.method === 'msaa' || this.#aaSettings.split))
      throw Error('Viewport grid requires deferred support and does not support MSAA or AA split')
    if (next.enabled && !this.#viewportGrid.enabled && this.#renderMode === 'raster')
      this.#model?.prepareGrid(this.#lights)
    this.#viewportGrid = { ...next, minorColor: [...next.minorColor], majorColor: [...next.majorColor] }
    this.#resetAA()
  }
  getViewportGrid() {
    this.#check()
    const grid = this.#viewportGrid
    return { ...grid, minorColor: [...grid.minorColor], majorColor: [...grid.majorColor] }
  }
  #hasViewportGrid() {
    return this.#viewportGrid.enabled && !!this.#model
  }

  #shadowSettings = copyShadows()
  #model
  #shaderDirectory
  #camera = { yaw: 0, pitch: 0, distance: 3.6, exposure: 1 }
  #shadowDiagnostics
  #deferredDisplay
  constructor(canvas, device, context, shaderDirectory, gpuTiming, deferredDisplay) {
    this.#deferredDisplay = deferredDisplay
    this.#shadowDiagnostics = gpuTiming === 'shadow-diagnostics' && device.features.has('timestamp-query')
    this.#shaderDirectory = shaderDirectory
    this.#ocean = createOceanPass(device, { shaderDirectory })
    this.#canvas = canvas
    this.#device = device
    this.#outputContext = context
    this.#context = {
      configure: (settings) =>
        this.#surfaceFrame
          ? this.#surface.context.configure(settings)
          : context.configure(settings),
      getCurrentTexture: () =>
        this.#surfaceFrame
          ? this.#surface.context.getCurrentTexture()
          : context.getCurrentTexture(),
    }
    device.lost.then((info) => {
      this.#lost = info.message || 'GPU device lost'
    })
  }
  #check() {
    if (this.#disposed) throw Error('Renderer has been disposed')
    if (this.#lost) throw Error(this.#lost)
  }
  #enqueue(action) {
    this.#check()
    const operation = this.#renderTail.then(action)
    this.#renderTail = operation.catch(() => {})
    return operation
  }
  /** Synchronous CPU ray query of the last committed scene; null on miss. */
  pickScene(ray) {
    this.#check()
    return this.#sceneData.pick(ray, !!this.#sceneModel)
  }
  getSceneAssetBounds(id) {
    this.#check()
    return this.#sceneModel ? this.#sceneData.assetBounds(id) : null
  }
  /** Set visible scene outlines. Empty IDs clear the overlay. */
  setSceneOutlines({ hoveredId = '', selectedIds = [], hovered = {}, selected = {} } = {}) {
    this.#check()
    const style = (value, fallback) => {
      const { color = fallback, width = 2 } = value
      if (!Array.isArray(color) || color.length !== 3 ||
          color.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
          !Number.isInteger(width) || width < 1 || width > 4)
        throw Error('Outline color must be in [0, 1] and width must be 1–4 pixels')
      return { color: [...color], width }
    }
    if (typeof hoveredId !== 'string' || !Array.isArray(selectedIds) ||
        selectedIds.some((id) => typeof id !== 'string'))
      throw Error('Outline IDs must be strings')
    const next = hoveredId || selectedIds.length ? {
      hoveredId, selectedIds: [...selectedIds],
      hovered: style(hovered, [.35, .65, 1]), selected: style(selected, [1, .42, .08]),
    } : null
    if (next && !canUseDeferred(this.#device.limits))
      throw Error('Scene outlines require deferred WebGPU support')
    if (JSON.stringify(next) === JSON.stringify(this.#sceneOutlines)) return
    this.#sceneOutlines = next
    this.#resetAA()
  }
  updateSceneGeometry(assetId, pose) {
    if (!pose || ![pose.positions, pose.normals].every(
      (values) => values instanceof Float32Array ||
        (Array.isArray(values) && values.every((v) => typeof v === 'number'))
    )) throw Error('Geometry pose requires position and normal arrays')
    const snapshot = {
      positions: Float32Array.from(pose.positions),
      normals: Float32Array.from(pose.normals),
    }
    return this.#enqueue(async () => {
      this.#check()
      if (!this.#sceneModel || this.#renderMode !== 'raster')
        throw Error('Geometry updates require an active raster scene')
      const next = this.#sceneData.fork()
      const data = await next.updateGeometry(assetId, snapshot,
        (first, packed) => this.#model.uploadGeometryPose(first, packed))
      if (data) this.#model.setInstances(data.instances, data.draws, data.shadowRecords)
      else this.#model.invalidateGeometryProbes()
      this.#model.setRaySource(() => next.rayModel())
      this.#sceneData = next
      this.#resetAA()
      this.#continuePathTracing()
    })
  }
  /** Replace static raster instances. Assets: {id,url or geometry,sourceSpace?}; instances: {id,assetId,world?,skinSource?}. */
  setScene(assets, instances) {
    assets = assets.map((asset) => {
      if (!asset?.geometry || typeof asset.geometry !== 'object') return structuredClone(asset)
      const { geometry, ...fields } = asset
      if (!this.#sceneGeometry.has(geometry))
        this.#sceneGeometry.set(geometry, structuredClone(geometry))
      return { ...structuredClone(fields), geometry: this.#sceneGeometry.get(geometry) }
    })
    instances = structuredClone(instances)
    return this.#enqueue(async () => {
      this.#check()
      if (this.#aoSettings.enabled)
        throw Error('Disable ambient occlusion before setting scene instances')
      const nextScene = this.#sceneData.fork()
      // On Chrome, tearing down the image-decoding worker can block the
      // main thread on outstanding GPU compilation. Defer only cleanup.
      const data = await nextScene.update(assets, instances, (loader) =>
        afterRasterBuilds(this.#device, () => loader.dispose()),
      )
      if (nextScene.players.size && this.#renderMode !== 'raster')
        throw Error('Animated scenes require Raster mode')
      this.#validateMaterials(data.model)
      this.#check()
      if (this.#sceneModel !== data.model || !this.#model) {
        const next = await createModelView(
          this.#device,
          this.#context,
          null,
          this.#shaderDirectory.replace(/\/?$/, '/') + 'model.json',
          data.model,
        )
        try {
          if (this.#environment)
            await next.loadEnvironment(
              this.#environment,
              this.#shaderDirectory.replace(/\/?$/, '/') + 'skybox.json',
            )
          this.#check()
        } catch (e) {
          next.dispose()
          throw e
        }
        this.#model?.dispose()
        this.#model = next
        this.#sceneModel = data.model
      }
      this.#model.setInstances(data.instances, data.draws, data.shadowRecords)
      this.#model.setRaySource(() => nextScene.rayModel())
      this.#sceneData = nextScene
      this.#modelURL = undefined
      this.#animationLastTime = undefined
      this.#resetAA()
      this.#parameterPanel?.refresh()
    })
  }
  getMaterials(assetId = '') {
    this.#check()
    if (this.#sceneModel) return this.#sceneData.getMaterials(assetId)
    if (assetId || !this.#model) throw Error('No model material slots')
    return structuredClone(this.#model.data.materials || [])
  }
  setMaterial(slot, material, assetId = '') {
    material = validateMaterial(material)
    return this.#enqueue(async () => {
      this.#check()
      let sceneData, draws, instances, data, shadowRecords
      if (this.#sceneModel) {
        sceneData = this.#sceneData.fork()
        const packed = await sceneData.setMaterial(assetId, slot, material)
        ;({ draws, instances, shadowRecords } = packed)
        data = packed.model
      } else {
        if (
          assetId ||
          !this.#model ||
          !Number.isInteger(slot) ||
          slot < 0 ||
          slot >= this.#model.data.materials.length
        )
          throw Error('Unknown model material slot')
        data = { ...this.#model.data, materials: [...this.#model.data.materials] }
        data.materials[slot] = material
        packMaterials(data)
      }
      this.#validateMaterials(data)
      const animationState = this.#model.animationState
      const next = await createModelView(
        this.#device,
        this.#context,
        null,
        this.#shaderDirectory.replace(/\/?$/, '/') + 'model.json',
        data,
      )
      try {
        this.#validateMaterials(next.data)
        if (this.#environment)
          await next.loadEnvironment(
            this.#environment,
            this.#shaderDirectory.replace(/\/?$/, '/') + 'skybox.json',
          )
        if (sceneData) {
          next.setInstances(instances, draws, shadowRecords)
          next.setRaySource(() => sceneData.rayModel())
        }
        if (next.skinned && next.animations.length) next.setAnimationState(animationState)
        this.#check()
      } catch (e) {
        next.dispose()
        throw e
      }
      this.#model.dispose()
      this.#model = next
      if (sceneData) {
        this.#sceneData = sceneData
        this.#sceneModel = data
      }
      this.#resetAA()
      this.#parameterPanel?.refresh()
    })
  }
  loadModel(url, { materialVariant } = {}) {
    return this.#enqueue(async () => {
      this.#check()
      this.#device.pushErrorScope('validation')
      let next, failure
      try {
        next = await createModelView(
          this.#device,
          this.#context,
          url,
          this.#shaderDirectory.replace(/\/?$/, '/') + 'model.json',
          undefined,
          { materialVariant },
        )
        this.#validateMaterials(next.data)
        if (this.#environment)
          await next.loadEnvironment(
            this.#environment,
            this.#shaderDirectory.replace(/\/?$/, '/') + 'skybox.json',
          )
        await this.#device.queue.onSubmittedWorkDone()
      } catch (error) {
        failure = error
      }
      const error = await this.#device.popErrorScope()
      if (failure || error || this.#disposed) {
        next?.dispose()
        throw failure || Error(error?.message || 'Renderer has been disposed')
      }
      this.#model?.dispose()
      this.#resetAA()
      this.#model = next
      this.#animationLastTime = undefined
      if (next.skinned) this.#renderMode = 'raster'
      this.#sceneModel = undefined
      this.#sceneData.dispose()
      this.#modelURL = url
      this.#parameterPanel?.refresh()
      return { triangles: next.triangles }
    })
  }
  loadEnvironment(url) {
    return this.#enqueue(async () => {
      this.#check()
      const environment = url ? await loadEnvironmentFile(url) : null
      this.#check()
      let candidate = this.#model
      try {
        if (!candidate)
          candidate = await createModelView(
            this.#device,
            this.#context,
            null,
            this.#shaderDirectory.replace(/\/?$/, '/') + 'model.json',
            emptyModelData(),
          )
        await candidate.loadEnvironment(
          environment,
          this.#shaderDirectory.replace(/\/?$/, '/') + 'skybox.json',
        )
        this.#check()
      } catch (error) {
        if (candidate !== this.#model) candidate?.dispose()
        throw error
      }
      this.#resetAA()
      this.#model = candidate
      this.#environment = environment
      this.#environmentURL = url
      this.#parameterPanel?.refresh()
    })
  }
  getBackend() {
    return 'webgpu'
  }
  getCapabilities() {
    this.#check()
    const backend = { backend: this.getBackend(), fallbackReason: '', models: true, ocean: true }
    if (this.#hasAlpha())
      return {
        ...backend,
        rayTracing: false,
        pathTracing: false,
        softwareRayTracing: false,
        metropolis: false,
        rayTracingDevice: '',
        reason: 'Alpha materials currently require raster rendering',
      }
    if (this.#model?.skinned)
      return {
        ...backend,
        rayTracing: false,
        pathTracing: false,
        softwareRayTracing: false,
        metropolis: false,
        rayTracingDevice: '',
        reason: 'Animated models currently use raster rendering',
      }
    return {
      ...backend,
      rayTracing: this.#device.limits.maxStorageBuffersPerShaderStage >= 8,
      pathTracing: this.#device.limits.maxStorageBuffersPerShaderStage >= 8,
      softwareRayTracing: true,
      metropolis: this.#device.limits.maxStorageBuffersPerShaderStage >= 8,
      rayTracingDevice: 'WebGPU compute BVH',
      reason:
        this.#device.limits.maxStorageBuffersPerShaderStage >= 8
          ? ''
          : 'At least eight storage buffers are required.',
    }
  }
  getRenderMode() {
    this.#check()
    return this.#renderMode
  }
  setRenderMode(mode) {
    this.#check()
    if (mode === 'path-tracing') mode = 'ray-tracing'
    if (!['raster', 'ray-tracing', 'hybrid'].includes(mode)) throw Error('Invalid render mode')
    if (mode === 'hybrid') {
      const caps = this.getHybridCapabilities()
      if (!caps.supported) throw Error(caps.reason)
      if (!this.#sceneModel && !this.#model?.triangles)
        throw Error('Hybrid requires a model or scene')
      if (
        this.#aoSettings.enabled ||
        ['msaa', 'taa'].includes(this.#aaSettings.method) ||
        this.#aaSettings.split
      )
        throw Error(
          'Disable separate AO preview and select Off/FXAA/SMAA/SSAA without split before Hybrid',
        )
    }
    if (mode === 'ray-tracing') {
      if (this.#ocean.enabled) throw Error('Disable ocean before path tracing')
      if (
        this.#pathSettings.integrator !== 'path' &&
        this.#lights?.some((light) => light.enabled && light.type === 'rectangle')
      )
        throw Error('Rectangle lights require Raster, Hybrid, or the Path Tracing integrator')
      if (!this.getCapabilities().pathTracing) throw Error(this.getCapabilities().reason)
      if (!this.#sceneModel && !this.#model?.triangles)
        throw Error('Path tracing requires a loaded model')
    }
    if (mode === this.#renderMode) return
    this.#resetAA()
    this.#renderMode = mode
    if (mode === 'hybrid') this.#rasterSettings = { ...this.#rasterSettings, pipeline: 'deferred' }
    this.resetAccumulation()
    if (this.#pathFrame) cancelAnimationFrame(this.#pathFrame)
    this.#pathFrame = 0
    this.#parameterPanel?.refresh()
  }
  getAnimations(assetId) {
    this.#check()
    if (assetId !== undefined) return this.#sceneData.animations(assetId)
    return this.#model?.animations || []
  }
  getAnimationState(instanceId) {
    this.#check()
    if (instanceId !== undefined) return this.#sceneData.animation(instanceId)
    return this.#model?.animationState || { clip: 0, time: 0, speed: 1, playing: true, loop: true }
  }
  getSceneJointPoses(instanceId) {
    this.#check()
    return this.#sceneData.jointPoses(instanceId)
  }
  setAnimationState(value, state) {
    this.#check()
    if (typeof value === 'string') {
      this.#sceneData.setAnimation(value, state)
      this.#refreshAnimationShadows()
      this.#resetAA()
      return
    }
    if (!this.#model?.animations.length) throw Error('No animation clips loaded')
    const old = this.#model.animationState
    if (
      (value.clip !== undefined && value.clip !== old.clip) ||
      (value.time !== undefined && Math.abs(value.time - old.time) > 0.25)
    )
      this.#resetAA()
    this.#aaRemaining = 32
    if (this.#postSettings.enabled && this.#postSettings.autoExposure) this.#postRemaining = 480
    this.#model.setAnimationState(value)
    this.#animationLastTime = undefined
    this.#parameterPanel?.refresh()
    this.#continuePathTracing()
  }
  updateAnimations(delta) {
    this.#check()
    this.#sceneData.updateAnimations(delta)
    this.#refreshAnimationShadows()
  }
  #animationShadowState
  #refreshAnimationShadows() {
    if (!this.#sceneModel || !this.#sceneData.players.size) return
    const visibleShadows =
      this.#lights?.some((light) => light.enabled && light.castShadow && light.intensity > 0) ??
      this.#shadowSettings.enabled
    if (this.#renderMode !== 'hybrid' && !visibleShadows) return

    const scene = this.#sceneData
    const previous = this.#animationShadowState
    if (
      previous?.scene === scene &&
      previous.model === this.#model &&
      previous.revision === scene.shadowPoseRevision
    )
      return
    const { instances, draws, shadowRecords } = scene.shadowInstances()
    this.#model.setInstances(instances, draws, shadowRecords)
    this.#animationShadowState = { scene, model: this.#model, revision: scene.shadowPoseRevision }
  }
  getSceneInstanceBounds(id) {
    this.#check()
    return this.#sceneModel ? this.#sceneData.instanceBounds(id) : null
  }
  getAnimationCapabilities() {
    this.#check()
    const supported = this.#renderMode === 'raster'
    return {
      skeletal: supported,
      nodeTRS: supported,
      morph: true,
      instancePlayback: supported,
      gpuSkinning: supported,
      manualClock: true,
      dynamicShadows: supported,
      posedPicking: true,
      posedBounds: true,
      rayTracing: false,
      hybrid: false,
      minimumSpeed: 0.1,
      maximumSpeed: 4,
      reason: supported
        ? 'Scene animation uses an explicit clock; dynamic scene shadows are supported in Raster'
        : 'Animation playback currently requires Raster',
    }
  }
  updateAnimation(delta) {
    this.#check()
    if (!Number.isFinite(delta) || delta < 0) throw Error('Invalid animation delta')
    this.#model?.updateAnimation(delta)
  }
  #animationPlaying() {
    return !!this.#model?.animations.length && this.#model.animationState.playing
  }
  setOcean(value) {
    this.#check()
    if (value?.enabled && (this.#aoSettings.enabled || this.#renderMode === 'ray-tracing' || this.#aaSettings.split))
      throw Error('Ocean requires Raster or Hybrid without separate AO preview or AA split')
    this.#ocean.setOcean(value)
    this.#resetAA()
  }
  getOceanSettings() { return this.#ocean.getOceanSettings() }
  getOceanCapabilities() { return this.#ocean.getOceanCapabilities() }
  setOceanTime(seconds) { this.#ocean.setOceanTime(seconds) }
  sampleOcean(x, z) { return this.#ocean.sampleOcean(x, z) }
  sampleOceanBatch(positions) { return this.#ocean.sampleOceanBatch(positions) }
  sampleOceanGPU(positions) { return this.#ocean.sampleOceanGPU(positions) }
  setAmbientOcclusion(value) {
    this.#check()
    const next = copyAmbientOcclusion(value)
    if (next.enabled && this.#ocean.enabled) throw Error('Disable ocean before the separate AO preview')
    if (next.enabled && this.#rasterSettings.pipeline === 'deferred')
      throw Error('Deferred cannot use the separate BVH AO preview path')
    if (next.enabled && this.#renderMode === 'hybrid')
      throw Error('Separate AO preview is unavailable in Hybrid')
    if (next.enabled && !this.getCapabilities().rayTracing)
      throw Error(this.getCapabilities().reason)
    this.#resetAA()
    this.#aoSettings = next
    this.resetAccumulation()
    this.#parameterPanel?.refresh()
  }
  getAmbientOcclusion() {
    this.#check()
    return { ...this.#aoSettings }
  }
  getRayTracing() {
    return this.getPathTracing()
  }
  setRayTracing(settings) {
    this.setPathTracing(settings)
  }
  setPathTracing(settings) {
    this.#check()
    validatePathTracing(settings)
    if (
      this.#renderMode === 'ray-tracing' &&
      (settings.integrator ?? 'path') !== 'path' &&
      this.#lights?.some((light) => light.enabled && light.type === 'rectangle')
    )
      throw Error('Rectangle lights require the Path Tracing integrator')
    this.#pathSettings = {
      ...settings,
      denoise: settings.denoise ?? false,
      lightSampling: settings.lightSampling ?? true,
      integrator: settings.integrator ?? 'path',
      photonsPerIteration: settings.photonsPerIteration ?? 8192,
      photonRadius: settings.photonRadius ?? 0.16,
      mltBootstrapSamples: settings.mltBootstrapSamples ?? 262144,
      mltLargeStepProbability: settings.mltLargeStepProbability ?? 0.3,
      mltMutationScale: settings.mltMutationScale ?? 0.01,
      mltSeed: settings.mltSeed ?? 1,
    }
    this.resetAccumulation()
    this.#parameterPanel?.refresh()
  }
  getPathTracing() {
    this.#check()
    return { ...this.#pathSettings }
  }
  resetAccumulation() {
    this.#check()
    this.#model?.resetAccumulation()
    this.#pathError = undefined
  }
  getAccumulatedSamples() {
    this.#check()
    return this.#model?.accumulatedSamples || 0
  }
  setContinuousRendering(enabled = true) {
    this.#check()
    if (typeof enabled !== 'boolean') throw Error('Continuous rendering requires a boolean')
    this.#continuous = enabled
    if (this.#pathFrame) cancelAnimationFrame(this.#pathFrame)
    this.#pathFrame = 0
    if (enabled) this.#continuePathTracing()
  }
  // Only one scheduled frame, requested after the previous GPU submission finishes.
  #continuePathTracing() {
    if (
      !this.#continuous ||
      this.#disposed ||
      this.#pathError ||
      (this.#renderMode !== 'ray-tracing' &&
        !this.#aoSettings.enabled &&
        !this.#animationPlaying() &&
        !this.#taaActive() &&
        !this.#probesActive() &&
        (this.#postRemaining <= 0 || this.#rasterSettings.view !== 'final')) ||
      this.#pathFrame
    )
      return
    this.#pathFrame = requestAnimationFrame((timestamp) => {
      this.#pathFrame = 0
      if (
        this.#disposed ||
        (this.#renderMode === 'raster' &&
          !this.#aoSettings.enabled &&
          !this.#animationPlaying() &&
          !this.#taaActive() &&
          (this.#postRemaining <= 0 || this.#rasterSettings.view !== 'final'))
      )
        return
      const rect = this.#canvas.getBoundingClientRect()
      if (
        document.hidden ||
        this.#canvas.closest('[aria-hidden="true"], [inert]') ||
        !rect.width ||
        !rect.height ||
        rect.bottom < 0 ||
        rect.top > innerHeight
      ) {
        this.#animationLastTime = undefined
        this.#continuePathTracing()
        return
      }
      if (this.#animationPlaying()) {
        const delta =
          this.#animationLastTime === undefined
            ? 0
            : Math.min(0.1, (timestamp - this.#animationLastTime) / 1000)
        this.#animationLastTime = timestamp
        this.updateAnimation(delta)
      }
      this.drawFrame().catch((error) => {
        this.#pathError = error
        this.#canvas.dispatchEvent(new CustomEvent('nova-error', { detail: error }))
      })
    })
  }
  setShadows(settings) {
    this.#check()
    const next = copyShadows({ ...this.#shadowSettings, ...settings })
    this.#shadowSettings = next
    this.#resetAA()
  }
  getShadows() {
    this.#check()
    return copyShadows(this.#shadowSettings)
  }
  setFog(settings) {
    this.#check()
    const next = copyFog({ ...this.#fogSettings, ...settings })
    this.#fogSettings = next
    this.#resetAA()
  }
  getFog() {
    this.#check()
    return copyFog(this.#fogSettings)
  }
  setEnvironment(settings) {
    this.#check()
    this.#resetAA()
    this.#environmentSettings = copyEnvironment(settings)
    this.#parameterPanel?.refresh()
  }
  getEnvironment() {
    this.#check()
    return { ...this.#environmentSettings }
  }
  setLights(lights) {
    this.#check()
    const capabilities = this.getLightingCapabilities()
    if (!capabilities.maxLights) throw Error(capabilities.reason)
    const next = copySceneLights(lights)
    if (
      this.#renderMode === 'ray-tracing' &&
      this.#pathSettings.integrator !== 'path' &&
      next.some((light) => light.enabled && light.type === 'rectangle')
    )
      throw Error('Rectangle lights require Raster, Hybrid, or the Path Tracing integrator')
    this.#lights = next
    this.#resetAA()
    this.resetAccumulation()
    this.#parameterPanel?.refresh()
  }
  getLights() {
    this.#check()
    return copySceneLights(
      this.#lights ?? [
        {
          id: '__directional',
          ...this.#directionalLight,
          castShadow: true,
          shadowSoftness: this.#shadowSettings.softness,
        },
      ],
    )
  }
  getLightingCapabilities() {
    this.#check()
    const supported = this.#renderMode !== 'ray-tracing' || this.getCapabilities().pathTracing
    return {
      directional: supported,
      point: supported,
      spot: supported,
      rectangle:
        supported &&
        (this.#renderMode !== 'ray-tracing' || this.#pathSettings.integrator === 'path'),
      rectangleShadows:
        supported &&
        (this.#renderMode !== 'ray-tracing' || this.#pathSettings.integrator === 'path'),
      maxLights: supported ? 16 : 0,
      directionalShadows: supported,
      pointShadows: supported,
      spotShadows: supported,
      shadowRequiresScene: this.#renderMode === 'raster',
      collectionLightSubpaths: supported && this.#renderMode === 'ray-tracing',
      collectionPhotonEmission: supported && this.#renderMode === 'ray-tracing',
      sourceLightTypes: supported && this.#renderMode === 'ray-tracing' ? ['point', 'spot'] : [],
      estimator:
        this.#renderMode !== 'ray-tracing'
          ? this.#rasterSettings.pipeline === 'deferred'
            ? 'deferred-pbr'
            : 'raster-pbr'
          : 'camera-and-source-paths',
      reason: supported ? '' : 'Current device or scene does not support ray tracing',
    }
  }
  setDirectionalLight(light) {
    this.#check()
    this.#resetAA()
    const next = copyDirectionalLight(light)
    this.#lights = null
    this.#directionalLight = next
    this.resetAccumulation()
    this.#parameterPanel?.refresh()
  }
  getDirectionalLight() {
    this.#check()
    return copyDirectionalLight(this.#directionalLight)
  }
  setLighting(mode) {
    this.#check()
    if (mode !== 'unlit' && mode !== 'pbr')
      throw Error('Invalid lighting mode: expected unlit or pbr')
    this.#resetAA()
    this.#lighting = mode
    this.#parameterPanel?.refresh()
  }
  getViewCamera() {
    this.#check()
    return copyViewCamera(this.#viewCamera || cameraFromOrbit(this.#camera))
  }
  setViewCamera(value) {
    this.#check()
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('Camera settings must be an object')
    const camera = copyViewCamera({ ...this.getViewCamera(), ...value })
    this.disableOrbitControls()
    this.#applyViewCamera(camera)
  }
  #applyViewCamera(camera) {
    if (this.#viewCamera && JSON.stringify(this.#viewCamera) === JSON.stringify(camera)) return
    const old = this.getViewCamera(),
      distanceSquared = old.position.reduce((sum, v, i) => sum + (v - camera.position[i]) ** 2, 0),
      orientationDot = old.orientation.reduce((sum, v, i) => sum + v * camera.orientation[i], 0)
    const preserve =
      this.#renderMode === 'hybrid' &&
      this.#hasHybridTemporalHistory() &&
      [
        'projection',
        'verticalFov',
        'orthographicHeight',
        'nearPlane',
        'farPlane',
        'exposure',
      ].every((k) => old[k] === camera[k]) &&
      distanceSquared <= 4 &&
      Math.abs(orientationDot) > 0.98480775
    this.#viewCamera = camera
    if (!preserve) this.#resetAA()
    this.#aaRemaining = 32
    this.resetAccumulation()
  }
  getViewport() {
    this.#check()
    return this.#viewport ? { ...this.#viewport } : null
  }
  getRenderScale() {
    this.#check()
    return this.#renderScale
  }
  setRenderScale(scale) {
    this.#check()
    validateRenderScale(scale)
    if (this.#renderScale === scale) return
    this.#renderScale = scale
    this.#resetAA()
    this.resetAccumulation()
  }
  setViewport(value) {
    this.#check()
    const next = copyViewport(value)
    if (JSON.stringify(this.#viewport) === JSON.stringify(next)) return
    this.#viewport = next
    this.#resetAA()
    this.resetAccumulation()
  }
  setCamera(camera) {
    this.#check()
    const value = { ...this.#camera, ...camera }
    validateCamera(value)
    if (this.#viewCamera) this.#resetAA()
    this.#viewCamera = undefined
    this.#viewOrbit = undefined
    if (
      Math.abs(value.yaw - this.#camera.yaw) > 20 ||
      Math.abs(value.pitch - this.#camera.pitch) > 20 ||
      Math.abs(value.distance - this.#camera.distance) > 2 ||
      value.exposure !== this.#camera.exposure ||
      JSON.stringify(value.target || [0, 0, 0]) !== JSON.stringify(this.#camera.target || [0, 0, 0])
    )
      this.#resetAA()
    this.#aaRemaining = 32
    if (this.#postSettings.enabled && this.#postSettings.autoExposure) this.#postRemaining = 480
    this.#camera = { ...value, target: [...(value.target || [0, 0, 0])] }
    this.#parameterPanel?.refresh()
  }
  getCamera() {
    this.#check()
    return { ...this.#camera, target: [...(this.#camera.target || [0, 0, 0])] }
  }
  enableParameterPanel(options = {}) {
    this.#check()
    this.disableParameterPanel()
    const panel = attachParameterPanel(
      this.#canvas,
      {
        getRasterSettings: () => this.getRasterSettings(),
        setRasterSettings: (value) => this.setRasterSettings(value),
        getAntiAliasing: () => this.getAntiAliasing(),
        setAntiAliasing: (value) => this.setAntiAliasing(value),
        getAmbientOcclusion: () => this.getAmbientOcclusion(),
        getCapabilities: () => this.getCapabilities(),
        getHybrid: () => this.getHybrid(),
        setHybrid: (v) => this.setHybrid(v),
        getHybridCapabilities: () => this.getHybridCapabilities(),
        getRenderMode: () => this.getRenderMode(),
        setRenderMode: (mode) => this.setRenderMode(mode),
        getAnimations: () => this.getAnimations(),
        getAnimationState: () => this.getAnimationState(),
        setAnimationState: (value) => this.setAnimationState(value),
        getPathTracing: () => this.getPathTracing(),
        setPathTracing: (settings) => this.setPathTracing(settings),
        getAccumulatedSamples: () => this.getAccumulatedSamples(),
        resetAccumulation: () => this.resetAccumulation(),
        getAssets: () => ({ model: this.#modelURL, environment: this.#environmentURL }),
        loadModel: (url) => this.loadModel(url),
        loadEnvironment: (url) => this.loadEnvironment(url),
        getCamera: () => this.getCamera(),
        setCamera: (value) => this.setCamera(value),
        getLight: () => this.getDirectionalLight(),
        setLight: (value) => {
          if (this.#lights === null) this.setDirectionalLight(value)
        },
        getClear: () => this.getClearColor(),
        setClear: (value) => this.setClearColor(value),
        getEnvironment: () => this.getEnvironment(),
        setEnvironment: (value) => this.setEnvironment(value),
        getMode: () => ({
          renderMode: this.#renderMode,
          camera: !!this.#model,
          environment: !!this.#environment,
          lighting:
            !!this.#model && (this.#lighting === 'pbr' || this.#renderMode === 'ray-tracing'),
          pathTracing: this.#renderMode === 'ray-tracing',
          animation: this.getAnimations()
            .map((c) => c.name)
            .join('|'),
        }),
        drawFrame: () => this.drawFrame(),
      },
      options,
    )
    this.#parameterPanel = panel
    return () => {
      panel.dispose()
      if (this.#parameterPanel === panel) this.#parameterPanel = undefined
    }
  }
  disableParameterPanel() {
    this.#parameterPanel?.dispose()
    this.#parameterPanel = undefined
  }
  getClearColor() {
    this.#check()
    return [...this.#clear]
  }
  enableOrbitControls(options = {}) {
    this.#check()
    this.disableOrbitControls()
    let orbit
    const { viewDistance } = options
    if (viewDistance !== undefined) {
      const { c, forward } = cameraBasis(this.getViewCamera())
      orbit = {
        yaw: (Math.atan2(-forward[0], -forward[2]) * 180) / Math.PI,
        pitch: Math.max(
          -85,
          Math.min(85, (Math.asin(Math.max(-1, Math.min(1, -forward[1]))) * 180) / Math.PI),
        ),
        distance: viewDistance,
        exposure: c.exposure,
        target: c.position.map((value, i) => value + forward[i] * viewDistance),
      }
      cameraFromOrbit(orbit)
    }
    const controls = attachOrbitControls(this.#canvas, {
      ...options,
      getCamera: () => {
        const current = this.#viewOrbit
        return current ? { ...current, target: [...current.target] } : this.getCamera()
      },
      setCamera: (camera) => {
        const current = this.#viewOrbit
        if (!current) {
          this.setCamera(camera)
          return
        }
        if (
          camera.yaw === current.yaw &&
          camera.pitch === current.pitch &&
          camera.distance === current.distance
        )
          return
        const { position, orientation } = cameraFromOrbit(camera)
        this.#applyViewCamera({ ...this.getViewCamera(), position, orientation })
        this.#viewOrbit = camera
      },
      drawFrame: () => this.drawFrame(),
    })
    this.#orbitControls = controls
    this.#viewOrbit = orbit
    return () => {
      controls.dispose()
      if (this.#orbitControls === controls) this.disableOrbitControls()
    }
  }
  disableOrbitControls() {
    this.#orbitControls?.dispose()
    this.#orbitControls = undefined
    this.#viewOrbit = undefined
  }
  async setShader(shader) {
    this.#check()
    const { vert, frag } = await triangleStages(shader, this.getBackend())
    this.#check()
    const device = this.#device
    device.pushErrorScope('validation')
    let pipeline, failure
    try {
      const vertex = device.createShaderModule({ code: vert }),
        fragment = device.createShaderModule({ code: frag })
      for (const module of [vertex, fragment]) {
        const info = await module.getCompilationInfo()
        const errors = info.messages.filter((m) => m.type === 'error')
        if (errors.length)
          throw Error(errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n'))
      }
      pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: vertex, entryPoint: 'VSMain' },
        fragment: {
          module: fragment,
          entryPoint: 'PSMain',
          targets: [{ format: navigator.gpu.getPreferredCanvasFormat() }],
        },
        primitive: { topology: 'triangle-list' },
      })
    } catch (e) {
      failure = e
    }
    const error = await device.popErrorScope()
    if (failure || error) throw failure || Error(error.message)
    this.#check()
    await this.waitIdle()
    this.#model?.dispose()
    this.#model = undefined
    this.#sceneModel = undefined
    this.#sceneData.dispose()
    this.#environment = undefined
    this.#environmentURL = undefined
    this.#modelURL = undefined
    this.#resetAA()
    this.#triangleShader = { vert, frag }
    this.#triangleAA = {}
    this.#pipeline = pipeline
    this.#renderMode = 'raster'
    if (this.#pathFrame) cancelAnimationFrame(this.#pathFrame)
    this.#pathFrame = 0
    this.#parameterPanel?.refresh()
  }
  setClearColor(color) {
    this.#check()
    this.#clear = copyClearColor(color)
    this.#resetAA()
    this.#parameterPanel?.refresh()
  }
  drawFrame(onSubmitted, { overlap = false } = {}) {
    this.#check()
    const frame = this.#renderTail.then(() => this.#drawFrame(onSubmitted, overlap))
    this.#renderTail = frame.catch(() => {})
    return frame
  }
  async #drawFrame(onSubmitted, overlap) {
    this.#check()
    this.#frameId++
    this.#timedFrame = null
    this.#refreshAnimationShadows()
    this.#model?.setRasterSettings(this.#fogSettings, this.#shadowSettings, this.#lights,
      this.#viewportGrid, this.#clear)
    if (!this.#pipeline && !this.#model && !this.#ocean.enabled) throw Error('Call setShader, loadModel or enable the ocean first')
    const size = resizeCanvas(this.#canvas, this.#renderScale, this.#device.limits.maxTextureDimension2D)
    if (!size) return 'skipped'
    const { width, height } = size
    if (!this.#configured) {
      this.#outputContext.configure({
        device: this.#device,
        format: navigator.gpu.getPreferredCanvasFormat(),
        alphaMode: 'opaque',
      })
      this.#configured = true
    }
    const viewport = resolveViewport(this.#viewport, width, height)
    if (!viewport.width || !viewport.height) return 'skipped'
    this.#surfaceFrame =
      this.#renderMode === 'ray-tracing' ||
      viewport.x !== 0 ||
      viewport.y !== 0 ||
      viewport.width !== width ||
      viewport.height !== height
    if (this.#surfaceFrame) {
      if (!this.#surface)
        this.#surface = await createViewportSurface(this.#device, this.#shaderDirectory)
      this.#check()
      this.#surface.resize(viewport.width, viewport.height)
    }
    this.#device.pushErrorScope('validation')
    let failure
    let fencedByView = false
    try {
      if (
        this.#renderMode !== 'ray-tracing' &&
        !this.#aoSettings.enabled &&
        (this.#ocean.enabled || this.#aaSettings.method !== 'off' ||
          this.#postSettings.enabled ||
          this.#rasterSettings.pipeline === 'deferred' ||
          this.#requiresDeferredMaterialPass() ||
          this.#hasSceneOutlines() ||
          this.#hasViewportGrid() ||
          this.#useHalfShadows() ||
          this.#hasRasterTransparency())
      ) {
        await this.#drawAA(viewport.width, viewport.height, onSubmitted, overlap && !this.#surfaceFrame)
        fencedByView = true
      } else if (this.#model) {
        if (this.#renderMode === 'ray-tracing' || this.#aoSettings.enabled)
          await this.#model.drawPath(
            this.getViewCamera(),
            this.#clear,
            viewport.width,
            viewport.height,
            this.#lighting,
            this.#directionalLight,
            this.#environmentSettings,
            this.#pathSettings,
            this.#renderMode === 'ray-tracing'
              ? { ...this.#aoSettings, enabled: false }
              : this.#aoSettings,
            this.#lights,
            this.#shadowSettings,
          )
        else
          await this.#model.draw(
            this.getViewCamera(),
            this.#clear,
            viewport.width,
            viewport.height,
            this.#lighting,
            this.#directionalLight,
            this.#environmentSettings,
          )
      } else {
        const encoder = this.#device.createCommandEncoder()
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: this.#context.getCurrentTexture().createView(),
              clearValue: this.#clear,
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
        })
        pass.setPipeline(this.#pipeline)
        pass.draw(3)
        pass.end()
        this.#device.queue.submit([encoder.finish()])
      }
      if (this.#surfaceFrame) this.#surface.present(this.#outputContext, viewport, this.#clear)
      if (!fencedByView || this.#surfaceFrame) await this.#device.queue.onSubmittedWorkDone()
    } catch (e) {
      failure = e
    }
    const error = await this.#device.popErrorScope()
    if (failure || error) throw failure || Error(error.message)
    this.#pathError = undefined
    this.#parameterPanel?.refresh()
    this.#continuePathTracing()
    return 'rendered'
  }
  async waitIdle() {
    this.#check()
    await this.#renderTail
    this.#check()
    await this.#device.queue.onSubmittedWorkDone()
  }
  dispose() {
    if (this.#disposed) return
    this.disableParameterPanel()
    this.disableOrbitControls()
    this.#disposed = true
    this.#sceneData.dispose()
    if (this.#pathFrame) cancelAnimationFrame(this.#pathFrame)
    this.#pathFrame = 0
    this.#aaView?.dispose()
    this.#ocean.dispose()
    this.#model?.dispose()
    this.#surface?.dispose()
    this.#outputContext.unconfigure()
    this.#device.destroy()
  }
}

export { createAntiAliasingView } from './AntiAliasingView.js'

export { createShadowView } from './ShadowView.js'

export { createPostProcessingView } from './PostProcessingView.js'

export { createScreenSpaceReflectionView } from './ScreenSpaceReflectionView.js'
export { createPlanarReflectionView } from './PlanarReflectionView.js'
export { createReflectionProbeView } from './ReflectionProbeView.js'

export {
  createPipelineComparisonView,
  rasterPipelines,
  pipelineDebugViews,
} from './PipelineComparisonView.js'
export { makeProductShowcaseSettings, productShowcaseAntiAliasing } from './ProductShowcase.js'

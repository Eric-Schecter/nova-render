import { cameraFromOrbit, copyViewCamera, copyViewport, resolveViewport } from './Camera.js'
import { emptyModelData, validateCamera } from './ModelData.js'
import { SceneData } from './SceneData.js'
import { OceanSurface, oceanCapabilities } from './OceanSurface.js'
import { createWebGL2OceanPass, createOceanQueries } from './WebGL2Ocean.js'
import { copyShadows } from './Atmosphere.js'
import { modelTriangleFloats } from './ModelVertex.js'
import { loadSingleModel } from './GeometryLoader.js'
import { materialCapabilities, packMaterials, validateMaterial, editableMaterials } from './MaterialData.js'
import { copyDirectionalLight, defaultDirectionalLight } from './Lighting.js'
import { copyEnvironment, defaultEnvironment, loadEnvironmentFile } from './EnvironmentData.js'
import { copyRasterSettings, defaultRasterSettings, rasterCapabilities } from './RasterPipeline.js'
import { attachRendererOrbit } from './OrbitControls.js'
import { createWebGL2ModelPass } from './WebGL2Model.js'
import { link } from './WebGL2Program.js'
import { attachParameterPanel } from './ParameterPanel.js'
import {
  copyClearColor,
  resizeCanvas,
  triangleStages,
  validateRenderScale,
} from './RendererCommon.js'

const unsupported =
  'WebGL 2 supports triangles, rigid forward models and ocean rendering. This feature requires WebGPU.'
const empty = emptyModelData()

async function readShaders(url) {
  const response = await fetch(url)
  if (!response.ok) throw Error('Missing WebGL 2 shaders: ' + url)
  return response.json()
}

export function createWebGL2Renderer(
  canvas,
  powerPreference,
  fallbackReason = '',
  shaderDirectory,
) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: true,
    powerPreference,
  })
  if (!gl) throw Error('Cannot create a WebGL 2 canvas context')
  return new WebGL2Renderer(canvas, gl, fallbackReason, shaderDirectory)
}

// Wait without blocking the browser's main thread in gl.finish().
async function waitForFrame(gl) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (!fence) throw Error('Unable to create WebGL 2 fence')
  try {
    gl.flush()
    while (true) {
      const result = gl.clientWaitSync(fence, 0, 0)
      if (result === gl.WAIT_FAILED || gl.isContextLost()) throw Error('WebGL 2 fence failed')
      if (result !== gl.TIMEOUT_EXPIRED) return
      // Long sequences of nested timers get clamped to 4 ms. Poll on a
      // delayed scheduler task where available, still yielding between checks.
      if (globalThis.scheduler?.postTask) await scheduler.postTask(() => {}, { delay: 1 })
      else await new Promise((resolve) => setTimeout(resolve, 1))
    }
  } finally {
    gl.deleteSync(fence)
  }
}

class WebGL2Renderer {
  #canvas
  #gl
  #fallbackReason
  #limit
  #program
  #stages
  #shaderDirectory
  #scene
  #casts = true
  #ocean = new OceanSurface()
  #oceanPass
  #oceanQueries
  #oceanShaders
  #shadows = copyShadows()
  #modelShaders
  #modelPass
  #model
  #modelURL
  #lighting = 'unlit'
  #light = defaultDirectionalLight()
  #raster = defaultRasterSettings()
  #environment
  #environmentURL
  #environmentSettings = defaultEnvironment()
  #camera = { yaw: 0, pitch: 0, distance: 3.6, exposure: 1, target: [0, 0, 0] }
  #viewCamera
  #orbitControls
  #clear = [0.025, 0.035, 0.055, 1]
  #scale = 1
  #viewport = null
  #panel
  #tail = Promise.resolve()
  #disposed = false
  #lost = (event) => {
    event.preventDefault()
    this.#program = undefined
    this.#modelPass = this.#oceanPass = this.#oceanQueries = undefined
  }

  constructor(canvas, gl, fallbackReason, shaderDirectory) {
    this.#canvas = canvas
    this.#gl = gl
    this.#fallbackReason = fallbackReason
    this.#shaderDirectory = shaderDirectory.replace(/\/?$/, '/')
    this.#limit = Math.min(
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      gl.getParameter(gl.MAX_TEXTURE_SIZE),
      ...gl.getParameter(gl.MAX_VIEWPORT_DIMS),
    )
    canvas.addEventListener('webglcontextlost', this.#lost)
  }

  #check() {
    if (this.#disposed) throw Error('Renderer has been disposed')
    if (this.#gl.isContextLost()) throw Error('WebGL 2 context lost')
  }

  #enqueue(action) {
    this.#check()
    const request = this.#tail.then(() => {
      this.#check()
      return action()
    })
    this.#tail = request.catch(() => {})
    return request
  }

  getBackend() {
    return 'webgl2'
  }
  getCapabilities() {
    this.#check()
    return {
      backend: this.getBackend(),
      fallbackReason: this.#fallbackReason,
      models: true,
      ocean: true,
      rayTracing: false,
      pathTracing: false,
      softwareRayTracing: false,
      metropolis: false,
      rayTracingDevice: '',
      reason: unsupported,
    }
  }
  getOceanCapabilities() {
    this.#check()
    return {
      ...oceanCapabilities(),
      backend: this.getBackend(),
      modes: ['raster'],
      depthFormats: ['depth32float'],
      sampleCounts: [1],
    }
  }
  getHybridCapabilities() {
    this.#check()
    return { supported: false, reason: unsupported }
  }
  getRasterCapabilities() {
    this.#check()
    return { ...rasterCapabilities(false), materialDeferredRequired: false, reason: unsupported }
  }
  getMaterialCapabilities() {
    this.#check()
    return { ...materialCapabilities(), blend: false, maskShadows: false, transparency: 'none' }
  }
  async #prepareModel() {
    this.#modelShaders ??= await readShaders(this.#shaderDirectory + 'model-webgl2.json')
    this.#check()
  }
  #pass() {
    if (!this.#modelPass) {
      const pass = createWebGL2ModelPass(this.#gl, this.#modelShaders)
      try {
        pass.setEnvironment(this.#environment)
        if (this.#model) pass.setModel(this.#model)
        this.#modelPass = pass
      } catch (e) {
        pass.dispose()
        throw e
      }
    }
    return this.#modelPass
  }
  #validateModel(data) {
    if (data.animation) throw Error('Animated GLB models require WebGPU')
    if (data.hasTransmission || data.materials.some((m) => m.alphaMode === 'BLEND'))
      throw Error('Blended and transmissive GLB materials require WebGPU')
    if (data.materials.some((m) => m.lighting && m.lighting !== 'PBR'))
      throw Error('Toon materials require WebGPU')
  }
  loadModel(url, { materialVariant } = {}) {
    return this.#enqueue(async () => {
      const data = await loadSingleModel(url, { materialVariant })
      this.#check()
      this.#validateModel(data)
      await this.#prepareModel()
      this.#pass().setModel(data)
      this.#model = data
      this.#modelURL = url
      this.#scene = undefined
      this.#casts = true
      if (this.#program) this.#gl.deleteProgram(this.#program)
      this.#program = this.#stages = undefined
      this.#panel?.refresh()
      return { triangles: data.vertices.length / modelTriangleFloats }
    })
  }
  getMaterials(assetId = '') {
    this.#check()
    if (this.#scene) return this.#scene.getMaterials(assetId)
    if (!this.#model || assetId) throw Error('No model material slots')
    return editableMaterials(this.#model.materials)
  }
  setMaterial(slot, material, assetId = '') {
    material = validateMaterial(material)
    return this.#enqueue(async () => {
      if (this.#scene) {
        const next = this.#scene.fork()
        const { model } = await next.setMaterial(assetId, slot, material)
        this.#check()
        this.#validateModel(model)
        this.#pass().setModel(model)
        this.#model = model
        this.#scene = next
        return
      }
      if (
        !this.#model ||
        assetId ||
        !Number.isInteger(slot) ||
        slot < 0 ||
        slot >= this.#model.materials.length
      )
        throw Error('Unknown model material slot')
      const data = { ...this.#model, materials: [...this.#model.materials] }
      data.materials[slot] = material
      this.#validateModel(data)
      packMaterials(data)
      this.#pass().setModel(data)
      this.#model = data
    })
  }
  setScene(assets, instances) {
    if (
      !Array.isArray(assets) ||
      !Array.isArray(instances) ||
      assets.length !== instances.length ||
      assets.length > 1 ||
      (assets.length && (!assets[0]?.url || !instances[0] || instances[0].skinSource !== undefined))
    )
      return Promise.reject(
        Error('WebGL 2 scenes require one rigid GLB instance or an empty scene'),
      )
    const [sources, input] = structuredClone([assets, instances])
    const casts = input[0]?.castShadow ?? true
    if (typeof casts !== 'boolean') return Promise.reject(Error('Invalid castShadow flag'))
    // GL uses the actual mesh for its depth map. Avoid building an unused shadow BVH.
    if (input.length) input[0].castShadow = false
    return this.#enqueue(async () => {
      let next
      if (input.length) {
        next = this.#scene?.fork() ?? new SceneData()
        const { model } = await next.build(sources, input)
        this.#check()
        if (next.players.size || model.skinInputs?.byteLength)
          throw Error('Animated GLB models require WebGPU')
        if (model !== this.#model) {
          this.#validateModel(model)
          await this.#prepareModel()
          this.#pass().setModel(model)
          this.#model = model
        }
      } else {
        this.#modelPass?.dispose()
        this.#model = this.#modelPass = undefined
      }
      this.#casts = casts
      this.#scene = next
      this.#modelURL = undefined
      if (this.#program) this.#gl.deleteProgram(this.#program)
      this.#program = this.#stages = undefined
    })
  }
  getSceneAssetBounds(id) {
    this.#check()
    return this.#scene?.assetBounds(id) ?? null
  }
  getSceneInstanceBounds(id) {
    this.#check()
    return this.#scene?.instanceBounds(id) ?? null
  }
  loadEnvironment(url) {
    return this.#enqueue(async () => {
      const environment = url ? await loadEnvironmentFile(url) : null
      this.#check()
      this.#modelPass?.setEnvironment(environment)
      this.#environment = environment
      this.#environmentURL = url
      this.#panel?.refresh()
    })
  }
  setEnvironment(value) {
    this.#check()
    this.#environmentSettings = copyEnvironment(value)
    this.#panel?.refresh()
  }
  getEnvironment() {
    this.#check()
    return { ...this.#environmentSettings }
  }
  setOcean(value) {
    this.#check()
    this.#ocean.setOcean(value)
    if (!this.#ocean.settings.enabled) {
      this.#oceanPass?.dispose()
      this.#oceanQueries?.dispose()
      this.#oceanPass = this.#oceanQueries = undefined
    }
  }
  getOceanSettings() {
    this.#check()
    return structuredClone(this.#ocean.settings)
  }
  setOceanTime(seconds) {
    this.#check()
    this.#ocean.setOceanTime(seconds)
  }
  setOceanVessel(value) {
    this.#check()
    this.#ocean.setOceanVessel(value)
  }
  setOceanDisturbances(values) {
    this.#check()
    this.#ocean.setOceanDisturbances(values)
  }
  sampleOcean(x, z) {
    this.#check()
    return this.#ocean.sampleOcean(x, z)
  }
  sampleOceanBatch(positions) {
    this.#check()
    return this.#ocean.sampleOceanBatch(positions)
  }
  async sampleOceanGPU(positions) {
    this.#check()
    const query = this.#ocean.query(positions, Math.floor((128 * 1024 * 1024) / 48))
    if (!query) return []
    return this.#enqueue(async () => {
      this.#oceanShaders ??= await readShaders(this.#shaderDirectory + 'ocean-webgl2.json')
      this.#check()
      this.#oceanQueries ??= createOceanQueries(this.#gl, this.#oceanShaders.query)
      return this.#oceanQueries.sample(query, waitForFrame)
    })
  }
  setShadows(value) {
    this.#check()
    this.#shadows = copyShadows({ ...this.#shadows, ...value })
  }
  getShadows() {
    this.#check()
    return copyShadows(this.#shadows)
  }
  setLighting(mode) {
    this.#check()
    if (mode !== 'unlit' && mode !== 'pbr')
      throw Error('Invalid lighting mode: expected unlit or pbr')
    this.#lighting = mode
    this.#panel?.refresh()
  }
  setDirectionalLight(light) {
    this.#check()
    this.#light = copyDirectionalLight(light)
    this.#panel?.refresh()
  }
  getDirectionalLight() {
    this.#check()
    return copyDirectionalLight(this.#light)
  }
  getRasterSettings() {
    this.#check()
    return { ...this.#raster }
  }
  setRasterSettings(value) {
    this.#check()
    const next = copyRasterSettings({ ...this.#raster, ...value })
    if (next.pipeline !== 'forward') throw Error(unsupported)
    this.#raster = next
  }
  setPostProcessing() {
    throw Error(unsupported)
  }
  getRenderMode() {
    return 'raster'
  }
  setRenderMode(mode) {
    this.#check()
    if (mode !== 'raster') throw Error(unsupported)
  }
  getAntiAliasing() {
    return { method: 'off' }
  }
  setAntiAliasing(settings) {
    this.#check()
    if (settings.method !== 'off') throw Error(unsupported)
  }

  setShader(shader) {
    return this.#enqueue(async () => {
      const { vert, frag } = await triangleStages(shader, this.getBackend())
      this.#check()
      const stages = { vert, frag }
      const next = link(this.#gl, stages)
      if (this.#program) this.#gl.deleteProgram(this.#program)
      this.#program = next
      this.#stages = stages
      this.#modelPass?.dispose()
      this.#scene = this.#modelPass = this.#model = this.#modelURL = undefined
      this.#environment = this.#environmentURL = undefined
      this.#panel?.refresh()
    })
  }
  getClearColor() {
    this.#check()
    return [...this.#clear]
  }
  setClearColor(color) {
    this.#check()
    this.#clear = copyClearColor(color)
    this.#panel?.refresh()
  }
  getRenderScale() {
    this.#check()
    return this.#scale
  }
  setRenderScale(scale) {
    this.#check()
    validateRenderScale(scale)
    this.#scale = scale
  }
  setViewport(value) {
    this.#check()
    this.#viewport = copyViewport(value)
  }
  getViewport() {
    this.#check()
    return this.#viewport && { ...this.#viewport }
  }
  getCamera() {
    this.#check()
    return { ...this.#camera, target: [...this.#camera.target] }
  }
  setCamera(value) {
    this.#check()
    const camera = { ...this.#camera, ...value }
    validateCamera(camera)
    this.#camera = { ...camera, target: [...(camera.target || [0, 0, 0])] }
    this.#viewCamera = undefined
    this.#orbitControls?.resetView()
    this.#panel?.refresh()
  }
  getViewCamera() {
    this.#check()
    return copyViewCamera(this.#viewCamera || cameraFromOrbit(this.#camera))
  }
  setViewCamera(value) {
    this.#check()
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('Camera settings must be an object')
    this.#viewCamera = copyViewCamera({ ...this.getViewCamera(), ...value })
    this.disableOrbitControls()
  }
  enableOrbitControls(options = {}) {
    this.#check()
    this.disableOrbitControls()
    const controls = attachRendererOrbit(this.#canvas, this, options, (camera) => {
      this.#viewCamera = camera
    })
    this.#orbitControls = controls
    return () => {
      if (this.#orbitControls === controls) this.disableOrbitControls()
    }
  }
  disableOrbitControls() {
    this.#orbitControls?.dispose()
    this.#orbitControls = undefined
  }
  #drawModel(v, camera, world, mirrorLevel) {
    if (!this.#model && !this.#environment) return
    this.#pass().draw(
      this.#model ?? empty,
      camera,
      v.width / v.height,
      this.#lighting,
      this.#light,
      this.#environment,
      this.#environmentSettings,
      world,
      mirrorLevel,
    )
  }
  drawFrame(onSubmitted) {
    return this.#enqueue(async () => {
      if (this.#ocean.settings.enabled) {
        this.#oceanShaders ??= await readShaders(this.#shaderDirectory + 'ocean-webgl2.json')
        if (this.#environment && !this.#modelShaders) await this.#prepareModel()
        this.#check()
      }
      if (!this.#model && !this.#stages && !this.#ocean.settings.enabled)
        throw Error('Call setShader, loadModel or enable the ocean first')
      const size = resizeCanvas(this.#canvas, this.#scale, this.#limit)
      if (!size) return 'skipped'
      const v = resolveViewport(this.#viewport, size.width, size.height)
      if (!v.width || !v.height) return 'skipped'
      const gl = this.#gl
      const world = this.#scene?.pickInstances[0].world
      const camera = this.getViewCamera()
      if (this.#ocean.settings.enabled) {
        // Context restoration can re-upload textures and reset GL bindings.
        // Finish those uploads before binding either ocean framebuffer.
        const modelPass = this.#model || this.#environment ? this.#pass() : null
        this.#oceanPass ??= createWebGL2OceanPass(gl, this.#oceanShaders)
        this.#oceanPass.draw(
          this.#ocean,
          {
            ...size,
            viewport: v,
            camera,
            light: this.#light,
            shadows: this.#shadows,
            environment: this.#environmentSettings,
            hdr: false,
            clear: this.#clear,
            cube: this.#environment && modelPass.environmentCube,
            mipCount: this.#environment?.mips.length,
          },
          () => this.#drawModel(v, camera, world),
          this.#model &&
            this.#casts &&
            ((matrix) => modelPass.drawCaster(this.#model, matrix, world)),
          this.#model && ((level) => this.#drawModel(v, camera, world, level)),
        )
      } else {
        gl.viewport(v.x, size.height - v.y - v.height, v.width, v.height)
        gl.clearColor(...this.#clear)
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        if (this.#model) this.#drawModel(v, camera, world)
        else {
          this.#program ??= link(gl, this.#stages)
          gl.useProgram(this.#program)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
          gl.useProgram(null)
        }
      }
      const error = gl.getError()
      if (error !== gl.NO_ERROR) throw Error('WebGL 2 draw failed: ' + error)
      onSubmitted?.()
      await waitForFrame(gl)
      return 'rendered'
    })
  }
  async waitIdle() {
    this.#check()
    await this.#tail
    this.#check()
  }
  enableParameterPanel(options = {}) {
    this.#check()
    this.disableParameterPanel()
    const panel = attachParameterPanel(
      this.#canvas,
      {
        getMode: () => ({
          renderMode: 'raster',
          camera: !!this.#model,
          lighting: !!this.#model && this.#lighting === 'pbr',
          environment: !!this.#environment,
        }),
        getAssets: () => ({ model: this.#modelURL, environment: this.#environmentURL }),
        loadModel: (url) => this.loadModel(url),
        loadEnvironment: (url) => this.loadEnvironment(url),
        getCamera: () => this.getCamera(),
        setCamera: (value) => this.setCamera(value),
        getLight: () => this.getDirectionalLight(),
        setLight: (value) => this.setDirectionalLight(value),
        getEnvironment: () => this.getEnvironment(),
        setEnvironment: (value) => this.setEnvironment(value),
        getClear: () => this.getClearColor(),
        setClear: (value) => this.setClearColor(value),
        drawFrame: () => this.drawFrame(),
      },
      options,
    )
    this.#panel = panel
    return () => {
      panel.dispose()
      if (this.#panel === panel) this.#panel = undefined
    }
  }
  disableParameterPanel() {
    this.#panel?.dispose()
    this.#panel = undefined
  }
  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.disableParameterPanel()
    this.disableOrbitControls()
    this.#modelPass?.dispose()
    this.#oceanPass?.dispose()
    this.#oceanQueries?.dispose()
    this.#scene = this.#oceanPass = this.#oceanQueries = this.#oceanShaders = undefined
    this.#modelPass = this.#modelShaders = this.#model = this.#environment = undefined
    this.#canvas.removeEventListener('webglcontextlost', this.#lost)
    if (this.#program) this.#gl.deleteProgram(this.#program)
    this.#program = this.#stages = undefined
  }
}

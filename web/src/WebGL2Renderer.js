import { copyViewport, resolveViewport } from './Camera.js'
import { attachParameterPanel } from './ParameterPanel.js'
import {
  copyClearColor,
  resizeCanvas,
  triangleStages,
  validateRenderScale,
} from './RendererCommon.js'

const unsupported = 'WebGL 2 currently supports the triangle only. This feature requires WebGPU.'

export function createWebGL2Renderer(canvas, powerPreference, fallbackReason = '') {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference,
  })
  if (!gl) throw Error('Cannot create a WebGL 2 canvas context')
  return new WebGL2Renderer(canvas, gl, fallbackReason)
}

function link(gl, { vert, frag }) {
  const program = gl.createProgram()
  if (!program) throw Error('Unable to allocate WebGL 2 program')
  try {
    for (const [type, source, label] of [
      [gl.VERTEX_SHADER, vert, 'vertex'],
      [gl.FRAGMENT_SHADER, frag, 'fragment'],
    ]) {
      const shader = gl.createShader(type)
      if (!shader) throw Error('Unable to allocate WebGL 2 shader')
      try {
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw Error('GLSL ' + label + ' shader failed: ' + gl.getShaderInfoLog(shader))
        gl.attachShader(program, shader)
      } finally {
        gl.deleteShader(shader)
      }
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error('GLSL link failed: ' + gl.getProgramInfoLog(program))
    return program
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  }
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
      await new Promise((resolve) => setTimeout(resolve, 1))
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
  #clear = [0.025, 0.035, 0.055, 1]
  #scale = 1
  #viewport = null
  #panel
  #tail = Promise.resolve()
  #disposed = false
  #lost = (event) => {
    event.preventDefault()
    this.#program = undefined
  }

  constructor(canvas, gl, fallbackReason) {
    this.#canvas = canvas
    this.#gl = gl
    this.#fallbackReason = fallbackReason
    this.#limit = Math.min(
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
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
      models: false,
      ocean: false,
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
    return { supported: false, backend: this.getBackend(), modes: [], reason: unsupported }
  }
  getHybridCapabilities() {
    this.#check()
    return { supported: false, reason: unsupported }
  }
  getRasterCapabilities() {
    this.#check()
    return { forward: false, deferred: false, gBuffer: false, reason: unsupported }
  }
  async loadModel() {
    throw Error(unsupported)
  }
  async setScene() {
    throw Error(unsupported)
  }
  async loadEnvironment() {
    throw Error(unsupported)
  }
  setOcean() {
    throw Error(unsupported)
  }
  setLighting() {
    throw Error(unsupported)
  }
  setRasterSettings() {
    throw Error(unsupported)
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
  drawFrame(onSubmitted) {
    return this.#enqueue(async () => {
      if (!this.#stages) throw Error('Call setShader first')
      const size = resizeCanvas(this.#canvas, this.#scale, this.#limit)
      if (!size) return 'skipped'
      const v = resolveViewport(this.#viewport, size.width, size.height)
      if (!v.width || !v.height) return 'skipped'
      const gl = this.#gl
      // Context restoration invalidates linked programs. Keep the last good source.
      this.#program ??= link(gl, this.#stages)
      gl.viewport(v.x, size.height - v.y - v.height, v.width, v.height)
      gl.clearColor(...this.#clear)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.useProgram(this.#program)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.useProgram(null)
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
    if (options.models?.length || options.environments?.length) throw Error(unsupported)
    this.disableParameterPanel()
    const panel = attachParameterPanel(
      this.#canvas,
      {
        getMode: () => ({ renderMode: 'raster' }),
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
    this.#canvas.removeEventListener('webglcontextlost', this.#lost)
    if (this.#program) this.#gl.deleteProgram(this.#program)
    this.#program = this.#stages = undefined
  }
}

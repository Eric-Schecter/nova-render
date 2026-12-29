import { oceanGrid, oceanMipmaps } from './OceanGeometry.js'
import { frameBytes, decodeOceanSamples } from './OceanSurface.js'
import { link, resources } from './WebGL2Program.js'

// The caster and opaque snapshot are regular depth textures. The comparison
// sampler uses hardware PCF, the other one is read with HLSL Texture2D.Load.
function depthTarget(gl, own, width, height, compare = false) {
  const fbo = own('Framebuffer')
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  const texture = own('Texture')
  const target = gl.TEXTURE_2D
  gl.bindTexture(target, texture)
  gl.texStorage2D(target, 1, gl.DEPTH_COMPONENT32F, width, height)
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, compare ? gl.LINEAR : gl.NEAREST)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, compare ? gl.LINEAR : gl.NEAREST)
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  if (compare) gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, target, texture, 0)
  gl.drawBuffers([gl.NONE])
  gl.readBuffer(gl.NONE)
  checkTarget(gl)
  return { fbo, texture }
}

function checkTarget(gl) {
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error('Incomplete WebGL 2 ocean framebuffer')
}

function sceneTargets(gl, width, height, linearFormat) {
  return resources(gl, (own) => {
    const snapshot = depthTarget(gl, own, width, height)
    if (linearFormat)
      return { ...colorDepth(gl, own, width, height, linearFormat), snapshot, linearFormat }
    const fbo = own('Framebuffer')
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    for (const [point, format] of [
      [gl.COLOR_ATTACHMENT0, gl.RGBA8],
      [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT32F],
    ]) {
      const rb = own('Renderbuffer')
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb)
      gl.renderbufferStorage(gl.RENDERBUFFER, format, width, height)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, rb)
    }
    checkTarget(gl)
    return { width, height, fbo, snapshot, linearFormat }
  })
}

// Only the main scene needs multisampling. Match both resolve formats exactly
// and keep the shadow, mirror and sampled depths single-sampled.
function multisampleTarget(gl, width, height, format) {
  if (Math.max(width, height) > gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) return null
  const attachments = [
    [gl.COLOR_ATTACHMENT0, format],
    [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT32F],
  ]
  for (const [, type] of attachments) {
    const counts = gl.getInternalformatParameter(gl.RENDERBUFFER, type, gl.SAMPLES)
    if (!counts?.includes(4)) return null
  }
  let target
  try {
    target = resources(gl, (own) => {
      const fbo = own('Framebuffer')
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      for (const [point, type] of attachments) {
        const rb = own('Renderbuffer')
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb)
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, type, width, height)
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, rb)
      }
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
      return { fbo, complete }
    })
  } catch (error) {
    // A supported format pair can still exceed the device's allocation budget.
    // resources() releases partially allocated attachments before throwing.
    if (gl.isContextLost()) throw error
    return null
  }
  if (target.complete) return target
  target.dispose()
  return null
}

function linearTexture(gl, own, format, width, height) {
  const texture = own('Texture')
  const target = gl.TEXTURE_2D
  gl.bindTexture(target, texture)
  gl.texStorage2D(target, 1, format, width, height)
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return texture
}

function colorDepth(gl, own, width, height, format) {
  const { fbo, texture: depth } = depthTarget(gl, own, width, height)
  const color = linearTexture(gl, own, format, width, height)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0)
  gl.drawBuffers([gl.COLOR_ATTACHMENT0])
  gl.readBuffer(gl.COLOR_ATTACHMENT0)
  checkTarget(gl)
  return { fbo, color, depth, width, height, format }
}

function uploadProfile(gl, { width, height, pixels }) {
  return resources(gl, (own) => {
    const texture = linearTexture(gl, own, gl.R8, width, height)
    const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    try {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.UNSIGNED_BYTE, pixels)
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment)
    }
    return { texture, pixels, width, height }
  })
}

function rings(gl, quality, extent) {
  const { vertices, indices } = oceanGrid(quality, extent)
  return resources(gl, (own) => {
    const vao = own('VertexArray')
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, own('Buffer'))
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, own('Buffer'))
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)
    return { vao, quality, extent, count: indices.length }
  })
}

function oceanProgram(gl, own, stages, feedback) {
  const program = own('Program', link(gl, stages, feedback))
  const block = gl.getUniformBlockIndex(program, 'type_OceanFrame')
  if (
    block === gl.INVALID_INDEX ||
    gl.getActiveUniformBlockParameter(program, block, gl.UNIFORM_BLOCK_DATA_SIZE) !== frameBytes
  )
    throw Error('Unexpected WebGL 2 ocean uniform layout')
  gl.uniformBlockBinding(program, block, 0)
  const names = [
    'opaqueDepth',
    'microWaves',
    'oceanEnvironment',
    'casterMap',
    'vesselColor',
    'vesselDepth',
    'hullProfile',
  ]
  gl.useProgram(program)
  try {
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < count; i++) {
      const { name, type } = gl.getActiveUniform(program, i)
      if (![gl.SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_2D_SHADOW].includes(type)) continue
      const unit = names.findIndex((n) => name.includes(n))
      if (unit < 0) throw Error('Unknown ocean sampler: ' + name)
      gl.uniform1i(gl.getUniformLocation(program, name), unit)
    }
  } finally {
    gl.useProgram(null)
  }
  return program
}

export function createWebGL2OceanPass(gl, shaders) {
  const gpu = resources(gl, (own) => {
    const water = oceanProgram(gl, own, shaders.water)
    const sky = oceanProgram(gl, own, shaders.sky)
    const constants = own('Buffer')
    gl.bindBuffer(gl.UNIFORM_BUFFER, constants)
    gl.bufferData(gl.UNIFORM_BUFFER, frameBytes, gl.DYNAMIC_DRAW)
    const detail = own('Texture')
    gl.bindTexture(gl.TEXTURE_2D, detail)
    for (const { size, mipLevel, data } of oceanMipmaps())
      gl.texImage2D(
        gl.TEXTURE_2D,
        mipLevel,
        gl.RGBA8,
        size,
        size,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data,
      )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    // Even a branch that doesn't sample its texture needs a complete GL binding.
    const blankCube = own('Texture')
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, blankCube)
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, gl.RGBA8, 1, 1)
    const blank = linearTexture(gl, own, gl.RGBA8, 1, 1)
    return { water, sky, constants, detail, blankCube, blank }
  })
  let scene, msaa, grid, shadow, mirror, profile, compositeFormat
  function draw(surface, frame, drawOpaque, drawCaster, drawReflection) {
    const { width, height, viewport: v, clear, cube, mipCount, composite } = frame
    // Callers with their own display transform receive a sampleable linear
    // scene and both depths. sRGB8 preserves dark tones on non-float devices
    // (automatic encode on write and decode on sample, highlights clip at 1).
    if (composite && !compositeFormat)
      compositeFormat =
        gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
          ? gl.RGBA16F
          : gl.SRGB8_ALPHA8
    const linearFormat = composite ? compositeFormat : null
    const { quality } = surface.settings
    const { uniform, matrix, extent, size, caster } = surface.frame(
      { ...frame, hdr: !!composite },
      v,
      mipCount,
      !!drawCaster,
      !!drawReflection,
    )
    if (grid?.quality !== quality || grid.extent !== extent) {
      grid?.dispose()
      grid = null
      grid = rings(gl, quality, extent)
    }
    if (scene?.width !== width || scene.height !== height || scene.linearFormat !== linearFormat) {
      msaa?.dispose()
      msaa = undefined
      scene?.dispose()
      scene = null
      scene = sceneTargets(gl, width, height, linearFormat)
    }
    if (linearFormat && frame.sampleCount === 4) {
      // null records an unsupported target until the format or dimensions change.
      if (msaa === undefined) msaa = multisampleTarget(gl, width, height, linearFormat)
    } else if (msaa) {
      msaa.dispose()
      msaa = undefined
    }
    const renderTarget = msaa?.fbo ?? scene.fbo
    const resolution = caster ? size : 1
    if (shadow?.resolution !== resolution) {
      shadow?.dispose()
      shadow = null
      shadow = resources(gl, (own) => ({
        ...depthTarget(gl, own, resolution, resolution, true),
        resolution,
      }))
    }
    const chart = surface.vessel?.hullProfile
    if (
      profile &&
      (profile.pixels !== chart?.pixels ||
        profile.width !== chart.width ||
        profile.height !== chart.height)
    ) {
      profile.dispose()
      profile = null
    }
    if (chart && !profile) profile = uploadProfile(gl, chart)
    const reflect = surface.vessel?.reflection && surface.settings.reflections && drawReflection
    const w = Math.ceil(v.width / 3),
      h = Math.ceil(v.height / 3)
    const format = linearFormat || gl.RGBA8
    if (
      mirror &&
      (!reflect || mirror.width !== w || mirror.height !== h || mirror.format !== format)
    ) {
      mirror.dispose()
      mirror = null
    }
    if (reflect && !mirror) mirror = resources(gl, (own) => colorDepth(gl, own, w, h, format))
    const blit = (dest, mask) => {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dest)
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, mask, gl.NEAREST)
    }
    try {
      if (caster) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.fbo)
        gl.viewport(0, 0, size, size)
        gl.clear(gl.DEPTH_BUFFER_BIT)
        drawCaster(matrix)
      }
      if (mirror) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, mirror.fbo)
        gl.viewport(0, 0, w, h)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        drawReflection(surface.settings.seaLevel)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, renderTarget)
      gl.viewport(v.x, height - v.y - v.height, v.width, v.height)
      gl.clearColor(...clear)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      drawOpaque()
      // Keep depth testing against the original hull while sampling a separate
      // snapshot for absorption and contact foam. No feedback or CPU readback.
      blit(scene.snapshot.fbo, gl.DEPTH_BUFFER_BIT)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, renderTarget)
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, gpu.constants)
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, uniform)
      const textures = [
        scene.snapshot.texture,
        gpu.detail,
        cube ?? gpu.blankCube,
        shadow.texture,
        mirror?.color ?? gpu.blank,
        mirror?.depth ?? gpu.blank,
        profile?.texture ?? gpu.blank,
      ]
      textures.forEach((texture, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(unit === 2 ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D, texture)
      })
      gl.enable(gl.DEPTH_TEST)
      if (!cube) {
        gl.depthFunc(gl.EQUAL)
        gl.depthMask(false)
        gl.useProgram(gpu.sky)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.depthMask(true)
      }
      gl.depthFunc(gl.LESS)
      gl.useProgram(gpu.water)
      gl.bindVertexArray(grid.vao)
      gl.drawElements(gl.TRIANGLES, grid.count, gl.UNSIGNED_INT, 0)
      if (msaa) {
        // Resolve only after water has depth-tested against the original samples.
        blit(scene.fbo, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT])
      } else if (!composite) blit(null, gl.COLOR_BUFFER_BIT)
    } finally {
      gl.depthMask(true)
      gl.disable(gl.DEPTH_TEST)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindVertexArray(null)
      gl.useProgram(null)
      gl.activeTexture(gl.TEXTURE0)
    }
    // Borrowed targets stay valid until the next draw or disposal.
    composite?.({
      color: scene.color,
      depth: scene.depth,
      opaque: scene.snapshot.texture,
      sampleCount: msaa ? 4 : 1,
      hdr: linearFormat === gl.RGBA16F,
      shadow: caster ? shadow.texture : null,
      matrix,
    })
    return scene.snapshot.texture
  }
  return {
    draw,
    dispose() {
      msaa?.dispose()
      scene?.dispose()
      grid?.dispose()
      shadow?.dispose()
      mirror?.dispose()
      profile?.dispose()
      gpu.dispose()
    },
  }
}

// Run the shared inverse Gerstner solve without compute or float render targets.
// Only explicit SDK validation queries take this readback path.
export function createOceanQueries(gl, stages) {
  return resources(gl, (own) => {
    const program = oceanProgram(gl, own, stages, ['novaV0', 'novaV1', 'novaV2'])
    const constants = own('Buffer')
    const input = own('Buffer')
    const output = own('Buffer')
    const vao = own('VertexArray')
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, input)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0)
    return {
      async sample({ args, points, count }, waitForFrame) {
        const data = new Float32Array(count * 12)
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, constants)
        gl.bufferData(gl.UNIFORM_BUFFER, args, gl.STREAM_DRAW)
        gl.bindBuffer(gl.ARRAY_BUFFER, input)
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STREAM_DRAW)
        const target = gl.TRANSFORM_FEEDBACK_BUFFER
        gl.bindBufferBase(target, 0, output)
        gl.bufferData(target, data.byteLength, gl.STREAM_READ)
        gl.bindVertexArray(vao)
        gl.useProgram(program)
        gl.enable(gl.RASTERIZER_DISCARD)
        gl.beginTransformFeedback(gl.POINTS)
        gl.drawArrays(gl.POINTS, 0, count)
        gl.endTransformFeedback()
        gl.disable(gl.RASTERIZER_DISCARD)
        gl.useProgram(null)
        gl.bindVertexArray(null)
        gl.bindBufferBase(target, 0, null)
        await waitForFrame(gl)
        if (!gl.isBuffer(output)) throw Error('Ocean query cancelled')
        gl.bindBuffer(target, output)
        gl.getBufferSubData(target, 0, data)
        gl.bindBuffer(target, null)
        const error = gl.getError()
        if (error !== gl.NO_ERROR) throw Error('WebGL 2 ocean query failed: ' + error)
        return decodeOceanSamples(data)
      },
    }
  })
}

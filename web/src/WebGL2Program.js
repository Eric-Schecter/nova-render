export function link(gl, { vert, frag }, feedback) {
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
    if (feedback) gl.transformFeedbackVaryings(program, feedback, gl.INTERLEAVED_ATTRIBS)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error('GLSL link failed: ' + gl.getProgramInfoLog(program))
    return program
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  }
}

// Keep incomplete replacements separate so failed uploads leave the last
// working model in place. Handles are discarded on WebGL context loss.
export function resources(gl, create) {
  const cleanup = []
  function own(type, handle = gl['create' + type]()) {
    if (!handle) throw Error('WebGL 2 could not allocate ' + type)
    cleanup.push(() => gl['delete' + type](handle))
    return handle
  }
  function dispose() {
    for (const release of cleanup.splice(0)) release()
  }
  try {
    const result = create(own)
    const error = gl.getError()
    if (error !== gl.NO_ERROR) throw Error('WebGL 2 resource creation failed: ' + error)
    return { ...result, dispose }
  } catch (error) {
    dispose()
    throw error
  } finally {
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindRenderbuffer(gl.RENDERBUFFER, null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null)
  }
}

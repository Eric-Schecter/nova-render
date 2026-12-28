export function link(gl, { vert, frag }) {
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

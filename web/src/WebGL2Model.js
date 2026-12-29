import { modelVertexFloats } from './ModelVertex.js'
import { sceneUniforms } from './ModelData.js'
import { mirrorOceanScene } from './OceanVessel.js'
import { instanceNormal } from './SceneData.js'
import { materialMipmaps } from './TextureFiltering.js'
import { fallbackEnvironment } from './EnvironmentData.js'
import { copySceneLights, lightRecords, maxSceneLights } from './Lighting.js'
import { link, resources } from './WebGL2Program.js'

// Same order as MaterialData.materialTextureKeys. SPIRV-Cross emits a second
// sampler for unfiltered Load/GetDimensions calls on the same HLSL texture.
const maps = [
  'baseTexture',
  'normalTexture',
  'materialTexture',
  'occlusionTexture',
  'emissiveTexture',
  'coatStrengthTexture',
  'coatRoughnessTexture',
  'coatNormalTexture',
  'materialRows',
]
const cubeUnit = maps.length
// Scene plus the WebGL 2 per-draw world and inverse-transpose matrices.
const sceneFloats = 96 + 16 + 16
function bindProgram(gl, stages) {
  const program = link(gl, stages)
  try {
    gl.useProgram(program)
    const block = gl.getUniformBlockIndex(program, 'type_Scene')
    if (
      block === gl.INVALID_INDEX ||
      gl.getActiveUniformBlockParameter(program, block, gl.UNIFORM_BLOCK_DATA_SIZE) !==
        sceneFloats * 4
    )
      throw Error('Unexpected WebGL 2 model scene layout')
    gl.uniformBlockBinding(program, block, 0)
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < count; i++) {
      const { name, type } = gl.getActiveUniform(program, i)
      if (type !== gl.SAMPLER_2D && type !== gl.SAMPLER_CUBE) continue
      const unit =
        type === gl.SAMPLER_CUBE
          ? cubeUnit
          : name.includes('pathTexture')
            ? 0
            : maps.findIndex((map) => name.includes(map))
      if (unit < 0) throw Error('Unknown WebGL 2 material sampler: ' + name)
      gl.uniform1i(gl.getUniformLocation(program, name), unit)
    }
    return program
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  } finally {
    gl.useProgram(null)
  }
}

function uploadModel(gl, data) {
  return resources(gl, (own) => {
    const { vertices, images, materialRecords } = data
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    if (images.some((im) => im.width > limit || im.height > limit))
      throw Error('WebGL 2 model texture exceeds the device limit of ' + limit + ' pixels')
    const vao = own('VertexArray')
    gl.bindVertexArray(vao)
    const vertexBuffer = own('Buffer')
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
    for (let i = 0; i < 5; ++i) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, modelVertexFloats * 4, i * 16)
    }
    // Expanded line quads need the opposite endpoint. Avoid allocating this
    // attribute for ordinary triangle meshes and points.
    const count = vertices.length / modelVertexFloats
    let ends
    for (let i = 0; i < count; i++) {
      const offset = i * modelVertexFloats
      if (vertices[offset + 14] < 0.5 || vertices[offset + 15] < 1.5) continue
      ends ??= new Float32Array(count * 3)
      const corner = vertices[offset + 14] - 1
      const other = (i - corner + (corner === 1 || corner >= 4 ? 0 : 1)) * modelVertexFloats
      ends.set(vertices.subarray(other, other + 3), i * 3)
    }
    if (ends) {
      gl.bindBuffer(gl.ARRAY_BUFFER, own('Buffer'))
      gl.bufferData(gl.ARRAY_BUFFER, ends, gl.STATIC_DRAW)
      gl.enableVertexAttribArray(5)
      gl.vertexAttribPointer(5, 3, gl.FLOAT, false, 0, 0)
    }
    const ext = gl.getExtension('EXT_texture_filter_anisotropic')
    const anisotropy = ext && Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT))
    const textures = images.map((image, slot) => {
      const texture = own('Texture')
      const target = gl.TEXTURE_2D
      gl.bindTexture(target, texture)
      const format = slot === 0 || slot === 4 ? gl.SRGB8_ALPHA8 : gl.RGBA8
      const gpuMips = image.pixels && image.width * image.height >= 2048 * 2048
      const levels = gpuMips ? [image] : materialMipmaps(image, slot)
      gl.texStorage2D(
        target,
        1 + Math.floor(Math.log2(Math.max(image.width, image.height))),
        format,
        image.width,
        image.height,
      )
      for (const [index, level] of levels.entries()) {
        gl.texSubImage2D(
          target,
          index,
          0,
          0,
          level.width,
          level.height,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          level.pixels,
        )
      }
      if (gpuMips) gl.generateMipmap(target)
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      if (ext) gl.texParameterf(target, ext.TEXTURE_MAX_ANISOTROPY_EXT, anisotropy)
      return texture
    })
    const rows = own('Texture')
    gl.bindTexture(gl.TEXTURE_2D, rows)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      12,
      materialRecords.length / 48,
      0,
      gl.RGBA,
      gl.FLOAT,
      materialRecords,
    )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    textures.push(rows)
    const capacity = vertices.byteLength
    let staging
    function writeVertices(byteOffset, source, first = 0, length = source.length - first) {
      if (!(source instanceof Float32Array))
        throw TypeError('Expected packed Float32Array vertices')
      if (
        !Number.isInteger(byteOffset) ||
        byteOffset < 0 ||
        byteOffset % 4 ||
        !Number.isInteger(first) ||
        first < 0 ||
        !Number.isInteger(length) ||
        length < 0 ||
        first + length > source.length ||
        byteOffset + length * 4 > capacity
      )
        throw RangeError('Vertex update outside the WebGL 2 buffer')
      if (!length) return
      // Re-specify a small stream buffer instead of stalling on an in-flight
      // model VBO. Ordered GPU copies preserve untouched vertices and the VAO.
      staging ??= own('Buffer')
      gl.bindBuffer(gl.COPY_READ_BUFFER, staging)
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, vertexBuffer)
      try {
        gl.bufferData(gl.COPY_READ_BUFFER, source, gl.STREAM_DRAW, first, length)
        gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, byteOffset, length * 4)
      } finally {
        gl.bindBuffer(gl.COPY_READ_BUFFER, null)
        gl.bindBuffer(gl.COPY_WRITE_BUFFER, null)
      }
    }
    return { vao, count, textures, vertexBuffer, materialTexture: rows, writeVertices }
  })
}

function uploadEnvironment(gl, environment) {
  return resources(gl, (own) => {
    function cube(mips) {
      const texture = own('Texture')
      const target = gl.TEXTURE_CUBE_MAP
      gl.bindTexture(target, texture)
      gl.texStorage2D(target, mips.length, gl.RGBA16F, mips[0].size, mips[0].size)
      for (const [level, { size, pixels }] of mips.entries()) {
        const face = size * size * 4
        const values = new Uint16Array(pixels.buffer, pixels.byteOffset, 6 * face)
        for (let i = 0; i < 6; i++)
          gl.texSubImage2D(
            gl.TEXTURE_CUBE_MAP_POSITIVE_X + i,
            level,
            0,
            0,
            size,
            size,
            gl.RGBA,
            gl.HALF_FLOAT,
            values,
            i * face,
          )
      }
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      return texture
    }
    const { mips, backgroundMips = mips } = environment || fallbackEnvironment
    const lighting = cube(mips)
    return { lighting, background: backgroundMips === mips ? lighting : cube(backgroundMips) }
  })
}

// A separate program keeps the one-light and caster paths free of this UBO.
// The same light list can be bound again after an intervening shadow pass.
function forwardLighting(gl, shaders, core) {
  const frag = core ? shaders.coreLightsFrag : shaders.lightsFrag
  if (!frag) throw Error('WebGL 2 forward light shader missing')
  return resources(gl, (own) => {
    const program = own('Program', bindProgram(gl, { vert: shaders.vert, frag }))
    const index = gl.getUniformBlockIndex(program, 'type_ForwardLights')
    const bytes = 16 + 192 * maxSceneLights
    if (
      index === gl.INVALID_INDEX ||
      gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_DATA_SIZE) !== bytes
    )
      throw Error('Unexpected WebGL 2 forward light layout')
    gl.uniformBlockBinding(program, index, 1)
    const buffer = own('Buffer')
    gl.bindBuffer(gl.UNIFORM_BUFFER, buffer)
    gl.bufferData(gl.UNIFORM_BUFFER, bytes, gl.DYNAMIC_DRAW)
    gl.bindBuffer(gl.UNIFORM_BUFFER, null)
    return { program, buffer }
  })
}

export function createWebGL2ModelPass(gl, shaders) {
  const program = bindProgram(gl, shaders)
  let sky, caster, model, cubes
  const programs = new Map()
  let lightRows, forward
  let useLights = false
  let prepass = false
  function uploadLights() {
    const core = !!(model?.core && shaders.coreLightsFrag)
    if (!programs.has(core)) programs.set(core, forwardLighting(gl, shaders, core))
    forward = programs.get(core)
    gl.bindBuffer(gl.UNIFORM_BUFFER, forward.buffer)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, new Float32Array([lightRows.length / 48]))
    if (lightRows.length) gl.bufferSubData(gl.UNIFORM_BUFFER, 16, lightRows)
    gl.bindBuffer(gl.UNIFORM_BUFFER, null)
  }
  const values = new Float32Array(sceneFloats)
  const uniform = gl.createBuffer()
  if (!uniform) {
    gl.deleteProgram(program)
    throw Error('WebGL 2 could not allocate scene uniforms')
  }
  gl.bindBuffer(gl.UNIFORM_BUFFER, uniform)
  gl.bufferData(gl.UNIFORM_BUFFER, values.byteLength, gl.DYNAMIC_DRAW)
  gl.bindBuffer(gl.UNIFORM_BUFFER, null)
  function bindScene(world) {
    values[35] = world ? 1 : 2 // Rigid instance or single model with material records.
    values[75] = 0 // No raster globals or shadow BVH.
    if (world) {
      values.set(world, 96)
      values.set(instanceNormal(world), 112)
    }
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, uniform)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, values)
    model?.textures.forEach((texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture)
    })
  }
  function drawRanges() {
    if (model.ranges) {
      for (const { firstVertex, vertexCount } of model.ranges)
        gl.drawArrays(gl.TRIANGLES, firstVertex, vertexCount)
    } else gl.drawArrays(gl.TRIANGLES, 0, model.count)
  }
  function coverageProgram() {
    return (caster ??= bindProgram(gl, { vert: shaders.vert, frag: shaders.casterFrag }))
  }
  function drawDepth() {
    // Only prefill opaque depth. Custom blend, stencil or bias state belongs to the caller.
    if (
      gl.isEnabled(gl.BLEND) ||
      gl.isEnabled(gl.STENCIL_TEST) ||
      gl.isEnabled(gl.POLYGON_OFFSET_FILL)
    )
      return
    // Keep the actual camera, draw ranges and material coverage, including alpha cutouts.
    gl.useProgram(coverageProgram())
    gl.colorMask(false, false, false, false)
    gl.enable(gl.POLYGON_OFFSET_FILL)
    // Bias only the prefill away from the camera. The normal LESS draw still
    // writes the exact depth and resolves coplanar faces in submission order.
    gl.polygonOffset(0, 2)
    try {
      drawRanges()
    } finally {
      // The opt-in pass owns these states. Querying them stalls the command queue.
      gl.polygonOffset(0, 0)
      gl.disable(gl.POLYGON_OFFSET_FILL)
      gl.colorMask(true, true, true, true)
    }
  }
  function drawMesh(shader, depthFirst = false) {
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LESS)
    gl.bindVertexArray(model.vao)
    if (depthFirst) drawDepth()
    gl.useProgram(shader)
    drawRanges()
    gl.bindVertexArray(null)
    gl.useProgram(null)
    gl.disable(gl.DEPTH_TEST)
    gl.activeTexture(gl.TEXTURE0)
  }
  return {
    get vertexBuffer() {
      return model?.vertexBuffer
    },
    writeVertices(byteOffset, source, first, length) {
      if (!model) throw Error('No WebGL 2 model loaded')
      model.writeVertices(byteOffset, source, first, length)
    },
    get materialTexture() {
      return model?.materialTexture
    },
    setDrawRanges(ranges) {
      if (!model) throw Error('No WebGL 2 model loaded')
      if (ranges != null) {
        for (const { firstVertex, vertexCount } of ranges)
          if (
            !Number.isInteger(firstVertex) ||
            !Number.isInteger(vertexCount) ||
            firstVertex < 0 ||
            vertexCount < 0 ||
            firstVertex + vertexCount > model.count
          )
            throw RangeError('Draw range outside the WebGL 2 model')
      }
      model.ranges = ranges
    },
    setLights(lights, { depthPrepass = false } = {}) {
      if (lights == null) {
        useLights = false
        return
      }
      const scene = copySceneLights(lights)
      if (scene.some((l) => l.enabled && (l.type === 'rectangle' || l.castShadow)))
        throw Error('WebGL 2 forward lights support unshadowed directional, point and spot lights')
      lightRows = lightRecords(scene)
      prepass = !!shaders.casterFrag && depthPrepass
      uploadLights()
      useLights = true
    },
    setModel(data) {
      const next = uploadModel(gl, data)
      next.core =
        data.materials?.length &&
        data.materials.every(
          (m) =>
            m.clearcoatFactor === 0 &&
            m.iridescenceFactor === 0 &&
            m.anisotropyStrength === 0 &&
            m.sheenColorFactor?.every((c) => c === 0),
        )
      model?.dispose()
      model = next
      if (useLights) uploadLights()
    },
    setEnvironment(environment) {
      if (environment) sky ??= bindProgram(gl, shaders.sky)
      const next = uploadEnvironment(gl, environment)
      cubes?.dispose()
      cubes = next
    },
    get environmentCube() {
      return cubes.lighting
    },
    drawCaster(data, matrix, world) {
      values.fill(0)
      values.set(matrix)
      values.set(data.baseColor, 20)
      values[43] = values[47] = 1 // Square shadow map for expanded line primitives.
      bindScene(world)
      drawMesh(coverageProgram())
    },
    draw(
      data,
      camera,
      aspect,
      lighting,
      light,
      environment,
      settings,
      world,
      mirrorLevel,
      hdr = false,
    ) {
      const scene = sceneUniforms(data, camera, aspect, lighting, light, environment, settings)
      scene[63] = +hdr
      values.set(mirrorLevel === undefined ? scene : mirrorOceanScene(scene, mirrorLevel))
      bindScene(world)
      gl.activeTexture(gl.TEXTURE0 + cubeUnit)
      // The mirror target must keep alpha zero outside the hull. The ocean
      // already samples the sky separately, including its own surface roughness.
      if (mirrorLevel === undefined && environment && settings.showBackground) {
        gl.disable(gl.DEPTH_TEST)
        gl.useProgram(sky)
        gl.bindTexture(gl.TEXTURE_CUBE_MAP, cubes.background)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, cubes.lighting)
      if (model) {
        if (useLights) gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, forward.buffer)
        drawMesh(useLights ? forward.program : program, useLights && prepass)
      } else {
        gl.useProgram(null)
        gl.activeTexture(gl.TEXTURE0)
      }
    },
    dispose() {
      model?.dispose()
      model = null
      cubes?.dispose()
      for (const entry of programs.values()) entry.dispose()
      programs.clear()
      gl.deleteBuffer(uniform)
      gl.deleteProgram(program)
      if (sky) gl.deleteProgram(sky)
      if (caster) gl.deleteProgram(caster)
    },
  }
}

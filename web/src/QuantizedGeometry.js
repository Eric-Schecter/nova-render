const valid = (ok) => {
  if (!ok) throw Error('Invalid KHR_mesh_quantization accessor')
}
const integer = (x) => Number.isSafeInteger(x) && x >= 0 && x <= 0xffffffff
const formats = {
  5120: [1, 'getInt8', 127],
  5121: [1, 'getUint8', 255],
  5122: [2, 'getInt16', 32767],
  5123: [2, 'getUint16', 65535],
  5125: [4, 'getUint32'],
}

function stream(views, source, count, width, limit, sparse = false) {
  const { bufferView, byteOffset = 0 } = source
  valid(integer(bufferView) && views[bufferView])
  const { buffer, byteOffset: start = 0, byteLength, byteStride } = views[bufferView]
  const stride = byteStride === undefined ? width : byteStride
  valid(buffer === 0 && integer(start) && integer(byteLength) && start + byteLength <= limit)
  valid(
    byteStride === undefined ||
      (!sparse && integer(stride) && stride >= width && stride <= 252 && stride % 4 === 0),
  )
  valid(integer(byteOffset) && byteOffset + (count - 1) * stride + width <= byteLength)
  return { offset: start + byteOffset, stride }
}

// Expand only the integer vertex streams. Nodes, inverse bind matrices and
// KHR_texture_transform already carry any remaining scale and translation.
export function decodeQuantizedGeometry(json, bin, maxBytes) {
  const views = (json.bufferViews ??= [])
  valid(Array.isArray(views) && Array.isArray(json.accessors) && bin.length <= maxBytes)
  const pending = new Map()
  let size = bin.length
  function collect(attributes, morph) {
    for (const [semantic, index] of Object.entries(attributes)) {
      const uv = /^TEXCOORD_\d+$/.test(semantic)
      const direction = semantic === 'NORMAL' || semantic === 'TANGENT'
      if (!uv && !direction && semantic !== 'POSITION') continue
      valid(integer(index) && json.accessors[index])
      const a = json.accessors[index]
      const { componentType: type, count, normalized = false } = a
      if (type === 5126) continue
      const components = uv ? 2 : semantic === 'TANGENT' && !morph ? 4 : 3
      valid(a.type === 'VEC' + components && integer(type) && type >= 5120 && type <= 5123)
      valid(integer(count) && count > 0 && typeof normalized === 'boolean')
      valid(!(direction || morph) || type === 5120 || type === 5122)
      valid((!direction || normalized) && !(morph && uv && normalized))
      if (pending.has(index)) {
        if (semantic === 'POSITION') pending.get(index).position = true
        continue
      }
      const byteLength = count * components * 4
      size = Math.ceil(size / 4) * 4 + byteLength
      if (size > maxBytes) throw Error('GLB exceeds decoded buffer limit')
      const width = components * formats[type][0]
      const base = a.bufferView === undefined ? null : stream(views, a, count, width, bin.length)
      valid(base || a.byteOffset === undefined)
      let patch
      if (a.sparse !== undefined) {
        const { count: n, indices, values } = a.sparse
        valid(
          integer(n) && n > 0 && n <= count && [5121, 5123, 5125].includes(indices.componentType),
        )
        const [bytes, read] = formats[indices.componentType]
        const ix = stream(views, indices, n, bytes, bin.length, true)
        const data = stream(views, values, n, width, bin.length, true)
        patch = { n, read, ix, data }
      }
      pending.set(index, {
        a,
        components,
        base,
        patch,
        byteLength,
        position: semantic === 'POSITION',
      })
    }
  }
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      collect(primitive.attributes, false)
      for (const target of primitive.targets ?? []) collect(target, true)
    }
  }

  const input = new DataView(bin.buffer, bin.byteOffset, bin.length)
  const output = pending.size ? new Uint8Array(size) : bin
  if (pending.size) output.set(bin)
  const result = new DataView(output.buffer, output.byteOffset, output.length)
  let byteOffset = Math.ceil(bin.length / 4) * 4
  // Sorting gives both SDKs the same binary layout regardless of JSON key order.
  for (const index of [...pending.keys()].sort((a, b) => a - b)) {
    const { a, components, base, patch, byteLength, position } = pending.get(index)
    const [bytes, read, maximum] = formats[a.componentType]
    const min = Array(components).fill(Infinity)
    const max = Array(components).fill(-Infinity)
    let next = -1,
      cursor = 0,
      dest = byteOffset
    for (let row = 0; row < a.count; row++) {
      if (patch && next < row && cursor < patch.n) {
        next = input[patch.read](patch.ix.offset + cursor * patch.ix.stride, true)
        valid(next >= row && next < a.count)
      }
      let src = base ? base.offset + row * base.stride : -1
      if (row === next) src = patch.data.offset + cursor++ * patch.data.stride
      for (let c = 0; c < components; c++, dest += 4) {
        const raw = src < 0 ? 0 : input[read](src + c * bytes, true)
        const value = a.normalized ? Math.fround(Math.max(-1, raw / maximum)) : raw
        min[c] = Math.min(min[c], value)
        max[c] = Math.max(max[c], value)
        result.setFloat32(dest, value, true)
      }
    }
    valid(!patch || cursor === patch.n)
    if (position || a.min || a.max) Object.assign(a, { min, max })
    a.bufferView = views.length
    views.push({ buffer: 0, byteOffset, byteLength, target: 34962 })
    byteOffset += byteLength
    a.componentType = 5126
    delete a.byteOffset
    delete a.normalized
    delete a.sparse
  }
  json.buffers[0].byteLength = size
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    if (!json[key]) continue
    json[key] = json[key].filter((name) => name !== 'KHR_mesh_quantization')
    if (!json[key].length) delete json[key]
  }
  return output
}

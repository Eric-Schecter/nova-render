import createDraco from './draco/draco_wasm_wrapper.js'

const extension = 'KHR_draco_mesh_compression'
const valid = (ok) => {
  if (!ok) throw Error('Invalid KHR_draco_mesh_compression geometry')
}
const uint = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff
const align = (n) => Math.ceil(n / 4) * 4
const formats = {
  5120: [1, 'DT_INT8'],
  5121: [1, 'DT_UINT8'],
  5122: [2, 'DT_INT16'],
  5123: [2, 'DT_UINT16'],
  5125: [4, 'DT_UINT32'],
  5126: [4, 'DT_FLOAT32'],
}

// One module per realm, including import workers. Keep the WASM URL static so
// the same code works in a Vite bundle and in an unpacked SDK on a static host.
let ready
async function loadDraco() {
  const url = new URL('./draco/draco_decoder.wasm', import.meta.url)
  let wasmBinary
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const fs = 'node:fs/promises'
    wasmBinary = await (await import(/* @vite-ignore */ fs)).readFile(url)
  } else {
    const response = await fetch(url)
    if (!response.ok) throw Error('Cannot load the Draco decoder')
    wasmBinary = new Uint8Array(await response.arrayBuffer())
  }
  return createDraco({ wasmBinary })
}

function stream(accessors, index, id) {
  valid(uint(index) && index < accessors.length)
  const accessor = accessors[index]
  const { componentType: type, normalized = false, count } = accessor
  const components = ['SCALAR', 'VEC2', 'VEC3', 'VEC4'].indexOf(accessor.type) + 1
  valid(
    uint(type) &&
      formats[type] &&
      components &&
      uint(count) &&
      count &&
      accessor.sparse === undefined,
  )
  valid(typeof normalized === 'boolean' && (!normalized || type <= 5123))
  const indices = id === null
  if (indices)
    valid(components === 1 && count % 3 === 0 && [5121, 5123, 5125].includes(type) && !normalized)
  else valid(uint(id))
  const [bytes, format] = formats[type]
  const width = bytes * components
  return { index, accessor, id, components, format, width, stride: indices ? width : align(width) }
}

function extract(draco, decoder, geometry, item, output) {
  const { id, components, format, width, stride, count } = item
  const length = count * (id === null ? 4 : width)
  valid(length <= 0x7fffffff)
  const ptr = draco._malloc(length)
  if (!ptr) throw Error('Draco allocation failed')
  try {
    if (id === null) {
      // Read full indices first, so an incorrect narrow accessor cannot truncate them.
      valid(decoder.GetTrianglesUInt32Array(geometry, length, ptr))
      const data = new Uint32Array(draco.HEAPU8.buffer, ptr, count)
      const indices =
        width === 1
          ? output
          : width === 2
            ? new Uint16Array(output.buffer, output.byteOffset, count)
            : new Uint32Array(output.buffer, output.byteOffset, count)
      const limit = Math.min(geometry.num_points(), 2 ** (8 * width) - 1)
      for (let i = 0; i < count; i++) {
        valid(data[i] < limit)
        indices[i] = data[i]
      }
      return
    }
    const attr = decoder.GetAttributeByUniqueId(geometry, id)
    valid(attr.ptr && attr.num_components() === components)
    valid(decoder.GetAttributeDataArrayForAllPoints(geometry, attr, draco[format], length, ptr))
    if (format === 'DT_FLOAT32') {
      const values = new Float32Array(draco.HEAPU8.buffer, ptr, length / 4)
      for (let i = 0; i < values.length; i++) valid(Number.isFinite(values[i]))
    }
    const data = draco.HEAPU8.subarray(ptr, ptr + length)
    if (width === stride) output.set(data)
    else {
      for (let i = 0; i < count; ++i)
        for (let j = 0; j < width; ++j) output[i * stride + j] = data[i * width + j]
    }
  } finally {
    draco._free(ptr)
  }
}

export async function decodeDracoGeometry(json, bin, maxBytes) {
  valid(
    Array.isArray(json.accessors) &&
      Array.isArray(json.bufferViews) &&
      uint(maxBytes) &&
      bin.length <= maxBytes,
  )
  ready ??= loadDraco().catch((error) => {
    ready = undefined
    throw error
  })
  const draco = await ready
  const decoder = new draco.Decoder()
  const streams = new Map(),
    parts = []
  let size = bin.length,
    nextAccessor = json.accessors.length
  try {
    for (const mesh of json.meshes ?? [])
      for (const primitive of mesh.primitives) {
        const ext = primitive.extensions?.[extension]
        if (ext === undefined) continue
        const { mode = 4, attributes } = primitive
        valid((mode === 4 || mode === 0) && uint(ext?.bufferView))
        valid(
          attributes &&
            !Array.isArray(attributes) &&
            uint(attributes.POSITION) &&
            ext.attributes &&
            typeof ext.attributes === 'object' &&
            !Array.isArray(ext.attributes),
        )
        const view = json.bufferViews[ext.bufferView]
        valid(view?.buffer === 0 && view.byteStride === undefined)
        const { byteOffset = 0, byteLength } = view
        valid(
          uint(byteOffset) &&
            uint(byteLength) &&
            byteLength >= 11 &&
            byteOffset + byteLength <= bin.length,
        )
        const source = bin.subarray(byteOffset, byteOffset + byteLength)
        valid(
          decoder.GetEncodedGeometryType(source) ===
            (mode === 4 ? draco.TRIANGULAR_MESH : draco.POINT_CLOUD),
        )
        const items = Object.entries(ext.attributes)
          .map(([name, id]) => {
            valid(Object.hasOwn(attributes, name) && uint(id))
            return { ...stream(json.accessors, attributes[name], id), name }
          })
          .sort((a, b) => a.index - b.index)
        const declared = json.accessors[attributes.POSITION]?.count
        valid(
          items.length &&
            items.every(
              (item, i) =>
                item.accessor.count === declared && (!i || item.index !== items[i - 1].index),
            ),
        )
        // Some exporters report the pre-compression count even when the decoder
        // splits vertices. Allow that only when no other stream depends on it.
        const maySplit =
          mode === 4 &&
          !primitive.targets?.length &&
          items.length === Object.keys(attributes).length &&
          items.every((item) => item.accessor.bufferView === undefined)
        if (mode === 4) items.unshift(stream(json.accessors, primitive.indices, null))
        // Check the advertised size before decoding, then the true size after
        // seam splitting. Shared accessors from the same source need no work.
        const pending = []
        let end = size
        for (const item of items) {
          const { index, id, stride, accessor } = item
          const key = [ext.bufferView, id].join('/')
          if (!streams.has(index)) streams.set(index, new Map())
          const sources = streams.get(index)
          let target = sources.get(key)
          if (target === undefined) {
            end = align(end) + accessor.count * stride
            if (end > maxBytes) throw Error('GLB exceeds decoded buffer limit')
            // One accessor can be shared across different compressed sources.
            // Clone its metadata instead of overwriting another primitive.
            target = sources.size ? nextAccessor++ : index
            sources.set(key, target)
            pending.push({ ...item, target })
          }
          if (id === null) primitive.indices = target
          else attributes[item.name] = target
        }
        delete primitive.extensions[extension]
        if (!Object.keys(primitive.extensions).length) delete primitive.extensions
        if (!pending.length) continue
        const geometry = mode === 4 ? new draco.Mesh() : new draco.PointCloud()
        try {
          const status =
            mode === 4
              ? decoder.DecodeArrayToMesh(source, byteLength, geometry)
              : decoder.DecodeArrayToPointCloud(source, byteLength, geometry)
          if (!status.ok()) throw Error('Draco decode failed: ' + status.error_msg())
          const count = geometry.num_points()
          valid(count === declared || (maySplit && count > declared))
          if (mode === 4) valid(items[0].accessor.count === geometry.num_faces() * 3)
          for (const item of pending) {
            const { target, accessor, id, width, stride } = item
            const indices = id === null
            item.count = indices ? accessor.count : count
            size = align(size)
            const byteLength = item.count * stride
            if (size + byteLength > maxBytes) throw Error('GLB exceeds decoded buffer limit')
            const data = new Uint8Array(byteLength)
            extract(draco, decoder, geometry, item, data)
            const bufferView = {
              buffer: 0,
              byteOffset: size,
              byteLength,
              target: indices ? 34963 : 34962,
            }
            if (stride !== width) bufferView.byteStride = stride
            parts.push({ target, accessor, count: item.count, data, bufferView })
            size += byteLength
          }
        } finally {
          draco.destroy(geometry)
        }
      }
  } finally {
    draco.destroy(decoder)
  }
  valid(parts.length)
  const output = new Uint8Array(size)
  output.set(bin)
  for (const { target, accessor, count, data, bufferView } of parts) {
    output.set(data, bufferView.byteOffset)
    const decoded = { ...accessor, count, bufferView: json.bufferViews.push(bufferView) - 1 }
    delete decoded.byteOffset
    json.accessors[target] = decoded
  }
  json.buffers[0].byteLength = size
  for (const key of ['extensionsRequired', 'extensionsUsed']) {
    if (!json[key]) continue
    json[key] = json[key].filter((name) => name !== extension)
    if (!json[key].length) delete json[key]
  }
  return output
}

import { createMeshoptDecoder } from './meshopt/meshopt_decoder.js'

let decoder
// Repack *views*, not accessors. This preserves interleaving, sparse values,
// image streams, animation channels and all original accessor indices.
const ext = 'EXT_meshopt_compression'
const khr = 'KHR_meshopt_compression'
const valid = (ok) => {
  if (!ok) throw Error('Invalid meshopt compressed GLB buffer view')
}
const integer = (x) => Number.isInteger(x) && x >= 0 && x <= 0xffffffff
const range = (view, limit) => {
  const offset = view.byteOffset ?? 0
  valid(
    integer(offset) &&
      integer(view.byteLength) &&
      view.byteLength &&
      offset + view.byteLength <= limit,
  )
  return offset
}

export async function decodeMeshoptViews(json, bin, maxBytes) {
  const used = json.extensionsUsed
  valid(
    Array.isArray(used) &&
      Array.isArray(json.bufferViews) &&
      used.includes(ext) !== used.includes(khr),
  )
  const name = used.includes(ext) ? ext : khr
  valid(!json.extensionsRequired?.includes(name === ext ? khr : ext))
  for (const [index, buffer] of json.buffers.entries()) {
    valid(integer(buffer.byteLength) && buffer.byteLength > 0)
    if (index === 0) valid(!buffer.extensions?.[name]?.fallback)
    else valid(typeof buffer.uri === 'string' || json.extensionsRequired?.includes(name))
  }
  let size = 0
  const streams = json.bufferViews.map((view) => {
    valid(integer(view.buffer) && json.buffers[view.buffer])
    range(view, json.buffers[view.buffer].byteLength)
    const start = size
    size += Math.ceil(view.byteLength / 4) * 4
    if (size > maxBytes) throw Error('GLB exceeds decoded buffer limit')
    const codec = view.extensions?.[name]
    valid(view.extensions?.[name === ext ? khr : ext] === undefined)
    if (codec === undefined) {
      valid(view.buffer === 0)
      return { start, offset: range(view, bin.length) }
    }
    valid(codec && codec.buffer === 0)
    const { count, byteStride: stride, mode, filter = 'NONE' } = codec
    const offset = range(codec, bin.length)
    valid(
      integer(count) &&
        integer(stride) &&
        count * stride === view.byteLength &&
        (view.byteStride === undefined || view.byteStride === stride),
    )
    if (mode === 'ATTRIBUTES') {
      valid(stride % 4 === 0 && stride <= 256)
      valid(
        filter === 'NONE' ||
          filter === 'EXPONENTIAL' ||
          (filter === 'QUATERNION' && stride === 8) ||
          ((filter === 'OCTAHEDRAL' || (filter === 'COLOR' && name === khr)) &&
            [4, 8].includes(stride)),
      )
      valid(bin[offset] === 0xa0 || (name === khr && bin[offset] === 0xa1))
      const minimum =
        bin[offset] === 0xa0
          ? Math.max(32, stride) + Math.ceil(count / 64) * stride
          : Math.max(24, stride + stride / 4) + (Math.ceil(count / 256) * stride) / 4
      valid(codec.byteLength >= minimum + 1)
    } else {
      valid(codec.byteLength >= (mode === 'INDICES' ? count + 5 : count / 3 + 17))
      valid(
        (mode === 'INDICES' || (mode === 'TRIANGLES' && count % 3 === 0)) &&
          filter === 'NONE' &&
          [2, 4].includes(stride),
      )
    }
    return { start, offset, codec }
  })
  valid(streams.some((stream) => stream.codec))
  const MeshoptDecoder = (decoder ??= createMeshoptDecoder())
  if (!MeshoptDecoder.supported) throw Error('Meshopt requires WebAssembly')
  await MeshoptDecoder.ready
  const output = new Uint8Array(size)
  streams.forEach(({ start, offset, codec }, i) => {
    const view = json.bufferViews[i]
    const target = output.subarray(start, start + view.byteLength)
    if (codec) {
      MeshoptDecoder.decodeGltfBuffer(
        target,
        codec.count,
        codec.byteStride,
        bin.subarray(offset, offset + codec.byteLength),
        codec.mode,
        codec.filter ?? 'NONE',
      )
      delete view.extensions[name]
      if (!Object.keys(view.extensions).length) delete view.extensions
    } else target.set(bin.subarray(offset, offset + view.byteLength))
    view.buffer = 0
    view.byteOffset = start
  })
  json.buffers.length = 1
  json.buffers[0].byteLength = size
  for (const key of ['extensionsRequired', 'extensionsUsed']) {
    if (!json[key]) continue
    json[key] = json[key].filter((extension) => extension !== name)
    if (!json[key].length) delete json[key]
  }
  return output
}

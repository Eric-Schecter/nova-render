import { decodeQuantizedGeometry } from './QuantizedGeometry.js'
import { decodeDracoGeometry } from './DracoDecode.js'
import { decodeBasisTextures } from './BasisTextures.js'
import { decodeMeshoptViews } from './MeshoptDecode.js'

const jsonChunk = 0x4e4f534a
const binChunk = 0x004e4942
const align = (n) => Math.ceil(n / 4) * 4

// The renderer consumes the document directly. Editors can request a portable
// GLB instead, without flattening scene nodes or rebuilding animation data.
export async function decodeGLBData(
  source,
  { maxBytes = 512 * 1024 * 1024 } = {},
  portable = false,
) {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source)
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 0xffffffff)
    throw Error('Invalid GLB buffer limit')
  if (
    bytes.length < 20 ||
    dv.getUint32(0, true) !== 0x46546c67 ||
    dv.getUint32(4, true) !== 2 ||
    dv.getUint32(8, true) !== bytes.length
  )
    throw Error('Expected glTF 2.0 GLB')
  let json,
    bin,
    extra = false
  for (let offset = 12; offset < bytes.length; ) {
    if (offset + 8 > bytes.length) throw Error('Truncated GLB')
    const size = dv.getUint32(offset, true),
      type = dv.getUint32(offset + 4, true)
    offset += 8
    if (offset + size > bytes.length || size % 4) throw Error('Invalid GLB chunk')
    const chunk = bytes.subarray(offset, offset + size)
    if (type === jsonChunk && offset === 20) json = JSON.parse(new TextDecoder().decode(chunk))
    else if (type === binChunk && json && !bin) bin = chunk
    else if (type === binChunk || type === jsonChunk) throw Error('Invalid GLB chunk order')
    else extra = true
    offset += size
  }
  if (json?.asset?.version !== '2.0') throw Error('Expected glTF 2.0 GLB')
  const used = new Set([...(json.extensionsUsed || []), ...(json.extensionsRequired || [])])
  const meshopt = used.has('EXT_meshopt_compression') || used.has('KHR_meshopt_compression')
  const quantized = used.has('KHR_mesh_quantization'),
    basis = used.has('KHR_texture_basisu')
  const draco = used.has('KHR_draco_mesh_compression')
  const changed = meshopt || quantized || basis || draco
  // Cameras and lights can be exported as JSON-only GLBs.
  if (portable && !changed && !bin && !json.buffers?.length) return { original: bytes }
  const size = json?.buffers?.[0]?.byteLength
  if (
    !bin ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > bin.length ||
    bin.length - size > 3 ||
    size > maxBytes ||
    json.buffers[0].uri !== undefined
  )
    throw Error('Invalid embedded GLB buffer or size limit')
  bin = bin.subarray(0, size)
  if (changed && extra) throw Error('Cannot repack GLB with extra chunks')
  if (meshopt) bin = await decodeMeshoptViews(json, bin, maxBytes)
  if (json.buffers.length !== 1) throw Error('Expected embedded GLB data')
  if (draco) {
    bin = await decodeDracoGeometry(json, bin, maxBytes)
  }
  if (quantized) {
    bin = decodeQuantizedGeometry(json, bin, maxBytes)
  }
  const decodedImages = new Map()
  if (basis) {
    bin = await decodeBasisTextures(json, bin, maxBytes, portable ? null : decodedImages)
  }
  return { json, bin, decodedImages, original: changed ? null : bytes }
}

export async function decodeGLB(source, options) {
  const { json, bin, original } = await decodeGLBData(source, options, true)
  if (original) return original
  const metadata = new TextEncoder().encode(JSON.stringify(json))
  const size = align(metadata.length)
  const length = 28 + size + align(bin.length)
  if (length > 0xffffffff) throw Error('Decoded GLB too large')
  const bytes = new Uint8Array(length)
  const dv = new DataView(bytes.buffer)
  ;[0x46546c67, 2, length, size, jsonChunk].forEach((v, i) => dv.setUint32(4 * i, v, true))
  bytes.set(metadata, 20)
  bytes.fill(32, 20 + metadata.length, 20 + size)
  dv.setUint32(20 + size, align(bin.length), true)
  dv.setUint32(24 + size, binChunk, true)
  bytes.set(bin, 28 + size)
  return bytes
}

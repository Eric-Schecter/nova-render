import createBasis from './basis/basis_transcoder.js'

// The same module serves import workers and the main thread. Load the decoder
// binary only on the first KTX2, with no CDN or compiler dependency.
let ready
async function loadBasis() {
  const url = new URL('./basis/basis_transcoder.wasm', import.meta.url)
  let wasmBinary
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const fs = 'node:fs/promises'
    wasmBinary = await (await import(/* @vite-ignore */ fs)).readFile(url)
  } else {
    const response = await fetch(url)
    if (!response.ok) throw Error('Cannot load the Basis Universal transcoder')
    wasmBinary = new Uint8Array(await response.arrayBuffer())
  }
  const module = await createBasis({ wasmBinary })
  module.initializeBasis()
  return module
}

const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 13, 10, 26, 10]
// Values match basist::transcoder_texture_format in basisu_transcoder.h.
const targets = new Map([
  ['rgba8unorm', 13],
  ['bc7-rgba-unorm', 6],
  ['etc2-rgba8unorm', 1],
  ['astc-4x4-unorm', 10],
])

// Data is tightly packed. Color slots use an sRGB GPU view, data slots UNORM.
// Compressed mip dimensions are logical pixels. GPU writes round up to blocks.
export async function transcodeKTX2(
  bytes,
  { format = 'rgba8unorm', maxBytes = 512 * 1024 * 1024 } = {},
) {
  return transcode(bytes, format, maxBytes, false)
}

// The atlas consumes only the base level and builds its own filtered levels.
export async function decodeKTX2(bytes, maxDecodedBytes = 8192 * 8192 * 4) {
  const { width, height, levels } = await transcode(bytes, 'rgba8unorm', maxDecodedBytes, true)
  return { width, height, pixels: levels[0].data }
}

async function transcode(input, format, maxBytes, baseOnly) {
  const target = targets.get(format)
  if (target === undefined) throw Error('Unsupported KTX2 output format')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw Error('Invalid KTX2 byte budget')
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength < 104 ||
    bytes.byteLength > 256 * 1024 * 1024 ||
    !magic.every((v, i) => bytes[i] === v)
  )
    throw Error('Invalid KTX2 image')
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u32 = (offset) => header.getUint32(offset, true)
  const width = u32(20),
    height = u32(24),
    count = u32(40),
    scheme = u32(44)
  if (
    u32(12) !== 0 ||
    u32(16) !== 1 ||
    !width ||
    !height ||
    width > 8192 ||
    height > 8192 ||
    u32(28) !== 0 ||
    u32(32) !== 0 ||
    u32(36) !== 1 ||
    !count ||
    count > 14 ||
    !(Math.max(width, height) >> (count - 1)) ||
    scheme > 2
  )
    throw Error('Expected a 2D ETC1S or UASTC KTX2 texture')
  // Check every section before handing untrusted offsets to the decoder.
  // Our input cap guarantees the upper half of each 64-bit offset is zero.
  const end = 80 + count * 24
  const section = (offset, length) => offset >= end && length > 0 && length <= bytes.length - offset
  const section64 = (at) => !u32(at + 4) && !u32(at + 12) && section(u32(at), u32(at + 8))
  if (
    end > bytes.length ||
    !section(u32(48), u32(52)) ||
    (u32(60) && !section(u32(56), u32(60))) ||
    (scheme === 1 && (!section64(64) || u32(72) < 20 + count * 20))
  )
    throw Error('Invalid KTX2 metadata range')
  const levels = []
  const rgba = format === 'rgba8unorm'
  let remaining = maxBytes
  for (let mip = 0; mip < count; ++mip) {
    const at = 80 + mip * 24
    if (!section64(at)) throw Error('Invalid KTX2 level range')
    const w = Math.max(1, width >> mip),
      h = Math.max(1, height >> mip)
    const blockRow = Math.ceil(w / 4) * 16,
      blockBytes = blockRow * Math.ceil(h / 4)
    // A malformed UASTC level must never cause a huge Zstd allocation.
    if (
      u32(at + 20) ||
      u32(at + 16) !== (scheme === 1 ? 0 : blockBytes) ||
      (!scheme && u32(at + 8) !== blockBytes)
    )
      throw Error('Invalid KTX2 level size')
    if (baseOnly && mip) continue
    const size = rgba ? w * h * 4 : blockBytes
    if (size > remaining) throw Error('KTX2 image exceeds the decoded byte budget')
    remaining -= size
    levels.push({ width: w, height: h, bytesPerRow: rgba ? w * 4 : blockRow })
  }

  ready ??= loadBasis().catch((error) => {
    ready = undefined
    throw error
  })
  const basis = await ready
  const file = new basis.KTX2File(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  try {
    if (
      !file.isValid() ||
      !(scheme === 1 ? file.isETC1S() : file.isUASTC()) ||
      !file.startTranscoding()
    )
      throw Error('Invalid Basis Universal KTX2 texture')
    for (const [mip, level] of levels.entries()) {
      const size = level.bytesPerRow * (rgba ? level.height : Math.ceil(level.height / 4))
      if (file.getImageTranscodedSizeInBytes(mip, 0, 0, target) !== size)
        throw Error('Invalid Basis Universal output size')
      level.data = new Uint8Array(size)
      if (!file.transcodeImage(level.data, mip, 0, 0, target, 0, -1, -1))
        throw Error('Basis Universal KTX2 transcoding failed')
    }
    return { format, width, height, levels }
  } finally {
    file.close()
    file.delete()
  }
}

import { decodeKTX2 } from './BasisDecoder.js'

const extension = 'KHR_texture_basisu'
const align = (n) => Math.ceil(n / 4) * 4

// Only used for portable GLB export. Canvas round trips would lose straight
// RGB under transparent texels. Preserve the decoded values in an RGBA8 PNG.
async function encodePNG({ width, height, pixels }) {
  const row = 4 * width,
    scan = new Uint8Array((row + 1) * height)
  for (let y = 0; y < height; ++y)
    scan.set(pixels.subarray(row * y, row * (y + 1)), (row + 1) * y + 1)
  const stream = new Blob([scan]).stream().pipeThrough(new CompressionStream('deflate'))
  const data = new Uint8Array(await new Response(stream).arrayBuffer())
  const crcTable = new Uint32Array(256)
  for (let i = 0; i < 256; ++i) {
    let crc = i
    for (let bit = 0; bit < 8; ++bit) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    crcTable[i] = crc
  }
  const bytes = new Uint8Array(57 + data.length),
    view = new DataView(bytes.buffer)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
  function chunk(start, tag, size) {
    view.setUint32(start, size)
    bytes.set(new TextEncoder().encode(tag), start + 4)
    let crc = 0xffffffff
    for (let i = start + 4; i < start + 8 + size; ++i)
      crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255]
    view.setUint32(start + 8 + size, ~crc)
  }
  view.setUint32(16, width)
  view.setUint32(20, height)
  bytes.set([8, 6], 24)
  chunk(8, 'IHDR', 13)
  bytes.set(data, 41)
  chunk(33, 'IDAT', data.length)
  chunk(45 + data.length, 'IEND', 0)
  return bytes
}

export async function decodeBasisTextures(json, bin, maxBytes, decodedImages) {
  const sources = new Set()
  for (const texture of json.textures || []) {
    const basis = texture.extensions?.[extension]
    if (basis === undefined) continue
    const id = basis?.source
    if (!Number.isSafeInteger(id) || json.images?.[id]?.mimeType !== 'image/ktx2')
      throw Error('Invalid KHR_texture_basisu source')
    sources.add(id)
    texture.source = id
    delete texture.extensions[extension]
    if (!Object.keys(texture.extensions).length) delete texture.extensions
  }
  if (!sources.size) throw Error('Missing KHR_texture_basisu source')
  let retained = maxBytes,
    remaining = maxBytes,
    size = align(bin.length)
  const parts = []
  for (const id of sources) {
    const image = json.images[id]
    const view = json.bufferViews?.[image.bufferView]
    const start = view?.byteOffset ?? 0,
      length = view?.byteLength
    if (
      image.uri !== undefined ||
      !Number.isSafeInteger(image.bufferView) ||
      view?.buffer !== 0 ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      start + length > bin.length
    )
      throw Error('Expected embedded KTX2 image')
    const decoded = await decodeKTX2(bin.subarray(start, start + length), remaining)
    remaining -= decoded.pixels.byteLength
    if (decodedImages) {
      const levels = new DataView(bin.buffer, bin.byteOffset + start, length).getUint32(40, true)
      if (length <= retained && levels === 1 + Math.floor(Math.log2(Math.max(decoded.width, decoded.height)))) {
        decoded.ktx2 = new Uint8Array(bin.subarray(start, start + length))
        retained -= length
      }
      decodedImages.set(id, decoded)
      continue
    }
    const png = await encodePNG(decoded)
    image.bufferView =
      json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: png.length }) - 1
    image.mimeType = 'image/png'
    parts.push({ offset: size, png })
    size += align(png.length)
    if (size > maxBytes) throw Error('GLB exceeds decoded buffer limit')
  }
  for (const key of ['extensionsRequired', 'extensionsUsed']) {
    if (!json[key]) continue
    json[key] = json[key].filter((name) => name !== extension)
    if (!json[key].length) delete json[key]
  }
  if (!parts.length) return bin
  const output = new Uint8Array(size)
  output.set(bin)
  for (const part of parts) output.set(part.png, part.offset)
  json.buffers[0].byteLength = size
  return output
}

import { transcodeKTX2 } from './BasisDecoder.js'

// Atlas layout support is distinct from GPU format availability. A control
// render can use the identical UVs and mip extents with RGBA8 textures.
export const basisAtlas = true
export function compressionFeature(features) {
  if (features.has('texture-compression-astc')) return 'texture-compression-astc'
  if (features.has('texture-compression-bc')) return 'texture-compression-bc'
  return null
}

export function basisFormat(device) {
  const feature = compressionFeature(device.features)
  if (!feature) return null
  return feature === 'texture-compression-astc' ? 'astc-4x4-unorm' : 'bc7-rgba-unorm'
}

// A flat 4x4 helper tile. ASTC void extent is LDR UNORM16. BC7 mode 5
// uses independent alpha and selector 1 between 129 and 126 for flat XY.
function solidBlock(astc, normal) {
  const bytes = new Uint8Array(16)
  if (astc) {
    bytes.fill(255)
    bytes[0] = 0xfc
    bytes[1] = 0xfd
    if (normal) bytes.fill(128, 8, 12)
  } else {
    let bit = 0
    const put = (value, count) => {
      for (let i = 0; i < count; i++, bit++) bytes[bit >> 3] |= ((value >> i) & 1) << (bit & 7)
    }
    put(32, 8)
    for (let c = 0; c < 3; c++) {
      put(normal && c < 2 ? 64 : 127, 7)
      put(normal && c < 2 ? 63 : 127, 7)
    }
    put(255, 8)
    put(255, 8)
    for (let i = 0; i < 16; i++) put(1, i ? 2 : 1)
  }
  return bytes
}

// Leave the original mip chain block-aligned. Non-textured materials all
// sample the centre of a narrow default strip at LOD 0. Keep the matching
// RGBA layout for path tracing and devices without block compression.
export function basisStrip(materials, fields, defaults) {
  let active = -1,
    n = 0
  for (const [i, material] of materials.entries()) {
    for (const [slot, key] of fields.entries()) {
      const image = material[key]
      if (!image) continue
      if (slot >= 5 || (active >= 0 && active !== i)) return null
      n = Math.max(n, image.width, image.height)
      active = i
    }
  }
  if (active < 0 || n < 256 || n > 2048 || n & (n - 1)) return null
  const direct = (image) => image?.ktx2 && image.width === n && image.height === n
  if (!fields.some((key) => direct(materials[active][key]))) return null
  const height = n + n / 16
  const images = defaults.map((fallback, slot) => {
    const image = materials[active][fields[slot]]
    if (!image) return fallback
    const pixels = new Uint8Array(n * height * 4)
    const dest = new Uint32Array(pixels.buffer)
    if (image.width === n && image.height === n) pixels.set(image.pixels)
    else {
      // A replacement may be smaller than the other channels. Resample
      // only that map, leaving the other maps eligible for direct upload.
      const src = new Uint32Array(
        image.pixels.buffer,
        image.pixels.byteOffset,
        image.width * image.height,
      )
      const xs = Array.from({ length: n }, (_, x) => Math.round((x * (image.width - 1)) / (n - 1)))
      for (let y = 0; y < n; y++) {
        const row = Math.round((y * (image.height - 1)) / (n - 1)) * image.width
        for (let x = 0; x < n; x++) dest[y * n + x] = src[row + xs[x]]
      }
    }
    dest.fill(new Uint32Array(fallback.pixels.buffer)[0], n * n)
    return {
      width: n,
      height,
      pixels,
      ktx2: direct(image) ? image.ktx2 : undefined,
      sourceHeight: n,
    }
  })
  const primary = [(n - 1) / n, (n - 1) / height, 0.5 / n, 0.5 / height]
  const helper = [0, 0, 0.5, (n + n / 32) / height]
  return { images, uv: (i) => (i === active ? primary : helper) }
}

export async function compressedMaterial(device, image, slot) {
  if ((!image.ktx2 && !image.column) || image.width % 4 || image.height % 4) return null
  const format = basisFormat(device)
  if (!format || slot >= 5) return null
  const astc = format === 'astc-4x4-unorm'
  if (image.column) return compressedColumn(image, format, astc)
  const { width, height } = image
  const sourceHeight = image.sourceHeight ?? height
  const mipCount = 1 + Math.floor(Math.log2(Math.max(width, height)))
  if (
    !(image.ktx2 instanceof Uint8Array) ||
    image.ktx2.byteLength < 104 ||
    new DataView(image.ktx2.buffer, image.ktx2.byteOffset).getUint32(40, true) !== mipCount
  )
    return null
  let result
  try {
    result = await transcodeKTX2(image.ktx2, { format, maxBytes: image.pixels.byteLength })
  } catch {
    // A format-specific transcoder failure must not break an otherwise editable model.
    return null
  }
  if (result.width !== width || result.height !== sourceHeight || result.levels.length !== mipCount)
    return null
  const pad = solidBlock(astc, slot === 1)
  const levels = result.levels.map((mip, level) => {
    const blockHeight = Math.ceil(Math.max(1, height >> level) / 4) * 4
    const bytes = mip.bytesPerRow * (blockHeight / 4)
    let pixels = mip.data
    if (bytes > pixels.length) {
      pixels = new Uint8Array(bytes)
      pixels.set(mip.data)
      for (let offset = mip.data.length; offset < bytes; offset += 16) pixels.set(pad, offset)
    }
    return {
      pixels,
      bytesPerRow: mip.bytesPerRow,
      width: Math.ceil(mip.width / 4) * 4,
      height: blockHeight,
    }
  })
  return { format: format + (slot === 0 || slot === 4 ? '-srgb' : ''), levels }
}

// Reuse shared base-color images across material slots. Aligned tiles can
// share a compressed mip chain down to the last non-overlapping block.
export function basisColumn(materials, fields, defaults) {
  const tiles = new Map(),
    slots = []
  let width = 0,
    bottom = 0
  for (const material of materials) {
    if (fields.some((key, index) => index && material[key])) return null
    const image = material.baseColorTexture
    if (!image) {
      slots.push(null)
      continue
    }
    const { width: w, height: h, ktx2 } = image
    if (!ktx2 || w % 256 || h % 256 || w > 2048 || h > 2048) return null
    if (!tiles.has(ktx2)) {
      tiles.set(ktx2, { image, y: bottom })
      width = Math.max(width, w)
      bottom += h
      if (bottom > 4096) return null
    }
    slots.push(tiles.get(ktx2))
  }
  if (!tiles.size) return null
  const height = bottom + 64
  const pixels = new Uint8Array(width * height * 4).fill(255)
  for (const { image, y } of tiles.values()) {
    const stride = image.width * 4
    for (let row = 0; row < image.height; row++)
      pixels.set(image.pixels.subarray(row * stride, (row + 1) * stride), (y + row) * width * 4)
  }
  const images = [{ width, height, pixels, column: [...tiles.values()] }, ...defaults.slice(1)]
  const uv = (i) => {
    const tile = slots[i]
    if (!tile) return [0, 0, 0.5, (bottom + 32) / height]
    const { image, y } = tile
    return [(image.width - 1) / width, (image.height - 1) / height, 0.5 / width, (y + 0.5) / height]
  }
  return { images, uv }
}

async function compressedColumn({ column, width, height }, format, astc) {
  const pad = solidBlock(astc, false)
  const levels = []
  for (let level = 0; width >> level >= 4; ++level) {
    const block = 4 << level
    if (column.some(({ y, image }) => y % block || image.width % block || image.height % block))
      break
    const w = width >> level
    const h = 4 * Math.ceil((height >> level) / 4)
    const pixels = new Uint8Array(w * h)
    pixels.set(pad)
    for (let i = 16; i < pixels.length; i *= 2) pixels.copyWithin(i, 0, i)
    levels.push({ pixels, width: w, height: h, bytesPerRow: w * 4 })
  }
  for (const { image, y } of column) {
    let data
    try {
      data = await transcodeKTX2(image.ktx2, { format, maxBytes: image.pixels.byteLength })
    } catch {
      return null
    }
    if (
      data.width !== image.width ||
      data.height !== image.height ||
      data.levels.length < levels.length
    )
      return null
    for (const [i, level] of levels.entries()) {
      const mip = data.levels[i]
      const stride = mip.bytesPerRow
      for (let row = 0; row < mip.height / 4; ++row) {
        level.pixels.set(
          mip.data.subarray(row * stride, (row + 1) * stride),
          ((y >> (i + 2)) + row) * level.bytesPerRow,
        )
      }
    }
  }
  return { levels, format: format + '-srgb' }
}

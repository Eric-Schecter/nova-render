import { basisStrip, basisColumn } from './CompressedMaterials.js'
import { materialSlotLimit } from './ModelVertex.js'
import { decodeMaterialImage } from './MaterialImage.js'
export const materialTextureKeys = [
  'baseColorTexture',
  'normalTexture',
  'metallicRoughnessTexture',
  'occlusionTexture',
  'emissiveTexture',
  'clearcoatTexture',
  'clearcoatRoughnessTexture',
  'clearcoatNormalTexture',
]
const textureFields = [...materialTextureKeys, "transmissionTexture", "thicknessTexture", "specularTexture", "specularColorTexture", "sheenColorTexture", "sheenRoughnessTexture", "iridescenceTexture", "iridescenceThicknessTexture", "anisotropyTexture"]
const defaults = [
  [255, 255, 255, 255],
  [128, 128, 255, 255],
  [255, 255, 255, 255],
  [255, 255, 255, 255],
  [255, 255, 255, 255],
  [255, 255, 255, 255],
  [255, 255, 255, 255],
  [128, 128, 255, 255],
].map((pixels) => ({ width: 1, height: 1, pixels: new Uint8Array(pixels) }))
export async function loadMaterialImage(url) {
  const response = await fetch(url)
  if (!response.ok) throw Error('Cannot load material image: ' + url)
  return decodeMaterialImage(await response.blob())
}

export function toonPreset(lighting) {
  const skin = lighting === 'ToonSkin'
  return {
    toonMix: 1, skinSSS: .85, rimStrength: .65, keyDirection: [.45, .62, .72],
    bandStart: skin ? .30 : .34, bandEnd: skin ? .62 : .56,
    litColor: skin ? [1, .99, .98] : [1.02, 1.01, 1.03],
    shadowColor: skin ? [.76, .72, .74] : [.50, .56, .78],
    rimColor: skin ? [1, .84, .78] : [.45, .80, 1],
  }
}

const lightingModels = ['PBR', 'ToonSkin', 'ToonSurface']

function validateToon(lighting, value) {
  if (!lightingModels.includes(lighting)) throw Error('Invalid material lighting model')
  if (value == null) return null
  const preset = toonPreset(lighting)
  if (typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !Object.hasOwn(preset, key)))
    throw Error('Invalid toon parameters')
  const t = { ...preset, ...value }
  const range = (v, max) => Number.isFinite(v) && v >= 0 && v <= max
  if (![t.toonMix, t.skinSSS, t.bandStart, t.bandEnd].every((v) => range(v, 1)) ||
      !range(t.rimStrength, 4) || Math.fround(t.bandStart) >= Math.fround(t.bandEnd))
    throw Error('Invalid toon band or intensity')
  for (const key of ['litColor', 'shadowColor', 'rimColor', 'keyDirection']) {
    if (!(Array.isArray(t[key]) || t[key] instanceof Float32Array) || t[key].length !== 3)
      throw Error('Invalid toon vector')
    t[key] = Array.from(t[key])
  }
  if (![...t.litColor, ...t.shadowColor, ...t.rimColor].every((v) => range(v, 16)) ||
      !t.keyDirection.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e10) ||
      Math.hypot(...t.keyDirection) < 1e-6)
    throw Error('Invalid toon color or key direction')
  return t
}

function validateViewAngleOpacity(value = {}) {
  const { enabled = false, frontalPathScale = .75, angleExponent = .78,
    minFacingTerm = .18, maxOpacity = .975 } = value
  if (typeof enabled !== 'boolean' ||
      ![frontalPathScale, angleExponent, minFacingTerm, maxOpacity].every(x => Number.isFinite(Math.fround(x))) ||
      frontalPathScale <= 0 || angleExponent <= 0 || minFacingTerm <= 0 || minFacingTerm > 1 ||
      maxOpacity < 0 || maxOpacity > 1) throw Error('Invalid view-angle opacity')
  return { enabled, frontalPathScale, angleExponent, minFacingTerm, maxOpacity }
}

export function packToonRecords(materials = []) {
  if (!materials.some((m) => (m.lighting && m.lighting !== 'PBR') || m.viewAngleOpacity?.enabled)) return new Float32Array(0)
  const records = new Float32Array(materials.length * 48)
  materials.forEach((m, i) => {
    const mode = lightingModels.indexOf(m.lighting ?? 'PBR')
    const t = m.toon ?? toonPreset(m.lighting)
    const offset = i * 48
    if (m.viewAngleOpacity?.enabled) {
      const v = validateViewAngleOpacity(m.viewAngleOpacity)
      records.set([v.frontalPathScale, v.angleExponent, v.minFacingTerm, v.maxOpacity], offset + 16)
    }
    records.set(t.rimColor, offset)
    records.set([...t.keyDirection, mode > 0 ? t.toonMix : 0], offset + 32)
    records.set([t.bandStart, t.bandEnd, t.skinSSS, t.rimStrength], offset + 36)
    records.set([...t.litColor, mode], offset + 40)
    records.set(t.shadowColor, offset + 44)
  })
  return records
}

export function validateMaterial(m) {
  if (!m || typeof m !== 'object') throw Error('Invalid material')
  const out = {
    name: m.name ?? '',
    viewAngleOpacity: validateViewAngleOpacity(m.viewAngleOpacity),
    lighting: m.lighting ?? 'PBR',
    toon: validateToon(m.lighting ?? 'PBR', m.toon),
    alphaMode: m.alphaMode ?? 'OPAQUE',
    alphaCutoff: m.alphaCutoff ?? 0.5,
    doubleSided: m.doubleSided ?? false,
    unlit: m.unlit ?? false,
    triplanar: m.triplanar ?? false,
    emissiveTexCoord: m.emissiveTexCoord ?? 0,
    baseColorWrap: m.baseColorWrap ?? 0,
    thicknessFactor: m.thicknessFactor ?? 0,
    inverseAttenuationDistance: m.inverseAttenuationDistance ?? 0,
    attenuationColor: Array.from(m.attenuationColor ?? [1, 1, 1]),
    baseColor: m.baseColor ?? [1, 1, 1, 1],
    roughness: m.roughness ?? 1,
    metallic: m.metallic ?? 1,
    normalScale: m.normalScale ?? 1,
    independentUVTransform: m.independentUVTransform ? Array.from(m.independentUVTransform) : null,
    independentUVMaps: m.independentUVMaps ?? 0,
    occlusionStrength: m.occlusionStrength ?? 1,
    occlusionTexCoord: m.occlusionTexCoord ?? 0,
    emissive: m.emissive ?? [0, 0, 0],
    specularFactor: m.specularFactor ?? 1,
    hybridReflectionStrength: m.hybridReflectionStrength ?? null,
    clearcoatFactor: m.clearcoatFactor ?? 0,
    clearcoatRoughnessFactor: m.clearcoatRoughnessFactor ?? 0,
    clearcoatNormalScale: m.clearcoatNormalScale ?? 1,
    clearcoatTexCoords: Array.from(m.clearcoatTexCoords ?? [0, 0, 0]),
    specularColorFactor: m.specularColorFactor ?? [1, 1, 1],
    specularTexCoords: Array.from(m.specularTexCoords ?? [0, 0]),
    sheenColorFactor: Array.from(m.sheenColorFactor ?? [0, 0, 0]),
    sheenRoughnessFactor: m.sheenRoughnessFactor ?? 0,
    sheenTexCoords: Array.from(m.sheenTexCoords ?? [0, 0]),
    iridescenceFactor: m.iridescenceFactor ?? 0,
    iridescenceIor: m.iridescenceIor ?? 1.3,
    iridescenceBaseIor: m.iridescenceBaseIor ?? 1.5,
    iridescenceThicknessMinimum: m.iridescenceThicknessMinimum ?? 100,
    iridescenceThicknessMaximum: m.iridescenceThicknessMaximum ?? 400,
    iridescenceTexCoords: Array.from(m.iridescenceTexCoords ?? [0, 0]),
    anisotropyStrength: m.anisotropyStrength ?? 0,
    anisotropyRotation: m.anisotropyRotation ?? 0,
    anisotropyTexCoord: m.anisotropyTexCoord ?? 0,
  }
  if (![0,1,2,4,5,6,8,9,10].includes(out.baseColorWrap)) throw Error("Invalid base-color texture wrapping")
  if (![0, 1].includes(out.emissiveTexCoord)) throw Error('Emissive texture coordinate set must be 0 or 1')
  if (!['OPAQUE', 'MASK', 'BLEND'].includes(out.alphaMode) || typeof out.doubleSided !== 'boolean' || typeof out.unlit !== 'boolean')
    throw Error('Invalid material alpha mode or sidedness')
  if (
    !Number.isFinite(out.clearcoatNormalScale) ||
    !Number.isFinite(Math.fround(out.clearcoatNormalScale))
  )
    throw Error('Clearcoat normal scale must be finite')
  if (
    out.clearcoatTexCoords.length !== 3 ||
    out.clearcoatTexCoords.some((uv) => uv !== 0 && uv !== 1)
  )
    throw Error('Clearcoat coordinate set must be 0 or 1')
  if (out.specularTexCoords.length !== 2 || out.specularTexCoords.some((uv) => uv !== 0 && uv !== 1))
    throw Error('Specular coordinate set must be 0 or 1')
  if (!Number.isFinite(out.iridescenceBaseIor) || out.iridescenceBaseIor < 1 || out.iridescenceBaseIor > 3)
    throw Error('Film substrate index of refraction must be between one and three')
  if (!Number.isFinite(Math.fround(out.iridescenceIor)) || out.iridescenceIor < 1)
    throw Error('Film index of refraction must be at least one')
  if (out.iridescenceTexCoords.length !== 2 || out.iridescenceTexCoords.some((uv) => uv !== 0 && uv !== 1))
    throw Error('Iridescence coordinate set must be 0 or 1')
  if (!Number.isFinite(Math.fround(out.anisotropyRotation)) || ![0, 1].includes(out.anisotropyTexCoord))
    throw Error('Invalid anisotropy rotation or coordinate set')
  if (out.sheenTexCoords.length !== 2 || out.sheenTexCoords.some((uv) => uv !== 0 && uv !== 1))
    throw Error('Sheen coordinate set must be 0 or 1')
  if (out.independentUVTransform && (out.independentUVTransform.length !== 6 ||
    !out.independentUVTransform.every((v) => Number.isFinite(Math.fround(v)))))
    throw Error('Invalid independent texture mapping')
  if (![0, 1, 2, 3].includes(out.independentUVMaps) || (out.independentUVMaps && !out.independentUVTransform))
    throw Error('Invalid independent texture map selection')
  if (![0, 1].includes(out.occlusionTexCoord))
    throw Error('AO texture coordinate set must be 0 or 1')
  if (typeof out.name !== 'string') throw Error('Material name must be a string')
  const range = (x, max) => {
    if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > max)
      throw Error('Invalid material factor')
  }
  range(out.thicknessFactor, 3.402823466e38)
  range(out.inverseAttenuationDistance, 3.402823466e38)
  if (out.attenuationColor.length !== 3) throw Error('Invalid attenuation color')
  for (const value of out.attenuationColor) range(value, 1)
  for (const [key, n, max] of [
    ['baseColor', 4, 1],
    ['emissive', 3, 65504],
    ['specularColorFactor', 3, 3.4028234663852886e38],
    ['sheenColorFactor', 3, 1],
  ]) {
    if (!(Array.isArray(out[key]) || out[key] instanceof Float32Array) || out[key].length !== n)
      throw Error('Invalid material color')
    out[key] = Array.from(out[key], (x) => {
      range(x, max)
      return Math.fround(x)
    })
  }
  for (const [key, max] of [
    ['alphaCutoff', 1],
    ['roughness', 1],
    ['metallic', 1],
    ['specularFactor', 1],
    ['sheenRoughnessFactor', 1],
    ['iridescenceFactor', 1],
    ['anisotropyStrength', 1],
    ['iridescenceThicknessMinimum', 3.4028234663852886e38],
    ['iridescenceThicknessMaximum', 3.4028234663852886e38],
    ['clearcoatFactor', 1],
    ['clearcoatRoughnessFactor', 1],
    ['normalScale', 16],
    ['occlusionStrength', 1],
  ]) {
    range(out[key], max)
    out[key] = Math.fround(out[key])
  }
  if (typeof out.triplanar !== 'boolean') throw Error('triplanar must be boolean')
  if (out.hybridReflectionStrength !== null) {
    range(out.hybridReflectionStrength, 1)
    out.hybridReflectionStrength = Math.fround(out.hybridReflectionStrength)
  }
  for (const key of textureFields) {
    const im = m[key]
    if (im == null) {
      out[key] = null
      continue
    }
    if (
      !Number.isInteger(im.width) ||
      !Number.isInteger(im.height) ||
      im.width < 1 ||
      im.height < 1 ||
      im.width > 8192 ||
      im.height > 8192 ||
      !(im.pixels instanceof Uint8Array || im.pixels instanceof Uint8ClampedArray) ||
      im.pixels.length !== im.width * im.height * 4
    )
      throw Error('Material maps require 1..8192 RGBA8 pixels')
    out[key] = { width: im.width, height: im.height, pixels: new Uint8Array(im.pixels) }
  }
  return out
}
// Editable copies must not expose the resident Basis payload. Never accept
// compressed data from a material setter: compare its validated RGBA pixels
// with the current slot, including edits made in place on a returned image.
export function editableMaterials(materials) {
  return structuredClone(materials.map((material) => {
    const copy = { ...material }
    for (const key of materialTextureKeys) {
      if (!copy[key]?.ktx2) continue
      const { width, height, pixels } = copy[key]
      copy[key] = { width, height, pixels }
    }
    return copy
  }))
}

export function retainBasisSources(material, previous) {
  for (const key of materialTextureKeys) {
    const before = previous[key], after = material[key]
    if (!before?.ktx2 || !after || before.width !== after.width || before.height !== after.height)
      continue
    // Import and validation create aligned, tightly packed RGBA8 buffers.
    const a = new Uint32Array(before.pixels.buffer, before.pixels.byteOffset, before.width * before.height)
    const b = new Uint32Array(after.pixels.buffer, after.pixels.byteOffset, a.length)
    let i = 0
    while (i < a.length && a[i] === b[i]) i++
    if (i === a.length) after.ktx2 = before.ktx2
  }
  return material
}

// Some slots also carry extension channels. Only copy unmodified RGBA
// maps directly, otherwise the normal channel packer must run.
function canCopyTile(m, slot) {
  switch (slot) {
    case 0: return true
    case 1: return !m.specularTexture
    case 2: return !m.thicknessTexture && !m.transmissionTexture
    case 3: return !m.specularColorTexture
    case 4: return !m.anisotropyTexture
    case 5: return !m.sheenColorTexture
    case 7: return !m.anisotropyTexture
    default: return false
  }
}

function copyTile(dst, width, x, y, src, size, slot) {
  for (let py = 0; py < size + 4; py++) {
    const from = Math.max(0, Math.min(size - 1, py - 2)) * size * 4
    const to = ((y + py) * width + x) * 4
    const right = to + (size + 2) * 4
    dst.set(src.pixels.subarray(from, from + size * 4), to + 8)
    // Metallic-roughness uses G/B. Absent thickness/transmission pack as white.
    if (slot === 2) {
      for (let i = to + 8; i < right; i += 4) dst[i] = dst[i + 3] = 255
    }
    for (let pad = 0; pad < 2; pad++) {
      dst.copyWithin(to + pad * 4, to + 8, to + 12)
      dst.copyWithin(right + pad * 4, right - 4, right)
    }
  }
}

export function packMaterials(data) {
  if (!data.materials?.length) return data
  if (data.materials.length > materialSlotLimit) throw Error('At most 512 material slots are supported')
  const materials = data.materials,
    first = materials[0],
    atlas = materials.length > 1 || !!first.transmissionTexture || !!first.thicknessTexture || !!first.specularTexture || !!first.specularColorTexture || !!first.sheenColorTexture || !!first.sheenRoughnessTexture || !!first.iridescenceTexture || !!first.iridescenceThicknessTexture || !!first.anisotropyTexture
  data.baseColor = [...first.baseColor]
  data.material = [first.metallic, first.roughness, first.normalScale, first.occlusionStrength]
  data.emissive = [...first.emissive, 0]
  const texturedCoat = materials.some(
    (m) => m.clearcoatTexture || m.clearcoatRoughnessTexture || m.clearcoatNormalTexture || m.sheenColorTexture || m.sheenRoughnessTexture || m.iridescenceTexture || m.iridescenceThicknessTexture || m.anisotropyTexture,
  )
  const mapCount = texturedCoat ? materialTextureKeys.length : 5
  // Keep small helper materials at their own resolution when a single
  // large tile dominates the atlas. Use the regular grid for mixed scenes.
  const sizes = materials.map((m) => {
    let size = 1
    for (const key of textureFields) {
      const image = m[key]
      if (image) size = Math.max(size, image.width, image.height)
    }
    return Math.min(size, 2048)
  })
  let tile = Math.max(...sizes)
  const largest = sizes.indexOf(tile)
  const small = Math.max(1, ...sizes.filter((_, i) => i !== largest))
  const compact = atlas && sizes.length > 1 && tile >= 64 && (small + 4) * (sizes.length - 1) <= tile + 4 &&
    small <= tile / 4
  const cols = Math.ceil(Math.sqrt(materials.length)),
    rows = Math.ceil(materials.length / cols)
  let stride = tile + 4,
    width = compact ? stride : cols * stride,
    height = compact ? stride + small + 4 : rows * stride
  while (
    atlas &&
    tile > 1 &&
    (width > 8192 || height > 8192 || width * height * mapCount * 4 > 512 * 1024 * 1024)
  ) {
    tile = Math.max(1, Math.floor(tile / 2))
    stride = tile + 4
    width = cols * stride
    height = rows * stride
  }
  if (atlas && (width > 8192 || height > 8192 || width * height * mapCount * 4 > 512 * 1024 * 1024))
    throw Error('Material atlas exceeds 512 MiB / 8192px limit')
  const strip = atlas && (basisStrip(materials, textureFields, defaults) ||
    basisColumn(materials, textureFields, defaults))
  data.images = strip ? strip.images : atlas
    ? defaults.map((image, k) =>
        k < mapCount ? { width, height, pixels: new Uint8Array(width * height * 4) } : image,
      )
    : materialTextureKeys.map((key, k) => first[key] || defaults[k])
  data.materialRecords = new Float32Array(materials.length * 48)
  materials.forEach((m, i) => {
    const record = data.materialRecords.subarray(i * 48, (i + 1) * 48),
      helper = compact && i !== largest,
      size = helper ? small : tile,
      extent = size + 4,
      x = compact ? (helper ? (i < largest ? i : i - 1) * extent : 0) : (i % cols) * stride,
      y = compact ? (helper ? stride : 0) : Math.floor(i / cols) * stride
    for (const k of [0, 5, 10, 15, 16, 21, 26, 31]) record[k] = 1
    // Material records reuse the unused world matrix.
    record.set(m.specularColorFactor ?? [1, 1, 1], 0)
    record[3] = m.specularFactor ?? 1
    record[10] = (m.specularTexture ? 1 : 0) | (m.specularColorTexture ? 2 : 0) |
      ((m.specularTexCoords?.[0] ?? 0) << 2) | ((m.specularTexCoords?.[1] ?? 0) << 3)
    record[4] = m.clearcoatFactor ?? 0
    record[5] = m.clearcoatRoughnessFactor ?? 0
    record[6] = m.occlusionTexCoord ?? 0
    record[7] =
      (m.clearcoatTexture ? 1 : 0) |
      (m.clearcoatRoughnessTexture ? 2 : 0) |
      (m.clearcoatNormalTexture ? 4 : 0)
    const uv = m.clearcoatTexCoords ?? [0, 0, 0]
    record[8] = uv[0] | (uv[1] << 1) | (uv[2] << 2)
    record[9] = m.clearcoatNormalScale ?? 1
    record[11] = m.hybridReflectionStrength ?? -1
    record.set(m.attenuationColor ?? [1, 1, 1], 12)
    record[15] = (m.thicknessFactor ?? 0) * (m.inverseAttenuationDistance ?? 0)
    record.set(m.sheenColorFactor ?? [0, 0, 0], 16)
    record[19] = m.sheenRoughnessFactor ?? 0
    record[20] = (m.sheenColorTexture ? 1 : 0) | (m.sheenRoughnessTexture ? 2 : 0) |
      ((m.sheenTexCoords?.[0] ?? 0) << 2) | ((m.sheenTexCoords?.[1] ?? 0) << 3) |
      (m.iridescenceTexture ? 16 : 0) | (m.iridescenceThicknessTexture ? 32 : 0) |
      ((m.iridescenceTexCoords?.[0] ?? 0) << 6) | ((m.iridescenceTexCoords?.[1] ?? 0) << 7) |
      (Math.round(((m.iridescenceBaseIor ?? 1.5) - 1) * 2047.5) << 8) |
      (m.anisotropyTexture ? 1 << 20 : 0) | ((m.anisotropyTexCoord ?? 0) << 21) | (m.triplanar ? 1 << 22 : 0)
    record.set([m.iridescenceFactor ?? 0, m.iridescenceIor ?? 1.3,
      m.iridescenceThicknessMinimum ?? 100, m.iridescenceThicknessMaximum ?? 400], 28)
    if (m.independentUVTransform) {
      record.set(m.independentUVTransform, 21)
    }
    const rotation = ((m.anisotropyRotation ?? 0) % Math.PI) / Math.PI
    const turn = Math.round((rotation < 0 ? rotation + 1 : rotation) * 2048) & 2047
    record[27] = (m.independentUVMaps ?? 0) |
      (Math.round((m.anisotropyStrength ?? 0) * 2047) << 2) | (turn << 13)
    record.set(m.baseColor, 32)
    record.set([m.metallic, m.roughness, m.normalScale, m.occlusionStrength], 36)
    record.set(m.emissive, 40)
    record[43] =
      ['OPAQUE', 'MASK', 'BLEND'].indexOf(m.alphaMode ?? 'OPAQUE') +
      (m.doubleSided ? 4 : 0) +
      (m.unlit ? 8 : 0) +
      (m.emissiveTexCoord ? 16 : 0) +
      (m.baseColorWrap ?? 0) * 32 +
      (m.transmissionTexture ? 512 : 0) +
      (m.thicknessTexture ? 1024 : 0) +
      (m.alphaCutoff ?? 0.5) * 0.25
    record.set(
      strip ? strip.uv(i) : atlas
        ? [(size - 1) / width, (size - 1) / height, (x + 2.5) / width, (y + 2.5) / height]
        : [1, 1, 0, 0],
      44,
    )
    if (atlas && !strip)
      for (let k = 0; k < mapCount; k++) {
        const src = m[materialTextureKeys[k]] || defaults[k],
          dst = data.images[k].pixels
        // Solid maps cover whole tiles when another channel sets the resolution.
        // Fill the padded tile directly, including white thickness/transmission.
        if (size >= 32 && src.width === 1 && src.height === 1 && canCopyTile(m, k)) {
          const pixel = new Uint8Array(src.pixels)
          if (k === 2) pixel[0] = pixel[3] = 255
          const value = new Uint32Array(pixel.buffer)[0]
          const words = new Uint32Array(dst.buffer)
          for (let row = 0; row < extent; row++) {
            const start = (y + row) * width + x
            words.fill(value, start, start + extent)
          }
          continue
        }
        if (src.width === size && src.height === size && canCopyTile(m, k)) {
          copyTile(dst, width, x, y, src, size, k)
          continue
        }
        const coordinate = (p, sourceSize) =>
          Math.round(Math.max(0, Math.min(1, (p - 2) / Math.max(1, size - 1))) * (sourceSize - 1))
        const columns = Int32Array.from(
          { length: extent },
          (_, px) => coordinate(px, src.width) * 4,
        )
        for (let py = 0; py < extent; py++) {
          const sourceRow = coordinate(py, src.height) * src.width * 4
          let to = ((y + py) * width + x) * 4
          for (let px = 0; px < columns.length; px++) {
            const column = columns[px]
            const packedChannel = (image, channel) => image
              ? image.pixels[(coordinate(py, image.height) * image.width + coordinate(px, image.width)) * 4 + channel]
              : 255
            const from = sourceRow + column
            dst[to++] = k === 2 ? packedChannel(m.thicknessTexture, 1) :
              k === 6 && m.iridescenceTexture ? packedChannel(m.iridescenceTexture, 0) : src.pixels[from]
            const packedColor = k === 3 ? m.specularColorTexture : k === 5 ? m.sheenColorTexture : null
            if (packedColor) {
              for (let channel = 0; channel < 3; channel++)
              {
                const value = packedChannel(packedColor, channel) / 255
                dst[to++] = Math.round(255 * (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4))
              }
            } else {
              dst[to++] = src.pixels[from + 1]
              dst[to++] = k === 6 && m.iridescenceThicknessTexture ?
                packedChannel(m.iridescenceThicknessTexture, 1) : src.pixels[from + 2]
              dst[to++] = k === 2 ? packedChannel(m.transmissionTexture, 0) :
                k === 1 && m.specularTexture ? packedChannel(m.specularTexture, 3) :
                k === 6 && m.sheenRoughnessTexture ? packedChannel(m.sheenRoughnessTexture, 3) :
                k === 7 && m.anisotropyTexture ? packedChannel(m.anisotropyTexture, 2) : src.pixels[from + 3]
              if (k === 4 && m.anisotropyTexture) {
                const dx = packedChannel(m.anisotropyTexture, 0) * (2 / 255) - 1
                const dy = packedChannel(m.anisotropyTexture, 1) * (2 / 255) - 1
                const turn = Math.atan2(dy, dx) / Math.PI
                dst[to - 1] = Math.round((turn - Math.floor(turn)) * 256) & 255
              }
            }
          }
        }
      }
  })
  return data
}

export function materialCapabilities() {
  return {
    basisAtlas: false,
    basisFormat: null,
    opaque: true,
    mask: true,
    blend: true,
    doubleSided: true,
    maskShadows: true,
    blendShadows: false,
    maskRayTracing: false,
    blendRayTracing: false,
    rayMaterialSidedness: false,
    alphaAwarePicking: false,
    blendMSAA: false,
    blendTAA: false,
    blendAASplit: false,
    transparency: 'weighted-blended-oit',
  }
}

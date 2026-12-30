import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  editableMaterials,
  materialTextureKeys,
  packMaterials,
  retainBasisSources,
  validateMaterial,
} from '../web/src/MaterialData.js'
import { basisFormat, compressedMaterial } from '../web/src/CompressedMaterials.js'

const device = (...features) => ({ features: new Set(features) })
const image = (width = 256, height = width) => ({
  width,
  height,
  pixels: new Uint8Array(width * height * 4),
  ktx2: new Uint8Array(104),
})
const helper = validateMaterial({})
const channels = materialTextureKeys.slice(0, 5)
const compressedSlots = (data) => data.images.flatMap((im, i) => (im.ktx2 ? [i] : []))

test('only a changed material channel loses its imported Basis stream', () => {
  const original = validateMaterial({})
  for (const name of channels) original[name] = image()
  const data = { materials: [original, helper] }
  packMaterials(data)
  assert.deepEqual(compressedSlots(data), [0, 1, 2, 3, 4])
  assert.equal(data.images[0].height, 272)
  const [edited] = editableMaterials(data.materials)
  assert.equal(edited.baseColorTexture.ktx2, undefined)
  const update = () => {
    data.materials[0] = retainBasisSources(validateMaterial(edited), data.materials[0])
    packMaterials(data)
  }
  edited.roughness = 0.61
  update()
  assert.deepEqual(compressedSlots(data), [0, 1, 2, 3, 4])
  edited.baseColorTexture.pixels[103] = 34
  edited.baseColorTexture.ktx2 = original.baseColorTexture.ktx2
  update()
  assert.equal(original.baseColorTexture.pixels[103], 0)
  assert.deepEqual(compressedSlots(data), [1, 2, 3, 4])
  assert.equal(data.images[0].pixels[103], 34)
  edited.baseColorTexture = image(32)
  edited.baseColorTexture.pixels.fill(202)
  update()
  assert.deepEqual(compressedSlots(data), [1, 2, 3, 4])
  assert.equal(data.images[0].pixels[255 * 256 * 4], 202)
  data.materials.push(validateMaterial({ normalTexture: image(32) }))
  packMaterials(data)
  assert.deepEqual(compressedSlots(data), [])
  assert.equal(data.images[0].column, undefined)
})

test('shared base maps only occupy one aligned tile and mixed inputs fall back', () => {
  const map = image(512, 256)
  const color = (im) => ({ ...helper, baseColorTexture: im })
  const model = { materials: [helper, color(map), color({ ...map }), color(image(256))] }
  packMaterials(model)
  const atlas = model.images[0]
  assert.equal(atlas.column.length, 2)
  assert.deepEqual(
    atlas.column.map((tile) => tile.y),
    [0, 256],
  )
  assert.equal(atlas.height, 256 + 256 + 64)
  assert.deepEqual(model.materialRecords.slice(92, 96), model.materialRecords.slice(140, 144))
  model.materials[1] = color(image(128))
  packMaterials(model)
  assert.equal(model.images[0].column, undefined)
  assert.deepEqual(compressedSlots(model), [])
})

test('unsupported devices or malformed and incomplete sources use RGBA8', async () => {
  const astc = device('texture-compression-astc', 'texture-compression-bc')
  assert.equal(basisFormat(astc), 'astc-4x4-unorm')
  assert.equal(basisFormat(device('texture-compression-bc')), 'bc7-rgba-unorm')
  assert.equal(basisFormat(device()), null)
  const map = image()
  for (const length of [0, 1, 104]) {
    map.ktx2 = new Uint8Array(length)
    assert.equal(await compressedMaterial(astc, map, 0), null)
  }
  map.ktx2[40] = 9
  assert.equal(await compressedMaterial(astc, map, 0), null)
  assert.equal(await compressedMaterial(device(), map, 0), null)
})

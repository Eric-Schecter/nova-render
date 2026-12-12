import { test } from 'node:test'
import assert from 'node:assert/strict'
import { packMaterials } from '../web/src/MaterialData.js'
import { materialMipmaps } from '../web/src/TextureFiltering.js'
import { PickMesh } from '../web/src/Picking.js'
import { modelTriangleFloats, modelVertexFloats } from '../web/src/ModelVertex.js'

function surface(width, red) {
  const pixels = new Uint8Array(width * width * 4)
  for (let i = 0; i < pixels.length; i += 4) pixels.set([red, 0, 0, 255], i)
  return {
    baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1, normalScale: 1,
    occlusionStrength: 1, emissive: [0, 0, 0],
    baseColorTexture: { width, height: width, pixels },
  }
}
test('small maps retain distinct UV regions and gutters around a large material', () => {
  const model = packMaterials({ materials: [surface(2, 7), surface(128, 8), surface(4, 9)] })
  const { width, height, pixels } = model.images[0]
  assert.deepEqual([width, height], [132, 140])
  for (let i = 0; i < 3; i++) {
    const [u, v, x, y] = model.materialRecords.slice(i * 48 + 44, i * 48 + 48)
    for (const edge of [0, 1]) {
      const col = Math.floor(width * (x + edge * u)) + (edge ? 2 : -2)
      const row = Math.floor(height * (y + edge * v)) + (edge ? 2 : -2)
      assert.equal(pixels[4 * (row * width + col)], 7 + i)
    }
  }
  model.materials[0] = surface(128, 72)
  packMaterials(model)
  assert.equal(model.images[0].width, 264)
  assert.equal(model.images[0].pixels[0], 72)
})

test('linear-light and data mips cover even blocks and odd trailing texels', () => {
  const pixels = new Uint8Array(6 * 2 * 4)
  for (let i = 0; i < 12; i++) if (i % 2) pixels.fill(255, i * 4, i * 4 + 4)
  for (const slot of [0, 1, 4]) {
    const levels = materialMipmaps({ width: 6, height: 2, pixels }, slot)
    assert.deepEqual(levels.map((m) => m.width), [6, 3, 1])
    const value = slot === 1 ? 128 : 188
    assert.deepEqual([...levels.at(-1).pixels], [value, value, value, 128])
  }
})

test('median picking hierarchy has the same bounds after a full refit', () => {
  const vertices = new Float32Array(37 * modelTriangleFloats)
  for (let i = 0; i < vertices.length; i += modelVertexFloats)
    vertices.set([Math.sin(i), Math.cos(i), i / 100], i)
  const mesh = new PickMesh({ vertices })
  assert.deepEqual(mesh.nodes, mesh.refit({ vertices }).nodes)
  const { bounds, triangles } = mesh.toBuffers()
  const restored = PickMesh.fromBuffers({ vertices }, bounds, triangles)
  assert.deepEqual(restored.nodes, mesh.nodes)
  assert.deepEqual(restored.shadowRecords(), mesh.shadowRecords())
  assert.deepEqual(restored.refit({ vertices }).nodes, mesh.nodes)
})

test('solid atlas tiles include padding and respect packed extension channels', () => {
  const pixel = (rgba) => ({ width: 1, height: 1, pixels: Uint8Array.from(rgba) })
  const m = { ...surface(32, 9), metallicRoughnessTexture: pixel([8, 7, 6, 5]) }
  const n = { ...m, thicknessTexture: pixel([2, 3, 4, 5]), transmissionTexture: pixel([1, 2, 3, 4]) }
  const image = packMaterials({ materials: [m, n] }).images[2]
  for (const y of [0, 18, 35]) {
    for (const x of [0, 18, 35]) {
      const start = (y * image.width + x) * 4
      assert.deepEqual([...image.pixels.subarray(start, start + 4)], [255, 7, 6, 255])
      assert.deepEqual([...image.pixels.subarray(start + 144, start + 148)], [3, 7, 6, 1])
    }
  }
})

test('row copies preserve gutters, metallic channels and packed overrides', () => {
  const map = (bytes) => ({ width: 2, height: 2, pixels: Uint8Array.from(bytes) })
  const tex = map(Array.from({ length: 16 }, (_, i) => i + 1))
  const m = { ...surface(2, 20), baseColorTexture: tex, metallicRoughnessTexture: tex }
  const model = packMaterials({ materials: [m, surface(2, 8)] })
  const sample = (slot, x, y) => {
    const image = model.images[slot]
    const offset = (y * image.width + x) * 4
    return Array.from(image.pixels.slice(offset, offset + 4))
  }
  assert.deepEqual(sample(0, 0, 0), [1, 2, 3, 4])
  assert.deepEqual(sample(0, 5, 5), [13, 14, 15, 16])
  assert.deepEqual(sample(0, 6, 5), [8, 0, 0, 255])
  assert.deepEqual(sample(2, 5, 5), [255, 14, 15, 255])
  m.transmissionTexture = tex
  m.thicknessTexture = tex
  packMaterials(model)
  assert.deepEqual(sample(2, 5, 5), [14, 14, 15, 13])
})

test('flat and mixed mip blocks preserve RGBA bytes on offset views', () => {
  const a = [19, 37, 243, 30], b = [246, 11, 27, 219], c = [19, 37, 243, 92]
  for (const offset of [0, 1, 4]) {
    const pixels = new Uint8Array(69).subarray(offset, offset + 64)
    pixels.set([a, a, a, a, a, a, a, b, a, a, b, b, a, c, b, b].flat())
    for (const slot of [0, 1, 4]) {
      const [, half, last] = materialMipmaps({ width: 4, height: 4, pixels }, slot)
      const mixed = slot === 1 ? [76, 31, 189, 77] : [133, 32, 214, 77]
      // 0.10.56 rounds the alpha-only block to 45 after normalization.
      assert.deepEqual([...half.pixels], [...a, ...mixed, 19, 37, 243, 45, ...b])
      assert.deepEqual([...last.pixels], slot === 1 ? [90, 29, 176, 93] : [147, 31, 206, 93])
    }
  }
})

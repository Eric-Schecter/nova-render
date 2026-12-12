import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadGLB } from '../web/src/GLTFLoader.js'
import { modelTriangleFloats, modelVertexFloats } from '../web/src/ModelVertex.js'
import { PickMesh } from '../web/src/Picking.js'

// Index 6 aliases the cache slot of 0 in this two-triangle primitive.
function mesh({ indexType, normals = true, truncated = false } = {}) {
  const indices = [0, 1, 2, 6, 1, 0]
  const points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 1]]
  const rows = indexType ? points : indices.map(i => points[i])
  const vectors = new Float32Array(rows.flatMap(([x, y, z]) => [x, y, z, y, z, 1]))
  const primitive = { attributes: { POSITION: 0 } }
  if (normals) primitive.attributes.NORMAL = 1
  const views = [{ buffer: 0, byteLength: vectors.byteLength, byteStride: 24 }]
  const accessors = [0, 12].map(byteOffset => ({
    bufferView: 0, byteOffset, type: 'VEC3', componentType: 5126, count: rows.length,
  }))
  let bin = Buffer.from(vectors.buffer)
  if (indexType) {
    const packed = new indexType(indices)
    const componentType = { 1: 5121, 2: 5123, 4: 5125 }[packed.BYTES_PER_ELEMENT]
    views.push({ buffer: 0, byteOffset: bin.length, byteLength: packed.byteLength - Number(truncated) })
    accessors.push({ bufferView: 1, type: 'SCALAR', componentType, count: indices.length })
    primitive.indices = 2
    bin = Buffer.concat([bin, Buffer.from(packed.buffer)])
  }
  const json = JSON.stringify({
    asset: { version: '2.0' }, scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0 }, { mesh: 0, scale: [-1, 1, 1], translation: [3, 0, 0] }],
    meshes: [{ primitives: [primitive] }], bufferViews: views, accessors, buffers: [{ byteLength: bin.length }],
  })
  const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4))
  const binary = Buffer.concat([bin], Math.ceil(bin.length / 4) * 4)
  const words = (...args) => Buffer.from(new Uint32Array(args).buffer)
  const glb = Buffer.concat([
    words(0x46546c67, 2, 28 + text.length + binary.length, text.length, 0x4e4f534a),
    text, words(binary.length, 0x004e4942), binary,
  ])
  return loadGLB('data:model/gltf-binary;base64,' + glb.toString('base64'), { pack: false })
}

test('indexed expansion preserves mirrored winding, interleaved attributes and flat normals', async () => {
  for (const normals of [true, false]) {
    const expected = await mesh({ normals })
    assert.equal(expected.vertices.length, 4 * modelTriangleFloats)
    for (const indexType of [Uint8Array, Uint16Array, Uint32Array]) {
      const actual = await mesh({ indexType, normals })
      assert.deepEqual(actual.vertices, expected.vertices)
    }
  }
  await assert.rejects(mesh({ indexType: Uint16Array, truncated: true }), /Out-of-bounds glTF accessor/)
})

test('median BVH partitions match full centroid sorting, including tied and excluded triangles', () => {
  for (const count of [8, 9, 17, 18, 33, 127, 513]) {
    const vertices = new Float32Array(count * modelTriangleFloats)
    const active = []
    for (let i = 0; i < count; i++) {
      const skip = count > 33 && i % 5 === 0
      if (!skip) active.push(i)
      for (let j = 0; j < 3; j++) {
        const at = i * modelTriangleFloats + j * modelVertexFloats
        vertices.set([i % 7, (count - i) % 4, j], at)
        vertices[at + 14] = Number(skip)
      }
    }
    const bvh = new PickMesh({ vertices })
    function check(index, ids) {
      const node = bvh.nodes[index]
      if (ids.length <= 8) {
        assert.equal(node.count, ids.length)
        assert.deepEqual(bvh.triangles.slice(node.first, node.first + node.count), ids)
        return
      }
      const spans = node.maximum.map((v, i) => v - node.minimum[i])
      const axis = spans.indexOf(Math.max(...spans))
      const key = i => vertices[i * modelTriangleFloats + axis]
      ids.sort((a, b) => key(a) - key(b) || a - b)
      const half = Math.floor(ids.length / 2)
      check(node.left, ids.slice(0, half))
      check(node.right, ids.slice(half))
    }
    check(0, active)
    assert.deepEqual(bvh.nodes, bvh.refit({ vertices }).nodes)
  }
})

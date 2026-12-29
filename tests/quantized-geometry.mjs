import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeQuantizedGeometry } from '../web/src/QuantizedGeometry.js'

const ext = 'KHR_mesh_quantization'
const position = { count: 2, type: 'VEC3', componentType: 5122 }

function fixture() {
  // A nonzero starting offset, interleaved vertices and an unaligned BIN end.
  const bin = new Uint8Array(64).subarray(1, 56)
  const view = new DataView(bin.buffer, bin.byteOffset)
  for (const [i, value] of [-32768, 0, 32767, -12, 4, 6].entries())
    view.setInt16(Math.floor(i / 3) * 20 + (i % 3) * 2, value, true)
  bin.set([128, 0, 127, 0, 127, 0, 0, 129, 0, 255, 255, 255], 8)
  bin.set([0, 127, 0, 0, 0, 0, 127, 127, 0, 0, 0, 0], 28)
  bin[40] = 1
  bin.set([255, 127, 0, 128, 1, 0], 44)
  const attributes = { TANGENT: 2, NORMAL: 1, POSITION: 0, TEXCOORD_1: 3, JOINTS_0: 5 }
  const json = {
    extensionsUsed: [ext, 'KHR_texture_transform'],
    extensionsRequired: [ext],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteStride: 20, byteLength: 40 },
      { buffer: 0, byteOffset: 40, byteLength: 4 },
      { buffer: 0, byteOffset: 44, byteLength: 6 },
    ],
    nodes: [{ scale: [0.1, 0.1, 0.1], translation: [2, 3, 4], mesh: 0 }],
    meshes: [{ primitives: [{ attributes, targets: [{ POSITION: 4 }] }, { attributes }] }],
    accessors: [
      { ...position, bufferView: 0 },
      { ...position, bufferView: 0, byteOffset: 8, componentType: 5120, normalized: true },
      {
        ...position,
        bufferView: 0,
        byteOffset: 12,
        type: 'VEC4',
        componentType: 5120,
        normalized: true,
      },
      {
        ...position,
        bufferView: 0,
        byteOffset: 16,
        type: 'VEC2',
        componentType: 5123,
        normalized: true,
      },
      {
        ...position,
        normalized: true,
        sparse: {
          count: 1,
          indices: { bufferView: 1, componentType: 5125 },
          values: { bufferView: 2 },
        },
      },
      { ...position, bufferView: 0, byteOffset: 12, type: 'VEC4', componentType: 5121 },
    ],
  }
  return { bin, json }
}

test('quantized streams are expanded once, preserving joint data, node transforms and sparse bounds', () => {
  const { bin, json } = fixture()
  const before = structuredClone(json)
  const output = decodeQuantizedGeometry(json, bin, 176)
  assert.equal(output.length, 176)
  assert.equal(json.buffers[0].byteLength, output.length)
  assert.deepEqual(output.subarray(0, bin.length), bin)
  assert.deepEqual(json.nodes, before.nodes)
  assert.deepEqual(json.meshes, before.meshes)
  assert.deepEqual(json.accessors[5], before.accessors[5])
  assert.deepEqual(json.extensionsUsed, ['KHR_texture_transform'])
  assert.equal(json.extensionsRequired, undefined)
  assert.equal(json.bufferViews.length, 8)
  function decoded(i) {
    const a = json.accessors[i]
    assert.equal(a.componentType, 5126)
    assert.equal(a.byteOffset, undefined)
    assert.equal(a.normalized, undefined)
    assert.equal(a.sparse, undefined)
    const { byteOffset, byteLength } = json.bufferViews[a.bufferView]
    return [...new Float32Array(output.buffer, byteOffset, byteLength / 4)]
  }
  assert.deepEqual(decoded(0), [-32768, 0, 32767, -12, 4, 6])
  assert.deepEqual(decoded(1), [-1, 0, 1, 0, 1, 0])
  assert.deepEqual(decoded(2), [1, 0, 0, -1, 0, 0, 1, 1])
  assert.deepEqual(decoded(3), [Math.fround(65280 / 65535), 1, 0, 0])
  assert.deepEqual(decoded(4), [0, 0, 0, 1, -1, Math.fround(1 / 32767)])
  assert.deepEqual(json.accessors[4].min, [0, -1, 0])
  assert.deepEqual(json.accessors[4].max, [1, 0, Math.fround(1 / 32767)])
})

test('invalid strides, ranges, sparse indices, formats and excessive expansion fail', () => {
  for (const mutate of [
    ({ json }) => (json.bufferViews[0].byteStride = 3),
    ({ json }) => json.bufferViews[0].byteLength--,
    ({ json }) => (json.accessors[2].normalized = false),
    ({ json }) => (json.accessors[0].count = 0xffffffff),
    ({ json }) => (json.accessors[4].sparse.values.bufferView = 3),
    ({ bin }) => (bin[40] = 2),
    ({ json, bin }) => {
      const sparse = json.accessors[4].sparse
      sparse.count = 2
      sparse.indices.componentType = 5121
      json.accessors[4].componentType = 5120
      bin[41] = 1
    },
  ]) {
    const data = fixture()
    mutate(data)
    assert.throws(
      () => decodeQuantizedGeometry(data.json, data.bin, 512),
      /Invalid KHR|buffer limit/,
    )
  }
  const { bin, json } = fixture()
  assert.throws(() => decodeQuantizedGeometry(json, bin, 175), /buffer limit/)
})

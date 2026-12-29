import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeGLB } from '../web/src/GLTF.js'
import { parseGLB } from '../web/src/GLTFLoader.js'

const ext = 'EXT_meshopt_compression',
  khr = 'KHR_meshopt_compression'
const words = (...args) => Buffer.from(new Uint32Array(args).buffer)
function pack(doc, data) {
  const json = Buffer.from(JSON.stringify(doc))
  const padded = Math.ceil(json.length / 4) * 4
  return Buffer.concat([
    words(0x46546c67, 2, padded + 28 + data.length, padded, 0x4e4f534a),
    json,
    Buffer.alloc(padded - json.length, 32),
    words(data.length, 0x004e4942),
    data,
  ])
}

// Three float32 positions, encoded with meshoptimizer 1.0 in each bitstream version.
function triangle(name, edit = () => {}) {
  const positions = Buffer.from(
    name === ext
      ? 'oAAAATAAAAD/ATAAAAB9AAABPAAAAP//ATwAAAB+fQAAAQwAAAD/AQwAAAB+AAAAAAAAAAAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAA='
      : 'ofr66gD/AAB9AAAA/wB/fgAAfwAAAAAAAAAAAAAAgD8AAAAAAAAAAAABAQ==',
    'base64',
  )
  const idx = Buffer.from('0QAEBAAAAAA=', 'base64')
  const start = Math.ceil(positions.length / 4) * 4
  const data = Buffer.concat([positions, Buffer.alloc(start - positions.length), idx, words(17)])
  const codec = {
    buffer: 0,
    byteLength: positions.length,
    count: 3,
    byteStride: 12,
    mode: 'ATTRIBUTES',
  }
  const doc = {
    asset: { version: '2.0' },
    extensionsUsed: [name, 'KHR_materials_unlit'],
    extensionsRequired: [name],
    buffers: [
      { byteLength: data.length },
      { byteLength: 42, extensions: { [name]: { fallback: true } } },
    ],
    bufferViews: [
      { buffer: 1, byteLength: 36, byteStride: 12, extensions: { [name]: codec } },
      {
        buffer: 1,
        byteOffset: 36,
        byteLength: 6,
        extensions: {
          [name]: {
            buffer: 0,
            byteOffset: start,
            byteLength: idx.length,
            byteStride: 2,
            count: 3,
            mode: 'INDICES',
          },
        },
      },
      { buffer: 0, byteOffset: start + idx.length, byteLength: 4 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        type: 'VEC3',
        count: 3,
        min: [0, 0, 0],
        max: [1, 1, 1],
      },
      { bufferView: 1, componentType: 5123, type: 'SCALAR', count: 3 },
    ],
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, extras: { id: 91 } }],
    materials: [{ extensions: { KHR_materials_unlit: {} } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
  }
  edit(codec, doc)
  return pack(doc, data)
}

for (const name of [ext, khr])
  test(name + ' preserves accessors, unrelated data and render input', async () => {
    const bytes = triangle(name)
    const container = Buffer.concat([Buffer.alloc(5), bytes])
    const editable = await decodeGLB(container.subarray(5))
    const length = new DataView(editable.buffer).getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(editable.subarray(20, 20 + length)))
    assert.equal(json.extensionsRequired, undefined)
    assert.deepEqual(json.extensionsUsed, ['KHR_materials_unlit'])
    assert.equal(json.nodes[0].extras.id, 91)
    assert.deepEqual(json.buffers, [{ byteLength: 48 }])
    assert.deepEqual(
      json.bufferViews.map((v) => v.byteOffset),
      [0, 36, 44],
    )
    assert.deepEqual(
      [...new Float32Array(editable.buffer, 28 + length, 9)],
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
    )
    assert.deepEqual([...new Uint16Array(editable.buffer, 28 + length + 36, 3)], [0, 1, 2])
    assert.equal(editable.at(-4), 17)
    assert.equal(await decodeGLB(editable), editable)
    const load = (data) => parseGLB(data, { pack: false })
    assert.deepEqual((await load(bytes)).vertices, (await load(editable)).vertices)
  })

test('Meshopt rejects conflicting streams, bad versions, ranges and allocation claims', async () => {
  for (const mutate of [
    (c) => (c.byteOffset = 100),
    (c) => (c.filter = 'QUATERNION'),
    (c) => (c.count = 0xffffffff),
    (c) => (c.byteStride = 0),
    (_, j) => delete j.extensionsRequired,
    (_, j) => j.extensionsRequired.push(ext),
    (_, j) => (j.bufferViews[2].buffer = 1),
    (_, j) => (j.buffers[1].byteLength = 1),
    (_, j) => (j.bufferViews[1].extensions[khr].byteLength = 3),
  ])
    await assert.rejects(decodeGLB(triangle(khr, mutate)))
  await assert.rejects(decodeGLB(triangle(khr), { maxBytes: 12 }))
  await assert.rejects(decodeGLB(triangle(ext).subarray(1)))
})

test('JSON-only camera exports pass through without a BIN chunk', async () => {
  const json = Buffer.from('{"asset":{"version":"2.0"},"nodes":[{"name":"Camera"}]} ')
  const bytes = Buffer.concat([
    words(0x46546c67, 2, 20 + json.length, json.length, 0x4e4f534a),
    json,
  ])
  assert.equal(await decodeGLB(bytes), bytes)
})

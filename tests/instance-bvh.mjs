import test from 'node:test'
import assert from 'node:assert/strict'
import { instanceBVH } from '../web/src/InstanceBVH.js'
import { instanceNormal } from '../web/src/SceneData.js'
import { buildLightSampling } from '../web/src/LightSampling.js'

function part(first, x, assetId = 'A', scale = 1) {
  const vertices = new Float32Array(12 * 60)
  for (let i = 0; i < 36; i++) {
    vertices[i * 20] = Math.floor(i / 3) + (i % 3 === 1 ? 1 : 0)
    vertices[i * 20 + 1] = i % 3 === 2 ? 1 : 0
    vertices[i * 20 + 3] = 1
  }
  const world = [scale, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]
  return { first, vertices, assetId, world, normal: instanceNormal(world) }
}
test('shared local BLAS, distinct instance emitter IDs and TLAS-only refit', () => {
  const parts = [part(0, 0), part(12, 30, 'B'), part(24, -30)]
  const t = instanceBVH(parts),
    u = new Uint32Array(t.nodes.buffer),
    f = new Float32Array(u.buffer)
  const leaf = (id) => u[(t.count + (id >> 2)) * 12 + 8 + (id & 3)] * 12
  assert.equal(t.vertices.length, 24 * 60)
  assert.equal(u[leaf(0) + 9], u[leaf(24) + 9])
  assert.notEqual(u[leaf(0) + 9], u[leaf(12) + 9])
  const before = t.nodes.slice(t.count * 48),
    v = t.vertices.slice()
  const moved = { ...part(24, -90, 'A', -2), castShadow: false }
  t.refit([parts[0], parts[1], moved])
  assert.deepEqual(t.nodes.slice(t.count * 48), before)
  assert.deepEqual(t.vertices, v)
  assert.ok(Math.abs(f[0] + 114) < 0.001 && Math.abs(f[4] - 42) < 0.001)
  assert.equal(u[leaf(24) + 10], 1)
  assert.equal(f[leaf(24) + 15], -90)
  assert.equal(f[leaf(24) + 24], -0.5)
  for (let j = 0; j < 36; j++) {
    assert.equal(j - u[leaf(j) + 7], t.localIds[j])
    assert.equal(t.vertices[t.localIds[j] * 60], t.originalIds[j] % 12)
  }
  const { words } = buildLightSampling(
    { materials: [{ emissive: [1, 1, 1] }] },
    [],
    v,
    t.originalIds,
    t.localIds,
  )
  assert.equal(words[0], 36)
})

test('large shared BLAS preserves threaded escapes and triangle identity across SAH splits', () => {
  const count = 257
  const vertices = new Float32Array(count * 60)
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 3; j++) {
      const v = i * 60 + j * 20
      vertices[v] = ((i * 173) % count) + (j === 1 ? 0.5 : 0)
      vertices[v + 1] = j === 2 ? 1 : 0
      vertices[v + 3] = 1
    }
  }
  const tree = instanceBVH([
    { ...part(0, 0), vertices },
    { ...part(count, 30), vertices },
  ])
  const u = new Uint32Array(tree.nodes.buffer),
    f = new Float32Array(u.buffer)
  const root = u[12 + 9]
  assert.equal(root, u[48 + 9])
  const seen = new Set()
  function walk(node) {
    const p = node * 12,
      escape = u[p + 3]
    assert.ok(escape > node && escape <= u.length / 12)
    if (!u[p + 8]) {
      const right = walk(node + 1)
      assert.equal(walk(right), escape)
    } else {
      assert.equal(escape, node + 1)
      assert.ok(u[p + 8] <= 4)
      for (let i = u[p + 7]; i < u[p + 7] + u[p + 8]; i++) {
        const id = tree.originalIds[i]
        assert.equal(tree.originalIds[count + i], id + count)
        assert.equal(tree.vertices[i * 60], vertices[id * 60])
        assert.ok(f[p] <= vertices[id * 60] && f[p + 4] >= vertices[id * 60] + 0.5)
        seen.add(id)
      }
    }
    return escape
  }
  assert.equal(walk(root), u.length / 12)
  assert.equal(seen.size, count)
})

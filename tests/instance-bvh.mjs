import test from 'node:test'
import assert from 'node:assert/strict'
import { instanceBVH } from '../web/src/InstanceBVH.js'
function part(first, x) {
  const vertices = new Float32Array(12 * 60)
  for (let i = 0; i < 36; i++) {
    vertices[i * 20] = x + Math.floor(i / 3) + (i % 3 === 1 ? 1 : 0)
    vertices[i * 20 + 1] = i % 3 === 2 ? 1 : 0
  }
  return { first, vertices }
}
test('threaded instance subtrees refit moved leaves and ancestors in place', () => {
  const parts = [part(0, 0), part(12, 30), part(24, -30)]
  const tree = instanceBVH(parts),
    before = tree.vertices.slice()
  const next = [parts[0], part(12, -90), parts[2]]
  const { changed } = tree.refit(next)
  assert.equal(changed.length, 1)
  const f = new Float32Array(tree.nodes.buffer),
    u = new Uint32Array(f.buffer)
  assert.equal(f[0], -90)
  assert.equal(f[4], 12)
  assert.equal(u[3], tree.count)
  const seen = []
  for (let i = 0; i < tree.count; i++) {
    const p = i * 12
    assert.ok(u[p + 3] > i && u[p + 3] <= tree.count)
    for (let j = u[p + 7]; j < u[p + 7] + u[p + 8]; j++) {
      const id = tree.originalIds[j]
      seen.push(id)
      assert.equal(tree.vertices[j * 60], next[Math.floor(id / 12)].vertices[(id % 12) * 60])
      if (id < 12 || id >= 24) assert.equal(tree.vertices[j * 60], before[j * 60])
      for (let a = 0; a < 3; a++)
        for (let k = 0; k < 3; k++) {
          const v = tree.vertices[j * 60 + a * 20 + k]
          assert.ok(v >= f[p + k] && v <= f[p + 4 + k])
        }
    }
  }
  assert.deepEqual(
    seen.sort((a, b) => a - b),
    Array.from({ length: 36 }, (_, i) => i),
  )
  tree.refit(parts)
  assert.deepEqual(tree.vertices, before)
})

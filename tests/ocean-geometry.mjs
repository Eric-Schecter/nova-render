import assert from 'node:assert/strict'
import test from 'node:test'
import { oceanGrid, oceanQuality } from '../web/src/OceanGeometry.js'
import { createOceanPass } from '../web/src/Nova.js'

test('polar LOD uses one connected, consistently wound disk with shared ring and seam vertices', () => {
  for (const [quality, [sides, rings]] of Object.entries(oceanQuality)) {
    const { vertices, indices } = oceanGrid(quality, 8192)
    assert.equal(vertices.length, 3 * (1 + sides * rings))
    assert.equal(indices.length, 3 * sides * (2 * rings - 1))
    let spacing = 0
    for (let r = 0; r < rings; ++r) {
      const start = (1 + r * sides) * 3
      assert.ok(vertices[start + 2] > spacing)
      spacing = vertices[start + 2]
      for (let i = 0; i < sides; ++i) assert.equal(vertices[start + 3 * i + 2], spacing)
    }
    const edges = new Map()
    const count = vertices.length / 3
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i],
        b = indices[i + 1],
        c = indices[i + 2]
      const x = (j) => vertices[3 * j],
        z = (j) => vertices[3 * j + 1]
      assert.ok((x(b) - x(a)) * (z(c) - z(a)) < (z(b) - z(a)) * (x(c) - x(a)))
      for (const [u, v] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        const id = Math.min(u, v) * count + Math.max(u, v)
        edges.set(id, (edges.get(id) || 0) + 1)
      }
    }
    let boundary = 0
    for (const [id, n] of edges) {
      if (n === 1) {
        assert.ok(Math.floor(id / count) >= count - sides)
        boundary++
      } else assert.equal(n, 2)
    }
    assert.equal(boundary, sides)
  }
})

test('ocean is opt-in and sampling needs no adapter, canvas, or shader download', async () => {
  const pass = createOceanPass({})
  assert.equal(pass.enabled, false)
  assert.equal(pass.getOceanSettings().receiveShadows, null)
  await pass.render(null, {})
  pass.setOcean({ enabled: true, receiveShadows: true, seaLevel: 2 })
  pass.setOceanTime(3)
  const expected = pass.sampleOcean(3, 4)
  const copy = pass.getOceanSettings()
  copy.deepColor[0] = 42
  assert.notEqual(pass.getOceanSettings().deepColor[0], 42)
  assert.throws(() => pass.setOcean({ receiveShadows: 1 }))
  pass.setOcean({ enabled: false })
  assert.deepEqual(pass.sampleOceanBatch([[3, 4]])[0], expected)
  pass.dispose()
  pass.dispose()
  assert.throws(() => pass.sampleOcean(3, 4), /disposed/)
})

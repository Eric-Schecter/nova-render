import { buildBVH } from './BVH.js'
import { modelTriangleFloats as T } from './ModelVertex.js'

// Threaded TLAS prefix, four primitive-to-leaf indices per lookup record,
// then immutable asset BLASes. Each TLAS leaf skips its two affine records.
export function instanceBVH(parts) {
  const assets = new Map()
  let triangles = 0,
    virtual = 0
  const count = 4 * parts.length - 1
  for (const p of parts) virtual += p.vertices.length / T
  let size = count + Math.ceil(virtual / 4)
  for (const p of parts) {
    if (assets.has(p.assetId)) continue
    const tree = buildBVH(p.vertices, p.vertices.length >= 128 * T ? 'sah' : 'median')
    assets.set(p.assetId, { tree, root: size, tri: triangles })
    size += tree.count
    triangles += tree.originalIds.length
  }
  if (size * 48 > 128 * 1024 * 1024) throw Error('Ray scene node table exceeds 128 MiB')
  const nodes = new Uint8Array(size * 48),
    f = new Float32Array(nodes.buffer),
    u = new Uint32Array(nodes.buffer)
  const vertices = new Float32Array(triangles * T)
  for (const entry of assets.values()) {
    const { tree, root, tri } = entry
    vertices.set(tree.vertices, tri * T)
    nodes.set(tree.nodes, root * 48)
    for (let i = root * 12; i < (root + tree.count) * 12; i += 12) {
      u[i + 3] += root
      u[i + 7] += tri
    }
    entry.ids = tree.originalIds
    delete entry.tree
  }
  const originalIds = new Uint32Array(virtual),
    localIds = new Uint32Array(virtual)
  const leaves = [],
    branches = []
  function bounds(p, root) {
    const box = new Float32Array(8)
    for (let k = 0; k < 3; k++) {
      let lo = p.world[k + 12],
        hi = lo
      for (let j = 0; j < 3; j++) {
        const a = f[root * 12 + j] * p.world[j * 4 + k],
          b = f[root * 12 + j + 4] * p.world[j * 4 + k]
        lo += Math.min(a, b)
        hi += Math.max(a, b)
      }
      const pad = 1e-6 * Math.max(1, Math.abs(lo), Math.abs(hi))
      box[k] = lo - pad
      box[k + 4] = hi + pad
    }
    if (!box.every(Number.isFinite)) throw Error('Invalid ray instance bounds')
    return box
  }
  function matrix(i, m) {
    for (let k = 0; k < 12; k++) f[i + k] = k % 4 === 3 ? m[12 + (k >> 2)] : m[k]
  }
  function update(i, p, box) {
    for (let k = 0; k < 3; k++) {
      f[i + k] = box[k]
      f[i + 4 + k] = box[k + 4]
    }
    u[i + 10] = p.castShadow === false ? 1 : 0
    matrix(i + 12, p.world)
    matrix(i + 24, p.normal)
  }
  function join(i) {
    const a = i + 12,
      b = u[a + 3] * 12
    for (let k = 0; k < 3; k++) {
      f[i + k] = Math.min(f[a + k], f[b + k])
      f[i + 4 + k] = Math.max(f[a + 4 + k], f[b + 4 + k])
    }
  }
  let cursor = 0
  function emit(list) {
    const leaf = cursor++,
      i = leaf * 12
    if (list.length === 1) {
      const { index, box } = list[0],
        p = parts[index],
        { root, tri, ids } = assets.get(p.assetId)
      leaves[index] = i
      cursor += 2
      u[i + 3] = cursor
      u[i + 7] = p.first - tri
      u[i + 9] = root
      update(i, p, box)
      ids.forEach((id, j) => {
        const v = p.first + j
        u[(count + (v >> 2)) * 12 + 8 + (v & 3)] = leaf
        originalIds[v] = p.first + id
        localIds[v] = tri + j
      })
      return
    }
    const extent = [0, 1, 2].map(
      (k) =>
        list.reduce((n, v) => Math.max(n, v.box[k + 4]), -Infinity) -
        list.reduce((n, v) => Math.min(n, v.box[k]), Infinity),
    )
    const k = extent.indexOf(Math.max(...extent))
    list.sort((a, b) => a.box[k] + a.box[k + 4] - b.box[k] - b.box[k + 4])
    const mid = list.length >> 1
    emit(list.slice(0, mid))
    emit(list.slice(mid))
    u[i + 3] = cursor
    join(i)
    branches.push(i)
  }
  emit(parts.map((p, index) => ({ index, box: bounds(p, assets.get(p.assetId).root) })))
  u[11] = count
  function refit(next) {
    next.forEach((p, index) => {
      if (p === parts[index]) return
      const i = leaves[index]
      update(i, p, bounds(p, u[i + 9]))
    })
    for (const i of branches) join(i)
    parts = next
  }
  return { count, nodes, vertices, originalIds, localIds, refit }
}

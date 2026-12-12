import { buildBVH } from './BVH.js'
import { modelTriangleFloats as T, modelVertexFloats as V } from './ModelVertex.js'

// Keep the existing threaded GPU layout. The upper tree points directly into
// contiguous instance subtrees, whose vertices remain in world space.
export function instanceBVH(parts) {
  const items = parts.map((part, index) => {
    const tree = buildBVH(part.vertices)
    return { index, tree, box: new Float32Array(tree.nodes.buffer, 0, 8) }
  })
  const count = items.reduce((n, i) => n + i.tree.count, items.length - 1)
  const nodes = new Uint8Array(count * 48),
    f = new Float32Array(nodes.buffer),
    u = new Uint32Array(nodes.buffer)
  const vertices = new Float32Array(parts.reduce((n, p) => n + p.vertices.length, 0))
  const originalIds = [],
    spans = [],
    branches = []
  let cursor = 0,
    tri = 0
  function join(i) {
    const a = i + 12,
      b = u[a + 3] * 12
    for (let k = 0; k < 3; k++) {
      f[i + k] = Math.min(f[a + k], f[b + k])
      f[i + 4 + k] = Math.max(f[a + 4 + k], f[b + 4 + k])
    }
  }
  function emit(list) {
    const base = cursor,
      i = base * 12
    if (list.length === 1) {
      const { index, tree } = list[0]
      nodes.set(tree.nodes, base * 48)
      vertices.set(tree.vertices, tri * T)
      spans[index] = { base, end: base + tree.count, tri, ids: tree.originalIds }
      for (const id of tree.originalIds) originalIds.push(parts[index].first + id)
      cursor += tree.count
      for (let j = i; j < cursor * 12; j += 12) {
        u[j + 3] += base
        u[j + 7] += tri
      }
      tri += tree.originalIds.length
      return
    }
    cursor++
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
  emit(items)
  function refit(next) {
    const changed = []
    next.forEach((part, index) => {
      if (part === parts[index]) return
      const span = spans[index]
      changed.push(span)
      span.ids.forEach((id, j) =>
        vertices.set(part.vertices.subarray(id * T, (id + 1) * T), (span.tri + j) * T),
      )
      for (let j = span.end - 1; j >= span.base; j--) {
        const i = j * 12,
          n = u[i + 8]
        if (!n) {
          join(i)
          continue
        }
        for (let k = 0; k < 3; k++) {
          let lo = Infinity,
            hi = -Infinity
          for (let p = u[i + 7] * T + k, end = p + n * T; p < end; p += V) {
            lo = Math.min(lo, vertices[p])
            hi = Math.max(hi, vertices[p])
          }
          f[i + k] = lo
          f[i + 4 + k] = hi
        }
      }
    })
    for (const i of branches) join(i)
    parts = next
    return { changed, branches }
  }
  return { count, nodes, vertices, originalIds, refit }
}

// Mariner, an original two-masted sailing vessel for the Nova ocean example.
// Local X points towards the bowsprit, Y = 0 is the designed waterline. Metres.
import { mkdirSync, writeFileSync } from 'node:fs'

const palette = {
  oak: [0.3, 0.11, 0.038],
  cedar: [0.52, 0.24, 0.076],
  teak: [0.18, 0.05, 0.016],
  pitch: [0.022, 0.013, 0.011],
  trim: [0.009, 0.044, 0.077],
  gun: [0.055, 0.066, 0.072],
  brass: [0.91, 0.56, 0.15],
  linen: [0.96, 0.83, 0.59],
  seam: [0.74, 0.59, 0.38],
  signal: [0.72, 0.022, 0.009],
  copper: [0.39, 0.066, 0.027],
  glass: [0.086, 0.31, 0.4],
}
const geometry = new Map()
const add = (a, b) => a.map((v, i) => v + b[i])
const sub = (a, b) => a.map((v, i) => v - b[i])
const mul = (a, s) => a.map((v) => v * s)
const mix = (a, b, t) => add(a, mul(sub(b, a), t))
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u]
const unit = (a) => mul(a, 1 / Math.hypot(...a))
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0)

function face(material, a, b, c, d, outward) {
  function triangle(a, b, c) {
    const n = cross(sub(b, a), sub(c, a))
    if (Math.hypot(...n) < 1e-7) return
    const flip = outward && dot(n, outward) < 0
    if (!geometry.has(material)) geometry.set(material, { vertices: [], normals: [] })
    const { vertices, normals } = geometry.get(material)
    const normal = unit(flip ? mul(n, -1) : n)
    for (const point of flip ? [a, c, b] : [a, b, c]) {
      vertices.push(...point)
      normals.push(...normal)
    }
  }
  triangle(a, b, c)
  if (d) triangle(c, d, a)
}
function beam(a, b, radius, material = 'pitch', sides = 4, end = radius) {
  const axis = unit(sub(b, a))
  const p = unit(cross(axis, Math.abs(axis[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]))
  const q = cross(axis, p)
  function spoke(i) {
    const t = (2 * Math.PI * i) / sides
    return add(mul(p, Math.cos(t)), mul(q, Math.sin(t)))
  }
  for (let i = 0; i < sides; i++) {
    const n = spoke(i),
      m = spoke(i + 1)
    face(
      material,
      add(a, mul(n, radius)),
      add(a, mul(m, radius)),
      add(b, mul(m, end)),
      add(b, mul(n, end)),
    )
  }
}
function box(center, size, material) {
  for (let k = 0; k < 3; k++)
    for (const sign of [-1, 1]) {
      const point = (a, b) =>
        center.map(
          (v, i) => v + size[i] * 0.5 * (i === k ? sign : i === (k + 1) % 3 ? a * sign : b),
        )
      face(material, point(-1, -1), point(1, -1), point(1, 1), point(-1, 1))
    }
}

// Sweep a planked hull through sections with a flared transom and rising bow.
const deck = (x) => 2.3 + 0.65 * Math.pow(Math.abs(x) / 10.5, 3) + Math.max(0, -x - 5) * 0.18
const span = (x) =>
  2.85 *
  Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(x) / 12, 2.6))) *
  (x > 6 ? Math.pow(Math.max(0, (11 - x) / 5), 0.56) : 1)
const hull = [
  [-2.35, 0.04, 'teak'],
  [-1.98, 0.33, 'copper'],
  [-1.4, 0.63, 'copper'],
  [-0.72, 0.85, 'copper'],
  [-0.08, 0.95, 'teak'],
  [0.14, 0.97, 'oak'],
  [0.42, 0.99, 'teak'],
  [0.6, 1, 'oak'],
  [0.87, 1, 'pitch'],
  [1.02, 1.01, 'cedar'],
  [1.24, 1.01, 'brass'],
  [1.32, 1.02, 'trim'],
  [1.95, 1, 'brass'],
  [2.05, 0.99, 'trim'],
  [2.26, 0.97, 'cedar'],
  [2.34, 0.98, 'oak'],
]
const stations = Array.from({ length: 29 }, (_, i) => -10 + (21 * i) / 28)
const surface = (x, j, side) => {
  const [y, scale] = hull[j],
    above = y > 0
  const rake = Math.max(0, Math.abs(x) - 6) * (above ? 0 : y * 0.18)
  return [x + Math.sign(x) * rake, above ? (y * deck(x)) / 2.34 : y, side * span(x) * scale]
}
for (let i = 1; i < stations.length; i++) {
  const a = stations[i - 1],
    b = stations[i],
    top = hull.length - 1
  face('cedar', surface(a, top, -1), surface(a, top, 1), surface(b, top, 1), surface(b, top, -1))
  for (const s of [-1, 1]) {
    for (let j = 1; j <= top; j++) {
      face(
        hull[j - 1][2],
        surface(a, j - 1, s),
        surface(b, j - 1, s),
        surface(b, j, s),
        surface(a, j, s),
        [0, 0, s],
      )
    }
    const rail = [0, 0.52, 0]
    beam(surface(a, top, s), add(surface(a, top, s), rail), 0.055, 'teak')
    beam(add(surface(a, top, s), rail), add(surface(b, top, s), rail), 0.078, 'brass')
  }
}
for (let j = 1; j < hull.length; j++) {
  face(
    hull[j - 1][2],
    surface(-10, j - 1, -1),
    surface(-10, j - 1, 1),
    surface(-10, j, 1),
    surface(-10, j, -1),
    [-1, 0, 0],
  )
}
for (const side of [-1, 1]) {
  for (let i = -5; i <= 5; i++) {
    const x = i * 1.38,
      y = (1.62 * deck(x)) / 2.34,
      z = side * span(x)
    box([x, y, z], [0.59, 0.46, 0.2], 'pitch')
    beam([x, y, z], [x, y, z + side * 0.46], 0.107, 'gun', 6, 0.095)
    box([x, y + 0.27, z], [0.66, 0.065, 0.28], 'brass')
  }
}
box([-7.88, 3.82, 0], [3.6, 1.13, 3.5], 'trim')
box([-7.88, 4.42, 0], [3.97, 0.16, 3.78], 'teak')
box([-7.88, 4.3, 0], [3.75, 0.13, 3.62], 'brass')
for (let i = 0; i < 5; i++) {
  for (const s of [-1, 1]) box([-9.12 + 0.61 * i, 3.89, 1.76 * s], [0.47, 0.54, 0.05], 'glass')
  box([-9.7, 3.89, -1.22 + 0.61 * i], [0.05, 0.54, 0.47], 'glass')
}
for (const x of [-0.15, 1.65, 7]) {
  box([x, deck(x) + 0.14, 0], [1.25, 0.38, 1.32], 'teak')
  box([x, deck(x) + 0.36, 0], [1.35, 0.07, 1.45], 'cedar')
}
beam([-10, -0.36, 0], [-10, 3.1, 0], 0.21, 'teak')
beam([8.25, 2.48, 0], [15.6, 4.75, 0], 0.23, 'cedar', 8, 0.095)
beam([10.8, 0.6, 0], [15.6, 4.75, 0], 0.057)
for (const side of [-1, 1]) beam([6.8, 2.9, side * 2.4], [15.6, 4.75, 0], 0.028)

// The square sails are cut around a bowed foot and bellied between reef bands.
const yard = unit([0.67, 0, -0.74]),
  belly = [-yard[2], 0, yard[0]]
function squareSail(x, top, width, height) {
  const at = (u, v, extra = 0) => {
    const billow = Math.sin(Math.PI * v) * height * (0.19 - 0.08 * u * u)
    const foot = v * v * (1 - u * u) * 0.46
    return add(
      [x + 0.17, top - height * v + foot, 0],
      add(mul(yard, u * width * 0.5 * (1 + 0.09 * v)), mul(belly, billow + 0.16 + extra)),
    )
  }
  beam(at(-1.12, 0, -0.14), at(1.12, 0, -0.14), 0.109, 'teak', 6)
  for (let j = 0; j < 8; j++) {
    const v = j / 8,
      w = (j + 1) / 8
    for (let i = 0; i < 10; i++) {
      const a = i / 5 - 1,
        b = (i + 1) / 5 - 1
      face(j === 7 ? 'seam' : 'linen', at(a, v), at(b, v), at(b, w), at(a, w), belly)
    }
    for (const u of [-1, 1]) beam(at(u, v), at(u, w), 0.024, 'cedar')
  }
  for (const s of [-1, 1]) {
    beam(at(s, 0), [x, top + height * 0.52, 0], 0.021)
    beam(at(s, 1), [x - 1.2, deck(x), s * -1.76], 0.025)
  }
}
function pennant(base, length) {
  const strip = (t, v) =>
    add(base, [-length * t, 0.2 * Math.sin(t * 7) - v * (0.77 - 0.5 * t), 0.32 * Math.sin(t * 9)])
  for (let j = 0; j < 9; j++)
    face(
      'signal',
      strip(j / 9, 0),
      strip((j + 1) / 9, 0),
      strip((j + 1) / 9, 1),
      strip(j / 9, 1),
      [0, 0, 1],
    )
}
for (const [x, h, w] of [
  [-3.55, 21, 11.6],
  [4, 18.4, 9.4],
]) {
  beam([x, deck(x), 0], [x, h, 0], 0.234, 'cedar', 8, 0.076)
  const mainY = h * 0.51,
    topY = h * 0.74
  for (const [y, r] of [
    [mainY + 0.27, 0.77],
    [topY + 0.18, 0.49],
  ]) {
    beam([x, y - 0.24, 0], [x, y + 0.14, 0], r * 0.65, 'teak', 10, r)
    beam([x, y + 0.14, 0], [x, y + 0.28, 0], r, 'brass', 10)
  }
  squareSail(x, mainY, w, mainY - 4.38)
  squareSail(x, topY, w * 0.78, topY - mainY - 0.64)
  squareSail(x, h - 1.62, w * 0.52, h - 2.24 - topY)
  pennant([x, h, 0], 3.4)
  for (const s of [-1, 1]) {
    const bottom = [x - 1.7, deck(x - 1), s * span(x - 1.7) * 0.98],
      end = [x - 1.3, mainY + 0.3, s * 0.33]
    for (let i = 0; i <= 4; i++)
      beam(add(bottom, [0.61 * i, 0, 0]), add(end, [0.35 * i, 0, 0]), 0.034)
    for (let j = 1; j < 17; j++)
      beam(
        mix(bottom, end, j / 17),
        mix(add(bottom, [2.44, 0, 0]), add(end, [1.4, 0, 0]), j / 17),
        0.018,
      )
    beam([x, h - 0.54, 0], [x - 4.3, deck(x - 4.3), s * 2], 0.024)
  }
}
beam([-3.55, 20.66, 0], [4, 18.13, 0], 0.028)
beam([-3.55, 18, 0], [4, 7.6, 0], 0.029)
beam([-10, 4.38, 0], [-3.55, 17, 0], 0.026)
beam([4, 18.13, 0], [15.6, 4.75, 0], 0.033)
beam([4, 13.92, 0], [12.9, 3.94, 0], 0.028)
// Headsails and a gaff-rigged spanker.
function stay(clews) {
  function at(u, v) {
    const [a, b, c, d] = clews
    const p = mix(mix(a, b, u), mix(d, c, u), v)
    p[2] += 1.24 * Math.sin(Math.PI * v) * Math.sin(Math.PI * u)
    return p
  }
  for (let i = 0; i < 7; i++)
    for (let j = 0; j < 7; j++) {
      const u = i / 7,
        v = j / 7,
        r = (i + 1) / 7,
        t = (j + 1) / 7
      face(j === 6 ? 'seam' : 'linen', at(u, v), at(r, v), at(r, t), at(u, t), [0, 0, 1])
    }
  for (let i = 0; i < 4; i++) {
    const a = clews[i],
      b = clews[(i + 1) % 4]
    if (a !== b) beam(a, b, 0.035, 'teak')
  }
}
const outer = [5.75, 15.85, 0.12],
  inner = [4.94, 12.42, 0.18]
stay([outer, outer, [15.1, 4.95, 0.12], [9.4, 6, 0.12]])
stay([inner, inner, [12.25, 4.34, 0.18], [5.8, 5.56, 0.18]])
stay([
  [-11.68, 13.2, -0.18],
  [-4.06, 11, -0.18],
  [-4.06, 5, -0.18],
  [-10.9, 5.1, -0.18],
])
beam([-12.1, 13.3, -0.18], [-3.55, 10.85, 0], 0.106, 'cedar')
beam([-11.86, 5.1, -0.18], [-3.55, 5, 0], 0.118, 'cedar')
beam([-11.68, 13.2, -0.18], [-3.55, 18, 0], 0.031)
beam([-10.9, 5.1, -0.18], [-11.68, 13.2, -0.18], 0.026)

// The folded cloth follows a continuous surface, even where the hem changes
// material. Leave the flat-shaded timbers and metal fittings sharp.
function smoothCloth(names) {
  const sums = new Map()
  for (const name of names) {
    const { vertices, normals } = geometry.get(name)
    for (let i = 0; i < vertices.length; i += 3) {
      const key = vertices.slice(i, i + 3).join(',')
      sums.set(key, add(sums.get(key) || [0, 0, 0], normals.slice(i, i + 3)))
    }
  }
  for (const name of names) {
    const { vertices, normals } = geometry.get(name)
    for (let i = 0; i < vertices.length; i += 3) {
      const n = unit(sums.get(vertices.slice(i, i + 3).join(',')))
      for (let k = 0; k < 3; ++k) normals[i + k] = n[k]
    }
  }
}
smoothCloth(['linen', 'seam'])
smoothCloth(['signal'])

// Pack one primitive per material.
const mesh = { primitives: [] }
const json = {
  asset: { version: '2.0', generator: 'Nova Render • Mariner' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0, name: 'Mariner' }],
  meshes: [mesh],
  materials: [],
  accessors: [],
  bufferViews: [],
  buffers: [{ byteLength: 0 }],
}
const chunks = []
function attribute(values) {
  const array = new Float32Array(values),
    bytes = Buffer.from(array.buffer)
  if (!array.every(Number.isFinite)) throw Error('Invalid vector')
  const min = [Infinity, Infinity, Infinity],
    max = min.map((x) => -x)
  for (let i = 0; i < array.length; i++) {
    min[i % 3] = Math.min(min[i % 3], array[i])
    max[i % 3] = Math.max(max[i % 3], array[i])
  }
  const byteOffset = json.buffers[0].byteLength
  const bufferView =
    json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length, target: 34962 }) - 1
  json.buffers[0].byteLength += bytes.length
  chunks.push(bytes)
  return (
    json.accessors.push({
      bufferView,
      componentType: 5126,
      count: values.length / 3,
      type: 'VEC3',
      min,
      max,
    }) - 1
  )
}
for (const [name, { vertices, normals }] of geometry) {
  const material =
    json.materials.push({
      name,
      doubleSided: true,
      pbrMetallicRoughness: {
        baseColorFactor: [...palette[name], 1],
        metallicFactor: name === 'brass' ? 0.46 : name === 'gun' ? 0.55 : 0,
        roughnessFactor: name === 'linen' ? 0.88 : 0.55,
      },
    }) - 1
  mesh.primitives.push({
    material,
    attributes: { POSITION: attribute(vertices), NORMAL: attribute(normals) },
  })
}
const raw = Buffer.from(JSON.stringify(json)),
  doc = Buffer.alloc(Math.ceil(raw.length / 4) * 4, 32)
raw.copy(doc)
const header = Buffer.alloc(20),
  binary = Buffer.alloc(8),
  bytes = json.buffers[0].byteLength
header.writeUInt32LE(0x46546c67)
header.writeUInt32LE(2, 4)
header.writeUInt32LE(28 + doc.length + bytes, 8)
header.writeUInt32LE(doc.length, 12)
header.writeUInt32LE(0x4e4f534a, 16)
binary.writeUInt32LE(bytes)
binary.writeUInt32LE(0x004e4942, 4)
const output = new URL('../docs/public/ocean/', import.meta.url)
mkdirSync(output, { recursive: true })
writeFileSync(new URL('Mariner.glb', output), Buffer.concat([header, doc, binary, ...chunks]))
console.log('Mariner.glb:', bytes / 72, 'triangles,', json.materials.length, 'materials')

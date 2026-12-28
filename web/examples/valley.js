import { createRenderer } from '../src/Nova.js'
import { addPine } from './ink/pine.js'

const shore = (z) => 0.8 * Math.sin(0.32 * z)
const bankHeight = (d) => 0.08 + 0.15 * Math.min(d, 2)
function world(x, y, z, s = 1, mirror = false) {
  return [s, 0, 0, 0, 0, mirror ? -s : s, 0, 0, 0, 0, s, 0, x, mirror ? -y : y, z, 1]
}
function mesh(colors) {
  const geometry = {
    vertices: [],
    triangleMaterials: [],
    materials: colors.map((baseColor) => ({
      baseColor: [...baseColor, 1],
      metallic: 0,
      roughness: 0.85,
      doubleSided: true,
    })),
  }
  function tri(a, b, c, slot = 0) {
    const u = b.map((v, i) => v - a[i]),
      v = c.map((n, i) => n - a[i])
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    for (const position of [a, b, c]) geometry.vertices.push({ position, normal })
    geometry.triangleMaterials.push(slot)
  }
  return { geometry, tri }
}
function valleyScene(directory, detailed) {
  const cover = [
    [0.23, 0.32, 0.12],
    [0.16, 0.26, 0.13],
    [0.24, 0.28, 0.28],
    [0.69, 0.75, 0.76],
  ]
  const land = mesh([[1, 1, 1], cover[2]])
  // Both banks converge on the same mountain surface at the head of the valley.
  const ramp = (v) => {
    const t = Math.max(0, Math.min(1, v))
    return t * t * (3 - 2 * t)
  }
  const channel = (z) => Math.max(0, 1.5 - Math.max(0, -z - 10) * 0.3)
  function elevation(x, z) {
    const across = x - shore(z)
    const side = Math.sign(across)
    const run = Math.max(0, Math.abs(across) - channel(z))
    const axis = 10.4 + 1.55 * Math.sin(0.21 * z + side) + 0.75 * Math.sin(0.48 * z)
    const crest = Math.max(0, 1 - Math.abs(run - axis) / 8.2)
    const summit = 2.5 + 4.2 * Math.exp(-((z + 9 + side * 3) ** 2) / 44)
    const drainage = 0.62 * z + 0.8 * run + 0.62 * Math.sin(z * 0.29 + side)
    const spur = 1 - Math.abs(Math.sin(drainage))
    const flank = ramp((run - 1.8) / 3) * crest
    const shoulder = crest * summit + flank * (1.08 * spur - 0.58 * (1 - spur) ** 3)
    // Intersect sloping planes to form an asymmetric summit, saddle and secondary peak.
    function peak(cx, cz, h, wx, wz) {
      const dx = (x - cx) / wx,
        dz = (z - cz) / wz
      return (
        h *
        Math.max(
          0,
          1 -
            Math.max(Math.abs(dx + 0.36 * dz), Math.abs(0.28 * dx - dz), 0.76 * Math.abs(dx - dz)),
        )
      )
    }
    const massif = Math.max(
      peak(-4, -23, 9.2, 12, 11),
      peak(5, -26, 6.8, 10, 9),
      peak(-12, -20, 6.1, 9, 8),
    )
    const folds = 0.48 * Math.sin(0.91 * x + 0.48 * z) + 0.24 * Math.sin(1.45 * x - 0.83 * z)
    return bankHeight(run) + Math.max(shoulder, massif + ramp(massif / 2) * folds)
  }
  // Bake the rock grain in world space, fading it out under meadow and snow.
  const mapSize = 512,
    extent = 48
  const pixels = new Uint8Array(mapSize * mapSize * 4)
  const normals = new Uint8Array(pixels.length)
  // Periodic microrelief sampled in metres so its scale is independent of the terrain mesh.
  function relief(x, z) {
    return (
      0.0055 * Math.sin(18 * x + 9 * z + 0.8 * Math.sin(11 * z)) +
      0.0035 * Math.sin(13 * x - 23 * z)
    )
  }
  for (let row = 0; row < mapSize; row++)
    for (let col = 0; col < mapSize; col++) {
      const x = ((col + 0.5) * extent) / mapSize - 24,
        z = ((row + 0.5) * extent) / mapSize - 34
      const y = elevation(x, z)
      const up =
        1 / Math.hypot(1, (elevation(x + 0.12, z) - y) / 0.12, (elevation(x, z + 0.12) - y) / 0.12)
      const rock = ramp((y - 1.55 + 2.5 * (1 - up)) / 1.8)
      const snow = ramp((y - 4.35 - 2.2 * (1 - up)) / 1.7) * ramp((up - 0.42) / 0.4)
      const bend = Math.sin(z * 1.73 + x * 0.7) + 0.44 * Math.sin(x * 4.5 - z * 2.3)
      const seam = ramp((Math.sin(y * 12 + z * 2.1 + bend * 1.8) - 0.42) / 0.55)
      const chips = 0.5 + 0.5 * Math.sin(x * 15 + z * 9 + bend) * Math.sin(z * 12.4 - x * 3.1)
      const exposedBank = ramp((z + 16) / 6) * (1 - ramp((y - 2.4) / 2))
      const grain = (0.035 + 0.13 * seam + 0.09 * chips) * rock * exposedBank * (1 - snow)
      const k = (row * mapSize + col) * 4
      const mask = rock * exposedBank * (1 - snow)
      const step = extent / mapSize
      const nx = (mask * (relief(x - step, z) - relief(x + step, z))) / (2 * step)
      const ny = (mask * (relief(x, z - step) - relief(x, z + step))) / (2 * step)
      const length = Math.hypot(nx, ny, 1)
      normals.set(
        [128 + (127 * nx) / length, 128 + (127 * ny) / length, 128 + 127 / length, 255],
        k,
      )
      pixels.set([255 * (1 - grain), 255 * (1 - grain * 1.03), 255 * (1 - grain * 1.06), 255], k)
    }
  land.geometry.materials[0].baseColorTexture = { width: mapSize, height: mapSize, pixels }
  land.geometry.materials[0].normalTexture = { width: mapSize, height: mapSize, pixels: normals }
  function point(side, i, j) {
    const z = 11 - j * 0.5
    const x = shore(z) + side * (channel(z) + i * 0.55)
    const h = 0.14
    const normal = [
      elevation(x - h, z) - elevation(x + h, z),
      2 * h,
      elevation(x, z - h) - elevation(x, z + h),
    ]
    const y = elevation(x, z)
    const up = normal[1] / Math.hypot(...normal)
    const upland = ramp((y - 0.45) / 1.05)
    const rock = ramp((y - 1.55 + 2.5 * (1 - up)) / 1.8)
    const snow = ramp((y - 4.35 - 2.2 * (1 - up)) / 1.7) * ramp((up - 0.42) / 0.4)
    const color = cover[0].map((low, i) => {
      const grass = low + (cover[1][i] - low) * upland
      const ground = grass + (cover[2][i] - grass) * rock
      return ground + (cover[3][i] - ground) * snow
    })
    return { position: [x, y, z], normal, color: [...color, 1] }
  }
  function face(a, b, c) {
    const first = land.geometry.vertices.length
    land.tri(a.position, b.position, c.position)
    const n = land.geometry.vertices[first].normal
    const steepness = n[1] / Math.hypot(...n)
    for (const [i, v] of [a, b, c].entries()) {
      const vertex = land.geometry.vertices[first + i]
      vertex.uv = [(v.position[0] + 24) / extent, (v.position[2] + 34) / extent]
      vertex.color = v.color
      if (steepness > 0.57) vertex.normal = v.normal
    }
  }
  for (const side of [-1, 1]) {
    let row = Array.from({ length: 36 }, (_, i) => point(side, i, 0))
    for (let j = 1; j <= 88; j++) {
      const next = Array.from({ length: 36 }, (_, i) => point(side, i, j))
      for (let i = 0; i < 35; i++) {
        const a = row[i],
          b = row[i + 1],
          c = next[i],
          d = next[i + 1]
        if (side > 0) {
          face(a, b, c)
          face(c, b, d)
        } else {
          face(a, c, b)
          face(b, c, d)
        }
      }
      row = next
    }
  }
  const bankVertexCount = land.geometry.vertices.length
  // Close the rising streambed where the valley meets the distant massif.
  function streambed(z) {
    const x = shore(z),
      w = channel(z)
    return [
      [x - w, elevation(x - w, z), z],
      [x, elevation(x, z) - 0.65 * ramp(w), z],
      [x + w, elevation(x + w, z), z],
    ]
  }
  let previousBed = streambed(-10)
  for (let j = 43; j <= 52; j++) {
    const bed = streambed(11 - j * 0.5)
    for (let i = 0; i < 2; i++) {
      land.tri(previousBed[i], previousBed[i + 1], bed[i], 1)
      if (channel(11 - j * 0.5) > 0) land.tri(bed[i], previousBed[i + 1], bed[i + 1], 1)
    }
    previousBed = bed
  }
  // Scattered fans at the foot of each slope. Embed the lower ring in the bank.
  function bankSurface(x, z, side) {
    const v = (11 - z) / 0.5,
      j = Math.floor(v),
      t = v - j
    const z0 = 11 - j * 0.5,
      z1 = z0 - 0.5
    const edge = (z) => shore(z) + side * channel(z)
    const u = (side * (x - ((1 - t) * edge(z0) + t * edge(z1)))) / 0.55
    const i = Math.floor(u),
      f = u - i
    const corner = (col, rowZ) => elevation(edge(rowZ) + side * col * 0.55, rowZ)
    if (f + t <= 1) return (1 - f - t) * corner(i, z0) + f * corner(i + 1, z0) + t * corner(i, z1)
    return (1 - t) * corner(i + 1, z0) + (1 - f) * corner(i, z1) + (f + t - 1) * corner(i + 1, z1)
  }
  function contactShade(x, z, r) {
    const cx = ((x + 24) * mapSize) / extent - 0.5,
      cz = ((z + 34) * mapSize) / extent - 0.5
    const radius = (r * 1.45 * mapSize) / extent
    for (
      let row = Math.max(0, Math.floor(cz - radius));
      row <= Math.min(mapSize - 1, Math.ceil(cz + radius));
      row++
    )
      for (
        let col = Math.max(0, Math.floor(cx - radius));
        col <= Math.min(mapSize - 1, Math.ceil(cx + radius));
        col++
      ) {
        const falloff = 1 - ramp(Math.hypot(col - cx, (row - cz) * 1.15) / radius)
        const k = (row * mapSize + col) * 4
        for (let c = 0; c < 3; c++) pixels[k + c] *= 1 - 0.32 * falloff
      }
  }
  let seed = 621
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (const side of [-1, 1])
    for (let cluster = 0; cluster < 28; cluster++) {
      const z0 = cluster === 0 ? -4 : 7 - random() * 28
      const run = cluster === 0 ? 5.6 : 2.5 + random() * 4
      const x0 = shore(z0) + side * (channel(z0) + run)
      for (let i = 0; i < 19; i++) {
        const az = random() * 2 * Math.PI,
          dist = Math.sqrt(random()) * 1.15
        const x = x0 + Math.cos(az) * dist,
          z = z0 + Math.sin(az) * dist * 0.6,
          y = elevation(x, z)
        const r = 0.036 + 0.21 * random() ** 2 * (1.25 - dist * 0.55)
        const dx = (elevation(x + 0.1, z) - elevation(x - 0.1, z)) / 0.2
        const dz = (elevation(x, z + 0.1) - elevation(x, z - 0.1)) / 0.2
        if (y > 2.65 || z < -13 || Math.hypot(dx, dz) > 1.1) continue
        contactShade(x, z, r)
        const first = land.geometry.vertices.length
        const ring = [],
          cap = []
        for (let k = 0; k < 6; k++) {
          const a = az + (k * Math.PI) / 3,
            sx = r * (0.76 + 0.4 * random()) * Math.cos(a),
            sz = r * 0.76 * Math.sin(a)
          ring.push([x + sx, bankSurface(x + sx, z + sz, side) - r * 0.18, z + sz])
          cap.push([
            x + sx * 0.66,
            bankSurface(x + sx * 0.66, z + sz * 0.66, side) + r * (0.24 + 0.38 * random()),
            z + sz * 0.66,
          ])
        }
        for (let k = 0; k < 6; k++) {
          const n = (k + 1) % 6
          land.tri(ring[k], cap[k], ring[n], 1)
          land.tri(ring[n], cap[k], cap[n], 1)
          if (k > 0 && k < 5) land.tri(cap[0], cap[n], cap[k], 1)
        }
        const tone = 0.52 + 0.23 * random()
        for (let v = first; v < land.geometry.vertices.length; v++)
          land.geometry.vertices[v].color = [tone * 1.08, tone, tone * 0.88, 1]
      }
    }
  // A local tile keeps the global atlas resolution and the baked rock contacts intact.
  const tileMinX = 3,
    tileMinZ = -11,
    tileExtent = 12
  const tileColor = new Uint8Array(pixels.length),
    tileNormal = new Uint8Array(normals.length)
  function sampleWorld(image, x, z, channel) {
    const u = ((x + 24) * mapSize) / extent - 0.5,
      v = ((z + 34) * mapSize) / extent - 0.5
    const i = Math.floor(u),
      j = Math.floor(v),
      fx = u - i,
      fy = v - j
    const k = (j * mapSize + i) * 4 + channel
    return (
      (1 - fy) * ((1 - fx) * image[k] + fx * image[k + 4]) +
      fy * ((1 - fx) * image[k + mapSize * 4] + fx * image[k + mapSize * 4 + 4])
    )
  }
  function stoneHash(i, j) {
    let n = Math.imul(i, 374761393) + Math.imul(j, 668265263)
    n = Math.imul(n ^ (n >>> 13), 1274126177)
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296
  }
  function rockNoise(x, z) {
    const i = Math.floor(x),
      j = Math.floor(z),
      u = ramp(x - i),
      v = ramp(z - j)
    return (
      (1 - v) * ((1 - u) * stoneHash(i, j) + u * stoneHash(i + 1, j)) +
      v * ((1 - u) * stoneHash(i, j + 1) + u * stoneHash(i + 1, j + 1))
    )
  }
  // Two oblique joint sets offset the strata. Vary the displacement and
  // weathering on each slab so a joint doesn't read as a continuous dark line.
  function rockProfile(x, z) {
    const warp = rockNoise(1.8 * x, 0.95 * z) - 0.5
    const cross = x * 0.89 + z * 0.54 + 0.48 * warp
    const oblique = z * 0.73 - x * 0.28 + 0.32 * rockNoise(0.9 * x, 1.6 * z)
    const slab = Math.floor(cross),
      block = Math.floor(oblique)
    const throwHeight = 0.44 * stoneHash(slab, block) + 0.33 * stoneHash(slab, 5)
    const dip = x * 0.68 + z * 0.91 + 0.28 * warp + throwHeight
    const layer = dip * 2.65 + 0.72 * rockNoise(x * 1.12 + 7, z * 0.86),
      line = Math.floor(layer),
      phase = layer - line
    const lip = 0.24 + 0.47 * stoneHash(line, 13)
    const continuity = ramp((rockNoise(x * 1.4 + 8, z * 1.3) - 0.17) / 0.58)
    const groove = Math.exp(-((phase - lip) ** 2) / 0.007) * continuity
    const distance = Math.min(
      Math.abs(cross - Math.round(cross)),
      Math.abs(oblique - Math.round(oblique)) * 1.3,
    )
    const joint = (1 - ramp(distance / 0.052)) * (0.22 + 0.78 * rockNoise(x * 1.7, z * 1.7 + 4))
    const grit = rockNoise(x * 15, z * 14) - 0.5
    return (
      0.007 * (stoneHash(line, 31) - 0.5) +
      0.008 * (stoneHash(slab, block) - 0.5) -
      0.012 * groove -
      0.013 * joint +
      0.007 * grit
    )
  }
  const stride = mapSize + 2
  const profile = new Float32Array(stride * stride)
  const spacing = tileExtent / mapSize
  for (let j = 0; j < stride; j++)
    for (let i = 0; i < stride; i++) {
      const x = tileMinX + (i - 0.5) * spacing,
        z = tileMinZ + (j - 0.5) * spacing
      // Integrate the discontinuous height across the texel before differentiating.
      const q = spacing * 0.25
      profile[j * stride + i] =
        0.25 *
        (rockProfile(x - q, z - q) +
          rockProfile(x + q, z - q) +
          rockProfile(x - q, z + q) +
          rockProfile(x + q, z + q))
    }
  for (let row = 0; row < mapSize; row++)
    for (let col = 0; col < mapSize; col++) {
      const h = tileExtent / mapSize,
        x = tileMinX + (col + 0.5) * h,
        z = tileMinZ + (row + 0.5) * h
      const y = elevation(x, z),
        up =
          1 /
          Math.hypot(1, (elevation(x + 0.12, z) - y) / 0.12, (elevation(x, z + 0.12) - y) / 0.12)
      const margin = Math.min(
        x - tileMinX,
        z - tileMinZ,
        tileMinX + tileExtent - x,
        tileMinZ + tileExtent - z,
      )
      const mask =
        ramp((margin - 1) / 0.7) *
        ramp((y - 0.9 + 1.6 * (1 - up)) / 1.9) *
        (1 - ramp((y - 3) / 1.6))
      const k = (row * mapSize + col) * 4
      const at = (row + 1) * stride + col + 1
      const grain = 1 + mask * (2.8 * profile[at] - 0.027)
      for (let c = 0; c < 3; c++)
        tileColor[k + c] = Math.min(255, Math.round(grain * sampleWorld(pixels, x, z, c)))
      // Sobel slopes average across the joint as well as along the derivative axis.
      const left = at - 1,
        right = at + 1,
        top = at - stride,
        bottom = at + stride
      const dx =
        (profile[left - stride] +
          2 * profile[left] +
          profile[left + stride] -
          profile[right - stride] -
          2 * profile[right] -
          profile[right + stride]) /
        (8 * h)
      const dz =
        (profile[top - 1] +
          2 * profile[top] +
          profile[top + 1] -
          profile[bottom - 1] -
          2 * profile[bottom] -
          profile[bottom + 1]) /
        (8 * h)
      const nx = (sampleWorld(normals, x, z, 0) - 128) / 127 + mask * dx
      const ny = (sampleWorld(normals, x, z, 1) - 128) / 127 + mask * dz
      const nz = (sampleWorld(normals, x, z, 2) - 128) / 127,
        length = Math.hypot(nx, ny, nz)
      tileNormal.set(
        [128 + (127 * nx) / length, 128 + (127 * ny) / length, 128 + (127 * nz) / length, 255],
        k,
      )
      tileColor[k + 3] = 255
    }
  const slot =
    land.geometry.materials.push({
      ...land.geometry.materials[0],
      baseColorTexture: { width: mapSize, height: mapSize, pixels: tileColor },
      normalTexture: { width: mapSize, height: mapSize, pixels: tileNormal },
    }) - 1
  for (let i = 0; i < bankVertexCount; i += 3) {
    const tri = land.geometry.vertices.slice(i, i + 3)
    if (
      !tri.every(
        ({ position: [x, , z] }) =>
          x >= tileMinX &&
          x <= tileMinX + tileExtent &&
          z >= tileMinZ &&
          z <= tileMinZ + tileExtent,
      )
    )
      continue
    land.geometry.triangleMaterials[i / 3] = slot
    for (const vertex of tri)
      vertex.uv = [
        (vertex.position[0] - tileMinX) / tileExtent,
        (vertex.position[2] - tileMinZ) / tileExtent,
      ]
  }
  const water = mesh([[0.065, 0.24, 0.29]])
  Object.assign(water.geometry.materials[0], {
    baseColor: [0.04, 0.2, 0.24, 0.58],
    alphaMode: 'BLEND',
    roughness: 0.18,
  })
  water.tri([-4, 0, 12], [4, 0, 12], [-4, 0, -26])
  water.tri([-4, 0, -26], [4, 0, 12], [4, 0, -26])
  const pine = mesh([
    [0.18, 0.094, 0.042],
    [0.036, 0.155, 0.075],
    [0.059, 0.215, 0.098],
    [0.089, 0.27, 0.108],
  ])
  for (let layer = 0; layer < 4; layer++)
    for (let k = 0; k < 9; k++) {
      const y = [0, 0.56, 1.02, 1.53][layer],
        r = [0.14, 0.79, 0.65, 0.44][layer]
      function ring(n) {
        const a = (n * Math.PI * 2) / 9 + layer * 0.38
        return [r * Math.cos(a), y + 0.055 * Math.sin(2 * a), r * Math.sin(a)]
      }
      pine.tri(ring(k + 1), ring(k), [0, y + (layer ? 1.1 : 1.55), 0], layer)
    }
  const grass = mesh([
    [0.17, 0.31, 0.065],
    [0.27, 0.39, 0.1],
  ])
  for (let k = 0; k < 13; k++) {
    const a = k * 2.4,
      x = 0.13 * Math.cos(a),
      z = 0.13 * Math.sin(a)
    grass.tri(
      [x - 0.03, 0, z],
      [x + 0.03, 0, z],
      [x * 2, 0.18 + 0.14 * Math.abs(Math.sin(a)), z * 2],
      k % 2,
    )
  }
  let pineDetail
  if (detailed) {
    const tree = mesh(pine.geometry.materials.map((m) => m.baseColor.slice(0, 3)))
    addPine(tree)
    pineDetail = { id: 'pine', sourceSpace: true, geometry: tree.geometry }
  }
  const assets = Object.entries({ land, water, pine, grass }).map(([id, m]) => ({
    id,
    sourceSpace: true,
    geometry: m.geometry,
  }))
  assets.push({ id: 'fox', url: directory + 'Fox.glb' })
  const instances = []
  function place(id, assetId, x, y, z, s = 1, mirror = false, castShadow = true) {
    instances.push({ id, assetId, world: world(x, y, z, s, mirror), castShadow })
  }
  place('banks', 'land', 0, 0, 0, 1, false, false)
  place('stream', 'water', 0, 0, 0, 1, false, false)
  for (let i = 0; i < 26; i++) {
    const z = 5 - i * 0.94,
      side = i % 2 ? 1 : -1,
      d = 0.45 + 0.85 * Math.abs(Math.sin(i * 5.1))
    const x = shore(z) + side * (1.5 + d),
      y = bankHeight(d),
      s = 0.65 + 0.42 * Math.abs(Math.sin(i * 4.3))
    if (z > 0 && side === 1) continue
    place('tree' + i, 'pine', x, y, z, s)
    place('mirror' + i, 'pine', x, y, z, s, true, false)
  }
  for (let i = 0; i < 110; i++) {
    const z = 8 - i * 0.17,
      d = 0.04 + 1.55 * Math.abs(Math.sin(i * 4.37)),
      side = i % 3 ? 1 : -1
    place(
      'tuft' + i,
      'grass',
      shore(z) + side * (1.5 + d),
      bankHeight(d),
      z,
      0.6 + 0.55 * Math.abs(Math.cos(i)),
      false,
      false,
    )
  }
  place('walker', 'fox', 2.45, 0.86, 0.9, 0.71)
  return { assets, instances, pineDetail }
}
export async function createValley(canvas, directory, { ink = false } = {}) {
  const display = ink
    ? (await import('./ink/landscape-pass.js')).createLandscapePass(directory)
    : null
  const renderer = await createRenderer({
    canvas,
    shaderDirectory: directory,
    gpuTiming: ink,
    deferredDisplay: display,
  })
  try {
    if (ink) {
      renderer.setRasterSettings({ pipeline: 'deferred' })
      renderer.setAntiAliasing({ method: 'fxaa' })
    }
    const { assets, instances, pineDetail } = valleyScene(directory, ink)
    const detailedInstances = instances.map((instance) => {
      if (!ink || instance.assetId !== 'pine') return instance
      const world = instance.world.slice()
      const turn = world[14] * 2.4
      world[2] = world[0] * Math.sin(turn)
      world[8] = -world[2]
      world[0] = world[10] = world[0] * Math.cos(turn)
      return { ...instance, world }
    })
    const detailedAssets = ink ? assets.map((a) => (a.id === 'pine' ? pineDetail : a)) : assets
    await renderer.setScene(detailedAssets, detailedInstances)
    renderer.setClearColor([0.49, 0.68, 0.82, 1])
    renderer.setLighting('pbr')
    renderer.setDirectionalLight({
      direction: [-0.63, 0.86, 0.54],
      color: [1, 0.94, 0.83],
      intensity: 3,
    })
    renderer.setShadows({ enabled: true })
    const clips = renderer.getAnimations('fox')
    const clip = Math.max(
      0,
      clips.findIndex((c) => /walk/i.test(c.name)),
    )
    let detailed = ink,
      mirrorEnabled = true,
      shadowEnabled = true
    return {
      camera: () => renderer.getViewCamera(),
      async draw(t, shadows = true, mirrors = true, close = false, mode = 'pbr', branches = ink) {
        if (mirrors !== mirrorEnabled || branches !== detailed) {
          const scene = branches ? detailedInstances : instances
          await renderer.setScene(
            branches ? detailedAssets : assets,
            mirrors ? scene : scene.filter((instance) => !instance.id.startsWith('mirror')),
          )
          detailed = branches
          mirrorEnabled = mirrors
        }
        if (shadows !== shadowEnabled) {
          renderer.setShadows({ enabled: shadows })
          shadowEnabled = shadows
        }
        renderer.setAnimationState('walker', {
          clip,
          time: t % clips[clip].duration,
          playing: false,
          loop: true,
        })
        renderer.setCamera(
          close
            ? {
                target: [8, 1.7, -4 + (6 - t) * 0.09],
                yaw: -75 + (6 - t) * 1.6,
                pitch: 11,
                distance: 3.5,
                exposure: 1,
              }
            : {
                target: [0.6 + 0.4 * Math.cos(t * 0.5), 0.85 + t * 0.2, -1.2 - t * 0.65],
                yaw: 16 - t * 1.8,
                pitch: 7 + t * 0.45,
                distance: 6 + t * 0.47,
                exposure: 1,
              },
        )
        display?.setFrame(mode, renderer.getViewCamera())
        await renderer.drawFrame()
        await renderer.waitIdle()
        // Per-pass timestamps can overlap on tile GPUs. Compare total spans.
        if (ink) return { gpuMs: renderer.getRasterPassTiming()?.gpuSpanMs ?? null }
      },
      dispose() {
        display?.dispose()
        renderer.dispose()
      },
    }
  } catch (e) {
    renderer.dispose()
    throw e
  }
}

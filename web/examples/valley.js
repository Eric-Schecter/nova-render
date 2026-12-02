import { createRenderer } from '../src/Nova.js'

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
function valleyScene(directory) {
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
  return { assets, instances }
}
export async function createValley(canvas, directory) {
  const renderer = await createRenderer({ canvas, shaderDirectory: directory })
  try {
    const { assets, instances } = valleyScene(directory)
    await renderer.setScene(assets, instances)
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
    const withoutMirrors = instances.filter((instance) => !instance.id.startsWith('mirror'))
    let mirrorEnabled = true,
      shadowEnabled = true
    return {
      async draw(t, shadows = true, mirrors = true) {
        if (mirrors !== mirrorEnabled) {
          await renderer.setScene(assets, mirrors ? instances : withoutMirrors)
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
        renderer.setCamera({
          target: [0.6 + 0.4 * Math.cos(t * 0.5), 0.85 + t * 0.2, -1.2 - t * 0.65],
          yaw: 16 - t * 1.8,
          pitch: 7 + t * 0.45,
          distance: 6 + t * 0.47,
          exposure: 1,
        })
        await renderer.drawFrame()
        await renderer.waitIdle()
      },
      dispose: () => renderer.dispose(),
    }
  } catch (e) {
    renderer.dispose()
    throw e
  }
}

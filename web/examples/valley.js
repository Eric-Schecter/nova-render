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
  const land = mesh([
    [0.23, 0.32, 0.12],
    [0.16, 0.26, 0.13],
    [0.24, 0.28, 0.28],
    [0.69, 0.75, 0.76],
  ])
  for (const side of [-1, 1]) {
    function point(i, j) {
      const z = 11 - j * 0.65,
        d = i * 0.85,
        x = shore(z) + side * (Math.max(0, 1.5 - Math.max(0, -z - 10) * 0.3) + d)
      const ridge = Math.max(0, 1 - Math.abs(d - 8 - 2 * Math.sin(z * 0.39)) / 6)
      const peaks = (3 + 2.5 * Math.abs(Math.sin(z * 0.38 + side))) * ridge
      const headwall = Math.max(0, -z - 10) * (0.35 + 0.12 * Math.sin(x * 0.68 + z * 0.35))
      return [x, bankHeight(d) + peaks + headwall, z]
    }
    for (let j = 0; j < 54; j++)
      for (let i = 0; i < 21; i++) {
        const a = point(i, j),
          b = point(i + 1, j),
          c = point(i, j + 1),
          d = point(i + 1, j + 1)
        const slot = a[1] > 5.2 ? 3 : a[1] > 2.4 ? 2 : a[1] > 0.9 ? 1 : 0
        if (side > 0) {
          land.tri(a, b, c, slot)
          land.tri(c, b, d, slot)
        } else {
          land.tri(a, c, b, slot)
          land.tri(b, c, d, slot)
        }
      }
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

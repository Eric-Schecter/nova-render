import { createRenderer, toonPreset } from '../src/Nova.js'

const tau = 2 * Math.PI

function surface(geometry, slot, sample, rows = 18, sides = 24) {
  const grid = Array.from({ length: rows + 1 }, (_, y) =>
    Array.from({ length: sides + 1 }, (_, x) => sample(x / sides, y / rows)),
  )
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < sides; x++) {
      const a = grid[y][x],
        b = grid[y][x + 1],
        c = grid[y + 1][x],
        d = grid[y + 1][x + 1]
      geometry.vertices.push(a, b, c, b, d, c)
      geometry.triangleMaterials.push(slot, slot)
    }
}

function ellipsoid(geometry, slot, center, scale, face = false) {
  surface(
    geometry,
    slot,
    (u, v) => {
      const latitude = (v - 0.5) * (Math.PI - 0.0002)
      const n = [
        Math.sin(u * tau) * Math.cos(latitude),
        Math.sin(latitude),
        Math.cos(u * tau) * Math.cos(latitude),
      ]
      const position = n.map((k, i) => center[i] + k * scale[i])
      const normal = n.map((k, i) => k / scale[i])
      if (face && n[2] > 0) {
        const [x, y] = position
        const across = x / 0.075,
          vertical = (y + 0.035) / 0.115
        const nose = 0.12 * Math.exp(-across * across - vertical * vertical)
        position[2] += nose
        normal[0] += (2 * across * nose * normal[2]) / 0.075
        normal[1] += (2 * vertical * nose * normal[2]) / 0.115
      }
      return {
        position,
        normal,
        uv: [u, v],
      }
    },
    face ? 36 : 18,
    face ? 64 : 24,
  )
}

function lock(geometry, slot, index) {
  const x = (index - 3) * 0.126
  surface(
    geometry,
    slot,
    (u, v) => {
      const angle = -u * tau
      const radius = 0.105 * Math.pow(Math.sin(Math.PI * (0.02 + 0.975 * v)), 0.58)
      const sway = Math.sin(v * 2.6 + index * 0.35) * 0.14
      return {
        position: [
          x * (0.65 + v * 0.7) + sway + Math.sin(angle) * radius,
          0.67 - v * (1.24 - 0.075 * Math.abs(index - 3)),
          0.42 - 0.23 * (x / 0.4) ** 2 + Math.cos(angle) * radius * 0.65 - 0.26 * v,
        ],
        normal: [Math.sin(angle), 0.18, Math.cos(angle) / 0.65],
        uv: [v, u],
      }
    },
    30,
    16,
  )
}

function fixture(kind) {
  const skin = { name: 'Skin', baseColor: [0.68, 0.31, 0.23, 1], metallic: 0, roughness: 0.53 }
  const hair = {
    name: 'Hair',
    baseColor: [0.24, 0.32, 0.56, 1],
    metallic: 0.24,
    roughness: 0.28,
    anisotropyStrength: 0.78,
  }
  const cloth = {
    name: 'Cloth',
    baseColor: [0.045, 0.13, 0.24, 1],
    metallic: 0.05,
    roughness: 0.72,
  }
  const geometry = { vertices: [], triangleMaterials: [], materials: [] }
  if (kind === 'hair') {
    geometry.materials.push(hair)
    for (let i = 0; i < 7; i++) lock(geometry, 0, i)
    return geometry
  }
  geometry.materials.push(skin, hair, cloth)
  ellipsoid(geometry, 0, [0, 0.13, 0], [0.48, 0.6, 0.405], true)
  for (const side of [-1, 1])
    ellipsoid(geometry, 0, [side * 0.462, 0.015, 0], [0.093, 0.152, 0.103])
  ellipsoid(geometry, 0, [0, -0.515, -0.025], [0.215, 0.291, 0.204])
  ellipsoid(geometry, 2, [0, -0.84, -0.07], [0.68, 0.32, 0.329])
  if (kind === 'toon') {
    ellipsoid(geometry, 1, [0, 0.245, -0.154], [0.537, 0.588, 0.379])
    for (let i = 0; i < 7; i++) {
      const x = (i - 3) * 0.132
      ellipsoid(geometry, 1, [x, 0.57 - x * x, 0.158], [0.133, 0.229 - x * 0.13, 0.219])
    }
  }
  return geometry
}

export async function showToon(canvas, shaderDirectory, kind) {
  const renderer = await createRenderer({ canvas, shaderDirectory })
  const geometry = fixture(kind)
  const id = 'study'
  const keyDirection = [0.92, 0.38, 0.28]
  const modes = { Skin: 'ToonSkin', Hair: 'ToonSurface', Cloth: 'ToonSurface' }
  let activeGeometry = geometry
  async function apply({ mix = 1, warmth = 0.85, rim = 0.65, anisotropy = 0.78 } = {}) {
    if (kind === 'hair' && activeGeometry.materials[0].anisotropyStrength !== anisotropy)
      activeGeometry = {
        ...geometry,
        materials: [{ ...geometry.materials[0], anisotropyStrength: anisotropy }],
      }
    const materialLighting = Object.fromEntries(
      geometry.materials.map(({ name }) => [
        name,
        {
          lighting: modes[name],
          toon: {
            ...toonPreset(modes[name]),
            keyDirection,
            toonMix: mix,
            skinSSS: warmth,
            rimStrength: rim,
          },
        },
      ]),
    )
    await renderer.setScene(
      [{ id, geometry: activeGeometry, sourceSpace: true, materialLighting }],
      [{ id, assetId: id, castShadow: false }],
    )
  }

  try {
    renderer.setClearColor([0.085, 0.1, 0.15, 1])
    renderer.setLighting('pbr')
    renderer.setPostProcessing({ enabled: true, toneMapping: 'agx', bloom: false })
    renderer.setLights([
      { id: 'key', direction: keyDirection, color: [1, 0.91, 0.83], intensity: 2.4 },
      { id: 'fill', direction: [-0.8, 0.22, 0.53], color: [0.48, 0.65, 1], intensity: 0.65 },
    ])
    await apply()
    renderer.setCamera({
      yaw: 18,
      pitch: 4,
      distance: kind === 'hair' ? 2.6 : 3.15,
      target: [0, kind === 'hair' ? 0.05 : -0.15, 0],
    })
    renderer.enableOrbitControls({ onError: console.error })
    await renderer.drawFrame()
    return {
      renderer,
      async update(settings) {
        await apply(settings)
        await renderer.drawFrame()
      },
    }
  } catch (error) {
    renderer.dispose()
    throw error
  }
}

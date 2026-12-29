import { cameraBasis } from './Camera.js'
import { defaultDirectionalLight, copyDirectionalLight } from './Lighting.js'
import { defaultEnvironment } from './EnvironmentData.js'
import { oceanQuality } from './OceanGeometry.js'
import {
  defaultOceanSettings,
  copyOceanSettings,
  buildOceanWaves,
  translateOceanWaves,
  sampleOceanAt,
  sampleOceanBatchAt,
} from './OceanWaves.js'

import {
  vesselRegisters,
  maxDisturbances,
  oceanVessel,
  oceanDisturbances,
  writeOceanInteractions,
} from './OceanVessel.js'

const baseRegisters = 33
export const frameBytes = (baseRegisters + vesselRegisters) * 16

export function oceanCapabilities() {
  return {
    supported: true,
    backend: 'webgpu',
    quality: Object.keys(oceanQuality),
    maxWaves: 8,
    modes: ['raster', 'hybrid'],
    displacement: 'gerstner',
    directionalShadows: true,
    environment: true,
    reflections: 'environment',
    depthFormats: ['depth32float', 'depth24plus'],
    sampleCounts: [1, 4],
    gpuQueries: true,
    underwater: false,
    refraction: false,
    screenSpaceReflections: false,
    wakes: true,
    bowFoam: true,
    planarReflections: true,
    maxVessels: 1,
    maxDisturbances,
  }
}
const unit = (a) => a.map((x) => x / Math.hypot(...a))
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
function projection(c, forward, L, level, size) {
  // Sun-aligned orthographic box, snapped in light space for stable penumbrae.
  const r = Math.max(38, Math.min(240, Math.abs(c.position[1] - level) * 2.2 + 30))
  const [x, y, z] = L,
    right = unit(Math.abs(y) > 0.99 ? [0, z, -y] : [z, 0, -x])
  const up = [y * right[2] - z * right[1], z * right[0] - x * right[2], x * right[1] - y * right[0]]
  const focus = [
    c.position[0] + forward[0] * r * 0.59,
    level,
    c.position[2] + forward[2] * r * 0.59,
  ]
  const step = (2 * r) / size
  const rows = [right, up, L].map((v, j) => {
    const scale = j === 2 ? -0.25 / r : 1 / r
    const center = dot(focus, v)
    return [
      ...v.map((n) => n * scale),
      (j === 2 ? 0.5 : 0) - scale * (j === 2 ? center : Math.round(center / step) * step),
    ]
  })
  const matrix = new Float32Array(16)
  for (let j = 0; j < 3; ++j) for (let k = 0; k < 4; ++k) matrix[k * 4 + j] = rows[j][k]
  matrix[15] = 1
  for (const row of rows) row[3] += dot(row, c.position)
  return { matrix, rows, r }
}

// Wave state, camera-relative shading constants and the stabilized sun projection
// are shared by the WebGPU and WebGL 2 passes. No graphics objects live here.
export class OceanSurface {
  settings = defaultOceanSettings()
  time = 0
  waves = buildOceanWaves(this.settings, 0)

  vessel = null
  disturbances = []
  setOceanVessel(value) {
    this.vessel = oceanVessel(value)
  }
  setOceanDisturbances(values) {
    this.disturbances = oceanDisturbances(values)
  }
  setOcean(value) {
    const next = copyOceanSettings(value, this.settings)
    this.waves = buildOceanWaves(next, this.time)
    this.settings = next
  }
  setOceanTime(value) {
    this.waves = buildOceanWaves(this.settings, value)
    this.time = value
  }
  sampleOcean(x, z) {
    return sampleOceanAt(this.waves, this.settings.seaLevel, x, z)
  }
  sampleOceanBatch(positions) {
    return sampleOceanBatchAt(this.waves, this.settings.seaLevel, positions)
  }
  query(positions, limit) {
    if (
      !Array.isArray(positions) ||
      positions.some((p) => p?.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
    )
      throw Error('Expected finite [x,z] positions')
    if (!positions.length) return null
    if (positions.length > limit) throw Error('Ocean sample batch exceeds device limits')
    const args = new Float32Array(frameBytes / 4)
    // Match the camera-relative vertex path for a vessel far from the origin.
    const [x, z] = positions[0]
    args.set(translateOceanWaves(this.waves, x, z))
    args.set([positions.length, this.settings.seaLevel], 64)
    const points = Float32Array.from(positions.flatMap((p) => [p[0] - x, p[1] - z]))
    return { args, points, count: positions.length }
  }
  frame(frame, viewport, mipCount, hasCaster, hasMirror = false) {
    const { settings: s, time, waves } = this
    const { environment = defaultEnvironment(), shadows = {}, hdr = true } = frame
    const { c, right, up, forward } = cameraBasis(frame.camera)
    const light = copyDirectionalLight(frame.light ?? defaultDirectionalLight())
    const L = unit(light.direction)
    const receiveShadows = s.receiveShadows ?? shadows.enabled
    const caster =
      receiveShadows &&
      frame.light?.castShadow !== false &&
      light.intensity > 0 &&
      L[1] > 0.001 &&
      hasCaster
    const half =
      c.projection === 'orthographic'
        ? c.orthographicHeight / 2
        : Math.tan((c.verticalFov * Math.PI) / 360)
    const tanX = (half * viewport.width) / viewport.height
    const frustumRadius =
      c.projection === 'orthographic'
        ? Math.hypot(c.farPlane, tanX, half)
        : c.farPlane * Math.hypot(1, tanX, half)
    const extent = Math.max(64, 2 ** Math.ceil(Math.log2(frustumRadius + 1)))
    const size = oceanQuality[s.quality][2]
    const { matrix, rows, r } = projection(c, forward, L, s.seaLevel, size)
    const angle = ((environment.rotation ?? 0) * Math.PI) / 180
    // Scale foam down for small models. Reduce the three UV origins independently
    // so detail remains world-locked even after sailing far from the origin.
    const scale = Math.max(0.05, Math.min(1, s.waveLength / 12))
    const [wx, wz] = s.windDirection
    const u = ((wx * c.position[0] + wz * c.position[2]) * 0.071) / scale
    const v = ((wx * c.position[2] - wz * c.position[0]) * 0.071) / scale
    const t = (time * s.waveSpeed) % 1000
    const uniform = new Float32Array(frameBytes / 4)
    uniform.set(translateOceanWaves(waves, c.position[0], c.position[2]))
    uniform.set(
      [
        ...right,
        tanX,
        ...up,
        half,
        ...forward,
        s.seaLevel - c.position[1],
        c.nearPlane,
        c.farPlane,
        +(c.projection === 'orthographic'),
        c.exposure,
        ...L,
        light.intensity,
        ...light.color,
        (shadows.bias ?? 0.002) / (4 * r),
        ...s.deepColor,
        +s.reflections,
        ...s.shallowColor,
        +s.sunGlitter,
        ...s.absorption,
        caster ? Math.max(0.01, shadows.softness ?? 1) / size : 0,
        ...s.fogColor,
        +hdr,
        ...s.windDirection,
        scale,
        Math.min(0.6, Math.sqrt(s.windSpeed) * 0.078),
        Math.sin(angle),
        Math.cos(angle),
        mipCount ? (environment.intensity ?? 1) : -1,
        Math.max(0, mipCount - 1),
        (v * 5.07 + t * 0.016) % 1,
        (u * 5.07 - t * 0.067) % 1,
        +s.foam,
        0.00145,
        ...rows.flat(),
        (u - 0.031 * t) % 1,
        (v + 0.008 * t) % 1,
        ((0.79 * u + 0.61 * v) * 2.37 - t * 0.05) % 1,
        ((0.79 * v - 0.61 * u) * 2.37 - t * 0.027) % 1,
      ],
      64,
    )
    writeOceanInteractions(
      uniform,
      baseRegisters * 4,
      c.position,
      this.vessel,
      this.disturbances,
      hasMirror && s.reflections && !!this.vessel?.reflection,
    )
    if (this.vessel?.wake && this.vessel.pace > 0) {
      // Use the waterline at the ship, not the height of each distant
      // wake fragment in a pitching ship frame.
      const { world, beam } = this.vessel
      const clearance = Math.abs(this.sampleOcean(world[12], world[14]).height - world[13])
      uniform[baseRegisters * 4 + 21] = Math.max(0, Math.min(1, (0.7 - clearance / beam) / 0.32))
    }
    return { uniform, matrix, extent, size, caster }
  }
}

export function decodeOceanSamples(data) {
  return Array.from({ length: data.length / 12 }, (_, i) => {
    const vec = (k) => Array.from(data.subarray(12 * i + k, 12 * i + k + 3))
    return { height: data[12 * i + 3], normal: vec(4), velocity: vec(8), displacement: vec(0) }
  })
}

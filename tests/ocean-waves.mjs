import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildOceanWaves,
  copyOceanSettings,
  defaultOceanSettings,
  sampleOceanAt,
  sampleOceanBatchAt,
  translateOceanWaves,
} from '../web/src/OceanWaves.js'

function close(a, b, tolerance = 1e-6) {
  assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`)
}

function closeVector(a, b, tolerance) {
  assert.equal(a.length, b.length)
  a.forEach((v, i) => close(v, b[i], tolerance))
}

// Forward parametrization is independent of the inverse used by the API.
function particle(waves, u, v) {
  const p = [u, 0, v]
  for (let i = 0; i < waves.length; i += 8) {
    const [dx, dz, k, phase, a, b] = waves.subarray(i, i + 6)
    const angle = k * (dx * u + dz * v) + phase
    p[0] += dx * b * Math.cos(angle)
    p[1] += a * Math.sin(angle)
    p[2] += dz * b * Math.cos(angle)
  }
  return p
}

test('ocean spectrum depends on seed, wind and absolute time, never on quality or frame order', () => {
  const settings = defaultOceanSettings()
  const original = buildOceanWaves(settings, 17.25)
  assert.equal(original.byteLength, 256)
  buildOceanWaves(settings, 1e7)
  for (const quality of ['low', 'medium', 'high', 'ultra']) {
    const current = copyOceanSettings({ quality }, settings)
    assert.deepEqual(buildOceanWaves(current, 17.25), original)
  }
  for (const change of [{ seed: 0 }, { windSpeed: 2 }, { windDirection: [-1, 0] }])
    assert.notDeepEqual(buildOceanWaves(copyOceanSettings(change), 17.25), original)
  const frozen = copyOceanSettings({ waveSpeed: 0 })
  const paused = buildOceanWaves(frozen, 0)
  assert.deepEqual(buildOceanWaves(frozen, -32), paused)
  closeVector(sampleOceanAt(paused, 0, -2, 0).velocity, [0, 0, 0])
})

test('a single wave is evaluated at the displaced position, including phase and velocity', () => {
  const settings = copyOceanSettings({
    seaLevel: 5,
    waves: [{ direction: [2, 0], amplitude: 1, wavelength: 12, speed: 3, phase: 0, steepness: 1 }],
  })
  const waves = buildOceanWaves(settings, 0)
  const crossing = sampleOceanAt(waves, 5, 1, 0)
  close(crossing.height, 5)
  closeVector(crossing.displacement, [1, 0, 0])
  closeVector(crossing.velocity, [0, -Math.PI / 2, 0])
  const crest = sampleOceanAt(waves, 5, 3, 7)
  close(crest.height, 6)
  closeVector(crest.normal, [0, 1, 0])
  closeVector(crest.velocity, [Math.PI / 2, 0, 0])
  close(sampleOceanAt(buildOceanWaves(settings, 1), 5, 6, 7).height, 6)
})

test('steep mixed waves have a unique inverse with analytic world normal and particle velocity', () => {
  const settings = copyOceanSettings({
    windSpeed: 18,
    windDirection: [-1, 0.55],
    waveLength: 14,
    waveHeight: 2.2,
    waveSpeed: 1.25,
    choppiness: 1,
  })
  const t = 4.375,
    dt = 0.001,
    ds = 0.0001
  const waves = buildOceanWaves(settings, t)
  const pre = buildOceanWaves(settings, t - dt),
    post = buildOceanWaves(settings, t + dt)
  for (let i = 0; i < 64; i++) {
    const u = i * 0.52 - 15,
      v = Math.cos(i) * 8
    const [x, y, z] = particle(waves, u, v)
    const result = sampleOceanAt(waves, 0, x, z)
    close(result.height, y)
    closeVector(result.displacement, [x - u, y, z - v])
    const before = particle(pre, u, v)
    const after = particle(post, u, v)
    closeVector(
      result.velocity,
      after.map((p, j) => (p - before[j]) / (2 * dt)),
      0.0003,
    )
    const h = (dx, dz) => sampleOceanAt(waves, 0, x + dx, z + dz).height
    const n = [h(-ds, 0) - h(ds, 0), 2 * ds, h(0, -ds) - h(0, ds)]
    closeVector(
      result.normal,
      n.map((c) => c / Math.hypot(...n)),
      0.00002,
    )
  }
})

test('batch samples and rebased coordinates preserve world-space quantities far from origin', () => {
  const waves = buildOceanWaves(defaultOceanSettings(), 2630000)
  const x = 1250000,
    z = -1750000
  const local = translateOceanWaves(waves, x, z)
  const points = [
    [x, z],
    [x + 11, z - 19],
    [x - 7, z + 11],
  ]
  const batch = sampleOceanBatchAt(waves, 10, points)
  assert.deepEqual(
    batch,
    points.map((p) => sampleOceanAt(waves, 10, ...p)),
  )
  points.forEach(([px, pz], i) => {
    const expected = batch[i]
    const actual = sampleOceanAt(local, 10, px - x, pz - z)
    close(actual.height, expected.height)
    for (const k of ['normal', 'velocity', 'displacement']) closeVector(actual[k], expected[k])
  })
  for (const flat of [{ waves: [] }, { waveHeight: 0 }]) {
    const calm = buildOceanWaves(copyOceanSettings(flat), 10)
    assert.deepEqual(sampleOceanAt(calm, 7, 10, 20), {
      height: 7,
      normal: [0, 1, 0],
      velocity: [0, 0, 0],
      displacement: [0, 0, 0],
    })
  }
})

test('partial ocean updates copy input arrays, preserve settings and reject invalid samples', () => {
  const input = { seed: 123, waves: [{ direction: [3, 4], wavelength: 5, amplitude: 1 }] }
  const first = copyOceanSettings(input)
  const next = copyOceanSettings({ enabled: true }, first)
  input.waves[0].direction[0] = 8
  first.waves[0].direction[0] = -1
  first.deepColor[0] = 1
  assert.equal(next.enabled, true)
  assert.equal(next.seed, 123)
  assert.deepEqual(next.waves[0].direction, [0.6, 0.8])
  assert.deepEqual(next.deepColor, defaultOceanSettings().deepColor)
  for (const invalid of [
    { seed: -1 },
    { quality: 'default' },
    { windDirection: [0, 0] },
    { seaLevel: Infinity },
    { waveLength: 0 },
    { foam: 1 },
    { waveHeight: NaN },
    { absorption: [0, -1, 0] },
    { waves: Array(9).fill(input.waves[0]) },
    { waves: [{}] },
    { unknown: true },
  ])
    assert.throws(() => copyOceanSettings(invalid))
  assert.throws(() => buildOceanWaves(first, NaN))
  const waves = buildOceanWaves(next, 1)
  assert.throws(() => sampleOceanAt(waves, 0, NaN, 0))
  assert.throws(() => sampleOceanBatchAt(waves, 0, [[-1, 2], [3]]))
})

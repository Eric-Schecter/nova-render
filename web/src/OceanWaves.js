// Units are metres and seconds. XZ is horizontal, Y is up, and vectors point
// in the direction of propagation. The spectrum does not depend on visual LOD.
export function defaultOceanSettings() {
  return {
    enabled: false,
    quality: 'high',
    seaLevel: 0,
    seed: 2026,
    windDirection: [1 / Math.hypot(1, 0.3), 0.3 / Math.hypot(1, 0.3)],
    windSpeed: 8,
    waveHeight: 0.8,
    waveLength: 18,
    waveSpeed: 1,
    choppiness: 0.6,
    waves: null,
    deepColor: [0.015, 0.12, 0.24],
    shallowColor: [0.04, 0.48, 0.52],
    fogColor: [0.59, 0.76, 0.87],
    absorption: [0.18, 0.075, 0.032],
    receiveShadows: null, // Follow scene shadows unless the water overrides them.
    foam: true,
    reflections: true,
    sunGlitter: true,
  }
}

const tau = 2 * Math.PI
const maxWaves = 8
const settingKeys = Object.keys(defaultOceanSettings())
const waveKeys = ['amplitude', 'wavelength', 'direction', 'speed', 'steepness', 'phase']

function checkKeys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Expected an ocean settings object')
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw Error('Unknown ocean setting: ' + key)
}

function checkRange(value, name, min, max) {
  if (!Number.isFinite(value) || value < min || value > max)
    throw Error(`Ocean ${name} must be in [${min}, ${max}]`)
}

function direction(value) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite))
    throw Error('Invalid ocean direction')
  const length = Math.hypot(...value)
  if (!(length > 0) || !Number.isFinite(length)) throw Error('Invalid ocean direction')
  return [value[0] / length, value[1] / length]
}

function copyWave(wave) {
  checkKeys(wave, waveKeys)
  checkRange(wave.amplitude, 'amplitude', 0, 100)
  checkRange(wave.wavelength, 'wavelength', 0.1, 10000)
  if ('speed' in wave) checkRange(wave.speed, 'speed', 0, 150)
  if ('steepness' in wave) checkRange(wave.steepness, 'steepness', 0, 1)
  if ('phase' in wave && !Number.isFinite(wave.phase)) throw Error('Invalid ocean phase')
  return { ...wave, direction: direction(wave.direction) }
}

export function copyOceanSettings(value = {}, base = defaultOceanSettings()) {
  checkKeys(value, settingKeys)
  const settings = { ...base, ...value }
  for (const key of ['enabled', 'reflections', 'sunGlitter', 'foam'])
    if (typeof settings[key] !== 'boolean') throw Error('Invalid ocean flag: ' + key)
  if (settings.receiveShadows !== null && typeof settings.receiveShadows !== 'boolean')
    throw Error('Ocean receiveShadows must be null or boolean')
  if (!['low', 'medium', 'high', 'ultra'].includes(settings.quality))
    throw Error('Invalid ocean quality')
  if (!Number.isFinite(settings.seaLevel) || !Number.isFinite(Math.fround(settings.seaLevel)))
    throw Error('Invalid ocean seaLevel')
  if (!Number.isInteger(settings.seed) || settings.seed < 0 || settings.seed > 0xffffffff)
    throw Error('Ocean seed must be an unsigned 32-bit integer')
  settings.windDirection = direction(settings.windDirection)
  checkRange(settings.windSpeed, 'windSpeed', 0, 150)
  checkRange(settings.waveHeight, 'waveHeight', 0, 100)
  checkRange(settings.waveLength, 'waveLength', 0.1, 10000)
  checkRange(settings.waveSpeed, 'waveSpeed', 0, 20)
  checkRange(settings.choppiness, 'choppiness', 0, 1)
  for (const key of ['deepColor', 'shallowColor', 'fogColor', 'absorption']) {
    const rgb = settings[key]
    if (!Array.isArray(rgb) || rgb.length !== 3) throw Error('Invalid ocean ' + key)
    for (const component of rgb) checkRange(component, key, 0, 65504)
    settings[key] = [...rgb]
  }
  if (settings.waves !== null) {
    if (!Array.isArray(settings.waves) || settings.waves.length > maxWaves)
      throw Error('Ocean supports up to eight explicit waves')
    settings.waves = Array.from(settings.waves, copyWave)
  }
  return settings
}

// Relative wavelength, amplitude and spread in radians. Keep a long swell
// in a light breeze, with progressively more wind energy in shorter waves.
const bands = [
  [1.57, 0.42, -0.53],
  [1, 1, 0],
  [0.716, 0.6, 0.47],
  [0.486, 0.35, -0.29],
  [0.324, 0.23, 0.8],
  [0.217, 0.145, -0.88],
  [0.147, 0.1, 0.26],
  [0.098, 0.066, -1.28],
]
const amplitudeNorm = Math.hypot(...bands.map((band) => band[1]))

// See ocean-waves.hlsli. Each pair of float4s stores (direction, k, phase)
// and (vertical amplitude, horizontal amplitude, angular frequency, unused).
// A single phase per wave is wrapped on the CPU, even after long simulation runs.
export function buildOceanWaves(settings, timeSeconds) {
  if (!Number.isFinite(timeSeconds)) throw Error('Invalid ocean time')
  let state = settings.seed
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
  const data = new Float32Array(maxWaves * 8)
  const windAngle = Math.atan2(settings.windDirection[1], settings.windDirection[0])
  const wind = Math.min(1.8, Math.sqrt(settings.windSpeed / 8))
  let slope = 0
  for (let i = 0; i < (settings.waves?.length ?? maxWaves); i++) {
    const wave = settings.waves?.[i]
    const [scale, weight, spread] = bands[i]
    const jitter = spread === 0 ? 0 : 1
    const angle = windAngle + spread + jitter * (random() - 0.5) * 0.38
    const length =
      wave?.wavelength ?? settings.waveLength * scale * (1 + jitter * (random() - 0.5) * 0.14)
    const k = tau / length
    const windGain = 1 + (wind - 1) * (0.22 + i * 0.11)
    const amplitude =
      wave?.amplitude ?? (0.5 * settings.waveHeight * weight * windGain) / amplitudeNorm
    const drift = wave ? 0 : 0.03 * settings.windSpeed * Math.cos(angle - windAngle)
    const speed = wave?.speed ?? Math.sqrt(9.81 / k) + drift
    const phase = (wave?.phase ?? random() * tau) % tau
    const j = i * 8
    data[j] = wave?.direction[0] ?? Math.cos(angle)
    data[j + 1] = wave?.direction[1] ?? Math.sin(angle)
    data[j + 2] = k
    data[j + 4] = amplitude
    data[j + 5] = amplitude * (wave?.steepness ?? settings.choppiness)
    data[j + 6] = speed * settings.waveSpeed * k
    const omega = data[j + 6]
    data[j + 3] = omega ? (phase - (timeSeconds % (tau / omega)) * omega) % tau : phase
    slope += data[j + 5] * data[j + 2]
  }
  // Bound the norm of the horizontal displacement derivative. This leaves a
  // unique world-to-surface inverse even for several parallel, steep waves.
  if (slope > 0.68) for (let j = 5; j < data.length; j += 8) data[j] *= 0.68 / slope
  return data
}

// Fold a floating origin into the phase in double precision. The GPU evaluates
// positions relative to this same origin, avoiding large trigonometric arguments.
export function translateOceanWaves(waves, originX, originZ) {
  const out = waves.slice()
  for (let j = 0; j < waves.length; j += 8) {
    const projection = waves[j] * originX + waves[j + 1] * originZ
    out[j + 3] = (waves[j + 2] * projection + waves[j + 3]) % tau
  }
  return out
}

// Solve q + displacement(q).xz = (x,z) for the particle under a world point.
// Newton usually takes 2–4 evaluations. Reject a poor step in favour of the
// contractive fixed-point step when wavelengths are very different.
export function sampleOceanAt(waves, seaLevel, x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) throw Error('Invalid ocean position')
  let u = 0,
    v = 0,
    fallbackU = 0,
    fallbackV = 0,
    limit = Infinity
  for (let step = 0; ; step++) {
    let dx = 0,
      dy = 0,
      dz = 0,
      vx = 0,
      vy = 0,
      vz = 0
    let xx = 1,
      xz = 0,
      zz = 1,
      gx = 0,
      gz = 0
    for (let j = 0; j < waves.length; j += 8) {
      const a = waves[j + 4]
      if (a === 0) continue
      const b = waves[j + 5],
        omega = waves[j + 6]
      const nx = waves[j],
        nz = waves[j + 1],
        k = waves[j + 2]
      const angle = k * (nx * (x + u) + nz * (z + v)) + waves[j + 3]
      const sin = Math.sin(angle),
        cos = Math.cos(angle)
      dx += nx * b * cos
      dy += a * sin
      dz += nz * b * cos
      vx += nx * omega * b * sin
      vy -= omega * a * cos
      vz += nz * omega * b * sin
      xx -= nx * nx * b * k * sin
      xz -= nx * nz * b * k * sin
      zz -= nz * nz * b * k * sin
      gx += nx * a * k * cos
      gz += nz * a * k * cos
    }
    const det = xx * zz - xz * xz
    const rx = u + dx,
      rz = v + dz
    const error = rx * rx + rz * rz
    if (error < 1e-18 || step === 48) {
      const nx = xz * gz - zz * gx,
        nz = xz * gx - xx * gz
      const inv = 1 / Math.hypot(nx, det, nz)
      return {
        height: seaLevel + dy,
        normal: [nx * inv, det * inv, nz * inv],
        velocity: [vx, vy, vz],
        displacement: [dx, dy, dz],
      }
    }
    if (error > limit) {
      u = fallbackU
      v = fallbackV
      limit = Infinity
    } else {
      fallbackU = -dx
      fallbackV = -dz
      limit = error * 0.5
      u -= (zz * rx - xz * rz) / det
      v -= (xx * rz - xz * rx) / det
    }
  }
}

export function sampleOceanBatchAt(waves, seaLevel, positions) {
  if (!Array.isArray(positions)) throw Error('Expected an array of ocean positions')
  return Array.from(positions, (point) => {
    if (!point || point.length !== 2) throw Error('Expected an [x, z] ocean position')
    return sampleOceanAt(waves, seaLevel, point[0], point[1])
  })
}

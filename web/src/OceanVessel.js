// Vessel and paddle data are visual inputs. They never change buoyancy queries.
// Layout follows OceanFrame after rippleOrigin (all offsets are float4s).
export const maxDisturbances = 64
export const vesselRegisters = 7 + maxDisturbances

function finite(value, name, min = -Infinity, max = Infinity) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value < min || value > max)
    throw Error('Invalid ocean ' + name)
  return value
}

function tuple(value, size, name) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== size)
    throw Error('Expected ocean ' + name + ' with ' + size + ' components')
  return Array.from(value, (x) => finite(x, name))
}

// Keep one immutable chart per live hull. Replace the pixels to change shape.
// An empty texel means no hull there, including partially assembled ships.
export function oceanVessel(value) {
  if (value === null) return null
  const world = tuple(value?.world?.elements ?? value?.world, 16, 'vessel world')
  const {
    length,
    beam,
    speed = 0,
    pace = Math.abs(speed),
    wakeLength = 1.5 * length,
    wake = true,
    bowFoam = true,
    reflection = true,
    hullProfile = null,
  } = value
  finite(length, 'length', 0.001, 100000)
  finite(beam, 'beam', 0.001, 100000)
  finite(speed, 'speed', -1000, 1000)
  finite(pace, 'pace', 0, 1000)
  finite(wakeLength, 'wake length', 0)
  if (![wake, bowFoam, reflection].every((x) => typeof x === 'boolean'))
    throw Error('Invalid vessel effect flag')
  if (hullProfile !== null) {
    const { width, height, pixels } = hullProfile
    if (
      ![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 2048) ||
      !(pixels instanceof Uint8Array) ||
      pixels.length !== width * height
    )
      throw Error('Expected an R8 hull profile')
  }
  // Require a rigid waterline frame. Scale and model-pivot correction belong
  // on the mesh. Hull dimensions, distances and speed are already in metres.
  for (let i = 0; i < 3; ++i) {
    for (let j = i; j < 3; ++j) {
      const d =
        world[4 * i] * world[4 * j] +
        world[4 * i + 1] * world[4 * j + 1] +
        world[4 * i + 2] * world[4 * j + 2]
      if (Math.abs(d - +(i === j)) > 0.001) throw Error('Expected a rigid ocean vessel world')
    }
  }
  if (world[3] || world[7] || world[11] || world[15] !== 1)
    throw Error('Expected an affine ocean vessel world')
  return { world, length, beam, speed, pace, wakeLength, wake, bowFoam, reflection, hullProfile }
}

export function oceanDisturbances(values) {
  if (!Array.isArray(values) || values.length > maxDisturbances)
    throw Error('Expected at most ' + maxDisturbances + ' ocean disturbances')
  return Array.from(values, (d) => ({
    position: tuple(d?.position, 2, 'disturbance position'),
    radius: finite(d.radius, 'disturbance radius', 0.001, 10000),
    strength: finite(d.strength, 'disturbance strength', 0, 1),
  })).filter((d) => d.strength > 0)
}

export function writeOceanInteractions(out, offset, eye, vessel, disturbances, reflected) {
  if (vessel) {
    const { world: m, length, beam, speed, pace, wakeLength, wake, bowFoam, hullProfile } = vessel
    const dx = eye[0] - m[12],
      dy = eye[1] - m[13],
      dz = eye[2] - m[14]
    for (let j = 0; j < 12; j += 4)
      out.set([m[j], m[j + 1], m[j + 2], m[j] * dx + m[j + 1] * dy + m[j + 2] * dz], offset + j)
    out.set(
      [length, beam, speed, pace, wake ? wakeLength : 0, +bowFoam, +!!hullProfile, +reflected],
      offset + 12,
    )
  }
  out[offset + 20] = disturbances.length
  if (!disturbances.length) return
  let xMin = Infinity,
    zMin = Infinity,
    xMax = -Infinity,
    zMax = -Infinity
  let cursor = offset + 28
  for (const { position, radius, strength } of disturbances) {
    const x = position[0] - eye[0],
      z = position[1] - eye[2],
      r = radius * 2
    xMin = Math.min(xMin, x - r)
    xMax = Math.max(xMax, x + r)
    zMin = Math.min(zMin, z - r)
    zMax = Math.max(zMax, z + r)
    out.set([x, z, radius, strength], cursor)
    cursor += 4
  }
  out.set([xMin, zMin, xMax, zMax], offset + 24)
}

// Apply P' = flipClipY * P * reflectY(level). The two flips preserve winding.
// Use the reflected eye and basis for specular lighting, not the main view.
export function mirrorOceanScene(scene, level) {
  const mirror = scene.slice()
  for (let i = 0; i < 4; ++i) {
    mirror[12 + i] += 2 * level * scene[4 + i]
    mirror[4 + i] *= -1
  }
  for (const i of [1, 5, 9, 13, 41, 44, 46, 49]) mirror[i] *= -1
  mirror[17] = 2 * level - scene[17]
  return mirror
}

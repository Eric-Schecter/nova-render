import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyModelData, nodeMatrix, sceneUniforms } from '../web/src/ModelData.js'
import { createOceanPass } from '../web/src/OceanPass.js'
import { frameBytes, OceanSurface, oceanCapabilities } from '../web/src/OceanSurface.js'
import { mirrorOceanScene } from '../web/src/OceanVessel.js'

// Fixed offsets in the shared OceanFrame cbuffer, independent of the JS writer.
const hull = 33 * 4
const viewport = { width: 1280, height: 720 }
const vessel = { world: nodeMatrix({}), length: 24, beam: 6 }
const stroke = { position: [4, 7], radius: 0.5, strength: 0.75 }

function frame(surface, eye = [0, 2, 0], mirror = true) {
  const camera = { position: eye }
  const light = { direction: [0, 3, 4], color: [1, 1, 1], intensity: 4 }
  const { uniform } = surface.frame({ camera, light }, viewport, 0, false, mirror)
  assert.equal(uniform.byteLength, frameBytes)
  return uniform
}

test('vessel inputs validate the rigid frame, physical dimensions, flags and R8 profile', () => {
  const surface = new OceanSurface()
  const hullProfile = { width: 3, height: 1, pixels: Uint8Array.of(0, 255, 116) }
  surface.setOceanVessel({ ...vessel, speed: -3, hullProfile })
  const active = surface.vessel
  assert.equal(active.hullProfile.pixels, hullProfile.pixels)
  assert.deepEqual([...frame(surface).slice(hull + 12, hull + 20)], [24, 6, -3, 3, 36, 1, 1, 1])
  for (const invalid of [
    { world: [0, 1] },
    { world: nodeMatrix({ scale: [1, 2, 1] }) },
    { world: vessel.world.with(4, 1).with(5, 0) },
    { world: vessel.world.with(7, 0.1) },
    { world: vessel.world.with(14, Infinity) },
    { length: 0 },
    { beam: -3 },
    { speed: NaN },
    { pace: -1 },
    { wakeLength: -1 },
    { bowFoam: 1 },
    { wake: 'on' },
    { reflection: 0 },
    { hullProfile: { ...hullProfile, width: 2 } },
    { hullProfile: { ...hullProfile, pixels: [0, 255, 116] } },
    { hullProfile: { width: 2049, height: 1, pixels: new Uint8Array(2049) } },
  ]) {
    assert.throws(() => surface.setOceanVessel({ ...vessel, ...invalid }))
    assert.equal(surface.vessel, active)
  }
})

test('the frame preserves sub-metre hull and blade offsets at distant world coordinates', () => {
  const surface = new OceanSurface()
  surface.setOcean({ enabled: true, windDirection: [-4, 3] })
  const eye = [1e8 + 0.125, 4.25, -1e8 - 0.25]
  // Local X points down world -Z, local Z towards world +X.
  const world = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1e8, 1, -1e8, 1]
  surface.setOceanVessel({
    ...vessel,
    world: { elements: world },
    speed: 3,
    pace: 2,
    wakeLength: 5,
  })
  const position = new Float64Array([1e8 + 0.5, -1e8 - 1])
  surface.setOceanDisturbances([
    { ...stroke, position },
    { ...stroke, position: [1e8 - 1, -1e8 + 2], radius: 1, strength: 1 },
  ])
  world[12] = position[0] = 0
  const uniform = frame(surface, eye)
  assert.deepEqual(uniform.slice(80, 83), Float32Array.of(0, 0.6, 0.8))
  assert.deepEqual(uniform.slice(104, 106), Float32Array.of(-0.8, 0.6))
  const data = uniform.subarray(hull)
  assert.deepEqual([...data.slice(0, 12)], [0, 0, -1, 0.25, 0, 1, 0, 3.25, 1, 0, 0, 0.125])
  assert.deepEqual([...data.slice(12, 20)], [24, 6, 3, 2, 5, 1, 0, 1])
  assert.equal(data[20], 2)
  assert.deepEqual([...data.slice(24, 28)], [-3.125, -1.75, 1.375, 4.25])
  assert.deepEqual([...data.slice(28, 36)], [0.375, -0.75, 0.5, 0.75, -1.125, 2.25, 1, 1])
})

test('blade pressure is bounded, dry strokes disappear and all 64 wet strokes fit', () => {
  const surface = new OceanSurface()
  const { maxDisturbances } = oceanCapabilities()
  assert.equal(maxDisturbances, 64)
  const full = Array(maxDisturbances).fill(stroke)
  surface.setOceanDisturbances(full)
  const data = frame(surface).subarray(hull)
  assert.equal(data[20], maxDisturbances)
  assert.deepEqual([...data.slice(-4)], [4, 7, 0.5, 0.75])
  for (const invalid of [
    [...full, stroke],
    [{ ...stroke, strength: 1.01 }],
    [{ ...stroke, strength: -0.1 }],
    [{ ...stroke, position: [2, NaN] }],
    [{ ...stroke, radius: 0 }],
  ])
    assert.throws(() => surface.setOceanDisturbances(invalid))
  assert.equal(surface.disturbances.length, maxDisturbances)
  surface.setOceanDisturbances([{ ...stroke, strength: 0 }])
  assert.ok(
    frame(surface)
      .subarray(hull)
      .every((v) => v === 0),
  )
})

test('reflection requires both switches and an available mirror pass, independent of wakes', () => {
  const surface = new OceanSurface()
  const flags = (mirror) => [...frame(surface, undefined, mirror).slice(hull + 16, hull + 20)]
  surface.setOceanVessel({ ...vessel, wake: false, bowFoam: false })
  assert.deepEqual(flags(true), [0, 0, 0, 1])
  assert.deepEqual(flags(false), [0, 0, 0, 0])
  surface.setOcean({ reflections: false })
  assert.deepEqual(flags(true), [0, 0, 0, 0])
  surface.setOcean({ reflections: true })
  surface.setOceanVessel({ ...vessel, reflection: false })
  assert.deepEqual(flags(true), [36, 1, 0, 0])
  surface.setOceanVessel(null)
  assert.ok(
    frame(surface)
      .subarray(hull)
      .every((v) => v === 0),
  )
})

test('visual interactions leave buoyancy and disabled standalone rendering unchanged', async () => {
  const ocean = createOceanPass({})
  ocean.setOceanTime(2.5)
  const before = ocean.sampleOcean(...stroke.position)
  ocean.setOceanVessel({ ...vessel, speed: 4 })
  ocean.setOceanDisturbances([stroke])
  assert.deepEqual(ocean.sampleOcean(...stroke.position), before)
  await ocean.render(null, {})
  ocean.setOceanDisturbances([])
  ocean.setOceanVessel(null)
  ocean.dispose()
  assert.throws(() => ocean.setOceanVessel(null), /disposed/)
  assert.throws(() => ocean.setOceanDisturbances([]), /disposed/)
})

test('planar capture mirrors the camera around a raised sea without changing the main scene', () => {
  const model = emptyModelData()
  const level = 3.25
  for (const projection of ['perspective', 'orthographic']) {
    const camera = { projection, position: [1, 7, 4], orientation: [1, 2, 3, 4], exposure: 2 }
    const scene = sceneUniforms(model, camera, 1.6)
    const before = scene.slice()
    const actual = mirrorOceanScene(scene, level)
    const reflected = {
      ...camera,
      position: [1, 2 * level - 7, 4],
      orientation: [-1, 2, -3, 4],
    }
    const expected = sceneUniforms(model, reflected, 1.6)
    assert.deepEqual(scene, before)
    expected.forEach((v, i) => assert.ok(Math.abs(actual[i] - v) < 1e-6, 'scene float ' + i))
  }
})

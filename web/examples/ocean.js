// The same controller runs on VitePress and a plain static HTTP server.
// All rendering, including the ship's shadows, uses one Nova renderer.
export const presets = {
  calm: {
    label: 'Calm blue',
    direction: [-0.33, 0.83, 0.45],
    color: [1, 0.96, 0.87],
    intensity: 4.1,
    settings: {
      windSpeed: 3,
      waveHeight: 0.24,
      waveLength: 13,
      choppiness: 0.29,
      windDirection: [0.95, 0.29],
      deepColor: [0.009, 0.089, 0.224],
      shallowColor: [0.051, 0.54, 0.52],
      fogColor: [0.61, 0.81, 0.92],
    },
  },
  sunny: {
    label: 'Trade winds',
    direction: [-0.46, 0.74, 0.52],
    color: [1, 0.91, 0.75],
    intensity: 4.4,
    settings: {
      windSpeed: 8,
      waveHeight: 0.8,
      waveLength: 18,
      choppiness: 0.6,
      windDirection: [1, 0.3],
      deepColor: [0.015, 0.12, 0.24],
      shallowColor: [0.04, 0.48, 0.52],
      fogColor: [0.59, 0.76, 0.87],
    },
  },
  dusk: {
    label: 'Golden hour',
    direction: [-0.39, 0.135, -0.91],
    color: [1, 0.46, 0.12],
    intensity: 5.5,
    settings: {
      windSpeed: 7,
      waveHeight: 0.7,
      waveLength: 16,
      choppiness: 0.61,
      windDirection: [0.49, 0.87],
      deepColor: [0.033, 0.056, 0.113],
      shallowColor: [0.14, 0.29, 0.31],
      fogColor: [0.98, 0.47, 0.215],
    },
  },
  swell: {
    label: 'Heavy seas',
    direction: [-0.84, 0.34, -0.4],
    color: [1, 0.92, 0.79],
    intensity: 3.2,
    settings: {
      windSpeed: 19,
      waveHeight: 3.6,
      waveLength: 31,
      choppiness: 0.88,
      windDirection: [-0.57, 0.82],
      deepColor: [0.012, 0.085, 0.126],
      shallowColor: [0.082, 0.39, 0.36],
      fogColor: [0.369, 0.5, 0.58],
    },
  },
}
presets.voyage = { ...presets.sunny, label: 'Sailing trial' }

const views = {
  near: ['Three-quarter', [25, 7.4, 35], [0, 7, 0]],
  far: ['Horizon', [42, 13, 76], [0, 5, 0]],
  low: ['Wave level', [15, 1.44, 25], [0, 3, 0]],
  above: ['Overhead', [5, 45, 12], [0, 0, 0]],
  waterline: ['Hull detail', [8, 2.18, 11], [3, 0.85, 0]],
  bow: ['Bow wave', [19, 7, 10], [7, 0.9, 0]],
  wake: ['Stern & wake', [-53, 21, 32], [-12, 5, 0]],
}
const clamp = (x, min, max) => Math.max(min, Math.min(max, x))
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a]
const unit = (a) => {
  const length = Math.hypot(...a)
  return a.map((v) => v / length)
}
const rad = Math.PI / 180

function orbitOf(name, ship) {
  const [, position, focus] = views[name]
  const target = ship ? [...focus] : [0, 0, 0]
  const [x, y, z] = position.map((v, i) => v - target[i])
  return {
    target,
    yaw: Math.atan2(x, z),
    pitch: Math.atan2(y, Math.hypot(x, z)),
    distance: Math.hypot(x, y, z),
  }
}

function cameraOf({ target, distance, yaw, pitch }, xOffset = 0, level = 0, sample) {
  const position = [
    target[0] + xOffset + Math.sin(yaw) * Math.cos(pitch) * distance,
    target[1] + level + Math.sin(pitch) * distance,
    target[2] + Math.cos(yaw) * Math.cos(pitch) * distance,
  ]
  if (sample) position[1] = Math.max(position[1], sample(position[0], position[2]).height + 0.35)
  const sy = Math.sin(yaw / 2),
    cy = Math.cos(yaw / 2),
    sx = Math.sin(pitch / 2),
    cx = Math.cos(pitch / 2)
  return {
    position,
    orientation: [-sx * cy, cx * sy, sx * sy, cx * cy],
    verticalFov: 38,
    nearPlane: 0.08,
    farPlane: 3200,
  }
}
export const oceanCamera = (name = 'near', ship = true) => cameraOf(orbitOf(name, ship))

// Five world-space waterline probes fit a local plane. This is a kinematic
// approximation for previewing heave, pitch and roll, without a physics engine.
function hullPose(renderer, x, z, { length = 20, beam = 5, draft = 0, floating = true }) {
  const a = length * 0.31,
    b = beam * 0.38
  const [mid, fore, aft, starboard, port] = floating
    ? renderer
        .sampleOceanBatch([
          [x, z],
          [x + a, z],
          [x - a, z],
          [x, z + b],
          [x, z - b],
        ])
        .map((v) => v.height)
    : [0, 0, 0, 0, 0]
  const along = (fore - aft) / (2 * a),
    across = (starboard - port) / (2 * b)
  const up = unit([-along, 1, -across])
  const bow = unit([1, along, 0])
  const side = cross(bow, up)
  const height = (2 * mid + fore + aft + port + starboard) / 6 - draft
  return [...bow, 0, ...up, 0, ...side, 0, x, height, z, 1]
}

// The interaction frame always uses metres and a +X bow. Only the GLB draw
// transform needs the imported pivot, asset scale and axis correction.
function modelAt(pose, { scale = 1, pivot, alongZ }) {
  if (!pivot && !alongZ && scale === 1) return pose
  const bow = pose.slice(0, 3),
    up = pose.slice(4, 7),
    side = pose.slice(8, 11)
  const axes = alongZ ? [side.map((v) => -v), up, bow] : [bow, up, side]
  const origin = pose
    .slice(12, 15)
    .map((v, k) => v - scale * axes.reduce((sum, axis, i) => sum + axis[k] * (pivot?.[i] ?? 0), 0))
  return [...axes.flatMap((axis) => [...axis.map((v) => v * scale), 0]), ...origin, 1]
}

export function floatingHull(renderer, x, z, options = {}) {
  return modelAt(hullPose(renderer, x, z, options), options)
}

// Mariner's planked hull runs from x = -10 to +11. Derive the waterline
// from the sections in generate-ocean-boat.mjs, excluding the bowsprit,
// guns and rigging. Reuse the same R8 chart through all animation frames.
const marinerLength = 21,
  marinerBeam = 5.7
let profile
function marinerProfile() {
  const width = 256,
    height = 128
  const pixels = new Uint8Array(width * height)
  const heights = [-2.35, -1.98, -1.4, -0.72, -0.08, 0.14, 0.42, 0.6, 1.32, 2.34]
  const spans = [0.04, 0.33, 0.63, 0.85, 0.95, 0.97, 0.99, 1, 1.02, 0.98]
  for (let row = 0; row < height; ++row) {
    const y = ((row + 0.5) / height - 0.5) * marinerBeam * 2
    if (y < heights[0]) continue
    for (let col = 0; col < width; ++col) {
      const station = ((col + 0.5) / width) * marinerLength - 10
      const rake = Math.sign(station) * Math.max(0, Math.abs(station) - 6)
      const x = station + rake * (1 / (1 + Math.min(y, 0) * 0.18) - 1)
      if (x < -10 || x > 11) continue
      const deck = 2.3 + 0.65 * (Math.abs(x) / 10.5) ** 3 + Math.max(0, -x - 5) * 0.18
      const section = y > 0 ? (y * 2.34) / deck : y
      const j = heights.findIndex((h) => h >= section)
      if (j < 1) continue
      const t = (section - heights[j - 1]) / (heights[j] - heights[j - 1])
      const girth = spans[j - 1] * (1 - t) + spans[j] * t
      const taper = Math.sqrt(1 - (Math.abs(x) / 12) ** 2.6) * Math.min(1, (11 - x) / 5) ** 0.56
      pixels[row * width + col] = Math.round(255 * Math.min(1, taper * girth))
    }
  }
  return { width, height, pixels }
}

export function marinerVessel(pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) {
  const world = pose.slice()
  for (let i = 0; i < 3; ++i) world[12 + i] += 0.5 * pose[i]
  profile ??= marinerProfile()
  return { world, length: marinerLength, beam: marinerBeam, hullProfile: profile }
}

// Mariner has no animated oars. Use three virtual pairs to demonstrate
// submitting only the blades currently below the local wave height.
function oarContacts(renderer, { world, length, beam }, time) {
  const strokes = []
  const phase = (2 * Math.PI * time) / 1.8
  for (const side of [-1, 1]) {
    for (const row of [-1, 0, 1]) {
      const p = phase + row * 0.14
      const x = length * 0.13 * row + beam * 0.22 * Math.cos(p)
      const z = side * beam * (0.79 + 0.04 * Math.sin(p))
      const [px, py, pz] = [0, 1, 2].map((i) => world[12 + i] + x * world[i] + z * world[8 + i])
      const depth = renderer.sampleOcean(px, pz).height - py + beam * (0.16 * Math.sin(p) - 0.04)
      if (depth > 0)
        strokes.push({
          position: [px, pz],
          radius: beam * 0.18,
          strength: Math.min(1, depth / (beam * 0.08)),
        })
    }
  }
  return strokes
}

const sliders = [
  ['waveHeight', 'Wave height', 0, 4, 0.05, 'm'],
  ['waveLength', 'Wavelength', 4, 55, 0.5, 'm'],
  ['choppiness', 'Steepness', 0, 1, 0.01, ''],
  ['windSpeed', 'Wind speed', 0, 25, 0.5, 'm/s'],
  ['direction', 'Wind direction', -180, 180, 1, '°'],
  ['waveSpeed', 'Wave speed', 0, 2.5, 0.05, '×'],
  ['seaLevel', 'Sea level', -5, 5, 0.1, 'm'],
  ['draft', 'Extra draft', -4, 4, 0.05, 'm'],
  ['speed', 'Ship speed', 0, 10, 0.1, 'm/s'],
]
const toggles = {
  foam: 'Foam',
  reflections: 'Reflections',
  sunGlitter: 'Sun glitter',
  shadows: 'Water shadows',
  selfShadows: 'Hull self-shadow',
  smaa: 'SMAA',
}
const vesselToggles = {
  bowFoam: 'Bow foam',
  wake: 'V-shaped wake',
  reflection: 'Hull reflection',
  oars: 'Simulated oar strokes',
}
const backends = { auto: 'Auto', webgpu: 'WebGPU', webgl2: 'WebGL 2' }
// HTML color inputs use sRGB. The SDK accepts linear colors.
function toHex(linear) {
  return (
    '#' +
    linear
      .map((value) => {
        const channel = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055
        return Math.round(clamp(channel, 0, 1) * 255)
          .toString(16)
          .padStart(2, '0')
      })
      .join('')
  )
}
function toLinear(hex) {
  return [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
}
const optionList = (entries) =>
  Object.entries(entries)
    .map(([key, text]) => `<option value="${key}">${text}</option>`)
    .join('')
const markup = `
  <div class="nv-seas" role="group" aria-label="Sea conditions">
    ${Object.entries(presets)
      .map(([key, { label }]) => `<button type="button" data-preset="${key}">${label}</button>`)
      .join('')}
    <label style="margin-left:auto">Backend <select data-select-backend aria-label="Graphics backend">${optionList(backends)}</select></label>
  </div>
  <div data-stage style="position:relative">
    <canvas tabindex="0" aria-label="Ocean. Drag to orbit, scroll to zoom, use WASD to move and Q or E for height."></canvas>
  </div>
  <div class="nv-bar">
    <button type="button" data-play>Pause</button>
    <label>Time <input type="number" data-time min="0" step="0.1" title="Set a time in seconds and pause"> s</label>
    <button type="button" data-reset>Reset view</button>
    <label>Camera <select data-camera>${optionList(Object.fromEntries(Object.entries(views).map(([k, v]) => [k, v[0]])))}</select></label>
    <label>Quality <select data-quality>${optionList({ low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' })}</select></label>
    <span data-metrics><span data-backend role="status"></span> · <span data-frames></span></span>
  </div>
  <div class="nv-boat">
    <label><input data-ship type="checkbox"> Vessel</label>
    <span data-name></span>
    <label><input data-floating type="checkbox"> Float with waves</label>
    <button type="button" data-file>Load GLB</button>
    <input hidden type="file" accept=".glb" aria-label="Choose a GLB vessel">
    <button type="button" data-default>Restore Mariner</button>
  </div>
  <div class="nv-toggles" role="group" aria-label="Ship and water">
    ${Object.entries(vesselToggles)
      .map(([k, v]) => `<label><input data-field="${k}" type="checkbox"> ${v}</label>`)
      .join('')}
  </div>
  <div role="alert" data-error></div>
  <div class="nv-sliders">
    ${sliders.map(([key, label, min, max, step]) => `<label for="nv-${key}">${label}<output for="nv-${key}"></output><input id="nv-${key}" data-field="${key}" type="range" min="${min}" max="${max}" step="${step}"></label>`).join('')}
  </div>
  <div class="nv-toggles">
    ${Object.entries(toggles)
      .map(([k, v]) => `<label><input data-field="${k}" type="checkbox"> ${v}</label>`)
      .join('')}
    <label>Deep <input data-color="deepColor" type="color"></label>
    <label>Shallow <input data-color="shallowColor" type="color"></label>
    <label>Seed <input data-seed type="number" min="0" max="4294967295" step="1"></label>
  </div>
  <div class="nv-help">Drag to orbit · Shift-drag to look around · Scroll to zoom · WASD to move · Q/E for height</div>
`

export async function mountOceanDemo(host, { createRenderer, shaderDirectory, boatURL }) {
  host.setAttribute('data-ocean-demo', '')
  host.innerHTML = markup
  const query = (s) => host.querySelector(s)
  const stage = query('[data-stage]')
  const backendSelect = query('[data-select-backend]')
  const create = (canvas, backend) =>
    createRenderer({ canvas, backend, shaderDirectory, powerPreference: 'high-performance' })
  let backend = 'auto',
    canvas = query('canvas'),
    renderer = await create(canvas, backend)
  const events = new AbortController()
  const on = (el, type, fn, opts = {}) =>
    el.addEventListener(type, fn, { ...opts, signal: events.signal })
  let preset = 'voyage',
    view = 'near',
    orbit = orbitOf(view, true),
    time = 2.5,
    playing = true,
    boat = true,
    floating = true
  const effects = { bowFoam: true, wake: true, reflection: true, oars: false }
  let speed = 4,
    draft = 0,
    travel = speed * time,
    wakeStart = 0,
    selfShadows = false,
    smaa = true,
    shipName = 'Mariner',
    localURL = null
  let hull = {},
    asset = { id: 'ship', url: boatURL, sourceSpace: true },
    loaded = null
  let disposed = false,
    busy = false,
    raf,
    last,
    visible = true,
    tail = Promise.resolve()
  let dirty = false,
    pendingEdit
  const keys = new Set(),
    frames = []
  const showError = (error) => {
    if (!disposed) query('[data-error]').textContent = error?.message || String(error)
  }
  function serialize(fn) {
    const run = tail.then(async () => {
      if (disposed) return
      return fn()
    })
    tail = run.catch(showError)
    return run
  }

  function syncPanel() {
    const settings = renderer.getOceanSettings()
    const gpu = renderer.getBackend() === 'webgpu'
    for (const key of ['selfShadows', 'smaa']) {
      const input = query(`[data-field="${key}"]`)
      input.disabled = !gpu
      input.parentElement.title = gpu ? '' : 'Requires WebGPU'
    }
    for (const el of host.querySelectorAll('[data-preset]'))
      el.setAttribute('aria-pressed', String(el.dataset.preset === preset))
    query('[data-camera]').value = view
    query('[data-quality]').value = settings.quality
    query('[data-play]').textContent = playing ? 'Pause' : 'Play'
    query('[data-name]').textContent = shipName
    query('[data-ship]').checked = boat
    query('[data-floating]').checked = floating
    query('[data-floating]').disabled = !boat
    for (const k in vesselToggles) {
      const el = query(`[data-field="${k}"]`)
      const master = k === 'reflection' ? 'reflections' : k === 'oars' ? null : 'foam'
      el.disabled = !boat || (master !== null && !settings[master])
      el.checked = !el.disabled && effects[k]
      el.parentElement.title = !boat
        ? 'Enable Vessel'
        : el.disabled
          ? 'Enable ' + toggles[master]
          : ''
    }
    query('[data-default]').disabled = !localURL
    query('[data-seed]').value = settings.seed
    const values = {
      ...settings,
      shadows: settings.receiveShadows ?? (gpu && selfShadows),
      selfShadows: gpu && selfShadows,
      smaa: gpu && smaa,
      draft,
      speed,
      direction: Math.round(Math.atan2(settings.windDirection[1], settings.windDirection[0]) / rad),
    }
    for (const [key, , , , step, unit] of sliders) {
      const el = query(`[data-field="${key}"]`)
      el.disabled = !boat && ['draft', 'speed'].includes(key)
      el.value = values[key]
      el.previousElementSibling.textContent =
        values[key].toFixed(step === 1 ? 0 : step < 0.1 ? 2 : 1) + unit
    }
    for (const el of host.querySelectorAll('[data-color]'))
      el.value = toHex(settings[el.dataset.color])
    for (const k in toggles) query(`[data-field="${k}"]`).checked = values[k]
  }
  async function drawScene(target) {
    target.setOceanTime(time)
    if (boat) {
      const pose = hullPose(target, travel, 0, { ...hull, draft, floating })
      const world = modelAt(pose, hull)
      await target.setScene([asset], [{ id: 'ship', assetId: 'ship', world }])
      const vessel = localURL
        ? { world: pose, length: hull.length, beam: hull.beam }
        : marinerVessel(pose)
      // A stationary hull can clear the sea completely as the tide falls.
      const gap = pose[13] - target.sampleOcean(travel, 0).height
      const immersion = clamp((0.41 - Math.abs(gap) / vessel.beam) / 0.16, 0, 1)
      if (!immersion || !speed) wakeStart = travel
      target.setOceanVessel({
        ...vessel,
        speed: speed * immersion,
        wakeLength: Math.max(0, travel - wakeStart),
        bowFoam: effects.bowFoam,
        wake: effects.wake,
        reflection: effects.reflection,
      })
      target.setOceanDisturbances(
        effects.oars && immersion ? oarContacts(target, vessel, time) : [],
      )
    } else {
      wakeStart = travel
      target.setOceanVessel(null)
      target.setOceanDisturbances([])
      if (target === renderer && loaded) await target.setScene([], [])
    }
    // Keep a fixed eye height on a non-floating hull to inspect the tide.
    const level = boat && !floating ? 0 : target.getOceanSettings().seaLevel
    target.setViewCamera(
      cameraOf(orbit, boat ? travel : 0, level, (x, z) => target.sampleOcean(x, z)),
    )
    await target.drawFrame()
  }
  function didRender() {
    loaded = boat ? asset : null
    const now = performance.now()
    frames.push(now)
    while (frames.length > 2 && frames[1] < now - 1000) frames.shift()
    const fps =
      playing && frames.length > 1
        ? Math.round(((frames.length - 1) * 1000) / Math.max(now - frames[0], 1))
        : 0
    const clock = query('[data-time]')
    if (document.activeElement !== clock) clock.value = time.toFixed(1)
    query('[data-frames]').textContent =
      canvas.width + ' × ' + canvas.height + (fps ? ' · ' + fps + ' FPS' : '')
  }
  async function render() {
    await drawScene(renderer)
    didRender()
  }
  function setup(target) {
    target.setRenderScale(1 / Math.max(1, window.devicePixelRatio))
    target.setLighting('pbr')
    if (target.getBackend() === 'webgpu') {
      target.setContinuousRendering(false)
      target.setAntiAliasing({ method: smaa ? 'smaa' : 'off' })
      target.setShadows({ enabled: selfShadows, samples: 2 })
    }
  }
  function showBackend() {
    const status = query('[data-backend]')
    const { fallbackReason } = renderer.getCapabilities()
    backendSelect.value = backend
    status.dataset.backend = renderer.getBackend()
    status.textContent = backends[renderer.getBackend()] + (fallbackReason ? ' (fallback)' : '')
    status.title = fallbackReason
  }
  // A canvas cannot change its context type. Keep the active frame until the
  // replacement has drawn the same vessel, time and view successfully.
  async function switchBackend(requested) {
    const nextCanvas = canvas.cloneNode(false)
    nextCanvas.style.cssText = 'position:absolute; inset:0; visibility:hidden'
    stage.append(nextCanvas)
    let next
    try {
      next = await create(nextCanvas, requested)
      if (disposed) return
      setup(next)
      next.setDirectionalLight(renderer.getDirectionalLight())
      next.setOcean(renderer.getOceanSettings())
      await drawScene(next)
      if (disposed) return
      renderer.dispose()
      canvas.remove()
      canvas = nextCanvas
      canvas.removeAttribute('style')
      backend = requested
      renderer = next
      frames.length = 0
      didRender()
      syncPanel()
    } finally {
      if (nextCanvas !== canvas) {
        next?.dispose()
        nextCanvas.remove()
      }
      if (!disposed) showBackend()
      last = undefined
      backendSelect.disabled = false
    }
  }
  const draw = () => serialize(render)
  function configure(patch) {
    return serialize(async () => {
      if (patch.preset !== undefined) {
        preset = patch.preset
        const { direction, color, intensity, settings } = presets[preset]
        renderer.setDirectionalLight({ direction, color, intensity })
        renderer.setOcean({ enabled: true, ...settings, waveSpeed: 1 })
        if (preset === 'voyage') {
          boat = true
          floating = true
        }
      }
      if (patch.settings) renderer.setOcean(patch.settings)
      if (patch.shadows !== undefined) renderer.setOcean({ receiveShadows: patch.shadows })
      if (patch.selfShadows !== undefined && renderer.getBackend() === 'webgpu') {
        selfShadows = patch.selfShadows
        renderer.setShadows({ enabled: selfShadows, samples: 2 })
      }
      if (patch.smaa !== undefined && renderer.getBackend() === 'webgpu') {
        smaa = patch.smaa
        renderer.setAntiAliasing({ method: smaa ? 'smaa' : 'off' })
      }
      if (patch.boat !== undefined) boat = patch.boat
      if (patch.floating !== undefined) floating = patch.floating
      for (const k in vesselToggles) if (patch[k] !== undefined) effects[k] = patch[k]
      if (patch.camera !== undefined || patch.boat !== undefined || patch.preset === 'voyage') {
        view = patch.camera ?? view
        orbit = orbitOf(view, boat)
      }
      if (patch.playing !== undefined) {
        playing = patch.playing
        frames.length = 0
        last = undefined
      }
      if (patch.speed !== undefined) speed = patch.speed
      if (patch.time !== undefined) {
        time = patch.time
        travel = time * speed
        wakeStart = 0
      }
      if (patch.draft !== undefined) draft = patch.draft
      syncPanel()
      await render()
    })
  }
  function loadBoat(file) {
    return serialize(async () => {
      const url = file ? URL.createObjectURL(file) : boatURL
      query('[data-error]').textContent = ''
      try {
        const next = { id: 'ship', url, sourceSpace: true }
        await renderer.setScene([next], [{ id: 'ship', assetId: 'ship' }])
        const { minimum, maximum } = renderer.getSceneAssetBounds('ship')
        const [x, y, z] = maximum.map((n, k) => n - minimum[k])
        const scale = 24 / Math.max(x, z, 0.001)
        hull = file
          ? {
              scale,
              alongZ: z > x,
              length: 24,
              beam: clamp(Math.min(x, z) * scale, 1, 8),
              pivot: [
                (maximum[0] + minimum[0]) / 2,
                minimum[1] + 0.105 * y,
                (maximum[2] + minimum[2]) / 2,
              ],
            }
          : {}
        if (localURL) URL.revokeObjectURL(localURL)
        localURL = file ? url : null
        asset = next
        shipName = file?.name || 'Mariner'
        boat = true
        floating = true
        draft = 0
        travel = 0
        wakeStart = 0
        view = 'near'
        orbit = orbitOf(view, boat)
        syncPanel()
        await render()
      } catch (error) {
        if (file && url !== localURL) URL.revokeObjectURL(url)
        throw error
      }
    })
  }
  function move(dt) {
    const speed = (keys.has('ShiftLeft') ? 22 : 8) * dt
    const x = speed * (Number(keys.has('KeyD')) - Number(keys.has('KeyA')))
    const z = speed * (Number(keys.has('KeyS')) - Number(keys.has('KeyW')))
    orbit.target[0] += Math.cos(orbit.yaw) * x + Math.sin(orbit.yaw) * z
    orbit.target[2] += Math.cos(orbit.yaw) * z - Math.sin(orbit.yaw) * x
    orbit.target[1] += speed * (Number(keys.has('KeyE')) - Number(keys.has('KeyQ')))
  }
  function tick(now) {
    if (disposed) return
    raf = requestAnimationFrame(tick)
    if (!visible || document.hidden || backendSelect.disabled) {
      last = undefined
      return
    }
    if (busy || (!playing && !keys.size && !dirty && !pendingEdit)) return
    const dt = last === undefined ? 0 : Math.min(0.15, (now - last) / 1000)
    last = now
    if (playing) {
      time += dt
      if (boat) travel += speed * dt
    }
    if (keys.size) move(dt)
    busy = true
    dirty = false
    const update = pendingEdit ? configure(pendingEdit) : draw()
    pendingEdit = null
    update
      .catch(() => {
        playing = false
        keys.clear()
        query('[data-play]').textContent = 'Play'
      })
      .finally(() => {
        busy = false
      })
  }
  let pointer
  on(stage, 'pointerdown', (e) => {
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(e.pointerId)
    pointer = [e.clientX, e.clientY]
  })
  on(stage, 'pointermove', (e) => {
    if (!pointer || !canvas.hasPointerCapture(e.pointerId)) return
    const eye = e.shiftKey ? cameraOf(orbit).position : null
    orbit.yaw -= (e.clientX - pointer[0]) * 0.006
    orbit.pitch = clamp(orbit.pitch + (e.clientY - pointer[1]) * 0.005, -0.4, 1.56)
    if (eye) {
      const next = cameraOf(orbit).position
      orbit.target = orbit.target.map((v, i) => v + eye[i] - next[i])
    }
    pointer = [e.clientX, e.clientY]
    dirty = true
  })
  on(stage, 'lostpointercapture', () => {
    pointer = null
  })
  on(
    stage,
    'wheel',
    (e) => {
      e.preventDefault()
      orbit.distance = clamp(orbit.distance * Math.exp(e.deltaY * 0.001), 2, 500)
      dirty = true
    },
    { passive: false },
  )
  on(stage, 'keydown', (e) => {
    if (['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft'].includes(e.code)) {
      e.preventDefault()
      keys.add(e.code)
    }
  })
  on(stage, 'keyup', (e) => keys.delete(e.code))
  on(stage, 'focusout', () => keys.clear())
  on(backendSelect, 'change', () => {
    const requested = backendSelect.value
    backendSelect.disabled = true
    query('[data-error]').textContent = ''
    query('[data-backend]').textContent = 'Switching…'
    serialize(() => switchBackend(requested))
  })
  // Coalesce slider and pointer events while the previous frame is in flight.
  const edit = (patch) => {
    if (patch.settings) patch.settings = { ...pendingEdit?.settings, ...patch.settings }
    pendingEdit = { ...pendingEdit, ...patch }
  }
  host
    .querySelectorAll('[data-preset]')
    .forEach((el) =>
      on(el, 'click', () =>
        edit({ preset: el.dataset.preset, boat: el.dataset.preset === 'voyage' }),
      ),
    )
  on(query('[data-play]'), 'click', () => edit({ playing: !playing }))
  on(query('[data-time]'), 'change', (e) => {
    if (e.target.validity.valid && Number.isFinite(e.target.valueAsNumber))
      edit({ playing: false, time: e.target.valueAsNumber })
    else e.target.value = time.toFixed(1)
  })
  on(query('[data-reset]'), 'click', () => edit({ camera: view }))
  on(query('[data-camera]'), 'change', (e) => edit({ camera: e.target.value }))
  on(query('[data-quality]'), 'change', (e) => edit({ settings: { quality: e.target.value } }))
  on(query('[data-ship]'), 'change', (e) => edit({ boat: e.target.checked }))
  on(query('[data-floating]'), 'change', (e) => edit({ floating: e.target.checked }))
  on(query('[data-file]'), 'click', () => query('input[type=file]').click())
  on(query('[data-default]'), 'click', () => loadBoat(null).catch(showError))
  on(query('input[type=file]'), 'change', (e) => {
    if (e.target.files[0]) loadBoat(e.target.files[0]).catch(showError)
    e.target.value = ''
  })
  on(query('[data-seed]'), 'change', (e) => {
    if (e.target.validity.valid) edit({ settings: { seed: Number(e.target.value) } })
  })
  for (const el of host.querySelectorAll('[data-color]')) {
    on(el, 'input', () => edit({ settings: { [el.dataset.color]: toLinear(el.value) } }))
  }
  for (const el of host.querySelectorAll('[data-field]')) {
    on(el, 'input', () => {
      const k = el.dataset.field,
        v = el.type === 'checkbox' ? el.checked : Number(el.value)
      if (k === 'direction')
        edit({ settings: { windDirection: [Math.cos(v * rad), Math.sin(v * rad)] } })
      else if (
        k in vesselToggles ||
        ['draft', 'speed', 'shadows', 'selfShadows', 'smaa'].includes(k)
      )
        edit({ [k]: v })
      else edit({ settings: { [k]: v } })
    })
  }
  const resize = new ResizeObserver(() => {
    dirty = true
  })
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
  })
  function dispose() {
    if (disposed) return
    disposed = true
    cancelAnimationFrame(raf)
    events.abort()
    observer.disconnect()
    resize.disconnect()
    delete host.oceanDemo
    if (localURL) URL.revokeObjectURL(localURL)
    renderer.dispose()
  }
  const getState = () => ({
    preset,
    camera: view,
    time,
    playing,
    boat,
    floating,
    speed,
    draft,
    travel,
    ...effects,
    shadows:
      renderer.getOceanSettings().receiveShadows ??
      (renderer.getBackend() === 'webgpu' && selfShadows),
    selfShadows: renderer.getBackend() === 'webgpu' && selfShadows,
    smaa: renderer.getAntiAliasing().method === 'smaa',
    shipName,
    settings: renderer.getOceanSettings(),
  })
  const demo = {
    get canvas() {
      return canvas
    },
    get renderer() {
      return renderer
    },
    configure,
    draw,
    loadBoat,
    getState,
    dispose,
  }
  try {
    setup(renderer)
    showBackend()
    await configure({ preset, shadows: true })
    resize.observe(stage)
    observer.observe(stage)
    host.oceanDemo = demo
    host.dispatchEvent(new CustomEvent('ocean-ready', { detail: demo }))
    raf = requestAnimationFrame(tick)
    return demo
  } catch (error) {
    dispose()
    throw error
  }
}

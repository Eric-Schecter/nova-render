import { painting } from './botany.js'
import { makeBrush, width, height, stepRate } from './brush.js'
import { createInkPass } from './ink-pass.js'

const sliders = [
  ['ink', 'Ink load', 1, 0.1, 2],
  ['pressure', 'Pressure', 1, 0.4, 1.6],
  ['dry', 'Dry brush', 1, 0, 2],
  ['water', 'Water', 1, 0, 2],
  ['diffusion', 'Diffusion', 1, 0, 1.55],
  ['absorption', 'Absorption', 1, 0.4, 2.4],
]
const scenes = [
  ['scroll', 'River scroll'],
  ['bamboo', 'Bamboo'],
  ['orchid', 'Orchids'],
  ['mountains', 'Distant peaks'],
  ['paper', 'Blank sheet'],
]

export async function mountInk(host, shaderURL) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter)
    throw Error(
      'Ink painting requires WebGPU. Open this page in a WebGPU browser on localhost or HTTPS.',
    )
  const device = await adapter.requestDevice()
  const format = navigator.gpu.getPreferredCanvasFormat()
  let pass
  try {
    pass = await createInkPass(device, format, shaderURL)
  } catch (error) {
    device.destroy()
    throw error
  }
  host.innerHTML = `
    <div class="ink-row ink-scenes">${scenes.map(([id, title]) => `<button data-scene="${id}">${title}</button>`).join('')}</div>
    <canvas width="${width}" height="${height}" aria-label="Interactive ink painting"></canvas>
    <progress aria-label="Painting progress" value="0" max="1"></progress>
    <div class="ink-row ink-transport">
      <button data-tool="pause">Pause</button>
      <button data-tool="again">Replay</button>
      <select aria-label="Playback speed"><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>
      <span data-status></span>
      <button data-tool="reset">Reset settings</button>
    </div>
    <div class="ink-sliders">${sliders
      .map(
        ([key, label, value, min, max]) => `
      <label>${label}<output>${value.toFixed(2)}</output>
        <input type="range" aria-label="${label}" name="${key}" min="${min}" max="${max}" value="${value}" step=".05">
      </label>`,
      )
      .join('')}</div>`
  const canvas = host.querySelector('canvas')
  const context = canvas.getContext('webgpu')
  context.configure({ device, format, alphaMode: 'opaque' })
  const ui = new AbortController()
  const listen = (node, event, fn) => node.addEventListener(event, fn, { signal: ui.signal })
  const tool = (key) => host.querySelector('[data-tool=' + key + ']')
  const status = host.querySelector('[data-status]')
  const progress = host.querySelector('progress')
  const toggle = tool('pause')
  const speed = host.querySelector('select')
  const inputs = host.querySelectorAll('input')
  const buttons = host.querySelectorAll('[data-scene]')
  const settings = {}
  const update = () => {
    for (const input of inputs) {
      settings[input.name] = input.valueAsNumber
      input.parentElement.querySelector('output').value = input.valueAsNumber.toFixed(2)
    }
  }
  inputs.forEach((input) => listen(input, 'input', update))
  listen(tool('reset'), 'click', () => {
    for (const input of inputs) input.value = input.defaultValue
    update()
  })
  update()
  let scene,
    art,
    frame = 0,
    drying = 0,
    paused = false,
    request = 0,
    last = 0,
    elapsed = 0,
    free,
    cursor,
    pointer,
    serial = 0
  let disposed = false
  // The wet field is clamped to 1.6 and loses at least .016 per step at
  // unit absorption. Stop submitting work once even saturated ink is dry.
  const active = () => frame < art.stops.length || drying > 0 || free
  const tick = (now) => {
    request = 0
    if (disposed || paused || !active()) return
    const dt = last ? Math.max(0, Math.min(0.1, (now - last) * 0.001)) : 1 / stepRate
    last = now
    elapsed += dt * stepRate * Number(speed.value)
    const steps = Math.min(4, Math.floor(elapsed))
    if (steps > 0) {
      elapsed -= steps
      if (frame < art.stops.length || free) drying = 102
      else drying -= settings.absorption * steps
      pass.draw(context.getCurrentTexture().createView(), settings, steps, free?.finish().vertices)
      free = null
      frame += steps
      progress.value = art.stops.length ? Math.min(1, frame / art.stops.length) : 0
      status.textContent = frame < art.stops.length ? 'Painting' : active() ? 'Drying' : 'Ready'
    }
    if (active()) request = requestAnimationFrame(tick)
    else toggle.disabled = true
  }
  function play() {
    paused = false
    last = elapsed = 0
    toggle.textContent = 'Pause'
    toggle.disabled = !active()
    if (!request && active()) request = requestAnimationFrame(tick)
  }
  function start(name) {
    if (scene !== name) art = painting(name)
    scene = name
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.scene === name))
    tool('again').textContent = name === 'paper' ? 'Clear' : 'Replay'
    frame = 0
    drying = 0
    free = cursor = pointer = null
    pass.reset(art)
    pass.draw(context.getCurrentTexture().createView(), settings, 0)
    progress.value = 0
    status.textContent = active() ? 'Painting' : 'Ready'
    play()
  }
  buttons.forEach((b) => listen(b, 'click', () => start(b.dataset.scene)))
  listen(tool('again'), 'click', () => start(scene))
  listen(toggle, 'click', () => {
    if (paused) return play()
    paused = true
    toggle.textContent = 'Resume'
    status.textContent = 'Paused'
  })
  function draw(event, finish = false) {
    const rect = canvas.getBoundingClientRect()
    const x = ((event.clientX - rect.left) * width) / rect.width
    const y = ((event.clientY - rect.top) * height) / rect.height
    const [a, b, r] = cursor ?? [x - 1, y, 0.4]
    const length = Math.hypot(x - a, y - b)
    if (length < 0.1) {
      if (finish && cursor?.[5] <= 1) {
        const radius = 9
        free ??= makeBrush(serial)
        free.stroke(
          [
            [x - radius, y, 0],
            [x - radius + 1, y, 12],
            [x + radius - 1, y, 12],
            [x + radius, y, 0],
          ],
          [1.06, 1, 1.02],
          1.7,
          0.45,
          1,
          0,
        )
        if (!request || paused) play()
      }
      return
    }
    const w = finish
      ? 0.1
      : event.pointerType === 'pen'
        ? 1 + 29 * event.pressure
        : Math.min(23, r * 0.56 + 9 / (1 + length * 0.015))
    free ??= makeBrush(serial)
    const distance = cursor?.[5] ?? 0
    const from = cursor?.slice(3, 5) ?? [(-(y - b) * r) / length, ((x - a) * r) / length]
    const to = [(-(y - b) * w) / length, ((x - a) * w) / length]
    free.strip(
      [
        [a, b, ...from],
        [x, y, ...to],
      ],
      [1.06, 1, 1.02],
      1.69,
      0.62,
      0.8,
      0,
      serial * 17,
      distance,
    )
    cursor = [x, y, w, ...to, distance + length]
    if (!request || paused) play()
  }
  listen(canvas, 'pointerdown', (e) => {
    if (pointer != null) return
    canvas.setPointerCapture(e.pointerId)
    pointer = e.pointerId
    serial++
    draw(e)
  })
  listen(canvas, 'pointermove', (e) => {
    if (pointer === e.pointerId) draw(e)
  })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    listen(canvas, type, (e) => {
      if (pointer !== e.pointerId) return
      if (type === 'pointerup') draw(e, true)
      pointer = cursor = null
    })
  listen(document, 'visibilitychange', () => {
    last = 0
  })
  function dispose() {
    if (disposed) return
    disposed = true
    ui.abort()
    cancelAnimationFrame(request)
    pass.dispose()
    context.unconfigure()
    device.destroy()
  }
  device.lost.then((info) => {
    if (!disposed) {
      dispose()
      host.textContent = 'WebGPU device lost. ' + info.message
    }
  })
  start('scroll')
  return { dispose }
}

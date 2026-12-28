// Run from the repo root with VitePress active. Pass --environment to compare
// HDR lighting and sky separately, without running the performance benchmark.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { decode } from './Screenshot.mjs'

const root = process.env.NOVA_TEST_URL || 'http://127.0.0.1:5173'
const out = 'build/validation/webgl2-model'
const environment = process.argv.includes('--environment')
const setup = {
  model: '/generated/DamagedHelmet.glb',
  width: 800,
  height: 600,
  camera: { yaw: 20, pitch: 5, distance: 3.6, exposure: 1 },
  light: { direction: [-1, 1.6, 2], color: [1, 3.2 / 3.5, 0.8], intensity: environment ? 0 : 3.5 },
  clear: [0.025, 0.035, 0.055, 1],
  environment: environment ? '/generated/venice_sunset.bin' : null,
  warmup: 12,
  rounds: 4,
  frames: 30,
}
const labels = { webgpu: 'WebGPU', webgl2: 'WebGL 2', auto: 'Auto · WebGL 2 fallback' }
const names = process.argv.includes('--webgpu-only') ? ['webgpu'] : Object.keys(labels)
await mkdir(out, { recursive: true })

const background = (image, i) =>
  [0, 1, 2].every((c) => Math.abs(image.pixels[i + c] - image.pixels[c]) <= 1)

function compare(a, b, mask) {
  assert.equal(a.width, b.width)
  assert.equal(a.height, b.height)
  let overlap = 0,
    pixels = 0,
    sum = 0,
    maximum = 0
  const histogram = new Uint32Array(256)
  // Report errors over the union of the two helmet masks, excluding the empty background.
  for (let p = 0; p < a.width * a.height; p++) {
    const i = p * a.channels,
      j = p * b.channels
    const left = background(a, i),
      right = background(b, j)
    if (mask ? !mask(p) : left && right) continue
    pixels++
    if (!left && !right) overlap++
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a.pixels[i + c] - b.pixels[j + c])
      sum += d
      histogram[d]++
      maximum = Math.max(maximum, d)
    }
  }
  assert(
    pixels > 0.1 * a.width * a.height && pixels < 0.9 * a.width * a.height,
    'Expected a visible helmet',
  )
  let count = 0
  const p95 = histogram.findIndex((n) => (count += n) >= pixels * 3 * 0.95)
  return {
    pixels,
    iou: mask ? undefined : overlap / pixels,
    rgb8MAE: sum / (pixels * 3),
    rgb8P95: p95,
    rgb8Max: maximum,
  }
}

function summarize(rounds) {
  const sorted = rounds.flat().sort((a, b) => a - b)
  const p = (f) => +sorted[Math.ceil(f * sorted.length) - 1].toFixed(3)
  return { samples: sorted.length, medianMs: p(0.5), p95Ms: p(0.95) }
}

async function differenceImage(page, png, mode) {
  const base64 = await page.evaluate(
    async (sources) => {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      const [a, b] = await Promise.all(
        sources.map(async (src) => {
          const image = new Image()
          image.src = 'data:image/png;base64,' + src
          await image.decode()
          canvas.width = image.width
          canvas.height = image.height
          ctx.drawImage(image, 0, 0)
          return ctx.getImageData(0, 0, image.width, image.height)
        }),
      )
      for (let i = 0; i < a.data.length; i++)
        if (i % 4 !== 3) a.data[i] = Math.abs(a.data[i] - b.data[i]) * 16
      ctx.putImageData(a, 0, 0)
      return canvas.toDataURL().split(',')[1]
    },
    png.map((image) => image.toString('base64')),
  )
  await writeFile(`${out}/${mode}-abs-diff-x16.png`, Buffer.from(base64, 'base64'))
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const cdp = await browser.newBrowserCDPSession()
  const { gpu } = await cdp.send('SystemInfo.getInfo')
  await cdp.detach()
  const report = {
    chrome: browser.version(),
    platform: process.platform,
    adapters: gpu.devices,
    setup,
    backends: {},
    images: {},
    timing: {},
    rawMs: {},
  }
  const errors = []
  const page = await browser.newPage({
    viewport: { width: (setup.width + 12) * names.length + 12, height: setup.height + 70 },
    deviceScaleFactor: 1,
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const url = root + '/__model-test'
  await page.route(url, (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: `<!doctype html>
  <meta charset="utf-8"><link rel="icon" href="data:,"><style>
  body{margin:0;background:#171d26;color:#f5f7fa;font:500 18px system-ui}
  main{display:flex;width:max-content;gap:12px;padding:12px}header{margin-bottom:10px}
  canvas{display:block;width:${setup.width}px;height:${setup.height}px}</style>
  <main>${names.map((name) => `<section><header>${labels[name]}</header><canvas id="${name}"></canvas></section>`).join('')}</main>`,
    }),
  )
  await page.goto(url)
  await page.evaluate(
    async ({ src, setup }) => {
      window.Nova = await import(src)
      window.renderers = {}
      window.setup = setup
    },
    { src: '/@fs/' + resolve('.').replaceAll('\\', '/') + '/web/src/Nova.js', setup },
  )

  for (const backend of names) {
    const info = await page.evaluate(async (backend) => {
      const { model, camera, light, clear, width, height } = window.setup
      const canvas = document.getElementById(backend)
      if (backend === 'auto')
        Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })
      try {
        const r = await window.Nova.createRenderer({
          canvas,
          backend,
          shaderDirectory: '/generated/',
        })
        window.renderers[backend] = r
        const caps = r.getCapabilities()
        if (!caps.models) throw Error('Model rendering unavailable on ' + backend)
        await r.loadModel(model)
        r.setCamera(camera)
        r.setClearColor(clear)
        r.setLighting('pbr')
        r.setDirectionalLight(light)
        if (window.setup.environment) {
          await r.loadEnvironment(window.setup.environment)
          r.setEnvironment({
            rotation: 0,
            intensity: 1,
            backgroundIntensity: 1,
            showBackground: false,
          })
        }
        if (
          (await r.drawFrame()) !== 'rendered' ||
          canvas.width !== width ||
          canvas.height !== height
        )
          throw Error('Wrong output dimensions')
        return {
          backend: r.getBackend(),
          fallbackReason: caps.fallbackReason,
          aa: r.getAntiAliasing().method,
        }
      } finally {
        if (backend === 'auto') delete navigator.gpu
      }
    }, backend)
    assert.equal(info.backend, backend === 'auto' ? 'webgl2' : backend)
    assert.equal(!!info.fallbackReason, backend === 'auto')
    assert.equal(info.aa, 'off')
    report.backends[backend] = info
  }
  const snapshots = {}
  for (const mode of environment ? ['ibl', 'sky'] : ['pbr', 'unlit', 'orbit']) {
    if (mode === 'sky')
      await page.evaluate(async () => {
        for (const r of Object.values(window.renderers)) {
          r.setEnvironment({
            rotation: 0,
            intensity: 1,
            backgroundIntensity: 1,
            showBackground: true,
          })
          await r.drawFrame()
        }
      })
    else if (mode === 'unlit' || mode === 'orbit')
      await page.evaluate(async (mode) => {
        for (const r of Object.values(window.renderers)) {
          r.setCamera(mode === 'orbit' ? { yaw: -35 } : window.setup.camera)
          r.setLighting(mode === 'unlit' ? 'unlit' : 'pbr')
          await r.drawFrame()
        }
      }, mode)
    await page.locator('main').screenshot({ path: `${out}/${mode}-comparison.png` })
    const frames = {}
    const png = {}
    for (const name of names) {
      png[name] = await page.locator('#' + name).screenshot({ path: `${out}/${mode}-${name}.png` })
      frames[name] = decode(png[name])
    }
    if (png.webgl2) await differenceImage(page, [png.webgpu, png.webgl2], mode)
    snapshots[mode] = frames.webgpu
    report.images[mode] = {}
    // For the sky, ignore the helmet by using the same camera's mask from
    // the preceding shot with the environment background turned off.
    const blank = snapshots.ibl
    const mask = mode === 'sky' ? (p) => background(blank, p * blank.channels) : null
    for (const name of names.slice(1)) {
      report.images[mode][name] = compare(frames.webgpu, frames[name], mask)
    }
    if (frames.auto) report.images[mode].forcedVsAuto = compare(frames.webgl2, frames.auto, mask)
    console.log(mode, report.images[mode])
  }
  if (environment) {
    assert(Math.abs(snapshots.sky.pixels[0] - snapshots.ibl.pixels[0]) > 4, 'Missing sky')
    await page.evaluate(() => Object.values(window.renderers).forEach((r) => r.dispose()))
  } else {
    assert(compare(snapshots.pbr, snapshots.unlit).rgb8MAE > 8, 'Lighting did not change pixels')
    assert(compare(snapshots.pbr, snapshots.orbit).rgb8MAE > 8, 'Camera did not move')

    // No screenshots, rAF or interprocess calls in the timed loop. Await each
    // draw to completion including queue/fence notification. This is not GPU-only
    // time or display cadence. Interleave AB and BA to balance order effects.
    report.metric =
      'Wall ms through awaited drawFrame, including setCamera during orbit and GPU completion notification. Not GPU-only or presentation intervals.'
    report.rawMs = await page.evaluate(async () => {
      const { renderers, setup } = window
      renderers.auto?.dispose()
      delete renderers.auto
      const { warmup, frames, rounds, camera } = setup
      const order = Object.keys(renderers)
      const output = {}
      for (const moving of [false, true]) {
        const samples = (output[moving ? 'orbit' : 'fixed'] = {})
        for (const name of order) {
          const r = renderers[name]
          r.setCamera(camera)
          samples[name] = []
          for (let i = 0; i < warmup; i++) await r.drawFrame()
        }
        for (let round = 0; round < rounds; round++) {
          for (const name of round % 2 ? [...order].reverse() : order) {
            const r = renderers[name]
            const times = []
            for (let i = 0; i < frames; i++) {
              const yaw = camera.yaw + 55 * Math.sin((2 * Math.PI * i) / frames)
              const start = performance.now()
              if (moving) r.setCamera({ yaw })
              await r.drawFrame()
              times.push(performance.now() - start)
            }
            samples[name].push(times)
          }
        }
      }
      for (const r of Object.values(renderers)) r.dispose()
      return output
    })
    for (const [mode, values] of Object.entries(report.rawMs)) {
      report.timing[mode] = Object.fromEntries(
        Object.entries(values).map(([name, rounds]) => [name, summarize(rounds)]),
      )
    }
    console.log(report.metric, report.timing)
  }
  const output = environment ? 'environment-report' : 'report'
  await writeFile(out + '/' + output + '.json', JSON.stringify(report, null, 2) + '\n')
  assert.deepEqual(errors, [])
  for (const [mode, result] of Object.entries(report.images)) {
    for (const [pair, diff] of Object.entries(result)) {
      assert(
        (mode === 'sky' || diff.iou > 0.99) && diff.rgb8MAE < 3,
        mode + ' ' + pair + ' image mismatch',
      )
      // Separate GL contexts may round a small number of channel values
      // differently. Permit one 8-bit step, with no systematic shift.
      if (pair === 'forcedVsAuto')
        assert(diff.rgb8Max <= 1 && diff.rgb8MAE < 0.01, mode + ' fallback mismatch')
    }
  }
  console.log('PASS', names.join(', '), 'Damaged Helmet')
} finally {
  await browser.close()
}

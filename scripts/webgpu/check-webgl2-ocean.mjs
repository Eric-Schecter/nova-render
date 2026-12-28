// From the repo root after npm run shaders:webgpu. Chrome loads only static
// files, including the SDK worker. No Vite or shader server is involved.
// Add --1080p for the full-resolution run. Repeat with --gpu-timing for
// hardware timestamps. Keep those samples separate from CPU wall times.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { decode } from './Screenshot.mjs'

const sdk = process.env.NOVA_OCEAN_SDK
const src = resolve(sdk || 'web', 'src')
const shaders = sdk ? resolve(sdk, 'assets') : resolve('docs/public/generated')
const fullHD = process.argv.includes('--1080p')
const timed = process.argv.includes('--gpu-timing')
const out =
  process.env.NOVA_OCEAN_OUTPUT ||
  'build/validation/webgl2-ocean' + (fullHD ? '/1080p' : '') + (timed ? '/gpu' : '')
const labels = { webgpu: 'WebGPU', webgl2: 'WebGL 2', auto: 'Auto · no WebGPU' }
const views = { near: 'Sailing trial', low: 'Wave level', waterline: 'Hull contact' }
const names = process.argv.includes('--webgpu-only') ? ['webgpu'] : Object.keys(labels)
const setup = {
  width: fullHD ? 1920 : 960,
  height: fullHD ? 1080 : 540,
  time: 2.5,
  seed: 2026,
  quality: 'high',
  speed: 2,
  warmup: 12,
  rounds: 4,
  frames: 30,
  gpuTiming: timed,
}
await mkdir(out, { recursive: true })

function compare(a, b, mask) {
  assert.equal(a.width, b.width)
  assert.equal(a.height, b.height)
  const n = a.width * a.height
  const histogram = new Uint32Array(256)
  let sum = 0,
    changed = 0
  for (let p = 0; p < n; p++) {
    let max = 0
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a.pixels[p * a.channels + c] - b.pixels[p * b.channels + c])
      histogram[d]++
      sum += d
      max = Math.max(max, d)
    }
    if (max > 3) {
      changed++
      if (mask) mask[p] = 1
    }
  }
  let count = 0
  const rgb8P95 = histogram.findIndex((v) => (count += v) >= n * 3 * 0.95)
  return { rgb8MAE: sum / (n * 3), rgb8P95, changedPixelsAbove3: changed }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const errors = []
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
    effects: {},
    effectMaskIoU: {},
    timing: {},
    errors,
  }
  const page = await browser.newPage({
    viewport: { width: (setup.width + 12) * names.length + 12, height: setup.height + 70 },
    deviceScaleFactor: 1,
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const host = 'http://127.0.0.1/'
  const files = new Map([
    ['/Mariner.glb', resolve('docs/public/ocean/Mariner.glb')],
    ['/venice_sunset.bin', resolve('assets/Environment/venice_sunset.nenv')],
    ['/ocean.js', resolve('web/examples/ocean.js')],
  ])
  await page.context().route('**/*', async (route) => {
    const url = route.request().url()
    if (url === host)
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
      <style>
        body{margin:0;background:#151d29;color:#f5f7fa;font:500 18px system-ui}
        main,article{display:grid;width:max-content;gap:12px;padding:12px}
        main{grid-template-columns:repeat(${names.length},1fr)}
        article{grid-template-columns:repeat(${Math.min(2, names.length)},1fr)}
        canvas,img{display:block;width:${setup.width}px;height:${setup.height}px;margin-top:8px}
      </style>
      <main>${names.map((name) => `<section>${labels[name]}<canvas id="${name}"></canvas></section>`).join('')}</main>`,
      })
    const path = new URL(url).pathname
    let file = files.get(path)
    if (/^\/src\/[\w-]+\.js$/.test(path)) file = join(src, path.slice(5))
    if (/^\/assets\/[\w-]+\.(json|bin)$/.test(path)) file = join(shaders, path.slice(8))
    if (!url.startsWith(host) || !file) {
      errors.push('Unexpected request: ' + url)
      return route.fulfill({ status: 404 })
    }
    await route.fulfill({ path: file })
  })
  await page.goto(host)
  report.scene = await page.evaluate(async (setup) => {
    const { floatingHull, oceanCamera, presets } = await import('/ocean.js')
    const { direction, color, intensity, settings } = presets.voyage
    const light = { direction, color, intensity }
    const ocean = {
      ...settings,
      enabled: true,
      quality: setup.quality,
      seed: setup.seed,
      receiveShadows: true,
      reflections: true,
      foam: true,
    }
    const ship = { id: 'ship', url: '/Mariner.glb', sourceSpace: true }
    window.renderers = {}
    window.frame = async (
      renderer,
      view = 'near',
      time = setup.time,
      travel = 0,
      boat = true,
      timer,
    ) => {
      renderer.setOceanTime(time)
      if (boat) {
        const world = floatingHull(renderer, travel, 0)
        await renderer.setScene([ship], [{ id: 'ship', assetId: 'ship', world }])
      } else await renderer.setScene([], [])
      const camera = oceanCamera(view)
      camera.position[0] += travel
      renderer.setViewCamera(camera)
      timer?.begin()
      if ((await renderer.drawFrame(timer?.end)) !== 'rendered') throw Error('Frame skipped')
    }
    window.scene = { light, ocean, ship, setup }
    return { light, ocean, ship, camera: oceanCamera() }
  }, setup)
  for (const name of names) {
    const info = await page.evaluate(async (name) => {
      const { light, ocean, setup } = window.scene
      const canvas = document.getElementById(name)
      if (name === 'auto')
        Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })
      try {
        const { createRenderer } = await import('/src/Nova.js')
        const r = (window.renderers[name] = await createRenderer({
          canvas,
          backend: name,
          gpuTiming: setup.gpuTiming,
          shaderDirectory: '/assets/',
          powerPreference: 'high-performance',
        }))
        r.setLighting('pbr')
        r.setDirectionalLight(light)
        r.setOcean(ocean)
        await window.frame(r)
        if (canvas.width !== setup.width || canvas.height !== setup.height)
          throw Error('Unexpected render resolution')
        const caps = r.getCapabilities()
        if (!caps.models || !caps.ocean || !r.getOceanCapabilities().supported)
          throw Error('Missing ocean capabilities')
        const points = Array.from({ length: 79 }, (_, i) => [i * 0.24 - 9, 3 * Math.cos(i)])
        const cpu = r.sampleOceanBatch(points)
        const gpu = await r.sampleOceanGPU(points)
        const fields = (p) => [p.height, ...p.displacement, ...p.normal, ...p.velocity]
        const errors = cpu.flatMap((p, i) =>
          fields(p).map((v, j) => Math.abs(v - fields(gpu[i])[j])),
        )
        const queryError = Math.max(...errors)
        if (!(queryError < 0.001)) throw Error(name + ' GPU wave query error: ' + queryError)
        return {
          queryError,
          backend: r.getBackend(),
          fallbackReason: caps.fallbackReason,
          aa: r.getAntiAliasing().method,
          ocean: r.getOceanSettings(),
          probe: r.sampleOcean(3, 1),
        }
      } finally {
        if (name === 'auto') delete navigator.gpu
      }
    }, name)
    assert.equal(info.backend, name === 'auto' ? 'webgl2' : name)
    assert.equal(!!info.fallbackReason, name === 'auto')
    assert.equal(info.aa, 'off')
    report.backends[name] = info
    assert.deepEqual(info.ocean, report.backends.webgpu.ocean)
    assert.deepEqual(info.probe, report.backends.webgpu.probe)
  }

  const captures = {}
  const sheet = []
  async function capture(mode, view = mode, change = {}) {
    await page.evaluate(
      async ({ view, change }) => {
        const { ocean, setup } = window.scene
        for (const r of Object.values(window.renderers)) {
          if (change.environment) {
            await r.loadEnvironment('/venice_sunset.bin')
            r.setEnvironment({
              rotation: 0,
              intensity: 1,
              backgroundIntensity: 1,
              showBackground: true,
            })
          }
          r.setOcean({ ...ocean, ...change.settings })
          await window.frame(r, view, change.time ?? setup.time, 0, change.boat)
        }
      },
      { view, change },
    )
    const frames = (captures[mode] = {})
    for (const name of names) {
      const png = await page.locator('#' + name).screenshot({ path: `${out}/${mode}-${name}.png` })
      frames[name] = decode(png)
      if (name !== 'auto' && views[mode])
        sheet.push({ title: labels[name] + ' · ' + views[mode], image: png.toString('base64') })
    }
    if (frames.webgl2) {
      report.images[mode] = {
        webgpuVsWebgl2: compare(frames.webgpu, frames.webgl2),
        forcedVsAuto: compare(frames.webgl2, frames.auto),
      }
    }
    if (mode !== view) {
      const effects = (report.effects[mode] = {})
      // Full-frame averages can hide a misplaced strip of hull foam. Toggle
      // each effect independently and compare the two changed-pixel masks.
      const masks = {}
      for (const name of names) {
        masks[name] = new Uint8Array(setup.width * setup.height)
        effects[name] = compare(frames[name], captures[view][name], masks[name])
      }
      if (masks.webgl2 && mode !== 'restored') {
        const intersection = masks.webgpu.reduce((n, v, i) => n + (v & masks.webgl2[i]), 0)
        const union =
          effects.webgpu.changedPixelsAbove3 + effects.webgl2.changedPixelsAbove3 - intersection
        report.effectMaskIoU[mode] = union ? intersection / union : 0
      }
    }
    console.log(
      mode,
      report.images[mode]?.webgpuVsWebgl2 ?? report.effects[mode]?.webgpu ?? 'captured',
    )
  }
  await capture('near')
  await page.locator('main').screenshot({ path: out + '/fallback.png' })
  await capture('low')
  await capture('waterline')
  await capture('above')
  await capture('no-reflections', 'low', { settings: { reflections: false } })
  await capture('no-shadows', 'above', { settings: { receiveShadows: false } })
  await capture('no-foam', 'waterline', { settings: { foam: false } })
  await capture('moving', 'waterline', { time: setup.time + 1 })
  await capture('no-ship', 'near', { boat: false })
  await capture('restored', 'near')

  if (names.includes('webgl2') && !setup.gpuTiming) {
    const restored = await page.evaluate(async () => {
      const canvas = document.getElementById('webgl2')
      const ext = canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
      if (!ext) return false
      const once = (name) =>
        new Promise((resolve) => canvas.addEventListener(name, resolve, { once: true }))
      const lost = once('webglcontextlost')
      ext.loseContext()
      await lost
      const ready = once('webglcontextrestored')
      await new Promise((resolve) => setTimeout(resolve, 50))
      ext.restoreContext()
      await ready
      await window.renderers.webgl2.drawFrame()
      return true
    })
    if (restored) {
      const first = decode(await page.locator('#webgl2').screenshot())
      report.afterContextRestore = compare(first, captures.near.webgl2)
      assert(report.afterContextRestore.rgb8MAE < 0.01, 'First restored frame mismatch')
    }
  }

  // Interleave AB and BA. Keep images, browser automation and rAF out of
  // the timing loop. Advance the same simulated time regardless of frame rate.
  if (!process.argv.includes('--images-only')) {
    report.metric = setup.gpuTiming
      ? 'GPU ms, WebGPU timestamp span vs WebGL 2 TIME_ELAPSED_EXT through final blit. Separate run, no presentation.'
      : 'Wall ms including ocean clock, hull probes and transform, camera and drawFrame through GPU completion notification. Excludes presentation. Not GPU-only.'
    report.rawMs = await page.evaluate(async () => {
      const { setup } = window.scene
      const { auto, ...renderers } = window.renderers
      const order = Object.keys(renderers)
      const samples = {}
      let timer
      if (setup.gpuTiming && renderers.webgl2) {
        const gl = document.getElementById('webgl2').getContext('webgl2')
        const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2')
        if (!ext) throw Error('WebGL 2 GPU timers unavailable, run without --gpu-timing')
        const query = gl.createQuery()
        timer = {
          begin: () => gl.beginQuery(ext.TIME_ELAPSED_EXT, query),
          end: () => gl.endQuery(ext.TIME_ELAPSED_EXT),
          async result() {
            while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE))
              await new Promise((resolve) => setTimeout(resolve, 1))
            if (gl.getParameter(ext.GPU_DISJOINT_EXT)) throw Error('Disjoint GPU timer')
            return gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6
          },
          dispose: () => gl.deleteQuery(query),
        }
      }
      for (const name of order) {
        samples[name] = []
        for (let i = 0; i < setup.warmup; i++) await window.frame(renderers[name])
      }
      for (let round = 0; round < setup.rounds; round++) {
        for (const name of round % 2 ? [...order].reverse() : order) {
          const values = []
          for (let i = 0; i < setup.frames; i++) {
            const t = (round * setup.frames + i) / 60
            const start = performance.now()
            const glTimer = name === 'webgl2' ? timer : null
            await window.frame(
              renderers[name],
              'near',
              setup.time + t,
              setup.speed * t,
              true,
              glTimer,
            )
            if (!setup.gpuTiming) values.push(performance.now() - start)
            else if (glTimer) values.push(await glTimer.result())
            else {
              const timing = renderers[name].getRasterPassTiming()
              if (!timing) throw Error('WebGPU timestamps unavailable, run without --gpu-timing')
              values.push(timing.gpuSpanMs)
            }
          }
          samples[name].push(values)
        }
      }
      timer?.dispose()
      return samples
    })
    for (const [name, rounds] of Object.entries(report.rawMs)) {
      const values = rounds.flat().sort((a, b) => a - b)
      const percentile = (q) => +values[Math.ceil(q * values.length) - 1].toFixed(3)
      report.timing[name] = {
        frames: values.length,
        medianMs: percentile(0.5),
        p95Ms: percentile(0.95),
      }
    }
    console.log(report.metric, report.timing)
  }
  await capture('environment', 'near', { environment: true })
  if (names.includes('webgl2')) {
    report.lifecycle = await page.evaluate(async () => {
      const r = window.renderers.webgl2
      const canvas = document.getElementById('webgl2')
      const gl = canvas.getContext('webgl2')
      const live = new Set()
      r.setOcean({ enabled: false })
      for (const type of [
        'Texture',
        'Program',
        'Framebuffer',
        'Renderbuffer',
        'VertexArray',
        'Buffer',
      ]) {
        const create = gl['create' + type].bind(gl)
        const release = gl['delete' + type].bind(gl)
        gl['create' + type] = () => {
          const obj = create()
          live.add(obj)
          return obj
        }
        gl['delete' + type] = (obj) => {
          live.delete(obj)
          release(obj)
        }
      }
      const counts = []
      for (const quality of ['low', 'medium', 'high', 'ultra']) {
        r.setOcean({ enabled: true, quality })
        await window.frame(r)
        await r.sampleOceanGPU([[0, 0]])
        canvas.style.width = quality === 'high' ? '480px' : '720px'
        await window.frame(r)
        const on = live.size
        r.setOcean({ enabled: false })
        await r.drawFrame()
        counts.push({ quality, on, off: live.size })
      }
      return counts
    })
    assert(report.lifecycle.every(({ on, off }) => on > 0 && off === 0))
  }
  await page.evaluate(async (sheet) => {
    for (const r of Object.values(window.renderers)) r.dispose()
    const article = document.createElement('article')
    document.body.replaceChildren(article)
    for (const { title, image } of sheet) {
      const section = document.createElement('section')
      const img = new Image()
      img.src = 'data:image/png;base64,' + image
      await img.decode()
      section.append(title, img)
      article.append(section)
    }
  }, sheet)
  await page.locator('article').screenshot({ path: out + '/comparison.png' })
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n')
  assert.deepEqual(errors, [])
  for (const [mode, { webgpuVsWebgl2: diff, forcedVsAuto: fallback }] of Object.entries(
    report.images,
  )) {
    assert(diff.rgb8MAE < 3 && diff.rgb8P95 < 12, mode + ' backend mismatch')
    assert(
      fallback.rgb8MAE < 0.01 && fallback.changedPixelsAbove3 === 0,
      mode + ' fallback mismatch',
    )
  }
  for (const [mode, effects] of Object.entries(report.effects)) {
    for (const [name, diff] of Object.entries(effects)) {
      if (mode === 'restored') assert(diff.rgb8MAE < 0.01, name + ' scene did not restore')
      else assert(diff.changedPixelsAbove3 > 100, name + ' had no visible change for ' + mode)
    }
  }
  for (const [mode, overlap] of Object.entries(report.effectMaskIoU))
    assert(overlap > 0.9, mode + ' changed different regions across backends')
  console.log('PASS', names.join(', '), 'Mariner')
} finally {
  await browser.close()
}

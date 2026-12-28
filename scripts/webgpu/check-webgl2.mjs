// From the project root, after generating triangle.json. No dev server required.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { decode } from './Screenshot.mjs'

const out = 'build/validation/webgl2'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const html = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
<style>
  body{margin:0;background:#171d26;color:#f5f7fa;font:500 14px system-ui}
  main{display:flex;width:max-content;padding:12px;gap:12px}header{margin:0 0 10px}
  canvas{display:block;width:320px;height:192px}
</style>
<main></main>`

// Compare triangle masks independently of the clear color. Allow a narrow
// rasterization difference on the silhouette, not a shifted or inverted image.
function compare(ref, image) {
  const { width, height } = ref
  assert.equal(image.width, width)
  assert.equal(image.height, height)
  let union = 0,
    intersection = 0,
    sum = 0
  for (let i = 0; i < width * height; i++) {
    const a = i * ref.channels,
      b = i * image.channels
    const cell = (data, j) => Math.max(data[j], data[j + 1], data[j + 2]) > 100
    const left = cell(ref.pixels, a),
      right = cell(image.pixels, b)
    if (left || right) union++
    if (left && right) {
      intersection++
      for (let c = 0; c < 3; c++) sum += Math.abs(ref.pixels[a + c] - image.pixels[b + c])
    }
  }
  const iou = intersection / union,
    meanRGBError = sum / (3 * intersection)
  // NDC base 1.3, height 1.2, normalized by a viewport of area 4.
  assert(Math.abs(intersection / (width * height) - 0.195) < 0.005, 'Unexpected triangle coverage')
  assert(iou > 0.99, 'Triangle mask intersection / union: ' + iou)
  assert(meanRGBError < 2, 'Triangle channel difference: ' + meanRGBError)
  return { iou, meanRGBError }
}

function pixel(image, u, v) {
  const i =
    (Math.floor(v * image.height) * image.width + Math.floor(u * image.width)) * image.channels
  return Array.from(image.pixels.subarray(i, i + 3))
}

try {
  const page = await browser.newPage({
    viewport: { width: 1060, height: 480 },
    deviceScaleFactor: 2,
  })
  page.on('pageerror', (e) => errors.push(e.message))
  // Route only static files. Any implicit HLSL compilation request is a failure.
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === 'http://127.0.0.1') {
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (url.pathname === '/generated/triangle.json')
        return route.fulfill({ path: resolve('docs/public/generated/triangle.json') })
      if (/^\/web\/src\/[\w.-]+\.js$/.test(url.pathname))
        return route.fulfill({
          path: resolve(url.pathname.slice(1)),
          contentType: 'text/javascript',
        })
    }
    errors.push('Unexpected request: ' + url)
    return route.abort()
  })
  await page.goto('http://127.0.0.1/')
  const cases = await page.evaluate(async () => {
    const { createRenderer } = await import('/web/src/Nova.js')
    const shader = await (await fetch('/generated/triangle.json')).json()
    if (!shader.glsl?.vert || !shader.glsl?.frag) throw Error('Regenerate triangle.json with GLSL')
    const check = (value, message) => {
      if (!value) throw Error(message)
    }
    const results = {}
    const retained = []
    const originalGPU = Object.getOwnPropertyDescriptor(navigator, 'gpu')
    let devices = 0,
      adapters = 0
    const noAdapter = {
      async requestAdapter() {
        adapters++
        return null
      },
    }
    const denied = {
      async requestAdapter() {
        return {
          features: new Set(),
          limits: { maxBufferSize: 268435456, maxStorageBufferBindingSize: 134217728 },
          async requestDevice() {
            devices++
            throw Error('Test device rejected')
          },
        }
      },
    }
    async function test(name, backend, expected, gpu, title, blockedContext) {
      const section = document.createElement('section')
      const caption = document.createElement('header')
      const canvas = document.createElement('canvas')
      caption.textContent = title || name
      section.append(caption, canvas)
      document.querySelector('main').append(section)
      const getContext = canvas.getContext.bind(canvas)
      const contexts = []
      canvas.getContext = (type, ...args) => {
        contexts.push(type)
        return blockedContext === type ? null : getContext(type, ...args)
      }
      if (gpu !== 'native')
        Object.defineProperty(navigator, 'gpu', { configurable: true, value: gpu })
      let renderer
      try {
        try {
          renderer = await createRenderer(backend ? { canvas, backend } : { canvas })
        } catch (e) {
          if (expected) throw e
          results[name] = { error: e.message }
          if (backend === 'webgpu') check(!contexts.includes('webgl2'), 'Forced WebGPU fell back')
          if (blockedContext)
            check(contexts.includes(blockedContext), 'Did not attempt ' + blockedContext)
          return
        }
        check(expected && renderer.getBackend() === expected, 'Unexpected backend for ' + name)
        check(contexts.includes(expected), 'Missing canvas context for ' + name)
        const caps = renderer.getCapabilities()
        check(caps.backend === expected && caps.models, 'Wrong backend or missing model support')
        check(caps.ocean && renderer.getOceanCapabilities().supported, 'Wrong ocean support')
        check(
          !!caps.fallbackReason === (expected === 'webgl2' && backend !== 'webgl2'),
          'Incorrect fallback reason for ' + name,
        )
        results[name] = { backend: renderer.getBackend(), fallbackReason: caps.fallbackReason }
        await renderer.setShader(shader)
        renderer.setClearColor([0.025, 0.035, 0.055, 1])
        await renderer.drawFrame()
        await renderer.waitIdle()
        check(
          canvas.width === 640 && canvas.height === 384,
          'Wrong drawing buffer dimensions for ' + name,
        )
        if (title) retained.push(renderer)
      } finally {
        if (originalGPU) Object.defineProperty(navigator, 'gpu', originalGPU)
        else delete navigator.gpu
        if (!retained.includes(renderer)) {
          renderer?.dispose()
          section.remove()
        }
      }
    }
    await test('default', undefined, 'webgpu', 'native', 'WebGPU · default')
    await test('forced', 'webgl2', 'webgl2', noAdapter, 'WebGL 2 · forced')
    check(!adapters, 'Forced WebGL 2 probed WebGPU')
    await test('unavailable', 'auto', 'webgl2', undefined, 'WebGL 2 · fallback')
    await test('noAdapter', undefined, 'webgl2', noAdapter)
    await test('deviceDenied', 'auto', 'webgl2', denied)
    check(adapters === 1 && devices === 1, 'WebGPU probe did not reach the expected failure')
    await test('noGPUContext', 'auto', 'webgl2', 'native', null, 'webgpu')
    await test('invalidBackend', 'webgl1', null, 'native')
    await test('strict', 'webgpu', null, undefined)
    await test('neither', 'auto', null, undefined, null, 'webgl2')
    window.resizeFrame = async () => {
      const r = retained[1]
      const legacy = { source: shader.source, vert: shader.vert, frag: shader.frag }
      let missing = false
      try {
        await r.setShader(legacy)
      } catch (e) {
        missing = e.message.includes('triangle.json')
      }
      check(missing, 'Old WGSL-only bundle should require an update')
      let rejected = false
      try {
        await r.setShader({ ...shader, glsl: { ...shader.glsl, frag: '#version 300 es\ninvalid' } })
      } catch {
        rejected = true
      }
      check(rejected, 'Invalid GLSL accepted')
      const canvas = document.querySelectorAll('canvas')[1]
      canvas.style.width = '256px'
      canvas.style.height = '208px'
      r.setClearColor([0.2, 0.1, 0.05, 1])
      await r.drawFrame()
      await r.waitIdle()
      check(canvas.width === 512 && canvas.height === 416, 'WebGL 2 did not resize')
    }
    window.drawViewport = async () => {
      const r = retained[1]
      r.setRenderScale(0.5)
      r.setViewport({ x: 256, y: 0, width: 128, height: 104 })
      check((await r.drawFrame()) === 'skipped', 'Out-of-bounds viewport was rendered')
      r.setViewport({ x: 0, y: 0, width: 128, height: 104 })
      check((await r.drawFrame()) === 'rendered', 'Viewport failed to draw')
      const canvas = document.querySelectorAll('canvas')[1]
      check(canvas.width === 256 && canvas.height === 208, 'Wrong scaled dimensions')
    }
    window.releaseFrames = async () => {
      for (const r of retained) {
        r.dispose()
        r.dispose()
        let rejected = false
        try {
          await r.drawFrame()
        } catch {
          rejected = true
        }
        check(rejected, 'Draw succeeded after disposal')
      }
    }
    return results
  })
  const shot = async (i, name) => {
    const png = await page
      .locator('canvas')
      .nth(i)
      .screenshot({ path: out + '/' + name + '.png' })
    return decode(png)
  }
  await page.locator('main').screenshot({ path: out + '/comparison.png' })
  const gpu = await shot(0, 'webgpu')
  const gl = await shot(1, 'webgl2')
  const fallback = await shot(2, 'fallback')
  cases.forced.pixels = compare(gpu, gl)
  cases.unavailable.pixels = compare(gpu, fallback)
  for (const im of [gpu, gl, fallback]) {
    assert(
      pixel(im, 0.5, 0.25)[0] > 190 &&
        pixel(im, 0.265, 0.71)[2] > 180 &&
        pixel(im, 0.735, 0.71)[1] > 180,
      'Unexpected vertex colors or orientation',
    )
    assert(
      pixel(im, 0.01, 0.01).every((c, i) => Math.abs(c - [6, 9, 14][i]) < 3),
      'Unexpected clear color',
    )
  }
  await page.evaluate(() => window.resizeFrame())
  const resized = await shot(1, 'resized')
  assert(
    pixel(resized, 0.01, 0.01).every((c, i) => Math.abs(c - [51, 26, 13][i]) < 3),
    'Clear color update failed',
  )
  assert(pixel(resized, 0.5, 0.25)[0] > 190, 'Bad shader replaced last working pipeline')
  await page.evaluate(() => window.drawViewport())
  const viewport = await shot(1, 'viewport')
  assert(pixel(viewport, 0.25, 0.125)[0] > 190, 'Viewport origin must be top left')
  assert(pixel(viewport, 0.25, 0.625)[0] < 55, 'Triangle outside viewport')
  await page.evaluate(() => window.releaseFrames())
  assert.deepEqual(errors, [])
  const report = { chrome: browser.version(), cases }
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n')
  console.log(
    'PASS WebGL 2 selection, fallback, pixels, resize, shader recovery and cleanup',
    report,
  )
} finally {
  await browser.close()
}

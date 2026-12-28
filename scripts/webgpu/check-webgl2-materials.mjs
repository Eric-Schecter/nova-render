// Run with the local docs server. Tests the same public API as WebGPU.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { decode } from './Screenshot.mjs'

const root = process.env.NOVA_TEST_URL || 'http://127.0.0.1:5173'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage()
  const url = root + '/__material-test'
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<canvas style="width:480px;height:360px"></canvas>',
    }),
  )
  await page.goto(url)
  await page.evaluate(
    async (src) => {
      const { createRenderer } = await import(src)
      const canvas = document.querySelector('canvas')
      const r = await createRenderer({
        canvas,
        backend: 'webgl2',
        shaderDirectory: '/generated',
      })
      window.renderer = r
      const caps = r.getMaterialCapabilities()
      if (!caps.opaque || !caps.mask || caps.blend || !r.getRasterCapabilities().forward)
        throw Error('Incorrect raster capabilities')
      await r.loadModel('/generated/MaterialDual.glb')
      r.setViewCamera({ position: [0, 0, 4], projection: 'orthographic', orthographicHeight: 2.6 })
      if (r.getMaterials().length !== 2) throw Error('Missing material slots')
      await r.drawFrame()
    },
    '/@fs/' + resolve('web/src/Nova.js'),
  )
  const colors = async () => {
    const { width, height, channels, pixels } = decode(await page.locator('canvas').screenshot())
    return [0.33, 0.67].map((x) => {
      const i = (Math.floor(height / 2) * width + Math.floor(x * width)) * channels
      const rgb = pixels.subarray(i, i + 3)
      const max = Math.max(...rgb)
      return max > 90 ? rgb.indexOf(max) : -1
    })
  }
  assert.deepEqual(await colors(), [0, 2])
  await page.evaluate(async () => {
    const r = window.renderer
    const m = r.getMaterials()[0]
    await r.setMaterial(0, { ...m, baseColor: [0, 1, 0, 1], roughness: 0.25, metallic: 0.75 })
    if (r.getMaterials()[0].roughness !== 0.25) throw Error('Material update failed')
    const rejected = async (action) => {
      try {
        await action()
      } catch (e) {
        if (/require WebGPU/.test(e.message)) return
        throw e
      }
      throw Error('Accepted an unsupported feature')
    }
    await rejected(() => r.setMaterial(0, { ...m, alphaMode: 'BLEND' }))
    await rejected(() => r.loadModel('/generated/Fox.glb'))
    await r.drawFrame()
  })
  assert.deepEqual(await colors(), [1, 2])
  const restored = await page.evaluate(async () => {
    const canvas = document.querySelector('canvas')
    const ext = canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
    if (!ext) return false
    const once = (event) =>
      new Promise((resolve) => canvas.addEventListener(event, resolve, { once: true }))
    const lost = once('webglcontextlost')
    ext.loseContext()
    await lost
    const restored = once('webglcontextrestored')
    await new Promise((resolve) => setTimeout(resolve, 50))
    ext.restoreContext()
    await restored
    await window.renderer.drawFrame()
    return true
  })
  if (restored) assert.deepEqual(await colors(), [1, 2])
  await page.evaluate(async () => {
    const r = window.renderer
    await r.setMaterial(0, {
      ...r.getMaterials()[0],
      alphaMode: 'MASK',
      baseColorTexture: { width: 1, height: 1, pixels: new Uint8Array([255, 255, 255, 0]) },
    })
    await r.drawFrame()
  })
  assert.deepEqual(await colors(), [-1, 2])
  await page.evaluate(async () => {
    const r = window.renderer
    await r.setMaterial(0, { ...r.getMaterials()[0], alphaCutoff: 0 })
    await r.drawFrame()
  })
  assert.deepEqual(await colors(), [1, 2])
  await page.evaluate(async () => {
    const r = window.renderer
    await r.setShader(await fetch('/generated/triangle.json').then((response) => response.json()))
    await r.drawFrame()
    await r.loadModel('/generated/MaterialDual.glb')
    r.setRenderScale(0.75)
    await r.drawFrame()
  })
  assert.deepEqual(await colors(), [0, 2])
  await page.evaluate(() => window.renderer.dispose())
  console.log(
    'PASS WebGL 2 multi-material update, rollback, orthographic camera, triangle/model switch, context restoration:',
    restored,
  )
} finally {
  await browser.close()
}

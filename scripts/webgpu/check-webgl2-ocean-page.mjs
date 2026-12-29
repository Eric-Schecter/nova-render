// Run against the local VitePress preview, with the precompiled shader bundles.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { decode } from './Screenshot.mjs'

const root = process.env.NOVA_TEST_URL || 'http://127.0.0.1:5173'
const out = 'build/validation/webgl2-ocean'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 960 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().includes('/__nova/compile')) errors.push('Unexpected compilation request')
  })
  const host = page.locator('[data-ocean-demo]')
  const canvas = host.locator('canvas')
  const backend = host.getByLabel('Graphics backend')
  const alert = host.locator('[role="alert"]')
  const field = (key) => host.locator(`[data-field="${key}"]`)
  const ready = async (mode, actual) => {
    await host.locator('[data-select-backend]:enabled').waitFor()
    assert.equal(await alert.innerText(), '')
    assert.equal(await backend.inputValue(), mode)
    assert.equal(await host.locator('[data-backend]').getAttribute('data-backend'), actual)
    assert.equal(await canvas.count(), 1)
    assert.equal(await field('selfShadows').isEnabled(), actual === 'webgpu')
    assert.equal(await field('smaa').isEnabled(), actual === 'webgpu')
    assert.equal(await field('shadows').isChecked(), true)
  }
  const open = async (actual) => {
    await page.goto(root + '/examples/ocean')
    await page.waitForFunction(() => {
      const host = document.querySelector('[data-ocean-demo]')
      return host?.oceanDemo || host?.textContent.startsWith('Ocean could not start')
    })
    assert.equal(await host.evaluate((el) => !!el.oceanDemo), true, await host.innerText())
    await ready('auto', actual)
    // Pause before comparing. Reusing the same timestamp and orbit makes the
    // state transfer independent of the time needed to compile/bind the program.
    await host.evaluate((el) =>
      el.oceanDemo.configure({
        time: 3.5,
        speed: 1,
        camera: 'waterline',
        playing: false,
        smaa: false,
        settings: { seed: 76, waveHeight: 0.75 },
      }),
    )
  }
  const snapshot = () =>
    host.evaluate(({ oceanDemo }) => ({
      scene: oceanDemo.getState(),
      camera: oceanDemo.renderer.getViewCamera(),
      light: oceanDemo.renderer.getDirectionalLight(),
    }))
  const shot = async (name) => {
    const { pixels, channels } = decode(
      await canvas.screenshot({ path: out + '/' + name + '.png', animations: 'disabled' }),
    )
    let min = 255,
      max = 0
    for (let i = 0; i < pixels.length; i += channels * 11) {
      min = Math.min(min, pixels[i])
      max = Math.max(max, pixels[i])
    }
    assert(max - min > 80, 'Ocean preview appears blank')
  }
  const change = async (mode, actual = mode) => {
    await backend.selectOption(mode)
    await ready(mode, actual)
  }

  async function checkVesselUI() {
    for (const [master, keys] of [
      ['foam', ['wake', 'bowFoam']],
      ['reflections', ['reflection']],
    ]) {
      await field(master).uncheck()
      await host.locator('[data-field=' + keys[0] + ']:disabled').waitFor()
      for (const k of keys) {
        assert.equal(await field(k).isChecked(), false)
        assert.equal(await field(k).isEnabled(), false)
      }
      await field(master).check()
      await host.locator('[data-field=' + keys[0] + ']:enabled').waitFor()
      for (const k of keys) assert.equal(await field(k).isChecked(), true)
    }
    for (const enabled of [true, false]) {
      await field('oars').setChecked(enabled)
      await page.waitForFunction(
        (value) => document.querySelector('[data-ocean-demo]').oceanDemo.getState().oars === value,
        enabled,
      )
    }
  }
  await open('webgpu')
  await checkVesselUI()
  const before = await snapshot()
  await shot('page-webgpu')
  await change('webgl2')
  assert.deepEqual(await snapshot(), before)
  await shot('page-webgl2')
  await checkVesselUI()
  await change('webgpu')
  assert.deepEqual(await snapshot(), before)
  await change('auto', 'webgpu')
  await field('smaa').check()
  await page.waitForFunction(
    () => document.querySelector('[data-ocean-demo]').oceanDemo.getState().smaa,
  )
  await change('webgl2')
  assert.equal(await field('smaa').isChecked(), false)
  await change('webgpu')
  assert.equal(await field('smaa').isChecked(), true)

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: undefined })
    for (const key of ['GPUShaderStage', 'GPUTextureUsage', 'GPUBufferUsage', 'GPUMapMode'])
      Object.defineProperty(window, key, { value: undefined })
  })
  await open('webgl2')
  assert.match(await host.locator('[data-backend]').innerText(), /fallback/i)
  assert.deepEqual(await snapshot(), before)
  await shot('page-fallback')
  await backend.selectOption('webgpu')
  await alert.filter({ hasText: /WebGPU is unavailable/ }).waitFor()
  assert.equal(await backend.isEnabled(), true)
  assert.equal(await backend.inputValue(), 'auto')
  assert.deepEqual(await snapshot(), before)
  await change('webgl2')
  const { x, y, width, height } = await canvas.boundingBox()
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width / 2 + 40, y + height / 2)
  await page.mouse.up()
  await host.evaluate((el) => el.oceanDemo.draw())
  assert.notDeepEqual((await snapshot()).camera, before.camera)
  await host.locator('[data-ship]').uncheck()
  await host.locator('[data-floating]:disabled').waitFor()
  await host.evaluate((el) => el.oceanDemo.draw())
  await shot('page-waves')
  await host.locator('input[type=file]').setInputFiles('docs/public/ocean/Mariner.glb')
  await host.locator('[data-name]').filter({ hasText: 'Mariner.glb' }).waitFor()
  await host.evaluate((el) => el.oceanDemo.draw())
  await change('auto', 'webgl2')
  assert.equal((await snapshot()).scene.shipName, 'Mariner.glb')
  await page.setViewportSize({ width: 390, height: 844 })
  await host.evaluate((el) => el.oceanDemo.draw())
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot('page-mobile')
  assert.deepEqual(errors, [])
  console.log(
    'PASS Ocean page switching, camera, sea state, WebGL 2 fallback, retry, GLB and resize',
  )
} finally {
  await browser.close()
}

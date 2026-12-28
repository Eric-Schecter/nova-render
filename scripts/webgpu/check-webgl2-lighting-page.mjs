// Run against a local docs server. No browser flags or shader service required.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { decode } from './Screenshot.mjs'

const root = process.env.NOVA_TEST_URL || 'http://127.0.0.1:5173'
const out = 'build/validation/webgl2-model'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 960 } })
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().includes('/__nova/compile')) errors.push('Unexpected compilation request')
  })
  const ui = page.locator('.model-example')
  const canvas = ui.locator('canvas')
  const field = (name) => ui.getByLabel(name, { exact: true })
  const backend = field('Graphics backend')
  const choose = async (name, label) => {
    await field(name).selectOption({ label })
    await ui.locator(`select[aria-label="${name}"][aria-busy="false"]`).waitFor()
    assert.equal(await field(name).locator('option:checked').innerText(), label)
    assert.equal(await ui.locator('[role="status"]').count(), 0)
  }
  const ready = async (name) => {
    await ui.locator('[data-backend="' + name + '"]').waitFor()
    assert.equal(await ui.locator('.nova-panel').count(), 1)
    assert.equal(await ui.locator('.nova-performance').count(), 1)
    assert.equal(await ui.locator('[role="status"]').count(), 0)
    assert.equal(await ui.locator('canvas').count(), 1)
    assert.equal(await backend.isEnabled(), true)
  }
  const checkModel = async () => {
    const { width, height, pixels, channels } = decode(await canvas.screenshot())
    const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * channels
    const corner = (Math.floor(height / 10) * width + Math.floor(width / 10)) * channels
    assert(
      [0, 1, 2].some((c) => Math.abs(pixels[center + c] - pixels[corner + c]) > 10),
      'Preview appears blank',
    )
  }
  for (const slug of ['damaged-helmet', 'lighting', 'environment']) {
    await page.goto(root + '/examples/' + slug)
    await ready('webgpu')
    assert.equal(await backend.inputValue(), 'auto')
    await checkModel()
    const lit = slug !== 'damaged-helmet'
    const model = field('Model')
    await choose('Model', 'Avocado')
    if (slug === 'environment') {
      await choose('Environment map', 'Studio Small 09')
      await field('Environment rotation').fill('42')
      await field('Show skybox').uncheck()
    }
    await field('Yaw').fill('35')
    await field('Clear color').selectOption('light')
    if (lit) {
      await field('Light intensity').fill('4.7')
      await field('Exposure').fill('1.2')
    }
    for (const api of ['webgl2', 'webgpu']) {
      await backend.selectOption(api)
      await ready(api)
      assert.match(await model.inputValue(), /Avocado\.glb$/)
      assert.equal(await field('Yaw').inputValue(), '35')
      assert.equal(await field('Clear color').inputValue(), 'light')
      if (slug === 'environment') {
        assert.match(await field('Environment map').inputValue(), /studio_small_09\.bin$/)
        assert.equal(await field('Environment rotation').inputValue(), '42')
        assert.equal(await field('Show skybox').isChecked(), false)
        assert.match(
          await field('Environment map').locator('option').first().getAttribute('value'),
          /venice_sunset\.bin$/,
        )
      }
      if (lit) {
        assert.equal(await field('Light intensity').inputValue(), '4.7')
        assert.equal(await field('Exposure').inputValue(), '1.2')
      }
      await checkModel()
    }
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: undefined })
    for (const key of ['GPUShaderStage', 'GPUTextureUsage', 'GPUBufferUsage', 'GPUMapMode'])
      Object.defineProperty(window, key, { value: undefined })
  })
  for (const slug of ['lighting', 'damaged-helmet', 'environment']) {
    await page.goto(root + '/examples/' + slug)
    await ready('webgl2')
    assert.match(await ui.locator('[data-backend]').innerText(), /fallback/i)
    await ui.getByRole('button', { name: 'Hide preview' }).click()
    await ui.getByRole('button', { name: 'Show preview' }).click()
    await checkModel()
    await ui.locator('.preview').screenshot({ path: out + '/' + slug + '-fallback.png' })
    if (slug === 'environment') {
      await choose('Environment map', 'Kloppenheim 06')
      await choose('Model', 'BoomBox')
      await checkModel()
    }
    const box = await canvas.boundingBox()
    const yaw = await field('Yaw').inputValue()
    await page.mouse.move(box.x + 60, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 100, box.y + box.height / 2, { steps: 3 })
    await page.mouse.up()
    const rotated = await field('Yaw').inputValue()
    assert.notEqual(rotated, yaw)
    if (slug === 'lighting') await field('Light intensity').fill('2.3')
    // A forced but unavailable API must leave the selector usable.
    await backend.selectOption('webgpu')
    await ui
      .locator('[role="status"]')
      .filter({ hasText: /WebGPU is unavailable/ })
      .waitFor()
    await backend.selectOption('auto')
    await ready('webgl2')
    assert.equal(await field('Yaw').inputValue(), rotated)
    if (slug === 'lighting') assert.equal(await field('Light intensity').inputValue(), '2.3')
    if (slug === 'environment') {
      assert.match(await field('Environment map').inputValue(), /kloppenheim_06\.bin$/)
      assert.match(await field('Model').inputValue(), /BoomBox\.glb$/)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.setViewportSize({ width: 1360, height: 960 })
  }
  assert.deepEqual(errors, [])
  console.log('PASS model, lighting and environment pages, preserved view, fallback and retry')
} finally {
  await browser.close()
}

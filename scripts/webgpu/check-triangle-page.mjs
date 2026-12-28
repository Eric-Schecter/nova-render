// Run with the local VitePress development server (includes HLSL editing).
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { decode } from './Screenshot.mjs'

const root = process.env.NOVA_TEST_URL || 'http://127.0.0.1:5173'
const out = 'build/validation/webgl2'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 960 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.location().url.endsWith('favicon.ico')) errors.push(m.text())
  })
  const ui = page.locator('.playground')
  const select = page.getByLabel('Graphics backend')
  const canvas = ui.locator('canvas')
  const ready = async (type) => {
    await ui.locator('[data-backend="' + type + '"]').waitFor()
    assert.equal(await ui.locator('.nova-panel').count(), 1)
    assert.equal(await ui.locator('.nova-performance').count(), 1)
    assert.equal(await ui.getByLabel('Anti-aliasing method').count(), type === 'webgpu' ? 1 : 0)
  }
  const pixels = async () => {
    const im = decode(await canvas.screenshot())
    const i = (Math.floor(im.height / 2) * im.width + Math.floor(im.width / 2)) * im.channels
    return { corner: im.pixels[30 * im.channels], center: [...im.pixels.slice(i, i + 3)] }
  }
  const url = root + '/examples/triangle'
  await page.goto(url)
  await ready('webgpu')
  await select.selectOption('webgl2')
  await ready('webgl2')
  const original = await pixels()
  await page.getByLabel('Clear color').selectOption('light')
  await page.waitForFunction(
    () =>
      document.querySelector('.nova-performance')?.textContent.includes('P95') &&
      !document.querySelector('.nova-performance').textContent.includes('P95 —'),
  )
  assert((await pixels()).corner > original.corner + 100)
  await ui.getByRole('tab', { name: 'HLSL shader' }).click()
  const editor = page.getByLabel('HLSL shader editor')
  const source = await editor.inputValue()
  await editor.fill(source.replace('float4(color, 1.0)', 'float4(0.0, 1.0, 0.0, 1.0)'))
  await ui.getByRole('button', { name: 'Run', exact: true }).click()
  await ready('webgl2')
  assert.deepEqual((await pixels()).center, [0, 255, 0])
  await select.selectOption('auto')
  await ready('webgpu')
  assert.deepEqual((await pixels()).center, [0, 255, 0])
  await ui.getByRole('button', { name: 'Reset', exact: true }).click()
  await ready('webgpu')
  assert.deepEqual((await pixels()).center, original.center)
  await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }))
  await page.reload()
  await ready('webgl2')
  assert.match(await ui.locator('[data-backend]').innerText(), /fallback/i)
  await ui.getByRole('button', { name: 'Hide preview' }).click()
  await ui.getByRole('button', { name: 'Show preview' }).click()
  await ready('webgl2')
  assert.deepEqual((await pixels()).center, original.center)
  await ui.locator('.output').screenshot({ path: out + '/page-fallback.png' })
  assert.deepEqual(errors, [])
  console.log(
    'PASS backend switching, panel, HLSL on both backends, reset, no-WebGPU page and preview toggle',
  )
} finally {
  await browser.close()
}

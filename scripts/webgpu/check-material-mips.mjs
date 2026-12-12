import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const source = await readFile(new URL('../../web/src/TextureFiltering.js', import.meta.url), 'utf8')
const browser = await chromium.launch({ channel: 'chrome', headless: false })
try {
  const page = await browser.newPage()
  await page.route('http://localhost/**', (route) =>
    route.fulfill(route.request().url().endsWith('.js')
      ? { contentType: 'application/javascript', body: source }
      : { contentType: 'text/html', body: '<title>Nova mip validation</title>' }))
  await page.goto('http://localhost/')
  const errors = await page.evaluate(async () => {
    const { encodeMaterialMips, materialMipmaps } = await import('/TextureFiltering.js')
    const device = await (await navigator.gpu.requestAdapter()).requestDevice()
    device.pushErrorScope('validation')
    const errors = []
    for (const [width, height] of [[64, 32], [37, 21], [1, 13]]) {
      for (const slot of [0, 2]) {
        const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i * 31 + (i >> 3)) & 255)
        const levels = materialMipmaps({ width, height, pixels }, slot)
        const texture = device.createTexture({
          size: [width, height], mipLevelCount: levels.length,
          format: slot ? 'rgba8unorm' : 'rgba8unorm-srgb',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
        })
        device.queue.writeTexture({ texture }, pixels, { bytesPerRow: width * 4 }, [width, height])
        const encoder = device.createCommandEncoder()
        encodeMaterialMips(device, encoder, texture)
        const buffers = levels.slice(1).map((level, i) => {
          const buffer = device.createBuffer({
            size: level.height * 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          })
          encoder.copyTextureToBuffer({ texture, mipLevel: i + 1 }, { buffer, bytesPerRow: 256 },
            [level.width, level.height])
          return buffer
        })
        device.queue.submit([encoder.finish()])
        for (const [i, buffer] of buffers.entries()) {
          await buffer.mapAsync(GPUMapMode.READ)
          const gpu = new Uint8Array(buffer.getMappedRange())
          const level = levels[i + 1]
          let max = 0
          level.pixels.forEach((v, j) => {
            const row = 4 * level.width
            max = Math.max(max, Math.abs(v - gpu[Math.floor(j / row) * 256 + j % row]))
          })
          errors.push(max)
          buffer.destroy()
        }
        texture.destroy()
      }
    }
    const error = await device.popErrorScope()
    device.destroy()
    if (error) throw Error(error.message)
    return errors
  })
  console.log('Maximum byte delta by level:', errors)
  assert(Math.max(...errors) <= 3)
} finally {
  await browser.close()
}

// node --test tests/ktx2.mjs
// NOVA_TEST_WEBGPU=1 NOVA_KTX2_FILE=optional.ktx2 node --test tests/ktx2.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { compressedMaterial } from '../web/src/CompressedMaterials.js'
import { decodeKTX2 } from '../web/src/BasisDecoder.js'
import { transcodeKTX2 } from '../web/src/GLTF.js'

const formats = {
  rgba8unorm: null,
  'bc7-rgba-unorm': 'texture-compression-bc',
  'etc2-rgba8unorm': 'texture-compression-etc2',
  'astc-4x4-unorm': 'texture-compression-astc',
}

// Original 4x4 UASTC fixture. Each mip uses a distinct solid-color block
// (mode 8, five-bit code 0x17) to expose skipped, flipped or reordered levels.
function fixture() {
  const data = new Uint8Array(256)
  data.set([0xab, 75, 84, 88, 32, 50, 48, 0xbb, 13, 10, 26, 10])
  const view = new DataView(data.buffer)
  const put = (at, n) => view.setUint32(at, n, true)
  ;[1, 4, 4, 0, 0, 1, 3, 0, 152, 44].forEach((n, i) => put(16 + i * 4, n))
  // KHR_DF_MODEL_UASTC, 4x4, linear, RGBA.
  ;[44, 0, 0x280002, 0x101a6, 0x303, 16, 0, 0x037f0000, 0, 0, 0xffffffff].forEach((n, i) =>
    put(152 + i * 4, n),
  )
  for (let mip = 0; mip < 3; ++mip) {
    const at = 80 + mip * 24,
      offset = 240 - mip * 16
    put(at, offset)
    put(at + 8, 16)
    put(at + 16, 16)
    view.setBigUint64(offset, (BigInt(0x80102030 + mip) << 5n) | 0x17n, true)
  }
  return data
}

test('transcode all KTX2 levels, preserving unassociated RGBA and logical sub-block sizes', async () => {
  const bytes = fixture()
  const image = await decodeKTX2(bytes, 64)
  assert.equal(image.pixels.length, 64)
  const { levels } = await transcodeKTX2(bytes.buffer)
  assert.deepEqual(image.pixels, levels[0].data)
  for (const [i, level] of levels.entries())
    assert.deepEqual([...level.data.slice(0, 4)], [48 + i, 32, 16, 128])
  for (const format of Object.keys(formats)) {
    const rgba = format === 'rgba8unorm',
      maxBytes = rgba ? 84 : 48
    const texture = await transcodeKTX2(bytes, { format, maxBytes })
    assert.equal(texture.format, format)
    assert.equal(texture.levels.length, 3)
    for (const [i, level] of texture.levels.entries()) {
      const w = 4 >> i
      assert.equal(level.width, w)
      assert.equal(level.height, w)
      assert.equal(level.bytesPerRow, rgba ? w * 4 : 16)
      assert.equal(level.data.byteLength, rgba ? 4 * w * w : 16)
    }
    await assert.rejects(transcodeKTX2(bytes, { format, maxBytes: maxBytes - 1 }), /budget/)
  }
})

test('reject unsupported targets and inconsistent KTX2 level ranges before allocating', async () => {
  const bytes = fixture()
  await assert.rejects(transcodeKTX2(bytes, { format: 'bc1-rgba-unorm' }), /Unsupported/)
  await assert.rejects(transcodeKTX2(bytes.subarray(0, 255)), /range/)
  bytes[80 + 2 * 24 + 16] = 17
  await assert.rejects(transcodeKTX2(bytes), /level size/)
  bytes[80 + 2 * 24 + 4] = 255
  await assert.rejects(transcodeKTX2(bytes), /range/)
})

// Verify the actual GPU copy path without depending on scene, lighting or AA.
test(
  'Chrome WebGPU writes and reads back every enabled KTX2 target',
  { skip: process.env.NOVA_TEST_WEBGPU !== '1' },
  async (t) => {
    const { chromium } = await import('playwright')
    const browser = await chromium.launch({ channel: 'chrome', headless: true })
    try {
      const page = await browser.newPage()
      const sample = process.env.NOVA_KTX2_FILE
        ? await readFile(process.env.NOVA_KTX2_FILE)
        : fixture()
      // An intercepted localhost origin supplies only these files. No listening socket.
      const resources = new Map([
        ['/index.html', ['text/html', '<title>KTX2 WebGPU check</title>']],
        ['/texture.ktx2', ['image/ktx2', Buffer.from(sample)]],
      ])
      for (const name of [
        'BasisDecoder.js',
        'basis/basis_transcoder.js',
        'basis/basis_transcoder.wasm',
      ])
        resources.set('/' + name, [
          name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
          await readFile(new URL('../web/src/' + name, import.meta.url)),
        ])
      await page.route('http://localhost/**', (route) => {
        const file = resources.get(new URL(route.request().url()).pathname)
        return file ? route.fulfill({ contentType: file[0], body: file[1] }) : route.abort()
      })
      await page.goto('http://localhost/index.html')
      const report = await page.evaluate(async (formats) => {
        const { transcodeKTX2 } = await import('/BasisDecoder.js')
        const bytes = await (await fetch('/texture.ktx2')).arrayBuffer()
        const adapter = await navigator.gpu?.requestAdapter()
        if (!adapter) throw Error('No WebGPU adapter')
        const features = Object.values(formats).filter((f) => f && adapter.features.has(f))
        const device = await adapter.requestDevice({ requiredFeatures: features })
        const verified = {}
        try {
          for (const [format, feature] of Object.entries(formats)) {
            if (feature && !device.features.has(feature)) continue
            const { width, height, levels } = await transcodeKTX2(bytes, { format })
            const align = (n, a) => Math.ceil(n / a) * a
            const block = feature ? 4 : 1
            device.pushErrorScope('validation')
            const texture = device.createTexture({
              format,
              size: [width, height],
              mipLevelCount: levels.length,
              usage:
                GPUTextureUsage.COPY_SRC |
                GPUTextureUsage.COPY_DST |
                GPUTextureUsage.TEXTURE_BINDING,
            })
            for (const [mipLevel, level] of levels.entries()) {
              const { bytesPerRow, data } = level
              const size = [align(level.width, block), align(level.height, block)]
              const stride = align(bytesPerRow, 256)
              const buffer = device.createBuffer({
                size: stride * (size[1] / block),
                usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
              })
              device.queue.writeTexture({ texture, mipLevel }, data, { bytesPerRow }, size)
              const encoder = device.createCommandEncoder()
              encoder.copyTextureToBuffer(
                { texture, mipLevel },
                { buffer, bytesPerRow: stride },
                size,
              )
              device.queue.submit([encoder.finish()])
              await buffer.mapAsync(GPUMapMode.READ)
              const result = new Uint8Array(buffer.getMappedRange())
              for (let i = 0; i < data.length; ++i)
                if (result[Math.floor(i / bytesPerRow) * stride + (i % bytesPerRow)] !== data[i])
                  throw Error([format, 'readback mismatch at mip', mipLevel, 'byte', i].join(' '))
              buffer.unmap()
              buffer.destroy()
            }
            texture.destroy()
            const error = await device.popErrorScope()
            if (error) throw Error(error.message)
            verified[format] = levels.length
          }
          return { vendor: adapter.info.vendor, architecture: adapter.info.architecture, verified }
        } finally {
          device.destroy()
        }
      }, formats)
      assert.ok(report.verified.rgba8unorm)
      t.diagnostic(JSON.stringify({ chrome: browser.version(), ...report }))
    } finally {
      await browser.close()
    }
  },
)

test('material uploads use padded 4x4 mip extents and apply sRGB only to color maps', async () => {
  const ktx2 = fixture()
  const image = { ...await decodeKTX2(ktx2), ktx2 }
  for (const [format, feature] of Object.entries(formats)) {
    if (!feature || format.startsWith('etc2')) continue
    for (const slot of [0, 1, 2, 3, 4]) {
      const result = await compressedMaterial({ features: new Set([feature]) }, image, slot)
      assert.equal(result.format, format + (slot === 0 || slot === 4 ? '-srgb' : ''))
      assert.equal(result.levels.length, 3)
      for (const mip of result.levels) {
        assert.deepEqual([mip.width, mip.height, mip.bytesPerRow, mip.pixels.byteLength], [4, 4, 16, 16])
      }
    }
  }
})

import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
const base = process.env.NOVA_TEST_URL || 'http://127.0.0.1:5280'
const source = '/@fs' + fileURLToPath(new URL('../../web/src/Nova.js', import.meta.url))
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu'],
})
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 240 } })
  await page.route('**/startup-aa-switch', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<canvas style="width:320px;height:240px"></canvas>',
    }),
  )
  await page.route('**/red.glb', (route) =>
    route.fulfill({
      path: fileURLToPath(new URL('../../assets/SceneSample/Red.glb', import.meta.url)),
    }),
  )
  await page.goto(base + '/startup-aa-switch')
  const shadows = []
  page.on('request', request => {
    const name = new URL(request.url()).pathname.split('/').pop()
    if (['model-raster-shadow.json', 'model-hybrid-shadow.json'].includes(name)) shadows.push(name)
  })
  const records = await page.evaluate(async (source) => {
    const { createRenderer } = await import(source)
    const r = await createRenderer({ canvas: document.querySelector('canvas') })
    r.setContinuousRendering(false)
    let builds = 0
    const entries = []
    const original = GPUDevice.prototype.createRenderPipelineAsync
    GPUDevice.prototype.createRenderPipelineAsync = function (...args) {
      builds++
      entries.push(args[0].fragment?.entryPoint)
      return original.apply(this, args)
    }
    r.setAntiAliasing({ method: 'smaa' })
    await r.setScene([{ id: 'red', url: '/red.glb' }], [{ id: 'box', assetId: 'red' }])
    if (builds) throw Error('Scene setup compiled an unused pipeline')
    const rows = []
    const draw = async (name) => {
      const before = builds
      if ((await r.drawFrame()) !== 'rendered') throw Error('Frame skipped: ' + name)
      rows.push([name, builds - before])
    }
    for (const method of ['smaa', 'fxaa', 'msaa', 'ssaa', 'taa', 'smaa']) {
      r.setAntiAliasing({ method })
      await draw(method)
    }
    if (entries.includes('DeferredPSMain')) throw Error('Forward preview compiled deferred lighting')
    // Replacing the model view must share in-flight grid pipelines with the preview.
    r.setViewportGrid({ enabled: true })
    await r.setScene([{ id: 'other', url: '/red.glb' }], [{ id: 'box', assetId: 'other' }])
    await draw('grid')
    r.setRasterSettings({ pipeline: 'deferred' })
    await draw('deferred')
    for (const entry of ['GBufferPSMain', 'DeferredPSMain'])
      if (entries.filter((name) => name === entry).length !== 1) throw Error('Unexpected builds for ' + entry)
    r.setLighting('pbr')
    r.setShadows({enabled: true, samples: 1, halfResolution: true})
    await draw('raster-half')
    r.setRenderMode('hybrid')
    await draw('hybrid')
    r.setHybrid({
      halfResolutionShadows: true,
      sparseShadowFallback: true,
      shadowTemporalReconstruction: true,
      ambientOcclusion: true,
      halfResolutionAO: true,
      reflections: true,
      halfResolutionReflections: true,
    })
    await draw('hybrid-effects')
    await draw('hybrid-effects-repeat')
    r.setRenderMode('raster')
    await draw('raster-half-repeat')
    r.setShadows({enabled: false, halfResolution: false})
    r.setRasterSettings({ pipeline: 'forward' })
    r.setViewportGrid({ enabled: false })
    await draw('forward-repeat')
    r.setAntiAliasing({ method: 'off' })
    await draw('direct')
    await draw('direct-repeat')
    r.dispose()
    return rows
  }, source)
  assert.deepEqual(shadows, ['model-raster-shadow.json', 'model-hybrid-shadow.json'])
  assert.equal(records.find((x) => x[0] === 'raster-half-repeat')[1], 0)
  assert.equal(records.find((x) => x[0] === 'hybrid-effects-repeat')[1], 0)
  assert.equal(records.find((x) => x[0] === 'forward-repeat')[1], 0)
  assert.equal(records.find((x) => x[0] === 'direct')[1], 1)
  assert.equal(records.find((x) => x[0] === 'direct-repeat')[1], 0)
  assert.equal(records.filter((x) => x[0] === 'smaa').at(-1)[1], 0)
  console.log(JSON.stringify(records))
} finally {
  await browser.close()
}

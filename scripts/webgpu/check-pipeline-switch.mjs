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
    const built = new WeakMap()
    let builds = 0
    const entries = []
    const original = GPUDevice.prototype.createRenderPipelineAsync
    GPUDevice.prototype.createRenderPipelineAsync = function (...args) {
      builds++
      entries.push(args[0].fragment?.entryPoint)
      const pass = { entry: args[0].fragment?.entryPoint, index: builds }
      return original.apply(this, args).then((pipeline) => {
        // SMAA fullscreen passes also use PSMain, but do not write depth.
        if (pass.entry !== 'PSMain' || args[0].depthStencil?.depthWriteEnabled)
          built.set(pipeline, pass)
        return pipeline
      })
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
    const requestsFor = (file) => performance.getEntriesByType('resource')
      .filter(({ name }) => name.endsWith('/' + file)).length
    if (requestsFor('model-no-sheen.json')) throw Error('Unused direct shader fetched for AA')
    r.setAntiAliasing({ method: 'off' })
    await draw('direct')
    await draw('direct-repeat')
    r.dispose()
    // A new device must build its own pipelines, even for identical shader URLs.
    const preview = await createRenderer({ canvas: document.querySelector('canvas') })
    preview.setContinuousRendering(false)
    preview.setAntiAliasing({ method: 'smaa' })
    const before = builds
    const sources = ['model-aa-no-sheen', 'model-gbuffer', 'model-deferred-raster-no-sheen', 'model-oit-no-sheen']
      .map((name) => name + '.json')
    const previousRequests = sources.map(requestsFor)
    const options = { deferred: true, transparency: true }
    await Promise.all([
      preview.prepareRasterPipelines(options),
      preview.prepareRasterPipelines(options),
      preview.setScene([{ id: 'red', url: '/red.glb' }], [{ id: 'box', assetId: 'red' }]),
    ])
    if (builds - before !== 12) throw Error('Expected one build for each SMAA and model pass')
    const warmed = builds
    if (await preview.drawFrame() !== 'rendered') throw Error('Missing forward preview')
    await preview.setMaterial(0, { ...preview.getMaterials('red')[0], lighting: 'ToonSurface' }, 'red')
    // Light count changes move the toon records. Neither the instance
    // prefix nor its BVH may be reallocated or uploaded a second time.
    const write = GPUQueue.prototype.writeBuffer
    const updates = []
    GPUQueue.prototype.writeBuffer = function (buffer, offset, data, ...rest) {
      if (buffer.label === 'Nova instances and raster settings')
        updates.push({ buffer, offset, bytes: data.byteLength, data })
      return write.call(this, buffer, offset, data, ...rest)
    }
    try {
      let storage
      for (const count of [1, 16, 0]) {
        updates.length = 0
        preview.setLights(Array.from({ length: count }, (_, i) => ({ id: String(i) })))
        if (await preview.drawFrame() !== 'rendered') throw Error('Light update failed')
        const globals = updates.find((u) => u.offset === 384)
        if (!globals || globals.data[45] !== count) throw Error('Incorrect active light count')
        storage ??= globals.buffer
        const lightStart = globals.data[46] * 192
        if (lightStart <= 576 || updates.some((u) =>
          u.buffer !== storage || (u.offset < lightStart && u.offset !== 384)))
          throw Error('Light-only edit rewrote scene geometry')
        if (!updates.some((u) => u.offset === lightStart + count * 192 && u.bytes === 192 && u.data[43] === 2))
          throw Error('Missing toon record after lights')
      }
    } finally {
      GPUQueue.prototype.writeBuffer = write
    }
    preview.setViewportGrid({ enabled: true })
    await preview.setMaterial(0, {
      ...preview.getMaterials('red')[0], alphaMode: 'BLEND', baseColor: [1, 0, 0, 0.75],
    }, 'red')
    if (await preview.drawFrame() !== 'rendered') throw Error('Missing transparent grid frame')
    if (builds !== warmed) throw Error('Repeated a precompiled raster pipeline')
    for (const [index, file] of sources.entries())
      if (requestsFor(file) !== previousRequests[index] + 1)
        throw Error('Expected one shared request for ' + file)
    // Check the pipeline bound by the draw, not just the number of builds.
    // Returning to directional lighting must reuse the prewarmed passes.
    const bindPipeline = GPURenderPassEncoder.prototype.setPipeline
    const selected = new Map()
    GPURenderPassEncoder.prototype.setPipeline = function (pipeline) {
      const pass = built.get(pipeline)
      if (pass) selected.set(pass.entry, pass.index)
      return bindPipeline.call(this, pipeline)
    }
    const checkLights = async (type, expected) => {
      const local = type !== 'directional' && type !== 'disabled'
      preview.setLights([
        { id: 'sun' },
        {
          id: 'lamp', type: type === 'disabled' ? 'point' : type,
          position: [0, 2, 2], direction: [0, -1, -1], enabled: type !== 'disabled',
        },
      ])
      selected.clear()
      if (await preview.drawFrame() !== 'rendered') throw Error('Missing frame for ' + type)
      for (const entry of expected) {
        if (!selected.has(entry) || (selected.get(entry) > warmed) !== local)
          throw Error('Wrong ' + entry + ' variant for ' + type)
      }
    }
    try {
      for (const type of ['point', 'spot', 'rectangle', 'directional', 'disabled'])
        await checkLights(type, ['DeferredPSMain', 'OITPSMain'])
      if (builds !== warmed + 2) throw Error('Unexpected deferred or OIT variant rebuild')
      preview.setViewportGrid({ enabled: false })
      await preview.setMaterial(0, { ...preview.getMaterials('red')[0], alphaMode: 'OPAQUE' }, 'red')
      for (const type of ['point', 'disabled', 'rectangle']) await checkLights(type, ['PSMain'])
      if (builds !== warmed + 3) throw Error('Unexpected forward variant rebuild')
    } finally {
      GPURenderPassEncoder.prototype.setPipeline = bindPipeline
    }
    // A failed optional variant must be evicted, without evicting unrelated programs.
    let rejectOnce = true
    const build = GPUDevice.prototype.createRenderPipelineAsync
    GPUDevice.prototype.createRenderPipelineAsync = function (desc) {
      if (rejectOnce && desc.fragment.entryPoint === 'DeferredPSMain') {
        rejectOnce = false
        return Promise.reject(Error('test rejection'))
      }
      return build.call(this, desc)
    }
    const sheen = { forward: false, deferred: true, sheen: true }
    const rejected = await preview.prepareRasterPipelines(sheen).then(() => false, () => true)
    if (!rejected || rejectOnce) throw Error('Sheen must select a distinct deferred pipeline')
    await preview.prepareRasterPipelines(sheen)
    if (builds !== warmed + 4) throw Error('Pipeline retry rebuilt unrelated passes')
    preview.dispose()
    GPUDevice.prototype.createRenderPipelineAsync = original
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

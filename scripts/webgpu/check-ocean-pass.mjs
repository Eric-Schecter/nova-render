// Offscreen integration: a host application owns the device, encoder, ModelView,
// color/depth textures, MSAA resolve and submission. No Renderer or canvas.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const env = process.env
const sdk = env.NOVA_OCEAN_SDK
const src = resolve(sdk || 'web', 'src')
const shaders = resolve(
  sdk ? join(sdk, 'assets') : env.NOVA_OCEAN_SHADERS || 'docs/public/generated',
)
const ship = resolve(env.NOVA_OCEAN_SHIP || 'docs/public/ocean/Mariner.glb')
const browser = await chromium.launch({
  channel: 'chrome',
  headless: env.NOVA_OCEAN_HEADED !== '1',
  args: env.NOVA_OCEAN_UNSAFE === '1' ? ['--enable-unsafe-webgpu'] : [],
})
try {
  const failures = []
  const page = await browser.newPage()
  page.on('pageerror', (e) => failures.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') failures.push(m.text())
  })
  const host = 'http://127.0.0.1/'
  await page.context().route('**/*', async (route) => {
    const url = route.request().url()
    if (url === host)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Ocean pass</title><link rel="icon" href="data:,">',
      })
    const path = new URL(url).pathname
    let file = path === '/ship.glb' ? ship : null
    if (/^\/src\/[\w-]+\.js$/.test(path)) file = join(src, path.slice(5))
    if (/^\/assets\/[\w-]+\.(json|bin)$/.test(path)) file = join(shaders, path.slice(8))
    if (!url.startsWith(host) || !file || !existsSync(file)) {
      failures.push('Unexpected or missing file: ' + url)
      return route.fulfill({ status: 404 })
    }
    return route.fulfill({ path: file })
  })
  await page.goto(host)
  const result = await page.evaluate(async (bundled) => {
    const { createModelView, createOceanPass, cameraFromOrbit } = await import('/src/Nova.js')
    const { SceneData } = await import('/src/SceneData.js')
    const { defaultEnvironment } = await import('/src/EnvironmentData.js')
    const { canUseDeferred, deferredLimits, defaultRasterSettings } = await import(
      '/src/RasterPipeline.js'
    )
    function check(ok, reason) {
      if (!ok) throw Error(reason)
    }
    const adapter = await navigator.gpu.requestAdapter()
    check(adapter, 'No WebGPU adapter')
    const device = await adapter.requestDevice({
      requiredLimits: canUseDeferred(adapter.limits) ? deferredLimits : {},
    })
    const errors = []
    device.addEventListener('uncapturederror', (e) => errors.push(e.error.message))
    device.pushErrorScope('validation')
    GPUAdapter.prototype.requestDevice = () => {
      throw Error('Unexpected second GPUDevice')
    }
    const scene = new SceneData()
    const data = await scene.update(
      [{ id: 'ship', url: '/ship.glb', sourceSpace: true }],
      [{ id: 'ship', assetId: 'ship' }],
    )
    const assets = {}
    if (bundled) {
      for (const name of ['model-aa-no-sheen', 'ocean'])
        assets[name] = await (await fetch('/assets/' + name + '.json')).json()
      window.fetch = (url) => {
        throw Error('Unexpected runtime asset request: ' + url)
      }
    }
    const model = await createModelView(device, null, null, '/assets/model.json', data.model, {
      shaderAssets: assets,
      deferVertexUpload: bundled,
    })
    if (bundled) device.queue.writeBuffer(model.vertexBuffer, 0, data.model.vertices)
    model.setInstances(data.instances, data.draws, data.shadowRecords)
    const camera = {
      ...cameraFromOrbit({ yaw: 35, pitch: 5, distance: 43, target: [0, 7, 0] }),
      verticalFov: 38,
      nearPlane: 0.08,
      farPlane: 3200,
    }
    const light = { direction: [-0.46, 0.74, 0.52], color: [1, 0.91, 0.75], intensity: 4.4 }
    const environment = defaultEnvironment()
    const ocean = createOceanPass(device, { shaderDirectory: '/assets/', shader: assets.ocean })
    check(
      !ocean.enabled && ocean.getOceanCapabilities().sampleCounts.includes(4),
      'Initial pass state',
    )
    ocean.setOcean({ quality: 'low', seed: 38, seaLevel: 0.4 })
    ocean.setOceanTime(2.375)
    const height = ocean.sampleOcean(0, 1).height
    const copy = ocean.getOceanSettings()
    copy.deepColor[0] = 45
    check(ocean.getOceanSettings().deepColor[0] !== 45, 'Settings alias')
    const submit = device.queue.submit.bind(device.queue)
    device.queue.submit = () => {
      throw Error('Submission belongs to the host')
    }
    const usage = GPUTextureUsage
    const reports = []
    for (const count of [1, 4]) {
      const width = count === 1 ? 384 : 512,
        heightPx = count === 1 ? 256 : 288
      const size = [width, heightPx],
        bytesPerRow = width * 8
      const attachment = usage.RENDER_ATTACHMENT
      const texture = (format, usage, sampleCount = 1) =>
        device.createTexture({ size, format, usage, sampleCount })
      const color = texture(
        'rgba16float',
        count === 1 ? attachment | usage.COPY_SRC : attachment,
        count,
      )
      const resolveTarget =
        count === 1 ? undefined : texture('rgba16float', attachment | usage.COPY_SRC)
      const depth = texture('depth32float', attachment | usage.TEXTURE_BINDING, count)
      const copyDepth =
        count === 1 ? texture('depth32float', attachment | usage.COPY_SRC) : undefined
      const depthSource =
        count === 1 ? texture('depth32float', usage.COPY_DST | usage.TEXTURE_BINDING) : undefined
      const renderOnly = count === 1 ? texture('depth32float', attachment) : undefined
      const read = device.createBuffer({
        size: bytesPerRow * heightPx,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      })
      async function draw(mode) {
        await model.prepareAA(
          camera,
          width,
          heightPx,
          'pbr',
          light,
          environment,
          0,
          { enabled: true },
          defaultRasterSettings(),
          false,
          [{ program: -1, ms: count === 4 }],
        )
        const target =
          mode === 'copy' || mode === 'save' ? copyDepth : mode === 'external' ? renderOnly : depth
        const frame = {
          color,
          resolveTarget,
          depth: target,
          model,
          camera,
          light,
          environment,
          shadows: { enabled: true },
          sky: false,
        }
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: color.createView(),
              resolveTarget: resolveTarget?.createView(),
              clearValue: [0, 0, 0, 0],
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
          depthStencilAttachment: {
            view: target.createView(),
            depthClearValue: 1,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        model.drawAA(pass, false, count, environment, -1)
        pass.end()
        if (mode === 'save')
          encoder.copyTextureToTexture({ texture: copyDepth }, { texture: depthSource }, size)
        if (mode === 'external') await ocean.render(encoder, { ...frame, depthSource })
        else if (mode !== 'disposed') {
          const stages = []
          await ocean.prepare(frame)
          ocean.encode(encoder, (label) => {
            stages.push(label)
          })
          const expected = ocean.enabled
            ? mode === 'vessel'
              ? 'ocean shadow,ocean reflection,ocean depth,ocean surface'
              : mode === 'copy'
                ? 'ocean shadow,ocean surface'
                : 'ocean shadow,ocean depth,ocean surface'
            : ''
          check(stages.join(',') === expected, 'Unexpected stages for ' + mode + ': ' + stages)
        }
        model.finishAA()
        encoder.copyTextureToBuffer(
          { texture: resolveTarget ?? color },
          { buffer: read, bytesPerRow },
          size,
        )
        submit([encoder.finish()])
        await read.mapAsync(GPUMapMode.READ)
        const image = new Uint16Array(read.getMappedRange()).slice()
        read.unmap()
        return image
      }
      const baseline = await draw(count === 1 ? 'save' : 'disabled')
      ocean.setOcean({ enabled: true })
      check(
        ocean.getOceanSettings().seed === 38 &&
          ocean.sampleOceanBatch([[0, 1]])[0].height === height,
        'State lost on enable',
      )
      const water = await draw('sample')
      let shipPixels = 0,
        waterPixels = 0,
        submergedPixels = 0
      for (let i = 0; i < water.length; i += 4) {
        const same =
          water[i] === baseline[i] &&
          water[i + 1] === baseline[i + 1] &&
          water[i + 2] === baseline[i + 2]
        if (baseline[i + 3]) {
          if (same) shipPixels++
          else submergedPixels++
        } else if (!same) waterPixels++
      }
      check(
        shipPixels > 100 && waterPixels > width * heightPx * 0.1 && submergedPixels > 0,
        'Invalid ship/depth coverage: ' +
          JSON.stringify({ count, shipPixels, waterPixels, submergedPixels }),
      )
      if (count === 1)
        for (const mode of ['copy', 'external']) {
          const image = await draw(mode)
          check(
            image.every((x, i) => x === water[i]),
            mode + ' and sampleable depth differ',
          )
        }
      ocean.setOceanVessel({
        world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.4, 0, 1],
        length: 21,
        beam: 5.7,
        speed: 4,
      })
      ocean.setOceanDisturbances([{ position: [1, 4], radius: 1, strength: 1 }])
      const vessel = await draw('vessel')
      check(
        vessel.some((x, i) => x !== water[i]),
        'Missing standalone interactions',
      )
      if (count === 1) {
        const external = await draw('external')
        check(
          external.every((x, i) => x === vessel[i]),
          'Vessel depth snapshot mismatch',
        )
      }
      ocean.setOceanVessel(null)
      ocean.setOceanDisturbances([])
      check(
        (await draw('sample')).every((x, i) => x === water[i]),
        'Stale vessel effects',
      )
      ocean.setOcean({ enabled: false })
      check(
        (await draw('disabled')).every((x, i) => x === baseline[i]),
        'Disabling ocean changed the host model',
      )
      if (count === 4) {
        ocean.setOcean({ enabled: true })
        check(
          (await draw('sample')).every((x, i) => x === water[i]),
          'Recreated ocean changed',
        )
        ocean.dispose()
        ocean.dispose()
        check(
          (await draw('disposed')).every((x, i) => x === baseline[i]),
          'Pass destroyed host resources',
        )
      }
      for (const r of [color, resolveTarget, depth, copyDepth, depthSource, renderOnly, read])
        r?.destroy()
      reports.push({ count, size, shipPixels, waterPixels, submergedPixels })
    }
    const validation = await device.popErrorScope()
    if (validation) errors.push(validation.message)
    model.dispose()
    scene.dispose()
    device.destroy()
    check(!errors.length, errors.join('\n'))
    return reports
  }, process.argv.includes('--bundled'))
  assert.deepEqual(failures, [])
  console.log('PASS standalone ocean pass', result)
} finally {
  await browser.close()
}

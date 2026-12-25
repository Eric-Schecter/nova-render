// Run after npm run shaders:webgpu or point NOVA_OCEAN_SDK at an installed
// @nova/render-web directory. Assets are served by a static route allowlist.
// Run from the repo root. NOVA_OCEAN_FRAMES controls samples per mode.
// NOVA_OCEAN_RECEIVER_ONLY=1 disables model self-shadow rays during the
// benchmark but keeps the hull shadow on water. NOVA_OCEAN_MOVING=1 fits a
// five-point pose and updates the ship instance every frame, including 'off'.
// NOVA_OCEAN_HEADED=1 opts into a visible window. Drivers and GPU process
// memory counters include unrelated work, so avoid other active GPU apps.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cpus, platform, release, totalmem } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { decode } from './Screenshot.mjs'

const env = process.env
const sdk = env.NOVA_OCEAN_SDK
const src = resolve(sdk || 'web', 'src')
const shaders = resolve(
  sdk ? join(sdk, 'assets') : env.NOVA_OCEAN_SHADERS || 'docs/public/generated',
)
const ship = resolve(env.NOVA_OCEAN_SHIP || 'docs/public/ocean/Mariner.glb')
const environment = resolve(env.NOVA_OCEAN_ENV || 'assets/Environment/venice_sunset.nenv')
const output = resolve(env.NOVA_OCEAN_OUTPUT || 'build/validation/ocean')
const frames = Number(env.NOVA_OCEAN_FRAMES || 32)
const receiverOnly = env.NOVA_OCEAN_RECEIVER_ONLY === '1'
const moving = env.NOVA_OCEAN_MOVING === '1'
assert(Number.isInteger(frames) && frames >= 4)
for (const path of [ship, join(src, 'Nova.js'), join(shaders, 'model-aa-no-sheen.json')])
  assert(existsSync(path), 'Missing input: ' + path)
mkdirSync(output, { recursive: true })
const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8'))
const checksum = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const write = (name, value) =>
  writeFileSync(join(output, name + '.json'), JSON.stringify(value, null, 2) + '\n')
const quantile = (values, q) => {
  if (!values.length) return null
  return values.slice().sort((a, b) => a - b)[Math.ceil(values.length * q) - 1]
}
const summary = (values) => ({ p50: quantile(values, 0.5), p95: quantile(values, 0.95) })
const qualities = ['low', 'medium', 'high', 'ultra']
const viewport = { width: 1920, height: 1080 }
const options = {
  channel: 'chrome',
  headless: env.NOVA_OCEAN_HEADED !== '1',
  args: env.NOVA_OCEAN_UNSAFE === '1' ? ['--enable-unsafe-webgpu'] : [],
}
const browser = await chromium.launch(options)
try {
  const failures = []
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
  page.on('pageerror', (e) => failures.push(e.message))
  page.on('console', (message) => {
    if (message.type() === 'error') failures.push(message.text())
  })
  const host = 'http://127.0.0.1/'
  const files = new Map([
    ['/ship.glb', ship],
    ['/environment.bin', environment],
  ])
  await page.context().route('**/*', async (route) => {
    const url = route.request().url()
    if (url === host)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset=utf-8><title>Ocean QA</title><link rel="icon" href="data:,"><body style="margin:0"><canvas style="display:block;width:100vw;height:100vh"></canvas>',
      })
    const path = new URL(url).pathname
    let file = files.get(path)
    if (/^\/src\/[\w-]+\.js$/.test(path)) file = join(src, path.slice(5))
    if (/^\/assets\/[\w-]+\.(json|bin)$/.test(path)) file = join(shaders, path.slice(8))
    if (!url.startsWith(host) || !file || !existsSync(file)) {
      failures.push('Non-static or unavailable request: ' + url)
      return route.fulfill({ status: 404 })
    }
    return route.fulfill({ path: file })
  })
  await page.goto(host)
  const result = {
    platform: platform(),
    os: release(),
    cpu: cpus()[0]?.model,
    ramBytes: totalmem(),
    browser: browser.version(),
    ...options,
    viewport,
    frames,
    receiverOnly,
    moving,
    sdk: sdk ? readJSON(join(sdk, 'package.json')).version : 'source',
    ship: ship.split(/[\\/]/).pop(),
    shipSha256: checksum(ship),
    oceanShaderSha256: checksum(join(shaders, 'ocean.json')),
    memoryScope:
      'Live GPUBuffer.size + GPUTexture texel payloads, including mips and MSAA. Driver padding, pipelines, presentation images and internal allocations are excluded.',
    streams: {},
    fpsScope:
      'Animation loop using requestAnimationFrame without timestamp queries. Does not measure physical monitor presentation.',
    timingScope:
      'Timestamp queries. oceanSpanMs measures completion progress including inter-pass gaps. Raw stage times on tile GPUs can overlap.',
    driverMemory: {},
    timing: {},
    fps: {},
    hdrEnvironment: existsSync(environment),
    capture: 'GPU canvas readback outside the benchmark',
  }
  // The OS counters complement per-resource accounting. macOS reports the entire
  // GPU, so do not attribute the system-wide delta to this tab.
  const driverSample = async () => {
    try {
      if (platform() === 'darwin') {
        const dump = execFileSync('/usr/sbin/ioreg', ['-l', '-w0', '-r', '-c', 'IOGPU'], {
          encoding: 'utf8',
        })
        const match = dump.match(/"In use system memory"\s*=\s*(\d+)/)
        if (match) return { scope: 'macOS IOGPU system-wide', inUseBytes: Number(match[1]) }
      }
      if (platform() === 'win32') {
        const cdp = await browser.newBrowserCDPSession()
        const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
        await cdp.detach()
        const pid = processInfo.find((p) => p.type.toLowerCase() === 'gpu')?.id
        if (!Number.isSafeInteger(pid)) return null
        const script =
          'Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory | Where-Object { $_.Name -like "pid_' +
          pid +
          '_*" } | Select-Object Name,DedicatedUsage,SharedUsage | ConvertTo-Json -Compress'
        const rows = JSON.parse(
          execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
            encoding: 'utf8',
            timeout: 10000,
          }),
        )
        return { scope: 'Chrome GPU process, all tabs', pid, rows: [rows].flat() }
      }
    } catch {
      /* Optional driver counters may be inaccessible. */
    }
    return null
  }
  const cdp = await browser.newBrowserCDPSession()
  const { gpu } = await cdp.send('SystemInfo.getInfo')
  result.adapters = gpu.devices
  result.webgpuStatus = gpu.featureStatus.webgpu
  await cdp.detach()
  console.log(
    'System',
    result.platform,
    result.cpu,
    result.browser,
    result.adapters,
    result.webgpuStatus,
  )
  await page.evaluate(async () => {
    const { createRenderer, createOceanPass, cameraFromOrbit } = await import('/src/Nova.js')
    const canvas = document.querySelector('canvas')
    const shaderDirectory = '/assets/'
    const check = (ok, message) => {
      if (!ok) throw Error(message)
    }
    const errors = []
    const devices = []
    check(navigator.gpu, 'WebGPU unavailable in Chrome')
    const adapters = []
    const select = GPU.prototype.requestAdapter
    GPU.prototype.requestAdapter = async function (options) {
      const adapter = await select.call(this, options)
      check(adapter, 'No WebGPU adapter available')
      adapters.push(adapter.info)
      return adapter
    }
    const request = GPUAdapter.prototype.requestDevice
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await request.apply(this, args)
      device.addEventListener('uncapturederror', (e) => errors.push(e.error.message))
      devices.push(device)
      return device
    }
    // Keep only numeric counters and weak keys. Holding strong GPU resource
    // references here would itself bias the lifetime test.
    const resources = new WeakMap()
    const totals = { buffers: 0, textures: 0, bufferBytes: 0, textureBytes: 0 }
    const snapshot = () => ({ ...totals, bytes: totals.bufferBytes + totals.textureBytes })
    function textureBytes(t) {
      const format = t.format
      const match = format.match(/^(r|rg|rgba|bgra)(8|16|32)/)
      const stride = match
        ? (match[1].length * Number(match[2])) / 8
        : format === 'depth32float'
          ? 4
          : 0
      check(stride, 'Add storage accounting for format ' + format)
      let total = 0
      for (let i = 0; i < t.mipLevelCount; i++) {
        const layers =
          t.dimension === '3d' ? Math.max(1, t.depthOrArrayLayers >> i) : t.depthOrArrayLayers
        total +=
          Math.max(1, t.width >> i) * Math.max(1, t.height >> i) * layers * stride * t.sampleCount
      }
      return total
    }
    for (const [key, proto, measure] of [
      ['buffer', GPUBuffer.prototype, (b) => b.size],
      ['texture', GPUTexture.prototype, textureBytes],
    ]) {
      const method = key === 'buffer' ? 'createBuffer' : 'createTexture'
      const create = GPUDevice.prototype[method],
        destroy = proto.destroy
      GPUDevice.prototype[method] = function (...args) {
        const resource = create.apply(this, args),
          bytes = measure(resource)
        totals[key + 's']++
        totals[key + 'Bytes'] += bytes
        resources.set(resource, bytes)
        return resource
      }
      proto.destroy = function () {
        if (resources.has(this)) {
          totals[key + 's']--
          totals[key + 'Bytes'] -= resources.get(this)
          resources.delete(this)
        }
        return destroy.call(this)
      }
    }
    let renderer, device
    const camera = {
      ...cameraFromOrbit({
        yaw: (Math.atan2(25, 35) * 180) / Math.PI,
        pitch: (Math.atan2(0.4, Math.hypot(25, 35)) * 180) / Math.PI,
        distance: Math.hypot(25, 0.4, 35),
        target: [0, 7, 0],
      }),
      verticalFov: 38,
      nearPlane: 0.08,
      farPlane: 3200,
    }
    const assets = [{ id: 'ship', url: '/ship.glb', sourceSpace: true }]
    async function setup(timed) {
      const index = devices.length
      renderer = await createRenderer({
        canvas,
        shaderDirectory,
        gpuTiming: timed,
        powerPreference: 'high-performance',
      })
      renderer.setContinuousRendering(false)
      check(!renderer.getOceanSettings().enabled, 'Ocean must be opt-in')
      device = devices[index]
      await renderer.setScene(assets, [{ id: 'ship', assetId: 'ship' }])
      renderer.setViewCamera(camera)
      renderer.setLighting('pbr')
      renderer.setDirectionalLight({
        direction: [-0.46, 0.74, 0.52],
        color: [1, 0.91, 0.75],
        intensity: 4.4,
      })
      renderer.setShadows({ enabled: true, samples: 2 })
      renderer.setAntiAliasing({ method: 'smaa' })
      const info = adapters.at(-1)
      return {
        powerPreference: 'high-performance',
        vendor: info?.vendor,
        architecture: info?.architecture,
        description: info?.description,
        fallback: info?.isFallbackAdapter,
        timing: device.features.has('timestamp-query'),
        camera: renderer.getViewCamera(),
        light: renderer.getDirectionalLight(),
        shadows: renderer.getShadows(),
        aa: renderer.getAntiAliasing(),
        ocean: renderer.getOceanCapabilities(),
      }
    }
    // Keep the hull trajectory independent of quality and measured frame rate.
    // Probe in world coordinates even when only the ship is drawn.
    async function floatShip(t) {
      const x = 2 * Math.sin(t - 2.375)
      const [mid, bow, stern, starboard, port] = renderer
        .sampleOceanBatch([
          [x, 0],
          [x + 6, 0],
          [x - 6, 0],
          [x, 2],
          [x, -2],
        ])
        .map((s) => s.height)
      const pitch = (bow - stern) / 12
      const roll = (starboard - port) / 4
      const y = (2 * mid + bow + stern + starboard + port) / 6
      const unit = (v) => v.map((n) => n / Math.hypot(...v))
      const world = [
        ...unit([1, pitch, 0]),
        0,
        ...unit([-pitch, 1, -roll]),
        0,
        ...unit([-pitch * roll, roll, 1 + pitch * pitch]),
        0,
        x,
        y,
        0,
        1,
      ]
      await renderer.setScene(assets, [{ id: 'ship', assetId: 'ship', world }])
    }
    async function frame(t = 2.375, overlap = false, onSubmitted, animate = false) {
      renderer.setOceanTime(t)
      if (animate) await floatShip(t)
      check((await renderer.drawFrame(onSubmitted, { overlap })) === 'rendered', 'Frame skipped')
      check(!errors.length, errors.join('\n'))
    }
    // The Windows service-session compositor can return black Playwright
    // screenshots. Copy the actual render result before presenting instead.
    // Restore the normal swapchain usage before recording any timings.
    async function capture(animate) {
      const context = canvas.getContext('webgpu')
      const config = context.getConfiguration()
      const { width, height } = canvas
      const bytesPerRow = Math.ceil(width / 64) * 256
      const staging = device.createBuffer({
        size: bytesPerRow * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      })
      try {
        context.configure({ ...config, usage: config.usage | GPUTextureUsage.COPY_SRC })
        await frame(
          animate ? 3 : 2.375,
          false,
          () => {
            const encoder = device.createCommandEncoder()
            encoder.copyTextureToBuffer(
              { texture: context.getCurrentTexture() },
              { buffer: staging, bytesPerRow },
              [width, height],
            )
            device.queue.submit([encoder.finish()])
          },
          animate,
        )
        await staging.mapAsync(GPUMapMode.READ)
        const data = new Uint8Array(staging.getMappedRange())
        const image = new ImageData(width, height)
        const r = config.format === 'bgra8unorm' ? 2 : 0
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const k = 4 * (y * width + x),
              i = y * bytesPerRow + 4 * x
            image.data[k] = data[i + r]
            image.data[k + 1] = data[i + 1]
            image.data[k + 2] = data[i + 2 - r]
            image.data[k + 3] = 255
          }
        const output = document.createElement('canvas')
        output.width = width
        output.height = height
        output.getContext('2d').putImageData(image, 0, 0)
        return output.toDataURL('image/png').split(',')[1]
      } finally {
        staging.destroy()
        context.configure(config)
      }
    }
    async function probes() {
      const count = devices.length,
        before = snapshot(),
        saved = renderer.getOceanSettings()
      const pass = await createOceanPass(device, { shaderDirectory })
      const points = Array.from({ length: 129 }, (_, i) => [
        Math.sin(i * 1.783) * 18,
        Math.cos(i * 3.726) * 16,
      ])
      const max = { height: 0, normal: 0, velocity: 0, displacement: 0 }
      let batches = 0
      for (const options of [
        {},
        {
          windSpeed: 18,
          windDirection: [-1, 0.55],
          choppiness: 1,
          waveLength: 14,
          waveHeight: 2.2,
          waveSpeed: 1.25,
          seed: 1111,
          seaLevel: 2.1,
        },
        {
          waves: [
            {
              amplitude: 1,
              wavelength: 8,
              speed: 1.25,
              phase: 0.45,
              direction: [1, 0],
              steepness: 1,
            },
          ],
        },
      ]) {
        const settings = { enabled: true, ...options }
        pass.setOcean(settings)
        renderer.setOcean(settings)
        for (const t of [0, 4.375, 37.25]) {
          pass.setOceanTime(t)
          renderer.setOceanTime(t)
          const reference = renderer.sampleOceanBatch(points)
          const individual = points.map(([x, z]) => renderer.sampleOcean(x, z))
          check(JSON.stringify(reference) === JSON.stringify(individual), 'Batch/single mismatch')
          check(
            JSON.stringify(reference) === JSON.stringify(pass.sampleOceanBatch(points)),
            'Renderer/pass mismatch',
          )
          const actual = await pass.sampleOceanGPU(points)
          check(actual.length === points.length, 'Incomplete GPU readback')
          for (let i = 0; i < points.length; i++) {
            for (const key of Object.keys(max)) {
              const a = [reference[i][key]].flat(),
                b = [actual[i][key]].flat()
              for (let j = 0; j < a.length; j++)
                max[key] = Math.max(max[key], Math.abs(a[j] - b[j]))
            }
          }
          batches++
        }
      }
      pass.dispose()
      renderer.setOcean(saved)
      await renderer.waitIdle()
      check(devices.length === count, 'Ocean created another GPUDevice')
      check(
        max.height < 0.0005 &&
          max.normal < 0.0005 &&
          max.displacement < 0.0005 &&
          max.velocity < 0.001,
        'GPU probe error ' + JSON.stringify(max),
      )
      return { batches, count: points.length * batches, max, before, after: snapshot() }
    }
    function scene() {
      return JSON.stringify([
        renderer.getSceneAssetBounds('ship'),
        renderer.getSceneInstanceBounds('ship'),
        renderer.getViewCamera(),
      ])
    }
    async function mode(quality) {
      const old = scene()
      renderer.setOcean(quality === 'off' ? { enabled: false } : { enabled: true, quality })
      await frame()
      check(old === scene(), 'Ocean changed model bounds or camera')
      check(renderer.getOceanSettings().enabled === (quality !== 'off'), 'Wrong enabled state')
      if (quality !== 'off') check(renderer.getOceanSettings().quality === quality, 'Wrong quality')
    }
    async function repeat() {
      const samples = []
      for (let i = 0; i < 5; i++) {
        await mode('high')
        const on = snapshot()
        await mode('off')
        samples.push({ on, off: snapshot() })
      }
      check(
        samples.every((s) => JSON.stringify(s) === JSON.stringify(samples[0])),
        'Growing live resource inventory: ' + JSON.stringify(samples),
      )
      check(devices.length === 1, 'Ocean created a second GPUDevice')
      return samples
    }
    async function benchmark({ modeName, count, timed, moving }) {
      const enabled = modeName !== 'off'
      await mode(modeName)
      for (let i = 0; i < 4; i++) await frame(2.375 - (4 - i) / 60, false, undefined, moving)
      const bytes = snapshot()
      const rows = []
      if (timed) {
        for (let i = 0; i < count; i++) {
          await frame(2.375 + i / 60, false, undefined, moving)
          const timing = renderer.getRasterPassTiming()
          check(timing, 'Missing raster timestamps')
          const stages = timing.stages.filter((s) => s.name.toLowerCase().includes('ocean'))
          check(
            stages.length > 0 === enabled,
            'Unexpected ocean timing stages ' + JSON.stringify(timing),
          )
          rows.push({
            gpuMs: timing.gpuSpanMs,
            oceanMs: stages.reduce((s, v) => s + v.gpuMs, 0),
            // Includes inter-pass gaps such as opaque depth copies. This
            // measures frame progression, not exclusive time on tile GPUs.
            oceanSpanMs: stages.reduce((s, v) => s + v.completionDeltaMs, 0),
            stages: timing.stages,
          })
        }
      } else {
        const next = () => new Promise((resolve) => requestAnimationFrame(resolve))
        let t = await next()
        for (let i = 0; i < count; i++) {
          await frame(2.375 + i / 60, true, undefined, moving)
          const end = await next()
          rows.push(end - t)
          t = end
        }
        await renderer.waitIdle()
      }
      return { bytes, rows }
    }
    window.oceanQA = {
      setup,
      capture,
      frame,
      probes,
      mode,
      benchmark,
      repeat,
      async benchmarkSettings(receiverOnly) {
        if (receiverOnly) {
          renderer.setShadows({ enabled: false })
          renderer.setOcean({ receiveShadows: true })
        }
        return { shadows: renderer.getShadows(), ocean: renderer.getOceanSettings() }
      },
      async shadows(enabled) {
        renderer.setShadows({ enabled })
        await frame()
      },
      async resize() {
        await frame()
        return [canvas.width, canvas.height]
      },
      level(seaLevel) {
        renderer.setOcean({ seaLevel })
      },
      async hdr() {
        await renderer.loadEnvironment('/environment.bin')
        renderer.setPostProcessing({
          enabled: true,
          autoExposure: false,
          bloom: true,
          toneMapping: 'aces',
        })
        await frame()
      },
      async dispose() {
        await renderer.waitIdle()
        renderer.dispose()
        check(!errors.length, errors.join('\n'))
      },
    }
  })
  const capture = async (name, animate = false) => {
    const bytes = Buffer.from(
      await page.evaluate((flag) => oceanQA.capture(flag), animate),
      'base64',
    )
    writeFileSync(join(output, name + '.png'), bytes)
    return decode(bytes)
  }
  function changed(a, b) {
    assert.equal(a.width, b.width)
    assert.equal(a.height, b.height)
    let count = 0
    for (let i = 0; i < a.pixels.length; i += a.channels)
      if (
        Math.abs(a.pixels[i] - b.pixels[i]) +
          Math.abs(a.pixels[i + 1] - b.pixels[i + 1]) +
          Math.abs(a.pixels[i + 2] - b.pixels[i + 2]) >
        8
      )
        count++
    return count / (a.width * a.height)
  }
  // In the lower middle of this view, pixels showing the clear background
  // without the ocean are water. Erode the mask to exclude hull AA pixels.
  function shadowFootprint(off, lit, shaded) {
    const { width: w, height: h, channels: c, pixels: p } = off
    assert.equal(c, lit.channels)
    assert.equal(c, shaded.channels)
    const isClear = (i) => p[i] === p[0] && p[i + 1] === p[1] && p[i + 2] === p[2]
    const lightness = (pixels, i) => (pixels[i] + pixels[i + 1] * 2 + pixels[i + 2]) / 4
    let water = 0,
      darker = 0,
      difference = 0
    for (let y = Math.floor(h * 0.55); y < h - 4; y++)
      for (let x = w / 6; x < (w * 5) / 6; x++) {
        const i = (y * w + x) * c
        if (
          !isClear(i) ||
          !isClear(i + 4 * c) ||
          !isClear(i - 4 * c) ||
          !isClear(i + 4 * c * w) ||
          !isClear(i - 4 * c * w)
        )
          continue
        water++
        const loss = lightness(lit.pixels, i) - lightness(shaded.pixels, i)
        if (loss > 4) {
          darker++
          difference += loss
        }
      }
    return { water, darker, meanLoss: difference / Math.max(1, darker) }
  }
  result.scene = await page.evaluate(() => oceanQA.setup(true))
  console.log('WebGPU adapter and test conditions', result.scene)
  await page.evaluate(() => oceanQA.mode('off'))
  const before = await capture('off')
  result.resources = await page.evaluate(() => oceanQA.repeat())
  result.offDrift = changed(before, await capture('restored'))
  assert(result.offDrift < 0.001, 'Disabling ocean changed the previous raster scene')
  await page.evaluate(() => oceanQA.mode('high'))
  const high = await capture('high')
  result.coverage = changed(before, high)
  assert(result.coverage > 0.1, 'Ocean did not cover the expected viewport')
  await page.evaluate(() => oceanQA.shadows(false))
  const unshadowed = await capture('no-shadows')
  result.shadow = shadowFootprint(before, unshadowed, high)
  console.log('Hull shadow', result.shadow)
  if (!env.NOVA_OCEAN_SHIP) assert(result.shadow.darker > 100, 'No visible ship shadow on water')
  await page.evaluate(() => oceanQA.shadows(true))
  await page.evaluate(() => oceanQA.level(1.3))
  result.levelChange = changed(high, await capture('raised'))
  await page.evaluate(() => oceanQA.level(0))
  assert(result.levelChange > 0.001, 'Sea level did not change any geometry')
  for (const size of [{ width: 853, height: 479 }, viewport]) {
    await page.setViewportSize(size)
    assert.deepEqual(await page.evaluate(() => oceanQA.resize()), [size.width, size.height])
    const image = await capture('resize-' + size.width)
    if (size === viewport)
      assert(changed(image, high) < 0.001, 'Resize changed the fixed camera image')
  }
  for (const timed of [true, false]) {
    if (!timed) await page.evaluate(() => oceanQA.setup(false))
    const settings = await page.evaluate((flag) => oceanQA.benchmarkSettings(flag), receiverOnly)
    if (timed) {
      result.benchmarkSettings = settings
      if (receiverOnly) {
        const receiver = await capture('receiver-only')
        result.waterShadow = shadowFootprint(before, unshadowed, receiver)
        if (!env.NOVA_OCEAN_SHIP)
          assert(result.waterShadow.darker > 100, 'Disabling self-shadows lost the ship shadow')
      }
      if (moving) await capture('sailing', true)
    }
    if (!timed || result.scene.timing) {
      const key = timed ? 'timing' : 'fps'
      for (const name of ['off', ...qualities, 'offAfter']) {
        const { bytes, rows } = await page.evaluate((opts) => oceanQA.benchmark(opts), {
          modeName: name === 'offAfter' ? 'off' : name,
          count: frames,
          timed,
          moving,
        })
        result.streams[key + '-' + name] = rows
        if (timed) {
          result.driverMemory[name] = await driverSample()
          result.timing[name] = {
            bytes,
            gpuMs: summary(rows.map((r) => r.gpuMs)),
            oceanStageSumMs: summary(rows.map((r) => r.oceanMs)),
            oceanSpanMs: summary(rows.map((r) => r.oceanSpanMs)),
          }
        } else
          result.fps[name] = {
            bytes,
            fps: (1000 * rows.length) / rows.reduce((a, b) => a + b, 0),
            intervalMs: summary(rows),
          }
        console.log(key, name, JSON.stringify(result[key][name]))
      }
      if (timed) {
        const off = summary(
          [...result.streams['timing-off'], ...result.streams['timing-offAfter']].map(
            (r) => r.gpuMs,
          ),
        )
        for (const q of qualities) {
          const t = result.timing[q]
          t.deltaMs = t.gpuMs.p50 - off.p50
          t.deltaBytes = t.bytes.bytes - result.timing.off.bytes.bytes
        }
      }
    }
    if (timed) {
      result.parity = await page.evaluate(() => oceanQA.probes())
      assert.deepEqual(result.parity.before, result.parity.after, 'Probe resources not released')
      if (result.hdrEnvironment) {
        await page.evaluate(async () => {
          await oceanQA.mode('high')
          await oceanQA.hdr()
        })
        await capture('hdr')
      }
    }
    await page.evaluate(() => oceanQA.dispose())
  }
  assert.deepEqual(failures, [])
  write('results', result)
  console.log('PASS WebGPU Ocean', result.parity, output)
} finally {
  await browser.close()
}

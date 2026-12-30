import { runNpm } from './process.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { decode } from '../webgpu/Screenshot.mjs'
const archive = resolve(process.argv[2]),
  work = mkdtempSync(join(tmpdir(), 'nova-npm-consumer-'))
cpSync(new URL('../../examples/npm-consumer/', import.meta.url), work, { recursive: true })
runNpm(
  [
    'install',
    archive,
    '--offline',
    '--cache',
    join(work, 'npm-cache'),
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ],
  { cwd: work, stdio: 'inherit' },
)
const core = existsSync(join(work, 'node_modules/@nova/render-web-core/package.json'))
const name = core ? '@nova/render-web-core' : '@nova/render-web'
const sdk = join(work, 'node_modules', name)
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    `import {createRenderer,createReflectionProbeView} from '${name}';if(typeof createRenderer!=='function'||typeof createReflectionProbeView!=='function')throw Error('Missing package exports')`,
  ],
  { cwd: work, stdio: 'inherit' },
)
execFileSync(process.execPath, [join(sdk, 'bin/copy-assets.mjs'), '--out', 'public/nova'], {
  cwd: work,
  stdio: 'inherit',
})
// Older releases predate the WebGL 2 backend. Test installed and copied assets,
// never the development server or a shader left over in docs/public/generated.
const webgl2 = existsSync(join(sdk, 'src/WebGL2Renderer.js'))
const oceanGL = existsSync(join(sdk, 'src/WebGL2Ocean.js'))
if (core) {
  for (const file of ['GeometryWorker.js', 'BasisDecoder.js', 'basis', 'draco', 'meshopt'])
    if (existsSync(join(sdk, 'src', file))) throw Error('Unexpected Core import dependency: ' + file)
}
if (webgl2) {
  const dir = join(work, 'public/nova')
  const { assets } = JSON.parse(readFileSync(join(dir, 'manifest.json')))
  const files = ['triangle.json', 'model-webgl2.json']
  if (oceanGL) files.push('ocean-webgl2.json')
  for (const file of files) {
    const bytes = readFileSync(join(dir, file))
    if (createHash('sha256').update(bytes).digest('hex') !== assets[file])
      throw Error('Missing or mismatched packaged shader: ' + file)
    const shader = JSON.parse(bytes)
    const programs = file === 'triangle.json' ? [shader.glsl] : [shader.water ?? shader, shader.sky]
    if (file === 'ocean-webgl2.json') programs.push(shader.query)
    if (oceanGL && file === 'model-webgl2.json')
      programs.push({ vert: shader.vert, frag: shader.casterFrag })
    if (
      file === 'model-webgl2.json' &&
      readFileSync(join(sdk, 'src/WebGL2Model.js'), 'utf8').includes('shaders.lightsFrag')
    )
      programs.push(
        { vert: shader.vert, frag: shader.lightsFrag },
        { vert: shader.vert, frag: shader.coreLightsFrag },
      )
    for (const stages of programs)
      if (!stages?.vert?.includes('#version 300 es') || !stages?.frag?.includes('#version 300 es'))
        throw Error('Missing GLSL ES 3.00 stages: ' + file)
  }
  writeFileSync(
    join(work, 'fallback.html'),
    '<!doctype html><canvas width="480" height="360"></canvas>',
  )
}
cpSync(new URL('../../assets/SceneSample/', import.meta.url), join(work, 'models'), {
  recursive: true,
})
cpSync(
  new URL('../../assets/MaterialSample/Dual.glb', import.meta.url),
  join(work, 'models/Dual.glb'),
)
cpSync(
  new URL('../../assets/SkinningRobot/SkinningRobot.glb', import.meta.url),
  join(work, 'models', 'Animated.glb'),
)
if (webgl2 && !core)
  cpSync(
    new URL('../../assets/DamagedHelmet/DamagedHelmet.glb', import.meta.url),
    join(work, 'models/DamagedHelmet.glb'),
  )
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: work,
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Consumer server timeout')), 15000)
    server.on('exit', (code) => {
      clearTimeout(timer)
      reject(Error('Consumer server exited ' + code))
    })
    server.stdout.on('data', (data) => {
      const match = data.toString().match(/READY (http:\/\/\S+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
  })
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu'],
  })
  const page = await browser.newPage(),
    errors = [],
    requests = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => requests.push(req.url()))
  const prefix = 'build/validation/package/npm-consumer' + (core ? '-core' : '')
  mkdirSync('build/validation/package', { recursive: true })
  const result = {}
  if (!core) {
    await page.goto(url)
    Object.assign(result, await page.evaluate(() => window.validation))
    await page.screenshot({ path: prefix + '.png' })
    await page.evaluate(() => window.disposeNova())
  }
  if (webgl2) {
    await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }))
    await page.goto(url + '/fallback.html')
    result.fallback = await page.evaluate(
      async ({ core, name }) => {
        const { createRenderer } = await import('/node_modules/' + name + '/src/Nova.js')
        const canvas = document.querySelector('canvas')
        const renderer = await createRenderer({ canvas, shaderDirectory: '/nova/' })
        window.disposeNova = () => renderer.dispose()
        if (renderer.getBackend() !== 'webgl2' || !renderer.getCapabilities().fallbackReason)
          throw Error('Installed renderer failed to fall back to WebGL 2')
        if (core) {
          const error = await renderer.loadModel('/models/Dual.glb').then(
            () => null,
            (e) => e,
          )
          if (!error?.message.includes('File loading requires @nova/render-web'))
            throw Error('Core package must not import GLB files')
          await renderer.setShader(await fetch('/nova/triangle.json').then((r) => r.json()))
        } else {
          const model = await renderer.loadModel('/models/DamagedHelmet.glb')
          if (!(model.triangles > 0)) throw Error('No installed GLB geometry')
          renderer.setLighting('pbr')
          renderer.setDirectionalLight({
            direction: [-1, 1.6, 2],
            color: [1, 0.92, 0.8],
            intensity: 3.5,
          })
        }
        if ((await renderer.drawFrame()) !== 'rendered')
          throw Error('Installed fallback draw skipped')
        return renderer.getBackend()
      },
      { core, name },
    )
    const shot = await page.locator('canvas').screenshot({ path: prefix + '-webgl2.png' })
    const { pixels, channels, width, height } = decode(shot)
    let visible = 0
    for (let i = 0; i < pixels.length; i += channels)
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 50) visible++
    if (visible < width * height * 0.01 || visible > width * height * 0.99)
      throw Error('Empty or invalid installed fallback frame')
    await page.evaluate(() => window.disposeNova())
    if (!core && !requests.includes(url + '/nova/model-webgl2.json'))
      throw Error('Did not load the installed WebGL 2 model shader')
  }
  if (errors.length) throw Error(errors.join('\n'))
  if (
    requests.some(
      (url) =>
        url.includes('/__nova/compile') || url.includes('/@fs') || url.includes('/generated/'),
    )
  )
    throw Error('Consumer escaped installed package/assets')
  writeFileSync(prefix + '.json', JSON.stringify({ work, result, requests }, null, 2))
  console.log('PASS standalone npm install:', name, work, result)
} finally {
  await browser?.close()
  server.kill()
}

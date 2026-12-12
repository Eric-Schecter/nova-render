import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Run after generate.mjs. Compare identical random sequences, including the
// fallback used by consumers with a pre-specialization shader bundle.
const dir = process.env.NOVA_GENERATED || 'docs/public/generated'
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] })
try {
  const page = await browser.newPage()
  await page.route('http://localhost/**', async (route) => {
    const [, folder, file] = new URL(route.request().url()).pathname.split('/')
    if (!folder) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (!file || !/^[\w.-]+$/.test(file)) return route.abort()
    if (folder === 'src')
      return route.fulfill({ path: join('web/src', file), contentType: 'application/javascript' })
    if (folder === 'baseline' && file === 'pathtrace.json') {
      const kernel = JSON.parse(await readFile(join(dir, file), 'utf8'))
      if (!kernel.pathCompute || kernel.pathCompute.includes('eyeVertices'))
        throw Error('Missing specialized PT shader')
      delete kernel.pathCompute
      return route.fulfill({ json: kernel })
    }
    return route.fulfill({ path: join(dir, file) })
  })
  await page.goto('http://localhost/')
  console.log(
    await page.evaluate(async () => {
      const { createPathView, defaultPathTracing } = await import('/src/PathView.js')
      const { loadGLB } = await import('/src/ModelData.js')
      const { defaultEnvironment } = await import('/src/EnvironmentData.js')
      const device = await (await navigator.gpu.requestAdapter()).requestDevice()
      device.pushErrorScope('validation')
      const data = await loadGLB('/generated/CornellBox.glb')
      let reference
      for (const bundle of ['baseline', 'generated']) {
        const view = await createPathView(device, data, '/' + bundle + '/', { linearOutput: true })
        try {
          for (const integrator of bundle === 'baseline'
            ? ['path']
            : ['path', 'bidirectional', 'photon-mapping', 'mlt', 'path']) {
            view.reset()
            const config = {
              ...defaultPathTracing(),
              integrator,
              denoise: false,
              resolutionScale: 1,
              mltBootstrapSamples: 1024,
              photonsPerIteration: 1024,
            }
            for (let i = 0; i < 3; i++)
              view.draw(
                null,
                { yaw: 0, pitch: 0, distance: 3.6, exposure: 1 },
                [0, 0, 0, 1],
                48,
                48,
                'pbr',
                { direction: [0, 1, 0], color: [1, 1, 1], intensity: 0 },
                null,
                { ...defaultEnvironment(), intensity: 0, showBackground: false },
                config,
              )
            const a = new Float32Array((await view.readPixels()).pixels.buffer)
            if (!a.some((v) => v > 0) || !a.every(Number.isFinite))
              throw Error('Invalid output: ' + integrator)
            if (integrator === 'path') {
              reference ??= a
              if (a.some((x, i) => Math.abs(x - reference[i]) > 1e-5 * Math.max(1, reference[i])))
                throw Error('PT radiance changed')
            }
          }
        } finally {
          view.dispose()
        }
      }
      const error = await device.popErrorScope()
      if (error) throw Error(error.message)
      return 'PASS Cornell PT fallback, specialist, BDPT, photons, MLT and PT re-entry'
    }),
  )
} finally {
  await browser.close()
}

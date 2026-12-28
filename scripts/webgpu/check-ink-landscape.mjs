// Usage from repository root, with the VitePress dev server running:
//   node scripts/webgpu/check-ink-landscape.mjs
// A static-surface reprojection check, not a GPU benchmark or a direct flicker detector.
import { chromium } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(fileURLToPath(new URL('../../', import.meta.url)))
const output = resolve(root, 'build/validation/ink-landscape')
mkdirSync(output, { recursive: true })
const out = resolve(output, 'stability.json')
const host = process.env.NOVA_TEST_URL || 'http://127.0.0.1:5173'
const viewport = { width: 1280, height: 720 }
const modes = ['pbr', 'mono', 'tint', 'brush']
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const errors = []
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
    if (m.type() === 'info') console.log(m.text())
  })
  await page.route(host + '/', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style><canvas width="1280" height="720"></canvas>',
    }),
  )
  await page.goto(host + '/')
  const result = await page.evaluate(
    async ({ root, modes }) => {
      const { createValley } = await import('/@fs' + root + '/web/examples/valley.js')
      const { cameraBasis } = await import('/@fs' + root + '/web/src/Camera.js')
      const canvas = document.querySelector('canvas')
      const { width: w, height: h } = canvas
      const view = await createValley(canvas, '/generated/', { ink: true })
      const mirror = new OffscreenCanvas(w, h)
      const ctx = mirror.getContext('2d', { alpha: false, willReadFrequently: true })
      const dt = 1 / 24,
        stride = 4
      const depthScale = 1024
      async function read(t, close, mode) {
        await view.draw(t, true, true, close, mode)
        if (canvas.width !== w || canvas.height !== h) throw Error('Unexpected rendering size')
        const im = new Image()
        im.src = canvas.toDataURL('image/png')
        await im.decode()
        ctx.drawImage(im, 0, 0, w, h)
        return ctx.getImageData(0, 0, w, h).data
      }
      async function guide(t, close) {
        const data = await read(t, close, 'guide')
        const depth = new Float32Array(w * h)
        let valid = 0
        for (let i = 0; i < depth.length; i++) {
          if (data[4 * i + 2] !== 255) continue
          const d = (data[4 * i] * 256 + data[4 * i + 1]) / depthScale
          if (d > 0) {
            depth[i] = d
            valid++
          }
        }
        if (valid < 0.02 * w * h)
          throw Error('Missing static geometry in guide at ' + t + ' (' + valid + ')')
        const basis = cameraBasis(view.camera())
        if (basis.c.projection !== 'perspective') throw Error('Need perspective camera')
        return { ...basis, depth, f: (0.5 * h) / Math.tan((basis.c.verticalFov * Math.PI) / 360) }
      }
      function interior(d, i, z) {
        // Reject neighbours of occlusions, grazing slopes and transparent boundaries.
        if (z <= 0) return false
        const eps = 0.022 * z + 0.003
        return (
          Math.abs(d[i - 1] - z) < eps &&
          Math.abs(d[i + 1] - z) < eps &&
          Math.abs(d[i - w] - z) < eps &&
          Math.abs(d[i + w] - z) < eps
        )
      }
      const bilinear = (arr, i, fx, fy) =>
        (arr[i] * (1 - fx) + fx * arr[i + 1]) * (1 - fy) +
        (arr[i + w] * (1 - fx) + fx * arr[i + w + 1]) * fy
      const dot = (v, x, y, z) => x * v[0] + y * v[1] + z * v[2]
      function pairs(a, b) {
        const links = []
        const delta = a.c.position.map((e, i) => e - b.c.position[i])
        let candidates = 0,
          sumMotion = 0,
          depthResidual = 0
        for (let y = 2; y < h - 2; y += stride)
          for (let x = 2; x < w - 2; x += stride) {
            const i = y * w + x,
              z = a.depth[i]
            if (!interior(a.depth, i, z) || !interior(b.depth, i, b.depth[i])) continue
            candidates++
            const u = (x + 0.5 - 0.5 * w) / a.f,
              v = (0.5 * h - y - 0.5) / a.f
            const X = delta[0] + z * (a.forward[0] + u * a.right[0] + v * a.up[0])
            const Y = delta[1] + z * (a.forward[1] + u * a.right[1] + v * a.up[1])
            const Z = delta[2] + z * (a.forward[2] + u * a.right[2] + v * a.up[2])
            const depth = dot(b.forward, X, Y, Z)
            if (depth <= 0) continue
            const sx = 0.5 * w - 0.5 + (b.f * dot(b.right, X, Y, Z)) / depth
            const sy = 0.5 * h - 0.5 - (b.f * dot(b.up, X, Y, Z)) / depth
            if (sx < 2 || sy < 2 || sx > w - 3 || sy > h - 3) continue
            const j = Math.floor(sy) * w + Math.floor(sx)
            const fx = sx - Math.floor(sx),
              fy = sy - Math.floor(sy)
            if (
              !interior(b.depth, j, b.depth[j]) ||
              !interior(b.depth, j + w + 1, b.depth[j + w + 1])
            )
              continue
            const err = Math.abs(bilinear(b.depth, j, fx, fy) - depth)
            if (err > 0.002 * depth + 0.002) continue
            sumMotion += Math.hypot(sx - x, sy - y)
            depthResidual += err
            links.push(i, j, fx, fy)
          }
        const count = links.length / 4
        if (count < 1000) throw Error('Too few correspondences: ' + count + ' / ' + candidates)
        return {
          links,
          coverage: {
            candidates,
            count,
            meanMotionPx: sumMotion / count,
            meanDepthResidual: depthResidual / count,
          },
        }
      }
      const histogram = () => ({ counts: new Uint32Array(255 * 16 + 1), n: 0, sum: 0, outliers: 0 })
      function observe(hist, diff) {
        hist.counts[Math.min(255 * 16, Math.round(diff * 16))]++
        hist.n++
        hist.sum += diff
        if (diff > 8) hist.outliers++
      }
      function summary(hist) {
        const q = (p) => {
          let total = 0
          for (let i = 0; i < hist.counts.length; i++)
            if ((total += hist.counts[i]) >= p * hist.n) return i / 16
        }
        return {
          n: hist.n,
          mae: hist.sum / hist.n,
          median: q(0.5),
          p95: q(0.95),
          p99: q(0.99),
          over8Percent: (100 * hist.outliers) / hist.n,
        }
      }
      function luminance(rgb) {
        const y = new Float32Array(w * h)
        for (let i = 0; i < w * h; i++)
          y[i] = 0.2126 * rgb[4 * i] + 0.7152 * rgb[4 * i + 1] + 0.0722 * rgb[4 * i + 2]
        return y
      }
      const rows = []
      try {
        for (const [camera, frames] of [
          ['valley', [6, 30, 54, 78, 102, 126]],
          ['rock', [24, 72, 120]],
        ]) {
          const close = camera === 'rock'
          const stats = Object.fromEntries(
            modes.map((m) => [m, { screen: histogram(), reproject: histogram() }]),
          )
          const samples = []
          for (const frame of frames) {
            const t = frame * dt
            const a = await guide(t, close),
              b = await guide(t + dt, close)
            const { links, coverage } = pairs(a, b)
            const measurements = {}
            for (const mode of modes) {
              const before = luminance(await read(t, close, mode))
              const after = luminance(await read(t + dt, close, mode))
              const hist = histogram()
              for (let k = 0; k < links.length; k += 4) {
                const i = links[k],
                  j = links[k + 1],
                  fx = links[k + 2],
                  fy = links[k + 3]
                const d = Math.abs(before[i] - bilinear(after, j, fx, fy))
                observe(stats[mode].reproject, d)
                observe(stats[mode].screen, Math.abs(before[i] - after[i]))
                observe(hist, d)
              }
              measurements[mode] = summary(hist)
            }
            console.info(
              camera + ' ' + frame + '→' + (frame + 1) + ': ' + coverage.count + ' correspondences',
            )
            samples.push({ frame, ...coverage, measurements })
          }
          const modesSummary = Object.fromEntries(
            modes.map((m) => [
              m,
              { screen: summary(stats[m].screen), reproject: summary(stats[m].reproject) },
            ]),
          )
          rows.push({ camera, samples, modes: modesSummary })
        }
      } finally {
        view.dispose()
      }
      return { w, h, dt, stride, depthScale, rows }
    },
    { root, modes },
  )
  if (errors.length) throw Error(errors.join('\n'))
  result.notes =
    'Display-code luma 0–255. Pair A sampled every fourth pixel in x and y on opaque static interiors. Next-frame occlusion checked by bilinear view-depth reprojection. Screen and reproject compare identical masks. Includes sampling, lighting and paper-grain differences, not a direct flicker measure. Excludes silhouettes, transparent water, animated characters and disocclusions. Timings not collected.'
  writeFileSync(out, JSON.stringify(result, null, 2) + '\n')
  for (const row of result.rows) {
    console.log(row.camera)
    console.table(
      modes.map((mode) => {
        const { screen: s, reproject: r } = row.modes[mode]
        return {
          mode,
          n: r.n,
          screenMAE: s.mae.toFixed(3),
          warpMAE: r.mae.toFixed(3),
          screenP95: s.p95,
          warpP95: r.p95,
          warpOver8Pct: r.over8Percent.toFixed(2),
        }
      }),
    )
  }
  // A mark fixed on the screen would be better aligned without reprojection.
  // Compare each style with itself to avoid hardware-dependent pixel thresholds.
  for (const { camera, modes: stats } of result.rows)
    for (const mode of modes) {
      const { reproject, screen } = stats[mode]
      if (!(reproject.mae < screen.mae))
        throw Error(camera + ' ' + mode + ' lost surface alignment')
    }
  console.log(out)
} finally {
  await browser.close()
}

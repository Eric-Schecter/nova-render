// A single seeded spray cutout is shared by all the branch tips. No external
// textures. Both the opaque and reflected instances use the same geometry.
export function addPine(tree) {
  let seed = 472
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const sheet = new OffscreenCanvas(512, 256)
  const ctx = sheet.getContext('2d')
  ctx.lineCap = 'round'
  const line = (x, y, u, v, width, tone) => {
    ctx.strokeStyle = 'rgb(' + tone + ',' + tone + ',' + tone + ')'
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(u, v)
    ctx.stroke()
  }
  // Layers of short tufts growing upwards and outwards from a twisting bough.
  line(24, 184, 260, 143, 11, 121)
  line(260, 143, 447, 126, 5, 113)
  for (let i = 0; i < 23; i++) {
    const a = random(),
      x = 65 + a * 343,
      y = 154 + 21 * Math.sin(9 * a) + random() * 26
    const r = (0.42 + 0.6 * Math.sin(a * 3.1)) * (0.65 + 0.45 * random())
    const cx = x + 34 * r,
      cy = y - r * (19 + random() * 63)
    line(x - 40, y + 12, cx, cy, 6 * r, 142)
    for (let k = 0; k < 23; k++) {
      const angle = random() * 3.4 - 1.9
      const l = (24 + random() * 37) * r,
        nx = cx + Math.cos(angle) * l,
        ny = cy + Math.sin(angle) * l * 0.63
      const tone = Math.round(161 + random() * 94)
      line(cx, cy, nx, ny, 6 * r, tone)
      for (let s = 0; s < 4; s++)
        line(
          nx,
          ny,
          nx + (random() - 0.35) * 38 * r,
          ny - r * 25 * random(),
          1.8 + random() * 2.3,
          tone,
        )
    }
  }
  // Keep a transparent margin at every mip transition across the atlas tile.
  ctx.clearRect(0, 0, 512, 10)
  ctx.clearRect(0, 243, 512, 13)
  ctx.clearRect(0, 0, 12, 256)
  ctx.clearRect(500, 0, 12, 256)
  const pixels = new Uint8Array(ctx.getImageData(0, 0, 512, 256).data.buffer)
  for (const m of tree.geometry.materials.slice(1))
    Object.assign(m, {
      alphaMode: 'MASK',
      alphaCutoff: 0.54,
      baseColorTexture: { pixels, width: 512, height: 256 },
    })
  const root = (t) => [0.17 * Math.sin(6 * t) + 0.16 * t, t * 2.48, 0.132 * Math.sin(8 * t)]
  function stem(a, b, r, R) {
    const [dx, dy, dz] = b.map((q, i) => q - a[i])
    const axis = Math.abs(dy) > Math.hypot(dx, dz)
    const side = (t) =>
      axis
        ? [Math.cos(t), 0, -Math.sin(t)]
        : [
            -Math.sin(t) * Math.sin(Math.atan2(dz, dx)),
            Math.cos(t),
            Math.sin(t) * Math.cos(Math.atan2(dz, dx)),
          ]
    const point = (origin, r, i) => side(i * Math.PI * 0.5).map((q, k) => origin[k] + q * r)
    for (let k = 0; k < 4; k++) {
      const p = point(a, r, k),
        q = point(a, r, k + 1),
        m = point(b, R, k),
        n = point(b, R, k + 1)
      tree.tri(p, q, m)
      tree.tri(q, n, m)
    }
  }
  for (let k = 0; k < 7; k++)
    stem(root(k / 7), root((k + 1) / 7), 0.084 - k * 0.011, 0.073 - k * 0.011)
  function spray(a, angle, l, rise, width, slot) {
    const start = tree.geometry.vertices.length
    function point(t, h) {
      const d = l * (t - 0.08),
        bend = width * (0.5 - h)
      return [
        a[0] + Math.cos(angle) * d - 0.42 * Math.sin(angle) * bend,
        a[1] + rise * t + bend + width * 0.22,
        a[2] + Math.sin(angle) * d + 0.42 * Math.cos(angle) * bend,
      ]
    }
    const p = point(0, 0),
      q = point(0, 1),
      u = point(1, 0),
      v = point(1, 1)
    tree.tri(p, q, u, slot)
    tree.tri(q, v, u, slot)
    for (const [i, uv] of [
      [0, 0],
      [0, 1],
      [1, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ].entries()) {
      tree.geometry.vertices[start + i].uv = uv.map((v) => 0.052 + v * 0.896)
    }
  }
  for (let i = 0; i < 23; i++) {
    const u = i / 23,
      t = 0.22 + 0.74 * u,
      a = root(t),
      angle = i * 2.4 + 0.29 * random()
    const len = (0.86 - 0.56 * u) * (0.69 + 0.48 * random())
    const b = [
      a[0] + Math.cos(angle) * len * 0.65,
      a[1] - 0.024 + random() * 0.17,
      a[2] + Math.sin(angle) * len * 0.65,
    ]
    stem(a, b, 0.035 - 0.02 * u, 0.009)
    for (const k of [-1, 0, 1]) {
      const base = b.map((v, j) => v + (a[j] - v) * (0.12 + Math.abs(k) * 0.4))
      spray(
        base,
        angle + k * 0.76,
        len * 0.89,
        -0.11 + random() * 0.19,
        0.21 + 0.19 * len,
        1 + ((i + Math.abs(k)) % 3),
      )
    }
  }
}

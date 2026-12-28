// A brush path is a ribbon with arc length along the stroke, so gaps between
// bristles follow bends. Time ranges address complete triangles in one buffer.
export const width = 1600
export const height = 900
export const stepRate = 30
export const stride = 12

export function makeBrush(seed = 41) {
  const vertices = []
  const ends = []
  let clock = 0
  let scale = 1,
    dx = 0,
    dy = 0
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  function view(s, x, y) {
    scale = s
    dx = x
    dy = y
  }
  function strip(points, color, strength, dry, water, duration, id = random() * 731, distance = 0) {
    let last
    for (let i = 0; i < points.length; i++) {
      const [x, y, ox, oy, density = 1] = points[i]
      if (i) distance += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) * scale
      const row = []
      for (const k of [-1, 1]) {
        const wash = dry < 0
        const side = wash ? (k + 1) / 2 : k
        row.push([
          x * scale + dx,
          y * scale + dy,
          ox * scale * side,
          oy * scale * side,
          side,
          distance,
          id,
          dry,
          ...color.map((c) => c * strength * density),
          water * density,
        ])
      }
      if (last) {
        vertices.push(...last[0], ...last[1], ...row[0], ...row[0], ...last[1], ...row[1])
        ends.push([clock + ((i - 0.5) / (points.length - 1)) * duration, vertices.length / stride])
      }
      last = row
    }
    clock += duration
  }
  // Each cubic control point carries a third coordinate for the nib radius.
  function stroke(points, color, strength, dry = 0.35, wet = 0.56, seconds) {
    const [a, b, c, d] = points
    const length = Math.hypot(d[0] - a[0], d[1] - a[1])
    const n = Math.max(6, Math.ceil((length * scale) / 5))
    const rows = []
    for (let j = 0; j <= n; j++) {
      const t = j / n,
        u = 1 - t
      const value = (k) =>
        a[k] * u ** 3 + 3 * b[k] * t * u * u + 3 * c[k] * t * t * u + d[k] * t ** 3
      const slope = (k) => (b[k] - a[k]) * u * u + 2 * (c[k] - b[k]) * u * t + (d[k] - c[k]) * t * t
      const x = slope(0),
        y = slope(1)
      const r = value(2) / Math.max(0.00001, Math.hypot(x, y))
      rows.push([value(0), value(1), -y * r, x * r, 1.09 - 0.28 * t])
    }
    strip(rows, color, strength, dry, wet, seconds ?? 0.055 + length / 820)
  }
  function section(seconds, draw) {
    const from = clock,
      start = ends.length
    draw()
    for (let i = start; i < ends.length; i++)
      ends[i][0] = from + ((ends[i][0] - from) * seconds) / (clock - from)
    clock = from + seconds
  }
  function finish() {
    const stops = new Uint32Array(Math.ceil(clock * stepRate))
    let next = 0
    for (let i = 0; i < stops.length; i++) {
      while (next < ends.length && ends[next][0] <= (i + 1) / stepRate) next++
      stops[i] = next ? ends[next - 1][1] : 0
    }
    return { vertices: new Float32Array(vertices), stops }
  }
  return { random, stroke, strip, section, view, finish }
}

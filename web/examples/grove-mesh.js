// Positions in metres. Wind weights run from rooted (0) to flexible tips (1).
export function createGroveMesh() {
  const data = []
  let seed = 1729
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const add = (a, b) => a.map((x, i) => x + b[i])
  const sub = (a, b) => a.map((x, i) => x - b[i])
  const scale = (a, k) => a.map((x) => x * k)
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
  const unit = (a) => scale(a, 1 / Math.hypot(...a))
  function tri(a, b, c, part, tint, weights) {
    const normal = unit(cross(sub(b, a), sub(c, a)))
    for (const [i, p] of [a, b, c].entries()) data.push(...p, ...normal, part, tint, weights[i])
  }
  function branch(a, b, r1, r2, w1, w2) {
    const axis = unit(sub(b, a))
    const right = unit(cross(axis, [0, 0, 1]))
    const up = cross(axis, right)
    function radius(i) {
      const angle = (i * Math.PI) / 3
      return add(scale(right, Math.cos(angle)), scale(up, Math.sin(angle)))
    }
    for (let i = 0; i < 6; i++) {
      const v = radius(i),
        u = radius(i + 1)
      const p = add(a, scale(v, r1)),
        q = add(a, scale(u, r1))
      const r = add(b, scale(v, r2)),
        s = add(b, scale(u, r2))
      tri(p, q, r, 2, 0.5, [w1, w1, w2])
      tri(q, s, r, 2, 0.5, [w1, w2, w2])
    }
  }
  for (const [x, z] of [
    [-4, 3],
    [-1.6, 5.5],
    [2.9, 2.5],
    [5, 6],
    [0.2, 9],
    [-6, 10],
    [5, 12],
    [-3, 14],
  ]) {
    const size = 0.86 + 0.32 * random()
    const root = [x, 0, z]
    const top = add(root, [0.09, size * 3.05, 0.04])
    branch(root, top, 0.14 * size, 0.026, 0, 0.34)
    for (let i = 0; i < 12; i++) {
      const angle = i * 2.4 + random() * 0.32,
        spread = (1.22 - i * 0.046) * size
      const fork = add(root, [0.05, (1.03 + i * 0.155) * size, 0.02])
      const tip = add(fork, [
        Math.cos(angle) * spread,
        (0.52 + random() * 0.35) * size,
        Math.sin(angle) * spread,
      ])
      branch(fork, tip, 0.051, 0.014, 0.12, 0.54)
      for (let j = 0; j < 4; j++) {
        const a = angle + (j - 1.5) * 0.74
        const end = add(tip, [Math.cos(a) * 0.37, 0.18 + random() * 0.18, Math.sin(a) * 0.37])
        branch(tip, end, 0.017, 0.004, 0.54, 0.78)
        for (let k = 0; k < 36; k++) {
          const direction = random() * Math.PI * 2,
            radius = Math.sqrt(random()) * 0.48
          const p = add(end, [
            Math.cos(direction) * radius,
            (random() - 0.5) * 0.39,
            Math.sin(direction) * radius,
          ])
          const theta = random() * Math.PI * 2,
            length = 0.105 + random() * 0.14
          const along = [
            Math.cos(theta) * length,
            (random() - 0.48) * 0.21,
            Math.sin(theta) * length,
          ]
          const across = [-Math.sin(theta) * length * 0.37, 0.025, Math.cos(theta) * length * 0.37]
          const mid = add(p, scale(along, 0.48)),
            leafTip = add(p, along)
          const left = add(mid, across),
            right = sub(mid, across),
            tint = random()
          tri(p, left, leafTip, 3, tint, [0.78, 0.87, 1])
          tri(p, leafTip, right, 3, tint, [0.78, 1, 0.87])
        }
      }
    }
  }
  for (let i = 0; i < 4500; i++) {
    const x = random() * 24 - 12,
      z = random() * 22 - 5.7
    const height = 0.1 + 0.25 * random(),
      tint = random()
    for (let j = 0; j < 9; j++) {
      const a = random() * Math.PI * 2,
        dx = Math.cos(a),
        dz = Math.sin(a)
      const r = random() * 0.12,
        h = height * (0.52 + 0.69 * random())
      const root = [x + dx * r, 0, z + dz * r],
        width = 0.012 + random() * 0.014
      const side = [-dz * width, 0, dx * width]
      const mid = add(root, [dx * h * 0.2, h * 0.55, dz * h * 0.2])
      const tip = add(root, [dx * h * 0.69, h, dz * h * 0.69])
      const a0 = add(root, side),
        b0 = sub(root, side),
        a1 = add(mid, scale(side, 0.52)),
        b1 = sub(mid, scale(side, 0.52))
      tri(a0, b0, a1, 4, tint, [0, 0, 0.12])
      tri(b0, b1, a1, 4, tint, [0, 0.12, 0.12])
      tri(a1, b1, tip, 4, tint, [0.12, 0.12, 0.46])
    }
  }
  return new Float32Array(data)
}

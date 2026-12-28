// One connected polar mesh. Logarithmic rings share their boundary vertices,
// including at the azimuth wrap. No independently moving patches or skirts.
export const oceanQuality = {
  low: [144, 86, 512],
  medium: [240, 142, 768],
  high: [384, 224, 1024],
  ultra: [576, 330, 1536],
}
export function oceanGrid(quality, extent) {
  const [sectors, rings] = oceanQuality[quality]
  const vertices = new Float32Array((1 + sectors * rings) * 3)
  const indices = new Uint32Array(3 * sectors * (2 * rings - 1))
  const growth = Math.log1p(extent / 5) / rings
  let offset = 0
  for (let r = 0; r < rings; ++r) {
    const radius = 5 * Math.expm1((r + 1) * growth)
    const spacing = Math.max((radius * 2 * Math.PI) / sectors, (radius + 5) * growth)
    for (let j = 0; j < sectors; ++j) {
      const a = 1 + r * sectors + j,
        b = 1 + r * sectors + ((j + 1) % sectors)
      const angle = (j * 2 * Math.PI) / sectors
      vertices[a * 3] = radius * Math.cos(angle)
      vertices[a * 3 + 1] = radius * Math.sin(angle)
      vertices[a * 3 + 2] = spacing
      indices[offset++] = r ? a - sectors : 0
      indices[offset++] = b
      indices[offset++] = a
      if (r) {
        indices[offset++] = a - sectors
        indices[offset++] = b - sectors
        indices[offset++] = b
      }
    }
  }
  return { vertices, indices }
}

// Periodic noise derivatives and foam breakup in one mip-filtered texture.
// The vertex spectrum controls the actual surface queried by buoyancy.
export function* oceanMipmaps() {
  const size = 256
  let state = 71127
  const h = new Float32Array(size * size),
    clouds = h.slice()
  for (let cells = 4; cells <= 128; cells *= 2) {
    const noise = Float32Array.from({ length: cells * cells }, () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      return state / 4294967296 - 0.5
    })
    const at = (x, y) => noise[(y % cells) * cells + (x % cells)]
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = (x * cells) / size,
          v = (y * cells) / size
        const i = u | 0,
          j = v | 0,
          dx = u - i,
          dy = v - j
        const a = dx * dx * (3 - 2 * dx),
          b = dy * dy * (3 - 2 * dy)
        const value =
          ((1 - a) * at(i, j) + a * at(i + 1, j)) * (1 - b) +
          ((1 - a) * at(i, j + 1) + a * at(i + 1, j + 1)) * b
        h[y * size + x] += value * (16 / cells) ** 0.68
        clouds[y * size + x] += value * (4 / cells) ** 0.8
      }
  }
  let data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; ++y)
    for (let x = 0; x < size; ++x) {
      const i = y * size + x
      data[i * 4] =
        127.5 + 395 * (h[y * size + ((x + 1) % size)] - h[y * size + ((x + 255) % size)])
      data[i * 4 + 1] =
        127.5 + 315 * (h[((y + 1) % size) * size + x] - h[((y + 255) % size) * size + x])
      data[i * 4 + 2] = 127.5 + 97 * h[i] - 190 * clouds[i]
      data[i * 4 + 3] = 127.5 + 195 * clouds[i]
    }
  for (let n = size, mipLevel = 0; n; n >>= 1, mipLevel++) {
    yield { size: n, mipLevel, data: new Uint8Array(data.buffer) }
    if (n === 1) break
    const next = new Uint8ClampedArray(n * n)
    for (let y = 0; y < n / 2; ++y)
      for (let x = 0; x < n / 2; ++x)
        for (let c = 0; c < 4; ++c) {
          const i = (2 * y * n + 2 * x) * 4 + c
          next[((y * n) / 2 + x) * 4 + c] =
            (data[i] + data[i + 4] + data[i + n * 4] + data[i + n * 4 + 4]) * 0.25
        }
    data = next
  }
}

export function oceanDetail(device) {
  const texture = device.createTexture({
    label: 'Ocean ripple normals and foam',
    size: [256, 256],
    format: 'rgba8unorm',
    mipLevelCount: 9,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  for (const { size, mipLevel, data } of oceanMipmaps())
    device.queue.writeTexture({ texture, mipLevel }, data, { bytesPerRow: size * 4 }, [size, size])
  return texture
}

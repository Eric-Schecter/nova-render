const srgbDecode = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})
// The narrowest sRGB quantization interval is 1/(255*12.92).
// A 4096-bin table therefore needs at most one threshold correction.
const upper = Float64Array.from({ length: 256 }, (_, i) => {
  const c = (i + 0.5) / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})
const codes = new Uint8Array(4097)
for (let bin = 0, code = 0; bin < codes.length; bin++) {
  if (bin / 4096 >= upper[code]) code++
  codes[bin] = code
}

function downsamplePairs(src, dst, width, color) {
  // Atlases often contain solid default channels. Copy uniform 2x2
  // blocks as one RGBA word without changing the filtering of mixed blocks.
  const aligned = src.byteOffset % 4 === 0
  const input = aligned ? new Uint32Array(src.buffer, src.byteOffset, src.length / 4) : null
  const output = new Uint32Array(dst.buffer)
  const row = width * 4
  for (let to = 0, i = 0; to < dst.length; i += row) {
    const end = i + row
    for (; i < end; i += 8) {
      if (input) {
        const p = i / 4, pixel = input[p]
        if (pixel === input[p + 1] && pixel === input[p + width] && pixel === input[p + width + 1]) {
          output[to / 4] = pixel
          to += 4
          continue
        }
      }
      for (let c = 0; c < 4; c++) {
        const p = i + c, q = p + row
        const a = src[p], b = src[p + 4], d = src[q], e = src[q + 4]
        if (a === b && a === d && a === e) dst[to++] = a
        else if (color && c < 3) {
          const v = (srgbDecode[a] + srgbDecode[b] + srgbDecode[d] + srgbDecode[e]) * 0.25
          const code = codes[Math.floor(v * 4096)]
          dst[to++] = code + (v >= upper[code] ? 1 : 0)
        } else {
          dst[to++] = Math.round(((a / 255 + b / 255 + d / 255 + e / 255) * 0.25) * 255)
        }
      }
    }
  }
}

// Matches native material mip generation: linear-light color, linear data, full NPOT coverage.
export function materialMipmaps(image, slot) {
  let { width, height, pixels } = image
  if (!pixels) {
    const canvas = new OffscreenCanvas(width, height),
      ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(image.bitmap, 0, 0)
    pixels = ctx.getImageData(0, 0, width, height).data
  }
  const levels = [{ width, height, pixels }],
    color = slot === 0 || slot === 4
  while (width > 1 || height > 1) {
    const old = levels.at(-1),
      w = Math.max(1, Math.floor(width / 2)),
      h = Math.max(1, Math.floor(height / 2)),
      data = new Uint8Array(w * h * 4)
    if (width % 2 === 0 && height % 2 === 0) {
      downsamplePairs(old.pixels, data, width, color)
    } else {
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const x0 = (x * width) / w,
            x1 = ((x + 1) * width) / w,
            y0 = (y * height) / h,
            y1 = ((y + 1) * height) / h,
            value = [0, 0, 0, 0]
          let sum = 0
          for (let sy = Math.floor(y0); sy < Math.min(height, Math.ceil(y1)); sy++)
            for (let sx = Math.floor(x0); sx < Math.min(width, Math.ceil(x1)); sx++) {
              const weight =
                (Math.min(x1, sx + 1) - Math.max(x0, sx)) * (Math.min(y1, sy + 1) - Math.max(y0, sy))
              sum += weight
              for (let c = 0; c < 4; c++) {
                let v = old.pixels[(sy * width + sx) * 4 + c] / 255
                if (color && c < 3) v = srgbDecode[old.pixels[(sy * width + sx) * 4 + c]]
                value[c] += v * weight
              }
            }
          for (let c = 0; c < 4; c++) {
            let v = value[c] / sum
            if (color && c < 3) v = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055
            data[(y * w + x) * 4 + c] = Math.round(Math.max(0, Math.min(1, v)) * 255)
          }
        }
    }
    width = w
    height = h
    levels.push({ width, height, pixels: data })
  }
  return levels
}

// WebGPU handles color conversion on sRGB views. Weight partial texels
// explicitly so odd dimensions retain the last row and column.
const mipPipelines = new WeakMap()
const mipShader = `
@group(0) @binding(0) var source: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4 - 1, f32(i & 2u) * 2 - 1, 0, 1);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let size = textureDimensions(source);
  let scale = vec2f(size) / vec2f(max(size / 2u, vec2u(1)));
  let lo = floor(pos.xy) * scale;
  let hi = min(vec2f(size), (floor(pos.xy) + 1) * scale);
  var sum = vec4f(0);
  for (var y = i32(lo.y); y < i32(ceil(hi.y)); y++) {
    for (var x = i32(lo.x); x < i32(ceil(hi.x)); x++) {
      let p = vec2f(f32(x), f32(y));
      let weight = min(p + 1, hi) - max(p, lo);
      sum += textureLoad(source, vec2i(x,y), 0) * (weight.x * weight.y);
    }
  }
  return sum / (scale.x * scale.y);
}`

export function encodeMaterialMips(device, encoder, texture) {
  let cache = mipPipelines.get(device)
  if (!cache) mipPipelines.set(device, cache = new Map())
  const format = texture.format
  if (!cache.has(format)) {
    const module = device.createShaderModule({ code: mipShader })
    cache.set(format, device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
    }))
  }
  const pipeline = cache.get(format)
  let view = texture.createView({ mipLevelCount: 1 })
  for (let level = 1; level < texture.mipLevelCount; level++) {
    const next = texture.createView({ baseMipLevel: level, mipLevelCount: 1 })
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: next, loadOp: 'clear', storeOp: 'store' }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }],
    }))
    pass.draw(3)
    pass.end()
    view = next
  }
}

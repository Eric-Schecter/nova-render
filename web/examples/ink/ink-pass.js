import { width, height, stride } from './brush.js'

// Owns the sheet, not the device. One update deposits new marks into the current
// pair, then exchanges mobile pigment and fixes a fraction onto the other pair.
export async function createInkPass(device, format, shaderURL) {
  const response = await fetch(shaderURL)
  if (!response.ok) throw Error('Generate ink.json with node scripts/webgpu/generate-ink.mjs')
  const source = await response.json()
  const module = (code) => device.createShaderModule({ code })
  const render = (label, shader, targets, buffers = []) =>
    device.createRenderPipelineAsync({
      label,
      layout: 'auto',
      vertex: { module: module(shader.vert), buffers },
      fragment: { module: module(shader.frag), targets },
    })
  const add = { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
  const field = { format: 'rgba16float', blend: { color: add, alpha: add } }
  const [paper, mark, diffuse, sheet] = await Promise.all([
    render('Xuan paper', source.paper, [{ format: 'rgba8unorm' }]),
    render(
      'Pigment deposition',
      source.mark,
      [field, field],
      [
        {
          arrayStride: stride * 4,
          attributes: [0, 1, 2].map((i) => ({
            shaderLocation: i,
            offset: i * 16,
            format: 'float32x4',
          })),
        },
      ],
    ),
    device.createComputePipelineAsync({
      label: 'Capillary diffusion',
      layout: 'auto',
      compute: { module: module(source.diffuse) },
    }),
    render('Dry and wet pigments', source.sheet, [{ format }]),
  ])
  const textures = []
  const texture = (label, paper = false) => {
    const tex = device.createTexture({
      label,
      size: [width, height],
      format: paper ? 'rgba8unorm' : 'rgba16float',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        (paper ? 0 : GPUTextureUsage.STORAGE_BINDING),
    })
    textures.push(tex)
    return tex.createView()
  }
  const fibres = texture('Paper fibres', true)
  const fields = [0, 1].map((i) => [texture('Water ' + i), texture('Stain ' + i)])
  const params = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  const uniform = { buffer: params }
  const group = (pipeline, resources, first = 0) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: resources.map((resource, i) => ({ binding: i + first, resource })),
    })
  const brushGroup = group(mark, [uniform, fibres])
  const spread = fields.map((pair, i) =>
    group(diffuse, [uniform, fibres, ...pair, ...fields[1 - i]]),
  )
  const display = fields.map((pair) => group(sheet, [fibres, ...pair], 1))
  const pass = (encoder, views, loadOp = 'clear') =>
    encoder.beginRenderPass({
      colorAttachments: views.map((view) => ({
        view,
        loadOp,
        storeOp: 'store',
        clearValue: [0, 0, 0, 0],
      })),
    })
  const init = device.createCommandEncoder()
  const makePaper = pass(init, [fibres])
  makePaper.setPipeline(paper)
  makePaper.draw(3)
  makePaper.end()
  device.queue.submit([init.finish()])
  let current = 0,
    geometry,
    pen,
    stops,
    step = 0
  function upload(old, data) {
    if (!data?.length) return old
    if (!old || old.size < data.byteLength) {
      old?.destroy()
      old = device.createBuffer({
        size: Math.max(data.byteLength, 65536),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      })
    }
    device.queue.writeBuffer(old, 0, data)
    return old
  }
  function reset(art) {
    current = 0
    step = 0
    stops = art.stops
    geometry = upload(geometry, art.vertices)
    const encoder = device.createCommandEncoder()
    pass(encoder, fields[current]).end()
    device.queue.submit([encoder.finish()])
  }
  function draw(target, settings, steps, freehand) {
    const { ink, water, dry, diffusion, absorption, pressure } = settings
    device.queue.writeBuffer(
      params,
      0,
      new Float32Array([width, height, ink, water, dry, diffusion, absorption, pressure]),
    )
    const encoder = device.createCommandEncoder()
    for (let n = 0; n < steps; n++) {
      const start = stops[step - 1] ?? 0
      const count = (stops[step] ?? start) - start
      const input = n === 0 && freehand?.length
      if (count || input) {
        const deposit = pass(encoder, fields[current], 'load')
        deposit.setPipeline(mark)
        deposit.setBindGroup(0, brushGroup)
        if (count) {
          deposit.setVertexBuffer(0, geometry)
          deposit.draw(count, 1, start)
        }
        if (input) {
          pen = upload(pen, freehand)
          deposit.setVertexBuffer(0, pen)
          deposit.draw(freehand.length / stride)
        }
        deposit.end()
      }
      const flow = encoder.beginComputePass()
      flow.setPipeline(diffuse)
      flow.setBindGroup(0, spread[current])
      flow.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
      flow.end()
      current = 1 - current
      step++
    }
    const present = pass(encoder, [target])
    present.setPipeline(sheet)
    present.setBindGroup(0, display[current])
    present.draw(3)
    present.end()
    device.queue.submit([encoder.finish()])
  }
  return {
    reset,
    draw,
    dispose() {
      geometry?.destroy()
      pen?.destroy()
      params.destroy()
      textures.forEach((t) => t.destroy())
    },
  }
}

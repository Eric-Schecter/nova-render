import { cameraBasis } from '../../src/Camera.js'

export const landscapeModes = {
  pbr: 'PBR',
  mono: 'Ink wash',
  tint: 'Light color',
  brush: 'Brush strokes',
}

// G-buffer guides include Nova's 1-pixel border. The resolved color does not.
// The guide view is only used by reprojection tests, never by the gallery.
export function createLandscapePass(directory) {
  let device,
    ready,
    pipeline,
    frame,
    parameters,
    mode = 0
  async function build(gpu, format) {
    const response = await fetch(directory + 'ink-landscape.json')
    if (!response.ok) throw Error('Run node scripts/webgpu/generate-ink.mjs first')
    const shader = await response.json()
    device = gpu
    pipeline = await device.createRenderPipelineAsync({
      label: 'Ink landscape',
      layout: 'auto',
      vertex: { module: device.createShaderModule({ code: shader.vert }) },
      fragment: { module: device.createShaderModule({ code: shader.frag }), targets: [{ format }] },
    })
    parameters = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
  }
  return {
    get active() {
      return mode !== 0
    },
    prepare(gpu, format) {
      return (ready ??= build(gpu, format))
    },
    setFrame(name, camera) {
      mode = ['pbr', 'mono', 'tint', 'brush', 'guide'].indexOf(name)
      if (mode < 0) throw Error('Unknown landscape style')
      frame = cameraBasis(camera)
    },
    draw(pass, { color, base, normals, positionAO, revealage }) {
      const { c, right, up, forward } = frame
      const lens = Math.tan((c.verticalFov * Math.PI) / 360)
      device.queue.writeBuffer(
        parameters,
        0,
        new Float32Array([
          ...c.position,
          mode,
          ...forward,
          lens,
          ...right,
          color.width,
          ...up,
          color.height,
        ]),
      )
      pass.setPipeline(pipeline)
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: parameters } },
            ...[color, base, normals, positionAO, revealage].map((tex, i) => ({
              binding: i + 1,
              resource: tex.createView(),
            })),
          ],
        }),
      )
      pass.draw(3)
    },
    dispose() {
      parameters?.destroy()
    },
  }
}

<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { withBase } from 'vitepress'
import shader from '../../../web/examples/sword-card.wgsl?raw'
const canvas = ref(null),
  comparison = ref(6),
  playing = ref(false),
  seconds = ref(0),
  ready = ref(false),
  error = ref('')
let device,
  context,
  pipeline,
  uniform,
  group,
  raf,
  disposed = false,
  origin
function draw() {
  device.queue.writeBuffer(
    uniform,
    0,
    new Float32Array([(seconds.value % 6) / 6, Number(comparison.value)]),
  )
  const cmd = device.createCommandEncoder()
  const pass = cmd.beginRenderPass({
    colorAttachments: [
      {
        view: context.getCurrentTexture().createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: [0, 0, 0, 1],
      },
    ],
  })
  pass.setPipeline(pipeline)
  pass.setBindGroup(0, group)
  pass.draw(3)
  pass.end()
  device.queue.submit([cmd.finish()])
}
function tick(now) {
  seconds.value = ((now - origin) / 1000) % 6
  draw()
  raf = requestAnimationFrame(tick)
}
function toggle() {
  playing.value = !playing.value
  cancelAnimationFrame(raf)
  if (playing.value) {
    origin = performance.now() - seconds.value * 1000
    raf = requestAnimationFrame(tick)
  }
}
onMounted(async () => {
  try {
    const adapter = await navigator.gpu?.requestAdapter()
    if (!adapter) throw Error('WebGPU unavailable')
    device = await adapter.requestDevice()
    if (disposed) {
      device.destroy()
      return
    }
    context = canvas.value.getContext('webgpu')
    const format = navigator.gpu.getPreferredCanvasFormat()
    context.configure({ device, format })
    const module = device.createShaderModule({ code: shader })
    pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
    })
    const entries = []
    for (const file of ['chapel.jpg', 'torso.png', 'cape.png', 'forearm.png', 'weapon.png', 'strike-poses.png']) {
      const response = await fetch(withBase('/sword-card/' + file))
      if (!response.ok) throw Error('Unable to load ' + file)
      const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none' })
      if (disposed) {
        bitmap.close()
        return
      }
      const texture = device.createTexture({
        size: [bitmap.width, bitmap.height],
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      })
      device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [
        bitmap.width,
        bitmap.height,
      ])
      bitmap.close()
      entries.push({ binding: file === 'strike-poses.png' ? 7 : entries.length, resource: texture.createView() })
    }
    uniform = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        ...entries,
        {
          binding: 5,
          resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
        },
        { binding: 6, resource: { buffer: uniform } },
      ],
    })
    draw()
    ready.value = true
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) toggle()
  } catch (e) {
    if (!disposed) error.value = e.message
  }
})
onBeforeUnmount(() => {
  disposed = true
  cancelAnimationFrame(raf)
  device?.destroy()
})
</script>
<template>
  <div>
    <label
      >Comparison
      <select v-model="comparison" :disabled="!ready" @change="draw">
        <option :value="6">Particle slash / Drawn sword stroke</option>
        <option :value="5">Chapel illumination / Particle slash</option>
        <option :value="4">Impact burst / Chapel illumination</option>
        <option :value="3">Scene particles / Impact burst</option>
        <option :value="2">Awakened / Scene particles</option>
        <option :value="1">Restrained / Awakened</option>
        <option :value="0">Still / Restrained</option>
      </select></label
    >
    <div class="labels">
      <span>{{ comparison === 6 ? 'Particle slash' : comparison === 5 ? 'Chapel illumination' : comparison === 4 ? 'Impact burst' : comparison === 3 ? 'Scene particles' : comparison === 2 ? 'Awakened' : comparison ? 'Restrained' : 'Still illustration' }}</span
      ><span>{{ comparison === 6 ? 'Drawn sword stroke' : comparison === 5 ? 'Particle slash' : comparison === 4 ? 'Chapel illumination' : comparison === 3 ? 'Impact burst' : comparison === 2 ? 'Scene particles' : comparison ? 'Awakened' : 'Restrained' }}</span>
    </div>
    <canvas
      ref="canvas"
      width="1080"
      height="720"
      aria-label="Sword knight effect comparison"
    ></canvas
    ><button :disabled="!ready" @click="toggle">{{ playing ? 'Pause' : 'Play' }}</button>
    <label
      >Time
      <input
        type="range"
        v-model.number="seconds"
        min="0"
        max="6"
        step=".01"
        :disabled="!ready || playing"
        @input="draw"
    /></label>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.labels {
  display: grid;
  grid-template-columns: 1fr 1fr;
  text-align: center;
}
.labels span {
  padding: 6px;
}
canvas {
  display: block;
  width: 100%;
  height: auto;
}
button,
label {
  margin: 8px;
}
</style>

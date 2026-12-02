<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { withBase } from 'vitepress'
import { createValley } from '../../../web/examples/valley.js'
const close = ref(false),
  shadows = ref(true),
  mirrors = ref(true)
const canvas = ref(null),
  ready = ref(false),
  playing = ref(false),
  time = ref(0),
  error = ref(''),
  ms = ref(0)
const rendered = ref(-1)
let view,
  dead = false,
  raf,
  busy = false
async function draw() {
  if (!view || busy) return
  busy = true
  try {
    let sampled, sampledShadows, sampledMirrors, sampledClose
    do {
      sampledClose = close.value
      sampled = time.value
      sampledShadows = shadows.value
      sampledMirrors = mirrors.value
      const start = performance.now()
      await view.draw(sampled, sampledShadows, sampledMirrors, sampledClose)
      rendered.value = sampled
      ms.value = Math.round(performance.now() - start)
    } while (
      !dead &&
      (sampledClose !== close.value ||
        sampled !== time.value ||
        sampledShadows !== shadows.value ||
        sampledMirrors !== mirrors.value)
    )
  } catch (e) {
    error.value = e.message
    playing.value = false
  } finally {
    busy = false
  }
}
async function tick(now) {
  if (!playing.value || dead) return
  time.value = ((now - origin) / 1000) % 6
  await draw()
  if (playing.value && !dead) raf = requestAnimationFrame(tick)
}
let origin = 0
function toggle() {
  playing.value = !playing.value
  cancelAnimationFrame(raf)
  if (playing.value) {
    origin = performance.now() - time.value * 1000
    raf = requestAnimationFrame(tick)
  }
}
onMounted(async () => {
  try {
    const v = await createValley(canvas.value, withBase('/generated/'))
    if (dead) {
      v.dispose()
      return
    }
    view = v
    await draw()
    ready.value = true
  } catch (e) {
    error.value = e.message
  }
})
onBeforeUnmount(() => {
  dead = true
  playing.value = false
  cancelAnimationFrame(raf)
  view?.dispose()
})
</script>
<template>
  <div>
    <canvas
      ref="canvas"
      width="640"
      height="360"
      aria-label="Valley scene"
      style="width: 100%; aspect-ratio: 16/9"
    ></canvas>
    <button :disabled="!ready" @click="toggle">{{ playing ? 'Pause' : 'Play' }}</button>
    <label
      >Camera time
      <input
        v-model.number="time"
        :disabled="!ready || playing"
        type="range"
        min="0"
        max="6"
        step=".01"
        @input="draw"
    /></label>
    <label><input type="checkbox" v-model="shadows" @change="draw" /> Shadows</label>
    <label><input type="checkbox" v-model="mirrors" @change="draw" /> Mirrored trees</label>
    <label><input type="checkbox" v-model="close" @change="draw" /> Rock close-up</label>
    <output :data-time="rendered">{{ ms }} ms</output>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>

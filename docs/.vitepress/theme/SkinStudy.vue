<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { withBase } from 'vitepress'
import { createSkinStudy } from '../../../web/examples/skin-study.js'

const props = defineProps({ inkStudy: Boolean })
const canvas = ref(null)
const error = ref('')
const ready = ref(false)
const radius = ref(1)
const styles = [
  ['cel', 'Cel shading'],
  ['line', 'Technical line art'],
  ['ink', 'Pencil hatching'],
  ['manga', 'Manga halftone'],
  ['watercolor', 'Watercolor'],
  ['paint', 'Painterly strokes'],
  ['pixel', 'Pixel palette'],
  ['paper', 'Cut paper'],
]
const mode = ref(props.inkStudy ? 'cel' : 'sss')
const warmth = ref(0.85)
const angle = ref(0.8)
let study,
  observer,
  disposed = false,
  yaw = 0.25,
  drag = null

function draw() {
  study?.draw({
    mode: mode.value,
    radius: radius.value,
    warmth: warmth.value,
    angle: angle.value,
    yaw,
  })
}

function beginDrag(event) {
  drag = event.clientX
  event.currentTarget.setPointerCapture(event.pointerId)
}

function orbit(event) {
  if (drag === null) return
  yaw += (event.clientX - drag) * 0.009
  drag = event.clientX
  draw()
}

onMounted(async () => {
  try {
    const result = await createSkinStudy(canvas.value, withBase('/skin-study/'))
    if (disposed) return result.dispose()
    study = result
    observer = new ResizeObserver(draw)
    observer.observe(canvas.value)
    draw()
    ready.value = true
  } catch (e) {
    if (!disposed) error.value = e.message
  }
})
onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  study?.dispose()
})
</script>

<template>
  <div class="skin-study">
    <canvas
      ref="canvas"
      :aria-label="inkStudy ? 'NPR style comparison' : 'Scanned head skin shading comparison'"
      @pointerdown="beginDrag"
      @pointermove="orbit"
      @pointerup="drag = null"
      @pointercancel="drag = null"
    />
    <div class="controls" v-if="ready">
      <label>
        Shading
        <select v-model="mode" @change="draw">
          <option value="pbr">PBR</option>
          <template v-if="inkStudy"
            ><option v-for="[value, label] in styles" :key="value" :value="value">
              {{ label }}
            </option></template
          >
          <option v-if="!inkStudy" value="sss">PBR + SSS</option>
          <option v-if="!inkStudy" value="toon">Stylized skin</option>
        </select>
      </label>
      <label v-if="mode === 'sss'">
        Scatter radius
        <input v-model.number="radius" type="range" min=".3" max="2" step=".05" @input="draw" />
      </label>
      <label v-if="mode === 'toon'">
        Skin warmth
        <input v-model.number="warmth" type="range" min="0" max="1" step=".01" @input="draw" />
      </label>
      <label
        >Key light angle
        <input v-model.number="angle" type="range" min="-2.7" max="2.7" step=".05" @input="draw"
      /></label>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!ready" role="status">Loading scan…</p>
  </div>
</template>

<style scoped>
.skin-study {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
}
canvas {
  width: 100%;
  height: clamp(350px, 60vw, 590px);
  display: block;
  touch-action: none;
  background: #0e1118;
}
.controls {
  display: flex;
  padding: 14px;
  gap: 12px 25px;
  flex-wrap: wrap;
}
label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}
p {
  padding: 0 14px;
}
</style>

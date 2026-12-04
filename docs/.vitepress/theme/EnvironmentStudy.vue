<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { createEnvironmentStudy } from '../../../web/examples/environment-studies.js'

const props = defineProps({
  scene: { type: Number, required: true },
  label: { type: String, required: true },
})
const canvas = ref(null)
const stylized = ref(false)
const refraction = ref(true)
const reflection = ref(true)
const contactFoam = ref(true)
const waterOutput = ref(0)
const geometric = ref(0)
const scattering = ref(false)
const elevation = ref(65)
const ready = ref(false)
const error = ref('')
const detailed = ref(false)
const low = ref(false)
const seconds = ref(0)
const playing = ref(false)
let animation
function play() {
  playing.value = !playing.value
  cancelAnimationFrame(animation)
  if (!playing.value) return
  let previous = performance.now()
  function tick(now) {
    seconds.value = (seconds.value + (now - previous) / 1000) % 6
    previous = now
    draw()
    animation = requestAnimationFrame(tick)
  }
  animation = requestAnimationFrame(tick)
}
let study
let observer
let disposed = false

function draw() {
  study?.draw(
    stylized.value,
    geometric.value,
    scattering.value,
    elevation.value,
    detailed.value,
    low.value,
    seconds.value,
    contactFoam.value,
    waterOutput.value,
    refraction.value,
    reflection.value,
  )
}

function chooseSky(value) {
  scattering.value = value
  draw()
}

function chooseGeometry(value) {
  cancelAnimationFrame(animation)
  geometric.value = value
  function frame() {
    draw()
    if (value === 2) animation = requestAnimationFrame(frame)
  }
  frame()
}

function choose(value) {
  stylized.value = value
  draw()
}

onMounted(async () => {
  try {
    const result = await createEnvironmentStudy(canvas.value, props.scene)
    if (disposed) {
      result.dispose()
      return
    }
    study = result
    draw()
    observer = new ResizeObserver(draw)
    observer.observe(canvas.value)
    ready.value = true
  } catch (reason) {
    if (!disposed) error.value = reason.message
  }
})

onBeforeUnmount(() => {
  cancelAnimationFrame(animation)
  disposed = true
  observer?.disconnect()
  study?.dispose()
})
</script>

<template>
  <div class="environment-study">
    <div class="controls" role="group" aria-label="Rendering style">
      <button type="button" :disabled="!ready" :aria-pressed="!stylized" @click="choose(false)">
        PBR
      </button>
      <button type="button" :disabled="!ready" :aria-pressed="stylized" @click="choose(true)">
        NPR
      </button>
    </div>
    <div v-if="scene === 0" class="controls" role="group" aria-label="Sky model">
      <button
        type="button"
        :disabled="!ready"
        :aria-pressed="!scattering"
        @click="chooseSky(false)"
      >
        Gradient
      </button>
      <button type="button" :disabled="!ready" :aria-pressed="scattering" @click="chooseSky(true)">
        Atmosphere
      </button>
      <label
        >Sun elevation
        <input
          v-model.number="elevation"
          type="range"
          min="0"
          max="65"
          step=".5"
          :disabled="!ready"
          @input="draw"
        />
        {{ elevation }}°</label
      >
    </div>
    <div v-if="scene === 1" class="controls" role="group" aria-label="Wave geometry">
      <button
        v-for="option in [
          { value: 0, label: 'Flat normal waves' },
          { value: 1, label: 'Gerstner geometry' },
          { value: 2, label: 'Interactive ripples' },
        ]"
        :key="option.label"
        type="button"
        :disabled="!ready"
        :aria-pressed="geometric === option.value"
        @click="chooseGeometry(option.value)"
      >
        {{ option.label }}
      </button>
    </div>
    <div v-if="scene === 2" class="controls">
      <label
        >Terrain
        <select v-model="detailed" @change="draw">
          <option :value="false">Simple</option>
          <option :value="true">Ridged</option>
        </select></label
      >
      <label
        >Camera
        <select v-model="low" @change="draw">
          <option :value="false">Distant</option>
          <option :value="true">Close</option>
        </select></label
      >
    </div>
    <div v-if="scene === 3" class="controls">
      <label
        >Vegetation
        <select v-model="detailed" @change="draw">
          <option :value="false">Simple</option>
          <option :value="true">Layered</option>
        </select></label
      >
      <label
        >Camera
        <select v-model="low" @change="draw">
          <option :value="false">Backlight</option>
          <option :value="true">Low tracking</option>
        </select></label
      >
      <button type="button" :disabled="!ready" @click="play">
        {{ playing ? 'Pause' : 'Play' }}
      </button>
      <label
        >Time
        <input type="range" min="0" max="6" step="0.01" v-model.number="seconds" @input="draw"
      /></label>
    </div>
    <div v-if="scene === 1 && geometric === 2" class="controls">
      <label><input type="checkbox" v-model="contactFoam" :disabled="waterOutput !== 0" @change="draw" /> Contact foam</label>
      <label><input type="checkbox" v-model="reflection" @change="draw" /> Breakwater reflection (SSR)</label>
      <label><input type="checkbox" v-model="refraction" @change="draw" /> Water refraction</label>
      <label>Water output
        <select v-model.number="waterOutput" @change="draw">
          <option :value="0">Final color</option><option :value="1">Depth gap (0–1.2 m)</option><option :value="2">Contact foam mask</option><option :value="3">Underwater hit coordinates</option>
        </select>
      </label>
    </div>
    <p v-if="scene === 1 && geometric === 2">
      Click or tap the water near the breakwater to send a ripple toward it.
    </p>
    <canvas
      @pointerdown="
        (event) =>
          geometric === 2 &&
          study.drop(event.offsetX / canvas.clientWidth, event.offsetY / canvas.clientHeight)
      "
      ref="canvas"
      :aria-label="label"
    />
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.environment-study {
  overflow: hidden;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
}
.controls {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  padding: 10px;
}
button {
  min-width: 64px;
  padding: 5px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 7px;
  font-size: 14px;
}
button[aria-pressed='true'] {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}
button:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
}
canvas {
  display: block;
  width: 100%;
  height: clamp(260px, 43vw, 495px);
  background: #18283b;
}
p {
  padding: 0 12px;
}
</style>

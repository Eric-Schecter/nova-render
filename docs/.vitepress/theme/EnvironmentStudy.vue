<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { createEnvironmentStudy } from '../../../web/examples/environment-studies.js'

const props = defineProps({
  scene: { type: Number, required: true },
  label: { type: String, required: true },
})
const canvas = ref(null)
const stylized = ref(false)
const geometric = ref(false)
const scattering = ref(false)
const elevation = ref(65)
const ready = ref(false)
const error = ref('')
let study
let observer
let disposed = false

function draw() {
  study?.draw(stylized.value, geometric.value, scattering.value, elevation.value)
}

function chooseSky(value) {
  scattering.value = value
  draw()
}

function chooseGeometry(value) {
  geometric.value = value
  draw()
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
          { value: false, label: 'Flat normal waves' },
          { value: true, label: 'Gerstner geometry' },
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
    <canvas ref="canvas" :aria-label="label" />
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

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { withBase } from 'vitepress'
import { showToon } from '../../../web/examples/toon.js'

const props = defineProps({ kind: { type: String, required: true } })
const canvas = ref()
const ready = ref(false)
const updating = ref(false)
const error = ref('')
const mix = ref(1),
  warmth = ref(0.85),
  rim = ref(0.65),
  anisotropy = ref(0.78)
let demo,
  observer,
  disposed = false,
  pending = false

async function update() {
  pending = true
  if (!demo || updating.value) return
  updating.value = true
  try {
    while (pending && !disposed) {
      pending = false
      await demo.update({
        mix: mix.value,
        warmth: warmth.value,
        rim: rim.value,
        anisotropy: anisotropy.value,
      })
    }
    error.value = ''
  } catch (e) {
    if (!disposed) error.value = e.message
  } finally {
    updating.value = false
  }
}

onMounted(async () => {
  try {
    const result = await showToon(canvas.value, withBase('/generated/'), props.kind)
    if (disposed) return result.renderer.dispose()
    demo = result
    ready.value = true
    observer = new ResizeObserver(() => {
      if (!updating.value)
        demo.renderer.drawFrame().catch((e) => {
          if (!disposed) error.value = e.message
        })
    })
    observer.observe(canvas.value)
  } catch (e) {
    if (!disposed) error.value = e.message
  }
})
onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  demo?.renderer.dispose()
})
</script>

<template>
  <div class="toon-demo" :aria-busy="!ready || updating">
    <canvas ref="canvas" :aria-label="`Interactive ${kind} material preview`" />
    <div class="toon-controls">
      <label
        >PBR → Toon <output>{{ mix.toFixed(2) }}</output>
        <input
          v-model.number="mix"
          type="range"
          min="0"
          max="1"
          step="0.01"
          :disabled="!ready"
          @change="update"
        />
      </label>
      <label v-if="kind !== 'hair'"
        >Skin warmth <output>{{ warmth.toFixed(2) }}</output>
        <input
          v-model.number="warmth"
          type="range"
          min="0"
          max="1"
          step="0.01"
          :disabled="!ready"
          @change="update"
        />
      </label>
      <label
        >Rim strength <output>{{ rim.toFixed(2) }}</output>
        <input
          v-model.number="rim"
          type="range"
          min="0"
          max="2"
          step="0.01"
          :disabled="!ready"
          @change="update"
        />
      </label>
      <label v-if="kind === 'hair'"
        >Anisotropy <output>{{ anisotropy.toFixed(2) }}</output>
        <input
          v-model.number="anisotropy"
          type="range"
          min="0"
          max="1"
          step="0.01"
          :disabled="!ready"
          @change="update"
        />
      </label>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!ready" role="status">Loading WebGPU preview…</p>
  </div>
</template>

<style scoped>
.toon-demo {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
}
canvas {
  display: block;
  width: 100%;
  height: clamp(330px, 52vw, 530px);
  background: #151925;
  touch-action: none;
}
.toon-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 22px;
  padding: 14px 18px;
}
label {
  flex: 1 1 155px;
  font-size: 14px;
}
output {
  float: right;
  font-variant-numeric: tabular-nums;
}
input {
  display: block;
  width: 100%;
  accent-color: var(--vp-c-brand-1);
}
p {
  margin: 0;
  padding: 0 18px 12px;
}
</style>

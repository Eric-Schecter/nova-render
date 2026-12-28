<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { withBase } from 'vitepress'
import { createValley } from '../../../web/examples/valley.js'
import { landscapeModes } from '../../../web/examples/ink/landscape-pass.js'

const props = defineProps({ ink: Boolean })
const mode = ref(props.ink ? 'mono' : 'pbr')
const result = ref({})
const branches = ref(props.ink)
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
function selectStyle(key) {
  mode.value = key
  draw()
}
async function draw() {
  if (!view || busy) return
  busy = true
  try {
    let sampled, sampledShadows, sampledMirrors, sampledClose, sampledMode, sampledBranches
    do {
      sampledBranches = branches.value
      sampledMode = mode.value
      sampledClose = close.value
      sampled = time.value
      sampledShadows = shadows.value
      sampledMirrors = mirrors.value
      const start = performance.now()
      const timing = await view.draw(
        sampled,
        sampledShadows,
        sampledMirrors,
        sampledClose,
        sampledMode,
        sampledBranches,
      )
      result.value = {
        mode: sampledMode,
        close: sampledClose,
        detailed: sampledBranches,
        gpu: timing?.gpuMs,
      }
      rendered.value = sampled
      ms.value = Math.round((performance.now() - start) * 10) / 10
    } while (
      !dead &&
      (sampledBranches !== branches.value ||
        sampledMode !== mode.value ||
        sampledClose !== close.value ||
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
    const v = await createValley(canvas.value, withBase('/generated/'), { ink: props.ink })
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
  <div :class="{ 'ink-valley': ink }">
    <div v-if="ink" class="styles">
      <button
        v-for="(title, key) in landscapeModes"
        :key="key"
        :data-mode="key"
        :aria-pressed="key === mode"
        :disabled="!ready"
        @click="selectStyle(key)"
      >
        {{ title }}
      </button>
    </div>
    <canvas
      :data-landscape="ink ? '' : undefined"
      ref="canvas"
      width="640"
      height="360"
      aria-label="Valley scene"
      style="width: 100%; aspect-ratio: 16/9"
    ></canvas>
    <div class="transport">
      <button :disabled="!ready" @click="toggle">{{ playing ? 'Pause' : 'Play' }}</button>
      <label
        >Camera time
        <input
          v-model.number="time"
          :disabled="!ready || playing"
          aria-label="Camera time"
          type="range"
          min="0"
          max="6"
          step=".01"
          @input="draw"
      /></label>
      <label v-if="ink"
        ><input type="checkbox" v-model="branches" @change="draw" /> Detailed pines</label
      >
      <label><input type="checkbox" v-model="shadows" @change="draw" /> Shadows</label>
      <label><input type="checkbox" v-model="mirrors" @change="draw" /> Mirrored trees</label>
      <label
        ><input type="checkbox" aria-label="Rock close-up" v-model="close" @change="draw" /> Rock
        close-up</label
      >
      <output
        :data-time="rendered"
        :data-mode="result.mode"
        :data-close="String(result.close)"
        :data-detailed="String(result.detailed)"
        :data-ms="ms"
        :data-gpu="result.gpu"
      >
        {{ ms }} ms
        <span v-if="ink && result.gpu != null"> · GPU {{ result.gpu.toFixed(1) }} ms</span>
      </output>
    </div>
    <p v-if="ink && !ready && !error" role="status">Preparing terrain and ink…</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.ink-valley .styles,
.ink-valley .transport {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  margin: 14px 0;
  font-size: 14px;
}
.ink-valley button {
  border: 1px solid var(--vp-c-divider);
  border-radius: 5px;
  padding: 4px 12px;
}
.ink-valley button[aria-pressed='true'] {
  background: #964732;
  color: #fff;
  border-color: transparent;
}
.ink-valley label {
  display: flex;
  align-items: center;
  gap: 5px;
}
.ink-valley output {
  margin-left: auto;
  color: var(--vp-c-text-2);
  font-variant-numeric: tabular-nums;
}
.ink-valley input {
  accent-color: #a04c37;
}
.ink-valley canvas {
  display: block;
}
</style>

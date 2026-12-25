<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import { createRenderer } from '../../../web/src/Nova.js'
import { mountOceanDemo } from '../../../web/examples/ocean.js'
import '../../../web/examples/ocean.css'

const root = ref(null)
let demo
let disposed = false

onMounted(async () => {
  try {
    demo = await mountOceanDemo(root.value, {
      createRenderer,
      shaderDirectory: withBase('/generated/'),
      boatURL: withBase('/ocean/Mariner.glb'),
    })
    if (disposed) demo.dispose()
  } catch (error) {
    if (!disposed) root.value.textContent = 'Ocean could not start. ' + error.message
  }
})
onBeforeUnmount(() => {
  disposed = true
  demo?.dispose()
})
</script>

<template>
  <div ref="root" data-ocean-demo>Loading ocean…</div>
</template>

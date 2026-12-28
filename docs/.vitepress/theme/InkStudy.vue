<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import { mountInk } from '../../../web/examples/ink/study.js'
import '../../../web/examples/ink/study.css'

const host = ref(null)
let demo
let unmounted = false
onMounted(async () => {
  try {
    demo = await mountInk(host.value, withBase('/generated/ink.json'))
    if (unmounted) demo.dispose()
  } catch (error) {
    if (!unmounted) host.value.textContent = error.message
  }
})
onBeforeUnmount(() => {
  unmounted = true
  demo?.dispose()
})
</script>

<template>
  <div ref="host" class="ink-study">Preparing paper…</div>
</template>

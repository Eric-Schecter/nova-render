import { parseGLB } from './GLTFLoader.js'
import { createAnimationPlayer } from './AnimationData.js'
import { PickMesh, pickStrategy } from './Picking.js'

self.onmessage = async ({ data: { blob, options } }) => {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined' ||
      typeof DecompressionStream === 'undefined') {
    self.postMessage({ unavailable: true })
    return
  }
  try {
    const data = await parseGLB(await blob.arrayBuffer(), { pack: false, materialVariant: options.materialVariant })
    const result = { data }
    const buffers = new Set([data.vertices.buffer])
    if (data.animation) {
      createAnimationPlayer(data)
      // The importer closure and the per-corner input objects are no longer needed.
      delete data.animation.addVertex
      delete data.animation.vertices
      buffers.add(data.skinInputs.buffer)
      buffers.add(data.jointMatrices.buffer)
    }
    for (const material of data.materials)
      for (const field of Object.values(material))
        if (field?.pixels) {
          buffers.add(field.pixels.buffer)
          if (field.ktx2) buffers.add(field.ktx2.buffer)
        }
    if (!options.single) {
      const mesh = new PickMesh(data, pickStrategy(data, options.strategy))
      Object.assign(result, mesh.toBuffers())
      buffers.add(result.bounds.buffer)
      buffers.add(result.triangles.buffer)
      if (options.shadows) {
        result.shadowData = mesh.shadowRecords()
        buffers.add(result.shadowData.buffer)
      }
    }
    self.postMessage(result, [...buffers])
  } catch (error) {
    self.postMessage({ error: error.message || String(error) })
  }
}

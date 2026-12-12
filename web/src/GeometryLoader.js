import { fetchGLB, parseGLB } from './GLTFLoader.js'
import { packMaterials } from './MaterialData.js'

// One serial worker per import. Avoid starting it for tiny helpers and
// keep fetch in the caller's realm for relative URLs and Blob lifetimes.
const workerThreshold = 256 * 1024

export class GeometryLoader {
  #worker
  #disabled = typeof Worker === 'undefined'

  async load(url, options = {}) {
    const response = await fetchGLB(url)
    const parse = async (body) => ({
      data: await parseGLB(await body.arrayBuffer(), { pack: false, materialVariant: options.materialVariant }),
    })
    if (this.#disabled) return parse(response)
    const blob = await response.blob()
    if (blob.size >= workerThreshold) {
      let result
      try {
        this.#worker ??= new Worker(new URL('./GeometryWorker.js', import.meta.url), { type: 'module' })
        const worker = this.#worker
        result = await new Promise((resolve, reject) => {
          worker.onmessage = (event) => resolve(event.data)
          worker.onerror = (event) => {
            event.preventDefault()
            reject(event)
          }
          worker.onmessageerror = reject
          worker.postMessage({ blob, options })
        })
      } catch {
        // A blocked worker or unavailable module must not prevent loading.
        // Sending the immutable Blob keeps the input available without a refetch.
      }
      if (result?.error) throw Error(result.error)
      if (result?.data) return result
      this.dispose()
      this.#disabled = true
    }
    return parse(blob)
  }

  dispose() {
    this.#worker?.terminate()
    this.#worker = undefined
  }
}

export async function loadSingleModel(url, { materialVariant } = {}) {
  const loader = new GeometryLoader()
  try {
    const { data } = await loader.load(url, { materialVariant, single: true })
    return packMaterials(data)
  } finally {
    loader.dispose()
  }
}

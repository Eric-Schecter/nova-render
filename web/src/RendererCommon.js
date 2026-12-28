// The two browser backends share framebuffer-pixel sizing and input semantics.
export function resizeCanvas(canvas, scale, maxSize) {
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return null
  const ratio = (window.devicePixelRatio || 1) * scale
  const size = (n) => Math.min(maxSize, Math.max(1, Math.round(n * ratio)))
  const width = size(rect.width)
  const height = size(rect.height)
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  return { width, height }
}

export function validateRenderScale(scale) {
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1)
    throw Error('Render scale must be greater than 0 and at most 1')
}

export function copyClearColor(color) {
  if (
    !Array.isArray(color) ||
    color.length !== 4 ||
    !color.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
  )
    throw Error('Clear color requires four numbers in [0,1]')
  return [...color]
}

// Only source-only editor requests need the development server. Never silently
// recompile a stale production bundle when a backend-specific stage is absent.
export async function triangleStages(shader, backend) {
  let data = shader
  if (!shader.vert && !shader.frag && !shader.glsl && typeof shader.source === 'string') {
    const response = await fetch('/__nova/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: shader.source, backend }),
    })
    data = await response.json()
    if (!response.ok) throw Error(data.error || 'HLSL compilation failed')
  }
  const stages = backend === 'webgl2' ? data.glsl : data
  if (!stages?.vert || !stages.frag)
    throw Error(`Missing ${backend} triangle shader stages. Rebuild or update triangle.json.`)
  return stages
}

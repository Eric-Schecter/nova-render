import { readFile, mkdir, writeFile, rm } from 'node:fs/promises'
import { compile as compileShader, readMaterialShader } from './compiler.mjs'
// Repository kernels are larger than editable snippets; HTTP compilation keeps its 64 KiB limit.
const compile = (source, options = {}) =>
  compileShader(source, { ...options, maxSourceBytes: 262144 })
const result = await compile(await readFile('render/shaders/triangle.hlsl', 'utf8'))
await mkdir('docs/public/generated', { recursive: true })
await writeFile('docs/public/generated/triangle.json', JSON.stringify(result))
console.log('HLSL → SPIR-V → WGSL generated')

const modelSource = await readMaterialShader('model')
const disableSheen = '#define NOVA_DISABLE_SHEEN 1\n'
const model = await compile(modelSource, { model: true })
const modelNoSheen = await compile(disableSheen + modelSource, { model: true, optimizeModel: true })
await writeFile('docs/public/generated/model-no-sheen.json', JSON.stringify(modelNoSheen))
await writeFile('docs/public/generated/model.json', JSON.stringify(model))
await writeFile(
  'docs/public/generated/DamagedHelmet.glb',
  await readFile('assets/DamagedHelmet/DamagedHelmet.glb'),
)
console.log('Model HLSL and GLB generated for WebGPU')

const sky = await compile(await readMaterialShader('model'), {
  model: true,
  sky: true,
})
await writeFile('docs/public/generated/skybox.json', JSON.stringify(sky))
console.log('Skybox HLSL and prefiltered HDR environment generated')

for (const name of [
  'Avocado',
  'BoomBox',
  'CornellBox',
  'CornellIndirect',
  'CornellGlossy',
  'CornellCaustics',
  'WeekendSpheres',
  'SkinningRobot',
  'Fox',
]) {
  await writeFile(`docs/public/generated/${name}.glb`, await readFile(`assets/${name}/${name}.glb`))
}
// Standard binary MIME avoids on-demand text/Brotli compression in static preview.
for (const name of ['venice_sunset', 'kloppenheim_06', 'studio_small_09']) {
  await writeFile(
    `docs/public/generated/${name}.bin`,
    await readFile(`assets/Environment/${name}.nenv`),
  )
  await rm(`docs/public/generated/${name}.nenv`, { force: true })
}

await mkdir('docs/public/generated/showroom', { recursive: true })
for (const name of ['CarConcept.glb', 'Ground.glb', 'CleanStudio.nenv', 'QuarryClouds.nenv']) {
  await writeFile(
    'docs/public/generated/showroom/' + name.replace('.nenv', '.bin'),
    await readFile('assets/CarConcept/' + name),
  )
}

const pathSource = await readMaterialShader('pathtrace')
const path = await compile(pathSource, { compute: true })
const plainPath = await compile('#define NOVA_PT_ONLY 1\n' + pathSource, { compute: true })
path.pathCompute = plainPath.compute
await writeFile('docs/public/generated/pathtrace.json', JSON.stringify(path))
const present = await compile(await readFile('render/shaders/pathpresent.hlsl', 'utf8'))
await writeFile('docs/public/generated/pathpresent.json', JSON.stringify(present))
console.log('BVH path tracing HLSL → WGSL generated')

const denoise = await compile(await readMaterialShader('pathtrace'), {
  compute: true,
  computeEntry: 'DenoiseMain',
})
await writeFile('docs/public/generated/denoise.json', JSON.stringify(denoise))

const skinning = await compile(await readMaterialShader('model'), {
  compute: true,
  computeEntry: 'SkinningCSMain',
})
await writeFile('docs/public/generated/skinning.json', JSON.stringify(skinning))

for (const [name, entry] of [
  ['photon-clear', 'PhotonClear'],
  ['photon-trace', 'PhotonMain'],
  ['mlt-bootstrap', 'MLTBootstrap'],
  ['mlt-reduce', 'MLTReduce'],
  ['mlt-mutate', 'MLTMutate'],
]) {
  const shader = await compile(await readMaterialShader('pathtrace'), {
    compute: true,
    computeEntry: entry,
  })
  await writeFile(`docs/public/generated/${name}.json`, JSON.stringify(shader))
}

const aoSource = (await readFile('render/shaders/ambient-occlusion.hlsl', 'utf8')).replace(
  '#include "pathtrace.hlsl"',
  await readMaterialShader('pathtrace'),
)
for (const [name, entry] of [
  ['ao-prepare', 'AOPrepare'],
  ['ao-pyramid', 'AOPyramid'],
  ['ao-main', 'AOMain'],
  ['ao-filter', 'AOFilter'],
]) {
  const shader = await compile(aoSource, { compute: true, computeEntry: entry })
  await writeFile(`docs/public/generated/${name}.json`, JSON.stringify(shader))
}
await writeFile(
  'docs/public/generated/SponzaWhite.glb',
  await readFile('assets/SponzaWhite/SponzaWhite.glb'),
)

// Built-in AA library only: flatten vendored headers, preserve original notices on disk.
const aaSource = await readFile('render/shaders/antialiasing.hlsl', 'utf8')
for (const pass of [0, 1, 2, 3, 4, 5, 6, 7, 8, 30]) {
  let source = aaSource.replace(
    '#include "texture-filtering.hlsli"',
    await readFile('render/shaders/texture-filtering.hlsli', 'utf8'),
  )
  for (const [file, needed] of [
    ['third_party/fxaa/FXAA.hlsli', pass === 2],
    ['third_party/smaa/SMAA.hlsl', pass >= 4 && pass <= 6],
  ]) {
    const text = needed ? await readFile('render/shaders/' + file, 'utf8') : ''
    source = source.replace(
      '#include "' + file + '"',
      text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''),
    )
  }
  const shader = await compile('#define AA_PASS ' + pass + '\n' + source)
  await writeFile('docs/public/generated/aa-' + pass + '.json', JSON.stringify(shader))
}
for (const [name, channels] of [
  ['Area', 2],
  ['Search', 1],
]) {
  const text = await readFile('assets/AntiAliasing/' + name + 'Tex.h', 'utf8')
  const bytes = [...text.matchAll(/0x([0-9a-f]{2})/gi)].map((m) => parseInt(m[1], 16))
  const rgba = new Uint8Array((bytes.length / channels) * 4)
  for (let i = 0; i < bytes.length / channels; i++) {
    for (let c = 0; c < channels; c++) rgba[i * 4 + c] = bytes[i * channels + c]
    rgba[i * 4 + 3] = 255
  }
  await writeFile('docs/public/generated/smaa-' + name.toLowerCase() + '.bin', rgba)
}
console.log('AA HLSL and SMAA reference tables generated')

// A Pages build can reuse the tested raster binaries from a matching SDK release.
const rasterBundle = process.env.NOVA_WEB_RASTER_BUNDLE
async function writeRasterPass(name, source, options) {
  const output = 'docs/public/generated/' + name + '.json'
  let data = rasterBundle
    ? await readFile(rasterBundle + '/' + name + '.json', 'utf8')
    : JSON.stringify(await compile(source, options))
  // Ship both fragment programs in the same preloaded asset. Only the one
  // selected by the current lights is submitted to WebGPU for compilation.
  if (['model-aa-no-sheen', 'model-deferred-raster-no-sheen', 'model-oit-no-sheen'].includes(name)) {
    const shader = JSON.parse(data)
    if (!shader.directionalFrag) {
      const directional = await compile('#define NOVA_DIRECTIONAL_ONLY 1\n' + source, options)
      shader.directionalFrag = directional.frag
      data = JSON.stringify(shader)
    }
  }
  await writeFile(output, data)
}

const blueNoiseSource =
  '#define NOVA_HYBRID_BLUE_NOISE 1\n' +
  (await readFile('render/shaders/ao-blue-noise.hlsli', 'utf8'))
const rasterSource =
  '#define NOVA_RASTER_AA 1\n' + (await readMaterialShader('model'))
for (const [name, vertexEntry, fragmentEntry] of [
  ['model-aa', 'VSMain', 'PSMain'],
  ['model-gbuffer', 'VSMain', 'GBufferPSMain'],
  ['model-oit', 'VSMain', 'OITPSMain'],
  ['model-deferred-raster', 'SkyVSMain', 'DeferredPSMain'],
  ['model-deferred', 'SkyVSMain', 'DeferredPSMain'],
  ['model-deferred-half', 'SkyVSMain', 'DeferredPSMain'],
  ['model-hybrid-ao', 'SkyVSMain', 'HybridAOPSMain'],
  ['model-hybrid-reflection', 'SkyVSMain', 'HybridReflectionPSMain'],
  // Raster never enables Hybrid blue noise. Exclude the indexed rank table
  // at compile time, even for the full-resolution diagnostic replay.
  ['model-raster-shadow', 'SkyVSMain', 'HybridShadowPSMain'],
  ['model-hybrid-shadow', 'SkyVSMain', 'HybridShadowPSMain'],
  ['model-hybrid-shadow-compact', 'SkyVSMain', 'HybridShadowPSMain'],
  ['sky-aa', 'SkyVSMain', 'SkyPSMain'],
  ['model-motion', 'MotionVSMain', 'MotionPSMain'],
  ['sky-motion', 'SkyVSMain', 'SkyMotionPSMain'],
]) {
  // The Hybrid visibility kernel needs inlining to retain storage-matrix layout
  // through Naga's function-local struct lowering. Covered by native/Web ray parity.
  const source =
    name === 'model-deferred-half'
      ? '#define NOVA_HALF_REFLECTIONS 1\n' + rasterSource
      : name === 'model-hybrid-shadow-compact'
        ? '#define NOVA_COMPACT_SHADOWS 1\n' + rasterSource
        : rasterSource
  const shaderSource = [
    'model-hybrid-ao',
    'model-hybrid-shadow',
    'model-hybrid-shadow-compact',
    'model-hybrid-reflection',
  ].includes(name)
    ? blueNoiseSource + source
    : name === 'model-deferred-raster'
      ? '#define NOVA_DEFERRED_RASTER_ONLY 1\n' + source
      : source
  await writeRasterPass(name, shaderSource, {
    model: true,
    vertexEntry,
    fragmentEntry,
    optimizeModel: name === 'model-raster-shadow' || name.startsWith('model-hybrid-') || name.startsWith('model-deferred'),
  })
  if (['model-aa', 'model-oit', 'model-deferred-raster', 'model-deferred', 'model-deferred-half', 'model-hybrid-reflection'].includes(name)) {
    await writeRasterPass(name + '-no-sheen', disableSheen + shaderSource, {
      model: true, vertexEntry, fragmentEntry, optimizeModel: true,
    })
  }
}

for (const [name, computeEntry, define] of [
  ['classify', 'HybridShadowClassifyCS', '#define NOVA_SHADOW_CLASSIFY 1\n'],
  ['trace', 'HybridShadowTraceCS', ''],
]) {
  const shader = await compile(
    '#define NOVA_SPARSE_SHADOWS 1\n' + define + blueNoiseSource + rasterSource,
    { compute: true, computeEntry, optimizeCompute: true },
  )
  await writeFile('docs/public/generated/model-shadow-' + name + '.json', JSON.stringify(shader))
}

for (const [suffix, prefix] of [['', ''], ['-no-sheen', disableSheen]]) {
  if (rasterBundle) {
    await writeRasterPass('model-probes' + suffix)
    continue
  }
  const source = prefix + rasterSource
  const probeSource = '#define NOVA_HYBRID_PROBES 1\n' + source
  const compute = { compute: true, computeEntry: 'HybridProbeUpdateCS', optimizeCompute: true }
  const deferred = {
    model: true, vertexEntry: 'SkyVSMain', fragmentEntry: 'DeferredPSMain', optimizeModel: true,
  }
  const probeUpdate = await compile(source, compute)
  const shared = await compile('#define NOVA_SHARED_PROBE_RAYS 1\n' + source, compute)
  const shading = await compile(probeSource, deferred)
  const half = await compile('#define NOVA_HALF_REFLECTIONS 1\n' + probeSource, deferred)
  const reflections = await compile(blueNoiseSource + probeSource, {
    ...deferred, fragmentEntry: 'HybridReflectionPSMain',
  })
  await writeFile(
    'docs/public/generated/model-probes' + suffix + '.json',
    JSON.stringify({
      compute: probeUpdate.compute,
      sharedCompute: shared.compute,
      vert: shading.vert,
      frag: shading.frag,
      halfFrag: half.frag,
      reflectionFrag: reflections.frag,
    }),
  )
}

for (const pass of [9, 10]) {
  const data = await compile(
    '#define AA_PASS ' + pass + '\n' + (await readFile('render/shaders/shadows.hlsl', 'utf8')),
  )
  await writeFile('docs/public/generated/aa-' + pass + '.json', JSON.stringify(data))
}
console.log('Shadow map and shadow scene HLSL generated')

for (let pass = 11; pass <= 16; pass++) {
  const data = await compile(
    '#define AA_PASS ' +
      pass +
      '\n' +
      (await readFile('render/shaders/postprocessing.hlsl', 'utf8')),
  )
  await writeFile('docs/public/generated/aa-' + pass + '.json', JSON.stringify(data))
}
console.log('HDR post-processing HLSL generated')

for (let pass = 17; pass <= 21; pass++) {
  const data = await compile(
    '#define AA_PASS ' +
      pass +
      '\n' +
      (await readFile('render/shaders/ssr.hlsl', 'utf8')).replace(
        '#include \"probe-scene.hlsli\"',
        await readFile('render/shaders/probe-scene.hlsli', 'utf8'),
      ),
  )
  await writeFile('docs/public/generated/aa-' + pass + '.json', JSON.stringify(data))
}
console.log('SSR surface, depth hierarchy, tracing and composition HLSL generated')

for (const color of ['Red', 'Blue']) {
  await writeFile(
    `docs/public/generated/Scene${color}.glb`,
    await readFile(`assets/SceneSample/${color}.glb`),
  )
}

await writeFile(
  'docs/public/generated/viewport-present.json',
  JSON.stringify(await compile(await readFile('render/shaders/viewport-present.hlsl', 'utf8'))),
)

await writeFile(
  'docs/public/generated/MaterialDual.glb',
  await readFile('assets/MaterialSample/Dual.glb'),
)

await import('./generate-pipelines.mjs')

await writeFile(
  'docs/public/generated/aa-29.json',
  JSON.stringify(await compile(await readFile('render/shaders/transparency.hlsl', 'utf8'))),
)

for (const name of ['Layers', 'LayersReverse', 'Mask', 'Quad', 'Back', 'Mirrored']) {
  await writeFile(
    `docs/public/generated/Material${name}.glb`,
    await readFile(`assets/MaterialSample/${name}.glb`),
  )
}
await import('./generate-ocean.mjs')
await import('./generate-ink.mjs')

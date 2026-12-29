import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { compile, readMaterialShader } from './compiler.mjs'

const read = (name) => readFile('render/shaders/' + name, 'utf8')
const source = (await read('ocean.hlsl'))
  .replace('#include "ocean-waves.hlsli"', await read('ocean-waves.hlsli'))
  .replace('#include "ocean-vessel.hlsli"', await read('ocean-vessel.hlsli'))
const depth = await read('ocean-depth.hlsl')
async function pair(text, prefix, options = {}) {
  const { vert, frag } = await compile(text, {
    vertexEntry: prefix + 'VS',
    fragmentEntry: prefix + 'PS',
    maxSourceBytes: 262144,
    ...options,
  })
  return { vert, frag }
}
const caster =
  '#define NOVA_RASTER_AA 1\n#define NOVA_DISABLE_SHEEN 1\n' +
  (await readMaterialShader('model')) +
  '\n' +
  (await read('ocean-caster.hlsli'))
const result = {
  water: await pair(source, 'Ocean', { model: true, optimizeModel: true }),
  sky: await pair(source, 'OceanSky', { model: true, optimizeModel: true }),
  depth: await pair(depth, 'OceanDepth'),
  multisampleDepth: await pair('#define OCEAN_MSAA 1\n' + depth, 'OceanDepth'),
  caster: await pair(caster, 'OceanCaster', { model: true, optimizeModel: true }),
  query: (
    await compile(source, { compute: true, computeEntry: 'OceanQueryCS', optimizeCompute: true })
  ).compute,
}
await mkdir('docs/public/generated', { recursive: true })
await writeFile('docs/public/generated/ocean.json', JSON.stringify(result))
async function webgl(prefix) {
  const { glsl } = await compile('#define NOVA_WEBGL2 1\n' + source, {
    glslOnly: true,
    vertexEntry: prefix + 'VS',
    fragmentEntry: prefix + 'PS',
  })
  return glsl
}
const gl = {
  water: await webgl('Ocean'),
  sky: await webgl('OceanSky'),
  query: await webgl('OceanQuery'),
}
await writeFile('docs/public/generated/ocean-webgl2.json', JSON.stringify(gl))
console.log('Ocean surface, sky, depth, shadow caster and world queries generated')

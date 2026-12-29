import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { compile, readMaterialShader } from './compiler.mjs'

const source = '#define NOVA_WEBGL2 1\n' + (await readMaterialShader('model'))
const options = { model: true, glslOnly: true, maxSourceBytes: 262144 }
const { glsl } = await compile(source, options)
const forward = '#define NOVA_WEBGL2_LIGHTS 1\n' + source
const { glsl: lights } = await compile(forward, options)
const { glsl: core } = await compile(
  '#define NOVA_WEBGL2_CORE_PBR 1\n#define NOVA_DISABLE_SHEEN 1\n' + forward,
  options,
)
const { glsl: sky } = await compile(source, { ...options, sky: true })
const casterSource = await readFile('render/shaders/ocean-caster.hlsli', 'utf8')
const { glsl: caster } = await compile(source + '\n' + casterSource, {
  ...options,
  fragmentEntry: 'OceanCasterPS',
})
await mkdir('docs/public/generated', { recursive: true })
await writeFile(
  'docs/public/generated/model-webgl2.json',
  JSON.stringify({
    ...glsl,
    lightsFrag: lights.frag,
    coreLightsFrag: core.frag,
    sky,
    casterFrag: caster.frag,
  }),
)
console.log('Model, sky and ocean caster HLSL → SPIR-V → GLSL ES 3.00 generated')

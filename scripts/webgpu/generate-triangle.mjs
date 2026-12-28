import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { compile } from './compiler.mjs'

const source = await readFile('render/shaders/triangle.hlsl', 'utf8')
const result = await compile(source, { webgl2: true })
await mkdir('docs/public/generated', { recursive: true })
await writeFile('docs/public/generated/triangle.json', JSON.stringify(result))
console.log('Triangle HLSL → SPIR-V → WGSL and GLSL ES 3.00 generated')

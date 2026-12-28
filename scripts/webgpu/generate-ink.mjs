import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { compile } from './compiler.mjs'

const source = await readFile('render/shaders/ink.hlsl', 'utf8')
const pair = async (vertexEntry, fragmentEntry) => {
  const { vert, frag } = await compile(source, { vertexEntry, fragmentEntry })
  return { vert, frag }
}
const ink = {
  paper: await pair('InkVS', 'PaperPS'),
  mark: await pair('BrushVS', 'BrushPS'),
  diffuse: (
    await compile(source, { compute: true, computeEntry: 'DiffuseCS', optimizeCompute: true })
  ).compute,
  sheet: await pair('InkVS', 'SheetPS'),
}
await mkdir('docs/public/generated', { recursive: true })
await writeFile('docs/public/generated/ink.json', JSON.stringify(ink))
console.log('Ink brush, paper, diffusion and compositing generated')

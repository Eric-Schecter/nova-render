import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { compile } from './compiler.mjs'

const paper = await readFile('render/shaders/ink-paper.hlsli', 'utf8')
const readInk = async (name) =>
  (await readFile('render/shaders/' + name + '.hlsl', 'utf8')).replace(
    '#include "ink-paper.hlsli"',
    paper,
  )
const source = await readInk('ink')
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
const { vert, frag } = await compile(await readInk('ink-landscape'), {
  vertexEntry: 'InkVS',
  fragmentEntry: 'LandscapePS',
})
await writeFile('docs/public/generated/ink-landscape.json', JSON.stringify({ vert, frag }))
console.log('Ink landscape HLSL → WGSL generated')

import { runNpm } from './process.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
const core = process.argv.includes('--core')
const name = core ? 'render-web-core' : 'render-web'
const root = fileURLToPath(new URL('../../', import.meta.url)),
  stage = join(root, 'build/' + name + '-package'),
  out = join(root, 'build/packages')
execFileSync(process.execPath, [join(root, 'scripts/webgpu/generate.mjs')], {
  cwd: root,
  stdio: 'inherit',
})
rmSync(stage, { recursive: true, force: true })
mkdirSync(join(stage, 'assets'), { recursive: true })
mkdirSync(out, { recursive: true })
cpSync(join(root, 'web/src'), join(stage, 'src'), { recursive: true })
if (core) {
  writeFileSync(join(stage, 'src/GLTFLoader.js'), `export async function loadGLB() {
  throw Error('File loading requires @nova/render-web. Submit scene geometry from memory instead.')
}
`)
  writeFileSync(join(stage, 'src/GLTF.js'),
    "export { loadGLB as decodeGLB, loadGLB as transcodeKTX2 } from './GLTFLoader.js'\n")
  writeFileSync(join(stage, 'src/GeometryLoader.js'), `import { loadGLB } from './GLTFLoader.js'
export { loadGLB as loadSingleModel }
export class GeometryLoader {
  load = loadGLB
  dispose() {}
}
`)
  // ModelView and MaterialData are shared with the memory-only package.
  // Keep their imports valid without pulling Basis/WASM into Core.
  writeFileSync(join(stage, 'src/CompressedMaterials.js'), `export const basisAtlas = false
export const compressionFeature = () => null
export const basisFormat = () => null
export const basisStrip = () => null
export const basisColumn = () => null
export const compressedMaterial = () => null
`)
  for (const file of ['GeometryWorker.js', 'GLBDecode.js', 'MeshoptDecode.js', 'QuantizedGeometry.js',
    'BasisDecoder.js', 'BasisTextures.js', 'meshopt', 'basis', 'DracoDecode.js', 'draco'])
    rmSync(join(stage, 'src', file), { recursive: true })
}

cpSync(join(root, 'packages/web/bin'), join(stage, 'bin'), { recursive: true })
cpSync(join(root, 'packages/web/README.md'), join(stage, 'README.md'))
cpSync(join(root, 'docs/api/ocean.md'), join(stage, 'Ocean.md'))
const version = readFileSync(join(root, 'CMakeLists.txt'), 'utf8').match(
  /project\(NovaRender VERSION ([\d.]+)/,
)[1]
const assets = readdirSync(join(root, 'docs/public/generated')).filter(
  (f) => f.endsWith('.json') || /^smaa-(area|search)\.bin$/.test(f),
)
for (const file of assets)
  cpSync(join(root, 'docs/public/generated', file), join(stage, 'assets', file))
mkdirSync(join(stage, 'licenses'), { recursive: true })
for (const [source, name] of [
  ['render/shaders/third_party/agx/LICENSE.txt', 'AgX-LICENSE.txt'],
  ['render/shaders/third_party/smaa/LICENSE.txt', 'SMAA-LICENSE.txt'],
  ['render/shaders/third_party/fxaa/NOTICE.txt', 'FXAA-NOTICE.txt'],
])
  cpSync(join(root, source), join(stage, 'licenses', name))
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim()
const sourceDirty = !!execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
  cwd: root,
  encoding: 'utf8',
}).trim()
const manifest = {
  schemaVersion: 1,
  sourceCommit,
  sourceDirty,
  version,
  ...(core ? {} : { features: ['glb-decode', 'meshopt', 'mesh-quantization', 'basisu-rgba8', 'ktx2-transcode', 'basis-atlas', 'draco'] }),
  assets: Object.fromEntries(
    assets.map((name) => [
      name,
      createHash('sha256')
        .update(readFileSync(join(stage, 'assets', name)))
        .digest('hex'),
    ]),
  ),
}
writeFileSync(join(stage, 'assets/manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify(
    {
      name: '@nova/' + name,
      version,
      private: true,
      type: 'module',
      license: 'UNLICENSED',
      description: 'Nova Render WebGPU and WebGL 2 renderer with precompiled shared HLSL shaders',
      exports: {
        '.': './src/Nova.js',
        ...(!core && { './gltf': './src/GLTF.js' }),
        './assets/*': './assets/*',
        './package.json': './package.json',
      },
      bin: { 'nova-web-assets': './bin/copy-assets.mjs' },
      files: ['src', 'assets', 'bin', 'licenses', 'README.md', 'Ocean.md'],
      engines: { node: '>=20' },
    },
    null,
    2,
  ) + '\n',
)
runNpm(
  ['pack', '--ignore-scripts', '--cache', join(root, 'build/npm-cache'), '--pack-destination', out],
  { cwd: stage, stdio: 'inherit' },
)
const file = join(out, `nova-${name}-${version}.tgz`)
writeFileSync(
  file + '.sha256',
  createHash('sha256').update(readFileSync(file)).digest('hex') +
    '  ' +
    file.split(/[\\/]/).pop() +
    '\n',
)
console.log(file)

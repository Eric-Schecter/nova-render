import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm, readdir, realpath } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const exec = promisify(execFile)
async function compileGlsl(cross, spv, stage) {
  const vertex = stage === 'vert'
  const direction = vertex ? 'out' : 'in'
  const limits = { timeout: 15000, maxBuffer: 262144 }
  // DXC names the ends of a varying out.var.NAME and in.var.NAME. GLSL ES
  // 3.00 links them by name, so give each location the same name in both stages.
  const reflection = await exec(cross, [spv, '--reflect'], limits)
  const varyings = JSON.parse(reflection.stdout)[vertex ? 'outputs' : 'inputs'] ?? []
  const args = [spv, '--es', '--version', '300']
  // Remap D3D/WebGPU [0, w] clip depth into OpenGL [-w, w]. Keep Y up.
  if (vertex) args.push('--fixup-clipspace')
  for (const { location } of varyings) {
    if (Number.isInteger(location))
      args.push('--rename-interface-variable', direction, String(location), 'novaV' + location)
  }
  return (await exec(cross, args, limits)).stdout
}

// Scalarize model storage without loop transforms that produce WGSL pointer spills.
const modelWGSLPasses = [
  'wrap-opkill',
  'eliminate-dead-branches',
  'merge-return',
  'inline-entry-points-exhaustive',
  'eliminate-dead-functions',
  'eliminate-dead-code-aggressive',
  'private-to-local',
  'eliminate-local-single-block',
  'eliminate-local-single-store',
  'eliminate-dead-code-aggressive',
  'scalar-replacement=0',
  'convert-local-access-chains',
  'eliminate-local-single-block',
  'eliminate-local-single-store',
  'eliminate-dead-code-aggressive',
  'ssa-rewrite',
  'eliminate-dead-code-aggressive',
  'ccp',
  'eliminate-dead-code-aggressive',
  'eliminate-dead-branches',
  'combine-access-chains',
  'simplify-instructions',
  'scalar-replacement=0',
  'convert-local-access-chains',
  'eliminate-local-single-block',
  'eliminate-local-single-store',
  'eliminate-dead-code-aggressive',
  'ssa-rewrite',
  'eliminate-dead-code-aggressive',
  'vector-dce',
  'eliminate-dead-inserts',
  'eliminate-dead-branches',
  'simplify-instructions',
  'if-conversion',
  'copy-propagate-arrays',
  'reduce-load-size',
  'eliminate-dead-code-aggressive',
  'merge-blocks',
  'eliminate-dead-branches',
  'merge-blocks',
  'simplify-instructions',
]
export async function readMaterialShader(name) {
  const source = await readFile(`render/shaders/${name}.hlsl`, 'utf8')
  const includes = [
    'material-sheen.hlsli',
    'material-iridescence.hlsli',
    'material-anisotropy.hlsli',
  ]
  const bodies = await Promise.all(
    includes.map((file) => readFile(`render/shaders/${file}`, 'utf8')),
  )
  return includes.reduce(
    (shader, file, index) => shader.replace(`#include "${file}"`, bodies[index]),
    source,
  )
}
export async function compile(
  source,
  {
    model = false,
    webgl2 = false,
    glslOnly = false,
    sky = false,
    compute = false,
    computeEntry = 'CSMain',
    optimizeCompute = false,
    optimizeModel = false,
    vertexEntry,
    fragmentEntry,
    maxSourceBytes = 65536,
  } = {},
) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > maxSourceBytes)
    throw Error(`HLSL source is limited to ${maxSourceBytes / 1024} KiB`)
  if (/^\s*#\s*include/m.test(source)) throw Error('Online examples do not support #include')
  if (glslOnly) webgl2 = true
  if (webgl2 && compute) throw Error('WebGL 2 cannot compile compute shaders')
  let dxc = process.env.NOVA_DXC_EXECUTABLE || 'dxc'
  const base = join(homedir(), 'VulkanSDK')
  if (!process.env.NOVA_DXC_EXECUTABLE && process.platform === 'darwin' && existsSync(base)) {
    const versions = (await readdir(base, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && /^\d/.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    if (versions.length) dxc = join(base, versions[0], 'macOS/bin/dxc')
  }
  let cross = process.env.NOVA_SPIRV_CROSS_EXECUTABLE
  if (webgl2 && !cross) {
    const bin = process.env.VULKAN_SDK ? join(process.env.VULKAN_SDK, 'bin') : dirname(dxc)
    const candidate = join(bin, process.platform === 'win32' ? 'spirv-cross.exe' : 'spirv-cross')
    cross = existsSync(candidate) ? candidate : 'spirv-cross'
  }
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'nova-webgpu-')))
  try {
    const hlsl = join(dir, 'triangle.hlsl')
    await writeFile(hlsl, source)
    const result = { source }
    if (webgl2) result.glsl = {}
    for (const [stage, entry, profile] of compute
      ? [['compute', computeEntry, 'cs_6_0']]
      : [
          ['vert', vertexEntry || (sky ? 'SkyVSMain' : 'VSMain'), 'vs_6_0'],
          ['frag', fragmentEntry || (sky ? 'SkyPSMain' : 'PSMain'), 'ps_6_0'],
        ]) {
      const spv = join(dir, stage + '.spv'),
        wgsl = join(dir, stage + '.wgsl')
      const optimizedModelFragment = model && optimizeModel && stage === 'frag'
      await exec(
        dxc,
        [
          '-spirv',
          '-fspv-target-env=vulkan1.0',
          ...(model ? ['-DNOVA_WEB_OUTPUT=1'] : []),
          // DXC LICM hoists storage pointers across nested MIS/BVH loops.
          // Naga cannot spill those pointers into WGSL function variables.
          ...(compute ? ['-DNOVA_WEB_BVH=1'] : []),
          // Inline storage accesses without LICM's non-storable pointer spills.
          ...(optimizedModelFragment
            ? ['-Oconfig=' + modelWGSLPasses.map((pass) => '--' + pass).join(',')]
            : []),
          ...((compute && !optimizeCompute) || (model && !glslOnly && stage === 'frag' && !sky && !optimizeModel)
            ? ['-Od']
            : []),
          ...(['DenoiseMain', 'PhotonClear', 'MLTReduce', 'AOPyramid', 'AOFilter'].includes(
            computeEntry,
          )
            ? ['-DNOVA_DENOISE_ONLY=1']
            : []),
          '-T',
          profile,
          '-E',
          entry,
          '-Fo',
          spv,
          hlsl,
        ],
        { timeout: optimizedModelFragment ? 60000 : 15000, maxBuffer: 262144 },
      )
      if (webgl2) result.glsl[stage] = await compileGlsl(cross, spv, stage)
      if (glslOnly) continue
      await exec(
        process.execPath,
        [
          resolve('node_modules/naga-wasi-cli/bin/naga.mjs'),
          '--keep-coordinate-space',
          stage + '.spv',
          stage + '.wgsl',
        ],
        { cwd: dir, timeout: model ? 90000 : 15000, maxBuffer: 262144 },
      )
      result[stage] = await readFile(wgsl, 'utf8')
    }
    return result
  } catch (e) {
    if (e.code === 'ENOENT' && e.path === cross)
      throw Error('Install spirv-cross or set NOVA_SPIRV_CROSS_EXECUTABLE to build WebGL 2 shaders')
    throw Error([e.message, e.stderr].filter(Boolean).join('\n'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Compile the shared kernels without creating a window or launching a game.
// WebGPU generation and rendering are covered by generate-ocean and check-ocean.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const shaders = fileURLToPath(new URL('../../render/shaders/', import.meta.url))
let sdk = process.env.VULKAN_SDK
const installed = join(homedir(), 'VulkanSDK')
if (!sdk && process.platform === 'darwin' && existsSync(installed)) {
  const latest = readdirSync(installed)
    .filter((dir) => /^\d/.test(dir))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0]
  if (latest) sdk = join(installed, latest, 'macOS')
}
const tool = (name) => {
  const path = sdk && join(sdk, 'bin', name + (process.platform === 'win32' ? '.exe' : ''))
  return path && existsSync(path) ? path : name
}
const dxc = process.env.NOVA_DXC_EXECUTABLE || tool('dxc')
const cross = process.env.NOVA_SPIRV_CROSS_EXECUTABLE || tool('spirv-cross')
const temp = mkdtempSync(join(tmpdir(), 'nova-ocean-targets-'))
const run = (exe, ...args) => execFileSync(exe, args, { cwd: temp, stdio: 'inherit' })

// Some Xcode installations have the runtime compiler but not the optional
// offline Metal toolchain. In that case compile the generated MSL on device.
function checkMetal(files) {
  if (process.platform !== 'darwin') {
    console.log('MSL generated. Metal compiler checks require macOS.')
    return
  }
  const args = ['-sdk', 'macosx']
  if (spawnSync('xcrun', [...args, 'metal', '--version']).status === 0) {
    for (const file of files)
      run('xcrun', ...args, 'metal', '-std=macos-metal2.1', '-c', file, '-o', file + '.air')
    console.log('Compiled', files.length, 'Metal shader stages to AIR.')
    return
  }
  writeFileSync(
    join(temp, 'compile.swift'),
    `
import Foundation
import Metal
guard let device = MTLCreateSystemDefaultDevice() else {
    print("Cannot compile MSL without a Metal device")
    exit(1)
}
let options = MTLCompileOptions()
options.languageVersion = .version2_1
for path in CommandLine.arguments.dropFirst() {
    do {
        let source = try String(contentsOfFile: path, encoding: .utf8)
        let library = try device.makeLibrary(source: source, options: options)
        guard !library.functionNames.isEmpty else { print("No entry in", path); exit(1) }
        print(device.name, path, library.functionNames)
    } catch {
        print(path, error)
        exit(1)
    }
}
`,
  )
  run('xcrun', ...args, 'swift', '-module-cache-path', 'cache', 'compile.swift', ...files)
}

try {
  writeFileSync(
    join(temp, 'caster.hlsl'),
    [
      '#define NOVA_RASTER_AA 1',
      '#define NOVA_DISABLE_SHEEN 1',
      '#include "model.hlsl"',
      '#include "ocean-caster.hlsli"',
      '',
    ].join('\n'),
  )
  const metal = []
  for (const [source, entries, flags = []] of [
    [
      join(shaders, 'ocean.hlsl'),
      ['OceanVS', 'OceanPS', 'OceanSkyVS', 'OceanSkyPS', 'OceanQueryCS'],
    ],
    [join(shaders, 'ocean-depth.hlsl'), ['OceanDepthVS', 'OceanDepthPS']],
    [join(shaders, 'ocean-depth.hlsl'), ['OceanDepthVS', 'OceanDepthPS'], ['-DOCEAN_MSAA=1']],
    ['caster.hlsl', ['OceanCasterVS', 'OceanCasterPS']],
  ]) {
    for (const entry of entries) {
      const file = entry + (flags.length ? '-msaa' : '')
      const stage = entry.slice(-2).toLowerCase()
      const args = ['-I', shaders, '-T', stage + '_6_0', '-E', entry, ...flags, source]
      run(dxc, ...args, '-Wno-ignored-attributes', '-Fo', file + '.dxil')
      run(dxc, ...args, '-spirv', '-fspv-target-env=vulkan1.0', '-Fo', file + '.spv')
      run(tool('spirv-val'), '--target-env', 'vulkan1.0', file + '.spv')
      run(
        cross,
        file + '.spv',
        '--msl',
        '--msl-version',
        '20100',
        '--msl-decoration-binding',
        '--output',
        file + '.metal',
      )
      metal.push(file + '.metal')
      console.log(file, 'DXIL compiled, SPIR-V validated, MSL generated')
    }
  }
  checkMetal(metal)
} finally {
  rmSync(temp, { recursive: true, force: true })
}

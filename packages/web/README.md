# Nova Render Web — @nova/render-web

Install the release archive and copy its matching precompiled runtime assets.

```sh
npm install https://github.com/Eric-Schecter/nova-render/releases/download/v0.11.7/nova-render-web-0.11.7.tgz
npx nova-web-assets --out public/nova
```

```js
import { createRenderer, createReflectionProbeView } from '@nova/render-web'
const renderer = await createRenderer({ canvas, shaderDirectory: '/nova/' })
const shader = await fetch('/nova/triangle.json').then((r) => r.json())
await renderer.setShader(shader)
await renderer.drawFrame()
// renderer.dispose() on teardown
```

Serve `public/` with your application. For subpath deployments, pass the actual asset
base URL through `shaderDirectory` (include a trailing slash). The asset-copy command
only copies package-owned files and does not remove unrelated files in the destination.
Assets include WGSL, GLSL ES 3.00 stages for triangles, models, sky and ocean, and SMAA tables. Static
deployments need no DXC, SPIRV-Cross, shader server or runtime npm dependencies. The full package ships its own WASM codecs.

The default `backend: 'auto'` falls back to WebGL 2 if WebGPU initialization fails.
Inspect `renderer.getBackend()` and `renderer.getCapabilities().fallbackReason`.
The full SDK supports `loadModel()` on WebGL 2 for static GLBs, including opaque
and alpha-masked PBR materials, directional light and prefiltered HDR environments.
Use `backend: 'webgl2'` to test this path. Use `backend: 'webgpu'` over HTTPS or
localhost for skeletal animation, blended transparency, multiple instances and advanced passes.
WebGL 2 supports the same ocean controls and queries, and one rigid GLB instance
with `setScene`. Use `receiveShadows: true` for the vessel shadow on the water.
Model self-shadows, post-processing, SMAA and the standalone WebGPU pass require WebGPU.
Applications provide their own models and HDR environments.

The full Web SDK prepares large GLBs in a module worker. `setScene` also builds
picking and shadow data there. Keep `GeometryWorker.js` with the other source
modules when serving them directly, or let your bundler emit its worker chunk.
Small GLBs and browsers that block workers use the main thread. The memory-only
core package omits the file importer and its worker.

The full importer handles embedded Meshopt (EXT/KHR), Draco triangles and point clouds,
quantized attributes and ETC1S/UASTC textures. For editing, use the independent asset API.

```js
import { decodeGLB, transcodeKTX2 } from '@nova/render-web/gltf'
const editable = await decodeGLB(new Uint8Array(await file.arrayBuffer()))
const rgba = await transcodeKTX2(textureBytes, { format: 'rgba8unorm' })
```

Serve the module-relative WASM files with the SDK. The decoder also supports
`bc7-rgba-unorm`, `etc2-rgba8unorm` and `astc-4x4-unorm` for custom texture uploads.
The standard WebGPU uploader can keep eligible Basis textures compressed. Both APIs accept a `maxBytes` output budget
(default 512 MiB).

Only precompiled shader loading works without a shader server: passing HLSL-only to
`setShader()` still requires a separately configured compilation service. Production
apps should pass the complete packaged shader object or use the built-in view factories.

No public distribution license has been assigned (`UNLICENSED`). Third-party notices
are in `licenses/`. The generated package is private to prevent accidental publishing.

## 0.11.7 · Compressed material textures

Use the original GLB with complete KTX2 mip chains. The full WebGPU renderer selects ASTC 4×4 or BC7 and falls back to RGBA8 per eligible material layout. Set `compressedTextures: false` in `createRenderer` for an RGBA8 comparison. `getMaterialCapabilities().basisFormat` reports the enabled device format or `null`. Scalar edits preserve the imported streams. The memory-only Core package requires no decoder or WASM files.

## 0.11.6 · Compressed GLB import

The full package includes Meshopt, Draco, quantized geometry and KTX2 support, plus device-independent decoding for editors. Copy the complete SDK directory when upgrading.

## 0.11.5 · Optional WebGL 2 ocean MSAA

When using the WebGL 2 ocean pass with a `composite` callback, set `frame.sampleCount` to `4` to smooth the main view. The callback reports the actual `sampleCount`. The default is one sample, also used when the device cannot allocate a compatible 4× colour and depth target. The mirror and shadow map remain single-sampled. See “Linear WebGL 2 composition” in `Ocean.md`.

## 0.11.4 · Streaming WebGL 2 geometry

Use `model.writeVertices(byteOffset, source, first, length)` to stage animated vertex updates before a draw. For dense geometry under multiple lights, try `model.setLights(lights, { depthPrepass: true })` to reject hidden surfaces before shading the main view and its reflection. The extra pass is off by default. See “Streaming a moving vessel” in `Ocean.md` for the buffer layout and required render state.

## 0.11.3 · Night sailing and offline composition

Use `createWebGL2ModelPass().setLights` with up to 16 unshadowed directional, point or spot lights. A WebGL 2 ocean frame can supply a `composite` callback to read linear scene colour, both depths and the sun shadow before display mapping. RGBA16F falls back to sRGB8 when float rendering is unavailable. See `Ocean.md` for the matching draw flags and offline WebGPU shader inputs. Refresh the package and assets together.

## 0.11.2 · Ocean on WebGPU and WebGL 2

For bow spray, a speed-dependent V wake and wave-distorted planar reflections, call `setOceanVessel({ world, length, beam, speed })` each frame. Pass up to 64 blade contacts to `setOceanDisturbances([{ position: [x, z], radius, strength }])`. Clear with `setOceanVessel(null)` and `setOceanDisturbances([])`. The package also exports `OceanSurface`, `createWebGL2OceanPass` and `createWebGL2ModelPass`. See `Ocean.md` for the hull profile and mirrored draw callback.

The opt-in ocean shares the model camera, scene depth and lighting.
Set time in seconds before sampling or drawing. Heights are world-space Y values.

```js
renderer.setOcean({ enabled: true, seed: 2026, quality: 'high', receiveShadows: true })
renderer.setOceanTime(2.5)
const [bow, stern] = renderer.sampleOceanBatch([[6, 0], [-6, 0]])
await renderer.drawFrame()
```

For a custom frame graph, import `createOceanPass`, `createModelView` and
`createModelPipelines` from the package root. See `Ocean.md` for shared
device integration, buoyancy and supported render modes.

## Static scene instances

For a viewer that first draws a forward SMAA preview and then adds a deferred
grid and transparent ground, start compilation while the GLBs load.

```js
renderer.setAntiAliasing({ method: 'smaa' })
void renderer.prepareRasterPipelines({
  deferred: renderer.getRasterCapabilities().deferred,
  transparency: true,
}).catch(console.warn)
await renderer.setScene(assets, instances)
await renderer.drawFrame()
```

This WebGPU hint requires SMAA and does not change the render settings. It
prepares the forward preview first. Set `forward: false` to skip that pass or
`sheen: true` for fabric materials. Deferred and transparency default to off.
The draw selects the actual material variant and retries failed builds on demand.

```js
await renderer.setScene(
  [{ id: 'model', url: '/model.glb', sourceSpace: true }],
  [
    { id: 'first', assetId: 'model' },
    { id: 'second', assetId: 'model', world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1] },
  ],
)
const bounds = renderer.getSceneAssetBounds('model')
await renderer.drawFrame()
```

Instances share resources by asset ID. `sourceSpace: true` retains authored glTF units and origin; the default normalizes the model. Matrices are column-major; omitted matrices use identity. `setScene([], [])` clears geometry. This API supports static raster scenes with OPAQUE, MASK and weighted OIT BLEND materials; see the [scene API](https://eric-schecter.github.io/nova-render/api/scene.html) for limits.

## Camera and viewport

Use `setViewCamera({ position, orientation, projection, verticalFov, orthographicHeight, nearPlane, farPlane })` for complete pose/lens settings. `setViewport({x,y,width,height})` uses framebuffer pixels; `setViewport(null)` restores the automatic viewport. Existing `setCamera(orbit)` remains available.

See [camera and viewport](https://eric-schecter.github.io/nova-render/api/camera.html) for defaults, validation and examples.

## Scene picking

`renderer.pickScene({origin:[0,0,5],direction:[0,0,-1]})` synchronously returns a hit or `null` for the committed static scene.

Optional `includeIds` / `excludeIds` filter instance IDs; exclusions win. Hits contain `id`, world `position`, unit geometric `normal` and world-space `distance`. [Picking API](https://eric-schecter.github.io/nova-render/api/picking.html).

Materials: read `GetMaterials()` / `getMaterials()`, edit a slot, then call `SetMaterial(slot, material)` / `await setMaterial(slot, material)`. Pass the scene asset ID as the final argument to edit all its instances. Texture maps accept RGBA8 images; `LoadMaterialImage(path)` / `await loadMaterialImage(url)` decodes an image. See the materials API documentation for ranges and atlas limits.

SDK 0.8.0: `alphaMode`, `alphaCutoff`, `doubleSided` and RGBA alpha are imported and editable. Query material capabilities before choosing ray tracing or BLEND AA combinations.

## Geometry from memory

Build the loader-free package with `npm run pack:web -- --core`. It installs as
`@nova/render-web-core` and omits the GLB parser. For projects that load GLB files
by URL, the compatibility package is `@nova/render-web`. Both packages expose
the same scene API for in-memory triangles:

```js
const geometry = {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]].map((position) => ({
    position,
    normal: [0, 0, 1],
  })),
}
const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const right = [...world]
right[12] = 2
await renderer.setScene(
  [{ id: 'triangle', geometry, sourceSpace: true }],
  [
    { id: 'left', assetId: 'triangle', world },
    { id: 'right', assetId: 'triangle', world: right },
  ],
)
```

Instances with the same asset ID share geometry. Keep geometry objects
immutable and pass a new object when you replace a mesh. A geometry object
can include `materials` and zero-based `triangleMaterials` for a non-indexed
triangle list.

### View-dependent coverage

Enable the curve on a named BLEND material when creating a scene.

```js
asset.materialLighting = {
  ...asset.materialLighting,
  'Smoke nylon': { viewAngleOpacity: {
    enabled: true, frontalPathScale: 0.75, angleExponent: 0.78,
    minFacingTerm: 0.18, maxOpacity: 0.975,
  } },
}
```

For runtime changes, edit the selected slot with `getMaterials(assetId)` and
`setMaterial(slot, material, assetId)`. Coverage is disabled by default.
The raster weighted-transparency pass uses the deformed surface normal and
the active perspective or orthographic view direction.

### Raster pass timing

Pass `gpuTiming: true` to `createRenderer` and read `renderer.getRasterPassTiming()`
after awaiting a frame. It returns the most recent AA/post-processing render graph
sample, or `null` before a sample exists or if timestamp queries are unavailable.
`stages` lists render-pass GPU intervals in milliseconds. Intervals may overlap
on tile GPUs. `gpuSpanMs` spans the first through last timed pass. Sparse compute
dispatches have no separate stage entry. `queueWaitMs` measures host wait at the
completion fence and overlaps GPU work. Profiling is off by default.

Each sample includes a renderer-local `frameId` and scene `rasterShadows` settings
with the selected resolution path (null outside raster scenes). Each stage includes raw `gpuMs`, relative `startMs` and `endMs`, and
`completionDeltaMs` (advance of the latest completion in submission order,
including gaps). Completion deltas sum to the frame span, but cannot attribute
exclusive execution time. `coveredMs` is the interval union, `gapMs` the uncovered
span, and `overlapMs` the excess of summed durations over the union.

Use `gpuTiming: 'shadow-diagnostics'` for a separate diagnostic run on deferred
PBR raster scenes with shadows in final view. Full resolution reports
`shadowReplayMs` for a standalone visibility pass using the same G-buffer.
Inline lighting and transparent shading follow different execution paths.
Estimate the actual impact with matched shadows-on/off frames. Half resolution
reports `shadowGuides` with visible `pixels`, `misses` and `missRate` (0–1)
for the depth/normal reconstruction test, not the number of traced rays.
Diagnostics run after the frame fence, outside `gpuSpanMs` and `queueWaitMs`.
They increase wall time. Use ordinary timing for FPS comparisons.

For continuous full-canvas multipass raster rendering, call
`drawFrame(onSubmitted, { overlap: true })` to allow up to two GPU frames in
flight. The optional synchronous callback runs when that pass submits its
commands. Queue the next animation tick there. Use `await renderer.waitIdle()`
before capturing the completed frame. Ordinary `drawFrame()` calls and frames
with GPU timing enabled wait for completion.

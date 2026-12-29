# Nova Render Web

The browser adapter lives in `web/src/Nova.js` and is also available as the [npm archive](../guide/package). Its lifecycle corresponds to the native API, with asynchronous JavaScript loading and drawing.

## Usage

```js
import * as Nova from '../src/Nova.js'

const renderer = await Nova.createRenderer({ canvas, backend: 'auto' })
try {
  const shader = await fetch('/generated/triangle.json').then(r => r.json())
  await renderer.setShader(shader)
  renderer.setClearColor([0.025, 0.035, 0.055, 1])
  await renderer.drawFrame()
} catch (error) {
  console.error(error)
} finally {
  renderer.dispose()
}
```

The runnable source is `web/examples/triangle.js`; the documentation executes and displays that same file. Package consumers import `@nova/render-web` and set their deployed asset directory.

## Browser backends

Compare backends in [Triangle](../examples/triangle), [Model loading](../examples/damaged-helmet), [Lighting](../examples/lighting), [Skybox and environment lighting](../examples/environment) and [Ocean](../examples/ocean). Deploy `triangle.json`, `model-webgl2.json` and `ocean-webgl2.json` from the same build as the JavaScript. Install [Web SDK 0.11.1](../guide/package#web-npm-package) or later for both browser backends.

| `backend` | Selection |
| --- | --- |
| `auto` (default) | Try WebGPU first. If WebGPU, its adapter, device or canvas context is unavailable, try WebGL 2. |
| `webgpu` | Require WebGPU. Use for animation, scenes with multiple instances, transparency, Hybrid and advanced passes. |
| `webgl2` | Require WebGL 2. Supports the triangle, static GLB models, unlit and forward PBR, directional light, HDR environments, orbit controls and oceans with one rigid GLB instance. |

`renderer.getBackend()` returns `webgpu` or `webgl2`. Check `renderer.getCapabilities()` for `models`, `ocean` and `fallbackReason`. The reason is empty when no fallback occurred. Both backends failing rejects the creation promise. Applications can show a static image in that case.

Selection happens at creation. Shader errors, unsupported features and device loss propagate to the caller. To switch APIs after creation, dispose the renderer and use a fresh canvas.

## Static models on both backends

Use the full Web SDK for GLB file import. The same call sequence works on both backends.

```js
const renderer = await Nova.createRenderer({ canvas, shaderDirectory: '/generated/' })
await renderer.loadModel('/models/DamagedHelmet.glb')
renderer.setLighting('pbr')
renderer.setDirectionalLight({
  direction: [-1, 1.6, 2], color: [1, 3.2 / 3.5, 0.8], intensity: 3.5,
})
renderer.setCamera({ yaw: 20, pitch: 5, distance: 3.6, exposure: 1 })
await renderer.drawFrame()
renderer.enableOrbitControls()
renderer.enableParameterPanel()
// Call renderer.dispose() on teardown.
```

The WebGL 2 path uses the same GLB importer, material records, camera and HLSL as WebGPU. It supports multiple material slots, runtime `getMaterials()` and `setMaterial()`, opaque and alpha-masked surfaces, double-sided materials, metallic-roughness, normals, occlusion and emission. Use `loadEnvironment()` with a prefiltered Nova environment to add image-based lighting.

[Ocean](./ocean) supports `setScene` with one rigid GLB instance, its world transform and `sourceSpace` on either backend. Both backends support [vessel interactions](./ocean#vessel-interactions). Web SDK 0.11.6 also provides [linear WebGL 2 composition, multiple lights and optional 4× ocean MSAA](./ocean#linear-webgl-2-composition) through the low-level passes. See [streaming a moving vessel](./ocean#streaming-a-moving-vessel) for animated WebGL 2 vertex updates and optional depth prepasses. Use `setScene([], [])` to remove the model, `setOceanVessel(null)` to clear its wake and mirror, and `setOceanDisturbances([])` to clear water contacts. Water shadows use a directional depth map. Set `receiveShadows: true` to enable them independently of model self-shadowing.

WebGL 2 rejects animated models, alpha blending, transmission and toon lighting. Its forward pass has no shadow BVH, deferred rendering, post-processing or selectable AA. Check `getMaterialCapabilities()` and `getRasterCapabilities()` before offering controls. The Core package omits file import.

## Methods

- `createRenderer({canvas, backend, shaderDirectory})` selects a browser backend and returns a renderer.
- `setShader(shader)` accepts the precompiled triangle package with WGSL in `vert` and `frag` and GLSL ES 3.00 in `glsl.vert` and `glsl.frag`. Passing only `{source}` requires the local HLSL compilation service. Entry points are `VSMain` and `PSMain`.
- `setClearColor([r,g,b,a])`: sets four finite values in [0,1].
- `drawFrame()`: synchronizes canvas pixel dimensions and submits work; returns `rendered` or `skipped` for zero dimensions.
- `waitIdle()`: waits for submitted GPU work.
- `dispose()`: releases the context and resources. Repeated disposal is safe; drawing afterwards is invalid.

Await asynchronous operations and wait for loading before editing dependent settings. Compilation, pipeline and device-loss errors reach the caller. See [Scene instances](./scene) and [Materials](./materials) for the model APIs.

`loadModel`, `setCamera`, `getCamera` and `enableOrbitControls` provide [model and camera interaction](./model). `setLighting('unlit' / 'pbr')` defaults to unlit; `setDirectionalLight` / `getDirectionalLight` use `direction`, `color`, and `intensity`.

`enableParameterPanel` / `disableParameterPanel` manage the optional [panel](./ui). `loadEnvironment` / `setEnvironment` / `getEnvironment` manage [HDR lighting](./environment). Controls redraw automatically and are disposed with the renderer.

## WebGPU rendering

[Raster and ray tracing](./render-mode#web-usage) share parameter ranges with C++. The browser uses GPU compute BVH traversal, without WASM or dedicated hardware ray-query APIs. [Animation](./animation) currently supports raster rendering only.

Ordinary raster examples expose `setAntiAliasing({method:'taa'})`, `getAntiAliasing()` and `getAntiAliasingHistoryFrames()`. Default AA is off; see [anti-aliasing](./antialiasing). [Post-processing](./postprocessing) uses the same shared HLSL chain.

Static deployments load precompiled shader packages. HLSL editing is enabled only in the local development server; JavaScript/C++ source tabs are read-only examples.

See [Camera and viewport](/api/camera) for `setViewCamera`, `getViewCamera`, `setViewport` and `getViewport`.

See [scene picking](./picking) for synchronous instance ray queries and hit data.

`getCapabilities().metropolis` reports MLT availability in 0.2.1 and later. WebGPU compute BVH supports MLT; native DX12 WARP is excluded. See [device limits](./render-mode#windows-device-limits).

See [scene lights](./lights) for point lights, spot lights, simultaneous lighting and shadow capabilities.

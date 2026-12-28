# Ocean

[Try the ocean example](../examples/ocean) with the bundled <a href="../ocean/Mariner.glb" download>Mariner GLB</a> or a local ship. WebGPU and WebGL 2 place a camera-following, variable-density surface in the same view and depth buffer as your models. The water does not change model bounds, picking or framing.

Use `renderer.setOcean({ enabled: true })` for an ordinary Nova scene. If your application owns the WebGPU device and frame targets, use the [standalone pass](#standalone-pass).

## Static deployment

Install the full [Web SDK 0.11.1](https://github.com/Eric-Schecter/nova-render/releases/tag/v0.11.1) for GLB loading and automatic WebGL 2 fallback. Run the asset copy command again when upgrading from 0.11.0.

```sh
npm install https://github.com/Eric-Schecter/nova-render/releases/download/v0.11.1/nova-render-web-0.11.1.tgz
npx nova-web-assets --out public/nova
```

Serve the application over HTTPS or localhost. The package ships precompiled WGSL in `ocean.json` and GLSL ES 3.00 in `ocean-webgl2.json`. Both come from the same HLSL. Keep `model-webgl2.json` for the hull and its shadow caster. No shader service is required. Keep the JS modules and shader assets on the same SDK version. Adjust `shaderDirectory` and model URLs for deployment below a subpath. Supply your own GLBs and optional [HDR environment](./environment).

## Add water to a scene

This example uses a canvas in the page and the Mariner asset saved as `public/Mariner.glb`. The ship's local Y = 0 plane is its waterline. The camera looks at the rigging from the starboard bow.

```js
import { cameraFromOrbit, createRenderer } from '@nova/render-web'

const renderer = await createRenderer({
  canvas: document.querySelector('canvas'),
  shaderDirectory: '/nova/',
  backend: 'auto',
  powerPreference: 'high-performance', // Optional adapter preference on multi-GPU systems.
})
if (renderer.getBackend() === 'webgpu') renderer.setContinuousRendering(false)
renderer.setViewCamera({
  ...cameraFromOrbit({ target: [0, 7, 0], yaw: 35, pitch: 0.5, distance: 43 }),
  nearPlane: 0.08,
  farPlane: 3200,
  verticalFov: 38,
})
renderer.setLighting('pbr')
renderer.setDirectionalLight({
  direction: [-0.46, 0.74, 0.52],
  color: [1, 0.91, 0.75],
  intensity: 4.4,
})
renderer.setShadows({ enabled: false }) // Skip hull self-shadowing.
// Optional WebGPU-only features. Leave both off to compare the two backends.
if (renderer.getBackend() === 'webgpu') {
  renderer.setAntiAliasing({ method: 'smaa' })
  renderer.setPostProcessing({ enabled: true, toneMapping: 'aces', bloom: false })
}

const assets = [{ id: 'hull', url: '/Mariner.glb', sourceSpace: true }]
const ship = { id: 'vessel', assetId: 'hull' }
await renderer.setScene(assets, [ship])
renderer.setOcean({
  enabled: true,
  receiveShadows: true, // Keep the ship's shadow on the water.
  quality: 'high',
  seaLevel: 0,
  seed: 2026,
  windDirection: [1, 0.3],
  windSpeed: 8,
  waveHeight: 0.8,
  waveLength: 18,
  waveSpeed: 1,
  choppiness: 0.6,
})
renderer.setOceanTime(2.5)
await renderer.drawFrame()
```

Use the [scene API](./scene) to set world transforms in metres. Keep `sourceSpace: true` for authored units. The light direction points **toward** the sun. In a multi-light scene, the ocean uses the first enabled directional light. Without an environment the pass can supply a procedural sky. With an HDR map, use the same environment rotation for the sky and water.

## Settings and queries

The renderer and standalone pass provide the same ocean controls. `setOcean(patch)` merges a partial update. `getOceanSettings()` returns a copy. Use `setOcean({ enabled: false })` between frames to release the water targets and geometry. Drawing is explicit.

| Field                               | Default                | Meaning                                                                                  |
| ----------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------- |
| `enabled`                           | `false`                | Opt into the water pass.                                                                 |
| `receiveShadows`                    | `null`                 | Inherit scene shadows, or explicitly enable or disable shadows cast onto the sea.        |
| `quality`                           | `'high'`               | `'low'`, `'medium'`, `'high'` or `'ultra'`. Controls mesh density and shadow resolution. |
| `seaLevel`                          | 0                      | Mean world Y in metres.                                                                  |
| `seed`                              | 2026                   | Unsigned 32-bit seed for repeatable wave parameters.                                     |
| `windDirection`                     | normalized `[1, 0.3]`  | Nonzero `[x, z]` wave travel direction.                                                  |
| `windSpeed`                         | 8                      | 0–150 m/s. Affects short waves, drift and fine surface detail.                           |
| `waveHeight`                        | 0.8                    | Nominal wave height in metres, 0–100. Peaks vary as waves combine.                       |
| `waveLength`                        | 18                     | Dominant wavelength in metres, 0.1–10,000.                                               |
| `waveSpeed`                         | 1                      | Global phase speed multiplier, 0–20.                                                     |
| `choppiness`                        | 0.6                    | Horizontal displacement strength, 0–1.                                                   |
| `deepColor`                         | `[0.015, 0.12, 0.24]`  | Deep water in linear RGB.                                                                |
| `shallowColor`                      | `[0.04, 0.48, 0.52]`   | Shallow water in linear RGB.                                                             |
| `absorption`                        | `[0.18, 0.075, 0.032]` | RGB attenuation coefficients per metre.                                                  |
| `fogColor`                          | `[0.59, 0.76, 0.87]`   | Linear horizon colour.                                                                   |
| `foam`, `reflections`, `sunGlitter` | `true`                 | Independent crest/contact foam, environment reflection and sun highlights.               |
| `waves`                             | `null`                 | Use the seeded spectrum or replace it with up to eight explicit components.              |

```js
renderer.setOcean({
  waves: [
    { direction: [1, 0], amplitude: 0.35, wavelength: 18, speed: 5, steepness: 0.6, phase: 0 },
    { direction: [0.6, 0.8], amplitude: 0.13, wavelength: 7 },
  ],
})
renderer.setOcean({ waves: null }) // Return to the wind spectrum.
```

Each component requires a direction, amplitude in metres and `wavelength` in metres. The single-component key uses lowercase `l`. Optional `speed` is in m/s, `steepness` defaults to `choppiness` and `phase` is in radians. The solver limits horizontal steepness to prevent the surface from folding over itself.

`setOceanTime(seconds)` uses absolute simulation time. Hold the last value to pause. Set it before querying and drawing each frame. Identical times and settings give repeatable results independent of mesh quality.

```js
const { height, normal, velocity, displacement } = renderer.sampleOcean(1, 2)
const points = renderer.sampleOceanBatch([
  [0, 0],
  [6, 0],
  [-6, 0],
  [0, 2],
  [0, -2],
])
```

Both CPU functions are synchronous. Inputs are world XZ positions. Each result has a world-space height including sea level, an upward unit normal, particle velocity in m/s and XYZ displacement in metres. The solver inverts horizontal Gerstner motion to find the particle currently at each requested location. These are geometric waves. Normal-map ripples and distant mesh filtering only affect appearance.

## Floating a ship

For a hull aligned with +X, compare two fore/aft and two lateral probes to estimate pitch and roll. Average the waterline heights for heave. The example below builds a column-major transform with an orthonormal basis. One frame uses one simulation time for the hull and water.

```js
const unit = (v) => v.map((n) => n / Math.hypot(...v))
async function sail(seconds, x, z) {
  renderer.setOceanTime(seconds)
  const [mid, bow, stern, starboard, port] = renderer
    .sampleOceanBatch([
      [x, z],
      [x + 6, z],
      [x - 6, z],
      [x, z + 2],
      [x, z - 2],
    ])
    .map((s) => s.height)
  const pitch = (bow - stern) / 12
  const roll = (starboard - port) / 4
  const height = (2 * mid + bow + stern + starboard + port) / 6
  const world = [
    ...unit([1, pitch, 0]),
    0,
    ...unit([-pitch, 1, -roll]),
    0,
    ...unit([-pitch * roll, roll, 1 + pitch * pitch]),
    0,
    x,
    height,
    z,
    1,
  ]
  await renderer.setScene(assets, [{ ...ship, world }])
  await renderer.drawFrame()
}
await sail(2.5, 0, 0)
```

Call `sail` once per animation frame, awaiting the previous call before starting another. Keep asset IDs and URLs stable to reuse geometry. Set the probe spacing to the actual hull dimensions. The interactive example's `floatingHull` in `web/examples/ocean.js` also handles imported pivots, scale and draft. This is kinematic following. For rigid-body buoyancy, sample at the transformed probe positions and apply forces through your physics engine. Call `renderer.dispose()` when finished.

## Standalone pass

`createOceanPass(device, options)` keeps your existing device, targets and frame submission. Pass **GPUTexture** objects. Finish the opaque render pass with both attachments stored. The water reads the opaque depth, draws the sky where depth is clear, then writes displaced water into the same colour and depth targets. Encode this before transparent composition, tone mapping and presentation.

```js
import { createOceanPass } from '@nova/render-web'

// Once, alongside your existing ModelView and ModelPipelines.
const ocean = createOceanPass(device, { shaderDirectory: '/nova/' })
ocean.setOcean({ enabled: true, quality: 'high', receiveShadows: true })

// One opaque forward pass into application-owned linear HDR textures.
async function encodeScene(encoder, model, color, depth, camera, light, seconds) {
  const environment = { rotation: 0, intensity: 1, backgroundIntensity: 1, showBackground: true }
  const shadows = { enabled: false }
  const passes = [{ program: -1, ms: false }]
  model.setRasterSettings({}, shadows, null)
  await model.prepareAA(
    camera,
    color.width,
    color.height,
    'pbr',
    light,
    environment,
    0,
    { enabled: true },
    { pipeline: 'forward', view: 'final', debugRange: 20 },
    false,
    passes,
  )
  ocean.setOceanTime(seconds)
  await ocean.prepare({ color, depth, camera, light, model, environment, shadows, hdr: true })

  const opaque = encoder.beginRenderPass({
    colorAttachments: [
      {
        view: color.createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: [0, 0, 0, 1],
      },
    ],
    depthStencilAttachment: {
      view: depth.createView(),
      depthLoadOp: 'clear',
      depthClearValue: 1,
      depthStoreOp: 'store',
    },
  })
  model.drawAA(opaque, false, 1, environment, -1)
  opaque.end()
  ocean.encode(encoder)
  model.finishAA()
}
```

Here `model` is your existing model view with the current transforms. The SDK exports `createModelView` and `createModelPipelines` alongside `createOceanPass`. Keep your existing model setup. For this example, use `rgba16float` colour and `depth32float` depth, both with `RENDER_ATTACHMENT`. Include `COPY_SRC` on depth. Create the textures at the same dimensions, substitute their replacements on resize and submit the command buffer yourself.

- Prepare the model first so the pass can reuse its current caster and HDR cube. For water alone omit `model`. You can supply a prefiltered cube texture as `environmentTexture` and set `sky: false` to keep a custom background.
- `receiveShadows: true` uses the model to build a directional shadow map for the water even with hull self-shadowing disabled. The light must be above the horizon with positive intensity and allow shadow casting. Water shadows can be enabled independently of the model's BVH shadow sample count.
- `camera` is a Nova [view camera](./camera). Match its projection, clip planes, optional `viewport` and exposure to the opaque scene. Depth is standard WebGPU 0–1 with a clear value of 1.
- Depth may also use `depth24plus` or `depth32float` with `TEXTURE_BINDING`. The colour and depth sample counts must agree, either 1 or 4. For 4× MSAA provide a single-sample `resolveTarget` and keep the multisampled attachments alive through the water pass.
- To reuse an existing opaque depth snapshot, pass a distinct, sampleable, single-sample `r32float` texture as `depthSource`. It must have the same projection, viewport and dimensions.
- `hdr: true` leaves output in linear HDR for your post pass. Use `hdr: false` for Nova's standard material response when the post chain is disabled. Apply display encoding once.
- `await ocean.render(encoder, frame)` combines `prepare` and `encode`. Prepare and encode once per frame. Submit before updating the next frame's uniforms. Release pass-owned resources with `ocean.dispose()`. The caller still owns the device, model and frame targets.
- For validation, `await ocean.sampleOceanGPU([[0, 0], [1, 2]])` dispatches a compute query and reads results back. Use the CPU batch method for real-time buoyancy to avoid waiting on the GPU.

## Scope

`getOceanCapabilities()` reports the backend, quality levels, wave limit, depth formats, sample counts and supported features. Both backends support all four quality levels, CPU sampling and `await renderer.sampleOceanGPU(positions)`. The latter runs the same inverse wave solve via WebGPU compute or WebGL 2 transform feedback.

- WebGL 2 supports a single-sample forward pass with procedural or HDR sky, one rigid GLB instance and its directional shadow on the water. `setScene([], [])` removes the instance. Each subsequent `setScene` with the same asset reuses its geometry. The ocean reads a separate 32-bit depth snapshot for hull contact and absorption.
- WebGPU also supports multiple instances, animation, model self-shadows, post-processing, selectable AA, Hybrid and the standalone pass.

Use a single AA method. Split AA comparison, the separate AO preview and path tracing are incompatible. The HLSL is shared source. This Web SDK does not enable native DX12, Vulkan or Metal ocean runtime passes.

Reflections use sky and environment lighting. Opaque scene depth controls waterline occlusion, absorption and intersection foam. The current surface has no underwater view, refraction, SSR, dynamic planar capture, spectral FFT or physical ship wake.

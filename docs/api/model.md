# Models and cameras

C++ and web follow the same flow: load a model, set a camera, draw. By default the result is base-color texture × base-color factor, without lighting, occlusion, emission or exposure. Parsing, uploads, depth and platform graphics calls are encapsulated.

For complete position/quaternion orientation, projection, lens and viewport control, use the [camera and viewport API](./camera). The examples below retain the compatible orbit controller.

## C++

```cpp
render::Window window;
window.LoadModel("assets/DamagedHelmet/DamagedHelmet.glb");
render::OrbitCamera camera;
camera.yaw = 20;
camera.pitch = 5;
window.SetCamera(camera);
window.EnableOrbitControls();
while (window.PollEvents()) window.DrawFrame();
window.WaitIdle();
```

Renderer also exposes `LoadModel` / `SetCamera` for externally managed windows. Without a model it draws the built-in triangle; load failure throws.

```sh
cmake --build build --target nova_helmet
./build/nova_helmet assets/DamagedHelmet/DamagedHelmet.glb --api metal
```

## Web

```js
const renderer = await Nova.createRenderer({ canvas, shaderDirectory: '/generated/' })
await renderer.loadModel('/generated/DamagedHelmet.glb')
renderer.setCamera({ yaw: 20, pitch: 5, distance: 3.6, exposure: 1 })
await renderer.drawFrame()
renderer.enableOrbitControls()
```

`model.json` is precompiled at build time; runtime loading needs no DXC, Rust or compilation server. Angles are degrees. Default camera: yaw 0, pitch 0, distance 3.6, exposure 1; pitch is ±85°, distance 1.5–100, exposure (0,16]. Models are centered by their bounding box and normalized to longest side 2.

## Lighting

[Model loading](../examples/damaged-helmet) is unlit; [lighting](../examples/lighting) explicitly enables PBR.

```cpp
window.SetLighting(render::LightingMode::PBR);
render::DirectionalLight light;
light.direction = {-1, 1.6f, 2};
light.color = {1, 0.9f, 0.8f};
light.intensity = 3.5f;
window.SetDirectionalLight(light);

```

```js
renderer.setLighting('pbr')
renderer.setDirectionalLight({ direction: [-1, 1.6, 2], color: [1, 0.9, 0.8], intensity: 3.5 })

await renderer.drawFrame()
```

The main direction is finite and nonzero (length at least 1e-6), then normalized. Color is linear RGB [0,1]; intensity is [0,100]. Defaults are direction `[-1,1.6,2]`, color `[1,3.2/3.5,0.8]`, intensity 3.5. Invalid settings preserve the previous state. Zero disables the main light, but helper/environment lighting and emission remain; unlit mode ignores these controls. Exposure affects PBR and skyboxes, not unlit base color.

Native light options: `--light-direction X Y Z --light-color R G B --light-intensity N`.

## Mouse controls

Enable `Window::EnableOrbitControls()` or browser `enableOrbitControls({onChange,onError})` for left-drag orbit and wheel zoom. Native events are processed by `PollEvents()`; the application keeps drawing. Web controls capture pointers, normalize wheel units and redraw automatically. `rotateSpeed` defaults to 0.35 degrees/pixel and `zoomSpeed` to 0.001; both must be positive and finite.

`GetCamera()` / `getCamera()` return copies. Programmatic camera changes require a draw. Re-enabling controls does not duplicate listeners; disable them explicitly or dispose the renderer. Scrolling outside the canvas remains normal page scrolling.

## Scope

Use a glTF 2.0 GLB with embedded buffers and images. The full SDK expands Meshopt (EXT and KHR), Draco, quantized vertex attributes and 2D Basis Universal textures before the regular model import. Both indexed and non-indexed primitives are supported. Missing normals are reconstructed. [Animation](./animation) and transparent materials require a capable backend. WebGL 2 keeps its rigid, opaque model limits.

### Editing compressed GLB files

Use the asset functions without creating a window or GPU device. Both return a single-buffer GLB. The decoder keeps scene nodes, material slots, skins, morphs, clips and unrelated extensions. It resolves quantized attributes to floats and converts embedded ETC1S or UASTC images to straight RGBA PNGs for portable editing. Outputs can be larger than the input. Decompression cannot recover details removed by a lossy encoder.

```js
import { decodeGLB } from '@nova/render-web/gltf'

const bytes = new Uint8Array(await file.arrayBuffer())
const editable = await decodeGLB(bytes, { maxBytes: 128 * 1024 * 1024 })
// Pass editable to the editor's ordinary GLB reader.
```

```cpp
#include <render/GLB.hpp>
#include <utility>

auto editable = render::DecodeGLB(std::move(bytes), 128u * 1024u * 1024u);
```

The default limit is 512 MiB for the binary buffer and separately for decoded Basis pixels. It does not limit the entire process or codec scratch space. Uncompressed Web inputs can share storage with the result. Additional GLB chunks cannot be rewritten. Keep compression, simplification and export policy in the asset tool.

Use the full Web package. Serve its decoder files alongside the JS modules or use a bundler that supports module-relative WASM URLs. The core package and native builds with `NOVA_ENABLE_GLTF=OFF` omit these tools. Native builds can opt out of the vcpkg Draco dependency with `NOVA_ENABLE_DRACO=OFF`.

### Compressed GPU textures

The full SDK keeps eligible `KHR_texture_basisu` maps compressed on the GPU during raster rendering. Load the **original GLB** with `loadModel` or `setScene`. An editor that normalizes images to PNG with `decodeGLB` must retain the KTX2 alternative and its extension to use these blocks on reload.

| Backend | Automatic material upload |
| --- | --- |
| Metal on supported Apple GPUs | ASTC 4×4 |
| WebGPU | ASTC 4×4, then BC7 if ASTC is unavailable |
| WebGL 2, Vulkan and DirectX 12 | RGBA8 |

Color and emissive maps use sRGB views. Normal, metallic-roughness and occlusion maps use linear data. The loader retains RGBA pixels for editing and an internal copy of complete Basis mip chains. This reduces GPU texture storage, with extra CPU storage and transcoding at load time. There is no runtime PNG/JPEG encoder. Ray tracing has separate texture storage.

The uploader requires complete 2D mip chains and block-aligned base dimensions. It handles standalone PBR maps, one textured material with solid helpers at 256–2048 square power-of-two resolution, and stacked shared base colors with dimensions divisible by 256 up to 2048 per edge and 4096 combined height. Packed color mips stop before tiles overlap a block. Unsupported images, mixed atlas layouts and transcoder failures use RGBA8. Scalar edits preserve eligible streams. Replacing a map drops that channel’s stream and rechecks the atlas layout. The public native `Image` and material layouts are unchanged.

```js
const renderer = await createRenderer({ canvas, compressedTextures: true })
const { basisAtlas, basisFormat } = renderer.getMaterialCapabilities()
await renderer.loadModel('/assets/model.glb')
```

`basisAtlas` indicates support for the compact layout in the full WebGPU package. `basisFormat` reports the enabled device format (`astc-4x4-unorm`, `bc7-rgba-unorm` or `null`). Individual maps can still fall back. Use `compressedTextures: false` when creating a Web renderer or launch the Metal app with `NOVA_DISABLE_KTX2_GPU=1` for an RGBA8 comparison using the same layout. `NOVA_TEXTURE_TRACE=1` logs Metal texture formats and allocated bytes.

### Standalone transcoding

Applications managing their own GPU textures can transcode all supplied mip levels to BC7, ETC2 RGBA, ASTC 4×4 or RGBA8. Choose an enabled device format and use the appropriate sRGB view for color textures. Upload each level using its returned row pitch and block-aligned extent. No GPU resources are allocated by the transcoder.

```js
import { transcodeKTX2 } from '@nova/render-web/gltf'

const format = device.features.has('texture-compression-bc') ? 'bc7-rgba-unorm' : 'rgba8unorm'
const texture = await transcodeKTX2(ktxBytes, { format })
// texture.levels[i] exposes width, height, bytesPerRow and data.
```

```cpp
#include <render/KTX2.hpp>

auto texture = render::TranscodeKTX2(ktxBytes, render::KTX2Format::BC7);
```


`examples/common/ModelOptions.hpp` parses native arguments. Auto uses the platform mapping; `--spin` is optional automated camera rotation, and `--frames N` exits after N frames.

Cornell variants are generated test scenes, not calibrated replicas of Cornell's measurements. A front view uses yaw 0, pitch 0, distance 3.6. Emissive-panel lighting in ray tracing is sampled through paths.

## Ray-traced glass

The ray loader accepts `KHR_materials_transmission.transmissionFactor` in [0,1] and `KHR_materials_ior.ior` in [1.01,3], default 1.5. Materials may differ in these extensions while sharing core PBR factors and texture atlases. Transmission textures are unsupported; roughness uses the metallic-roughness texture with a glass floor of 0.06.

Use closed, outward-facing geometry for air/glass interfaces. Shared HLSL implements Fresnel, Snell refraction, total internal reflection and radiance/importance transport corrections. Absorption, dispersion and nested media are unsupported; rasterization uses an opaque fallback. See `assets/CornellCaustics` and [PBRT dielectric BSDFs](https://pbr-book.org/4ed/Reflection_Models/Dielectric_BSDF).

See [Materials](./materials) for multi-slot materials and runtime factor/texture editing.

See [scene lights](./lights) for point lights, spot lights, simultaneous lighting and shadow capabilities.

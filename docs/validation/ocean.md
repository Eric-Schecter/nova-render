# Ocean validation

The [Ocean demo](../examples/ocean) runs entirely from static files. See the [integration guide](../api/ocean) for deployment and backend limits.

## Vessel interactions · Web SDK 0.11.2

Apple M4, headless Chrome 159.0.8154.113, High at 1920 × 1080. The [Mariner example](../examples/ocean) uses a 21 m × 5.7 m hull, a 256 × 128 breadth chart and a 640 × 360 planar mirror. The trial held the Sailing trial light, waves, seed 2026, three-quarter camera and 4.5 m/s trajectory constant. Water shadows, sky reflections and original foam stayed on. AA, post-processing and self-shadowing stayed off. The interaction run added bow spray, a 28 m wake, six simulated blade contacts and the mirror.

| Backend | Interactions | Frame completion P50 / P95 (ms) | GPU query P50 / P95 (ms) |
| --- | --- | ---: | ---: |
| WebGPU | Off | 8.0 / 11.4 | 2.95 / 5.18 |
| WebGPU | On | 8.3 / 11.5 | 3.74 / 5.77 |
| WebGL 2 | Off | 8.4 / 11.5 | 11.99 / 17.37 |
| WebGL 2 | On | 9.9 / 14.0 | 14.03 / 19.59 |

Each measurement used 12 warm-up frames followed by four alternating rounds of 30 frames per configuration. Frame completion includes sampling, pose update, submission and waiting for completion. GPU queries used a **separate run** with WebGPU timestamps or WebGL 2 elapsed queries through the final blit. Timer queries affect scheduling, particularly on ANGLE. Compare on/off within each column. Neither column measures display presentation or sustained FPS.

Across 17 captures, forced WebGL 2 and automatic fallback with WebGPU hidden had no pixel differing by more than three RGB levels. At the stern the WebGPU versus WebGL 2 mean absolute RGB difference was 0.053 on a 0–255 scale. The overlap of changed pixels between backends was 99.62% for bow foam, 99.84% for the wake, 99.83% for changing speed to 1.2 m/s, 99.80% for blade contacts and 99.95% for the mirror. At zero speed disabling bow and wake made no visible difference. WebGL 2 context restoration, resizing and resource release across all four qualities passed. The standalone WebGPU pass also ran with 1× and 4× MSAA.

```sh
node scripts/webgpu/check-webgl2-ocean.mjs --vessel --1080p
node scripts/webgpu/check-webgl2-ocean.mjs --vessel --1080p --gpu-timing --timing-only
node scripts/webgpu/check-ocean-pass.mjs
```

## WebGPU and WebGL 2 · Web SDK 0.11.1

Apple M4, headless Chrome 159.0.8154.113, 1920 × 1080, High. Both runs used the same Mariner GLB, five buoyancy probes, Sailing trial light and waves, seed 2026 and three-quarter camera. The ship and camera moved at 2 m/s starting at 2.5 s. Water shadows, foam and environment reflections were on. AA, post-processing and hull self-shadows were off.

| Backend | GPU P50 / P95 (ms) | Frame completion P50 / P95 (ms) |
| --- | ---: | ---: |
| WebGPU | 1.84 / 7.27 | 5.5 / 11.4 |
| WebGL 2 | 6.88 / 9.64 | 9.8 / 13.3 |

Each timing run warmed up for 12 frames per backend, then alternated order across four rounds of 30 frames per backend. The GPU run used WebGPU pass timestamps and WebGL 2 elapsed queries through the final blit. The separate application run includes sampling, model updates, submission and waiting for GPU completion. Both measurements cover the whole scene and exclude display presentation.

At the waterline the mean absolute RGB channel difference was 0.024 on a 0–255 scale. Toggling reflections, foam and water shadows separately gave 99.997%, 99.88% and 99.86% intersection over union between the two backends' affected pixels. A pixel counted if any channel changed by more than three levels. Across 11 captures the same threshold found no differing pixels between forced WebGL 2 and automatic fallback with WebGPU hidden.

```sh
npm run shaders:webgpu
node scripts/webgpu/check-webgl2-ocean.mjs --1080p
node scripts/webgpu/check-webgl2-ocean.mjs --1080p --gpu-timing
```

Reports and PNG comparisons are written under `build/validation/webgl2-ocean/1080p`. GPU timing requires WebGPU timestamp queries and `EXT_disjoint_timer_query_webgl2`.

## 1080p sailing trial

The following WebGPU-only measurements used the original Web SDK 0.11.0 build `9dbfe36` with SMAA.

The **High** preset fits the 3 ms incremental GPU budget on the tested RTX 4060 Laptop. The demo defaults to shadows cast by the ship onto the water, with expensive model self-shadow rays disabled. It retains the PBR hull, sky, wave geometry, foam, ship motion and SMAA.

| Windows configuration | GPU frame P50 / P95 (ms) | Frame P50 change (ms) | Water P50 / P95 (ms) | Loop FPS | WebGPU payload added (MiB) | Dedicated memory change (MiB) |
| --------------------- | -----------------------: | --------------------: | -------------------: | -------: | -------------------------: | ----------------------------: |
| Ship only             |            1.180 / 1.638 |                     — |                    — |     60.0 |                          — |                             — |
| Low                   |            1.573 / 3.146 |                +0.393 |        0.262 / 0.590 |     60.0 |                       9.69 |                         +8.61 |
| Medium                |            1.507 / 1.901 |                +0.328 |        0.262 / 0.655 |     60.0 |                      11.68 |                        +17.13 |
| High                  |            1.442 / 1.901 |                +0.262 |        0.262 / 0.655 |     60.0 |                      15.22 |                        +17.12 |
| Ultra                 |            1.573 / 2.032 |                +0.393 |        0.328 / 0.655 |     60.0 |                      23.79 |                        +30.82 |
| Ship only, repeated   |            1.180 / 1.573 |                     — |                    — |     60.0 |                          0 |                         +8.86 |

- Windows build 26300, i9-13900HX, 16 GB system memory, NVIDIA RTX 4060 Laptop 8 GB, driver 560.94, Chrome 158.0.8127.108, WebGPU hardware adapter. Each mode used four warmup frames and 96 measured frames per timing stream. The comparison ran in a remote Windows session with the installed Chrome in headless mode. Windows screenshots were read from the WebGPU canvas before presentation. The readback path was disabled during benchmarks.
- Original Mariner GLB, 7,145 triangles, 12 materials. Five buoyancy probes updated the instance on every frame, including both ship-only baselines. The camera was at (25, 7.4, 35) facing (0, 7, 0), vertical FOV 38°, exposure 1. Directional light (−0.46, 0.74, 0.52), intensity 4.4, procedural sky, seed 2026, wind speed 8 m/s, 0.8 m waves, nominal wavelength 18 m. Simulation time started at 2.375 s and advanced by 1/60 s per frame. HDR sky, bloom and ACES were tested separately.
- GPU times use WebGPU timestamp queries. Frame change compares each median with the median of all samples pooled from both ship-only runs. Water time measures the advance of GPU completion through the caster, depth copy and surface. GPU stages can overlap, especially on tile GPUs. The observed Windows timestamp step was 0.065536 ms. Small differences between quality levels should be remeasured before ranking them.
- FPS and interval P95 come from a separate animation loop with timestamps disabled. Each iteration submits the frame and waits for the next browser animation tick. These numbers describe requestAnimationFrame cadence in headless Chrome. Physical monitor scanout was not measured.
- The Windows dedicated-memory column uses the Chrome GPU process counter relative to the initial baseline. High moved from 269,557,760 to 287,506,432 bytes. Shared usage stayed at 41,373,696 bytes. The payload column counts live WebGPU buffers and texture texels including mips and MSAA. It excludes alignment and driver allocations. Driver memory did not return fully to the starting value after Ultra. Live application resources did return to baseline.

## Cost of hull self-shadows

The optional two-sample BVH self-shadow runs in the existing opaque model shader. Water receives a directional depth-map shadow in both cases. Both runs use the same movement and High water.

| Device          | Hull self-shadow | GPU frame P50 / P95 (ms) | Water P50 / P95 (ms) | Loop FPS | Interval P95 (ms) |
| --------------- | ---------------- | -----------------------: | -------------------: | -------: | ----------------: |
| RTX 4060 Laptop | Off              |            1.442 / 1.901 |        0.262 / 0.655 |     60.0 |              16.7 |
| RTX 4060 Laptop | 2 rays           |          43.188 / 46.465 |        0.590 / 1.049 |     21.1 |              66.6 |
| Apple M4        | Off              |            4.063 / 5.767 |        0.524 / 1.704 |     60.0 |              16.7 |
| Apple M4        | 2 rays           |          46.596 / 53.805 |        0.590 / 2.687 |     20.6 |              66.8 |

With self-shadow enabled on Windows, opaque geometry alone consumed about 42 ms per frame. The two ship-only baselines were 47.71 and 47.91 ms. The negative whole-frame difference in this run reflects variability in model time and cannot establish an ocean speedup. The M4 run used 16 GiB unified memory and Chrome 159.0.8154.113, with 48 frames per mode for the default and 24 for BVH. The M4 High median change from ship only was +1.442 ms.

## Correctness checks

- Both devices completed 1,161 comparisons of CPU and GPU surface queries over nine batches. Maximum absolute height errors were 0.00000524 m or less on Windows and 0.00000236 m or less on M4. Analytic tests check the horizontal inverse, derivative, particle velocity, repeatability and floating origin. Queries use the geometric spectrum independent of display LOD.
- Five enable/disable cycles returned to the same live buffer and texture counts and bytes. At 1080p High the payload increased by four buffers and five textures, 15,955,164 bytes. After disabling the ocean the original view was restored. Resizing to 853 × 479 and back preserved the fixed view. Model bounds and camera were unchanged.
- On Windows 16,905 water pixels under the ship shadow darkened with model BVH disabled. The separate test of the external pass reused one caller-owned device and command encoder, including a depth snapshot, a shader depth copy, application-supplied depth, resizing and 4× MSAA. Readback confirmed covered and submerged ship pixels.
- macOS Chrome rendered the standalone page and all five presets, local GLB file selection, pause/play and quality changes. Smoke checks covered ocean alone, source-space instances, normalized single-model loading, the six forward AA modes including Off, viewport rectangle, Deferred, Hybrid final and restoring the model without water. These are smoke checks, not long-duration TAA quality measurements.
- Eleven shared shader variants compiled to DXIL, passed SPIR-V validation and compiled from SPIRV-Cross MSL using an M4 Metal device. Native C++ runtime integration and native frame validation are still outstanding. The installed Web SDK passed the offline npm consumer regression.

## Repeat the benchmark

From a source checkout, set `NOVA_OCEAN_SDK` to the installed package root containing `src` and `assets`. Otherwise generate WebGPU assets first. The checks require Chrome and the project's Playwright dependency.

```sh
node --test tests/*.mjs
node scripts/webgpu/check-ocean-targets.mjs
node scripts/webgpu/check-ocean-pass.mjs
export NOVA_OCEAN_MOVING=1 NOVA_OCEAN_FRAMES=96
NOVA_OCEAN_OUTPUT=build/validation/ocean/receiver NOVA_OCEAN_RECEIVER_ONLY=1 node scripts/webgpu/check-ocean.mjs
NOVA_OCEAN_OUTPUT=build/validation/ocean/bvh NOVA_OCEAN_RECEIVER_ONLY=0 node scripts/webgpu/check-ocean.mjs
```

Compare `sailing.png` between runs for the matching floating pose at 3 seconds. `high.png` is a shared stationary preflight frame. Each results.json contains the raw frame streams, checksums, device counters and test configuration.

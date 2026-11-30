# Skin shading

## Scanned head

<ClientOnly><SkinStudy /></ClientOnly>

Drag to orbit the Lee Perry-Smith scan. Toggle subsurface scattering under the same lighting and exposure, and turn the key light to compare the nose and cheek transitions. Two separable RGB filters spread diffuse light across nearby skin pixels using depth and normal guides. The scan’s albedo and GGX highlights are applied after filtering to retain fine detail.

This WebGPU study demonstrates the screen-space approximation. It uses a single skin profile and has no thickness-based backlighting.

[Model and texture credit (CC BY 3.0)](../skin-study/LeePerrySmith_License.txt) · [Separable Subsurface Scattering](https://iryoku.com/separable-sss/)

## Stylized skin

<ClientOnly><ToonPlayground kind="skin" /></ClientOnly>

Orbit around the nose and cheeks and vary **Skin warmth**. The default band is `smoothstep(0.30, 0.62, h)`. A Gaussian warmth band centered at `0.43`, with a width parameter of `0.17`, adds peach color along the light terminator. A warm Fresnel rim moves with the camera.

The control is an artistic approximation of subsurface scattering for stylized skin. This control is part of the shared Nova material API.

```js
const materialLighting = {
  Skin: { lighting: 'ToonSkin', toon: { skinSSS: 0.85, rimStrength: 0.65 } },
}
```

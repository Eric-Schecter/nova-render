# Skin shading

<ClientOnly><ToonPlayground kind="skin" /></ClientOnly>

Orbit around the nose and cheeks and vary **Skin warmth**. The default band is `smoothstep(0.30, 0.62, h)`. A Gaussian warmth band centered at `0.43`, with a width parameter of `0.17`, adds peach color along the light terminator. A warm Fresnel rim moves with the camera.

The control is an artistic approximation of subsurface scattering for stylized skin. The renderer currently has no physical skin scattering model.

```js
const materialLighting = {
  Skin: { lighting: 'ToonSkin', toon: { skinSSS: 0.85, rimStrength: 0.65 } },
}
```

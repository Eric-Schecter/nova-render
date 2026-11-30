# Hair shading

<ClientOnly><ToonPlayground kind="hair" /></ClientOnly>

Drag to orbit the sculpted locks. Change **Anisotropy** to see how UV-aligned GGX stretches the highlights along the length of the hair. At **PBR → Toon = 1**, the locks use `ToonSurface` with a cool shadow tint, a `smoothstep(0.34, 0.56, h)` band and a cyan rim.

Nova supports shading mesh-based hair, including hair cards using the [alpha material API](./material-alpha). Strand curves, strand-specific light scattering and hair simulation are outside the current renderer.

```js
const material = {
  name: 'Hair', lighting: 'ToonSurface',
  metallic: 0.24, roughness: 0.28, anisotropyStrength: 0.78,
}
```

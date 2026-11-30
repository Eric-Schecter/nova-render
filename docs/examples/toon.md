# Toon lighting

<ClientOnly><ToonPlayground kind="toon" /></ClientOnly>

Drag to orbit. Use **PBR → Toon** to compare the two lighting models on the same bust.

Nova computes a half-Lambert value from the world-space key light and geometric normal, `h = 0.5 × dot(N, L) + 0.5`. A smoothstep band blends the shadow and lit tints in linear RGB. The rim uses `(1 − saturate(dot(N, V)))³` and the shading normal. The result blends with PBR through `toonMix`.

`ToonSkin` uses a wider band. `ToonSurface` uses a narrower band and preserves PBR specular scaled by `0.55 + 0.65 × metallic`, plus material emission.

[Skin shading](./skin) · [Hair shading](./hair) · [Material API](../api/materials)

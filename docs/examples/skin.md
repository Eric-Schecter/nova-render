# Skin shading

<ClientOnly><SkinStudy /></ClientOnly>

Switch shading modes on the Lee Perry-Smith scan. Drag to orbit; the camera and key light stay in place when you change modes.

- **PBR** shows the baseline lighting, using the scan’s albedo and normal maps with GGX highlights.
- **PBR + SSS** filters diffuse lighting horizontally and vertically, guided by depth and normals. Albedo and GGX highlights are applied after filtering. This study uses one skin profile.
- **Stylized skin** uses the Nova `ToonSkin` preset’s wider half-Lambert band, a peach tint at the light terminator, and a warm Fresnel rim. Adjust **Skin warmth** to change the tint.

[Model and texture credit (CC BY 3.0)](../skin-study/LeePerrySmith_License.txt) · [Separable Subsurface Scattering](https://iryoku.com/separable-sss/) · [Nova material API](../api/materials)

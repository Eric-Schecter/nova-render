# Water

<ClientOnly><EnvironmentStudy :scene="1" label="Water comparison" /></ClientOnly>

Switch the wave geometry and shading independently. The flat and Gerstner surfaces share four wave components, the same analytic normals, a fixed low camera and a side-back sun. Gerstner displacement raises and shifts the mesh so crests can hide the water behind them.

Interactive ripples use a separate height field. Click the foreground water to launch a wave, or tap several times to see waves overlap. The breakwater reflects incoming waves and the outer edge absorbs them. Switching PBR and NPR preserves the running wave field.

Contact foam uses the view-depth gap between the water and the procedural breakwater or bed. A wave crest broadens the thin contact band. Inspect the depth gap (black at contact, white at 1.2 m or farther) or the shared PBR/NPR foam mask.

Toggle water refraction to compare straight-through sampling with a refracted screen-space ray. Both views use the same masonry joints and absorption. The hit-coordinate view encodes horizontal position in red and green; black indicates a miss. Opaque depth is evaluated analytically for this procedural bed and breakwater.

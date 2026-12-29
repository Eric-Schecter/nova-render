// An optional planar capture of opaque geometry. The model pass negates clip Y
// after reflecting in the mean water plane. Its depth remains in [0,1].
[[vk::binding(9,0)]] Texture2D<float4> vesselColor : register(t9);
[[vk::binding(10,0)]] Texture2D<float> vesselDepth : register(t10);
[[vk::binding(11,0)]] Texture2D<float> hullProfile : register(t11);

float3 vesselLocal(float3 eye)
{
    float4 pos = float4(eye, 1);
    return float3(dot(pos, vesselX), dot(pos, vesselY), dot(pos, vesselZ));
}

// The opaque depth also sees the submerged hull. Keep its contact band
// without tinting the projected keel like a brightly lit shallow seabed.
float hullBottomLight(float3 opaquePoint, float thickness)
{
    float3 p = abs(vesselLocal(opaquePoint));
    float3 extent = float3(vesselShape.x, vesselShape.y, vesselShape.y) * .5;
    float3 edge = smoothstep(extent, extent * 1.09, p);
    float hull = 1 - max(edge.x, max(edge.y, edge.z));
    return lerp(1, .28 * exp(-2 * thickness), hull);
}

float3 vesselReflection(float3 water, float3 eye, float z, float3 N, float nv,
                        float gap, float beam, float hullLength)
{
    float k = lerp(max(.001, z), 1, clipInfo.z);
    float2 projected = float2(dot(eye, rightTan.xyz)/rightTan.w, dot(eye, upTan.xyz)/upTan.w) / k;
    // The low-resolution mirror cannot resolve the sun-glitter normal.
    // Filter the ripples at its own footprint to avoid shimmering rigging.
    float2 flow = float2(dot(weather.xy, eye.xz),dot(float2(-weather.y,weather.x),eye.xz));
    float2 fine = microWaves.SampleLevel(tileSampler, flow * (.071 / weather.z) + rippleOrigin.xy, 2).rg - .5;
    float2 slope = N.xz + fine * weather.w;
    float2 tilt = float2(dot(slope, rightTan.xz), dot(slope, forwardY.xz));
    // Keep the reflection attached at the waterline. Distant ripples split
    // the sails into bands instead of displacing the entire hull as a unit.
    float ripple = smoothstep(0, max(.2, .55 * beam), gap);
    projected += tilt * float2(.19, .51) * ripple;
    if (any(abs(projected) >= 1)) return water;
#ifdef NOVA_WEBGL2
    float2 uv = projected * float2(.5,-.5) + .5;
#else
    float2 uv = projected * .5 + .5;
#endif
    uint w,h;
    vesselDepth.GetDimensions(w,h);
    float2 size = float2(w,h);
    float2 texel = .5 / size;
    uv = clamp(uv, texel, 1 - texel);
    // Match coverage and depth at the four contributing texels. Testing a
    // single nearest depth against bilinear colour makes rigging pop at edges.
    float2 centre = uv * size - .5;
    int2 cell = int2(floor(centre));
    float2 f = frac(centre);
    float4 capture = 0;
    [unroll] for (int j = 0; j < 4; ++j)
    {
        int2 delta = int2(j & 1, j >> 1);
        float2 weight = lerp(1 - f, f, float2(delta));
        int3 pixel = int3(clamp(cell + delta, int2(0,0), int2(size) - 1), 0);
        float d = vesselDepth.Load(pixel);
        float behind = linearOceanZ(d) - z;
        float overlap = smoothstep(-.08 * beam, .04 * beam, behind) *
                        (1 - smoothstep(.75 * hullLength, 1.6 * hullLength, behind));
        capture += vesselColor.Load(pixel) * (d < 1 ? weight.x * weight.y * overlap : 0);
    }
    float3 color = capture.rgb / max(.001, capture.a);
#ifdef NOVA_WEBGL2
    // Only the direct-to-display WebGL path stores encoded, tone-mapped RGB.
    if (horizon.w < .5)
        color = lerp(color / 12.92, pow((max(0,color) + .055) / 1.055, 2.4), step(.04045, color));
#endif
    // Undo the display response of the forward pass before lighting the water.
    if (horizon.w < .5) color = -log(max(.001, 1 - color));
    color /= max(.001, clipInfo.w);
    float fresnel = .16 + .72 * pow(1 - nv, 3);
    return lerp(water, color * .64, fresnel * capture.a * (1 - .78 * weather.w));
}

float3 shipWater(float3 water, float3 eye, float z, float3 N, float nv,
                 float lace, float2 noise, float3 white, float footprint)
{
    float hullLength = vesselShape.x;
    float beam = vesselShape.y;
    float3 p = vesselLocal(eye);
    if (dot(p.xz,p.xz) > 4.6 * hullLength * hullLength) return water;
    float halfBeam = .5 * beam;
    float2 chart = .5 + p.xy / float2(hullLength, 2 * beam);
    float breadth = halfBeam * sqrt(saturate(1 - pow(saturate(2 * abs(p.x) / hullLength), 2.7)));
    if (vesselFlags.z > .5)
    {
        uint w,h;
        hullProfile.GetDimensions(w,h);
        float2 edge = .5 / float2(w,h);
        breadth = halfBeam * hullProfile.SampleLevel(tileSampler, clamp(chart,edge,1-edge),0);
        if (any(abs(chart - .5) > .5)) breadth = 0;
    }
    float across = abs(p.z);
    float gap = length(max(0, float2(abs(p.x) - .5 * hullLength, across - breadth)));
    if (vesselFlags.w > .5)
        water = vesselReflection(water, eye, z, N, nv, gap, beam, hullLength);

    if (detailOrigin.z < .5) return water;
    float speed = abs(vesselShape.z);
    float pace = vesselShape.w;
    float drive = .8 * smoothstep(0, 2.8, speed) + .2 * smoothstep(1.8, 6, speed);
    float x = vesselShape.z < 0 ? -p.x : p.x;
    float scale = clamp(.093 * beam, .08, 1.4);
    float aa = min(footprint, .5 * scale);
    float run = .48 * hullLength - x;
    float immersed = 1 - smoothstep(.32, .85, abs(p.y) / beam);
    float3 wash = lerp(shallow.rgb * .95 + float3(.01,.05,.05), white, smoothstep(.10,.72,lace));
    // Split the flow around the measured stem. Empty stations have no spray.
    if (vesselFlags.y > .5 && drive > 0 && breadth > 0 && run > 0 && run < hullLength * .58)
    {
        float spread = max(0, run - .06 * hullLength);
        float offset = across - breadth - spread * (.19 + .11 * drive) + scale * noise.x * .68;
        float ridge = 1 - smoothstep(.13 * scale, 1.37 * scale + .10 * spread + aa, abs(offset));
        float envelope = smoothstep(0,.054 * hullLength, run) *
                         (1 - smoothstep(.135 * hullLength,.58 * hullLength, run));
        float3 spray = lerp(wash, white, .26 + .31 * ridge);
        water = lerp(water, spray, drive * immersed * ridge * envelope * (.56 + .42 * lace));
    }
    // The two Kelvin-like ridges and the central churn meet at the transom.
    // Limit the trail by the actual travelled distance during a launch.
    float aft = -x - .46 * hullLength;
    float end = min(vesselFlags.x, hullLength * min(1.5, .52 * pace));
    if (end > 0 && aft > -.095 * hullLength && aft < end)
    {
        float t = max(0, aft);
        float spread = beam * .32 + t * .254;
        float width = beam * .135 + t * .065;
        float edge = across - spread + (.54 * noise.x + .32 * noise.y) * width;
        float ridge = 1 - smoothstep(.025 * width, 1.18 * width + aa, abs(edge));
        float churn = (1 - smoothstep(0, spread, across)) * (1 - smoothstep(0,hullLength,t));
        float fade = smoothstep(-.095 * hullLength,.06 * hullLength,aft) *
                     (1 - smoothstep(.48 * end, end, t));
        float amount = disturbanceInfo.y * smoothstep(0,3.3,pace) * fade * (.92 * ridge + .62 * churn);
        water = lerp(water, wash, min(.88, amount * (.38 + .62 * lace)));
    }
    return water;
}

// Active blade contacts are independent of the hull, including at zero speed.
// Skip the entire bank outside its camera-relative XZ bounds.
float3 disturbedWater(float3 water, float2 p, float2 noise, float2 uv, float3 white, float footprint)
{
    if (any(p < disturbanceBounds.xy) || any(p > disturbanceBounds.zw)) return water;
    float pressure = 0;
    float4 churn = microWaves.SampleLevel(tileSampler, (uv.yx * 5.07 + detailOrigin.xy) * 2,
                                          max(0, log2(max(footprint * 112 / weather.z, 1))));
    float flecks = saturate(.45 + 1.9 * (churn.b - .5) + 1.7 * (churn.a - .5) + noise.y);
    float2 swirl = .35 * noise + .53 * (churn.rg - .5);
    [loop] for (int j = 0; j < int(disturbanceInfo.x); ++j)
    {
        float4 hit = disturbancePoints[j];
        float2 v = (p - hit.xy) / hit.z;
        float r = length(v * float2(.86,1.08) + swirl);
        float ring = 1 - smoothstep(.02,.26,abs(r - .85 - .17 * v.x));
        float weight = hit.w * (1 - smoothstep(1.5, 2., length(v)));
        pressure = max(pressure, weight * (1 - smoothstep(.08,1.03,r) + .63 * ring));
    }
    float3 aerated = lerp(shallow.rgb * 1.06, white, smoothstep(.1,.85,flecks));
    return lerp(water, aerated, min(.91, pressure * (.26 + .71 * flecks)));
}

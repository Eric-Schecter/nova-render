// Right handed, Y up. Render in camera-relative metres, including wave phases.
// The first sixteen registers also form the complete query-kernel wave input.
[[vk::binding(0,0)]] cbuffer OceanFrame : register(b0)
{
    float4 oceanWaves[16];
    float4 rightTan, upTan, forwardY, clipInfo; // near, far, ortho, exposure
    float4 sunlight, sunColor, deep, shallow, absorption, horizon;
    float4 weather, environment, detailOrigin;
    float4 casterX, casterY, casterZ;
    float4 rippleOrigin;
    float4 vesselX, vesselY, vesselZ; // camera-relative to rigid hull frame
    float4 vesselShape; // length, beam, speed, filtered speed
    float4 vesselFlags; // permitted trail, bow, profile, mirror
    float4 disturbanceInfo, disturbanceBounds; // active count, hull immersion, reserved
    float4 disturbancePoints[64];
};
#include "ocean-waves.hlsli"

[[vk::binding(1,0)]] Texture2D<float> opaqueDepth : register(t1);
[[vk::binding(2,0)]] Texture2D<float4> microWaves : register(t2);
[[vk::binding(3,0)]] SamplerState tileSampler : register(s3);
[[vk::binding(4,0)]] TextureCube<float4> oceanEnvironment : register(t4);
[[vk::binding(5,0)]] Texture2D<float> casterMap : register(t5);
[[vk::binding(6,0)]] SamplerComparisonState casterSampler : register(s6);

struct OceanVertex
{
    float4 clip : SV_Position;
    float3 eyeRelative : TEXCOORD0;
    float4 normalCrest : TEXCOORD1;
};

OceanVertex OceanVS(float3 grid : POSITION)
{
    OceanWaveSample w = oceanEvaluate(grid.xy, grid.z);
    OceanVertex o;
    o.eyeRelative = float3(grid.x, forwardY.w, grid.y) + w.displacement;
    o.normalCrest = float4(w.normal, w.crest);
    float z = dot(forwardY.xyz, o.eyeRelative);
    float k = lerp(z, 1.0, clipInfo.z);
    float2 plane = float2(dot(rightTan.xyz, o.eyeRelative) / rightTan.w,
                          dot(upTan.xyz, o.eyeRelative) / upTan.w);
    float depth = (z - clipInfo.x) * lerp(clipInfo.y, 1.0, clipInfo.z) / (clipInfo.y - clipInfo.x);
    o.clip = float4(plane, depth, k);
    return o;
}

float3 oceanOutput(float3 radiance)
{
    float3 c = max(0, radiance) * clipInfo.w;
    c = horizon.w > .5 ? c : 1 - exp(-c);
#ifdef NOVA_WEBGL2
    if (horizon.w > .5) return c; // Linear target with application-owned display transform.
    // Direct display output. WebGPU applies this transfer in the final AA pass.
    return float3(
      c.x <= .0031308 ? c.x * 12.92 : 1.055 * pow(c.x, 1 / 2.4) - .055,
      c.y <= .0031308 ? c.y * 12.92 : 1.055 * pow(c.y, 1 / 2.4) - .055,
      c.z <= .0031308 ? c.z * 12.92 : 1.055 * pow(c.z, 1 / 2.4) - .055);
#else
    return c;
#endif
}

float3 oceanSky(float3 dir, bool background, float roughness)
{
    float height = saturate(dir.y);
    float facing = saturate(dot(dir, sunlight.xyz));
    float3 haze = horizon.rgb * (1 + .24 * pow(facing, 9));
    float3 sky = lerp(haze, float3(.026, .215, .57) * (1.0 + .24 * sunlight.y),
                      1 - exp(-height * 6.2));
    if (environment.z >= 0)
    {
        float3 rotated = float3(environment.y * dir.x + environment.x * dir.z,
                                dir.y, environment.y * dir.z - environment.x * dir.x);
        sky = oceanEnvironment.SampleLevel(tileSampler, rotated, roughness * environment.w).rgb * environment.z;
    }
    else if (height > .01)
    {
        // Layered high-altitude haze projected into world directions.
        float2 p = dir.xz / (height + .075);
        float density = microWaves.SampleLevel(tileSampler, p * .083 + .38, 1).a;
        density += .45 * microWaves.SampleLevel(tileSampler, p * .211 + .76, 1).a;
        float cloud = smoothstep(.695, 1.015, density) * smoothstep(.02, .165, height);
        sky = lerp(sky, lerp(haze, float3(1.35, 1.42, 1.5), height), cloud * .70);
    }
    sky += sunColor.rgb * sunlight.w * (.06 * pow(facing, 12) + .23 * pow(facing, 120));
    if (background)
        sky += sunColor.rgb * sunlight.w * (5 * smoothstep(.999906, .999955, facing));
    return sky;
}

struct OceanSkyVertex
{
    float4 position : SV_Position;
    float3 ray : TEXCOORD0;
};
OceanSkyVertex OceanSkyVS(uint id : SV_VertexID)
{
    float2 p = float2(id == 1 ? 3 : -1, id == 2 ? 3 : -1);
    OceanSkyVertex o;
    o.position = float4(p, 1, 1);
    o.ray = forwardY.xyz + (1 - clipInfo.z) * (rightTan.xyz * (rightTan.w * p.x) + upTan.xyz * (upTan.w * p.y));
    return o;
}
float4 OceanSkyPS(OceanSkyVertex i) : SV_Target
{
    return float4(oceanOutput(oceanSky(normalize(i.ray), true, 0)), 1);
}

float linearOceanZ(float d)
{
    return lerp(clipInfo.x * clipInfo.y / max(1e-7, clipInfo.y * (1 - d) + d * clipInfo.x),
                lerp(clipInfo.x, clipInfo.y, d), clipInfo.z);
}
float sceneZ(int2 pixel)
{
    return linearOceanZ(opaqueDepth.Load(int3(pixel, 0)));
}
#include "ocean-vessel.hlsli"
float waveShadow(float3 relative)
{
    if (absorption.w <= 0) return 1;
    float4 p = float4(relative, 1);
    float3 q = float3(dot(p, casterX), dot(p, casterY), dot(p, casterZ));
    float extent = max(abs(q.x), abs(q.y));
    if (extent >= 1 || q.z <= 0 || q.z >= 1) return 1;
#ifdef NOVA_WEBGL2
    // GL starts at the bottom left. Mirror the entire PCF kernel as well
    // as its centre so the four taps land on the same light-space texels.
    float2 uv = q.xy * .5 + .5;
    float2 s = float2(.39, -.92) * absorption.w;
#else
    float2 uv = q.xy * float2(.5, -.5) + .5;
    float2 s = float2(.39, .92) * absorption.w;
#endif
    float d = q.z - sunColor.w;
    float visibility = casterMap.SampleCmpLevelZero(casterSampler, uv + s.xy, d)
                     + casterMap.SampleCmpLevelZero(casterSampler, uv - s.xy, d)
                     + casterMap.SampleCmpLevelZero(casterSampler, uv + float2(s.y,-s.x), d)
                     + casterMap.SampleCmpLevelZero(casterSampler, uv - float2(s.y,-s.x), d);
    return lerp(visibility * .25, 1, smoothstep(.82, 1, extent));
}
float4 OceanPS(OceanVertex i) : SV_Target
{
    float3 V = normalize(lerp(-i.eyeRelative, -forwardY.xyz, clipInfo.z));
    float3 L = sunlight.xyz;
    // The CPU reduces each texture origin modulo one in double precision.
    float2 p = i.eyeRelative.xz;
    float scale = weather.z;
    float2 w = weather.xy;
    float2 uv = float2(dot(w, p), dot(float2(-w.y, w.x), p)) * (.071 / scale);
    float2 warped = float2(.79 * uv.x + .61 * uv.y, .79 * uv.y - .61 * uv.x);
    float4 a = microWaves.Sample(tileSampler, uv + rippleOrigin.xy);
    float4 b = microWaves.Sample(tileSampler, warped * 2.37 + rippleOrigin.zw);
    float4 c = microWaves.Sample(tileSampler, uv.yx * 5.07 + detailOrigin.xy);
    float2 bump = (a.rg - .5) + (b.gr - .5) * .72 + (c.rg - .5) * .42;
    float3 N = normalize(i.normalCrest.xyz + float3(bump.x, 0, bump.y) * weather.w);
    float distance = length(i.eyeRelative);
    float z = dot(i.eyeRelative, forwardY.xyz);
    float nv = saturate(dot(V, N));
    float nl = saturate(dot(N, L));
    float visibility = waveShadow(i.eyeRelative);
    float gap = max(0, sceneZ(int2(i.clip.xy)) - z);
    float thickness = gap * lerp(distance / max(z, .01), 1, clipInfo.z);
    // A submerged, nearly vertical hull is not a horizontal sand bed.
    // Limit the bottom contribution at grazing angles and at depth steps.
    // Visible floor light traverses the absorbing medium in both directions.
    float contactDepth = thickness / scale;
    float down = saturate(V.y);
    float floorVisibility = smoothstep(.12, .78, down) + .17 * exp(-contactDepth * 2);
    float path = thickness * (1 + down / max(.18, L.y));
    float3 transmittance = exp(-absorption.xyz * min(path, 150)) * saturate(floorVisibility);
    transmittance *= 1 - smoothstep(.76, .99, (gap + z) / clipInfo.y);
    transmittance *= 1 - smoothstep(.4, 2.4, fwidth(thickness));
    if (vesselShape.x > 0 && thickness < 2 * vesselShape.y)
        transmittance *= hullBottomLight(i.eyeRelative - V * thickness, contactDepth);
    float ridge = saturate(i.normalCrest.w * 3.4 + (i.eyeRelative.y - forwardY.w) * .14);
    float scatter = pow(saturate(dot(-V,L) * .6 + .4), 4) * ridge;
    float3 volume = lerp(deep.rgb, shallow.rgb, transmittance);
    volume = lerp(volume, shallow.rgb, saturate(ridge * .34 + scatter * .62));
    float3 water = volume * (horizon.rgb * .23 + (nl * .26 + scatter * .21) * sunlight.w * sunColor.rgb * visibility);
    // Occlusion next to an immersed object, independent of the sun shadow.
    water *= 1 - .57 * exp(-contactDepth * 1.75);
    float3 reflected = reflect(-V, N);
    reflected.y = abs(reflected.y);
    // Dielectric air/water F0 at IOR 1.333. Integrate a broader lobe at grazing angles.
    float fresnel = .02037 + .97963 * pow(1 - nv, 5);
    float footprint = max(length(ddx(i.eyeRelative)), length(ddy(i.eyeRelative)));
    float rough = .155 + .115 * saturate(weather.w) + .16 * saturate(footprint * .6);
    if (deep.w > .5)
    {
        float3 sky = oceanSky(reflected, false, rough);
        water = lerp(water, sky * lerp(.32, 1, visibility), fresnel * (1 - .42 * rough));
    }
    if (shallow.w > .5 && nl > 0)
    {
        float3 H = normalize(L + V);
        float nh = saturate(dot(N, H));
        float alpha = rough * rough;
        float a2 = alpha * alpha;
        float den = nh * nh * (a2 - 1) + 1;
        float D = a2 / (3.14159265 * den * den);
        float G = .5 / max(.0001, nl * lerp(nv, 1, alpha) + nv * lerp(nl, 1, alpha));
        float F = .02037 + .97963 * pow(1 - saturate(dot(V, H)), 5);
        float sparkle = D * G * F * nl;
        water += sunColor.rgb * sunlight.w * visibility * sparkle / (1 + .085 * sparkle);
    }
    float3 white = float3(.8, .96, .99) * (.59 + .21 * sunColor.rgb * sunlight.w * visibility);
    float lace = 0;
    if (detailOrigin.z > .5)
    {
        float froth = dot(float3(a.b,b.b,c.b),float3(.48,.30,.22));
        lace = saturate(.5 + (froth - .5) * 4.1 + (a.a - .5) * .96
                              + (b.r + c.g - 1) * .68);
        float whitecap = smoothstep(.113, .31, i.normalCrest.w + (lace - .53) * .123);
        float contact = 1 - smoothstep(.03, .58 + .58 * lace, contactDepth);
        float2 stepUV = max(1, min(5, .07 * scale / max(footprint, .001))) * float2(1, 0);
        if (distance < 105)
        {
            // Also see silhouettes in front of the water (a steep hull can
            // leave no submerged texel directly under the visible pixel).
            int2 pixel = int2(i.clip.xy);
            int2 dx = int2(stepUV + .5);
            float n = min(min(sceneZ(pixel + dx), sceneZ(pixel - dx)),
                          min(sceneZ(pixel + dx.yx), sceneZ(pixel - dx.yx)));
            contact = max(contact, (1 - smoothstep(.15, .8, abs(n - z) / scale)) * .82);
        }
        float foam = saturate(whitecap * smoothstep(.13, .77, lace) +
                              contact * (.23 + .77 * smoothstep(.09, .74, lace)));
        water = lerp(water, white, foam);
    }
    if (vesselShape.x > 0)
        water = shipWater(water, i.eyeRelative, z, i.normalCrest.xyz, nv, lace, bump, white, footprint);
    if (disturbanceInfo.x > 0)
        water = disturbedWater(water, p, bump, uv, white, footprint);
    float fog = 1 - exp(-distance * detailOrigin.w);
    fog = max(fog, smoothstep(.69, .98, z / clipInfo.y));
    float facing = saturate(dot(-V, L));
    float3 haze = environment.z >= 0
        ? oceanEnvironment.SampleLevel(tileSampler, float3(-V.x * environment.y - V.z * environment.x, .003,
                                     V.x * environment.x - V.z * environment.y), .5).rgb * environment.z
        : horizon.rgb * (1 + .24 * pow(facing, 9)) +
          sunColor.rgb * sunlight.w * (.06 * pow(facing, 12) + .23 * pow(facing, 120));
    return float4(oceanOutput(lerp(water, haze, fog)), 1);
}

// Same inverse solve as on the CPU. Queries do not read back render targets.
#ifdef NOVA_WEBGL2
// WebGL 2 captures three float4s per input point with transform feedback.
// Keep the order and contents identical to the compute buffer below.
struct OceanProbe
{
    float4 position : SV_Position;
    float4 displacementHeight : TEXCOORD0;
    float4 normalCrest : TEXCOORD1;
    float4 velocity : TEXCOORD2;
};
OceanProbe OceanQueryVS(float2 pointXZ : POSITION)
{
    OceanWaveSample w = oceanSampleWorld(pointXZ);
    OceanProbe o;
    o.position = float4(0, 0, 0, 1);
    o.displacementHeight = float4(w.displacement, w.displacement.y + rightTan.y);
    o.normalCrest = float4(w.normal, w.crest);
    o.velocity = float4(w.velocity, 0);
    return o;
}
float4 OceanQueryPS() : SV_Target
{
    return 0;
}
#else
[[vk::binding(7,0)]] StructuredBuffer<float2> queryPoints : register(t7);
[[vk::binding(8,0)]] RWStructuredBuffer<float4> queryResults : register(u8);
[numthreads(64,1,1)]
void OceanQueryCS(uint3 id : SV_DispatchThreadID)
{
    if (id.x >= uint(rightTan.x)) return;
    OceanWaveSample w = oceanSampleWorld(queryPoints[id.x]);
    queryResults[id.x * 3] = float4(w.displacement, w.displacement.y + rightTan.y);
    queryResults[id.x * 3 + 1] = float4(w.normal, w.crest);
    queryResults[id.x * 3 + 2] = float4(w.velocity, 0);
}
#endif

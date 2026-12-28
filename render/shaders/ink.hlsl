// Optical density RGB, mobile water A. Fixed 1/30 s steps; no frame-dependent noise.
[[vk::binding(0, 0)]] cbuffer InkSettings : register(b0)
{
    float2 canvasSize;
    float pigment;
    float water;
    float splitBrush;
    float diffusion;
    float absorption;
    float pressure;
};
[[vk::binding(1, 0)]] Texture2D<float4> paper : register(t1);
[[vk::binding(2, 0)]] Texture2D<float4> wash : register(t2);
[[vk::binding(3, 0)]] Texture2D<float4> stain : register(t3);
[[vk::binding(4, 0)]] [[vk::image_format("rgba16f")]] [[vk::ext_decorate(25)]]
RWTexture2D<float4> nextWash : register(u4);
[[vk::binding(5, 0)]] [[vk::image_format("rgba16f")]] [[vk::ext_decorate(25)]]
RWTexture2D<float4> nextStain : register(u5);

float hash21(float2 p)
{
    float3 q = frac(p.xyx * float3(.1031, .1030, .0973));
    q += dot(q, q.yzx + 33.33);
    return frac((q.x + q.y) * q.z);
}

float noise(float2 p)
{
    float2 a = floor(p);
    float2 f = frac(p);
    f = f * f * (3 - 2 * f);
    return lerp(lerp(hash21(a), hash21(a + float2(1, 0)), f.x),
                lerp(hash21(a + float2(0, 1)), hash21(a + 1), f.x), f.y);
}

float4 InkVS(uint id : SV_VertexID) : SV_Position
{
    return float4(id == 1 ? 3 : -1, id == 2 ? 3 : -1, 0, 1);
}

// Bake the sheet once. Fibres shape both pigment uptake and the visible tooth.
float4 PaperPS(float4 pos : SV_Position) : SV_Target
{
    float2 p = pos.xy;
    float grain = hash21(p);
    float fibre = noise(float2(p.x + .57 * p.y, p.y - .57 * p.x) * float2(.066, .89));
    fibre += noise(float2(p.x - .26 * p.y, p.y + .26 * p.x) * float2(.77, .084));
    float sizing = noise(p * .33) * .46 + .26 * noise(p * .084) + .14 * fibre;
    float cloud = noise(p * .009) * .65 + noise(p * .038) * .35;
    return float4(grain, sizing, fibre * .5, cloud);
}

struct Tip
{
    float4 axis : POSITION;   // centre and signed brush radius
    float4 brush : TEXCOORD0; // transverse coordinate, distance, seed, dryness
    float4 load : TEXCOORD1;  // absorption spectrum and moisture
};

struct Mark
{
    float4 position : SV_Position;
    float4 brush : TEXCOORD0;
    float4 load : TEXCOORD1;
};

Mark BrushVS(Tip tip)
{
    Mark m;
    float2 xy = tip.axis.xy + tip.axis.zw * (tip.brush.w < 0 ? 1 : pressure);
    m.position = float4(xy / canvasSize * float2(2, -2) + float2(-1, 1), 0, 1);
    m.brush = tip.brush;
    m.load = tip.load;
    return m;
}

struct Deposit
{
    float4 mobile : SV_Target0;
    float4 fixedInk : SV_Target1;
};

Deposit BrushPS(Mark m)
{
    float4 tooth = paper.Load(int3(m.position.xy, 0)) - .5;
    float s = m.brush.x;
    float a = m.brush.y;
    float seed = m.brush.z;
    float dry = saturate(m.brush.w * splitBrush);
    // Striations follow the changing direction and pressure of the nib.
    float v = s + .035 * noise(float2(a * .034, seed + s * 3));
    float tuft = noise(float2(v * 8.5 + seed, a * .010));
    float hair = noise(float2(v * 31 + seed, a * .024));
    float bristles = .45 * tuft + .55 * hair;
    float edge = abs(s) + .085 * tooth.x + .16 * tooth.y + .07 * (tuft - .5);
    float cover = 1 - smoothstep(.81, 1.02, edge);
    float gaps = bristles + .21 * tooth.x + .24 * tooth.z + .08 * tooth.y;
    float cutoff = dry * .73 - .15 + .12 * abs(s);
    float split = smoothstep(cutoff - .07, cutoff + .075, gaps);
    float shade = (1 + .36 * tooth.y + .17 * tooth.x + .31 * tooth.z) *
                  (1 + (bristles - .5) * (.52 + dry) + .27 * s);
    // Negative dryness denotes a broad wash, opaque at its ridge and feathered at its foot.
    if (m.brush.w < 0)
    {
        float fade = saturate(1 - s + .14 * tooth.w + .085 * tooth.y);
        cover = fade * fade * (.86 + .28 * noise(m.position.xy * .021));
        split = 1;
        shade = 1 + .13 * tooth.x + .28 * tooth.y;
    }
    float wetness = water * m.load.w;
    float3 color = m.load.rgb * pigment * shade * cover * split;
    float mobile = .89 * saturate(wetness * 1.1);
    Deposit result;
    result.mobile = float4(color * mobile, wetness * cover * split);
    result.fixedInk = float4(color * (1 - mobile), 0);
    return result;
}

// A symmetric exchange across each cell face conserves the pigment before it
// binds to the paper. The dry fraction never starts moving again.
float4 exchange(float4 here, int2 there, float threshold)
{
    float4 other = wash.Load(int3(clamp(there, int2(0, 0), int2(canvasSize) - 1), 0));
    float conductance = saturate((max(here.w, other.w) - threshold) * 3.8);
    return (other - here) * conductance;
}

[numthreads(8, 8, 1)]
void DiffuseCS(uint3 tid : SV_DispatchThreadID)
{
    int2 p = int2(tid.xy);
    if (any(p >= int2(canvasSize))) return;
    float4 q = wash.Load(int3(p, 0));
    float3 dry = stain.Load(int3(p, 0)).xyz;
    float4 localFlow = exchange(q, p + int2(1, 0), 0) + exchange(q, p - int2(1, 0), 0) +
                       exchange(q, p + int2(0, 1), 0) + exchange(q, p - int2(0, 1), 0);
    // Longer fibre paths only carry a very wet wash. Each ring has four
    // neighbours, so keep the sum of coefficients below 1/4.
    float4 capillary = exchange(q, p + int2(2, 1), .38) + exchange(q, p - int2(2, 1), .38) +
                       exchange(q, p + int2(-1, 2), .38) + exchange(q, p - int2(-1, 2), .38);
    q = max(0, q + (.097 * localFlow + .061 * capillary) * diffusion);
    float size = paper.Load(int3(p, 0)).y;
    float moisture = max(0, min(q.a, 1.6) - (.016 + .017 * size) * absorption);
    float bind = moisture < .001 ? 1 : saturate(absorption * (.008 + .043 * size * size) /
                                                 (.28 + moisture));
    float3 absorbed = q.rgb * bind;
    nextWash[p] = float4(q.rgb - absorbed, moisture);
    nextStain[p] = float4(dry + absorbed, 0);
}

float4 SheetPS(float4 pos : SV_Position) : SV_Target
{
    int3 p = int3(pos.xy, 0);
    float4 f = paper.Load(p) - .5;
    float3 base = float3(.968, .951, .898) + dot(f, float4(.039, .032, .042, .03));
    float4 q = wash.Load(p);
    float3 density = stain.Load(p).rgb + 1.13 * q.rgb;
    return float4(lerp(float3(.048, .056, .054), base, exp(-density)), 1);
}

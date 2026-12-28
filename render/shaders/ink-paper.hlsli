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

// Perspective G-buffer display for the valley. Diffuse broad washes, sparse
// contours and directional dry ink all use the same scene / light sample.
#include "ink-paper.hlsli"

[[vk::binding(0, 0)]] cbuffer Landscape : register(b0)
{
    float4 eyeStyle;
    float4 forwardTan;
    float4 rightWidth;
    float4 upHeight;
};
[[vk::binding(1, 0)]] Texture2D<float4> lit : register(t1);
[[vk::binding(2, 0)]] Texture2D<float4> base : register(t2);
[[vk::binding(3, 0)]] Texture2D<float4> normals : register(t3);
[[vk::binding(4, 0)]] Texture2D<float4> positionAO : register(t4);
[[vk::binding(5, 0)]] Texture2D<float4> revealage : register(t5);

float3 decodeNormal(float2 e)
{
    float3 v = float3(e, 1 - abs(e.x) - abs(e.y));
    float t = saturate(-v.z);
    v.xy += float2(e.x >= 0 ? -t : t, e.y >= 0 ? -t : t);
    return normalize(v);
}

float logDepth(int2 p)
{
    float2 z = positionAO.Load(int3(p, 0)).xy;
    return z.x + z.y;
}

float value(float3 c)
{
    return dot(c, float3(.25, .64, .11));
}

// Creases and foreground silhouettes only. Reject gradual variations of depth
// across the ground and sub-pixel variations of the shading normal.
float contour(int2 p, float z, float3 n)
{
    float d = logDepth(p) - z;
    float3 other = decodeNormal(normals.Load(int3(p, 0)).zw);
    return max(smoothstep(.023, .16, d),
               .42 * smoothstep(.22, .77, 1 - dot(n, other)));
}

// Interpolate two decorrelated noise slices. Unlike a projected hatch
// this has a finite footprint on slopes facing along the brush direction.
float grain3(float3 p)
{
    float2 xy = p.xy + floor(p.z) * float2(43, 19);
    float f = frac(p.z);
    return lerp(noise(xy), noise(xy + float2(43, 19)), f*f*(3 - 2*f));
}

float dryMarks(float3 w, float clouds, float pools, float span)
{
    // Lean the brush into the slope. Its long axis has both a horizontal
    // and a vertical component so marks also read on nearly level ground.
    float3 q = float3(w.x + .34 * w.y - .24 * w.z, w.y + .65 * w.z, w.z - .65 * w.y);
    q.xz += float2(.34, -.16) * clouds + float2(.036, .055) * pools;
    float tufts = grain3(q * float3(8.5, 1.2, 2.4));
    float splits = grain3(q * float3(25, 2.75, 6));
    float hairs = grain3(q * float3(61, 5.6, 12));
    float body = lerp(tufts, .5, smoothstep(.028, .11, span));
    body += .47 * (splits - .5) * (1 - smoothstep(.005, .021, span));
    body += .32 * (hairs - .5) * (1 - smoothstep(.002, .009, span));
    return smoothstep(.415, .92, body);
}

float4 LandscapePS(float4 position : SV_Position) : SV_Target
{
    int mode = int(eyeStyle.w);
    bool tint = mode == 2;
    bool brush = mode == 3;
    float2 size = float2(rightWidth.w, upHeight.w);
    float2 screen = position.xy;
    int2 pixel = int2(screen);
    int2 p = pixel + 1;
    float4 albedo = base.Load(int3(p, 0));
    bool covered = albedo.w > 0;
    bool river = revealage.Load(int3(p, 0)).r < .99;
    float z = logDepth(p);
    float depth = exp2(z);
    float2 uv = (2 * screen - size) * forwardTan.w / size.y;
    float3 ray = forwardTan.xyz + uv.x * rightWidth.xyz - uv.y * upHeight.xyz;
    float3 world = eyeStyle.xyz + ray * depth;
    if (mode == 4)
    {
        // Linear view depth for validation. Exclude sky, water and the entire
        // animated fox volume from rigid-surface correspondence measurements.
        float packed = clamp(round(depth * 1024), 0, 65535);
        bool animated = length(world.xz - float2(2.45, .9)) < 1.9;
        return float4(floor(packed / 256) / 255, fmod(packed, 256) / 255,
                      covered && !river && !animated ? 1 : 0, 1);
    }

    float4 tooth = PaperPS(position) - .5;
    float grain = dot(tooth, float4(.053, .045, .043, .036));
    float3 sheet = float3(.969, .953, .902) + grain * .72;
    float3 pigment = float3(.042, .057, .061);
    if (!covered && !river)
    {
        float haze = smoothstep(.02, .38, ray.y) * (.65 + .35 * noise(ray.xy * 9));
        return float4(sheet - haze * (tint ? float3(.25, .11, .036) : .08.xxx), 1);
    }
    float3 rgb = lit.Load(int3(pixel, 0)).rgb;
    float lum = value(rgb);
    float3 n = decodeNormal(normals.Load(int3(p, 0)).zw);
    float3 shade = decodeNormal(normals.Load(int3(p, 0)).xy);
    float ink;
    float3 glaze;
    if (river)
    {
        // Transparent water has no G-buffer entry. Intersect its actual plane,
        // instead of assigning brush strokes to the reflected tree behind it.
        float3 surface = eyeStyle.xyz - ray * (eyeStyle.y / min(ray.y, -.001));
        float2 q = surface.xz;
        float warp = noise(q * float2(1.3, 3.1));
        float ripple = noise(float2(q.x * 3.3, q.y * 39 + 2 * warp));
        float reflection = 1 - smoothstep(.29, .54, lum);
        ink = .038 + .54 * reflection + .1 * warp;
        ink += (brush ? .31 : .13) * smoothstep(.64,.9,ripple);
        ink *= smoothstep(.07, .38, ripple) * .7 + .3;
        glaze = float3(.15, .045, .018) * (.32 + warp);
    }
    else
    {
        float leaf = 1 - smoothstep(.09, .155, albedo.r);
        float green = smoothstep(.012,.13,albedo.g - albedo.r);
        float pine = green * leaf;
        float meadow = green * (1 - pine);
        float3 w = world;
        float footprint = 2 * depth * forwardTan.w / size.y;
        float clouds = grain3(w * .92);
        float pools = grain3(w * 4.6 + clouds);
        float grainWorld = grain3(w * 21);
        float span = footprint / max(.32, abs(dot(n, normalize(ray))));
        float fleck = lerp(grainWorld, .5, smoothstep(.011,.045,span));
        float dry = dryMarks(w, clouds, pools, span);
        float edge = (contour(p + int2(1,0),z,n) + contour(p - int2(1,0),z,n) +
                      contour(p + int2(0,1),z,n) + contour(p - int2(0,1),z,n));
        edge = saturate(edge * .69) * smoothstep(.2, .59, .33 * dry + .74 * pools);
        float shadeInk = saturate(.52 - .48 * dot(shade, normalize(float3(-.63,.86,.54))));
        float fold = saturate((.80 - lum) * 1.6 + .24 * shadeInk);
        float valley = 1 - smoothstep(.6, 4.2, w.y + (clouds-.5)*3.3);
        float mist = smoothstep(7, 23, depth) * (.39 + .59 * valley);
        float tone = .12 + .7 * fold + .13 * shadeInk;
        float wash = tone + .49 * (clouds - .5) + .35 * (pools - .5) + .24 * (fleck - .5);
        wash *= .92 + .33 * dry;
        wash *= 1 - .58 * smoothstep(.68, .91, lum);
        float needles = noise(float2(w.x * 14 + w.z * 9, w.y * 22 + clouds * 4));
        wash = lerp(wash, .66 + (.45-lum) * .51 + (pools-.5)*.66 + (needles-.5)*.31, pine);
        float scratch = smoothstep(-.16,.99,dry + .09 * (fleck-.5));
        float shadeBands = smoothstep(.24,.71,wash) * .37 + .55 * wash;
        float broken = shadeBands * (.79 + .42 * scratch) + (.49 * scratch - .086);
        broken += .14 * (fleck - .5) + .12 * (pools - .5);
        ink = brush ? lerp(broken, wash * (.87 + .48 * scratch), pine) : wash;
        ink = saturate(ink + edge * (brush ? .48 : .23));
        ink *= 1 - mist;
        glaze = lerp(float3(.165, .06, .017), float3(.075,.02,.119), meadow);
        glaze = lerp(glaze, float3(.17, .046, .081), pine);
        glaze *= saturate(ink * 1.8 + .11);
        if (albedo.r > albedo.g * 1.35) glaze = float3(.017, .099, .15);
    }
    ink = saturate(ink * (1 + .084 * tooth.y + .05 * tooth.x));
    float3 result = lerp(sheet, pigment, ink * (tint ? .76 : .97));
    if (tint) result -= glaze;
    return float4(saturate(result), 1);
}

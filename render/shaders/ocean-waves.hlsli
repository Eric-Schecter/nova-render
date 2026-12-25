#ifndef NOVA_OCEAN_WAVES
#define NOVA_OCEAN_WAVES

// The caller declares float4 oceanWaves[16] in its constant buffer.
// See OceanWaves.js for the spectrum, phase wrapping and steepness bound.
struct OceanWaveSample
{
    float3 displacement;
    float3 normal;
    float3 velocity;
    float  crest;
};

struct OceanWaveState
{
    float3 displacement;
    float3 velocity;
    float3 jacobian; // xx, xz, zz of the horizontal position derivative
    float2 slope;    // vertical displacement derivative in parameter space
};

OceanWaveState oceanWaveState(float2 xz, float spacing)
{
    OceanWaveState wave = (OceanWaveState)0;
    wave.jacobian = float3(1, 0, 1);
    [unroll] for (uint i = 0; i < 8; ++i)
    {
        float4 phase = oceanWaves[2 * i];
        float4 shape = oceanWaves[2 * i + 1];
        float2 d = phase.xy;
        float k = phase.z, omega = shape.z;
        // Suppress waves approaching the geometric Nyquist frequency smoothly.
        // Spacing is continuous in world space. A query uses the full spectrum.
        float fade = 1 - smoothstep(1.0, 2.7, k * spacing);
        float a = shape.x * fade, b = shape.y * fade;
        float s, c;
        sincos(k * dot(d, xz) + phase.w, s, c);
        wave.displacement += float3(d.x * b * c, a * s, d.y * b * c);
        wave.velocity += float3(d.x * b * s, -a * c, d.y * b * s) * omega;
        wave.jacobian -= float3(d.x * d.x, d.x * d.y, d.y * d.y) * (b * k * s);
        wave.slope += d * (a * k * c);
    }
    return wave;
}

float2 oceanAdjugateTimes(float3 j, float2 v)
{
    return j.zx * v - j.y * v.yx;
}

OceanWaveSample oceanEvaluate(float2 xz, float spacing)
{
    OceanWaveState wave = oceanWaveState(xz, spacing);
    float3 j = wave.jacobian;
    float determinantXZ = j.x * j.z - j.y * j.y;
    float2 horizontal = -oceanAdjugateTimes(j, wave.slope);
    OceanWaveSample result;
    result.displacement = wave.displacement;
    result.normal = normalize(float3(horizontal.x, determinantXZ, horizontal.y));
    result.velocity = wave.velocity;
    result.crest = saturate(1 - determinantXZ);
    return result;
}

// Invert the horizontal Gerstner displacement. Keep the residual in local
// coordinates so it remains well-conditioned far from the scene origin.
OceanWaveSample oceanSampleWorld(float2 xz)
{
    float2 offset = 0, fallback = 0;
    float limit = 1e30;
    [loop] for (uint step = 0; step < 48; ++step)
    {
        OceanWaveState wave = oceanWaveState(xz + offset, 0);
        float2 residual = offset + wave.displacement.xz;
        float error = dot(residual, residual);
        if (error < 1e-12)
            break;
        if (error > limit)
        {
            offset = fallback;
            limit = 1e30;
        }
        else
        {
            fallback = -wave.displacement.xz;
            limit = error * 0.5;
            float3 j = wave.jacobian;
            offset -= oceanAdjugateTimes(j, residual) / (j.x * j.z - j.y * j.y);
        }
    }
    return oceanEvaluate(xz + offset, 0);
}

#endif

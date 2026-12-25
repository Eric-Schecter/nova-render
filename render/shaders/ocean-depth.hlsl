// Optional fallback for application targets without COPY_SRC, including MSAA.
#ifdef OCEAN_MSAA
[[vk::binding(0,0)]] Texture2DMS<float, 4> sourceDepth : register(t0);
#else
[[vk::binding(0,0)]] Texture2D<float> sourceDepth : register(t0);
#endif
float4 OceanDepthVS(uint id : SV_VertexID) : SV_Position
{
    return float4(id == 1 ? 3 : -1, id == 2 ? 3 : -1, 0, 1);
}
float OceanDepthPS(float4 pos : SV_Position) : SV_Target
{
#ifdef OCEAN_MSAA
    return min(min(sourceDepth.Load(int2(pos.xy), 0), sourceDepth.Load(int2(pos.xy), 1)),
               min(sourceDepth.Load(int2(pos.xy), 2), sourceDepth.Load(int2(pos.xy), 3)));
#else
    return sourceDepth.Load(int3(pos.xy, 0));
#endif
}

// Map-only draws skin the proxy directly from the original vertex indices.
struct SkinInput
{
    float4 position, normal;
    uint4 joints;
    float4 weights;
};
[[vk::binding(2, 0)]] StructuredBuffer<SkinInput> skin;
[[vk::binding(3, 0)]] StructuredBuffer<float4> palette;
[[vk::binding(0, 0)]] cbuffer Projection
{
    float4 axisX, axisY, axisZ;
    float4x4 world;
    uint vertexBase, paletteBase, directSkin, padding;
};
#include "shadow-skin.hlsli"
[[vk::binding(1, 0)]] StructuredBuffer<float4> triangles;
struct MapVertex
{
    float4 position : SV_Position;
    float depth : TEXCOORD0;
};
MapVertex VSMain(uint id : SV_VertexID)
{
    float3 local;
    if (directSkin)
        local = posedPosition(vertexBase + id);
    else
        local = triangles[(id / 3) * 12 + 8 + id % 3].xyz;
    float4 p = mul(world, float4(local, 1));
    MapVertex result;
    result.position = float4(dot(p, axisX), dot(p, axisY), .5, 1);
    result.depth = dot(p, axisZ);
    return result;
}
float PSMain(MapVertex input) : SV_Target0
{
    return input.depth;
}

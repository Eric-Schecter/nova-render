// The refit pass has already skinned the proxy into the scene buffer.
[[vk::binding(0, 0)]] cbuffer Projection
{
    float4 axisX, axisY, axisZ;
    float4x4 world;
};
[[vk::binding(1, 0)]] StructuredBuffer<float4> triangles;
struct MapVertex
{
    float4 position : SV_Position;
    float depth : TEXCOORD0;
};
MapVertex VSMain(uint id : SV_VertexID)
{
    float4 p = mul(world, float4(triangles[(id / 3) * 12 + 8 + id % 3].xyz, 1));
    MapVertex result;
    result.position = float4(dot(p, axisX), dot(p, axisY), .5, 1);
    result.depth = dot(p, axisZ);
    return result;
}
float PSMain(MapVertex input) : SV_Target0
{
    return input.depth;
}

// Matches SkinInput and the 12 float4 rows of a packed scene instance.
struct SkinInput
{
    float4 position, normal;
    uint4 joints;
    float4 weights;
};
[[vk::binding(0, 0)]] StructuredBuffer<SkinInput> skin;
[[vk::binding(1, 0)]] StructuredBuffer<float4> palette;
[[vk::binding(2, 0)]] StructuredBuffer<uint> order;
[[vk::binding(3, 0)]] RWStructuredBuffer<float4> records;
[[vk::binding(4, 0)]] cbuffer Parameters
{
    uint root, vertexBase, paletteBase, nodeCount;
    uint first, count, triangles, compactNodes;
};

uint nodeRow(uint index)
{
    return root * 12 + (compactNodes ? index * 3 : index * 12 + 8);
}

// Leaf offsets retain their logical nodeCount prefix in both layouts.
uint triangleRow(uint index)
{
    uint prefix = compactNodes ? (nodeCount + 3) / 4 : nodeCount;
    return (root + prefix + index) * 12 + 8;
}

float3 posedPosition(uint index)
{
    SkinInput v = skin[index];
    if (v.normal.w > 0)
    {
        uint start = uint(v.normal.w) - 1;
        uint n = skin[start].joints.z;
        for (uint i = 0; i < n; ++i)
        {
            SkinInput delta = skin[start + i];
            uint k = delta.joints.y;
            float weight = palette[(paletteBase + delta.joints.x) * 4 + k / 4][k % 4];
            v.position += weight * delta.position;
        }
    }
    float3 p = 0;
    [unroll] for (uint c = 0; c < 4; ++c)
    {
        float3 column = 0;
        [unroll] for (uint j = 0; j < 4; ++j)
            if (v.weights[j] != 0)
                column += palette[(paletteBase + v.joints[j]) * 4 + c].xyz * v.weights[j];
        p += column * v.position[c];
    }
    return p;
}

[numthreads(64, 1, 1)]
void RefitShadows(uint3 id : SV_DispatchThreadID)
{
    if (id.x >= count)
        return;
    uint index = order[first + id.x];
    if (triangles != 0)
    {
        uint row = triangleRow(id.x);
        [unroll] for (uint v = 0; v < 3; ++v)
        {
            uint source = triangles == 2 ? order[id.x * 3 + v] : index * 3 + v;
            records[row + v].xyz = posedPosition(vertexBase + source);
        }
        return;
    }
    uint row = nodeRow(index);
    uint4 links = uint4(records[row + (compactNodes ? 2 : 3)]);
    float3 lo, hi;
    if (links.w == 0)
    {
        uint a = nodeRow(links.x);
        uint b = nodeRow(links.y);
        lo = min(records[a].xyz, records[b].xyz);
        hi = max(records[a + 1].xyz, records[b + 1].xyz);
    }
    else
    {
        lo = hi = records[triangleRow(links.z - nodeCount)].xyz;
        for (uint i = 0; i < links.w; ++i)
        {
            uint t = triangleRow(links.z - nodeCount + i);
            float3 a = records[t].xyz, b = records[t + 1].xyz, c = records[t + 2].xyz;
            lo = min(lo, min(a, min(b, c)));
            hi = max(hi, max(a, max(b, c)));
        }
    }
    records[row].xyz = lo;
    records[row + 1].xyz = hi;
}

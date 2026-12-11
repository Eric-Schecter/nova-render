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

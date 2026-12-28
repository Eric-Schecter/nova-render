// Appended to model.hlsl at build time. The standard vertex path retains
// node transforms, morphs and animated skinning. Reuse the atlas for cutouts.
#ifndef NOVA_WEBGL2
// WebGL 2 uses VSMain directly and omits non-casters before submitting.
VertexOut OceanCasterVS(uint id : SV_VertexID, uint instanceId : SV_InstanceID)
{
    VertexOut o = VSMain(id, instanceId);
    if (lightDirection.w > .5 && lightDirection.w < 1.5 && loadInstance(instanceId).uv.z < .5)
        o.position = float4(2, 2, 2, 1);
    return o;
}
#endif
void OceanCasterPS(VertexOut input, bool face : SV_IsFrontFace)
{
    SurfaceData s = sampleSurface(input);
    materialCoverage(s, face, input.winding, false);
}

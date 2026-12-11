#pragma once
#include <cstdint>
namespace render
{
    // Raster scene light shadows, evaluated on the GPU using shared per-asset BVHs.
    struct SceneShadowSettings
    {
        bool     enabled  = false;
        float    softness = 1;
        uint32_t samples  = 8;
        float    bias     = .002f;
        // PBR scene rasterization uses guided deferred shadows when compatible.
        bool     halfResolution = false;
        // Reproject compact visibility for the single directional light.
        // Requires half resolution and a non-MSAA, non-TAA raster pass.
        bool     temporalReconstruction = false;
        // Vary the ray budget for single-sample temporal directional shadows.
        bool     adaptiveSampling = false;
    };
} // namespace render

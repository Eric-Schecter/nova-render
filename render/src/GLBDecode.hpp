#pragma once
#include "render/GLB.hpp"

namespace render::detail
{
    // Keep KTX2 payloads for the image callback instead of round-tripping via PNG.
    std::vector<uint8_t> prepareModelGLB(std::vector<uint8_t> source);
} // namespace render::detail

#pragma once

#include <cstddef>
#include <nlohmann/json_fwd.hpp>
#include <vector>

namespace render::detail
{
    // Repack compressed and plain GLB views into a single embedded buffer.
    void decodeMeshoptViews(nlohmann::json& json, std::vector<unsigned char>& bin, size_t maxBytes);
} // namespace render::detail

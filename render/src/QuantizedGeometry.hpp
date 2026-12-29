#pragma once

#include <cstddef>
#include <nlohmann/json_fwd.hpp>
#include <vector>

namespace render::detail
{
    void decodeQuantizedGeometry(nlohmann::json& json, std::vector<unsigned char>& bin, std::size_t maxBytes);
} // namespace render::detail

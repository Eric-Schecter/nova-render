#pragma once

#include <render/Image.hpp>

#include <cstddef>

namespace render::detail
{
    // Decode only the base level into unpremultiplied RGBA8 material data.
    Image decodeKTX2(const unsigned char* bytes, std::size_t size, std::size_t maxDecodedBytes = 8192u * 8192u * 4u);
} // namespace render::detail

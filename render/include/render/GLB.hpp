#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

namespace render
{
    // Expand embedded GLB streams without flattening the scene. Pass std::move(bytes)
    // to reuse uncompressed input. Errors throw. Available in SDKs with glTF enabled.
    inline constexpr std::size_t defaultGLBBufferLimit = 512u * 1024u * 1024u;
    std::vector<uint8_t>         DecodeGLB(std::vector<uint8_t> source, std::size_t maxBytes = defaultGLBBufferLimit);
} // namespace render

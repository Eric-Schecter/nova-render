#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

namespace render
{
    // LDR UNORM targets for 2D KHR_texture_basisu. Choose the matching sRGB
    // texture view for color slots. No gamma conversion or premultiplication.
    enum class KTX2Format
    {
        RGBA8,
        BC7,
        ETC2,
        ASTC4x4
    };

    struct KTX2Level
    {
        // Logical pixel dimensions. Compressed rows consist of 4x4 blocks,
        // including the padded final block for mips smaller than 4 pixels.
        uint32_t             width = 0, height = 0, bytesPerRow = 0;
        std::vector<uint8_t> data;
    };

    struct KTX2Texture
    {
        KTX2Format             format = KTX2Format::RGBA8;
        uint32_t               width = 0, height = 0;
        std::vector<KTX2Level> levels;
    };

    // Transcode all supplied mips, largest first. Enforce a total output
    // budget before decoding. Throws on invalid input or unsupported formats.
    // Available in SDKs with glTF enabled. Does not allocate GPU resources.
    inline constexpr std::size_t defaultKTX2ByteLimit = 512u * 1024u * 1024u;

    KTX2Texture TranscodeKTX2(
      const uint8_t* bytes,
      std::size_t    size,
      KTX2Format     format   = KTX2Format::RGBA8,
      std::size_t    maxBytes = defaultKTX2ByteLimit);

    inline KTX2Texture TranscodeKTX2(
      const std::vector<uint8_t>& bytes,
      KTX2Format                  format   = KTX2Format::RGBA8,
      std::size_t                 maxBytes = defaultKTX2ByteLimit)
    {
        return TranscodeKTX2(bytes.data(), bytes.size(), format, maxBytes);
    }
} // namespace render

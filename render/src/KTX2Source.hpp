#pragma once

#include "render/Image.hpp"
#include <algorithm>
#include <array>
#include <memory>

namespace render::detail
{
    // Keep imported blocks private to the model. Public Image objects remain
    // editable RGBA8 data and keep their existing binary layout.
    struct KTX2Source
    {
        using Bytes = std::vector<uint8_t>;
        struct Tile
        {
            std::shared_ptr<const Bytes> bytes;
            uint32_t y, width, height;
        };

        std::shared_ptr<const Bytes> bytes;
        uint32_t width, height;
        std::vector<Tile> tiles; // Nonempty only for stacked base-color images.

        static std::shared_ptr<const KTX2Source> retain(const Image& decoded, const uint8_t* data, size_t size)
        {
            // decodeKTX2 already checked the header and all level ranges. Keep
            // only complete pyramids, so distant surfaces cannot lose mipmaps.
            uint32_t levels = 0;
            for (auto n = std::max(decoded.width, decoded.height); n; n >>= 1)
                ++levels;
            if (size < 104 || data[40] != levels || data[41] || data[42] || data[43])
                return {};
            return std::make_shared<const KTX2Source>(KTX2Source{
              std::make_shared<const Bytes>(data, data + size), decoded.width, decoded.height, {}});
        }
    };
    using KTX2Maps = std::array<std::shared_ptr<const KTX2Source>, 5>;
} // namespace render::detail

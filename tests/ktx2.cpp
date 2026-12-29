#include <render/KTX2.hpp>

#include <algorithm>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>

namespace
{
    using namespace render;
    using Bytes = std::vector<uint8_t>;

    // Original 4x4 UASTC solid-color blocks, matching tests/ktx2.mjs.
    Bytes fixture()
    {
        Bytes bytes{0xab, 75, 84, 88, 32, 50, 48, 0xbb, 13, 10, 26, 10};
        bytes.resize(256);
        const auto put = [&](std::size_t offset, uint32_t value) {
            for (unsigned i = 0; i < 4; ++i)
                bytes[offset + i] = static_cast<uint8_t>(value >> (8 * i));
        };
        std::size_t at = 16;
        for (auto value : {1, 4, 4, 0, 0, 1, 3, 0, 152, 44})
        {
            put(at, value);
            at += 4;
        }
        at = 152;
        for (uint32_t value : {44u, 0u, 0x280002u, 0x101a6u, 0x303u, 16u, 0u, 0x037f0000u, 0u, 0u, 0xffffffffu})
        {
            put(at, value);
            at += 4;
        }
        for (uint32_t mip = 0; mip < 3; ++mip)
        {
            const auto offset = 240 - mip * 16;
            at                = 80 + mip * 24;
            put(at, offset);
            put(at + 8, 16);
            put(at + 16, 16);
            put(offset, ((0x80102030u + mip) << 5) | 0x17u);
            bytes[offset + 4] = 16;
        }
        return bytes;
    }

    template <class F>
    void requireInvalid(F operation)
    {
        try
        {
            operation();
        }
        catch (const std::invalid_argument&)
        {
            return;
        }
        throw std::runtime_error("Expected KTX2 rejection");
    }

    void check(const Bytes& input)
    {
        for (auto format : {KTX2Format::RGBA8, KTX2Format::BC7, KTX2Format::ETC2, KTX2Format::ASTC4x4})
        {
            const auto texture = TranscodeKTX2(input, format);
            if (texture.format != format || texture.levels.size() != input.at(40))
                throw std::runtime_error("KTX2 target or mip count mismatch");
            auto        width = texture.width, height = texture.height;
            std::size_t total = 0;
            const bool  rgba  = format == KTX2Format::RGBA8;
            for (const auto& level : texture.levels)
            {
                const auto row = rgba ? width * 4 : (width + 3) / 4 * 16;
                if (
                  width != level.width || height != level.height || row != level.bytesPerRow
                  || level.data.size() != row * (rgba ? height : (height + 3) / 4))
                    throw std::runtime_error("KTX2 mip layout mismatch");
                width  = std::max(1u, width / 2);
                height = std::max(1u, height / 2);
                total += level.data.size();
            }
            requireInvalid([&] { TranscodeKTX2(input, format, total - 1); });
            TranscodeKTX2(input.data(), input.size(), format, total);
        }
    }
} // namespace

int main(int argc, char** argv)
{
    try
    {
        auto bytes = fixture();
        check(bytes);
        const auto texture = render::TranscodeKTX2(bytes);
        for (uint8_t mip = 0; mip < 3; ++mip)
        {
            const auto& data = texture.levels.at(mip).data;
            if (data.at(0) != 48 + mip || data.at(1) != 32 || data.at(2) != 16 || data.at(3) != 128)
                throw std::runtime_error("KTX2 decoded RGBA mismatch");
        }
        requireInvalid([&] { render::TranscodeKTX2(bytes, static_cast<render::KTX2Format>(42)); });
        bytes[80 + 2 * 24 + 16] = 17;
        requireInvalid([&] { render::TranscodeKTX2(bytes); });
        bytes.resize(100);
        requireInvalid([&] { render::TranscodeKTX2(bytes); });
        for (int i = 1; i < argc; ++i)
        {
            std::ifstream in(argv[i], std::ios::binary);
            if (!in)
                throw std::runtime_error("Could not open KTX2 sample");
            check({std::istreambuf_iterator<char>(in), {}});
        }
        return 0;
    }
    catch (const std::exception& error)
    {
        std::cerr << error.what() << '\n';
        return 1;
    }
}

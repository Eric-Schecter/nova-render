#include <render/KTX2.hpp>
#include "../render/src/ModelData.hpp"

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

    void checkMaterialPacking(const Bytes& bytes)
    {
        using namespace render::detail;
        const auto decoded = TranscodeKTX2(bytes);
        const Image tiny{4, 4, decoded.levels.front().data};
        if (!KTX2Source::retain(tiny, bytes.data(), bytes.size()))
            throw std::runtime_error("Dropped complete KTX2 mip chain");
        auto partial = bytes;
        partial[40] = 1;
        if (KTX2Source::retain(tiny, partial.data(), partial.size()))
            throw std::runtime_error("Kept incomplete KTX2 mip chain");

        // Exercise CPU upload planning without a GPU. The opaque stream handle
        // represents one 256-square imported map shared by all five channels.
        ModelData data;
        data.materials.resize(1);
        data.materialSources.resize(1);
        const Image image{256, 256, Bytes(256 * 256 * 4, 77)};
        const auto basis = std::make_shared<const KTX2Source>(KTX2Source{
          std::make_shared<const Bytes>(), image.width, image.height, {}});
        auto& m = data.materials.front();
        m.baseColorTexture = m.normalTexture = m.metallicRoughnessTexture = m.occlusionTexture
          = m.emissiveTexture = image;
        data.materialSources.front().fill(basis);
        auto expect = [&](size_t count) {
            PackMaterials(data);
            if (size_t(std::count_if(data.imageSources.begin(), data.imageSources.end(),
                                    [](const auto& src) { return bool(src); })) != count)
                throw std::runtime_error("Unexpected compressed material upload plan");
        };
        expect(5);
        data.materials.emplace_back(); // A solid helper must not force RGBA8.
        expect(5);
        if (data.images[0].height != 272 || data.images[0].pixels.back() != 255
            || data.materialRecords.at(1)[44] != 0)
            throw std::runtime_error("Helper strip changed the source tile");

        auto edited = data.materials.front();
        edited.roughness = .473f;
        data.ReplaceMaterial(0, edited);
        expect(5);
        edited.baseColorTexture->pixels[0] = 9;
        data.ReplaceMaterial(0, edited);
        expect(4);
        if (data.imageSources[0] || data.images[0].pixels[0] != 9)
            throw std::runtime_error("Reused stale base-color blocks");
        edited.baseColorTexture = Image{1, 1, {23, 45, 67, 255}};
        data.ReplaceMaterial(0, edited);
        expect(4);
        if (data.images[0].pixels[(256 * 256 - 1) * 4] != 23)
            throw std::runtime_error("Failed to resample replacement map");
        Material helper;
        helper.normalTexture = tiny;
        data.ReplaceMaterial(1, helper);
        expect(0); // Mixed textured materials use the regular atlas.
        data.ReplaceMaterial(1, Material{});
        expect(4);

        ModelData shared;
        shared.materials.resize(3);
        shared.materialSources.resize(3);
        for (size_t slot : {0u, 2u})
        {
            shared.materials[slot].baseColorTexture = image;
            shared.materialSources[slot][0] = basis;
        }
        PackMaterials(shared);
        if (!shared.imageSources[0] || shared.imageSources[0]->tiles.size() != 1
            || shared.images[0].height != 320 || shared.materialRecords[0][47] != shared.materialRecords[2][47])
            throw std::runtime_error("Shared Basis color stream was not deduplicated");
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
        checkMaterialPacking(bytes);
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

#include "BasisDecoder.hpp"

#include <render/KTX2.hpp>

#include <algorithm>
#include <cstring>
#include <stdexcept>
#include <utility>

#include "../../third_party/basisu/decoder.hpp"

namespace render
{
    namespace
    {
        nova_basist::transcoder_texture_format outputFormat(KTX2Format format)
        {
            using Target = nova_basist::transcoder_texture_format;
            switch (format)
            {
            case KTX2Format::RGBA8: return Target::cTFRGBA32;
            case KTX2Format::BC7: return Target::cTFBC7_RGBA;
            case KTX2Format::ETC2: return Target::cTFETC2_RGBA;
            case KTX2Format::ASTC4x4: return Target::cTFASTC_4x4_RGBA;
            }
            throw std::invalid_argument("Unsupported KTX2 output format");
        }

        KTX2Texture transcode(
          const uint8_t* bytes, std::size_t size, KTX2Format format, std::size_t maxBytes, bool baseOnly)
        {
            constexpr uint8_t magic[] = {0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 13, 10, 26, 10};
            const auto        target  = outputFormat(format);
            if (!bytes || size < 104 || size > 256u * 1024u * 1024u || std::memcmp(bytes, magic, sizeof(magic)))
                throw std::invalid_argument("Invalid KTX2 image");

            const auto u32 = [bytes](std::size_t offset) {
                const auto* p = bytes + offset;
                return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24;
            };
            const auto width = u32(20), height = u32(24), count = u32(40), scheme = u32(44);
            if (
              u32(12) || u32(16) != 1 || !width || !height || width > 8192 || height > 8192 || u32(28) || u32(32)
              || u32(36) != 1 || !count || count > 14 || !(std::max(width, height) >> (count - 1)) || scheme > 2)
                throw std::invalid_argument("Expected a 2D ETC1S or UASTC KTX2 texture");

            // Check all ranges before invoking the decoder. With the input cap,
            // valid offsets and lengths always fit in 32 bits.
            const auto end     = 80 + count * 24;
            const auto section = [end, size](uint32_t offset, uint32_t length) {
                return offset >= end && offset < size && length && length <= size - offset;
            };
            const auto section64 = [&](std::size_t at) {
                return !u32(at + 4) && !u32(at + 12) && section(u32(at), u32(at + 8));
            };
            if (
              end > size || !section(u32(48), u32(52)) || (u32(60) && !section(u32(56), u32(60)))
              || (scheme == 1 && (!section64(64) || u32(72) < 20 + count * 20)))
                throw std::invalid_argument("Invalid KTX2 metadata range");

            KTX2Texture texture{format, width, height, {}};
            const bool  rgba = format == KTX2Format::RGBA8;
            for (uint32_t mip = 0; mip < count; ++mip)
            {
                const auto at = 80 + mip * 24;
                if (!section64(at))
                    throw std::invalid_argument("Invalid KTX2 level range");
                const auto w = std::max(1u, width >> mip), h = std::max(1u, height >> mip);
                const auto blockRow   = ((w + 3) / 4) * 16;
                const auto blockBytes = blockRow * ((h + 3) / 4);
                // Do not allow a bogus level size to become a Zstd allocation.
                if (
                  u32(at + 20) || u32(at + 16) != (scheme == 1 ? 0 : blockBytes)
                  || (!scheme && u32(at + 8) != blockBytes))
                    throw std::invalid_argument("Invalid KTX2 level size");
                if (baseOnly && mip)
                    continue;
                const auto length = rgba ? w * h * 4 : blockBytes;
                if (length > maxBytes)
                    throw std::invalid_argument("KTX2 image exceeds the decoded byte budget");
                maxBytes -= length;
                texture.levels.push_back({w, h, rgba ? w * 4 : blockRow, {}});
            }

            static const bool initialized = (nova_basist::basisu_transcoder_init(), true);
            (void)initialized;
            nova_basist::ktx2_transcoder file;
            if (
              !file.init(bytes, static_cast<uint32_t>(size)) || !(scheme == 1 ? file.is_etc1s() : file.is_uastc())
              || !file.start_transcoding())
                throw std::invalid_argument("Invalid Basis Universal KTX2 texture");
            for (uint32_t mip = 0; mip < texture.levels.size(); ++mip)
            {
                auto&      level  = texture.levels[mip];
                const auto length = level.bytesPerRow * (rgba ? level.height : (level.height + 3) / 4);
                if (
                  nova_basist::basis_compute_transcoded_image_size_in_bytes(target, level.width, level.height)
                  != length)
                    throw std::invalid_argument("Invalid Basis Universal output size");
                level.data.resize(length);
                if (!file.transcode_image_level(mip, 0, 0, level.data.data(), length / (rgba ? 4 : 16), target))
                    throw std::invalid_argument("Basis Universal KTX2 transcoding failed");
            }
            return texture;
        }
    } // namespace

    KTX2Texture TranscodeKTX2(const uint8_t* bytes, std::size_t size, KTX2Format format, std::size_t maxBytes)
    {
        return transcode(bytes, size, format, maxBytes, false);
    }

    Image detail::decodeKTX2(const unsigned char* bytes, std::size_t size, std::size_t maxDecodedBytes)
    {
        auto texture = transcode(bytes, size, KTX2Format::RGBA8, maxDecodedBytes, true);
        return {texture.width, texture.height, std::move(texture.levels.front().data)};
    }
} // namespace render

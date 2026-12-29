#include "GLBDecode.hpp"
#include "BasisDecoder.hpp"
#ifdef NOVA_HAS_DRACO
#include "DracoDecode.hpp"
#endif
#include "MeshoptDecode.hpp"
#include "QuantizedGeometry.hpp"
#include <algorithm>
#include <nlohmann/json.hpp>
#include <stb_image_write.h>
#include <stdexcept>
#include <string_view>

namespace render
{
    namespace
    {
        using Bytes                 = std::vector<uint8_t>;
        using Json                  = nlohmann::json;
        constexpr auto basisName    = "KHR_texture_basisu";
        constexpr auto meshoptExt   = "EXT_meshopt_compression";
        constexpr auto meshoptKhr   = "KHR_meshopt_compression";
        constexpr auto quantization = "KHR_mesh_quantization";

        void check(bool valid)
        {
            if (!valid)
                throw std::invalid_argument("Invalid GLB, unsupported buffer layout or size limit");
        }

        size_t align4(size_t n)
        {
            return (n + 3) & ~size_t(3);
        }

        uint32_t number(const Json& value)
        {
            check(value.is_number_unsigned() && value.get<uint64_t>() <= UINT32_MAX);
            return value.get<uint32_t>();
        }

        void appendU32(Bytes& out, uint32_t n)
        {
            for (int i = 0; i < 4; ++i)
                out.push_back(uint8_t(n >> (8 * i)));
        }

        void appendPNG(void* context, void* buf, int n)
        {
            auto& out = *static_cast<Bytes*>(context);
            auto* ptr = static_cast<uint8_t*>(buf);
            out.insert(out.end(), ptr, ptr + n);
        }

        void basisTextures(Json& doc, Bytes& bin, size_t maxBytes, bool portable)
        {
            auto&             images = doc.at("images");
            auto&             views  = doc.at("bufferViews");
            std::vector<bool> decoded(images.size());
            size_t            remaining = maxBytes;
            bool              found     = false;
            for (auto& texture : doc.at("textures"))
            {
                if (!texture.contains("extensions") || !texture.at("extensions").contains(basisName))
                    continue;
                auto&      extensions = texture["extensions"];
                const auto id         = number(extensions.at(basisName).at("source"));
                auto&      image      = images.at(id);
                texture["source"]     = id;
                extensions.erase(basisName);
                if (extensions.empty())
                    texture.erase("extensions");
                found = true;
                if (decoded[id])
                    continue;
                decoded[id] = true;
                check(image.at("mimeType") == "image/ktx2" && !image.contains("uri"));
                const auto&  view   = views.at(number(image.at("bufferView")));
                const size_t offset = view.contains("byteOffset") ? number(view.at("byteOffset")) : 0;
                const size_t length = number(view.at("byteLength"));
                check(view.at("buffer") == 0 && length && offset <= bin.size() && length <= bin.size() - offset);
                if (!portable)
                    continue;
                const auto pixels = detail::decodeKTX2(bin.data() + offset, length, remaining);
                remaining -= pixels.pixels.size();
                const auto start = align4(bin.size());
                bin.resize(start);
                check(
                  stbi_write_png_to_func(
                    appendPNG,
                    &bin,
                    int(pixels.width),
                    int(pixels.height),
                    4,
                    pixels.pixels.data(),
                    int(pixels.width * 4))
                  != 0);
                check(align4(bin.size()) <= maxBytes);
                image["mimeType"]   = "image/png";
                image["bufferView"] = views.size();
                views.push_back({{"buffer", 0}, {"byteOffset", start}, {"byteLength", bin.size() - start}});
                bin.resize(align4(bin.size()));
            }
            check(found);
            doc["buffers"][0]["byteLength"] = bin.size();
            for (auto key : {"extensionsRequired", "extensionsUsed"})
                if (doc.contains(key))
                {
                    auto& list = doc[key];
                    list.erase(std::remove(list.begin(), list.end(), basisName), list.end());
                    if (list.empty())
                        doc.erase(key);
                }
        }

        Bytes expand(Bytes source, size_t maxBytes, bool portable)
        {
            const auto u32 = [&](size_t pos) {
                const auto* p = source.data() + pos;
                return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24;
            };
            check(
              maxBytes && maxBytes <= UINT32_MAX && source.size() >= 20 && u32(0) == 0x46546c67 && u32(4) == 2
              && u32(8) == source.size() && u32(16) == 0x4e4f534a);
            const size_t jsonSize = u32(12);
            check(jsonSize % 4 == 0 && jsonSize <= source.size() - 20);
            const std::string_view text(reinterpret_cast<const char*>(source.data() + 20), jsonSize);
            // Let TinyGLTF parse ordinary files once, including existing external image paths.
            if (
              !portable && text.find("meshopt_compression") == text.npos
              && text.find("KHR_draco_mesh_compression") == text.npos && text.find(basisName) == text.npos
              && text.find(quantization) == text.npos && text.find('\\') == text.npos)
                return source;
            auto doc      = Json::parse(text.begin(), text.end());
            auto declares = [&](const char* name) {
                for (auto key : {"extensionsRequired", "extensionsUsed"})
                    if (doc.contains(key))
                    {
                        const auto& list = doc.at(key);
                        check(list.is_array());
                        if (std::find(list.begin(), list.end(), name) != list.end())
                            return true;
                    }
                return false;
            };
            const bool meshopt   = declares(meshoptExt) || declares(meshoptKhr);
            const bool quantized = declares(quantization), basis = declares(basisName);
            const bool draco   = declares("KHR_draco_mesh_compression");
            const bool changed = meshopt || quantized || basis || draco;
            check(doc.at("asset").at("version") == "2.0");
            if (
              !changed
              && (!portable || (source.size() == 20 + jsonSize && (!doc.contains("buffers") || doc.at("buffers").empty()))))
                return source;
            const size_t start = jsonSize + 28;
            check(start <= source.size() && u32(start - 4) == 0x004e4942);
            const auto&  buffer = doc.at("buffers").at(0);
            const size_t length = number(buffer.at("byteLength"));
            check(
              !buffer.contains("uri") && length && length <= maxBytes && u32(start - 8) == align4(length)
              && align4(length) <= source.size() - start);
            if (!changed)
            {
                check(doc.at("buffers").size() == 1);
                return source;
            }
            check(align4(length) == source.size() - start);
            Bytes bin(source.begin() + start, source.begin() + start + length);
            if (meshopt)
                detail::decodeMeshoptViews(doc, bin, maxBytes);
            check(doc.at("buffers").size() == 1);
            if (draco)
            {
#ifdef NOVA_HAS_DRACO
                detail::decodeDracoGeometry(doc, bin, maxBytes);
#else
                throw std::runtime_error("KHR_draco_mesh_compression requires NOVA_ENABLE_DRACO");
#endif
            }
            if (quantized)
                detail::decodeQuantizedGeometry(doc, bin, maxBytes);
            if (basis)
                basisTextures(doc, bin, maxBytes, portable);
            const auto   metadata = doc.dump();
            const size_t size     = 28 + align4(metadata.size()) + align4(bin.size());
            check(size <= UINT32_MAX);
            source.clear();
            source.reserve(size);
            for (auto n : {0x46546c67u, 2u, uint32_t(size), uint32_t(align4(metadata.size())), 0x4e4f534au})
                appendU32(source, n);
            source.insert(source.end(), metadata.begin(), metadata.end());
            source.resize(20 + align4(metadata.size()), ' ');
            appendU32(source, uint32_t(align4(bin.size())));
            appendU32(source, 0x004e4942u);
            source.insert(source.end(), bin.begin(), bin.end());
            source.resize(size);
            return source;
        }
    } // namespace

    std::vector<uint8_t> DecodeGLB(std::vector<uint8_t> source, size_t maxBytes)
    {
        return expand(std::move(source), maxBytes, true);
    }
    std::vector<uint8_t> detail::prepareModelGLB(std::vector<uint8_t> source)
    {
        return expand(std::move(source), defaultGLBBufferLimit, false);
    }
} // namespace render

#include "MeshoptDecode.hpp"
#include "../../third_party/meshoptimizer/meshoptimizer.h"
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <limits>
#include <nlohmann/json.hpp>
#include <stdexcept>

namespace render::detail
{
    namespace
    {
        using Json         = nlohmann::json;
        constexpr auto ext = "EXT_meshopt_compression";
        constexpr auto khr = "KHR_meshopt_compression";

        void check(bool valid)
        {
            if (!valid)
            {
                throw std::runtime_error("Invalid meshopt compressed GLB buffer view");
            }
        }

        size_t number(const Json& object, const char* key)
        {
            const auto& value = object.at(key);
            check(
              value.is_number_integer() && (value.is_number_unsigned() || value.get<int64_t>() >= 0)
              && value.get<uint64_t>() <= std::numeric_limits<uint32_t>::max());
            return value.get<size_t>();
        }

        size_t offset(const Json& view, size_t limit)
        {
            const auto start  = view.contains("byteOffset") ? number(view, "byteOffset") : 0;
            const auto length = number(view, "byteLength");
            check(length && start <= limit && length <= limit - start);
            return start;
        }

        struct Stream
        {
            size_t                                source, bytes, target;
            size_t                                count = 0, stride = 0;
            decltype(&meshopt_decodeVertexBuffer) decode = nullptr;
            decltype(&meshopt_decodeFilterOct)    filter = nullptr;
        };

        Stream compressed(
          const Json& view, const Json& codec, const std::vector<unsigned char>& bin, size_t start, bool modern)
        {
            check(number(codec, "buffer") == 0);
            const auto count  = number(codec, "count");
            const auto stride = number(codec, "byteStride");
            const auto length = number(view, "byteLength");
            check(
              stride && length % stride == 0 && length / stride == count
              && (!view.contains("byteStride") || number(view, "byteStride") == stride));
            Stream      stream{offset(codec, bin.size()), number(codec, "byteLength"), start, count, stride};
            const auto& mode   = codec.at("mode");
            const auto  filter = codec.value("filter", "NONE");

            // Check the minimum header, block and tail sizes before allocating
            // decoded storage. A truncated stream can claim a very large count.
            if (mode == "ATTRIBUTES")
            {
                check(stride % 4 == 0 && stride <= 256);
                const auto version = meshopt_decodeVertexVersion(bin.data() + stream.source, stream.bytes);
                check(version == 0 || (modern && version == 1));
                const auto minimum =
                  version == 0 ? std::max<size_t>(stride, 32) + (1 + (count - 1) / 64) * stride
                               : std::max<size_t>(stride + stride / 4, 24) + (1 + (count - 1) / 256) * (stride / 4);
                check(stream.bytes >= 1 + minimum);
                stream.decode = meshopt_decodeVertexBuffer;
                if (filter == "EXPONENTIAL")
                {
                    stream.filter = meshopt_decodeFilterExp;
                }
                else if (filter == "QUATERNION" && stride == 8)
                {
                    stream.filter = meshopt_decodeFilterQuat;
                }
                else if (filter == "OCTAHEDRAL" && (stride == 4 || stride == 8))
                {
                    stream.filter = meshopt_decodeFilterOct;
                }
                else if (modern && filter == "COLOR" && (stride == 4 || stride == 8))
                {
                    stream.filter = meshopt_decodeFilterColor;
                }
                else
                {
                    check(filter == "NONE");
                }
            }
            else
            {
                check((stride == 2 || stride == 4) && filter == "NONE");
                if (mode == "TRIANGLES")
                {
                    check(count % 3 == 0 && stream.bytes >= 17 + count / 3);
                    stream.decode = meshopt_decodeIndexBuffer;
                }
                else
                {
                    check(mode == "INDICES" && stream.bytes >= 5 + count);
                    stream.decode = meshopt_decodeIndexSequence;
                }
            }
            return stream;
        }

        void removeExtension(Json& object, const char* name)
        {
            if (object.contains("extensions"))
            {
                auto& extensions = object.at("extensions");
                extensions.erase(name);
                if (extensions.empty())
                {
                    object.erase("extensions");
                }
            }
        }
    } // namespace

    void decodeMeshoptViews(Json& json, std::vector<unsigned char>& bin, size_t maxBytes)
    {
        const auto listed = [&](const char* key, const char* name) {
            if (!json.contains(key))
            {
                return false;
            }
            const auto& list = json.at(key);
            check(list.is_array());
            return std::find(list.begin(), list.end(), name) != list.end();
        };
        const bool modern = listed("extensionsUsed", khr);
        check(modern != listed("extensionsUsed", ext));
        const auto name     = modern ? khr : ext;
        const auto other    = modern ? ext : khr;
        const bool required = listed("extensionsRequired", name);
        auto&      views    = json.at("bufferViews");
        auto&      buffers  = json.at("buffers");
        check(views.is_array() && buffers.is_array() && !buffers.empty() && !listed("extensionsRequired", other));
        check(number(buffers.at(0), "byteLength") == bin.size() && !buffers.at(0).contains("uri"));

        for (size_t i = 0; i < buffers.size(); ++i)
        {
            const auto& buffer = buffers.at(i);
            check(number(buffer, "byteLength") > 0);
            check(i == 0 || required || (buffer.contains("uri") && buffer.at("uri").is_string()));
            if (buffer.contains("extensions"))
            {
                const auto& extensions = buffer.at("extensions");
                check(extensions.is_object() && !extensions.contains(other));
                if (extensions.contains(name))
                {
                    const bool fallback = extensions.at(name).value("fallback", false);
                    check(!fallback || i != 0);
                }
            }
        }

        // Repack at view granularity to preserve sparse accessors, interleaved
        // attributes, image streams, and animation data. Never allocate a
        // placeholder buffer or fetch its optional fallback URI.
        size_t              size = 0;
        std::vector<Stream> streams;
        maxBytes = std::min<size_t>(maxBytes, std::numeric_limits<uint32_t>::max());
        for (const auto& view : views)
        {
            const auto  index   = number(view, "buffer");
            const auto& buffer  = buffers.at(index);
            const auto  source  = offset(view, number(buffer, "byteLength"));
            const auto  bytes   = number(view, "byteLength");
            const auto  padding = (4 - bytes % 4) % 4;
            if (bytes > maxBytes - size || padding > maxBytes - size - bytes)
            {
                throw std::runtime_error("GLB exceeds decoded buffer limit");
            }
            const auto* extensions = view.contains("extensions") ? &view.at("extensions") : nullptr;
            check(!extensions || (extensions->is_object() && !extensions->contains(other)));
            if (extensions && extensions->contains(name))
            {
                streams.push_back(compressed(view, extensions->at(name), bin, size, modern));
            }
            else
            {
                check(index == 0);
                streams.push_back({source, bytes, size});
            }
            size += bytes + padding;
        }
        check(std::any_of(streams.begin(), streams.end(), [](const Stream& s) { return s.decode; }));

        std::vector<unsigned char> output(size);
        for (const auto& stream : streams)
        {
            auto*       target = output.data() + stream.target;
            const auto* source = bin.data() + stream.source;
            if (!stream.decode)
            {
                std::memcpy(target, source, stream.bytes);
                continue;
            }
            check(stream.decode(target, stream.count, stream.stride, source, stream.bytes) == 0);
            if (stream.filter)
            {
                stream.filter(target, stream.count, stream.stride);
            }
        }

        for (size_t i = 0; i < views.size(); ++i)
        {
            auto& view = views.at(i);
            removeExtension(view, name);
            view["buffer"]     = 0;
            view["byteOffset"] = streams[i].target;
        }
        buffers.erase(buffers.begin() + 1, buffers.end());
        removeExtension(buffers.at(0), name);
        buffers.at(0)["byteLength"] = size;
        for (const auto* key : {"extensionsUsed", "extensionsRequired"})
        {
            if (json.contains(key))
            {
                auto& names = json.at(key);
                names.erase(std::remove(names.begin(), names.end(), name), names.end());
                if (names.empty())
                {
                    json.erase(key);
                }
            }
        }
        bin.swap(output);
    }
} // namespace render::detail

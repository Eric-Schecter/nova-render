#include "QuantizedGeometry.hpp"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <limits>
#include <map>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>

namespace render::detail
{
    namespace
    {
        using Json = nlohmann::json;

        void valid(bool ok)
        {
            if (!ok)
                throw std::runtime_error("Invalid KHR_mesh_quantization accessor");
        }

        size_t integer(const Json& v)
        {
            valid(v.is_number_integer() && v >= 0 && v <= UINT32_MAX);
            return v.get<size_t>();
        }

        struct Stream
        {
            size_t offset = 0, stride = 0;
        };

        Stream stream(
          const Json& views, const Json& source, size_t count, size_t width, size_t limit, bool sparse = false)
        {
            const auto&  view   = views.at(integer(source.at("bufferView")));
            const size_t start  = view.contains("byteOffset") ? integer(view.at("byteOffset")) : 0;
            const size_t offset = source.contains("byteOffset") ? integer(source.at("byteOffset")) : 0;
            const size_t length = integer(view.at("byteLength"));
            valid(integer(view.at("buffer")) == 0 && start <= limit && length <= limit - start);
            size_t stride = width;
            if (view.contains("byteStride"))
            {
                stride = integer(view.at("byteStride"));
                valid(!sparse && stride >= width && stride <= 252 && stride % 4 == 0);
            }
            valid(offset <= length && width <= length - offset && count - 1 <= (length - offset - width) / stride);
            return {start + offset, stride};
        }

        uint32_t readUInt(const unsigned char* data, size_t bytes)
        {
            uint32_t value = data[0];
            for (size_t i = 1; i < bytes; ++i)
                value |= uint32_t(data[i]) << (8 * i);
            return value;
        }

        struct Attribute
        {
            size_t count = 0, components = 0, bytes = 0, sparseCount = 0;
            bool   signedType = false, normalized = false, position = false;
            Stream base, indices, values;
        };

        // Keep the original buffer intact since other attributes, indices and
        // animation data may share these views. Only redirect decoded accessors.
        void expand(const Attribute& attr, Json& a, Json& views, std::vector<unsigned char>& bin)
        {
            const size_t offset = (bin.size() + 3) / 4 * 4;
            const size_t length = attr.count * attr.components * sizeof(float);
            bin.resize(offset + length);
            auto*              dst     = bin.data() + offset;
            const int          range   = 1 << (attr.bytes * 8);
            const int          maximum = (attr.signedType ? range / 2 : range) - 1;
            std::vector<float> minima(attr.components, std::numeric_limits<float>::max());
            std::vector<float> maxima(attr.components, std::numeric_limits<float>::lowest());
            size_t             cursor = 0, next = attr.count;
            for (size_t row = 0; row < attr.count; ++row)
            {
                if (next == attr.count && cursor < attr.sparseCount)
                {
                    next =
                      readUInt(bin.data() + attr.indices.offset + cursor * attr.indices.stride, attr.indices.stride);
                    valid(next >= row && next < attr.count);
                }
                const auto* src = attr.base.stride ? bin.data() + attr.base.offset + row * attr.base.stride : nullptr;
                if (row == next)
                {
                    src  = bin.data() + attr.values.offset + cursor++ * attr.values.stride;
                    next = attr.count;
                }
                for (size_t c = 0; c < attr.components; ++c)
                {
                    int raw = src ? int(readUInt(src + c * attr.bytes, attr.bytes)) : 0;
                    if (raw > maximum)
                        raw -= range;
                    const float value = attr.normalized ? std::max(-1.f, float(raw) / float(maximum)) : float(raw);
                    minima[c]         = std::min(minima[c], value);
                    maxima[c]         = std::max(maxima[c], value);
                    std::memcpy(dst, &value, sizeof(value));
                    dst += sizeof(value);
                }
            }
            valid(cursor == attr.sparseCount);
            if (attr.position || a.contains("min") || a.contains("max"))
            {
                a["min"] = minima;
                a["max"] = maxima;
            }
            a["bufferView"] = views.size();
            views.push_back({{"buffer", 0}, {"byteOffset", offset}, {"byteLength", length}, {"target", 34962}});
            a["componentType"] = 5126;
            a.erase("byteOffset");
            a.erase("normalized");
            a.erase("sparse");
        }
    } // namespace

    void decodeQuantizedGeometry(Json& json, std::vector<unsigned char>& bin, size_t maxBytes)
    {
        if (!json.contains("bufferViews"))
            json["bufferViews"] = Json::array();
        auto& views     = json.at("bufferViews");
        auto& accessors = json.at("accessors");
        valid(views.is_array() && accessors.is_array() && bin.size() <= maxBytes);
        size_t                      size = bin.size();
        std::map<size_t, Attribute> pending;
        // Node, skin and texture transforms already carry the remaining scale
        // and translation. Keep the decoded values in the original local space.
        const auto collect = [&](const Json& attributes, bool morph) {
            valid(attributes.is_object());
            for (const auto& [semantic, id] : attributes.items())
            {
                const bool uv        = semantic.size() > 9 && semantic.compare(0, 9, "TEXCOORD_") == 0
                                       && semantic.find_first_not_of("0123456789", 9) == std::string::npos;
                const bool direction = semantic == "NORMAL" || semantic == "TANGENT";
                if (!uv && !direction && semantic != "POSITION")
                    continue;
                const auto  index = integer(id);
                const auto& a     = accessors.at(index);
                const auto  type  = integer(a.at("componentType"));
                if (type == 5126)
                    continue;
                Attribute attr;
                attr.components = uv ? 2 : semantic == "TANGENT" && !morph ? 4 : 3;
                attr.count      = integer(a.at("count"));
                attr.normalized = a.value("normalized", false);
                attr.signedType = type == 5120 || type == 5122;
                attr.bytes      = type < 5122 ? 1 : 2;
                attr.position   = semantic == "POSITION";
                valid(
                  attr.count && a.at("type") == "VEC" + std::to_string(attr.components) && type >= 5120
                  && type <= 5123);
                valid(
                  (!(direction || morph) || attr.signedType) && (!direction || attr.normalized)
                  && !(morph && uv && attr.normalized));
                if (auto it = pending.find(index); it != pending.end())
                {
                    it->second.position |= attr.position;
                    continue;
                }
                const size_t padding = (4 - size % 4) % 4;
                if (
                  padding > maxBytes - size
                  || attr.count > (maxBytes - size - padding) / (attr.components * sizeof(float)))
                    throw std::runtime_error("GLB exceeds decoded buffer limit");
                size += padding + attr.count * attr.components * sizeof(float);
                const auto width = attr.components * attr.bytes;
                if (a.contains("bufferView"))
                    attr.base = stream(views, a, attr.count, width, bin.size());
                else
                    valid(!a.contains("byteOffset"));
                if (a.contains("sparse"))
                {
                    const auto& sparse    = a.at("sparse");
                    const auto& indices   = sparse.at("indices");
                    const auto  indexType = integer(indices.at("componentType"));
                    attr.sparseCount      = integer(sparse.at("count"));
                    valid(
                      attr.sparseCount && attr.sparseCount <= attr.count
                      && (indexType == 5121 || indexType == 5123 || indexType == 5125));
                    const size_t bytes = indexType == 5121 ? 1 : indexType == 5123 ? 2 : 4;
                    attr.indices       = stream(views, indices, attr.sparseCount, bytes, bin.size(), true);
                    attr.values        = stream(views, sparse.at("values"), attr.sparseCount, width, bin.size(), true);
                }
                pending.emplace(index, attr);
            }
        };
        if (json.contains("meshes"))
            for (const auto& mesh : json.at("meshes"))
                for (const auto& primitive : mesh.at("primitives"))
                {
                    collect(primitive.at("attributes"), false);
                    if (primitive.contains("targets"))
                        for (const auto& target : primitive.at("targets"))
                            collect(target, true);
                }
        bin.reserve(size);
        for (const auto& [index, attr] : pending)
            expand(attr, accessors.at(index), views, bin);
        json.at("buffers").at(0)["byteLength"] = size;
        for (const auto* key : {"extensionsUsed", "extensionsRequired"})
        {
            if (!json.contains(key))
                continue;
            auto& names = json.at(key);
            valid(names.is_array());
            names.erase(std::remove(names.begin(), names.end(), "KHR_mesh_quantization"), names.end());
            if (names.empty())
                json.erase(key);
        }
    }
} // namespace render::detail

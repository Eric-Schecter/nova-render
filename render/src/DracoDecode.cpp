#include "DracoDecode.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <draco/compression/decode.h>
#include <map>
#include <nlohmann/json.hpp>
#include <set>
#include <stdexcept>
#include <tuple>
#include <type_traits>

namespace render::detail
{
    namespace
    {
        using Json                  = nlohmann::json;
        constexpr auto    extension = "KHR_draco_mesh_compression";
        constexpr int64_t indices   = -1;

        void valid(bool ok)
        {
            if (!ok)
                throw std::runtime_error("Invalid KHR_draco_mesh_compression geometry");
        }

        size_t integer(const Json& value)
        {
            valid(value.is_number_integer() && value >= 0 && value.get<uint64_t>() <= UINT32_MAX);
            return value.get<size_t>();
        }

        struct Stream
        {
            size_t  accessor;
            int64_t id;
            size_t  type, components, count, width, stride;
        };

        Stream stream(const Json& a, size_t index, int64_t id)
        {
            const auto   count      = integer(a.at("count"));
            const auto   type       = integer(a.at("componentType"));
            const auto&  shape      = a.at("type");
            const size_t components = shape == "SCALAR" ? 1
                                      : shape == "VEC2" ? 2
                                      : shape == "VEC3" ? 3
                                      : shape == "VEC4" ? 4
                                                        : 0;
            valid(count && components && !a.contains("sparse"));
            const bool normalized = a.value("normalized", false);
            if (id == indices)
                valid(
                  components == 1 && count % 3 == 0 && (type == 5121 || type == 5123 || type == 5125) && !normalized);
            else
                valid((type >= 5120 && type <= 5123) || ((type == 5125 || type == 5126) && !normalized));
            const auto width = components * (type < 5122 ? 1 : type < 5125 ? 2 : 4);
            return {index, id, type, components, count, width, id == indices ? width : (width + 3) / 4 * 4};
        }

        size_t endOffset(const Stream& s, size_t start, size_t limit)
        {
            const auto padding = (4 - start % 4) % 4;
            if (padding > limit - start || s.count > (limit - start - padding) / s.stride)
                throw std::runtime_error("GLB exceeds decoded buffer limit");
            return start + padding + s.count * s.stride;
        }

        void writeIndices(const draco::Mesh& mesh, unsigned char* out, size_t width)
        {
            const auto restart = (uint64_t(1) << (8 * width)) - 1;
            for (uint32_t i = 0; i < mesh.num_faces(); ++i)
                for (const auto point : mesh.face(draco::FaceIndex(i)))
                {
                    const uint32_t value = point.value();
                    valid(value < mesh.num_points() && value < restart);
                    std::memcpy(out, &value, width);
                    out += width;
                }
        }

        template <class T>
        void writeAttribute(const draco::PointAttribute& attribute, const Stream& s, unsigned char* out)
        {
            valid(attribute.is_mapping_identity() || attribute.indices_map_size() == s.count);
            for (uint32_t i = 0; i < s.count; ++i)
            {
                const auto row = attribute.mapped_index(draco::PointIndex(i));
                T          values[4];
                valid(
                  row.value() < attribute.size()
                  && attribute.ConvertValue(row, static_cast<int8_t>(s.components), values));
                if constexpr (std::is_same_v<T, float>)
                    for (size_t j = 0; j < s.components; ++j)
                        valid(std::isfinite(values[j]));
                std::memcpy(out, values, s.width);
                out += s.stride;
            }
        }

        void write(const draco::Mesh& mesh, const Stream& s, unsigned char* out)
        {
            if (s.id == indices)
                return writeIndices(mesh, out, s.width);
            const auto* a = mesh.GetAttributeByUniqueId(static_cast<uint32_t>(s.id));
            valid(a && a->num_components() == s.components);
            // Keep normalized attributes as integers. The glTF accessor still
            // controls normalization when the renderer consumes the data.
            switch (s.type)
            {
            case 5120: return writeAttribute<int8_t>(*a, s, out);
            case 5121: return writeAttribute<uint8_t>(*a, s, out);
            case 5122: return writeAttribute<int16_t>(*a, s, out);
            case 5123: return writeAttribute<uint16_t>(*a, s, out);
            case 5125: return writeAttribute<uint32_t>(*a, s, out);
            case 5126: return writeAttribute<float>(*a, s, out);
            default: throw std::runtime_error("Unsupported Draco attribute type");
            }
        }

        struct Decoder
        {
            struct Replacement
            {
                size_t index, count, view;
            };
            using Source = std::tuple<size_t, size_t, int64_t>;
            Json&                       accessors;
            Json&                       views;
            std::vector<unsigned char>& bin;
            const size_t                limit, inputSize, viewCount, accessorCount;
            std::map<Source, size_t>    resolved;
            std::set<size_t>            used;
            std::vector<Replacement>    replacements;

            Decoder(Json& a, Json& v, std::vector<unsigned char>& bytes, size_t maxBytes)
              : accessors(a)
              , views(v)
              , bin(bytes)
              , limit(maxBytes)
              , inputSize(bin.size())
              , viewCount(views.size())
              , accessorCount(accessors.size())
            {
            }

            void decode(Json& primitive, const Json& codec)
            {
                const auto source = integer(codec.at("bufferView"));
                valid(source < viewCount);
                const auto& view  = views.at(source);
                const auto  start = view.contains("byteOffset") ? integer(view.at("byteOffset")) : 0;
                const auto  size  = integer(view.at("byteLength"));
                valid(
                  integer(view.at("buffer")) == 0 && !view.contains("byteStride") && size >= 11 && start <= inputSize
                  && size <= inputSize - start);
                const auto mode = primitive.contains("mode") ? integer(primitive.at("mode")) : 4;
                valid(mode == 4 || mode == 0);

                const auto& attrs      = codec.at("attributes");
                auto&       references = primitive.at("attributes");
                valid(attrs.is_object() && !attrs.empty() && references.is_object());
                bool       canGrow  = mode == 4 && (!primitive.contains("targets") || primitive.at("targets").empty())
                                      && attrs.size() == references.size();
                const auto position = integer(references.at("POSITION"));
                valid(position < accessorCount);
                const auto          declared = integer(accessors.at(position).at("count"));
                size_t              end      = bin.size();
                std::vector<Stream> streams;
                const auto          collect = [&](Json& reference, int64_t id) {
                    const auto original = integer(reference);
                    valid(original < accessorCount);
                    const auto key      = std::make_tuple(original, source, id);
                    const auto existing = resolved.find(key);
                    if (existing != resolved.end())
                    {
                        reference = existing->second;
                        return;
                    }
                    // Some exporters reuse an index accessor across unrelated
                    // compressed meshes. Give each different stream its own view.
                    if (!used.insert(original).second)
                    {
                        Json copy = accessors.at(original);
                        reference = accessors.size();
                        accessors.push_back(std::move(copy));
                    }
                    const auto index = integer(reference);
                    resolved.emplace(key, index);
                    streams.push_back(stream(accessors.at(index), index, id));
                    end = endOffset(streams.back(), end, limit);
                };
                if (mode == 4)
                    collect(primitive.at("indices"), indices);

                std::map<size_t, std::pair<Json*, uint32_t>> ordered;
                for (const auto& [semantic, id] : attrs.items())
                {
                    auto&      ref   = references.at(semantic);
                    const auto index = integer(ref);
                    valid(
                      index < accessorCount
                      && ordered.emplace(index, std::make_pair(&ref, uint32_t(integer(id)))).second);
                    const auto& a     = accessors.at(index);
                    const auto  count = integer(a.at("count"));
                    valid(count && declared == count);
                    canGrow = canGrow && !a.contains("bufferView");
                }
                for (const auto& entry : ordered)
                    collect(*entry.second.first, entry.second.second);
                if (streams.empty())
                    return;

                draco::Mesh          mesh;
                draco::Decoder       decoder;
                draco::DecoderBuffer input;
                input.Init(reinterpret_cast<const char*>(bin.data() + start), size);
                const auto status = mode == 4
                                      ? decoder.DecodeBufferToGeometry(&input, &mesh)
                                      : decoder.DecodeBufferToGeometry(&input, static_cast<draco::PointCloud*>(&mesh));
                valid(status.ok() && mesh.num_points());
                // A seam split can increase vertex count in older assets. This
                // is safe only when no other data depends on the original order.
                valid(mesh.num_points() == declared || (canGrow && mesh.num_points() > declared));
                for (auto& s : streams)
                {
                    if (s.id == indices)
                        valid(mesh.num_faces() == s.count / 3);
                    else
                        s.count = mesh.num_points();
                    const auto next   = endOffset(s, bin.size(), limit);
                    const auto length = s.count * s.stride;
                    const auto offset = next - length;
                    bin.resize(next);
                    write(mesh, s, bin.data() + offset);
                    Json target = {
                      {"buffer", 0},
                      {"byteOffset", offset},
                      {"byteLength", length},
                      {"target", s.id == indices ? 34963 : 34962}};
                    if (s.width != s.stride)
                        target["byteStride"] = s.stride;
                    replacements.push_back({s.accessor, s.count, views.size()});
                    views.push_back(std::move(target));
                }
            }
        };
    } // namespace

    void decodeDracoGeometry(Json& json, std::vector<unsigned char>& bin, size_t maxBytes)
    {
        auto& accessors = json.at("accessors");
        auto& views     = json.at("bufferViews");
        auto& meshes    = json.at("meshes");
        maxBytes        = std::min<size_t>(maxBytes, UINT32_MAX);
        valid(accessors.is_array() && views.is_array() && meshes.is_array() && bin.size() <= maxBytes);
        Decoder decoder{accessors, views, bin, maxBytes};
        for (auto& mesh : meshes)
        {
            auto& primitives = mesh.at("primitives");
            valid(primitives.is_array());
            for (auto& primitive : primitives)
            {
                if (!primitive.contains("extensions"))
                    continue;
                auto& extensions = primitive.at("extensions");
                if (!extensions.contains(extension))
                    continue;
                decoder.decode(primitive, extensions.at(extension));
                extensions.erase(extension);
                if (extensions.empty())
                    primitive.erase("extensions");
            }
        }
        valid(!decoder.replacements.empty());
        // All primitives must see the original metadata of shared accessors.
        for (const auto& change : decoder.replacements)
        {
            auto& a         = accessors.at(change.index);
            a["count"]      = change.count;
            a["bufferView"] = change.view;
            a.erase("byteOffset");
        }
        json.at("buffers").at(0)["byteLength"] = bin.size();
        for (auto* key : {"extensionsUsed", "extensionsRequired"})
        {
            if (!json.contains(key))
                continue;
            auto& list = json.at(key);
            valid(list.is_array());
            list.erase(std::remove(list.begin(), list.end(), extension), list.end());
            if (list.empty())
                json.erase(key);
        }
    }
} // namespace render::detail

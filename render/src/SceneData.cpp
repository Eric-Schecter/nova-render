#include "SceneData.hpp"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <cstdlib>
#include <glm/glm.hpp>
#include <glm/gtc/type_ptr.hpp>
#include <limits>
#include <set>
#include <stdexcept>
namespace render::detail
{
    namespace
    {
        std::shared_ptr<const ModelData> BuildGeometry(const SceneGeometry& geometry)
        {
            const auto& vertices = geometry.vertices;
            if (vertices.empty() || vertices.size() % 3 || vertices.size() > 10'000'000
                || (!geometry.triangleMaterials.empty() && geometry.triangleMaterials.size() != vertices.size() / 3)
                || geometry.materials.size() > materialSlotLimit)
                throw std::invalid_argument("Invalid scene triangle geometry");

            auto model = std::make_shared<ModelData>(*EmptyModelData());
            model->materials = geometry.materials;
            if (model->materials.empty())
                model->materials.emplace_back();
            model->vertices.reserve(vertices.size());
            auto min = glm::vec3(std::numeric_limits<float>::infinity());
            auto max = -min;
            for (size_t i = 0; i < vertices.size(); ++i)
            {
                const auto& v = vertices[i];
                const auto position = glm::make_vec3(v.position.data());
                const auto normal = glm::make_vec3(v.normal.data());
                const auto length = std::hypot(normal.x, normal.y, normal.z);
                const auto slot = geometry.triangleMaterials.empty() ? 0u : geometry.triangleMaterials[i / 3];
                if (!std::all_of(v.position.begin(), v.position.end(), [](float x) { return std::isfinite(x); })
                    || !std::all_of(v.uv.begin(), v.uv.end(), [](float x) { return std::isfinite(x); })
                    || !std::isfinite(length) || length <= 0 || slot >= model->materials.size())
                    throw std::invalid_argument("Invalid scene vertex or material slot");
                const auto n = normal / length;
                min = glm::min(min, position);
                max = glm::max(max, position);
                model->vertices.push_back({{position.x, position.y, position.z, float(slot + 1)},
                                           {n.x, n.y, n.z, 0}, {v.uv[0], v.uv[1], 0, 1.5f},
                                           {v.uv[0], v.uv[1]}});
            }
            const auto extent = max - min;
            const auto size = std::max({extent.x, extent.y, extent.z});
            if (!std::isfinite(size) || size <= 0)
                throw std::invalid_argument("Invalid scene geometry bounds");
            for (int k = 0; k < 3; ++k)
            {
                model->sourceMinimum[k] = min[k];
                model->sourceMaximum[k] = max[k];
            }
            for (auto& v : model->vertices)
                for (int k = 0; k < 3; ++k)
                    v.position[k] = ((v.position[k] - min[k]) / size - extent[k] / size * .5f) * 2.f;
            return model;
        }
    }
    void SceneData::Update(const std::vector<SceneAsset>& assets, const std::vector<SceneInstance>& input)
    {
        auto next = *this;
        next.Build(assets, input);
        *this = std::move(next);
    }
    void SceneData::UpdateGeometry(
      const std::string& id, const SceneGeometryPose& pose,
      const std::function<void(uint32_t, const std::vector<ModelVertex>&)>& upload)
    {
        auto found = meshes.find(id);
        const auto asset = std::find_if(assetsSnapshot.begin(), assetsSnapshot.end(),
                                       [&](const auto& a) { return a.id == id; });
        if (!active || found == meshes.end() || asset == assetsSnapshot.end() || !asset->geometry)
            throw std::invalid_argument("Geometry update requires an active procedural asset");
        const auto& old = found->second;
        if (pose.positions.size() != size_t(old.count) * 3 || pose.normals.size() != pose.positions.size())
            throw std::invalid_argument("Geometry pose must match the original vertex count");
        auto data = std::make_shared<ModelData>(*old.data);
        const auto& low = data->sourceMinimum;
        const auto& high = data->sourceMaximum;
        const float scale = std::max({high[0] - low[0], high[1] - low[1], high[2] - low[2]});
        Bounds bounds;
        bounds.minimum.fill(std::numeric_limits<float>::infinity());
        bounds.maximum.fill(-std::numeric_limits<float>::infinity());
        for (size_t i = 0; i < data->vertices.size(); ++i)
        {
            const auto* normal = pose.normals.data() + i * 3;
            const float length = std::hypot(normal[0], normal[1], normal[2]);
            if (!(length > 0) || !std::isfinite(length))
                throw std::invalid_argument("Invalid geometry pose normal");
            for (int k = 0; k < 3; ++k)
            {
                const float position = pose.positions[i * 3 + k];
                const float local = float(((double(position) - low[k]) / scale
                                  - (double(high[k]) - low[k]) / scale * .5) * 2);
                if (!std::isfinite(local))
                    throw std::invalid_argument("Invalid geometry pose position");
                data->vertices[i].position[k] = local;
                data->vertices[i].normal[k] = normal[k] / length;
                bounds.minimum[k] = std::min(bounds.minimum[k], local);
                bounds.maximum[k] = std::max(bounds.maximum[k], local);
            }
        }
        auto packedVertices = data->vertices;
        for (size_t i = 0; i < packedVertices.size(); ++i)
            packedVertices[i].position[3] = model->vertices[old.first + i].position[3];

        auto next = *this;
        auto& target = next.meshes.at(id);
        target.data = data;
        target.poseBounds = bounds;
        target.picking = std::make_shared<PickMesh>(data);
        if (next.shadowAssets.erase(id))
            next.Build(assetsSnapshot, inputSnapshot);
        next.raySource.reset();
        upload(old.first, packedVertices);
        auto packed = std::const_pointer_cast<ModelData>(next.model);
        std::copy(packedVertices.begin(), packedVertices.end(), packed->vertices.begin() + old.first);
        *this = std::move(next);
    }

    void SceneData::Build(const std::vector<SceneAsset>& assets, const std::vector<SceneInstance>& input)
    {
        if (!active)
            players.clear();
        std::map<std::string, std::filesystem::path> paths;
        std::map<std::string, std::optional<uint32_t>> variants;
        std::map<std::string, std::shared_ptr<const SceneGeometry>> geometries;
        std::map<std::string, std::map<std::string, SceneMaterialLighting>> lighting;
        for (const auto& a : assets)
        {
            if (a.id.empty() || (!a.path.empty() == bool(a.geometry)) || (a.geometry && a.materialVariant)
                || !paths.emplace(a.id, a.path).second)
                throw std::invalid_argument("Scene assets require unique IDs and either a path or geometry");
            variants.emplace(a.id, a.materialVariant);
            geometries.emplace(a.id, a.geometry);
            lighting.emplace(a.id, a.materialLighting);
        }
        std::set<std::string> ids;
        std::set<std::string> referenced, casters;
        for (const auto& i : input)
        {
            if (i.id.empty() || !ids.insert(i.id).second || !paths.count(i.assetId))
                throw std::invalid_argument("Invalid scene instance");
            for (float f : i.world)
                if (!std::isfinite(f))
                    throw std::invalid_argument("Invalid instance matrix");
            if (
              std::abs(i.world[3]) > 1e-6 || std::abs(i.world[7]) > 1e-6 || std::abs(i.world[11]) > 1e-6
              || std::abs(i.world[15] - 1) > 1e-6)
                throw std::invalid_argument("Instance matrix must be affine");
            referenced.insert(i.assetId);
            if (i.castShadow)
                casters.insert(i.assetId);
        }
        std::vector<AssetKey> nextKey;
        for (const auto& id : referenced)
            nextKey.emplace_back(id, paths.at(id), variants.at(id), geometries.at(id), lighting.at(id));
        const bool rebuild = !model || nextKey != key;
        if (rebuild)
        {
            std::map<std::string, Mesh> next;
            for (const auto& entry : nextKey)
            {
                const auto& [id, path, variant, geometry, overrides] = entry;
                std::shared_ptr<const ModelData> data;
                auto                             old  = meshes.find(id);
                auto                             prev = std::find(key.begin(), key.end(), entry);
                if (old != meshes.end() && prev != key.end())
                    data = old->second.data;
                else
                {
                    data = geometry ? BuildGeometry(*geometry) : LoadGLB(path, variant);
                    if (!overrides.empty())
                    {
                        auto configured = std::make_shared<ModelData>(*data);
                        for (const auto& [name, value] : overrides)
                        {
                            auto matches = [&](const Material& m) { return m.name == name; };
                            auto slot = std::find_if(configured->materials.begin(), configured->materials.end(), matches);
                            if (name.empty() || slot == configured->materials.end()
                                || std::find_if(std::next(slot), configured->materials.end(), matches) != configured->materials.end())
                                throw std::invalid_argument("Scene material lighting requires a unique material name: " + name);
                            slot->lighting = value.lighting;
                            slot->toon = value.toon;
                            ValidateMaterial(*slot);
                        }
                        data = configured;
                    }
                }
                if (data->animation && data->skinInputs.empty())
                {
                    AnimationPlayer prepare;
                    prepare.Load(data);
                    data = prepare.Model();
                }
                auto picking = old != meshes.end() && old->second.data == data ? old->second.picking
                                                                               : std::make_shared<PickMesh>(data, !data->animation);
                next[id]     = {data, 0, 0, 0, 0, {}, std::move(picking)};
            }
            auto packed = std::make_shared<ModelData>(*EmptyModelData());
            for (auto& [id, m] : next)
            {
                m.first     = uint32_t(packed->vertices.size());
                m.count     = uint32_t(m.data->vertices.size());
                auto offset = packed->materials.size();
                packed->hasTransmission |= m.data->hasTransmission;
                packed->vertices.insert(packed->vertices.end(), m.data->vertices.begin(), m.data->vertices.end());
                for (size_t i = m.first; i < packed->vertices.size(); i++)
                    packed->vertices[i].position[3] += float(offset);
                packed->materials.insert(packed->materials.end(), m.data->materials.begin(), m.data->materials.end());
                if (!m.data->materialSources.empty())
                {
                    // Include preceding helper slots that had no Basis maps.
                    packed->materialSources.resize(offset);
                    packed->materialSources.insert(packed->materialSources.end(),
                      m.data->materialSources.begin(), m.data->materialSources.end());
                }
            }
            bool animated = false;
            for (const auto& [id, m] : next)
                animated = animated || bool(m.data->animation);
            if (animated)
            {
                packed->skinInputs.resize(packed->vertices.size());
                for (const auto& [id, m] : next)
                    if (m.data->animation)
                    {
                        const auto& inputs = m.data->skinInputs;
                        const auto vertices = m.data->vertices.size();
                        const auto extra = packed->skinInputs.size();
                        if (extra + inputs.size() - vertices > (1u << 24))
                            throw std::runtime_error("Scene morph data exceeds the storage index range");
                        for (size_t i = 0; i < vertices; ++i)
                        {
                            auto input = inputs[i];
                            if (input.normal[3] > 0)
                                input.normal[3] += float(extra - vertices);
                            packed->skinInputs[m.first + i] = input;
                        }
                        packed->skinInputs.insert(packed->skinInputs.end(), inputs.begin() + vertices, inputs.end());
                    }
            }
            PackMaterials(*packed);
            model  = std::move(packed);
            meshes = std::move(next);
            key    = std::move(nextKey);
        }
        if (rebuild || casters != shadowAssets)
        {
            std::vector<InstanceData> shadow;
            for (auto& [id, m] : meshes)
            {
                m.shadowFirst = 0;
                m.shadowNodes = 0;
                // AppendAnimatedShadows supplies a posed BVH per animated caster.
                if (!casters.count(id) || m.data->animation)
                    continue;
                m.shadowFirst    = uint32_t(shadow.size());
                m.shadowNodes    = m.picking->ShadowNodeCount();
                const float materialOffset = model->vertices[m.first].position[3] - m.data->vertices[0].position[3];
                m.picking->AppendShadowRecords(shadow, 0, materialOffset);
            }
            shadowRecords = std::move(shadow);
            shadowAssets  = std::move(casters);
        }
        std::map<std::string, bool> spaces;
        for (const auto& a : assets)
            spaces[a.id] = a.sourceSpace;
        auto effective = input;
        for (auto& i : effective)
            if (spaces.at(i.assetId))
            {
                const auto& data  = *meshes.at(i.assetId).data;
                float       scale = 0;
                for (int k = 0; k < 3; k++)
                    scale = std::max(scale, (data.sourceMaximum[k] - data.sourceMinimum[k]) * .5f);
                glm::mat4 restore(scale);
                restore[3] = glm::vec4(0, 0, 0, 1);
                for (int k = 0; k < 3; k++)
                    restore[3][k] = (data.sourceMinimum[k] + data.sourceMaximum[k]) * .5f;
                auto world = glm::make_mat4(i.world.data()) * restore;
                std::memcpy(i.world.data(), glm::value_ptr(world), 64);
            }
        std::map<std::string, Player> nextPlayers;
        size_t                        paletteCount = 0;
        for (const auto& i : input)
        {
            const auto& mesh = meshes.at(i.assetId);
            if (!mesh.data->animation)
                continue;
            Player player;
            player.assetId       = i.assetId;
            player.path          = paths.at(i.assetId);
            player.state.playing = false;
            auto previous        = players.find(i.id);
            if (
              previous != players.end() && previous->second.assetId == i.assetId
              && previous->second.path == player.path)
                player = previous->second;
            if (player.source.lock() != mesh.data)
            {
                player.query.reset();
                player.queryPick.reset();
                player.poseTopology.reset();
                player.shadowProxy.reset();
                player.source = mesh.data;
            }
            player.paletteOffset = uint32_t(paletteCount);
            auto palette = EvaluateAnimation(*mesh.data->animation, player.state);
            if (palette != player.palette)
            {
                player.query.reset();
                player.queryPick.reset();
            }
            player.palette = std::move(palette);
            paletteCount += player.palette.size();
            if (paletteCount * 64ull > 64ull * 1024 * 1024)
                throw std::runtime_error("Scene animation palettes exceed 64 MiB");
            nextPlayers.emplace(i.id, std::move(player));
        }
        ApplySkinBindings(nextPlayers, effective);
        std::vector<InstanceData> gpu;
        std::vector<SceneDraw>    groups;
        drawInstanceIds.clear();
        for (const auto& [id, m] : meshes)
        {
            uint32_t start = uint32_t(gpu.size());
            for (const auto& i : effective)
                if (i.assetId == id)
                {
                    InstanceData v{};
                    std::copy(i.world.begin(), i.world.end(), v.world);
                    auto      world       = glm::make_mat4(i.world.data());
                    auto      linear      = glm::mat3(world);
                    float     determinant = glm::determinant(linear);
                    glm::mat4 normal(1);
                    if (std::abs(determinant) > 1e-12f)
                        normal = glm::mat4(glm::transpose(glm::inverse(linear)));
                    else
                        normal = glm::mat4(0);
                    std::memcpy(v.normal, glm::value_ptr(normal), 64);
                    std::copy(m.data->baseColor.begin(), m.data->baseColor.end(), v.baseColor);
                    std::copy(m.data->material.begin(), m.data->material.end(), v.material);
                    std::copy(m.data->emissive.begin(), m.data->emissive.end(), v.emissive);
                    // Static draw records do not use the material fields. Pack world-space BVH bounds there.
                    if (!m.data->animation && m.shadowNodes && std::abs(determinant) > 1e-12f)
                    {
                        const auto& root = shadowRecords[m.shadowFirst];
                        glm::dvec3  low(root.baseColor[0], root.baseColor[1], root.baseColor[2]);
                        glm::dvec3  high(root.material[0], root.material[1], root.material[2]);
                        const auto  center   = glm::dvec3(world[3]) + glm::dmat3(linear) * ((low + high) * .5);
                        const auto  localPad = 1e-5 * glm::max(glm::dvec3(1), glm::max(glm::abs(low), glm::abs(high)));
                        const auto  extent   = (high - low) * .5 + localPad;
                        const auto  radius   = extent.x * glm::abs(glm::dvec3(world[0]))
                                            + extent.y * glm::abs(glm::dvec3(world[1]))
                                            + extent.z * glm::abs(glm::dvec3(world[2]));
                        const glm::vec3 minimum(center - radius), maximum(center + radius);
                        auto            finite = [](glm::vec3 a) {
                            return std::isfinite(a.x) && std::isfinite(a.y) && std::isfinite(a.z);
                        };
                        if (finite(minimum) && finite(maximum))
                        {
                            std::copy_n(glm::value_ptr(minimum), 3, v.baseColor);
                            std::copy_n(glm::value_ptr(maximum), 3, v.material);
                            v.baseColor[3] = -1;
                        }
                    }
                    if (m.data->animation)
                        v.normal[12] = float(nextPlayers.at(i.id).paletteOffset + 1);
                    v.uv[0] = float(input.size());
                    v.uv[1] = float(m.shadowFirst);
                    v.uv[2] = i.castShadow && std::abs(determinant) > 1e-12f ? 1.f : 0.f;
                    v.uv[3] = float(m.shadowNodes);
                    for (float value : v.world)
                        if (!std::isfinite(value))
                            throw std::invalid_argument("Instance transform overflows float32");
                    for (float value : v.normal)
                        if (!std::isfinite(value))
                            throw std::invalid_argument("Instance normal transform overflows float32");
                    gpu.push_back(v);
                    drawInstanceIds.push_back(i.id);
                }
            groups.push_back({m.first, m.count, start, uint32_t(gpu.size()) - start});
        }
        pickInstances = std::move(effective);
        std::vector<JointMatrix> nextPalette;
        for (const auto& i : input)
        {
            auto p = nextPlayers.find(i.id);
            if (p != nextPlayers.end())
                nextPalette.insert(nextPalette.end(), p->second.palette.begin(), p->second.palette.end());
        }
        if (model->jointMatrices != nextPalette)
        {
            if (!model.unique())
                model = std::make_shared<ModelData>(*model);
            auto packed           = std::const_pointer_cast<ModelData>(model);
            packed->jointMatrices = std::move(nextPalette);
            ++packed->revision;
        }
        players        = std::move(nextPlayers);
        inputSnapshot  = input;
        instances      = std::move(gpu);
        draws          = std::move(groups);
        sourceSpaces   = std::move(spaces);
        active         = true;
        assetsSnapshot = assets;
        inputSnapshot  = input;
    }

    std::shared_ptr<const ModelData> SceneData::RayModel()
    {
        if (
          rayModel && raySource == model && rayInstances.size() == instances.size()
          && (instances.empty() || std::memcmp(rayInstances.data(), instances.data(), instances.size() * sizeof(InstanceData)) == 0))
            return rayModel;
        auto baked = std::make_shared<ModelData>(*model);
        baked->vertices.clear();
        size_t count = 0;
        for (const auto& d : draws)
        {
            if (d.vertexCount && d.instanceCount > (128ull * 1024 * 1024 / sizeof(ModelVertex) - count) / d.vertexCount)
                throw std::runtime_error("Ray scene geometry exceeds 128 MiB");
            count += size_t(d.vertexCount) * d.instanceCount;
        }
        baked->vertices.reserve(count);
        for (const auto& d : draws)
            for (uint32_t i = 0; i < d.instanceCount; i++)
            {
                const auto& instance = instances[d.firstInstance + i];
                auto        world    = glm::make_mat4(instance.world);
                auto        normal   = glm::mat3(glm::make_mat4(instance.normal));
                if (std::abs(glm::determinant(glm::mat3(world))) < 1e-12f)
                    continue;
                for (uint32_t j = 0; j < d.vertexCount; j++)
                {
                    auto v = model->vertices[d.firstVertex + j];
                    auto p = world * glm::vec4(v.position[0], v.position[1], v.position[2], 1);
                    auto n = normal * glm::vec3(v.normal[0], v.normal[1], v.normal[2]);
                    for (int k = 0; k < 3; k++)
                    {
                        if (!std::isfinite(p[k]) || !std::isfinite(n[k]))
                            throw std::runtime_error("Ray scene transform overflows float32");
                        v.position[k] = p[k];
                    }
                    float length = glm::length(n);
                    if (length > 0)
                        n /= length;
                    for (int k = 0; k < 3; k++)
                        v.normal[k] = n[k];
                    // Path shaders reserve uv.z < 0 for noncasting instances; primary/transport rays still see them.
                    v.uv[2] = instance.uv[2] > .5f ? 0.f : -1.f;
                    baked->vertices.push_back(v);
                }
            }
        if (baked->vertices.empty())
        {
            ModelVertex dummy{};
            dummy.position[3] = 1;
            dummy.normal[1]   = 1;
            baked->vertices.assign(3, dummy);
        }
        rayModel     = baked;
        raySource    = model;
        rayInstances = instances;
        return rayModel;
    }
    std::vector<Material> SceneData::GetMaterials(const std::string& id) const
    {
        auto m = meshes.find(id);
        if (!active || m == meshes.end())
            throw std::invalid_argument("Unknown scene asset");
        return m->second.data->materials;
    }
    void SceneData::SetMaterial(const std::string& id, uint32_t slot, const Material& material)
    {
        auto next  = *this;
        auto found = next.meshes.find(id);
        if (!active || found == next.meshes.end() || slot >= found->second.data->materials.size())
            throw std::invalid_argument("Unknown scene material slot");
        auto data = std::make_shared<ModelData>(*found->second.data);
        ValidateMaterial(material);
        data->ReplaceMaterial(slot, material);
        PackMaterials(*data);
        found->second.data = data;
        next.model.reset();
        next.Build(assetsSnapshot, inputSnapshot);
        *this = std::move(next);
    }
    std::optional<SceneHit> SceneData::Pick(const Ray& ray) const
    {
        glm::dvec3 origin(ray.origin[0], ray.origin[1], ray.origin[2]),
          direction(ray.direction[0], ray.direction[1], ray.direction[2]);
        for (float v : ray.origin)
            if (!std::isfinite(v))
                throw std::invalid_argument("Ray origin must be finite");
        for (float v : ray.direction)
            if (!std::isfinite(v))
                throw std::invalid_argument("Ray direction must be finite");
        const double length = std::hypot(direction.x, direction.y, direction.z);
        if (length == 0)
            throw std::invalid_argument("Ray direction must be nonzero");
        for (const auto* list : {&ray.includeIds, &ray.excludeIds})
            for (const auto& id : *list)
                if (id.empty())
                    throw std::invalid_argument("Ray filter IDs must be nonempty");
        direction /= length;
        std::optional<SceneHit> best;
        if (!active)
            return best;
        const std::set<std::string> included(ray.includeIds.begin(), ray.includeIds.end()),
          excluded(ray.excludeIds.begin(), ray.excludeIds.end());
        for (const auto& instance : pickInstances)
        {
            if (excluded.count(instance.id) || (!included.empty() && !included.count(instance.id)))
                continue;

            const auto&      m = instance.world;
            const glm::dvec3 a(m[0], m[1], m[2]), b(m[4], m[5], m[6]), c(m[8], m[9], m[10]),
              offset(m[12], m[13], m[14]);
            const auto   x = glm::cross(b, c), y = glm::cross(c, a), z = glm::cross(a, b);
            const double determinant = glm::dot(a, x);
            if (determinant == 0)
                continue;
            auto inverse = [&](glm::dvec3 v) -> PickVector {
                return {glm::dot(x, v) / determinant, glm::dot(y, v) / determinant, glm::dot(z, v) / determinant};
            };
            auto picking = meshes.at(instance.assetId).picking;
            auto player  = players.find(instance.id);
            if (player != players.end())
            {
                picking = PosedPicking(instance.id);
            }
            const auto hit = picking->Pick(
              inverse(origin - offset),
              inverse(direction),
              best ? best->distance : std::numeric_limits<double>::infinity());
            if (!hit || (best && hit->distance >= best->distance))
                continue;
            auto         n       = x * hit->normal[0] + y * hit->normal[1] + z * hit->normal[2];
            const double nLength = std::hypot(n.x, n.y, n.z);
            if (nLength == 0 || !std::isfinite(nLength))
                continue;
            n /= nLength;
            const auto           p = origin + direction * hit->distance;
            std::array<float, 3> position{float(p.x), float(p.y), float(p.z)};
            if (!std::all_of(position.begin(), position.end(), [](float f) { return std::isfinite(f); }))
                continue;
            best = SceneHit{instance.id, hit->distance, position, {float(n.x), float(n.y), float(n.z)},
                            hit->triangle, hit->barycentric, hit->uv};
        }
        return best;
    }

    std::optional<Bounds> SceneData::AssetBounds(const std::string& id) const
    {
        auto found = meshes.find(id);
        if (found == meshes.end())
            return {};
        if (found->second.poseBounds)
        {
            auto bounds = *found->second.poseBounds;
            if (sourceSpaces.at(id))
            {
                const auto& data = *found->second.data;
                const auto& low = data.sourceMinimum;
                const auto& high = data.sourceMaximum;
                const float scale = std::max({high[0] - low[0], high[1] - low[1], high[2] - low[2]}) * .5f;
                for (int k = 0; k < 3; ++k)
                {
                    const double center = (double(low[k]) + high[k]) * .5;
                    bounds.minimum[k] = float(bounds.minimum[k] * scale + center);
                    bounds.maximum[k] = float(bounds.maximum[k] * scale + center);
                }
            }
            return bounds;
        }
        if (found->second.data->animation)
        {
            Bounds result;
            result.minimum.fill(std::numeric_limits<float>::infinity());
            result.maximum.fill(-std::numeric_limits<float>::infinity());
            const auto& data = *found->second.data;
            float       half = 0;
            for (int k = 0; k < 3; ++k)
                half = std::max(half, (data.sourceMaximum[k] - data.sourceMinimum[k]) * .5f);
            for (const auto& [instance, p] : players)
                if (p.assetId == id)
                    for (const auto& v : PoseGeometry(instance)->vertices)
                        for (int k = 0; k < 3; ++k)
                        {
                            float value = v.position[k];
                            if (sourceSpaces.at(id))
                                value = value * half + (data.sourceMinimum[k] + data.sourceMaximum[k]) * .5f;
                            result.minimum[k] = std::min(result.minimum[k], value);
                            result.maximum[k] = std::max(result.maximum[k], value);
                        }
            return result;
        }
        const auto& d = *found->second.data;
        Bounds      out{d.sourceMinimum, d.sourceMaximum};
        if (!sourceSpaces.at(id))
        {
            float scale = 0;
            for (int k = 0; k < 3; k++)
                scale = std::max(scale, (out.maximum[k] - out.minimum[k]) * .5f);
            for (int k = 0; k < 3; k++)
            {
                float center   = (out.maximum[k] + out.minimum[k]) * .5f;
                out.minimum[k] = (out.minimum[k] - center) / scale;
                out.maximum[k] = (out.maximum[k] - center) / scale;
            }
        }
        return out;
    }
} // namespace render::detail

namespace render::detail
{
    std::vector<AnimationClip> SceneData::Animations(const std::string& id) const
    {
        auto m = meshes.find(id);
        if (!active || m == meshes.end())
            throw std::invalid_argument("Unknown scene asset");
        return m->second.data->animation ? m->second.data->animation->clips : std::vector<AnimationClip>{};
    }
    AnimationState SceneData::Animation(const std::string& id) const
    {
        auto p = players.find(id);
        if (!active || p == players.end())
            throw std::invalid_argument("Instance has no animation");
        return p->second.state;
    }
    std::vector<JointPose> SceneData::JointPoses(const std::string& id) const
    {
        const auto player = players.find(id);
        if (!active || player == players.end())
            throw std::invalid_argument("Instance has no animation");
        const auto instance = std::find_if(pickInstances.begin(), pickInstances.end(),
                                          [&](const auto& item) { return item.id == id; });
        const auto& animation = *meshes.at(player->second.assetId).data->animation;
        size_t nodeOffset = 0;
        std::set<int> joints;
        for (const auto& skin : animation.skins)
        {
            nodeOffset += skin.joints.size();
            joints.insert(skin.joints.begin(), skin.joints.end());
        }
        std::vector<JointPose> result;
        result.reserve(joints.size());
        const auto world = glm::make_mat4(instance->world.data());
        for (const int node : joints)
        {
            JointPose pose{uint32_t(node), animation.nodes[node].name};
            const auto matrix = world * glm::make_mat4(player->second.palette.at(nodeOffset + node).data());
            std::copy_n(glm::value_ptr(matrix), 16, pose.world.begin());
            result.push_back(std::move(pose));
        }
        return result;
    }
    void SceneData::AppendAnimatedShadows(std::vector<InstanceData>& records, size_t shadowBase,
                                          std::vector<ShadowRefit>* refits, bool temporal) const
    {
        size_t index = 0;
        for (const auto& [assetId, mesh] : meshes)
            for (const auto& instance : pickInstances)
            {
                if (instance.assetId != assetId)
                    continue;
                auto& record = records[index++];
                if (!mesh.data->animation || !instance.castShadow || record.uv[2] == 0)
                    continue;
                const float materialOffset =
                  model->vertices[mesh.first].position[3] - mesh.data->vertices[0].position[3];
                // Keep small meshes on CPU to avoid a dispatch per BVH level.
                if (refits && mesh.picking->ShadowTriangleCount() >= 32768)
                {
                    const auto& player = players.at(instance.id);
                    const bool proxy = std::getenv("NOVA_METAL_LEAF_PROXY") != nullptr;
                    const auto* mode = std::getenv("NOVA_METAL_CANOPY_MAP");
                    const bool mapOnly = proxy && temporal && mode && std::string_view(mode) == "map-only"
                                         && std::count_if(instances.begin(), instances.end(),
                                              [](const auto& v) { return v.uv[2] > .5f; }) == 1;
                    const bool split = proxy && !mapOnly && std::getenv("NOVA_METAL_SPLIT_TRUNK");
                    if (proxy && (!player.shadowProxy || player.splitTrunk != split
                                  || (player.shadowProxy->HasShadowRemap() && player.shadowProxy->MapOnly() != mapOnly)))
                    {
                        player.shadowProxy = PickMesh::LeafShadowProxy(
                          PoseGeometry(instance.id), split ? &mesh.data->skinInputs : nullptr, mapOnly);
                        player.splitTrunk = split;
                    }
                    if (!proxy && !player.poseTopology)
                        PosedPicking(instance.id);
                    refits->push_back({proxy ? player.shadowProxy : player.poseTopology, index - 1, mesh.first, player.paletteOffset, materialOffset});
                    continue;
                }
                const auto picking = PosedPicking(instance.id);
                record.uv[1] = float(records.size() - shadowBase);
                record.uv[3] = float(picking->ShadowNodeCount());
                picking->AppendShadowRecords(records, shadowBase, materialOffset);
            }
        if (refits)
        {
            size_t rows = records.size() - shadowBase;
            for (const auto& job : *refits)
                rows += job.topology->ShadowNodeCount() + job.topology->ShadowTriangleCount();
            if (rows > shadowBVHByteLimit / sizeof(InstanceData))
                throw std::runtime_error("Scene shadow BVHs exceed 384 MiB");
        }
    }
    void SceneData::ApplySkinBindings(std::map<std::string, Player>& pose,
                                      const std::vector<SceneInstance>& input) const
    {
        for (const auto& target : input)
        {
            if (target.skinSource.empty())
                continue;
            const auto source = std::find_if(input.begin(), input.end(),
                               [&](const auto& i) { return i.id == target.skinSource; });
            auto dst = pose.find(target.id), src = pose.find(target.skinSource);
            if (source == input.end() || source->id == target.id || !source->skinSource.empty()
                || src == pose.end() || dst == pose.end())
                throw std::invalid_argument("Skin binding requires two skinned instances and an independent source");
            const auto& a = *meshes.at(src->second.assetId).data->animation;
            const auto& b = *meshes.at(dst->second.assetId).data->animation;
            if (a.skins.empty() || b.skins.empty())
                throw std::invalid_argument("Skin binding requires skinned assets");
            const auto targetWorld = glm::make_mat4(target.world.data());
            if (std::abs(glm::determinant(glm::mat3(targetWorld))) <= 1e-12f)
                throw std::invalid_argument("Skin binding requires an invertible target transform");
            const auto transform = glm::inverse(targetWorld) * glm::make_mat4(source->world.data());
            std::map<std::string, int> byName;
            size_t sourceOffset = 0, targetOffset = 0, slot = 0;
            for (const auto& skin : a.skins)
            {
                sourceOffset += skin.joints.size();
                for (int node : skin.joints)
                {
                    const auto& name = a.nodes[node].name;
                    if (name.empty())
                        continue;
                    auto [it, added] = byName.emplace(name, node);
                    if (!added && it->second != node)
                        it->second = -1;
                }
            }
            for (const auto& skin : b.skins)
                targetOffset += skin.joints.size();
            auto palette = dst->second.palette;
            for (const auto& skin : b.skins)
                for (size_t j = 0; j < skin.joints.size(); ++j)
                {
                    const int node = skin.joints[j];
                    const auto found = byName.find(b.nodes[node].name);
                    if (found == byName.end() || found->second < 0)
                        throw std::invalid_argument("Skin binding joint name is absent or ambiguous");
                    const auto global = transform * glm::make_mat4(src->second.palette.at(sourceOffset + found->second).data());
                    const auto matrix = global * skin.inverseBind[j];
                    std::copy_n(glm::value_ptr(global), 16, palette.at(targetOffset + node).begin());
                    std::copy_n(glm::value_ptr(matrix), 16, palette.at(slot++).begin());
                }
            if (std::any_of(palette.begin(), palette.end(), [](const auto& matrix) {
                return std::any_of(matrix.begin(), matrix.end(), [](float v) { return !std::isfinite(v); });
            }))
                throw std::invalid_argument("Skin binding transform exceeds float32");
            if (palette != dst->second.palette)
            {
                dst->second.palette = std::move(palette);
                dst->second.query.reset();
                dst->second.queryPick.reset();
            }
        }
    }

    void SceneData::CommitPalettes()
    {
        auto packed = std::const_pointer_cast<ModelData>(model);
        packed->jointMatrices.clear();
        for (const auto& input : inputSnapshot)
        {
            auto p = players.find(input.id);
            if (p != players.end())
                packed->jointMatrices.insert(
                  packed->jointMatrices.end(), p->second.palette.begin(), p->second.palette.end());
        }
        ++packed->revision;
    }
    void SceneData::SetAnimation(const std::string& id, const AnimationState& state)
    {
        auto found = players.find(id);
        if (!active || found == players.end())
            throw std::invalid_argument("Instance has no animation");
        const auto& data      = *meshes.at(found->second.assetId).data->animation;
        auto        next      = ValidateAnimationState(data.clips, state);
        auto        palette   = EvaluateAnimation(data, next);
        auto playersNext = players;
        auto& player = playersNext.at(id);
        // Large timeline seeks can jump from a collapsed growth pose to a mature tree.
        // Repartition on the next query; ordinary playback only refits the bounds.
        if (player.state.clip != next.clip || std::abs(player.state.time - next.time) > 1.f)
        {
            player.poseTopology.reset();
            player.shadowProxy.reset();
        }
        player.state = next;
        player.palette = std::move(palette);
        player.query.reset();
        player.queryPick.reset();
        ApplySkinBindings(playersNext, pickInstances);
        players = std::move(playersNext);
        CommitPalettes();
    }
    void SceneData::UpdateAnimations(float delta)
    {
        if (!std::isfinite(delta) || delta < 0)
            throw std::invalid_argument("Invalid animation delta");
        if (!active || players.empty())
            return;
        auto next = players;
        for (auto& [id, p] : next)
        {
            const auto& data = *meshes.at(p.assetId).data->animation;
            p.state          = AdvanceAnimation(data.clips, p.state, delta);
            p.palette        = EvaluateAnimation(data, p.state);
        }
        ApplySkinBindings(next, pickInstances);
        for (auto& [id, p] : next)
        {
            const auto& previous = players.at(id);
            if (p.palette == previous.palette)
            {
                p.query = previous.query;
                p.queryPick = previous.queryPick;
            }
            else
            {
                p.query.reset();
                p.queryPick.reset();
            }
        }
        players = std::move(next);
        CommitPalettes();
    }
} // namespace render::detail

namespace render::detail
{
    std::shared_ptr<const PickMesh> SceneData::PosedPicking(const std::string& id) const
    {
        const auto& p = players.at(id);
        if (!p.queryPick)
        {
            const auto geometry = PoseGeometry(id);
            if (p.poseTopology)
                p.queryPick = p.poseTopology->RefitPose(geometry);
            else
            {
                // A growth animation's bind pose can place mature leaves in overlapping branches.
                // Build the traversal order from the actual clip before refitting subsequent frames.
                p.queryPick = std::make_shared<PickMesh>(geometry, true);
            }
            p.poseTopology = p.queryPick;
        }
        return p.queryPick;
    }
    std::shared_ptr<const ModelData> SceneData::PoseGeometry(const std::string& id) const
    {
        const auto& p = players.at(id);
        if (p.query)
            return p.query;
        const auto& source = *meshes.at(p.assetId).data;
        return p.query     = PoseAnimationGeometry(source, p.palette);
    }
    std::shared_ptr<const ModelData> PoseAnimationGeometry(
      const ModelData& source, const std::vector<JointMatrix>& palette)
    {
        auto out      = std::make_shared<ModelData>();
        out->vertices.reserve(source.vertices.size());
        for (size_t i = 0; i < source.vertices.size(); ++i)
        {
            const auto& input = source.skinInputs[i];
            glm::mat4   matrix(0);
            for (int j = 0; j < 4; ++j)
                if (input.weights[j] != 0)
                    matrix += input.weights[j] * glm::make_mat4(palette.at(input.joints[j]).data());
            auto local = glm::make_vec4(input.position.data());
            if (input.normal[3] > 0)
            {
                const auto first = size_t(input.normal[3]) - 1;
                const auto count = source.skinInputs.at(first).joints[2];
                for (size_t j = 0; j < count; ++j)
                {
                    const auto& delta = source.skinInputs.at(first + j);
                    local += glm::make_vec4(delta.position.data()) * palette.at(delta.joints[0])[delta.joints[1]];
                }
            }
            auto position = matrix * local;
            out->vertices.push_back(source.vertices[i]);
            for (int k = 0; k < 3; ++k)
                out->vertices[i].position[k] = position[k];
        }
        return out;
    }
    std::optional<Bounds> SceneData::InstanceBounds(const std::string& id) const
    {
        auto input =
          std::find_if(pickInstances.begin(), pickInstances.end(), [&](const auto& i) { return i.id == id; });
        if (!active || input == pickInstances.end())
            return {};
        auto   geometry = players.count(id) ? PoseGeometry(id) : meshes.at(input->assetId).data;
        Bounds result;
        result.minimum.fill(std::numeric_limits<float>::infinity());
        result.maximum.fill(-std::numeric_limits<float>::infinity());
        auto world = glm::make_mat4(input->world.data());
        for (const auto& v : geometry->vertices)
        {
            auto position = world * glm::vec4(v.position[0], v.position[1], v.position[2], 1);
            for (int k = 0; k < 3; ++k)
            {
                result.minimum[k] = std::min(result.minimum[k], position[k]);
                result.maximum[k] = std::max(result.maximum[k], position[k]);
            }
        }
        return result;
    }
} // namespace render::detail

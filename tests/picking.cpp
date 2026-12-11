#include "SceneData.hpp"
#include <chrono>
#include <cmath>
#include <fstream>
#include <iostream>
#include <limits>
#include <nlohmann/json.hpp>
#include <stdexcept>
using Json = nlohmann::json;
namespace
{
    void require(bool value, const std::string& message)
    {
        if (!value)
            throw std::runtime_error(message);
    }
    void close(double value, double expected)
    {
        require(
          std::abs(value - expected) <= 1e-5 * std::max(1e-6, std::abs(expected)),
          "Picking numeric mismatch: " + std::to_string(value) + " vs " + std::to_string(expected));
    }
    Json result(const std::optional<render::SceneHit>& h)
    {
        if (!h)
            return nullptr;
        return Json{{"id", h->id}, {"distance", h->distance}, {"position", h->position}, {"normal", h->normal}, {"triangleIndex", h->triangleIndex},
                    {"barycentric", h->barycentric}, {"uv", h->uv}};
    }
} // namespace
int main(int argc, char** argv)
{
    try
    {
        if (argc != 4)
            throw std::invalid_argument("Expected assets, fixtures and output paths");
        Json fixtures;
        std::ifstream(argv[2]) >> fixtures;
        Json                        results = Json::array();
        render::detail::SceneData   scene;
        const std::filesystem::path file = std::filesystem::path(argv[1]) / "SceneSample/Red.glb";
        for (const auto& test : fixtures)
        {
            std::vector<render::SceneInstance> instances;
            for (const auto& i : test["instances"])
                instances.push_back(
                  {i["id"].get<std::string>(), i["assetId"].get<std::string>(), i["world"].get<render::Matrix4>()});
            scene.Update({{"box", file, test["sourceSpace"].get<bool>()}}, instances);
            const auto& r = test["ray"];
            render::Ray ray;
            ray.origin    = r["origin"].get<std::array<float, 3>>();
            ray.direction = r["direction"].get<std::array<float, 3>>();
            if (r.contains("includeIds"))
                ray.includeIds = r["includeIds"].get<std::vector<std::string>>();
            if (r.contains("excludeIds"))
                ray.excludeIds = r["excludeIds"].get<std::vector<std::string>>();
            std::optional<render::SceneHit> h;
            bool                            rejected = false;
            try
            {
                h = scene.Pick(ray);
            }
            catch (const std::invalid_argument&)
            {
                rejected = true;
            }
            require(rejected == test["invalid"].get<bool>(), test["name"].get<std::string>() + ": validation mismatch");
            if (rejected)
            {
                results.push_back("invalid");
                continue;
            }
            const auto& expected = test["expected"];
            require(bool(h) == !expected.is_null(), test["name"].get<std::string>() + ": hit/miss mismatch");
            if (h)
            {
                require(h->id == expected["id"].get<std::string>(), "Wrong instance ID");
                close(h->distance, expected["distance"].get<double>());
                for (int k = 0; k < 3; k++)
                {
                    close(h->position[k], expected["position"][k].get<double>());
                    close(h->normal[k], expected["normal"][k].get<double>());
                }
                close(std::hypot(h->normal[0], h->normal[1], h->normal[2]), 1);
            }
            results.push_back(result(h));
        }
        // Invalid queries are rejected even for empty/inactive scenes.
        scene.active = false;
        render::Ray bad;
        bad.direction = {0, 0, 0};
        bool rejected = false;
        try
        {
            scene.Pick(bad);
        }
        catch (const std::invalid_argument&)
        {
            rejected = true;
        }
        require(rejected, "Inactive scene skipped validation");
        bad           = {};
        bad.origin[0] = std::numeric_limits<float>::quiet_NaN();
        rejected      = false;
        try
        {
            scene.Pick(bad);
        }
        catch (const std::invalid_argument&)
        {
            rejected = true;
        }
        require(rejected, "NaN accepted");
        auto fabric = std::make_shared<render::SceneGeometry>();
        fabric->vertices = {
          {{0, 0, 0}, {0, 0, 1}, {0, 0}},
          {{2, 0, 0}, {0, 0, 1}, {1, 0}},
          {{0, 2, 0}, {0, 0, 1}, {0, 1}},
        };
        scene.Update({{"fabric", {}, true, {}, fabric}}, {{"cloth", "fabric"}});
        const auto grab = scene.Pick({{.5f, 1.f, 2.f}, {0, 0, -1}});
        require(grab && grab->triangleIndex == 0, "Fabric triangle missing");
        require(grab->barycentric == std::array<float, 3>{.25f, .25f, .5f}, "Incorrect fabric barycentric weights");
        require(grab->uv == std::array<float, 2>{.25f, .5f}, "Incorrect fabric UV");
        const auto packedModel = scene.model;
        render::SceneGeometryPose pose{{3, 0, 0, 5, 0, 0, 3, 2, 0}, {0, 0, 1, 0, 0, 1, 0, 0, 1}};
        bool uploaded = false;
        scene.UpdateGeometry("fabric", pose, [&](uint32_t first, const auto& vertices) {
            uploaded = first == 0 && vertices.size() == 3 && vertices.front().position[0] == 2;
        });
        require(uploaded && scene.model == packedModel, "Fabric geometry update replaced packed resources");
        const auto posed = scene.Pick({{3.5f, 1.f, 2.f}, {0, 0, -1}});
        require(posed && posed->uv == grab->uv, "Fabric picking did not follow the pose");
        require(!scene.Pick({{.5f, 1.f, 2.f}, {0, 0, -1}}), "Old fabric pose still picked");
        const auto bounds = scene.AssetBounds("fabric");
        require(bounds && bounds->minimum[0] == 3 && bounds->maximum[0] == 5, "Stale fabric bounds");
        scene.Update({{"fabric", {}, true, {}, fabric}}, {{"cloth", "fabric"}});
        require(scene.Pick({{3.5f, 1.f, 2.f}, {0, 0, -1}}).has_value(), "Fabric pose lost on transform update");

        auto named = std::make_shared<render::SceneGeometry>(*fabric);
        named->materials.emplace_back();
        named->materials.front().name = "cloth";
        render::SceneAsset clothed{"fabric", {}, true, {}, named};
        clothed.materialLighting["cloth"] = {render::MaterialLighting::ToonSurface, {}};
        scene.Update({clothed}, {{"cloth", "fabric"}});
        require(scene.GetMaterials("fabric")[0].lighting == render::MaterialLighting::ToonSurface,
                "Initial scene material override was lost");
        const auto toonModel = scene.model;
        scene.Update({clothed}, {{"cloth", "fabric"}});
        require(scene.model == toonModel, "Unchanged initial material override rebuilt the scene");
        auto invalid = clothed;
        invalid.materialLighting["missing"] = {};
        rejected = false;
        try
        {
            scene.Update({invalid}, {{"cloth", "fabric"}});
        }
        catch (const std::invalid_argument&)
        {
            rejected = true;
        }
        require(rejected && scene.model == toonModel, "Invalid material name replaced the current scene");
        clothed.materialLighting.clear();
        scene.Update({clothed}, {{"cloth", "fabric"}});
        require(scene.GetMaterials("fabric")[0].lighting == render::MaterialLighting::PBR,
                "Removing the initial override did not restore PBR");

        const auto fox = std::filesystem::path(argv[1]) / "Fox/Fox.glb";
        render::SceneInstance original{"fox", "rig"};
        auto shifted = original;
        shifted.id = "shifted";
        shifted.world[12] = 3;
        scene.Update({{"rig", fox, true}}, {original, shifted});
        const auto initial = scene.JointPoses("fox");
        const auto offset = scene.JointPoses("shifted");
        require(!initial.empty() && initial.size() == offset.size(), "Missing skinned joint poses");
        for (size_t i = 0; i < initial.size(); ++i)
        {
            require(initial[i].nodeIndex == offset[i].nodeIndex, "Joint IDs differ between instances");
            close(offset[i].world[12] - initial[i].world[12], 3);
        }
        auto state = scene.Animation("fox");
        state.time = scene.Animations("rig")[state.clip].duration * .4f;
        scene.SetAnimation("fox", state);
        const auto sampled = scene.JointPoses("fox");
        require(sampled.size() == initial.size(), "Joint list changed during sampling");
        bool animated = false;
        for (size_t i = 0; i < sampled.size(); ++i)
        {
            require(sampled[i].nodeIndex == initial[i].nodeIndex, "Joint IDs changed during sampling");
            animated |= sampled[i].world != initial[i].world;
        }
        require(animated, "Joint snapshot did not follow animation sampling");
        shifted.assetId = "wearable";
        shifted.skinSource = "fox";
        scene.Update({{"rig", fox, true}, {"wearable", fox, false}}, {original, shifted});
        auto checkSharedPose = [&] {
            const auto actor = scene.JointPoses("fox");
            const auto clothes = scene.JointPoses("shifted");
            require(actor.size() == clothes.size(), "Wearable joint count changed");
            for (size_t i = 0; i < actor.size(); ++i)
                for (size_t j = 0; j < 16; ++j)
                    require(std::abs(clothes[i].world[j] - actor[i].world[j]) < 1e-4f,
                            "Wearable world joint diverged");
        };
        checkSharedPose();
        require(scene.Animation("fox").time == state.time, "Binding reset the source pose");
        state.playing = true;
        scene.SetAnimation("fox", state);
        scene.UpdateAnimations(.03f);
        checkSharedPose();
        const auto timeBeforeSwap = scene.Animation("fox").time;
        shifted.assetId = "replacement";
        scene.Update({{"rig", fox, true}, {"replacement", fox, true}}, {original, shifted});
        checkSharedPose();
        require(scene.Animation("fox").time == timeBeforeSwap, "Changing outfits reset animation");
        shifted.skinSource = "shifted";
        rejected = false;
        try
        {
            scene.Update({{"rig", fox, true}, {"replacement", fox, true}}, {original, shifted});
        }
        catch (const std::invalid_argument&)
        {
            rejected = true;
        }
        require(rejected, "Self binding was accepted");
        checkSharedPose();
        {
            auto leaf = std::make_shared<render::detail::ModelData>();
            for (int j = 0; j < 16; ++j)
                for (int k : {j, (j + 1) % 16, -1})
                {
                    render::detail::ModelVertex v{};
                    v.position[0] = k < 0 ? 0.f : std::cos(k * .39269908f);
                    v.position[1] = k < 0 ? 0.f : std::sin(k * .39269908f);
                    v.position[2] = k < 0 ? .2f : 0.f;
                    v.position[3] = 2;
                    leaf->vertices.push_back(v);
                }
            const auto proxy = render::detail::PickMesh::LeafShadowProxy(leaf);
            require(proxy->ShadowTriangleCount() == 4 && leaf->vertices.size() == 48, "Leaf proxy topology");
            std::vector<uint32_t> levels;
            const auto order = proxy->ShadowRefitOrder(levels);
            const auto map = render::detail::PickMesh::LeafShadowProxy(leaf, nullptr, true);
            require(map->MapOnly() && map->ShadowNodeCount() == 0 && map->ShadowTriangleCount() == 0
                      && std::equal(map->ShadowIndices().begin(), map->ShadowIndices().end(), order.begin(), order.begin() + 12),
                    "Map-only proxy must retain the same fan without building a shadow tree");
            require(order.size() == 12 + proxy->ShadowNodeCount(), "Remapped refit layout");
            for (int j = 0; j < 12; j += 3)
                require(order[j] % 12 == 0 && order[j + 1] == (order[j] + 12) % 48
                          && order[j + 2] == order[j] + 2, "Leaf skin indices");
            auto tree = std::make_shared<render::detail::ModelData>(*leaf);
            tree->vertices.resize(57);
            tree->skinInputs.resize(58);
            tree->skinInputs[51].joints[0] = 1; // Mixed triangle follows the crown.
            tree->skinInputs[54].normal[3] = 58; // Root-bound but morphed.
            tree->skinInputs[57].joints[2] = 1;
            tree->skinInputs[57].position[0] = .1f;
            const auto split = render::detail::PickMesh::LeafShadowProxy(tree, &tree->skinInputs);
            std::vector<uint32_t> moving;
            const auto remap = split->ShadowRefitOrder(levels, &moving);
            require(split->TrunkTriangles() == 1 && split->ShadowTriangleCount() == 7
                      && remap[18] == 48 && remap[20] == 50, "Only rigid wood belongs in the trunk");
            require(levels == std::vector<uint32_t>{1, 2} && moving == std::vector<uint32_t>{1, 1},
                    "Refit must update the crown and shared root");
            leaf->vertices[46].position[0] += .1f;
            require(!render::detail::PickMesh::LeafShadowProxy(leaf)->HasShadowRemap(), "Open fan preserved");
        }
        // Large BVH plus triangle-exact rejection inside bounding boxes.
        auto data = std::make_shared<render::detail::ModelData>();
        constexpr int triangleCount = 32768;
        for (int i = 0; i < triangleCount; i++)
            for (auto p : std::array<std::array<float, 3>, 3>{
                   {{float(i * 3), 0, 0}, {float(i * 3 + 1), 0, 0}, {float(i * 3), 1, 0}}})
            {
                render::detail::ModelVertex v{};
                std::copy(p.begin(), p.end(), v.position);
                v.position[3] = 1;
                data->vertices.push_back(v);
            }
        const auto               begin = std::chrono::steady_clock::now();
        render::detail::PickMesh mesh(data, true);
        for (double direction : {-1., 1.})
        {
            std::vector<render::detail::InstanceData> rows;
            mesh.AppendShadowRecords(rows, 0, 0, {direction, 0, 0});
            const auto nodes = mesh.ShadowNodeCount();
            uint32_t cursor = 0, visited = 0, triangles = 0;
            while (cursor < nodes && visited < nodes)
            {
                const auto& row = rows[cursor];
                ++visited;
                if (row.uv[3] == 0)
                {
                    cursor = uint32_t(row.uv[0]);
                    continue;
                }
                if (!triangles)
                    require(direction > 0 ? row.baseColor[0] > 0 : row.baseColor[0] == 0, "Wrong first shadow leaf");
                triangles += uint32_t(row.uv[3]);
                cursor = uint32_t(row.baseColor[3]);
            }
            require(cursor == nodes && visited == nodes && triangles == triangleCount, "Broken shadow escape links");
        }
        for (int i = 0; i < triangleCount; i += 137)
        {
            const auto h = mesh.Pick({double(i * 3) + .2, .2, 5}, {0, 0, -1}, 100);
            require(h && h->triangle == uint32_t(i) && h->distance == 5, "BVH hit mismatch");
            require(!mesh.Pick({double(i * 3) + .9, .9, 5}, {0, 0, -1}, 100), "Picked AABB instead of triangle");
        }
        // Move a triangle outside its old leaf and root; another instance keeps the bind pose.
        auto deformedData = std::make_shared<render::detail::ModelData>(*data);
        for (size_t v = 0; v < 3; ++v)
            deformedData->vertices[v].position[0] -= 20;
        const auto refit = mesh.RefitPose(deformedData);
        const auto hit = refit->Pick({-19.8, .2, 5}, {0, 0, -1}, 100);
        require(hit && hit->triangle == 0 && hit->distance == 5, "Refit missed deformed triangle");
        require(!refit->Pick({.2, .2, 5}, {0, 0, -1}, 100), "Refit retained stale geometry");
        require(bool(mesh.Pick({.2, .2, 5}, {0, 0, -1}, 100)), "Refit changed shared bind pose");
        std::ofstream(argv[3]) << results.dump(2) << '\n';
        std::cout << "PASS " << fixtures.size() << " shared ray/normal/filter cases and " << triangleCount
                  << "-triangle scene BVH ("
                  << std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - begin).count()
                  << " ms)\n";
    }
    catch (const std::exception& e)
    {
        std::cerr << e.what() << '\n';
        return 1;
    }
}

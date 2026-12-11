#pragma once
#include "ModelData.hpp"
#include <array>
#include <optional>
#include <vector>
namespace render::detail
{
    struct InstanceData
    {
        float world[16], normal[16], baseColor[4], material[4], emissive[4], uv[4];
    };
    static_assert(sizeof(InstanceData) == 192, "Instance shader layout");
    using PickVector = std::array<double, 3>;
    struct MeshHit
    {
        double     distance;
        PickVector normal;
        uint32_t   triangle;
        std::array<float, 3> barycentric;
        std::array<float, 2> uv;
    };
    // Immutable asset-local BVH. Geometry stays shared with the renderer's model data.
    class PickMesh
    {
      public:
        void AppendShadowRecords(std::vector<InstanceData>& records, size_t shadowBase, float materialOffset,
                                 const PickVector& lightDirection = {}) const;
        uint32_t                           ShadowNodeCount() const { return uint32_t(nodes_.size()); }
        size_t ShadowTriangleCount() const { return triangles_.size(); }
        std::vector<uint32_t> ShadowRefitOrder(
          std::vector<uint32_t>& levelSizes, std::vector<uint32_t>* dynamicLevels = nullptr) const;
        static std::shared_ptr<PickMesh> LeafShadowProxy(
          std::shared_ptr<const ModelData> pose, const std::vector<SkinInput>* skin = nullptr, bool mapOnly = false);
        bool MapOnly() const { return HasShadowRemap() && nodes_.empty(); }
        const auto& ShadowIndices() const { return shadowVertices_; }
        const auto& ShadowVertices() const { return data_->vertices; }
        uint32_t TrunkTriangles() const { return trunkTriangles_; }
        bool HasShadowRemap() const { return !shadowVertices_.empty(); }
        explicit PickMesh(std::shared_ptr<const ModelData> data, bool preferSAH = false, uint32_t trunk = 0);
        // Animation poses preserve vertex order and primitive types.
        std::shared_ptr<PickMesh> RefitPose(std::shared_ptr<const ModelData> pose) const;
        std::optional<MeshHit> Pick(const PickVector& origin, const PickVector& direction, double limit) const;

      private:
        PickMesh() = default;
        struct Node
        {
            PickVector minimum{}, maximum{};
            uint32_t   first = 0, count = 0, left = 0, right = 0;
            uint8_t    splitAxis = 0;
        };
        uint32_t                         Build(uint32_t first, uint32_t count);
        void                             BuildSAH();
        std::shared_ptr<const ModelData> data_;
        std::vector<uint32_t>            triangles_;
        std::vector<uint32_t> shadowVertices_;
        uint32_t trunkTriangles_ = 0, trunkRoot_ = 0;
        std::vector<Node>                nodes_;
    };
} // namespace render::detail

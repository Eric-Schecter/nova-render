#include "Picking.hpp"
#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <numeric>
#include <stdexcept>
namespace render::detail
{
    namespace
    {
        PickVector point(const ModelVertex& v)
        {
            return {v.position[0], v.position[1], v.position[2]};
        }
        PickVector sub(PickVector a, PickVector b)
        {
            return {a[0] - b[0], a[1] - b[1], a[2] - b[2]};
        }
        PickVector cross(PickVector a, PickVector b)
        {
            return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
        }
        double dot(PickVector a, PickVector b)
        {
            return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        }
        double length(PickVector v)
        {
            return std::hypot(v[0], v[1], v[2]);
        }
        bool box(PickVector low, PickVector high, PickVector o, PickVector d, double limit)
        {
            double near = 0, far = limit;
            for (int k = 0; k < 3; k++)
            {
                const double pad = 1e-12 * std::max({1., std::abs(low[k]), std::abs(high[k])});
                if (d[k] == 0)
                {
                    if (o[k] < low[k] - pad || o[k] > high[k] + pad)
                        return false;
                }
                else
                {
                    double a = (low[k] - pad - o[k]) / d[k], b = (high[k] + pad - o[k]) / d[k];
                    if (a > b)
                        std::swap(a, b);
                    near = std::max(near, a);
                    far  = std::min(far, b);
                    if (far < near)
                        return false;
                }
            }
            return true;
        }
    } // namespace
    PickMesh::PickMesh(std::shared_ptr<const ModelData> data, bool preferSAH, uint32_t trunk)
      : data_(std::move(data)), trunkTriangles_(trunk)
    {
        if (!data_ || data_->vertices.size() % 3 || data_->vertices.size() / 3 > std::numeric_limits<uint32_t>::max())
            throw std::invalid_argument("Invalid picking geometry");
        for (uint32_t i = 0; i < data_->vertices.size() / 3; ++i)
            if (data_->vertices[size_t(i) * 3].uv1[2] == 0)
                triangles_.push_back(i);
        if (trunk && (trunk >= triangles_.size() || triangles_.size() != data_->vertices.size() / 3))
            throw std::invalid_argument("Invalid trunk partition");
        if (trunk || (preferSAH && triangles_.size() >= 32768))
            BuildSAH();
        else if (!triangles_.empty())
            Build(0, uint32_t(triangles_.size()));
    }
    std::shared_ptr<PickMesh> PickMesh::RefitPose(std::shared_ptr<const ModelData> pose) const
    {
        if (!pose || pose->vertices.size() != data_->vertices.size())
            throw std::invalid_argument("Pose does not match picking mesh");
        auto result = std::make_shared<PickMesh>(*this);
        result->data_ = std::move(pose);
        // Both builders allocate parents first. Refit the leaves, then merge child bounds.
        for (auto it = result->nodes_.rbegin(); it != result->nodes_.rend(); ++it)
        {
            auto& node = *it;
            if (!node.count)
            {
                const auto& left = result->nodes_[node.left];
                const auto& right = result->nodes_[node.right];
                for (int k = 0; k < 3; ++k)
                {
                    node.minimum[k] = std::min(left.minimum[k], right.minimum[k]);
                    node.maximum[k] = std::max(left.maximum[k], right.maximum[k]);
                }
                continue;
            }
            const auto& vertices = result->data_->vertices;
            node.minimum = node.maximum = point(vertices[size_t(triangles_[node.first]) * 3]);
            for (uint32_t t = node.first; t < node.first + node.count; ++t)
                for (size_t v = size_t(triangles_[t]) * 3, end = v + 3; v < end; ++v)
                    for (int k = 0; k < 3; ++k)
                    {
                        const double x = vertices[v].position[k];
                        node.minimum[k] = std::min(node.minimum[k], x);
                        node.maximum[k] = std::max(node.maximum[k], x);
                    }
        }
        return result;
    }
    void PickMesh::BuildSAH()
    {
        static constexpr int binCount = 12;
        struct Box
        {
            PickVector low, high;
            Box()
            {
                low.fill(std::numeric_limits<double>::infinity());
                high.fill(-std::numeric_limits<double>::infinity());
            }
            void Add(PickVector point)
            {
                for (int axis = 0; axis < 3; ++axis)
                {
                    low[axis] = std::min(low[axis], point[axis]);
                    high[axis] = std::max(high[axis], point[axis]);
                }
            }
            void Merge(const Box& box)
            {
                Add(box.low);
                Add(box.high);
            }
            double Area() const
            {
                const auto size = sub(high, low);
                return size[0] * size[1] + size[1] * size[2] + size[2] * size[0];
            }
        };
        struct Primitive
        {
            Box        bounds;
            PickVector center;
        };
        struct Bin
        {
            Box      bounds;
            uint32_t count = 0;
        };
        std::vector<Primitive> primitives(data_->vertices.size() / 3);
        for (uint32_t id : triangles_)
        {
            auto& primitive = primitives[id];
            const auto a = point(data_->vertices[size_t(id) * 3]);
            const auto b = point(data_->vertices[size_t(id) * 3 + 1]);
            const auto c = point(data_->vertices[size_t(id) * 3 + 2]);
            for (const auto vertex : {a, b, c})
                primitive.bounds.Add(vertex);
            for (int axis = 0; axis < 3; ++axis)
                primitive.center[axis] = float((a[axis] + b[axis] + c[axis]) / 3);
        }
        auto build = [&](auto&& self, uint32_t first, uint32_t count, int depth) -> uint32_t {
            auto begin = triangles_.begin() + first, end = begin + count;
            Box bounds, centers;
            for (auto it = begin; it != end; ++it)
            {
                bounds.Merge(primitives[*it].bounds);
                centers.Add(primitives[*it].center);
            }
            const auto index = uint32_t(nodes_.size());
            nodes_.push_back({bounds.low, bounds.high, first, count});
            if (count <= 8)
                return index;

            int splitAxis = -1, splitBin = 0;
            double best = std::numeric_limits<double>::infinity();
            auto binFor = [&](uint32_t id, int axis) {
                const double span = centers.high[axis] - centers.low[axis];
                const double offset = primitives[id].center[axis] - centers.low[axis];
                return std::min(binCount - 1, int(offset * (binCount / span)));
            };
            // A median fallback bounds depth and handles coincident centroids.
            for (int axis = 0; axis < 3 && depth < 32; ++axis)
            {
                if (centers.low[axis] >= centers.high[axis])
                    continue;
                std::array<Bin, binCount> bins{};
                for (auto it = begin; it != end; ++it)
                {
                    auto& bin = bins[binFor(*it, axis)];
                    ++bin.count;
                    bin.bounds.Merge(primitives[*it].bounds);
                }
                std::array<double, binCount - 1> prefix{};
                Box left, right;
                uint32_t leftCount = 0, rightCount = 0;
                for (int i = 0; i < binCount - 1; ++i)
                {
                    if (bins[i].count)
                        left.Merge(bins[i].bounds);
                    leftCount += bins[i].count;
                    prefix[i] = leftCount ? left.Area() * leftCount : std::numeric_limits<double>::infinity();
                }
                for (int i = binCount - 1; i > 0; --i)
                {
                    if (bins[i].count)
                        right.Merge(bins[i].bounds);
                    rightCount += bins[i].count;
                    if (!rightCount)
                        continue;
                    const double cost = prefix[i - 1] + right.Area() * rightCount;
                    if (cost < best)
                    {
                        best = cost;
                        splitAxis = axis;
                        splitBin = i - 1;
                    }
                }
            }
            const auto middle = splitAxis < 0 ? begin + count / 2 : std::stable_partition(begin, end, [&](uint32_t id) {
                return binFor(id, splitAxis) <= splitBin;
            });
            const auto leftCount = uint32_t(middle - begin);
            const auto left = self(self, first, leftCount, depth + 1);
            const auto right = self(self, first + leftCount, count - leftCount, depth + 1);
            nodes_[index].left = left;
            nodes_[index].right = right;
            nodes_[index].count = 0;
            nodes_[index].splitAxis = uint8_t(std::max(0, splitAxis));
            return index;
        };
        const auto count = uint32_t(triangles_.size());
        if (!trunkTriangles_)
        {
            build(build, 0, count, 0);
            return;
        }
        // Two independent SAH trees share a threaded root. Dynamic records
        // precede the rigid suffix in both triangle and breadth-first order.
        nodes_.emplace_back();
        const auto moving = build(build, 0, count - trunkTriangles_, 0);
        trunkRoot_ = build(build, count - trunkTriangles_, trunkTriangles_, 0);
        nodes_[0].left = moving;
        nodes_[0].right = trunkRoot_;
        for (int k = 0; k < 3; ++k)
        {
            nodes_[0].minimum[k] = std::min(nodes_[moving].minimum[k], nodes_[trunkRoot_].minimum[k]);
            nodes_[0].maximum[k] = std::max(nodes_[moving].maximum[k], nodes_[trunkRoot_].maximum[k]);
        }
    }
    uint32_t PickMesh::Build(uint32_t first, uint32_t count)
    {
        Node node;
        node.first = first;
        node.count = count;
        node.minimum.fill(std::numeric_limits<double>::infinity());
        node.maximum.fill(-std::numeric_limits<double>::infinity());
        for (uint32_t i = first; i < first + count; i++)
            for (int j = 0; j < 3; j++)
            {
                const auto p = point(data_->vertices[size_t(triangles_[i]) * 3 + j]);
                for (int k = 0; k < 3; k++)
                {
                    node.minimum[k] = std::min(node.minimum[k], p[k]);
                    node.maximum[k] = std::max(node.maximum[k], p[k]);
                }
            }
        const auto index = uint32_t(nodes_.size());
        nodes_.push_back(node);
        if (count > 8)
        {
            int axis = 0;
            for (int k = 1; k < 3; k++)
                if (node.maximum[k] - node.minimum[k] > node.maximum[axis] - node.minimum[axis])
                    axis = k;
            auto centroid = [&](uint32_t t) {
                double value = 0;
                for (int j = 0; j < 3; j++)
                    value += data_->vertices[size_t(t) * 3 + j].position[axis];
                return value;
            };
            std::sort(triangles_.begin() + first, triangles_.begin() + first + count, [&](uint32_t a, uint32_t b) {
                auto x = centroid(a), y = centroid(b);
                return x != y ? x < y : a < b;
            });
            const auto left = Build(first, count / 2), right = Build(first + count / 2, count - count / 2);
            nodes_[index].left  = left;
            nodes_[index].right = right;
            nodes_[index].count = 0;
            nodes_[index].splitAxis = uint8_t(axis);
        }
        return index;
    }
    // Opt-in for broadleaf assets with ordered, closed 16-triangle fans.
    // Keep the raised centre and four rim extrema. Each corner still follows
    // its original skin weights. Never substitute this mesh for picking.
    std::shared_ptr<PickMesh> PickMesh::LeafShadowProxy(
      std::shared_ptr<const ModelData> pose, const std::vector<SkinInput>* skin, bool mapOnly)
    {
        const auto& v = pose->vertices;
        auto same = [&](size_t a, size_t b) {
            return std::equal(v[a].position, v[a].position + 4, v[b].position);
        };
        std::vector<uint32_t> map, trunk;
        // A mixed primitive stream can contain non-triangles omitted by PickMesh.
        // Keep its original refit ordering rather than using a dense suffix.
        if (skin)
            for (size_t i = 0; i < v.size(); i += 3)
                if (v[i].uv1[2] != 0)
                {
                    skin = nullptr;
                    break;
                }
        // Only rigid root-bound triangles with no positional morph can be
        // reused while the root stays fixed. Keep blended branch seams live.
        auto rigid = [&](size_t i) {
            const auto& input = skin->at(i);
            for (int j = 0; j < 4; ++j)
                if (input.weights[j] != 0 && input.joints[j] != 0)
                    return false;
            if (input.normal[3] > 0)
            {
                const size_t first = size_t(input.normal[3]) - 1;
                const auto count = skin->at(first).joints[2];
                for (size_t j = 0; j < count; ++j)
                    if (skin->at(first + j).position != std::array<float, 4>{})
                        return false;
            }
            return true;
        };
        for (size_t i = 0; i < v.size();)
        {
            bool fan = i + 48 <= v.size() && v[i].uv1[2] == 0;
            for (size_t j = 0; fan && j < 48; j += 3)
                fan = same(i + j + 2, i + 2) && same(i + j + 1, i + (j + 3) % 48)
                      && !same(i + j, i + 2) && (j == 0 || !same(i + j, i));
            const uint32_t base = uint32_t(i);
            if (fan)
            {
                for (uint32_t j = 0; j < 48; j += 12)
                    map.insert(map.end(), {base + j, base + (j + 12) % 48, base + j + 2});
                i += 48;
            }
            else
            {
                auto& dest = skin && rigid(i) && rigid(i + 1) && rigid(i + 2) ? trunk : map;
                dest.insert(dest.end(), {base, base + 1, base + 2});
                i += 3;
            }
        }
        if (map.size() + trunk.size() == v.size())
            return std::make_shared<PickMesh>(pose, true);
        map.insert(map.end(), trunk.begin(), trunk.end());
        if (mapOnly)
        {
            // The map pass indexes the skinned vertices directly. No shadow
            // triangles, BVH construction, refit levels or escape links.
            auto result = std::shared_ptr<PickMesh>(new PickMesh());
            result->data_ = std::move(pose);
            result->shadowVertices_ = std::move(map);
            return result;
        }
        auto proxy = std::make_shared<ModelData>();
        proxy->vertices.reserve(map.size());
        for (auto index : map)
            proxy->vertices.push_back(v[index]);
        auto result = std::make_shared<PickMesh>(proxy, true, uint32_t(trunk.size() / 3));
        result->shadowVertices_ = std::move(map);
        return result;
    }

    std::vector<uint32_t> PickMesh::ShadowRefitOrder(
      std::vector<uint32_t>& levelSizes, std::vector<uint32_t>* dynamicLevels) const
    {
        // The first dispatch skins triangles in BVH order. Later dispatches need
        // every child to be complete before its parent reads the updated bounds.
        std::vector<uint32_t> order;
        if (HasShadowRemap())
        {
            order.reserve(3 * triangles_.size() + nodes_.size());
            for (auto triangle : triangles_)
                for (unsigned k = 0; k < 3; ++k)
                    order.push_back(shadowVertices_[3 * triangle + k]);
        }
        else
            order = triangles_;
        order.reserve(order.size() + nodes_.size());
        levelSizes.clear();
        if (dynamicLevels)
            dynamicLevels->clear();
        if (nodes_.empty())
            return order;
        std::vector<uint32_t> level{0}, next;
        while (!level.empty())
        {
            levelSizes.push_back(uint32_t(level.size()));
            if (dynamicLevels && trunkRoot_)
                dynamicLevels->push_back(uint32_t(std::lower_bound(level.begin(), level.end(), trunkRoot_) - level.begin()));
            order.insert(order.end(), level.begin(), level.end());
            next.clear();
            for (auto i : level)
                if (!nodes_[i].count)
                {
                    next.push_back(nodes_[i].left);
                    next.push_back(nodes_[i].right);
                }
            level.swap(next);
        }
        return order;
    }

    void PickMesh::AppendShadowRecords(
      std::vector<InstanceData>& records, size_t shadowBase, float materialOffset, const PickVector& lightDirection) const
    {
        const size_t first = records.size();
        const size_t count = nodes_.size() + triangles_.size();
        if (first - shadowBase + count > shadowBVHByteLimit / sizeof(InstanceData))
            throw std::runtime_error("Scene shadow BVHs exceed 384 MiB");
        records.resize(first + count);
        // Node offsets are relative to this mesh, even when several BVHs share a buffer.
        auto escape = [&](auto&& self, uint32_t index, uint32_t next) -> void {
            const auto& node = nodes_[index];
            auto& record = records[first + index];
            for (int k = 0; k < 3; ++k)
            {
                record.baseColor[k] = float(node.minimum[k]);
                record.material[k] = float(node.maximum[k]);
            }
            record.baseColor[3] = float(next);
            // Any-hit rays can stop at the first blocker. Visit the light-facing
            // child first and thread the escape links in that same order.
            const bool higherFirst = lightDirection[node.splitAxis] > 0;
            const auto left = higherFirst ? node.right : node.left;
            const auto right = higherFirst ? node.left : node.right;
            record.uv[0] = float(left);
            record.uv[1] = float(right);
            record.uv[2] = float(nodes_.size() + node.first);
            record.uv[3] = float(node.count);
            if (!node.count)
            {
                self(self, left, right);
                self(self, right, next);
            }
        };
        if (!nodes_.empty())
            escape(escape, 0, uint32_t(nodes_.size()));
        for (size_t t = 0; t < triangles_.size(); ++t)
        {
            auto& record = records[first + nodes_.size() + t];
            const auto* vertices = &data_->vertices[size_t(triangles_[t]) * 3];
            record.world[6] = vertices[0].normal[3];
            std::copy_n(vertices[0].position, 3, record.baseColor);
            std::copy_n(vertices[1].position, 3, record.material);
            std::copy_n(vertices[2].position, 3, record.emissive);
            record.emissive[3] = vertices[2].position[3] - 1 + materialOffset;
            std::copy_n(vertices[0].uv, 2, record.uv);
            std::copy_n(vertices[1].uv, 2, record.uv + 2);
            record.normal[0] = vertices[2].uv[0];
            record.normal[5] = vertices[2].uv[1];
            std::copy_n(vertices[0].color, 4, record.world + 8);
            std::copy_n(vertices[1].color, 4, record.world + 12);
            std::copy_n(vertices[2].color, 4, record.normal + 8);
            for (int j = 0; j < 3; ++j)
                std::copy_n(vertices[j].uv1, 2, record.world + j * 2);
        }
    }
    std::optional<MeshHit> PickMesh::Pick(const PickVector& o, const PickVector& d, double limit) const
    {
        if (nodes_.empty())
            return {};
        std::optional<MeshHit> best;
        std::vector<uint32_t>  stack{0};
        while (!stack.empty())
        {
            const auto& node = nodes_[stack.back()];
            stack.pop_back();
            if (!box(node.minimum, node.maximum, o, d, best ? best->distance : limit))
                continue;
            if (!node.count)
            {
                stack.push_back(node.right);
                stack.push_back(node.left);
                continue;
            }
            for (uint32_t i = node.first; i < node.first + node.count; i++)
            {
                const auto triangle = triangles_[i];
                const auto a        = point(data_->vertices[size_t(triangle) * 3]),
                           e1       = sub(point(data_->vertices[size_t(triangle) * 3 + 1]), a),
                           e2       = sub(point(data_->vertices[size_t(triangle) * 3 + 2]), a);
                const auto   n = cross(e1, e2), p = cross(d, e2);
                const double determinant = dot(e1, p);
                if (std::abs(determinant) <= 1e-12 * length(n) * length(d))
                    continue;
                const auto   t = sub(o, a);
                const double u = dot(t, p) / determinant;
                if (u < -1e-12 || u > 1 + 1e-12)
                    continue;
                const auto   q = cross(t, e1);
                const double v = dot(d, q) / determinant;
                if (v < -1e-12 || u + v > 1 + 1e-12)
                    continue;
                const double distance = dot(e2, q) / determinant;
                if (!std::isfinite(distance) || distance < 0 || distance > limit)
                    continue;
                if (!best || distance < best->distance || (distance == best->distance && triangle < best->triangle))
                {
                    const auto* vertices = data_->vertices.data() + size_t(triangle) * 3;
                    const double w = 1 - u - v;
                    std::array<float, 2> uv{};
                    for (size_t axis = 0; axis < uv.size(); ++axis)
                        uv[axis] = float(w * vertices[0].uv[axis] + u * vertices[1].uv[axis] + v * vertices[2].uv[axis]);
                    best = MeshHit{distance, n, triangle, {float(w), float(u), float(v)}, uv};
                }
            }
        }
        return best;
    }
} // namespace render::detail

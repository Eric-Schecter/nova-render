struct RefitCache
{
    std::weak_ptr<const PickMesh> topology;
    std::vector<uint32_t> levels, dynamicLevels;
    JointMatrix lastRoot{};
    id<MTLBuffer> order = nil;
    uint32_t root = 0;
    float materialOffset = 0;
    bool compact = false;
    glm::vec3 center{}, extent{};
};
std::vector<RefitCache> refitCache;
id<MTLComputePipelineState> refitPipeline = nil;
bool allowShadowRefit = false;

bool SupportsShadowRefit() const override { return allowShadowRefit; }

void InitializeShadowRefit()
{
#if TARGET_OS_OSX
    std::error_code error;
    allowShadowRefit = !std::getenv("NOVA_METAL_CPU_SHADOW_REFIT")
                       && [device supportsFamily:MTLGPUFamilyApple5]
                       && (settings.shaderDirectory.empty()
                           || std::filesystem::is_regular_file(settings.shaderDirectory / "shadow-refit.metallib", error));
#endif
}

// Four 48-byte nodes share a scene record. Triangles remain record-aligned.
bool CompactRefitNodes() const
{
    return TemporalRasterShadows() && !std::getenv("NOVA_METAL_WIDE_SHADOW_NODES");
}

size_t RefitRecordCount() const
{
    size_t count = 0;
    const bool compact = CompactRefitNodes();
    for (const auto& job : shadowRefits)
    {
        const auto nodes = job.topology->ShadowNodeCount();
        count += (compact ? (nodes + 3) / 4 : nodes) + job.topology->ShadowTriangleCount();
    }
    return count;
}

void EncodeShadowRefit(id<MTLCommandBuffer> command)
{
    if (shadowRefits.empty() || shadowRefits.front().topology->MapOnly())
        return;
    if (!refitPipeline)
    {
        const auto bytes = LoadShader(settings.shaderDirectory, "shadow-refit.metallib");
        NSData* data = [NSData dataWithBytes:bytes.data() length:bytes.size()];
        auto blob = dispatch_data_create(data.bytes, data.length, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
          (void)data;
        });
        NSError* error = nil;
        auto library = [device newLibraryWithData:blob error:&error];
        if (!library)
            throw metalError("Load Metal shadow refit shader", error);
        auto function = [library newFunctionWithName:@"computeMain"];
        refitPipeline = [device newComputePipelineStateWithFunction:function error:&error];
        if (!refitPipeline)
            throw metalError("Create Metal shadow refit pipeline", error);
    }

    // The CPU uploads the scene prefix only. The tail holds persistent BVHs.
    const bool compact = CompactRefitNodes();
    auto* records = static_cast<InstanceData*>(sceneInstanceBuffer.contents);
    uint32_t root = uint32_t(RasterInstances().size());
    for (size_t i = 0; i < shadowRefits.size(); ++i)
    {
        const auto& job = shadowRefits[i];
        auto& cache = refitCache[i];
        const auto nodes = job.topology->ShadowNodeCount();
        const auto triangles = uint32_t(job.topology->ShadowTriangleCount());
        const auto nodeRecords = compact ? (nodes + 3) / 4 : nodes;
        const bool rebuild = cache.compact != compact || cache.topology.lock() != job.topology || cache.root != root
                             || cache.materialOffset != job.materialOffset;
        if (rebuild)
        {
            std::vector<InstanceData> initial;
            // Choose an order once per topology. A moving light can change its
            // efficiency, but never invalidates bounds or requires a re-upload.
            PickVector localLight{};
            if (!lightCollectionActive && std::getenv("NOVA_METAL_LIGHT_FIRST_SHADOWS"))
            {
                const auto& normal = records[job.instance].normal;
                for (int axis = 0; axis < 3; ++axis)
                    for (int k = 0; k < 3; ++k)
                        localLight[axis] += normal[axis * 4 + k] * directionalLight.direction[k];
            }
            job.topology->AppendShadowRecords(initial, 0, job.materialOffset, localLight);
            cache.center = (glm::make_vec3(initial[0].baseColor) + glm::make_vec3(initial[0].material)) * .5f;
            cache.extent = glm::make_vec3(initial[0].material) - cache.center;
            if (compact)
            {
                auto* dst = reinterpret_cast<unsigned char*>(records + root);
                for (uint32_t n = 0; n < nodes; ++n, dst += 48)
                {
                    const auto& box = initial[n];
                    std::memcpy(dst, box.baseColor, 16);
                    std::memcpy(dst + 16, box.material, 16);
                    std::memcpy(dst + 32, box.uv, 16);
                }
                std::memcpy(records + root + nodeRecords, initial.data() + nodes, triangles * sizeof(InstanceData));
            }
            else
                std::memcpy(records + root, initial.data(), initial.size() * sizeof(InstanceData));
            cache.compact = compact;
            auto order = job.topology->ShadowRefitOrder(cache.levels, &cache.dynamicLevels);
            cache.order = [device newBufferWithBytes:order.data() length:order.size() * sizeof(uint32_t)
                                             options:MTLResourceStorageModeShared];
            if (!cache.order)
                throw std::runtime_error("Allocate shadow refit order failed");
            cache.topology = job.topology;
            cache.root = root;
            cache.materialOffset = job.materialOffset;
        }
        records[job.instance].uv[1] = float(root - rasterGlobals - 1);
        records[job.instance].uv[3] = compact ? -float(nodes) : float(nodes);
        auto encoder = [command computeCommandEncoder];
        [encoder setComputePipelineState:refitPipeline];
        [encoder setBuffer:skinInputs offset:0 atIndex:0];
        [encoder setBuffer:jointPalette offset:0 atIndex:1];
        [encoder setBuffer:cache.order offset:0 atIndex:2];
        [encoder setBuffer:sceneInstanceBuffer offset:0 atIndex:3];
        auto dispatch = [&](uint32_t first, uint32_t count, uint32_t skin) {
            uint32_t params[] = {root, job.firstVertex, job.paletteOffset, nodes, first, count, skin, compact ? 1u : 0u};
            [encoder setBytes:params length:sizeof(params) atIndex:4];
            [encoder dispatchThreadgroups:MTLSizeMake((count + 63) / 64, 1, 1)
                    threadsPerThreadgroup:MTLSizeMake(64, 1, 1)];
        };
        const bool remap = job.topology->HasShadowRemap();
        const auto trunk = job.topology->TrunkTriangles();
        const auto& joint = model->jointMatrices.at(job.paletteOffset);
        const bool reuse = trunk && !rebuild && cache.lastRoot == joint;
        cache.lastRoot = joint;
        dispatch(0, reuse ? triangles - trunk : triangles, remap ? 2 : 1);
        uint32_t end = triangles * (remap ? 3 : 1) + nodes;
        for (size_t level = cache.levels.size(); level-- > 0;)
        {
            end -= cache.levels[level];
            const auto count = reuse ? cache.dynamicLevels[level] : cache.levels[level];
            if (!count)
                continue;
            [encoder memoryBarrierWithScope:MTLBarrierScopeBuffers];
            dispatch(end, count, 0);
        }
        [encoder endEncoding];
        root += triangles + nodeRecords;
    }
}

// Optional directional shadow map for a single opaque animated leaf proxy.
// Hold the projection fixed in object space across refits to avoid wind shimmer.
id<MTLRenderPipelineState> canopyPipeline = nil;
id<MTLTexture> canopyMap = nil;
struct CanopyProjection
{
    glm::vec4 x{}, y{}, z{};
    glm::mat4 world{1.f};
    glm::uvec4 skin{};
    float filter = 0;
} canopy;

void EncodeCanopyMap(id<MTLCommandBuffer> command)
{
    canopy = {};
    const auto* mode = std::getenv("NOVA_METAL_CANOPY_MAP");
    if (!mode || !TemporalRasterShadows() || shadowRefits.size() != 1
        || !shadowRefits[0].topology->HasShadowRemap())
        return;
    const auto& job = shadowRefits[0];
    auto& cache = refitCache[0];
    const bool direct = job.topology->MapOnly();
    if (direct && cache.topology.lock() != job.topology)
    {
        const auto& indices = job.topology->ShadowIndices();
        const auto& vertices = job.topology->ShadowVertices();
        glm::vec3 lo(FLT_MAX), hi(-FLT_MAX);
        for (auto index : indices)
        {
            auto v = glm::make_vec3(vertices[index].position);
            lo = glm::min(lo, v);
            hi = glm::max(hi, v);
        }
        cache.center = (lo + hi) * .5f;
        cache.extent = hi - cache.center;
        cache.order = [device newBufferWithBytes:indices.data() length:indices.size() * sizeof(uint32_t)
                                         options:MTLResourceStorageModeShared];
        if (!cache.order)
            throw std::runtime_error("Allocate canopy proxy indices failed");
        cache.topology = job.topology;
    }
    const auto* records = static_cast<const InstanceData*>(sceneInstanceBuffer.contents);
    const auto world = glm::make_mat4(records[job.instance].world);
    const auto center = glm::vec3(world * glm::vec4(cache.center, 1));
    const auto extent = cache.extent;
    const float radius = glm::length(glm::vec3(world[0]) * extent.x)
                         + glm::length(glm::vec3(world[1]) * extent.y)
                         + glm::length(glm::vec3(world[2]) * extent.z);
    if (!(radius > 0))
        return;
    const auto& d = directionalLight.direction;
    const auto z = glm::normalize(glm::vec3(d[0], d[1], d[2]));
    const auto x = glm::normalize(glm::cross(z, std::abs(z.y) < .99f ? glm::vec3(0,1,0) : glm::vec3(1,0,0)));
    const auto y = glm::cross(z, x);
    auto axis = [&](glm::vec3 v) { return glm::vec4(v, -glm::dot(v, center)) / radius; };
    canopy = {axis(x), axis(y), axis(z), world, {job.firstVertex, job.paletteOffset, direct ? 1u : 0u, 0},
              direct ? 2.f : std::string_view(mode) == "pcss" ? 1.f : 0.f};
    if (direct)
        static_cast<InstanceData*>(sceneInstanceBuffer.contents)[rasterGlobals].world[15] += 32.f;
    if (!canopyPipeline)
    {
        canopyPipeline = AAPipeline("canopy-map.metallib", 1);
        auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR16Float
                                                                      width:1024 height:1024 mipmapped:NO];
        desc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
        desc.storageMode = MTLStorageModePrivate;
        canopyMap = [device newTextureWithDescriptor:desc];
        if (!canopyMap)
            throw std::runtime_error("Cannot allocate canopy shadow map");
    }
    auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
    auto color = pass.colorAttachments[0];
    color.texture = canopyMap;
    color.loadAction = MTLLoadActionClear;
    color.clearColor = MTLClearColorMake(-100, 0, 0, 0);
    color.storeAction = MTLStoreActionStore;
    auto encoder = [command renderCommandEncoderWithDescriptor:pass];
    [encoder setRenderPipelineState:canopyPipeline];
    [encoder setVertexBytes:&canopy length:sizeof(glm::vec4) * 8 atIndex:0];
    [encoder setVertexBuffer:skinInputs offset:0 atIndex:2];
    [encoder setVertexBuffer:jointPalette offset:0 atIndex:3];
    if (direct)
    {
        [encoder setVertexBuffer:sceneInstanceBuffer offset:0 atIndex:1];
        [encoder drawIndexedPrimitives:MTLPrimitiveTypeTriangle indexCount:job.topology->ShadowIndices().size()
                            indexType:MTLIndexTypeUInt32 indexBuffer:cache.order indexBufferOffset:0];
        [encoder endEncoding];
        return;
    }
    auto nodes = job.topology->ShadowNodeCount();
    size_t first = cache.root + (cache.compact ? (nodes + 3) / 4 : nodes);
    [encoder setVertexBuffer:sceneInstanceBuffer offset:first * sizeof(InstanceData) atIndex:1];
    [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:job.topology->ShadowTriangleCount() * 3];
    [encoder endEncoding];
}

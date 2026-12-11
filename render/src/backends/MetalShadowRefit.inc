struct RefitCache
{
    std::weak_ptr<const PickMesh> topology;
    std::vector<uint32_t> levels, dynamicLevels;
    JointMatrix lastRoot{};
    id<MTLBuffer> order = nil;
    uint32_t root = 0;
    float materialOffset = 0;
    bool compact = false;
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
    if (shadowRefits.empty())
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

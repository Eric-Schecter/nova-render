struct RefitCache
{
    std::weak_ptr<const PickMesh> topology;
    std::vector<uint32_t> levels, dynamicLevels;
    JointMatrix lastRoot{};
    id<MTLBuffer> order = nil;
    uint32_t root = 0;
    float materialOffset = 0;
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

size_t RefitRecordCount() const
{
    size_t count = 0;
    for (const auto& job : shadowRefits)
        count += job.topology->ShadowNodeCount() + job.topology->ShadowTriangleCount();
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
    auto* records = static_cast<InstanceData*>(sceneInstanceBuffer.contents);
    uint32_t root = uint32_t(RasterInstances().size());
    for (size_t i = 0; i < shadowRefits.size(); ++i)
    {
        const auto& job = shadowRefits[i];
        auto& cache = refitCache[i];
        const auto nodes = job.topology->ShadowNodeCount();
        const auto triangles = uint32_t(job.topology->ShadowTriangleCount());
        const bool rebuild = cache.topology.lock() != job.topology || cache.root != root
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
            std::memcpy(records + root, initial.data(), initial.size() * sizeof(InstanceData));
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
        records[job.instance].uv[3] = float(nodes);
        auto encoder = [command computeCommandEncoder];
        [encoder setComputePipelineState:refitPipeline];
        [encoder setBuffer:skinInputs offset:0 atIndex:0];
        [encoder setBuffer:jointPalette offset:0 atIndex:1];
        [encoder setBuffer:cache.order offset:0 atIndex:2];
        [encoder setBuffer:sceneInstanceBuffer offset:0 atIndex:3];
        auto dispatch = [&](uint32_t first, uint32_t count, uint32_t skin) {
            uint32_t params[] = {root, job.firstVertex, job.paletteOffset, nodes, first, count, skin, 0};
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
        root += triangles + nodes;
    }
}

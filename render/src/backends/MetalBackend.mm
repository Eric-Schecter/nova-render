#include "../Backend.hpp"
#include "../InstanceCull.hpp"
#include "../ShaderData.hpp"
#include "render/KTX2.hpp"
#ifdef NOVA_HAS_UI
#include <imgui_impl_metal.h>
#endif
#include <SDL3/SDL_metal.h>
#include <SDL3/SDL_error.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

namespace render::detail
{
    static std::runtime_error metalError(const char* operation, NSError* error)
    {
        return std::runtime_error(
          std::string(operation) + ": "
          + (error ? error.localizedDescription.UTF8String : "Metal resource unavailable"));
    }
    class MetalBackend final : public Backend
    {
      public:
        ~MetalBackend() override
        {
            @autoreleasepool
            {
                if (lastCommand)
                    [lastCommand waitUntilCompleted];
#ifdef NOVA_HAS_UI
                if (uiRenderer)
                {
                    parameterPanel->Activate();
                    ImGui_ImplMetal_Shutdown();
                }
#endif
                if (metalView)
                    SDL_Metal_DestroyView(metalView);
            }
        }
        void Initialize(PresentationWindow window, const RendererConfig& config)
        {
            @autoreleasepool
            {
                settings = config;
                device   = MTLCreateSystemDefaultDevice();
                if (!device)
                    throw std::runtime_error("No Metal device available");
#if TARGET_OS_OSX
                supportsIndexedMaterials = device.argumentBuffersSupport == MTLArgumentBuffersTier2
                    && !std::getenv("NOVA_METAL_FORCE_ATLAS");
                if (supportsIndexedMaterials && !settings.shaderDirectory.empty())
                    for (const auto* name : {"model-indexed.metallib", "model-gbuffer-indexed.metallib"})
                    {
                        std::error_code error;
                        supportsIndexedMaterials &= std::filesystem::is_regular_file(settings.shaderDirectory / name, error);
                    }
#endif
                InitializeIndirect();
                InitializeShadowRefit();
                queue = [device newCommandQueue];
                if (!queue)
                    throw std::runtime_error("Create Metal queue failed");
                metalView = SDL_Metal_CreateView(window.sdl);
                if (!metalView)
                    throw std::runtime_error(SDL_GetError());
                layer = (__bridge CAMetalLayer*)SDL_Metal_GetLayer(metalView);
                if (!layer)
                    throw std::runtime_error("SDL Metal view has no CAMetalLayer");
                layer.device          = device;
                layer.pixelFormat     = MTLPixelFormatBGRA8Unorm_sRGB;
                layer.framebufferOnly = YES;
                layer.opaque          = YES;
#if TARGET_OS_OSX
                benchmarkOffscreen = std::getenv("NOVA_METAL_BENCH_OFFSCREEN") != nullptr;
#endif
                const auto      bytes    = LoadShader(config.shaderDirectory, "triangle.metallib");
                NSData*         data     = [NSData dataWithBytes:bytes.data() length:bytes.size()];
                dispatch_data_t shaderData =
                  dispatch_data_create(data.bytes, data.length, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                    (void)data;
                  });
                NSError*       error   = nil;
                id<MTLLibrary> library = [device newLibraryWithData:shaderData error:&error];
                if (!library)
                    throw metalError("Load triangle.metallib", error);
                MTLRenderPipelineDescriptor* desc    = [MTLRenderPipelineDescriptor new];
                desc.vertexFunction                  = [library newFunctionWithName:@"vertexMain"];
                desc.fragmentFunction                = [library newFunctionWithName:@"fragmentMain"];
                desc.colorAttachments[0].pixelFormat = layer.pixelFormat;
                pipeline                             = [device newRenderPipelineStateWithDescriptor:desc error:&error];
                if (!pipeline)
                    throw metalError("Create Metal pipeline", error);
                std::cout << "GPU: " << device.name.UTF8String << '\n';
                std::cout << "Metal command errors are counted; API validation is controlled by MTL_DEBUG_LAYER.\n";
            }
        }
        void Resize(uint32_t newWidth, uint32_t newHeight) override
        {
            if (width == newWidth && height == newHeight)
                return;
            width   = newWidth;
            height  = newHeight;
            resized = true;
        }
        FrameResult DrawFrame() override
        {
            if (!width || !height)
                return FrameResult::Skipped;
            const auto earlyViewport = SceneViewport(width, height);
            if (!earlyViewport.width || !earlyViewport.height)
                return FrameResult::Skipped;
            @autoreleasepool
            {
                WaitIdle(); // One frame in flight, matching the other backends.
                if (resized)
                {
                    layer.drawableSize  = CGSizeMake(width, height);
                    resized             = false;
                    std::cout << "Metal drawable: " << width << 'x' << height << '\n';
                }
                if (model && (gpuEnvironment != environment || (gpuModel != model && !pendingIndexedMaterials)
                              || (mode != RenderMode::Raster && (materialAtlasStale || pendingIndexedMaterials))))
                    UploadModel();
                else if (pendingIndexedMaterials)
                    UploadChangedIndexedTextures();
                if (model && canopyIndexPending && std::getenv("NOVA_METAL_LEAF_PROXY"))
                {
                    canopyIndexPending = false;
                    BuildCanopyIndices();
                }
                if (model && (!depth || depth.width != width || depth.height != height))
                {
                    MTLTextureDescriptor* desc =
                      [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatDepth32Float
                                                                         width:width
                                                                        height:height
                                                                     mipmapped:NO];
                    desc.storageMode = MTLStorageModePrivate;
                    desc.usage       = MTLTextureUsageRenderTarget;
                    depth            = [device newTextureWithDescriptor:desc];
                    if (!depth)
                        throw std::runtime_error("Create model depth texture failed");
                }
                id<CAMetalDrawable> drawable = nil;
                if (benchmarkOffscreen)
                {
                    if (!benchmarkTarget || benchmarkTarget.width != width || benchmarkTarget.height != height)
                    {
                        auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:layer.pixelFormat
                                                                                     width:width height:height mipmapped:NO];
                        desc.storageMode = MTLStorageModePrivate;
                        desc.usage = MTLTextureUsageRenderTarget;
                        benchmarkTarget = [device newTextureWithDescriptor:desc];
                        if (!benchmarkTarget)
                            throw std::runtime_error("Create offscreen Metal benchmark target failed");
                    }
                }
                else
                {
                    drawable = [layer nextDrawable];
                    if (!drawable)
                        return FrameResult::Skipped;
                }
                id<MTLCommandBuffer> command = [queue commandBuffer];
                if (!command)
                    throw std::runtime_error("Create Metal command buffer failed");
                MTLRenderPassDescriptor* pass        = [MTLRenderPassDescriptor renderPassDescriptor];
                pass.colorAttachments[0].texture     = drawable ? drawable.texture : benchmarkTarget;
                pass.colorAttachments[0].loadAction  = MTLLoadActionClear;
                pass.colorAttachments[0].storeAction = MTLStoreActionStore;
                pass.colorAttachments[0].clearColor  = MTLClearColorMake(0.025, 0.035, 0.055, 1.0);
                if (model)
                {
                    pass.depthAttachment.texture     = depth;
                    pass.depthAttachment.loadAction  = MTLLoadActionClear;
                    pass.depthAttachment.storeAction = MTLStoreActionDontCare;
                    pass.depthAttachment.clearDepth  = 1.0;
                }
#ifdef NOVA_HAS_UI
                if (panelEnabled)
                {
                    parameterPanel->Activate();
                    if (!uiRenderer)
                    {
                        if (!ImGui_ImplMetal_Init(device))
                            throw std::runtime_error("Initialize Metal UI failed");
                        uiRenderer = true;
                    }
                    parameterPanel->SetSRGBOutput(true);
                    ImGui_ImplMetal_NewFrame(pass);
                    DrawParameterPanel();
                }
#endif
                if (model && !model->skinInputs.empty())
                    std::memcpy(
                      jointPalette.contents,
                      model->jointMatrices.data(),
                      model->jointMatrices.size() * sizeof(JointMatrix));
                const auto clear                    = ClearColorForTarget(true);
                pass.colorAttachments[0].clearColor = MTLClearColorMake(clear[0], clear[1], clear[2], clear[3]);
                PrepareIndirect();
                const size_t compactCount = frameCulled ? scene.instances.size() : 0;
                const size_t instanceBytes =
                  std::max(size_t(192), (RasterInstances().size() + compactCount + RefitRecordCount()) * sizeof(InstanceData));
                if (!sceneInstanceBuffer || sceneInstanceBuffer.length < instanceBytes)
                {
                    refitCache.clear();
                    sceneInstanceBuffer = [device newBufferWithLength:instanceBytes
                                                              options:MTLResourceStorageModeShared];
                }
                refitCache.resize(shadowRefits.size());
                if (!sceneInstanceBuffer)
                    throw std::runtime_error("Allocate Metal scene instance buffer failed");
                if (!RasterInstances().empty())
                    std::memcpy(
                      sceneInstanceBuffer.contents,
                      RasterInstances().data(),
                      RasterInstances().size() * sizeof(InstanceData));
                const auto rectangle  = SceneViewport(width, height);
                const auto sceneWidth = rectangle.width, sceneHeight = rectangle.height;
                if (!sceneWidth || !sceneHeight)
                    return FrameResult::Skipped;
                const auto* path     = DrawPathFrame(sceneWidth, sceneHeight, true);
                const bool  gpuFrame = path && path->pixels.empty() && rasterAA.lastGPUFrame;
                if (path && !gpuFrame)
                    UploadPathImage(*path);
                SceneUniforms uniforms{};
                if (model)
                {
                    uniforms = MakeSceneUniforms(
                      *model, GetViewCamera(), float(sceneWidth) / sceneHeight,
                      lighting, directionalLight, environment.get(), environmentSettings);
                    uniforms.skyParams[2] = gpuFrame ? 2.f : path ? 1.f : 0.f;
                    uniforms.lightDirection[3] = MaterialMode();
                    ApplyRasterSettings(uniforms);
                }
                const bool measure = drawCounters && !path && scene.active;
                const auto recordStart = measure ? DrawClock::now() : DrawClock::time_point{};
                if (measure)
                    PrepareDrawSamples(pass);
                if (!path)
                {
                    EncodeShadowRefit(command);
                    EncodeInstanceCull(command, uniforms, measure);
                }
                id<MTLRenderCommandEncoder> encoder = [command renderCommandEncoderWithDescriptor:pass];
                if (!encoder)
                    throw std::runtime_error("Create Metal render encoder failed");
                [encoder setRenderPipelineState:model ? modelPipeline : pipeline];
                [encoder setFrontFacingWinding:MTLWindingCounterClockwise];
                [encoder setViewport:MTLViewport{
                                       double(rectangle.x),
                                       double(rectangle.y),
                                       double(sceneWidth),
                                       double(sceneHeight),
                                       0,
                                       1}];
                [encoder setScissorRect:MTLScissorRect{rectangle.x, rectangle.y, sceneWidth, sceneHeight}];
                [encoder setCullMode:MTLCullModeNone];
                if (model)
                {
                    [encoder setVertexBuffer:sceneInstanceBuffer offset:0 atIndex:14];
                    [encoder setFragmentBuffer:sceneInstanceBuffer offset:0 atIndex:14];
                    [encoder setVertexBytes:&uniforms length:sizeof(uniforms) atIndex:0];
                    [encoder setFragmentBytes:&uniforms length:sizeof(uniforms) atIndex:0];
                    [encoder setVertexBuffer:vertices offset:0 atIndex:1];
                    [encoder setVertexBuffer:skinInputs offset:0 atIndex:11];
                    [encoder setVertexBuffer:jointPalette offset:0 atIndex:12];
                    for (NSUInteger i = 0; i < modelTextures.size(); ++i)
                        [encoder setFragmentTexture:modelTextures[i] atIndex:(i < 5 ? 2 + i : 28 + i - 5)];
                    [encoder setFragmentSamplerState:modelSampler atIndex:7];
                    [encoder setFragmentTexture:environmentTexture atIndex:8];
                    [encoder setFragmentTexture:backgroundTexture atIndex:9];
                    [encoder setFragmentTexture:gpuFrame ? (__bridge id<MTLTexture>)rasterAA.device->GPUOutput()
                                                : path   ? pathDisplay
                                                         : modelTextures[0]
                                        atIndex:10];
                    if ((environment && environmentSettings.showBackground) || path)
                    {
                        [encoder setRenderPipelineState:skyPipeline];
                        [encoder setDepthStencilState:skyDepthState];
                        [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
                    }
                    [encoder setRenderPipelineState:UsesIndexedMaterials() ? indexedModelPipeline : modelPipeline];
                    if (!path && UsesIndexedMaterials())
                        BindIndexedTextures(encoder);
                    [encoder setDepthStencilState:depthState];
                    if (!path && scene.active)
                    {
                        if (frameIndirect)
                            BindIndirectModel(encoder, uniforms, false);
                        DrawScene(encoder, AAPass{});
                    }
                    else if (!path && !model->vertices.empty())
                        [encoder drawPrimitives:MTLPrimitiveTypeTriangle
                                    vertexStart:0
                                    vertexCount:model->vertices.size()];
                }
                else
                    [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
#ifdef NOVA_HAS_UI
                if (panelEnabled)
                    ImGui_ImplMetal_RenderDrawData(ImGui::GetDrawData(), command, encoder);
#endif
                [encoder endEncoding];
                if (drawable)
                    [command presentDrawable:drawable];
                const auto submitStart = measure ? DrawClock::now() : DrawClock::time_point{};
                [command commit];
                if (measure)
                {
                    const auto submitted = DrawClock::now();
                    recordMs = std::chrono::duration<double, std::milli>(submitStart - recordStart).count();
                    submitMs = std::chrono::duration<double, std::milli>(submitted - submitStart).count();
                }
                drawMetricsPending = measure;
                lastCommand = command;
                return FrameResult::Rendered;
            }
        }
        void WaitIdle() override
        {
            if (!lastCommand)
                return;
            [lastCommand waitUntilCompleted];
            if (lastCommand.status == MTLCommandBufferStatusError)
            {
                ++errors;
                NSError* error = lastCommand.error;
                lastCommand    = nil;
                throw metalError("Execute Metal command buffer", error);
            }
            ReportDrawSamples();
            lastCommand = nil;
        }
        uint32_t ValidationErrorCount() const override { return errors; }

      private:
#include "MetalInstanceCull.inc"
#include "MetalShadowRefit.inc"
#ifdef NOVA_HAS_UI
        bool uiRenderer = false;
#endif
        RendererConfig                         settings;
        id<MTLBuffer>                          skinInputs, jointPalette;
        std::shared_ptr<const ModelData>       gpuModel;
        std::shared_ptr<const EnvironmentData> gpuEnvironment;
        id<MTLRenderPipelineState> aaModel[2], aaSky[2], aaTrianglePipeline[2], aaMotion, aaSkyMotion, aaGBuffer,
          aaDeferred, aaOit, aaHybridShadow, aaCompactShadow, aaHybridReflection, aaHybridAO, aaProbeReflection, aaDeferredHalf;
        id<MTLComputePipelineState> probeUpdatePipeline, probeSharedUpdatePipeline;
        id<MTLRenderPipelineState>  probeDeferredPipeline, probeDeferredHalf;
        id<MTLBuffer>               probeCurrent, probePrevious;
        bool                        probeFrame = false;
        void                        EncodeProbeUpdate(id<MTLCommandBuffer> command)
        {
            bool reset;
            probeFrame = PrepareProbes(reset);
            if (!probeFrame)
                return;
            auto& pipeline = UsesSharedProbeRays() ? probeSharedUpdatePipeline : probeUpdatePipeline;
            if (!pipeline)
            {
                const auto bytes = LoadShader(settings.shaderDirectory,
                  UsesSharedProbeRays() ? "model-probe-update-shared.metallib" : "model-probe-update.metallib");
                auto       blob  = dispatch_data_create(
                  bytes.data(),
                  bytes.size(),
                  dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0),
                  DISPATCH_DATA_DESTRUCTOR_DEFAULT);
                NSError* error   = nil;
                auto     library = [device newLibraryWithData:blob error:&error];
                if (!library)
                    throw metalError("Load probe update shader", error);
                pipeline = [device newComputePipelineStateWithFunction:[library newFunctionWithName:@"computeMain"]
                                                                  error:&error];
                if (!pipeline)
                    throw metalError("Create probe update pipeline", error);
            }
            if (!probeCurrent)
            {
                probeCurrent  = [device newBufferWithLength:ProbeCount * ProbeAllocationBytes
                                                   options:MTLResourceStorageModePrivate];
                probePrevious = [device newBufferWithLength:ProbeCount * ProbeAllocationBytes
                                                    options:MTLResourceStorageModePrivate];
                reset         = true;
            }
            auto blit = [command blitCommandEncoder];
            if (reset)
                [blit fillBuffer:probeCurrent range:NSMakeRange(0, ProbeCount * ProbeAllocationBytes) value:0];
            const bool feedback = hybrid.probeSkyLighting && hybrid.probeMultiBounce && bool(environment);
            const auto offset   = feedback ? 0 : probeConfig.dimensionsFirst[3] * ProbeStride();
            const auto bytes    = (feedback ? ProbeCount : probeConfig.count) * ProbeStride();
            [blit copyFromBuffer:probeCurrent
                    sourceOffset:offset
                        toBuffer:probePrevious
               destinationOffset:offset
                            size:bytes];
            [blit endEncoding];
            auto encoder = [command computeCommandEncoder];
            [encoder setComputePipelineState:pipeline];
            [encoder setBytes:&rasterAA.current length:sizeof(SceneUniforms) atIndex:0];
            [encoder setBuffer:sceneInstanceBuffer offset:0 atIndex:14];
            [encoder setBytes:&probeConfig length:sizeof(probeConfig) atIndex:25];
            [encoder setBuffer:probePrevious offset:0 atIndex:26];
            [encoder setBuffer:probeCurrent offset:0 atIndex:27];
            for (NSUInteger i = 0; i < modelTextures.size(); ++i)
                [encoder setTexture:modelTextures[i] atIndex:(i < 5 ? 2 + i : 28 + i - 5)];
            [encoder setTexture:environmentTexture atIndex:8];
            [encoder setSamplerState:modelSampler atIndex:7];
            const auto groups = UsesSharedProbeRays() ? probeConfig.count : (probeConfig.count * 6 + 31) / 32;
            [encoder dispatchThreadgroups:MTLSizeMake(groups, 1, 1)
                    threadsPerThreadgroup:MTLSizeMake(UsesSharedProbeRays() ? 96 : 32, 1, 1)];
            [encoder endEncoding];
        }
        bool SupportsSparseShadowFallback() const override { return true; }
        id<MTLComputePipelineState> shadowClassify, shadowTrace;
        id<MTLBuffer> shadowWork;
        bool EncodeSparseShadows(id<MTLCommandBuffer> command, uint32_t width, uint32_t height,
                                 const std::array<void*, 7>& views)
        {
            const size_t bytes = sizeof(uint32_t) * (4 + size_t(width) * height);
            if (bytes > device.maxBufferLength)
                return false;
            auto pipeline = [&](const char* file) {
                const auto data = LoadShader(settings.shaderDirectory, file);
                auto blob = dispatch_data_create(data.data(), data.size(),
                                                 dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0),
                                                 DISPATCH_DATA_DESTRUCTOR_DEFAULT);
                NSError* error = nil;
                auto library = [device newLibraryWithData:blob error:&error];
                if (!library)
                    throw metalError("Load sparse shadow shader", error);
                auto result = [device newComputePipelineStateWithFunction:[library newFunctionWithName:@"computeMain"]
                                                                    error:&error];
                if (!result)
                    throw metalError("Create sparse shadow pipeline", error);
                return result;
            };
            if (!shadowClassify)
                shadowClassify = pipeline("model-shadow-classify.metallib");
            if (!shadowTrace)
                shadowTrace = pipeline("model-shadow-trace.metallib");
            if (!shadowWork || shadowWork.length != bytes)
                shadowWork = [device newBufferWithLength:bytes options:MTLResourceStorageModePrivate];
            if (!shadowWork)
                return false;
            auto clear = [command blitCommandEncoder];
            [clear fillBuffer:shadowWork range:NSMakeRange(0, 16) value:0];
            [clear endEncoding];
            auto bind = [&](id<MTLComputeCommandEncoder> encoder) {
                [encoder setBuffer:shadowWork offset:0 atIndex:20];
                for (NSUInteger i = 0; i < 7; ++i)
                    [encoder setTexture:(__bridge id<MTLTexture>)views[i] atIndex:17 + i + (i >= 3 ? 1 : 0)];
            };
            auto classify = [command computeCommandEncoder];
            [classify setComputePipelineState:shadowClassify];
            bind(classify);
            [classify dispatchThreadgroups:MTLSizeMake((width + 7) / 8, (height + 7) / 8, 1)
                     threadsPerThreadgroup:MTLSizeMake(8, 8, 1)];
            [classify endEncoding];
            auto trace = [command computeCommandEncoder];
            [trace setComputePipelineState:shadowTrace];
            bind(trace);
            [trace setBytes:&rasterAA.current length:sizeof(SceneUniforms) atIndex:0];
            [trace setBuffer:sceneInstanceBuffer offset:0 atIndex:14];
            [trace setTexture:modelTextures[0] atIndex:2];
            [trace setSamplerState:modelSampler atIndex:7];
            [trace dispatchThreadgroupsWithIndirectBuffer:shadowWork indirectBufferOffset:0
                                    threadsPerThreadgroup:MTLSizeMake(64, 1, 1)];
            [trace endEncoding];
            return true;
        }
        id<MTLDepthStencilState>   oitDepthState;
        id<MTLBuffer>              aaPreviousPalette;
        id<MTLRenderPipelineState> AAPipeline(const char* file, uint32_t samples)
        {
            const auto bytes = LoadShader(settings.shaderDirectory, file);
            NSData*    data  = [NSData dataWithBytes:bytes.data() length:bytes.size()];
            auto       blob =
              dispatch_data_create(data.bytes, data.length, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                (void)data;
              });
            NSError* error   = nil;
            auto     library = [device newLibraryWithData:blob error:&error];
            if (!library)
                throw metalError("Load raster AA shader", error);
            auto desc                            = [MTLRenderPipelineDescriptor new];
            desc.vertexFunction                  = [library newFunctionWithName:@"vertexMain"];
            desc.fragmentFunction                = [library newFunctionWithName:@"fragmentMain"];
            desc.colorAttachments[0].pixelFormat = MTLPixelFormatRGBA16Float;
            const bool gbuffer = std::string_view(file) == "model-gbuffer.metallib"
                              || std::string_view(file) == "model-gbuffer-indexed.metallib";
            if (gbuffer || (std::string_view(file) == "model-hybrid-shadow.metallib" || std::string_view(file) == "model-hybrid-shadow-compact.metallib"))
                for (int i = 1; i < 4; i++)
                    desc.colorAttachments[i].pixelFormat = MTLPixelFormatRGBA16Float;
            if (gbuffer)
                for (int i = 4; i < 7; i++)
                    desc.colorAttachments[i].pixelFormat = MTLPixelFormatRGBA16Float;
            if (std::string(file) == "model-oit.metallib")
            {
                desc.colorAttachments[1].pixelFormat = MTLPixelFormatRGBA16Float;
                for (int i = 0; i < 2; i++)
                {
                    auto a                 = desc.colorAttachments[i];
                    a.blendingEnabled      = YES;
                    a.sourceRGBBlendFactor = a.sourceAlphaBlendFactor = i == 0 ? MTLBlendFactorOne : MTLBlendFactorZero;
                    a.destinationRGBBlendFactor                       = a.destinationAlphaBlendFactor =
                      i == 0 ? MTLBlendFactorOne : MTLBlendFactorOneMinusSourceAlpha;
                }
            }
            if (std::string_view(file) != "model-hybrid-reflection.metallib"
                && std::string_view(file) != "model-probe-reflection.metallib"
                && std::string_view(file) != "model-hybrid-ao.metallib"
                && std::string_view(file) != "model-hybrid-shadow-compact.metallib")
                desc.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
            if (std::string_view(file) == "canopy-map.metallib")
            {
                desc.depthAttachmentPixelFormat = MTLPixelFormatInvalid;
                auto color = desc.colorAttachments[0];
                color.pixelFormat = MTLPixelFormatR16Float;
                color.blendingEnabled = YES;
                color.rgbBlendOperation = MTLBlendOperationMax;
                color.sourceRGBBlendFactor = color.destinationRGBBlendFactor = MTLBlendFactorOne;
            }
            desc.sampleCount                = samples;
            auto pipeline                   = [device newRenderPipelineStateWithDescriptor:desc error:&error];
            if (!pipeline)
                throw metalError("Create raster AA pipeline", error);
            return pipeline;
        }
        void CreateRasterAADevice() override
        {
            auto d                 = [MTLDepthStencilDescriptor new];
            d.depthCompareFunction = MTLCompareFunctionLessEqual;
            d.depthWriteEnabled    = NO;
            oitDepthState          = [device newDepthStencilStateWithDescriptor:d];
            AAExternalScene external;
            external.device      = (__bridge void*)device;
            external.bindGBuffer = [](void* encoder, const std::array<void*, 12>& views, int) {
                auto e = (__bridge id<MTLRenderCommandEncoder>)encoder;
                for (size_t i = 0; i < views.size(); i++)
                    [e setFragmentTexture:(__bridge id<MTLTexture>)views[i] atIndex:(i < 8 ? 17 + i : 31 + i - 8)];
            };
            external.beforeScene = [this](void* command) {
                const auto buffer = (__bridge id<MTLCommandBuffer>)command;
                EncodeShadowRefit(buffer);
                EncodeCanopyMap(buffer);
                EncodeInstanceCull(buffer, rasterAA.current);
                EncodeProbeUpdate(buffer);
            };
            external.sparseShadows = [this](void* command, uint32_t width, uint32_t height,
                                            const std::array<void*, 7>& views) {
                return EncodeSparseShadows((__bridge id<MTLCommandBuffer>)command, width, height, views);
            };
            external.draw        = [this](const AAPass& pass, void* encoder, void*) {
                id<MTLRenderCommandEncoder> e      = (__bridge id<MTLRenderCommandEncoder>)encoder;
                const int                   sample = pass.multisampled ? 1 : 0;
                if (aaTriangle)
                {
                    if (!aaTrianglePipeline[sample])
                        aaTrianglePipeline[sample] = AAPipeline("triangle.metallib", sample ? 4 : 1);
                    [e setRenderPipelineState:aaTrianglePipeline[sample]];
                    [e drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
                    return;
                }
                const auto& current  = rasterAA.current;
                const auto& previous = rasterAA.frames ? rasterAA.previous : current;
                const auto& joints   = rasterAA.frames ? rasterAA.previousJoints : model->jointMatrices;
                size_t      bytes    = std::max(size_t(64), joints.size() * sizeof(JointMatrix));
                if (!aaPreviousPalette || aaPreviousPalette.length < bytes)
                    aaPreviousPalette = [device newBufferWithLength:bytes options:MTLResourceStorageModeShared];
                if (!joints.empty())
                    std::memcpy(aaPreviousPalette.contents, joints.data(), joints.size() * sizeof(JointMatrix));
                [e setVertexBytes:&current length:sizeof(current) atIndex:0];
                [e setFragmentBytes:&current length:sizeof(current) atIndex:0];
                [e setVertexBytes:&previous length:sizeof(previous) atIndex:15];
                [e setFragmentBytes:&previous length:sizeof(previous) atIndex:15];
                [e setVertexBuffer:vertices offset:0 atIndex:1];
                [e setVertexBuffer:skinInputs offset:0 atIndex:11];
                [e setVertexBuffer:jointPalette offset:0 atIndex:12];
                [e setVertexBuffer:aaPreviousPalette offset:0 atIndex:16];
                [e setVertexBuffer:sceneInstanceBuffer offset:0 atIndex:14];
                [e setFragmentBuffer:sceneInstanceBuffer offset:0 atIndex:14];
                for (NSUInteger i = 0; i < modelTextures.size(); i++)
                    [e setFragmentTexture:modelTextures[i] atIndex:(i < 5 ? 2 + i : 28 + i - 5)];
                [e setFragmentTexture:environmentTexture atIndex:8];
                [e setFragmentTexture:backgroundTexture atIndex:9];
                [e setFragmentSamplerState:modelSampler atIndex:7];
                if (pass.program == -5 || pass.program == -7 || pass.program == -8 || pass.program == -9 || pass.program == -11)
                {
                    const bool probeReflection = pass.program == -8 && probeFrame && environment
                                                 && hybrid.probeSkyLighting
                                                 && (hybrid.probeReflectionLighting || hybrid.probeRoughReflections);
                    const bool probes = (pass.program == -5 && probeFrame) || probeReflection;
                    const bool half = pass.program == -5 && pass.sources[9] != AADummy;
                    auto&      active = probeReflection      ? aaProbeReflection
                                        : pass.program == -9 ? aaHybridAO
                                   : pass.program == -8 ? aaHybridReflection
                                        : pass.program == -11 ? aaCompactShadow
                                        : pass.program == -7 ? aaHybridShadow
                                        : probes && half     ? probeDeferredHalf
                                        : probes             ? probeDeferredPipeline
                                        : half               ? aaDeferredHalf
                                                             : aaDeferred;
                    if (!active)
                        active = AAPipeline(
                          probeReflection      ? "model-probe-reflection.metallib"
                          : pass.program == -9 ? "model-hybrid-ao.metallib"
                          : pass.program == -8 ? "model-hybrid-reflection.metallib"
                          : pass.program == -11 ? "model-hybrid-shadow-compact.metallib"
                          : pass.program == -7 ? "model-hybrid-shadow.metallib"
                          : probes && half     ? "model-probe-deferred-half.metallib"
                          : probes             ? "model-probe-deferred.metallib"
                          : half               ? "model-deferred-half.metallib"
                                               : "model-deferred.metallib",
                          1);
                    if (probes)
                    {
                        [e setFragmentBytes:&probeConfig length:sizeof(probeConfig) atIndex:25];
                        [e setFragmentBuffer:probeCurrent offset:0 atIndex:26];
                    }
                    if (pass.program == -11)
                    {
                        const glm::vec4 projection[] = {canopy.x, canopy.y, canopy.z, glm::vec4(canopy.filter)};
                        [e setFragmentBytes:projection length:sizeof(projection) atIndex:26];
                        [e setFragmentTexture:(canopyMap ? canopyMap : modelTextures[0]) atIndex:10];
                    }
                    [e setRenderPipelineState:active];
                    [e setDepthStencilState:pass.program == -11 ? nil : skyDepthState];
                    [e drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
                    return;
                }
                const bool oit     = pass.program == -6;
                const bool gbuffer = pass.program == -4;
                const bool motion  = pass.program == -2;
                if (!gbuffer && !oit && environment && environmentSettings.showBackground)
                {
                    if (motion)
                    {
                        if (!aaSkyMotion)
                            aaSkyMotion = AAPipeline("sky-motion.metallib", 1);
                        [e setRenderPipelineState:aaSkyMotion];
                    }
                    else
                    {
                        if (!aaSky[sample])
                            aaSky[sample] = AAPipeline("skybox.metallib", sample ? 4 : 1);
                        [e setRenderPipelineState:aaSky[sample]];
                    }
                    [e setDepthStencilState:skyDepthState];
                    [e drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
                }
                if (!model->vertices.empty())
                {
                    if (oit)
                    {
                        if (!aaOit)
                            aaOit = AAPipeline("model-oit.metallib", 1);
                        [e setRenderPipelineState:aaOit];
                    }
                    else if (gbuffer && UsesIndexedMaterials())
                    {
                        if (!aaIndexedGBuffer)
                            aaIndexedGBuffer = AAPipeline("model-gbuffer-indexed.metallib", 1);
                        [e setRenderPipelineState:aaIndexedGBuffer];
                        BindIndexedTextures(e);
                    }
                    else if (gbuffer)
                    {
                        if (!aaGBuffer)
                            aaGBuffer = AAPipeline("model-gbuffer.metallib", 1);
                        [e setRenderPipelineState:aaGBuffer];
                    }
                    else if (motion)
                    {
                        if (!aaMotion)
                            aaMotion = AAPipeline("model-motion.metallib", 1);
                        [e setRenderPipelineState:aaMotion];
                    }
                    else if (UsesIndexedMaterials())
                    {
                        if (!aaIndexedModel[sample])
                            aaIndexedModel[sample] = AAPipeline("model-indexed.metallib", sample ? 4 : 1);
                        [e setRenderPipelineState:aaIndexedModel[sample]];
                        BindIndexedTextures(e);
                    }
                    else
                    {
                        if (!aaModel[sample])
                            aaModel[sample] = AAPipeline("model.metallib", sample ? 4 : 1);
                        [e setRenderPipelineState:aaModel[sample]];
                    }
                    [e setDepthStencilState:oit ? oitDepthState : depthState];
                    if (scene.active)
                    {
                        if (frameIndirect && !pass.outlineGroup)
                            BindIndirectModel(e, current, true);
                        DrawScene(e, pass);
                    }
                    else
                        [e drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:model->vertices.size()];
                }
            };
            rasterAA.device = CreateMetalAA(settings, external);
        }
        id<MTLTexture>                environmentTexture, backgroundTexture, pathDisplay;
        id<MTLRenderPipelineState>    skyPipeline;
        id<MTLDepthStencilState>      skyDepthState;
        id<MTLBuffer>                 vertices;
        id<MTLBuffer>                 sceneInstanceBuffer;
        id<MTLRenderPipelineState>    modelPipeline;
        id<MTLDepthStencilState>      depthState;
        id<MTLTexture>                depth;
        std::array<id<MTLTexture>, 8> modelTextures{};
        id<MTLSamplerState>           modelSampler;
        void                          UploadPathImage(const ModelImage& image)
        {
            if (!pathDisplay || pathDisplay.width != image.width || pathDisplay.height != image.height)
            {
                auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm_sRGB
                                                                               width:image.width
                                                                              height:image.height
                                                                           mipmapped:NO];
                desc.storageMode = MTLStorageModeShared;
                desc.usage       = MTLTextureUsageShaderRead;
                pathDisplay      = [device newTextureWithDescriptor:desc];
                if (!pathDisplay)
                    throw std::runtime_error("Metal path display allocation failed");
            }
            [pathDisplay replaceRegion:MTLRegionMake2D(0, 0, image.width, image.height)
                           mipmapLevel:0
                             withBytes:image.pixels.data()
                           bytesPerRow:image.width * 4];
        }
        bool supportsIndexedMaterials = false, pendingIndexedMaterials = false, materialAtlasStale = false;
        std::vector<id<MTLTexture>> indexedTextures;
        id<MTLArgumentEncoder> indexedEncoder;
        id<MTLBuffer> indexedArguments;
        id<MTLSamplerState> indexedSampler;
        id<MTLRenderPipelineState> indexedModelPipeline, aaIndexedModel[2], aaIndexedGBuffer;

        bool UsesIndexedMaterials() const { return indexedArguments && mode == RenderMode::Raster; }

        void LoadModel(std::shared_ptr<const ModelData> data) override
        {
            pendingIndexedMaterials = false;
            Backend::LoadModel(std::move(data));
        }

        void UploadGeometryPose(uint32_t first, const std::vector<ModelVertex>& pose) override
        {
            if ((gpuModel != model && !pendingIndexedMaterials) || !vertices)
                return;
            WaitIdle();
            canopyIndexPending = false;
            canopyIndices = nil; // A geometry edit can split previously identical vertices.
            std::memcpy(static_cast<ModelVertex*>([vertices contents]) + first, pose.data(),
                        pose.size() * sizeof(ModelVertex));
        }

        void UpdateMaterialModel(std::shared_ptr<const ModelData> data) override
        {
            if (!UsesIndexedMaterials() || (gpuModel != model && !pendingIndexedMaterials)
                || data->materials.size() != gpuModel->materials.size() || !CanUpdateIndexedMaterialTextures(*data)
                || std::getenv("NOVA_METAL_REBUILD_MATERIALS"))
            {
                LoadModel(std::move(data));
                return;
            }
            Backend::LoadModel(std::move(data));
            pendingIndexedMaterials = true;
        }

#ifdef NOVA_HAS_GLTF
        static std::array<uint8_t, 16> DefaultASTCBlock(size_t slot)
        {
            // LDR ASTC void-extent block. White, or the neutral normal.
            std::array<uint8_t, 16> fill;
            fill.fill(255);
            fill[0] = 0xfc;
            fill[1] = 0xfd;
            if (slot == 1)
                std::fill_n(fill.begin() + 8, 4, 128);
            return fill;
        }

        static KTX2Texture TranscodeColorStrip(const KTX2Source& source)
        {
            KTX2Texture result{KTX2Format::ASTC4x4, source.width, source.height, {}};
            const auto white = DefaultASTCBlock(0);
            // Stop as soon as any source rectangle would straddle a block.
            // Metal clamps sampling to the last mip present in the texture.
            for (uint32_t level = 0; (source.width >> level) >= 4; ++level)
            {
                const auto block = 4u << level;
                if (std::any_of(source.tiles.begin(), source.tiles.end(), [&](const auto& tile) {
                        return tile.y % block || tile.width % block || tile.height % block;
                    }))
                    break;
                const auto w = source.width >> level, h = source.height >> level;
                KTX2Level mip{w, h, w / 4 * 16, {}};
                mip.data.resize(size_t(mip.bytesPerRow) * ((h + 3) / 4));
                for (size_t offset = 0; offset < mip.data.size(); offset += white.size())
                    std::memcpy(mip.data.data() + offset, white.data(), white.size());
                result.levels.push_back(std::move(mip));
            }
            for (const auto& tile : source.tiles)
            {
                if (!tile.bytes || tile.width > source.width || tile.y > source.height
                    || tile.height > source.height - tile.y)
                    throw std::invalid_argument("Invalid KTX2 base-color tile");
                const auto data = TranscodeKTX2(*tile.bytes, KTX2Format::ASTC4x4);
                if (data.width != tile.width || data.height != tile.height || data.levels.size() < result.levels.size())
                    throw std::invalid_argument("Invalid KTX2 base-color strip");
                for (size_t i = 0; i < result.levels.size(); ++i)
                {
                    const auto& from = data.levels[i];
                    auto& to = result.levels[i];
                    const auto y = (tile.y >> i) / 4;
                    if (from.bytesPerRow > to.bytesPerRow || y + from.height / 4 > (to.height + 3) / 4)
                        throw std::invalid_argument("Invalid KTX2 tile mip");
                    for (uint32_t row = 0; row < from.height / 4; ++row)
                        std::memcpy(to.data.data() + size_t(row + y) * to.bytesPerRow,
                                    from.data.data() + size_t(row) * from.bytesPerRow, from.bytesPerRow);
                }
            }
            return result;
        }

        id<MTLTexture> UploadCompressedTexture(const Image& image, size_t slot, const KTX2Source* source)
        {
            if (!source || image.width % 4 || image.height % 4 || ![device supportsFamily:MTLGPUFamilyApple2]
                || (source->tiles.empty() && !source->bytes) || image.width != source->width
                || (image.height != source->height && image.height != source->height + source->height / 16))
                return nil;
            if (const auto* disabled = std::getenv("NOVA_DISABLE_KTX2_GPU"); disabled && std::string_view(disabled) == "1")
                return nil;

            KTX2Texture data;
            try
            {
                data = source->tiles.empty() ? TranscodeKTX2(*source->bytes, KTX2Format::ASTC4x4)
                                             : TranscodeColorStrip(*source);
            }
            catch (const std::exception& error)
            {
                if (std::getenv("NOVA_TEXTURE_TRACE"))
                    std::cerr << "Metal texture fallback: " << error.what() << '\n';
                return nil;
            }
            if (data.width != image.width || data.height != source->height || data.height > image.height)
                return nil;
            const auto format = slot == 0 || slot == 4 ? MTLPixelFormatASTC_4x4_sRGB : MTLPixelFormatASTC_4x4_LDR;
            auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:format
                                                                          width:image.width
                                                                         height:image.height
                                                                      mipmapped:YES];
            if (data.levels.empty() || desc.mipmapLevelCount < data.levels.size()
                || (source->tiles.empty() && desc.mipmapLevelCount != data.levels.size()))
                return nil;
            desc.mipmapLevelCount = data.levels.size();
            desc.usage = MTLTextureUsageShaderRead;
            desc.storageMode = MTLStorageModeShared;
            auto texture = [device newTextureWithDescriptor:desc];
            if (!texture)
                return nil;

            // Fill only the additional block rows for the untextured
            // helper strip. Use the actual texel extent of
            // the mip, including for the final partial 4x4 block.
            const auto fill = DefaultASTCBlock(slot);
            for (size_t level = 0; level < data.levels.size(); ++level)
            {
                auto& mip = data.levels[level];
                const auto height = std::max(1u, image.height >> level);
                if (mip.width != std::max(1u, image.width >> level) || mip.height > height
                    || mip.bytesPerRow != ((mip.width + 3) / 4) * 16
                    || mip.data.size() != size_t(mip.bytesPerRow) * ((mip.height + 3) / 4))
                    return nil;
                const auto original = mip.data.size();
                mip.data.resize(size_t(mip.bytesPerRow) * ((height + 3) / 4));
                for (size_t offset = original; offset < mip.data.size(); offset += fill.size())
                    std::memcpy(mip.data.data() + offset, fill.data(), fill.size());
                [texture replaceRegion:MTLRegionMake2D(0, 0, mip.width, height)
                           mipmapLevel:level
                             withBytes:mip.data.data()
                           bytesPerRow:mip.bytesPerRow];
            }
            return texture;
        }
#endif

        void TraceMaterialTextures() const
        {
            if (!std::getenv("NOVA_TEXTURE_TRACE"))
                return;
            uint64_t allocated = 0, logical = 0;
            auto count = [&](const char* kind, const auto& textures) {
                for (size_t i = 0; i < textures.size(); ++i)
                {
                    const auto texture = textures[i];
                    const auto format = texture.pixelFormat;
                    const bool astc = format == MTLPixelFormatASTC_4x4_LDR || format == MTLPixelFormatASTC_4x4_sRGB;
                    const bool srgb = format == MTLPixelFormatASTC_4x4_sRGB || format == MTLPixelFormatRGBA8Unorm_sRGB;
                    uint64_t bytes = 0;
                    for (NSUInteger mip = 0; mip < texture.mipmapLevelCount; ++mip)
                    {
                        const auto w = std::max<NSUInteger>(1, texture.width >> mip);
                        const auto h = std::max<NSUInteger>(1, texture.height >> mip);
                        bytes += astc ? ((w + 3) / 4) * ((h + 3) / 4) * 16 : w * h * 4;
                    }
                    logical += bytes;
                    allocated += texture.allocatedSize;
                    if (texture.width > 1 || texture.height > 1)
                        std::cout << "Metal texture " << kind << "[" << i << "] "
                                  << (astc ? "ASTC4x4" : "RGBA8") << (srgb ? "_sRGB " : "_linear ")
                                  << texture.width << "x" << texture.height << " mips=" << texture.mipmapLevelCount
                                  << " logical=" << bytes << " allocated=" << texture.allocatedSize << '\n';
                }
            };
            count("atlas", modelTextures);
            count("indexed", indexedTextures);
            std::cout << "Metal material textures atlas=" << modelTextures.size() << " indexed=" << indexedTextures.size()
                      << " logical=" << logical << " allocated=" << allocated << '\n';
        }

        id<MTLTexture> UploadMaterialTexture(const Image& source, size_t i, const KTX2Maps* streams)
        {
#ifdef NOVA_HAS_GLTF
            if (streams && i < streams->size())
                if (auto compressed = UploadCompressedTexture(source, i, (*streams)[i].get()))
                    return compressed;
#else
            (void)streams;
#endif
            const auto  levels  = MaterialMipmaps(source, i);
            const auto& image   = levels[0];
            auto        texture = [MTLTextureDescriptor
              texture2DDescriptorWithPixelFormat:(i == 0 || i == 4) ? MTLPixelFormatRGBA8Unorm_sRGB
                                                                           : MTLPixelFormatRGBA8Unorm
                                           width:image.width
                                          height:image.height
                                       mipmapped:levels.size() > 1];
            texture.usage       = MTLTextureUsageShaderRead;
            texture.storageMode = MTLStorageModeShared;
            auto result         = [device newTextureWithDescriptor:texture];
            if (!result)
                throw std::runtime_error("Create material mip texture failed");
            for (size_t level = 0; level < levels.size(); level++)
            {
                const auto& mip = levels[level];
                [result replaceRegion:MTLRegionMake2D(0, 0, mip.width, mip.height)
                                    mipmapLevel:level
                                      withBytes:mip.pixels.data()
                                    bytesPerRow:mip.width * 4];
            }
            return result;
        }

        void PrepareIndexedMaterials(MTLRenderPipelineDescriptor* desc)
        {
            indexedArguments = nil;
            indexedEncoder = nil;
            indexedSampler = nil;
            indexedModelPipeline = nil;
            indexedTextures.clear();
            if (!supportsIndexedMaterials || !CanIndexMaterialTextures(*model))
                return;
            const auto bytes = LoadShader(settings.shaderDirectory, "model-indexed.metallib");
            NSData* data = [NSData dataWithBytes:bytes.data() length:bytes.size()];
            auto blob = dispatch_data_create(data.bytes, data.length, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                (void)data;
            });
            NSError* error = nil;
            auto library = [device newLibraryWithData:blob error:&error];
            if (!library)
                throw metalError("Load indexed material shader", error);
            auto fragment = [library newFunctionWithName:@"fragmentMain"];
            indexedEncoder = [fragment newArgumentEncoderWithBufferIndex:3];
            indexedArguments = [device newBufferWithLength:indexedEncoder.encodedLength options:MTLResourceStorageModeShared];
            desc.fragmentFunction = fragment;
            indexedModelPipeline = [device newRenderPipelineStateWithDescriptor:desc error:&error];
            if (!indexedEncoder || !indexedArguments || !indexedModelPipeline)
                throw metalError("Create indexed material pipeline", error);

            MTLSamplerDescriptor* sampler = [MTLSamplerDescriptor new];
            sampler.minFilter = sampler.magFilter = MTLSamplerMinMagFilterLinear;
            sampler.mipFilter = MTLSamplerMipFilterLinear;
            sampler.maxAnisotropy = 8;
            sampler.lodMaxClamp = 32;
            sampler.sAddressMode = sampler.tAddressMode = MTLSamplerAddressModeClampToEdge;
            sampler.supportArgumentBuffers = YES;
            indexedSampler = [device newSamplerStateWithDescriptor:sampler];
            if (!indexedSampler)
                throw std::runtime_error("Create indexed material sampler failed");

            [indexedEncoder setArgumentBuffer:indexedArguments offset:0];
            for (size_t slot = 0; slot < model->materials.size(); ++slot)
            {
                const auto maps = MaterialTextureSources(model->materials[slot]);
                for (size_t map = 0; map < maps.size(); ++map)
                {
                    auto texture = UploadMaterialTexture(*maps[map], map, model->SourcesFor(slot));
                    [indexedEncoder setTexture:texture atIndex:indexedTextures.size()];
                    indexedTextures.push_back(texture);
                }
            }
            constexpr size_t slots = indexedMaterialSlotLimit * 8;
            for (size_t i = indexedTextures.size(); i < slots; ++i)
                [indexedEncoder setTexture:modelTextures[0] atIndex:i];
            [indexedEncoder setSamplerState:indexedSampler atIndex:slots];
        }

        void BindIndexedTextures(id<MTLRenderCommandEncoder> encoder)
        {
            [encoder setFragmentBuffer:indexedArguments offset:0 atIndex:3];
            for (auto texture : indexedTextures)
                [encoder useResource:texture usage:MTLResourceUsageRead stages:MTLRenderStageFragment];
            [encoder useResource:modelTextures[0] usage:MTLResourceUsageRead stages:MTLRenderStageFragment];
        }

        void UploadChangedIndexedTextures()
        {
            std::vector<std::pair<size_t, id<MTLTexture>>> changes;
            for (size_t slot = 0; slot < model->materials.size(); ++slot)
            {
                const auto before = MaterialTextureSources(gpuModel->materials[slot]);
                const auto after = MaterialTextureSources(model->materials[slot]);
                for (size_t map = 0; map < after.size(); ++map)
                    if (before[map]->width != after[map]->width || before[map]->height != after[map]->height
                        || before[map]->pixels != after[map]->pixels)
                        changes.emplace_back(slot * after.size() + map,
                                             UploadMaterialTexture(*after[map], map, model->SourcesFor(slot)));
            }
            for (const auto& [index, texture] : changes)
            {
                [indexedEncoder setTexture:texture atIndex:index];
                indexedTextures[index] = texture;
            }
            materialAtlasStale |= !changes.empty();
            gpuModel = model;
            pendingIndexedMaterials = false;
            if (std::getenv("NOVA_METAL_BINDING_TRACE"))
                std::cout << "Metal indexed texture uploads: " << changes.size() << '\n';
            TraceMaterialTextures();
        }

        void UploadModel()
        {
            canopyIndices = nil;
            canopyIndexPending = true;
            const auto      shader = LoadShader(settings.shaderDirectory, "model.metallib");
            NSData*         data   = [NSData dataWithBytes:shader.data() length:shader.size()];
            dispatch_data_t blob =
              dispatch_data_create(data.bytes, data.length, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                (void)data;
              });
            NSError*       error   = nil;
            id<MTLLibrary> library = [device newLibraryWithData:blob error:&error];
            if (!library)
                throw metalError("Load model.metallib", error);
            MTLRenderPipelineDescriptor* desc    = [MTLRenderPipelineDescriptor new];
            desc.vertexFunction                  = [library newFunctionWithName:@"vertexMain"];
            desc.fragmentFunction                = [library newFunctionWithName:@"fragmentMain"];
            desc.colorAttachments[0].pixelFormat = layer.pixelFormat;
            desc.depthAttachmentPixelFormat      = MTLPixelFormatDepth32Float;
            modelPipeline                        = [device newRenderPipelineStateWithDescriptor:desc error:&error];
            if (!modelPipeline)
                throw metalError("Create model pipeline", error);
            if (model->vertices.empty())
                vertices = [device newBufferWithLength:sizeof(ModelVertex) options:MTLResourceStorageModeShared];
            else
                vertices = [device newBufferWithBytes:model->vertices.data()
                                               length:model->vertices.size() * sizeof(ModelVertex)
                                              options:MTLResourceStorageModeShared];
            if (!vertices)
                throw std::runtime_error("Create model vertex buffer failed");
            skinInputs = [device newBufferWithLength:std::max(size_t(64), model->skinInputs.size() * sizeof(SkinInput))
                                             options:MTLResourceStorageModeShared];
            jointPalette =
              [device newBufferWithLength:std::max(size_t(64), model->jointMatrices.size() * sizeof(JointMatrix))
                                  options:MTLResourceStorageModeShared];
            if (!skinInputs || !jointPalette)
                throw std::runtime_error("Create GPU skin buffers failed");
            if (!model->skinInputs.empty())
                std::memcpy(
                  skinInputs.contents, model->skinInputs.data(), model->skinInputs.size() * sizeof(SkinInput));
            if (!model->jointMatrices.empty())
                std::memcpy(
                  jointPalette.contents,
                  model->jointMatrices.data(),
                  model->jointMatrices.size() * sizeof(JointMatrix));
            for (size_t i = 0; i < modelTextures.size(); ++i)
                modelTextures[i] = UploadMaterialTexture(model->images[i], i, &model->imageSources);
            PrepareIndexedMaterials(desc);
            TraceMaterialTextures();
            const auto& environmentData = environment ? *environment : FallbackEnvironment();
            auto        uploadCube      = [&](const std::vector<EnvironmentMip>& mips) -> id<MTLTexture> {
                MTLTextureDescriptor* cube =
                  [MTLTextureDescriptor textureCubeDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float
                                                                        size:mips[0].size
                                                                   mipmapped:mips.size() > 1];
                cube.storageMode       = MTLStorageModeShared;
                cube.usage             = MTLTextureUsageShaderRead;
                id<MTLTexture> texture = [device newTextureWithDescriptor:cube];
                if (!texture)
                    throw std::runtime_error("Create HDR environment cube failed");
                for (size_t level = 0; level < mips.size(); ++level)
                {
                    const auto& mip = mips[level];
                    for (NSUInteger face = 0; face < 6; ++face)
                        [texture replaceRegion:MTLRegionMake2D(0, 0, mip.size, mip.size)
                                   mipmapLevel:level
                                         slice:face
                                     withBytes:mip.pixels.data() + size_t(face) * mip.size * mip.size * 4
                                   bytesPerRow:mip.size * 8
                                 bytesPerImage:size_t(mip.size) * mip.size * 8];
                }
                return texture;
            };
            environmentTexture = uploadCube(environmentData.mips);
            backgroundTexture  = uploadCube(BackgroundMips(environmentData));
            if (model)
            {
                const auto      bytes   = LoadShader(settings.shaderDirectory, "skybox.metallib");
                NSData*         skyData = [NSData dataWithBytes:bytes.data() length:bytes.size()];
                dispatch_data_t skyBlob = dispatch_data_create(
                  skyData.bytes, skyData.length, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                    (void)skyData;
                  });
                id<MTLLibrary> skyLibrary = [device newLibraryWithData:skyBlob error:&error];
                if (!skyLibrary)
                    throw metalError("Load skybox.metallib", error);
                desc.vertexFunction   = [skyLibrary newFunctionWithName:@"vertexMain"];
                desc.fragmentFunction = [skyLibrary newFunctionWithName:@"fragmentMain"];
                skyPipeline           = [device newRenderPipelineStateWithDescriptor:desc error:&error];
                if (!skyPipeline)
                    throw metalError("Create skybox pipeline", error);
            }
            MTLDepthStencilDescriptor* skyDepth = [MTLDepthStencilDescriptor new];
            skyDepth.depthCompareFunction       = MTLCompareFunctionAlways;
            skyDepth.depthWriteEnabled          = NO;
            skyDepthState                       = [device newDepthStencilStateWithDescriptor:skyDepth];
            if (!skyDepthState)
                throw std::runtime_error("Create fullscreen depth state failed");
            MTLSamplerDescriptor* sampler        = [MTLSamplerDescriptor new];
            sampler.minFilter                    = MTLSamplerMinMagFilterLinear;
            sampler.magFilter                    = MTLSamplerMinMagFilterLinear;
            sampler.mipFilter                    = MTLSamplerMipFilterLinear;
            sampler.maxAnisotropy                = 8;
            sampler.lodMaxClamp                  = 32;
            sampler.supportArgumentBuffers       = metalIndirect;
            sampler.sAddressMode                 = MTLSamplerAddressModeRepeat;
            sampler.tAddressMode                 = MTLSamplerAddressModeRepeat;
            modelSampler                         = [device newSamplerStateWithDescriptor:sampler];
            MTLDepthStencilDescriptor* depthDesc = [MTLDepthStencilDescriptor new];
            depthDesc.depthCompareFunction       = MTLCompareFunctionLess;
            depthDesc.depthWriteEnabled          = YES;
            depthState                           = [device newDepthStencilStateWithDescriptor:depthDesc];
            if (!modelSampler || !depthState)
                throw std::runtime_error("Create model sampler/depth state failed");
            gpuModel       = model;
            gpuEnvironment = environment;
            pendingIndexedMaterials = materialAtlasStale = false;
            if (std::getenv("NOVA_METAL_BINDING_TRACE"))
                std::cout << "Metal model bindings: " << (UsesIndexedMaterials() ? "bindless" : "atlas") << '\n';
        }
        id<MTLDevice>              device;
        id<MTLCommandQueue>        queue;
        bool                       benchmarkOffscreen = false;
        id<MTLTexture>             benchmarkTarget;
        id<MTLRenderPipelineState> pipeline;
        id<MTLCommandBuffer>       lastCommand;
        SDL_MetalView              metalView = nullptr;
        CAMetalLayer*              layer = nil;
        uint32_t                   width = 0, height = 0, errors = 0;
        bool                       resized = true;
    };
    std::unique_ptr<Backend> CreateMetalBackend(PresentationWindow window, const RendererConfig& config)
    {
        auto backend = std::make_unique<MetalBackend>();
        backend->Initialize(window, config);
        return backend;
    }
} // namespace render::detail

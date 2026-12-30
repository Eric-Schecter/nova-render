#pragma once
#include "AnimationData.hpp"
#include "CameraData.hpp"
#include "Color.hpp"
#include "ModelData.hpp"
#include "ParameterPanel.hpp"
#include "PresentationWindow.hpp"
#include "SceneData.hpp"
#include "TextureFiltering.hpp"
#include "aa/RasterAA.hpp"
#include "path/PathTracing.hpp"
#include "render/Renderer.hpp"
#include <cmath>
#include <glm/gtc/type_ptr.hpp>
#include <limits>
#include <stdexcept>

namespace render::detail
{
    class Backend
    {
      public:
        // Render the prepared Hybrid workload without swapchain presentation.
        void RenderHybridOffscreen(uint32_t width, uint32_t height)
        {
            if (mode != RenderMode::Hybrid || !rasterAA.device)
                throw std::logic_error("Render a Hybrid frame before the offscreen benchmark");
            DrawPathFrame(width, height);
        }
        PanelAssets assets;
        SceneData   scene;
        void        ValidateMaterialState(const ModelData* next) const
        {
            if (mode == RenderMode::Hybrid && next && next->animation)
                throw std::invalid_argument("Hybrid currently requires static geometry");
            if (mode == RenderMode::RayTracing && HasAlpha(next))
                throw std::invalid_argument("MASK/BLEND ray tracing is not supported; select raster first");
            if (
              HasRasterTransparency(next)
              && (rasterSettings.method == AAMethod::MSAA || rasterSettings.method == AAMethod::TAA || rasterSettings.split))
                throw std::invalid_argument(
                  "Raster transparency supports Off/FXAA/SMAA/SSAA without AA split; choose a compatible AA method first");
        }
        HybridSettings     hybrid;
        virtual bool SupportsSparseShadowFallback() const { return false; }
        HybridCapabilities GetHybridCapabilities() const
        {
            HybridCapabilities c;
            c.probeGI = pathAPI != GraphicsAPI::D3D12;
            if ((model && model->animation) || scene.HasAnimations())
            {
                c.supported = false;
                c.reason    = "Hybrid currently requires static geometry";
            }
            c.sparseShadowFallback = c.supported && SupportsSparseShadowFallback();
            return c;
        }
        struct ProbeConfig
        {
            std::array<float, 4>    origin{}, spacingDistance{};
            std::array<uint32_t, 4> dimensionsFirst{HybridProbeGridDimensions[0], HybridProbeGridDimensions[1], HybridProbeGridDimensions[2], 0};
            uint32_t                count = 0, sequence = 0;
            float                   weight = .85f;
            uint32_t                header = 0;
        };
        static_assert(sizeof(ProbeConfig) == 64);
        static constexpr uint32_t ProbeCount = HybridProbeGridDimensions[0] * HybridProbeGridDimensions[1] * HybridProbeGridDimensions[2],
                                  ProbeAllocationBytes = 256 * 32;
        uint32_t ProbeStride() const { return (hybrid.probeOctahedral ? 256u : 6u) * 32; }
        bool UsesSharedProbeRays() const { return hybrid.probeSharedRays || hybrid.probeOctahedral; }
        uint32_t                  probeFirst = 0, probeSequence = 0;
        bool                      probeReset = true;
        ProbeConfig               probeConfig;
        void                      InvalidateProbes() { probeReset = true; }
        bool                      PrepareProbes(bool& reset)
        {
            if (mode != RenderMode::Hybrid || !hybrid.probeGI || !model || model->vertices.empty())
                return false;
            reset = probeReset;
            if (reset)
            {
                glm::vec3 low(std::numeric_limits<float>::infinity()), high(-std::numeric_limits<float>::infinity());
                auto      include = [&](glm::vec3 p) {
                    low  = glm::min(low, p);
                    high = glm::max(high, p);
                };
                if (hybrid.probeBounds)
                {
                    low  = glm::make_vec3(hybrid.probeBounds->minimum.data());
                    high = glm::make_vec3(hybrid.probeBounds->maximum.data());
                }
                else if (scene.active)
                {
                    for (const auto& draw : scene.draws)
                    {
                        glm::vec3 a(std::numeric_limits<float>::infinity()), b(-std::numeric_limits<float>::infinity());
                        for (uint32_t i = 0; i < draw.vertexCount; ++i)
                        {
                            auto p = glm::make_vec3(model->vertices[draw.firstVertex + i].position);
                            a      = glm::min(a, p);
                            b      = glm::max(b, p);
                        }
                        if (!draw.vertexCount)
                            continue;
                        for (uint32_t i = 0; i < draw.instanceCount; ++i)
                        {
                            auto transform = glm::make_mat4(scene.instances[draw.firstInstance + i].world);
                            for (unsigned k = 0; k < 8; ++k)
                            {
                                glm::vec3 corner(k & 1 ? b.x : a.x, k & 2 ? b.y : a.y, k & 4 ? b.z : a.z);
                                include(glm::vec3(transform * glm::vec4(corner, 1)));
                            }
                        }
                    }
                }
                else
                    for (const auto& vertex : model->vertices)
                        include(glm::make_vec3(vertex.position));
                if (!std::isfinite(low.x))
                    return false;
                const auto extent = hybrid.probeBounds ? high - low : glm::max(high - low, glm::vec3(.25f));
                for (int i = 0; i < 3; ++i)
                {
                    probeConfig.spacingDistance[i] = extent[i] / probeConfig.dimensionsFirst[i];
                    probeConfig.origin[i]          = low[i] + .5f * probeConfig.spacingDistance[i];
                }
                probeConfig.spacingDistance[3] = glm::length(extent);
                probeFirst = probeSequence = 0;
                probeReset                 = false;
            }
            probeConfig.origin[3] = hybrid.probeOctahedral ? 1.f : 0.f;
            probeConfig.dimensionsFirst[3] = probeFirst;
            probeConfig.count              = std::min(8u, ProbeCount - probeFirst);
            probeConfig.sequence           = probeSequence++;
            probeConfig.header             = rasterGlobals;
            probeFirst                     = (probeFirst + probeConfig.count) % ProbeCount;
            return true;
        }

        void SetHybrid(const HybridSettings& value)
        {
            if (
              value.shadowSamples < 1 || value.shadowSamples > 16 || unsigned(value.view) > 3 || value.shadowLight > 15
              || !std::isfinite(value.aoRadius) || value.aoRadius <= 0 || value.aoRadius > 10000
              || !std::isfinite(value.aoStrength) || value.aoStrength < 0 || value.aoStrength > 4 || value.aoSamples < 1
              || value.aoSamples > 32 || !std::isfinite(value.reflectionDistance) || value.reflectionDistance <= 0
              || value.reflectionDistance > 100000 || !std::isfinite(value.reflectionStrength)
              || value.reflectionStrength < 0 || value.reflectionStrength > 1 || value.reflectionSamples < 1
              || value.reflectionSamples > 16 || !std::isfinite(value.historyWeight) || value.historyWeight < 0
              || value.historyWeight > .98f)
                throw std::invalid_argument("Invalid Hybrid settings");
            if (value.probeGI && pathAPI == GraphicsAPI::D3D12)
                throw std::invalid_argument("DDGI requires Metal or Vulkan");
            if (value.probeBounds)
                for (size_t i = 0; i < 3; ++i)
                {
                    const float low = value.probeBounds->minimum[i], high = value.probeBounds->maximum[i];
                    if (!std::isfinite(low) || !std::isfinite(high) || !std::isfinite(high - low)
                        || high <= low)
                        throw std::invalid_argument("Invalid Hybrid probe bounds");
                }
            const bool resetProbes = hybrid.probeGI != value.probeGI || hybrid.probeBounds != value.probeBounds
                                     || hybrid.probeSkyLighting != value.probeSkyLighting
                                     || hybrid.probeMultiBounce != value.probeMultiBounce
                                     || hybrid.probeSharedRays != value.probeSharedRays
                                     || hybrid.probeOctahedral != value.probeOctahedral;
            hybrid = value;
            RebuildRasterInstances(resetProbes);
            rasterAA.Reset();
        }
        HybridSettings GetHybrid() const { return hybrid; }
        bool           HasHybridTemporalHistory() const
        {
            return hybrid.temporalReconstruction || (hybrid.ambientOcclusion && hybrid.halfResolutionAO)
                   || (hybrid.shadows && hybrid.shadowTemporalReconstruction)
                   || (hybrid.reflections && hybrid.halfResolutionReflections && hybrid.reflectionDenoising && hybrid.reflectionHitReprojection);
        }
        uint32_t       GetHybridHistoryFrames() const
        {
            return mode == RenderMode::Hybrid && HasHybridTemporalHistory() && hybrid.view == HybridView::Final
                       && modelRaster.view == GBufferView::Final
                     ? rasterAA.frames
                     : 0;
        }
        void ResetHybridHistory() { rasterAA.Reset(); }
        void UpdateSceneGeometry(const std::string& id, const SceneGeometryPose& pose)
        {
            if (mode != RenderMode::Raster)
                throw std::invalid_argument("Geometry updates require Raster mode");
            scene.UpdateGeometry(id, pose, [&](uint32_t first, const auto& vertices) {
                UploadGeometryPose(first, vertices);
            });
            model = scene.model;
            presentedImage.reset();
            pathSession.Reset();
            rasterAA.Reset();
            RebuildRasterInstances();
        }
        virtual void UploadGeometryPose(uint32_t first, const std::vector<ModelVertex>& pose) = 0;
        void SetScene(const std::vector<SceneAsset>& assets, const std::vector<SceneInstance>& instances)
        {
            const auto previousMode = mode;
            auto       next         = scene;
            next.Update(assets, instances);
            if (next.HasAnimations() && mode != RenderMode::Raster)
                throw std::invalid_argument("Animated scenes require Raster mode");
            if (next.HasAnimations() && mode != RenderMode::Raster)
                throw std::invalid_argument("Animated scenes require Raster");
            ValidateMaterialState(next.model.get());
            if (model != next.model)
                LoadModel(next.model);
            scene = std::move(next);
            RebuildRasterInstances();
            aaTriangle = false;
            presentedImage.reset();
            pathSession.Reset();
            rasterAA.Reset();
            mode = previousMode;
        }
        std::vector<Material> GetMaterials(const std::string& id) const
        {
            if (scene.active)
                return scene.GetMaterials(id);
            if (!id.empty() || !model)
                throw std::invalid_argument("No model material slots");
            return model->materials;
        }
        void SetMaterial(uint32_t slot, const Material& value, const std::string& id)
        {
            ValidateMaterial(value);
            if (scene.active)
            {
                auto next = scene;
                next.SetMaterial(id, slot, value);
                ValidateMaterialState(next.model.get());
                UpdateMaterialModel(next.model);
                scene = std::move(next);
            }
            else
            {
                if (!id.empty() || !model || slot >= model->materials.size())
                    throw std::invalid_argument("Unknown model material slot");
                auto next             = std::make_shared<ModelData>(*model);
                next->ReplaceMaterial(slot, value);
                PackMaterials(*next);
                ValidateMaterialState(next.get());
                auto state = animation.state;
                UpdateMaterialModel(next);
                if (model->animation)
                    SetAnimationState(state);
            }
            RebuildRasterInstances();
            pathSession.Reset();
            rasterAA.Reset();
        }
        virtual void UpdateMaterialModel(std::shared_ptr<const ModelData> data) { LoadModel(std::move(data)); }
        bool                    lightCollectionActive = false;
        std::vector<SceneLight> lights;
        LightingCapabilities    GetLightingCapabilities() const
        {
            LightingCapabilities c;
            if ((pathAPI == GraphicsAPI::Metal || pathAPI == GraphicsAPI::Vulkan || pathAPI == GraphicsAPI::D3D12))
            {
                c.directional = c.point = c.spot = c.directionalShadows = c.pointShadows = c.spotShadows = true;
                c.rectangle = c.rectangleShadows = mode != RenderMode::RayTracing || pathSettings.integrator == PathIntegrator::PathTracing;
                c.maxLights                                                                              = 16;
                c.shadowRequiresScene = mode == RenderMode::Raster;
                c.estimator           = mode != RenderMode::RayTracing
                                          ? (modelRaster.pipeline == RasterPipeline::Deferred ? "deferred-pbr" : "raster-pbr")
                                          : "camera-and-source-paths";
                if (mode == RenderMode::RayTracing)
                {
                    c.collectionLightSubpaths = c.collectionPhotonEmission = true;
                    c.sourceLightTypes                                     = {LightType::Point, LightType::Spot};
                }
            }
            else
                c.reason = "Light collections require Metal, Vulkan or DX12";
            return c;
        }
        static bool HasRectangleLights(const std::vector<SceneLight>& lights)
        {
            return std::any_of(lights.begin(), lights.end(), [](const SceneLight& light) {
                return light.enabled && light.type == LightType::Rectangle;
            });
        }
        void SetLights(const std::vector<SceneLight>& values)
        {
            if (!GetLightingCapabilities().maxLights)
                throw std::runtime_error(GetLightingCapabilities().reason);
            auto next = ValidateSceneLights(values);
            if (mode == RenderMode::RayTracing && pathSettings.integrator != PathIntegrator::PathTracing && HasRectangleLights(next))
                throw std::invalid_argument("Rectangle lights require Raster, Hybrid, or the Path Tracing integrator");
            lights                = std::move(next);
            lightCollectionActive = true;
            RebuildRasterInstances();
            rasterAA.Reset();
            pathSession.Reset();
        }
        std::vector<SceneLight> GetLights() const
        {
            if (lightCollectionActive)
                return lights;
            SceneLight v;
            v.id             = "__directional";
            v.direction      = directionalLight.direction;
            v.color          = directionalLight.color;
            v.intensity      = directionalLight.intensity;
            v.castShadow     = true;
            v.shadowSoftness = shadowSettings.softness;
            return ValidateSceneLights({v});
        }
        std::vector<InstanceData>        rasterInstances;
        const std::vector<InstanceData>& RasterInstances() const { return rasterInstances; }
        bool                             SingleSkinnedShadows() const
        {
            return mode == RenderMode::Raster && !scene.active && model && model->animation
                   && (shadowSettings.enabled || std::any_of(lights.begin(), lights.end(), [](const SceneLight& light) {
                           return light.enabled && light.castShadow;
                       }));
        }
        void RefreshSingleAnimationShadows()
        {
            if (SingleSkinnedShadows() && (singleBVHModel != model || singleBVHRevision != model->revision))
                RebuildRasterInstances();
        }
        SceneOutlines sceneOutlines;
        void SetSceneOutlines(const SceneOutlines& outlines)
        {
            if (sceneOutlines.hoveredId == outlines.hoveredId &&
                sceneOutlines.selectedIds == outlines.selectedIds &&
                sceneOutlines.hovered.color == outlines.hovered.color &&
                sceneOutlines.selected.color == outlines.selected.color &&
                sceneOutlines.hovered.width == outlines.hovered.width &&
                sceneOutlines.selected.width == outlines.selected.width)
                return;
            for (const auto* style : {&outlines.hovered, &outlines.selected})
            {
                if (style->width < 1 || style->width > 4)
                    throw std::invalid_argument("Outline width must be 1–4 pixels");
                for (float color : style->color)
                    if (!std::isfinite(color) || color < 0 || color > 1)
                        throw std::invalid_argument("Outline colors must be in [0, 1]");
            }
            sceneOutlines = outlines;
            ApplySceneOutlines();
            rasterAA.Reset();
        }
        bool HasSceneOutlines() const
        {
            return scene.active && !scene.drawInstanceIds.empty() &&
                   (!sceneOutlines.hoveredId.empty() || !sceneOutlines.selectedIds.empty());
        }
        void ApplySceneOutlines()
        {
            if (!scene.active || rasterGlobals >= rasterInstances.size())
                return;
            for (size_t i = 0; i < scene.drawInstanceIds.size(); ++i)
            {
                const auto& id = scene.drawInstanceIds[i];
                const auto& selected = sceneOutlines.selectedIds;
                rasterInstances[i].normal[13] =
                  std::find(selected.begin(), selected.end(), id) != selected.end() ? 2.f :
                  id == sceneOutlines.hoveredId ? 1.f : 0.f;
            }
        }
        template<class Draw>
        void DrawRasterInstances(const AAPass& pass, Draw&& submit) const
        {
            for (const auto& draw : scene.draws)
            {
                if (!pass.outlineGroup)
                {
                    if (draw.instanceCount)
                        submit(draw, draw.instanceCount, draw.firstInstance);
                    continue;
                }
                for (uint32_t i = draw.firstInstance; i < draw.firstInstance + draw.instanceCount; ++i)
                    if (rasterInstances[i].normal[13] == float(pass.outlineGroup))
                        submit(draw, 1, i);
            }
        }
        std::vector<ShadowRefit> shadowRefits;
        virtual bool SupportsShadowRefit() const { return false; }
        void RebuildRasterInstances(bool resetProbes = true)
        {
            if (resetProbes)
                InvalidateProbes();
            const bool skinned = SingleSkinnedShadows();
            const bool singleCaster =
              skinned || (mode == RenderMode::Hybrid && !scene.active && model && !model->vertices.empty());
            shadowRefits.clear();
            rasterInstances.clear();
            if (scene.active)
                rasterInstances.insert(rasterInstances.end(), scene.instances.begin(), scene.instances.end());
            if (singleCaster)
            {
                if (singleBVHModel != model || singleBVHRevision != model->revision)
                {
                    singleBVHModel    = model;
                    singleBVHRevision = model->revision;
                    singleBVH =
                      std::make_shared<PickMesh>(skinned ? PoseAnimationGeometry(*model, model->jointMatrices) : model);
                }
                InstanceData identity{};
                for (int k : {0, 5, 10, 15})
                    identity.world[k] = identity.normal[k] = 1;
                identity.normal[12] = skinned ? 1.f : 0.f;
                identity.uv[0]      = 1;
                identity.uv[2]      = 1;
                identity.uv[3]      = float(singleBVH->ShadowNodeCount());
                rasterInstances.push_back(identity);
            }
            if (model)
                for (const auto& record : model->materialRecords)
                {
                    InstanceData v;
                    std::memcpy(&v, record.data(), sizeof(v));
                    rasterInstances.push_back(v);
                }
            rasterGlobals = uint32_t(rasterInstances.size());
            InstanceData globals{};
            globals.normal[0] = hybrid.halfResolutionShadows && hybrid.view == HybridView::Final ? 1.f : 0.f;
            if (viewportGrid.enabled)
            {
                const auto background = ClearColorForTarget(true);
                std::copy_n(background.begin(), 3, globals.normal + 1);
                globals.normal[4] = viewportGrid.minorSpacing;
                globals.normal[5] = viewportGrid.majorSpacing;
                globals.normal[6] = viewportGrid.elevation;
                globals.normal[7] = viewportGrid.lineWidth;
                std::copy(viewportGrid.minorColor.begin(), viewportGrid.minorColor.end(), globals.normal + 8);
                std::copy(viewportGrid.majorColor.begin(), viewportGrid.majorColor.end(), globals.normal + 12);
            }
            std::copy(fogSettings.color.begin(), fogSettings.color.end(), globals.baseColor);
            globals.baseColor[3] = float(fogSettings.mode);
            globals.material[0]  = fogSettings.nearDistance;
            globals.material[1]  = fogSettings.farDistance;
            globals.material[2]  = fogSettings.density;
            globals.emissive[0]  = scene.active ? float(scene.instances.size()) : singleCaster ? 1.f : 0;
            globals.emissive[1]  = shadowSettings.enabled ? 1.f : 0.f;
            globals.emissive[2]  = shadowSettings.softness;
            globals.emissive[3]  = float(shadowSettings.samples);
            globals.uv[0]        = shadowSettings.bias;
            globals.world[0]     = hybrid.ambientOcclusion ? hybrid.aoRadius : 0;
            globals.world[1]     = float(hybrid.aoSamples);
            globals.world[2]     = hybrid.aoStrength;
            globals.world[3]     = float(hybrid.view);
            globals.world[4]     = hybrid.reflections ? hybrid.reflectionDistance : 0;
            globals.world[5]     = float(hybrid.reflectionSamples);
            globals.world[6]     = hybrid.reflectionStrength;
            globals.world[7]     = hybrid.diffuseBounce ? 10.f : 0.f;
            globals.world[8]     = hybrid.clearcoatReflections ? 1.f : 0.f;
            globals.world[9]     = hybrid.reflectionDenoising && hybrid.reflectionHitReprojection ? 1.f : 0.f;
            globals.world[10]    = hybrid.probeSkyLighting ? 1.f : 0.f;
            globals.world[11]    = hybrid.probeMultiBounce ? 1.f : 0.f;
            globals.world[12]    = hybrid.probeSkyLighting && hybrid.probeReflectionLighting ? 1.f : 0.f;
            globals.world[13]    = hybrid.mirrorReflections ? 1.f : 0.f;
            globals.world[14]    = hybrid.probeSkyLighting && hybrid.probeRoughReflections ? 1.f : 0.f;
            globals.world[15]    = float((hybrid.blueNoiseAO ? 1u : 0u)
                                          | ((hybrid.blueNoiseShadows || TemporalRasterShadows()) ? 2u : 0u)
                                          | (hybrid.blueNoiseReflections ? 4u : 0u)
                                          | (hybrid.screenSpaceReflections ? 8u : 0u)
                                          | (hybrid.separateSpecularOcclusion ? 16u : 0u));
            rasterInstances.push_back(globals);
            if (scene.active)
            {
                const size_t shadowBase = rasterInstances.size();
                rasterInstances.insert(rasterInstances.end(), scene.shadowRecords.begin(), scene.shadowRecords.end());
                const bool gpuRefit = mode == RenderMode::Raster && shadowSettings.enabled
                                      && shadowSettings.halfResolution && SupportsShadowRefit();
                scene.AppendAnimatedShadows(rasterInstances, shadowBase, gpuRefit ? &shadowRefits : nullptr, TemporalRasterShadows());
            }
            if (singleCaster)
                singleBVH->AppendShadowRecords(rasterInstances, rasterInstances.size(), 0);
            rasterInstances[rasterGlobals].uv[2] = float(rasterInstances.size());
            rasterInstances[rasterGlobals].uv[3] = lightCollectionActive ? 1.f : 0.f;
            unsigned count                       = 0;
            for (const auto& light : lights)
                if (light.enabled)
                {
                    InstanceData record{};
                    for (unsigned k = 0; k < 3; ++k)
                    {
                        record.baseColor[k] = light.color[k];
                        record.material[k]  = light.position[k];
                        record.emissive[k]  = light.direction[k];
                    }
                    if (light.type == LightType::Rectangle)
                    {
                        const auto right = glm::cross(glm::make_vec3(light.direction.data()), glm::make_vec3(light.up.data()));
                        for (unsigned k = 0; k < 3; ++k)
                        {
                            record.world[k] = right[k];
                            record.world[4 + k] = light.up[k];
                        }
                        record.world[3] = light.width * .5f;
                        record.world[7] = light.height * .5f;
                    }
                    record.baseColor[3] = light.intensity;
                    record.material[3]  = light.range;
                    record.emissive[3]  = float(light.type);
                    record.uv[0]        = std::cos(light.innerConeAngle);
                    record.uv[1]        = std::cos(light.outerConeAngle);
                    record.uv[2]        = light.castShadow ? 1.f : 0.f;
                    record.uv[3]        = light.shadowSoftness;
                    rasterInstances.push_back(record);
                    ++count;
                }
            rasterInstances[rasterGlobals].uv[1] = float(count);
            if (model && std::any_of(model->materials.begin(), model->materials.end(), [](const auto& m) {
                    return m.lighting != MaterialLighting::PBR || m.viewAngleOpacity.enabled;
                }))
            {
                rasterInstances[rasterGlobals].material[3] = float(model->materials.size());
                for (const auto& material : model->materials)
                {
                    InstanceData record{};
                    const auto t = material.toon.value_or(material.lighting == MaterialLighting::ToonSkin
                                                         ? ToonLighting::Skin() : ToonLighting{});
                    if (material.viewAngleOpacity.enabled)
                    {
                        const auto& v = material.viewAngleOpacity;
                        record.normal[0] = v.frontalPathScale;
                        record.normal[1] = v.angleExponent;
                        record.normal[2] = v.minFacingTerm;
                        record.normal[3] = v.maxOpacity;
                    }
                    std::copy(t.keyDirection.begin(), t.keyDirection.end(), record.baseColor);
                    record.baseColor[3] = material.lighting == MaterialLighting::PBR ? 0.f : t.toonMix;
                    record.material[0] = t.bandStart;
                    record.material[1] = t.bandEnd;
                    record.material[2] = t.skinSSS;
                    record.material[3] = t.rimStrength;
                    std::copy(t.litColor.begin(), t.litColor.end(), record.emissive);
                    record.emissive[3] = float(material.lighting);
                    std::copy(t.shadowColor.begin(), t.shadowColor.end(), record.uv);
                    std::copy(t.rimColor.begin(), t.rimColor.end(), record.world);
                    rasterInstances.push_back(record);
                }
            }
            ApplySceneOutlines();
        }
        SceneShadowSettings shadowSettings;
        bool TemporalRasterShadows() const
        {
            return mode == RenderMode::Raster && scene.active && shadowSettings.enabled
                   && shadowSettings.halfResolution && shadowSettings.temporalReconstruction
                   && !lightCollectionActive && lighting == LightingMode::PBR && !aaTriangle
                   && rasterSettings.method != AAMethod::MSAA && rasterSettings.method != AAMethod::TAA
                   && modelRaster.view == GBufferView::Final;
        }
        void                SetShadows(const SceneShadowSettings& value)
        {
            if (
              !std::isfinite(value.softness) || value.softness < 0 || value.softness > 4 || value.samples < 1
              || value.samples > 16 || !std::isfinite(value.bias) || value.bias < .00001f || value.bias > .1f)
                throw std::invalid_argument("Invalid scene shadow settings");
            shadowSettings = value;
            RebuildRasterInstances();
            rasterAA.Reset();
        }
        SceneShadowSettings GetShadows() const { return shadowSettings; }
        FogSettings         fogSettings;
        uint32_t            rasterGlobals = 0;
        void                SetFog(const FogSettings& value)
        {
            if (
              static_cast<unsigned>(value.mode) > 2 || !std::isfinite(value.nearDistance) || value.nearDistance < 0
              || !std::isfinite(value.farDistance) || value.farDistance <= value.nearDistance
              || !std::isfinite(value.density) || value.density < 0 || value.density > 1)
                throw std::invalid_argument("Invalid fog settings");
            for (float c : value.color)
                if (!std::isfinite(c) || c < 0 || c > 1)
                    throw std::invalid_argument("Invalid fog color");
            fogSettings = value;
            RebuildRasterInstances();
            rasterAA.Reset();
        }
        FogSettings GetFog() const { return fogSettings; }
        ViewportGridSettings viewportGrid;
        void SetViewportGrid(const ViewportGridSettings& value)
        {
            const auto color = [](const auto& rgba) {
                return std::all_of(rgba.begin(), rgba.end(), [](float c) { return std::isfinite(c) && c >= 0 && c <= 1; });
            };
            if (!std::isfinite(value.elevation) || !std::isfinite(value.minorSpacing)
                || !std::isfinite(value.majorSpacing) || value.minorSpacing < .0001f
                || value.majorSpacing < value.minorSpacing || !std::isfinite(value.lineWidth)
                || value.lineWidth < .25f || value.lineWidth > 4 || !color(value.minorColor) || !color(value.majorColor))
                throw std::invalid_argument("Invalid viewport grid settings");
            if (value.enabled && (rasterSettings.method == AAMethod::MSAA || rasterSettings.split))
                throw std::invalid_argument("Viewport grid does not support MSAA or AA split");
            viewportGrid = value;
            RebuildRasterInstances(false);
            rasterAA.Reset();
        }
        ViewportGridSettings GetViewportGrid() const { return viewportGrid; }

        void ApplyRasterSettings(SceneUniforms& values) const { values.irradiance[3][3] = float(rasterGlobals + 1); }
        void ConfigureUI()
        {
#ifdef NOVA_HAS_UI
            if (parameterPanel)
                parameterPanel->ConfigureUI(assets.config.configureUI);
#endif
        }
        float MaterialMode() const
        {
            return scene.active || SingleSkinnedShadows()
                       || (mode == RenderMode::Hybrid && model && !model->vertices.empty())
                     ? 1.f
                   : model && !model->materialRecords.empty() ? 2.f
                                                              : 0.f;
        }
        void ConfigurePathTracing(GraphicsAPI api, const RendererConfig& config)
        {
            pathAPI    = api;
            pathConfig = config;
        }
        RendererCapabilities GetCapabilities()
        {
            if (HasAlpha(model.get()))
                return {false, false, "", "MASK/BLEND ray tracing is not supported; use raster"};
            if ((model && model->animation) || scene.HasAnimations())
                return {false, false, "", "Animated models currently use raster rendering"};
            return pathSession.Capabilities(pathAPI, pathConfig);
        }
        void SetSceneAnimation(const std::string& id, const AnimationState& value)
        {
            const auto old = scene.Animation(id);
            scene.SetAnimation(id, value);
            RebuildRasterInstances();
            if (!TemporalRasterShadows() || old.clip != value.clip || value.time < old.time || value.time - old.time > .25f)
                rasterAA.Reset();
        }
        AnimationCapabilities GetAnimationCapabilities() const
        {
            AnimationCapabilities c;
            c.morph = true;
            c.dynamicShadows = mode == RenderMode::Raster;
            if (mode != RenderMode::Raster)
            {
                c.skeletal = c.nodeTRS = c.instancePlayback = c.gpuSkinning = false;
                c.reason = "Animation playback currently requires Raster";
            }
            else
                c.reason = "Scene animation uses an explicit clock; dynamic scene shadows are supported in Raster";
            return c;
        }
        AnimationPlayer animation;
        void            SetAnimationState(const AnimationState& state)
        {
            const auto clips = animation.Clips();
            if (
              state.clip >= clips.size() || !std::isfinite(state.time) || state.time < 0
              || state.time > clips[state.clip].duration || !std::isfinite(state.speed) || state.speed < .1f
              || state.speed > 4)
                throw std::invalid_argument("Invalid animation state");
            if (state.clip != animation.state.clip || std::abs(state.time - animation.state.time) > .25f)
                rasterAA.Reset();
            animation.state = state;
            animation.Apply();
        }
        void SetRenderMode(RenderMode value)
        {
            if (value != RenderMode::Raster && value != RenderMode::RayTracing && value != RenderMode::Hybrid)
                throw std::invalid_argument("Invalid render mode");
            if (value == RenderMode::Hybrid)
            {
                if (!scene.active && (!model || model->vertices.empty()))
                    throw std::invalid_argument("Hybrid requires a model or scene");
                auto caps = GetHybridCapabilities();
                if (!caps.supported)
                    throw std::invalid_argument(caps.reason);
                if (
                  rasterSettings.method == AAMethod::MSAA || rasterSettings.method == AAMethod::TAA
                  || rasterSettings.split)
                    throw std::invalid_argument("Hybrid supports Off/FXAA/SMAA/SSAA without AA split");
            }
            if (value == RenderMode::RayTracing)
            {
                if (pathSettings.integrator != PathIntegrator::PathTracing && HasRectangleLights(lights))
                    throw std::invalid_argument("Rectangle lights require Raster, Hybrid, or the Path Tracing integrator");
                if (!scene.active && (!model || model->vertices.empty()))
                    throw std::invalid_argument("Load a model before path tracing");
                const auto caps = GetCapabilities();
                if (!caps.pathTracing)
                    throw std::runtime_error(caps.reason);
            }
            if (mode != value)
            {
                mode                     = value;
                rasterAA.gpuPresentation = mode == RenderMode::Hybrid;
                if (mode == RenderMode::Hybrid)
                    modelRaster.pipeline = RasterPipeline::Deferred;
                RebuildRasterInstances();
                rasterAA.Reset();
                pathSession.Reset();
            }
        }
        RenderMode GetRenderMode() const { return mode; }
        void       SetPostProcessing(const PostProcessingSettings& settings)
        {
            ValidatePostProcessing(settings);
            if (settings.enabled != postSettings.enabled || settings.autoExposure != postSettings.autoExposure)
                rasterAA.postState.Reset();
            if (settings.enabled != postSettings.enabled)
                rasterAA.Reset();
            postSettings = settings;
            if (!model && settings.enabled)
            {
                LoadModel(EmptyModelData());
                aaTriangle = true;
            }
        }
        PostProcessingSettings GetPostProcessing() const { return postSettings; }
        RasterSettings         modelRaster;
        RasterCapabilities     GetRasterCapabilities() const { return {}; }
        RasterSettings         GetRasterSettings() const { return modelRaster; }
        void                   SetRasterSettings(const RasterSettings& value)
        {
            if (mode == RenderMode::Hybrid && value.pipeline != RasterPipeline::Deferred)
                throw std::invalid_argument("Hybrid requires Deferred raster visibility");
            if (
              unsigned(value.pipeline) > 1 || unsigned(value.view) > 9 || !std::isfinite(value.debugRange)
              || value.debugRange <= 0 || value.debugRange > 1000000)
                throw std::invalid_argument("Invalid model raster settings; only Forward and Deferred are supported");
            if (value.pipeline == RasterPipeline::Forward && value.view != GBufferView::Final)
                throw std::invalid_argument("G-buffer views require Deferred");
            if (value.pipeline == RasterPipeline::Deferred && rasterSettings.method == AAMethod::MSAA)
                throw std::invalid_argument("Deferred MSAA requires per-sample lighting and is not supported");
            modelRaster = value;
            rasterAA.Reset();
        }
        void SetAntiAliasing(const AntiAliasingSettings& value)
        {
            if (viewportGrid.enabled && (value.method == AAMethod::MSAA || value.split))
                throw std::invalid_argument("Viewport grid does not support MSAA or AA split");
            if (
              mode == RenderMode::Hybrid
              && (value.method == AAMethod::MSAA || value.method == AAMethod::TAA || value.split))
                throw std::invalid_argument("Hybrid supports Off/FXAA/SMAA/SSAA without AA split");
            if (
              HasRasterTransparency(model.get()) && (value.method == AAMethod::MSAA || value.method == AAMethod::TAA || value.split))
                throw std::invalid_argument("Raster transparency supports Off/FXAA/SMAA/SSAA without AA split");
            if (modelRaster.pipeline == RasterPipeline::Deferred && value.method == AAMethod::MSAA)
                throw std::invalid_argument("Deferred MSAA is not supported");
            if (
              static_cast<unsigned>(value.method) > 5 || !std::isfinite(value.historyWeight) || value.historyWeight < 0
              || value.historyWeight > .98f || !std::isfinite(value.zoom) || value.zoom < 1 || value.zoom > 8)
                throw std::invalid_argument("Invalid AA settings");
            if (
              rasterSettings.method != value.method || rasterSettings.historyWeight != value.historyWeight
              || rasterSettings.zoom != value.zoom || rasterSettings.split != value.split)
                rasterAA.Reset();
            rasterSettings = value;
            if (!model && value.method != AAMethod::Off)
            {
                LoadModel(EmptyModelData());
                aaTriangle = true;
            }
        }
        AntiAliasingSettings GetAntiAliasing() const { return rasterSettings; }
        const Image&         GetRasterAAImage() const { return rasterAA.image; }
        void                 EnableGPUFramePresentation(bool enabled) { rasterAA.gpuPresentation = enabled; }
        uint64_t RasterReadbackCount() const { return rasterAA.device ? rasterAA.device->readbackCount : 0; }
        void*    RasterGPUOutput() const { return rasterAA.device ? rasterAA.device->GPUOutput() : nullptr; }
        Image    CaptureRasterFrame()
        {
            if (!rasterAA.device)
                throw std::runtime_error("Draw before capture");
            return rasterAA.device->Capture();
        }
        uint32_t GetAntiAliasingHistoryFrames() const
        {
            return rasterSettings.method == AAMethod::TAA && modelRaster.view == GBufferView::Final ? rasterAA.frames
                                                                                                    : 0;
        }

        void SetPathTracing(const PathTracingSettings& value)
        {
            ValidatePathTracing(value);
            if (value.integrator == PathIntegrator::Metropolis && !GetCapabilities().metropolis)
                throw std::runtime_error("MLT requires a supported GPU; DX12 WARP is not supported");
            if (mode == RenderMode::RayTracing && value.integrator != PathIntegrator::PathTracing && HasRectangleLights(lights))
                throw std::invalid_argument("Rectangle lights require the Path Tracing integrator");
            pathSettings = value;
            pathSession.Reset();
        }
        PathTracingSettings GetPathTracing() const { return pathSettings; }
        void                ResetAccumulation() { pathSession.Reset(); }
        uint32_t            GetAccumulatedSamples() const { return pathSession.Samples(); }
        void                PresentImage(const Image& image)
        {
            if (
              !image.width || !image.height || image.width > 8192 || image.height > 8192
              || image.pixels.size() != size_t(image.width) * image.height * 4)
                throw std::invalid_argument("Image requires width*height RGBA8 pixels, dimensions 1..8192");
            if (!model)
                LoadModel(EmptyModelData());
            presentedImage = image;
        }
        void ClearImage() { presentedImage.reset(); }
        virtual ~Backend()                                          = default;
        virtual void        Resize(uint32_t width, uint32_t height) = 0;
        virtual FrameResult DrawFrame()                             = 0;
        virtual void        WaitIdle()                              = 0;
        virtual void        LoadModel(std::shared_ptr<const ModelData> data)
        {
            ValidateMaterialState(data.get());
            scene.active = false;
            if (data != model)
            {
                rasterAA.Reset();
                aaTriangle = false;
                animation.Load(std::move(data));
                model = animation.Model();
            }
            RebuildRasterInstances();
            if ((model && model->animation) || scene.HasAnimations())
                SetRenderMode(RenderMode::Raster);
        }
        virtual void LoadEnvironment(std::shared_ptr<const EnvironmentData> data)
        {
            rasterAA.Reset();
            environment               = std::move(data);
            const bool sceneWasActive = scene.active;
            LoadModel(model ? model : EmptyModelData());
            scene.active = sceneWasActive;
            RebuildRasterInstances();
        }
        void SetEnvironment(const EnvironmentSettings& value)
        {
            if (std::memcmp(&environmentSettings, &value, sizeof(value)) != 0)
            {
                InvalidateProbes();
                rasterAA.Reset();
            }
            environmentSettings = value;
        }
        EnvironmentSettings GetEnvironment() const { return environmentSettings; }
        void                ProcessWindowEvent(const void* event)
        {
#ifdef NOVA_HAS_UI
            if (panelEnabled && parameterPanel)
                parameterPanel->ProcessWindowEvent(event);
#else
            (void)event;
#endif
        }
        bool EnableParameterPanel(PresentationWindow window, bool enabled)
        {
#ifdef NOVA_HAS_UI
            if (enabled && !parameterPanel)
                parameterPanel = std::make_unique<ParameterPanel>(window);
            if (enabled)
                parameterPanel->CaptureDefaults(camera, directionalLight, environmentSettings);
            if (parameterPanel)
            {
                parameterPanel->Activate();
                auto& io = ImGui::GetIO();
                io.SetAppAcceptingEvents(enabled);
                if (!enabled)
                {
                    io.ClearEventsQueue();
                    io.ClearInputKeys();
                    io.ClearInputMouse();
                }
            }
            panelEnabled = enabled;
            return true;
#else
            (void)window;
            return !enabled;
#endif
        }
        bool UIWantsMouse() const
        {
#ifdef NOVA_HAS_UI
            return panelEnabled && parameterPanel && parameterPanel->WantsMouse();
#else
            return false;
#endif
        }
        bool UIWantsKeyboard() const
        {
#ifdef NOVA_HAS_UI
            return panelEnabled && parameterPanel && parameterPanel->WantsKeyboard();
#else
            return false;
#endif
        }
        std::array<float, 4> GetClearColor() const { return clearColor; }
        void                 SetClearColor(const std::array<float, 4>& value)
        {
            if (clearColor != value)
                rasterAA.Reset();
            const bool refreshGrid = viewportGrid.enabled && clearColor != value;
            clearColor = value;
            if (refreshGrid)
                RebuildRasterInstances(false);
        }
        OrbitCamera GetCamera() const { return camera; }
        Camera      GetViewCamera() const { return viewCamera ? *viewCamera : CameraFromOrbit(camera); }
        void        SetViewCamera(const Camera& value)
        {
            const auto next = ValidateViewCamera(value);
            if (viewCamera && SameCamera(*viewCamera, next))
                return;
            const auto old             = GetViewCamera();
            float      distanceSquared = 0, orientationDot = 0;
            for (unsigned i = 0; i < 3; ++i)
                distanceSquared += (old.position[i] - next.position[i]) * (old.position[i] - next.position[i]);
            for (unsigned i = 0; i < 4; ++i)
                orientationDot += old.orientation[i] * next.orientation[i];
            const bool preserve =
              mode == RenderMode::Hybrid && HasHybridTemporalHistory() && old.projection == next.projection
              && old.verticalFov == next.verticalFov && old.orthographicHeight == next.orthographicHeight
              && old.nearPlane == next.nearPlane && old.farPlane == next.farPlane && old.exposure == next.exposure
              && distanceSquared <= 4 && std::abs(orientationDot) > .98480775f;
            viewCamera = next;
            if (!preserve)
                rasterAA.Reset();
            pathSession.Reset();
        }
        void SetViewport(const std::optional<Viewport>& value)
        {
            ValidateViewport(value);
            if (SameViewport(viewport, value))
                return;
            viewport = value;
            rasterAA.Reset();
            pathSession.Reset();
        }
        std::optional<Viewport> GetViewport() const { return viewport; }
        Viewport                SceneViewport(uint32_t width, uint32_t height) const
        {
#ifdef NOVA_HAS_UI
            if (!viewport && panelEnabled && parameterPanel && assets.config.sceneViewport)
            {
                const auto rect  = assets.config.sceneViewport();
                const auto scale = ImGui::GetIO().DisplayFramebufferScale;
                for (float v : rect)
                    if (!std::isfinite(v))
                        throw std::invalid_argument("UI scene viewport must be finite");
                auto pixel = [](float v, float scale) {
                    return uint32_t(std::clamp(std::round(double(v) * scale), 0.0, double(UINT32_MAX)));
                };
                return ResolveViewport(
                  Viewport{
                    pixel(rect[0], scale.x), pixel(rect[1], scale.y), pixel(rect[2], scale.x), pixel(rect[3], scale.y)},
                  width,
                  height);
            }
#endif
            return ResolveViewport(viewport, width, height, SceneTopInset(height));
        }

        void SetDirectionalLight(const DirectionalLight& value)
        {
            if (lightCollectionActive || std::memcmp(&directionalLight, &value, sizeof(value)) != 0)
                rasterAA.Reset();
            directionalLight      = value;
            lightCollectionActive = false;
            lights.clear();
            RebuildRasterInstances();
            pathSession.Reset();
        }
        DirectionalLight GetDirectionalLight() const { return directionalLight; }
        void             SetLighting(LightingMode value)
        {
            if (lighting != value)
            {
                InvalidateProbes();
                rasterAA.Reset();
            }
            lighting = value;
        }
        void SetCamera(const OrbitCamera& value)
        {
            if (viewCamera)
                rasterAA.Reset();
            viewCamera.reset();
            if (
              std::abs(value.yaw - camera.yaw) > 20 || std::abs(value.pitch - camera.pitch) > 20
              || std::abs(value.distance - camera.distance) > 2 || value.exposure != camera.exposure
              || value.target != camera.target)
                rasterAA.Reset();
            camera = value;
        }

      protected:
        uint32_t SceneTopInset(uint32_t height) const
        {
#ifdef NOVA_HAS_UI
            if (panelEnabled && parameterPanel)
            {
                const auto& io = ImGui::GetIO();
                const float inset =
                  std::isfinite(assets.config.sceneTopInset) ? std::clamp(assets.config.sceneTopInset, 0.f, 256.f) : 0;
                const float pixels = inset * io.DisplayFramebufferScale.y;
                return std::min(height > 0 ? height - 1 : 0, uint32_t(pixels));
            }
#endif
            return 0;
        }
        AntiAliasingSettings             rasterSettings;
        PostProcessingSettings           postSettings;
        std::shared_ptr<const ModelData> singleBVHModel;
        std::shared_ptr<PickMesh>        singleBVH;
        uint64_t                         singleBVHRevision = 0;
        detail::RasterAA                 rasterAA;
        bool                             aaTriangle = false;
        std::optional<Image>             presentedImage;
        RenderMode                       mode = RenderMode::Raster;
        PathTracingSettings              pathSettings;
        PathSession                      pathSession;
        GraphicsAPI                      pathAPI = GraphicsAPI::Auto;
        RendererConfig                   pathConfig;
        const ModelImage*                DrawPathFrame(uint32_t width, uint32_t height, bool presentHalfShadows = false)
        {
            if (presentedImage)
                return &*presentedImage;
            if (mode != RenderMode::RayTracing)
            {
                const bool halfShadows = mode == RenderMode::Raster && scene.active && shadowSettings.enabled
                                         && shadowSettings.halfResolution && lighting == LightingMode::PBR
                                         && rasterSettings.method != AAMethod::MSAA && !aaTriangle
                                         && modelRaster.view == GBufferView::Final;
                if (
                  !halfShadows && rasterSettings.method == AAMethod::Off && !aaTriangle && !postSettings.enabled
                  && modelRaster.pipeline == RasterPipeline::Forward && !HasRasterTransparency(model.get())
                  && !HasSceneOutlines() && !(viewportGrid.enabled && model))
                    return nullptr;
                if (modelRaster.pipeline == RasterPipeline::Deferred && (!model || aaTriangle))
                    throw std::runtime_error("Deferred requires a model or scene");
                if (!rasterAA.device)
                    CreateRasterAADevice();
                rasterAA.current = MakeSceneUniforms(
                  *model,
                  GetViewCamera(),
                  float(width) / height,
                  lighting,
                  directionalLight,
                  environment.get(),
                  environmentSettings);
                rasterAA.current.lightDirection[3] = MaterialMode();
                ApplyRasterSettings(rasterAA.current);
                rasterAA.current.irradiance[1][3] = mode == RenderMode::Hybrid ? 1.f : 0.f;
                rasterAA.current.irradiance[2][3] = float(hybrid.shadowSamples);
                rasterAA.current.irradiance[4][3] = halfShadows ? 2.f : (hybrid.shadows ? 1.f : 0.f);
                const bool temporalShadows        = mode == RenderMode::Hybrid && hybrid.shadows
                                             && hybrid.shadowTemporalReconstruction && hybrid.view == HybridView::Final
                                             && modelRaster.view == GBufferView::Final;
                const float frame = float(rasterAA.frames + 1);
                rasterAA.current.skyParams[2] =
                  mode == RenderMode::Hybrid && hybrid.ambientOcclusion && hybrid.halfResolutionAO
                    && hybrid.view == HybridView::Final && modelRaster.view == GBufferView::Final ? -frame : 0.f;
                rasterAA.current.irradiance[5][3] =
                  mode == RenderMode::Hybrid && hybrid.view == HybridView::Shadows
                    ? float(hybrid.shadowLight + 1)
                    : ((temporalShadows || TemporalRasterShadows()) ? -frame : 0.f);
                rasterAA.current.irradiance[6][3] =
                  mode == RenderMode::Hybrid && hybrid.temporalReconstruction ? frame : 0.f;
                // Negative frame indices rotate reflection rays only.
                if (mode == RenderMode::Hybrid && hybrid.reflections && hybrid.halfResolutionReflections
                    && hybrid.reflectionDenoising && !hybrid.temporalReconstruction)
                    rasterAA.current.irradiance[6][3] = -frame;
                const bool debug = modelRaster.view != GBufferView::Final;
                rasterAA.current.irradiance[0][3] =
                  !debug && !(mode == RenderMode::Hybrid && hybrid.view != HybridView::Final) && postSettings.enabled
                    ? 1.f
                    : 0.f;
                rasterAA.current.irradiance[7][3] = modelRaster.debugRange;
                rasterAA.current.irradiance[8][3] = float(modelRaster.view);
                auto effectiveRaster = modelRaster;
                if (halfShadows || (viewportGrid.enabled && model && !aaTriangle))
                    effectiveRaster.pipeline = RasterPipeline::Deferred;
                const auto& image = rasterAA.Render(
                  width,
                  height,
                  rasterSettings,
                  ClearColorForTarget(true),
                  aaTriangle,
                  postSettings,
                  effectiveRaster,
                  HasRasterTransparency(model.get()),
                  mode == RenderMode::Hybrid,
                  mode == RenderMode::Hybrid && hybrid.view != HybridView::Final,
                  hybrid,
                  lightCollectionActive ? lights.size() : 1,
                  HasSceneOutlines() ? &sceneOutlines : nullptr,
                  !(environment && environmentSettings.showBackground) && !viewportGrid.enabled,
                  halfShadows,
                  halfShadows && presentHalfShadows,
                  TemporalRasterShadows() ? shadowSettings.samples : 0u,
                  shadowSettings.adaptiveSampling);
                rasterAA.previousJoints = model->jointMatrices;
                return &image;
            }
            const auto uniform = MakeSceneUniforms(
              *model,
              GetViewCamera(),
              float(width) / height,
              LightingMode::PBR,
              directionalLight,
              environment.get(),
              environmentSettings);
            auto rayModel = scene.active ? scene.RayModel() : model;
            return &pathSession.Render(
              rayModel,
              environment,
              uniform,
              pathSettings,
              ClearColorForTarget(true),
              width,
              height,
              nullptr,
              lightCollectionActive ? &lights : nullptr,
              shadowSettings);
        }

        virtual void         CreateRasterAADevice() { throw std::runtime_error("Raster AA backend not implemented"); }
        std::array<float, 4> ClearColorForTarget(bool srgb) const
        {
            auto result = clearColor;
            if (srgb)
                for (int k = 0; k < 3; ++k)
                    result[k] = SRGBToLinear(result[k]);
            return result;
        }
        std::array<float, 4> clearColor{0.025f, 0.035f, 0.055f, 1};
#ifdef NOVA_HAS_UI
        std::unique_ptr<ParameterPanel> parameterPanel;
        bool                            panelEnabled = false;
        void                            DrawParameterPanel()
        {
            const auto previous       = animation.state;
            const auto previousAA     = rasterSettings;
            const auto previousRaster = modelRaster;
            const auto previousHybrid = hybrid;
            const auto oldClear       = clearColor;
            const auto oldCamera      = camera;
            const auto oldLight       = directionalLight;
            const auto oldLighting    = lighting;
            const auto oldEnvironment = environmentSettings;
            parameterPanel->Draw(
              bool(model) && !aaTriangle,
              lighting,
              camera,
              directionalLight,
              clearColor,
              bool(environment),
              environmentSettings,
              assets,
              mode,
              model && !model->vertices.empty() ? GetCapabilities() : RendererCapabilities{},
              pathSettings,
              pathSession.Samples(),
              animation.Clips(),
              animation.state,
              rasterSettings,
              modelRaster,
              hybrid,
              GetHybridCapabilities());
            if (
              previousHybrid.probeBounds != hybrid.probeBounds || previousHybrid.shadows != hybrid.shadows
              || previousHybrid.shadowSamples != hybrid.shadowSamples || previousHybrid.view != hybrid.view
              || previousHybrid.shadowLight != hybrid.shadowLight
              || previousHybrid.ambientOcclusion != hybrid.ambientOcclusion
              || previousHybrid.halfResolutionAO != hybrid.halfResolutionAO
              || previousHybrid.blueNoiseAO != hybrid.blueNoiseAO
              || previousHybrid.blueNoiseShadows != hybrid.blueNoiseShadows
              || previousHybrid.blueNoiseReflections != hybrid.blueNoiseReflections
              || previousHybrid.aoRadius != hybrid.aoRadius || previousHybrid.aoStrength != hybrid.aoStrength
              || previousHybrid.aoSamples != hybrid.aoSamples || previousHybrid.reflections != hybrid.reflections
              || previousHybrid.reflectionDistance != hybrid.reflectionDistance
              || previousHybrid.probeSkyLighting != hybrid.probeSkyLighting
              || previousHybrid.probeMultiBounce != hybrid.probeMultiBounce || previousHybrid.probeGI != hybrid.probeGI
              || previousHybrid.probeReflectionLighting != hybrid.probeReflectionLighting
              || previousHybrid.probeRoughReflections != hybrid.probeRoughReflections
              || previousHybrid.probeSharedRays != hybrid.probeSharedRays
              || previousHybrid.probeOctahedral != hybrid.probeOctahedral
              || previousHybrid.diffuseBounce != hybrid.diffuseBounce
              || previousHybrid.reflectionStrength != hybrid.reflectionStrength
              || previousHybrid.reflectionSamples != hybrid.reflectionSamples
              || previousHybrid.halfResolutionReflections != hybrid.halfResolutionReflections
              || previousHybrid.reflectionDenoising != hybrid.reflectionDenoising
              || previousHybrid.reflectionSVGF != hybrid.reflectionSVGF
              || previousHybrid.mirrorReflections != hybrid.mirrorReflections
              || previousHybrid.reflectionHitReprojection != hybrid.reflectionHitReprojection
              || previousHybrid.clearcoatReflections != hybrid.clearcoatReflections
              || previousHybrid.temporalReconstruction != hybrid.temporalReconstruction
              || previousHybrid.shadowTemporalReconstruction != hybrid.shadowTemporalReconstruction
              || previousHybrid.shadowSVGF != hybrid.shadowSVGF
              || previousHybrid.halfResolutionShadows != hybrid.halfResolutionShadows
              || previousHybrid.historyWeight != hybrid.historyWeight)
            {
                RebuildRasterInstances(
                  previousHybrid.probeGI != hybrid.probeGI || previousHybrid.probeBounds != hybrid.probeBounds
                  || previousHybrid.probeSkyLighting != hybrid.probeSkyLighting
                  || previousHybrid.probeMultiBounce != hybrid.probeMultiBounce
                  || previousHybrid.probeSharedRays != hybrid.probeSharedRays
                  || previousHybrid.probeOctahedral != hybrid.probeOctahedral);
                rasterAA.Reset();
            }
            if (
              oldCamera.yaw != camera.yaw || oldCamera.pitch != camera.pitch || oldCamera.distance != camera.distance
              || oldCamera.target != camera.target || oldCamera.exposure != camera.exposure)
            {
                viewCamera.reset();
                rasterAA.Reset();
                pathSession.Reset();
            }
            if (lightCollectionActive)
                directionalLight = oldLight;
            if (
              previousRaster.pipeline != modelRaster.pipeline || previousRaster.view != modelRaster.view
              || previousRaster.debugRange != modelRaster.debugRange)
                rasterAA.Reset();
            const auto nextAA = rasterSettings;
            rasterSettings    = previousAA;
            if (nextAA.method != previousAA.method)
                SetAntiAliasing(nextAA);
            if (
              oldClear != clearColor || oldCamera.exposure != camera.exposure
              || std::abs(oldCamera.yaw - camera.yaw) > 20 || std::abs(oldCamera.pitch - camera.pitch) > 20
              || std::abs(oldCamera.distance - camera.distance) > 2 || oldLight.direction != directionalLight.direction
              || oldLight.color != directionalLight.color || oldLight.intensity != directionalLight.intensity
              || oldEnvironment.rotation != environmentSettings.rotation
              || oldEnvironment.intensity != environmentSettings.intensity
              || oldEnvironment.backgroundIntensity != environmentSettings.backgroundIntensity
              || oldEnvironment.showBackground != environmentSettings.showBackground)
                rasterAA.Reset();
            if (
              oldLighting != lighting || oldLight.direction != directionalLight.direction
              || oldLight.color != directionalLight.color || oldLight.intensity != directionalLight.intensity
              || oldEnvironment.rotation != environmentSettings.rotation
              || oldEnvironment.intensity != environmentSettings.intensity)
                InvalidateProbes();
            if (previous.clip != animation.state.clip || std::abs(previous.time - animation.state.time) > .25f)
                rasterAA.Reset();
            if (previous.clip != animation.state.clip || previous.time != animation.state.time)
                animation.Apply();
        }
#endif
        std::shared_ptr<const EnvironmentData> environment;
        EnvironmentSettings                    environmentSettings;
        std::shared_ptr<const ModelData>       model;
        OrbitCamera                            camera;
        std::optional<Camera>                  viewCamera;
        std::optional<Viewport>                viewport;
        DirectionalLight                       directionalLight;
        LightingMode                           lighting = LightingMode::Unlit;

      public:
        virtual uint32_t ValidationErrorCount() const = 0;
    };
    std::unique_ptr<Backend> CreateVulkanBackend(PresentationWindow, const RendererConfig&);
#ifdef __APPLE__
    std::unique_ptr<Backend> CreateMetalBackend(PresentationWindow, const RendererConfig&);
#endif
#ifdef _WIN32
    std::unique_ptr<Backend> CreateD3D12Backend(PresentationWindow, const RendererConfig&);
#endif
} // namespace render::detail

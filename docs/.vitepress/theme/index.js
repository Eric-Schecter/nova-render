import InkStudy from './InkStudy.vue'
import OceanPlayground from './OceanPlayground.vue'
import ValleyStudy from "./ValleyStudy.vue"
import EnvironmentStudy from './EnvironmentStudy.vue'
import SkinStudy from './SkinStudy.vue'
import ToonPlayground from './ToonPlayground.vue'
import MaterialAlphaPlayground from './MaterialAlphaPlayground.vue'
import PipelinePlayground from './PipelinePlayground.vue'
import MaterialPlayground from './MaterialPlayground.vue'
import PickingPlayground from './PickingPlayground.vue'
import CameraPlayground from './CameraPlayground.vue'
import ScenePlayground from './ScenePlayground.vue'
import './custom.css'
import DefaultTheme from 'vitepress/theme'
import ModelPlayground from './ModelPlayground.vue'
import ShaderPlayground from './ShaderPlayground.vue'
import ReflectionProbePlayground from './ReflectionProbePlayground.vue'
import PlanarReflectionPlayground from './PlanarReflectionPlayground.vue'
import ScreenSpaceReflectionPlayground from './ScreenSpaceReflectionPlayground.vue'
import PostProcessingPlayground from './PostProcessingPlayground.vue'
import ShadowPlayground from './ShadowPlayground.vue'
import AntiAliasingPlayground from './AntiAliasingPlayground.vue'
export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('OceanPlayground', OceanPlayground)
    app.component('InkStudy', InkStudy)
    app.component('PipelinePlayground', PipelinePlayground)
    app.component('MaterialAlphaPlayground', MaterialAlphaPlayground)
    app.component('MaterialPlayground', MaterialPlayground)
    app.component('PickingPlayground', PickingPlayground)
    app.component('CameraPlayground', CameraPlayground)
    app.component('ScenePlayground', ScenePlayground)
    app.component('ShaderPlayground', ShaderPlayground)
    app.component('AntiAliasingPlayground', AntiAliasingPlayground)
    app.component('ReflectionProbePlayground', ReflectionProbePlayground)
    app.component('PlanarReflectionPlayground', PlanarReflectionPlayground)
    app.component('ScreenSpaceReflectionPlayground', ScreenSpaceReflectionPlayground)
    app.component('PostProcessingPlayground', PostProcessingPlayground)
    app.component('ShadowPlayground', ShadowPlayground)
    app.component('ModelPlayground', ModelPlayground)
    app.component('ToonPlayground', ToonPlayground)
    app.component('SkinStudy', SkinStudy)
    app.component('EnvironmentStudy', EnvironmentStudy)
    app.component('ValleyStudy', ValleyStudy)
  },
}

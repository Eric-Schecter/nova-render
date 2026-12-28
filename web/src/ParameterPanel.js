import { gBufferViews } from './RasterPipeline.js'
// Optional single-view DOM overlay.
const dark = [0.025, 0.035, 0.055, 1]
const light = [0.8, 0.85, 0.95, 1]
const styles = `
.nova-viewport{position:relative;width:100%;isolation:isolate}
.nova-render-surface{position:relative;width:100%;min-width:0}
.nova-panel{position:absolute;z-index:1;top:12px;right:12px;width:250px;max-width:calc(100% - 24px);max-height:calc(100% - 24px);overflow:auto;overscroll-behavior:contain;background:#181e29f5;border:1px solid #3c4659;border-radius:7px;color:#e1e6f0;box-shadow:0 4px 16px #0004;font:12px/1.4 system-ui,sans-serif;text-align:left;color-scheme:dark}
.nova-panel *{box-sizing:border-box}
.nova-panel button,.nova-panel select,.nova-panel input{font:inherit;color:inherit}
.nova-panel button{cursor:pointer;background:#29364e;border:1px solid #465776;border-radius:4px;padding:4px 8px}
.nova-panel button:focus-visible,.nova-panel select:focus-visible,.nova-panel input:focus-visible{outline:2px solid #86a6ff;outline-offset:2px}
.nova-panel .nova-panel-toggle{position:sticky;top:0;z-index:1;display:block;width:100%;border:0;border-radius:0;padding:8px 10px;background:#25324b;text-align:left;font-weight:600}
.nova-panel-body{padding:10px}.nova-panel-body[hidden]{display:none}
.nova-panel fieldset{min-width:0;padding:8px 0;margin:0;border:0;border-bottom:1px solid #354056}
.nova-panel fieldset:last-child{border-bottom:0}.nova-panel legend{padding:0;font-weight:600;color:#b9ccff}
.nova-panel label{display:flex;flex-direction:column;gap:3px;margin:6px 0;color:inherit}
.nova-panel .nova-panel-caption{display:flex;justify-content:space-between;gap:8px}
.nova-panel .nova-panel-value{font-variant-numeric:tabular-nums;color:#b4c4de}
.nova-panel input[type=range]{display:block;width:100%;margin:2px 0;accent-color:#819eff}
.nova-panel select{width:100%;background:#25324b;padding:4px;border:1px solid #465776;border-radius:4px}
.nova-panel .nova-panel-check{flex-direction:row;align-items:center;gap:6px}
.nova-panel select:disabled{opacity:.5}
.nova-panel .nova-panel-rgb{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}
`
const degrees = (value) => (value * 180) / Math.PI
const angles = (direction) => ({
  azimuth: degrees(Math.atan2(direction[0], direction[2])),
  elevation: degrees(Math.atan2(direction[1], Math.hypot(direction[0], direction[2]))),
})
export function attachParameterPanel(
  canvas,
  adapter,
  { onError, models = [], environments = [] } = {},
) {
  const copyChoices = (choices) => {
    if (!Array.isArray(choices)) throw Error('Asset choices must be arrays')
    return choices.map((choice) => {
      if (
        !choice ||
        typeof choice.name !== 'string' ||
        !choice.name.trim() ||
        typeof choice.url !== 'string' ||
        !choice.url.trim()
      )
        throw Error('Asset choices require a name and URL')
      return { name: choice.name, url: choice.url }
    })
  }
  models = copyChoices(models)
  environments = copyChoices(environments)
  if (!canvas.parentNode) throw Error('Parameter panel requires an attached canvas')
  if (onError != null && typeof onError !== 'function') throw Error('onError must be a function')
  let style = document.getElementById('nova-panel-style')
  if (!style) {
    style = document.createElement('style')
    style.id = 'nova-panel-style'
    document.head.append(style)
  }
  if (style.textContent !== styles) style.textContent = styles
  const wrapper = document.createElement('div')
  wrapper.className = 'nova-viewport'
  if (canvas.style.width && canvas.style.width !== '100%') {
    wrapper.style.width = canvas.style.width
    wrapper.style.maxWidth = '100%'
  }
  canvas.before(wrapper)
  const surface = document.createElement('div')
  surface.className = 'nova-render-surface'
  wrapper.append(surface)
  surface.append(canvas)
  const panel = document.createElement('section')
  panel.className = 'nova-panel'
  panel.setAttribute('aria-label', 'Parameters')
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'nova-panel-toggle'
  const body = document.createElement('div')
  body.className = 'nova-panel-body'
  panel.append(toggle, body)
  wrapper.append(panel)
  const events = new AbortController(),
    initialCamera = adapter.getCamera?.(),
    initialLight = adapter.getLight?.(),
    initialEnvironment = adapter.getEnvironment?.()
  let disposed = false,
    frame = 0,
    mode = '',
    collapsed = false,
    loading = false
  let fieldEvents = new AbortController()
  const fields = new Map()
  const report = (error) => {
    if (!disposed) {
      if (onError) onError(error)
      else console.error('[Nova parameter panel]', error)
    }
  }
  function draw() {
    if (frame || disposed) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!disposed) Promise.resolve().then(adapter.drawFrame).catch(report)
    })
  }
  function change(action) {
    try {
      action()
      refresh()
      draw()
    } catch (error) {
      report(error)
    }
  }
  function setCollapsed(value) {
    collapsed = value
    body.hidden = value
    toggle.textContent = value ? 'Parameters ▸' : 'Parameters ▾'
    toggle.setAttribute('aria-expanded', String(!value))
    toggle.setAttribute('aria-label', value ? 'Show parameters' : 'Collapse parameters')
  }
  toggle.addEventListener('click', () => setCollapsed(!collapsed), { signal: events.signal })
  for (const event of ['pointerdown', 'wheel', 'keydown'])
    panel.addEventListener(event, (event) => event.stopPropagation(), { signal: events.signal })
  function group(title) {
    const element = document.createElement('fieldset'),
      legend = document.createElement('legend')
    legend.textContent = title
    element.append(legend)
    body.append(element)
    return element
  }
  function slider(parent, key, caption, label, min, max, step, update) {
    const row = document.createElement('label'),
      heading = document.createElement('span'),
      output = document.createElement('span'),
      input = document.createElement('input')
    heading.className = 'nova-panel-caption'
    output.className = 'nova-panel-value'
    heading.append(caption, output)
    Object.assign(input, { type: 'range', min, max, step })
    input.setAttribute('aria-label', label)
    input.addEventListener('input', () => change(() => update(Number(input.value))), {
      signal: fieldEvents.signal,
    })
    row.append(heading, input)
    parent.append(row)
    fields.set(key, { input, output })
  }
  function reset(parent, label, action) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent =
      label === 'Reset accumulation'
        ? 'Reset accumulation'
        : label === 'Reset camera'
          ? 'Reset camera'
          : label === 'Reset environment'
            ? 'Reset environment'
            : 'Reset light'
    button.setAttribute('aria-label', label)
    button.addEventListener('click', () => change(action), { signal: fieldEvents.signal })
    parent.append(button)
  }
  function direction(key, value) {
    const current = adapter.getLight(),
      next = { ...angles(current.direction), [key]: value }
    const a = (next.azimuth * Math.PI) / 180,
      b = (next.elevation * Math.PI) / 180
    adapter.setLight({
      ...current,
      direction: [Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a)],
    })
  }
  function assetSelect(parent, key, caption, aria, choices, load) {
    if (!choices.length) return
    const label = document.createElement('label'),
      input = document.createElement('select')
    label.textContent = caption
    input.setAttribute('aria-label', aria)
    for (const choice of choices) {
      const option = document.createElement('option')
      option.value = choice.url
      option.textContent = choice.name
      input.append(option)
    }
    label.append(input)
    parent.append(label)
    fields.set(key, { input, asset: true })
    input.addEventListener(
      'change',
      async () => {
        if (loading || disposed) return
        const url = input.value
        loading = true
        refresh()
        try {
          await load(url)
          if (!disposed) draw()
        } catch (error) {
          report(error)
        } finally {
          loading = false
          refresh()
        }
      },
      { signal: fieldEvents.signal },
    )
  }
  function build(current) {
    fieldEvents.abort()
    fieldEvents = new AbortController()
    body.replaceChildren()
    fields.clear()
    if (adapter.getRasterSettings && current.camera) {
      const renderer = group('Raster pipeline')
      for (const [key, label, values, labels] of [
        ['pipeline', 'Raster pipeline', ['forward', 'deferred'], ['Forward', 'Deferred']],
        [
          'view',
          'G-buffer view',
          gBufferViews,
          [
            'Final lighting',
            'Base color',
            'World normal',
            'Geometric normal',
            'Linear depth',
            'Roughness',
            'Metallic',
            'Occlusion',
            'Emissive',
            'World position',
          ],
        ],
      ]) {
        const field = document.createElement('label'),
          input = document.createElement('select')
        field.textContent = label
        input.setAttribute('aria-label', label)
        values.forEach((v, i) => {
          const o = document.createElement('option')
          o.value = v
          o.textContent = labels[i]
          input.append(o)
        })
        input.addEventListener(
          'change',
          () =>
            change(() =>
              adapter.setRasterSettings(
                key === 'pipeline'
                  ? { pipeline: input.value, view: 'final' }
                  : { view: input.value },
              ),
            ),
          { signal: fieldEvents.signal },
        )
        field.append(input)
        renderer.append(field)
        fields.set('raster_' + key, { input })
      }
      slider(renderer, 'raster_debugRange', 'Debug range', 'Debug range', 0.1, 200, 0.1, (v) =>
        adapter.setRasterSettings({ debugRange: v }),
      )
      const note = document.createElement('small')
      note.textContent = 'Deferred: no MSAA. Diagnostics bypass AA and post-processing.'
      renderer.append(note)
    }
    if (adapter.getAntiAliasing) {
      const renderer = group('Anti-aliasing'),
        label = document.createElement('label'),
        select = document.createElement('select')
      label.textContent = 'Algorithm'
      select.setAttribute('aria-label', 'Anti-aliasing method')
      for (const [value, text] of [
        ['off', 'Off'],
        ['fxaa', 'FXAA'],
        ['smaa', 'SMAA 1x'],
        ['msaa', 'MSAA 4x'],
        ['ssaa', 'SSAA 2×2'],
        ['taa', 'TAA'],
      ]) {
        const option = document.createElement('option')
        option.value = value
        option.textContent = text
        select.append(option)
      }
      select.addEventListener(
        'change',
        () => change(() => adapter.setAntiAliasing({ method: select.value })),
        { signal: fieldEvents.signal },
      )
      label.append(select)
      renderer.append(label)
      fields.set('aaMethod', { input: select })
    }
    if (current.camera && adapter.getRenderMode) {
      const renderer = group('Renderer'),
        label = document.createElement('label'),
        select = document.createElement('select')
      label.textContent = 'Mode'
      select.setAttribute('aria-label', 'Render mode')
      const capabilities = adapter.getCapabilities()
      for (const [value, text] of [
        ['raster', 'Raster'],
        ['ray-tracing', 'Ray tracing'],
        ['hybrid', 'Hybrid'],
      ]) {
        const option = document.createElement('option')
        option.value = value
        option.textContent = text
        if (value === 'ray-tracing' && !capabilities.pathTracing) {
          option.disabled = true
          option.title = capabilities.reason
        }
        if (value === 'hybrid') {
          const caps = adapter.getHybridCapabilities?.(),
            aa = adapter.getAntiAliasing()
          option.disabled =
            !caps?.supported ||
            ['msaa', 'taa'].includes(aa.method) ||
            aa.split ||
            !!adapter.getAmbientOcclusion?.().enabled
          option.title = caps?.reason || ''
        }
        select.append(option)
      }
      select.value = adapter.getRenderMode()
      select.title = capabilities.reason
      select.addEventListener('change', () => change(() => adapter.setRenderMode(select.value)), {
        signal: fieldEvents.signal,
      })
      label.append(select)
      renderer.append(label)
      fields.set('renderMode', { input: select })
      if (adapter.getRenderMode() === 'hybrid' && adapter.getHybrid) {
        const h = adapter.getHybrid(),
          row = document.createElement('label'),
          toggle = document.createElement('input')
        row.textContent = 'Hybrid shadows'
        toggle.type = 'checkbox'
        toggle.checked = h.shadows
        toggle.setAttribute('aria-label', 'Hybrid shadows')
        toggle.addEventListener(
          'change',
          () => change(() => adapter.setHybrid({ shadows: toggle.checked })),
          { signal: fieldEvents.signal },
        )
        row.prepend(toggle)
        renderer.append(row)
        fields.set('hybrid_shadows', { input: toggle })
        slider(
          renderer,
          'hybrid_shadowSamples',
          'Shadow rays/pixel/light',
          'Shadow rays per pixel per light',
          1,
          16,
          1,
          (v) => adapter.setHybrid({ shadowSamples: v }),
        )
        const aoRow = document.createElement('label'),
          aoToggle = document.createElement('input')
        aoRow.textContent = 'Hybrid ambient occlusion'
        aoToggle.type = 'checkbox'
        aoToggle.setAttribute('aria-label', 'Hybrid ambient occlusion')
        aoToggle.checked = h.ambientOcclusion
        aoToggle.addEventListener(
          'change',
          () => change(() => adapter.setHybrid({ ambientOcclusion: aoToggle.checked })),
          { signal: fieldEvents.signal },
        )
        aoRow.prepend(aoToggle)
        renderer.append(aoRow)
        fields.set('hybrid_ambientOcclusion', { input: aoToggle })
        slider(renderer, 'hybrid_aoRadius', 'AO radius', 'AO radius', 0.01, 10, 0.01, (v) =>
          adapter.setHybrid({ aoRadius: v }),
        )
        slider(renderer, 'hybrid_aoStrength', 'AO strength', 'AO strength', 0, 4, 0.05, (v) =>
          adapter.setHybrid({ aoStrength: v }),
        )
        slider(renderer, 'hybrid_aoSamples', 'AO rays/pixel', 'AO rays per pixel', 1, 32, 1, (v) =>
          adapter.setHybrid({ aoSamples: v }),
        )
        const halfAORow = document.createElement('label'),
          halfAOToggle = document.createElement('input')
        halfAORow.textContent = 'Half-resolution Hybrid AO'
        halfAOToggle.type = 'checkbox'
        halfAOToggle.setAttribute('aria-label', 'Half-resolution Hybrid AO')
        halfAOToggle.checked = h.halfResolutionAO
        halfAOToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ halfResolutionAO: halfAOToggle.checked })),
        )
        halfAORow.prepend(halfAOToggle)
        renderer.append(halfAORow)
        fields.set('hybrid_halfResolutionAO', { input: halfAOToggle })
        const blueNoiseAORow = document.createElement('label'),
          blueNoiseAOToggle = document.createElement('input')
        blueNoiseAORow.textContent = 'AO blue noise'
        blueNoiseAOToggle.type = 'checkbox'
        blueNoiseAOToggle.setAttribute('aria-label', 'AO blue noise')
        blueNoiseAOToggle.checked = h.blueNoiseAO
        blueNoiseAOToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ blueNoiseAO: blueNoiseAOToggle.checked })),
        )
        blueNoiseAORow.prepend(blueNoiseAOToggle)
        renderer.append(blueNoiseAORow)
        fields.set('hybrid_blueNoiseAO', { input: blueNoiseAOToggle })
        for (const [key, label] of [
          ['blueNoiseShadows', 'Shadow blue noise'],
          ['blueNoiseReflections', 'Reflection blue noise'],
        ]) {
          const row = document.createElement('label'),
            toggle = document.createElement('input')
          row.textContent = label
          toggle.type = 'checkbox'
          toggle.setAttribute('aria-label', label)
          toggle.checked = h[key]
          toggle.addEventListener('change', () =>
            change(() => adapter.setHybrid({ [key]: toggle.checked })),
          )
          row.prepend(toggle)
          renderer.append(row)
          fields.set('hybrid_' + key, { input: toggle })
        }
        const probeRow = document.createElement('label'),
          probeToggle = document.createElement('input')
        probeRow.textContent = 'DDGI probes'
        probeToggle.type = 'checkbox'
        probeToggle.setAttribute('aria-label', 'DDGI probes')
        probeToggle.checked = h.probeGI
        probeToggle.addEventListener(
          'change',
          () => change(() => adapter.setHybrid({ probeGI: probeToggle.checked })),
          { signal: fieldEvents.signal },
        )
        probeRow.prepend(probeToggle)
        renderer.append(probeRow)
        fields.set('hybrid_probeGI', { input: probeToggle })
        const sharedRaysRow = document.createElement('label'),
          sharedRaysToggle = document.createElement('input')
        sharedRaysRow.textContent = 'DDGI shared rays'
        sharedRaysToggle.type = 'checkbox'
        sharedRaysToggle.setAttribute('aria-label', 'DDGI shared rays')
        sharedRaysToggle.checked = h.probeSharedRays
        sharedRaysToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ probeSharedRays: sharedRaysToggle.checked })),
        )
        sharedRaysRow.prepend(sharedRaysToggle)
        renderer.append(sharedRaysRow)
        fields.set('hybrid_probeSharedRays', { input: sharedRaysToggle })
        const octahedralRow = document.createElement('label'),
          octahedralToggle = document.createElement('input')
        octahedralRow.textContent = 'DDGI octahedral probes'
        octahedralToggle.type = 'checkbox'
        octahedralToggle.setAttribute('aria-label', 'DDGI octahedral probes')
        octahedralToggle.checked = h.probeOctahedral
        octahedralToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ probeOctahedral: octahedralToggle.checked })),
        )
        octahedralRow.prepend(octahedralToggle)
        renderer.append(octahedralRow)
        fields.set('hybrid_probeOctahedral', { input: octahedralToggle })
        const probeSkyRow = document.createElement('label'),
          probeSkyToggle = document.createElement('input')
        probeSkyRow.textContent = 'DDGI sky lighting'
        probeSkyToggle.type = 'checkbox'
        probeSkyToggle.setAttribute('aria-label', 'DDGI sky lighting')
        probeSkyToggle.checked = h.probeSkyLighting
        probeSkyToggle.disabled = probeToggle.disabled || !h.probeGI
        probeSkyToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ probeSkyLighting: probeSkyToggle.checked })),
        )
        probeSkyRow.prepend(probeSkyToggle)
        renderer.append(probeSkyRow)
        fields.set('hybrid_probeSkyLighting', { input: probeSkyToggle })
        const multiBounceRow = document.createElement('label'),
          multiBounceToggle = document.createElement('input')
        multiBounceRow.textContent = 'DDGI multi-bounce'
        multiBounceToggle.type = 'checkbox'
        multiBounceToggle.setAttribute('aria-label', 'DDGI multi-bounce')
        multiBounceToggle.checked = h.probeMultiBounce
        multiBounceToggle.disabled = !h.probeGI || !h.probeSkyLighting
        multiBounceToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ probeMultiBounce: multiBounceToggle.checked })),
        )
        multiBounceRow.prepend(multiBounceToggle)
        renderer.append(multiBounceRow)
        fields.set('hybrid_probeMultiBounce', { input: multiBounceToggle })
        const probeReflectionRow = document.createElement('label'),
          probeReflectionToggle = document.createElement('input')
        probeReflectionRow.textContent = 'DDGI reflection lighting'
        probeReflectionToggle.type = 'checkbox'
        probeReflectionToggle.setAttribute('aria-label', 'DDGI reflection lighting')
        probeReflectionToggle.checked = h.probeReflectionLighting
        probeReflectionToggle.addEventListener('change', () =>
          change(() =>
            adapter.setHybrid({ probeReflectionLighting: probeReflectionToggle.checked }),
          ),
        )
        probeReflectionRow.prepend(probeReflectionToggle)
        renderer.append(probeReflectionRow)
        fields.set('hybrid_probeReflectionLighting', { input: probeReflectionToggle })
        const roughProbeRow = document.createElement('label'),
          roughProbeToggle = document.createElement('input')
        roughProbeRow.textContent = 'DDGI rough reflections'
        roughProbeToggle.type = 'checkbox'
        roughProbeToggle.setAttribute('aria-label', 'DDGI rough reflections')
        roughProbeToggle.checked = h.probeRoughReflections
        roughProbeToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ probeRoughReflections: roughProbeToggle.checked })),
        )
        roughProbeRow.prepend(roughProbeToggle)
        renderer.append(roughProbeRow)
        fields.set('hybrid_probeRoughReflections', { input: roughProbeToggle })
        const bounceRow = document.createElement('label'),
          bounceToggle = document.createElement('input')
        bounceRow.textContent = 'Diffuse bounce'
        bounceToggle.type = 'checkbox'
        bounceToggle.setAttribute('aria-label', 'Diffuse bounce')
        bounceToggle.checked = h.diffuseBounce
        bounceToggle.addEventListener(
          'change',
          () => change(() => adapter.setHybrid({ diffuseBounce: bounceToggle.checked })),
          { signal: fieldEvents.signal },
        )
        bounceRow.prepend(bounceToggle)
        renderer.append(bounceRow)
        fields.set('hybrid_diffuseBounce', { input: bounceToggle })
        const reflectionRow = document.createElement('label'),
          reflectionToggle = document.createElement('input')
        reflectionRow.textContent = 'Hybrid reflections'
        reflectionToggle.type = 'checkbox'
        reflectionToggle.setAttribute('aria-label', 'Hybrid reflections')
        reflectionToggle.checked = h.reflections
        reflectionToggle.addEventListener(
          'change',
          () => change(() => adapter.setHybrid({ reflections: reflectionToggle.checked })),
          { signal: fieldEvents.signal },
        )
        reflectionRow.prepend(reflectionToggle)
        renderer.append(reflectionRow)
        fields.set('hybrid_reflections', { input: reflectionToggle })
        slider(
          renderer,
          'hybrid_reflectionDistance',
          'Reflection distance',
          'Reflection distance',
          0.1,
          1000,
          0.1,
          (v) => adapter.setHybrid({ reflectionDistance: v }),
        )
        slider(
          renderer,
          'hybrid_reflectionStrength',
          'Reflection strength',
          'Reflection strength',
          0,
          1,
          0.05,
          (v) => adapter.setHybrid({ reflectionStrength: v }),
        )
        slider(
          renderer,
          'hybrid_reflectionSamples',
          'Reflection rays/pixel',
          'Reflection rays per pixel',
          1,
          16,
          1,
          (v) => adapter.setHybrid({ reflectionSamples: v }),
        )
        const reflectionResolutionRow = document.createElement('label'),
          reflectionResolutionToggle = document.createElement('input')
        reflectionResolutionRow.textContent = 'Half-resolution reflections'
        reflectionResolutionToggle.type = 'checkbox'
        reflectionResolutionToggle.checked = h.halfResolutionReflections
        reflectionResolutionToggle.disabled =
          !h.reflections || adapter.getHybridCapabilities?.()?.halfResolutionReflections === false
        reflectionResolutionToggle.addEventListener('change', () =>
          adapter.setHybrid({ halfResolutionReflections: reflectionResolutionToggle.checked }),
        )
        reflectionResolutionRow.prepend(reflectionResolutionToggle)
        renderer.append(reflectionResolutionRow)
        const clearcoatRow = document.createElement('label'),
          clearcoatToggle = document.createElement('input')
        clearcoatRow.textContent = 'Trace clearcoat reflections'
        clearcoatToggle.type = 'checkbox'
        clearcoatToggle.checked = h.clearcoatReflections
        clearcoatToggle.disabled = !h.reflections
        clearcoatToggle.addEventListener('change', () =>
          adapter.setHybrid({ clearcoatReflections: clearcoatToggle.checked }),
        )
        clearcoatRow.prepend(clearcoatToggle)
        renderer.append(clearcoatRow)
        const reflectionDenoiseRow = document.createElement('label'),
          reflectionDenoiseToggle = document.createElement('input')
        reflectionDenoiseRow.textContent = 'Reflection temporal denoising'
        reflectionDenoiseToggle.type = 'checkbox'
        reflectionDenoiseToggle.checked = h.reflectionDenoising
        reflectionDenoiseToggle.disabled =
          reflectionResolutionToggle.disabled || !h.halfResolutionReflections
        reflectionDenoiseToggle.addEventListener('change', () =>
          adapter.setHybrid({ reflectionDenoising: reflectionDenoiseToggle.checked }),
        )
        reflectionDenoiseRow.prepend(reflectionDenoiseToggle)
        renderer.append(reflectionDenoiseRow)
        const svgfRow = document.createElement('label'),
          svgfToggle = document.createElement('input')
        svgfRow.textContent = 'Reflection SVGF'
        svgfToggle.type = 'checkbox'
        svgfToggle.setAttribute('aria-label', 'Reflection SVGF')
        svgfToggle.checked = h.reflectionSVGF
        svgfToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ reflectionSVGF: svgfToggle.checked })),
        )
        svgfRow.prepend(svgfToggle)
        renderer.append(svgfRow)
        fields.set('hybrid_reflectionSVGF', { input: svgfToggle })
        const mirrorRow = document.createElement('label'),
          mirrorToggle = document.createElement('input')
        mirrorRow.textContent = 'Mirror reflection shortcut'
        mirrorToggle.type = 'checkbox'
        mirrorToggle.setAttribute('aria-label', 'Mirror reflection shortcut')
        mirrorToggle.checked = h.mirrorReflections
        mirrorToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ mirrorReflections: mirrorToggle.checked })),
        )
        mirrorRow.prepend(mirrorToggle)
        renderer.append(mirrorRow)
        fields.set('hybrid_mirrorReflections', { input: mirrorToggle })
        const reflectionReprojectionRow = document.createElement('label'),
          reflectionReprojectionToggle = document.createElement('input')
        reflectionReprojectionRow.textContent = 'Reflection hit reprojection'
        reflectionReprojectionToggle.type = 'checkbox'
        reflectionReprojectionToggle.setAttribute('aria-label', 'Reflection hit reprojection')
        reflectionReprojectionToggle.checked = h.reflectionHitReprojection
        reflectionReprojectionToggle.disabled =
          reflectionDenoiseToggle.disabled || !h.reflectionDenoising
        reflectionReprojectionToggle.addEventListener('change', () =>
          adapter.setHybrid({ reflectionHitReprojection: reflectionReprojectionToggle.checked }),
        )
        reflectionReprojectionRow.prepend(reflectionReprojectionToggle)
        renderer.append(reflectionReprojectionRow)
        const shadowTemporalRow = document.createElement('label'),
          shadowTemporalToggle = document.createElement('input')
        shadowTemporalRow.textContent = 'Shadow temporal reconstruction'
        shadowTemporalToggle.type = 'checkbox'
        shadowTemporalToggle.setAttribute('aria-label', 'Shadow temporal reconstruction')
        shadowTemporalToggle.checked = h.shadowTemporalReconstruction
        shadowTemporalToggle.addEventListener(
          'change',
          () =>
            change(() =>
              adapter.setHybrid({ shadowTemporalReconstruction: shadowTemporalToggle.checked }),
            ),
          { signal: fieldEvents.signal },
        )
        shadowTemporalRow.prepend(shadowTemporalToggle)
        renderer.append(shadowTemporalRow)
        fields.set('hybrid_shadowTemporalReconstruction', { input: shadowTemporalToggle })
        const shadowSVGFRow = document.createElement('label'),
          shadowSVGFToggle = document.createElement('input')
        shadowSVGFRow.textContent = 'Shadow SVGF'
        shadowSVGFToggle.type = 'checkbox'
        shadowSVGFToggle.setAttribute('aria-label', 'Shadow SVGF')
        shadowSVGFToggle.checked = h.shadowSVGF
        shadowSVGFToggle.addEventListener('change', () =>
          change(() => adapter.setHybrid({ shadowSVGF: shadowSVGFToggle.checked })),
        )
        shadowSVGFRow.prepend(shadowSVGFToggle)
        renderer.append(shadowSVGFRow)
        fields.set('hybrid_shadowSVGF', { input: shadowSVGFToggle })
        const temporalRow = document.createElement('label'),
          temporalToggle = document.createElement('input')
        temporalRow.textContent = 'Hybrid temporal reconstruction'
        temporalToggle.type = 'checkbox'
        temporalToggle.setAttribute('aria-label', 'Hybrid temporal reconstruction')
        temporalToggle.checked = h.temporalReconstruction
        temporalToggle.addEventListener(
          'change',
          () => change(() => adapter.setHybrid({ temporalReconstruction: temporalToggle.checked })),
          { signal: fieldEvents.signal },
        )
        temporalRow.prepend(temporalToggle)
        renderer.append(temporalRow)
        fields.set('hybrid_temporalReconstruction', { input: temporalToggle })
        slider(
          renderer,
          'hybrid_historyWeight',
          'History weight',
          'Hybrid history weight',
          0,
          0.98,
          0.01,
          (v) => adapter.setHybrid({ historyWeight: v }),
        )
        const viewRow = document.createElement('label'),
          view = document.createElement('select')
        viewRow.textContent = 'Hybrid view'
        view.setAttribute('aria-label', 'Hybrid view')
        for (const value of ['final', 'shadows', 'ambient-occlusion', 'reflections']) {
          const option = document.createElement('option')
          option.value = value
          option.textContent =
            value === 'final'
              ? 'Final'
              : value === 'shadows'
                ? 'Shadows'
                : value === 'ambient-occlusion'
                  ? 'Ambient occlusion'
                  : 'Reflections'
          view.append(option)
        }
        view.value = h.view
        view.addEventListener(
          'change',
          () => change(() => adapter.setHybrid({ view: view.value })),
          { signal: fieldEvents.signal },
        )
        viewRow.append(view)
        renderer.append(viewRow)
        fields.set('hybrid_view', { input: view })
        slider(
          renderer,
          'hybrid_shadowLight',
          'Visibility light',
          'Visibility light',
          0,
          15,
          1,
          (v) => adapter.setHybrid({ shadowLight: v }),
        )
      }
      if (current.pathTracing) {
        const integratorRow = document.createElement('label'),
          integrator = document.createElement('select')
        integratorRow.textContent = 'Integrator'
        integrator.setAttribute('aria-label', 'Path integrator')
        for (const [value, title] of [
          ['path', 'Path tracing'],
          ['bidirectional', 'Bidirectional'],
          ['photon-mapping', 'Photon mapping'],
          ['mlt', 'MLT'],
        ]) {
          const option = document.createElement('option')
          option.value = value
          option.textContent = title
          integrator.append(option)
        }
        integratorRow.append(integrator)
        renderer.append(integratorRow)
        integrator.addEventListener(
          'change',
          () =>
            change(() =>
              adapter.setPathTracing({ ...adapter.getPathTracing(), integrator: integrator.value }),
            ),
          { signal: fieldEvents.signal },
        )
        fields.set('integrator', { input: integrator })

        for (const [key, caption, aria, min, max, step] of [
          ['samplesPerFrame', 'Samples per frame', 'Samples per frame', 1, 4, 1],
          ['maxBounces', 'Max bounces', 'Maximum bounces', 1, 8, 1],
          ['resolutionScale', 'Render scale', 'Render scale', 0.25, 1, 0.05],
          [
            'mltBootstrapSamples',
            'MLT bootstrap samples',
            'MLT bootstrap samples',
            256,
            1048576,
            256,
          ],
          [
            'mltLargeStepProbability',
            'MLT large-step probability',
            'MLT large-step probability',
            0.05,
            1,
            0.01,
          ],
          ['mltMutationScale', 'MLT mutation scale', 'MLT mutation scale', 0.0001, 0.25, 0.0001],
          [
            'photonsPerIteration',
            'Photons per iteration',
            'Photons per iteration',
            256,
            65536,
            256,
          ],
          ['photonRadius', 'Initial gather radius', 'Photon gather radius', 0.03, 0.5, 0.005],
        ])
          slider(renderer, key, caption, aria, min, max, step, (value) =>
            adapter.setPathTracing({ ...adapter.getPathTracing(), [key]: value }),
          )
        const denoiseRow = document.createElement('label'),
          denoise = document.createElement('input')
        denoiseRow.className = 'nova-panel-check'
        denoise.type = 'checkbox'
        denoise.setAttribute('aria-label', 'Denoise')
        denoiseRow.append(denoise, 'Denoise')
        renderer.append(denoiseRow)
        denoise.addEventListener(
          'change',
          () =>
            change(() =>
              adapter.setPathTracing({ ...adapter.getPathTracing(), denoise: denoise.checked }),
            ),
          { signal: fieldEvents.signal },
        )
        fields.set('denoise', { input: denoise })
        const samplingRow = document.createElement('label'),
          sampling = document.createElement('input')
        samplingRow.className = 'nova-panel-check'
        sampling.type = 'checkbox'
        sampling.setAttribute('aria-label', 'Light sampling and MIS')
        samplingRow.append(sampling, 'Light sampling / MIS')
        renderer.append(samplingRow)
        sampling.addEventListener(
          'change',
          () =>
            change(() =>
              adapter.setPathTracing({
                ...adapter.getPathTracing(),
                lightSampling: sampling.checked,
              }),
            ),
          { signal: fieldEvents.signal },
        )
        fields.set('lightSampling', { input: sampling })

        const samples = document.createElement('div')
        samples.setAttribute('aria-label', 'Accumulated samples')
        renderer.append(samples)
        fields.set('samples', { output: samples })
        const method = document.createElement('div')
        method.textContent = 'WebGPU compute BVH'
        renderer.append(method)
        reset(renderer, 'Reset accumulation', () => adapter.resetAccumulation())
      }
    }
    const clips = adapter.getAnimations?.() || []
    if (clips.length) {
      const animation = group('Animation'),
        label = document.createElement('label'),
        select = document.createElement('select')
      label.textContent = 'Clip'
      select.setAttribute('aria-label', 'Animation clip')
      clips.forEach((clip, i) => {
        const option = document.createElement('option')
        option.value = i
        option.textContent = clip.name
        select.append(option)
      })
      select.addEventListener(
        'change',
        () =>
          change(() =>
            adapter.setAnimationState({
              ...adapter.getAnimationState(),
              clip: Number(select.value),
              time: 0,
            }),
          ),
        { signal: fieldEvents.signal },
      )
      label.append(select)
      animation.append(label)
      fields.set('animationClip', { input: select })
      for (const [key, text, aria] of [
        ['playing', 'Playing', 'Play animation'],
        ['loop', 'Loop', 'Loop animation'],
      ]) {
        const row = document.createElement('label'),
          input = document.createElement('input')
        row.className = 'nova-panel-check'
        input.type = 'checkbox'
        input.setAttribute('aria-label', aria)
        input.addEventListener(
          'change',
          () =>
            change(() =>
              adapter.setAnimationState({ ...adapter.getAnimationState(), [key]: input.checked }),
            ),
          { signal: fieldEvents.signal },
        )
        row.append(input, text)
        animation.append(row)
        fields.set('animation_' + key, { input })
      }
      slider(animation, 'animationSpeed', 'Speed', 'Animation speed', 0.1, 4, 0.1, (value) =>
        adapter.setAnimationState({ ...adapter.getAnimationState(), speed: value }),
      )
      slider(
        animation,
        'animationTime',
        'Time',
        'Animation time',
        0,
        clips[adapter.getAnimationState().clip].duration,
        0.01,
        (value) => adapter.setAnimationState({ ...adapter.getAnimationState(), time: value }),
      )
    }
    if (models.length) {
      const assets = group('Model')
      assetSelect(assets, 'model', 'Model', 'Model', models, adapter.loadModel)
    }
    const scene = group('Scene'),
      label = document.createElement('label'),
      select = document.createElement('select')
    label.textContent = 'Background'
    select.setAttribute('aria-label', 'Clear color')
    for (const [value, text] of [
      ['dark', 'Dark'],
      ['light', 'Light'],
    ]) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = text
      select.append(option)
    }
    select.addEventListener(
      'change',
      () => change(() => adapter.setClear(select.value === 'light' ? light : dark)),
      { signal: fieldEvents.signal },
    )
    label.append(select)
    scene.append(label)
    fields.set('background', { input: select })
    if (current.camera) {
      const camera = group('Camera')
      for (const [key, caption, aria, min, max, step] of [
        ['yaw', 'Yaw', 'Yaw', -180, 180, 0.1],
        ['pitch', 'Pitch', 'Pitch', -85, 85, 0.1],
        ['distance', 'Distance', 'Distance', 1.5, 100, 0.01],
      ])
        slider(camera, key, caption, aria, min, max, step, (value) =>
          adapter.setCamera({ ...adapter.getCamera(), [key]: value }),
        )
      if (current.lighting || current.environment)
        slider(camera, 'exposure', 'Exposure', 'Exposure', 0.1, 16, 0.1, (value) =>
          adapter.setCamera({ ...adapter.getCamera(), exposure: value }),
        )
      reset(camera, 'Reset camera', () => adapter.setCamera(initialCamera))
    }
    if (current.environment) {
      const environment = group('Environment'),
        checkboxRow = document.createElement('label'),
        checkbox = document.createElement('input')
      assetSelect(
        environment,
        'environment',
        'Map',
        'Environment map',
        environments,
        adapter.loadEnvironment,
      )
      checkboxRow.className = 'nova-panel-check'
      checkbox.type = 'checkbox'
      checkbox.setAttribute('aria-label', 'Show skybox')
      checkboxRow.append(checkbox, 'Skybox')
      environment.append(checkboxRow)
      checkbox.addEventListener(
        'change',
        () =>
          change(() =>
            adapter.setEnvironment({
              ...adapter.getEnvironment(),
              showBackground: checkbox.checked,
            }),
          ),
        { signal: fieldEvents.signal },
      )
      fields.set('showBackground', { input: checkbox })
      for (const [key, caption, aria, min, max, step] of [
        ['rotation', 'Rotation', 'Environment rotation', -180, 180, 0.1],
        ['environmentIntensity', 'Intensity', 'Environment intensity', 0, 16, 0.01],
        ['backgroundIntensity', 'Sky brightness', 'Skybox intensity', 0, 16, 0.01],
      ])
        slider(environment, key, caption, aria, min, max, step, (value) =>
          adapter.setEnvironment({
            ...adapter.getEnvironment(),
            [key === 'environmentIntensity' ? 'intensity' : key]: value,
          }),
        )
      reset(environment, 'Reset environment', () => adapter.setEnvironment(initialEnvironment))
    }
    if (current.lighting) {
      const lamp = group('Main light')
      slider(lamp, 'azimuth', 'Azimuth', 'Light azimuth', -180, 180, 0.1, (value) =>
        direction('azimuth', value),
      )
      slider(lamp, 'elevation', 'Elevation', 'Light elevation', -90, 90, 0.1, (value) =>
        direction('elevation', value),
      )
      const rgb = document.createElement('div')
      rgb.className = 'nova-panel-rgb'
      lamp.append(rgb)
      for (const [index, name, aria] of [
        [0, 'R', 'Red'],
        [1, 'G', 'Green'],
        [2, 'B', 'Blue'],
      ])
        slider(rgb, name, name, 'Light ' + aria, 0, 1, 0.01, (value) => {
          const light = adapter.getLight()
          light.color[index] = value
          adapter.setLight(light)
        })
      slider(lamp, 'intensity', 'Intensity', 'Light intensity', 0, 100, 0.1, (value) =>
        adapter.setLight({ ...adapter.getLight(), intensity: value }),
      )
      reset(lamp, 'Reset light', () => adapter.setLight(initialLight))
    }
  }
  function refresh() {
    if (disposed) return
    const current = adapter.getMode(),
      signature = JSON.stringify(current)
    if (signature !== mode) {
      mode = signature
      build(current)
    }
    // A clear-color-only preview has no model, light or environment controls.
    const environment = adapter.getEnvironment?.()
    const assets = adapter.getAssets?.()
    const values = {
      rotation: environment?.rotation,
      environmentIntensity: environment?.intensity,
      backgroundIntensity: environment?.backgroundIntensity,
      ...adapter.getCamera?.(),
      ...adapter.getPathTracing?.(),
    }
    if (current.lighting) {
      const light = adapter.getLight()
      Object.assign(values, angles(light.direction), {
        R: light.color[0],
        G: light.color[1],
        B: light.color[2],
        intensity: light.intensity,
      })
    }
    for (const [key, field] of fields) {
      if (key.startsWith('hybrid_')) {
        const name = key.slice(7),
          value = adapter.getHybrid()[name]
        if (typeof value === 'boolean') field.input.checked = value
        else field.input.value = value
        if (field.output) field.output.textContent = String(value)
        if (name === 'halfResolutionAO')
          field.input.disabled = !adapter.getHybrid().ambientOcclusion
        if (name === 'blueNoiseAO')
          field.input.disabled =
            !adapter.getHybrid().ambientOcclusion || !adapter.getHybrid().halfResolutionAO
        if (name === 'blueNoiseShadows') field.input.disabled = !adapter.getHybrid().shadows
        if (name === 'blueNoiseReflections')
          field.input.disabled =
            !adapter.getHybrid().reflections || !adapter.getHybrid().halfResolutionReflections
        if (name === 'reflectionSVGF')
          field.input.disabled =
            !adapter.getHybrid().reflections ||
            !adapter.getHybrid().halfResolutionReflections ||
            !adapter.getHybrid().reflectionDenoising
        if (name === 'shadowSVGF')
          field.input.disabled =
            !adapter.getHybrid().shadows || !adapter.getHybrid().shadowTemporalReconstruction
        if (name === 'mirrorReflections') field.input.disabled = !adapter.getHybrid().reflections
        if (name === 'diffuseBounce') field.input.disabled = adapter.getHybrid().probeGI
        if (
          [
            'probeSkyLighting',
            'probeMultiBounce',
            'probeReflectionLighting',
            'probeRoughReflections',
            'probeSharedRays',
            'probeOctahedral',
          ].includes(name)
        )
          field.input.disabled =
            adapter.getHybridCapabilities?.()?.probeGI === false ||
            !adapter.getHybrid().probeGI ||
            (['probeMultiBounce', 'probeReflectionLighting', 'probeRoughReflections'].includes(
              name,
            ) &&
              !adapter.getHybrid().probeSkyLighting) ||
            (['probeReflectionLighting', 'probeRoughReflections'].includes(name) &&
              !adapter.getHybrid().reflections)
        if (name === 'shadowLight')
          field.input.closest('label').style.display =
            adapter.getHybrid().view === 'shadows' ? '' : 'none'
        continue
      }
      if (key.startsWith('raster_')) {
        const keyName = key.slice(7),
          raster = adapter.getRasterSettings()
        field.input.value = raster[keyName]
        if (keyName === 'debugRange') {
          field.output.textContent = Number(raster.debugRange).toFixed(1)
          field.input.closest('label').style.display = raster.view === 'final' ? 'none' : ''
        }
        field.input.disabled =
          adapter.getRenderMode() === 'ray-tracing' ||
          !!adapter.getAmbientOcclusion?.().enabled ||
          (keyName === 'view' && raster.pipeline !== 'deferred')
        if (keyName === 'pipeline')
          for (const option of field.input.options)
            option.disabled =
              (option.value === 'deferred' && adapter.getAntiAliasing().method === 'msaa') ||
              (option.value === 'forward' && adapter.getRenderMode() === 'hybrid')
        continue
      }
      if (key === 'aaMethod') {
        field.input.value = adapter.getAntiAliasing().method
        for (const option of field.input.options)
          option.disabled =
            (option.value === 'msaa' && adapter.getRasterSettings?.().pipeline === 'deferred') ||
            (option.value === 'taa' && adapter.getRenderMode() === 'hybrid')
        field.input.disabled =
          adapter.getRenderMode() === 'ray-tracing' || !!adapter.getAmbientOcclusion?.().enabled
        field.input.title = field.input.disabled
          ? 'Available for raster rendering without AO diagnostic'
          : ''
        continue
      } else if (key.startsWith('animation')) {
        const state = adapter.getAnimationState()
        if (key === 'animationClip') field.input.value = state.clip
        else if (key === 'animation_playing' || key === 'animation_loop')
          field.input.checked = state[key.slice(10)]
        else {
          const value = key === 'animationSpeed' ? state.speed : state.time
          field.input.value = value
          field.output.textContent = value.toFixed(2)
          if (key === 'animationTime')
            field.input.max = adapter.getAnimations()[state.clip].duration
        }
        continue
      }
      if (key === 'integrator') {
        field.input.value = adapter.getPathTracing().integrator
        continue
      }
      if (key === 'denoise' || key === 'lightSampling') {
        field.input.checked =
          key === 'lightSampling' && adapter.getPathTracing().integrator !== 'path'
            ? true
            : adapter.getPathTracing()[key]
        if (key === 'lightSampling')
          field.input.disabled = adapter.getPathTracing().integrator !== 'path'
        continue
      }
      if (key === 'renderMode') {
        field.input.value = adapter.getRenderMode()
        continue
      }
      if (key === 'samples') {
        field.output.textContent =
          (adapter.getPathTracing().integrator === 'mlt' ? 'Mutations/pixel: ' : 'Samples: ') +
          adapter.getAccumulatedSamples()
        continue
      }
      if (field.asset) {
        const current = assets[key]
        if (current && ![...field.input.options].some((option) => option.value === current)) {
          const option = document.createElement('option')
          option.value = current
          option.textContent = 'Custom'
          field.input.append(option)
        }
        field.input.value = current || ''
        field.input.disabled = loading
        field.input.setAttribute('aria-busy', String(loading))
        continue
      }
      if (key === 'showBackground') {
        field.input.checked = environment.showBackground
        continue
      }
      if (key === 'background') {
        field.input.disabled = current.environment && environment.showBackground
        field.input.title = field.input.disabled ? 'Used when skybox is hidden' : ''
        field.input.value = adapter.getClear()[0] > 0.5 ? 'light' : 'dark'
        continue
      }
      if (key.startsWith('mlt'))
        field.input.closest('label').style.display =
          adapter.getPathTracing().integrator === 'mlt' ? '' : 'none'
      if (key === 'photonsPerIteration' || key === 'photonRadius')
        field.input.closest('label').style.display =
          adapter.getPathTracing().integrator === 'photon-mapping' ? '' : 'none'
      field.input.value = values[key]
      field.output.textContent = Number(values[key]).toFixed(
        key === 'mltMutationScale'
          ? 4
          : key === 'mltLargeStepProbability'
            ? 2
            : key === 'photonRadius'
              ? 3
              : key === 'distance' || key === 'resolutionScale' || ['R', 'G', 'B'].includes(key)
                ? 2
                : [
                      'samplesPerFrame',
                      'maxBounces',
                      'photonsPerIteration',
                      'mltBootstrapSamples',
                    ].includes(key)
                  ? 0
                  : 1,
      )
    }
  }
  const resizeObserver = new ResizeObserver(() => {
    refresh()
  })
  resizeObserver.observe(canvas)
  setCollapsed(canvas.getBoundingClientRect().width < 520)
  refresh()
  return {
    refresh,
    dispose() {
      if (disposed) return
      disposed = true
      events.abort()
      fieldEvents.abort()
      resizeObserver.disconnect()
      if (frame) cancelAnimationFrame(frame)
      wrapper.before(canvas)
      wrapper.remove()
    },
  }
}

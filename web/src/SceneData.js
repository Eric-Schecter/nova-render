import { buildSceneGeometry } from './SceneGeometry.js'
import { modelVertexFloats, modelTriangleFloats, shadowBVHByteLimit } from './ModelVertex.js'
import { packMaterials, validateMaterial, editableMaterials, retainBasisSources } from './MaterialData.js'
import { createAnimationPlayer, evaluateAnimation, poseAnimationGeometry } from './AnimationData.js'
import { PickMesh, pickScene, pickStrategy } from './Picking.js'
import { GeometryLoader } from './GeometryLoader.js'
import { emptyModelData, multiply } from './ModelData.js'
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export function instanceNormal(m) {
  const a = m.slice(0, 3),
    b = m.slice(4, 7),
    c = m.slice(8, 11),
    x = cross(b, c),
    y = cross(c, a),
    z = cross(a, b),
    det = a.reduce((s, v, i) => s + v * x[i], 0)
  if (Math.abs(det) < 1e-12) return Array(16).fill(0)
  return [
    ...x.map((v) => v / det),
    0,
    ...y.map((v) => v / det),
    0,
    ...z.map((v) => v / det),
    0,
    0,
    0,
    0,
    1,
  ]
}
export class SceneData {
  players = new Map()
  shadowPoseRevision = 0
  shadowRecords = new Float32Array(0)
  pickInstances = []
  pick(ray, active = true) {
    if (!active || !this.players.size)
      return pickScene(this.meshes, this.pickInstances, ray, active)
    const meshes = new Map(this.meshes),
      instances = this.pickInstances.map((instance) => {
        const player = this.players.get(instance.id)
        if (!player) return instance
        const geometry = this.poseGeometry(instance.id)
        player.queryPick ||= this.meshes.get(instance.assetId).picking.refit(geometry)
        const key = Symbol(instance.id)
        meshes.set(key, { picking: player.queryPick })
        return { ...instance, assetId: key }
      })
    return pickScene(meshes, instances, ray, active)
  }
  poseGeometry(id) {
    const p = this.players.get(id)
    if (p.query) return p.query
    return (p.query = poseAnimationGeometry(this.meshes.get(p.assetId).data, p.palette))
  }
  instanceBounds(id) {
    const instance = this.pickInstances.find((i) => i.id === id)
    if (!instance) return null
    const data = this.players.has(id)
      ? this.poseGeometry(id)
      : this.meshes.get(instance.assetId).data
    const minimum = [Infinity, Infinity, Infinity],
      maximum = [-Infinity, -Infinity, -Infinity],
      m = instance.world
    for (let i = 0; i < data.vertices.length; i += modelVertexFloats)
      for (let k = 0; k < 3; ++k) {
        const p =
          m[k] * data.vertices[i] +
          m[4 + k] * data.vertices[i + 1] +
          m[8 + k] * data.vertices[i + 2] +
          m[12 + k]
        minimum[k] = Math.min(minimum[k], p)
        maximum[k] = Math.max(maximum[k], p)
      }
    return { minimum, maximum }
  }
  sourceSpaces = new Map()
  assetBounds(id) {
    const m = this.meshes.get(id)
    if (!m) return null
    if (m.poseBounds) {
      const { minimum, maximum } = m.poseBounds
      if (!this.sourceSpaces.get(id)) return { minimum: [...minimum], maximum: [...maximum] }
      const low = m.data.sourceMinimum,
        high = m.data.sourceMaximum
      const half = Math.max(...high.map((v, k) => v - low[k])) * 0.5
      const toSource = (v, k) => v * half + (low[k] + high[k]) * 0.5
      return { minimum: minimum.map(toSource), maximum: maximum.map(toSource) }
    }
    if (m.data.animation) {
      const minimum = [Infinity, Infinity, Infinity],
        maximum = [-Infinity, -Infinity, -Infinity]
      const half =
        Math.max(...m.data.sourceMaximum.map((v, k) => v - m.data.sourceMinimum[k])) * 0.5
      for (const [instance, p] of this.players)
        if (p.assetId === id) {
          const vertices = this.poseGeometry(instance).vertices
          for (let i = 0; i < vertices.length; i += modelVertexFloats)
            for (let k = 0; k < 3; ++k) {
              let value = vertices[i + k]
              if (this.sourceSpaces.get(id))
                value = value * half + (m.data.sourceMinimum[k] + m.data.sourceMaximum[k]) * 0.5
              minimum[k] = Math.min(minimum[k], value)
              maximum[k] = Math.max(maximum[k], value)
            }
        }
      return { minimum, maximum }
    }
    let minimum = [...m.data.sourceMinimum],
      maximum = [...m.data.sourceMaximum]
    if (!this.sourceSpaces.get(id)) {
      const half = Math.max(...maximum.map((v, k) => v - minimum[k])) * 0.5
      const center = minimum.map((v, k) => (v + maximum[k]) * 0.5)
      minimum = minimum.map((v, k) => (v - center[k]) / half)
      maximum = maximum.map((v, k) => (v - center[k]) / half)
    }
    return { minimum, maximum }
  }
  meshes = new Map()
  key = ''
  shadowKey = ''
  model = null
  async update(assets, input, releaseLoader) {
    const next = this.fork()
    const result = await next.build(assets, input, releaseLoader)
    Object.assign(this, next)
    return result
  }
  async updateGeometry(id, pose, upload) {
    const old = this.meshes.get(id)
    if (!old?.geometry) throw Error('Geometry update requires an active procedural asset')
    if (pose.positions.length !== old.count * 3 || pose.normals.length !== pose.positions.length)
      throw Error('Geometry pose must match the original vertex count')
    const data = { ...old.data, vertices: old.data.vertices.slice() }
    const low = data.sourceMinimum,
      high = data.sourceMaximum
    const scale = Math.max(...high.map((v, k) => v - low[k]))
    const minimum = [Infinity, Infinity, Infinity],
      maximum = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < old.count; ++i) {
      const at = i * modelVertexFloats
      const n = pose.normals.subarray(i * 3, i * 3 + 3)
      const length = Math.fround(Math.hypot(...n))
      if (!(length > 0) || !Number.isFinite(length)) throw Error('Invalid geometry pose normal')
      for (let k = 0; k < 3; ++k) {
        const position = pose.positions[i * 3 + k]
        const local = Math.fround(
          ((position - low[k]) / scale - ((high[k] - low[k]) / scale) * 0.5) * 2,
        )
        if (!Number.isFinite(local)) throw Error('Invalid geometry pose position')
        data.vertices[at + k] = local
        data.vertices[at + 4 + k] = n[k] / length
        minimum[k] = Math.min(minimum[k], local)
        maximum[k] = Math.max(maximum[k], local)
      }
    }
    const first = old.first * modelVertexFloats
    const packed = data.vertices.slice()
    for (let i = 3; i < packed.length; i += modelVertexFloats)
      packed[i] = this.model.vertices[first + i]
    this.meshes = new Map(this.meshes)
    this.meshes.set(id, {
      ...old,
      data,
      picking: old.picking.refit(data),
      shadowData: null,
      poseBounds: { minimum, maximum },
    })
    if (old.shadowNodes) {
      this.shadowKey = ''
      const assets = this.assetsSnapshot.map((asset) => ({
        ...asset,
        geometry: this.meshes.get(asset.id)?.geometry ?? asset.geometry,
      }))
      await this.build(assets, this.inputSnapshot)
    }
    upload(first, packed)
    this.model.vertices.set(packed, first)
    this.raySource = null
    // Non-casting procedural poses leave instance transforms and shadow BVHs intact.
    return old.shadowNodes || this.players.size ? this.shadowInstances() : null
  }
  async build(assets, input, releaseLoader = (loader) => loader.dispose()) {
    if (!Array.isArray(assets) || !Array.isArray(input))
      throw Error('Scene assets and instances must be arrays')
    input = input.map(
      (i) =>
        i && {
          ...i,
          world: i.world === undefined ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : i.world,
        },
    )
    const paths = new Map()
    const strategies = new Map()
    const variants = new Map(),
      geometries = new Map(),
      lighting = new Map()
    for (const a of assets) {
      if (
        !a ||
        typeof a.id !== 'string' ||
        !a.id ||
        paths.has(a.id) ||
        (a.geometry === undefined
          ? typeof a.url !== 'string' || !a.url
          : a.url !== undefined ||
            !a.geometry ||
            typeof a.geometry !== 'object' ||
            a.materialVariant !== undefined) ||
        (a.sourceSpace !== undefined && typeof a.sourceSpace !== 'boolean') ||
        (a.materialVariant !== undefined &&
          (!Number.isInteger(a.materialVariant) || a.materialVariant < 0)) ||
        (a.bvh !== undefined && a.bvh !== 'sah' && a.bvh !== 'median')
      )
        throw Error('Invalid scene asset ID, URL, sourceSpace or BVH strategy')
      const overrides = a.materialLighting ?? {}
      if (typeof overrides !== 'object' || Array.isArray(overrides))
        throw Error('Invalid scene material lighting')
      lighting.set(
        a.id,
        Object.entries(overrides)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, value]) => {
            if (
              !name ||
              !value ||
              typeof value !== 'object' ||
              (!Object.hasOwn(value, 'lighting') && !Object.hasOwn(value, 'viewAngleOpacity')) ||
              Object.keys(value).some(
                (key) => key !== 'lighting' && key !== 'toon' && key !== 'viewAngleOpacity',
              )
            )
              throw Error('Invalid scene material lighting override')
            const { lighting, toon, viewAngleOpacity } = validateMaterial(value)
            const override = Object.hasOwn(value, 'lighting') ? { lighting, toon } : {}
            if (Object.hasOwn(value, 'viewAngleOpacity'))
              override.viewAngleOpacity = viewAngleOpacity
            return [name, override]
          }),
      )
      paths.set(a.id, a.url)
      geometries.set(a.id, a.geometry)
      strategies.set(a.id, a.bvh)
      variants.set(a.id, a.materialVariant)
    }
    const ids = new Set(),
      referenced = new Set(),
      casters = new Set()
    for (const i of input) {
      if (
        !i ||
        typeof i.id !== 'string' ||
        !i.id ||
        ids.has(i.id) ||
        !paths.has(i.assetId) ||
        (i.skinSource !== undefined && typeof i.skinSource !== 'string') ||
        (i.castShadow !== undefined && typeof i.castShadow !== 'boolean') ||
        !(Array.isArray(i.world) || i.world instanceof Float32Array) ||
        i.world.length !== 16 ||
        !Array.from(i.world).every((v) => Number.isFinite(v) && Number.isFinite(Math.fround(v))) ||
        [3, 7, 11].some((k) => Math.abs(i.world[k]) > 1e-6) ||
        Math.abs(i.world[15] - 1) > 1e-6
      )
        throw Error('Invalid scene instance')
      ids.add(i.id)
      referenced.add(i.assetId)
      if (i.castShadow !== false) casters.add(i.assetId)
    }
    const key = JSON.stringify(
      [...referenced]
        .sort()
        .map((id) => [id, paths.get(id), strategies.get(id), variants.get(id), lighting.get(id)]),
    )
    const rebuild =
      !this.model ||
      key !== this.key ||
      [...referenced].some((id) => this.meshes.get(id)?.geometry !== geometries.get(id))
    if (rebuild) {
      const next = new Map()
      const loader = new GeometryLoader()
      try {
        for (const id of [...referenced].sort()) {
          const previous = this.meshes.get(id),
            geometry = geometries.get(id)
          const overrideKey = JSON.stringify(lighting.get(id))
          const reuse =
            previous &&
            previous.url === paths.get(id) &&
            previous.materialVariant === variants.get(id) &&
            previous.geometry === geometry &&
            previous.overrideKey === overrideKey
          const loaded = !reuse && !geometry
            ? await loader.load(paths.get(id), {
                materialVariant: variants.get(id),
                strategy: strategies.get(id),
                shadows: casters.has(id),
              })
            : null
          let data = reuse ? previous.data : loaded?.data ?? buildSceneGeometry(geometry)
          if (!reuse && lighting.get(id).length) {
            const materials = [...data.materials]
            for (const [name, override] of lighting.get(id)) {
              const slot = materials.findIndex((m) => m.name === name)
              if (slot < 0 || materials.findIndex((m, i) => i > slot && m.name === name) >= 0)
                throw Error('Scene material lighting requires a unique material name: ' + name)
              materials[slot] = { ...materials[slot], ...override }
            }
            data = { ...data, materials }
          }
          if (data.animation && !data.skinInputs) createAnimationPlayer(data)
          const strategy = pickStrategy(data, strategies.get(id))
          const keepTree = previous?.data === data && previous.strategy === strategy
          const picking = keepTree ? previous.picking
            : loaded?.bounds ? PickMesh.fromBuffers(data, loaded.bounds, loaded.triangles)
            : new PickMesh(data, strategy)
          next.set(id, {
            data,
            strategy,
            url: paths.get(id),
            geometry,
            materialVariant: variants.get(id),
            overrideKey,
            picking,
            shadowData: keepTree ? previous.shadowData : loaded?.shadowData,
          })
        }
      } finally {
        releaseLoader(loader)
      }
      const sliceStart = performance.now()
      const packed = emptyModelData()
      packed.materials = []
      packed.hasTransmission = [...next.values()].some((m) => m.data.hasTransmission)
      let vertexCount = 0
      for (const m of next.values()) vertexCount += m.data.vertices.length
      packed.vertices = new Float32Array(vertexCount)
      if ([...next.values()].some((m) => m.data.animation)) {
        let bytes = (vertexCount / modelVertexFloats) * 64
        for (const { data } of next.values())
          if (data.skinInputs)
            bytes += data.skinInputs.length - (data.vertices.length / modelVertexFloats) * 64
        if (bytes / 64 > 2 ** 24) throw Error('Scene morph data exceeds the storage index range')
        packed.skinInputs = new Uint8Array(bytes)
      }
      let offset = 0,
        deltaOffset = (vertexCount / modelVertexFloats) * 64
      for (const m of next.values()) {
        m.first = offset / modelVertexFloats
        m.count = m.data.vertices.length / modelVertexFloats
        packed.vertices.set(m.data.vertices, offset)
        if (m.data.skinInputs) {
          const start = (offset / modelVertexFloats) * 64,
            size = (m.data.vertices.length / modelVertexFloats) * 64
          packed.skinInputs.set(m.data.skinInputs.subarray(0, size), start)
          packed.skinInputs.set(m.data.skinInputs.subarray(size), deltaOffset)
          const inputs = new Float32Array(packed.skinInputs.buffer, start, size / 4)
          for (let i = 7; i < inputs.length; i += 16)
            if (inputs[i] > 0) inputs[i] += (deltaOffset - size) / 64
          deltaOffset += m.data.skinInputs.length - size
        }
        for (let i = offset + 3; i < offset + m.data.vertices.length; i += modelVertexFloats)
          packed.vertices[i] += packed.materials.length
        packed.materials.push(...m.data.materials)
        offset += m.data.vertices.length
      }
      packMaterials(packed)
      // Let input and timers run between vertex/atlas packing and BVH assembly.
      if (performance.now() - sliceStart >= 8)
        await new Promise((resolve) => setTimeout(resolve, 0))
      this.model = packed
      this.meshes = next
      this.key = key
    }
    const shadowKey = JSON.stringify([...casters].sort())
    if (rebuild || shadowKey !== this.shadowKey) {
      const next = new Map()
      let shadowCount = 0
      for (const [id, mesh] of this.meshes) {
        const m = { ...mesh, shadowFirst: 0, shadowNodes: 0, shadowData: null }
        next.set(id, m)
        if (!casters.has(id)) continue
        m.shadowFirst = shadowCount / 48
        m.shadowData = mesh.shadowData ?? m.picking.shadowRecords()
        m.shadowNodes = m.picking.nodes.length
        shadowCount += m.shadowData.length
        if (shadowCount * 4 > shadowBVHByteLimit) throw Error('Scene shadow BVHs exceed 384 MiB')
      }
      this.shadowRecords = new Float32Array(shadowCount)
      for (const m of next.values()) {
        if (!m.shadowData) continue
        this.shadowRecords.set(m.shadowData, m.shadowFirst * 48)
        const offset = this.model.vertices[m.first * modelVertexFloats + 3] - m.data.vertices[3]
        for (let row = m.shadowNodes; row < m.shadowData.length / 48; row++)
          this.shadowRecords[(m.shadowFirst + row) * 48 + 43] += offset
      }
      this.meshes = next
      this.shadowKey = shadowKey
    }
    const spaces = new Map(assets.map((a) => [a.id, !!a.sourceSpace]))
    const effective = input.map((i) => {
      if (!spaces.get(i.assetId)) return { ...i, world: [...i.world] }
      const d = this.meshes.get(i.assetId).data,
        min = d.sourceMinimum,
        max = d.sourceMaximum,
        half = Math.max(...max.map((v, k) => v - min[k])) * 0.5,
        center = min.map((v, k) => (v + max[k]) * 0.5)
      return {
        ...i,
        world: multiply(i.world, [half, 0, 0, 0, 0, half, 0, 0, 0, 0, half, 0, ...center, 1]),
      }
    })
    const players = new Map()
    let paletteCount = 0
    for (const i of input) {
      const data = this.meshes.get(i.assetId).data
      if (!data.animation) continue
      const old = this.players.get(i.id)
      const state =
        old && old.assetId === i.assetId && old.url === paths.get(i.assetId)
          ? { ...old.state }
          : { clip: 0, time: 0, speed: 1, playing: false, loop: true }
      const palette = evaluateAnimation(data, state)
      players.set(i.id, {
        assetId: i.assetId,
        url: paths.get(i.assetId),
        state,
        palette,
        paletteOffset: paletteCount / 16,
      })
      paletteCount += palette.length
      if (paletteCount * 4 > 64 * 1024 * 1024) throw Error('Scene animation palettes exceed 64 MiB')
    }
    this.applySkinBindings(players, effective)
    const palette = new Float32Array(paletteCount)
    for (const p of players.values()) palette.set(p.palette, p.paletteOffset * 16)
    if (
      palette.length !== (this.model.jointMatrices?.length || 0) ||
      palette.some((v, i) => v !== this.model.jointMatrices[i])
    )
      this.model = { ...this.model, jointMatrices: palette }
    this.players = players
    const drawInstanceIds = []
    const instances = new Float32Array(
        input.length * 48 + (this.model.materialRecords?.length || 0),
      ),
      draws = []
    let index = 0
    for (const [id, m] of this.meshes) {
      const first = index
      for (const i of effective)
        if (i.assetId === id) {
          const normal = instanceNormal(i.world)
          const invertible = normal.some((v) => v !== 0)
          const material = m.data.materials[0]
          const values = [
            ...i.world,
            ...normal,
            ...material.baseColor,
            material.metallic,
            material.roughness,
            material.normalScale,
            material.occlusionStrength,
            ...material.emissive,
            0,
            input.length,
            m.shadowFirst,
            i.castShadow === false || !invertible ? 0 : 1,
            m.shadowNodes,
          ]
          if (m.data.animation) {
            values[28] = players.get(i.id).paletteOffset + 1
          }
          if (invertible && !m.data.animation && m.shadowNodes) {
            const { minimum: low, maximum: high } = m.picking.nodes[0]
            const center = low.map((x, k) => (x + high[k]) * 0.5)
            const extent = low.map(
              (x, k) => (high[k] - x) * 0.5 + 1e-5 * Math.max(1, Math.abs(x), Math.abs(high[k])),
            )
            const bounds = []
            for (let k = 0; k < 3; k++) {
              const position =
                i.world[k] * center[0] +
                i.world[k + 4] * center[1] +
                i.world[k + 8] * center[2] +
                i.world[k + 12]
              const radius =
                Math.abs(i.world[k]) * extent[0] +
                Math.abs(i.world[k + 4]) * extent[1] +
                Math.abs(i.world[k + 8]) * extent[2]
              bounds.push(position - radius, position + radius)
            }
            if (bounds.every((v) => Number.isFinite(Math.fround(v)))) {
              values[35] = -1
              for (let k = 0; k < 3; k++) {
                values[32 + k] = bounds[k * 2]
                values[36 + k] = bounds[k * 2 + 1]
              }
            }
          }
          if (!values.every((v) => Number.isFinite(v) && Number.isFinite(Math.fround(v))))
            throw Error('Instance transform overflows float32')
          drawInstanceIds.push(i.id)
          instances.set(values, index * 48)
          index++
        }
      draws.push({
        // Transmission can vary per vertex in imported assets. Keep such meshes
        // on both paths; only skip OIT when every fragment would be discarded.
        needsOIT:
          !!m.data.hasTransmission ||
          m.data.materials.some((material) => material.alphaMode === 'BLEND'),
        firstVertex: m.first,
        vertexCount: m.count,
        firstInstance: first,
        instanceCount: index - first,
      })
    }
    instances.set(this.model.materialRecords || [], input.length * 48)
    this.assetsSnapshot = structuredClone(assets)
    this.inputSnapshot = structuredClone(input)
    this.pickInstances = effective.map((i) => ({ ...i, world: Array.from(i.world, Math.fround) }))
    this.sourceSpaces = spaces
    this.drawInstanceIds = drawInstanceIds
    this.instanceBytes = instances
    this.draws = draws
    return { model: this.model, ...this.shadowInstances() }
  }
  shadowInstances() {
    if (!this.players.size)
      return { instances: this.instanceBytes, draws: this.draws, shadowRecords: this.shadowRecords }
    let cache = this.animationShadowCache
    if (!cache || cache.source !== this.instanceBytes) {
      const instances = this.instanceBytes.slice()
      const entries = []
      let length = this.shadowRecords.length,
        index = 0
      for (const [assetId, mesh] of this.meshes) {
        for (const instance of this.pickInstances) {
          if (instance.assetId !== assetId) continue
          const at = index++ * 48
          if (!this.players.has(instance.id) || !instances[at + 46]) continue
          instances[at + 45] = length / 48
          instances[at + 47] = mesh.shadowNodes
          entries.push({ id: instance.id, mesh, offset: length, pose: null })
          length += mesh.shadowData.length
        }
      }
      if (length * 4 > shadowBVHByteLimit) throw Error('Scene shadow BVHs exceed 384 MiB')
      const records = new Float32Array(length)
      records.set(this.shadowRecords)
      for (const { mesh, offset } of entries) {
        const first = mesh.shadowFirst * 48
        records.set(this.shadowRecords.subarray(first, first + mesh.shadowData.length), offset)
      }
      this.animationShadowCache = cache = {
        source: this.instanceBytes,
        instances,
        entries,
        records,
      }
    }
    for (const entry of cache.entries) {
      const player = this.players.get(entry.id)
      player.queryPick ||= entry.mesh.picking.refit(this.poseGeometry(entry.id))
      if (entry.pose === player.queryPick) continue
      player.queryPick.writeShadowPose(cache.records, entry.offset)
      entry.pose = player.queryPick
    }
    return { instances: cache.instances, draws: this.draws, shadowRecords: cache.records }
  }
  animations(id) {
    const mesh = this.meshes.get(id)
    if (!mesh) throw Error('Unknown scene asset')
    return mesh.data.animation?.clips.map((c) => ({ ...c })) || []
  }
  animation(id) {
    const p = this.players.get(id)
    if (!p) throw Error('Instance has no animation')
    return { ...p.state }
  }
  jointPoses(id) {
    const player = this.players.get(id)
    if (!player) throw Error('Instance has no animation')
    const instance = this.pickInstances.find((entry) => entry.id === id)
    const animation = this.meshes.get(player.assetId).data.animation
    const nodes = animation.skins.flatMap((skin) => skin.joints)
    const nodeOffset = nodes.length
    return [...new Set(nodes)]
      .sort((a, b) => a - b)
      .map((nodeIndex) => {
        const first = (nodeOffset + nodeIndex) * 16
        const world = multiply(instance.world, player.palette.subarray(first, first + 16)).map(
          Math.fround,
        )
        return { nodeIndex, name: animation.nodes[nodeIndex].name, world }
      })
  }
  applySkinBindings(players, instances) {
    const byId = new Map(instances.map((i) => [i.id, i]))
    for (const target of instances) {
      if (!target.skinSource) continue
      const source = byId.get(target.skinSource)
      const src = players.get(target.skinSource),
        dst = players.get(target.id)
      if (!source || source === target || source.skinSource || !src || !dst)
        throw Error('Skin binding requires two skinned instances and an independent source')
      const a = this.meshes.get(src.assetId).data.animation
      const b = this.meshes.get(dst.assetId).data.animation
      if (!a.skins.length || !b.skins.length) throw Error('Skin binding requires skinned assets')
      const normal = instanceNormal(target.world)
      if (!normal[15]) throw Error('Skin binding requires an invertible target transform')
      const offset = target.world.slice(12, 15)
      const inverse = [
        normal[0],
        normal[4],
        normal[8],
        0,
        normal[1],
        normal[5],
        normal[9],
        0,
        normal[2],
        normal[6],
        normal[10],
        0,
        0,
        0,
        0,
        1,
      ]
      for (let row = 0; row < 3; row++)
        inverse[12 + row] = -offset.reduce((sum, v, col) => sum + v * inverse[col * 4 + row], 0)
      const transform = multiply(inverse, source.world)
      const names = new Map()
      const sourceJoints = a.skins.flatMap((skin) => skin.joints)
      const targetOffset = b.skins.reduce((sum, skin) => sum + skin.joints.length, 0)
      for (const node of new Set(sourceJoints)) {
        const name = a.nodes[node].name
        if (name) names.set(name, names.has(name) ? -1 : node)
      }
      const palette = dst.palette.slice()
      let slot = 0
      for (const skin of b.skins) {
        for (const [j, node] of skin.joints.entries()) {
          const sourceNode = names.get(b.nodes[node].name)
          if (sourceNode === undefined || sourceNode < 0)
            throw Error('Skin binding joint name is absent or ambiguous')
          const first = (sourceJoints.length + sourceNode) * 16
          const global = multiply(transform, src.palette.subarray(first, first + 16))
          palette.set(global, (targetOffset + node) * 16)
          palette.set(multiply(global, skin.inverseBind[j]), slot++ * 16)
        }
      }
      if (!palette.every(Number.isFinite)) throw Error('Skin binding transform exceeds float32')
      players.set(target.id, { ...dst, palette, query: undefined, queryPick: undefined })
    }
  }
  setAnimation(id, value) {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).some((k) => !['clip', 'time', 'speed', 'playing', 'loop'].includes(k))
    )
      throw Error('Invalid animation state')
    const p = this.players.get(id)
    if (!p) throw Error('Instance has no animation')
    const state = { ...p.state, ...value },
      clip = this.animations(p.assetId)[state.clip]
    if (
      !clip ||
      !Number.isInteger(state.clip) ||
      !Number.isFinite(state.time) ||
      state.time < 0 ||
      state.time > clip.duration ||
      !Number.isFinite(state.speed) ||
      state.speed < 0.1 ||
      state.speed > 4 ||
      typeof state.playing !== 'boolean' ||
      typeof state.loop !== 'boolean'
    )
      throw Error('Invalid animation state')
    const palette = evaluateAnimation(this.meshes.get(p.assetId).data, state)
    const next = new Map(this.players)
    next.set(id, { ...p, state, palette, query: undefined, queryPick: undefined })
    this.applySkinBindings(next, this.pickInstances)
    this.players = next
    this.shadowPoseRevision++
    this.commitPalettes()
  }
  updateAnimations(delta) {
    if (!Number.isFinite(delta) || !Number.isFinite(Math.fround(delta)) || delta < 0)
      throw Error('Invalid animation delta')
    const next = new Map()
    for (const [id, p] of this.players) {
      const state = { ...p.state }
      if (state.playing && delta) {
        let time = state.time + delta * state.speed
        const duration = this.animations(p.assetId)[state.clip].duration
        if (!Number.isFinite(Math.fround(time))) throw Error('Animation time overflow')
        if (state.loop) time %= duration
        else if (time >= duration) {
          time = duration
          state.playing = false
        }
        state.time = time
      }
      next.set(id, {
        ...p,
        state,
        palette: evaluateAnimation(this.meshes.get(p.assetId).data, state),
      })
    }
    this.applySkinBindings(next, this.pickInstances)
    let poseChanged = false
    for (const [id, p] of next) {
      const previous = this.players.get(id)
      const changed = p.palette.some((v, i) => v !== previous.palette[i])
      p.query = changed ? undefined : previous.query
      p.queryPick = changed ? undefined : previous.queryPick
      poseChanged ||= changed
    }
    if (poseChanged) this.shadowPoseRevision++
    this.players = next
    this.commitPalettes()
  }
  commitPalettes() {
    for (const p of this.players.values())
      this.model.jointMatrices.set(p.palette, p.paletteOffset * 16)
  }
  raySource = null
  rayCache = null
  rayKey = ''
  rayModel() {
    const key = JSON.stringify(
      this.pickInstances.map((i) => [i.assetId, i.world, i.castShadow !== false]),
    )
    if (this.rayCache && this.raySource === this.model && this.rayKey === key) return this.rayCache
    const assets = new Set(this.pickInstances.map((i) => i.assetId))
    let count = 0
    for (const id of assets) count += this.meshes.get(id).count
    if (count * modelVertexFloats * Float32Array.BYTES_PER_ELEMENT > 128 * 1024 * 1024)
      throw Error('Ray scene geometry exceeds 128 MiB')
    const previous = this.raySource === this.model ? this.rayCache?.parts : null
    const parts = []
    let first = 0
    for (const i of this.pickInstances) {
      const mesh = this.meshes.get(i.assetId),
        w = i.world,
        n = instanceNormal(w)
      if (n.every((v) => v === 0)) continue
      if (!mesh.count) continue
      const stamp = JSON.stringify([i.assetId, i.world, i.castShadow !== false])
      const old = previous?.[parts.length]
      if (old?.stamp === stamp && old.first === first) {
        parts.push(old)
        first += mesh.count / 3
        continue
      }
      const vertices = this.model.vertices.subarray(
        mesh.first * modelVertexFloats,
        (mesh.first + mesh.count) * modelVertexFloats,
      )
      parts.push({
        stamp,
        first,
        assetId: i.assetId,
        vertices,
        world: w,
        normal: n,
        castShadow: i.castShadow,
      })
      first += mesh.count / 3
    }
    if (!parts.length) {
      const vertices = new Float32Array(modelTriangleFloats)
      for (let j = 0; j < 3; j++) {
        vertices[j * modelVertexFloats + 3] = 1
        vertices[j * modelVertexFloats + 5] = 1
      }
      const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
      parts.push({ first: 0, vertices, world: identity, normal: identity })
    }
    const rayBase = previous ? this.rayCache.rayBase : {}
    this.raySource = this.model
    this.rayKey = key
    this.rayCache = { ...this.model, parts, rayBase }
    return this.rayCache
  }
  getMaterials(id) {
    const m = this.meshes.get(id)
    if (!m) throw Error('Unknown scene asset')
    return editableMaterials(m.data.materials)
  }
  async setMaterial(id, slot, material) {
    const m = this.meshes.get(id)
    if (!m || !Number.isInteger(slot) || slot < 0 || slot >= m.data.materials.length)
      throw Error('Unknown scene material slot')
    const data = { ...m.data, materials: [...m.data.materials] }
    data.materials[slot] = retainBasisSources(validateMaterial(material), m.data.materials[slot])
    this.meshes = new Map(this.meshes)
    this.meshes.set(id, { ...m, data })
    this.model = null
    // The snapshot clones procedural geometry. Reuse each resident geometry key
    // so rebuilding the packed model retains the edited material data.
    const assets = this.assetsSnapshot.map((asset) =>
      asset.geometry
        ? { ...asset, geometry: this.meshes.get(asset.id)?.geometry ?? asset.geometry }
        : asset,
    )
    return this.build(assets, this.inputSnapshot)
  }
  fork() {
    return Object.assign(new SceneData(), this)
  }
  dispose() {
    this.players = new Map()
    this.animationShadowCache = undefined
    this.raySource = null
    this.rayCache = null
    this.rayKey = ''
    this.shadowRecords = new Float32Array(0)
    this.pickInstances = []
    this.meshes = new Map()
    this.sourceSpaces = new Map()
    this.key = ''
    this.model = null
  }
}

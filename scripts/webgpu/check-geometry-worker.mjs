import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const src = resolve(process.env.NOVA_WEB_SRC || 'web/src')
// Pad the JSON chunk with legal whitespace to exercise the large-file path
// without changing the rig, animation, or BIN chunk of the small test asset.
const robot = readFileSync('assets/SkinningRobot/SkinningRobot.glb')
const jsonLength = robot.readUInt32LE(12)
const end = 20 + jsonLength
const padding = Buffer.alloc(512 * 1024, 32)
const padded = Buffer.concat([robot.subarray(0, end), padding, robot.subarray(end)])
padded.writeUInt32LE(padded.length, 8)
padded.writeUInt32LE(jsonLength + padding.length, 12)
const files = new Map([
  ['/robot.glb', padded],
  ['/helmet.glb', readFileSync('assets/DamagedHelmet/DamagedHelmet.glb')],
])
let requests = 0
const server = createServer(({ url }, res) => {
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>')
  if (files.has(url)) {
    requests++
    return res.writeHead(200, { 'Content-Type': 'model/gltf-binary' }).end(files.get(url))
  }
  if (/^\/[\w-]+\.js$/.test(url)) {
    try {
      const source = readFileSync(resolve(src, url.slice(1)))
      return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(source)
    } catch {}
  }
  res.writeHead(404).end()
})

async function check(mode) {
  const NativeWorker = window.Worker
  let replies = 0, singleReplies = 0
  if (mode === 'disabled') window.Worker = undefined
  else
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        if (mode === 'blocked') throw new DOMException('Worker blocked', 'SecurityError')
        super(mode === 'missing' ? '/MissingWorker.js' : url, options)
        // Count actual worker results so silent main-thread fallback cannot pass.
        this.addEventListener('message', ({ data }) => {
          if (options.type === 'module' && data.bounds && data.triangles && data.shadowData) replies++
          if (data.data?.animation && !data.bounds) singleReplies++
        })
      }
    }
  const { SceneData } = await import('/SceneData.js')
  const assets = [
    { id: 'helmet', url: '/helmet.glb', bvh: 'sah' },
    { id: 'robot', url: '/robot.glb' },
  ]
  const instances = assets.map(({ id }) => ({
    id,
    assetId: id,
    world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  }))
  const scene = new SceneData()
  await scene.update(assets, instances)
  const digest = async (bytes) => {
    if (!bytes.byteLength) throw Error('Empty geometry buffer')
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  }
  async function snapshot(id) {
    const hits = Array.from({ length: 400 }, (_, i) =>
      scene.pick({
        origin: [-1.3 + (i % 20) * 0.14, -1.4 + Math.floor(i / 20) * 0.15, 10],
        direction: [0, 0, -1],
        includeIds: [id],
      }),
    )
    if (!hits.some(Boolean)) throw Error('No pick hits for ' + id)
    return {
      bounds: scene.instanceBounds(id),
      hits: await digest(new TextEncoder().encode(JSON.stringify(hits))),
      shadows: await digest(scene.shadowInstances().shadowRecords),
    }
  }
  const mesh = scene.meshes.get('helmet')
  const vertices = await digest(scene.model.vertices)
  const pixels = await digest(mesh.data.materials[0].baseColorTexture.pixels)
  const skin = await digest(scene.meshes.get('robot').data.skinInputs)
  const helmet = await snapshot('helmet')
  const bind = await snapshot('robot')
  const time = scene.animations('robot')[1].duration * 0.4
  scene.setAnimation('robot', { clip: 1, time, playing: false })
  const pose = await snapshot('robot')
  await scene.update(assets, [instances[0]])
  const cached = scene.meshes.get('helmet')
  if (mesh.picking !== cached.picking || mesh.shadowData !== cached.shadowData)
    throw Error('Lost cached BVH or shadow records')
  scene.dispose()
  const { loadSingleModel } = await import('/GeometryLoader.js')
  const { createAnimationPlayer } = await import('/AnimationData.js')
  const single = await loadSingleModel('/robot.glb')
  const player = createAnimationPlayer(single)
  player.set({ clip: 1, time, playing: false, loop: true, speed: 1 })
  const joints = await digest(single.jointMatrices)
  return { replies, singleReplies, result: { vertices, pixels, skin, helmet, bind, pose, joints } }
}

await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  let baseline
  for (const mode of ['disabled', 'worker', 'blocked', 'missing']) {
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:' + server.address().port)
    requests = 0
    const { replies, singleReplies, result } = await page.evaluate(check, mode)
    assert.equal(replies, mode === 'worker' ? 2 : 0, mode + ' worker results')
    assert.equal(singleReplies, mode === 'worker' ? 1 : 0, mode + ' single model messages')
    assert.equal(requests, 3, mode + ' GLB fetches')
    assert.notDeepEqual(result.bind.hits, result.pose.hits)
    assert.notDeepEqual(result.bind.shadows, result.pose.shadows)
    baseline ??= result
    assert.deepEqual(result, baseline, mode + ' import differs from main thread')
    await page.close()
  }
  console.log('Geometry worker, disabled and blocked fallbacks match for helmet and animated rig.')
} finally {
  await browser?.close()
  server.close()
}

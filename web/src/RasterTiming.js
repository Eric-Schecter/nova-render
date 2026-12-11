// Pass timestamps may overlap on tile GPUs. Preserve raw durations, and report
// interval union separately. Gaps may contain uninstrumented commands.
export function summarizePasses(names, ticks) {
  const ranges = names.map((name, i) => [ticks[i * 2], ticks[i * 2 + 1], name])
  if (!ranges.length || ranges.some(([a, b]) => b < a)) return null
  const ms = (n) => Number(n) / 1e6
  const stages = ranges.map(([a, b, name]) => ({
    name,
    gpuMs: ms(b - a),
    startMs: ms(a - ticks[0]),
    endMs: ms(b - ticks[0]),
  }))
  // The advance of the completion frontier is additive, not exclusive GPU time.
  let frontier = ranges.reduce((t, [a]) => (a < t ? a : t), ticks[0])
  for (let i = 0; i < stages.length; ++i) {
    const end = ranges[i][1]
    stages[i].completionDeltaMs = end > frontier ? ms(end - frontier) : 0
    if (end > frontier) frontier = end
  }
  ranges.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const start = ranges[0][0]
  let end = start,
    covered = 0n,
    sum = 0n
  for (const [a, b] of ranges) {
    sum += b - a
    if (b <= end) continue
    covered += b - (a > end ? a : end)
    end = b
  }
  return {
    stages,
    gpuSpanMs: ms(end - start),
    coveredMs: ms(covered),
    overlapMs: ms(sum - covered),
    gapMs: ms(end - start - covered),
  }
}

// Mirrors upsampleRasterShadows in model.hlsl. Count guide misses, not rays:
// a rejected pixel may still skip tracing due to lighting or material tests.
export function createGuideCounter(device) {
  const module = device.createShaderModule({
    code: `
@group(0) @binding(0) var base: texture_2d<f32>;
@group(0) @binding(1) var normals: texture_2d<f32>;
@group(0) @binding(2) var positions: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> counts: array<atomic<u32>,2>;
var<workgroup> visible: atomic<u32>;
var<workgroup> missed: atomic<u32>;
fn normal(p:vec2i)->vec3f {
  let e = textureLoad(normals,p,0).zw;
  let z = 1.0-abs(e.x)-abs(e.y);
  let t = clamp(-z,0.0,1.0);
  return normalize(vec3f(e+select(vec2f(t),vec2f(-t),e>=vec2f(0)),z));
}
fn depth(p:vec2i)->f32 {
  let d=textureLoad(positions,p,0).xy;
  return d.x+d.y;
}
fn weight(pixel:vec2i, size:vec2i)->f32 {
  let f=vec2f(pixel%2)*0.5;
  let p=pixel+1;
  let n=normal(p);
  let z=depth(p);
  var total=0.0;
  for(var i=0;i<4;i++){
    let o=vec2i(i%2,i/2);
    let q=min(pixel/2+o,(size-1)/2)*2+1;
    let dz=abs(depth(q)-z);
    let a=dot(n,normal(q));
    if(textureLoad(base,q,0).w<=0 || dz>=0.025 || a<0.9){continue;}
    let b=mix(1.0-f,f,vec2f(o));
    total+=(b.x*b.y+0.02)*(1.0-dz/0.025)*a;
  }
  return total;
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32){
  let size=vec2i(textureDimensions(base))-2;
  let p=vec2i(id.xy);
  if(all(p<size) && textureLoad(base,p+1,0).w>0){
    atomicAdd(&visible,1u);
    if(weight(p,size)<0.002){atomicAdd(&missed,1u);}
  }
  workgroupBarrier();
  if(lane==0u){
    atomicAdd(&counts[0],atomicLoad(&visible));
    atomicAdd(&counts[1],atomicLoad(&missed));
  }
}`,
  })
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  })
  const buffer = device.createBuffer({
    size: 8,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  })
  return {
    encode(encoder, guides, readback) {
      encoder.clearBuffer(buffer)
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            ...guides.map((t, binding) => ({ binding, resource: t.createView() })),
            { binding: 3, resource: { buffer } },
          ],
        }),
      )
      pass.dispatchWorkgroups(
        Math.ceil((guides[0].width - 2) / 8),
        Math.ceil((guides[0].height - 2) / 8),
      )
      pass.end()
      encoder.copyBufferToBuffer(buffer, 0, readback, 2048, 8)
    },
    destroy: () => buffer.destroy(),
  }
}

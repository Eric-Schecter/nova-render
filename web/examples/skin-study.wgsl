struct Settings {
  right: vec4f, up: vec4f, eye: vec4f, light: vec4f, viewport: vec4f,
}
@group(0) @binding(0) var<uniform> s: Settings;
@group(0) @binding(1) var albedo: texture_2d<f32>;
@group(0) @binding(2) var normalMap: texture_2d<f32>;
@group(0) @binding(3) var texSampler: sampler;

struct VertexOut {
  @builtin(position) clip: vec4f,
  @location(0) point: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
}

@vertex fn model(
  @location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f
) -> VertexOut {
  return VertexOut(vec4f(dot(p, s.right.xyz) * s.right.w,
    (dot(p, s.up.xyz) + s.up.w) * s.right.w * s.viewport.x,
    0.5 - dot(p, s.eye.xyz) * 0.2, 1.0), p, n, vec2f(uv.x, 1.0 - uv.y));
}

struct LightOut {
  @location(0) diffuse: vec4f,
  @location(1) specular: vec4f,
  @location(2) guide: vec4f,
  @location(3) base: vec4f,
}

@fragment fn light(i: VertexOut) -> LightOut {
  let ng = normalize(i.normal);
  let dx = dpdx(i.point);
  let dy = dpdy(i.point);
  let tx = dpdx(i.uv);
  let ty = dpdy(i.uv);
  let a = cross(dy, ng);
  let b = cross(ng, dx);
  let t = a * tx.x + b * ty.x;
  let bt = a * tx.y + b * ty.y;
  let inv = inverseSqrt(max(max(dot(t,t), dot(bt,bt)), 1e-12));
  let bump = textureSample(normalMap, texSampler, i.uv).xyz * 2.0 - vec3f(1);
  let n = normalize((t * bump.x + bt * bump.y) * inv * .38 + ng * bump.z);
  let base = textureSample(albedo, texSampler, i.uv).rgb;
  let l = normalize(s.light.xyz);
  let v = s.eye.xyz;
  if s.viewport.z > .5 && s.viewport.z < 1.5 {
    // Match the ToonSkin preset's half-Lambert band, warm terminator and rim.
    let warmth = s.viewport.w;
    let halfLambert = .5 * dot(ng,l) + .5;
    let band = smoothstep(.30,.62,halfLambert);
    let shadow = mix(vec3f(.76,.72,.74),vec3f(.92,.58,.54),warmth);
    let lit = mix(vec3f(1,.99,.98),vec3f(1.06,1,.96),warmth * .65);
    let term = (halfLambert - .43) / .17;
    let tint = mix(shadow,lit,band) + vec3f(.14,.032,.022) * exp(-term*term) * warmth;
    let rim = vec3f(1,.84,.78) * pow(1-clamp(dot(n,v),0,1),3.0) * .22 * .65;
    return LightOut(vec4f(tint,1), vec4f(rim,1), vec4f(ng,i.clip.z), vec4f(base,1));
  }
  let h = normalize(l + v);
  let nl = max(dot(n,l), 0.0);
  let nv = max(dot(n,v), .001);
  let nh = max(dot(n,h), 0.0);
  let vh = clamp(dot(v,h), 0.0, 1.0);
  let alpha2 = pow(.4, 4.0);
  let den = nh * nh * (alpha2 - 1.0) + 1.0;
  let d = alpha2 / (3.14159265 * den * den);
  let k = .245;
  let g = nv / (nv * (1-k) + k) * nl / (nl * (1-k) + k);
  let f = .035 + .965 * pow(1-vh, 5.0);
  let spec = d * g * f * nl / max(4 * nv * nl, .001);
  let fill = max(dot(n,normalize(vec3f(-.6,.5,.7))), 0.0);
  let irradiance = vec3f(1,.91,.82) * nl * .91 + vec3f(.38,.51,.76) * fill * .24 + vec3f(.045);
  return LightOut(vec4f(irradiance, 1), vec4f(vec3f(1,.91,.82) * spec * 2.9, 1),
    vec4f(ng, i.clip.z), vec4f(base, 1));
}

@group(0) @binding(4) var diffuse: texture_2d<f32>;
@group(0) @binding(5) var specular: texture_2d<f32>;
@group(0) @binding(6) var guide: texture_2d<f32>;
@group(0) @binding(7) var filtered: texture_2d<f32>;
@group(0) @binding(8) var baseColor: texture_2d<f32>;

@vertex fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array<vec2f,3>(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
  return vec4f(p[i],0,1);
}

fn blur(p: vec2i, axis: vec2i, source: texture_2d<f32>) -> vec4f {
  let center = textureLoad(source,p,0);
  if center.a < .5 || s.light.w <= 0.0 { return center; }
  let g = textureLoad(guide,p,0);
  var sum = center.rgb;
  var weight = vec3f(1);
  let stride = max(1.0, s.viewport.y * s.light.w / 230.0);
  let last = vec2i(textureDimensions(source)) - 1;
  for (var tap = -6; tap <= 6; tap++) {
    if tap == 0 { continue; }
    let q = clamp(p + axis * i32(round(f32(tap) * stride)), vec2i(0), last);
    let c = textureLoad(source,q,0);
    let gn = textureLoad(guide,q,0);
    let boundary = c.a * exp(-abs(gn.w-g.w)*260.0) * smoothstep(.65,.96,dot(g.xyz,gn.xyz));
    let x = f32(tap);
    let w = exp(-x*x * vec3f(.055,.16,.28)) * boundary;
    sum += c.rgb * w;
    weight += w;
  }
  return vec4f(sum / weight, center.a);
}

@fragment fn horizontal(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return blur(vec2i(p.xy),vec2i(1,0),diffuse);
}

fn inkIllustration(at: vec2i) -> vec4f {
  let center = textureLoad(guide,at,0);
  let paper = vec3f(.94,.90,.80);
  if center.w <= 0 { return vec4f(paper,1); }
  let light = .5+.5*dot(normalize(center.xyz),normalize(s.light.xyz));
  let dark = vec3f(.58,.46,.32);
  let mid = vec3f(.78,.64,.45);
  let pale = vec3f(.93,.83,.62);
  let palette = select(select(dark,mid,light > .43),pale,light > .72);
  let edgeOffsets = array<vec2i,4>(vec2i(-1,0),vec2i(1,0),vec2i(0,-1),vec2i(0,1));
  let last = vec2i(textureDimensions(guide))-1;
  var edge = 0.0;
  for (var i=0; i<4; i++) {
    let other = textureLoad(guide,clamp(at+edgeOffsets[i],vec2i(0),last),0);
    let depthEdge = smoothstep(.005,.018,abs(center.w-other.w));
    let crease = smoothstep(.18,.50,1-dot(center.xyz,other.xyz));
    edge = max(edge,max(depthEdge,crease));
  }
  let hatchA = (at.x+at.y) % 9 == 0 && light < .59;
  let hatchB = (at.x-at.y) % 11 == 0 && light < .40;
  let stroke = max(edge,select(0.0,.66,hatchA || hatchB));
  return vec4f(mix(palette,vec3f(.14,.11,.09),stroke),1);
}

@fragment fn composite(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let at = vec2i(p.xy);
  if s.viewport.z > 1.5 { return inkIllustration(at); }
  let c = blur(at,vec2i(0,1),filtered);
  if c.a < .5 { return vec4f(.055,.068,.095,1); }
  let color = max(c.rgb * textureLoad(baseColor,at,0).rgb + textureLoad(specular,at,0).rgb, vec3f(0));
  let mapped = color * (2.51*color+vec3f(.03)) / (color*(2.43*color+vec3f(.59))+vec3f(.14));
  return vec4f(pow(clamp(mapped,vec3f(0),vec3f(1)),vec3f(1.0/2.2)),1);
}

struct Study {
  width: f32,
  height: f32,
  scene: u32,
  stylized: u32,
  geometric: u32,
}
@group(0) @binding(0) var<uniform> study: Study;

const SUN = vec3f(-.494, .419, .762);

@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let points = array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
  return vec4f(points[index],0,1);
}

fn hash(v: vec2f) -> f32 {
  return fract(sin(dot(v,vec2f(127.1,311.7)))*43758.5453);
}

fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f*f*(3-2*f);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),w.x),
    mix(hash(i+vec2f(0,1)),hash(i+1),w.x),w.y);
}

fn fbm(p: vec2f) -> f32 {
  return .58*noise(p) + .28*noise(p*2.13+9) + .14*noise(p*4.27-6);
}

fn sunDirection() -> vec3f {
  return select(SUN,normalize(vec3f(-.53,.18,.84)),study.scene==1u);
}

fn sky(d: vec3f, stylized: bool) -> vec3f {
  let elevation = max(d.y,0.0);
  let sunAngle = clamp(dot(d,sunDirection()),0.0,1.0);
  let horizon = vec3f(.75,.76,.72);
  let zenith = vec3f(.12,.36,.64);
  var color = mix(horizon,zenith,pow(elevation,.48));
  let corona = pow(sunAngle,32.0) * .20 + pow(sunAngle,180.0) * .35;
  let disc = smoothstep(.9996,.99985,sunAngle);
  color += vec3f(1,.58,.26)*(corona+disc*2.5);
  let plane = d.xz / (max(d.y,0.0)+.19);
  let cloud = fbm(plane*2.7+vec2f(9,2)) + .14*sin(plane.x*1.6);
  let clouds = smoothstep(.50,.69,cloud)*smoothstep(.01,.2,elevation);
  let cloudTone = mix(vec3f(.51,.57,.65),vec3f(1.05,.98,.85),smoothstep(.58,.77,cloud));
  color = mix(color,cloudTone,clouds*.88);
  if stylized {
    color = mix(vec3f(.82,.87,.72),vec3f(.065,.35,.60),smoothstep(0.0,.84,elevation));
    let mask = smoothstep(.555,.57,cloud)*smoothstep(.05,.13,elevation);
    let shade = mix(vec3f(.47,.62,.72),vec3f(1,.98,.83),smoothstep(.618,.635,cloud));
    let graphicSun = smoothstep(.9987,.9992,sunAngle);
    color = mix(mix(color,vec3f(1.1,.78,.32),graphicSun),shade,mask);
  }
  return color;
}

// Lambert diffuse and dielectric GGX with Schlick Fresnel and Smith masking.
fn pbr(base: vec3f, n: vec3f, v: vec3f, rough: f32) -> vec3f {
  let h = normalize(v+SUN);
  let nl = max(dot(n,SUN),0.0);
  let nv = max(dot(n,v),.001);
  let nh = max(dot(n,h),0.0);
  let alpha = rough*rough;
  let a2 = alpha*alpha;
  let q = nh*nh*(a2-1)+1;
  let distribution = a2/(3.14159*q*q);
  let k = (rough+1)*(rough+1)/8;
  let visibility = (nl/(nl*(1-k)+k))*(nv/(nv*(1-k)+k));
  let fresnel = .04+.96*pow(1-max(dot(v,h),0.0),5.0);
  let spec = distribution*visibility*fresnel/(4*max(nl*nv,.001));
  return base*mix(vec3f(.21,.28,.36),vec3f(.40,.46,.49),n.y*.5+.5)
    + (base*.28+spec)*nl*vec3f(2,1.77,1.44);
}

const WATER_EYE = vec3f(0,.88,-5);
const WATER_FIELD = .36;
// Grid coordinates are dimensionless; the wave vectors below are in radians per metre.
struct WaterSurface { position: vec3f, normal: vec3f }
fn waveSurface(p: vec2f) -> WaterSurface {
  let wave = array(vec2f(.48,1.03),vec2f(-1.12,.66),vec2f(2.4,1.83),vec2f(-4.4,2.6));
  let amplitude = array(.48,.20,.065,.022);
  let phase = array(.82,-1.6,.28,1.85);
  var position = vec3f(p.x,0,p.y);
  var tx = vec3f(1,0,0);
  var tz = vec3f(0,0,1);
  for (var i=0u;i<4u;i++) {
    let k = wave[i];
    let w = normalize(k);
    let theta = dot(p,k)+phase[i];
    let a = amplitude[i];
    let displacement = vec3f(.59*w.x*cos(theta),sin(theta),.59*w.y*cos(theta));
    let derivative = vec3f(-.59*w.x*sin(theta),cos(theta),-.59*w.y*sin(theta));
    position += a*displacement;
    tx += a*k.x*derivative;
    tz += a*k.y*derivative;
  }
  return WaterSurface(position,normalize(cross(tz,tx)));
}

struct WaterVertex {
  @builtin(position) clip: vec4f,
  @location(0) param: vec2f,
  @location(1) world: vec3f,
}

@vertex fn waterVertex(@builtin(vertex_index) id: u32) -> WaterVertex {
  let column = id%321u;
  let row = id/321u;
  let u = f32(column)/320;
  let v = f32(row)/256;
  let z = .18 + 118*v*v;
  let span = 1.4 + z*WATER_FIELD*study.width/study.height;
  let p = WATER_EYE.xz + vec2f((2*u-1)*span,z);
  let surface = waveSurface(p);
  let world = select(vec3f(p.x,0,p.y),surface.position,study.geometric!=0u);
  let delta = world-WATER_EYE;
  let forward = normalize(vec3f(0,-.035,1));
  let up = normalize(vec3f(0,1,.035));
  let depth = dot(delta,forward);
  let clip = vec4f(-delta.x*study.height/(study.width*WATER_FIELD),dot(delta,up)/WATER_FIELD,
    depth*1.00025-.03,depth);
  return WaterVertex(clip,p,world);
}

@fragment fn waterFragment(input: WaterVertex) -> @location(0) vec4f {
  let stylized = study.stylized!=0u;
  let p = input.param;
  let t = distance(input.world,WATER_EYE);
  let d = normalize(input.world-WATER_EYE);
  let detail = 1-smoothstep(10.0,46.0,t);
  let n = normalize(mix(waveSurface(p).normal,vec3f(0,1,0),smoothstep(18.0,86.0,t)));
  let waveA = dot(p,vec2f(.48,1.03))+.82;
  let waveB = dot(p,vec2f(-1.12,.66))-1.6;
  let reflected = reflect(d,n);
  let fresnel = .02 + .98*pow(1-clamp(dot(n,-d),0.0,1.0),5.0);
  let transmitted = mix(vec3f(.045,.31,.29),vec3f(.011,.12,.19),smoothstep(1.0,24.0,t));
  let sparkle = pow(max(dot(reflected,sunDirection()),0.0),310.0);
  var color = mix(transmitted,sky(reflected,false),fresnel) + sparkle*vec3f(1.7,1.26,.68);
  if stylized {
    let band = smoothstep(.27,.32,n.z + .28) * .38 + smoothstep(.53,.57,n.z+.28)*.30;
    color = mix(vec3f(.019,.18,.29),vec3f(.075,.53,.54),band);
    color = mix(color,sky(reflected,true),fresnel*.60);
    let stroke = abs(sin(waveA+sin(waveB)*.52));
    let foam = (1-smoothstep(.047,.12,stroke))*smoothstep(.23,.42,noise(p*.8));
    color = mix(color,vec3f(.65,.89,.82),foam*.54*detail + smoothstep(.43,.74,sparkle)*.46);
  }
  color = mix(color,sky(d,stylized),smoothstep(35.0,114.0,t));
  return displayColor(color);
}

fn terrain(p: vec2f) -> f32 {
  let ridge = 7.2 + sin(p.y*.24)*2.1;
  let crest = max(0.,1-abs(p.x-ridge)*.089);
  let farRidge = max(0.,1-abs(p.x-24+sin(p.y*.11)*5)*.087);
  let detail = fbm(p*.42);
  let summit = .54 + .26*sin(p.y*.36) + detail*.42;
  return .45*detail + pow(crest,1.34)*summit*7.2
    + pow(farRidge,1.15)*(4.0+2.6*sin(p.y*.16)+detail*3);
}

fn mountain(origin: vec3f,d: vec3f,stylized: bool) -> vec3f {
  var t = .2;
  var hit = false;
  var p = origin;
  for (var i=0;i<105;i++) {
    p = origin+d*t;
    let gap = p.y-terrain(p.xz);
    if gap < .022 { hit = true; break; }
    t += clamp(gap*.43,.045,1.6);
    if t>76 { break; }
  }
  if !hit { return sky(d,stylized); }
  let e = .085;
  let n = normalize(vec3f(terrain(p.xz-vec2f(e,0))-terrain(p.xz+vec2f(e,0)),
    2*e,terrain(p.xz-vec2f(0,e))-terrain(p.xz+vec2f(0,e))));
  let grain = fbm(p.xz*1.4);
  let snow = smoothstep(3.55,4.15,p.y + n.y*.68 + grain*.72);
  let stone = mix(vec3f(.19,.22,.24),vec3f(.39,.38,.33),grain);
  let meadow = vec3f(.22,.26,.11) * (.65 + .55*grain);
  let rock = mix(meadow,stone,smoothstep(1.,2.75,p.y));
  var color = pbr(mix(rock,vec3f(.82,.89,.94),snow),n,-d,.76);
  if stylized {
    let shade = max(0.0,dot(n,SUN));
    let planes = .53 + .22*smoothstep(.26,.31,shade) + .25*smoothstep(.61,.65,shade);
    let paint = mix(vec3f(.22,.36,.23),vec3f(.36,.41,.49),smoothstep(1.7,2.2,p.y));
    color = mix(paint,vec3f(.95,.97,.85),smoothstep(.39,.58,snow))*planes;
  }
  return mix(color,mix(sky(d,stylized),vec3f(.54,.65,.72),.52),1-exp(-t*.016));
}

struct Hit { t: f32, normal: vec3f, part: u32 }

fn ellipsoid(o: vec3f,d: vec3f,c: vec3f,r: vec3f,tMax: f32,part: u32) -> Hit {
  let q = (o-c)/r;
  let ray = d/r;
  let a = dot(ray,ray);
  let b = dot(q,ray);
  let h = b*b-a*(dot(q,q)-1);
  if h<0 { return Hit(tMax,vec3f(0),0); }
  let t = (-b-sqrt(h))/a;
  if t<=0 || t>=tMax { return Hit(tMax,vec3f(0),0); }
  return Hit(t,normalize((o+d*t-c)/(r*r)),part);
}

const TREES = array(vec2f(-4,3),vec2f(-1.6,5.5),vec2f(2.9,2.5),vec2f(5,6),
  vec2f(.2,9),vec2f(-6,10),vec2f(5,12),vec2f(-3,14));

fn grove(origin: vec3f,d: vec3f,stylized: bool) -> vec3f {
  var hit = Hit(100,vec3f(0,1,0),0);
  if d.y<0 {
    hit = Hit(min(100.0,-origin.y/d.y),vec3f(0,1,0),1);
  }
  for (var i=0u;i<8u;i++) {
    let tree = TREES[i];
    let scale = .83+.43*hash(tree);
    let center = vec3f(tree.x,0,tree.y);
    let trunk = ellipsoid(origin,d,center+vec3f(0,1.03,0)*scale,vec3f(.15,1.22,.17)*scale,hit.t,2);
    if trunk.part>0 { hit = trunk; }
    for (var j=0u;j<6u;j++) {
      let angle = f32(j)*2.39996+f32(i);
      let cluster = vec3f(cos(angle)*.73,2.15+.87*hash(vec2f(f32(i),f32(j))),sin(angle)*.70);
      let leaves = ellipsoid(origin,d,center+cluster*scale,vec3f(.82,.85,.76)*scale,hit.t,3);
      if leaves.part>0 { hit = leaves; }
    }
  }
  // Staggered grass-card rows with tapered blade silhouettes.
  for (var i=0;i<19;i++) {
    let z = -3.5+f32(i)*.55;
    let rowT = (z-origin.z)/d.z;
    let rowX = origin.x + d.x*rowT;
    let jitter = .38*(noise(vec2f(rowX*1.65,f32(i)*3.2))-.5);
    let t = (z+jitter-origin.z)/d.z;
    if t>0 && t<hit.t {
      let point = origin+d*t;
      let cell = floor(point.x*11+f32(i)*.59);
      let scatter = hash(vec2f(cell,f32(i)));
      let height = .065+.23*scatter*scatter;
      let y = point.y / height;
      let blade = fract(point.x*11+f32(i)*.59)-.5;
      if scatter>.28 && y>=0 && y<1 && abs(blade-(scatter-.5)*y*y)<.30*(1-y) {
        hit = Hit(t,normalize(vec3f(scatter-.5,.58,-.68)),4);
      }
    }
  }
  if hit.part==0 || hit.t>=100 { return sky(d,stylized); }
  let p = origin+d*hit.t;
  var n = hit.normal;
  let grain = fbm(p.xz*.61 + p.y*vec2f(.35,.91));
  var base = mix(vec3f(.13,.22,.066),vec3f(.38,.45,.14),grain);
  var shadow = 1.;
  if hit.part==1 || hit.part==4 {
    for (var i=0u;i<8u;i++) {
      let q = p.xz-TREES[i]+SUN.xz*1.65;
      shadow = min(shadow,.53+.47*smoothstep(.35,2.45,dot(q,q)));
    }
    if hit.part==4 { base *= .67 + .57*smoothstep(0.0,.28,p.y); }
  }
  if hit.part==2 { base=vec3f(.24,.12,.055)*(.7+.48*grain); }
  if hit.part==3 {
    base=mix(vec3f(.06,.18,.045),vec3f(.37,.49,.11),grain);
    let flecks = fbm(vec2f(p.x+p.y*.7,p.z+p.y*.4)*9.5);
    base *= .71+.48*flecks;
    let detailNormal = vec3f(flecks-.5,noise(p.xy*13)-.5,noise(p.yz*12)-.5);
    n = normalize(n+detailNormal*.37);
  }
  var color = pbr(base,n,-d,.88)*shadow;
  if stylized {
    let illumination = max(dot(n,SUN),0.0)*shadow;
    let band = .55+.22*smoothstep(.25,.29,illumination)+.23*smoothstep(.53,.57,illumination);
    color = base*band*1.50;
    if hit.part==3 { color = mix(vec3f(.09,.23,.20),vec3f(.64,.71,.20),band*.79)*(.77+.28*grain); }
    if hit.part==4 { color *= .85; }
  }
  let haze = select(vec3f(.64,.69,.65),vec3f(.73,.81,.64),stylized);
  return mix(color,haze,1-exp(-hit.t*.011));
}

fn ray(eye: vec3f,aim: vec3f,uv: vec2f,field: f32) -> vec3f {
  let forward = normalize(aim-eye);
  let right = normalize(cross(forward,vec3f(0,1,0)));
  let up = cross(right,forward);
  return normalize(forward + (uv.x*right+uv.y*up)*field);
}

@fragment fn fragment(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  let uv = vec2f((pixel.x-.5*study.width)/study.height,.5-pixel.y/study.height)*2;
  let stylized = study.stylized != 0u;
  var color: vec3f;
  switch study.scene {
    case 0u: {
      color = sky(ray(vec3f(0),vec3f(-.33,.28,1),uv,.43),stylized);
    }
    case 1u: {
      let d = ray(WATER_EYE,WATER_EYE+vec3f(0,-.035,1),uv,WATER_FIELD);
      color = sky(d,stylized);

    }
    case 2u: {
      let eye = vec3f(-13,3, -3);
      color = mountain(eye,ray(eye,vec3f(10,3.5,1.4),uv,.32),stylized);
    }
    default: {
      let eye = vec3f(.15,1.86,-6);
      color = grove(eye,ray(eye,vec3f(0,1.58,4),uv,.36),stylized);
    }
  }
  return displayColor(color);
}

fn displayColor(color: vec3f) -> vec4f {
  let graded = color/(.86+color*.32);
  return vec4f(pow(clamp(graded,vec3f(0),vec3f(1)),vec3f(0.45454545)),1);
}

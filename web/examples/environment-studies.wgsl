struct Study {
  width: f32,
  height: f32,
  scene: u32,
  stylized: u32,
  geometric: u32,
  scattering: u32,
  sunElevation: f32,
  detailed: u32,
  low: u32,
  seconds: f32,
  contactFoam: u32,
  waterOutput: u32,
  refraction: u32,
  reflection: u32,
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
  if study.scene == 0u {
    let angle = radians(study.sunElevation);
    return vec3f(-.55*cos(angle),sin(angle),.835165*cos(angle));
  }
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

// Spherical, single-scattering atmosphere. Lengths and extinction are in km and km^-1.
const EARTH = 6360.0;
const TOP = 6440.0;
const RAYLEIGH = vec3f(.0058,.0135,.0331);
const MIE = .0038;

fn boundary(p: vec3f, d: vec3f) -> f32 {
  let b = dot(p,d);
  return -b+sqrt(b*b+TOP*TOP-dot(p,p));
}

fn density(p: vec3f) -> vec2f {
  let height = max(length(p)-EARTH,0.0);
  return exp(-height/vec2f(8.0,1.2));
}

fn extinction(column: vec2f) -> vec3f {
  return RAYLEIGH*column.x + vec3f(MIE*1.1*column.y);
}

fn sunlight(p: vec3f, sun: vec3f) -> vec3f {
  let limit = boundary(p,sun);
  var column = vec2f(0);
  for (var i=0;i<8;i++) {
    let a = f32(i)/8;
    let b = f32(i+1)/8;
    let span = limit*(b*b-a*a);
    column += density(p+sun*(limit*a*a+.5*span))*span;
  }
  return exp(-extinction(column));
}

struct Air { glow: vec3f, transmission: vec3f }

fn integrateAir(eye: vec3f, d: vec3f, sun: vec3f, limit: f32) -> Air {
  let mu = dot(d,sun);
  let phaseR = .059683*(1+mu*mu);
  let g = .76;
  let phaseM = .079577*(1-g*g)/pow(1+g*g-2*g*mu,1.5);
  var column = vec2f(0);
  var glow = vec3f(0);
  for (var i=0;i<24;i++) {
    let a = f32(i)/24;
    let b = f32(i+1)/24;
    let span = limit*(b*b-a*a);
    let point = eye+d*(limit*a*a+.5*span);
    let segment = density(point)*span;
    let incoming = sunlight(point,sun)*exp(-extinction(column+.5*segment));
    glow += incoming*(RAYLEIGH*segment.x*phaseR + MIE*segment.y*phaseM);
    column += segment;
  }
  return Air(glow*12,exp(-extinction(column)));
}

fn skyLandscape(d: vec3f, stylized: bool) -> vec3f {
  let sun = sunDirection();
  let eye = vec3f(0,EARTH+.18,0);
  let heading = atan2(d.x,d.z);
  let slope = d.y/length(d.xz);
  var distanceKm = 0.0;
  var ridge = 0.0;
  var layer = 0.0;
  for (var i=0;i<3;i++) {
    let k = f32(i);
    let x = heading*(5+k*2)+k*11;
    let crest = -.112+.059*k+.092*fbm(vec2f(x,4+k))+.030*sin(x*1.7);
    if slope < crest {
      distanceKm = 2.8 + 6*k*k;
      ridge = crest-slope;
      layer = k;
      break;
    }
  }
  let atmospheric = study.scattering != 0u;
  if distanceKm>0 {
    let folds = fbm(vec2f(heading*17+ridge*31,layer*7+ridge*49));
    let normal = normalize(vec3f((folds-.5)*2,.53,-.6));
    var light = max(dot(normal,sun),0.0);
    if stylized { light = floor(light*4+.5)/4; }
    let rock = mix(vec3f(.085,.12,.10),vec3f(.26,.25,.19),folds);
    var direct = vec3f(1,.91,.77);
    if atmospheric { direct = sunlight(eye+d*distanceKm,sun)*2; }
    let surface = rock*(vec3f(.32,.38,.49)+light*direct);
    if atmospheric {
      let air = integrateAir(eye,d,sun,distanceKm);
      return surface*air.transmission+air.glow;
    }
    return mix(surface,sky(d,stylized),1-exp(-distanceKm*.027));
  }
  if !atmospheric { return sky(d,stylized); }
  let air = integrateAir(eye,d,sun,boundary(eye,d));
  var color = air.glow;
  if stylized {
    let luminance = max(dot(color,vec3f(.2126,.7152,.0722)),.001);
    color *= mix(luminance,round(luminance*14)/14,.52)/luminance;
  }
  let solar = sunlight(eye,sun);
  color += solar*8*smoothstep(.99965,.99988,dot(d,sun));
  let elevation = max(d.y,0.0);
  let plane = d.xz/(elevation+.19);
  let cloud = fbm(plane*2.7+vec2f(9,2))+.14*sin(plane.x*1.6);
  var coverage = smoothstep(.50,.69,cloud)*smoothstep(.01,.2,elevation)*.88;
  var shade = smoothstep(.58,.77,cloud);
  if stylized {
    coverage = smoothstep(.555,.57,cloud)*smoothstep(.05,.13,elevation);
    shade = smoothstep(.618,.635,cloud);
  }
  let cloudLight = sunlight(eye+vec3f(0,2,0),sun);
  return mix(color,color*.40+cloudLight*mix(.48,1.25,shade),coverage);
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

@group(0) @binding(1) var<storage,read> heights: array<f32>;
fn waveCell(c:vec2i)->f32 {
  if(any(c<vec2i(0)) || any(c>=vec2i(192))){return 0.;}
  return heights[c.y*192+c.x];
}
fn fluidHeight(h:f32)->f32 {return select(h,0.,h == -8.);}
fn rippleHeight(p:vec2f)->f32 {
  let q=(p+vec2f(16,5))*6.-.5;
  let c=vec2i(floor(q));
  let a=fract(q);
  return mix(mix(fluidHeight(waveCell(c)),fluidHeight(waveCell(c+vec2i(1,0))),a.x),
    mix(fluidHeight(waveCell(c+vec2i(0,1))),fluidHeight(waveCell(c+vec2i(1,1))),a.x),a.y);
}
fn obstacle(p:vec2f)->bool {return waveCell(vec2i(floor((p+vec2f(16,5))*6.))) == -8.;}
// Trace the opaque box and submerged bed of this procedural scene along the
// camera ray. The gap is measured in view-space metres, before projection.
const BREAKWATER_MIN = vec3f(82./6.-16.,-.75,45./6.-5.);
const BREAKWATER_MAX = vec3f(107./6.-16.,.27,49./6.-5.);
fn opaqueTravel(world:vec3f, ray:vec3f)->f32 {
  let lo=BREAKWATER_MIN;
  let hi=BREAKWATER_MAX;
  let safe=select(vec3f(-1.),vec3f(1.),ray>=vec3f(0))*max(abs(ray),vec3f(.00001));
  let a=(lo-world)/safe;
  let b=(hi-world)/safe;
  let enter=min(a,b);
  let leave=max(a,b);
  let near=max(enter.x,max(enter.y,enter.z));
  let far=min(leave.x,min(leave.y,leave.z));
  var travel=select(120.,(-.75-world.y)/safe.y,ray.y<-.00001);
  if(far>=max(near,0.)){travel=min(travel,max(near,0.));}
  return clamp(travel,0.,120.);
}
fn masonry(point:vec3f)->vec3f {
  // The same longitudinal joint runs across the bed, wall face and dry cap.
  let uv=vec2f(point.x,(point.z+point.y)*1.4);
  let seam=abs(fract(uv+.5)-.5);
  let mortar=min(seam.x,seam.y);
  let stone=vec3f(.31,.245,.155)*(.82+.22*noise(point.xz*8.));
  return mix(vec3f(.065,.075,.065),stone,smoothstep(.014,.041,mortar));
}
fn projectedOpaqueHit(origin:vec3f,ray:vec3f,stepLength:f32,stepCount:i32)->vec4f {
  let forward=normalize(vec3f(0,-.035,1));
  let up=normalize(vec3f(0,1,.035));
  var low=0.;
  for(var i=1;i<=stepCount;i++){
    var high=f32(i)*stepLength;
    let delta=origin+ray*high-WATER_EYE;
    let depth=dot(delta,forward);
    if(depth<=0. || abs(delta.x)>depth*WATER_FIELD*study.width/study.height ||
      abs(dot(delta,up))>depth*WATER_FIELD){break;}
    // Evaluate this scene's opaque depth at the projected sample.
    let eyeRay=normalize(delta);
    if(length(delta)>=opaqueTravel(WATER_EYE,eyeRay)){
      for(var j=0;j<5;j++){
        let mid=(low+high)*.5;
        let q=origin+ray*mid-WATER_EYE;
        if(length(q)>=opaqueTravel(WATER_EYE,normalize(q))){high=mid;}else{low=mid;}
      }
      return vec4f(origin+high*ray,1);
    }
    low=high;
  }
  return vec4f(0);
}
// Test one footprint sample against the visible opaque surface. The thickness
// check rejects false hits at silhouettes; misses retain the sky contribution.
fn waterReflection(origin:vec3f,ray:vec3f,background:vec3f)->vec3f {
  if(ray.y<=0.){return background;}
  let candidate=projectedOpaqueHit(origin,ray,.12,48);
  if(candidate.w>0.){
    let viewRay=normalize(candidate.xyz-WATER_EYE);
    let surface=WATER_EYE+viewRay*opaqueTravel(WATER_EYE,viewRay);
    // Reject silhouettes where the march crossed a depth discontinuity.
    let confidence=1.-smoothstep(.035,.14,distance(surface,candidate.xyz));
    if(surface.y>0.){
      return mix(background,masonry(surface),confidence);
    }
  }
  return background;
}
fn shorelineMask(p:vec2f,gap:f32)->f32 {
  let crest=smoothstep(.002,.035,rippleHeight(p));
  let grain=noise(p*vec2f(9.,15.))*.65+noise(p*27.)*.35;
  let reach=(.11+.96*crest)*(.55+.8*grain);
  return (1.-smoothstep(.012,reach,gap))*smoothstep(.20,.64,grain+.18*crest);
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
  var world = select(vec3f(p.x,0,p.y),surface.position,study.geometric!=0u);
  if(study.geometric==2u){
    world=vec3f(p.x,select(rippleHeight(p),.27,obstacle(p)),p.y);
  }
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
  var n = normalize(mix(waveSurface(p).normal,vec3f(0,1,0),smoothstep(18.0,86.0,t)));
  if(study.geometric==2u){
    let dx=vec2f(1./6.,0);
    n=normalize(vec3f(rippleHeight(p-dx)-rippleHeight(p+dx),2./6.,rippleHeight(p-dx.yx)-rippleHeight(p+dx.yx)));
  }
  let waveA = dot(p,vec2f(.48,1.03))+.82;
  let waveB = dot(p,vec2f(-1.12,.66))-1.6;
  let reflected = reflect(d,n);
  let fresnel = .02 + .98*pow(1-clamp(dot(n,-d),0.0,1.0),5.0);
  let transmitted = mix(vec3f(.045,.31,.29),vec3f(.011,.12,.19),smoothstep(1.0,24.0,t));
  let sparkle = pow(max(dot(reflected,sunDirection()),0.0),310.0);
  let rayDx=dpdx(reflected);
  let rayDy=dpdy(reflected);
  let posDx=dpdx(input.world);
  let posDy=dpdy(input.world);
    if(study.geometric==2u && obstacle(p)){if(study.waterOutput!=0u){return vec4f(0,0,0,1);}
      return displayColor(masonry(input.world));}
  var reflectionColor = sky(reflected,stylized);
  if(study.geometric==2u && study.reflection!=0u){
    // Integrate silhouette coverage across this pixel in both screen directions.
    let origin=input.world+n*.009;
    // Bound the reflected pixel footprint at both faces of the breakwater.
    // Only footprints crossing the box silhouette need four visibility tests.
    let frontZ=BREAKWATER_MIN.z;
    let backZ=BREAKWATER_MAX.z;
    let invZ=1./max(reflected.z,.001);
    let frontT=clamp((frontZ-origin.z)*invZ,0.,5.76);
    let backT=clamp((backZ-origin.z)*invZ,0.,5.76);
    let front=(origin+frontT*reflected).xy;
    let back=(origin+backT*reflected).xy;
    let radius3=.5*(abs(posDx)+abs(posDy)+max(frontT,backT)*(abs(rayDx)+abs(rayDy)));
    let radius=radius3.xy+abs(reflected.xy)*invZ*radius3.z+vec2f(.015);
    let lo=vec2f(BREAKWATER_MIN.x,0.);
    let hi=BREAKWATER_MAX.xy;
    let overlaps=all(max(front,back)+radius>=lo) && all(min(front,back)-radius<=hi);
    let interior=all(front-radius>lo) && all(front+radius<hi);
    if(overlaps && !interior){
      reflectionColor=vec3f(0);
      for(var k=0u;k<4u;k++){
        let offset=vec2f(f32(k & 1u),f32(k >> 1u))*.5-.25;
        let r=normalize(reflected+offset.x*rayDx+offset.y*rayDy);
        reflectionColor+=.25*waterReflection(origin+offset.x*posDx+offset.y*posDy,r,sky(reflected,stylized));
      }
    }else{
      reflectionColor=waterReflection(origin,reflected,reflectionColor);
    }
  }
  var color = mix(transmitted,reflectionColor,fresnel) + sparkle*vec3f(1.7,1.26,.68);
  if stylized {
    let band = smoothstep(.27,.32,n.z + .28) * .38 + smoothstep(.53,.57,n.z+.28)*.30;
    color = mix(vec3f(.019,.18,.29),vec3f(.075,.53,.54),band);
    color = mix(color,reflectionColor,fresnel*.60);
    let stroke = abs(sin(waveA+sin(waveB)*.52));
    let foam = (1-smoothstep(.047,.12,stroke))*smoothstep(.23,.42,noise(p*.8));
    color = mix(color,vec3f(.65,.89,.82),select(foam*.54*detail,smoothstep(.045,.12,input.world.y)*.7,study.geometric==2u) + smoothstep(.43,.74,sparkle)*.46);
  }
  if(study.geometric==2u){
    let travel=opaqueTravel(input.world,d);
    let gap=travel*dot(d,normalize(vec3f(0,-.035,1)));
    var hit=vec4f(input.world+travel*d,1.);
    let bent=refract(d,faceForward(n,d,n),1./1.333);
    if(study.refraction!=0u){
      hit=projectedOpaqueHit(input.world,bent,.13,24);
    }
    if(study.waterOutput==3u){
      return vec4f(fract(hit.x*.5),fract(hit.z*.5),.25,1)*hit.w;
    }
    // Off-screen rays can still sample the known procedural bed and breakwater.
    if(hit.w==0.){hit=vec4f(input.world+bent*opaqueTravel(input.world,bent),1.);}
    {
      let path=distance(hit.xyz,input.world);
      let transmission=exp(-path*vec3f(.62,.29,.19));
      let bed=masonry(hit.xyz);
      let weight=(1.-fresnel)*exp(-.04*t);
      color=mix(color,bed*transmission+vec3f(.045,.26,.24)*(1.-transmission),
        weight*select(.93,.75,stylized));
    }
    let mask=shorelineMask(p,gap);
    if(study.waterOutput==1u){return vec4f(vec3f(clamp(gap/1.2,0.,1.)),1.);}
    if(study.waterOutput==2u){return vec4f(vec3f(mask),1.);}
    if(study.contactFoam!=0u){
      color=mix(color,select(vec3f(.76,.86,.83),vec3f(.82,.98,.90),stylized),
        select(mask*.90,smoothstep(.12,.70,mask)*.91,stylized));
    }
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
  let base = .45*detail + pow(crest,1.34)*summit*7.2
    + pow(farRidge,1.15)*(4.0+2.6*sin(p.y*.16)+detail*3);
  if study.detailed == 0u { return base; }
  // Spurs run downhill from the winding crest. Their troughs cut into the flank.
  let run = abs(p.x-ridge);
  let drainage = p.y*.92 + run*.58 + .65*sin(p.y*.66) + (detail-.5)*1.7;
  let spur = 1.-abs(sin(drainage));
  let gully = exp(-10.*spur*spur);
  let folded = 1.-abs(sin(p.y*.82 + detail*2.1 + sin(p.y*.47)));
  let uplift = crest*(.91*folded + .43*spur);
  let incision = crest*smoothstep(.3,3.,run)*(.79*gully+.38*sin(2.*drainage));
  let bedding = base*4.1 + p.y*.64 + .30*sin(p.x*.61);
  return base + uplift-incision + crest*.14*tanh(3.*sin(bedding));
}

// Fracture coordinates follow the exposed face so steep walls keep their block scale.
// x is the joint mask, y is the bedding offset, zw tilt the broken face.
fn rockFracture(p: vec3f) -> vec4f {
  let uv = vec2f(p.z*.91+p.x*.26, p.y*1.47-p.x*.36+p.z*.29)
    + .24*vec2f(noise(p.xz*2.3),noise(p.yz*2.1));
  let cell = floor(uv);
  let local = fract(uv);
  var first = 12.;
  var second = 12.;
  var slab = cell;
  for (var y=-1; y<=1; y++) {
    for (var x=-1; x<=1; x++) {
      let offset = vec2f(f32(x),f32(y));
      let id = cell+offset;
      let jitter = vec2f(hash(id),hash(id+vec2f(37.,11.)));
      let delta = local-offset-(.18+.64*jitter);
      let dist = dot(delta,delta);
      if dist<first { second=first; first=dist; slab=id; }
      else { second=min(second,dist); }
    }
  }
  let joint = 1.-smoothstep(.012,.10,second-first);
  return vec4f(joint,hash(slab+12.7),hash(slab+29.2)-.5,hash(slab+53.1)-.5);
}

fn mountain(origin: vec3f,d: vec3f,stylized: bool) -> vec3f {
  var t = .2;
  var hit = false;
  var previous = t;
  var p = origin;
  for (var i=0;i<select(105,180,study.detailed!=0u);i++) {
    p = origin+d*t;
    let gap = p.y-terrain(p.xz);
    if gap < .022 {
      if study.detailed != 0u {
        for (var j=0;j<6;j++) {
          let mid = (previous+t)*.5;
          let q = origin+d*mid;
          if q.y-terrain(q.xz)<.022 { t=mid; } else { previous=mid; }
        }
        p = origin+d*t;
      }
      hit = true;
      break;
    }
    previous = t;
    t += clamp(gap*select(.43,.25,study.detailed!=0u),select(.045,.035,study.detailed!=0u),1.6);
    if t>76 { break; }
  }
  if !hit { return sky(d,stylized); }
  let e = .085;
  var n = normalize(vec3f(terrain(p.xz-vec2f(e,0))-terrain(p.xz+vec2f(e,0)),
    2*e,terrain(p.xz-vec2f(0,e))-terrain(p.xz+vec2f(0,e))));
  let grain = fbm(p.xz*1.4);
  var snow = smoothstep(3.55,4.15,p.y + n.y*.68 + grain*.72);
  var stone = mix(vec3f(.19,.22,.24),vec3f(.39,.38,.33),grain);
  var bedTone = 1.;
  if study.detailed != 0u {
    let exposed = (1.-smoothstep(.48,.92,n.y))*smoothstep(1.6,3.2,p.y)
      *(1.-smoothstep(13.,21.,t))*smoothstep(.16,.63,grain);
    let fracture = rockFracture(p);
    let tilt = vec3f(fracture.z,.72*fracture.w,fracture.w);
    n = normalize(n + exposed*.91*(tilt-n*dot(n,tilt)));
    let phase = p.y*5.7 + p.z*.83 + .9*sin(p.x*.61) + 1.9*grain;
    let bed = sin(phase + exposed*(fracture.y-.5)*5.4);
    let continuity = 1.-exposed*smoothstep(.48,.83,fracture.y);
    bedTone = mix(.97,.86+.22*smoothstep(-.48,.36,bed),continuity);
    bedTone *= 1.+exposed*(.24*fracture.z-.12*fracture.x);
    stone *= bedTone;
    snow *= smoothstep(.42,.90,n.y + .12*(grain-.5));
  }
  let meadow = vec3f(.22,.26,.11) * (.65 + .55*grain);
  let rock = mix(meadow,stone,smoothstep(1.,2.75,p.y));
  var color = pbr(mix(rock,vec3f(.82,.89,.94),snow),n,-d,.76);
  if stylized {
    let shade = max(0.0,dot(n,SUN));
    let planes = .53 + .22*smoothstep(.26,.31,shade) + .25*smoothstep(.61,.65,shade);
    let paint = mix(vec3f(.22,.36,.23),vec3f(.36,.41,.49),smoothstep(1.7,2.2,p.y));
    color = mix(paint*bedTone,vec3f(.95,.97,.85),smoothstep(.39,.58,snow))*planes;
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

fn wind(p: vec2f) -> vec3f {
  let phase = dot(p,vec2f(.75,.29))-study.seconds*2.2;
  let gust = .12*sin(phase)+.041*sin(2.4*phase+.6);
  return vec3f(gust,0,.38*gust);
}

fn groveEye() -> vec3f {
  if study.low == 1u { return vec3f(-1.5+study.seconds*.48,.39,-4.7); }
  return vec3f(.25,1.52,-4.2);
}
fn groveForward() -> vec3f {
  return normalize(select(vec3f(-.25,.15,1),vec3f(.02,.035,1),study.low==1u));
}

struct PlantVertex {
  @builtin(position) clip: vec4f, @location(0) n: vec3f, @location(1) world: vec3f,
  @location(2) material: vec2f,
}
@vertex fn plantVertex(@location(0) p: vec3f,@location(1) n: vec3f,@location(2) material: vec3f) -> PlantVertex {
  let world = p+material.z*wind(p.xz);
  let delta = world-groveEye();
  let forward = groveForward();
  let right = normalize(cross(forward,vec3f(0,1,0)));
  let up = cross(right,forward);
  let depth = dot(delta,forward);
  return PlantVertex(vec4f(dot(delta,right)*study.height/(study.width*.36),dot(delta,up)/.36,
    depth*1.00025-.03,depth),n,world,material.xy);
}

@fragment fn plantFragment(i: PlantVertex) -> @location(0) vec4f {
  let view = normalize(groveEye()-i.world);
  var n = normalize(i.n);
  if dot(n,view)<0 { n = -n; }
  let kind = u32(i.material.x+.5);
  var base = vec3f(.20,.102,.046);
  if kind==3u { base=mix(vec3f(.053,.15,.023),vec3f(.24,.41,.065),i.material.y); }
  if kind==4u { base=mix(vec3f(.085,.18,.03),vec3f(.35,.45,.085),i.material.y)*(.61+.39*smoothstep(0.,.26,i.world.y)); }
  var color=pbr(base,n,view,.83);
  let diffuse=max(dot(n,SUN),0.);
  let transmitted=max(dot(-n,SUN),0.)*(.30+.70*pow(max(dot(-view,SUN),0.),3.));
  if study.stylized!=0u {
    color=base*(.60+.40*smoothstep(.20,.24,diffuse)+.45*smoothstep(.58,.63,diffuse));
  }
  if kind==3u || kind==4u {
    let light=select(transmitted,smoothstep(.19,.42,transmitted)*.56,study.stylized!=0u);
    color+=vec3f(.57,.62,.12)*light*select(.56,1.,kind==3u);
  }
  return displayColor(mix(color,vec3f(.64,.69,.65),1-exp(-distance(i.world,groveEye())*.011)));
}

fn grove(origin: vec3f,d: vec3f,stylized: bool) -> vec3f {
  var hit = Hit(100,vec3f(0,1,0),0);
  if d.y<0 {
    hit = Hit(min(100.0,-origin.y/d.y),vec3f(0,1,0),1);
  }
  if study.detailed==0u {
  for (var i=0u;i<8u;i++) {
    let tree = TREES[i];
    let scale = .83+.43*hash(tree);
    let center = vec3f(tree.x,0,tree.y);
    let trunk = ellipsoid(origin,d,center+vec3f(0,1.03,0)*scale,vec3f(.15,1.22,.17)*scale,hit.t,2);
    if trunk.part>0 { hit = trunk; }
    for (var j=0u;j<6u;j++) {
      let angle = f32(j)*2.39996+f32(i);
      let cluster = vec3f(cos(angle)*.73,2.15+.87*hash(vec2f(f32(i),f32(j))),sin(angle)*.70);
      let leaves = ellipsoid(origin,d,center+cluster*scale+wind(tree)*.78,vec3f(.82,.85,.76)*scale,hit.t,3);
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
      if scatter>.28 && y>=0 && y<1 && abs(blade-(scatter-.5)*y*y-wind(vec2f(cell/11,z)).x*y*y*2)<.30*(1-y) {
        hit = Hit(t,normalize(vec3f(scatter-.5,.58,-.68)),4);
      }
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
      color = skyLandscape(ray(vec3f(0),vec3f(-.33,.14,1),uv,.43),stylized);
    }
    case 1u: {
      let d = ray(WATER_EYE,WATER_EYE+vec3f(0,-.035,1),uv,WATER_FIELD);
      color = sky(d,stylized);

    }
    case 2u: {
      let eye = select(vec3f(-13,3,-3),vec3f(-1.9,3.25,-1.4),study.low!=0u);
      color = mountain(eye,ray(eye,select(vec3f(10,3.5,1.4),vec3f(6.8,4.6,2.3),study.low!=0u),uv,.32),stylized);
    }
    default: {
      let eye = groveEye();
      color = grove(eye,ray(eye,eye+groveForward(),uv,.36),stylized);
    }
  }
  return displayColor(color);
}

fn displayColor(color: vec3f) -> vec4f {
  let graded = color/(.86+color*.32);
  return vec4f(pow(clamp(graded,vec3f(0),vec3f(1)),vec3f(0.45454545)),1);
}

@group(0) @binding(0) var chapel: texture_2d<f32>;
@group(0) @binding(1) var torso: texture_2d<f32>;
@group(0) @binding(2) var cape: texture_2d<f32>;
@group(0) @binding(3) var forearm: texture_2d<f32>;
@group(0) @binding(4) var weapon: texture_2d<f32>;
@group(0) @binding(5) var linearSampler: sampler;
@group(0) @binding(6) var<uniform> settings: vec2f;

@group(0) @binding(7) var strikePoses: texture_2d<f32>;

@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  let p=array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
  return vec4f(p[i],0,1);
}
const TAU=6.2831853;
// Joint coordinates in the illustration's 543 × 724 design space.
const SIZE=vec2f(543,724);
const ELBOW=vec2f(115,406);
const WRIST=vec2f(160,478);
const TIP=vec2f(2,3);
fn rotate(p:vec2f,a:f32)->vec2f {
  return vec2f(cos(a)*p.x-sin(a)*p.y,sin(a)*p.x+cos(a)*p.y);
}
fn lift(t:f32)->f32 {return .5-.5*cos(TAU*t);}
fn armAngle(t:f32)->f32 {return -.058*lift(t);}
fn handAngle(t:f32)->f32 {return .14*lift(t);}
fn swordPoint(p:vec2f,t:f32)->vec2f {
  let hand=WRIST+rotate(p-WRIST,handAngle(t));
  return ELBOW+rotate(hand-ELBOW,armAngle(t));
}
fn layer(tex:texture_2d<f32>,p:vec2f)->vec4f {
  let uv=p/SIZE;
  let s=textureSampleLevel(tex,linearSampler,clamp(uv,vec2f(0),vec2f(1)),0.);
  return vec4f(s.rgb,select(0.,s.a,all(uv>=vec2f(0))&&all(uv<=vec2f(1))));
}
fn over(background:vec3f,s:vec4f)->vec3f {return mix(background,s.rgb,s.a);}
fn streak(d:vec2f,velocity:vec2f,tail:f32,width:f32)->f32 {
  let along=normalize(velocity);
  let x=dot(d,along);
  let y=dot(d,vec2f(-along.y,along.x));
  let tip=clamp(x,-tail,0.);
  return exp(-((x-tip)*(x-tip)+y*y)/(width*width))*(1.+.72*tip/tail);
}
fn stagLight(uv:vec2f,paint:vec3f,t:f32)->vec3f {
  let origin=vec2f(.743,.109);
  let local=(uv-origin)*vec2f(.75,1.);
  let envelope=smoothstep(.015,.075,t)*(1.-smoothstep(.20,.33,t));
  let reach=max(0.,t-.035)*1.23;
  let sweep=exp(-pow((length(local)-reach)/.034,2.));
  // Isolate the painted cyan tines above the brow, in the moving chapel's UVs.
  let mask=smoothstep(.39,.74,paint.g)*smoothstep(.06,.23,paint.b-paint.r)
    *smoothstep(.64,.72,uv.x)*(1.-smoothstep(.095,.15,uv.y));
  var light=vec3f(.37,.94,1.)*mask*(.30+2.2*sweep)*envelope;
  for(var i=0;i<16;i++){
    let f=f32(i);
    let u=clamp((t-.075-.006*f)/.24,0.,1.);
    let pos=mix(origin,vec2f(.11,.135),u)+vec2f(.014*sin(9.*u+f),-.058*sin(3.14159*u)+.016*sin(f*2.4));
    let d=(uv-pos)*vec2f(.75,1.);
    light+=vec3f(.20,.70,.95)*exp(-dot(d,d)*140000.)*sin(3.14159*u);
  }
  return light;
}
fn burst(p:vec2f,t:f32)->vec3f {
  let hit=.52;
  let dt=(t-hit)*6.;
  if(dt<0. || dt>2.65){return vec3f(0);}
  let d=p-swordPoint(TIP,t);
  let flash=exp(-dt*5.5)*smoothstep(0.,.045,dt);
  let ray=rotate(d,-.30);
  var light=vec3f(1.,.72,.32)*flash*(1.4*exp(-dot(d,d)/340.)+
    2.*exp(-abs(ray.x)/32.-abs(ray.y)/1.4)+2.*exp(-abs(ray.x)/1.7-abs(ray.y)/29.));
  for(var i=0;i<40;i++){
    let f=f32(i);
    let long=i<11;
    let seed=fract(f*.618034);
    let birth=hit+select(.1*seed,.023*seed,long);
    let age=(t-birth)*6.;
    let life=select(1.1+.85*seed,.50+.35*seed,long);
    if(age<0. || age>life){continue;}
    let a=-.72+1.55*fract(f*.381966+.09);
    let v=vec2f(cos(a),sin(a))*select(20.+42.*seed,118.+116.*seed,long);
    let center=swordPoint(TIP,birth)+v*age+vec2f(0,14.)*age*age;
    let delta=p-center;
    let fade=smoothstep(0.,.045,age)*(1.-smoothstep(life*.34,life,age));
    let tail=select(2.,min(31.,3.+age*100.),long);
    let core=streak(delta,v+vec2f(0,28.*age),tail,select(1.65,1.65,long));
    light+=vec3f(1.,.49+.27*seed,.13)*(core+.20*exp(-dot(delta,delta)/27.))*fade;
  }
  return light;
}
// One drifting sprite per wrapping cell. Fade at cell edges keeps respawns invisible.
fn driftingField(uv:vec2f,t:f32,grid:vec2f,travel:vec2f,warm:bool)->vec3f {
  let field=uv*grid-travel*t;
  let cell=floor(field);
  let wrapped=cell-floor(cell/abs(travel))*abs(travel);
  let seed=fract(sin(dot(wrapped,vec2f(23.17,71.63))+grid.x)*4375.35);
  let phase=TAU*(t+seed);
  let center=vec2f(.5)+.22*vec2f(sin(phase),cos(phase+seed*7.));
  let d=(fract(field)-center)*vec2f(540.,720.)/grid;
  let radius=select(.95,1.65,warm)*(.7+seed);
  let axis=rotate(d,-.76);
  let q=axis/vec2f(radius,select(1.4,3.7,warm)*radius);
  let energy=exp(-dot(q,q))+.17*exp(-dot(d,d)/(15.*radius*radius));
  return select(vec3f(.25,.68,.96),vec3f(1.,.63,.23),warm)*energy*(.67+.33*cos(phase));
}
const IMPACT=0.52;
fn strikePose(t:f32)->f32 {
  // Lift slowly, snap through in 150 ms, hold, then settle.
  return .30*smoothstep(.28,.485,t)+1.05*smoothstep(.495,IMPACT,t)
    -1.35*smoothstep(.54,.83,t);
}
fn impactSpray(p:vec2f,age:f32)->vec3f {
  if(age<0. || age>1.65){return vec3f(0);}
  let joints=ELBOW+rotate(WRIST+rotate(TIP-WRIST,.14*1.35)-ELBOW,-.058*1.35);
  let delta=p-joints;
  let flash=exp(-age*17.);
  var light=vec3f(1.,.80,.46)*flash*(exp(-dot(delta,delta)/820.)+
    exp(-abs(delta.y)/2.-abs(delta.x)/65.));
  // Eight shells of 36 seeded rays. Evaluate only the angular cell and its neighbours.
  for(var i=0;i<8;i++){
    let shell=f32(i);
    let gravity=vec2f(0,36.+shell*5.);
    let d=delta-gravity*age*age;
    let sector=atan2(d.y,d.x)*36./TAU+18.;
    for(var j=-1;j<=1;j++){
      let cell=floor(sector)+f32(j);
      let id=cell-36.*floor(cell/36.)+36.*shell;
      let rand=fract(sin(id*17.31+4.1)*4178.56);
      let theta=(cell+.12+.76*rand-18.)*TAU/36.;
      let dir=vec2f(cos(theta),sin(theta));
      let speed=110.+shell*72.+110.*rand;
      let radius=speed*(1.-exp(-2.*age))*.5;
      let offset=d-dir*radius;
      let life=.34+.13*shell+.26*rand;
      let fade=1.-smoothstep(life*.27,life,age);
      let tail=max(1.,min(radius,.055*speed*exp(-2.*age)));
      light+=vec3f(1.,.36+.48*rand,.12+.24*rand)*streak(offset,dir,tail,1.+1.4*rand)*fade;
    }
  }
  return light;
}
// A broad front crosses the illustration diagonally; bright shafts pass behind the figure.
fn illumination(uv:vec2f,seconds:f32)->f32 {
  let age=seconds-.19*dot(uv,vec2f(.38,.62));
  return smoothstep(0.,.075,age)*exp(-2.4*max(age-.1,0.))*
    (1.-smoothstep(1.45,2.1,age));
}
fn litPaint(rgb:vec3f,light:vec3f)->vec3f {
  // Preserve ink blacks and roll off the existing painted highlights.
  let base=clamp(rgb,vec3f(0),vec3f(1));
  return rgb+(1.-base)*(1.-exp(-light*(.045+sqrt(base))));
}
// Each cell owns a shard in a translating, rotated lattice. Its birth time follows
// the slash across the card, so the wake fills the chapel without a tip emitter.
fn shardWave(uv:vec2f,age:f32,near:bool)->vec3f {
  if(age<0. || age>1.55){return vec3f(0);}
  let spacing=select(34.,63.,near);
  let motion=select(155.,340.,near)*(1.-exp(-2.8*age));
  let xy=rotate(uv*vec2f(540.,720.),.58)-vec2f(motion,30.*age*age);
  let cell=floor(xy/spacing);
  let seed=fract(sin(dot(cell,vec2f(37.73,91.17)))*4375.23);
  let other=fract(seed*67.31);
  let center=(cell+.18+.64*vec2f(seed,other))*spacing;
  let birthPos=rotate(center,-.58)/vec2f(540.,720.);
  let localAge=age-.28*clamp(.48*birthPos.x+.52*(1.-birthPos.y),0.,1.)-.085*other;
  let fade=smoothstep(0.,.047,localAge)*(1.-smoothstep(.18+.14*seed,.72+.50*other,localAge));
  let d=rotate(xy-center,.46*(seed-.5)+.32*sin(5.*age+seed*TAU));
  let radius=select(.8,1.55,near)*(1.+seed);
  let lengthPx=radius*(2.+4.*other);
  let diamond=max(0.,1.-abs(d.x)/lengthPx-abs(d.y)/radius);
  let halo=.27*exp(-dot(d,d)/(5.*radius*radius));
  let tint=mix(vec3f(.28,.82,1.),vec3f(1.,.69,.21),select(.12,.92,near));
  return tint*(2.1*diamond+halo)*fade;
}
@fragment fn fragment(@builtin(position) pixel:vec4f)->@location(0) vec4f {
  let uv=vec2f(fract(pixel.x/540.),pixel.y/720.);
  let drawn=settings.y>5.5 && pixel.x>=540.;
  let storm=settings.y>5.5 || (settings.y>4.5 && pixel.x>=540.);
  let world=settings.y>4.5 || (settings.y>3.5 && pixel.x>=540.);
  let impact=settings.y>3.5 || (settings.y>2.5 && pixel.x>=540.);
  let scene=settings.y>2.5 || (settings.y>1.5 && pixel.x>=540.);
  let strong=settings.y>1.5 || (settings.y>.5 && pixel.x>=540.);
  let t=select(0.,settings.x,settings.y>.5 || pixel.x>=540.);
  let angle=t*TAU;
  let pose=select(lift(t),strikePose(t),impact);
  let ambient=select(1.,.16,impact);
  let bgUV=(uv-.5)*.975+.5+vec2f(.006*sin(angle),.003*(1.-cos(angle)));
  var color=textureSampleLevel(chapel,linearSampler,bgUV,0.).rgb;
  color*=1.+.10*smoothstep(.55,1.,uv.x)*(1.-smoothstep(.28,.50,uv.y))*sin(angle);
  if(strong){color+=stagLight(bgUV,color,t);}
  if(scene){color+=ambient*driftingField(bgUV,t,vec2f(9,12),vec2f(7,-9),false);}
  let age=(t-IMPACT)*6.;
  let energy=select(0.,illumination(uv,(t-IMPACT)*6.),world)*select(1.,.32,storm);
  if(world){
    let shaft=pow(.5+.5*cos(32.*(bgUV.x+.39*bgUV.y)+1.6*sin(9.*bgUV.x)),4.);
    color=litPaint(color,energy*vec3f(1.9,1.35,.85))+
      energy*(.15+.85*shaft)*(1.-.66*uv.y)*vec3f(.38,.30,.18);
  }
  if(storm){color+=shardWave(uv,age,false);}
  if(drawn){
    let seconds=t*6.;
    // Animate on held drawings. The passing drawing bridges the fast cut and the slower recovery.
    let passing=(seconds>=2.99 && seconds<3.12) || (seconds>=4.15 && seconds<4.32);
    let finish=seconds>=3.12 && seconds<4.15;
    let frame=select(select(0.,1.,passing),2.,finish);
    let coil=smoothstep(2.25,2.95,seconds);
    let drive=smoothstep(2.95,3.16,seconds);
    let recover=smoothstep(3.46,4.48,seconds);
    let shift=-.042*coil+.101*drive-.059*recover;
    let lean=-.046*coil+.12*drive-.074*recover;
    let card=uv*vec2f(.75,1.);
    let base=vec2f(.375,.85);
    let samplePoint=base+rotate(card-base-vec2f(shift,.015*drive-.015*recover),-lean);
    let local=(samplePoint-vec2f(-.12,.075))/.99;
    let sprite=textureSampleLevel(strikePoses,linearSampler,
      vec2f((frame+clamp(local.x,.001,.999))/3.,clamp(local.y,0.,1.)),0.);
    let inside=all(local>=vec2f(0)) && all(local<=vec2f(1));
    color=over(color,vec4f(litPaint(sprite.rgb,energy*vec3f(.9,.6,.35)),select(0.,sprite.a,inside)));
    color+=shardWave(uv,age,true)*mix(.22,1.,smoothstep(.08,.24,length(uv-vec2f(.51,.25))));
    return vec4f(color,1.);
  }
  let litBackground=color;
  let rest=(uv-vec2f(.022,.12))/1.01;
  let swing=select(0.,-.24*smoothstep(.31,.475,t)+1.24*smoothstep(.483,.52,t)
    -.19*smoothstep(.54,.60,t)-.81*smoothstep(.62,.84,t),storm);
  let pivot=vec2f(225,580);
  let p=pivot+rotate(rest*SIZE-pivot-vec2f(12.,3.)*swing,-.32*swing);
  let freeEnd=smoothstep(.61,.98,rest.x);
  let lag=rest.x*4.-rest.y*3.-.6;
  let cloth=p-freeEnd*vec2f(4.5*sin(2.*angle),13.*(sin(angle+lag)-sin(lag))+select(0.,24.*strikePose(t-.032),storm));
  let hair=(1.-smoothstep(.20,.46,rest.x))*smoothstep(.09,.18,rest.x)*(1.-smoothstep(.20,.31,rest.y));
  let chest=exp(-dot((rest-vec2f(.51,.38))*vec2f(4,6),(rest-vec2f(.51,.38))*vec2f(4,6)));
  let body=layer(torso,p+vec2f(-6.*hair,2.4*chest)*sin(angle));
  color=over(color,body);
  let fabric=layer(cape,cloth);
  color=over(color,fabric);
  let arm=ELBOW+rotate(p-ELBOW,.058*pose+.012*swing);
  let sleeve=layer(forearm,arm);
  color=over(color,sleeve);
  let hand=WRIST+rotate(arm-WRIST,-.14*pose-.04*swing);
  let steel=layer(weapon,hand);
  let edge=exp(-pow((hand.x-.435*hand.y-1.)/4.,2.))*(1.-smoothstep(370.,396.,hand.y));
  let sweep=exp(-pow((hand.y-(450.-970.*t))/29.,2.))*sin(.5*angle);
  color=over(color,vec4f(steel.rgb+vec3f(1.,.76,.37)*edge*sweep,steel.a));
  // Detached embers use the tip pose at birth, not the current wrist pose.
  for(var i=0;i<12;i++){
    let f=f32(i);
    let birth=.29+.018*f;
    let age=(t-birth)*6.;
    if(impact || age<0. || age>1.45){continue;}
    let start=swordPoint(TIP,birth);
    let speed=vec2f(9.+23.*fract(f*.618),-13.-16.*fract(f*.373));
    let center=start+speed*age+vec2f(2.4,3.)*age*age;
    let d=p-center;
    let glow=exp(-dot(d,d)/2.2)+.20*exp(-dot(d,d)/18.);
    let fade=smoothstep(0.,.08,age)*(1.-smoothstep(.5,1.45,age));
    color+=vec3f(1.,.58,.19)*glow*fade;
  }
  if(world){
    let skinGuard=smoothstep(.065,.24,length(rest-vec2f(.49,.22)));
    // The painted layers already occlude the chapel shafts. Light their surfaces separately.
    let cover=1.-(1.-body.a)
      *(1.-fabric.a)*(1.-sleeve.a)*(1.-steel.a);
    let paint=color-litBackground*(1.-cover);
    color=litBackground*(1.-cover)+cover*litPaint(paint/max(cover,.001),
      energy*mix(.58,1.25,skinGuard)*vec3f(1.5,.91,.43));
  }
  else if(impact){color+=impactSpray(p,(t-IMPACT)*6.);}
  else if(strong){color+=burst(p,t);}
  if(scene){
    let clearance=smoothstep(.08,.23,length((rest-vec2f(.49,.22))*vec2f(.8,1.)));
    color+=ambient*driftingField(uv,t,vec2f(5,6),vec2f(3,-5),true)*clearance;
  }
  if(storm){color+=shardWave(uv,age,true)*mix(.22,1.,smoothstep(32.,88.,distance(p,vec2f(253,152))));}
  return vec4f(color,1);
}

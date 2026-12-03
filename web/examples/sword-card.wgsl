@group(0) @binding(0) var chapel: texture_2d<f32>;
@group(0) @binding(1) var torso: texture_2d<f32>;
@group(0) @binding(2) var cape: texture_2d<f32>;
@group(0) @binding(3) var forearm: texture_2d<f32>;
@group(0) @binding(4) var weapon: texture_2d<f32>;
@group(0) @binding(5) var linearSampler: sampler;
@group(0) @binding(6) var<uniform> phase: f32;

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
@fragment fn fragment(@builtin(position) pixel:vec4f)->@location(0) vec4f {
  let uv=vec2f(fract(pixel.x/540.),pixel.y/720.);
  let t=select(0.,phase,pixel.x>=540.);
  let angle=t*TAU;
  let bgUV=(uv-.5)*.975+.5+vec2f(.006*sin(angle),.003*(1.-cos(angle)));
  var color=textureSampleLevel(chapel,linearSampler,bgUV,0.).rgb;
  color*=1.+.10*smoothstep(.55,1.,uv.x)*(1.-smoothstep(.28,.50,uv.y))*sin(angle);
  let rest=(uv-vec2f(.022,.12))/1.01;
  let p=rest*SIZE;
  let freeEnd=smoothstep(.61,.98,rest.x);
  let lag=rest.x*4.-rest.y*3.-.6;
  let cloth=p-freeEnd*vec2f(4.5*sin(2.*angle),13.*(sin(angle+lag)-sin(lag)));
  let hair=(1.-smoothstep(.20,.46,rest.x))*smoothstep(.09,.18,rest.x)*(1.-smoothstep(.20,.31,rest.y));
  let chest=exp(-dot((rest-vec2f(.51,.38))*vec2f(4,6),(rest-vec2f(.51,.38))*vec2f(4,6)));
  color=over(color,layer(torso,p+vec2f(-6.*hair,2.4*chest)*sin(angle)));
  color=over(color,layer(cape,cloth));
  let arm=ELBOW+rotate(p-ELBOW,-armAngle(t));
  color=over(color,layer(forearm,arm));
  let hand=WRIST+rotate(arm-WRIST,-handAngle(t));
  let steel=layer(weapon,hand);
  let edge=exp(-pow((hand.x-.435*hand.y-1.)/4.,2.))*(1.-smoothstep(370.,396.,hand.y));
  let sweep=exp(-pow((hand.y-(450.-970.*t))/29.,2.))*sin(.5*angle);
  color=over(color,vec4f(steel.rgb+vec3f(1.,.76,.37)*edge*sweep,steel.a));
  // Detached embers use the tip pose at birth, not the current wrist pose.
  for(var i=0;i<12;i++){
    let f=f32(i);
    let birth=.29+.018*f;
    let age=(t-birth)*6.;
    if(age<0. || age>1.45){continue;}
    let start=swordPoint(TIP,birth);
    let speed=vec2f(9.+23.*fract(f*.618),-13.-16.*fract(f*.373));
    let center=start+speed*age+vec2f(2.4,3.)*age*age;
    let d=p-center;
    let glow=exp(-dot(d,d)/2.2)+.20*exp(-dot(d,d)/18.);
    let fade=smoothstep(0.,.08,age)*(1.-smoothstep(.5,1.45,age));
    color+=vec3f(1.,.58,.19)*glow*fade;
  }
  return vec4f(color,1);
}

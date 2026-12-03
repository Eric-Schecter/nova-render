@group(0) @binding(0) var chapel: texture_2d<f32>;
@group(0) @binding(1) var knight: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var<uniform> phase: f32;
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  let p=array(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
  return vec4f(p[i],0,1);
}
const TAU=6.2831853;
@fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f {
  // Both panels use the same plate, pose and effects at the loop boundary.
  let uv=vec2f(fract(p.x/540.),p.y/720.);
  let t=select(0.,phase,p.x>=540.);
  let angle=t*TAU;
  let bgUV=(uv-.5)*.975+.5+vec2f(.006*sin(angle),.003*(1.-cos(angle)));
  var color=textureSampleLevel(chapel,linearSampler,bgUV,0.).rgb;
  let mist=smoothstep(.55,1.,uv.x)*(1.-smoothstep(.28,.50,uv.y));
  color*=1.+.10*mist*sin(angle);
  var q=(uv-vec2f(.022,.12))/1.01;
  let cape=smoothstep(.59,.97,q.x)*smoothstep(.17,.39,q.y);
  let hair=(1.-smoothstep(.20,.46,q.x))*smoothstep(.09,.18,q.x)*(1.-smoothstep(.20,.31,q.y));
  q.y-=cape*(.022*sin(angle+q.x*4.-q.y*3.)-.022*sin(q.x*4.-q.y*3.));
  q.x-=cape*.01*sin(angle*2.)+hair*.012*sin(angle);
  let chest=exp(-dot((q-vec2f(.51,.38))*vec2f(4.,6.),(q-vec2f(.51,.38))*vec2f(4.,6.)));
  q.y+=.004*chest*sin(angle);
  let art=textureSampleLevel(knight,linearSampler,clamp(q,vec2f(0),vec2f(1)),0.);
  let inside=all(q>=vec2f(0)) && all(q<=vec2f(1));
  let alpha=select(0.,art.a,inside);
  let blade=exp(-pow((q.x-.412*q.y-.005)/.013,2.))*(1.-smoothstep(.50,.55,q.y));
  let sweep=exp(-pow((q.y-(.67-1.05*t))/.047,2.))*sin(3.14159265*t);
  color=mix(color,art.rgb+vec3f(1.,.72,.32)*blade*sweep,alpha);
  for(var i=0;i<17;i++){
    let f=f32(i);
    let u=fract(t+fract(f*.618+.13));
    let center=vec2f(fract(f*.373+.18)+.024*sin(u*TAU+f),.97-.64*u);
    let delta=(uv-center)*vec2f(.75,1.);
    let glow=exp(-dot(delta,delta)*230000.)*pow(sin(u*3.14159265),2.);
    color+=vec3f(1.,.47,.13)*glow*.72;
  }
  return vec4f(color,1);
}

/* ---------------- silk as thread ----------------
   Every web in the level was a TEXTURE: sheets, fans and streamers of
   thread-shaped alpha on quads. That is right for the dense old sheets, but
   a spider's web is not a surface you see — it is threads you see when a
   light catches them, and a textured quad never catches the light like a
   thread does: it lights up all over, or not at all.

   These are real threads: one-pixel line segments (thin at every distance,
   the way silk is), in one draw per region, lit in their own shader the way
   a fibre is lit — Kajiya-Kay: bright where the light runs ACROSS the
   thread, a sharp glint where the half-vector does — by the lantern, whose
   position and strength are pushed in every frame, over a faint cold
   ambient. So a web is nearly nothing until you bring the flame to it, and
   then its threads flare and slide as you move. They fade out with distance,
   where a web of one-pixel lines would only alias into a grey smear.

   What is built with them (cave.js): orb webs strung across corners and
   tunnel bays, tangle webs among the stalactites, and the tents the brood
   have spun over their clutches. */
import { rand, hash } from "./utils.js";
import { scene, markShared } from "./scene.js";

/* ---------------- what a burned clutch does to its silk ----------------
   Every silk in the level asks this, so a tent, a tail or a guy near a fire
   goes without being its own mesh: each clutch is a centre and how far the
   burn has eaten (metres, a pure function of its burnT, so a respawn finds it
   as it was left). The reach is an upright egg over the heap: it takes the
   whole tent and leaves singed ends hanging off the vault, and does not
   touch the webs across the room. */
export const SILK_BURN={value:[0,1,2,3].map(()=>new THREE.Vector4(0,0,0,0))};
export const SILK_EMBER={value:[0,0,0,0]};
export function burnSilk(i,x,y,z,T){
  const k=T<0? 0 : Math.min(1,Math.max(0,(T-0.8)/8));
  SILK_BURN.value[i].set(x,y,z,k*k*(3-2*k)*9.4);
  SILK_EMBER.value[i]=T<0? 0 : Math.max(0,1-T/16);
}
const BURN_GLSL=`
uniform vec4 uBurn[4]; uniform float uEmb[4];
/* x: what is left, y: the glowing end */
vec2 silkBurn(vec3 p,float k){
  vec2 r=vec2(1.0,0.0);
  for(int i=0;i<4;i++) if(uBurn[i].w>0.0){
    vec3 d=p-uBurn[i].xyz; d.xz*=1.85;
    float a=atan(d.z,d.x), e=length(d)+0.9*sin(a*7.0+float(i))+0.5*sin(a*17.0)-uBurn[i].w*k;
    r.x*=step(0.0,e); r.y+=uEmb[i]*smoothstep(0.35,0.0,e);
  }
  return r;
}`;

/* ---------------- a woven sheet, lit as thread ----------------
   Phong lit the webs as SURFACES: a hammock under the vault faced away from
   the lantern and went black, and every sheet lit up all over or not at all.
   The maps carry each thread's DIRECTION in their colour (silkInk in
   textures.js), so a sheet is lit fibre by fibre, like the lines above: it
   takes light from either side, glints where the flame runs across a thread,
   and flares when the light is behind it. Between the drawn threads lies a
   haze of loose fibre, let in only where the web is already dense. */
export function silkMaterial(map,o={}){
  const m=new THREE.MeshPhongMaterial({map, transparent:true, depthWrite:false, side:THREE.DoubleSide,
    color:o.color||0xc8ccce, emissive:o.emissive||0x14181a, specular:0xffffff, shininess:30, opacity:o.opacity||1});
  m.userData.U={uHaze:{value:o.hazeMap||map}, uSk:{value:new THREE.Vector4(o.raw?0:1, o.haze||0, o.hazeRep||2, o.burn===undefined?1:o.burn)},
    uBurn:SILK_BURN, uEmb:SILK_EMBER};
  m.onBeforeCompile=silkCompile;
  m.extensions={derivatives:true};         // WebGL1 has to ask for dFdx
  return m;
}
function silkCompile(sh){
  Object.assign(sh.uniforms,this.userData.U);
  sh.vertexShader=sh.vertexShader
    .replace("#include <common>","#include <common>\nattribute vec2 aSk; varying vec2 vSk; varying vec3 vSW;")
    .replace("#include <begin_vertex>","#include <begin_vertex>\nvSk=aSk; vSW=(modelMatrix*vec4(position,1.0)).xyz;");
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>",`#include <common>
uniform sampler2D uHaze; uniform vec4 uSk; varying vec2 vSk; varying vec3 vSW;
vec3 silkT=vec3(0.0), silkE=vec3(0.0); float silkA=0.0, silkG=0.0;`+BURN_GLSL)
    .replace("#include <map_fragment>",`
  vec2 sb=mix(silkBurn(vSW,vSk.y<0.0? 1.0 : uSk.w),vec2(1.0,0.0),max(0.0,vSk.y));
  if(sb.x<0.5) discard;
  vec4 st=texture2D(map,vUv); vec2 so=vec2(0.0,1.0);
  if(uSk.x>0.5){                              // the ink is a doubled angle, premultiplied
    vec2 o=st.rg/max(st.a,0.004)*2.0-1.0; float l=length(o);
    silkA=min(1.0,l*1.15)*step(0.02,st.a); o/=max(l,1e-3);
    so=vec2(1.0+o.x,o.y); so=dot(so,so)<1e-4? vec2(0.0,1.0) : normalize(so);
  }
  else {                                      // no ink: a thread runs along its own edge
    vec2 da=vec2(dFdx(st.a),dFdy(st.a)); silkE=dFdx(vViewPosition)*da.y-dFdy(vViewPosition)*da.x;
    silkA=0.75*smoothstep(0.015,0.09,length(da));
  }
  /* close to, a drawn thread is a strip of texels as wide as straw: it gives way to the haze */
  float big=1.0/(max(length(dFdx(vUv)),length(dFdy(vUv)))*512.0+1e-5);
  if(uSk.x>0.5&&uSk.y>0.0) st.a*=mix(1.0,0.3,smoothstep(1.5,5.0,big));
  if(uSk.y>0.0&&(uSk.x>0.5||vSk.y<0.0)) st.a+=(1.0-st.a)*uSk.y*texture2D(uHaze,vUv*uSk.z).a*smoothstep(0.03,0.17,texture2D(map,vUv,4.0).a);
  diffuseColor.a*=st.a*(1.0-vSk.x);
  { vec3 q0=dFdx(vViewPosition), q1=dFdy(vViewPosition); vec2 s0=dFdx(vUv), s1=dFdy(vUv);
    float dt=s0.x*s1.y-s1.x*s0.y; dt=dt<0.0? -1.0 : 1.0;
    vec3 Tu=(q0*s1.y-q1*s0.y)*dt, Tv=(q1*s0.x-q0*s1.x)*dt;
    vec3 T=uSk.x>0.5? normalize(Tu)*so.x+normalize(Tv)*so.y : silkE*1e4; silkT=length(T)>1e-4? normalize(T) : vec3(0.0,1.0,0.0); }
  /* most of a web is the air in it: out before thirty lamps are asked, and after the last derivative */
  if(diffuseColor.a<0.02){ gl_FragColor=vec4(0.0); return; }`)
    .replace("#include <lights_phong_pars_fragment>",`#include <lights_phong_pars_fragment>
void RE_Silk(const in IncidentLight l,const in GeometricContext g,const in BlinnPhongMaterial m,inout ReflectedLight r){
  float tl=dot(silkT,l.direction), th=dot(silkT,normalize(l.direction+g.viewDir));
  float d=mix(0.62,sqrt(max(0.0,1.0-tl*tl)),silkA);
  float s=silkA*pow(max(0.0,1.0-th*th),70.0);
  float f=pow(saturate(-dot(l.direction,g.viewDir)),5.0);
  r.directDiffuse+=l.color*m.diffuseColor*(0.85*d+0.9*f);
  r.directSpecular+=l.color*s*0.95;
  silkG+=s*max(l.color.r,max(l.color.g,l.color.b));
}
#undef RE_Direct
#define RE_Direct RE_Silk`)
    .replace("#include <fog_fragment>",`gl_FragColor.rgb+=vec3(1.6,0.5,0.08)*sb.y;
  gl_FragColor.a=min(1.0,gl_FragColor.a*(1.0+0.7*min(1.5,silkG)+sb.y));
  #include <fog_fragment>`);
}

const VS=`
attribute vec3 aT; attribute float aW; attribute float aB;
varying vec3 vW; varying vec3 vT; varying float vA; varying float vB;
#include <fog_pars_vertex>
void main(){
  vec4 wp=modelMatrix*vec4(position,1.0);
  vW=wp.xyz; vT=aT; vA=aW; vB=aB;
  vec4 mvPosition=viewMatrix*wp;
  gl_Position=projectionMatrix*mvPosition;
  #include <fog_vertex>
}`;
const FS=`
uniform vec3 uLP; uniform float uLI; uniform vec3 uLC; uniform vec3 uAmb; uniform vec2 uFade;
varying vec3 vW; varying vec3 vT; varying float vA; varying float vB;
#include <fog_pars_fragment>`+BURN_GLSL+`
void main(){
  vec2 sb=silkBurn(vW,1.0);
  if(sb.x<0.5) discard;
  vec3 T=normalize(vT), V=normalize(cameraPosition-vW);
  vec3 Ld=uLP-vW; float d=length(Ld); vec3 L=Ld/max(d,1e-3);
  float tl=dot(T,L), diff=sqrt(max(0.0,1.0-tl*tl));
  vec3 H=normalize(L+V); float th=dot(T,H);
  float spec=pow(sqrt(max(0.0,1.0-th*th)),90.0);
  float att=uLI/(1.0+0.28*d*d);
  /* mostly GLINT: a thread is seen where the light slides along it, and
     lit evenly all over a web is a line drawing of one */
  /* the capture spiral is BEADED — glue droplets strung along it, each its
     own glint — so it sparkles in dots where the radials run smooth. Past a
     few metres a bead is under a pixel and would only shimmer: it settles
     to its average */
  float dist=length(cameraPosition-vW), bead=1.0;
  if(vB>0.5){ float n=fract(sin(dot(floor(vW*125.0),vec3(12.9898,78.233,37.719)))*43758.5453);
    bead=mix(n>0.62? 2.0 : 0.33, 0.96, smoothstep(4.0,10.0,dist)); }
  vec3 c=uAmb+uLC*att*(0.05*diff+1.9*spec*bead);
  float fade=1.0-smoothstep(uFade.x,uFade.y,dist);
  gl_FragColor=vec4((c*vA+vec3(1.4,0.42,0.06)*sb.y)*fade,1.0);
  #include <fog_fragment>
}`;
/* one shared material: the lantern is pushed into it once a frame */
export const SILK_LINE_MAT=markShared(new THREE.ShaderMaterial({
  uniforms:THREE.UniformsUtils.merge([THREE.UniformsLib.fog,{
    uLP:{value:new THREE.Vector3()}, uLI:{value:0}, uLC:{value:new THREE.Color(1.0,0.78,0.52)},
    uAmb:{value:new THREE.Color(0.030,0.040,0.046)}, uFade:{value:new THREE.Vector2(13,30)},
    uBurn:{value:null}, uEmb:{value:null}}]),
  vertexShader:VS, fragmentShader:FS, fog:true, transparent:true, depthWrite:false,
  blending:THREE.AdditiveBlending}));

SILK_LINE_MAT.uniforms.uBurn=SILK_BURN; SILK_LINE_MAT.uniforms.uEmb=SILK_EMBER;   // merge() clones; these are shared

/* collects segments by region, then builds one LineSegments per region */
export class SilkLines{
  constructor(region=48){ this.region=region; this.b=new Map(); }
  seg(a,b,w=1,bead=0){
    const k=Math.floor((a[0]+b[0])*0.5/this.region)+","+Math.floor((a[2]+b[2])*0.5/this.region);
    let r=this.b.get(k); if(!r) this.b.set(k,r={p:[],t:[],w:[],bd:[]});
    const tx=b[0]-a[0], ty=b[1]-a[1], tz=b[2]-a[2];
    r.p.push(a[0],a[1],a[2],b[0],b[1],b[2]); r.t.push(tx,ty,tz,tx,ty,tz); r.w.push(w,w); r.bd.push(bead,bead);
  }
  /* a line that sags between two points (a catenary, near enough) */
  sag(a,b,drop,n=5,w=1,bead=0){
    let prev=a;
    for(let i=1;i<=n;i++){ const t=i/n, s=4*t*(1-t)*drop;
      const p=[a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t-s, a[2]+(b[2]-a[2])*t];
      this.seg(prev,p,w,bead); prev=p; }
  }
  build(){
    const out=[];
    for(const r of this.b.values()){
      const g=new THREE.BufferGeometry();
      g.setAttribute("position",new THREE.Float32BufferAttribute(r.p,3));
      g.setAttribute("aT",new THREE.Float32BufferAttribute(r.t,3));
      g.setAttribute("aW",new THREE.Float32BufferAttribute(r.w,1));
      g.setAttribute("aB",new THREE.Float32BufferAttribute(r.bd,1));
      g.computeBoundingSphere();
      const m=new THREE.LineSegments(g,SILK_LINE_MAT); m.renderOrder=1;
      scene.add(m); out.push(m);
    }
    return out;
  }
}
/* an ORB WEB: `c` its hub, `u`/`v` unit vectors spanning its plane, `rad`
   its size, `frame` optional anchor points (else a ragged polygon). Radials
   run hub to frame, the capture spiral winds in from the frame sagging
   between them, the hub is a dense little mesh, and some of it is broken. */
export function orbWeb(L,c,u,v,rad,o={}){
  const n=o.radials||(16+Math.floor(Math.random()*11));
  /* it BILLOWS: a web is never a flat plate, the draught bellies it out */
  const nx=u[1]*v[2]-u[2]*v[1], ny=u[2]*v[0]-u[0]*v[2], nz=u[0]*v[1]-u[1]*v[0];
  const bil=rad*rand(0.06,0.16)*(Math.random()<0.5? -1:1), bph=Math.random()*7;
  const P=(r,a)=>{ const q=Math.min(1,r/rad), d=bil*(1-q*q)*(0.65+0.35*Math.sin(a*2+bph));
    return [c[0]+(u[0]*Math.cos(a)+v[0]*Math.sin(a))*r+nx*d, c[1]+(u[1]*Math.cos(a)+v[1]*Math.sin(a))*r+ny*d,
            c[2]+(u[2]*Math.cos(a)+v[2]*Math.sin(a))*r+nz*d]; };
  const ang=[], len=[];
  /* lopsided like the real thing: the hub sits high, the capture area hangs below */
  for(let i=0;i<n;i++){ const a=(i+rand(-0.3,0.3))/n*Math.PI*2; ang.push(a); len.push(rad*rand(0.8,1.12)*(1-0.22*Math.sin(a))); }
  /* the frame is a few long threads between MOORINGS, and the radials run
     out to wherever they meet it: one short side to every radial was a
     scalloped doily hanging in the air */
  const nm=4+Math.floor(hash(c[0]*3.1+c[2]*7.7)*3), moor=[];
  for(let k=0;k<nm;k++) moor.push({a:(k+0.5+0.55*(hash(c[0]*5.3+c[1]*2.9+k*17.1)-0.5))/nm*Math.PI*2,
    r:rad*(1.0+0.42*hash(c[2]*4.7+k*9.3))});
  if(o.maxU) for(const m of moor) m.r=Math.min(m.r,o.maxU/Math.max(0.01,Math.abs(Math.cos(m.a))));   // short of the rock either side
  for(let i=0;i<n;i++){
    const t=((ang[i]%(Math.PI*2))+Math.PI*2)%(Math.PI*2);
    let k=moor.findIndex(m=>m.a>t); if(k<0) k=0;
    const A=moor[(k+nm-1)%nm], B=moor[k], w=((B.a-A.a)+Math.PI*2)%(Math.PI*2)||1, u0=((t-A.a)+Math.PI*2)%(Math.PI*2);
    len[i]=A.r*B.r*Math.sin(w)/(A.r*Math.sin(u0)+B.r*Math.sin(w-u0));   // a ray against the chord A–B
  }
  const frame=ang.map((a,i)=>P(len[i],a));
  if(o.moor) for(const m of moor){ const p=P(m.r,m.a), q=o.moor(p,m.a,m.r); if(q) for(let k=0;k<3;k++)
    L.seg(k?P(m.r*(1-0.1*k),m.a+(k-1.5)*0.24):p, q, (o.w||1)*(k?0.45:0.95)); }
  const W=(o.w||1)*0.7;
  for(let i=0;i<n;i++){                          // the frame, and the radials
    L.seg(frame[i],frame[(i+1)%n],W*rand(0.7,1.2));
    if(Math.random()>0.06) L.seg(P(rad*0.05,ang[i]),frame[i],W*rand(0.5,1));
  }
  const gap=rand(0.018,0.03)*Math.max(1,rad/0.8), broken=Math.random()*Math.PI*2;
  for(let r=rad*1.05;r>rad*0.18;r-=gap){         // the capture spiral, sagging between radials
    const wob=rand(0.97,1.03);
    for(let i=0;i<n;i++){
      const a0=ang[i], a1=ang[(i+1)%n]+(i===n-1? Math.PI*2:0);
      const s0=1-0.22*Math.sin(a0), s1=1-0.22*Math.sin(a1);   // the spiral follows the lopsided frame
      const rr0=Math.min(r*s0*wob,len[i]*0.955), rr1=Math.min((r-gap/n)*s1*wob,len[(i+1)%n]*0.955);
      const mid=(a0+a1)/2;
      if(Math.abs(Math.atan2(Math.sin(mid-broken),Math.cos(mid-broken)))<0.5&&r<rad*0.7&&Math.random()<0.85) continue;
      if(Math.random()<0.04) continue;
      const p0=P(rr0,a0), p1=P(rr1,a1), wt=W*0.8*rand(0.35,1);
      if(r*s0*wob>len[i]&&r*s1*wob>len[(i+1)%n]) continue;   // outside the frame: nothing to be strung to
      L.sag(p0,p1,rr0*0.02+0.005,2,wt,1);
    }
  }
  for(let r=rad*0.05;r<rad*0.14;r+=rad*0.025)     // the hub
    for(let i=0;i<n;i++) L.seg(P(r,ang[i]),P(r,ang[(i+1)%n]),W*0.9);
  if(o.anchors) o.anchors.forEach((p,i)=>L.seg(frame[Math.floor(i*n/o.anchors.length)],p,W*1.2));
}
/* a TANGLE — a cobweb: many SHORT threads, each from a point to one of its
   nearest neighbours, plus loose ends hanging off them. Threads strung
   between any two points of the set came out as big line-drawn triangles. */
export function tangleWeb(L,pts,count,w=1){
  if(pts.length<2) return;
  const near=pts.map(a=>pts.filter(b=>b!==a).sort((p,q)=>
    Math.hypot(p[0]-a[0],p[1]-a[1],p[2]-a[2])-Math.hypot(q[0]-a[0],q[1]-a[1],q[2]-a[2])).slice(0,4));
  for(let i=0;i<count;i++){
    const k=Math.floor(Math.random()*pts.length), a=pts[k], b=near[k][Math.floor(Math.random()*near[k].length)];
    const t=Math.random()*0.4, s=0.6+Math.random()*0.4;          // not always end to end
    const p=[a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t];
    const q=[a[0]+(b[0]-a[0])*s, a[1]+(b[1]-a[1])*s, a[2]+(b[2]-a[2])*s];
    const d=Math.hypot(q[0]-p[0],q[1]-p[1],q[2]-p[2]);
    L.sag(p,q,d*rand(0.03,0.1),Math.max(2,Math.round(d/0.3)),w*0.7*rand(0.4,1));
    if(Math.random()<0.3){ const e=[q[0]+rand(-0.1,0.1),q[1]-rand(0.1,0.45),q[2]+rand(-0.1,0.1)]; L.seg(q,e,w*0.5); }
  }
}
/* scatter the points a tangle is strung between through a volume */
export function cloudPts(c,sx,sy,sz,n){
  const out=[]; for(let i=0;i<n;i++) out.push([c[0]+rand(-sx,sx),c[1]+rand(-sy,sy),c[2]+rand(-sz,sz)]);
  return out;
}

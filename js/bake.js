/* ---------------- GPU texture baking ----------------
   The canvas generators draw stroke by stroke on the CPU, and they top out
   at blotches and short strokes. Rock wants real noise — gradient fBm,
   cellular fracture networks, domain warping — at 1024², which is seconds
   of JavaScript and a few milliseconds of fragment shader. bakeTexture()
   renders one full-screen quad through a fragment shader into a render
   target, once, with mipmaps, and hands back the texture.

   Everything in NOISE_GLSL is PERIODIC: each call takes the lattice period
   (`per`) its coordinate wraps at, so a bake whose frequencies are whole
   numbers per tile tiles with no seam. Keep them whole.

   The octave count is baked into the function name (fbm3/4/5) on purpose.
   A loop with a variable exit is unrolled to its full bound at every call
   site by the D3D compiler ANGLE hands these to, and a surface with forty
   fBm calls took seconds to compile that way. */
import { renderer, markShared } from "./scene.js";
import { readSettings } from "./settings.js";

export const LOW_BAKE=(()=>{ const s=readSettings(); return !!(s&&s.quality==="low"); })();

/* the lattice's random numbers, in a 256² texture. Hashed in the shader, each
   corner of each octave was a dozen instructions inlined at every call site,
   and compiling the surfaces was a third of the cave's build. Its own small
   generator, so a bake never draws from the game's random stream. */
let RND=null;
function rndTex(){
  if(RND) return RND;
  const d=new Uint8Array(256*256*4); let s=0x2F6E2B1;
  for(let i=0;i<d.length;i++){ s^=s<<13; s^=s>>>17; s^=s<<5; d[i]=s>>>11; }
  RND=markShared(new THREE.DataTexture(d,256,256,THREE.RGBAFormat));
  RND.wrapS=RND.wrapT=THREE.RepeatWrapping; RND.minFilter=RND.magFilter=THREE.NearestFilter;
  RND.needsUpdate=true;
  return RND;
}
export const NOISE_GLSL=`
uniform vec2 uSeed;
uniform sampler2D uRnd;
#if __VERSION__>=300
  #define RAW(u) textureLod(uRnd,u,0.0)
#else
  #define RAW(u) texture2D(uRnd,u)
#endif
/* four random numbers for a lattice point (whole coordinates) */
vec4 h24(vec2 i){ return RAW((i+uSeed+0.5)/256.0); }
float h21(vec2 p){ return h24(p+vec2(101.0,43.0)).b; }
float _gr(vec2 i,vec2 o,vec2 f,vec2 per){ return dot(h24(mod(i+o,per)).rg*2.0-1.0, f-o); }
/* gradient noise, about -0.7..0.7 */
float gn(vec2 p,vec2 per){
  vec2 i=floor(p), f=fract(p);
  vec2 u=f*f*f*(f*(f*6.0-15.0)+10.0);
  return mix(mix(_gr(i,vec2(0,0),f,per),_gr(i,vec2(1,0),f,per),u.x),
             mix(_gr(i,vec2(0,1),f,per),_gr(i,vec2(1,1),f,per),u.x),u.y);
}
float fbm3(vec2 p,vec2 per){ return 0.5*gn(p,per)+0.25*gn(p*2.0,per*2.0)+0.125*gn(p*4.0,per*4.0); }
float fbm4(vec2 p,vec2 per){ return fbm3(p,per)+0.0625*gn(p*8.0,per*8.0); }
float fbm5(vec2 p,vec2 per){ return fbm4(p,per)+0.03125*gn(p*16.0,per*16.0); }
/* cellular: x=F1, y=F2, z=the nearest cell's id */
vec3 cell(vec2 p,vec2 per){
  vec2 i=floor(p), f=fract(p);
  float d1=9.0, d2=9.0, id=0.0;
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    vec2 o=vec2(float(x),float(y)), c=mod(i+o,per);
    vec4 k=h24(c+vec2(11.0,58.0));
    vec2 r=o+k.rg-f;
    float d=dot(r,r);
    if(d<d1){ d2=d1; d1=d; id=k.b; } else if(d<d2) d2=d;
  }
  return vec3(sqrt(d1),sqrt(d2),id);
}
/* broken stone: the upper envelope of a tilted, gently domed face per cell.
   The faces MEET at their edges, so it differences to clean facets; a height
   that jumps from cell to cell comes out as inked outlines. x: height, about
   0..1; y: how far below it the next face lies (0 in the joint); z: face id */
vec3 blocks(vec2 p,vec2 per,float tilt){
  vec2 i=floor(p), f=fract(p);
  float h1=-9.0, h2=-9.0, id=0.0;
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    vec2 o=vec2(float(x),float(y));
    vec4 k=h24(mod(i+o,per)+vec2(71.0,19.0));
    vec2 r=o+0.15+0.7*k.rg-f, a=fract(k.ab*7.3)*2.0-1.0;
    float h=0.62+0.3*k.b-dot(r,r)*0.65+dot(r,a)*tilt;
    if(h>h1){ h2=h1; h1=h; id=k.a; } else if(h>h2) h2=h;
  }
  return vec3(h1,h1-h2,id);
}
`;

const GL=renderer.getContext(), GL2=renderer.capabilities.isWebGL2;
/* can we render heights at float precision? (WebGL2 + EXT_color_buffer_float) */
const FLOAT_OK=renderer.capabilities.isWebGL2&&!!renderer.extensions.get("EXT_color_buffer_float");
/* a phone GPU that cannot render to 32-bit float can nearly always render to
   16-bit: plenty for a height field, and a world away from the 8-bit
   fallback, which terraces every gentle slope the normal map is taken off */
const HALF_OK=!FLOAT_OK&&renderer.capabilities.isWebGL2&&!!renderer.extensions.get("EXT_color_buffer_half_float");
/* ---- the programs are the browser's own, not three's ----
   Every surface is ~0.8s of D3D compile, and three reads a program's log the
   moment it links it, so four of them ran strictly one after another. Linked
   here all at once they compile side by side on the driver's threads while
   the level is being built, and nothing waits for them until bakeFlush(). */
const _progs=new Map(), _jobs=[];
let _late=false;
const VS=(GL2? "#version 300 es\nin vec2 p; out vec2 vUv;" : "attribute vec2 p; varying vec2 vUv;")+
  "\nvoid main(){ vUv=p*0.5+0.5; gl_Position=vec4(p,0.0,1.0); }";
const FS=body=>(GL2? "#version 300 es\nprecision highp float; precision highp int;\n#define texture2D texture\nin vec2 vUv; out vec4 oCol;\n"
    : "precision highp float;\n#define oCol gl_FragColor\nvarying vec2 vUv;\n")+
  NOISE_GLSL+body+"\nvoid main(){ oCol=bake(vUv); }";
function program(body){
  let P=_progs.get(body); if(P) return P;
  rndTex();
  const sh=(type,src)=>{ const s=GL.createShader(type); GL.shaderSource(s,src); GL.compileShader(s); return s; };
  const pr=GL.createProgram(), v=sh(GL.VERTEX_SHADER,VS), f=sh(GL.FRAGMENT_SHADER,FS(body));
  GL.attachShader(pr,v); GL.attachShader(pr,f); GL.bindAttribLocation(pr,0,"p"); GL.linkProgram(pr);
  _progs.set(body,P={pr,v,f});
  return P;
}
/* `body` must define  vec4 bake(vec2 uv).  Programs are cached by body, so two
   bakes of one body (a different seed, a different uniform) compile once.
   The texture is handed back at once and PAINTED by bakeFlush(), in the order
   the bakes were asked for. opts.float renders a nearest-filtered, unmipmapped
   float target meant to be read back by another bake; opts.drop is such a
   height, released once this bake has read it. */
export function bakeTexture(size,body,opts={}){
  const w=size, h=opts.h||size, flt=!!opts.float;
  const rt=new THREE.WebGLRenderTarget(w,h,{
    wrapS:THREE.RepeatWrapping, wrapT:THREE.RepeatWrapping,
    type:flt&&FLOAT_OK? THREE.FloatType : flt&&HALF_OK? THREE.HalfFloatType : THREE.UnsignedByteType,
    minFilter:flt? THREE.NearestFilter : THREE.LinearMipmapLinearFilter,
    magFilter:flt? THREE.NearestFilter : THREE.LinearFilter,
    depthBuffer:false, stencilBuffer:false});
  rt.texture.generateMipmaps=!flt;
  if(!flt) rt.texture.anisotropy=Math.min(opts.aniso||8, renderer.capabilities.getMaxAnisotropy());
  rt.texture.bakeRT=rt;                        // r128 textures carry no userData
  if(!flt) markShared(rt.texture);
  _jobs.push({rt, P:program(body), seed:opts.seed||0, uniforms:opts.uniforms||{}, mip:!flt, drop:opts.drop});
  /* a bake asked for after the build's own flush would otherwise stay blank for good */
  if(!_late){ _late=true; queueMicrotask(()=>{ _late=false; bakeFlush(); }); }
  return rt.texture;
}
/* The cave's dressing is drawn from the game's random stream after the bakes,
   and every three object made here draws an id from it. Spending what a bake
   has always spent keeps a seeded cave the same cave. */
export function spendRandom(n){ while(n-->0) Math.random(); }
/* paint everything asked for, and let the one-shot programs go */
export function bakeFlush(){
  if(!_jobs.length) return;
  const prev=renderer.getRenderTarget(), glTex=t=>renderer.properties.get(t).__webglTexture;
  const rnd=rndTex(); renderer.initTexture(rnd);
  /* three's caches are dropped on the way in and out, and with them its bound
     vertex array, so nothing here lands in an object of three's */
  renderer.resetState();
  const buf=GL.createBuffer();
  const bind=(P,unit,name,t)=>{ GL.activeTexture(GL.TEXTURE0+unit); GL.bindTexture(GL.TEXTURE_2D,glTex(t)); GL.uniform1i(GL.getUniformLocation(P.pr,name),unit); };
  for(const j of _jobs){
    for(const k in j.uniforms){ const t=j.uniforms[k]; if(t.isTexture&&!t.bakeRT) renderer.initTexture(t); }
    renderer.setRenderTarget(j.rt);
    const pr=j.P.pr; GL.useProgram(pr);
    if(!j.P.ok){
      if(!GL.getProgramParameter(pr,GL.LINK_STATUS)) console.error("bake: "+(GL.getShaderInfoLog(j.P.f)||GL.getProgramInfoLog(pr)));
      j.P.ok=true;
    }
    GL.uniform2f(GL.getUniformLocation(pr,"uSeed"),Math.floor(j.seed*37.13)%256,Math.floor(j.seed*91.71)%256);
    bind(j.P,0,"uRnd",rnd);
    let unit=1;
    for(const k in j.uniforms){
      const u=j.uniforms[k], L=GL.getUniformLocation(pr,k);
      if(u.isTexture) bind(j.P,unit++,k,u); else if(u.isVector2) GL.uniform2f(L,u.x,u.y); else GL.uniform1f(L,u);
    }
    GL.bindBuffer(GL.ARRAY_BUFFER,buf);
    if(j===_jobs[0]) GL.bufferData(GL.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),GL.STATIC_DRAW);
    GL.enableVertexAttribArray(0); GL.vertexAttribPointer(0,2,GL.FLOAT,false,0,0);
    GL.drawArrays(GL.TRIANGLES,0,3);
    GL.disableVertexAttribArray(0);
    if(j.mip){ GL.activeTexture(GL.TEXTURE0); GL.bindTexture(GL.TEXTURE_2D,glTex(j.rt.texture)); GL.generateMipmap(GL.TEXTURE_2D); }
    renderer.resetState();
    if(j.drop) j.drop.bakeRT.dispose();
  }
  _jobs.length=0;
  GL.deleteBuffer(buf);
  for(const P of _progs.values()){ GL.deleteProgram(P.pr); GL.deleteShader(P.v); GL.deleteShader(P.f); }
  _progs.clear();
  renderer.setRenderTarget(prev);
}

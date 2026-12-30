/* ---------------- the red ring's front bends the world ----------------
   The entity's pulse (monster.shock) rolls out through the lamps as a ring.
   This is the same front as refraction: a shell of denser air centred on
   where the pulse began, its outer face on the ring lights.js is sweeping.
   Each pixel's ray is walked through the shell, its bend added up, and the
   frame just drawn is read back from where the ray ends up. It only ever
   MOVES pixels: no light, no tint, no colour split. */
import { STATE, TOUCH, monster } from "./state.js";
import { CELL, W, H, WALL_H, isWall, worldToCell } from "./map.js";
import { camera, renderer } from "./scene.js";
import { readSettings } from "./settings.js";
import { sfxShockwave } from "./audio.js";

/* the strength, in degrees: how far a look along the front's face is bent.
   MAX_DEG is the ceiling no pixel passes, however long its ray grazes. */
export const BEND_DEG=1.2, MAX_DEG=1.6;
const SPEED=19.23;                       // the ring's own, from lights.js
const LEAD=3, TRAIL=6, THICK=LEAD+TRAIL; // metres: the rise, and the slow fall behind it (9m is 0.47s to cross you)
const SRC_Y=1.7, SIGHT=60;               // eye level; and just past the fog, where nothing is left to bend

/* how far the eye can see on every bearing, as NEAR/distance. The frame's own
   depth can't be read back, and without this a front still rooms away would
   wobble the wall in front of your face. */
const BEARINGS=256, NEAR=2;
const seen=new Float32Array(BEARINGS), sight=new Uint8Array(BEARINGS);
const sightTex=new THREE.DataTexture(sight,BEARINGS,1,THREE.LuminanceFormat);
sightTex.wrapS=THREE.RepeatWrapping; sightTex.minFilter=sightTex.magFilter=THREE.LinearFilter;

const U={uBack:{value:null}, uSight:{value:sightTex}, uX:{value:new THREE.Vector3()}, uY:{value:new THREE.Vector3()},
  uF:{value:new THREE.Vector3()}, uRel:{value:new THREE.Vector3()}, uEye:{value:0}, uR:{value:0}, uK:{value:0}, uMax:{value:0}};
const mat=new THREE.RawShaderMaterial({uniforms:U, depthTest:false, depthWrite:false,
  vertexShader:`precision highp float;
attribute vec3 position; uniform vec3 uX,uY,uF; varying vec3 vD; varying vec2 vUv;
void main(){ vD=uF+uX*position.x+uY*position.y; vUv=position.xy*0.5+0.5; gl_Position=vec4(position.xy,0.0,1.0); }`,
  fragmentShader:`precision highp float;
#define STEPS 10
uniform sampler2D uBack,uSight; uniform vec3 uX,uY,uF,uRel; uniform float uEye,uR,uK,uMax;
varying vec3 vD; varying vec2 vUv;
/* the shell's density slope at radius r: up through LEAD, down through TRAIL */
float slope(float r){
  float x=uR-r, u=clamp(x/${LEAD}.0,0.0,1.0), v=clamp((x-${LEAD}.0)/${TRAIL}.0,0.0,1.0);
  u*=1.0-u; v*=1.0-v;
  return 30.0*(v*v/${TRAIL}.0-u*u/${LEAD}.0);
}
vec3 walk(vec3 d,float a,float b,float far){
  a=clamp(a,0.0,far); b=clamp(b,0.0,far);
  float ds=(b-a)/float(STEPS); vec3 g=vec3(0.0);
  for(int i=0;i<STEPS;i++){
    float s=a+(float(i)+0.5)*ds; vec3 p=uRel+d*s; float r=max(length(p),0.5);
    /* what stands just behind the bend is hardly shifted by it, so the front leaves no line on a floor */
    g+=p*(slope(r)/r*(1.0-s/far));
  }
  return g*ds;
}
void main(){
  vec3 d=normalize(vD);
  float near=texture2D(uSight,vec2(atan(d.z,d.x)*${(0.5/Math.PI).toFixed(7)},0.5)).r*length(d.xz)/${NEAR}.0;
  float flr=(d.y<0.0? -d.y/uEye : d.y/(${WALL_H}-uEye));
  float far=1.0/max(max(near,flr),${(1/SIGHT).toFixed(5)});
  /* the ray is inside the shell on the way in and again on the way out */
  float mid=-dot(uRel,d), b2=dot(uRel,uRel)-mid*mid, ri=max(uR-${THICK}.0,0.0);
  float o=sqrt(max(uR*uR-b2,0.0)), i=sqrt(max(ri*ri-b2,0.0));
  vec3 g=walk(d,mid-o,mid-i,far)+walk(d,mid+i,mid+o,far);
  g=(g-d*dot(g,d))*uK;
  g*=uMax/sqrt(uMax*uMax+dot(g,g));
  /* nothing is drawn past the frame's edge to pull in */
  vec2 e=min(vUv,1.0-vUv); g*=smoothstep(0.0,0.12,min(e.x,e.y));
  vec3 q=d+g;
  gl_FragColor=vec4(texture2D(uBack,0.5+0.5*vec2(dot(q,uX)/dot(uX,uX),dot(q,uY)/dot(uY,uY))/dot(q,uF)).rgb,1.0);
}`});
const quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),mat); quad.frustumCulled=false;
const pass=new THREE.Scene(); pass.add(quad);
const passCam=new THREE.Camera();
const _size=new THREE.Vector2(), _at=new THREE.Vector2();
let back=null;

/* off on the low setting, and on a phone: a full-frame read-back at its pixel ratio is untested there */
const _sv=readSettings(), LOW=!!(_sv&&_sv.quality==="low");
const off=()=> LOW||TOUCH.on;

function fitBack(){
  renderer.getDrawingBufferSize(_size);
  if(back&&back.image.width===_size.x&&back.image.height===_size.y) return;
  if(back) back.dispose();
  back=new THREE.DataTexture(null,_size.x,_size.y,THREE.RGBFormat);
  back.minFilter=back.magFilter=THREE.LinearFilter; back.needsUpdate=true;
  U.uBack.value=back;
}
/** Compile the pass and make its copy of the frame: called under the loading bar. */
export function warmShockBend(){
  if(off()) return;
  fitBack(); renderer.initTexture(back); renderer.initTexture(sightTex);
  renderer.compile(pass,passCam);
}
/* walks the plan from the eye on every bearing; returns the farthest wall seen */
function look(ex,ez){
  const gx=ex/CELL+W/2, gz=ez/CELL+H/2;
  let most=0;
  for(let i=0;i<BEARINGS;i++){
    const a=(i+0.5)/BEARINGS*Math.PI*2, dx=Math.cos(a)||1e-6, dz=Math.sin(a)||1e-6;
    let cx=Math.floor(gx), cz=Math.floor(gz), t=0;
    const sx=dx>0?1:-1, sz=dz>0?1:-1, ix=Math.abs(1/dx), iz=Math.abs(1/dz);
    let tx=(dx>0? cx+1-gx : gx-cx)*ix, tz=(dz>0? cz+1-gz : gz-cz)*iz;
    /* the eye's own cell is open whatever the plan says: the elevator car stands in a wall */
    do{ if(tx<tz){ t=tx; tx+=ix; cx+=sx; } else { t=tz; tz+=iz; cz+=sz; } }
    while(t*CELL<SIGHT&&!isWall(cx,cz));
    t=Math.min(SIGHT,t*CELL); if(t>most) most=t;
    seen[i]=Math.min(1,NEAR/t);
  }
  /* softened over a few degrees, or the bend would jump at every corner and tear its edge */
  for(let i=0;i<BEARINGS;i++){
    let s=0; for(let k=-3;k<=3;k++) s+=seen[(i+k+BEARINGS)%BEARINGS]*(4-Math.abs(k));
    sight[i]=Math.round(s/16*255);
  }
  sightTex.needsUpdate=true;
  return most;
}
/** Called right after the world is drawn. `gain` is for the lab's exaggerated sheets. */
export function drawShockBend(gain=1){
  const sh=monster.shock;
  if(STATE.level!==0){ if(back){ back.dispose(); mat.dispose(); back=U.uBack.value=null; } return; }
  if(!sh||off()) return;
  const e=camera.matrixWorld.elements, ey=e[13], R=sh.t*SPEED;
  if(ey<=0.05||ey>=WALL_H-0.05) return;
  const rel=U.uRel.value.set(e[12]-sh.x,ey-SRC_Y,e[14]-sh.z), d=rel.length();
  const gap=Math.max(d-R,R-THICK-d);     // from the eye to the nearest of the shell
  if(gap>SIGHT||gap>look(e[12],e[14])*1.05) return;
  const ty=Math.tan(camera.fov*Math.PI/360), tx=ty*camera.aspect;
  U.uX.value.set(e[0],e[1],e[2]).multiplyScalar(tx);
  U.uY.value.set(e[4],e[5],e[6]).multiplyScalar(ty);
  U.uF.value.set(-e[8],-e[9],-e[10]);
  U.uEye.value=ey; U.uR.value=R;
  /* a shell a few metres across is all curve: it comes up to strength as it grows */
  U.uK.value=gain*BEND_DEG*Math.PI/180*Math.min(1,R/12);
  U.uMax.value=gain*MAX_DEG*Math.PI/180;
  fitBack();
  renderer.copyFramebufferToTexture(_at,back);
  const ac=renderer.autoClear;
  renderer.autoClear=false; renderer.render(pass,passCam); renderer.autoClear=ac;
}
/** Debug: send a pulse out now, from the entity or from a point given. */
export function debugShock(x=monster.pos.x,z=monster.pos.z){
  if(STATE.level!==0) return;
  const h=W*CELL/2, maxR=Math.hypot(h+Math.abs(x),h+Math.abs(z));
  monster.shock={t:0,x,z,maxR};
  sfxShockwave(maxR/SPEED+3.5);
}

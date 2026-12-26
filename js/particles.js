/* ---------------- soft particles & debris ----------------
   The cutscene dust was 210 Sprites: 210 draws, each an unlit square that
   cut a hard line wherever it met the carpet, and every one lit exactly as
   brightly as every other. This is one instanced quad for the whole pool,
   billboarded in the vertex shader, and the fragment shader does the three
   things a sprite cannot:
     · it MELTS into the floor — alpha falls off over the last `soft` metres
       above y=0, so a ground shroud reads as dust lying on the carpet
       instead of as panes stood up in it;
     · it is lit from above, by the slope of its own billows, which is what
       gives a cloud of them a volume at all, and from below by `glow`;
     · it is sorted back to front every frame on the CPU (a few hundred
       floats), so overlapping billows composite in the right order.
   Debris is two InstancedMeshes (clods and carpet shreds) that fly, bounce
   once and LIE WHERE THEY LAND — the dig leaves its spoil on the floor. */
import { makeCanvas, blurFill } from "./textures.js";
import { rand } from "./utils.js";
import { markShared } from "./scene.js";

let ATLAS=null;
/* four puffs on one 2×2 atlas: boiling cloud, its edge eaten into by the same
   noise that lumps it, because a smooth radial falloff is fog and dust has
   dirty edges. Red and green are the slope of the billow, which the shader
   turns with the puff and lights; blue is how deep in a fold it lies. */
function puffAtlas(){
  if(ATLAS) return ATLAS;
  ATLAS=makeCanvas(512,512,(g,w,h)=>{
    const S=256, N=64, roll=n=>Float32Array.from({length:n},()=>Math.random());
    const lat=roll(N*N), GR=14030, grit=roll(GR);     // no multiple of a row, so the grit never lines up
    const vn=(x,y)=>{ const i=Math.floor(x), j=Math.floor(y), f=x-i, e=y-j, u=f*f*(3-2*f), v=e*e*(3-2*e), a=i&63, b=(i+1)&63, c=(j&63)*N, d=((j+1)&63)*N;
      return (lat[c+a]*(1-u)+lat[c+b]*u)*(1-v)+(lat[d+a]*(1-u)+lat[d+b]*u)*v; };
    const im=g.createImageData(w,h), D=im.data, H=new Float32Array(S*S), G=new Float32Array(S*S);
    for(let c=0;c<4;c++){
      const ox=(c%2)*S, oy=(c>>1)*S, q=c*17.3;
      for(let y=0;y<S;y++) for(let x=0;x<S;x++){
        const px=(x+0.5)/S-0.5, py=(y+0.5)/S-0.5, wx=(vn(px*7+q,py*7+3)-0.5)*0.16, wy=(vn(px*7+9,py*7+q)-0.5)*0.16, X=px+wx, Y=py+wy;
        const r=Math.hypot(X,Y)*2, b=k=>1-Math.abs(vn(X*k+q*1.7,Y*k+q)*2-1);       // billows: round on top, creased between
        const f=Math.max(0,1-r*r*1.25), b1=b(5.3), b2=b(11);
        G[y*S+x]=f*0.3+b1*0.34+b2*0.12;                                             // only the big billows are lit: lit fine, a cloud is a boulder
        H[y*S+x]=f*0.66+(b1*0.5+b2*0.3+b(24)*0.2)*0.5-0.27;
      }
      for(let y=0;y<S;y++) for(let x=0;x<S;x++){
        const k=y*S+x, v=H[k], i=((oy+y)*w+ox+x)*4, ed=Math.min(1,Math.min(x,y,S-1-x,S-1-y)/22);
        const t=Math.max(0,Math.min(1,v/0.54)), gx=x>5&&x<S-6? G[k+6]-G[k-6] : 0, gy=y>5&&y<S-6? G[k+S*6]-G[k-S*6] : 0;
        D[i]=Math.max(0,Math.min(255,128-gx*260)); D[i+1]=Math.max(0,Math.min(255,128+gy*260)); D[i+2]=120+135*t; D[i+3]=255*0.84*t*t*(3-2*t)*ed*(0.86+0.14*grit[k%GR]);
      }
    }
    g.putImageData(im,0,0);
  });
  ATLAS.wrapS=ATLAS.wrapT=THREE.ClampToEdgeWrapping;
  markShared(ATLAS);                  // cached for the tab, reused by every build
  return ATLAS;
}
const VS=`
attribute vec3 iPos; attribute vec4 iPar; attribute vec3 iCol;
uniform vec3 uCamR; uniform vec3 uCamU;
uniform vec4 uGlow; varying vec2 vUv; varying vec4 vCol; varying vec3 vLit; varying vec2 vLow;
#include <fog_pars_vertex>
void main(){
  float c=cos(iPar.y), s=sin(iPar.y);
  vec2 q=position.xy;
  vec2 r=vec2(c*q.x-s*q.y, s*q.x+c*q.y)*iPar.x;
  vec3 wp=iPos+uCamR*r.x+uCamU*r.y;
  vec2 n=r/iPar.x, L=vec2(0.14,0.55);          // the light, turned into the puff's own frame
  vLit=vec3(c*L.x+s*L.y,c*L.y-s*L.x,0.7+0.8*dot(n,L));
  vec3 d=wp-uGlow.xyz; vLow=vec2(wp.y,uGlow.w*exp(-dot(d,d)*0.11)*(0.35+0.65*clamp(0.5-0.8*n.y,0.0,1.0)));
  vUv=(uv+vec2(mod(iPar.w,2.0),floor(iPar.w/2.0)))*0.5;
  vCol=vec4(iCol,iPar.z);
  vec4 mvPosition=viewMatrix*vec4(wp,1.0);
  gl_Position=projectionMatrix*mvPosition;
  #include <fog_vertex>
}`;
const FS=`
uniform sampler2D uMap; uniform float uLight; uniform float uSoft; uniform float uFloor; uniform vec3 uGlowC;
varying vec2 vUv; varying vec4 vCol; varying vec3 vLit; varying vec2 vLow;
#include <fog_pars_fragment>
void main(){
  vec4 m=texture2D(uMap,vUv); if(m.a<0.004) discard;
  float soft=smoothstep(uFloor,uFloor+uSoft,vLow.x);
  /* the billow's own slope over the puff's roundness; and, from below,
     whatever the hole has let out */
  float lit=clamp(vLit.z+dot(m.rg*2.0-1.0,vLit.xy),0.2,1.35)*(0.5+0.5*m.b);
  gl_FragColor=vec4(vCol.rgb*lit*uLight+uGlowC*vLow.y,m.a*vCol.a*soft);
  #include <fog_fragment>
}`;
/* the pool. spawn() takes a position, a velocity, a size that grows from
   s0 to s0*grow over `life`, a peak alpha, a fade shape (>1 holds the
   plateau longer) and a tint; update() moves, ages, sorts and uploads. */
export function makeDustSystem(N=320){
  const geo=new THREE.InstancedBufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute([-0.5,-0.5,0, 0.5,-0.5,0, 0.5,0.5,0, -0.5,0.5,0],3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute([0,0,1,0,1,1,0,1],2));
  geo.setIndex([0,1,2,0,2,3]);
  const aPos=new THREE.InstancedBufferAttribute(new Float32Array(N*3),3);
  const aPar=new THREE.InstancedBufferAttribute(new Float32Array(N*4),4);
  const aCol=new THREE.InstancedBufferAttribute(new Float32Array(N*3),3);
  for(const a of[aPos,aPar,aCol]) a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("iPos",aPos); geo.setAttribute("iPar",aPar); geo.setAttribute("iCol",aCol);
  geo.instanceCount=0;
  const mat=new THREE.ShaderMaterial({
    uniforms:THREE.UniformsUtils.merge([THREE.UniformsLib.fog,{
      uMap:{value:null}, uCamR:{value:new THREE.Vector3(1,0,0)}, uCamU:{value:new THREE.Vector3(0,1,0)},
      uLight:{value:0.74}, uSoft:{value:0.45}, uFloor:{value:0},
      uGlow:{value:new THREE.Vector4(0,-99,0,0)}, uGlowC:{value:new THREE.Color(0x1c4a66)}}]),
    vertexShader:VS, fragmentShader:FS, transparent:true, depthWrite:false, fog:true});
  mat.uniforms.uMap.value=puffAtlas();
  const mesh=new THREE.Mesh(geo,mat);
  mesh.frustumCulled=false;
  mesh.userData.animated=true;
  const P=[];
  for(let i=0;i<N;i++) P.push({life:0,max:1,x:0,y:0,z:0,vx:0,vy:0,vz:0,s0:1,grow:1,peak:0.5,fade:1,
    rot:0,rotV:0,cell:0,r:1,g:1,b:1,drag:0.42,lift:0.09,d:0});
  const col=new THREE.Color();
  const sys={mesh, env:1, glow:mat.uniforms.uGlow.value,      // a light under the cloud: position, strength
    spawn(x,y,z,vx,vy,vz,s0,grow,life,peak,fade,tint,drag=0.42,lift=0.09){
      const p=P.find(q=>q.life<=0); if(!p) return;
      Object.assign(p,{life,max:life,x,y,z,vx,vy,vz,s0,grow,peak,fade:fade||1,drag,lift,
        rot:Math.random()*6.28,rotV:rand(-0.7,0.7),cell:Math.floor(Math.random()*4)});
      col.set(tint); p.r=col.r; p.g=col.g; p.b=col.b;
    },
    alive(){ return P.some(p=>p.life>0); },
    clear(){ for(const p of P) p.life=0; geo.instanceCount=0; },
    update(dt,camera){
      const act=[];
      for(const p of P){
        if(p.life<=0) continue;
        p.life-=dt; if(p.life<=0) continue;
        const k=1-p.life/p.max, dr=Math.pow(p.drag,dt);
        p.vx*=dr; p.vz*=dr; p.vy*=Math.pow(0.55,dt);
        p.x+=p.vx*dt; p.y+=p.vy*dt+p.lift*(1-k)*dt; p.z+=p.vz*dt;
        p.rot+=p.rotV*dt;
        p.d=(p.x-camera.position.x)**2+(p.y-camera.position.y)**2+(p.z-camera.position.z)**2;
        act.push(p);
      }
      act.sort((a,b)=>b.d-a.d);
      const pa=aPos.array, pr=aPar.array, pc=aCol.array;
      act.forEach((p,i)=>{
        const k=1-p.life/p.max;
        pa[i*3]=p.x; pa[i*3+1]=p.y; pa[i*3+2]=p.z;
        pr[i*4]=p.s0*(1+(p.grow-1)*k); pr[i*4+1]=p.rot;
        pr[i*4+2]=p.peak*Math.min(1,k*5)*Math.max(0,1-Math.pow(k,2*p.fade))*sys.env;
        pr[i*4+3]=p.cell;
        pc[i*3]=p.r; pc[i*3+1]=p.g; pc[i*3+2]=p.b;
      });
      geo.instanceCount=act.length;
      aPos.needsUpdate=aPar.needsUpdate=aCol.needsUpdate=true;
      camera.updateMatrixWorld();
      const e=camera.matrixWorld.elements;
      mat.uniforms.uCamR.value.set(e[0],e[1],e[2]).normalize();
      mat.uniforms.uCamU.value.set(e[4],e[5],e[6]).normalize();
    },
  };
  return sys;
}
/* the thrown spoil: clods of earth and torn shreds of carpet. `floorAt`
   says where the ground is under a point (-Infinity over an open shaft). */
const _o=new THREE.Object3D(), _c=new THREE.Color();
function clodGeo(){
  const g=new THREE.IcosahedronGeometry(1,0);
  const p=g.attributes.position;
  /* the icosahedron's corners are duplicated per face, so the knock-about
     has to be a function of where a corner IS, or the clod opens at the seams */
  for(let i=0;i<p.count;i++){
    const x=p.getX(i), y=p.getY(i), z=p.getZ(i);
    const n=Math.sin(x*12.9898+y*78.233+z*37.719)*43758.5453, k=0.55+0.7*(n-Math.floor(n));
    p.setXYZ(i,x*k*1.15,y*k*0.75,z*k*0.9);
  }
  g.computeVertexNormals();
  return g;
}
function shredGeo(){
  const g=new THREE.PlaneGeometry(1,1,3,1);
  const p=g.attributes.position;
  for(let i=0;i<p.count;i++) p.setZ(i,Math.sin((p.getX(i)+0.5)*Math.PI)*0.18);
  g.computeVertexNormals();
  return g;
}
export function makeDebris(N,carpetTint){
  const clodMat=new THREE.MeshPhongMaterial({color:0xffffff, specular:0x0a0806, shininess:4, flatShading:true});
  const shredMat=new THREE.MeshPhongMaterial({color:new THREE.Color(carpetTint).multiplyScalar(0.7), specular:0x080a0c, shininess:3, side:THREE.DoubleSide});
  const clods=new THREE.InstancedMesh(clodGeo(),clodMat,N);
  const shreds=new THREE.InstancedMesh(shredGeo(),shredMat,Math.floor(N/2));
  for(const m of[clods,shreds]){ m.frustumCulled=false; m.userData.animated=true; }
  const CLOD_TONES=[0x4a3a2c,0x372b20,0x584838,0x2e241b,0x433527];
  const hasColor=typeof clods.setColorAt==="function";
  const D=[];
  const mk=(mesh,i,shred)=>({mesh,i,shred,on:false,rest:false,x:0,y:-50,z:0,vx:0,vy:0,vz:0,
    rx:0,ry:0,rz:0,sx:0,sy:0,sz:0,s:1,hs:0.02,bounced:false});
  for(let i=0;i<clods.count;i++){
    D.push(mk(clods,i,false));
    if(hasColor) clods.setColorAt(i,_c.set(CLOD_TONES[i%CLOD_TONES.length]));
  }
  for(let i=0;i<shreds.count;i++) D.push(mk(shreds,i,true));
  const park=d=>{ _o.position.set(0,-60,0); _o.scale.setScalar(0.0001); _o.updateMatrix(); d.mesh.setMatrixAt(d.i,_o.matrix); };
  for(const d of D) park(d);
  const sys={clods, shreds,
    /* throw one: `shred` picks a carpet strip, otherwise a clod */
    toss(shred,x,y,z,vx,vy,vz,size){
      const d=D.find(q=>q.shred===shred&&!q.on);
      if(!d) return;
      Object.assign(d,{on:true,rest:false,bounced:false,x,y,z,vx,vy,vz,s:size,
        rx:Math.random()*6,ry:Math.random()*6,rz:Math.random()*6,
        sx:rand(-9,9),sy:rand(-7,7),sz:rand(-9,9)});
      d.hs=shred? 0.004 : size*0.7;
    },
    update(dt,floorAt){
      let dirty=false;
      for(const d of D){
        if(!d.on) continue;
        /* a piece at rest re-checks the ground under it: spoil that landed on
           the carpet over the dig must drop when the floor there opens, not
           hang where the carpet used to be */
        if(d.rest){
          if(floorAt(d.x,d.z)<d.y-d.hs-0.05){ d.rest=false; d.vx=d.vz=0; d.vy=0; }
          else continue;
        }
        dirty=true;
        d.vy-=(d.shred?3.4:9.5)*dt;
        if(d.shred){ const k=Math.pow(0.45,dt); d.vx*=k; d.vz*=k; d.vy=Math.max(d.vy,-1.6); }
        d.x+=d.vx*dt; d.y+=d.vy*dt; d.z+=d.vz*dt;
        d.rx+=d.sx*dt; d.ry+=d.sy*dt; d.rz+=d.sz*dt;
        const fy=floorAt(d.x,d.z);
        if(d.y-d.hs<=fy){
          if(!d.bounced&&!d.shred&&d.vy<-2.2){                  // one hop, then it stays
            d.bounced=true; d.y=fy+d.hs; d.vy*=-0.28; d.vx*=0.45; d.vz*=0.45; d.sx*=0.4; d.sy*=0.4; d.sz*=0.4;
          } else {
            d.rest=true; d.y=fy+d.hs*0.6; d.vx=d.vy=d.vz=0;
            if(d.shred){ d.rx=(Math.random()<0.5?0:Math.PI)+rand(-0.15,0.15); d.rz=rand(-0.15,0.15); }
          }
        }
        if(d.y<-6){ d.on=false; park(d); continue; }
        _o.position.set(d.x,d.y,d.z); _o.rotation.set(d.shred? Math.PI/2+d.rx : d.rx,d.ry,d.rz);
        if(d.shred) _o.scale.set(d.s*1.4,d.s,1); else { const k=0.75+0.5*((d.i*0.618)%1); _o.scale.set(d.s*k,d.s,d.s/k); }
        _o.updateMatrix(); d.mesh.setMatrixAt(d.i,_o.matrix);
      }
      if(dirty){ clods.instanceMatrix.needsUpdate=true; shreds.instanceMatrix.needsUpdate=true; }
    },
  };
  return sys;
}

/* ---------------- motes: additive specks of light ----------------
   Spores off the fungus, dust in the lantern, embers off a fire: points of
   light too small to have a shape. One instanced quad per pool, additive, so
   there is no order to sort and a thousand of them cost one draw. Each mote
   is a soft round core with a faint halo; its size is in metres and it is
   billboarded in the vertex shader. `glow` scales every alpha (a region's
   die-back, the lantern's charge). */
let MOTE_TEX=null;
function moteTex(){
  if(MOTE_TEX) return MOTE_TEX;
  MOTE_TEX=makeCanvas(64,64,(g,w,h)=>{
    const gr=g.createRadialGradient(32,32,0,32,32,32);
    gr.addColorStop(0,"rgba(255,255,255,1)"); gr.addColorStop(0.18,"rgba(255,255,255,0.85)");
    gr.addColorStop(0.42,"rgba(255,255,255,0.16)"); gr.addColorStop(1,"rgba(255,255,255,0)");
    g.fillStyle=gr; g.fillRect(0,0,w,h);
  });
  markShared(MOTE_TEX);
  return MOTE_TEX;
}
const MVS=`
attribute vec4 iPos; attribute vec4 iCol;
uniform vec3 uCamR; uniform vec3 uCamU;
varying vec2 vUv; varying vec4 vCol;
#include <fog_pars_vertex>
void main(){
  vec3 wp=iPos.xyz+(uCamR*position.x+uCamU*position.y)*iPos.w;
  vUv=uv; vCol=iCol;
  vec4 mvPosition=viewMatrix*vec4(wp,1.0);
  gl_Position=projectionMatrix*mvPosition;
  #include <fog_vertex>
}`;
const MFS=`
uniform sampler2D uMap;
varying vec2 vUv; varying vec4 vCol;
#include <fog_pars_fragment>
void main(){
  float a=texture2D(uMap,vUv).a*vCol.a;
  gl_FragColor=vec4(vCol.rgb*a,1.0);
  #include <fog_fragment>
}`;
export function makeMoteSystem(N=240){
  const geo=new THREE.InstancedBufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute([-0.5,-0.5,0, 0.5,-0.5,0, 0.5,0.5,0, -0.5,0.5,0],3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute([0,0,1,0,1,1,0,1],2));
  geo.setIndex([0,1,2,0,2,3]);
  const aPos=new THREE.InstancedBufferAttribute(new Float32Array(N*4),4);
  const aCol=new THREE.InstancedBufferAttribute(new Float32Array(N*4),4);
  for(const a of[aPos,aCol]) a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("iPos",aPos); geo.setAttribute("iCol",aCol);
  geo.instanceCount=0;
  /* additive into a fogged scene: the fog colour is near black, so fogging
     the premultiplied colour toward it is exactly a fade with distance */
  const mat=new THREE.ShaderMaterial({
    uniforms:THREE.UniformsUtils.merge([THREE.UniformsLib.fog,{
      uMap:{value:null}, uCamR:{value:new THREE.Vector3(1,0,0)}, uCamU:{value:new THREE.Vector3(0,1,0)}}]),
    vertexShader:MVS, fragmentShader:MFS, transparent:true, depthWrite:false, fog:true,
    blending:THREE.AdditiveBlending});
  mat.uniforms.uMap.value=moteTex();
  const mesh=new THREE.Mesh(geo,mat);
  mesh.frustumCulled=false;
  mesh.userData.animated=true;
  const P=[];
  for(let i=0;i<N;i++) P.push({life:0,max:1,x:0,y:0,z:0,vx:0,vy:0,vz:0,s:0.02,r:1,g:1,b:1,a:1,
    wob:0,ph:0,grav:0,drag:1,fin:0.2,fout:0.4,tw:0,owner:null});
  const col=new THREE.Color();
  const sys={mesh, glow:1,
    /* o: {life, size, alpha, tint, vx,vy,vz, wob (lateral wander m/s), grav,
       drag (per-second velocity keep), fin/fout (fade fractions), tw (twinkle)} */
    spawn(x,y,z,o){
      const p=P.find(q=>q.life<=0); if(!p) return null;
      col.set(o.tint!==undefined? o.tint:0xffffff);
      Object.assign(p,{life:o.life,max:o.life,x,y,z,vx:o.vx||0,vy:o.vy||0,vz:o.vz||0,s:o.size,
        r:col.r,g:col.g,b:col.b,a:o.alpha,wob:o.wob||0,ph:Math.random()*20,grav:o.grav||0,
        drag:o.drag===undefined? 1:o.drag,fin:o.fin||0.2,fout:o.fout||0.4,tw:o.tw||0,owner:o.owner||null});
      return p;
    },
    count(){ let n=0; for(const p of P) if(p.life>0) n++; return n; },
    clear(){ for(const p of P) p.life=0; geo.instanceCount=0; },
    update(dt,camera,now){
      const pa=aPos.array, pc=aCol.array; let n=0;
      for(const p of P){
        if(p.life<=0) continue;
        p.life-=dt; if(p.life<=0) continue;
        const dr=Math.pow(p.drag,dt);
        p.vx*=dr; p.vz*=dr; p.vy=p.vy*dr-p.grav*dt;
        const w=p.wob? p.wob*Math.sin(now*0.9+p.ph) : 0, w2=p.wob? p.wob*Math.cos(now*0.7+p.ph*1.3) : 0;
        p.x+=(p.vx+w)*dt; p.y+=p.vy*dt; p.z+=(p.vz+w2)*dt;
        const k=1-p.life/p.max;
        let a=p.a*Math.min(1,k/p.fin)*Math.min(1,(1-k)/p.fout)*sys.glow;
        if(p.tw) a*=1-p.tw+p.tw*(0.5+0.5*Math.sin(now*7+p.ph*3));
        if(p.owner&&p.owner.mul!==undefined) a*=p.owner.mul;
        pa[n*4]=p.x; pa[n*4+1]=p.y; pa[n*4+2]=p.z; pa[n*4+3]=p.s;
        pc[n*4]=p.r; pc[n*4+1]=p.g; pc[n*4+2]=p.b; pc[n*4+3]=a;
        n++;
      }
      geo.instanceCount=n;
      aPos.needsUpdate=aCol.needsUpdate=true;
      camera.updateMatrixWorld();
      const e=camera.matrixWorld.elements;
      mat.uniforms.uCamR.value.set(e[0],e[1],e[2]).normalize();
      mat.uniforms.uCamU.value.set(e[4],e[5],e[6]).normalize();
    },
  };
  return sys;
}

/* ---------------- flames ----------------
   A fire is not three crossed cards: it is tongues of light that lick up,
   swell, curl off and die in half a second, hundreds of them. Each flame is
   an additive billboard off a 2×2 atlas of grey tongues (bright root, soft
   ragged tip), turned a little, stretched upward, and tinted by its age —
   near-white at the root, orange through the body, a dull red as it goes. */
let FLAME_ATLAS=null;
function flameAtlas(){
  if(FLAME_ATLAS) return FLAME_ATLAS;
  FLAME_ATLAS=makeCanvas(256,256,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    for(let f=0;f<4;f++){
      const ox=(f%2)*128, oy=Math.floor(f/2)*128;
      g.save(); g.beginPath(); g.rect(ox,oy,128,128); g.clip();
      for(let layer=0;layer<3;layer++){
        const sc=[1,0.66,0.36][layer], al=[0.30,0.45,0.8][layer], seed=f*3.1+layer*1.7;
        const pts=[];
        for(let i=0;i<=24;i++){
          const v=i/24;
          const half=52*sc*Math.sin(Math.PI*Math.pow(v,0.6))*(1-v*0.5);
          const drift=Math.sin(v*5+seed)*9*v*(1+f*0.3);
          pts.push([v,half,drift]);
        }
        const gr=g.createLinearGradient(0,oy+122,0,oy+6);
        gr.addColorStop(0,`rgba(255,255,255,${al})`); gr.addColorStop(0.6,`rgba(255,255,255,${al*0.55})`);
        gr.addColorStop(1,"rgba(255,255,255,0)");
        g.fillStyle=gr;
        /* the path is built INSIDE the callback: blurFill may shift the
           canvas first, and a path keeps the transform it was drawn under */
        blurFill(g,3,"rgb(255,255,255)",()=>{
          g.beginPath();
          pts.forEach(([v,hf,d],i)=>{ const x=ox+64+d-hf, y=oy+122-v*116; i?g.lineTo(x,y):g.moveTo(x,y); });
          for(let i=pts.length-1;i>=0;i--){ const [v,hf,d]=pts[i]; g.lineTo(ox+64+d+hf, oy+122-v*116); }
          g.closePath(); g.fill();
        });
      }
      g.restore();
    }
  });
  FLAME_ATLAS.wrapS=FLAME_ATLAS.wrapT=THREE.ClampToEdgeWrapping;
  markShared(FLAME_ATLAS);
  return FLAME_ATLAS;
}
const FVS=`
attribute vec4 iPos; attribute vec4 iCol; attribute vec4 iRot;
uniform vec3 uCamR; uniform vec3 uCamU;
varying vec2 vUv; varying vec4 vCol; varying vec2 vQ; varying float vAge; varying float vSeed;
#include <fog_pars_vertex>
void main(){
  float c=cos(iRot.x), s=sin(iRot.x);
  vec2 q=vec2(position.x,position.y*1.6+0.3);
  vec2 r=vec2(c*q.x-s*q.y, s*q.x+c*q.y)*iPos.w;
  vec3 wp=iPos.xyz+uCamR*r.x+uCamU*r.y;
  vUv=(uv+vec2(mod(iRot.y,2.0),floor(iRot.y/2.0)))*0.5; vCol=iCol;
  vQ=uv; vAge=iRot.z; vSeed=iRot.w;
  vec4 mvPosition=viewMatrix*vec4(wp,1.0);
  gl_Position=projectionMatrix*mvPosition;
  #include <fog_vertex>
}`;
/* the tongue is only where a flame may be. What licks is a noise running up
   through it: it eats the shape from the tip down as the flame ages, and the
   colour follows how far inside that ragged edge you are, so the outline is
   sharp and red and the heart is not */
const FFS=`
uniform sampler2D uMap;
varying vec2 vUv; varying vec4 vCol; varying vec2 vQ; varying float vAge; varying float vSeed;
#include <fog_pars_fragment>
float h21(vec2 p){ p=fract(p*vec2(123.34,345.45)); p+=dot(p,p+34.345); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1.0,0.0)),f.x),mix(h21(i+vec2(0.0,1.0)),h21(i+vec2(1.0,1.0)),f.x),f.y); }
void main(){
  vec2 q=vec2(vQ.x*3.4,vQ.y*2.6-vAge*3.2)+vSeed*17.0;
  float n=vn(q)*0.62+vn(q*2.3+5.1)*0.38;
  vec2 bend=vec2((n-0.5)*0.16*vQ.y,0.0);
  float a=texture2D(uMap,clamp(vUv+bend*0.5,floor(vUv*2.0)*0.5+0.004,floor(vUv*2.0)*0.5+0.496)).a;
  float th=0.12+0.50*vAge*vAge+0.34*vQ.y;
  float d=a+(n-0.52)*1.05-th;
  float body=smoothstep(0.0,0.16,d), core=smoothstep(0.10,0.62,d);
  vec3 c=mix(vec3(0.86,0.13,0.015),vec3(1.0,0.46,0.07),smoothstep(0.02,0.30,d));
  c=mix(c,vec3(1.0,0.86,0.50),core*(1.0-0.6*vAge));
  gl_FragColor=vec4(c*mix(vec3(0.85),vCol.rgb+0.15,0.35)*body*vCol.a,1.0);
  #include <fog_fragment>
}`;
export function makeFlameSystem(N=260){
  const geo=new THREE.InstancedBufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute([-0.5,-0.5,0, 0.5,-0.5,0, 0.5,0.5,0, -0.5,0.5,0],3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute([0,0,1,0,1,1,0,1],2));
  geo.setIndex([0,1,2,0,2,3]);
  const aPos=new THREE.InstancedBufferAttribute(new Float32Array(N*4),4);
  const aCol=new THREE.InstancedBufferAttribute(new Float32Array(N*4),4);
  const aRot=new THREE.InstancedBufferAttribute(new Float32Array(N*4),4);
  for(const a of[aPos,aCol,aRot]) a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("iPos",aPos); geo.setAttribute("iCol",aCol); geo.setAttribute("iRot",aRot);
  geo.instanceCount=0;
  const mat=new THREE.ShaderMaterial({
    uniforms:THREE.UniformsUtils.merge([THREE.UniformsLib.fog,{
      uMap:{value:null}, uCamR:{value:new THREE.Vector3(1,0,0)}, uCamU:{value:new THREE.Vector3(0,1,0)}}]),
    vertexShader:FVS, fragmentShader:FFS, transparent:true, depthWrite:false, fog:true,
    blending:THREE.AdditiveBlending});
  mat.uniforms.uMap.value=flameAtlas();
  const mesh=new THREE.Mesh(geo,mat);
  mesh.frustumCulled=false; mesh.userData.animated=true;
  const P=[];
  for(let i=0;i<N;i++) P.push({life:0,max:1,x:0,y:0,z:0,vx:0,vy:0,vz:0,s:0.5,rot:0,rv:0,fr:0,sd:i*0.618%1,a:1,heat:1});
  const sys={mesh,
    spawn(x,y,z,vx,vy,vz,size,life,alpha,heat=1){
      const p=P.find(q=>q.life<=0); if(!p) return;
      Object.assign(p,{life,max:life,x,y,z,vx,vy,vz,s:size,rot:rand(-0.35,0.35),rv:rand(-0.8,0.8),
        fr:Math.floor(Math.random()*4),a:alpha,heat});
    },
    update(dt,camera){
      const pa=aPos.array, pc=aCol.array, pr=aRot.array; let n=0;
      for(const p of P){
        if(p.life<=0) continue;
        p.life-=dt; if(p.life<=0) continue;
        p.vy+=0.9*dt; p.x+=p.vx*dt; p.y+=p.vy*dt; p.z+=p.vz*dt; p.rot+=p.rv*dt;
        const k=1-p.life/p.max;
        /* white-hot root → orange body → a dull red as it curls away */
        const hr=p.heat, r=1, g=Math.max(0.12,0.85-k*0.75)*hr+0.1*(1-hr), b=Math.max(0.02,0.5-k*0.9)*hr;
        const a=p.a*Math.min(1,k*7)*Math.pow(1-k,0.7);
        pa[n*4]=p.x; pa[n*4+1]=p.y; pa[n*4+2]=p.z; pa[n*4+3]=p.s*(0.7+0.6*Math.sin(Math.min(1,k*1.4)*Math.PI*0.5+0.2));
        pc[n*4]=r; pc[n*4+1]=g; pc[n*4+2]=b; pc[n*4+3]=a;
        pr[n*4]=p.rot; pr[n*4+1]=p.fr; pr[n*4+2]=k; pr[n*4+3]=p.sd;
        n++;
      }
      geo.instanceCount=n;
      aPos.needsUpdate=aCol.needsUpdate=aRot.needsUpdate=true;
      camera.updateMatrixWorld();
      const e=camera.matrixWorld.elements;
      mat.uniforms.uCamR.value.set(e[0],e[1],e[2]).normalize();
      mat.uniforms.uCamU.value.set(e[4],e[5],e[6]).normalize();
    },
  };
  return sys;
}

/* ---------------- the lantern, in the world and in your hand ----------------
   makeLanternModel() is a hurricane lantern with a dynamo on it — a pressed
   tank with a filler cap, a burner under a glass globe, a vented hood, and
   the two air tubes that run up either side of the glass and turn in to the
   chimney: that pair of tubes is the outline that says "lantern" — and it is
   the SAME model on the floor by the body and in your hand. The held one is
   drawn in its own pass after the world (depth cleared), with its own light
   at the flame, so it never sinks into a wall you walk up to and its flame
   lights its own glass. It sways with your step, lags a turn of the head,
   and the crank turns while you wind it. */
import { clamp, lerp } from "./utils.js";
import { camera, renderer, markShared, mergeStatic } from "./scene.js";
import { STATE } from "./state.js";
import { makeCanvas, texFor, texCloth } from "./textures.js";

/* ---- a swept body: the one shape under a sleeve, a finger, a boot, a jaw ----
   keys: [{p:[x,y,z], rx, ry}] — centre and half-widths, ry along `up`. The
   path is a Catmull-Rom through them, `sub` rings to a span. o: {seg, sub,
   up:[x,y,z], sq (superellipse power: 2 round, 4 boxy), fold(a,s,k) metres
   of cloth added along the radius (a round, s along in metres, k 0..1),
   open (leave the ends uncapped), tile (metres a texture repeat)} */
const _t=new THREE.Vector3(), _u=new THREE.Vector3(), _s=new THREE.Vector3();
export function sweepGeo(keys,o={}){
  const seg=o.seg||8, sub=o.sub||3, tile=o.tile||0.25, e=2/(o.sq||2);
  const K=keys.map(k=>({p:new THREE.Vector3(...k.p),rx:k.rx,ry:k.ry===undefined? k.rx:k.ry}));
  const N=(K.length-1)*sub, R=[];
  const curve=new THREE.CatmullRomCurve3(K.map(k=>k.p),false,"centripetal");
  for(let i=0;i<=N;i++){
    const f=i/sub, j=Math.min(K.length-2,Math.floor(f)), t=f-j, w=t*t*(3-2*t);
    R.push({p:curve.getPoint(i/N),rx:lerp(K[j].rx,K[j+1].rx,w),ry:lerp(K[j].ry,K[j+1].ry,w)});
  }
  const pos=[], uv=[], idx=[], up=new THREE.Vector3(...(o.up||[0,1,0]));
  const girth=Math.max(...K.map(k=>k.rx+k.ry))*Math.PI, uRep=Math.max(1,Math.round(girth/tile));
  let s=0;
  for(let i=0;i<=N;i++){
    const r=R[i];
    if(i) s+=r.p.distanceTo(R[i-1].p);
    _t.copy(R[Math.min(N,i+1)].p).sub(R[Math.max(0,i-1)].p).normalize();
    _u.copy(up).addScaledVector(_t,-up.dot(_t)).normalize(); _s.crossVectors(_u,_t);
    for(let a=0;a<=seg;a++){
      const an=(a%seg)/seg*Math.PI*2, c=Math.cos(an), sn=Math.sin(an), k=o.fold? o.fold(an,s,i/N):0;
      const x=Math.sign(c)*Math.pow(Math.abs(c),e)*r.rx+c*k, y=Math.sign(sn)*Math.pow(Math.abs(sn),e)*r.ry+sn*k;
      pos.push(r.p.x+_s.x*x+_u.x*y, r.p.y+_s.y*x+_u.y*y, r.p.z+_s.z*x+_u.z*y);
      uv.push(a/seg*uRep,s/tile);
    }
  }
  const W=seg+1;
  for(let i=0;i<N;i++) for(let a=0;a<seg;a++){ const q=i*W+a, r=q+W; idx.push(q,q+1,r, r,q+1,r+1); }
  if(!o.open) for(const[i,flip]of[[0,true],[N,false]]){
    const c=pos.length/3, r=R[i].p; pos.push(r.x,r.y,r.z); uv.push(0.5,i/N);
    for(let a=0;a<seg;a++){ const q=i*W+a; if(flip) idx.push(c,q+1,q); else idx.push(c,q,q+1); }
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx); g.computeVertexNormals();
  /* the u seam is two columns on one line: give both the same normal */
  const n=g.attributes.normal;
  for(let i=0;i<=N;i++){ const a=i*W, b=a+seg;
    _t.set(n.getX(a)+n.getX(b),n.getY(a)+n.getY(b),n.getZ(a)+n.getZ(b)).normalize();
    n.setXYZ(a,_t.x,_t.y,_t.z); n.setXYZ(b,_t.x,_t.y,_t.z); }
  return g;
}
/* slack cloth on a limb: ridges that wander round it and never close into
   rings — a ring at every fold is a caterpillar */
export const clothFold=(amp,seed,pitch=0.1)=>(a,s)=>{
  const f=Math.PI/pitch, r1=1-Math.abs(Math.sin(s*f*0.83+2.6*Math.sin(a+seed)+seed)), r2=1-Math.abs(Math.sin(s*f*1.57-3.1*Math.sin(a+seed*2.3)+seed*1.7));
  const where=0.5+0.5*Math.sin(a+s*21+seed*3.1);          // a fold lies on one side of a limb and dies before the other
  return amp*(1.5*r1*r1*where+0.9*r2*r2*(1-where)-0.45);
};

texFor(2);                         // the lantern only exists in THE NEST (see makeCanvas)

/* enamel over pressed steel: chipped to bright metal where it has been
   knocked, freckled with rust, sooted. Near white, the material tints it */
const texEnamel=makeCanvas(128,128,(g,w,h)=>{
  g.fillStyle="#8a8a86"; g.fillRect(0,0,w,h);
  const wrap=(x,y,r,fn)=>{ for(const ox of[0,-w,w]) for(const oy of[0,-h,h]) if(x+ox>-r&&x+ox<w+r&&y+oy>-r&&y+oy<h+r) fn(x+ox,y+oy); };
  for(let i=0;i<26;i++){
    const x=Math.random()*w, y=Math.random()*h, r=8+Math.random()*26, lite=Math.random()<0.4, al=0.1+Math.random()*0.2;
    wrap(x,y,r,(X,Y)=>{ const gr=g.createRadialGradient(X,Y,0,X,Y,r);
      gr.addColorStop(0,lite?`rgba(170,168,158,${al})`:`rgba(38,32,26,${al})`); gr.addColorStop(1,"rgba(0,0,0,0)");
      g.fillStyle=gr; g.beginPath(); g.arc(X,Y,r,0,7); g.fill(); });
  }
  for(let i=0;i<34;i++){                     // chips: a rust halo round bright steel
    const x=Math.random()*w, y=Math.random()*h, r=0.8+Math.pow(Math.random(),3)*4.5, a0=Math.random()*7;
    const blob=(X,Y,k,col)=>{ g.fillStyle=col; g.beginPath(); for(let a=0;a<6.3;a+=0.5){ const rr=r*k*(0.7+0.3*Math.sin(a*2+a0)+0.2*Math.sin(a*5+a0*3)); g.lineTo(X+Math.cos(a)*rr*1.4,Y+Math.sin(a)*rr); } g.closePath(); g.fill(); };
    wrap(x,y,9,(X,Y)=>{ blob(X,Y,1.5,"rgba(92,50,24,0.75)"); blob(X,Y,1,i%3?"rgba(214,208,196,0.9)":"rgba(60,36,22,0.95)"); });
  }
  g.lineCap="round";
  for(let i=0;i<70;i++){                     // scratches
    const x=Math.random()*w, y=Math.random()*h, a=Math.random()*0.7-0.35+(i%4?0:1.5), L=5+Math.random()*26;
    g.strokeStyle=`rgba(${i%3?200:40},${i%3?196:36},${i%3?186:30},${0.1+Math.random()*0.25})`; g.lineWidth=0.4+Math.random()*0.6;
    wrap(x,y,30,(X,Y)=>{ g.beginPath(); g.moveTo(X,Y); g.lineTo(X+Math.cos(a)*L,Y+Math.sin(a)*L); g.stroke(); });
  }
});
texEnamel.wrapS=texEnamel.wrapT=THREE.RepeatWrapping; texEnamel.anisotropy=4;
const brassMat=new THREE.MeshPhongMaterial({map:texEnamel, color:0xb08a48, specular:0x9a8050, shininess:46});
const steelMat=new THREE.MeshPhongMaterial({map:texEnamel, color:0x5a6a62, specular:0x7a7c78, shininess:38});
const knobMat=new THREE.MeshPhongMaterial({map:texEnamel, color:0x5a3a20, specular:0x3a2a1c, shininess:24});
/* glass is clear where you look through it and bright where it turns away;
   one flat opacity over the whole globe was a paper lampshade */
const glassMat=new THREE.MeshPhongMaterial({color:0xcfe0de, specular:0xffffff, shininess:140,
  transparent:true, opacity:1, depthWrite:false, side:THREE.DoubleSide});
glassMat.onBeforeCompile=sh=>{
  sh.vertexShader=sh.vertexShader.replace("#include <common>","#include <common>\nvarying float vGY;")
    .replace("#include <begin_vertex>","#include <begin_vertex>\n  vGY=position.y;");
  sh.fragmentShader=sh.fragmentShader.replace("#include <common>","#include <common>\nvarying float vGY;")
    .replace("#include <lights_phong_fragment>",`float gf=1.0-abs(dot(normal,normalize(vViewPosition)));
  float soot=smoothstep(0.128,0.172,vGY);
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.05,0.035,0.025),soot*0.85);
  diffuseColor.a=0.05+0.5*gf*gf*gf+0.42*soot;
  #include <lights_phong_fragment>`);
};
/* the glove and the sleeve: worn canvas, kept low in contrast — the eye
   should find the flame, not the hand */
const gloveMat=new THREE.MeshPhongMaterial({map:texCloth, color:0x8a7458, specular:0x16120e, shininess:10});
const sleeveMat=new THREE.MeshPhongMaterial({map:texCloth, color:0x545a4c, specular:0x0c0c0a, shininess:5});
markShared(texEnamel,brassMat,steelMat,knobMat,glassMat,gloveMat,sleeveMat);
const GLOW_TEX=markShared(makeCanvas(64,64,(g,w,h)=>{
  const gr=g.createRadialGradient(32,32,0,32,32,32);
  gr.addColorStop(0,"rgba(255,220,160,0.55)"); gr.addColorStop(0.2,"rgba(255,180,95,0.30)");
  gr.addColorStop(0.55,"rgba(255,140,60,0.09)"); gr.addColorStop(1,"rgba(255,120,40,0)");
  g.fillStyle=gr; g.fillRect(0,0,w,h);
}));
/* the flame, on a wick. Whoever drives the lantern writes one colour, and
   its red is the whole control: below ~0.2 only the wick's edge is alight,
   and the flame stands up out of it as it climbs */
const FL_Y=0.094, FL_H=0.054;
function flameMaterial(){
  const m=new THREE.MeshBasicMaterial({color:0x3a2a1a, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending});
  m.onBeforeCompile=sh=>{
    sh.vertexShader=sh.vertexShader.replace("#include <common>",`#include <common>
uniform vec3 diffuse; varying float vFH; varying float vFN;`)
      .replace("#include <begin_vertex>",`#include <begin_vertex>
  float fI=clamp((diffuse.r-0.2)/0.8,0.0,1.0);
  vFH=clamp((position.y-${FL_Y.toFixed(3)})/${FL_H.toFixed(3)},0.0,1.0);
  transformed.y=${FL_Y.toFixed(3)}+(position.y-${FL_Y.toFixed(3)})*(0.16+0.84*fI);
  transformed.xz*=0.75+0.25*fI;`)
      .replace("#include <fog_vertex>",`#include <fog_vertex>
  vFN=abs(dot(normalize(normalMatrix*normal),normalize(mvPosition.xyz)));`);
    sh.fragmentShader=sh.fragmentShader.replace("#include <common>","#include <common>\nvarying float vFH; varying float vFN;")
      .replace("#include <map_fragment>",`float fi=clamp((diffuse.r-0.2)/0.8,0.0,1.0);
  float edge=smoothstep(0.05,0.75,vFN), core=smoothstep(0.35,0.95,vFN);
  vec3 body=mix(vec3(1.0,0.42,0.08),vec3(1.0,0.86,0.52),core*(1.0-0.55*vFH));
  body=mix(vec3(0.10,0.16,0.42),body,smoothstep(0.03,0.26,vFH));      // blue at the root, where it is starved
  body*=mix(1.0,0.55,(1.0-smoothstep(0.10,0.34,vFH))*core);           // and dark over the wick
  vec3 ember=vec3(1.0,0.30,0.06)*(1.0-smoothstep(0.0,0.5,vFH))*min(1.0,diffuse.r*2.0);
  diffuseColor.rgb=mix(ember,body*1.15,smoothstep(0.0,0.3,fi))*edge*(1.0-0.75*vFH*vFH);`);
  };
  return m;
}
const lathe=(pts,seg=20)=>new THREE.LatheGeometry(pts.map(([r,y])=>new THREE.Vector2(Math.max(r,0.0005),y)),seg);
/* a bent wire: a thin tube along a polyline */
function wire(pts,r,n=24,seg=5){
  const curve=new THREE.CatmullRomCurve3(pts.map(p=>new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve,n,r,seg,false);
}
/* the tubes and the bail stand in one plane, turned off the crank's axis so
   that, as you hold it, one tube is each side of the glass */
const FRAME_A=0.82, BAIL_Y=0.288;
const FC=Math.cos(FRAME_A), FS=-Math.sin(FRAME_A);
const inFrame=(d,y,o=0)=>[d*FC-o*FS, y, d*FS+o*FC];
let PARTS=null;
function parts(){
  if(PARTS) return PARTS;
  const P={}, M=(g,x=0,y=0,z=0)=>{ const m=new THREE.Mesh(g); m.position.set(x,y,z); return m; };
  const ring=(r,y,t,n=26)=>{ const m=M(new THREE.TorusGeometry(r,t,5,n),0,y,0); m.rotation.x=Math.PI/2; return m; };
  /* enamelled steel: the tank with its rolled foot and stepped shoulder, the
     tubes, the vented hood, the dynamo's housing */
  const steel=[];
  steel.push(M(lathe([[0.001,0.004],[0.080,0.004],[0.084,0],[0.090,0.001],[0.092,0.005],[0.089,0.009],[0.087,0.012],
    [0.088,0.034],[0.091,0.037],[0.091,0.041],[0.087,0.045],[0.076,0.051],[0.072,0.051],[0.067,0.056],[0.050,0.061],[0.034,0.062]],28)));
  for(const sd of[-1,1]) steel.push(M(wire([inFrame(sd*0.074,0.046),inFrame(sd*0.090,0.056),inFrame(sd*0.097,0.078),
    inFrame(sd*0.097,0.13),inFrame(sd*0.095,0.178),inFrame(sd*0.080,0.206),inFrame(sd*0.052,0.214),inFrame(sd*0.026,0.212)],0.0078,26,8)));
  steel.push(M(lathe([[0.040,0.166],[0.052,0.164],[0.055,0.168],[0.051,0.176],[0.040,0.186],[0.034,0.190],[0.032,0.200],[0.032,0.222],
    [0.040,0.225],[0.041,0.229],[0.034,0.238],[0.018,0.244],[0.001,0.245]],22)));
  for(let i=0;i<10;i++){                             // the hood's vents, pressed out as louvres
    const a=i/10*Math.PI*2, m=M(new THREE.BoxGeometry(0.009,0.013,0.004),Math.cos(a)*0.0325,0.206,Math.sin(a)*0.0325);
    m.rotation.set(0,Math.PI/2-a,0); m.rotateX(-0.35); steel.push(m);
  }
  const hub=M(new THREE.CylinderGeometry(0.023,0.026,0.024,16),0.094,0.026,0); hub.rotation.z=-Math.PI/2; steel.push(hub);
  P.steel=mergeStatic(steel,steelMat).geometry;
  /* brass: the burner and its gallery, the filler cap, the wick wheel, the
     guard, the bail and its ears */
  const brass=[];
  brass.push(M(lathe([[0.034,0.060],[0.036,0.064],[0.030,0.068],[0.030,0.074],[0.049,0.077],[0.051,0.081],[0.046,0.083],[0.030,0.082],
    [0.022,0.087],[0.013,0.092],[0.009,0.093],[0.001,0.092]],20)));
  { const [cx,,cz]=inFrame(-0.02,0,0.060);           // between the tubes, on the side you see
    brass.push(M(lathe([[0.012,0.052],[0.013,0.060],[0.016,0.061],[0.016,0.069],[0.013,0.071],[0.001,0.072]],12),cx,0,cz)); }
  { const a=inFrame(0.030,0.071,0.02), b=inFrame(0.058,0.071,0.052);
    brass.push(M(wire([a,[(a[0]+b[0])/2,0.071,(a[2]+b[2])/2],b],0.0018,2,5)));
    const wh=M(new THREE.CylinderGeometry(0.010,0.010,0.004,12)); wh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),
      new THREE.Vector3(b[0]-a[0],0,b[2]-a[2]).normalize()); wh.position.set(...b); brass.push(wh); }
  brass.push(ring(0.0665,0.114,0.0015), ring(0.053,0.165,0.0026));
  for(let i=0;i<4;i++){
    const a=i/4*Math.PI*2+0.35, c=Math.cos(a), s=Math.sin(a);
    brass.push(M(wire([[c*0.049,0.080,s*0.049],[c*0.063,0.096,s*0.063],[c*0.066,0.116,s*0.066],[c*0.060,0.146,s*0.060],[c*0.053,0.166,s*0.053]],0.0014,9,4)));
  }
  for(const sd of[-1,1]) brass.push(M(new THREE.SphereGeometry(0.0062,8,6),...inFrame(sd*0.103,0.186)));
  { const pts=[]; for(let i=0;i<=8;i++){ const a=Math.PI*(1-i/8); pts.push(inFrame(Math.cos(a)*0.104*(1-0.10*Math.sin(a)),0.186+(BAIL_Y-0.186)*Math.pow(Math.sin(a),0.8))); }
    brass.push(M(wire(pts,0.0021,28,5))); }
  P.brass=mergeStatic(brass,brassMat).geometry;
  /* the globe: a foot in the gallery, a full belly, a neck up into the hood */
  P.glass=lathe([[0.043,0.082],[0.050,0.088],[0.058,0.100],[0.061,0.114],[0.058,0.130],[0.050,0.148],[0.043,0.162],[0.041,0.170]],26);
  /* the crank: a cranked arm on the hub's axis (x), a boss, a turned knob */
  const arm=M(wire([[0,0,0],[0.004,-0.010,0],[0.004,-0.030,0],[0.004,-0.050,0]],0.0042,8,6));
  const boss=M(new THREE.CylinderGeometry(0.009,0.009,0.010,10)); boss.rotation.z=Math.PI/2;
  P.crankArm=mergeStatic([arm,boss],steelMat).geometry;
  const knob=M(lathe([[0.001,-0.002],[0.006,-0.002],[0.0065,0.004],[0.009,0.012],[0.0095,0.022],[0.008,0.030],[0.004,0.034],[0.001,0.034]],10));
  knob.rotation.z=-Math.PI/2; knob.position.set(0.004,-0.050,0);
  P.crankKnob=mergeStatic([knob],knobMat).geometry;
  { const pts=[]; for(let i=0;i<=12;i++){ const t=i/12;       // broad low down, drawn to a point
      pts.push([0.0125*Math.pow(Math.sin(Math.PI*Math.pow(t,0.55)),0.8)*(1-0.35*t)+0.0002,FL_Y+t*FL_H]); }
    P.mantle=lathe(pts,14); }
  for(const k in P) markShared(P[k]);
  PARTS=P;
  return P;
}
/* a lantern: {group, crank, mantleMat, glow} — the group's origin is the
   tank's base; `mantleMat.color` is the flame's control (flameMaterial) and
   `glow` an additive sprite round it */
export function makeLanternModel(){
  const P=parts(), g=new THREE.Group();
  g.add(new THREE.Mesh(P.steel,steelMat));
  g.add(new THREE.Mesh(P.brass,brassMat));
  const crank=new THREE.Group(); crank.position.set(0.108,0.026,0);
  crank.add(new THREE.Mesh(P.crankArm,steelMat), new THREE.Mesh(P.crankKnob,knobMat));
  g.add(crank);
  const mantleMat=flameMaterial();
  const fl=new THREE.Mesh(P.mantle,mantleMat); fl.renderOrder=1; g.add(fl);
  const glass=new THREE.Mesh(P.glass,glassMat); glass.renderOrder=2; g.add(glass);
  const glow=new THREE.Sprite(new THREE.SpriteMaterial({map:GLOW_TEX, color:0xffffff, transparent:true,
    blending:THREE.AdditiveBlending, depthWrite:false, opacity:0}));
  glow.position.y=0.114; glow.scale.setScalar(0.2); glow.renderOrder=3; g.add(glow);
  return {group:g, crank, mantleMat, glow, flame:fl};
}

/* the hand that holds it: a gloved right fist closed on the bail, four
   fingers over the wire and back under it, the thumb across them, a
   gauntlet cuff and the sleeve running back out of the bottom right. Built
   square to the bail (x along the wire, thumb at −x, the arm toward +z) and
   turned into the bail's own plane. */
function makeHand(){
  const G=[], S=[], add=(L,k,o)=>L.push(new THREE.Mesh(sweepGeo(k,o)));
  const X=[-0.029,-0.0095,0.010,0.0285], back=[0.030,0.034,0.032,0.026];
  add(G,[{p:[0.001,0.004,0.092],rx:0.030,ry:0.023},{p:[0,0.012,0.066],rx:0.036,ry:0.022},{p:[-0.001,0.017,0.038],rx:0.043,ry:0.020},
    {p:[-0.001,0.020,0.012],rx:0.044,ry:0.017},{p:[-0.001,0.018,-0.006],rx:0.040,ry:0.012}],{seg:14,sub:3,sq:2.7,tile:0.12,
    fold:(a,s)=>0.0016*Math.sin(a*3+s*60)*Math.max(0,Math.sin(a))});
  for(let i=0;i<4;i++){                          // each knuckle stands proud, each finger its own length
    const x=X[i], h=back[i], r=[0.0112,0.0116,0.0112,0.0100][i], q=i===1? 0.002:i===3? -0.003:0;
    add(G,[{p:[x,h-0.009,0.014],rx:r*0.9},{p:[x,h-0.004,-0.006],rx:r*1.12},{p:[x,h-0.013,-0.022-q],rx:r},{p:[x*0.98,0.004,-0.0285-q],rx:r*1.05},
      {p:[x*0.97,-0.012,-0.021],rx:r*0.94},{p:[x*0.96,-0.0185,-0.005],rx:r*0.98},{p:[x*0.95,-0.017,0.009],rx:r*0.72}],{seg:8,sub:3,up:[1,0,0],tile:0.12,
      fold:(a,s)=>-0.0011*Math.max(0,Math.sin(s*230))});
  }
  add(G,[{p:[-0.030,0.004,0.060],rx:0.013},{p:[-0.046,0.000,0.036],rx:0.0145},{p:[-0.049,-0.007,0.012],rx:0.0125},{p:[-0.042,-0.016,-0.010],rx:0.0125},
    {p:[-0.026,-0.024,-0.020],rx:0.0112},{p:[-0.014,-0.028,-0.022],rx:0.008}],{seg:9,sub:3,tile:0.12});
  /* the gauntlet: its hem flares and stands off the sleeve */
  const A=[0.10,-0.32,0.94], at=(d,r,q=1)=>({p:[A[0]*d,0.004+A[1]*d,0.088+A[2]*d],rx:r,ry:r*q});
  add(G,[at(-0.012,0.029,0.8),at(0.008,0.031,0.85),at(0.030,0.037),at(0.058,0.045),at(0.060,0.0475),at(0.055,0.044)],{seg:16,sub:2,open:true,tile:0.12,fold:clothFold(0.003,2.1,0.05)});
  add(S,[at(0.030,0.033),at(0.10,0.042),at(0.20,0.047),at(0.34,0.053),at(0.52,0.060)],{seg:16,sub:9,open:true,tile:0.2,fold:clothFold(0.0085,0.7,0.095)});
  const g=new THREE.Group(); g.add(mergeStatic(G,gloveMat), mergeStatic(S,sleeveMat));
  g.position.y=BAIL_Y; g.rotation.y=FRAME_A;
  for(const m of[...G,...S]) m.geometry.dispose();
  return g;
}

/* ---- the held lantern: its own little scene, drawn over the world ---- */
const VM={scene:new THREE.Scene(), cam:new THREE.PerspectiveCamera(camera.fov,camera.aspect,0.02,4),
  model:null, light:null, amb:null, raise:0, sway:0, lagYaw:0, lagPitch:0, lastYaw:0, lastPitch:0, crankA:0, ready:false};
export function initViewmodel(){
  if(VM.ready) return;
  const m=makeLanternModel();
  VM.model=m; VM.scene.add(m.group);
  m.group.add(makeHand());
  /* the flame lights its own lantern; a cold ambient stands in for the cave */
  VM.light=new THREE.PointLight(0xffa257,0,1.2,1.6); VM.light.position.set(0,0.112,0); m.group.add(VM.light);
  VM.scene.add(VM.amb=new THREE.AmbientLight(0x2a3a40,0.55));
  const rim=new THREE.DirectionalLight(0x5aa0b0,0.5); rim.position.set(-1,1.5,0.5); VM.scene.add(rim);
  m.group.scale.setScalar(0.82);
  renderer.compile(VM.scene,VM.cam);
  VM.ready=true;
}
/* flick: the lantern's breathing (LANT.flick); a cutscene owns the camera,
   and the hands go down for it */
export function updateViewmodel(dt,flick,cine){
  if(!VM.ready) return;
  const want=STATE.level===2&&STATE.hasLantern&&STATE.playing&&!STATE.dead&&!STATE.won&&!cine;
  VM.raise=clamp(VM.raise+(want?dt/0.5:-dt/0.3),0,1);
  if(VM.raise<=0) return;
  const m=VM.model, on=STATE.lanternOn? 1:0;
  /* the head turns and the lantern lags it, then swings back */
  let dy=STATE.yaw-VM.lastYaw; dy=Math.atan2(Math.sin(dy),Math.cos(dy));
  const dp=STATE.pitch-VM.lastPitch;
  VM.lastYaw=STATE.yaw; VM.lastPitch=STATE.pitch;
  VM.lagYaw=clamp(lerp(VM.lagYaw,0,Math.min(1,dt*5))+dy*0.6,-0.25,0.25);
  VM.lagPitch=clamp(lerp(VM.lagPitch,0,Math.min(1,dt*5))+dp*0.5,-0.2,0.2);
  const walk=STATE.moving&&STATE.grounded? 1:0;
  VM.sway=lerp(VM.sway,walk,Math.min(1,dt*4));
  const b=STATE.bob, crank=STATE.cranking? 1:0;
  const e=1-Math.pow(1-VM.raise,3);
  const x=0.285+Math.sin(b*0.5)*0.014*VM.sway+VM.lagYaw*0.12;
  const y=-0.345-(1-e)*0.35+Math.abs(Math.cos(b*0.5))*0.010*VM.sway-crank*0.03+VM.lagPitch*0.08
          +(crank? Math.sin(performance.now()*0.03)*0.003:0);
  m.group.position.set(x,y,-0.56);
  m.group.rotation.set(0.10+VM.lagPitch*0.6, -0.42+VM.lagYaw*1.1, Math.sin(b*0.5)*0.05*VM.sway-VM.lagYaw*0.4);
  if(crank){ VM.crankA+=dt*11; } m.crank.rotation.x=VM.crankA;
  /* the flame */
  const I=on*(0.55+0.85*Math.pow(STATE.lanternCharge,0.45))*flick;
  m.mantleMat.color.setRGB(0.20+0.85*I,0.12+0.50*I,0.06+0.16*I);
  m.glow.material.opacity=clamp(I*0.95,0,1);
  m.glow.scale.setScalar(0.17+0.10*I);
  /* a flame leans with the swing and is never still */
  const ft=performance.now()*0.001;
  m.flame.scale.set(1+0.06*Math.sin(ft*9.1),1,1+0.06*Math.sin(ft*7.7+1));
  m.flame.rotation.set(VM.lagPitch*0.25+0.015*Math.sin(ft*5.3),ft*0.6,VM.lagYaw*0.35+0.015*Math.sin(ft*6.1));
  /* what comes back off the cave: warm while it burns, the fungus when not */
  VM.amb.color.setRGB(0.165+0.30*I,0.227+0.12*I,0.25-0.02*I);
  VM.light.intensity=I*1.6;
}
export function renderViewmodel(){
  if(!VM.ready||VM.raise<=0) return;
  if(VM.cam.aspect!==camera.aspect||VM.cam.fov!==camera.fov){
    VM.cam.aspect=camera.aspect; VM.cam.fov=camera.fov; VM.cam.updateProjectionMatrix();
  }
  const ac=renderer.autoClear;
  renderer.autoClear=false; renderer.clearDepth();
  renderer.render(VM.scene,VM.cam);
  renderer.autoClear=ac;
}

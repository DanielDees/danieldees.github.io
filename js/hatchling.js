/* ---------------- the brood — THE NEST's alarm system with legs ----------------
   A handful of cat-sized, photophobic hatchlings. Each patrols its own
   territory in the dark and hunts by sound. One that catches you dogs your
   heels: on the ground, a foot or two away, screaming for its mother the
   whole time, so she knows exactly where you are. They are not the death in
   this level; they are the alarm. Light turns one over, fire turns it back,
   and a long enough sprint loses it. */
import { clamp, lerp, rand } from "./utils.js";
import { STATE, spider } from "./state.js";
import { CELL } from "./map.js";
import { scene, markShared } from "./scene.js";
import { CAVE, cellAt3, hatchBlocked, worldToCell3, cellToWorld3, surfaceNoiseGain,
         floorYAt, caveCollide } from "./cave.js";
import { inBeam } from "./lantern.js";
import { AU, panTo, sfxHatchTap, startLatchScreech } from "./audio.js";
import { makeCanvas, texFor } from "./textures.js";
import * as HER from "./spider.js";

export const HATCH=[];
/* What her young are: her own shape — the domed head, the two rows of eyes,
   the pear of a body, eight knees standing over it — with an infant's
   proportions, and pale. The skin is thin and nearly unpigmented, the dark
   coming in first where hers is darkest, and her coat is only starting: a
   sparse down of the mother's own pelt (PELT, spider.js) you see the skin
   through.
   The whole animal is ONE skinned mesh, one draw, on a bone for each part
   that moves. Everything is built the first time a brood is needed: the
   builders are spider.js's, and that module evaluates after this one. */
texFor(2);
let _s=7;
const srnd=()=>{ _s=(_s+0x6D2B79F5)|0; let t=Math.imul(_s^(_s>>>15),1|_s);
  t=(t+Math.imul(t^(t>>>7),61|t))^t; return ((t^(t>>>14))>>>0)/4294967296; };
const sr=(a,b)=>a+srnd()*(b-a);
const TAU=Math.PI*2;
/* one skin for the whole animal, front (or hip) at the canvas's top, which is
   v=1: abdomen in the left half (u=0.5 the back), then the carapace, then the
   limbs. Seeded: a painter that drew from Math.random would move the brood. */
const SKIN={abd:[0,0.5], car:[0.5,0.25], limb:[0.75,0.25]};
const texHatch=makeCanvas(1024,512,(g,w,h)=>{
  _s=4711;
  g.fillStyle="#a29c93"; g.fillRect(0,0,w,h);
  /* a mark kept inside its own strip and carried round the strip's seam */
  const strip=(x0,sw,fn)=>{ g.save(); g.beginPath(); g.rect(x0,0,sw,h); g.clip();
    for(const o of[-sw,0,sw]){ g.save(); g.translate(x0+o,0); fn(sw); g.restore(); } g.restore(); };
  const each=(x0,sw,n,fn)=>{ for(let i=0;i<n;i++){ const s0=_s; let s1=s0; strip(x0,sw,a=>{ _s=s0; fn(a,i); s1=_s; }); _s=s1; } };
  const blot=(x,y,rx,ry,c,a)=>{ g.save(); g.translate(x,y); g.scale(rx,ry);
    const gr=g.createRadialGradient(0,0,0,0,0,1); gr.addColorStop(0,`rgba(${c},${a})`); gr.addColorStop(0.5,`rgba(${c},${a*0.55})`); gr.addColorStop(1,`rgba(${c},0)`);
    g.fillStyle=gr; g.fillRect(-1,-1,2,2); g.restore(); };
  const DUSK="38,33,34", MILK="214,208,196", BLOOD="104,66,60";
  for(const [x0,sw] of[[0,512],[512,256],[768,256]])
    each(x0,sw,70,a=>{ const lt=srnd()<0.5; blot(sr(0,a),sr(0,h),sr(14,60),sr(14,60),lt?MILK:DUSK,sr(0.05,0.16)); });
  /* ---- the abdomen: her folium in negative, dusk either side of a chain of
     milk chevrons; what is in the gut shows dark through the flanks */
  strip(0,512,a=>{
    const c=a/2;
    blot(c,h*0.5,a*0.30,h*0.50,DUSK,0.42);
    for(const s of[-1,1]) blot(c+s*a*0.27,h*0.55,a*0.10,h*0.30,BLOOD,0.34);
    blot(c,h*0.99,a*0.5,h*0.10,DUSK,0.7); blot(c,h*0.0,a*0.5,h*0.07,DUSK,0.5);
    for(let i=0;i<7;i++) for(const s of[-1,1]){           // obliques sweeping back off the folium
      const y=h*(0.17+i*0.105); g.lineCap="round";
      for(let k=0;k<5;k++){ g.strokeStyle=`rgba(${DUSK},0.055)`; g.lineWidth=3+k*3.2;
        g.beginPath(); g.moveTo(c+s*a*0.12,y); g.quadraticCurveTo(c+s*a*0.20,y+h*0.02,c+s*a*(0.27+0.01*(i%3)),y+h*0.085); g.stroke(); } }
  });
  _s=99;
  for(let i=0;i<11;i++){ const t=i/10, y=h*(0.13+t*0.72), hf=512*(0.085*Math.sin(Math.PI*(0.16+t*0.78))+0.012);
    for(let q=0;q<130;q++){ const s=srnd()*2-1, x=256+s*hf*1.1, y0=y+h*0.030*Math.abs(s)+sr(-3,3);
      g.strokeStyle=`rgba(${MILK},${sr(0.16,0.55)*(1-t*0.35)})`; g.lineWidth=sr(0.8,2); g.beginPath(); g.moveTo(x,y0); g.lineTo(x+s*4,y0+sr(5,15)); g.stroke(); }
    for(const s of[-1,1]) blot(256+s*hf*1.25,y+h*0.038,17,13,DUSK,0.6); }
  /* ---- the carapace: a pale stripe opening behind the eyes, dusk each side
     of it in rays that run out toward the legs, the fovea, a dark eye field */
  strip(512,256,a=>{
    const c=a/2;
    for(const s of[-1,1]) blot(c+s*a*0.15,h*0.60,a*0.13,h*0.42,DUSK,0.62);
    blot(c,h*0.0,a*0.5,h*0.20,DUSK,0.95);
  });
  _s=1234;
  each(512,256,150,a=>{ const s=srnd()<0.5?-1:1, x=a/2+s*a*sr(0.03,0.25), y=h*sr(0.34,0.62), l=h*sr(0.10,0.30), dk=srnd()<0.6;
    g.strokeStyle=`rgba(${dk?DUSK:MILK},${sr(0.08,0.24)})`; g.lineWidth=sr(1,3.4); g.lineCap="round";
    g.beginPath(); g.moveTo(x,y); g.quadraticCurveTo(x+s*5,y+l*0.5,x+s*sr(4,22),y+l); g.stroke(); });
  strip(512,256,a=>{ blot(a/2,h*0.60,8,34,DUSK,0.9); });
  /* ---- the limbs: nearly clear, a dark thread of blood down the inside, two
     pale lines along the top as hers have */
  strip(768,256,a=>{ blot(a*0.5,h*0.45,a*0.16,h*0.75,BLOOD,0.30);
    for(const s of[0.11,0.89]) blot(a*s,h*0.5,a*0.05,h*0.6,MILK,0.5);
    blot(0,h*0.5,a*0.06,h*0.7,DUSK,0.35); });
  _s=555;
  /* pores and the finest creases, over everything */
  for(let i=0;i<5200;i++){ const x=srnd()*w, y=srnd()*h, l=sr(1.5,6), lt=srnd()<0.45;
    g.strokeStyle=`rgba(${lt?MILK:DUSK},${sr(0.05,0.20)})`; g.lineWidth=sr(0.6,1.4);
    g.beginPath(); g.moveTo(x,y); g.lineTo(x+sr(-1.5,1.5),y+l); g.stroke(); }
});
texHatch.anisotropy=4;
markShared(texHatch);

/* ---- the animal ----
   Metres, feet on y=0, +z its front. BODY_Y is the pedicel. */
const BODY_Y=0.19;
/* front to back: splay, length, hip — all eight on the prosoma, as hers */
const ROWS=[{phi:1.02,k:1.08,x:0.060,z:0.150},{phi:0.40,k:1.0,x:0.076,z:0.112},
            {phi:-0.26,k:0.90,x:0.077,z:0.070},{phi:-0.92,k:1.10,x:0.062,z:0.030}];
const HIP_Y=BODY_Y-0.022, FEM_L=0.205, FEM_A=0.80, FOOT_R=0.335;
const B_BODY=0, B_ABD=1, B_JAW=2, B_PALP=4, B_LEG=6, B_N=22;   // jaws, palps by side; two bones a leg
/* flags in aPelt.z the shader reads: −1 a hair (the pelt's own), −2 a lens,
   −3 bare horn */
const LENS=-2, HORN=-3;

/* pour one of spider.js's PartAccs into the body: through matrix m, its uv
   into strip `s` of the skin, its strand coordinates and coat depth scaled,
   and every vertex tied to bones by bind(i) → [a, b, weight of b] */
function pour(dst,src,m,o){
  const nm=new THREE.Matrix3().getNormalMatrix(m), v=new THREE.Vector3(), n=new THREE.Vector3();
  const base=dst.n, [u0,uw]=o.s||SKIN.limb, vk=o.vk||1, ks=o.ks||1, kf=o.kf||1;
  for(let i=0;i<src.n;i++){
    v.fromArray(src.P,i*3).applyMatrix4(m); n.fromArray(src.N,i*3).applyMatrix3(nm).normalize();
    const f=src.F[i*4+2];
    dst.vert(v.x,v.y,v.z,n.x,n.y,n.z, u0+uw*clamp(src.U[i*2],0.004,0.996), o.flip? 1-src.U[i*2+1]*vk : src.U[i*2+1]*vk,
      src.C[i*3], src.F[i*4]*kf, src.F[i*4+1]*kf, o.flag!==undefined? o.flag : f>0? f*ks:f, src.F[i*4+3]);
    const [a,b,w]=o.bind(i); dst.SI.push(a,b,0,0); dst.SW.push(1-w,w,0,0);
  }
  for(const i of src.I) dst.I.push(base+i);
}

/* the carapace: her dome, rounder and shorter, on a grid too coarse for her
   grooves — those are painted. Returned in metres round the body's origin. */
const CAR_HL=0.108, CAR_CZ=0.090;
function cephAt(X,t,a){
  const r=X.profAt(X.CAR_PROF,t)*0.094; let x=r*Math.sin(a), y=r*Math.cos(a); const z=CAR_HL*(1-2*t), k=X.sstep;
  const up=k(-0.02,0.05,y);
  y=y>0? y*0.70 : y*0.42;
  y+=up*(0.030*k(-0.5,0.45,z/CAR_HL)-0.008*Math.exp(-(x*x)/(0.012*0.012)-((z+0.020)*(z+0.020))/(0.018*0.018)));
  x*=0.95-0.13*k(0.05,0.7,z/CAR_HL);
  return [x,y,z];
}
/* the abdomen: a full soft drop, creased down the back, folded a little */
const ABD_L=0.30;
function abdAt(X,t,a){
  const R=X.profAt(X.ABD_PROF,t)*0.124, mid=X.sstep(0.05,0.3,t)*(1-X.sstep(0.8,0.98,t));
  const r=R+mid*(0.0045*Math.sin(a*2+t*7+0.6)*Math.sin(t*8+1.3)-0.004*Math.exp(-(a*a)/(0.2*0.2)));
  const y=Math.cos(a)*r;
  return [Math.sin(a)*r, y<0? y*0.86 : y*0.98, -t*ABD_L];
}
function buildHatch(X){
  _s=2024;
  const out=new X.PartAcc(); out.SI=[]; out.SW=[];
  const at=(x,y,z)=>new THREE.Matrix4().makeTranslation(x,y,z), one=b=>()=>[b,b,0];
  const V=(x,y,z)=>new THREE.Vector3(x,y,z), d=V(), p=V();
  /* ---- prosoma */
  let acc=new X.PartAcc();
  /* her two rows, set wider down the face and large for the head, as an infant's are */
  const E=[[0.020,0.80,0.0105],[0.046,1.22,0.0085],[0.058,0.37,0.0150],[0.120,0.86,0.0110]], eyes=[];
  for(const[t,a,r]of E) for(const s of[-1,1]){ const c=cephAt(X,t,s*a), n=X.surfNormal((q,b)=>cephAt(X,q,b),t,s*a,0.004,0.02); eyes.push({c:V(...c),n,r}); }
  const eyeD=q=>{ let m=9; for(const e of eyes) m=Math.min(m,Math.hypot(q[0]-e.c.x,q[1]-e.c.y,q[2]-e.c.z)/e.r); return m; };
  const CT=[0,0.02,0.05,0.09,0.14,0.2,0.28,0.38,0.50,0.63,0.77,0.89,0.96,1], NU=18;
  const cAt=(u,j)=>cephAt(X,CT[j],(u-0.5)*TAU);
  acc.skin(NU,CT.length-1,cAt,{poles:true, tuAt:j=>5*Math.max(0.1,X.profAt(X.CAR_PROF,CT[j])), tv:j=>CT[j]*2, vAt:j=>1-CT[j],
    len:()=>0.0055, tone:(u,j)=>{ const q=cAt(u,j); return lerp(0.16,1,X.sstep(0.9,1.9,eyeD(q)))*(q[1]<0? 0.72:1); },
    cover:(u,j)=>{ const q=cAt(u,j); return 0.80*X.sstep(1.2,2.2,eyeD(q))*(q[1]<-0.01? 0.5:1); }});
  const f=(q,b)=>cephAt(X,q,b);
  const grow=(n,t0,t1,a0,a1,l0,l1,aim)=>{ for(let i=0;i<n;i++){ const t=sr(t0,t1), a=sr(a0,a1)*(srnd()<0.5?-1:1), q=f(t,a);
    if(eyeD(q)<1.25) continue; const m=X.surfNormal(f,t,a,0.004,0.02); aim(d,m); acc.hair(p.set(...q),d.normalize(),sr(l0,l1),0.0009,0.6,1.3,m,[a/TAU+0.5,1-t]); } };
  grow(34,0.18,0.95,0,1.7,0.014,0.030,(e,m)=>e.set(m.x*0.8,m.y*0.8,m.z*0.4-0.7));
  grow(24,0.03,0.22,0,1.1,0.014,0.034,(e,m)=>e.set(m.x*0.7,m.y*0.7+0.35,m.z*0.5+0.4));     // the brow
  pour(out,acc,at(0,BODY_Y,CAR_CZ),{s:SKIN.car,bind:one(B_BODY)});
  /* the lenses: only the dome that stands clear of the skin */
  const Y=V(0,1,0);
  for(const e of eyes){
    acc=new X.PartAcc(); const g=new THREE.SphereGeometry(e.r,8,3,0,TAU,0,Math.PI*0.56);
    acc.add(g,new THREE.Matrix4().compose(e.c.clone().addScaledVector(e.n,-e.r*0.12),new THREE.Quaternion().setFromUnitVectors(Y,e.n),V(1,0.85,1)),0.05); g.dispose();
    pour(out,acc,at(0,BODY_Y,CAR_CZ),{flag:LENS,bind:one(B_BODY)});
  }
  /* the sternum closes the underside between the hips */
  acc=new X.PartAcc();
  acc.skin(8,4,(u,j)=>{ const a=(u-0.5)*TAU, q=j/4*Math.PI, r=Math.max(Math.sin(q),0.002); return [Math.sin(a)*r*0.052,Math.cos(a)*r*0.020,Math.cos(q)*0.070]; },
    {poles:true, vAt:j=>0.3+j*0.05, tone:()=>0.62});
  pour(out,acc,at(0,HIP_Y-0.016,CAR_CZ),{bind:one(B_BODY)});
  /* ---- abdomen, its fur and its long pale-rooted guard hairs */
  acc=new X.PartAcc();
  const AT=[0,0.015,0.045,0.1,0.18,0.28,0.40,0.53,0.66,0.78,0.88,0.95,0.985,1];
  acc.skin(18,AT.length-1,(u,j)=>abdAt(X,AT[j],(u-0.5)*TAU),{poles:true, tuAt:j=>7, tv:j=>AT[j]*3, vAt:j=>1-AT[j],
    len:j=>lerp(0.006,0.0105,X.sstep(0,0.35,AT[j])), tone:(u)=>1-0.25*X.sstep(0.3,0.5,Math.abs(u-0.5)),
    cover:(u,j)=>0.85-0.4*X.sstep(0.3,0.46,Math.abs(u-0.5))});
  const fa=(q,b)=>abdAt(X,q,b);
  for(let i=0;i<84;i++){ const t=sr(0.04,0.96), a=sr(-2.2,2.2), q=fa(t,a), m=X.surfNormal(fa,t,a,0.004,0.02), up=srnd()<0.35? 1.5:0.7;
    d.set(m.x*up,m.y*up,m.z*up-0.8).normalize(); acc.hair(p.set(...q),d,sr(0.016,0.042),0.0010,0.7,1.5,m,[a/TAU+0.5,1-t]); }
  for(const s of[-1,1]) X.tube(acc,V(s*0.012,-0.012,-ABD_L*0.95),V(s*0.35,0.1,-1),0.030,0.0085,0.003,0.5,6);
  pour(out,acc,at(0,BODY_Y+0.030,-0.018),{s:SKIN.abd,bind:one(B_ABD)});
  /* ---- the jaws: two swollen basal segments hung under the eyes, a fang
     folded in across the end of each */
  [-1,1].forEach((s,i)=>{
    acc=new X.PartAcc(); const L=0.062, prof=[[0,0.001],[0.06,0.012],[0.25,0.0205],[0.5,0.0205],[0.78,0.0145],[0.94,0.009],[1,0.001]];
    acc.skin(8,prof.length-1,(u,j)=>{ const a=(u-0.5)*TAU, r=prof[j][1]; let x=Math.sin(a)*r*0.9, z=Math.cos(a)*r; if(x*s>0) x*=0.75; return [x,prof[j][0]*L,z]; },
      {poles:true, tu:1, tv:j=>prof[j][0]*0.5, vAt:j=>1-prof[j][0]*0.4, len:()=>0.004, tone:(u,j)=>0.86-0.45*X.sstep(0.45,1,prof[j][0]), cover:(u,j)=>0.5*(1-X.sstep(0.6,0.9,prof[j][0]))});
    for(let q=0;q<18;q++){ const t=sr(0.05,0.85), a=sr(-1.9,1.9), r=X.profAt(prof,t); p.set(Math.sin(a)*r*0.85,t*L,Math.cos(a)*r*0.95); const m=V(Math.sin(a),0,Math.cos(a));
      d.set(m.x*0.7,sr(0.5,1),m.z*0.7).normalize(); acc.hair(p,d,sr(0.010,0.024),0.0009,0.6,1.3,m,[a/TAU+0.5,1-t*0.4]); }
    const M=jawFrame(s); pour(out,acc,M,{bind:one(B_JAW+i)});
    acc=new X.PartAcc(); let x=-s*0.004, y=L*0.92, a=1.05; const pts=[];
    for(let q=0;q<=4;q++){ pts.push([x,y,lerp(0.0062,0.0005,Math.pow(q/4,0.8))]); x+=s*Math.cos(a)*0.0093; y+=Math.sin(a)*0.0093; a-=0.54; }
    acc.skin(5,4,(u,j)=>{ const [X0,Y0,r]=pts[j]; return [X0+Math.sin(u*TAU)*r,Y0,0.004+j*0.0012+Math.cos(u*TAU)*r]; },{tone:(u,j)=>lerp(0.10,0.34,j/4)});
    pour(out,acc,M,{flag:HORN,bind:one(B_JAW+i)});
  });
  /* ---- the palps and the legs: her swept limb, one tube through every joint */
  const limb=(J,rad,o)=>{
    const S=X.limbPath(J,0.0085).filter((q,i,a)=>i===0||i===a.length-1||Math.min(q.m,q.left)<0.0075||i%o.skip===0), A=new X.PartAcc(), R=[],C=[],D=[],Ln=[];
    const n=J.length-2;
    for(const q of S){ const [r0,r1,bul]=rad[q.seg], dj=Math.min(q.m,q.left), jn=q.seg>0||q.m>0.02? Math.exp(-(dj*dj)/(0.0055*0.0055)) : 0;
      R.push(lerp(r0,r1,q.t)*(1+bul*Math.sin(Math.PI*Math.pow(q.t,0.75)))*(1-0.10*jn)*(q.seg===n? 1-0.6*X.sstep(0.8,1,q.t):1));
      /* the dark comes in at the far end of every segment, and in the feet */
      C.push(lerp(1.15,0.62,q.seg/n)-0.55*X.sstep(0.5,0.92,q.t)+(0.22-0.45*q.seg/n)*jn); D.push(o.cover*(1-0.8*jn)); Ln.push(o.coat*lerp(1,0.6,q.seg/n)); }
    const arc=X.limbSkin(A,S,R,C,D,Ln,o.sides,o.tu), len=arc[arc.length-1];
    const hairs=(n,t0,t1,th,lie,l,r,c0)=>{ for(let i=0;i<n;i++){ const k=Math.min(S.length-1,Math.round(sr(t0,t1)*(S.length-1))), a=th(), {p,T,rad}=X.limbSite(S,k,a,R[k]), e=sr(lie[0],lie[1]);
      d.copy(T).multiplyScalar(Math.cos(e)).addScaledVector(rad,Math.sin(e)); A.hair(p,d,sr(l[0],l[1]),r,c0,c0*1.6,rad,[((a/TAU)%1+1)%1,arc[k]/1.5]); } };
    return {A,S,arc,len,hairs};
  };
  [-1,1].forEach((s,i)=>{
    const J=[V2(-0.018,0),V2(0.022,0.004),V2(0.064,0.026),V2(0.086,0.012),V2(0.116,-0.040),V2(0.128,-0.076)];
    const L=limb(J,[[0.0030,0.0080,0.5],[0.0078,0.0070,0.2],[0.0070,0.0066,0.1],[0.0062,0.0066,0.1],[0.0076,0.0040,0.2]],{sides:6,skip:6,cover:0.8,coat:0.0042,tu:0.1});
    L.hairs(16,0.2,1,()=>sr(0,TAU),[0.4,1.1],[0.010,0.024],0.0009,0.55);
    pour(out,L.A,palpFrame(s),{flip:true,vk:1.5/L.len,kf:10,bind:one(B_PALP+i)});
  });
  const rest=[];
  for(let side=0;side<2;side++) for(let i=0;i<4;i++){
    const R=ROWS[i], k=R.k, sg=side===0?1:-1, b=B_LEG+rest.length*2;
    const kx=Math.cos(FEM_A)*FEM_L*k, ky=Math.sin(FEM_A)*FEM_L*k, fx=FOOT_R*k, fy=-HIP_Y+0.003;
    /* knee to claw: the patella's turn, a bowed shin, the long metatarsus, the foot set down flat */
    const sx=fx-kx, sy=fy-ky, L=Math.hypot(sx,sy), nx=-sy/L, ny=sx/L, on=(t,o)=>V2(kx+sx*t+nx*o,ky+sy*t+ny*o);
    const J=[V2(-0.030,0.002),V2(0.026*k,0.018*k),V2(kx,ky),on(0.085,0.014*k),on(0.50,0.021*k),on(0.88,0.006*k),V2(fx,fy)];
    const Lm=limb(J,[[0.0050,0.0135,0.60],[0.0116,0.0090,0.42],[0.0100,0.0092,0.12],[0.0080,0.0062,0.36],[0.0058,0.0040,0.12],[0.0040,0.0028,0.16]],{sides:6,skip:9,cover:0.80,coat:0.0058,tu:0.1});
    Lm.hairs(26,0.16,0.97,()=>sr(0,TAU),[0.35,0.9],[0.016,0.036],0.0008,0.6);
    Lm.hairs(12,0.40,0.92,()=>sr(0,TAU),[0.9,1.35],[0.018,0.040],0.0007,0.6);
    Lm.hairs(4,0.45,0.85,()=>Math.PI+sr(-0.9,0.9),[0.5,0.8],[0.022,0.034],0.0013,0.35);
    Lm.hairs(6,0.93,1,()=>Math.PI+sr(-1.3,1.3),[0.6,1.2],[0.007,0.013],0.0009,0.35);
    const T=V(0,1,0); for(const s of[-1,1]) Lm.A.hair(p.set(fx-0.003,fy+0.003,s*0.002),d.set(0.8,-0.35,s*0.45).normalize(),0.012,0.0014,0.12,0.12,T);
    /* the knee's bend is spread over a little of its arc, or the tube folds flat on the inside */
    const M=new THREE.Matrix4().makeRotationY(-(side===0? R.phi : Math.PI-R.phi)); M.setPosition(sg*R.x,HIP_Y,R.z);
    const P=Lm.A.P, ux=sx/L, uy=sy/L;
    pour(out,Lm.A,M,{flip:true,vk:1.5/Lm.len,kf:10,bind:q=>[b,b+1,X.sstep(-0.013,0.013,((P[q*3]-kx)*(ux+Math.cos(FEM_A))+(P[q*3+1]-ky)*(uy+Math.sin(FEM_A)))*0.6)]});
    const Lf=FEM_L*k, Lt=L, a0=FEM_A, b0=Math.atan2(sy,sx), phi=side===0? R.phi : Math.PI-R.phi;
    /* tetrapods, and the pairs a hair out of step with each other */
    rest.push({x:sg*R.x,z:R.z,phi,k,row:i,sg,Lf,Lt,a0,b0,kx,ky,
      fx:sg*R.x+Math.cos(phi)*fx, fz:R.z+Math.sin(phi)*fx, off:((i%2===0)===(side===0)?0:0.5)+i*0.045});
  }
  const geo=out.geometry();
  geo.setAttribute("skinIndex",new THREE.Uint16BufferAttribute(out.SI,4));
  geo.setAttribute("skinWeight",new THREE.Float32BufferAttribute(out.SW,4));
  geo.boundingSphere=new THREE.Sphere(new THREE.Vector3(0,0.17,0.02),0.62);     // every pose, legs thrown out included
  return {geo:markShared(geo),legs:rest};
}
const V2=(x,y)=>new THREE.Vector2(x,y);
/* where the mouthparts hang, shared by the geometry and its bones */
const jawFrame=s=>{ const y=new THREE.Vector3(s*0.10,-1,0.50).normalize(), x=new THREE.Vector3(1,0,0).addScaledVector(y,-y.x).normalize(), z=new THREE.Vector3().crossVectors(x,y).negate();
  /* +y down the jaw, +z out of its face */
  const X0=new THREE.Vector3().crossVectors(y,z);
  return new THREE.Matrix4().makeBasis(X0,y,z).setPosition(s*0.0185,BODY_Y+0.004,CAR_CZ+CAR_HL-0.016); };
const palpFrame=s=>new THREE.Matrix4().makeRotationY(Math.atan2(-Math.cos(0.42),s*Math.sin(0.42))).setPosition(s*0.042,BODY_Y-0.016,CAR_CZ+0.070);

/* her pelt program, on bones, with two things of its own: lenses that are
   glass and throw the light back at whoever holds it, and skin thin enough
   that a limb's edge lights up from inside */
const SKIN_SHADER=(PELT,bones)=>sh=>{
  PELT(sh);
  sh.uniforms.uShine=SHINE; sh.uniforms.uBones=bones;
  /* the bones go up as uniforms: three's float texture of them, rewritten for
     every animal every frame, cost more than drawing the animal */
  sh.vertexShader=sh.vertexShader.replace("#include <skinning_pars_vertex>",`uniform mat4 bindMatrix, bindMatrixInverse, uBones[${B_N}];
mat4 getBoneMatrix(const in float i){ return uBones[int(i)]; }`);
  sh.fragmentShader=sh.fragmentShader
    /* down, not fur: near the skin's own tone, where hers is black over black */
    .replace("mix(1.0-0.62*vPelt.w,mix(0.16,1.5,high)*(0.35+1.35*strand.g),isShell)","mix(1.0-0.45*vPelt.w,mix(0.42,1.30,high)*(0.55+0.80*strand.g),isShell)")
    .replace("uniform sampler2D uFur;","uniform sampler2D uFur;\nuniform vec3 uShine;")
    .replace("#include <emissivemap_fragment>",`#include <emissivemap_fragment>
  float lens=step(vPelt.z,-1.5)*step(-2.5,vPelt.z), facing=max(dot(normal,normalize(vViewPosition)),0.0);
  totalEmissiveRadiance+=uShine*(lens*pow(facing,6.0));`)
    .replace("#include <lights_phong_fragment>",`#include <lights_phong_fragment>
  material.specularStrength=mix(material.specularStrength,1.0,lens);
  material.specularShininess=mix(material.specularShininess,150.0,lens);
  material.specularColor=mix(material.specularColor,vec3(0.85),lens);`);
};
const SHINE={value:new THREE.Color(0x3a1408)};
let KIT=null;
const hatchKit=()=>KIT||(KIT=buildHatch(HER));
/* one a hatchling, all on one program: a material is where its bones travel */
function hatchMat(bones){
  const mat=new THREE.MeshPhongMaterial({map:texHatch, vertexColors:true, specular:0x1c1d1f, shininess:30, skinning:true});
  mat.color.setRGB(1.38,1.50,1.62);          // cool of bone: the lantern's orange over a warm pale skin is brass
  mat.extensions={derivatives:true};
  mat.onBeforeCompile=SKIN_SHADER(HER.PELT,bones);
  return mat;
}
function makeHatchMesh(){
  const K=hatchKit(), g=new THREE.Group(), bones=[], pose={value:null};
  const bone=(par,x,y,z)=>{ const b=new THREE.Bone(); b.position.set(x,y,z); par.add(b); bones.push(b); return b; };
  const body=bone(g,0,BODY_Y,0), abd=bone(body,0,0.030,-0.018);
  const q=new THREE.Matrix4(), un=new THREE.Vector3(), jaws=[], palps=[];
  for(const [list,frame] of[[jaws,jawFrame],[palps,palpFrame]]) for(const s of[-1,1]){
    const b=bone(body,0,0,0); q.copy(frame(s)); q.decompose(b.position,b.quaternion,un); b.position.y-=BODY_Y;
    list.push({b,s,q0:b.quaternion.clone()}); }
  const legs=K.legs.map(R=>{ const hip=bone(body,R.x,HIP_Y-BODY_Y,R.z); hip.rotation.y=-R.phi; const knee=bone(hip,R.kx,R.ky,0); return {R,hip,knee}; });
  const mesh=new THREE.SkinnedMesh(K.geo,hatchMat(pose));
  g.add(mesh); g.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  pose.value=mesh.skeleton.boneMatrices;
  mesh.onBeforeRender=()=>{ pose.value=mesh.skeleton.boneMatrices; };      // three swaps the array on the first draw
  g.userData={legs,body,abd,jaws,palps,animated:true,
    P:{on:false,x:0,z:0,vx:0,vz:0,yaw:0,ph:0,amp:0,low:0,beg:0,cringe:0,flinch:0,lit:false,stun:0,feet:legs.map(()=>({x:0,z:0,ox:0,oz:0,air:false})),up:new THREE.Vector3(0,1,0)}};
  return g;
}

export function makeHatchlings(){
  HATCH.length=0;
  /* one per brood + a tunnel wanderer or two */
  const homes=CAVE.broods.map(b=>({x:b.center.x, z:b.center.z}));
  for(let i=0;i<2;i++){
    const c=CAVE.reachList[Math.floor(Math.random()*CAVE.reachList.length)];
    const p=cellToWorld3(c.cx,c.cy);
    homes.push({x:p.x, z:p.z});
  }
  for(const home of homes){
    const mesh=makeHatchMesh();
    /* spawn a little off the exact nest so a burn never strands it in fire */
    const a=Math.random()*Math.PI*2;
    const pos=new THREE.Vector3(home.x+Math.cos(a)*2.2, 0, home.z+Math.sin(a)*2.2);
    if(cellAt3(pos.x,pos.z)===1||cellAt3(pos.x,pos.z)===5){ pos.set(home.x,0,home.z); }
    mesh.position.copy(pos);
    scene.add(mesh);
    HATCH.push({
      pos, home, mesh,
      state:"lurk",                    // lurk | approach | trail | stun | flee
      wanderT:0, tgt:null, anim:Math.random()*7,
      faceAng:Math.random()*7, catchCD:0, stunT:0,
      burnT:0, lostT:0, vx:0, vz:0, side:1, bear:0, seekT:0, stuckT:0,
      stepAcc:0, stepNext:rand(1.3,2.4), tapCD:0, screech:null,
    });
  }
}
/* is one of them at your heels, screaming? (the matriarch asks) */
export const anyTrailing=()=>HATCH.some(h=>h.state==="trail");

/* ---- at your heels ----
   The numbers are read against player.js: a walk is 4.6 m/s and a sprint 8,
   so TRAIL_V keeps up with everything but a sprint, and a full bar of
   stamina (3.3s) is just enough to open the gap and hold it. */
const TRAIL_V=5.8, LOSE_D=4.5, LOSE_T=1, BURN_T=1.1, CATCH_CD=16, KEEP_R=0.36;
const you={x:0,z:0,vx:0,vz:0,spd:0,still:0,on:false};
function watchYou(dt){
  let vx=(STATE.pos.x-you.x)/(dt||1), vz=(STATE.pos.z-you.z)/(dt||1);
  if(!you.on||Math.hypot(vx,vz)>16){ vx=vz=0; you.vx=you.vz=0; you.on=true; }   // a respawn is not a sprint
  you.x=STATE.pos.x; you.z=STATE.pos.z;
  const k=ease(dt,12); you.vx+=(vx-you.vx)*k; you.vz+=(vz-you.vz)*k;
  you.spd=Math.hypot(you.vx,you.vz);
  you.still=you.spd<0.5? you.still+dt : 0;
}
/* its loop comes from where it is, not from the middle of your head: the
   screech is built onto a pan and a gain of its own in place of the bus */
function startScream(h){
  if(!AU.ctx) return startLatchScreech();
  const C=AU.ctx, bus=AU.sfx, g=C.createGain(), p=C.createStereoPanner? C.createStereoPanner():null;
  let s;
  AU.sfx=g; try{ s=startLatchScreech(); } finally { AU.sfx=bus; }
  if(p){ g.connect(p); p.connect(bus); } else g.connect(bus);
  return { stop:s.stop, set(d){
    const t=C.currentTime;
    g.gain.setTargetAtTime(1/(1+Math.max(0,d-0.8)*0.35),t,0.06);
    if(p) p.pan.setTargetAtTime(panTo(h.pos.x,h.pos.z)*clamp(d/1.2,0,0.8),t,0.06);
  } };
}
function letGo(h,state){
  h.state=state; h.catchCD=CATCH_CD;
  if(h.screech){ h.screech.stop(); h.screech=null; }
}
/* the drop, which the player's own collision lets you walk into */
function keepOffDrop(p,r){
  const c=worldToCell3(p.x,p.z);
  for(let y=c.cy-1;y<=c.cy+1;y++) for(let x=c.cx-1;x<=c.cx+1;x++){
    const w=cellToWorld3(x,y); if(cellAt3(w.x,w.z)!==5) continue;
    const ax=p.x-w.x, az=p.z-w.z, R=CELL/2+r;
    if(Math.abs(ax)<R&&Math.abs(az)<R){ if(Math.abs(ax)>Math.abs(az)) p.x=w.x+Math.sign(ax)*R; else p.z=w.z+Math.sign(az)*R; }
  }
  return p;
}
/* Where it wants to be is a bearing round you: behind and to one side while
   you walk, in front of your feet once you have stood a moment. It gets there
   by going round you, never through, with its face to you all the way.
   Returns the ground it covered. */
function hatchTrail(h,dt,lit){
  const px=STATE.pos.x, pz=STATE.pos.z, rx=h.pos.x-px, rz=h.pos.z-pz, d=Math.hypot(rx,rz)||1e-3, a=Math.atan2(rx,rz), t=h.anim;
  const view=STATE.yaw+Math.PI;
  if(you.spd>0.8){
    const back=Math.atan2(-you.vx,-you.vz), off=wrapA(a-back);
    if(Math.abs(off)<1.2&&Math.abs(off)>0.15) h.side=Math.sign(off);     // whichever heel it is already at
    h.bear=back+h.side*(0.55+0.22*Math.sin(t*1.3)); h.seekT=0;
  } else if(you.still>0.5){
    /* and it comes round again if you turn away from it */
    h.seekT=h.seekT<0||Math.abs(wrapA(h.bear-view))>0.7? h.seekT+dt : 0;
    if(h.seekT>0.35){ h.bear=view+h.side*0.22; h.seekT=0; }
  }
  const stand=you.still>0.5, R=(stand? 0.70 : 0.54+0.09*Math.sin(t*1.9+1))+(lit? 0.22:0);
  const swing=wrapA(h.bear-a), lead=Math.abs(swing)>1.6&&!stand? 1.4 : 0.7;      // walked at, it gets out from under you
  const ga=d<1.4? a+clamp(swing,-lead,lead) : h.bear;
  const gx=px+Math.sin(ga)*R-h.pos.x, gz=pz+Math.cos(ga)*R-h.pos.z;
  /* a standing animal does not shuffle after a hand's breadth */
  const idle=stand&&Math.hypot(gx,gz)<0.07;
  let wx=idle? 0 : you.vx+gx*7, wz=idle? 0 : you.vz+gz*7;
  const near=clamp((0.42-d)/0.2,0,1);                                    // about to be trodden on
  wx+=rx/d*near*5; wz+=rz/d*near*5;
  const top=TRAIL_V*(cellAt3(h.pos.x,h.pos.z)===3? 0.8:1), w=Math.hypot(wx,wz), lim=stand&&!near? 2.6 : top;
  if(w>lim){ wx*=lim/w; wz*=lim/w; }
  const k=ease(dt,11+24*near); h.vx+=(wx-h.vx)*k; h.vz+=(wz-h.vz)*k;
  const p=keepOffDrop(caveCollide(h.pos.x+h.vx*dt,h.pos.z+h.vz*dt,KEEP_R,true),KEEP_R);
  let mx=p.x-h.pos.x, mz=p.z-h.pos.z; const m=Math.hypot(mx,mz), cap=top*dt;
  if(m>cap){ mx*=cap/m; mz*=cap/m; }                                    // pushed or not, it walks there
  if(hatchBlocked(...cellOf(h.pos.x+mx,h.pos.z+mz))&&!hatchBlocked(...cellOf(h.pos.x,h.pos.z))) mx=mz=0;
  h.pos.x+=mx; h.pos.z+=mz;
  if(dt>0){ h.vx=mx/dt; h.vz=mz/dt; }
  /* rock in the way round: it stays where it got to for a while */
  h.stuckT=stand&&!idle&&m<0.2*dt? h.stuckT+dt : 0;
  if(h.stuckT>0.5){ h.bear=a; h.seekT=-3; h.stuckT=0; }
  if(d>0.2) h.faceAng=Math.atan2(px-h.pos.x,pz-h.pos.z);
  return Math.hypot(mx,mz);
}
const cellOf=(x,z)=>{ const c=worldToCell3(x,z); return [c.cx,c.cy]; };

/* try to move; slide along blocked cells. Returns the distance ACTUALLY
   covered — a hatchling wedged against rock has not taken a step, and the
   skitter scheduler must not think it has. */
function hatchMove(h,dx,dz,dt,spd){
  const l=Math.hypot(dx,dz)||1;
  const x0=h.pos.x, z0=h.pos.z;
  const nx=x0+dx/l*spd*dt, nz=z0+dz/l*spd*dt;
  const c=worldToCell3(nx,nz);
  if(!hatchBlocked(c.cx,c.cy)){ h.pos.x=nx; h.pos.z=nz; }
  else {
    const cx=worldToCell3(nx,h.pos.z), cz=worldToCell3(h.pos.x,nz);
    if(!hatchBlocked(cx.cx,cx.cy)) h.pos.x=nx;
    else if(!hatchBlocked(cz.cx,cz.cy)) h.pos.z=nz;
  }
  if(Math.abs(dx)>1e-4||Math.abs(dz)>1e-4) h.faceAng=Math.atan2(dx,dz);
  return Math.hypot(h.pos.x-x0, h.pos.z-z0);
}
/* ---- how one carries itself ----
   Nothing here decides anything: it reads where the state machine put the
   animal and works out what its body is doing about it. Feet are planted —
   the gait is clocked by ground covered, a foot that is down keeps the spot
   of floor it came down on, and each leg is solved to its foot — and the
   knee is always the upper of the two answers, so no pose can turn a leg
   over. */
const _qa=new THREE.Quaternion(), _qb=new THREE.Quaternion(), _qi=new THREE.Quaternion(), _e=new THREE.Euler(),
      _f=new THREE.Vector3(), _u=new THREE.Vector3(), _Y=new THREE.Vector3(0,1,0);
const wrapA=a=>Math.atan2(Math.sin(a),Math.cos(a));
const ease=(dt,k)=>1-Math.exp(-dt*k);
/* the foot at (x,y,z) in the animal's own frame, whatever the body is doing */
function setFoot(u,leg,x,y,z){
  const R=leg.R, b=u.body;
  _f.set(x,y,z).sub(b.position).applyQuaternion(_qi);
  const hx=_f.x-R.x, hy=_f.y-(HIP_Y-BODY_Y), hz=_f.z-R.z;
  const r=Math.hypot(hx,hz), D=clamp(Math.hypot(r,hy),Math.abs(R.Lt-R.Lf)+0.004,R.Lt+R.Lf-0.002);
  const a=Math.atan2(hy,r)+Math.acos(clamp((R.Lf*R.Lf+D*D-R.Lt*R.Lt)/(2*R.Lf*D),-1,1)), e=Math.atan2(hy,r);
  const s=Math.atan2(Math.sin(e)*D-R.Lf*Math.sin(a), Math.cos(e)*D-R.Lf*Math.cos(a));
  leg.hip.rotation.set(0,-Math.atan2(hz,hx),a-R.a0);
  leg.knee.rotation.z=wrapA(s-R.b0-(a-R.a0));
}
function poseHatch(h,dt,beamed){
  const u=h.mesh.userData, P=u.P, trailing=h.state==="trail", stunned=h.state==="stun";
  const t=h.anim;
  let dx=h.pos.x-P.x, dz=h.pos.z-P.z; P.x=h.pos.x; P.z=h.pos.z;
  if(!P.on||Math.hypot(dx,dz)>0.8){ dx=dz=0; if(!P.on) P.yaw=h.faceAng; P.on=true; for(const f of P.feet) f.x=1e9; }
  const go=ease(dt,14);
  if(dt>0){ P.vx+=(dx/dt-P.vx)*go; P.vz+=(dz/dt-P.vz)*go; }
  const v=stunned? 0 : Math.hypot(P.vx,P.vz);
  /* caught in the light: it throws up its front legs and backs off looking at
     you, and only then turns and runs */
  if(beamed&&!P.lit&&P.flinch<0.1) P.flinch=1;
  P.lit=beamed; P.flinch=Math.max(0,P.flinch-dt/0.75);
  const fl=P.flinch*P.flinch*(3-2*P.flinch);
  const want=P.flinch>0.3? Math.atan2(STATE.pos.x-h.pos.x,STATE.pos.z-h.pos.z) : h.faceAng;
  const turn=clamp(wrapA(want-P.yaw)*ease(dt,16),-13*dt,13*dt); P.yaw+=turn;
  const hunt=h.state==="approach";
  P.low+=((hunt||beamed?1:0)-P.low)*ease(dt,6);
  /* stood at your feet it rears a little to look up at you; in the lamp it cringes */
  const beg=trailing&&v<0.9? 1:0, burn=trailing? clamp(h.burnT/BURN_T,0,1) : 0;
  P.beg+=(beg-P.beg)*ease(dt,beg?5:14); P.cringe+=(burn-P.cringe)*ease(dt,14);
  const spin=dt>0? turn/dt : 0;
  P.amp+=(clamp(v/0.25+Math.abs(spin)*0.5,0,1)-P.amp)*ease(dt,12);
  const cyc=0.27+0.055*v, rate=v/cyc+Math.abs(spin)*0.9; P.ph=(P.ph+Math.hypot(dx,dz)/cyc+Math.abs(turn)*0.9)%1;

  let pitch=0, roll=0, by=BODY_Y, curl=0;
  const breath=Math.sin(t*2.3), cr=P.cringe, rear=P.beg*(1-cr);
  const y=floorYAt(h.pos.x,h.pos.z), q=0.24;
  _u.set(floorYAt(h.pos.x-q,h.pos.z)-floorYAt(h.pos.x+q,h.pos.z),2*q,floorYAt(h.pos.x,h.pos.z-q)-floorYAt(h.pos.x,h.pos.z+q)).normalize();
  P.up.lerp(_u,ease(dt,10)).normalize();
  h.mesh.position.set(h.pos.x,y,h.pos.z);
  h.mesh.quaternion.setFromUnitVectors(_Y,P.up).multiply(_qa.setFromAxisAngle(_Y,P.yaw));
  if(stunned){
    /* it throws itself over: down on its back, legs folded in over it and
       twitching, and up again just before it bolts */
    P.stun+=dt; const on=clamp(P.stun/0.32,0,1), over=on*on*(3-2*on)*clamp(h.stunT/0.45,0,1);
    curl=over; roll=Math.PI*over;
    by=lerp(BODY_Y,0.150,over)+0.07*Math.sin(Math.PI*over);      // its back on the rock, not under it
  } else {
    P.stun=0;
    const b2=Math.sin(P.ph*TAU*2);
    by=BODY_Y+0.007*b2*P.amp+0.0025*breath-0.030*P.low-0.030*fl+0.012*rear-0.045*cr+0.004*cr*Math.sin(t*41);
    pitch=-0.42*fl+0.05*P.low+0.03*b2*P.amp+0.02*Math.sin(t*1.1)*(1-P.amp)-(0.26+0.05*Math.sin(t*5.3))*rear+0.10*cr;
    roll=0.035*Math.sin(P.ph*TAU)*P.amp+0.05*Math.sin(t*2.9)*rear;
  }
  u.body.position.set(0,by,0);
  u.body.quaternion.setFromEuler(_e.set(pitch,0,roll));
  _qi.copy(u.body.quaternion).invert();

  /* ---- the feet */
  const cs=Math.cos(P.yaw), sn=Math.sin(P.yaw), lx=stunned? 0 : P.vx*cs-P.vz*sn, lz=stunned? 0 : P.vx*sn+P.vz*cs, step=rate>0.01? 0.31/rate*P.amp : 0, tuck=0.17*clamp(v/4.5,0,1);
  for(let i=0;i<8;i++){
    const leg=u.legs[i], R=leg.R, c=(P.ph+R.off)%1;
    let x=lerp(R.fx,R.x,tuck), z=lerp(R.fz,R.z,tuck), y=0;
    if(curl>0){
      const tw=Math.pow(Math.max(0,Math.sin(t*9+i*2.4)),6)*0.05+0.008*Math.sin(t*23+i*3), r=lerp(1,0.36,curl);
      /* rolled over, the frame's own up is under its back: the feet close in above */
      x=lerp(x,-(R.fx*0.34)-R.sg*(0.02+tw),curl); z=lerp(z,R.z+(R.fz-R.z)*r*0.9,curl); y=lerp(0,0.310+tw*0.8,curl);
    } else {
      /* it comes down half a stance ahead of where it rests, allowing for the turn */
      const f=P.feet[i], tx=x+(lx+spin*z)*step, tz=z+(lz-spin*x)*step, gx=P.x+tx*cs+tz*sn, gz=P.z-tx*sn+tz*cs;
      if(Math.abs(f.x-gx)+Math.abs(f.z-gz)>0.9){ f.x=f.ox=P.x+x*cs+z*sn; f.z=f.oz=P.z-x*sn+z*cs; }
      if(c<0.62) f.air=false;
      else {
        if(!f.air){ f.air=true; f.ox=f.x; f.oz=f.z; }
        const q=(c-0.62)/0.38, e=q*q*(3-2*q); f.x=lerp(f.ox,gx,e); f.z=lerp(f.oz,gz,e);
        y=Math.sin(Math.PI*q)*(0.040+0.010*Math.min(v,3))*P.amp;
      }
      x=(f.x-P.x)*cs-(f.z-P.z)*sn; z=(f.x-P.x)*sn+(f.z-P.z)*cs;
      if(R.row===0){
        /* the front pair are its feelers: tapping while it waits, held out ahead when it comes */
        const tap=Math.pow(Math.max(0,Math.sin(t*1.9+(R.sg>0?0:2.2))),4)*(1-P.amp);
        y+=0.050*tap+0.030*P.low*(0.6+0.4*Math.sin(t*8+R.sg)); z+=0.030*tap+0.035*P.low;
      }
      if(rear>0.01&&R.row===0){
        /* feeling up toward your legs, one and then the other */
        const w=Math.sin(t*3.4+(R.sg>0?0:2.6)); x-=x*0.30*rear; z+=(0.030+0.035*w)*rear; y+=(0.105+0.055*w+0.012*Math.sin(t*19+i))*rear;
      }
      if(cr>0.01){ x+=(R.x-x)*0.16*cr; z+=(R.z-z)*0.16*cr; if(R.row===0) y+=(0.10+0.02*Math.sin(t*27+R.sg))*cr; }
      if(fl>0&&R.row<2){ const k=R.row===0? 1:0.35; y+=fl*0.26*k; x-=x*fl*0.12*k; z+=fl*0.03*k; }
    }
    setFoot(u,leg,x,y,z);
  }
  /* ---- the rest of it: the abdomen lags and pulses, the jaws and palps work */
  const work=trailing? 1 : hunt? 0.6 : 0.2;
  u.abd.rotation.set(-0.06-0.05*breath*0.4+0.10*fl+0.04*Math.sin(P.ph*TAU*2+0.9)*P.amp+0.10*cr, clamp(-spin*0.03,-0.25,0.25)+0.05*Math.sin(P.ph*TAU+0.6)*P.amp, 0);
  const sw=1+0.012*breath; u.abd.scale.set(sw,sw,1);
  for(const j of u.jaws){
    const o=work*(0.5+0.5*Math.sin(t*(trailing?6.7:2.4)+j.s*0.8));
    j.b.quaternion.copy(j.q0).multiply(_qb.setFromEuler(_e.set(-0.22*o,0,j.s*-0.16*o)));
  }
  for(const p of u.palps)
    p.b.quaternion.copy(p.q0).multiply(_qb.setFromEuler(_e.set(0,0.12*Math.sin(t*2.1+p.s),0.10+0.16*Math.sin(t*(trailing?7.3:3.1)+p.s*1.6)*(0.4+work)+0.3*fl)));
}
/* one shared gate across the whole brood: six of them tapping independently
   is what turned the skitter bed into a bag of beads */
let tapGate=0;

export function updateHatchlings(dt){
  if(STATE.level!==2||STATE.dead||STATE.won) return;
  const frenzy=STATE.frenzyT>0;
  const px=STATE.pos.x, pz=STATE.pos.z;
  tapGate-=dt;
  watchYou(dt);
  /* A LIT LANTERN IS INVISIBILITY. They are eyeless and photophobic: the
     glow isn't something they see you by, it's something they get away
     from. So while it burns they cannot acquire you at all, and anything
     already coming breaks off and takes itself somewhere else. */
  const lampOn=STATE.lanternOn;
  /* the player's noise, as the small ones hear it */
  let hearR=0;
  if(STATE.cranking) hearR=20;
  else if(STATE.moving){
    const gain=surfaceNoiseGain(px,pz);
    hearR = STATE.crouch? 2.5 : (STATE.sprinting? 14:9)*gain;
  }
  if(frenzy) hearR*=2;
  if(lampOn) hearR=0;
  for(const h of HATCH){
    h.catchCD=Math.max(0,h.catchCD-dt);
    const dx=px-h.pos.x, dz=pz-h.pos.z, d=Math.hypot(dx,dz);
    /* the beam is the sun and they hate it */
    const beamed = h.state!=="trail" && inBeam(h.pos.x,floorYAt(h.pos.x,h.pos.z)+0.25,h.pos.z);
    /* lit up while hunting: break off now, and don't come straight back */
    if(h.state==="approach"&&(beamed||lampOn)){
      h.state="flee";
      h.catchCD=Math.max(h.catchCD,1.5);
    }
    /* fire is a wall */
    let fireDx=0, fireDz=0, inFire=false;
    for(const f of CAVE.fires){
      const fdx=h.pos.x-f.x, fdz=h.pos.z-f.z, fd=Math.hypot(fdx,fdz);
      if(fd<6.5){ inFire=true; fireDx+=fdx/(fd||1); fireDz+=fdz/(fd||1); }
    }
    let movedSpd=0, moved=0;
    /* THE GLOW IS A PLACE THEY WILL NOT BE. While it burns, anything inside
       ~11.5m is walking out of it — recoiling hard inside the beam radius,
       drifting out beyond it — and the state machine is skipped entirely for
       that frame. That last part is the fix: the old code ran the pursuit
       move AND the shove, which summed to a 0.9 m/s creep away and left them
       orbiting the edge of the light with aggro still live. */
    const shy = lampOn && h.state!=="trail" && h.state!=="stun" && d<11.5;
    if(shy){
      const spd = beamed? 4.6:2.6;
      moved=hatchMove(h,-dx,-dz,dt,spd); movedSpd=spd;
      h.state="flee";
      /* NO RECOIL HISS. This used to fire sfxHatchHiss every 0.8–1.6s for
         as long as a hatchling stood in the glow — and that cue is five
         bright 5.2kHz ticks inside 200ms, so a couple of them backing out
         of the lantern was a bag of beads being shaken, at close to full
         volume, continuously. The brood gets two voices and no more: their
         footfalls, and the screech of one that's at your heels. Their reaction to
         the light is something you SEE. */
    }
    else switch(h.state){
      case "lurk":{
        h.wanderT-=dt;
        if(h.wanderT<=0){
          h.wanderT=rand(1.5,4.5);
          const a=Math.random()*Math.PI*2, rr=rand(0,8.5);   // wider chambers, wider rounds
          /* rounds are anchored on the nest — except while the lamp burns,
             when the nest itself may be sitting inside the glow. Anchoring
             there anyway walks it straight back into the light and it ends
             up pacing the keep-out radius, which is the standoff we just
             took out of the pursuit. Wander from where it is instead, and
             never pick a spot in the lit half. */
          const ax=lampOn? h.pos.x:h.home.x, az=lampOn? h.pos.z:h.home.z;
          let tx=ax+Math.cos(a)*rr, tz=az+Math.sin(a)*rr;
          if(lampOn&&Math.hypot(tx-px,tz-pz)<12.5){
            const b=Math.atan2(h.pos.z-pz,h.pos.x-px);
            tx=px+Math.cos(b)*rand(13,17); tz=pz+Math.sin(b)*rand(13,17);
          }
          h.tgt={x:tx, z:tz};
        }
        if(h.tgt){
          const tdx=h.tgt.x-h.pos.x, tdz=h.tgt.z-h.pos.z;
          if(Math.hypot(tdx,tdz)>0.4){ moved=hatchMove(h,tdx,tdz,dt,1.4); movedSpd=1.4; }
        }
        if(d<hearR&&h.catchCD<=0){ h.state="approach"; }
        break;
      }
      case "approach":{
        const spd=(frenzy?4.6:3.3);
        if(d<1.5&&anyTrailing()) h.faceAng=Math.atan2(dx,dz);      // one of them has you: the rest stand off
        else { moved=hatchMove(h,dx,dz,dt,spd); movedSpd=spd; }
        /* lost you: too quiet, too far, or too far from home */
        const leash=frenzy? 999 : 30;
        if((d>hearR+6&&d>7) || Math.hypot(h.pos.x-h.home.x,h.pos.z-h.home.z)>leash){
          h.state="flee";
        }
        if(d<0.7&&h.catchCD<=0&&!anyTrailing()){
          /* it has you */
          h.state="trail"; h.burnT=0; h.lostT=0; h.seekT=0;
          h.vx=dx/(d||1)*spd; h.vz=dz/(d||1)*spd; h.bear=Math.atan2(-dx,-dz);
          h.side=wrapA(h.bear-STATE.yaw-Math.PI)<0? -1:1;
          h.screech=startScream(h);
        }
        break;
      }
      case "trail":{
        /* no leash, and no giving up: the parent hears where you are for as
           long as it is there */
        moved=hatchTrail(h,dt,lampOn); movedSpd=moved/(dt||1);
        spider.lastKnown=STATE.pos.clone();
        const gap=Math.hypot(px-h.pos.x,pz-h.pos.z,STATE.y-floorYAt(h.pos.x,h.pos.z));
        if(h.screech.set) h.screech.set(gap);
        h.burnT=lampOn? h.burnT+dt : Math.max(0,h.burnT-dt*0.5);
        h.lostT=gap>LOSE_D? h.lostT+dt : 0;
        /* the screech cutting out IS the confirmation that you are rid of it */
        if(h.burnT>BURN_T){ letGo(h,"stun"); h.stunT=2.2; }
        else if(inFire||h.lostT>LOSE_T) letGo(h,"flee");
        break;
      }
      case "stun":
        h.stunT-=dt;
        if(h.stunT<=0) h.state="flee";
        break;
      case "flee":{
        const hdx=h.home.x-h.pos.x, hdz=h.home.z-h.pos.z, hd=Math.hypot(hdx,hdz);
        /* clear of the light but the lamp is still burning: DON'T run the
           beeline home — half the nests sit inside the glow, and a
           hatchling sprinting back into it just bounced off the radius
           again. Go idle instead and wander; the shy rule keeps it out. */
        if(lampOn){ h.state="lurk"; h.wanderT=rand(0.6,1.8); h.tgt=null; }
        else if(hd<2.5) h.state="lurk";
        else { moved=hatchMove(h,hdx,hdz,dt,3.6); movedSpd=3.6; }
        if(!lampOn&&frenzy&&d<hearR&&h.catchCD<=0&&hd<8) h.state="approach";
        break;
      }
    }
    /* fire is still a wall even in the dark */
    if(h.state!=="stun"&&inFire){
      moved=Math.max(moved,hatchMove(h,fireDx,fireDz,dt,3.8));
      movedSpd=Math.max(movedSpd,3.8);
    }
    /* ---- render ---- */
    h.anim+=dt;
    poseHatch(h,dt,beamed);
    /* Skitters: at distance, indistinguishable from dripwater — as long as
       they stay SPARSE. This used to accumulate intended speed, so a
       hatchling grinding against rock still "stepped", and it fired every
       0.15s while approaching; six of them at once was a bag of beads
       being shaken. Now it accumulates ground actually covered, over a
       randomized stride, behind a per-hatchling cooldown and one shared
       gate for the whole brood. */
    h.stepAcc+=moved;
    h.tapCD-=dt;
    if(h.stepAcc>=h.stepNext&&h.tapCD<=0&&tapGate<=0&&d<15){
      h.stepAcc=0; h.stepNext=rand(1.3,2.4); tapGate=0.22;
      /* the cooldown scales with range, so a hatchling three metres off in
         the dark still ticks often enough to be a warning while the ones
         across the chamber stay occasional. Flat and frequent is what made
         six of them sound like one bag of beads. */
      h.tapCD=rand(0.35,0.8)*(1+d*0.28);
      sfxHatchTap(Math.pow(clamp(1-d/15,0,1),1.6)*0.5, panTo(h.pos.x,h.pos.z));
    }
  }
}
/* death freezes the update loop, so any loop a hatchling is holding open
   would drone on under the death screen with nothing left to close it */
export function silenceHatchlings(){
  for(const h of HATCH) if(h.screech){ h.screech.stop(); h.screech=null; }
}
export function resetHatchlings(){
  you.on=false;
  for(const h of HATCH){
    if(h.screech){ h.screech.stop(); h.screech=null; }
    h.state="lurk"; h.catchCD=8; h.burnT=0; h.vx=h.vz=0;
    h.pos.set(h.home.x,0,h.home.z);
    h.mesh.position.copy(h.pos);
    h.mesh.rotation.set(0,0,0);
  }
}

/* ---------------- the entity ---------------- */
import { clamp, lerp, angLerp, rand, hash } from "./utils.js";
import { STATE, monster } from "./state.js";
import { scene, markShared } from "./scene.js";
import { W, H, CELL, cellToWorld, worldToCell, isWall, losCells, bfsPath, randomOpenCell, farOpenWorldPoint } from "./map.js";
import { AU, panTo, sfxAlert, sfxStinger, sfxGroan, sfxHeartbeat, sfxKnock, sfxShockwave,
         sfxTeleport } from "./audio.js";
import { makeCanvas } from "./textures.js";
import { ui } from "./ui.js";
import { die } from "./lifecycle.js";

/* one cached puff texture for every steam sprite and fold-poof: rasterizing
   a fresh canvas per sprite (4 per space-fold, every ~7–13s) was a recurring
   allocation + GPU upload for visually identical smoke */
let _smokeTex=null;
function smokeTex(){
  if(!_smokeTex) _smokeTex=markShared(makeCanvas(128,128,(c,w,h)=>{
    c.clearRect(0,0,w,h);
    for(let i=0;i<60;i++){
      const a=Math.random()*Math.PI*2, rr=Math.pow(Math.random(),0.7)*w*0.36;
      const x=w/2+Math.cos(a)*rr, y=h/2+Math.sin(a)*rr;
      const r=8+Math.random()*18;
      const al=(0.16+0.42*(1-rr/(w*0.4)))*(0.7+Math.random()*0.5);
      const gr=c.createRadialGradient(x,y,0.4,x,y,r);
      gr.addColorStop(0,`rgba(4,3,5,${al})`);gr.addColorStop(1,"rgba(4,3,5,0)");
      c.fillStyle=gr;c.beginPath();c.arc(x,y,r,0,7);c.fill();
    }
  }));
  return _smokeTex;
}

/* ================= the body: a man-shape made of black wire =================
   The Lifeform: 3.3m of black cable laid up like muscle over nothing. Wires
   run unbroken from the ribs and the neck over the shoulder to the fingertips;
   the belly is empty but for the spine; the head is wound round a hole; and
   two leads hang out of its back and drag behind it. ONE SkinnedMesh, one
   draw, 32 bones. */
const WIRE_PAL=[0x1b1815,0x211d18,0x161514,0x2a241c,0x141312,0x1e1b18];
const _wt=new THREE.Vector3(), _wo=new THREE.Vector3();
const TAU=Math.PI*2, v3=(x,y,z)=>new THREE.Vector3(x,y,z);
const sstep=(a,b,x)=>{ const t=clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
const LINE_Y=[2.42,1.57,0.62,-0.33], LINE_END=-1.18;

/* bind pose, model space, facing +z. Every rotation the pose writes is
   relative to this, so the bind pose IS the rest silhouette. */
function wireBones(){
  const B={}, list=[];
  const mk=(name,parent,x,y,z)=>{
    const b=new THREE.Bone(); b.name=name;
    b.userData.wp=new THREE.Vector3(x,y,z);
    if(parent){ B[parent].add(b); b.position.set(x,y,z).sub(B[parent].userData.wp); }
    else b.position.set(x,y,z);
    b.userData.i=list.length; B[name]=b; list.push(b);
  };
  mk("hips",null,0,1.62,0);
  mk("spine","hips",0,1.72,-0.03);
  mk("chest","spine",0,2.08,-0.05);
  mk("neck","chest",0,2.74,-0.01);
  mk("head","neck",0,2.96,0.05);
  mk("maw","head",0,3.09,0.17);              // scaled, never turned: it dilates the hole
  for(const [s,k] of [[1,"L"],[-1,"R"]]){
    mk("clav"+k,"chest",s*0.05,2.64,0);
    mk("upper"+k,"clav"+k,s*0.29,2.70,0);
    mk("fore"+k,"upper"+k,s*0.35,1.78,0);
    mk("hand"+k,"fore"+k,s*0.37,0.87,0.02);
    mk("fing"+k,"hand"+k,s*0.375,0.68,0.02);
    mk("tip"+k,"fing"+k,s*0.39,0.42,0.03);
    mk("thigh"+k,"hips",s*0.13,1.56,0);
    mk("shin"+k,"thigh"+k,s*0.14,0.84,0.02);
    mk("foot"+k,"shin"+k,s*0.14,0.10,0);
    for(let i=0;i<4;i++) mk("line"+k+i, i?"line"+k+(i-1):"chest", s*0.05,LINE_Y[i],-0.13);
  }
  return {B,list};
}

/* every wire goes through here: a polyline of {p,r,b0,b1,w,a,g} becomes an
   S-sided parallel-transport tube. a is its writhe, g how exposed it is
   (0 buried … 1 on the outside), which is all the shadowing the body has. */
class WireAcc{
  constructor(){ this.P=[]; this.N=[]; this.C=[]; this.SI=[]; this.SW=[]; this.WR=[]; this.PH=[]; this.LY=[]; this.I=[]; this.I0=[]; this.n=0; }
  strand(pts,o={}){
    const n=pts.length, S=o.S||3; if(n<2) return;
    const col=new THREE.Color(o.col!==undefined? o.col : WIRE_PAL[Math.floor(Math.random()*WIRE_PAL.length)]);
    const dx=rand(-1,1), dy=rand(-1,1), dz=rand(-1,1), dl=1/(Math.hypot(dx,dy,dz)||1), ph=rand(0,7);
    const base=this.n, Nv=new THREE.Vector3(), Bv=new THREE.Vector3();
    let arc=0, turn=0;
    for(let i=0;i<n;i++){
      const q=pts[i], g=q.g===undefined?1:q.g, a=q.a*dl;
      _wt.copy(pts[Math.min(n-1,i+1)].p).sub(pts[Math.max(0,i-1)].p).normalize();
      if(i===0){ Nv.set(0,1,0); if(Math.abs(_wt.y)>0.9) Nv.set(1,0,0); }
      Nv.addScaledVector(_wt,-Nv.dot(_wt)).normalize();
      Bv.crossVectors(_wt,Nv);
      if(i>0){ const d=q.p.distanceTo(pts[i-1].p); arc+=d; turn+=d*TAU/(2.4*Math.max(q.r,0.004)); }
      for(let k=0;k<S;k++){
        const th=k/S*TAU, c=Math.cos(th), s=Math.sin(th);
        _wo.set(Nv.x*c+Bv.x*s, Nv.y*c+Bv.y*s, Nv.z*c+Bv.z*s);
        this.P.push(q.p.x+_wo.x*q.r, q.p.y+_wo.y*q.r, q.p.z+_wo.z*q.r);
        this.N.push(_wo.x,_wo.y,_wo.z);
        this.C.push(col.r*g,col.g*g,col.b*g);
        this.SI.push(q.b0,q.b1,0,0); this.SW.push(1-q.w,q.w,0,0);
        this.WR.push(dx*a,dy*a,dz*a,Math.min(g*g,1.6)); this.PH.push(ph+arc*8.5,q.r);
        this.LY.push(c,s,o.coil?turn:-1);
      }
    }
    const I=o.col===0? this.I0 : this.I;
    for(let i=0;i<n-1;i++) for(let k=0;k<S;k++){
      const a=base+i*S+k, b=base+i*S+(k+1)%S;
      I.push(a,b,a+S, b,b+S,a+S);
    }
    this.n+=n*S;
  }
  /* an unlit black solid turned about z, so the lamp behind it never shows
     through the head: prof is [radius,z] from the back pole to the throat */
  hollow(at,prof,seg,bone){
    const base=this.n, m=prof.length;
    for(const [r,z] of prof) for(let k=0;k<seg;k++){
      const a=k/seg*TAU, p=at(Math.cos(a)*r,Math.sin(a)*r,z);
      this.P.push(p.x,p.y,p.z); this.N.push(Math.cos(a),Math.sin(a),0); this.C.push(0,0,0);
      this.SI.push(bone,bone,0,0); this.SW.push(1,0,0,0); this.WR.push(0,0,0,0); this.PH.push(0,0.001); this.LY.push(1,0,-1);
    }
    for(let i=0;i<m-1;i++) for(let k=0;k<seg;k++){
      const a=base+i*seg+k, b=base+i*seg+(k+1)%seg;
      this.I0.push(a,b,a+seg, b,b+seg,a+seg);
    }
    this.n+=m*seg;
  }
  geometry(){
    const g=new THREE.BufferGeometry(), f=(k,a,n)=>g.setAttribute(k,new THREE.Float32BufferAttribute(a,n));
    f("position",this.P,3); f("normal",this.N,3); f("color",this.C,3);
    g.setAttribute("skinIndex",new THREE.Uint16BufferAttribute(this.SI,4));
    f("skinWeight",this.SW,4); f("aWr",this.WR,4); f("aPh",this.PH,2); f("aLay",this.LY,3);
    g.setIndex(this.I0.concat(this.I));       // the black insides first: they depth-kill the wires behind them
    return g;
  }
}

/* a BUNDLE runs down a joint chain: the axis is a centripetal Catmull-Rom
   through the joints, R the bundle's radius at each joint, `bulge` swells a
   span toward its near end the way muscle does. `ref` is the frame's
   reference axis and must never run parallel to the chain. */
class WireChain{
  constructor(J,bones,R,o={}){
    this.J=J; this.bones=bones; this.R=R; this.bulge=o.bulge||bones.map(()=>0);
    this.ref=o.ref||new THREE.Vector3(0,0,1); this.soft=o.soft||0.2;
    this.curve=new THREE.CatmullRomCurve3(J,false,"centripetal");
    this.len=[]; for(let i=1;i<J.length;i++) this.len.push(J[i].distanceTo(J[i-1]));
  }
  at(s,out){
    const nS=this.J.length-1, t=clamp(s/nS,0,1);
    out.A=this.curve.getPoint(t,out.A||new THREE.Vector3());
    out.D=this.curve.getTangent(t,out.D||new THREE.Vector3()).normalize();
    out.U=(out.U||new THREE.Vector3()).copy(this.ref).addScaledVector(out.D,-this.ref.dot(out.D)).normalize();
    out.V=(out.V||new THREE.Vector3()).crossVectors(out.D,out.U);
    const k=clamp(Math.floor(s),0,nS-1), f=clamp(s-k,0,1);
    out.R=lerp(this.R[k],this.R[k+1],f)*(1+this.bulge[k]*Math.sin(Math.PI*Math.pow(f,0.7)));
    out.b0=this.bones[k]; out.b1=this.bones[k]; out.w=0;
    const q=this.soft;
    if(f<q&&k>0){ out.b1=this.bones[k-1]; out.w=0.5*(1-f/q); }
    else if(f>1-q&&k<nS-1){ out.b1=this.bones[k+1]; out.w=0.5*(f-1+q)/q; }
    return out;
  }
  /* sample stations: rings are spent at the joints, where a wire bends */
  stations(s0,s1,step){
    const out=[]; let s=s0;
    while(s<s1-1e-4){
      out.push(s);
      const k=clamp(Math.floor(s),0,this.len.length-1), f=s-k, L=this.len[k];
      const near=Math.min(f,1-f)*L;
      s+=Math.min(step*(near<0.12?0.62:1.35)/L,0.34);
    }
    out.push(s1); return out;
  }
}
const _fr={};
/* one wire down a chain. o: {s0,s1,ang,twist,rho,rad,kink,lift:[{s,w,h}],fray,wr,tipR,S,coil,g} */
function lay(acc,ch,o){
  const st=ch.stations(o.s0,o.s1,o.step||0.05), n=st.length;
  const kp=[rand(0,7),rand(0,7),rand(0,7)], kf=[rand(2.5,5),rand(2.5,5),rand(2.5,5)], wob=rand(0,7), kink=o.kink||0;
  const pts=[];
  for(let i=0;i<n;i++){
    const s=st[i], u=(s-o.s0)/(o.s1-o.s0), F=ch.at(s,_fr);
    let lift=0, amp=o.wr;
    for(const pl of o.lift||[]){ const e=Math.exp(-Math.pow((s-pl.s)/pl.w,2)); lift+=pl.h*e; amp+=0.25*pl.h*e; }
    if(o.fray){ const e=clamp((u-0.7)/0.3,0,1); lift+=o.fray*e*e; amp+=0.3*o.fray*e; }
    const th=o.ang+o.twist*s+0.22*Math.sin(s*1.7+wob), rr=F.R*o.rho+lift;
    const p=F.A.clone().addScaledVector(F.U,Math.cos(th)*rr).addScaledVector(F.V,Math.sin(th)*rr);
    if(kink){ p.x+=Math.sin(s*kf[0]+kp[0])*kink; p.y+=Math.sin(s*kf[1]+kp[1])*kink*0.5; p.z+=Math.sin(s*kf[2]+kp[2])*kink; }
    /* a wire tapers to a point where it ends, and never outweighs the bundle it is in */
    const tip=clamp(Math.min(u/0.05,(1-u)/0.1),0,1);
    const r=Math.min(o.rad,F.R*0.62+0.0012)*lerp(o.tipR||0.2,1,tip);
    pts.push({p,r,b0:F.b0,b1:F.b1,w:F.w,a:amp,g:o.g===undefined?1:o.g});
  }
  acc.strand(pts,o);
}
/* the dark inside of a limb: without it a lamp behind shows through the lay */
function core(acc,ch,s0,s1,k){
  const st=ch.stations(s0,s1,0.09);
  acc.strand(st.map((s,i)=>{ const F=ch.at(s,_fr);
    return {p:F.A.clone(), r:F.R*k*(i===0||i===st.length-1?0.1:1), b0:F.b0,b1:F.b1,w:F.w,a:0,g:0}; }),{S:5,col:0});
}
/* a binding round a joint: the knob a limb bends at. Wound on a slant and
   unevenly — square to the limb and evenly spaced it is a row of cuffs */
function bind(acc,ch,s,half,turns,rho,rad,g=0.9){
  const L=ch.len[clamp(Math.floor(s),0,ch.len.length-1)], h=half/L, n=Math.ceil(turns*9), ph=rand(0,7), dir=Math.random()<0.5?-1:1, slant=rand(0.35,0.95)*h, w1=rand(0,7), pts=[];
  for(let i=0;i<=n;i++){
    const u=i/n, th=ph+dir*u*turns*TAU, F=ch.at(s-h+2*h*(u+0.16*Math.sin(u*7+w1))+slant*Math.cos(th+w1),_fr);
    const rr=F.R*rho*(0.84+0.2*Math.sin(u*Math.PI)+0.10*Math.sin(th*0.63+w1));
    pts.push({p:F.A.clone().addScaledVector(F.U,Math.cos(th)*rr).addScaledVector(F.V,Math.sin(th)*rr),
      r:rad*(i===0||i===n?0.4:1), b0:F.b0,b1:F.b1,w:F.w,a:0.002,g});
  }
  acc.strand(pts);
}
/* a free wire through given points; skin(p,u) → [b0,b1,w], or one bone */
function free(acc,P,rad,skin,wr,o={}){
  const n=P.length, one=typeof skin==="number";
  acc.strand(P.map((p,i)=>{
    const u=i/(n-1), k=one? [skin,skin,0] : skin(p,u), t=clamp(Math.min(u/0.12,(1-u)/(o.taper||0.12)),0,1);
    return {p, r:rad*lerp(o.tipR||0.3,1,t), b0:k[0],b1:k[1],w:k[2], a:wr*(o.pinned?Math.sin(Math.PI*u):1), g:o.g?o.g(u):1};
  }),o);
}
/* slack between two points on two bones: it sags, and it stretches into a web
   when the bones part */
function slack(acc,p0,p1,b0,b1,sag,rad){
  const P=[], n=11, bx=rand(-0.03,0.03), bz=rand(-0.05,0.05);
  for(let i=0;i<=n;i++){ const u=i/n, k=4*u*(1-u); P.push(p0.clone().lerp(p1,u).add(v3(bx*k,-sag*k,bz*k))); }
  free(acc,P,rad,(p,u)=>[b0,b1,sstep(0.05,0.95,u)],0.012,{pinned:true,tipR:0.6});
}

function buildWireBody(B){
  const acc=new WireAcc(), I=n=>B[n].userData.i, X=v3(1,0,0);
  const pick=()=>Math.random()<0.5?-1:1;
  /* ---- the spine: the only thing joining the ribs to the hips ---- */
  const spine=new WireChain(
    [v3(0,1.50,-0.02),v3(0,1.72,-0.055),v3(0,2.08,-0.10),v3(0,2.45,-0.115),v3(0,2.76,-0.05)],
    [I("hips"),I("spine"),I("chest"),I("chest")],[0.05,0.036,0.034,0.038,0.034],{ref:X});
  core(acc,spine,0,4,0.7);
  for(let i=0;i<7;i++) lay(acc,spine,{s0:rand(0,0.2),s1:4,ang:i/7*TAU,twist:1.5,rho:1,rad:i%3?0.010:0.016,S:i%3?3:5,coil:i%3===0,wr:0.002});
  for(let i=0;i<13;i++) bind(acc,spine,0.45+i*0.26+rand(-0.05,0.05),rand(0.012,0.024),rand(1.3,1.9),rand(1.35,1.6),rand(0.006,0.0095),0.55);
  /* ---- the ribs: hoops that come round from the spine and do not meet ---- */
  const ribs=[[2.60,0.115,0.09],[2.53,0.16,0.115],[2.45,0.188,0.13],[2.37,0.20,0.138],[2.29,0.20,0.138],[2.21,0.19,0.13],[2.13,0.17,0.115],[2.05,0.14,0.09]];
  ribs.forEach(([y,rx,rz],j)=>{ for(const s of [-1,1]){
    const broken=j<6&&Math.random()<0.2, a1=broken? rand(0.1,0.5) : lerp(1.30,0.45,Math.max(0,j-4)/3)+rand(-0.1,0.1);
    const a0=-1.45, n=17, flare=rand(0.012,0.045)*(broken?1.8:1);
    for(let d=0;d<2;d++){
      const P=[], e=d?rand(0.75,0.95):1, ph=rand(0,7);
      for(let i=0;i<=n;i++){
        const u=i/n*e, a=lerp(a0,a1,u), out=1+flare*8*sstep(0.8,1,u), c=d?0.011:0;
        P.push(v3(s*(rx*out*Math.cos(a)+Math.cos(u*19+ph)*c), y+0.045-0.15*u*u-0.02*u+Math.sin(u*19+ph)*c+rand(-0.002,0.002), rz*out*Math.sin(a)+0.012));
      }
      const low=j>5? 0.25*(j-5):0;
      free(acc,P,d?0.004:rand(0.008,0.0105),()=>[I("chest"),I("spine"),low*0.5],0.003,{S:d?3:4,tipR:0.12,taper:0.5,g:u=>0.45+0.55*u});
    }
  }});
  /* what hangs in the cage and across the empty belly */
  for(let i=0;i<9;i++){
    const a=rand(0,TAU), b=rand(0,TAU), y0=rand(2.05,2.5), P=[], dead=i<4, y1=dead?rand(1.80,1.95):1.66;
    for(let k=0;k<=12;k++){ const u=k/12, r=lerp(0.11,dead?0.05:0.11,u)*(1-0.55*Math.sin(Math.PI*u));
      const t=lerp(a,a+(b-a)*0.3,u); P.push(v3(Math.cos(t)*r*1.15,lerp(y0,y1,u),Math.sin(t)*r*0.8-0.03*Math.sin(Math.PI*u))); }
    free(acc,P,rand(0.005,0.009),(p)=>p.y>2.0?[I("chest"),I("spine"),sstep(2.2,2.0,p.y)*0.5]:p.y>1.8?[I("spine"),I("chest"),sstep(1.8,2.0,p.y)*0.5]:[I("spine"),I("hips"),dead?0:sstep(1.8,1.66,p.y)],dead?0.014:0.006,{tipR:0.3});
  }
  /* ---- the pelvis: wire wound into two shallow bowls ---- */
  for(const s of [-1,1]) for(let i=0;i<6;i++){
    const P=[], ph=rand(0,7), k=rand(0.8,1.08);
    for(let j=0;j<=16;j++){ const a=ph+j/16*TAU*1.1;
      P.push(v3(s*(0.095+0.075*k*Math.cos(a)), 1.615+0.085*k*Math.sin(a)+0.02*Math.cos(a), -0.02+0.075*k*Math.sin(a+1.1+i*0.35))); }
    free(acc,P,rand(0.007,0.012),I("hips"),0.003,{g:()=>0.85});
  }
  /* ---- the neck, craned out of the shoulders ---- */
  const neck=new WireChain([v3(0,2.50,-0.06),v3(0,2.72,-0.03),v3(0,2.86,0.02),v3(0,2.98,0.05),v3(0,3.10,0.05)],
    [I("chest"),I("chest"),I("neck"),I("head")],[0.12,0.058,0.036,0.036,0.07],{ref:X});
  core(acc,neck,0.9,4,0.7);
  for(let i=0;i<11;i++) lay(acc,neck,{s0:rand(0,0.6),s1:rand(3.6,4),ang:i/11*TAU,twist:0.75,rho:rand(0.9,1.08),
    rad:i%4?rand(0.006,0.010):0.014,S:i%4?3:5,coil:i%4===0,wr:0.003,step:0.035,lift:i===5?[{s:2.2,w:0.5,h:0.05}]:[]});
  /* ---- the head: wound round a hole. Every wire comes off the back of the
     skull, spirals to the rim and goes down it; there is nothing in there ---- */
  const HC=v3(0,3.10,0.085), ca=Math.cos(0.12), sa=Math.sin(0.12);
  const at=(x,y,z)=>{ const X1=x*0.122*(y<0?1+0.25*y:1), Y=y*(y<0?0.215:0.165), Z=z*0.15;
    return v3(HC.x+X1, HC.y+Y*ca-Z*sa, HC.z+Z*ca+Y*sa); };
  acc.hollow(at,[[0.01,-0.9],[0.5,-0.75],[0.82,-0.3],[0.86,0.2],[0.74,0.52],[0.60,0.56],[0.48,0.25],[0.3,-0.2],[0.01,-0.4]],14,I("head"));
  const headSkin=z0=>(p,u)=>{ const f=sstep(0.45,0.95,(p.z-HC.z)/0.15); return [I("head"),I("maw"),f]; };
  for(let L=0;L<24;L++){
    const turns=rand(0.75,1.5), a0=L/24*TAU+rand(-0.2,0.2), size=rand(0.93,1.09), rim=rand(0.60,0.82), deep=rand(0.1,0.8);
    const tx=rand(-0.16,0.16), ty=rand(-0.16,0.16), n=Math.ceil(24+20*turns), P=[], G=[], wp=rand(0,7);
    for(let i=0;i<=n;i++){
      const u=i/n, a=a0+u*turns*TAU; let r,z,g;
      if(u<0.72){ const f=lerp(2.95,Math.PI-Math.asin(rim)>1.6?Math.asin(rim):0.8,u/0.72); r=Math.sin(f); z=Math.cos(f); g=0.5+1.4*sstep(0.3,0.7,u); }
      else { const k=(u-0.72)/0.28, z0=Math.cos(Math.asin(rim)); r=rim*(1-0.42*k*k-0.1*k); z=z0+0.10*Math.sin(k*Math.PI)-deep*k*k; g=lerp(1.9,0.04,sstep(0.05,0.55,k)); }
      const w=size*(1+0.045*Math.sin(a*2.3+wp));
      P.push(at(r*Math.cos(a)*w+tx*z*0.5, r*Math.sin(a)*w+ty*z*0.5, z*(z<0?w:1))); G.push(g);
    }
    free(acc,P,rand(0.0055,0.0105),headSkin(),0.004,{g:u=>G[Math.round(u*n)]});
  }
  /* a few strung across the opening, off-centre and none of them parallel */
  for(let i=0;i<5;i++){
    const x=lerp(-0.42,0.42,(i+rand(0.2,0.8))/5), h=0.62*Math.sqrt(1-x*x*2.2), P=[], lean=rand(-0.14,0.14);
    for(let k=0;k<=8;k++){ const u=k/8; P.push(at(x+lean*(u-0.5)*2,lerp(h,-h,u),0.62-0.22*Math.sin(Math.PI*u)+0.03*i%0.07)); }
    free(acc,P,rand(0.0028,0.0045),I("maw"),0.004,{pinned:true,tipR:0.8,g:()=>0.8});
  }
  for(let i=0;i<7;i++){
    const a=rand(-1.9,1.9), drop=rand(0.2,0.55), P=[], c=rand(-0.05,0.05);
    for(let k=0;k<=12;k++){ const u=k/12;
      P.push(v3(Math.sin(a)*(0.10+u*0.05)+Math.sin(u*5+a)*0.02+c*u, HC.y+0.10-u*drop, HC.z-Math.abs(Math.cos(a))*0.12-0.06*Math.sin(u*2.4))); }
    free(acc,P,rand(0.004,0.007),I("head"),0.035,{tipR:0.12});
  }
  for(const [s,k] of [[1,"L"],[-1,"R"]]){
    /* ---- the arm: neck and ribs → shoulder → floor ---- */
    const F=[-1.9,-0.75,0,0.75,1.5].map((z,f)=>{ const th=f===0;
      return [v3(s*0.375,th?0.76:0.67,0.02+z*0.028), v3(s*(th?0.40:0.405+0.012*rand(-1,1)),th?0.60:0.42+rand(-0.02,0.02),0.03+z*(th?0.055:0.05)),
              v3(s*(th?0.37:0.355),th?0.42:0.10+0.045*Math.abs(z)+rand(0,0.03),0.045+z*(th?0.05:0.075))]; });
    const armB=[I("chest"),I("clav"+k),I("upper"+k),I("fore"+k),I("hand"+k),I("fing"+k),I("tip"+k)];
    const arm=(P0,P1,f)=>new WireChain([P0,P1,v3(s*0.285,2.69,-0.005),v3(s*0.35,1.78,0),v3(s*0.37,0.87,0.02),...F[f]],
      armB,[0.030,0.040,0.046,0.026,0.017,0.012,0.009,0.003],{soft:0.35,bulge:[0,0,0.10,0.42,0,-0.15,-0.1]});
    const mid=arm(v3(s*0.08,2.60,-0.02),v3(s*0.18,2.68,-0.01),2), dir=s*0.55;
    core(acc,mid,1.75,4.9,0.72);
    const N=15;
    for(let i=0;i<N;i++){
      let P0,P1;
      if(i<5){ P0=v3(s*rand(0.02,0.05),2.90-0.03*i,-0.05+0.03*i); P1=v3(s*0.15,2.745-0.01*i,-0.06+0.03*i); }
      else { const front=i%2, t=(i-5)/9;
        P0=v3(s*(front?rand(0.05,0.13):rand(0.08,0.15)), lerp(2.46,2.08,t), front?0.145-0.03*t:-0.12);
        P1=v3(s*lerp(0.19,0.235,t), lerp(2.63,2.50,t), front?0.07:-0.07); }
      const th=TAU*i/N+0.2, big=i%5===2;
      lay(acc,arm(P0,P1,i%5),{s0:0,s1:7,ang:th,twist:dir,rho:big?0.72:rand(0.86,1.08),rad:big?0.0165:rand(0.0065,0.011),
        S:big?5:3,coil:big,kink:rand(0,0.004),wr:0.003,tipR:0.12,step:0.062,g:big?0.8:1,
        lift:Math.random()<0.3?[{s:rand(2.4,3.7),w:rand(0.14,0.26),h:rand(0.03,0.085)}]:[]});
    }
    for(let i=0;i<4;i++) lay(acc,mid,{s0:rand(1.9,2.4),s1:rand(3.3,4.0),ang:rand(0,7),twist:-dir*rand(1,3),rho:1.12,rad:rand(0.004,0.006),wr:0.004,fray:rand(0.05,0.16),tipR:0.2});
    bind(acc,mid,3.0,0.035,3.2,1.42,0.009); bind(acc,mid,4.0,0.022,2.6,1.4,0.006);
    for(let f=0;f<5;f++){ const c=arm(v3(s*0.08,2.60,-0.02),v3(s*0.18,2.68,-0.01),f);
      lay(acc,c,{s0:4.1,s1:7,ang:rand(0,7),twist:2.2,rho:0.5,rad:0.0075,wr:0.001,tipR:0.1,step:0.045});
      for(const j of [5,6]) bind(acc,c,j,0.010,1.7,1.35,0.0045); }
    /* slack under the arm: a web when it reaches for you */
    for(let i=0;i<5;i++) slack(acc,v3(s*rand(0.16,0.2),rand(2.12,2.42),rand(-0.08,0.08)),v3(s*rand(0.325,0.35),rand(1.86,2.35),rand(-0.03,0.03)),I("chest"),I("upper"+k),rand(0.08,0.30),rand(0.004,0.0075));
    /* ---- the leg: off the crest of the pelvis, down to four roots ---- */
    const T=[-0.62,-0.16,0.24,0.62].map((t,q)=>{ const a=t+s*0.1, L=[0.24,0.36,0.38,0.25][q], x=Math.sin(a), z=Math.cos(a);
      return [v3(s*0.14+x*L*0.42,0.066,z*L*0.42), v3(s*0.14+x*L,0.010,z*L)]; });
    T.push([v3(s*0.14,0.04,-0.05),v3(s*0.145,0.012,-0.13)]);
    const leg=(P0,t)=>new WireChain([P0,v3(s*0.13,1.54,0),v3(s*0.145,0.84,0.03),v3(s*0.14,0.12,-0.005),...T[t]],
      [I("hips"),I("thigh"+k),I("shin"+k),I("foot"+k),I("foot"+k)],[0.05,0.050,0.029,0.019,0.012,0.003],{soft:0.28,bulge:[0,0.10,0.45,0,0],ref:X});
    const shank=leg(v3(s*0.08,1.60,0),1);
    core(acc,shank,0.5,3.0,0.74);
    for(let i=0;i<14;i++){
      const a=TAU*i/14, big=i%5===1;
      lay(acc,leg(v3(s*(0.095+0.07*Math.cos(a)),1.67+0.03*Math.cos(a),0.075*Math.sin(a)-0.01),i%5),{s0:0,s1:5,ang:a,twist:-dir*1.3,
        rho:big?0.72:rand(0.86,1.08),rad:big?0.018:rand(0.007,0.012),S:big?5:3,coil:big,g:big?0.8:1,kink:rand(0,0.004),wr:0.003,tipR:0.12,
        lift:Math.random()<0.3?[{s:rand(1.3,2.7),w:rand(0.14,0.26),h:rand(0.03,0.08)}]:[]});
    }
    for(let i=0;i<3;i++) lay(acc,shank,{s0:rand(1.1,1.5),s1:rand(2.4,2.9),ang:rand(0,7),twist:dir*rand(1.5,3.5),rho:1.12,rad:rand(0.004,0.006),wr:0.004,fray:rand(0.03,0.10),tipR:0.2});
    bind(acc,shank,2.0,0.045,3.4,1.42,0.010); bind(acc,shank,3.0,0.024,2.4,1.5,0.007);
    slack(acc,v3(s*0.15,1.62,rand(-0.06,0.06)),v3(s*0.18,rand(1.05,1.25),rand(-0.03,0.05)),I("hips"),I("thigh"+k),0.05,0.007);
    /* ---- the leads: out of its back and along the floor behind it ---- */
    const line=new WireChain([v3(s*0.05,2.42,-0.10),...LINE_Y.slice(1).map(y=>v3(s*0.05,y,-0.13)),v3(s*0.05,LINE_END,-0.13)],
      [0,1,2,3].map(i=>I("line"+k+i)),[0.012,0.014,0.018,0.03,0.05],{soft:0.5});
    for(let i=0;i<3;i++) lay(acc,line,{s0:0,s1:i?rand(1.7,3.4):rand(3.5,4),ang:TAU*i/3,twist:dir*1.6,rho:1,
      rad:i?rand(0.005,0.008):0.012,S:i?3:5,coil:!i,wr:0.004,kink:0.02,fray:i?rand(0.03,0.08):0,tipR:0.4,step:0.07});
  }
  return acc.geometry();
}

export function makeMonster(){
  const WR={t:{value:0}, a:{value:1}};
  const mat=new THREE.MeshPhongMaterial({color:0xffffff, vertexColors:true,
    specular:0x4a453b, shininess:26, skinning:true});
  mat.onBeforeCompile=sh=>{
    sh.uniforms.uWT=WR.t; sh.uniforms.uWA=WR.a;
    sh.vertexShader=sh.vertexShader
      .replace("#include <common>",`#include <common>
attribute vec4 aWr; attribute vec2 aPh; attribute vec3 aLay;
uniform float uWT; uniform float uWA;
varying vec4 vLay;`)
      /* a wire is never drawn thinner than about a pixel (it would break into
         sparkle down the corridor), and pays for it in gloss */
      .replace("#include <begin_vertex>",`#include <begin_vertex>
  float wv=aPh.x-uWT;
  transformed+=aWr.xyz*(sin(wv)*0.65+sin(wv*2.37+1.3)*0.35)*uWA;
  float wd=-(modelViewMatrix*vec4(transformed,1.0)).z;
  float wmin=wd*0.0015/projectionMatrix[1][1];
  float wsw=max(0.0,sin(aPh.x*0.42-uWT*0.9)-0.82)*2.6;
  transformed+=normal*(max(wmin-aPh.y,0.0)+aPh.y*wsw);
  vLay=vec4(aLay,aWr.w*min(1.0,aPh.y/(wmin*2.0)));`);
    sh.fragmentShader=sh.fragmentShader
      .replace("#include <common>","#include <common>\nvarying vec4 vLay;")
      .replace("#include <specularmap_fragment>",`float specularStrength=vLay.w;
  if(vLay.z>=0.0){
    float lk=0.5+0.5*dot(vLay.xy,vec2(cos(vLay.z),sin(vLay.z)));
    lk=mix(0.62+0.6*lk*lk,0.8,smoothstep(1.2,3.2,vViewPosition.z));
    specularStrength*=lk; diffuseColor.rgb*=lk;
  }`);
  };
  const g=new THREE.Group();
  const {B,list}=wireBones();
  const body=new THREE.SkinnedMesh(buildWireBody(B),mat);
  body.add(B.hips);
  body.updateMatrixWorld(true);
  body.bind(new THREE.Skeleton(list));
  body.frustumCulled=false;                 // the bind-pose bounds don't follow a flailing arm
  g.add(body);
  g.userData.B=B; g.userData.WR=WR; g.userData.body=body;
  g.userData.head=B.head;
  /* smoothed pose knobs (see poseMonster) */
  g.userData.P={hunch:0.34, flare:0.05, rise:0, kill:0, knock:0, agit:0, tilt:0, gape:0, drag:0, swing:0, yaw:null};
  /* ---- darkness aura ----
     aura: nested transparent black shells spanning the light-disruption
     radius. TRUE 3D — it darkens floor, walls and air around it from any
     angle (a single billboard read as a flat band clipped by floor and
     ceiling). Per-shell alphas are tiny; the view ray stacks more shells
     the closer it passes to the body, giving an exponential-feeling ramp
     that tops out ≈20% through the centre. Black-on-black compositing is
     order-independent, so the shells need no manual sorting. */
  const auraMat=op=>new THREE.MeshBasicMaterial({color:0x000000, transparent:true,
    opacity:op, side:THREE.DoubleSide, depthWrite:false});
  /* 20 concentric shells (was 10) for a smoother ramp: opacity rises linearly
     outer→inner. Doubling the shell count halves the per-step increase, so the
     cumulative darkening through the centre stays a smooth gradient instead of
     stacking up — tuned here to ~44% at the core (another +20%). */
  g.userData.aura=[];
  const AURA_N=20, R_OUT=52.86, R_IN=8.99, OP_OUT=0.00875, OP_IN=0.02025;
  for(let i=0;i<AURA_N;i++){
    const f=i/(AURA_N-1);                                   // 0 outer … 1 inner
    const r=R_OUT+(R_IN-R_OUT)*f, op=OP_OUT+(OP_IN-OP_OUT)*f;
    const s=new THREE.Mesh(new THREE.SphereGeometry(r,18,12), auraMat(op));
    s.position.y=1.9; s.userData.baseOp=op; g.add(s); g.userData.aura.push(s);
  }
  g.userData.animated=true;                  // walks/animates every frame — never freeze its matrices
  g.visible=false;
  return g;
}

/* ================= the pose =================
   One function drives the skeleton for the AI, the breaker cutscene and the
   kill. `mode` is calm | alert | chase | kill; v is the ground speed
   it actually covered this frame, so the stride never outruns the body.
   Slow knobs (hunch, flare, reach…) ease toward their targets; the gait and
   the jitter are written raw on top of them every frame. */
const rot=(b,x,y,z)=>{ b.rotation.set(x,y,z); };
/* stepped noise: holds a value for 1/hz s then jumps — the Lifeform does not
   move smoothly, it RE-POSES, and that is most of what makes it wrong */
const jolt=(t,hz,k)=>(hash(Math.floor(t*hz)*1.37+k*17.9)-0.5)*2;
/* the kill is aimed, not animated: where each arm bone points, in the body's
   own frame, for the left side */
const KILL_ARM=[["upper",0.86,0.10,0.16],["fore",-0.42,-0.84,0.22],["hand",-0.20,-0.70,0.60],["fing",-0.12,-0.45,0.85],["tip",-0.40,-0.90,0.30]];
const _qp=new THREE.Quaternion(), _qa=new THREE.Quaternion(), _kd=new THREE.Vector3(), _dn=new THREE.Vector3(0,-1,0);
export function poseMonster(dt,v,mode){
  const m=monster, u=m.mesh.userData, B=u.B, P=u.P;
  const tNow=performance.now()/1000;
  const chase=mode==="chase", alert=mode==="alert", kill=mode==="kill";
  const walk01=clamp(v/2.2,0,1), run01=clamp((v-2.2)/4.8,0,1);
  /* ---- slow knobs ---- */
  const tg={
    hunch: kill?0.86 : chase?0.62 : alert?-0.04 : 0.36+0.05*walk01,
    flare: kill?0.22 : chase?0.32 : alert?0.20 : 0.05,
    rise:  alert?1:0,
    kill:  kill?1:0,
    knock: m.knockAnim>0?1:0,
    agit:  chase||kill?1 : alert?0.6 : 0,
    gape:  kill?0.62 : chase?0.30 : alert?0.16 : 0,
    drag:  clamp(v/7,0,1),
  };
  const k=kill? 1 : 1-Math.exp(-dt*(chase?6:3.2));
  for(const key in tg) P[key]+= (tg[key]-P[key])*k;
  /* the wires crawl faster when it is coming for you */
  u.WR.t.value+=dt*(1.6+2.8*P.agit);
  u.WR.a.value=1+1.2*P.agit;

  /* ---- gait: phase from real ground speed ---- */
  m.anim+=dt*(1.5+v*1.6);
  const ph=m.anim, A=(0.20+0.44*run01)*walk01;
  const legs={L:ph+Math.PI, R:ph};
  const stand={};
  for(const s of ["L","R"]){
    const p=legs[s];
    const tx=-A*Math.sin(p)-0.10*P.hunch;
    const bend=0.08+0.26*P.hunch+(0.45+0.6*run01)*walk01*Math.pow(Math.max(0,Math.cos(p)),1.5);
    rot(B["thigh"+s], tx, 0, (s==="L"?1:-1)*(0.03+0.05*P.kill));
    rot(B["shin"+s], bend, 0, 0);
    rot(B["foot"+s], -(tx+bend)*0.8, 0, 0);
    stand[s]=0.72*Math.cos(tx)+0.74*Math.cos(tx+bend)+0.10;
  }
  /* hips ride the longer (planted) leg so the feet neither float nor sink */
  const hipY=B.hips.position.y=Math.max(stand.L,stand.R)+0.06;
  const sway=Math.sin(ph)*walk01;
  rot(B.hips, 0, 0.14*A*Math.sin(ph), 0.05*sway+0.02*Math.sin(tNow*0.7)*(1-walk01));
  /* ---- spine: the stoop, rising to its full height when it notices you ---- */
  const J=P.agit*(1-P.rise)*(1-P.kill), calm=1-P.rise;
  rot(B.spine, P.hunch*0.40, -B.hips.rotation.y*0.6, -0.03*sway+0.035*calm);
  rot(B.chest, P.hunch*0.60+0.05*jolt(tNow,7,1)*J, -B.hips.rotation.y*0.8+0.16*jolt(tNow,6,2)*J,
      0.04*sway+0.05*calm+0.08*jolt(tNow,5,3)*J);
  const trunk=B.spine.rotation.x+B.chest.rotation.x;
  /* the head hangs out in front of it; the neck comes up only to look at you */
  rot(B.neck, 0.30*calm*(1-P.kill)-trunk*0.25*P.agit*(1-P.rise)+0.10*P.kill, 0, -0.06*calm);
  const look=lerp(lerp(-0.10,-0.55*trunk-0.1,P.agit),0.02,P.rise);
  const tilt=0.10+0.34*P.rise*(1-P.kill)+Math.sin(tNow*0.6)*0.07*(1-walk01);
  B.head.userData.rest=[lerp(look,0.80,P.kill), 0, tilt*(1-0.6*P.kill)];
  B.maw.scale.set(1+P.gape*0.45+0.03*Math.sin(tNow*1.1), 1+P.gape*0.9+0.04*Math.sin(tNow*0.9), 1);

  /* ---- arms: they HANG. Whatever the chest does, the upper arm is
     counter-rotated back toward the vertical, then swung, flared, flung ---- */
  const top0=hipY+0.10+0.36*Math.cos(B.spine.rotation.x)+0.62*Math.cos(trunk);     // the shoulders' height
  const armA=(0.24+0.85*run01)*walk01;
  for(const s of ["L","R"]){
    const L=s==="L", sg=L?1:-1, opp=L?legs.R:legs.L;
    const swing=-armA*Math.sin(opp);
    let ux=-trunk*0.92+swing-0.10*P.hunch, uz=sg*(P.flare+0.12*run01*Math.abs(Math.sin(opp)))-0.085*calm;
    let fx=-(0.14+0.30*run01*Math.max(0,Math.sin(opp+0.6))), fg=-0.10-0.25*P.agit, tp=-0.22-0.35*P.agit;
    /* chase: flung arms — the stride's swing plus stepped jolts per arm */
    ux+=0.35*jolt(tNow,9,sg*5)*J; uz+=sg*0.22*Math.abs(jolt(tNow,8,sg*7))*J;
    fx+=0.3*jolt(tNow,11,sg*9)*J;
    /* the knock: the right arm raised to the wall, the forearm rapping */
    if(!L&&P.knock>0.01){
      ux=lerp(ux,-1.25-trunk*0.5,P.knock);
      fx=lerp(fx,-1.0+0.32*Math.sin(tNow*26),P.knock);
      fg=lerp(fg,-0.9,P.knock);
    }
    /* an arm this long would go through the carpet: the elbow gives instead */
    const a=trunk+ux, b=a+fx, low=top0-0.92*Math.cos(a)*Math.cos(uz)-0.91*Math.cos(b)-0.19*Math.cos(b)-0.26*Math.cos(b+fg)-0.32*Math.cos(b+fg+tp)-0.04;
    if(low<0) fx+=(b>0.2?1:-1)*Math.acos(clamp(Math.cos(b)+low/1.5,-1,1))-b;
    rot(B["clav"+s], 0, 0, sg*(0.16*P.rise+0.20*P.kill+0.10*P.agit)-0.05*calm);
    rot(B["upper"+s], ux, 0, uz);
    rot(B["fore"+s], fx, 0, -sg*0.10*P.rise);
    rot(B["hand"+s], 0.05, 0, -sg*0.05);
    const flex=0.10*Math.sin(tNow*1.3+sg)+0.16*P.rise*jolt(tNow,2.5,sg*3);
    rot(B["fing"+s], fg+flex, 0, 0);
    rot(B["tip"+s], tp+flex*1.4, 0, 0);
    if(P.kill>0.5){
      _qp.copy(B.hips.quaternion).multiply(B.spine.quaternion).multiply(B.chest.quaternion).multiply(B["clav"+s].quaternion);
      for(const [n,x,y,z] of KILL_ARM){
        const b=B[n+s];
        _kd.set(sg*x*(L?1:0.86),y+(L?0:0.14),z).normalize().applyQuaternion(_qa.copy(_qp).invert());
        b.quaternion.setFromUnitVectors(_dn,_kd);
        _qp.multiply(b.quaternion);
      }
    }
  }
  /* ---- the leads: hung from the back, solved so the last length always lies
     on the carpet, thrown wide when it turns ---- */
  if(dt>0){
    const yaw=m.mesh.rotation.y, d=P.yaw===null?0:Math.atan2(Math.sin(yaw-P.yaw),Math.cos(yaw-P.yaw)); P.yaw=yaw;
    P.swing+=(clamp(d/dt*0.10,-0.5,0.5)-P.swing)*(1-Math.exp(-dt*4));
  }
  const top=hipY+0.10+0.36*Math.cos(B.spine.rotation.x)+0.35*Math.cos(trunk)+0.08*Math.sin(trunk);
  for(const s of ["L","R"]){
    const sg=s==="L"?1:-1, w=Math.sin(ph*0.5+sg)*0.05*walk01;
    const a0=0.16+0.40*P.drag+w, a1=0.36+0.50*P.drag-w;
    const a2=Math.acos(clamp((top-0.065-0.85*Math.cos(a0)-0.95*Math.cos(a1))/0.95,-0.2,1));
    rot(B["line"+s+0], a0-trunk, 0, sg*0.05-P.swing-B.chest.rotation.z);
    rot(B["line"+s+1], a1-a0, 0, -P.swing*0.6);
    rot(B["line"+s+2], a2-a1, 0, sg*0.06);
    rot(B["line"+s+3], Math.PI/2-a2, 0, sg*0.22-P.swing);
  }
  if(m.knockAnim>0) m.knockAnim-=dt;
}
/* head twitch: snappy stepped jolts of the knot — occasional bursts when
   it's alone, near-constant while it's coming for you. Written as an offset
   on the rest the pose just set, and settling back onto it. */
export function twitchHead(dt,agitated){
  const m=monster, H=m.mesh.userData.B.head, r=H.userData.rest||[0,0,0.16];
  const tw=H.userData.tw||(H.userData.tw=[0,0,0]);
  if(m.twitchDur>0){
    m.twitchDur-=dt;
    const j=Math.floor(performance.now()/1000*16)+m.twitchSeed;
    tw[0]=(hash(j*2.3+71)-0.5)*0.35; tw[1]=(hash(j)-0.5)*1.0; tw[2]=(hash(j*1.7+13)-0.5)*0.6;
    if(m.twitchDur<=0) m.twitchT = agitated? rand(0.12,0.55) : rand(3.5,9);
  } else {
    const settle=Math.pow(0.001,dt);          // snap back to rest fast
    tw[0]*=settle; tw[1]*=settle; tw[2]*=settle;
    m.twitchT-=dt;
    if(m.twitchT<=0){
      m.twitchDur = agitated? rand(0.5,1.3) : rand(0.25,0.7);
      m.twitchSeed = Math.floor(Math.random()*1e4);
    }
  }
  H.rotation.set(r[0]+tw[0], r[1]+tw[1], r[2]+tw[2]);
}

/* ---------------- monster AI ---------------- */
/* a slow two-phase ring of light-disruption rolls out from (x,z), swept in
   lights.js, under a layered sinister drone held until the farthest panel
   has recovered. Fires at wake, then recurs from wherever it now stands. */
function triggerShockwave(x,z){
  const SZ2=W*CELL/2;
  const mdx=Math.max(x+SZ2, SZ2-x), mdz=Math.max(z+SZ2, SZ2-z);
  monster.shock={t:0, x, z, maxR:Math.hypot(mdx,mdz)};
  sfxShockwave(monster.shock.maxR/19.23 + 3.5);   // the lights + drone say it all — no toast
}
/* the disruption pulse starts at 60s and tightens by 5s per objective
   cleared (down to a floor of 20s); the entity also sees ~5% farther and
   drifts toward the player more eagerly with each step */
const SHOCK_BASE=60, SHOCK_STEP=5, SHOCK_MIN=20;
export function shockPeriod(){ return Math.max(SHOCK_MIN, SHOCK_BASE-SHOCK_STEP*monster.escalation); }
export const sightMult=()=> 1+0.05*monster.escalation;     // +5% detection per objective
/* called on every objective progression after the first bottle */
export function escalateMonster(){
  monster.escalation++;
  monster.shockTimer=Math.min(monster.shockTimer, shockPeriod());  // pull in an in-flight wait
  /* the darkness aura grows 5% wider and 5% deeper each step */
  if(monster.mesh){
    const k=1+0.05*monster.escalation;
    for(const s of monster.mesh.userData.aura){
      s.scale.setScalar(k);
      s.material.opacity=s.userData.baseOp*k;
    }
  }
}
/* ---- the space-fold: every ~15s (tightening 2s per objective, floored)
   it teleports 2–4 wall segments along its current route, never landing
   closer than one segment to the destination. Both ends of the fold poof
   into a knot of dark fog crossed with shear lines that dissipates over a
   second. The fold itself carries its own speed; the entity's legs were
   never the threat. ---- */
const TELE_BASE=13, TELE_STEP=2, TELE_MIN=7;
const telePeriod=()=>Math.max(TELE_MIN, TELE_BASE-TELE_STEP*monster.escalation);
const poofs=[];
function spawnPoof(x,z,big=1){
  const g=new THREE.Group(); g.position.set(x,0,z);
  const sprites=[], lines=[];
  for(let i=0;i<4;i++){
    const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:smokeTex(),
      transparent:true, opacity:(0.55+Math.random()*0.3), depthWrite:false}));
    const s=(1.6+Math.random()*1.6)*big;
    sp.scale.set(s,s*(1.1+Math.random()*0.6),1);
    sp.position.set(rand(-0.4,0.4),1.0+Math.random()*1.6,rand(-0.4,0.4));
    sp.userData={op:sp.material.opacity, grow:0.6+Math.random()*0.8};
    g.add(sp); sprites.push(sp);
  }
  /* the shear lines: thin dark slashes through the fog, each sliding along
     its own axis as the poof dies */
  for(let i=0;i<10;i++){
    const m=new THREE.Mesh(new THREE.PlaneGeometry((0.9+Math.random()*1.7)*big,0.02+Math.random()*0.035),
      new THREE.MeshBasicMaterial({color:0x05040a, transparent:true,
        opacity:0.5+Math.random()*0.3, side:THREE.DoubleSide, depthWrite:false}));
    m.position.set(rand(-0.7,0.7),0.5+Math.random()*2.2,rand(-0.7,0.7));
    m.rotation.set(rand(-0.5,0.5),Math.random()*Math.PI,rand(-1.0,1.0));
    m.userData={op:m.material.opacity,
      slide:new THREE.Vector3(rand(-1,1),rand(-0.3,0.6),rand(-1,1)).multiplyScalar(0.5)};
    g.add(m); lines.push(m);
  }
  scene.add(g);
  poofs.push({g,t:0,sprites,lines});
}
function updatePoofs(dt){
  for(let i=poofs.length-1;i>=0;i--){
    const p=poofs[i]; p.t+=dt;
    if(p.t>=1){
      scene.remove(p.g);
      /* materials & geometry are per-poof; the smoke map is the shared one */
      p.g.traverse(o=>{ if(o.material) o.material.dispose();
        if(o.geometry) o.geometry.dispose(); });
      poofs.splice(i,1); continue;
    }
    for(const sp of p.sprites){
      sp.material.opacity=sp.userData.op*(1-p.t);
      const gr=1+sp.userData.grow*dt;
      sp.scale.x*=gr; sp.scale.y*=gr;
      sp.position.y+=dt*0.5;
    }
    for(const m of p.lines){
      m.material.opacity=m.userData.op*Math.max(0,1-p.t*1.25);  // the shears die first
      m.position.addScaledVector(m.userData.slide,dt);
      m.rotation.z+=dt*0.6;
    }
  }
}
export function clearMonsterFx(){
  for(const p of poofs) scene.remove(p.g);
  poofs.length=0;
}
/* fold along the current path. Returns false when there is nowhere to go
   (no route, or already within two segments of the destination). */
function teleportAlongPath(m){
  if(!m.path.length) return false;
  const pts=[{x:m.pos.x,z:m.pos.z},...m.path];
  let total=0;
  for(let i=1;i<pts.length;i++) total+=Math.hypot(pts[i].x-pts[i-1].x,pts[i].z-pts[i-1].z);
  const maxJump=total-CELL;                  // always leave one segment of approach
  if(maxJump<CELL) return false;
  let jump=Math.min(rand(2,4)*CELL,maxJump);
  const fx=m.pos.x, fz=m.pos.z;
  let i=1;
  while(i<pts.length-1){
    const seg=Math.hypot(pts[i].x-pts[i-1].x,pts[i].z-pts[i-1].z);
    if(jump<=seg) break;
    jump-=seg; i++;
  }
  const a=pts[i-1], b=pts[i], L=Math.hypot(b.x-a.x,b.z-a.z)||1, f=Math.min(1,jump/L);
  const nx=lerp(a.x,b.x,f), nz=lerp(a.z,b.z,f);
  const cc=worldToCell(nx,nz);
  if(isWall(cc.cx,cc.cy)) return false;      // never fold into a wall
  spawnPoof(fx,fz,1.0);
  m.pos.x=nx; m.pos.z=nz;
  m.path=m.path.slice(i-1);                  // resume from the landing segment
  m.faceAng=Math.atan2(b.x-nx,b.z-nz);
  m.mesh.position.set(nx,m.mesh.position.y,nz);
  spawnPoof(nx,nz,0.8);
  /* the fold's voice rises from whichever end is nearer the player */
  const dF=Math.hypot(STATE.pos.x-fx,STATE.pos.z-fz);
  const dN=Math.hypot(STATE.pos.x-nx,STATE.pos.z-nz);
  const [sx,sz]=dF<=dN? [fx,fz]:[nx,nz];
  sfxTeleport(clamp(1-Math.min(dF,dN)/52,0.06,1), panTo(sx,sz));
  return true;
}
export function wakeMonster(){
  monster.active=true; monster.mesh.visible=true;
  const p=farOpenWorldPoint(STATE.pos.x,STATE.pos.z,40);
  monster.pos.set(p.x,0,p.z);
  monster.groanT=2.5;
  monster.teleT=telePeriod()*rand(0.9,1.2);
  triggerShockwave(p.x,p.z);            // announce it from the spawn point
  monster.shockTimer=shockPeriod();     // …then recurring, tightening per objective
}
/* final-objective rush: it bolts for the spot at full chase speed using the
   normal last-known-location hunt logic — but running, not walking. The
   search budget covers the whole trip so it never gives up en route. */
export function monsterRushTo(x,z){
  if(!monster.active) return;
  monster.lastSeen=new THREE.Vector3(x,0,z);
  monster.state="hunt";
  monster.searchT=monster.pos.distanceTo(monster.lastSeen)/SPEED_TARGETS.chase+6;
  monster.repath=0;
  monster.rush=true;
}
export function monsterCanSee(){
  const d=monster.pos.distanceTo(STATE.pos);
  const chasing = monster.state==="chase";
  /* crouching cuts detection range 60% (19 → 7.6) — but only while it hasn't
     committed to you yet. Once it's chasing, dropping low no longer shrinks
     the range, so you can't crouch-juke an active pursuer; you still have to
     break line of sight and hold still (the d>7 rule below). */
  let range = (STATE.crouch && !chasing)? 19*0.4 : 19;
  if(STATE.sprinting&&STATE.moving) range=27.3;   // max chase reach +5%
  range *= sightMult();                            // grows 5% per objective cleared
  if(d>range) return false;
  if(STATE.crouch && d>7 && !STATE.moving) return false;
  return losCells(monster.pos.x,monster.pos.z,STATE.pos.x,STATE.pos.z);
}
function monsterHears(){
  if(!STATE.moving) return false;
  const d=monster.pos.distanceTo(STATE.pos);
  if(STATE.sprinting) return d<26;
  if(!STATE.crouch) return d<8;
  return false;
}
/* clearance test for path straightening: samples the line at 1m steps with
   a body-width shoulder either side, so a shortcut never clips a corner */
function corridorClear(ax,az,bx,bz){
  const dx=bx-ax, dz=bz-az, len=Math.hypot(dx,dz);
  if(len<0.001) return true;
  const ox=-dz/len*0.5, oz=dx/len*0.5;
  const steps=Math.ceil(len);
  for(let i=1;i<=steps;i++){
    const t=i/steps, x=lerp(ax,bx,t), z=lerp(az,bz,t);
    for(const[sx,sz]of[[0,0],[ox,oz],[-ox,-oz]]){
      const c=worldToCell(x+sx,z+sz);
      if(isWall(c.cx,c.cy)) return false;
    }
  }
  return true;
}
/* BFS is 4-connected, so raw paths stair-step diagonally cell by cell.
   Pull the string taut: greedily keep only the farthest waypoint reachable
   in a straight walk from the previous kept one. */
function smoothPath(path){
  if(path.length<3) return path;
  const out=[];
  let cx=monster.pos.x, cz=monster.pos.z, i=0;
  while(i<path.length){
    let j=path.length-1;
    while(j>i && !corridorClear(cx,cz,path[j].x,path[j].z)) j--;
    out.push(path[j]); cx=path[j].x; cz=path[j].z; i=j+1;
  }
  return out;
}
function setPathTo(wx,wz){
  let a=worldToCell(monster.pos.x,monster.pos.z);
  /* recovery: if it somehow ended up inside a wall cell, BFS can never
     start and it stands inert forever — snap to the nearest open cell */
  if(isWall(a.cx,a.cy)){
    for(const[ox,oy]of[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]){
      if(!isWall(a.cx+ox,a.cy+oy)){
        const q=cellToWorld(a.cx+ox,a.cy+oy);
        monster.pos.x=q.x; monster.pos.z=q.z;
        a=worldToCell(q.x,q.z);
        break;
      }
    }
  }
  const b=worldToCell(wx,wz);
  const p=bfsPath(a.cx,a.cy,clamp(b.cx,0,W-1),clamp(b.cy,0,H-1));
  monster.path = p? p.map(c=>cellToWorld(c.cx,c.cy)) : [];
  if(monster.path.length>1) monster.path.shift();
  monster.path=smoothPath(monster.path);
}
/* marginal awareness: pick a wander destination in the player's general
   direction — a cone around the bearing to them, not their position */
function openCellToward(from,to){
  const base=Math.atan2(to.x-from.x,to.z-from.z);
  for(let t=0;t<24;t++){
    const a=base+rand(-0.8,0.8), r=rand(10,28);
    const c=worldToCell(from.x+Math.sin(a)*r, from.z+Math.cos(a)*r);
    if(!isWall(c.cx,c.cy)) return c;
  }
  return randomOpenCell(0);
}
function startAlert(){
  monster.state="alert";
  monster.alertT=rand(0.55,0.9);
  monster.path=[];
  sfxAlert(panTo(monster.pos.x,monster.pos.z));
}
const SPEED_TARGETS={wander:2.0, investigate:3.4, alert:0, chase:7.04, hunt:3.4};  // chase +10% (was 6.4)
/* write-on-change for the per-frame fear overlays: identical opacity writes
   still dirty style; quantizing to 0.01 also skips imperceptible deltas.
   Read-compare (not a cache) — cutscenes/lifecycle write these directly too. */
const setFx=(el,v)=>{ const s=String(Math.round(v*100)/100); if(el.style.opacity!==s) el.style.opacity=s; };
export function updateMonster(dt){
  updatePoofs(dt);
  /* delayed first wake: the almond-water grab lights a short fuse */
  if(!monster.active && monster.wakeT>0 && !STATE.dead && !STATE.won){
    monster.wakeT-=dt;
    if(monster.wakeT<=0) wakeMonster();
  }
  if(!monster.active||STATE.dead||STATE.won) return;
  const m=monster;
  /* breaker cinematic: once it crosses a 30m ring around the player it
     roots in place — frozen mid-stride, breath still in your ears — until
     the cutscene returns control and lets it loose with a cry */
  if(m.holdAt30 && m.pos.distanceTo(STATE.pos)<30) m.held=true;
  if(m.held){ m.mesh.userData.WR.t.value+=dt*3; return; }   // frozen mid-stride; the wire still crawls
  /* the disruption pulse recurs from its current position */
  m.shockTimer-=dt;
  if(m.shockTimer<=0){
    triggerShockwave(m.pos.x,m.pos.z); m.shockTimer=shockPeriod();
    /* every pulse after the wake one doubles as a sounding: the building
       hands it your position at this instant and it walks the echo down */
    if(!m.rush && m.state!=="chase" && m.state!=="alert"){
      m.lastSeen=STATE.pos.clone();
      m.state="hunt";
      m.searchT=m.pos.distanceTo(m.lastSeen)/SPEED_TARGETS.hunt+6;
      m.repath=0; m.pauseT=0; m.knockMove=null;
    }
  }
  const dx=STATE.pos.x-m.pos.x, dz=STATE.pos.z-m.pos.z;
  const d=Math.hypot(dx,dz);
  m.repath-=dt;
  const sees=monsterCanSee(), hears=monsterHears();
  if(sees) m.lastSeen=STATE.pos.clone();

  /* ---- state transitions ---- */
  switch(m.state){
    case "wander":
      if(sees) startAlert();
      else if(hears){ m.state="investigate"; m.lastSeen=STATE.pos.clone(); m.repath=0; }
      break;
    case "investigate":
      if(sees) startAlert();
      else if(m.lastSeen && m.pos.distanceTo(m.lastSeen)<1.5){ m.state="wander"; m.path=[]; }
      break;
    case "alert":
      m.alertT-=dt;
      m.faceAng=Math.atan2(dx,dz);                  // turn toward the player
      if(m.alertT<=0){
        if(sees){ m.state="chase"; sfxStinger(); }
        else    { m.state="hunt"; m.searchT=6; }
      }
      break;
    case "chase":
      if(!sees){ m.state="hunt"; m.searchT=6; }
      break;
    case "hunt":
      if(sees){ m.state="chase"; m.rush=false; }    // re-acquire without a fresh alert
      else {
        const arrived = m.lastSeen && m.pos.distanceTo(m.lastSeen)<1.5;
        m.searchT -= dt*(arrived?2.5:1);
        if(m.searchT<=0){ m.state="wander"; m.rush=false; m.path=[]; }
      }
      break;
  }

  /* ---- speed ramps: accelerate into a chase, wind down out of one ---- */
  let tgtSpeed=SPEED_TARGETS[m.state];
  if(m.rush && m.state==="hunt") tgtSpeed=SPEED_TARGETS.chase;   // running, not walking
  const rate = tgtSpeed>m.curSpeed? 3.6 : 5.0;      // ~1.8s 0→full, quicker to slow
  m.curSpeed += clamp(tgtSpeed-m.curSpeed, -rate*dt, rate*dt);

  /* ---- pathing ---- */
  if(m.state==="chase"){
    if(m.repath<=0){ setPathTo(STATE.pos.x,STATE.pos.z); m.repath=0.4; }
  } else if(m.state==="hunt"||m.state==="investigate"){
    if(m.repath<=0&&m.lastSeen){ setPathTo(m.lastSeen.x,m.lastSeen.z); m.repath=0.8; }
  } else if(m.state==="wander"){
    if(m.pauseT>0){ m.pauseT-=dt; }                 // it sometimes just… stands there
    else if(m.path.length===0&&m.repath<=0&&!m.knockMove){
      const cc=worldToCell(m.pos.x,m.pos.z);
      const byWall=isWall(cc.cx+1,cc.cy)||isWall(cc.cx-1,cc.cy)||isWall(cc.cx,cc.cy+1)||isWall(cc.cx,cc.cy-1);
      /* each objective cleared makes it linger less (−15% per step) */
      const pauseK=Math.pow(0.85,m.escalation);
      if(Math.random()<(byWall?0.6:0.4)*pauseK){ m.pauseT=rand(2,5.5); m.repath=0.2; }
      else {
        /* marginal awareness: it drifts toward the player's side of the map
           more often than chance — strongly so from very far away. It never
           paths AT the player, just into their general direction. */
        const farAway = d > W*CELL*0.65;
        /* each objective cleared raises the toward-player bias another 5% */
        const esc=sightMult();
        const c = Math.random()<(farAway? Math.min(0.95,0.78*esc) : Math.min(0.88,0.34*esc))
          ? openCellToward(m.pos,STATE.pos) : randomOpenCell(0);
        const p=cellToWorld(c.cx,c.cy);
        setPathTo(p.x,p.z); m.repath=1.5;
      }
    }
  }

  /* ---- the space-fold: it periodically poofs ahead along its route ---- */
  m.teleT-=dt;
  if(m.teleT<=0){
    /* a failed fold (nowhere to go) retries soon; a real one waits a period */
    m.teleT = teleportAlongPath(m)? telePeriod()*rand(0.85,1.25) : rand(2,4);
  }

  /* ---- movement (real displacement drives the animation) ---- */
  const prevX=m.pos.x, prevZ=m.pos.z;
  if(m.knockMove && !m.path.length){
    /* sidle up to the wall it intends to rap on (animated like any walk).
       Checked before curSpeed: in wander the speed target never drops, so
       a paused entity still carries a nonzero curSpeed. */
    const kx=m.knockMove.x-m.pos.x, kz=m.knockMove.z-m.pos.z, kl=Math.hypot(kx,kz);
    if(kl>0.15){
      const step=Math.min(1.1*dt,kl);
      m.pos.x+=kx/kl*step; m.pos.z+=kz/kl*step; m.faceAng=Math.atan2(kx,kz);
    }
  } else if(m.curSpeed>0.05){
    if(m.path.length){
      /* live straightening: hop to the next waypoint as soon as the walk
         there is clear — repaths mid-chase otherwise re-introduce zig-zag */
      if(m.path.length>1 && corridorClear(m.pos.x,m.pos.z,m.path[1].x,m.path[1].z)) m.path.shift();
      const wp=m.path[0], wx=wp.x-m.pos.x, wz=wp.z-m.pos.z, wl=Math.hypot(wx,wz);
      if(wl<0.5) m.path.shift();
      else { m.pos.x+=wx/wl*m.curSpeed*dt; m.pos.z+=wz/wl*m.curSpeed*dt; m.faceAng=Math.atan2(wx,wz); }
    } else if(m.state==="chase"){
      const dl=d||1;
      /* never beeline into a wall cell — ending up inside one used to brick
         every later BFS start (the "spawned but never pathing" bug) */
      const nx=m.pos.x+dx/dl*m.curSpeed*dt, nz=m.pos.z+dz/dl*m.curSpeed*dt;
      const cc=worldToCell(nx,nz);
      if(!isWall(cc.cx,cc.cy)){ m.pos.x=nx; m.pos.z=nz; }
      m.faceAng=Math.atan2(dx,dz);
    }
  }
  const movedSpeed=Math.hypot(m.pos.x-prevX,m.pos.z-prevZ)/Math.max(dt,1e-5);

  /* ---- the body: gait from the ground it actually covered ---- */
  poseMonster(dt, movedSpeed, m.state==="chase"? "chase" : m.state==="alert"? "alert" : "calm");
  twitchHead(dt, m.state==="chase"||m.state==="alert");
  m.mesh.position.set(m.pos.x, 0, m.pos.z);
  const turnRate = m.state==="alert"? 0.16 : 0.1;   // deliberate, unsettling turn
  m.mesh.rotation.y = angLerp(m.mesh.rotation.y, m.faceAng, 1-Math.pow(1-turnRate,dt*60));

  /* kill reach +25% (was 1.25) — it can actually land the grab now. The world
     freezes on this frame, so the pose it is left in is what the death camera
     looks up at: squared to you, bent over you, both arms out. */
  if(d<1.5625){
    m.faceAng=Math.atan2(dx,dz); m.mesh.rotation.y=m.faceAng;
    poseMonster(0,0,"kill");
    const H=m.mesh.userData.B.head, r=H.userData.rest; H.rotation.set(r[0],r[1],r[2]);
    die();
  }

  /* ---- wall knocking: when it lingers, it walks up close to the nearest
     wall and raps on it ---- */
  const calm = m.state==="wander"||m.state==="hunt";
  if(!calm) m.knockMove=null;
  if(m.knockMove){
    if(Math.hypot(m.knockMove.x-m.pos.x,m.knockMove.z-m.pos.z)<=0.15){
      m.faceAng=m.knockMove.face;
      /* near-global volume: gentle falloff keeps a sense of distance &
         direction without ever making the knocks easy to miss */
      const vol=0.72*(0.45+0.55*clamp(1-d/80,0,1));
      sfxKnock(vol, 2+Math.floor(Math.random()*3), panTo(m.pos.x,m.pos.z));
      m.knockAnim=0.9;                        // the arm comes up and raps with it
      m.knockMove=null;
      m.knockT=rand(1.7,4.0);
    }
  } else if(calm && movedSpeed<0.25){
    m.knockT-=dt;
    if(m.knockT<=0){
      m.knockT=rand(1.7,4.0);
      const c=worldToCell(m.pos.x,m.pos.z);
      let wallDir=null;
      for(const[wx,wy]of[[1,0],[-1,0],[0,1],[0,-1]])
        if(isWall(c.cx+wx,c.cy+wy)){wallDir=[wx,wy];break;}
      if(wallDir){
        /* step in close to the wall face before rapping on it */
        const cw=cellToWorld(c.cx,c.cy);
        m.knockMove={x:cw.x+wallDir[0]*(CELL/2-0.55), z:cw.z+wallDir[1]*(CELL/2-0.55),
                     face:Math.atan2(wallDir[0],wallDir[1])};
      }
    }
  } else m.knockT=Math.max(m.knockT,1.4);   // brief settle time after it stops

  /* ---- continuous audio: breathing, groans, proximity bed, heartbeat ----
     NOT while dead. The kill above calls die(), which ramps the bed and the
     breathing to zero — and then this frame carried on and wrote them both
     straight back at point-blank range. main.js stops calling this function
     the instant STATE.dead is set, so that value was the LAST one either
     gain ever received: the entity's drone sat under the death card, under
     the menu and straight through the respawn, forever. A sustained gain
     may only be written by a frame the world is still running in. */
  const prox = clamp(1 - d/22, 0, 1);
  if(AU.ctx && !STATE.dead){
    const t=AU.ctx.currentTime;
    /* all entity noise +20% in v1.5 (bed 0.30→0.36 / 0.17→0.204) */
    const bedGain = (m.state==="chase"||m.state==="alert")? prox*0.36 : prox*0.204;
    AU.proxGain.gain.setTargetAtTime(bedGain, t, 0.25);
    AU.proxOsc.frequency.setTargetAtTime(46+prox*30, t, 0.4);
    const breathTarget = (m.state==="chase")? clamp(1-d/28,0,1)*0.54 : clamp(1-d/18,0,1)*0.29;
    AU.breathGain.gain.setTargetAtTime(breathTarget, t, 0.35);
    /* keep its constant sounds glued to its true direction */
    const entPan=panTo(m.pos.x,m.pos.z);
    if(AU.breathPan) AU.breathPan.pan.setTargetAtTime(entPan, t, 0.15);
    if(AU.proxPan)   AU.proxPan.pan.setTargetAtTime(entPan*0.7, t, 0.2);
  }
  m.groanT-=dt;
  if(m.groanT<=0){
    m.groanT=rand(4.2,9.2);                  // 30% more frequent
    if(d<48) sfxGroan(clamp(1-d/48,0.04,1)*(m.state==="chase"?0.54:0.36),   // +20% louder
                      panTo(m.pos.x,m.pos.z));
  }
  setFx(ui.dread, m.state==="chase"? (0.35+prox*0.6) : prox*0.55);
  /* analogue static climbs as it closes in — strongest when it could touch you */
  setFx(ui.staticfx, prox<=0? 0
    : Math.pow(prox,1.6)*0.4 + (d<2.6? (1-d/2.6)*0.26 : 0));
  AU.heartTimer-=dt;
  if(prox>0.25 && AU.heartTimer<=0){ sfxHeartbeat(); AU.heartTimer = lerp(1.4,0.45,prox); }
}

/* ---------------- the entity ---------------- */
import { clamp, lerp, angLerp, rand, hash } from "./utils.js";
import { STATE, monster } from "./state.js";
import { scene, markShared, camera, lights, lightPool, LIGHT_BIND_RADIUS, LIGHT_FADE_START } from "./scene.js";
import { W, H, CELL, WALL_H, cellToWorld, worldToCell, isWall, losCells, bfsPath, randomOpenCell, farOpenWorldPoint } from "./map.js";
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
   The Lifeform: 3.4m of black cable wound round nothing, and it HANGS FROM ITS
   HEAD. The head is a hole with wire round it; the neck is a hand too long; the
   trunk is the same hole again, open down a seam that never finds the middle.
   Its two arms are not a pair. ONE SkinnedMesh, one draw, 33 bones. */
const WIRE_PAL=[0x1b1815,0x211d18,0x161514,0x2a241c,0x141312,0x1e1b18];
const _wt=new THREE.Vector3(), _wo=new THREE.Vector3();
const TAU=Math.PI*2, v3=(x,y,z)=>new THREE.Vector3(x,y,z);
const sstep=(a,b,x)=>{ const t=clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
const LINE_Y=[2.42,1.57,0.62,-0.33], LINE_END=-1.18;
/* shared by the skeleton, the wires and the pose. The arms add up to the same
   length, but the elbow, the shoulder and the finger count do not agree */
const ARM={ L:{sg:1, x:0.30, y:2.64, up:0.74, fo:0.76, ha:0.20, fi:0.23, ti:0.25, fan:[-1.5,-0.5,0.5,1.5]},
            R:{sg:-1,x:0.27, y:2.55, up:0.86, fo:0.60, ha:0.18, fi:0.26, ti:0.27, fan:[-1.1,0,1.1]} };
const HIP_X=0.115, THIGH=0.66, SHIN=0.80, ANKLE=0.10;

/* bind pose, model space, facing +z. Limbs and neck hang dead straight in it,
   so a direction in space is all the pose has to know about a bone. */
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
  mk("neck","chest",0,2.70,0);
  mk("neck2","neck",0,2.84,0);
  mk("head","neck2",0,2.98,0);
  mk("maw","head",0,3.11,0.12);              // scaled, never turned: it dilates the hole
  for(const k of ["L","R"]){
    const a=ARM[k], s=a.sg; let y=a.y;
    mk("clav"+k,"chest",s*0.05,a.y-0.05,0);
    mk("upper"+k,"clav"+k,s*a.x,y,0);
    mk("fore"+k,"upper"+k,s*a.x,y-=a.up,0);
    mk("hand"+k,"fore"+k,s*a.x,y-=a.fo,0);
    mk("fing"+k,"hand"+k,s*a.x,y-=a.ha,0);
    mk("tip"+k,"fing"+k,s*a.x,y-=a.fi,0);
    mk("thigh"+k,"hips",s*HIP_X,1.56,0);
    mk("shin"+k,"thigh"+k,s*HIP_X,1.56-THIGH,0);
    mk("foot"+k,"shin"+k,s*HIP_X,ANKLE,0);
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

/* the trunk's section by height: [y, centre x, centre z, half width, half depth, half the seam's opening] */
const TRUNK=[[1.52,0,-0.01,0.145,0.075,0.5],[1.64,0,-0.015,0.125,0.08,0.75],[1.80,-0.012,-0.03,0.088,0.07,1.25],[1.98,-0.01,-0.03,0.115,0.09,1.3],
  [2.18,0.004,-0.02,0.17,0.125,1.0],[2.36,0.012,-0.012,0.192,0.138,0.72],[2.50,0.012,-0.012,0.18,0.125,0.6],[2.62,0.01,-0.015,0.125,0.09,0.55],[2.70,0.006,-0.01,0.075,0.06,0.5]];
function trunkAt(y,out){
  let i=0; while(i<TRUNK.length-2&&y>TRUNK[i+1][0]) i++;
  const a=TRUNK[i], b=TRUNK[i+1], f=sstep(a[0],b[0],y);
  for(let k=1;k<6;k++) out[k]=lerp(a[k],b[k],f);
  return out;
}
/* the seam: from the left collar down across to the right hip */
const seamAt=y=>lerp(-0.62,0.60,clamp((y-1.6)/1.0,0,1));

function buildWireBody(B){
  const acc=new WireAcc(), I=n=>B[n].userData.i, X=v3(1,0,0), Tk=[];
  const trunkSkin=p=>p.y>2.08? [I("chest"),I("spine"),0.5*sstep(2.24,2.08,p.y)] : p.y>1.86? [I("spine"),I("chest"),0.5*sstep(1.92,2.08,p.y)]
    : p.y>1.72? [I("spine"),I("hips"),0.5*sstep(1.86,1.72,p.y)] : [I("hips"),I("spine"),0.5*sstep(1.58,1.72,p.y)];
  /* ---- the spine: the only thing that goes all the way through ---- */
  const spine=new WireChain(
    [v3(0,1.50,-0.02),v3(0,1.72,-0.055),v3(0,2.08,-0.10),v3(0,2.45,-0.105),v3(0,2.72,-0.02)],
    [I("hips"),I("spine"),I("chest"),I("chest")],[0.05,0.036,0.034,0.038,0.034],{ref:X});
  core(acc,spine,0,4,0.7);
  for(let i=0;i<7;i++) lay(acc,spine,{s0:rand(0,0.2),s1:4,ang:i/7*TAU,twist:1.5,rho:1,rad:i%3?0.010:0.016,S:i%3?3:5,coil:i%3===0,wr:0.002});
  for(let i=0;i<7;i++) bind(acc,spine,0.5+i*0.5+rand(-0.18,0.18),rand(0.012,0.03),rand(1.3,2.2),rand(1.3,1.55),rand(0.006,0.0095),0.55);
  /* ---- the trunk: one winding from collar to hip, not ribs. Hoops in left
     and right pairs that stop at a waist are a rib cage, and a rib cage is a
     person; these go round the back whole, on a slant, and turn in at the seam ---- */
  const HOOPS=17;
  for(let j=0;j<HOOPS;j++){
    const yc=lerp(2.63,1.57,(j+rand(-0.3,0.3))/(HOOPS-1)), slant=rand(-0.09,0.09)-0.03, size=rand(0.94,1.10), dir=Math.random()<0.5?-1:1;
    const loose=Math.random()<0.25, stop=loose?rand(0.55,0.8):1;
    for(let d=0;d<2;d++){
      const n=27, P=[], G=[], e=d?rand(0.72,0.95)*stop:stop, ph=rand(0,7);
      for(let i=0;i<=n;i++){
        const u=i/n*e, y0=yc+slant*Math.cos(u*TAU)+0.05*(u-0.5)*dir; trunkAt(clamp(y0,1.52,2.70),Tk);
        const a0=seamAt(y0), a=a0+dir*lerp(Tk[5],TAU-Tk[5],u), lip=Math.max(1-u/0.10,(u-0.90)/0.10,0);
        const c=d?0.012:0, rr=size*(1-0.42*lip*lip)+(loose?0.5*sstep(0.7,1,u/stop)*(1-lip):0);
        P.push(v3(Tk[1]+Math.sin(a)*Tk[3]*rr+Math.cos(u*31+ph)*c, y0-0.05*lip*lip+Math.sin(u*31+ph)*c, Tk[2]+Math.cos(a)*Tk[4]*rr));
        G.push(lerp(1,0.25,lip)*(0.55+0.45*Math.max(0,Math.cos(a))));
      }
      free(acc,P,d?0.004:rand(0.007,0.0115),trunkSkin,0.003,{S:d?3:4,tipR:0.15,taper:0.2,g:u=>G[Math.round(u*n)]});
    }
  }
  /* what hangs inside it */
  for(let i=0;i<8;i++){
    const a=rand(0,TAU), y0=rand(2.2,2.6), y1=i<4?rand(1.75,2.0):1.62, P=[];
    for(let k=0;k<=12;k++){ const u=k/12, r=lerp(0.11,0.05,u)*(1-0.4*Math.sin(Math.PI*u)); P.push(v3(Math.cos(a+u)*r,lerp(y0,y1,u),Math.sin(a+u)*r*0.8-0.03)); }
    free(acc,P,rand(0.005,0.009),trunkSkin,i<4?0.016:0.006,{tipR:0.3});
  }
  /* ---- the neck ---- */
  const neck=new WireChain([v3(0,2.46,-0.05),v3(0,2.70,-0.01),v3(0,2.84,0),v3(0,2.98,0.005),v3(0,3.11,0.01)],
    [I("chest"),I("neck"),I("neck2"),I("head")],[0.13,0.066,0.043,0.042,0.075],{ref:X,soft:0.5});   // it stretches: the length has to spread
  core(acc,neck,0.7,4,0.7);
  for(let i=0;i<11;i++) lay(acc,neck,{s0:rand(0,0.5),s1:rand(3.6,4),ang:i/11*TAU,twist:0.75,rho:rand(0.9,1.08),
    rad:i%4?rand(0.006,0.010):0.014,S:i%4?3:5,coil:i%4===0,wr:0.003,step:0.035,lift:i===5?[{s:2.2,w:0.5,h:0.05}]:[]});
  /* ---- the head: wound round a hole. Every wire comes off the back of the
     skull, spirals to the rim and goes down it; there is nothing in there.
     No chin and no brow: a taper either way and the hole becomes a face ---- */
  const HC=v3(0,3.12,0.035), ca=Math.cos(0.12), sa=Math.sin(0.12);
  const at=(x,y,z)=>{ const f=sstep(-0.2,0.8,z), X1=x*0.118*(1+0.05*y)+0.014*f*y, Y=y*(y<0?0.212:0.186), Z=z*0.15-0.02*x*f;
    return v3(HC.x+X1, HC.y+Y*ca-Z*sa, HC.z+Z*ca+Y*sa); };
  acc.hollow(at,[[0.01,-0.9],[0.5,-0.75],[0.82,-0.3],[0.86,0.2],[0.78,0.50],[0.66,0.55],[0.52,0.25],[0.32,-0.2],[0.01,-0.4]],14,I("head"));
  const headSkin=p=>[I("head"),I("maw"),sstep(0.45,0.95,(p.z-HC.z)/0.15)];
  for(let L=0;L<24;L++){
    const turns=rand(0.75,1.5), a0=L/24*TAU+rand(-0.2,0.2), size=rand(0.93,1.09), rim=rand(0.66,0.86), deep=rand(0.1,0.8);
    const tx=rand(-0.16,0.16), ty=rand(-0.16,0.16), n=Math.ceil(24+20*turns), P=[], G=[], wp=rand(0,7), fr=Math.asin(rim), zr=Math.cos(fr);
    for(let i=0;i<=n;i++){
      const u=i/n, a=a0+u*turns*TAU; let r,z,g;
      if(u<0.72){ const f=lerp(2.95,fr,u/0.72); r=Math.sin(f); z=Math.cos(f); g=0.5+1.4*sstep(0.3,0.7,u); }
      else { const k=(u-0.72)/0.28; r=rim*(1-0.42*k*k-0.1*k); z=zr+0.10*Math.sin(k*Math.PI)-deep*k*k; g=lerp(1.9,0.04,sstep(0.05,0.55,k)); }
      const w=size*(1+0.045*Math.sin(a*2.3+wp));
      P.push(at(r*Math.cos(a)*w+tx*z*0.5, r*Math.sin(a)*w+ty*z*0.5, z*(z<0?w:1))); G.push(g);
    }
    free(acc,P,rand(0.0055,0.0105),headSkin,0.004,{g:u=>G[Math.round(u*n)]});
  }
  /* a few strung across the opening, off-centre and none of them parallel */
  for(let i=0;i<4;i++){
    const x=lerp(-0.42,0.42,(i+rand(0.2,0.8))/4), h=0.62*Math.sqrt(1-x*x*2.2), P=[], lean=rand(-0.14,0.14);
    for(let k=0;k<=8;k++){ const u=k/8; P.push(at(x+lean*(u-0.5)*2,lerp(h,-h,u),0.58-0.22*Math.sin(Math.PI*u))); }
    free(acc,P,rand(0.0028,0.0045),I("maw"),0.004,{pinned:true,tipR:0.8,g:()=>0.8});
  }
  for(let i=0;i<7;i++){
    const a=rand(-1.9,1.9), drop=rand(0.2,0.55), P=[], c=rand(-0.05,0.05);
    for(let k=0;k<=12;k++){ const u=k/12;
      P.push(v3(Math.sin(a)*(0.10+u*0.05)+Math.sin(u*5+a)*0.02+c*u, HC.y+0.10-u*drop, HC.z-Math.abs(Math.cos(a))*0.12-0.06*Math.sin(u*2.4))); }
    free(acc,P,rand(0.004,0.007),I("head"),0.035,{tipR:0.12});
  }
  for(const k of ["L","R"]){
    /* ---- the arm: neck and trunk → shoulder → fingertips. No thumb ---- */
    const A=ARM[k], s=A.sg, ax=s*A.x, yE=A.y-A.up, yW=yE-A.fo, yK=yW-A.ha, yF=yK-A.fi, nF=A.fan.length;
    const F=A.fan.map(f=>{ const j=rand(-0.02,0.02);
      return [v3(ax,yK,f*0.024), v3(ax+s*0.012*rand(-1,1),yF+j,f*0.047), v3(ax-s*0.012,yF-A.ti+0.02*Math.abs(f)+j,f*0.066)]; });
    const armB=[I("chest"),I("clav"+k),I("upper"+k),I("fore"+k),I("hand"+k),I("fing"+k),I("tip"+k)];
    const arm=(P0,P1,f)=>new WireChain([P0,P1,v3(ax,A.y,0),v3(ax,yE,0),v3(ax,yW,0),...F[f]],
      armB,[0.030,0.040,0.044,0.026,0.018,0.012,0.009,0.003],{soft:0.35,bulge:[0,0,0.10,0.34,0,-0.15,-0.1]});
    const P0m=v3(s*0.08,A.y-0.06,-0.02), P1m=v3(s*0.18,A.y-0.01,-0.01), mid=arm(P0m,P1m,1), dir=s*0.55, N=15;
    core(acc,mid,1.75,4.9,0.72);
    for(let i=0;i<N;i++){
      let P0,P1;
      if(i<5){ P0=v3(s*rand(0.02,0.05),2.84-0.03*i,-0.05+0.03*i); P1=v3(s*0.15,A.y+0.055-0.01*i,-0.06+0.03*i); }
      else { const front=i%2, t=(i-5)/9;
        P0=v3(s*(front?rand(0.05,0.13):rand(0.08,0.15)), lerp(2.44,2.02,t), front?0.125-0.04*t:-0.12);
        P1=v3(s*lerp(0.19,0.235,t), A.y-lerp(0.05,0.18,t), front?0.07:-0.07); }
      const big=i%5===2;
      lay(acc,arm(P0,P1,i%nF),{s0:0,s1:7,ang:TAU*i/N+0.2,twist:dir,rho:big?0.72:rand(0.86,1.08),rad:big?0.0165:rand(0.0065,0.011),
        S:big?5:3,coil:big,kink:rand(0,0.004),wr:0.003,tipR:0.12,step:0.062,g:big?0.8:1,
        lift:Math.random()<0.3?[{s:rand(2.4,3.7),w:rand(0.14,0.26),h:rand(0.03,0.085)}]:[]});
    }
    for(let i=0;i<4;i++) lay(acc,mid,{s0:rand(1.9,2.4),s1:rand(3.3,4.0),ang:rand(0,7),twist:-dir*rand(1,3),rho:1.12,rad:rand(0.004,0.006),wr:0.004,fray:rand(0.05,0.16),tipR:0.2});
    bind(acc,mid,3.0,0.035,3.2,1.42,0.009); bind(acc,mid,4.0,0.022,2.6,1.4,0.006);
    for(let f=0;f<nF;f++){ const c=arm(P0m,P1m,f);
      for(let i=0;i<2;i++) lay(acc,c,{s0:4.1,s1:7,ang:rand(0,7),twist:2.2,rho:0.5,rad:0.0075,wr:0.001,tipR:0.1,step:0.045});
      for(const j of [5,6]) bind(acc,c,j,0.010,1.7,1.35,0.0045); }
    /* slack under the arm: a web when it reaches for you */
    for(let i=0;i<5;i++) slack(acc,v3(s*rand(0.16,0.2),rand(2.12,2.42),rand(-0.08,0.08)),v3(s*rand(A.x+0.03,A.x+0.05),rand(yE+0.06,yE+0.45),rand(-0.03,0.03)),I("chest"),I("upper"+k),rand(0.08,0.30),rand(0.004,0.0075));
    /* ---- the leg: straight out of the winding, down to a foot that points
       every way at once ---- */
    const hx=s*HIP_X, T=[[-0.38,0.34],[0.36,0.36],[1.45,0.25],[-1.75,0.23],[2.95,0.19]].map(([t,L])=>{ const x=Math.sin(t*s), z=Math.cos(t*s);
      return [v3(hx+x*L*0.42,0.062,z*L*0.42), v3(hx+x*L,0.010,z*L)]; });
    const leg=(P0,t)=>new WireChain([P0,v3(hx,1.54,0),v3(hx,1.56-THIGH,0.008),v3(hx,ANKLE+0.02,-0.004),...T[t]],
      [I("hips"),I("thigh"+k),I("shin"+k),I("foot"+k),I("foot"+k)],[0.03,0.050,0.029,0.019,0.012,0.003],{soft:0.28,bulge:[0,0.10,0.32,0,0],ref:X});
    const shank=leg(v3(s*0.07,1.64,0),1);
    core(acc,shank,0.5,3.0,0.74);
    for(let i=0;i<14;i++){
      const a=TAU*i/14, big=i%5===1, y0=1.70+0.14*Math.abs(Math.sin(a*1.5)); trunkAt(y0,Tk);
      lay(acc,leg(v3(s*(0.03+0.055*(1+Math.cos(a))*0.5),y0,Tk[2]+0.06*Math.sin(a)),i%5),{s0:0,s1:5,ang:a,twist:-dir*1.3,
        rho:big?0.72:rand(0.86,1.08),rad:big?0.018:rand(0.007,0.012),S:big?5:3,coil:big,g:big?0.8:1,kink:rand(0,0.004),wr:0.003,tipR:0.12,
        lift:Math.random()<0.3?[{s:rand(1.3,2.7),w:rand(0.14,0.26),h:rand(0.03,0.08)}]:[]});
    }
    for(let i=0;i<3;i++) lay(acc,shank,{s0:rand(1.1,1.5),s1:rand(2.4,2.9),ang:rand(0,7),twist:dir*rand(1.5,3.5),rho:1.12,rad:rand(0.004,0.006),wr:0.004,fray:rand(0.03,0.10),tipR:0.2});
    bind(acc,shank,2.0,0.045,3.4,1.42,0.010); bind(acc,shank,3.0,0.024,2.4,1.5,0.007);
    slack(acc,v3(s*0.13,1.62,rand(-0.06,0.06)),v3(s*0.155,rand(1.1,1.3),rand(-0.03,0.05)),I("hips"),I("thigh"+k),0.05,0.007);
    /* ---- the leads: out of its back and along the floor behind it ---- */
    const line=new WireChain([v3(s*0.05,2.42,-0.10),...LINE_Y.slice(1).map(y=>v3(s*0.05,y,-0.13)),v3(s*0.05,LINE_END,-0.13)],
      [0,1,2,3].map(i=>I("line"+k+i)),[0.012,0.014,0.018,0.03,0.05],{soft:0.5});
    for(let i=0;i<3;i++) lay(acc,line,{s0:0,s1:i?rand(1.7,3.4):rand(3.5,4),ang:TAU*i/3,twist:dir*1.6,rho:1,
      rad:i?rand(0.005,0.008):0.012,S:i?3:5,coil:!i,wr:0.004,kink:0.02,fray:i?rand(0.03,0.08):0,tipR:0.4,step:0.07});
  }
  return acc.geometry();
}

export function makeMonster(){
  const WR={t:{value:0}, a:{value:1}, f:{value:1}};
  const mat=new THREE.MeshPhongMaterial({color:0xffffff, vertexColors:true,
    specular:0x4a453b, shininess:26, skinning:true, transparent:true});
  mat.onBeforeCompile=sh=>{
    sh.uniforms.uWT=WR.t; sh.uniforms.uWA=WR.a; sh.uniforms.uWF=WR.f;
    sh.vertexShader=sh.vertexShader
      .replace("#include <common>",`#include <common>
attribute vec4 aWr; attribute vec2 aPh; attribute vec3 aLay;
uniform float uWT; uniform float uWA; uniform float uWF;
varying vec4 vLay; varying float vThin;`)
      /* a wire is never drawn thinner than about a pixel (it would break into
         sparkle down the corridor), and pays for it in gloss */
      .replace("#include <begin_vertex>",`#include <begin_vertex>
  float wv=aPh.x-uWT;
  transformed+=aWr.xyz*(sin(wv)*0.65+sin(wv*2.37+1.3)*0.35)*uWA;
  float wd=-(modelViewMatrix*vec4(transformed,1.0)).z;
  float wmin=wd*0.0015/projectionMatrix[1][1];
  float wsw=max(0.0,sin(aPh.x*0.42-uWT*0.9)-0.82)*2.6;
  transformed+=normal*(max(wmin-aPh.y,0.0)+aPh.y*wsw);
  vLay=vec4(aLay,aWr.w*min(1.0,aPh.y/(wmin*2.0)));
  /* it thins from the feet up, the head last */
  vThin=clamp(uWF*1.7-0.7*(1.0-clamp(position.y/3.0,0.0,1.0)),0.0,1.0);`);
    sh.fragmentShader=sh.fragmentShader
      .replace("#include <common>","#include <common>\nvarying vec4 vLay; varying float vThin;")
      .replace("#include <specularmap_fragment>",`float specularStrength=vLay.w;
  diffuseColor.a*=vThin;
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
  /* blended, so that it can fade, yet drawn as an opaque thing would be: over
     the decals, under its own aura, and still writing depth */
  body.renderOrder=-0.5;
  body.frustumCulled=false;                 // the bind-pose bounds don't follow a flailing arm
  g.add(body);
  g.userData.B=B; g.userData.WR=WR; g.userData.body=body;
  g.userData.head=B.head;
  /* smoothed pose knobs (see poseMonster) */
  g.userData.P=newPose();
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
   kill. `mode` is calm | alert | chase | kill; v is the ground speed it
   actually covered this frame.
   IT HANGS FROM ITS HEAD. The head rides a rail (a point in the body's frame
   that never bobs), the feet are planted by the ground, and the trunk is solved
   to reach from one to the other, the neck stretching for what is left. The
   arms are aimed, bone by bone, in the body's frame. Everything held or stepped
   is clocked on P.t, in seconds. */
const UP=new THREE.Vector3(0,1,0), DN=new THREE.Vector3(0,-1,0), XA=new THREE.Vector3(1,0,0);
const newPose=()=>({t:0, mode:"calm", mt:9, vs:0, v0:0, walk:0, run:0, hip:1.53, hz:-0.04, y:2.80, z:0.42, x:0.04, pitch:0.30, roll:0, gath:0, rise:0, hl:1.53, cad:0.60/1.16,
  kill:0, knock:0, agit:0, gape:0, drag:0, swing:0, hunch:0, yaw:null, pend:0, pendV:0,
  hy:0, h0:0, h1:0, r0:0, r1:0, hT:-1, hN:1.5, hK:0});
const BALL=0.34;                            // how far ahead of the ankle a foot rolls off the floor
const LEN=["up","fo","ha","fi","ti"], ARM_B=["upper","fore","hand","fing","tip"];
/* arm poses for the left side: x out, y up, z ahead, one direction per bone */
const V5=(...a)=>a.map(d=>v3(...d).normalize());
const ARM_KEY=[
  V5([0.22,-0.22,0.95],[-0.05,0.02,1],[0,0.35,1],[0.1,0.05,1],[0.05,-0.6,0.8]),          // out in front, held there
  V5([0.62,0.42,0.55],[0.10,0.40,0.9],[-0.1,0.0,1],[-0.1,-0.7,0.7],[-0.1,-1,0.1]),       // over its head
  V5([0.30,-0.80,-0.50],[0.22,-0.55,-0.80],[0.1,-0.5,-0.9],[0,-0.7,-0.7],[0,-0.8,-0.3]), // left behind
  V5([0.92,-0.20,0.10],[0.45,-0.80,0.40],[0,-1,0.35],[-0.1,-0.9,0.5],[-0.2,-0.7,0.7]),   // out sideways, forearm hanging
  V5([0.10,-0.95,0.30],[0.02,-0.72,-0.70],[0,-0.8,-0.6],[0,-0.9,-0.4],[0,-1,0.1]),       // hanging dead
];
/* the right arm reaches, the left is flung: out in front together they are a
   zombie's, out sideways together a scarecrow's */
const ARM_SEQ={L:[3,4,1,2,3,2,1,4], R:[0,2,0,4,2,4]};
const ARM_KILL={
  L:V5([0.66,-0.66,0.00],[-0.30,-0.88,0.36],[-0.25,-0.40,0.88],[-0.10,0.00,1],[-0.25,-0.35,0.90]),
  R:V5([0.74,0.66,-0.10],[-0.36,-0.90,0.25],[-0.10,-0.45,0.90],[0.05,-0.35,0.95],[-0.35,-0.65,0.65]) };
const KNOCK=V5([0.62,0.10,-0.40],[-0.30,0.86,0.40],[0,0.30,0.95],[0,-0.2,1],[0,-0.7,0.6]);
/* scratch: the pose allocates nothing */
const _a=new THREE.Quaternion(), _b=new THREE.Quaternion(), _e=new THREE.Euler();
const qHip=new THREE.Quaternion(), qSpn=new THREE.Quaternion(), qChe=new THREE.Quaternion(), qPar=new THREE.Quaternion(), qLeg=new THREE.Quaternion();
const pNeck=new THREE.Vector3(), pHead=new THREE.Vector3(), pMid=new THREE.Vector3(), pA=new THREE.Vector3(), pB=new THREE.Vector3(), pC=new THREE.Vector3();
const DIR={L:ARM_B.map(()=>new THREE.Vector3()), R:ARM_B.map(()=>new THREE.Vector3())};
const FOOT={L:{z:0,y:0,p:0}, R:{z:0,y:0,p:0}};
const CURL=[0.02,0.10,0.14,0.30,0.55];     // how far each bone of a hanging arm falls short of plumb
let eP=null, eDt=0;
const ease=(key,to,rate)=>{ eP[key]+=(to-eP[key])*(1-Math.exp(-eDt*rate)); };
const rot=(b,x,y,z)=>{ b.rotation.set(x,y,z); };
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
/* a re-pose: over in d seconds, a little past the mark and back onto it */
const snap=(t,d)=>{ const u=clamp(t/d,0,1), w=u-1; return 1+2.1*w*w*w+1.1*w*w; };
/* aim bone b (bind: straight down) along world dir d under parent qPar, which
   becomes the bone's own frame */
function aim(b,d){
  pA.copy(d).applyQuaternion(_a.copy(qPar).invert());
  b.quaternion.setFromUnitVectors(DN,pA);
  qPar.multiply(b.quaternion);
}
/* where a foot is, by phase: planted and carried back by the ground for D of
   the stride; then it snaps through and WAITS out in front, in the air, for the
   floor to arrive under it */
function footAt(f,ph,S,D,h,P){
  const w=P.walk, lift=0.55+0.40*P.run, u=ph<D? ph/D : (ph-D)/(1-D); 
  if(ph<D){ f.z=S*(0.5-u); f.y=0; f.p=lift*w*sstep(0.55,1,u); }
  else {
    const g=1-Math.pow(1-clamp(u/0.6,0,1),2.4);
    f.z=S*(-0.5+g)+0.10*S*w*Math.sin(Math.PI*clamp((u-0.25)/0.75,0,1));
    f.y=h*w*sstep(0,0.30,u)*(1-sstep(0.60,1,u));
    f.p=w*(lift*(1-sstep(0.1,0.5,u))+0.30*sstep(0.1,0.4,u)*(1-sstep(0.6,0.95,u)));
  }
}
/* the arm's target for this moment: which key it is holding, and since when */
function armKey(k,t,per,out,agit,sg){
  const n=Math.floor(t/per), q=ARM_SEQ[k], a=ARM_KEY[q[n%q.length]], b=ARM_KEY[q[(n+1)%q.length]], f=snap(t-n*per,0.10);
  for(let i=0;i<5;i++){ pB.copy(a[i]).lerp(b[i],f); pB.x*=sg; out[i].lerp(pB,agit); }
}
export function poseMonster(dt,v,mode){
  const m=monster, u=m.mesh.userData, B=u.B, P=u.P;
  const chase=mode==="chase", alert=mode==="alert", kill=mode==="kill", calm=!chase&&!alert&&!kill;
  if(mode!==P.mode){ P.mode=mode; P.mt=0; }
  P.t+=dt; P.mt+=dt;
  const t=P.t, mt=P.mt; eP=P; eDt=kill?1e3:dt;
  /* ---- slow knobs. Each change of mind runs down from the head: it goes
     first, on a stretched neck, and the body is drawn after it ---- */
  ease("vs",v,14);                           // the AI drops single frames of movement at a waypoint
  const go01=clamp(P.vs/1.6,0,1), run01=clamp((P.vs-2.2)/4.8,0,1);
  ease("walk",go01,9); ease("run",run01,5);
  const w=P.walk, r=P.run, headGo=!alert||mt>0.12, bodyGo=(!alert||mt>0.26)&&(!chase||mt>0.10);
  if(headGo){
    ease("y",   kill?1.50 : chase?2.48 : alert?3.16 : 2.72-0.04*w-0.10*r, alert?13:7);
    ease("z",   kill?0.86 : chase?0.80 : alert?0.09 : 0.44+0.06*w+0.12*r, alert?10:8);
    ease("x",   kill?0.05 : alert||chase?0 : 0.045, 6);
    ease("pitch",kill?0.80 : chase?0.02 : alert?0.16 : 0.34, 9);
    ease("gape", kill?0.75 : chase?0.35 : alert?0.18 : 0, 7);
  }
  if(bodyGo){
    ease("hip", kill?1.44 : chase?1.44-0.09*r : alert?1.75 : 1.53-0.08*w-0.09*r, alert?11:7);
    ease("hz",  kill?-0.22 : chase?-0.04 : alert?0 : -0.05, 7);
    ease("rise",alert?1:0, alert?11:10);
    ease("agit",chase||kill?1:0, chase?9:4);
    ease("hunch",kill?1:chase?0.5:alert?-0.5:0, 7);
  }
  /* drawn up, its feet are pulled in under it; only ground covered lets them out again, or they would slide */
  if(!alert) P.gath*=Math.exp(-v*dt/0.45); else if(bodyGo) ease("gath",0.8,11);
  ease("kill",kill?1:0,6); ease("knock",m.knockAnim>0?1:0,11); ease("drag",clamp(P.vs/7,0,1),3);
  /* the wires crawl faster when it is coming for you */
  u.WR.t.value+=dt*(1.6+2.8*Math.max(P.agit,0.6*P.rise));
  u.WR.a.value=1+1.2*P.agit;

  /* ---- the feet: phase from ground covered, in strides ---- */
  const S=lerp(1.16,1.70,r), D=lerp(0.60,0.38,r), off=lerp(0.5,0.40,Math.max(0.5*w,r));
  m.anim+=v*dt*(P.cad+D/S)/2; P.cad=D/S;
  const ph=m.anim-Math.floor(m.anim), h=lerp(0.09,0.15,r);
  footAt(FOOT.L,ph,S,D,h,P); footAt(FOOT.R,(ph+off)%1,S,D,h,P);
  if(P.kill>0.5){ FOOT.L.z=0.10; FOOT.R.z=-0.42; FOOT.L.y=FOOT.R.y=0; FOOT.L.p=0; FOOT.R.p=0.35; }
  const width=0.065+0.12*P.kill, sway=Math.cos(TAU*(ph-D/2));
  const hx=lerp(0.035,0.085,r)*w*sway+0.03*(1-w)*(1-P.rise)*(1-P.kill);
  let hip=P.hip;
  for(const k in FOOT){ const f=FOOT[k];
    f.z=f.z*(1-P.gath)+P.hz*0.7-0.10*P.agit*(1-P.kill); f.p=lerp(f.p,0.62,P.rise);
    const air=f.y, cp=Math.cos(f.p), sp=Math.sin(f.p);
    f.y+=ANKLE*cp+BALL*sp; f.z+=BALL*(1-cp)+ANKLE*sp;
    /* a planted leg must reach the floor; a foot in the air can fall short of its mark */
    const dz=f.z-P.hz; hip=Math.min(hip,f.y+1.5*air+Math.sqrt(2.105-Math.min(dz*dz,1.2)));
  }
  /* the hips go down at once and come up slower, or a foot leaving the floor jerks them */
  hip=P.hl=kill?hip:Math.min(hip,P.hl+(hip-P.hl)*(1-Math.exp(-dt*18)));
  /* ---- the trunk: from the hips to the rail ---- */
  B.hips.position.set(hx,hip+0.06,P.hz);
  pHead.set(P.x,P.y,P.z-0.24*P.knock);
  pA.copy(pHead).sub(B.hips.position);
  let reach=pA.length(); if(reach>1.60){ pA.multiplyScalar(1.60/reach); pHead.copy(B.hips.position).add(pA); reach=1.60; }
  const Ln=0.28, cb=(1.166+reach*reach-Ln*Ln)/(2.16*reach);
  const th=clamp((Math.atan2(pA.z,pA.y)-(cb<1?Math.acos(cb):0))/0.80,-0.25,1.45), lean=-Math.asin(clamp(pA.x/reach,-0.5,0.5));
  /* ---- the arms, before the chest that has to follow them ---- */
  const kick=clamp(P.v0-v,-2.5,2.5); P.v0=v;
  if(dt>0){                                  // exact pendulum step: the same swing at any frame rate
    const W0=3.3, Z=0.16, wd=W0*Math.sqrt(1-Z*Z), x0=-0.10*w-0.10*r+0.05*w*Math.sin(TAU*ph);
    P.pendV=clamp(P.pendV+kick*0.38,-1.6,1.6);
    const e=Math.exp(-Z*W0*dt), c=Math.cos(wd*dt), s=Math.sin(wd*dt), d0=P.pend-x0, q=(P.pendV+Z*W0*d0)/wd;
    P.pend=x0+e*(d0*c+q*s); P.pendV=e*(P.pendV*c-(W0*W0*d0+Z*W0*P.pendV)/wd*s);
  }
  for(const k in DIR){
    const A=ARM[k], sg=A.sg, d=DIR[k], L=sg>0, p=P.pend, stiff=P.rise;
    /* calm: plumb, both together. Alert: the hands turn out, a little off the body */
    for(let i=0;i<5;i++){
      const a=p*(1+0.22*i)+CURL[i]*(1-0.7*stiff)*(L?1:1.35);
      d[i].set(sg*(0.045+0.13*stiff-(i>0?0.05*(1-stiff):0)),-Math.cos(a),Math.sin(a)).normalize();
    }
    const ag=P.agit*(1-P.kill);
    if(ag>0.002) armKey(k,t,L?0.46:0.59,d,ag,sg);
    if(P.kill>0.002) for(let i=0;i<5;i++){ pB.copy(ARM_KILL[k][i]); pB.x*=sg; d[i].lerp(pB,P.kill); }
    if(!L&&P.knock>0.002){ const rap=Math.sin(t*26)*0.16; for(let i=0;i<5;i++){ pB.copy(KNOCK[i]); pB.x*=sg; if(i===1) pB.z+=rap; d[i].lerp(pB,P.knock); } }
  }
  const ty=-0.24*(DIR.L[0].z-DIR.R[0].z)*P.agit;
  const hyaw=-0.15*w*Math.cos(TAU*ph);
  rot(B.hips, th*0.30, hyaw, lean*0.3-0.05*w*sway);
  rot(B.spine,th*0.30, ty*0.4-hyaw*0.5, lean*0.3+0.03*w*sway);
  rot(B.chest,th*0.40, ty*0.6-hyaw*0.5, lean*0.4+0.02*w*sway+0.045*(1-P.rise));
  qHip.copy(B.hips.quaternion); qSpn.copy(qHip).multiply(B.spine.quaternion); qChe.copy(qSpn).multiply(B.chest.quaternion);
  pC.copy(B.spine.position).applyQuaternion(qHip).add(B.hips.position);
  pC.add(pA.copy(B.chest.position).applyQuaternion(qSpn));                    // pC: the chest joint, until the leads
  pNeck.copy(B.neck.position).applyQuaternion(qChe).add(pC);
  /* the neck bows up out of the shoulders and takes whatever length is left */
  pMid.copy(pNeck).add(pHead).multiplyScalar(0.5).add(pA.set(0,0.62,0.03).applyQuaternion(qChe).multiplyScalar(0.07));
  pA.copy(pMid).sub(pNeck); let l=pA.length()||1e-3; pA.multiplyScalar(1/l);
  _a.setFromUnitVectors(UP,pA); B.neck.quaternion.copy(_b.copy(qChe).invert()).multiply(_a); B.neck2.position.set(0,l,0);
  pA.copy(pHead).sub(pMid); l=pA.length()||1e-3; pA.multiplyScalar(1/l);
  qPar.setFromUnitVectors(UP,pA); B.neck2.quaternion.copy(_a.invert()).multiply(qPar); B.head.position.set(0,l,0);

  /* ---- the head's own aim. It is the LAST thing to turn: the body squares up
     to you first, and the head keeps looking where it was, then is simply on
     you. Calm, it holds one bearing in the room and re-poses to the next ---- */
  const by=m.mesh.rotation.y; if(P.yaw===null){ P.yaw=by; P.hy=P.h0=P.h1=by; }
  if(calm){
    if(t>=P.hN||Math.abs(wrap(P.h1-by))>0.95){
      const at=t>=P.hN&&t-P.hN<0.1?P.hN:t, n=++P.hK;
      P.h0=P.hy; P.r0=P.roll; P.hT=at; P.hN=at+1.1+2.9*hash(n*5.1);
      P.h1=by+(hash(n*2.9)<0.5?-1:1)*(0.12+0.5*hash(n*7.7)); P.r1=(hash(n*3.3)-0.35)*0.72;
    }
  } else if(kill||(chase&&P.hT<t-mt)||(alert&&mt>0.36&&P.hT<t-mt)){ P.h0=P.hy; P.r0=P.roll; P.hT=t; P.hN=0; P.r1=kill?0.30:alert?0.42:0.07; }
  if(!calm&&P.hN===0) P.h1=by;
  const sn=kill?1:snap(t-P.hT,0.13);
  P.hy=P.h0+wrap(P.h1-P.h0)*sn; P.roll=lerp(P.r0,P.r1,sn);
  _e.set(P.pitch,clamp(wrap(P.hy-by),-1.35,1.35),P.roll,"YXZ");
  _b.setFromEuler(_e).premultiply(_a.copy(qPar).invert());
  _e.setFromQuaternion(_b,"XYZ");
  const rest=B.head.userData.rest||(B.head.userData.rest=[0,0,0]);
  rest[0]=_e.x; rest[1]=_e.y; rest[2]=_e.z;
  if(kill) rot(B.head,rest[0],rest[1],rest[2]);
  B.head.scale.setScalar(1+0.35*P.kill);     // one frozen frame, and nobody can swear it was smaller
  B.maw.scale.set(1+P.gape*0.45, 1+P.gape*0.9, 1);

  /* ---- set the arms ---- */
  for(const k in DIR){
    const A=ARM[k], sg=A.sg, d=DIR[k], clav=B["clav"+k];
    rot(clav,0,0,sg*0.22*P.hunch-0.04*(1-P.rise)*(1-P.kill));
    qPar.copy(qChe).multiply(clav.quaternion);
    pB.copy(clav.position).applyQuaternion(qChe).add(pC).add(pA.copy(B["upper"+k].position).applyQuaternion(qPar));
    /* the elbow and the wrist give before a hand goes through the carpet */
    if(P.kill<0.5) for(let n=0;n<4;n++){
      let y=pB.y, low=9; for(let i=0;i<5;i++){ y+=A[LEN[i]]*d[i].y; low=Math.min(low,y); }
      if(low>0.05) break;
      const up=(0.06-low)*0.85; for(let i=1;i<5;i++){ d[i].y=Math.min(d[i].y+up,0.2); d[i].z+=(d[i].z<-0.15?-1:1)*0.35*up; d[i].normalize(); }
    }
    const fan=1.4*Math.max(P.agit,P.kill);   // the fingers spread across your view, not along it
    for(let i=0;i<5;i++){ aim(B[ARM_B[i]+k],d[i]); if(i===2){ _a.setFromAxisAngle(UP,sg*fan); B["hand"+k].quaternion.multiply(_a); qPar.multiply(_a); } }
  }
  /* ---- set the legs: two bones onto a planted foot, the knee ahead ---- */
  for(const k in FOOT){
    const f=FOOT[k], sg=ARM[k].sg, th0=B["thigh"+k];
    pA.copy(th0.position).applyQuaternion(qHip).add(B.hips.position);
    pB.set(sg*width+hx*0.35,f.y,f.z).sub(pA);
    const L=clamp(pB.length(),0.55,THIGH+SHIN-0.002); pB.normalize();
    const a=Math.acos(clamp((THIGH*THIGH+L*L-SHIN*SHIN)/(2*THIGH*L),-1,1)), kn=Math.PI-Math.acos(clamp((THIGH*THIGH+SHIN*SHIN-L*L)/(2*THIGH*SHIN),-1,1));
    qLeg.setFromEuler(_e.set(Math.atan2(-pB.z,-pB.y),0,Math.asin(clamp(pB.x,-1,1)),"XYZ"));
    qLeg.multiply(_a.setFromAxisAngle(UP,sg*(0.10+0.18*P.kill))).multiply(_a.setFromAxisAngle(XA,-a));
    th0.quaternion.copy(_a.copy(qHip).invert()).multiply(qLeg);
    B["shin"+k].quaternion.setFromAxisAngle(XA,kn);
    qLeg.multiply(B["shin"+k].quaternion).invert();
    B["foot"+k].quaternion.setFromAxisAngle(XA,f.p).premultiply(qLeg);
  }
  /* ---- the leads: hung from the back, solved so the last length always lies
     on the carpet, thrown wide when it turns ---- */
  if(dt>0){ const d=wrap(by-P.yaw); P.yaw=by; ease("swing",clamp(d/dt*0.10,-0.5,0.5),4); }
  const top=pA.copy(B.lineL0.position).applyQuaternion(qChe).add(pC).y;
  _b.copy(qChe).invert();
  for(const k in ARM){
    const sg=ARM[k].sg, wv=Math.sin(TAU*ph+sg)*0.05*w, a0=0.10+0.20*P.drag+wv, a1=0.20+0.34*P.drag-wv;
    const a2=Math.acos(clamp((top-0.065-0.85*Math.cos(a0)-0.95*Math.cos(a1))/0.95,-0.2,1));
    B["line"+k+0].quaternion.setFromEuler(_e.set(a0,0,sg*0.05-P.swing,"XYZ")).premultiply(_b);
    rot(B["line"+k+1], a1-a0, 0, -P.swing*0.6);
    rot(B["line"+k+2], a2-a1, 0, sg*0.06);
    rot(B["line"+k+3], Math.PI/2-a2, 0, sg*0.22-P.swing);
  }
  if(m.knockAnim>0) m.knockAnim-=dt;
}
/* head twitch, an offset on the rest the pose just set. Alone, it is one wrong
   angle, taken in an instant and HELD; coming for you, a short burst of them.
   Rare and brief on purpose: the steadier the head, the worse the body. */
export function twitchHead(dt,agitated){
  const m=monster, H=m.mesh.userData.B.head, r=H.userData.rest||[0,0,0.16];
  const tw=H.userData.tw||(H.userData.tw=[0,0,0]);
  if(m.twitchDur>0){
    m.twitchDur-=dt;
    const j=(agitated?Math.floor(performance.now()/1000*14):0)+m.twitchSeed;
    tw[0]=(hash(j*2.3+71)-0.5)*0.35; tw[1]=(hash(j)-0.5)*0.8; tw[2]=(hash(j*1.7+13)-0.5)*0.7;
    if(m.twitchDur<=0) m.twitchT = agitated? rand(0.7,1.9) : rand(3.5,9);
  } else {
    const settle=Math.pow(0.001,dt);          // snap back to rest fast
    tw[0]*=settle; tw[1]*=settle; tw[2]*=settle;
    m.twitchT-=dt;
    if(m.twitchT<=0){
      m.twitchDur = agitated? rand(0.12,0.30) : rand(0.3,1.1);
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
    for(const s of monster.mesh.userData.aura) s.scale.setScalar(1+0.05*monster.escalation);
    auraTo(watch.air);
  }
}
function auraTo(k){
  k*=1+0.05*monster.escalation;
  for(const s of monster.mesh.userData.aura) s.material.opacity=s.userData.baseOp*k;
}
/* ---------------- what the player can see ---------------- */
/** Is the straight line a→b clear of wall? Exact: every cell it passes through. */
export function sightLine(ax,az,bx,bz){
  const x0=ax/CELL+W/2, y0=az/CELL+H/2, dx=bx/CELL+W/2-x0, dy=bz/CELL+H/2-y0;
  let cx=Math.floor(x0), cy=Math.floor(y0);
  const sx=dx>0?1:-1, sy=dy>0?1:-1, ix=dx?Math.abs(1/dx):Infinity, iy=dy?Math.abs(1/dy):Infinity;
  let tx=dx?((dx>0?cx+1:cx)-x0)/dx:Infinity, ty=dy?((dy>0?cy+1:cy)-y0)/dy:Infinity;
  for(;;){
    if(isWall(cx,cy)) return false;
    if(Math.min(tx,ty)>=1) return true;
    if(tx<ty){ tx+=ix; cx+=sx; } else { ty+=iy; cy+=sy; }
  }
}
const BODY_R=0.55, FOG_END=55, FINE=18;
/** How much of a body at (x,z) is clear of the walls from `eye` {x,z,yaw,half}:
    0 none … 7 all its width. Outside the view it is 0, unless `round`. A `rays`
    of FINE finds the chink a hand's width across that the seven step over. */
export function witness(eye,x,z,round=false,rays=3){
  const dx=x-eye.x, dz=z-eye.z, d=Math.hypot(dx,dz);
  if(d>FOG_END) return 0;
  if(d<1.2) return 7;
  if(!round && Math.abs(wrap(Math.atan2(-dx,-dz)-eye.yaw))>eye.half+1.6/d) return 0;   // an arm's length past the edge of the frame
  const px=-dz/d*BODY_R, pz=dx/d*BODY_R;
  let n=0;
  for(let k=-rays;k<=rays;k++) if(sightLine(eye.x,eye.z,x+px*k/rays,z+pz*k/rays)) n++;
  return n;
}
const PEEK_R=0.45, BODY_H=3.3;
/** The same for the watcher, who minds the top and bottom of the frame too:
    0 none … 3 all of its width. eye={x,y,z,yaw,pitch,th,tw}: th and tw are the
    tangents of half the view, up and across (tw=Infinity looks every way). */
function glimpse(eye,x,z){
  const dx=x-eye.x, dz=z-eye.z, d=Math.hypot(dx,dz);
  if(d>FOG_END) return 0;
  if(d<1.2) return 3;
  const s=Math.sin(eye.yaw), c=Math.cos(eye.yaw), all=eye.tw===Infinity;
  const fwd=-dx*s-dz*c, side=dx*c-dz*s;
  let deep=fwd;
  if(!all){
    const cp=Math.cos(eye.pitch), sp=Math.sin(eye.pitch);
    const top=(BODY_H-eye.y), low=-eye.y, zt=fwd*cp+top*sp+PEEK_R, zl=fwd*cp+low*sp+PEEK_R;   // reckoned from its near side
    deep=Math.max(zt,zl);
    if(deep<=0) return 0;
    if(zt>0&&top*cp-fwd*sp<-eye.th*zt) return 0;     // all of it under the frame
    if(zl>0&&low*cp-fwd*sp> eye.th*zl) return 0;     // or over it
  }
  const px=-dz/d*PEEK_R, pz=dx/d*PEEK_R;
  let n=0;
  for(let k=-1;k<=1;k++){
    if(!all&&Math.abs(side+k*PEEK_R)>eye.tw*deep) continue;
    if(sightLine(eye.x,eye.z,x+px*k,z+pz*k)) n++;
  }
  return n;
}
/* SEEN is what makes it leave, and only that. Whether it may be somewhere else
   the next frame is asked of glimpse and witness, to which a sliver is a sighting. */
const SEEN_SHARE=0.30;                 // of its width, inside the frame and clear of the rock
const SEEN_LEFT=1.2;                   // of 255: a tenth of what it takes out of the dark at arm's length
const SEEN_EDGE=0.05;                  // of the frame, each side: nobody is looking there
const SEEN_FAR=25;                     // past this it is a shape in the dark, and nobody is sure of one
/** How much of the width of a body at (x,z) the eye has, 0…1. */
export function shareInView(eye,x,z){
  const dx=x-eye.x, dz=z-eye.z, d=Math.hypot(dx,dz);
  if(d>FOG_END) return 0;
  if(d<1.2) return 1;
  const s=Math.sin(eye.yaw), c=Math.cos(eye.yaw), cp=Math.cos(eye.pitch), sp=Math.sin(eye.pitch);
  const fwd=-dx*s-dz*c, side=dx*c-dz*s, top=BODY_H-eye.y, zt=fwd*cp+top*sp, zl=fwd*cp-eye.y*sp;
  if(Math.max(zt,zl)<=0) return 0;
  if(zt>0&&top*cp-fwd*sp<-eye.th*zt) return 0;
  if(zl>0&&-eye.y*cp-fwd*sp>eye.th*zl) return 0;
  let n=0;
  for(let k=0;k<20;k++){
    const o=((k+0.5)/10-1)*PEEK_R, ox=-dz/d*o, oz=dx/d*o;
    if(Math.abs(side+ox*c-oz*s)>eye.tw*(1-2*SEEN_EDGE)*Math.max(zt,zl)) continue;
    if(sightLine(eye.x,eye.z,x+ox,z+oz)) n++;
  }
  return n/20;
}
/** What the picture has of it, in 255ths: how far a body this `solid` moves the
    pixels it covers. Fitted to renders with it there and not there: in the dark
    it blots out the fog's own colour, against a lit wall it blots out the wall. */
export function leftToSee(eye,x,z,solid){
  const t=clamp((Math.hypot(x-eye.x,z-eye.z)-5.4)/49.6,0,1), clear=1-t*t*(3-2*t);
  return solid*(4.5*clear+68*backdrop(eye,x,z,0));
}
const isSeen=(eye,x,z,solid)=>Math.hypot(x-eye.x,z-eye.z)<=SEEN_FAR && leftToSee(eye,x,z,solid)>=SEEN_LEFT && shareInView(eye,x,z)>=SEEN_SHARE;
const _eye={x:0,y:0,z:0,yaw:0,pitch:0,th:1,tw:1,half:1}, _next={};
export function playerEye(){
  const o=_eye;
  o.x=camera.position.x; o.y=camera.position.y; o.z=camera.position.z;
  o.yaw=camera.rotation.y; o.pitch=camera.rotation.x;
  o.th=Math.tan(camera.fov*Math.PI/360); o.tw=o.th*camera.aspect; o.half=Math.atan(o.tw);
  return o;
}
/* how much lamplight a body at (x,z) has on it and on the wall it is seen
   against: 0 is the dark, about 1 is a lamp's own pool */
function lampAt(eye,x,z){
  const dx=x-eye.x, dz=z-eye.z, d=Math.hypot(dx,dz)||1, ux=dx/d, uz=dz/d;
  let r=d; const end=Math.min(d+16,40);
  while(r<end){ const c=worldToCell(eye.x+ux*(r+0.5),eye.z+uz*(r+0.5)); if(isWall(c.cx,c.cy)) break; r+=0.5; }
  const hx=eye.x+ux*r, hz=eye.z+uz*r;
  let on=0, back=0;
  for(const L of lights){
    const a=Math.hypot(L.world.x-x,L.world.z-z), b=Math.hypot(L.world.x-hx,L.world.z-hz); if(a>8&&b>8) continue;
    const reach=clamp((LIGHT_BIND_RADIUS-Math.hypot(L.world.x-eye.x,L.world.z-eye.z))/(LIGHT_BIND_RADIUS-LIGHT_FADE_START),0,1), I=(L.warm?0.5:L.bright)*reach;
    if(a<8) on+=I*Math.pow(1-a/8,1.5);
    if(b<8) back+=I*Math.pow(1-b/8,1.5);
  }
  return Math.max(on,back);
}

/* ---------------- the other manner: it follows ----------------
   Until it comes for you it follows you, on its own legs, by ways you cannot
   see down. It keeps rock between itself and your eye, waits only where it is
   hidden, and now and then crosses an opening at the dark end of what you are
   looking at. Noticed, it is already going: on behind the next thing, thinning
   as it goes; and once that sighting is over and nobody could see it, it is a
   long way off with the walk back to make. Otherwise the lamps have failed along
   the whole way it came, so they are down before there is anything to see. */
/* one row per objective cleared: seconds between crossings, metres it lets
   itself be seen at, cells it will cross in view, seconds it lingers once
   noticed, seconds to fade, how solid it is by cover and in the open, and its
   pace when it is unseen and has ground to make up */
const NERVE=[
  {gap:[18,32], near:20.5, far:36, run:2, linger:0.40, fade:1.3, by:0.68, open:0.00, pace:5.4},
  {gap:[14,26], near:19.5, far:35, run:2, linger:0.60, fade:1.5, by:0.76, open:0.06, pace:5.8},
  {gap:[10,20], near:18.5, far:33, run:2, linger:0.80, fade:1.8, by:0.84, open:0.12, pace:6.2},
  {gap:[7,14],  near:17.5, far:31, run:3, linger:1.05, fade:2.1, by:0.92, open:0.20, pace:6.6},
  {gap:[4,10],  near:16.5, far:29, run:3, linger:1.30, fade:2.4, by:1.00, open:0.28, pace:7.0}];
const nerve=()=>NERVE[Math.min(NERVE.length-1,monster.escalation)];
/** The per-objective numbers, and where it is up to: read by the tests. */
export const stalk={after:false, mode:"trail", next:20, think:0, wait:0, noticed:0, spot:0, view:false, met:false, dark:0, ease:0, run:null, going:false, hid:0, solid:1, rows:NERVE};
function resetStalk(){
  const s=stalk, g=nerve().gap;
  s.after=false; s.mode="trail"; s.next=rand(g[0],g[1])*0.6; s.think=s.wait=s.noticed=s.spot=s.hid=s.dark=0; s.going=s.view=s.met=false; s.solid=0; s.run=null;
}
/** All of it there at once, for the scripted shots and the kill. */
export function monsterWhole(){
  const u=monster.mesh.userData;
  stalk.solid=1; u.WR.f.value=1; u.body.visible=true; u.body.material.opacity=1; monster.lurk=monster.kept=false;
  watch.air=1; auraTo(1);
}
/* one look over the floor from where the player stands: what they could see if
   they turned (1 hidden · 2 seen, with cover a step away · 3 seen, in the
   open), and the least conspicuous way from here to everywhere */
const N=W*H, _see=new Uint8Array(N), _cost=new Float32Array(N), _from=new Int16Array(N), _hk=new Float32Array(N*9), _hv=new Int16Array(N*9);
const STEP=[[1,0],[0,1],[-1,0],[0,-1],[1,1],[-1,1],[-1,-1],[1,-1]];
const cellX=k=>(k%W-W/2+0.5)*CELL, cellZ=k=>(((k/W)|0)-H/2+0.5)*CELL;
function survey(m,eye,near){
  for(let k=0;k<N;k++){
    const cx=k%W, cy=(k/W)|0;
    if(isWall(cx,cy)){ _see[k]=0; continue; }
    const x=cellX(k), z=cellZ(k);
    _see[k]=Math.hypot(x-eye.x,z-eye.z)<FOG_END && sightLine(eye.x,eye.z,x,z)? 3 : 1;
  }
  for(let k=0;k<N;k++) if(_see[k]===3 && (_see[k+1]===1||_see[k-1]===1||_see[k+W]===1||_see[k-W]===1)) _see[k]=2;
  _cost.fill(Infinity); _from.fill(-1);
  const c=worldToCell(m.pos.x,m.pos.z), s=c.cy*W+c.cx;
  let n=0;
  const push=(c0,v)=>{ let i=n++; while(i){ const p=(i-1)>>1; if(_hk[p]<=c0) break; _hk[i]=_hk[p]; _hv[i]=_hv[p]; i=p; } _hk[i]=c0; _hv[i]=v; };
  _cost[s]=0; push(0,s);
  while(n){
    const c0=_hk[0], k=_hv[0], lk=_hk[--n], lv=_hv[n];
    let i=0; for(;;){ let j=2*i+1; if(j>=n) break; if(j+1<n&&_hk[j+1]<_hk[j]) j++; if(_hk[j]>=lk) break; _hk[i]=_hk[j]; _hv[i]=_hv[j]; i=j; } _hk[i]=lk; _hv[i]=lv;
    if(c0>_cost[k]) continue;
    const cx=k%W, cy=(k/W)|0;
    for(let q=0;q<8;q++){
      const ox=STEP[q][0], oy=STEP[q][1], j=(cy+oy)*W+cx+ox;
      if(isWall(cx+ox,cy+oy) || (q>3&&(isWall(cx+ox,cy)||isWall(cx,cy+oy)))) continue;
      const close=Math.hypot(cellX(j)-eye.x,cellZ(j)-eye.z)<near? 30:0;
      const c1=c0+(q>3?5.66:4)+(_see[j]===3?36:_see[j]===2?7:0)+close;
      if(c1<_cost[j]){ _cost[j]=c1; _from[j]=k; push(c1,j); }
    }
  }
}
const pt=k=>({x:cellX(k),z:cellZ(k)});
function wayTo(k){
  const p=[]; for(let i=k;i>=0&&_from[i]>=0;i=_from[i]) p.push({x:cellX(i),z:cellZ(i)});
  return p.length? p.reverse() : [pt(k)];
}
/* the nearest place out of sight, and not toward the player */
function nearestCover(d,eye){
  let best=-1, bs=Infinity;
  for(let k=0;k<N;k++) if(_see[k]===1 && _cost[k]<bs+20){
    if(_cost[k]===0 && Math.hypot(cellX(k)-monster.pos.x,cellZ(k)-monster.pos.z)<0.6) continue;
    const e=Math.hypot(cellX(k)-eye.x,cellZ(k)-eye.z), s=_cost[k]+Math.max(0,d-e)*4;
    if(s<bs){ bs=s; best=k; }
  }
  return best;
}
/* somewhere hidden to go on following from: about the right way off, beside an
   opening, off to one side or behind rather than ahead */
function followSpot(eye,r){
  const want=(r.near+r.far)/2+1, v=Math.hypot(STATE.velX,STATE.velZ), lead=v>1?2:0, px=eye.x+STATE.velX*lead, pz=eye.z+STATE.velZ*lead;
  let best=-1, bs=Infinity;
  for(let k=0;k<N;k++) if(_see[k]===1 && _cost[k]<400){
    const x=cellX(k), z=cellZ(k), dx=x-px, dz=z-pz, d=Math.hypot(dx,dz);
    if(d<r.near-3||d>r.far+8) continue;
    const edge=_see[k+1]===2||_see[k-1]===2||_see[k+W]===2||_see[k-W]===2;
    const s=Math.abs(d-want)*1.2+_cost[k]*0.35-(edge?5:0)+rand(0,7)+(v>1? (STATE.velX*dx+STATE.velZ*dz)/(v*d)*4 : 0);
    if(s<bs){ bs=s; best=k; }
  }
  return best;
}
/* an opening to cross: in from cover, one or two cells the player can see, and
   out behind cover, all of it dark, in the part of the room they are facing */
function crossing(eye,r){
  /* where they are walking, or where they are looking if they have stopped */
  const face=Math.hypot(STATE.velX,STATE.velZ)>1? Math.atan2(-STATE.velX,-STATE.velZ) : eye.yaw;
  let best=null, bs=-9;
  for(let v=0;v<N;v++){
    if(_see[v]!==2) continue;
    const x=cellX(v), z=cellZ(v), d=Math.hypot(x-eye.x,z-eye.z); if(d<r.near||d>r.far) continue;
    const off=Math.abs(wrap(Math.atan2(-(x-eye.x),-(z-eye.z))-face)); if(off>eye.half*0.9) continue;
    const lamp=lampAt(eye,x,z); if(lamp>0.18) continue;
    for(let q=0;q<4;q++){
      const o=STEP[q][0]+STEP[q][1]*W, a=v-o; if(_see[a]!==1||_cost[a]>90||(_cost[a]>0&&_from[a]===v)) continue;
      const seen=[v]; while(seen.length<r.run&&_see[v+o*seen.length]===2) seen.push(v+o*seen.length);
      const n=seen.length, e=seen[n-1];
      for(let w=0;w<3;w++){                         // straight on, or round a corner
        const t=w? STEP[(q+(w>1?3:1))%4] : STEP[q], b=e+t[0]+t[1]*W;
        if(_see[b]!==1) continue;
        const s=2+n*0.3-off*0.5-Math.abs(lamp-0.08)*5-_cost[a]*0.09-(w?0.4:0)+(stalk.run&&stalk.run.a===a? 1.5:0)+rand(0,0.4);   // it keeps to the one it has set out for
        if(s>bs){ bs=s; best={a, v:seen, b}; }
      }
    }
  }
  return best;
}
/* breaking off, it would rather not: it has to be a good deal nearer than its
   reach, or run at, before it turns on you */
const shy=d=>(stalk.mode==="cross"||stalk.mode==="slip"||stalk.view) && d>15 && !(STATE.sprinting&&STATE.moving);
/* one frame of following. Leaves a path for the legs and returns the pace */
function followPlayer(m,dt,d,eye,shown,seen){
  const s=stalk, r=nerve();
  s.next-=dt; s.think-=dt;
  s.view=shown; s.spot=seen? s.spot+dt : 0;
  if(s.spot>=NOTICE_T) s.met=true;
  s.dark= s.met&&hiddenFrom(eye,m.pos.x,m.pos.z)? s.dark+dt : 0;
  if(s.dark>DARK_T&&leave(m,eye)) return r.pace;
  if(m.knockMove) return 2;
  const bare=witness(eye,m.pos.x,m.pos.z,true)>0;            // would be seen, if they turned
  if(s.mode==="cross"){
    if(m.path.length) return s.going? 3.0 : 2.2;
    s.mode="trail"; s.next=rand(r.gap[0],r.gap[1]); s.think=0;
  }
  if(bare&&!m.path.length) s.think=0;
  if(s.spot>=NOTICE_T && s.mode!=="slip"){ s.mode="slip"; s.going=true; s.think=0; }
  if(s.think<=0){
    s.think=0.45;
    survey(m,eye,r.near-3);
    if(s.mode==="slip"){
      if(!bare){ s.mode="trail"; s.wait=rand(1,3); m.path=[]; }
      else { const k=nearestCover(d,eye); if(k>=0) m.path=wayTo(k); }
    }
    if(s.mode==="trail"){
      /* chosen again at every look: the player has moved, and so have the shadows */
      const c=s.run= s.next<=0? crossing(eye,r) : null;
      if(c&&_cost[c.a]===0&&!bare){
        const v=c.v[0];
        if(Math.abs(wrap(Math.atan2(-(cellX(v)-eye.x),-(cellZ(v)-eye.z))-eye.yaw))<eye.half*0.9){ s.mode="cross"; m.path=[...c.v.map(pt),pt(c.b)]; }
      } else if(c) m.path=wayTo(c.a);
      else if(bare? !m.path.length : (s.wait-=0.45)<0||d>r.far+6||d<r.near-3){
        const k=followSpot(eye,r);
        if(k>=0){ m.path=wayTo(k); s.wait=rand(2.5,6); }
        else if(bare){ const j=nearestCover(d,eye); if(j>=0) m.path=wayTo(j); }
      }
    }
  }
  if(s.mode==="slip") return 3.4;
  if(s.next<=0) return r.pace;
  return d>r.near? (d>r.far? r.pace:4.4) : 3.4;                 // unseen, it keeps up with a walk
}
/* the sighting is over and nobody could see it go: it has the walk back to make */
function leave(m,eye){
  const s=stalk, r=nerve();
  if(!away(m,eye)) return false;
  m.mesh.userData.body.material.opacity=1; watch.sink=0;      // it thins through its wires, not as the watcher does
  s.mode="trail"; s.next=Math.max(s.next,rand(r.gap[0],r.gap[1])*0.5); s.think=s.wait=s.dark=s.noticed=0; s.met=s.going=false;
  s.solid=0; s.ease=SINK_T; m.ease=true;
  return true;
}
/* how much of it is there to be seen. Out of sight that is settled at once; in
   sight it only ever changes as a gradient. The dark it stands in is not
   touched: the lamps and the aura are at full strength round nothing at all. */
function thinBody(m,dt,d,eye,shown,seen){
  const s=stalk, r=nerve(), u=m.mesh.userData;
  if(s.after) s.solid=Math.min(1,s.solid+dt/0.35);
  else {
    const c=worldToCell(m.pos.x,m.pos.z), k=c.cy*W+c.cx, lamp=lampAt(eye,m.pos.x,m.pos.z);
    const cover=_see[k]===3&&s.mode!=="cross"? r.open : r.by;
    if(shown){
      s.hid=0;
      const off=Math.abs(wrap(Math.atan2(-(m.pos.x-eye.x),-(m.pos.z-eye.z))-eye.yaw));
      if(seen&&off<0.45&&s.solid>0.1) s.noticed+=dt;
      if(s.noticed>r.linger+NOTICE_T) s.going=true;
    } else if((s.hid+=dt)>0.8){ s.going=false; s.noticed=0; }
    const to=s.going||s.ease>0? 0 : cover*(1-sstep(0.1,0.26,lamp));
    const unseen=!shown&&s.hid>0.15 && (Math.abs(to-s.solid)<0.05||!witness(eye,m.pos.x,m.pos.z,false,FINE));
    s.solid= unseen? to : s.solid>to? Math.max(to,s.solid-dt/r.fade) : Math.min(to,s.solid+dt*0.4);
  }
  u.WR.f.value=s.solid; u.body.visible=s.solid>0.004;
}

/* ---------------- one manner: it watches ----------------
   It never comes for you: seeing you, hearing you and the pulse only tell it
   where to watch from next. It keeps a corner between itself and YOUR EYE, and
   what shows past it is part of a shape at the dark end of somewhere. Look at it
   and it is back behind that corner in a step, and it gives the corner up before
   you can be anywhere the corner would not cover it. Away from any corner it is
   only ever a long way off, thinning to nothing as it gives ground, and the
   nearer you are the less of it there is. Nothing about it is ever cut: it changes places only
   when nobody could see it, or there is nothing left of it to see, and the lamps
   where it is going have sunk before any of it is past the edge. Every objective
   makes it bolder. */
const SINK_T=1.75;                     // what the lamps take to follow it (SINK_V, lights.js)
const NEAR_D=7;                        // nobody gets nearer than this to a corner it is keeping
const DARK_T=0.35;                     // this long out of all sight before it changes places: a sliver of it one frame ago is still in your eye
const OUT=1.35;                        // from the edge of cover to a body's width inside it
const DEPTHS=[0.8,1.2,1.6,2.0,2.5,3.0];
const READY=0.8;                       // where it waits, unseen: a step from the edge, or you are past before it is out
const PAD=0.42;                        // rock this near its middle is in its way
const KEEP=20;                         // unseen and away from its corner, it lets you get no nearer than this
const AWAY=[25,36];                    // where it goes when a sighting is over: out of reach of its own rumble
const NOTICE_T=0.4;                    // in sight this long before it lets on: an eye takes that long to get to it
const PRESS=10;                        // its corner gone from behind it and nowhere to run: what is left of it goes by the metres inside this
const SHY=[12,20];                     // away from any corner it is never there to be seen nearer than this: what is left of it goes by the metres left
const DUCK_V=3.4;                      // back behind its corner with your eye on it: a flinch, not a walk
const FLANK_T=[0.3,0.7], FLANK_R=3;    // it leaves a corner before you can be where the corner no longer covers it: hidden, it needs less warning than leaning out
const CLOSE_T=0.85;                    // …or where it stands, at the pace you are coming
const COVER=8;                         // metres it will walk in view to one
const AIR_T=0.7;                       // its dark goes after it, so nothing jumps when it does
const LONE_T=60;                       // watching this long unseen, it may take up the other manner
/* mode: "" about its business · "wait" behind the corner while the lamps sink ·
   "peek" out past it · "back" going in again · "slip" to a corner close by ·
   "thin" caught in the open, going out where it is */
export const watch={mode:"", unseen:0, spot:0, dark:0, next:8, wait:0, sink:0, had:false, lone:0, from:1, air:1, ear:99, speed:0,
  cx:0, cz:0, wx:0, wz:0, t:1, far:0, seen:0, eyed:0, linger:0, gx:0, gz:0, hx:0, hz:0, tried:0, show:0, lit:0, wait0:0, out:true, duck:false, open:true};
/* a watcher is one step bolder than the floor is: on the first bottle's footing it was never in your part of the building */
const bold=k=>clamp((monster.escalation+1)/4,0,1)*(k[1]-k[0])+k[0];
/* at the first bottle → with everything done. B_SHOW stays clear of SEEN_SHARE, or a peek is looked at and never ends */
const B_NEXT=[11,5], B_LO=[11,9.5], B_HI=[18,16], B_SHOW=[0.42,0.72], B_LINGER=[0.12,1.1],
      B_DWELL=[2.2,5], B_FADE=[0.45,0.95], B_GO=[1.5,1.0], B_BODY=[0.80,1], B_THIN=[1.2,2.0];
/* black wire on black fog is nothing at all (2–3 of 255 at 25m, 5 at 12m). It is
   a shape only against a wall or a ceiling a lamp still reaches */
const SHOW=[15,30];                    // of 255: what a peek takes out of the picture
const SHOW_LEAST=6.5, SHOW_GIVE=0.2, SHOW_SLACK=2, SHOW_HOLD=4, SHOW_OVER=0.6;   // …and what it settles for, a second at a time, while no such corner comes up
const B_AIM=[20,25];
const solidAt=o=>1-(1-o)*(1-o);        // wire lies over wire: faded, it covers more than its opacity
function resetWatch(next){
  const q=watch;
  q.mode=""; q.had=false; q.sink=q.dark=q.unseen=q.spot=q.lone=q.tried=0; q.next=next;
}
/* how much light falls on what is behind (x,z), as seen from the eye: the wall
   the look ends on, and the floor on the way to it */
function backdrop(eye,x,z,lamp=0.4){
  const dx=x-eye.x, dz=z-eye.z, d=Math.hypot(dx,dz)||1, ux=dx/d, uz=dz/d;
  let r=d; const end=Math.min(d+20,50);
  while(r<end){ const c=worldToCell(eye.x+ux*(r+0.5),eye.z+uz*(r+0.5)); if(isWall(c.cx,c.cy)) break; r+=0.5; }
  const hx=eye.x+ux*r, hz=eye.z+uz*r;
  let s=0;
  for(const L of lights){
    const lx=L.world.x-eye.x, lz=L.world.z-eye.z, al=lx*ux+lz*uz;
    if(al>d-1&&al<r+1&&Math.abs(lx*uz-lz*ux)<1.7) s+=lamp;         // the lamp itself, over its shoulder
    const a=Math.hypot(L.world.x-hx,L.world.z-hz); if(a>8) continue;
    const reach=clamp((27-Math.hypot(L.world.x-eye.x,L.world.z-eye.z))/10,0,1);   // the light pool's own reach
    s+=(L.warm?0.5:L.bright)*Math.pow(1-a/8,1.5)*reach;
  }
  return s*clamp(1-(r-5.4)/49.6,0,1);
}
/* What the eye has behind a body standing at (x,z): the wall and the ceiling on
   the lines through it, by the pool lights as they burn this frame. With `ahead`
   it is reckoned off the fixtures instead, as they will burn once it is at that
   corner and the player has come near enough for the pool to reach them (lights.js). */
const SEE_Y=[0.45,1.1,1.75,2.4,3.0], EYE_Y=1.62, POOL_Y=WALL_H-0.5, POOL_D=11, POOL_K=2.2;
const lampOnto=(I,lx,ly,lz,nx,ny,nz,nn,reach,decay)=>{
  const l=Math.hypot(lx,ly,lz); if(l>=reach) return 0;
  const cos=(lx*nx+ly*ny+lz*nz)/(l*nn);
  return cos<=0? 0 : I*Math.pow(1-l/reach,decay)*cos;
};
export const lit={wall:0, ceil:0};
export function lightBehind(eye,x,z,ahead){
  const dx=x-eye.x, dz=z-eye.z, d=Math.hypot(dx,dz)||1, ux=dx/d, uz=dz/d;
  const sink=22*(1+0.10*monster.escalation), base=STATE.powerOn? 1.43 : 1.19;
  lit.wall=lit.ceil=0;
  for(const y of SEE_Y){
    const slope=(y-EYE_Y)/d, end=Math.min(FOG_END, slope<0? EYE_Y/-slope : slope>0? (WALL_H-EYE_Y)/slope : FOG_END);
    let r=d, px=x, pz=z, wall=false, nx=0, nz=0;
    while(r<end){
      r=Math.min(end,r+0.25); const qx=eye.x+ux*r, qz=eye.z+uz*r, c=worldToCell(qx,qz);
      if(isWall(c.cx,c.cy)){ const o=worldToCell(px,pz); nx=o.cx-c.cx; nz=o.cy-c.cy; wall=true; break; }
      px=qx; pz=qz;
    }
    if(!wall&&slope<=0) continue;                           // the floor gives a black body nothing to stand against
    const hy=wall? EYE_Y+slope*r : WALL_H, ny=wall?0:-1, nn=Math.hypot(nx,ny,nz)||1;
    let e=0;
    if(ahead) for(const L of lights){
      const lx=L.world.x-px, lz=L.world.z-pz; if(Math.abs(lx)>=POOL_D||Math.abs(lz)>=POOL_D||L.on<=0) continue;
      const k=clamp(1-Math.hypot(L.world.x-x,L.world.z-z)/sink,0,1);
      const g=lampOnto(base*L.on*(L.warm?0.5:L.bright)*(1-0.35*k),lx,POOL_Y-hy,lz,nx,ny,nz,nn,POOL_D,POOL_K);
      if(g&&sightLine(L.world.x,L.world.z,px,pz)) e+=g;
    }
    else for(const P of lightPool){
      if(P.intensity<=0) continue;
      const g=lampOnto(P.intensity,P.position.x-px,P.position.y-hy,P.position.z-pz,nx,ny,nz,nn,P.distance,P.decay);
      if(g&&sightLine(P.position.x,P.position.z,px,pz)) e+=g;
    }
    e*=clamp(1-(r-5.4)/49.6,0,1)/SEE_Y.length;
    if(wall) lit.wall+=e; else lit.ceil+=e;
  }
}
/* …and so what a body there takes out of the picture, of 255: fitted to frames
   drawn with it and without it at 150 corners, to within 2 */
const SHOW_K=[5.15,100.7,747];
export function showAt(eye,x,z,ahead){ lightBehind(eye,x,z,ahead); return SHOW_K[0]+SHOW_K[1]*lit.wall+SHOW_K[2]*lit.ceil; }
const roomFor=(x,z)=>{
  for(const [ox,oz] of [[PAD,PAD],[PAD,-PAD],[-PAD,PAD],[-PAD,-PAD]]){ const c=worldToCell(x+ox,z+oz); if(isWall(c.cx,c.cy)) return false; }
  return true;
};
const hiddenFrom=(eye,x,z)=>!witness(eye,x,z,true,FINE);
const inPool=(x,z)=>{ for(const L of lights) if(Math.hypot(L.world.x-x,L.world.z-z)<3) return true; return false; };
/* a corner is a point with rock in ONE of the four cells round it, (wx,wz) the
   way into that rock. Seen from an eye it throws a shadow; it stands `t` past
   the corner, across the edge of that shadow by `show` of its width */
const _at={x:0,z:0};
function pastCorner(eye,cx,cz,wx,wz,t,side){
  const dx=cx-eye.x, dz=cz-eye.z, d=Math.hypot(dx,dz)||1, ux=dx/d, uz=dz/d;
  let nx=-uz, nz=ux; if(nx*wx+nz*wz<0){ nx=-nx; nz=-nz; }
  _at.x=cx+ux*t+nx*side; _at.z=cz+uz*t+nz*side;
  return _at;
}
const edge=show=>PEEK_R*(1-2*show);
/* Will the corner still hide it from wherever you could be in a moment? From a ring
   of places round (ex,ez) that you could walk to, further out the way you are
   moving (vx,vz), either where it hides is out of sight, or some depth behind the
   corner is: it has only to step there */
const _ring={x:0,z:0};
function coverHolds(ex,ez,ring,vx,vz,cx,cz,wx,wz,hx,hz){
  for(let k=-1;k<8;k++){
    const sx=Math.sin(k*Math.PI/4), sz=Math.cos(k*Math.PI/4); let r=k<0? 0 : Math.max(ring,sx*vx+sz*vz);
    while(r>1&&!sightLine(ex,ez,ex+sx*r,ez+sz*r)) r-=0.75;
    if(k>=0&&r<=1) continue;
    _ring.x=ex+sx*r; _ring.z=ez+sz*r;
    if(hiddenFrom(_ring,hx,hz)) continue;
    let room=false;
    for(const t of DEPTHS){ const h=pastCorner(_ring,cx,cz,wx,wz,t,OUT); if(roomFor(h.x,h.z)&&hiddenFrom(_ring,h.x,h.z)){ room=true; break; } }
    if(!room) return false;
  }
  return true;
}
function putAt(m,x,z){
  m.pos.x=x; m.pos.z=z; m.path=[]; m.repath=0; m.curSpeed=0; m.knockMove=null; m.knockT=Math.max(m.knockT,2);
  m.mesh.position.set(x,m.mesh.position.y,z);
  watch.sink=SINK_T; m.mesh.userData.body.material.opacity=0;
}
/* choose the next corner: ahead of where the player is walking, at the last of
   the light they will see from there, with its back way already out of sight */
function takePost(m,eye){
  const q=watch, sp=Math.hypot(STATE.velX,STATE.velZ), nx={...eye}; nx.tw=Infinity;
  if(STATE.moving&&sp>1){
    let r=sp*(SINK_T+rand(0.5,2));
    while(r>1.5&&!sightLine(eye.x,eye.z,eye.x+STATE.velX/sp*r,eye.z+STATE.velZ/sp*r)) r-=1;
    nx.x+=STATE.velX/sp*r; nx.z+=STATE.velZ/sp*r;
  }
  const lo=bold(B_LO), hi=bold(B_HI), side=edge(bold(B_SHOW)), aim=bold(B_AIM);
  const least=Math.max(SHOW_LEAST,SHOW[0]-q.tried*SHOW_GIVE);
  const x0=Math.max(1,Math.floor((nx.x-hi)/CELL+W/2)), x1=Math.min(W-1,Math.ceil((nx.x+hi)/CELL+W/2));
  const y0=Math.max(1,Math.floor((nx.z-hi)/CELL+H/2)), y1=Math.min(H-1,Math.ceil((nx.z+hi)/CELL+H/2));
  let best=null, bs=-9;
  for(let gy=y0;gy<=y1;gy++) for(let gx=x0;gx<=x1;gx++){
    const x=(gx-W/2)*CELL, z=(gy-H/2)*CELL, d=Math.hypot(x-nx.x,z-nx.z);
    if(d<lo||d>hi||Math.hypot(x-eye.x,z-eye.z)<lo-1) continue;
    let n=0, wx=0, wz=0;
    for(const [a,b] of [[-1,-1],[0,-1],[-1,0],[0,0]]) if(isWall(gx+a,gy+b)){ n++; wx=a?-1:1; wz=b?-1:1; }
    if(n!==1) continue;
    const off=Math.abs(wrap(Math.atan2(-(x-nx.x),-(z-nx.z))-eye.yaw));
    if(off>0.95) continue;
    /* how far behind the corner there is room depends on the angle it is seen at */
    for(const t of [rand(0.7,1.2),rand(1.2,2.0),rand(2.0,3.0)]){
      const o=pastCorner(nx,x,z,wx,wz,t,side), ox=o.x, oz=o.z;
      if(!roomFor(ox,oz)||inPool(ox,oz)||!glimpse(nx,ox,oz)) continue;
      const h=pastCorner(nx,x,z,wx,wz,t,OUT), hx=h.x, hz=h.z;
      if(!roomFor(hx,hz)||!hiddenFrom(eye,hx,hz)||!hiddenFrom(nx,hx,hz)) continue;
      const see=showAt(nx,ox,oz,true);
      if(see<least||see>SHOW[1]) continue;
      const s=rand(0,0.5)-Math.abs(see-aim)*0.05-Math.abs(off-0.35)*0.5;
      if(s>bs&&coverHolds(nx.x,nx.z,FLANK_R+1,0,0,x,z,wx,wz,hx,hz)&&coverHolds(eye.x,eye.z,FLANK_R+1,0,0,x,z,wx,wz,hx,hz)){ bs=s; best={x,z,wx,wz,t,hx,hz}; }
    }
  }
  if(!best) return false;
  q.cx=best.x; q.cz=best.z; q.wx=best.wx; q.wz=best.wz; q.t=best.t;
  putAt(m,best.hx,best.hz);
  q.mode="wait"; q.wait=q.wait0=rand(9,14); q.show=least; q.lit=0; q.out=false; q.seen=q.eyed=0; q.linger=bold(B_LINGER)*rand(0.7,1.3)+NOTICE_T;
  return true;
}
/* …and somewhere not to be: hidden now, and hidden if they turn round */
function hide(m,eye,lo,hi){
  for(let t=0;t<90;t++){
    const a=rand(-Math.PI,Math.PI), r=rand(lo,hi+(t>45?14:0));
    const c=worldToCell(eye.x+Math.sin(a)*r,eye.z+Math.cos(a)*r);
    if(isWall(c.cx,c.cy)) continue;
    const p=cellToWorld(c.cx,c.cy);
    if(Math.hypot(p.x-eye.x,p.z-eye.z)<lo||!hiddenFrom(eye,p.x,p.z)) continue;
    putAt(m,p.x,p.z);
    if(watch.had){ watch.had=false; rollManner(); }  // that sighting is over: what comes next may be the other
    return true;
  }
  return false;
}
const away=(m,eye)=>hide(m,eye,AWAY[0],AWAY[1]);
/* caught away from any corner: the nearest place this eye does not reach, if
   it is a few strides off and not past you */
function slip(m,eye,least=SHY[0]+4){
  const q=watch, a=worldToCell(m.pos.x,m.pos.z), d=Math.hypot(m.pos.x-eye.x,m.pos.z-eye.z); let best=null, bl=1e9;
  if(d<least) return false;
  q.open=least>0;
  for(let y=-2;y<=2;y++) for(let x=-2;x<=2;x++){
    const cx=a.cx+x, cy=a.cy+y; if(isWall(cx,cy)) continue;
    const p=cellToWorld(cx,cy); if(Math.hypot(p.x-eye.x,p.z-eye.z)<d-2||!hiddenFrom(eye,p.x,p.z)) continue;
    const r=bfsPath(a.cx,a.cy,cx,cy); if(!r) continue;
    const l=r.length*CELL+Math.hypot(p.x-m.pos.x,p.z-m.pos.z);
    if(l<bl){ bl=l; best=p; }
  }
  if(!best) return false;
  setPathTo(best.x,best.z);
  if(wayLeft(m)>COVER){ m.path=[]; return false; }
  q.mode="slip"; q.wait=9; m.knockMove=null; m.pauseT=0;
  return true;
}
function wayLeft(m){
  let l=0, x=m.pos.x, z=m.pos.z;
  for(const p of m.path){ l+=Math.hypot(p.x-x,p.z-z); x=p.x; z=p.z; }
  return l;
}
/* …or none: it goes out like something you only thought was there, walking off
   the straightest way that is away from you */
function thin(m,eye,open=true){
  const q=watch, a=worldToCell(m.pos.x,m.pos.z); let best=null, bd=Math.hypot(m.pos.x-eye.x,m.pos.z-eye.z)+2;
  q.open=open;
  for(let y=-3;y<=3;y++) for(let x=-3;x<=3;x++){
    if(isWall(a.cx+x,a.cy+y)) continue;
    const p=cellToWorld(a.cx+x,a.cy+y), d=Math.hypot(p.x-eye.x,p.z-eye.z);
    if(d>bd&&corridorClear(m.pos.x,m.pos.z,p.x,p.z)){ bd=d; best=p; }
  }
  m.path=best? [best] : [];
  q.mode="thin"; q.from=m.mesh.userData.body.material.opacity; m.knockMove=null; m.pauseT=0;
}
/* out of your sight, or there is nothing left to see: it is somewhere else */
function gone(m,eye){
  const q=watch;
  if(!away(m,eye)){
    /* no hidden cell in that ring: 44m off, it is all but lost in the fog */
    const p=farOpenWorldPoint(eye.x,eye.z,44); putAt(m,p.x,p.z);
    if(q.had){ q.had=false; rollManner(); }
  }
  q.mode=""; m.pauseT=rand(3,6); q.next=q.out? bold(B_NEXT)*rand(0.7,1.3) : rand(1.5,3); q.out=true; q.lone=0;
}
/* one frame of it. True while it is keeping to cover: watchStep moves it then */
function beWatching(m,dt,d,knows){
  const q=watch, eye=playerEye(), n=glimpse(eye,m.pos.x,m.pos.z), body=m.mesh.userData.body.material.opacity;
  /* moved by a script while it stood at its corner: that corner is nothing to it */
  if((q.mode==="wait"||q.mode==="peek"||q.mode==="back")&&Math.hypot(q.cx-m.pos.x,q.cz-m.pos.z)>CELL) q.mode="";
  q.sink=Math.max(0,q.sink-dt); q.speed=0; q.duck=false;
  q.dark=hiddenFrom(eye,m.pos.x,m.pos.z)? q.dark+dt : 0;
  q.unseen=n? 0 : q.unseen+dt;                       // a head turned away can turn back
  const inSight=n>0&&isSeen(eye,m.pos.x,m.pos.z,solidAt(body));
  q.spot=inSight? q.spot+dt : 0;
  const seen=q.spot>=NOTICE_T;
  if(inSight){ q.had=true; q.lone=0; }
  else if(!n&&(q.lone+=dt)>LONE_T){ q.lone=0; rollManner(); }
  /* noticed in the open it goes out; at its corner it has the corner to go behind */
  if((seen||(n&&d<SHY[0]))&&(!q.mode||(q.mode==="slip"&&q.open))&&d<SHY[0]+4) thin(m,eye);
  if(q.mode==="thin"){
    q.speed=3.4; m.groanT=Math.max(m.groanT,1.2);
    if(body<=0&&q.air<=0) gone(m,eye);
    return q.mode!=="";
  }
  if(!q.mode){
    if(n){ if(!seen) return false; if(!slip(m,eye)) thin(m,eye); q.speed=3.4; return true; }
    /* too near, or standing where a turned head would find it */
    if(d<KEEP||(q.unseen>0.7&&!q.dark&&d<=20)){
      if(q.dark>DARK_T&&away(m,eye)) return false;     // nobody could see it go
      thin(m,eye); q.speed=3.4; return true;
    }
    if(q.unseen>0.7&&!q.dark&&away(m,eye)) return false;
    /* about to be walked in on: it is not there when you are */
    if(!q.sink&&STATE.moving&&q.dark>DARK_T){
      Object.assign(_next,eye); _next.tw=Infinity;
      _next.x+=STATE.velX*1.2; _next.z+=STATE.velZ*1.2;
      if(glimpse(_next,m.pos.x,m.pos.z)){ if(d<=20){ thin(m,eye); return true; } if(away(m,eye)) return false; }
    }
    if(knows) q.next=Math.min(q.next,bold(B_NEXT)*0.5);
    q.next-=dt;
    if(q.next>0||q.unseen<0.7||q.dark<DARK_T) return false;
    if(takePost(m,eye)) return true;
    q.next=0.3; q.tried+=0.3;
    return false;
  }
  if(q.mode==="slip"){
    q.wait-=dt; q.speed=3.4; m.groanT=Math.max(m.groanT,1.2);
    if(!m.path.length||q.wait<=0){
      if(q.dark>DARK_T) gone(m,eye); else if(!q.dark&&!slip(m,eye,q.open? undefined : 0)) thin(m,eye,q.open);
    }
    return q.mode!=="";
  }
  /* it keeps the corner between itself and wherever your eye has got to */
  m.groanT=Math.max(m.groanT,1.2); m.pauseT=0;       // a voice from that spot would be proof
  q.wait-=dt;
  const cd=Math.hypot(q.cx-eye.x,q.cz-eye.z);
  let h=pastCorner(eye,q.cx,q.cz,q.wx,q.wz,q.t,OUT);
  /* you have walked round and its shadow has swung into the wall: it finds the depth that still has room */
  if(!roomFor(h.x,h.z)) for(const t of DEPTHS){
    h=pastCorner(eye,q.cx,q.cz,q.wx,q.wz,t,OUT);
    if(roomFor(h.x,h.z)&&hiddenFrom(eye,h.x,h.z)){ q.t=t; break; }
  }
  q.hx=h.x; q.hz=h.z;
  const good=roomFor(q.hx,q.hz);
  const r=pastCorner(eye,q.cx,q.cz,q.wx,q.wz,q.t,READY), ready=roomFor(r.x,r.z), rx=ready? r.x : q.hx, rz=ready? r.z : q.hz;
  /* a corner is only worth keeping while there is still somewhere behind it, wherever you go next */
  const lead=FLANK_T[q.mode==="peek"? 1 : 0];
  const holds=good&&(q.mode==="back"||coverHolds(eye.x,eye.z,FLANK_R,STATE.velX*lead,STATE.velZ*lead,q.cx,q.cz,q.wx,q.wz,q.hx,q.hz));
  const near=Math.max(NEAR_D,(STATE.velX*(q.cx-eye.x)+STATE.velZ*(q.cz-eye.z))/(cd||1)*CLOSE_T);
  const p=pastCorner(eye,q.cx,q.cz,q.wx,q.wz,q.t,edge(bold(B_SHOW)));
  const off=Math.abs(wrap(Math.atan2(-(p.x-eye.x),-(p.z-eye.z))-eye.yaw));
  /* a flash of a failing tube is not light to stand against */
  if(q.mode!=="back"&&!q.sink) q.lit+=(showAt(eye,p.x,p.z)-q.lit)*Math.min(1,dt/SHOW_OVER);
  if(q.mode==="wait"){
    q.gx=rx; q.gz=rz;
    if(!holds||cd<Math.max(NEAR_D+2,near)||q.wait<=0){ q.mode="back"; }
    /* it does not step out under your eyes, or behind your back; and it holds on for the
       light behind it to come up, until you are nearly on it or it has waited long enough */
    else if(!q.sink&&off>0.16&&off<0.85&&roomFor(p.x,p.z)&&!inPool(p.x,p.z)&&glimpse(eye,p.x,p.z)&&q.lit<=SHOW[1]+2*SHOW_SLACK
      &&(cd<NEAR_D+SHOW_HOLD||q.wait<q.wait0*0.4||q.lit>=q.show-SHOW_SLACK)){ q.mode="peek"; q.far=cd; q.out=true; q.tried=0; }
  }
  if(q.mode==="peek"){
    q.gx=p.x; q.gz=p.z;
    if(inSight){ q.seen+=dt; if(off<0.24) q.eyed+=dt; }
    /* …and with more of it out than it meant, it does not stay to be looked at */
    if(!holds||q.eyed>q.linger||q.seen>bold(B_DWELL)||q.wait<=0||cd<near||cd<q.far-5||!roomFor(p.x,p.z)||q.lit>SHOW[1]+3*SHOW_SLACK
      ||(seen&&shareInView(eye,m.pos.x,m.pos.z)>bold(B_SHOW)+0.3)){ q.mode="back"; if(n) m.curSpeed=Math.max(m.curSpeed,2); }
  }
  if(q.mode==="back"){
    q.gx=q.hx; q.gz=q.hz;
    if(!n&&q.dark>DARK_T){
      q.seen=q.eyed=0; gone(m,eye);
      return q.mode!=="";
    }
    /* nothing behind the corner any more: the next cover, at a run */
    if(!good&&n){ if(!slip(m,eye,0)) thin(m,eye,false); q.speed=3.4; }
  }
  if(q.mode==="back"&&n) q.duck=true;
  if(q.mode==="wait"||q.mode==="peek") q.speed=1.5;
  else if(q.mode==="back") q.speed=q.duck? DUCK_V : bold(B_GO);
  return q.mode!=="";
}
/* on its own feet: it turns the way it is going before it goes, and turns to
   you again only once it is standing. A duck does not wait for the turn */
function watchStep(m,dt){
  const q=watch;
  m.knockT=Math.max(m.knockT,1.4);
  let gx=q.gx, gz=q.gz;
  if(q.mode==="slip"||q.mode==="thin"){
    while(m.path.length&&Math.hypot(m.path[0].x-m.pos.x,m.path[0].z-m.pos.z)<0.2) m.path.shift();
    if(!m.path.length) return;
    gx=m.path[0].x; gz=m.path[0].z;
  }
  const x=gx-m.pos.x, z=gz-m.pos.z, l=Math.hypot(x,z);
  if(l<(m.path.length?0.02:0.06)){
    m.curSpeed=0; m.faceAng=Math.atan2(STATE.pos.x-m.pos.x,STATE.pos.z-m.pos.z);
    return;
  }
  if(l>0.15) m.faceAng=Math.atan2(x,z);
  const step=Math.min(l,m.curSpeed*(q.duck? 1 : Math.max(0.1,Math.cos(m.faceAng-m.mesh.rotation.y)))*dt);
  m.pos.x+=x/l*step; m.pos.z+=z/l*step;
}
/* how much of it there is to see. It gathers behind cover, lets go as it draws
   off, and is all there from the moment it has you */
function veil(m,dt,free){
  const q=watch, mat=m.mesh.userData.body.material, o=mat.opacity, full=bold(B_BODY);
  m.lurk=free; m.kept=free&&(q.mode==="wait"||q.mode==="peek"||q.mode==="back");
  if(!free){ mat.opacity=Math.min(1,o+dt/0.4); return; }
  if(q.mode==="thin"){
    /* run at, it is out by arm's length: what is left of it goes by the metres left */
    const lo=q.open? SHY[0] : 2.5, hi=q.open? SHY[1] : PRESS;
    const rush=STATE.moving&&o>q.from*clamp((m.pos.distanceTo(STATE.pos)-lo)/(hi-lo),0,1);
    mat.opacity= q.dark>DARK_T? 0 : Math.max(0,o-dt*q.from/(rush? 0.45 : bold(B_THIN)));
    if(!mat.opacity) q.air=Math.max(0,q.air-dt/AIR_T);
    return;
  }
  const going=q.mode==="back"||q.mode==="slip";
  /* never gone before it is out of sight: a long way to cover is a slow fade */
  const left=q.mode==="slip"? wayLeft(m) : 0;
  const last=going&&glimpse(playerEye(),m.pos.x,m.pos.z)? Math.min(o,0.12) : 0;   // the edge of the cover takes the last of it
  let v= going? Math.max(last,o-dt*full/Math.max(bold(B_FADE),left/2.6))
    : q.mode==="wait"||q.sink? 0
    : Math.min(q.mode==="peek"? full : Math.max(0.6*full,o-dt*0.5),o+dt*full/(q.mode==="peek"?0.7:1.5));   // away from its cover it is never all there
  /* away from any corner, the nearer you are the less of it there is */
  if(!q.mode){ const most=full*clamp((m.pos.distanceTo(STATE.pos)-SHY[0])/(SHY[1]-SHY[0]),0,1); if(v>most) v=Math.max(most,o-dt*full/0.45); }
  mat.opacity=v;
}

/* ---------------- which of the two it is ----------------
   Rolled, never blended: when it wakes, each time you get away from it, when a
   watcher has been seen and gone or has watched a minute unseen, and when the
   odds move under it. The roll waits for a moment when nobody could
   see the animal, whichever way they turned, and only then is it the other. */
export const manner={next:"watch", odds:1, dark:0, rolls:0};
/* the chance that it watches; monster.pin settles it for a test */
function watchOdds(){
  if(monster.pin) return monster.pin==="watch"? 2 : -1;
  return STATE.powerOn? 0 : STATE.bottles>=3? 0.25 : STATE.bottles===2? 0.5 : 1;
}
function rollManner(){
  manner.odds=watchOdds(); manner.rolls++; manner.dark=0;
  manner.next=Math.random()<manner.odds? "watch" : "follow";
}
/* it takes up the manner it rolled, from where it is: nothing is moved here */
function takeManner(next){
  const m=monster, u=m.mesh.userData;
  m.manner=manner.next; manner.dark=0;
  m.path=[]; m.repath=0; m.knockMove=null; m.lurk=m.kept=false;
  resetStalk(); resetWatch(next);
  const watching=m.manner==="watch";
  u.body.visible=true; u.WR.f.value=watching? 1:0; u.body.material.opacity=watching? 0:1;
  if(watching) watch.sink=SINK_T;
}
function changeManner(m,dt,eye,sees){
  if(watchOdds()!==manner.odds) rollManner();        // the power comes on seconds after escalateMonster is called
  if(manner.next===m.manner) return;
  manner.dark= sees||witness(eye,m.pos.x,m.pos.z,true,FINE)? 0 : manner.dark+dt;
  /* a sighting is seen through, and the lamps catch up with it, before it is the other */
  const busy= m.manner==="watch"? watch.sink>0||(watch.mode&&watch.mode!=="wait") : stalk.mode!=="trail";
  if(manner.dark>DARK_T&&!busy){ takeManner(bold(B_NEXT)*rand(0.7,1.3)); m.pauseT=rand(3,6); }
}

/* ---- the space-fold: every ~15s (tightening 2s per objective, floored)
   it teleports 2–4 wall segments along its current route, never landing
   closer than one segment to the destination. Both ends of the fold poof
   into a knot of dark fog crossed with shear lines that dissipates over a
   second. The fold itself carries its own speed; the entity's legs were
   never the threat. Only once it has come for you. ---- */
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
  resetStalk(); resetWatch(rand(8,14)); manner.next=monster.manner;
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
  rollManner(); takeManner(rand(8,14));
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
  resetWatch(rand(12,18)); stalk.after=true;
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
  resetWatch(rand(12,18)); stalk.after=true;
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
/* what you hear of it from `d` metres off, by what it is doing: how near it
   is (0..1), the level of the proximity bed and of its breathing */
export function monsterVoiceAt(d,state,o={}){
  const prox=clamp(1-d/22,0,1);
  /* all entity noise +20% in v1.5 (bed 0.30→0.36 / 0.17→0.204) */
  o.prox=prox;
  o.bed=(state==="chase"||state==="alert")? prox*0.36 : prox*0.204;
  o.breath=state==="chase"? clamp(1-d/28,0,1)*0.54 : clamp(1-d/18,0,1)*0.29;
  return o;
}
/* the chase as sound: the bed, the breathing and your heart, for one frame.
   Both the AI and the elevator cutscene drive them through here, so handing it
   from one to the other cannot be heard. `lag` scales the time constants;
   `shut` 0..1 puts a closed door between you. */
export function monsterVoices(dt,v,pan,lag=1,shut=0){
  if(AU.ctx){
    const t=AU.ctx.currentTime;
    AU.proxGain.gain.setTargetAtTime(v.bed, t, 0.25*lag);
    AU.proxOsc.frequency.setTargetAtTime(46+v.prox*30, t, 0.4);
    AU.breathGain.gain.setTargetAtTime(v.breath, t, 0.35*lag);
    /* keep its constant sounds glued to its true direction */
    if(AU.breathPan) AU.breathPan.pan.setTargetAtTime(pan, t, 0.15);
    if(AU.proxPan)   AU.proxPan.pan.setTargetAtTime(pan*0.7, t, 0.2);
    if(shut!==AU.shut){
      AU.shut=shut;
      AU.proxLP.frequency.setTargetAtTime(lerp(240,70,shut), t, 0.08);
      AU.breathBP.frequency.setTargetAtTime(lerp(420,150,shut), t, 0.08);
    }
  }
  AU.heartTimer-=dt;
  if(v.prox>0.25 && AU.heartTimer<=0){ sfxHeartbeat(); AU.heartTimer = lerp(1.4,0.45,v.prox); }
}
const VOICE={};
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
    if(m.manner==="watch"&&(m.state==="wander"||!stalk.after)) watch.next=0;   // a watcher only comes to look
    else if(!m.rush && m.state!=="chase" && m.state!=="alert"){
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
  /* it stalks until it has you, and again once it has lost you */
  const st=stalk;
  if(m.state==="wander") st.after=false; else if(m.state==="alert"||m.state==="chase"||m.rush){ st.after=true; st.met=false; }
  m.ease=(st.ease=Math.max(0,st.ease-dt))>0;
  const eye=playerEye();
  if(m.state==="wander") changeManner(m,dt,eye,sees); else manner.dark=0;
  const watching=m.manner==="watch", free=!st.after, shown=free && !watching && witness(eye,m.pos.x,m.pos.z)>0;
  const seen=shown && isSeen(eye,m.pos.x,m.pos.z,st.solid);
  /* a watcher has no other business: no alert, hunt, chase or kill below is for it */
  const watcher=free&&watching;
  if(watcher) m.state="wander"; else watch.dark=0;
  const stood=watcher && beWatching(m,dt,d,sees||hears);      // at its corner, or on its way out of sight

  /* the way there ends at the middle of a cell, which can be further than 1.5m from the spot */
  const spent=free && !m.path.length && m.repath>0;

  /* ---- state transitions ---- */
  if(!watcher) switch(m.state){
    case "wander":
      if(sees&&!shy(d)) startAlert();
      else if(hears){ m.state="investigate"; m.lastSeen=STATE.pos.clone(); m.repath=0; }
      break;
    case "investigate":
      if(sees) startAlert();
      else if(m.lastSeen && (spent||m.pos.distanceTo(m.lastSeen)<1.5)){ m.state="wander"; m.path=[]; }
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
        m.searchT -= dt*(free&&(arrived||spent)? 1e3 : arrived? 2.5:1);
        if(m.searchT<=0){
          m.state="wander"; m.rush=false; m.path=[];
          if(st.after) rollManner();                // you got away: what follows may be the other
        }
      }
      break;
  }

  /* ---- speed ramps: accelerate into a chase, wind down out of one ---- */
  let tgtSpeed=stood? watch.speed : SPEED_TARGETS[m.state];
  const following=m.state==="wander" && !watching;
  if(following) tgtSpeed=followPlayer(m,dt,d,eye,shown,seen);
  else if(free && !watching && !shown) tgtSpeed=4.3;                   // out of sight it need not creep
  if(m.rush && m.state==="hunt") tgtSpeed=SPEED_TARGETS.chase;   // running, not walking
  const rate = tgtSpeed>m.curSpeed? 3.6 : 5.0;      // ~1.8s 0→full, quicker to slow
  m.curSpeed += clamp(tgtSpeed-m.curSpeed, -rate*dt, rate*dt);

  /* ---- pathing ---- */
  if(stood||following){ /* it has its own way to go */ }
  else if(m.state==="chase"){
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
  if(!free&&(m.teleT-=dt)<=0){
    /* a failed fold (nowhere to go) retries soon; a real one waits a period */
    m.teleT = teleportAlongPath(m)? telePeriod()*rand(0.85,1.25) : rand(2,4);
  }

  /* ---- movement (real displacement drives the animation) ---- */
  const prevX=m.pos.x, prevZ=m.pos.z;
  if(stood) watchStep(m,dt);
  else if(m.knockMove && !m.path.length){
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
      if(m.path.length>1 && !following && corridorClear(m.pos.x,m.pos.z,m.path[1].x,m.path[1].z)) m.path.shift();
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
  if(!watching) thinBody(m,dt,d,eye,shown,seen);
  twitchHead(dt, m.state==="chase"||m.state==="alert");
  m.mesh.position.set(m.pos.x, 0, m.pos.z);
  const turnRate = m.state==="alert"? 0.16 : 0.1;   // deliberate, unsettling turn
  m.mesh.rotation.y = angLerp(m.mesh.rotation.y, m.faceAng, 1-Math.pow(1-turnRate,dt*60));
  if(watching) veil(m,dt,free);
  if(watch.air<1){
    if(watch.mode!=="thin") watch.air=Math.min(1,watch.air+dt/AIR_T);
    auraTo(watch.air);
  }

  /* kill reach +25% (was 1.25) — it can actually land the grab now. The world
     freezes on this frame, so the pose it is left in is what the death camera
     looks up at: squared to you, bent over you, both arms out. */
  if(d<1.5625&&!watcher){
    m.faceAng=Math.atan2(dx,dz); m.mesh.rotation.y=m.faceAng;
    poseMonster(0,0,"kill");
    monsterWhole();
    const H=m.mesh.userData.B.head, r=H.userData.rest; H.rotation.set(r[0],r[1],r[2]);
    die();
  }

  /* ---- wall knocking: when it lingers, it walks up close to the nearest
     wall and raps on it ---- */
  const calm = m.state==="wander"||m.state==="hunt";
  if(!calm||(m.knockMove&&shown)) m.knockMove=null;
  if(shown){ m.knockT=Math.max(m.knockT,3); m.groanT=Math.max(m.groanT,2); }   // no sighting is announced
  if(m.knockMove){
    if(Math.hypot(m.knockMove.x-m.pos.x,m.knockMove.z-m.pos.z)<=0.15){
      m.faceAng=m.knockMove.face;
      /* as loud as it is near: a knock that sounds beside you with nothing
         there is proof of something you cannot see */
      const vol=0.72*Math.pow(clamp(1-d/80,0,1),2);
      sfxKnock(vol, 2+Math.floor(Math.random()*3), panTo(m.pos.x,m.pos.z), d);
      m.knockAnim=0.9;                        // the arm comes up and raps with it
      m.knockMove=null;
      m.knockT=rand(1.7,4.0);
    }
  } else if(calm && !stood && movedSpeed<0.25){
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
  /* a watcher changes places in a frame; what you hear and feel of it follows by degrees */
  const near=watch.ear= watcher? clamp(d,watch.ear-dt*30,watch.ear+dt*30) : d;
  const prox=monsterVoiceAt(near,m.state,VOICE).prox;
  /* the rumble, the breath and the pulse in your ears say it is coming, and a watcher is not */
  if(watcher) VOICE.bed=VOICE.breath=VOICE.prox=0;
  if(!STATE.dead) monsterVoices(dt,VOICE,panTo(m.pos.x,m.pos.z));
  m.groanT-=dt;
  if(m.groanT<=0){
    m.groanT=rand(4.2,9.2);                  // 30% more frequent
    const far=clamp(1-d/48,0,1);                 // calm, its voice drops away faster than its distance
    if(d<48) sfxGroan(m.state==="chase"? Math.max(far,0.04)*0.54 : Math.max(far*far,0.02)*0.36,
                      panTo(m.pos.x,m.pos.z), d);
  }
  setFx(ui.dread, m.state==="chase"? (0.35+prox*0.6) : prox*0.55);
  /* analogue static climbs as it closes in — strongest when it could touch you */
  setFx(ui.staticfx, prox<=0? 0
    : Math.pow(prox,1.6)*0.4 + (near<2.6? (1-near/2.6)*0.26 : 0));
}

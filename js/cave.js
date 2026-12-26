/* ---------------- THE NEST — the cave below the library ----------------
   Level 8, wrong side out: a karst network of chambers and winding tunnels
   under a varied ceiling — crawl-squeezes, a black stream, loud scree, one
   rock bridge over a chasm — lit only by bioluminescent fungus. The webs
   are cosmetic, and they thicken toward what they protect.

   Grid cell codes (grid3):
     0 open · 1 rock · 2 squeeze (crouch-only; the matriarch can't follow)
     3 stream (wading masks your noise) · 4 scree (twice as loud)
     5 void (the chasm — nothing under your feet) · 6 bridge (over it)
     7 rubble (a collapsed tunnel; rockfalls may open it later)

   Passability: the player crosses 0/3/4/6 upright and adds 2 crouched
   (5 is "passable" the way open air is). The matriarch treats 2/5/7 as
   solid. Hatchlings pass squeezes but not the chasm. */
import { rand, clamp, lerp, srand, hash } from "./utils.js";
import { CELL } from "./map.js";
import { STATE } from "./state.js";
import { scene, camera, renderer, lights, makeLightRecord, markShared,
         mergeStatic, freezeStaticScene, sectorSplit } from "./scene.js";
import { makeCanvas, texFor, texCaveRock, texShaftMasonry, texShaftMasonryBump,
         makeWebSheetTexture, makeCobwebTexture, makeStrandTexture, makeFunnelTexture,
         makeFungusSkin, FUNGUS_STRIPS, scaleBoxUV,
         texCloth, texBone, texJournalPages } from "./textures.js";
import { addInteractable } from "./props.js";
import { stairTreadGeo, stairRailMeshes, STAIR } from "./library.js";
import { ShaftAcc, courseWall, stairShade, shaftMaterial } from "./library.js";
import { die } from "./lifecycle.js";
import { caveSurfaces, rippleNormals } from "./cavemats.js";
import { bakeFlush } from "./bake.js";
import { scatterStones, stoneGeo, cullStones } from "./caverocks.js";
import { initDrips, releaseDrip, updateDrips, initSpores, updateSpores, initRockDust, puffRockDust, updateRockDust,
         initMist, updateMist, initShaftMotes, updateShaftMotes } from "./cavefx.js";
import { makeClutch, updateClutch, initClutchFire, updateClutchFire, cocoonGeo, silkLayerTex, addCocoons } from "./clutch.js";
import { makeLanternModel, initViewmodel } from "./viewmodel.js";
import { sweepGeo, clothFold } from "./viewmodel.js";
import { SilkLines, SILK_LINE_MAT, orbWeb, tangleWeb, cloudPts } from "./weblines.js";
import { silkMaterial, burnSilk } from "./weblines.js";
import { LANT } from "./lantern.js";
import { renderObjectives, toast } from "./ui.js";
import { WATER_RINGS } from "./cavefx.js";
import { LOW_BAKE } from "./bake.js";
import { AU, sfxRockfall, sfxIgnite, startClutchFire, panTo } from "./audio.js";

texFor(2);                         // every map this file declares belongs to THE NEST (see makeCanvas)
export const CW=47, CH=47, CAVE_H_MAX=20;
export const CAVE_SPAN=CW*CELL;
export let grid3=null;
let ceilH=null;                               // per-cell nominal ceiling height
let cH=null;                                  // corner-shared ceiling heights (CH+1 × CW+1)
let fH=null;                                  // corner-shared floor heights
let fW=null;                                  // per-corner floor-detail weight (0 = locked flat)
export const cellToWorld3=(cx,cy)=>({x:(cx-CW/2+0.5)*CELL, z:(cy-CH/2+0.5)*CELL});
export const worldToCell3=(x,z)=>({cx:Math.floor(x/CELL+CW/2), cy:Math.floor(z/CELL+CH/2)});
const K=(cx,cy)=>cy*CW+cx;
const inB=(cx,cy)=>cx>0&&cy>0&&cx<CW-1&&cy<CH-1;

/* shared level handles: the AI, cutscenes and audio read these */
export const CAVE={
  spawn:null, spawnYaw:0,
  chambers:[],                 // {cx,cy,r,h}
  broods:[],                   // {cx,cy,center:{x,z}, clutch, burned:false}
  obstacles:[],                // free-standing circle colliders (stalagmites, boulders, cocoons)
  silk:new Set(),              // silk-laced floor cells (the matriarch feels footfalls: 2× hearing)
  reach:null, reachList:[],    // crouch-player reachable cells
  mReachList:[],               // matriarch-reachable cells (wander targets)
  events:[],                   // rockfall stages: {openCells, pile, closed:{cells,mesh}|null}
  fires:[],                    // active clutch fires: {x,z,T,light,handle}
  lastBurn:null,               // {x,z,idx,at} — the matriarch polls this
  fissure:null,                // {x,z,r,stair,group,lights,open}
  stairMouth:null,             // {x,z,rCut,lip} — the arrival bore's mouth in the vault
  corpseP:null,                // {x,z} — fixed before placement so nothing grows through it
  regionDim:[1,1,1,1],         // per-brood fungus dim targets (burns kill the local glow)
  corpse:null, entrance:null,
  approachC:null, bridgeC:[],  // the fissure doorstep + bridge cells (rockfall protects these)
  streamCells:[], dripT:2.5,
  waterMat:null,                    // the stream's surface
  stones:null,                 // the loose-stone sector meshes (distance-culled each frame)
  shakeT:0,
};

/* ---------------- queries ---------------- */
export const cellAt3=(wx,wz)=>{
  const c=worldToCell3(wx,wz);
  return (c.cx<0||c.cy<0||c.cx>=CW||c.cy>=CH)? 1 : grid3[c.cy][c.cx];
};
const codeAt=(cx,cy)=> (cx<0||cy<0||cx>=CW||cy>=CH)? 1 : grid3[cy][cx];
/* the matriarch: rock, squeezes, rubble and the chasm are all walls to it */
export const isBlockedSpider3=(cx,cy)=>{
  const t=codeAt(cx,cy); return t===1||t===2||t===5||t===7;
};
/* hatchlings: small enough for the squeezes, smart enough for the chasm */
export const hatchBlocked=(cx,cy)=>{
  const t=codeAt(cx,cy); return t===1||t===5||t===7;
};
/* A BANK cell: standable ground with the water against it. Two passes have to
   agree on exactly this set — genCave lifts the rock here clear of the water
   line, and buildCave laps the water onto it — so both ask the same question
   instead of each keeping its own list. */
const isBankCell=(cx,cy)=>{
  const t=codeAt(cx,cy);
  if(t!==0&&t!==4) return false;
  for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]) if(codeAt(cx+dx,cy+dy)===3) return true;
  return false;
};
const playerBlocked=(cx,cy,crouched)=>{
  const t=codeAt(cx,cy);
  if(t===1||t===7) return true;
  if(t===2&&!crouched) return true;
  return false;
};
export function losCells3(ax,az,bx,bz){
  const steps=Math.ceil(Math.hypot(bx-ax,bz-az)/(CELL*0.4));
  for(let i=1;i<steps;i++){
    const t=i/steps, c=worldToCell3(lerp(ax,bx,t),lerp(az,bz,t));
    const g=codeAt(c.cx,c.cy);
    if(g===1||g===2||g===7) return false;       // rock & low squeezes block sight
  }
  return true;
}
export const underRock=(x,z)=> cellAt3(x,z)===2;   // a squeeze overhead: no standing up
export function caveCollide(px,pz,r,crouched){
  const c=worldToCell3(px,pz);
  let nx=px, nz=pz;
  for(let gy=c.cy-1;gy<=c.cy+1;gy++)for(let gx=c.cx-1;gx<=c.cx+1;gx++){
    if(!playerBlocked(gx,gy,crouched)) continue;
    const wp=cellToWorld3(gx,gy);
    const minX=wp.x-CELL/2-r, maxX=wp.x+CELL/2+r;
    const minZ=wp.z-CELL/2-r, maxZ=wp.z+CELL/2+r;
    if(nx>minX&&nx<maxX&&nz>minZ&&nz<maxZ){
      const dxl=nx-minX, dxr=maxX-nx, dzl=nz-minZ, dzr=maxZ-nz;
      const m=Math.min(dxl,dxr,dzl,dzr);
      if(m===dxl)nx=minX; else if(m===dxr)nx=maxX;
      else if(m===dzl)nz=minZ; else nz=maxZ;
    }
  }
  for(const o of CAVE.obstacles){
    const dx=nx-o.x, dz=nz-o.z, d=Math.hypot(dx,dz), min=o.r+r;
    if(d<min){
      if(d>1e-4){ nx=o.x+dx/d*min; nz=o.z+dz/d*min; }
      else nx=o.x+min;
    }
  }
  return {x:nx,z:nz};
}
/* ---------------- the surface fields ----------------
   The cave's floor, ceiling and wall relief are deterministic functions of
   world position, shared by EVERYTHING: the meshes sample them per vertex,
   the player/AI stand on them, and every web/fungus/dripstone anchor asks
   them where the rock actually is. One source of truth — geometry and
   placement cannot drift apart. */
/* bilinear over a corner grid (fH or cH) */
function cornerLerp(G,wx,wz){
  const fx=clamp(wx/CELL+CW/2,0,CW-0.001), fz=clamp(wz/CELL+CH/2,0,CH-0.001);
  const i=Math.floor(fx), j=Math.floor(fz), u=fx-i, v=fz-j;
  return lerp(lerp(G[j][i],G[j][i+1],u), lerp(G[j+1][i],G[j+1][i+1],u), v);
}
/* the floor: rolling corner noise + fine ripple, damped to dead flat where
   gameplay needs it (spawn, brood pads, stream bed, bridge, squeezes) */
export function floorYAt(wx,wz){
  if(!fH) return 0;
  const h=cornerLerp(fH,wx,wz), w=cornerLerp(fW,wx,wz);
  return h + w*(Math.sin(wx*1.31+wz*0.97)*0.07+Math.sin(wx*2.53-wz*1.71)*0.05
               +Math.sin(wx*0.53+wz*0.61)*0.08);
}
/* the floor's TRUE normal, straight off the height field.
   The walls and the vault are faceted on purpose — fractured rock ought to
   read as planes — but the ground is sediment, and giving it the same flat
   per-triangle normals made every 1.3 m sub-quad a separate shade of brown.
   Walking over it looked like crumpled paper. Sampling the gradient here
   costs three extra floorYAt calls per vertex at BUILD time only, and the
   floor becomes what the field always said it was: rolling. */
const _FN_EPS=0.12;
export function floorNormalAt(wx,wz){
  const dx=(floorYAt(wx+_FN_EPS,wz)-floorYAt(wx-_FN_EPS,wz))/(2*_FN_EPS);
  const dz=(floorYAt(wx,wz+_FN_EPS)-floorYAt(wx,wz-_FN_EPS))/(2*_FN_EPS);
  const l=Math.hypot(dx,1,dz)||1;
  return [-dx/l, 1/l, -dz/l];
}
/* the ceiling: corner vault + crag detail. The hard rule lives here — over
   any cell you can stand in, the rock never dips below twice your height
   (3.62m over the local floor); only the squeezes crawl, and their mouths
   ramp down INSIDE the squeeze cell so an upright head never hits stone. */
export function ceilYAt(wx,wz){
  if(!cH) return 4;
  let h=cornerLerp(cH,wx,wz);
  const d=Math.sin(wx*1.13+wz*0.87)*0.16+Math.sin(wx*2.71-wz*2.03)*0.10
         +Math.sin(wx*0.47-wz*0.55)*0.14;
  const c=worldToCell3(wx,wz);
  if(codeAt(c.cx,c.cy)===2){
    /* the crawl: past a short mouth ramp the bore closes to ~1.5m */
    const p=cellToWorld3(c.cx,c.cy);
    let de=1e9;
    for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
      const n=codeAt(c.cx+dx,c.cy+dy);
      if(n===1||n===7||n===2) continue;               // only true mouths ramp
      de=Math.min(de, CELL/2-(dx? (wx-p.x)*dx : (wz-p.z)*dy));
    }
    const lint=1.5+d*0.2;
    return de>=1e9? lint : lerp(Math.max(h+d,3.62), lint, clamp(de/1.3,0,1));
  }
  return Math.max(h+d, floorYAt(wx,wz)+3.62);
}
/* lateral rock relief for walls (and crag jitter for the ceiling): a smooth
   3D vector field, zero at the floor line (so wall feet weld to the floor
   mesh), modest through the body band (the camera can never clip in), and
   swelling toward the vault into real overhangs. */
export function wallField(x,y,z){
  const a=0.26*clamp((y-floorYAt(x,z))/1.1,0,1) * (1+1.9*clamp((y-2.6)/3.6,0,1));
  return {
    x:a*(Math.sin(x*0.83+z*0.61+y*0.53)*0.55+Math.sin(x*2.09-z*1.67+y*1.31)*0.30
        +Math.sin(x*4.13+z*3.71-y*2.47)*0.15),
    z:a*(Math.sin(x*0.71-z*0.89+y*0.47+2.1)*0.55+Math.sin(x*1.87+z*2.23-y*1.13+1.3)*0.30
        +Math.sin(x*3.79-z*4.31+y*2.11+0.7)*0.15),
  };
}

/* ground height. The stream is a shallow wade; the chasm is nothing at all;
   the opened fissure's chimney treads spiral UP (the mirror of the library's
   stair — the lap is still disambiguated by the player's own height). */
export function caveGroundY(x,z,curY){
  const f=CAVE.fissure;
  if(f&&f.open){
    const dx=x-f.x, dz=z-f.z, r=Math.hypot(dx,dz);
    if(r<f.r-0.05&&curY>-0.5){
      const st=f.stair;
      if(r>=st.rc-0.72){
        const stepA=Math.PI*2/st.steps, stepH=st.rise/st.steps;
        const a=Math.atan2(dz,dx);
        const thTarget=st.a0+Math.PI*2*((curY+0.02)/st.rise);
        let k=Math.round((thTarget-a)/(Math.PI*2));
        for(let guard=0;guard<3;guard++){
          const i=Math.floor((a+Math.PI*2*k-st.a0)/stepA);
          if(i<0) return 0;                     // below the first tread: alcove floor
          const y=0.02+i*stepH;
          if(y>curY+0.75){ k--; continue; }     // that lap is overhead — the one below
          return Math.min(y, 0.02+(st.n-1)*stepH);
        }
        return 0;
      }
      return 0;                                 // the open throat: back to the floor
    }
  }
  const t=cellAt3(x,z);
  if(t===5) return -999;
  if(t===3) return -0.14;                       // wading the flat black water
  return floorYAt(x,z);
}
/* the chimney's bore is the only wall above the alcove ceiling */
export function caveShaftClamp(x,z,py,pr){
  const f=CAVE.fissure;
  if(!f||!f.open||py<2.2) return null;
  const dx=x-f.x, dz=z-f.z, r=Math.hypot(dx,dz);
  if(r>f.r+2.0) return null;                    // nowhere near the bore
  const max=f.r-pr+0.05;
  if(r<=max||r<1e-4) return null;
  return {x:f.x+dx/r*max, z:f.z+dz/r*max};
}
/* what's underfoot, for footsteps and for how far they carry */
export function surfaceAt(x,z){
  const t=cellAt3(x,z);
  if(t===3) return "stream";
  if(t===4) return "scree";
  return "stone";
}
export function surfaceNoiseGain(x,z){
  const t=cellAt3(x,z);
  if(t===3) return 0.35;                        // the water argues over you
  if(t===4) return 1.6;                         // scree roars underfoot
  return 1;
}
export const silkGainAt=(x,z)=>{
  const c=worldToCell3(x,z);
  return CAVE.silk.has(K(c.cx,c.cy))? 2.0 : 1;
};
/* best-effort BFS (the library's trick): unreachable targets route to the
   nearest standable cell. `small` walks the hatchlings' grid. */
export function bfsPath3(sx,sy,tx,ty,small=false){
  const blocked=small? hatchBlocked : isBlockedSpider3;
  if(blocked(sx,sy)) return null;
  const prev=new Map(), q=[[sx,sy]];
  prev.set(K(sx,sy),-1);
  let best=[sx,sy], bestD=Math.hypot(sx-tx,sy-ty);
  while(q.length){
    const [x,y]=q.shift();
    const d=Math.hypot(x-tx,y-ty);
    if(d<bestD){ bestD=d; best=[x,y]; }
    if(x===tx&&y===ty){ best=[x,y]; break; }
    for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
      const nx=x+dx, ny=y+dy, nk=K(nx,ny);
      if(!blocked(nx,ny)&&!prev.has(nk)){prev.set(nk,K(x,y));q.push([nx,ny]);}
    }
  }
  const path=[]; let k=K(best[0],best[1]);
  while(k!==-1){path.push({cx:k%CW,cy:(k/CW)|0}); k=prev.get(k);}
  return path.reverse();
}
export function randomReachCell3(){
  const l=CAVE.mReachList;
  return l[Math.floor(Math.random()*l.length)];
}

/* ---------------- generation ---------------- */
function carveBlob(cx,cy,r){
  for(let y=Math.floor(cy-r);y<=Math.ceil(cy+r);y++)
    for(let x=Math.floor(cx-r);x<=Math.ceil(cx+r);x++){
      if(!inB(x,y)) continue;
      const d=Math.hypot(x-cx,y-cy);
      if(d<=r-0.4 || (d<=r+0.4&&srand()<0.55)) grid3[y][x]=0;
    }
}
/* a winding corridor biased toward its goal; `wide` carves it two cells
   across (8m — you could drive a bus through it) with occasional 3-cell
   bulges. Returns the cells it NEWLY opened (so alternate routes can be
   re-sealed as rubble). */
function carveTunnel(ax,ay,bx,by,wobble=0.42,wide=true){
  const opened=[];
  const open=(x,y)=>{ if(inB(x,y)&&grid3[y][x]===1){ grid3[y][x]=0; opened.push({x,y}); } };
  let x=ax, y=ay, guard=700, ldx=0, ldy=1;
  while((x!==bx||y!==by)&&guard-->0){
    open(x,y);
    if(wide){
      open(x-ldy,y+ldx);                       // one perpendicular neighbor: 2 wide
      if(srand()<0.18) open(x+ldy,y-ldx);      // and the odd 3-wide bulge
    }
    let dx=Math.sign(bx-x), dy=Math.sign(by-y);
    if(srand()<wobble){                        // drift sideways
      if(srand()<0.5&&dx!==0) dy=(srand()<0.5?1:-1);
      else if(dy!==0) dx=(srand()<0.5?1:-1);
    }
    if(dx!==0&&dy!==0){ if(srand()<0.5)dy=0; else dx=0; }
    if(dx||dy){ ldx=dx; ldy=dy; }
    x=clamp(x+dx,1,CW-2); y=clamp(y+dy,1,CH-2);
    if(srand()<0.14) open(x+1,y);
  }
  open(x,y);
  if(wide) open(x-ldy,y+ldx);
  return opened;
}
function flood(startX,startY,blocked){
  const seen=new Set(), q=[[startX,startY]];
  if(blocked(startX,startY)) return seen;
  seen.add(K(startX,startY));
  while(q.length){
    const [x,y]=q.shift();
    for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
      const nx=x+dx, ny=y+dy;
      if(nx<0||ny<0||nx>=CW||ny>=CH) continue;
      if(blocked(nx,ny)||seen.has(K(nx,ny))) continue;
      seen.add(K(nx,ny)); q.push([nx,ny]);
    }
  }
  return seen;
}
const crouchBlocked=(cx,cy)=>playerBlocked(cx,cy,true);

function genCave(){
  grid3=Array.from({length:CH},()=>Array(CW).fill(1));
  /* the rooms of the warren — scaled to cave, not corridor: the central
     vault is ~50m across under an 18m dome, the brood chambers 30m+, and
     every tending route is two cells (8m) wide */
  const entrance={cx:23,cy:39,r:4.0,h:9.0};
  const central ={cx:23,cy:21,r:6.5,h:18.0};
  const broods=[
    {cx:9, cy:9, r:4.5,h:13.0},
    {cx:37,cy:9, r:4.5,h:13.0},
    {cx:7, cy:29,r:4.0,h:12.0},
    {cx:39,cy:30,r:4.0,h:12.0},
  ];
  CAVE.chambers=[entrance,central,...broods];
  for(const c of CAVE.chambers) carveBlob(c.cx,c.cy,c.r);
  /* main spokes (the matriarch's tending routes — wide, never squeezed) */
  carveTunnel(entrance.cx,entrance.cy,central.cx,central.cy,0.3);
  for(const b of broods) carveTunnel(central.cx,central.cy,b.cx,b.cy,0.42);
  /* the north approach: central → the fissure's doorstep (single file) */
  carveTunnel(central.cx,central.cy-4,23,5,0.12,false);
  /* loops (player shortcuts; these are where the squeezes live) */
  const loops=[
    carveTunnel(broods[0].cx,broods[0].cy,broods[1].cx,broods[1].cy,0.5),
    carveTunnel(broods[2].cx,broods[2].cy,entrance.cx-5,entrance.cy,0.5),
    carveTunnel(broods[3].cx,broods[3].cy,entrance.cx+5,entrance.cy,0.5),
  ];
  for(const cells of loops){
    if(cells.length<8) continue;
    /* the crawl seals the loop's whole cross-section: a 3×3 stamp around a
       mid cell, so the widened bore can't be walked around upright */
    let mid=null;
    for(let k=0;k<cells.length&&!mid;k++){
      const c=cells[Math.floor(cells.length/2)+((k%2)? k:-k)/2|0];
      if(c&&grid3[c.y][c.x]===0) mid=c;
    }
    if(!mid) continue;
    for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){
      const xx=mid.x+ox, yy=mid.y+oy;
      if(inB(xx,yy)&&(grid3[yy][xx]===0||grid3[yy][xx]===4)) grid3[yy][xx]=2;
    }
  }
  /* the chasm: a strip across the north exit of the central chamber, with
     one rock bridge carrying the fissure approach over it */
  for(let y=12;y<=14;y++)for(let x=17;x<=29;x++)
    if(inB(x,y)) grid3[y][x]=5;
  for(let y=12;y<=14;y++) grid3[y][23]=6;
  /* make sure the approach lines up with the bridge */
  for(const y of[9,10,11,15,16]) if(grid3[y][23]===1) grid3[y][23]=0;
  /* the stream: west edge → under the central chamber's south half → east */
  {
    const way=[[1,25],[8,26],[15,24],[23,26],[30,24],[38,26],[45,25]];
    for(let i=0;i<way.length-1;i++){
      let [x,y]=way[i]; const [bx,by]=way[i+1];
      let guard=140;
      while((x!==bx||y!==by)&&guard-->0){
        if(x>0&&y>0&&x<CW-1&&y<CH-1&&grid3[y][x]!==5&&grid3[y][x]!==6) grid3[y][x]=3;
        const dx=Math.sign(bx-x), dy=Math.sign(by-y);
        if(dx!==0&&dy!==0){ if(srand()<0.5)x+=dx; else y+=dy; }
        else { x+=dx; y+=dy; }
        if(srand()<0.22&&y+1<CH-1&&grid3[y+1][x]===1) grid3[y+1][x]=3;
      }
    }
  }
  /* scree: loud gravel aprons along the chamber rims */
  for(const c of CAVE.chambers){
    let n=Math.round(c.r*1.6)+Math.floor(srand()*4);
    for(let t=0;t<60&&n>0;t++){
      const a=srand()*Math.PI*2, rr=c.r*(0.55+srand()*0.45);
      const x=Math.round(c.cx+Math.cos(a)*rr), y=Math.round(c.cy+Math.sin(a)*rr);
      if(inB(x,y)&&grid3[y][x]===0){ grid3[y][x]=4; n--; }
    }
  }
  /* sealed alternate tunnels — one per brood, opened by that brood's burn */
  CAVE.events=[];
  const seal=(cells)=>{
    const sealed=[];
    for(const c of cells) if(grid3[c.y][c.x]===0){
      /* only cells this carve opened get resealed; crossings stay open */
      grid3[c.y][c.x]=7; sealed.push(c);
    }
    return sealed;
  };
  const altWays=[
    carveTunnel(broods[0].cx+1,broods[0].cy+3, 16,17, 0.55, false),
    carveTunnel(broods[1].cx-1,broods[1].cy+3, 30,17, 0.55, false),
    carveTunnel(broods[2].cx+1,broods[2].cy-3, 16,24, 0.55, false),
    carveTunnel(broods[3].cx-1,broods[3].cy-3, 30,24, 0.55, false),
  ];
  for(const w of altWays) CAVE.events.push({openCells:seal(w), pile:null, closed:null});
  /* the fissure pocket: two cells behind a rubble choke at the very north */
  for(const y of[2,3]) grid3[y][23]=0;
  grid3[4][23]=7;
  for(const y of[5,6]) if(grid3[y][23]===1) grid3[y][23]=0;
  CAVE.fissurePocket={cx:23,cy:2};
  CAVE.fissureChoke={cx:23,cy:4};
  CAVE.approachC={cx:23,cy:6};
  CAVE.bridgeC=[{cx:23,cy:12},{cx:23,cy:13},{cx:23,cy:14}];
  /* ---- connectivity repair (crouched player, from the spawn) ---- */
  const spawnC={cx:entrance.cx, cy:entrance.cy+1};
  for(let iter=0;iter<160;iter++){
    const seen=flood(spawnC.cx,spawnC.cy,crouchBlocked);
    let fixed=false;
    outer:
    for(let y=1;y<CH-1;y++)for(let x=1;x<CW-1;x++){
      const t=grid3[y][x];
      if(t===1||t===5||t===7||seen.has(K(x,y))) continue;
      for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
        const bx=x+dx, by=y+dy;
        if(codeAt(bx,by)!==1) continue;
        for(const[ex,ey]of[[1,0],[-1,0],[0,1],[0,-1]]){
          if(seen.has(K(bx+ex,by+ey))){ grid3[by][bx]=0; fixed=true; break outer; }
        }
      }
    }
    if(!fixed) break;
  }
  /* the matriarch must be able to tend every brood: if a squeeze severed a
     spoke, it reverts (the loops keep theirs) */
  const mOK=()=>{
    const seen=flood(central.cx,central.cy,isBlockedSpider3);
    return broods.every(b=>seen.has(K(b.cx,b.cy)))&&seen.has(K(entrance.cx,entrance.cy));
  };
  if(!mOK()){
    for(let y=1;y<CH-1&&!mOK();y++)for(let x=1;x<CW-1&&!mOK();x++)
      if(grid3[y][x]===2) grid3[y][x]=0;
  }
  /* ceiling heights: tunnels vary 4.8–6.6m, chambers dome to their h */
  ceilH=Array.from({length:CH},()=>Array(CW).fill(5.0));
  for(let y=0;y<CH;y++)for(let x=0;x<CW;x++){
    if(grid3[y][x]===2){ ceilH[y][x]=1.35; continue; }
    ceilH[y][x]=4.8+hash(x*31.7+y*17.3)*1.8;
    for(const c of CAVE.chambers){
      const d=Math.hypot(x-c.cx,y-c.cy);
      if(d<=c.r+0.6) ceilH[y][x]=Math.max(ceilH[y][x], lerp(c.h,c.h*0.5,clamp(d/(c.r+0.6),0,1)));
    }
  }
  /* ---- the corner grids the surface fields sample ----
     Ceiling corners take the MIN of their adjacent open cells (chambers
     slope into tunnel mouths) plus jitter — then the hard clamp: any
     corner touching a cell you can stand in never dips below 3.95m, so
     with worst-case crag detail the vault still clears twice a standing
     player. Corners buried in all-squeeze stay at crawl height. */
  cH=[];
  for(let cy=0;cy<=CH;cy++){
    cH[cy]=[];
    for(let cx=0;cx<=CW;cx++){
      let mn=1e9, any=false, sqOnly=true;
      for(const[ox,oy]of[[-1,-1],[0,-1],[-1,0],[0,0]]){
        const x=cx+ox, y=cy+oy;
        if(x<0||y<0||x>=CW||y>=CH||grid3[y][x]===1) continue;
        any=true; mn=Math.min(mn,ceilH[y][x]);
        if(grid3[y][x]!==2) sqOnly=false;
      }
      if(!any){ cH[cy][cx]=0; continue; }
      const h=mn+(hash(cx*13.37+cy*7.77)-0.5)*0.9;
      cH[cy][cx]= sqOnly? clamp(h,1.3,1.6) : Math.max(h,3.95);
    }
  }
  /* floor corners: rolling stone, damped flat where gameplay stands on the
     numbers — stream bed, bridge & chasm lips, squeezes, the spawn (and
     the corpse beside it), the brood pads, the fissure's alcove floor */
  fH=[]; fW=[];
  const fissureFlats=[{cx:23,cy:2},{cx:23,cy:3},{cx:23,cy:4},{cx:23,cy:5},{cx:23,cy:6}];
  for(let cy=0;cy<=CH;cy++){
    fH[cy]=[]; fW[cy]=[];
    for(let cx=0;cx<=CW;cx++){
      let allRock=true, nearStream=false, nearFlat=false, nearBank=false;
      for(const[ox,oy]of[[-1,-1],[0,-1],[-1,0],[0,0]]){
        const x=cx+ox, y=cy+oy;
        const t=(x<0||y<0||x>=CW||y>=CH)? 1 : grid3[y][x];
        if(t!==1) allRock=false;
        if(t===3) nearStream=true;
        if(t===5||t===6||t===2) nearFlat=true;
        if(x>=0&&y>=0&&x<CW&&y<CH&&isBankCell(x,y)) nearBank=true;
      }
      if(allRock){ fH[cy][cx]=0; fW[cy][cx]=0; continue; }
      if(nearStream){ fH[cy][cx]=-0.25; fW[cy][cx]=0; continue; }
      /* THE BANK RISES. Every corner around the water used to be locked at
         the bed height, which meant there was no bank at all — the ground was
         dead flat across the waterline and the surface had to begin somewhere
         abrupt, so it read as a sheet with a hem cut on the 4m grid. One ring
         out the rock lifts clear of the water line instead, and the shoreline
         becomes what a shoreline is: the contour where the bank crosses the
         water. Checked AFTER nearStream so the bed's own corners keep their
         depth — and it KEEPS its detail weight, unlike every other damped
         corner here. A bank with fW 0 is pure bilinear, so the contour across
         it comes out smooth and very nearly axis-aligned: a shoreline with
         90° jogs in it. The ripple is what makes it wander, and since fW
         lerps to 0 at the bed corners the bed stays as flat as it needs to. */
      if(nearBank){
        fH[cy][cx]=0.30+(hash(cx*4.41+cy*8.13)-0.5)*0.16; fW[cy][cx]=0.55; continue;
      }
      if(nearFlat){ fH[cy][cx]=0; fW[cy][cx]=0; continue; }
      let h=(hash(cx*9.13+cy*5.71)-0.5)*0.62+(hash(cx*2.11+cy*3.07)-0.5)*0.5;
      let w=1;
      /* radial flats: k=0 dead center, 1 at the rim */
      const flat=(bx,by,r)=>{
        const k=clamp(Math.hypot(cx-0.5-bx,cy-0.5-by)/r,0,1);
        h*=k*k; w=Math.min(w,k);
      };
      flat(spawnC.cx,spawnC.cy,3.4);
      for(const b of broods) flat(b.cx,b.cy,2.6);
      for(const f of fissureFlats) flat(f.cx,f.cy,1.8);
      fH[cy][cx]=h; fW[cy][cx]=w;
    }
  }
  /* silk-laced floors around the nests */
  CAVE.silk.clear();
  for(const b of broods)
    for(let y=b.cy-3;y<=b.cy+3;y++)for(let x=b.cx-3;x<=b.cx+3;x++)
      if(inB(x,y)&&Math.hypot(x-b.cx,y-b.cy)<=3.3) CAVE.silk.add(K(x,y));
  /* reach caches */
  const seen=flood(spawnC.cx,spawnC.cy,crouchBlocked);
  CAVE.reach=seen;
  CAVE.reachList=[...seen].map(k=>({cx:k%CW,cy:(k/CW)|0}))
    .filter(c=>grid3[c.cy][c.cx]!==5);
  const mSeen=flood(central.cx,central.cy,isBlockedSpider3);
  CAVE.mReachList=[...mSeen].map(k=>({cx:k%CW,cy:(k/CW)|0}));
  CAVE.broods=broods.map(b=>({cx:b.cx, cy:b.cy, center:cellToWorld3(b.cx,b.cy), clutch:null, burned:false}));
  CAVE.entrance=entrance;
  const sp=cellToWorld3(spawnC.cx,spawnC.cy);
  CAVE.spawn=new THREE.Vector3(sp.x,0,sp.z-1.2);
  CAVE.spawnYaw=Math.PI;                         // facing +z? no: face the cave (−z is north)
  CAVE.spawnYaw=0;                               // yaw 0 faces −z, into the warren
  CAVE.streamCells=[];
  for(let y=0;y<CH;y++)for(let x=0;x<CW;x++)
    if(grid3[y][x]===3) CAVE.streamCells.push(cellToWorld3(x,y));
  /* the clearance audit: the fields guarantee ≥2× player height over every
     upright-walkable cell by construction — this tripwire only fires if a
     future edit breaks that invariant */
  let low=0;
  for(let y=1;y<CH-1;y++)for(let x=1;x<CW-1;x++){
    const t=grid3[y][x];
    if(t!==0&&t!==3&&t!==4&&t!==6) continue;
    const p=cellToWorld3(x,y);
    for(const[ox,oz]of[[0,0],[-1.4,0],[1.4,0],[0,-1.4],[0,1.4]])
      if(ceilYAt(p.x+ox,p.z+oz)-floorYAt(p.x+ox,p.z+oz)<3.55) low++;
  }
  if(low) console.warn(`[cave] ${low} low-clearance samples slipped the clamp`);
  return {entrance, central, broods, spawnC};
}

/* ---------------- materials (module singletons) ---------------- */
/* the rock's own canvas doubles as its bump map: under the lantern's
   spotlight the joints, pits and grain become real surface relief. The
   bumpScale is up from 0.055 — the old map had almost nothing at close
   range to make relief OUT of, so the walls read as smooth card. */
/* every rock wall face is subdivided into this many rows, regardless of
   how tall it is — see the wall builder for why it has to be global */
const WALL_ROWS=10;
/* the stone (walls, vault, floor, dripstone, the chasm) is baked and mapped in
   world space — see cavemats.js; built on the first descent */
let rockMat, rockInMat, floorMat, wetMat, curtainMat, pitMat;
const voidMat=new THREE.MeshPhongMaterial({color:0x070605, specular:0x000000, shininess:1});
/* a soft radial glow, shared by every halo in the level */
const HALO_TEX=makeCanvas(64,64,(g,w,h)=>{
  const gr=g.createRadialGradient(w/2,h/2,2,w/2,h/2,w/2);
  gr.addColorStop(0,"rgba(255,255,255,0.9)");
  gr.addColorStop(0.45,"rgba(255,255,255,0.28)");
  gr.addColorStop(1,"rgba(255,255,255,0)");
  g.fillStyle=gr; g.fillRect(0,0,w,h);
});
/* ================= the stream =================
   ONE surface at the water line, and everything under it is the real bed.
   Each water vertex stands on a vertex of the floor mesh and carries that
   floor's depth, so the depth is exact at every pixel; the shader reads back
   what is already drawn behind the water, bends it, dyes it by the depth it
   is seen through and lays the caustic net on it. The net and the dye MULTIPLY
   the lit bed, so water nothing shines on is black. On top of that lies the
   mirror: the reflected ray is walked across the cave's own plan to the rock
   it hits, and that rock is read off the same frame. */
const WATER_Y=-0.06;
/* what is on screen when the first water of a frame is drawn */
let BACK=null, backFrame=-1;
const _bs=new THREE.Vector2(), _b0=new THREE.Vector2(), _fr=new THREE.Frustum(), _v=new THREE.Vector3();
let wetCells=[];
const WATER_U={uWN:{value:null}, uWT:{value:0}, uBack:{value:null}, uGrid:{value:null},
  uPV:{value:new THREE.Matrix4()}, uRes:{value:new THREE.Vector2(1,1)}, uRing:{value:WATER_RINGS}};
function grabBack(r,sc,cam){
  WATER_U.uPV.value.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse);
  if(LOW_BAKE||backFrame===r.info.render.frame) return;
  backFrame=r.info.render.frame;
  /* a piece of water spans half the cave: read back only if some of it is on screen this side of the fog */
  _fr.setFromProjectionMatrix(WATER_U.uPV.value);
  const far=(sc.fog&&sc.fog.far||1e4)+3.3;
  if(!wetCells.some(s=>_fr.intersectsSphere(s)&&-_v.copy(s.center).applyMatrix4(cam.matrixWorldInverse).z<far)) return;
  r.getDrawingBufferSize(_bs);
  if(!BACK||BACK.image.width!==_bs.x||BACK.image.height!==_bs.y){
    if(BACK) BACK.dispose();
    BACK=markShared(new THREE.DataTexture(null,_bs.x,_bs.y,THREE.RGBFormat));
    BACK.minFilter=BACK.magFilter=THREE.LinearFilter; BACK.needsUpdate=true;
    WATER_U.uBack.value=BACK; WATER_U.uRes.value.copy(_bs);
  }
  r.copyFramebufferToTexture(_b0,BACK);
}
const WATER_PARS=`
uniform sampler2D uWN, uBack, uGrid; uniform float uWT; uniform mat4 uPV; uniform vec2 uRes;
uniform vec4 uRing[${WATER_RINGS.length}];         // where a drop or a foot went in: x, z, age, strength
varying vec3 vWP, vWA;                             // vWA: depth, then the current
vec3 wN, wT; float wCov, wWet, wF;
/* the caustic net: the darker of two drifting copies */
#define NET min(texture2D(uWN,q/1.9+vec2(uWT*0.021,uWT*0.013)).a,texture2D(uWN,q/1.43-vec2(uWT*0.026,-uWT*0.009)+0.4).a)
vec3 mirror(vec3 P,vec3 R){
  /* cell by cell to the first rock or the vault, then to where that is on screen */
  vec2 g=P.xz/${CELL}.0+${(CW/2).toFixed(1)}, c=floor(g), st=sign(R.xz), inv=1.0/max(abs(R.xz),vec2(1e-4));
  vec2 td=inv*${CELL}.0, tm=(st*(c-g)+max(st,0.0))*td;
  float t=0.0;
  for(int i=0;i<12;i++){
    float tn=min(tm.x,tm.y), top=texture2D(uGrid,(c+0.5)/${CW}.0).r*32.0;
    if(P.y+R.y*tn>top){ t=(top-P.y)/R.y; break; }
    t=tn;
    if(tm.x<tm.y){ tm.x+=td.x; c.x+=st.x; } else { tm.y+=td.y; c.y+=st.y; }
    if(texture2D(uGrid,(c+0.5)/${CW}.0).r<0.01) break;
  }
  vec4 q=uPV*vec4(P+R*t,1.0);
  vec2 u=q.xy/max(q.w,0.01)*0.5+0.5, e=smoothstep(vec2(0.0),vec2(0.14),u)*smoothstep(vec2(0.0),vec2(0.14),1.0-u);
  return mix(vec3(0.004,0.009,0.011),texture2D(uBack,u).rgb,e.x*e.y*step(0.01,q.w));
}
`;
function waterCompile(sh){
  Object.assign(sh.uniforms,WATER_U);
  sh.vertexShader=sh.vertexShader
    .replace("#include <common>","#include <common>\nattribute vec3 aW; varying vec3 vWP, vWA;")
    .replace("#include <project_vertex>","#include <project_vertex>\n  vWP=(modelMatrix*vec4(transformed,1.0)).xyz; vWA=aW;");
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>","#include <common>\n"+WATER_PARS)
    .replace("#include <map_fragment>",`{
    vec2 p=vWP.xz, fl=vWA.yz;
    /* the current carries the ripples: two copies half a cycle apart, each
       faded out while it is dragged back to its start */
    float c0=fract(uWT*0.22), c1=fract(uWT*0.22+0.5), k=abs(1.0-2.0*c0);
    vec4 a=mix(texture2D(uWN,p/1.7-fl*(c0-0.5)*1.5),texture2D(uWN,p/1.7+0.37-fl*(c1-0.5)*1.5),k);
    vec4 b=texture2D(uWN,p/0.71-vec2(uWT*0.17,uWT*0.03));
    float broad=smoothstep(0.4,0.6,texture2D(uWN,p/7.0+0.2).r), slick=texture2D(uWN,p/13.0-vec2(uWT*0.006,0.0)).r;
    vec2 n=(a.xy*2.0-1.0)*0.75+(b.xy*2.0-1.0)*0.45;
    n*=0.45+1.1*smoothstep(0.42,0.6,slick);          // slicks and riffles
    for(int i=0;i<${WATER_RINGS.length};i++){
      vec4 r=uRing[i]; if(r.w<=0.0) continue;
      vec2 d=p-r.xy; float l=length(d)+1e-3, x=l-0.05-r.z*0.42;
      n+=d/l*sin(x*62.0)*exp(-x*x*110.0)*r.w*1.5/(1.0+l*2.2);
    }
    /* the shore wanders off the floor mesh's own straight contour */
    float dep=max(vWA.x,0.0), e=dep-0.008-0.042*broad;
    wCov=smoothstep(0.0,0.02,e);
    wWet=smoothstep(0.0,0.03,dep)*(1.0-wCov);
    wN=normalize(vec3(n.x,1.0,n.y));
    vec3 I=normalize(vWP-cameraPosition);
    float c=clamp(-dot(I,wN),0.0,1.0);
    wF=(0.05+0.95*pow(1.0-c,3.0))*wCov;
    wT=exp(-max(e,0.0)/(0.35+0.65*abs(I.y))*vec3(8.0,5.6,4.7));
    diffuseColor.rgb*=(1.0-wT.g)*wCov;
#ifdef WATER_PLAIN
    vec2 q=p+wN.xz*0.25;
    diffuseColor.rgb+=NET*wT*vec3(0.42,0.45,0.38)*smoothstep(0.02,0.10,vWA.x)*wCov;
#endif
  }`)
    .replace("#include <normal_fragment_maps>","normal=normalize(mat3(viewMatrix)*wN);")
    .replace("#include <specularmap_fragment>","float specularStrength=max(wCov,wWet*0.35);")
    .replace("#include <fog_fragment>",`{
    vec3 lit=gl_FragColor.rgb;
  #ifdef USE_FOG
    lit*=1.0-smoothstep(fogNear,fogFar,fogDepth);
  #endif
#ifdef WATER_PLAIN
    gl_FragColor=vec4(lit+vec3(0.004,0.009,0.011)*wF,max(1.0-wT.g*(1.0-wF),wWet*0.4));
#else
    vec2 u=gl_FragCoord.xy/uRes;
    vec2 off=wN.xz*min(vWA.x*2.2,0.3)/max(fogDepth,0.6)*wCov;
    vec3 bed=texture2D(uBack,u+vec2(off.x*viewMatrix[0][0]+off.y*viewMatrix[2][0],off.x*viewMatrix[0][1]+off.y*viewMatrix[2][1])).rgb;
    vec2 q=vWP.xz+wN.xz*0.25;
    bed*=1.0+wCov*(NET*2.4-0.3)*smoothstep(0.02,0.10,vWA.x)*exp(-fogDepth*0.09);
    bed*=mix(vec3(1.0),wT,wCov)*(1.0-0.45*wWet);
    gl_FragColor=vec4(mix(bed,wF>0.004? mirror(vWP,reflect(normalize(vWP-cameraPosition),normalize(vec3(wN.x*0.5,1.0,wN.z*0.5)))) : vec3(0.0),wF)+lit,1.0);
  #ifdef USE_FOG
    if(fogDepth>fogFar) gl_FragColor.rgb=fogColor;   // nothing was read back for it
  #endif
#endif
  }`);
}
markShared(HALO_TEX);
const boneMat=new THREE.MeshPhongMaterial({map:texBone, bumpMap:texBone, bumpScale:0.006,
  color:0x7c7464, specular:0x2a2822, shininess:14});
const clothMat=new THREE.MeshPhongMaterial({map:texCloth, bumpMap:texCloth, bumpScale:0.0012,
  color:0x6f6a5e, specular:0x0c0b0a, shininess:4});
/* the outer layer reads darker and slightly greener than the shirt under
   it, so the coat separates from the body instead of merging into one
   uniform tan mass; boots and belt are near-black oiled leather */
const coatMat=new THREE.MeshPhongMaterial({map:texCloth, bumpMap:texCloth, bumpScale:0.0014,
  color:0x4c5348, specular:0x100f0c, shininess:5});
const bootMat=new THREE.MeshPhongMaterial({map:texCloth, color:0x2f2822,
  specular:0x1a1714, shininess:22});
const beltMat=new THREE.MeshPhongMaterial({map:texCloth, color:0x443424,
  specular:0x241d14, shininess:18});
const brassMat=new THREE.MeshPhongMaterial({color:0x6e5a2e, specular:0x8a7340, shininess:55});
markShared(voidMat,texCaveRock,boneMat,clothMat,brassMat,
           texCloth,texBone,texJournalPages,
           coatMat,bootMat,beltMat);
/* silk is lit as THREAD (silkMaterial, weblines.js): it glints where the
   lantern runs across a fibre, takes the fungus tint near the broods, and is
   never lit all over. The haze between the drawn threads is the clutches'
   loose silk, which is why these are made at the first descent. */
let webSheetMats, webTornMat, webFanMat, webStrandMat, webFunnelMat;
const WEB_TEX={sheet:[makeWebSheetTexture(false),makeWebSheetTexture(false)], torn:makeWebSheetTexture(true),
  fan:makeCobwebTexture(), strand:makeStrandTexture(), funnel:makeFunnelTexture()};
markShared(...WEB_TEX.sheet,WEB_TEX.torn,WEB_TEX.fan,WEB_TEX.strand,WEB_TEX.funnel);
function silkMats(){
  if(webStrandMat) return;
  const H=silkLayerTex(), W=(t,haze,rep)=>markShared(silkMaterial(t,{haze,hazeRep:rep,hazeMap:H}));
  webSheetMats=[W(WEB_TEX.sheet[0],0.8,2.3),W(WEB_TEX.sheet[1],0.8,1.9)];
  webTornMat=W(WEB_TEX.torn,0.8,2.1);
  webFanMat=W(WEB_TEX.fan,0.55,1.7);
  webStrandMat=markShared(silkMaterial(WEB_TEX.strand,{color:0xa8aeb2,opacity:0.75,emissive:0x0c0f10}));
  webFunnelMat=W(WEB_TEX.funnel,0.5,2);
}
/* a mesh of the loose silk itself. A vertex colour is (density, below zero
   where it hangs as a drape, -) */
function looseSilk(acc,g){
  const c=acc.fill(g).attributes.color, a=new Float32Array(c.count*2);
  /* stored as what is MISSING: silk without the attribute is whole */
  for(let i=0;i<c.count;i++){ a[i*2]=1-c.getX(i); a[i*2+1]=Math.min(0,c.getY(i)); }
  g.setAttribute("aSk",new THREE.BufferAttribute(a,2)); g.deleteAttribute("color");
}
/* the mushroom skin atlas (diffuse + emissive) shared by every colony */
const FSKIN=makeFungusSkin();
markShared(FSKIN.map,FSKIN.emit);

/* ---------------- fungus geometry: real mushrooms, lathe-built ----------------
   Every variety is a LatheGeometry whose profile points are hand-mapped into
   the skin atlas strips (stem fibers / glowing gills / banded cap / speckled
   bulb), so caps read as caps and undersides actually radiate. All meshes of
   a colony merge into ONE draw on the colony's Phong material — the glow is
   emissive (lights.js cold branch drives it), so shapes keep their shading. */
const {STEM:F_STEM, GILL:F_GILL, CAP:F_CAP, BULB:F_BULB, CONK:F_CONK, PORE:F_PORE, CORD:F_CORD}=FUNGUS_STRIPS;
const fv=(s,f)=>s[0]+(s[1]-s[0])*f;
function latheFungus(P,B,segs){
  const g=new THREE.LatheGeometry(P.map(p=>new THREE.Vector2(p[0],p[1])),segs);
  const uv=g.attributes.uv, N=P.length;
  for(let i=0;i<uv.count;i++) uv.setY(i, B[Math.round(uv.getY(i)*(N-1))]);
  return g;
}
/* the pores, the velvet and the veins of light are too fine for the atlas
   (72 px across a metre of bracket), so they are drawn per pixel by world
   position; the atlas carries tone and where the light is. `uLife` is a slow
   swell of light that wanders through a colony. */
const FUNGUS_LIFE={value:0};
function fungusCompile(sh){
  sh.uniforms.uLife=FUNGUS_LIFE;
  sh.vertexShader=sh.vertexShader.replace("#include <common>","#include <common>\nvarying vec3 vFW;")
    .replace("#include <begin_vertex>","#include <begin_vertex>\nvFW=(modelMatrix*vec4(position,1.0)).xyz;");
  sh.fragmentShader=sh.fragmentShader.replace("#include <common>",`#include <common>
varying vec3 vFW; uniform float uLife;
float fH3(vec3 p){ p=fract(p*0.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float fN(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(fH3(i),fH3(i+vec3(1,0,0)),f.x),mix(fH3(i+vec3(0,1,0)),fH3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(fH3(i+vec3(0,0,1)),fH3(i+vec3(1,0,1)),f.x),mix(fH3(i+vec3(0,1,1)),fH3(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fRel=0.0, fGlow=1.0;`)
  .replace("#include <map_fragment>",`#include <map_fragment>
  { float s=vUv.y, px=length(fwidth(vFW)), lum=dot(diffuseColor.rgb,vec3(0.33));
    float near=1.0-smoothstep(0.004,0.014,px), fine=1.0-smoothstep(0.0012,0.004,px);
    float n0=fN(vFW*13.0+3.7), n1=near>0.0? mix(0.5,fN(vFW*85.0),near) : 0.5, n2=fine>0.0? mix(0.5,fN(vFW*330.0),fine) : 0.5;
    fGlow=(0.72+0.56*n0)*(1.0+0.16*sin(dot(vFW,vec3(1.7,2.3,1.9))-uLife));
    if(s>0.75&&s<0.88){                           // PORES: a jittered comb of little lit tubes
      vec2 q=vFW.xz/0.021+(n1-0.5)*0.35, c=floor(q); float d=9.0;
      if(px<0.015) for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){ vec2 g=c+vec2(i,j);
        vec2 o=vec2(fH3(vec3(g,1.0)),fH3(vec3(g,7.0)))*0.55+0.22; d=min(d,length(g+o-q)); }
      float seen=1.0-smoothstep(0.005,0.015,px), pore=mix(0.22,smoothstep(0.42,0.22,d),seen);
      fGlow*=(0.14+1.1*pore)*(0.62+0.62*smoothstep(0.15,0.85,n0)); diffuseColor.rgb*=(1.2-0.95*pore)*(0.8+0.4*n1); fRel=-0.0045*pore*seen;
    } else if(s>0.43&&s<0.56){                    // BULB: light showing through where the skin has crazed
      float r=1.0-abs(2.0*fN(vFW*vec3(44.0,34.0,44.0)+n1*0.25)-1.0), v=mix(0.30,smoothstep(0.80,1.0,r),near)*step(vUv.x,5.0)+0.30*step(5.0,vUv.x);
      fGlow*=0.55+2.4*v; diffuseColor.rgb*=(0.72+0.5*n2)*(1.0-0.45*v); fRel=-0.0022*v*near+0.0012*n1+0.0005*n2;
    } else if(s>0.29&&s<0.74){                    // caps and shelf tops: dry velvet, with the odd raised patch
      float cap=step(s,0.42), w=smoothstep(0.66,0.80,fN(vFW*78.0+9.1))*near*cap;
      diffuseColor.rgb*=mix((0.62+0.55*n1+0.3*n2)*(0.75+0.5*n0), 0.80+0.22*n1+0.18*n2, cap); diffuseColor.rgb+=w*vec3(0.07,0.066,0.052);
      fRel=mix(0.0030*n1+0.0007*n2+0.010*lum*near, 0.0005*n1+0.0004*n2+0.0006*w+0.0025*lum*near, cap);
    } else { diffuseColor.rgb*=0.7+0.6*n1; fRel=(s<0.15? 0.010*lum : 0.006*lum)*near; }
  }`)
  .replace("#include <normal_fragment_maps>",`#include <normal_fragment_maps>
  { vec3 sx=dFdx(-vViewPosition), sy=dFdy(-vViewPosition), r1=cross(sy,normal), r2=cross(normal,sx);
    float det=dot(sx,r1); vec3 gr=sign(det)*(dFdx(fRel)*r1+dFdy(fRel)*r2);
    normal=normalize(abs(det)*normal-gr); }`)
  .replace("#include <emissivemap_fragment>",`#include <emissivemap_fragment>
  totalEmissiveRadiance*=fGlow;`);
}
/* a lathe that has been pushed about: normals again, and the seam welded */
function weldLathe(g,N){
  g.computeVertexNormals();
  const n=g.attributes.normal, last=n.count-N;
  for(let j=0;j<N;j++){
    const x=n.getX(j)+n.getX(last+j), y=n.getY(j)+n.getY(last+j), z=n.getZ(j)+n.getZ(last+j), l=Math.hypot(x,y,z)||1;
    n.setXYZ(j,x/l,y/l,z/l); n.setXYZ(last+j,x/l,y/l,z/l);
  }
  return g;
}
/* a toadstool, and no two alike: a dome, a bell with a nipple, or an old one
   opened flat and dished; the margin waves, the stipe bends up out of a
   swollen foot that is IN the ground, and the gill skirt is a share of the
   cap (a fixed 9cm of it made every small one an egg in a cup). Shape comes
   off a hash of the sizes, so it draws nothing from the level's stream. */
function toadstoolGeo(rc,rs,hs,ch,annulus){
  const h1=hash(rc*911+hs*357), h2=hash(rc*533+ch*771), h3=hash(hs*619+rs*1277), ph=h2*7;
  const kind= rc>0.2&&h1>0.45? 2 : h1<0.42? 1 : 0;
  const P=[],B=[], add=(r,y,b)=>{ P.push([r,y]); B.push(b); };
  const gd=Math.max(rc*(kind===2?0.24:0.36),Math.min(0.05,rc*0.62));                       // how deep the gills hang
  add(rs*1.5,-0.035, fv(F_STEM,0.02));
  add(rs*1.42,hs*0.06, fv(F_STEM,0.10));
  add(rs*1.0,hs*0.28, fv(F_STEM,0.35));
  if(annulus){                   // the torn veil: a skirt hanging off the stem
    add(rs*0.94,hs*0.62, fv(F_STEM,0.6));
    add(rs*1.75,hs*0.57, fv(F_GILL,0.3));
    add(rs*1.0,hs*0.70, fv(F_STEM,0.7));
  }
  add(rs*0.86,hs*0.85, fv(F_STEM,0.8));
  add(rs*1.12,hs, fv(F_STEM,0.98));
  add(rs*1.2,hs+0.002, fv(F_GILL,0.03));
  add(rc*0.60,hs+gd*(kind===2?0.25:-0.10), fv(F_GILL,0.45));
  add(rc*0.90,hs+gd*0.08, fv(F_GILL,0.72));
  add(rc*0.975,hs+gd*0.50, fv(F_GILL,0.99));
  add(rc,hs+gd*0.72, fv(F_CAP,0.02));
  const y0=hs+gd*0.72, H=kind===1? ch*1.1+rc*0.35 : kind===2? ch*0.42 : ch;
  const N=rc<0.1? 5 : 6;
  for(let i=1;i<=N;i++){
    const p=i/N, r=1-Math.pow(p,1.25);
    const f= kind===1? 0.88*Math.pow(1-r*r,0.72)+0.12*Math.max(0,1-r/0.3)
           : kind===2? Math.sin(Math.min(1,(1-r)*1.7)*Math.PI/2)-0.75*Math.pow(Math.max(0,1-r/0.5),2)
           : Math.sqrt(Math.max(0,1-r*r));
    add(Math.max(0.001,rc*r), y0+H*f, fv(F_CAP,0.06+0.94*p));
  }
  const g=latheFungus(P,B,rc<0.1? 11 : rc<0.18? 14 : 20), a=g.attributes.position;
  const amp=rc<0.1? 0.012 : (kind===2?0.06:0.025)+0.03*h3, ba=h3*7, bend=hs*(0.10+0.35*h2), tilt=kind===1? 0.08 : 0.10+0.16*h1;
  for(let i=0;i<a.count;i++){
    let x=a.getX(i), y=a.getY(i), z=a.getZ(i);
    const r=Math.hypot(x,z), th=Math.atan2(z,x), k=y>hs*0.99? Math.min(1,r/rc) : 0;
    const w=k*k*amp*(Math.sin(th*3+ph)+0.6*Math.sin(th*5-ph*2.1)), s=1+w*0.6;
    x*=s; z*=s; y+=w*rc*0.9;
    const t=clamp(y/hs,0,1.4), off=bend*t*t;              // the stipe's bow, and the cap riding it over
    y-=k*tilt*(x*Math.cos(ba)+z*Math.sin(ba));
    a.setXYZ(i, x+Math.cos(ba)*off, y, z+Math.sin(ba)*off);
  }
  return weldLathe(g,P.length);
}
/* a BRACKET: a half shelf grown OUT of the rock — a hoof as deep as a third
   of its width where it meets the wall, thinning to a rolled, wandering
   margin; its top terraced by its growth zones, its underside running down
   onto the rock, with a younger shelf or two budding off its flank. A thin
   lens stuck to the wall by one edge read as a flying saucer. Built facing
   +z out of a wall at z=0; the fan runs a little past ±90° and its back sits
   3cm into the rock, so no seam shows. */
function bracketGeo(rc){
  const seed=Math.random()*9, T=rc*rand(0.26,0.38);
  const zones=2+Math.floor(Math.random()*3), lob=rand(0.05,0.1);
  const pos=[], uv=[], idx=[];
  const shelf=(rc,T,NA,NT,NB,seed,ox,oy,yaw)=>{
    const R=th=>rc*(1+lob*Math.sin(th*3+seed)+0.05*Math.sin(th*7-seed*1.3)+0.025*Math.sin(th*13+seed*2.7));
    const lie=(p,th)=>-rc*0.09*p*p*p+rc*0.055*Math.sin(th*4.3+seed*3.1)*p*p+rc*0.012*Math.sin(th*19+seed)*p;
    const top=(p,th)=>T*(0.13+1.05*Math.pow(1-p,0.8))+T*0.16*Math.sin(p*Math.PI*zones*1.5+seed+0.5*Math.sin(th*2+seed))*p*(1.15-p)*2+lie(p,th);
    const bot=(p,th)=>-T*(0.10+1.15*Math.pow(1-p,1.6))+lie(p,th);
    const cy=Math.cos(yaw), sy=Math.sin(yaw);
    const push=(th,p,y,u,v)=>{ const rr=R(th)*p, x=Math.sin(th)*rr, z=Math.cos(th)*rr;
      pos.push(x*cy+z*sy+ox, y+oy, z*cy-x*sy-0.03); uv.push(u,v); };
    const V=(S,p)=>S[0]+(S[1]-S[0])*(1-p), o=pos.length/3, W=NT+3;
    for(let i=0;i<=NA;i++){
      const th=(i/NA-0.5)*Math.PI*1.1, u=i/NA*2.2+seed;
      for(let j=0;j<=NT;j++) push(th,j/NT,top(j/NT,th),u,V(F_CONK,j/NT));
      push(th,1+0.10*T/rc,T*0.02+lie(1,th),u,F_CONK[0]);
      push(th,1,bot(1,th),u,F_CONK[0]);
    }
    for(let i=0;i<NA;i++)for(let j=0;j<W-1;j++){ const q=o+i*W+j, r=q+W; if(j) idx.push(q,r,q+1); idx.push(r,r+1,q+1); }
    const o2=pos.length/3, W2=NB+1;
    for(let i=0;i<=NA;i++){ const th=(i/NA-0.5)*Math.PI*1.1;
      for(let j=0;j<=NB;j++) push(th,j/NB,bot(j/NB,th),i/NA,V(F_PORE,j/NB)); }
    for(let i=0;i<NA;i++)for(let j=0;j<NB;j++){ const q=o2+i*W2+j, r=q+W2; if(j) idx.push(q,q+1,r); idx.push(r,q+1,r+1); }
  };
  if(rc<0.3) shelf(rc,T,16,6,4,seed,0,0,0); else shelf(rc,T,24,9,5,seed,0,0,0);
  if(rc>0.24){
    const s=hash(seed*31.7)<0.5?-1:1, k=0.34+0.2*hash(seed*17.3);
    shelf(rc*k,T*k*1.1,12,4,3,seed*2.3,s*rc*0.62,-T*(0.55+0.5*hash(seed*7.7)),s*0.25);
    if(hash(seed*53.1)<0.5) shelf(rc*k*0.6,T*k*0.7,10,3,2,seed*3.7,-s*rc*0.5,-T*0.9,-s*0.3);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
/* one coral: a stalk that wanders up and forks, each branch ending in a
   blunt lit knob — a straight cone is a tooth */
function fingerGeo(r,hgt){
  const pos=[], uv=[], idx=[];
  const limb=(x,y,z,dx,dz,len,r0,r1,S,N,v0,v1,sd)=>{
    const o=pos.length/3, at=[];
    for(let i=0;i<=N;i++){
      const t=i===N? 1 : i/(N-1)*0.93, bx=x+dx*t*len+Math.sin(t*4+sd)*len*0.05-Math.sin(sd)*len*0.05,
        bz=z+dz*t*len+Math.cos(t*3.4+sd)*len*0.05-Math.cos(sd)*len*0.05, by=y+len*t*(1-0.25*Math.hypot(dx,dz));
      at.push([bx,by,bz]);
      const q=i===N? 0.0005 : (r0+(r1-r0)*t)*(1+0.08*Math.sin(t*17+sd))*(i===N-1?0.8:1);
      for(let k=0;k<=S;k++){ const a=k/S*Math.PI*2;
        pos.push(bx+Math.cos(a)*q,by,bz+Math.sin(a)*q); uv.push(10+k/S,fv(F_BULB,v0+(v1-v0)*t)); }   // u past 5: smooth-skinned, no crazing
    }
    const W=S+1; for(let i=0;i<N;i++)for(let k=0;k<S;k++){ const a=o+i*W+k, b=a+W; idx.push(a,b,a+1, b,b+1,a+1); }
    return at;
  };
  const sd=hash(r*3371+hgt*97)*7, m=limb(0,-0.02,0,0,0,hgt,r*0.62,r*0.36,6,5,0.03,1,sd);
  const nf=hgt>0.24? 2 : 1;
  for(let k=0;k<nf;k++){ const a=sd*3+k*2.6, f=m[k?3:2], l=hgt*(0.34+0.14*hash(sd+k));
    limb(f[0],f[1],f[2],Math.cos(a)*0.75,Math.sin(a)*0.75,l,r*0.42,r*0.30,5,3,0.4,1,sd+k*2); }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
/* a puffball: slumped, puckered at the foot, with a torn mouth in its crown */
function puffGeo(r){
  const h1=hash(r*2711), P=[], B=[], add=(x,y,b)=>{ P.push([r*x,r*y]); B.push(fv(F_BULB,b)); };
  add(0.30,-1.05,0.02); add(0.72,-0.72,0.10); add(1.0,-0.12,0.28); add(0.93,0.32,0.45); add(0.68,0.68,0.65);
  add(0.34,0.88,0.82); add(0.17,1.0+0.12*h1,0.93); add(0.10,0.97,1); add(0.001,0.72,1);
  const g=latheFungus(P,B,r<0.09?10:14), a=g.attributes.position;
  for(let i=0;i<a.count;i++){ const x=a.getX(i), y=a.getY(i), z=a.getZ(i), t=Math.atan2(z,x);
    const k=1+0.05*Math.sin(t*2+h1*7)+0.05*Math.sin(t*5+y/r*2.1+h1*3)*Math.max(0,1-Math.abs(y)/r);
    a.setXYZ(i,x*k,y,z*k); }
  return weldLathe(g,P.length);
}
/* a mycelium cord: a thin tapering ribbon that follows the DISPLACED rock
   surface point by point — real geometry, not a decal (it undulates with
   the relief it grows over).
   IT IS SKINNED AS STIPE, NOT AS BULB. Mycelium is the same pale flesh
   the stalk is made of, and the stem strip's emissive is what that wants:
   near-dark, a few threads of glow running through it. Mapped into the
   BULB strip — which is the pore skin, the brightest thing on the atlas —
   a branching system stopped being a root and became a bolt of white
   lightning painted across the rock, brighter than the mushrooms it was
   supposed to be feeding. The glow belongs to the fruiting body. */
function cordGeo(raw){
  const pos=[],nor=[],uv=[],idx=[], pts=[];
  /* one more point in every stride, on the curve through its neighbours: a
     root bends, it does not turn corners */
  const mid=(a,b,c,d)=>(-a+9*b+9*c-d)/16;
  raw.forEach((p,i)=>{ pts.push(p); const c=raw[i+1]; if(!c) return;
    const a=raw[i-1]||p, d=raw[i+2]||c, m={};
    for(const k of ["x","y","z","nx","ny","nz","w"]) m[k]=mid(a[k],p[k],c[k],d[k]);
    pts.push(m); });
  const N=pts.length;
  for(let i=0;i<N;i++){
    const p=pts[i], q=pts[Math.min(i+1,N-1)], o=pts[Math.max(i-1,0)];
    let dx=q.x-o.x, dy=q.y-o.y, dz=q.z-o.z;
    const dl=Math.hypot(dx,dy,dz)||1; dx/=dl; dy/=dl; dz/=dl;
    /* ribbon side = path direction × surface normal */
    let sx=dy*p.nz-dz*p.ny, sy=dz*p.nx-dx*p.nz, sz=dx*p.ny-dy*p.nx;
    const sl=Math.hypot(sx,sy,sz)||1, w=p.w/2;
    sx*=w/sl; sy*=w/sl; sz*=w/sl;
    pos.push(p.x-sx,p.y-sy,p.z-sz, p.x+sx,p.y+sy,p.z+sz);
    /* the edges' normals lean out, so a flat ribbon takes the light as a round cord */
    const e=0.85*2/p.w;
    nor.push(p.nx-sx*e,p.ny-sy*e,p.nz-sz*e, p.nx+sx*e,p.ny+sy*e,p.nz+sz*e);
    uv.push(i*0.4, fv(F_CORD,0.1), i*0.4, fv(F_CORD,0.9));
    if(i<N-1){ const a=i*2; idx.push(a,a+1,a+3, a,a+3,a+2); }
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("normal",new THREE.Float32BufferAttribute(nor,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx);
  return g;
}

/* ---------------- rhizomorphs: the colony's ROOT SYSTEM ---------------
   A mycelial cord is not a line, and a root system is not a starburst.
   The first pass drew 2-4 unbranched ribbons of even weight leaving the
   colony's CENTRE and running off in straight-ish sweeps — five strokes
   from a point, growing out of nothing in particular. Three things are
   what make a growth read as ROOT rather than as paint:

     · it LEAVES A MUSHROOM. Cords start at the base of an actual
       fruiting body — the stipe of a toadstool, the underside of a
       bracket shelf — never at the group's average position.
     · it FORKS, and every daughter is markedly thinner than its parent.
       Equal-weight children are a fishbone. The hierarchy — trunk, two
       or three primaries, their own branches, hair-fine tips — is the
       whole silhouette; a cord that only tapers is still one line.
     · it CLINGS. Every point is placed on the real displaced surface,
       and a wall system that reaches the skirting LAYS OVER onto the
       floor and keeps going: the ribbon rolls from standing in the wall
       plane to lying flat, over about a third of a metre. Stopping dead
       at the foot is what left the old cords looking stuck on.

   One walker does both surfaces. `mode` flips from wall to floor when a
   branch reaches the foot, and the heading it was carrying down the face
   becomes the heading it carries out across the ground. Cost is held by
   a per-colony segment BUDGET, and the whole system merges into the
   colony's single mesh — twenty branches still cost zero extra draws. */
function rhizoSystem(cfg){
  const out=[];
  let budget=cfg.budget;
  const UPX=cfg.onWall? ((cfg.fdy!==0)?1:0) : 0;      // the wall-parallel axis
  const UPZ=cfg.onWall? ((cfg.fdx!==0)?1:0) : 0;
  const wnx=-cfg.fdx, wnz=-cfg.fdy;                   // wall normal, into the room

  const emit=(br,pts)=>{
    if(br.mode==="wall"){
      const wx=cfg.ax+UPX*br.u, wz=cfg.az+UPZ*br.u;
      const fy=floorYAt(wx,wz), y=Math.max(br.y,fy+0.03);
      /* t: 1 well up the face, 0 at the foot. It rolls the ribbon's plane
         from the wall's onto the floor's, and takes the stand-off out
         with it, so the lay-over has no crease in it. */
      const t=clamp((y-fy-0.04)/0.34,0,1);
      const nx=wnx*t, nz=wnz*t, ny=1-t, nl=Math.hypot(nx,ny,nz)||1;
      const F=wallField(wx,y,wz);
      pts.push({x:wx+F.x+wnx*0.03*t, y:y, z:wz+F.z+wnz*0.03*t,
                nx:nx/nl, ny:ny/nl, nz:nz/nl, w:br.w});
    } else {
      pts.push({x:br.x, y:floorYAt(br.x,br.z)+0.03, z:br.z, nx:0,ny:1,nz:0, w:br.w});
    }
  };
  /* one step along the surface. A DRIFTING heading, never an independent
     kick per step — that came out as neon lightning scribbled on the rock */
  const step=(br)=>{
    if(br.bias) br.head-=br.head*br.bias;        // a cord with somewhere to be
    br.head+=(srand()-0.5)*br.wob; br.head*=0.94;
    if(br.mode==="wall"){
      br.u+=Math.sin(br.head)*br.step;
      br.y-=Math.cos(br.head)*br.step;
      const wx=cfg.ax+UPX*br.u, wz=cfg.az+UPZ*br.u;
      if(br.y<=floorYAt(wx,wz)+0.05){                  // the foot: lay over and run on
        br.mode="floor"; br.x=wx; br.z=wz;
        br.head=Math.atan2(wnz,wnx)+br.head*0.7;       // out into the room, keeping its lean
      }
    } else {
      br.x+=Math.cos(br.head)*br.step;
      br.z+=Math.sin(br.head)*br.step;
    }
  };
  const grow=(br,depth)=>{
    const pts=[];
    emit(br,pts);
    for(let n=0;n<br.len&&budget>0;n++){
      step(br); budget--;
      br.w*=br.taper;
      emit(br,pts);
      if(depth<3&&n>0&&n<br.len-1&&budget>12&&srand()<br.fork){
        /* the daughter leaves from exactly where the parent stands, so a
           fork can never open a gap; the parent leans off it and thins */
        const div=rand(0.45,1.15)*(srand()<0.5?-1:1);
        const d=Object.assign({},br,{head:br.head+div, w:br.w*rand(0.50,0.68),
          len:Math.max(3,Math.round(br.len*rand(0.45,0.70))),
          step:br.step*rand(0.70,0.90), fork:br.fork*0.7, wob:br.wob*1.15});
        const dp=grow(d,depth+1);
        if(dp.length>1) out.push(dp);
        br.head-=div*0.28; br.w*=0.86;
      }
    }
    /* the tips run out as HAIRS — a branch that just stops has a cut end */
    if(depth<3&&budget>9&&br.w<0.030){
      const nh=2+(srand()<0.5?1:0);
      for(let i=0;i<nh;i++){
        if(budget<4) break;
        const h=Object.assign({},br,{head:br.head+rand(-0.95,0.95),
          w:Math.min(br.w,0.013), len:3, step:br.step*0.55, taper:0.86, fork:0});
        const hp=grow(h,9);
        if(hp.length>1) out.push(hp);
      }
    }
    return pts;
  };
  /* SEVERAL primaries leave each body, not one. A single trunk that then
     divides is a TREE — and a tree drawn on a wall is what the first pass
     of this rewrite looked like. What leaves a stipe is a FAN of cords of
     roughly equal order, which then branch. */
  cfg.anchors.forEach((a,ai)=>{
    const prim=3+Math.floor(srand()*2);
    for(let k=0;k<prim;k++){
      if(budget<10) return;
      const br=cfg.onWall
        ? {mode:"wall", u:a.u, y:a.y, head:rand(-0.85,0.85)}
        : {mode:"floor", x:a.x, z:a.z, head:Math.random()*Math.PI*2};
      /* SHORT steps and EARLY forks. Long strides and a late first fork
         spend the whole budget on reach, and what comes out is three or
         four lone wires wandering two metres off across the floor. What
         a colony sits in is a MAT — densest at the stipe, thinning to
         hairs inside a metre — so the branches are short and there are
         many of them. */
      br.step=rand(0.10,0.16); br.w=cfg.w0*rand(0.72,1); br.taper=0.960;
      br.fork=0.30; br.wob=cfg.onWall?0.28:0.38; br.bias=0;
      br.len=6+Math.floor(srand()*4);
      /* the leader: one cord off the first body runs the WHOLE way to the
         foot of the wall and lays over onto the floor. Grown first so it
         gets the budget, biased toward straight down so it arrives, and
         forking less than the rest so it stays legible as the trunk. */
      if(cfg.onWall&&ai===0&&k===0){
        br.step=rand(0.15,0.20);
        br.len=Math.ceil((a.y-floorYAt(cfg.ax,cfg.az))/br.step)+5;
        br.w=cfg.w0; br.bias=0.16; br.fork=0.14;
      }
      const pts=grow(br,0);
      if(pts.length>1) out.push(pts);
    }
  });
  return out;
}

/* pushes a lathe out of rotational symmetry (radial noise, optional
   fluting, a slow lean) and welds its seam: the silk funnels and wraps */
function dripNoise(g,seed,leanAmt,flute=0){
  const pos=g.attributes.position;
  let y0=1e9, y1=-1e9;
  for(let i=0;i<pos.count;i++){ const y=pos.getY(i); if(y<y0)y0=y; if(y>y1)y1=y; }
  const la=Math.random()*7, lx=Math.cos(la)*leanAmt, lz=Math.sin(la)*leanAmt;
  const f1=5+Math.floor(Math.random()*4), f2=f1*2+1;
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i), y=pos.getY(i), z=pos.getZ(i);
    const a=Math.atan2(z,x), t=(y-y0)/((y1-y0)||1);
    const n=1+0.10*Math.sin(a*2+y*0.9+seed)+0.05*Math.sin(a*3-y*1.4+seed*1.7)
             +flute*(0.08*Math.sin(a*f1+y*0.3+seed*2.6)+0.035*Math.sin(a*f2-y*0.2+seed))*(0.35+0.65*(1-t));
    pos.setX(i, x*n+lx*y); pos.setZ(i, z*n+lz*y);
  }
  g.computeVertexNormals();
  smoothShade(g,-1);                       // the lathe's seam and poles
  return g;
}
const V2=(x,y)=>new THREE.Vector2(Math.max(x,0.001),y);
/* ---- speleothems, grown ring by ring ----
   The smooth lathes read as BLOBS: a taper with a gentle flute is a candle
   made of soap, however good the stone it wears. A formation is built by
   what the water did to it, and that is what `speleo` sculpts, ring by ring
   over a radius profile `prof(t)` (t 0 at the root, 1 at the tip):
     · RIBS — the runnels of the water film, meandering as they go down,
       strongest toward the root where the flow has had longest to work;
     · LIPS — flow lobes that stand out and overhang, sharp underneath and
       gentle on top (a stack of them is the pagoda stalagmite; many small
       ones are a stalactite's growth rings);
     · NODULES — the popcorn that grows where the drip splashes;
     · MINERAL BANDS along the height (cream calcite, iron orange, grey) and
       CAVITY — the grooves and the shadow under each lip — in vertex colour,
       which multiplies the baked calcite.
   Sides and rows follow the size of the thing, so a nub costs what a nub is
   worth. The skirt runs under the floor (or into the vault) and the tip
   closes. Returned geometry grows up from y=0; `hang` turns it over. */
/* 3D value noise (smooth, about -0.5..0.5) and a three-octave sum of it:
   what knocks a formation out of round */
const _h3=(x,y,z)=>{ const n=Math.sin(x*127.1+y*311.7+z*74.7)*43758.5453; return n-Math.floor(n); };
function vnoise3(x,y,z){
  const ix=Math.floor(x), iy=Math.floor(y), iz=Math.floor(z);
  const fx=x-ix, fy=y-iy, fz=z-iz, ux=fx*fx*(3-2*fx), uy=fy*fy*(3-2*fy), uz=fz*fz*(3-2*fz);
  const a0=_h3(ix,iy,iz), a1=_h3(ix+1,iy,iz), a2=_h3(ix,iy+1,iz), a3=_h3(ix+1,iy+1,iz);
  const b0=_h3(ix,iy,iz+1), b1=_h3(ix+1,iy,iz+1), b2=_h3(ix,iy+1,iz+1), b3=_h3(ix+1,iy+1,iz+1);
  const p0=a0+(a1-a0)*ux, p1=a2+(a3-a2)*ux, q0=b0+(b1-b0)*ux, q1=b2+(b3-b2)*ux;
  const p=p0+(p1-p0)*uy, q=q0+(q1-q0)*uy;
  return p+(q-p)*uz-0.5;
}
const fbm3d=(x,y,z)=>vnoise3(x,y,z)+0.5*vnoise3(x*2.03+5.1,y*2.03+1.7,z*2.03+9.3)+0.25*vnoise3(x*4.1+2.2,y*4.1+7.9,z*4.1+3.3);
const BAND_TINTS=[[1.1,1.1,1.08],[0.9,0.82,0.72],[0.78,0.78,0.77],[1.16,1.16,1.13],[0.7,0.68,0.64],[0.94,0.9,0.84]];
function speleo(h,r,prof,o={}){
  /* what hangs is never nearer than a couple of metres: it takes half the
     rings. Up close a formation's rows matter, its columns less. */
  const segs=o.segs||(o.hang? (r<0.07?6:r<0.16?9:r<0.35?13:18) : r<0.07?8:r<0.16?12:r<0.35?18:22);
  const step=Math.max(0.028,Math.min(0.08,r*0.26))*(o.hang? 1.7 : 1.15);
  const rows=o.rows||clamp(Math.round(h/step),8,o.hang? 36 : 56);
  const sd=Math.random()*20;
  const ribN=o.ribN||(4+Math.floor(Math.random()*4)), ribA=o.ribs===undefined? 0.10 : o.ribs;
  const lobes=(o.lobes||[]).map(L=>Object.assign({ph:Math.random()*7},L));
  const nBand=3+Math.floor(Math.random()*5), bands=[];
  for(let i=0;i<nBand;i++) bands.push({t:Math.random(), w:rand(0.06,0.2), c:BAND_TINTS[Math.floor(Math.random()*BAND_TINTS.length)], k:rand(0.5,0.95)});
  const grime=o.hang? 0 : rand(0.25,0.45);         // the root, dirty with the floor it grew from
  const la=Math.random()*7, lean=o.lean===undefined? 0.06:o.lean, lx=Math.cos(la)*lean, lz=Math.sin(la)*lean;
  const knob=o.knob||0;
  /* never round, never straight: 3D lumps at the scale of the girth and a
     finer knobbling over them, and an axis that wanders as it grows */
  const lump=o.lump===undefined? 0.13 : o.lump, bumpA=r<0.12? 0 : o.bump===undefined? 0.05 : o.bump;   // a knobble on a thin one is under a pixel
  const nOff=[Math.random()*50,Math.random()*50,Math.random()*50];
  const wa=rand(1.2,2.8), wph=Math.random()*7, wph2=Math.random()*7, wamp=(o.wander===undefined? 0.1:o.wander)*r;
  /* some carry a stripe or two down one side, iron in the water that ran there */
  const stripes=Math.random()<(o.stripes||0.35)? [0,1].slice(0,1+Math.floor(Math.random()*2)).map(()=>({a:Math.random()*Math.PI*2, w:rand(0.12,0.35), c:BAND_TINTS[Math.random()<0.5?1:4]})) : [];
  const pos=[], col=[], uv=[], idx=[];
  /* what a lobe does round the body depends on the column alone, and along
     the height on the ring alone: both are tabled, not redone per vertex */
  const aroundT=lobes.map(L=>{ const A=new Float32Array(segs+1);
    for(let i=0;i<=segs;i++){ const a=(i%segs)/segs*Math.PI*2; A[i]=0.62+0.38*Math.sin(a*2+L.ph)+0.12*Math.sin(a*5-L.ph); }
    return A; });
  const lobeK=new Float32Array(lobes.length), lobeU=new Float32Array(lobes.length);
  const ring=(t,y,R,skirt)=>{
    const o0=pos.length/3;
    lobes.forEach((L,q)=>{ const u=(t-L.t)*h/Math.max(0.04,r*(L.w||0.9));
      lobeK[q]=L.a*(u<0? Math.exp(-u*u*16) : Math.exp(-u*u*2.0)); lobeU[q]=Math.exp(-(u+0.32)*(u+0.32)*14)*L.a*4; });
    const wander=0.45*Math.sin(y*1.1+sd)+0.22*Math.sin(y*2.9+sd*1.3);
    for(let i=0;i<=segs;i++){
      const a=(i%segs)/segs*Math.PI*2;
      const rs=Math.sin(ribN*(a+wander*0.35)+sd)*0.5+0.5;
      /* the runnels start above the skirt: carried down into the flare they
         stood out of it as spikes, a stalagmite on insect legs */
      const ribT=ribA*(o.ribRoot? 0.3+0.7*(1-t) : 1)*(skirt? 0 : Math.min(1,t*h/Math.max(0.12,r*0.6)));
      let k=1+ribT*(rs-0.5)*2;
      let under=0;
      for(let q=0;q<lobes.length;q++){
        const around=aroundT[q][i];
        k+=lobeK[q]*around;
        under=Math.max(under,lobeU[q]*around);
      }
      if(knob){
        const px=Math.cos(a)*R, pz=Math.sin(a)*R;
        const n=Math.sin(px*31+y*27+sd)*Math.sin(pz*29-y*23+sd*1.7)*Math.sin(px*17+pz*19+y*11)
               *(0.6+0.4*Math.sin(a*3.3+y*5.1+sd));
        k+=knob*Math.max(0,n)*Math.max(0,n)*6*(1-t)*(1-t);     // popcorn grows in the splash zone
      }
      if(!skirt){
        /* squat in height and wide around, so the lumps STACK like growth;
           stretched the other way they hang in folds and the stone is cloth */
        const sx=Math.cos(a)*R/(r*1.5)+nOff[0], sy=y/(r*1.05)+nOff[1], sz=Math.sin(a)*R/(r*1.5)+nOff[2];
        k+=lump*(r<0.08? vnoise3(sx,sy,sz)*1.4 : fbm3d(sx,sy,sz))*2*(o.spread? 1 : Math.min(1,t*h/Math.max(0.1,r*0.5)))
          +(bumpA? bumpA*vnoise3(sx*4.3,sy*4.3,sz*4.3)*2 : 0);
      }
      const rad=Math.max(0.0012,R*(skirt? 1.08 : k));
      const wy=Math.sin(t*Math.PI*wa+wph)*t, wz=Math.sin(t*Math.PI*wa*0.8+wph2)*t;
      pos.push(Math.cos(a)*rad+lx*y+wamp*wy, y, Math.sin(a)*rad+lz*y+wamp*wz);
      /* cavity: the bottom of a groove, the shadow under a lip */
      let ao=(0.82+0.18*(ribT>0.001? rs : 1))*(1-Math.min(0.45,under));   // dark furrows are BARK
      let cr=1, cg=1, cb=1;
      for(const B of bands){ const d=Math.abs(t-B.t)/B.w; if(d<1){ const w=(1-d*d)*B.k;
        cr*=1+(B.c[0]-1)*w; cg*=1+(B.c[1]-1)*w; cb*=1+(B.c[2]-1)*w; } }
      for(const S of stripes){ const d=Math.abs(Math.atan2(Math.sin(a-S.a),Math.cos(a-S.a)))/S.w; if(d<1){ const w=(1-d*d)*0.8;
        cr*=1+(S.c[0]-1)*w; cg*=1+(S.c[1]-1)*w; cb*=1+(S.c[2]-1)*w; } }
      const gm=1-grime*Math.max(0,1-t*h/Math.max(0.15,r*0.9));
      col.push(cr*ao*gm,cg*ao*gm*0.97,cb*ao*gm*0.93);
      uv.push(0,0);
    }
    return o0;
  };
  const starts=[];
  /* the root runs deep into the rock and is CLOSED: where the vault rises
     past a shallow open skirt, you look up into a funnel */
  const yS=o.hang? -0.5 : -0.3;
  starts.push(ring(0,yS,0.001,true));
  starts.push(ring(0,yS,prof(0)*r*(o.hang? 1 : 1.2),true));
  for(let j=0;j<=rows;j++){ const t=j/rows; starts.push(ring(t,t*h,prof(t)*r,false)); }
  for(let j=0;j<starts.length-1;j++){
    const A=starts[j], B=starts[j+1];
    for(let i=0;i<segs;i++){ const a=A+i, b=B+i; idx.push(a,b,a+1, b,b+1,a+1); }   // outward: a runs +x→+z, so up × round
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("color",new THREE.Float32BufferAttribute(col,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx); g.computeVertexNormals();
  /* weld by the ring layout, not by position: each ring's first and last
     vertex are the seam, and the cap and the tip are poles */
  const N=g.attributes.normal.array, W=segs+1;
  for(let j=0;j<starts.length;j++){
    const A=starts[j]*3, B=(starts[j]+segs)*3;
    for(let k=0;k<3;k++){ const m=(N[A+k]+N[B+k])/2; N[A+k]=m; N[B+k]=m; }
  }
  for(const j of prof(1)*r<0.005? [0,starts.length-1] : [0]){
    let x=0,y=0,z=0; const o0=starts[j];
    for(let i=0;i<W;i++){ x+=N[(o0+i)*3]; y+=N[(o0+i)*3+1]; z+=N[(o0+i)*3+2]; }
    const l=Math.hypot(x,y,z)||1;
    for(let i=0;i<W;i++){ N[(o0+i)*3]=x/l; N[(o0+i)*3+1]=y/l; N[(o0+i)*3+2]=z/l; }
  }
  if(o.hang) g.rotateX(Math.PI);
  return g;
}
const crown=(t,dome)=> t>1-dome? Math.sqrt(Math.max(0,1-Math.pow((t-(1-dome))/dome,2))) : 1;
/* a stalagmite, in one of the four shapes they actually take */
function stalagmiteGeo(r,h,lean=0.06){
  const kind=Math.random(), dome=Math.min(0.4,rand(0.9,1.4)*r/h+0.06);
  const flare=t=>0.22*Math.exp(-t*22);
  if(kind<0.30){                              // a CANDLE: straight-sided, wax runs down it
    const nL=2+Math.floor(Math.random()*3), lobes=[];
    for(let i=0;i<nL;i++) lobes.push({t:rand(0.1,0.8), a:rand(0.05,0.12)});
    return speleo(h,r,t=>(0.74+0.26*(1-t))*crown(t,dome)+flare(t),{ribs:0.06,ribRoot:true,lobes,knob:0.01,lean,lump:0.14});
  }
  if(kind<0.55){                              // a CONE, ringed as it rose
    const lobes=[]; for(let i=0;i<4+Math.floor(Math.random()*5);i++) lobes.push({t:rand(0.08,0.85), a:rand(0.03,0.08), w:0.6});
    return speleo(h,r,t=>(1-0.62*Math.pow(t,0.9))*crown(t,dome*0.8)+flare(t),{ribs:0.05,ribRoot:true,lobes,knob:0.012,lean});
  }
  if(kind<0.8){                               // a PAGODA: a stack of splash plates
    const n=3+Math.floor(Math.random()*4), lobes=[];
    for(let i=0;i<n;i++) lobes.push({t:0.12+i/n*0.78+rand(-0.03,0.03), a:rand(0.35,0.7)*(1-i/n*0.35), w:0.8});
    return speleo(h,r*0.72,t=>(0.95-0.25*t)*crown(t,dome)+flare(t),{ribs:0.08,lobes,knob:0.008,lean:lean*0.5});
  }
  /* a TOTEM: lumps on lumps, the drip having wandered */
  const ph=Math.random()*7, b=rand(2.2,4.2), lobes=[];
  for(let i=0;i<2+Math.floor(Math.random()*3);i++) lobes.push({t:rand(0.15,0.8), a:rand(0.1,0.22), w:1.2});
  return speleo(h,r,t=>(0.9-0.35*t)*(1+0.11*Math.sin(t*Math.PI*b+ph))*crown(t,dome)+flare(t),
    {ribs:0.06,ribRoot:true,lobes,knob:0.016,lean:lean*1.4,lump:0.16});
}
/* a stalactite: flared into the vault, a carrot ringed with its growth,
   fine flow lines, a fine tip that ends in the drop it is growing from */
function stalactiteGeo(r,h,lean=0.05){
  const kk=rand(1.0,1.6), lobes=[];
  for(let i=0;i<5+Math.floor(Math.random()*8);i++) lobes.push({t:rand(0.05,0.9), a:rand(0.03,0.09), w:0.45});
  if(Math.random()<0.35) lobes.push({t:rand(0.15,0.5), a:rand(0.15,0.3), w:0.9});   // a drapery collar
  return speleo(h,r,t=>Math.pow(1-t,kk)*0.97+0.35*Math.exp(-t*18)+(t>0.97? 0 : 0.03),
    {ribs:0.06,lobes,lean,hang:true,lump:0.12,bump:0.035,wander:0.12,stripes:0.2,rows:clamp(Math.round(h/0.05),10,48)});
}
/* a soda straw: a hollow calcite tube the width of a drop, hanging */
function strawGeo(r,h){
  const pts=[V2(0.001,-0.1),V2(r*2.2,-0.06),V2(r*1.1,0.03),V2(r,h*0.5),V2(r*0.92,h*0.94),
             V2(r*1.25,h*0.985),V2(0.001,h)];
  const g=new THREE.LatheGeometry(pts,6);
  g.rotateX(Math.PI);
  g.computeVertexNormals();
  return plainUV(g);
}
/* a full column: stalagmite and stalactite met in the middle — waisted,
   flared into the floor and the vault, draped and ribbed like poured wax */
function columnGeo(r,h){
  const waist=rand(0.4,0.6), lobes=[];
  for(let i=0;i<3+Math.floor(Math.random()*4);i++) lobes.push({t:rand(0.1,0.9), a:rand(0.05,0.14), w:1.1});
  return speleo(h,r,t=>{
    const d=Math.abs(t-waist)/Math.max(waist,1-waist);
    return (0.48+0.52*Math.pow(d,1.3))+0.45*(Math.exp(-t*12)+Math.exp(-(1-t)*12));
  },{ribs:0.10,ribN:7+Math.floor(Math.random()*5),lobes,knob:0.008,lean:0.01,segs:26,lump:0.16,wander:0.05,stripes:0.6,rows:clamp(Math.round(h/0.12),24,80)});
}
/* a snapped-off stump: broad, barely tapered, sheared ragged at the top */
function stumpGeo(r,h){
  return speleo(h,r,t=>(0.85+0.15*(1-t))*(t>0.84? Math.max(0.1,(1-t)/0.16) : 1),{ribs:0.1,knob:0.02,lean:0.05});
}
/* a flowstone mound: poured, not stood — the height rises as (1-ρ²)^1.5
   from a feather edge under the floor, so its profile is inverted into
   ρ(t)=√(1−t^⅔). A steep-sided dome is a plate on the floor, and terrace
   lips near its edge stood up out of the silt as claws. */
function moundGeo(r,squash){
  const lobes=[]; for(let i=0;i<1+Math.floor(Math.random()*2);i++) lobes.push({t:rand(0.35,0.7), a:rand(0.04,0.08), w:0.5});
  return speleo(r*squash,r,t=>Math.sqrt(Math.max(0,1-Math.pow(t,2/3)))*1.15,{ribs:0.05,ribN:9,lobes,knob:0.008,lean:0,segs:26,rows:12,lump:0.22,spread:true,wander:0,stripes:0});
}

/* ---------------- silk geometry: webs are structures, not decals ----------------
   Every web is a displaced surface strung between real anchor points —
   sheets sag off the edge they're pinned to, funnels dive into the floor
   junctions, strands are quads strung point-to-point in 3D. Nothing sits
   flat against a wall. All planes are built in XY, top edge at +hgt/2. */
/* a sagging sheet: top edge and both sides pinned, belly bulging +z and
   drooping under its own weight — the corner webs and junction fans */
function webSheetGeo(wdt,hgt,sag){
  const g=new THREE.PlaneGeometry(wdt,hgt,5,4);
  const pos=g.attributes.position, seed=Math.random()*9;
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i), y=pos.getY(i);
    const u=x/wdt+0.5, v=y/hgt+0.5;
    const belly=Math.sin(u*Math.PI)*Math.sin((1-v)*Math.PI*0.62);
    pos.setZ(i, belly*sag*(1+0.3*Math.sin(u*7+seed)));
    pos.setY(i, y-belly*sag*0.8);
    pos.setX(i, x+0.05*sag*Math.sin(v*9+seed));
  }
  g.computeVertexNormals();
  return g;
}
/* a hammock: corners pinned to its guy-lines, everything else drooping.
   Laid flat by rotation.x=-π/2, so local -z is down. */
function webHammockGeo(wdt,dep,sag){
  const g=new THREE.PlaneGeometry(wdt,dep,5,4);
  const pos=g.attributes.position, seed=Math.random()*9;
  for(let i=0;i<pos.count;i++){
    const u=pos.getX(i)/wdt+0.5, v=pos.getY(i)/dep+0.5;
    pos.setZ(i, -Math.sin(u*Math.PI)*Math.sin(v*Math.PI)*sag*(1+0.25*Math.sin(u*6+v*5+seed)));
  }
  g.computeVertexNormals();
  return g;
}
/* THE SLINGING RULE, and every slung sheet in the level obeys it.
   A hammock is pinned only at its four corners, so what the eye reads as
   "the ceiling" is the plane of those corners MINUS the belly's sag — and
   the belly is the part you actually see from underneath. Sizing the sag
   off the sheet's own footprint (up to 0.9m) and the hang off the local
   vault height (the brood canopy hung at up to 0.4×a 13m dome — FIVE
   METRES down) put big flat sheets floating in open air with four hair-thin
   guys nobody reads as load-bearing. The stalactites were never involved.
   Given the vault height, return the corner height and a sag such that the
   LOWEST point of the sheet is never more than ~1.05m under the rock. */
function slung(cv,wdt,dep){
  const gap=rand(0.12,0.45);
  const sag=Math.min(Math.min(wdt,dep)*rand(0.18,0.32), 1.05-gap);
  return {hy:cv-gap, sag:Math.max(0.08,sag)};
}
/* a funnel-weaver's retreat: ragged sheet rim sloping into a throat that
   dives toward the wall/floor junction. Rim up; throat at y=0. */
function funnelWebGeo(r,dep){
  const N=6, seed=Math.random()*10, pts=[];
  for(let i=0;i<N;i++){
    const t=i/(N-1);
    const rad=r*(0.12+0.88*Math.pow(t,1.7))*(1+0.15*Math.sin(t*9+seed));
    pts.push(new THREE.Vector2(Math.max(rad,0.02), dep*t));
  }
  /* 11 segments, not 9: at 9 the silhouette read as a faceted cone, and a
     funnel retreat is the one web the player gets close enough to count */
  return dripNoise(new THREE.LatheGeometry(pts,11),seed,0.22);
}
/* an old silk skirt wrapped around a stalagmite's base — flared at the
   floor, cinched where the wrapping gave out */
function webWrapGeo(r,hgt){
  const N=5, seed=Math.random()*10, pts=[];
  for(let i=0;i<N;i++){
    const t=i/(N-1);
    pts.push(new THREE.Vector2(r*(1.25-0.55*t)*(1+0.1*Math.sin(t*7+seed)), hgt*t));
  }
  return dripNoise(new THREE.LatheGeometry(pts,14),seed,0.05);
}
/* a veil hanging free from the vault: pinned ONLY along its top edge, so
   it tapers, sags and frays as it falls. webSheetGeo is pinned on all four
   sides — correct for a sheet strung across a corner, but hung loose from
   a ceiling it reads as a flat billboard floating in mid-air, which is
   exactly what it looked like. A hanging web has to narrow. */
function webVeilGeo(wdt,hgt){
  const g=new THREE.PlaneGeometry(wdt,hgt,4,4);
  const pos=g.attributes.position, seed=Math.random()*9;
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i), y=pos.getY(i);
    const v=0.5-y/hgt;                            // 0 at the pinned top, 1 at the hem
    const taper=1-0.60*v*v;                       // it narrows as it falls
    pos.setX(i, x*taper+Math.sin(v*3.1+seed)*0.16*v*wdt);
    pos.setY(i, y-v*v*hgt*0.12);                  // the hem sags under its own weight
    pos.setZ(i, Math.sin(x/Math.max(wdt,0.01)*2.4+seed)*0.10*v*wdt
               +Math.sin(v*4.3+seed)*0.06);
  }
  g.computeVertexNormals();
  return g;
}
/* a hanging streamer: tall narrow strip, rooted at the top, tapering and
   twisting as it falls — the thing that brushes your face in a tunnel */
function webStreamerGeo(wdt,len){
  const g=new THREE.PlaneGeometry(wdt,len,1,6);
  const pos=g.attributes.position, seed=Math.random()*9;
  const tw=rand(-1.6,1.6);
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i), v=pos.getY(i)/len+0.5;      // 1 = root at the ceiling
    const a=tw*(1-v);
    const xx=x*(0.35+0.65*v);                        // taper toward the tail
    pos.setX(i, xx*Math.cos(a)+Math.sin(v*9+seed)*0.05*(1-v));
    pos.setZ(i, xx*Math.sin(a)+Math.sin(v*6+seed*2)*0.04*(1-v));
  }
  g.computeVertexNormals();
  return g;
}
/* a guy-line: one thin quad strung between two world points, randomly
   rolled about its own axis so merged strands never share a plane */
const _sUP=new THREE.Vector3(0,1,0), _sDir=new THREE.Vector3();
function strandMesh(ax,ay,az,bx,by,bz,wdt){
  _sDir.set(bx-ax,by-ay,bz-az);
  const L=_sDir.length(), flat=Math.hypot(bx-ax,bz-az), n=L>0.8? 3 : 1;
  const m=new THREE.Mesh(new THREE.PlaneGeometry(wdt,L,1,n));
  m.position.set((ax+bx)/2,(ay+by)/2,(az+bz)/2);
  m.quaternion.setFromUnitVectors(_sUP,_sDir.normalize());
  m.rotateY(Math.random()*Math.PI);
  if(n>1){                                   // it hangs: dead straight is wire
    const d=_sDir.set(0,-1,0).applyQuaternion(m.quaternion.clone().invert()).multiplyScalar(flat*(0.03+0.07*hash(ax*3.7+bz*5.1)));
    const P=m.geometry.attributes.position;
    for(let i=0;i<P.count;i++){ const t=P.getY(i)/L+0.5, k=4*t*(1-t); P.setXYZ(i,P.getX(i)+d.x*k,P.getY(i)+d.y*k,P.getZ(i)+d.z*k); }
  }
  return m;
}

/* ---------------- the chasm and its bridge ---------------- */
/* the cliff rows, finer near the lip where you can see them */
const CHASM_Y=[0,-0.35,-0.9,-1.7,-2.8,-4.2,-6,-8.2,-10.8,-13.8,-17];
/* the cliffs' relief: none at the lip (it welds to the floor), swelling
   into overhangs and bays as the rock falls away */
function chasmField(x,y,z){
  /* kept LOW-frequency: a face whose neighbouring vertices swing further
     apart than their spacing folds over itself, and a fold in a lit cliff is
     a black blade hanging in the air */
  const a=Math.min(1,-y/0.9)*Math.min(0.75,0.2-y*0.07)*Math.min(1,(y+17)/3);   // none at the lip or the pit floor
  return {
    x:a*(Math.sin(x*0.61+y*0.23+z*0.37)*0.7+Math.sin(x*1.3-y*0.4+z*1.1)*0.3),
    z:a*(Math.sin(z*0.57-y*0.27+x*0.29+1.3)*0.7+Math.sin(z*1.2+y*0.45-x*1.0+0.7)*0.3),
  };
}
/* ---- a corner of the rock is worn round ----
   Every wall stands on a cell edge, so an outside corner was a razor-edged
   4m block. The skin is drawn back INTO the rock round it (collision keeps
   the square, so the wall only ever recedes from you), fading out before the
   middle of the face, where the brackets and cords sit on wallField. Floor,
   wall and vault all ask here, so they still share every vertex. */
const NO_SHADE=[[0,0],[0,0],[0,0]];
const plainUV=g=>{ g.attributes.uv.array.fill(0); return g; };
const CORNER_R=0.44, CORNER_L=0.95;
const cornerW=h=>0.7+0.3*clamp(h/0.9,0,1)-0.35*clamp((h-2.6)/3.6,0,1);
/* nor beside a crawl, whose floor and vault are cut finer than the next
   cell's: a shared edge holds between the two only while it is straight */
const sharpAt=c=>c===2||c===5||c===6;
function cornerOut(ax,ay,bx,by,cx,cy){           // the three open cells round it
  const a=codeAt(ax,ay), b=codeAt(bx,by), c=codeAt(cx,cy);
  return a!==1&&b!==1&&c!==1&&!sharpAt(a)&&!sharpAt(b)&&!sharpAt(c);
}
/* the pull on a point of the floor's or the vault's grid: only a cell corner has one */
function cornerPull(wx,wz,h){
  const gx=wx/CELL+CW/2, gz=wz/CELL+CH/2, i=Math.round(gx), j=Math.round(gz);
  if(Math.abs(gx-i)>1e-4||Math.abs(gz-j)>1e-4) return null;
  let rx=0, rz=0, n=0;
  for(const sx of[-1,0])for(const sz of[-1,0]){
    const c=codeAt(i+sx,j+sz);
    if(sharpAt(c)) return null;
    if(c===1){ n++; rx=sx*2+1; rz=sz*2+1; }
  }
  if(n!==1) return null;
  const k=CORNER_R*cornerW(h);
  return [rx*k,rz*k];
}
/* over the drop a wall runs on down as cliff: no foot, no silt */
const overDrop=(wx,wz)=>[[-0.05,-0.05],[0.05,-0.05],[-0.05,0.05],[0.05,0.05]].some(([a,b])=>{ const c=cellAt3(wx+a,wz+b); return c===5||c===6; });
/* how many of the four cells meeting at (or beside) a point are rock */
function rockRound(wx,wz){
  let n=0;
  for(const sx of[-0.05,0.05])for(const sz of[-0.05,0.05]) if(cellAt3(wx+sx,wz+sz)===1) n++;
  return n;
}
/* one cell of the chasm (or of the air under the bridge): the pit floor far
   below, and a cliff on every side that is not more chasm */
function chasmCell(acc,x,y,p){
  const E=CELL/2, yB=CHASM_Y[CHASM_Y.length-1];
  acc.quad([p.x-E,yB,p.z+E],[p.x+E,yB,p.z+E],[p.x+E,yB,p.z-E],[p.x-E,yB,p.z-E],
    [0,1,0],[...NO_SHADE,[0,0]]);
  for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
    const nt=codeAt(x+dx,y+dy);
    if(nt===5||nt===6) continue;
    const rx=-dy, rz=dx, COLS=3;
    const V=CHASM_Y.map(yy=>{ const row=[];
      for(let i=0;i<=COLS;i++){
        const tt=i/COLS*2-1, px=p.x+dx*E+rx*E*tt, pz=p.z+dy*E+rz*E*tt, F=chasmField(px,yy,pz);
        row.push([px+F.x,yy,pz+F.z]);
      }
      return row; });
    for(let r=0;r<V.length-1;r++)for(let i=0;i<COLS;i++){
      const a=V[r][i], b=V[r][i+1], c=V[r+1][i+1], d=V[r+1][i];
      acc.triF(a,b,c,NO_SHADE,[-dx,0,-dy]);
      acc.triF(a,c,d,NO_SHADE,[-dx,0,-dy]);
    }
  }
}
/* The bridge was a floor with nothing under it — and from the side the pit
   walls ran straight down either flank, so it was a sheer blade 14m deep.
   It is a natural ARCH now: flanks that drop to an underside thin at the
   middle and thickening into the cliffs it springs from. Its top edges are
   the bridge floor's own points (locked at 0), so it welds. */
function buildBridge(acc){
  const cells=[]; for(let y=0;y<CH;y++)for(let x=0;x<CW;x++) if(grid3[y][x]===6) cells.push({x,y});
  if(!cells.length) return;
  const E=CELL/2, xc=cellToWorld3(cells[0].x,cells[0].y).x;
  const zN=Math.min(...cells.map(c=>cellToWorld3(c.x,c.y).z))-E, zS=Math.max(...cells.map(c=>cellToWorld3(c.x,c.y).z))+E;
  const zc=(zN+zS)/2, half=(zS-zN)/2;
  /* the flanks and the underside run 0.6m on into the cliffs at each end, so
     no displacement can pull them short of the rock they spring from */
  const zA=zN-0.6, zB=zS+0.6;
  const under=z=>-(1.25+8.5*Math.pow(Math.min(1.15,Math.abs(z-zc)/half),2.6));
  const NZ=cells.length*3, NR=7, NX=6;
  const flankPt=(sx,z,k)=>{                       // k: 0 at the deck edge, 1 at the underside
    const yy=under(z)*k, F=chasmField(xc+sx*E,yy,z);
    return [xc+sx*E+F.x*0.7+sx*0.25*Math.sin(k*Math.PI)*(1-Math.abs(z-zc)/half*0.5),yy,z+F.z*0.4];
  };
  for(const sx of[-1,1]){
    for(let j=0;j<NZ;j++)for(let r=0;r<NR;r++){
      const z0=zA+j/NZ*(zB-zA), z1=zA+(j+1)/NZ*(zB-zA), k0=r/NR, k1=(r+1)/NR;
      const a=flankPt(sx,z0,k0), b=flankPt(sx,z1,k0), c=flankPt(sx,z1,k1), d=flankPt(sx,z0,k1);
      acc.triF(a,b,c,NO_SHADE,[sx,0,0]); acc.triF(a,c,d,NO_SHADE,[sx,0,0]);
    }
  }
  const underPt=(i,z)=>{ const L=flankPt(-1,z,1), R=flankPt(1,z,1), t=i/NX;
    const x=L[0]+(R[0]-L[0])*t;
    return [x, under(z)-0.35*Math.sin(t*Math.PI)*(1-0.6*Math.abs(z-zc)/half)+0.12*Math.sin(x*3.1+z*2.3), z]; };
  for(let j=0;j<NZ;j++)for(let i=0;i<NX;i++){
    const z0=zA+j/NZ*(zB-zA), z1=zA+(j+1)/NZ*(zB-zA);
    const a=underPt(i,z0), b=underPt(i+1,z0), c=underPt(i+1,z1), d=underPt(i,z1);
    acc.triF(a,b,c,NO_SHADE,[0,-1,0]); acc.triF(a,c,d,NO_SHADE,[0,-1,0]);
  }
  /* broken rock along both edges of the deck, where the lips were */
  const S=rubbleShapes(), blocks=[];
  for(const sx of[-1,1]) for(let i=0;i<22;i++){
    const z=rand(zN+0.3,zS-0.3), x=xc+sx*(E-rand(0.08,0.45)), s=rand(0.12,0.34);
    const m=new THREE.Mesh(S[Math.floor(Math.random()*S.length)]);
    m.position.set(x,s*0.35,z); m.scale.set(s*rand(0.9,1.4),s,s*rand(0.9,1.5));
    m.rotation.set(rand(-0.4,0.4),Math.random()*7,rand(-0.4,0.4)); blocks.push(m);
  }
  scene.add(mergeStatic(blocks,rockMat));
}
/* The rock's relief lives in its maps, and a flat normal per facet only drew
   the tessellation on top of it: a wall read as panels. Every vertex here is
   a function of world position alone, so the corners two facets share are
   found by position and their normals averaged; facets meeting at more than
   the crease angle (the bridge's lips) keep their edge. */
function smoothShade(geo,creaseCos=0.35){
  const P=geo.attributes.position, N=geo.attributes.normal, n=P.count;
  const groups=new Map();
  for(let i=0;i<n;i++){
    const k=Math.round(P.getX(i)*500)+","+Math.round(P.getY(i)*500)+","+Math.round(P.getZ(i)*500);
    let a=groups.get(k); if(!a) groups.set(k,a=[]); a.push(i);
  }
  const out=new Float32Array(n*3), src=N.array;
  for(const ids of groups.values()) for(const i of ids){
    let x=0,y=0,z=0;
    for(const j of ids){
      if(src[i*3]*src[j*3]+src[i*3+1]*src[j*3+1]+src[i*3+2]*src[j*3+2]<creaseCos) continue;
      x+=src[j*3]; y+=src[j*3+1]; z+=src[j*3+2];
    }
    const l=Math.hypot(x,y,z)||1;
    out[i*3]=x/l; out[i*3+1]=y/l; out[i*3+2]=z/l;
  }
  geo.setAttribute("normal",new THREE.BufferAttribute(out,3));
}
/* one quad accumulator (positions/uv/normals) merged into a single mesh */
class QuadAcc{
  constructor(){this.pos=[];this.nor=[];this.uv=[];this.col=[];this.idx=[];this.vc=0;}
  quad(p1,p2,p3,p4,n,uvs){
    for(const p of[p1,p2,p3,p4]) this.pos.push(p[0],p[1],p[2]);
    for(let i=0;i<4;i++) this.nor.push(n[0],n[1],n[2]);
    for(const u of uvs) this.uv.push(u[0],u[1]);
    this.idx.push(this.vc,this.vc+1,this.vc+2, this.vc,this.vc+2,this.vc+3);
    this.vc+=4;
  }
  /* one triangle carrying per-vertex normals — the floor, which is smooth */
  triN(p1,p2,p3,n1,n2,n3,uvs){
    for(const p of[p1,p2,p3]) this.pos.push(p[0],p[1],p[2]);
    for(const n of[n1,n2,n3]) this.nor.push(n[0],n[1],n[2]);
    for(const u of uvs) this.uv.push(u[0],u[1]);
    this.idx.push(this.vc,this.vc+1,this.vc+2);
    this.vc+=3;
  }
  /* triN plus a per-vertex colour — the stream's depth tint, the one thing
     in the level that needs to vary smoothly across a surface without a
     texture to carry it. The colour attribute is attached only if something
     actually pushed one, so every other accumulator is untouched. */
  triNC(p1,p2,p3,n1,n2,n3,uvs,cols){
    this.triN(p1,p2,p3,n1,n2,n3,uvs);
    for(const c of cols) this.col.push(c[0],c[1],c[2]);
  }
  /* tri(), wound so its face normal points along `want` */
  triF(p1,p2,p3,uvs,want){
    const ux=p2[0]-p1[0],uy=p2[1]-p1[1],uz=p2[2]-p1[2], vx=p3[0]-p1[0],vy=p3[1]-p1[1],vz=p3[2]-p1[2];
    const d=(uy*vz-uz*vy)*want[0]+(uz*vx-ux*vz)*want[1]+(ux*vy-uy*vx)*want[2];
    if(d<0) this.tri(p1,p3,p2,[uvs[0],uvs[2],uvs[1]]); else this.tri(p1,p2,p3,uvs);
  }
  /* one triangle with its own computed face normal — the vault's facets */
  tri(p1,p2,p3,uvs){
    const ux=p2[0]-p1[0],uy=p2[1]-p1[1],uz=p2[2]-p1[2];
    const vx=p3[0]-p1[0],vy=p3[1]-p1[1],vz=p3[2]-p1[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const l=Math.hypot(nx,ny,nz)||1; nx/=l; ny/=l; nz/=l;
    for(const p of[p1,p2,p3]) this.pos.push(p[0],p[1],p[2]);
    for(let i=0;i<3;i++) this.nor.push(nx,ny,nz);
    for(const u of uvs) this.uv.push(u[0],u[1]);
    this.idx.push(this.vc,this.vc+1,this.vc+2);
    this.vc+=3;
  }
  mesh(mat){ return new THREE.Mesh(this.fill(new THREE.BufferGeometry()),mat); }
  fill(g){
    g.setAttribute("position",new THREE.Float32BufferAttribute(this.pos,3));
    g.setAttribute("normal",new THREE.Float32BufferAttribute(this.nor,3));
    g.setAttribute("uv",new THREE.Float32BufferAttribute(this.uv,2));
    if(this.col.length) g.setAttribute("color",new THREE.Float32BufferAttribute(this.col,3));
    g.setIndex(this.idx);
    return g;
  }
}

/* ---------------- prop builders ---------------- */
function makeCocoon(){
  const r=rand(0.26,0.40), len=r*rand(3.6,4.8);
  const m=new THREE.Mesh(cocoonGeo(r,len));
  m.userData.r=r; m.userData.half=len/2;
  return m;
}
/* ---- the journal ----
   It was two boxes of paper on two boxes of leather. Now it lies open on a
   written spread: the pages rise off the spine and fall away to the fore
   edge the way a bound book lies, the ink is a hand writing fast and then
   faster, one page is a sketch of the way they came, and the damp has got
   into all of it. */
let JSPREAD=null;
function journalSpread(){
  if(JSPREAD) return JSPREAD;
  JSPREAD=markShared(makeCanvas(1024,512,(g,w,h)=>{
    g.fillStyle="#b9ad8e"; g.fillRect(0,0,w,h);
    for(let i=0;i<22;i++){                           // foxing and tide marks
      const x=Math.random()*w, y=Math.random()*h, r=20+Math.random()*120;
      const gr=g.createRadialGradient(x,y,r*0.6,x,y,r);
      gr.addColorStop(0,"rgba(120,96,58,0.05)"); gr.addColorStop(0.85,`rgba(110,84,48,${0.10+Math.random()*0.12})`);
      gr.addColorStop(1,"rgba(110,84,48,0)");
      g.fillStyle=gr; g.beginPath(); g.arc(x,y,r,0,7); g.fill();
    }
    const gut=g.createLinearGradient(w/2-40,0,w/2+40,0);  // the gutter's shadow
    gut.addColorStop(0,"rgba(60,48,30,0)"); gut.addColorStop(0.5,"rgba(60,48,30,0.45)"); gut.addColorStop(1,"rgba(60,48,30,0)");
    g.fillStyle=gut; g.fillRect(w/2-40,0,80,h);
    g.strokeStyle="rgba(90,110,130,0.18)"; g.lineWidth=1;
    for(let y=58;y<h-30;y+=22) for(const x0 of[36,w/2+30]){ g.beginPath(); g.moveTo(x0,y); g.lineTo(x0+w/2-66,y); g.stroke(); }
    /* the hand: runs of small looped strokes along the rules, rushing and
       slanting harder down the page */
    const write=(x0,x1,y,slant,shake)=>{
      let x=x0+Math.random()*6;
      g.strokeStyle=`rgba(34,28,24,${0.62+Math.random()*0.2})`; g.lineWidth=1.3; g.lineCap="round";
      while(x<x1){
        const wl=14+Math.random()*44; g.beginPath(); g.moveTo(x,y);
        for(let t=0;t<wl;t+=2.2){
          const yy=y-Math.abs(Math.sin(t*0.9+x))*6*(0.6+Math.random()*0.6)+(Math.random()-0.5)*shake;
          g.lineTo(x+t+slant*(y-yy)*0.4,yy);
        }
        g.stroke(); x+=wl+6+Math.random()*8;
      }
    };
    for(let y=56,i=0;y<h-40;y+=22,i++) write(40,w/2-44,y-2,0.2+i*0.03,0.4+i*0.12);
    /* the right page: a sketch of the way down — the stair's spiral, the
       chambers, an arrow, and a ring drawn round and round one of them */
    g.strokeStyle="rgba(30,26,22,0.7)"; g.lineWidth=1.6;
    const cx=w*0.74, cy=h*0.40;
    g.beginPath(); for(let a=0;a<Math.PI*6;a+=0.2){ const r=6+a*3.2; g.lineTo(cx-110+Math.cos(a)*r,cy-90+Math.sin(a)*r*0.6); } g.stroke();
    const blobs=[[cx-40,cy+10,34],[cx+70,cy-30,28],[cx+60,cy+80,30],[cx-100,cy+90,26]];
    for(const[bx,by,br]of blobs){ g.beginPath();
      for(let a=0;a<=Math.PI*2+0.1;a+=0.3){ const r=br*(0.85+Math.random()*0.3); g.lineTo(bx+Math.cos(a)*r,by+Math.sin(a)*r*0.8); }
      g.stroke(); }
    g.beginPath(); g.moveTo(cx-110,cy-60); g.lineTo(cx-45,cy-15); g.lineTo(cx+50,cy-25); g.lineTo(cx+62,cy+50); g.stroke();
    g.lineWidth=1.1;
    for(let k=0;k<6;k++){ g.beginPath(); g.ellipse(cx+60,cy+80,36+k*2+Math.random()*3,30+k*2,0.2,0,7); g.stroke(); }
    write(w/2+36,w-40,h-96,0.5,1.4); write(w/2+36,w*0.78,h-74,0.7,2.2);
    g.fillStyle="rgba(40,30,24,0.55)"; g.beginPath(); g.ellipse(w*0.83,h-58,26,9,0.3,0,7); g.fill();  // a smudge where the pen stopped
  }));
  JSPREAD.anisotropy=4;
  return JSPREAD;
}
function makeJournal(){
  const leather=new THREE.MeshPhongMaterial({map:texCloth, color:0x6e5236, specular:0x1a140c, shininess:10});
  const edge=new THREE.MeshPhongMaterial({map:texJournalPages, color:0x8a8270, specular:0x111111, shininess:3});
  const page=new THREE.MeshPhongMaterial({map:journalSpread(), color:0xb0a894, specular:0x141414, shininess:4});
  const L=[], E=[], P=[];
  const spine=new THREE.Mesh(new THREE.BoxGeometry(0.05,0.028,0.33)); spine.position.y=0.014; L.push(spine);
  for(const sx of[-1,1]){
    const board=new THREE.Mesh(new THREE.BoxGeometry(0.24,0.012,0.33));
    board.position.set(sx*0.14,0.008,0); board.rotation.z=sx*0.035; L.push(board);
    /* the page block: its top rises off the spine and falls to the fore edge */
    const top=new THREE.PlaneGeometry(0.22,0.31,12,1); top.rotateX(-Math.PI/2);
    const tp=top.attributes.position, tu=top.attributes.uv;
    const lift=u=>0.026+0.018*Math.sin(Math.min(1,u*1.15)*Math.PI*0.9)-0.02*Math.pow(u,6);
    for(let i=0;i<tp.count;i++){
      const u=(tp.getX(i)+0.11)/0.22, uo=sx<0? 1-u : u;   // uo: 0 at the spine
      tp.setY(i,lift(uo)); tu.setX(i, sx<0? u*0.5 : 0.5+u*0.5);
    }
    top.computeVertexNormals();
    const tm=new THREE.Mesh(top); tm.position.set(sx*0.12,0.004,0); P.push(tm);
    const blk=new THREE.Mesh(new THREE.BoxGeometry(0.21,0.024,0.30)); blk.position.set(sx*0.118,0.016,0); E.push(blk);
  }
  /* a leaf torn loose and lying by it */
  for(let i=0;i<2;i++){
    const lf=new THREE.PlaneGeometry(0.2,0.28); lf.rotateX(-Math.PI/2);
    const uv=lf.attributes.uv; for(let k=0;k<uv.count;k++) uv.setX(k,(i? 0.5:0)+uv.getX(k)*0.5);
    const m=new THREE.Mesh(lf); m.position.set(rand(-0.45,0.45),0.004,rand(-0.45,0.5)); m.rotation.y=Math.random()*Math.PI;
    P.push(m);
  }
  const jr=new THREE.Group();
  jr.add(mergeStatic(L,leather), mergeStatic(E,edge), mergeStatic(P,page));
  return jr;
}
/* ---- the one who came before ----
   A body in its clothes, on its back beside the lantern: one knee fallen
   outward, one arm thrown up past the head and the other hand laid across
   the stomach, the coat pinned under it and spilled open so the ribs stand
   over the hollow, the shirt gone slack where there is nothing under it any
   more. Ellipsoids and straight cylinders are a shop dummy whatever is
   printed on them; what makes it a person is
   the joints, hems, cuffs and hands, and clothes that hang on less than they
   were cut for. Everything merges to one draw per material. */
const bump=(p,c,s,k)=>{ const d=((p[0]-c[0])**2+(p[1]-c[1])**2+(p[2]-c[2])**2)/(s*s); return k*Math.exp(-d); };
/* a skull, face toward −z, crown +y, in metres about its own middle: one
   sphere, its longitudes crowded toward the face, pushed into shape */
function skullGeo(){
  const NU=30, NV=22, pos=[], uv=[], idx=[];
  for(let j=0;j<=NV;j++)for(let i=0;i<=NU;i++){
    const t=(i%NU)/NU*Math.PI*2, th=t+0.62*Math.sin(t), ph=Math.PI*j/NV;    // t=π is the face
    const dx=Math.sin(ph)*Math.sin(th), dy=Math.cos(ph), dz=Math.sin(ph)*Math.cos(th);
    const low=Math.max(0,-dy), front=Math.max(0,-dz), back=Math.max(0,dz);
    const p=[dx*0.071*(1-0.34*low*front-0.10*low), dy*(0.080-0.020*low*back)-0.020*low*front, dz*(0.090+0.008*back)-0.004*front*low];
    let r=0, z=0;
    for(const s of[-1,1]){
      z+=bump(p,[s*0.030,-0.010,-0.076],0.0165,0.040);                       // the orbits
      r+=bump(p,[s*0.030,0.014,-0.078],0.013,0.0075)                        // the brow over them
        +bump(p,[s*0.052,-0.030,-0.052],0.013,0.0095)                       // cheekbones
        -bump(p,[s*0.044,-0.062,-0.046],0.017,0.012)                        // hollow under them
        -bump(p,[s*0.066,0.006,-0.042],0.022,0.008);                        // temples
      z+=bump(p,[s*0.0055,-0.038,-0.084],0.0085,0.022);                     // the nose, a hole
    }
    r+=bump(p,[0,-0.012,-0.086],0.0075,0.0075)+bump(p,[0,-0.066,-0.072],0.018,0.005);
    pos.push(p[0]+dx*r,p[1]+dy*r,p[2]+dz*r+z); uv.push(i/NU*3,j/NV*1.5);
  }
  const W=NU+1;
  for(let j=0;j<NV;j++)for(let i=0;i<NU;i++){ const q=j*W+i, b=q+W; if(j) idx.push(q,b,q+1); if(j<NV-1) idx.push(b,b+1,q+1); }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
/* a hand of bones: palm toward −y, fingers toward +z, `curl` 0 flat … 1 closed */
function boneHand(add,curl,sd){
  const S=sd>0? 1:-1;
  for(let i=0;i<5;i++){
    const th=i===0, x0=S*(th? 0.016 : 0.012-(i-1)*0.0085), x1=S*(th? 0.040 : 0.029-(i-1)*0.0185);
    const L=th? [0.036,0.030,0.024] : [[0.066,0.040,0.026,0.018],[0.064,0.044,0.029,0.019],[0.060,0.040,0.027,0.018],[0.054,0.032,0.020,0.016]][i-1];
    let x=x0, y=0.012, z=th? 0.014:0.012, a=0.08; const K=[], dx=(x1-x0)/L[0]*0.9;
    L.forEach((l,k)=>{
      const n=k? 0.35:1;
      K.push({p:[x,y,z],rx:0.0062-k*0.0008},{p:[x+dx*l*0.5*n,y+Math.sin(-a)*l*0.5,z+Math.cos(a)*l*0.5],rx:0.0036-k*0.0004});
      x+=dx*l*n; y-=Math.sin(a)*l; z+=Math.cos(a)*l; a+=curl*(0.55+0.12*i)+(k===0? 0.12:0);
    });
    K.push({p:[x,y,z],rx:0.0026});
    add(K,{seg:4,sub:1,up:[1,0,0],tile:0.1});
  }
  add([{p:[-S*0.012,0.010,-0.008],rx:0.010},{p:[S*0.000,0.013,0.002],rx:0.017,ry:0.009},{p:[S*0.002,0.012,0.016],rx:0.018,ry:0.007}],{seg:7,sub:2,tile:0.1});   // the wrist
}
function makeCorpse(){
  const g=new THREE.Group();
  const part=(geo,mat,host)=>{ const m=new THREE.Mesh(geo,mat); (host||g).add(m); return m; };
  const sweep=(K,mat,o,host)=>part(sweepGeo(K.map(k=>Array.isArray(k)? {p:[k[0],k[1],k[2]],rx:k[3],ry:k[4]}:k),o),mat,host);
  const sd=Math.random()*9;
  /* the chest: a dark hollow with the ribs standing over it */
  sweep([[0,0.050,-0.30,0.07,0.03],[0,0.052,-0.18,0.150,0.042],[0,0.050,0.02,0.150,0.040],[0,0.048,0.16,0.13,0.040]],voidMat,{seg:10,sub:2});
  const RZ=i=>-0.215+i*0.043, RW=i=>0.098+0.042*Math.sin(Math.min(1,(i+0.8)/4)*Math.PI*0.5), RY=i=>0.172-0.004*Math.abs(i-2);
  sweep([[0,RY(0)-0.012,-0.25,0.022,0.006],[0,RY(0),-0.21,0.016,0.006],[0,RY(3),-0.08,0.012,0.005],[0.002,RY(5)-0.004,0.0,0.009,0.004]],boneMat,{seg:6,sub:2,tile:0.1});
  for(let i=0;i<7;i++) for(const s of[-1,1]){
    if(i===4&&s>0) continue;                                      // one has gone
    const w=RW(i), z=RZ(i), y=RY(Math.min(i,5)), sag=i===5&&s>0? 0.022:0;
    sweep([[s*0.010,y-0.004,z+0.012+i*0.004,0.0085,0.0045],[s*w*0.45,y+0.002-sag,z+0.004,0.0070,0.0042],[s*w*0.82,y-0.022-sag,z-0.006,0.0072,0.0042],[s*w,y-0.068,z-0.018,0.0068,0.0042],[s*w*0.90,y-0.118,z-0.030,0.006,0.004]],
      boneMat,{seg:4,sub:2,tile:0.1,sq:2});
  }
  for(const s of[-1,1]) sweep([[s*0.016,0.166,-0.242,0.008],[s*0.07,0.170,-0.262,0.0055],[s*0.125,0.158,-0.252,0.0065],[s*0.165,0.140,-0.236,0.008]],boneMat,{seg:5,sub:2,tile:0.1});
  for(let i=0;i<4;i++){ const m=part(new THREE.SphereGeometry(0.019,7,5),boneMat); m.scale.set(1,0.8,0.62); m.position.set(0.004*i,0.075+i*0.004,-0.315-i*0.024); }  // the neck
  /* the shirt: whole from the ribs down, fallen in over the belly */
  sweep([[0,0.080,0.055,0.140,0.076],[0,0.078,0.075,0.147,0.080],[0,0.066,0.16,0.138,0.064],[0,0.058,0.26,0.136,0.056],[0,0.066,0.37,0.148,0.066]],
    clothMat,{seg:20,sub:4,sq:2.4,open:true,fold:clothFold(0.012,sd,0.085)});
  /* belt and trousers: the seat, then each leg over its own knee */
  sweep([[0,0.066,0.345,0.152,0.070],[0,0.067,0.372,0.156,0.073],[0,0.067,0.376,0.150,0.068]],beltMat,{seg:20,sub:1,sq:2.4,open:true});
  { const b=part(new THREE.TorusGeometry(0.019,0.0042,4,4),beltMat); b.rotation.set(Math.PI/2,0,Math.PI/4); b.scale.x=1.2; b.position.set(0.004,0.142,0.362); }
  sweep([[0,0.064,0.372,0.146,0.064],[0,0.070,0.44,0.158,0.072],[0,0.066,0.54,0.150,0.064],[0,0.058,0.585,0.115,0.045]],clothMat,{seg:16,sub:3,sq:2.5,fold:clothFold(0.009,sd+2,0.08)});
  const legO=q=>({seg:12,sub:5,sq:2.2,fold:clothFold(0.0105,sd+q,0.115)});
  sweep([[-0.080,0.072,0.46,0.078,0.066],[-0.20,0.105,0.70,0.070,0.062],[-0.315,0.150,0.885,0.066,0.060],[-0.272,0.096,1.07,0.057,0.050],[-0.200,0.060,1.225,0.056,0.050],[-0.188,0.058,1.255,0.061,0.054]],clothMat,legO(3));
  sweep([[0.080,0.072,0.46,0.078,0.066],[0.125,0.066,0.70,0.070,0.058],[0.160,0.066,0.905,0.066,0.060],[0.192,0.054,1.11,0.056,0.047],[0.222,0.052,1.30,0.055,0.048],[0.226,0.052,1.33,0.060,0.052]],clothMat,legO(5));
  /* boots, built heel at the origin, toe +z, the leg +y, then laid over the
     way a dead foot falls: heel down, toe up and out */
  const boot=(at,knee,out)=>{
    const B=new THREE.Group();
    sweep([[0,0.046,-0.040,0.026,0.030],[0,0.056,-0.012,0.036,0.044],[0,0.062,0.030,0.036,0.050],[0,0.050,0.080,0.038,0.038],[0,0.040,0.130,0.044,0.029],[0,0.038,0.172,0.041,0.027],[0,0.032,0.205,0.024,0.017]],bootMat,{seg:12,sub:2,sq:2.3,tile:0.16},B);
    sweep([[0,0.060,-0.002,0.037,0.046],[0,0.115,-0.010,0.038,0.043],[0,0.170,-0.014,0.043,0.047],[0,0.205,-0.014,0.047,0.051],[0,0.200,-0.014,0.040,0.044]],bootMat,{seg:12,sub:3,up:[0,0,1],tile:0.16,open:true,fold:clothFold(0.0045,sd+4,0.05)},B);
    sweep([[0,0.010,-0.046,0.026,0.009],[0,0.010,-0.020,0.039,0.010],[0,0.010,0.070,0.036,0.010],[0,0.010,0.130,0.049,0.010],[0,0.013,0.180,0.044,0.010],[0,0.018,0.215,0.022,0.008]],beltMat,{seg:8,sub:2,sq:4},B);
    sweep([[0,-0.008,-0.045,0.027,0.011],[0,-0.008,-0.020,0.037,0.011],[0,-0.008,0.026,0.035,0.011]],beltMat,{seg:8,sub:1,sq:4},B);
    for(let i=0;i<4;i++){ const y=0.092-i*0.010+(i<2? 0.022-i*0.012:0), z=0.038+i*0.021+(i<1? -0.008:0), k=i&1? 1:-1;
      sweep([[-0.026,y-0.010,z-0.004*k,0.0024],[0,y+0.003,z,0.0026],[0.026,y-0.010,z+0.004*k,0.0024]],beltMat,{seg:4,sub:1,up:[0,0,1]},B); }
    const Y=new THREE.Vector3(...knee).sub(new THREE.Vector3(...at)).normalize(), Z=new THREE.Vector3(Math.sin(out),Math.cos(out),0.25);
    Z.addScaledVector(Y,-Z.dot(Y)).normalize();
    B.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(Y,Z),Y,Z));
    B.position.set(...at); g.add(B);
  };
  boot([-0.166,0.046,1.375],[-0.272,0.096,1.07],-0.95); boot([0.240,0.046,1.455],[0.192,0.056,1.11],0.62);
  /* the coat: a yoke over the shoulders, sleeves, and two fronts that are
     sheets — the left still lying over the ribs, the right thrown off them */
  sweep([[-0.225,0.082,-0.165,0.060,0.058],[-0.165,0.092,-0.235,0.062,0.066],[-0.06,0.066,-0.292,0.040,0.052],[0.06,0.066,-0.292,0.040,0.052],[0.165,0.092,-0.235,0.062,0.066],[0.225,0.082,-0.165,0.060,0.058]],
    coatMat,{seg:12,sub:5,sq:2.3,fold:clothFold(0.009,sd+1,0.08)});
  sweep([[-0.085,0.142,-0.215,0.012,0.026],[-0.092,0.120,-0.305,0.011,0.034],[-0.045,0.075,-0.352,0.011,0.040],[0.045,0.075,-0.352,0.011,0.040],[0.095,0.115,-0.310,0.011,0.034],[0.112,0.120,-0.225,0.012,0.024]],
    coatMat,{seg:8,sub:4,up:[0,1,-0.35],fold:clothFold(0.004,sd+6,0.07)});   // the collar, standing
  const armO=q=>({seg:11,sub:5,sq:2.2,fold:clothFold(0.0085,sd+q,0.105)});
  sweep([[-0.195,0.088,-0.195,0.060,0.058],[-0.325,0.058,-0.285,0.056,0.042],[-0.445,0.052,-0.365,0.050,0.042],[-0.492,0.048,-0.420,0.049,0.040],[-0.522,0.040,-0.520,0.049,0.031],[-0.552,0.036,-0.622,0.052,0.028],[-0.556,0.036,-0.638,0.056,0.031]],coatMat,armO(7));
  sweep([[0.195,0.088,-0.195,0.060,0.058],[0.288,0.056,-0.105,0.056,0.042],[0.348,0.052,0.010,0.050,0.042],[0.338,0.066,0.065,0.049,0.040],[0.258,0.112,0.130,0.049,0.032],[0.172,0.144,0.180,0.050,0.029],[0.156,0.149,0.189,0.054,0.032]],coatMat,armO(8));
  const hand=(at,to,palm,curl,s)=>{
    const H=new THREE.Group(), Z=new THREE.Vector3(...to).normalize(), Y=new THREE.Vector3(...palm).negate();
    boneHand((K,o)=>part(sweepGeo(K,o),boneMat,H),curl,s);
    Y.addScaledVector(Z,-Y.dot(Z)).normalize();
    H.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(Y,Z),Y,Z));
    H.position.set(...at); g.add(H);
  };
  /* each wrist shows past its cuff: two bones, then the hand */
  for(const x of[-0.010,0.010]){
    sweep([[-0.548+x,0.040,-0.60,0.006],[-0.560+x*0.7,0.034,-0.69,0.0065]],boneMat,{seg:5,sub:1,tile:0.1});
    sweep([[0.180,0.148+x*0.4,0.180+x,0.006],[0.112,0.158,0.212+x*0.7,0.0065]],boneMat,{seg:5,sub:1,tile:0.1});
  }
  hand([-0.561,0.022,-0.69],[-0.10,-0.02,-1],[0,-1,0],0.34,1);
  hand([0.108,0.140,0.214],[-1,-0.24,0.22],[0,-1,0],0.30,-1);
  /* a front: u across the cloth from its own edge, v down the coat */
  const front=(line,fold,z0,z1)=>{
    const NU=11, NV=14, geo=new THREE.PlaneGeometry(1,1,NU,NV), P=geo.attributes.position, U=geo.attributes.uv;
    for(let j=0;j<=NV;j++){
      const v=j/NV, L=new THREE.CatmullRomCurve3(line(v).map(p=>new THREE.Vector3(p[0],p[1],0)),false,"centripetal");
      for(let i=0;i<=NU;i++){
        const u=i/NU, c=L.getPoint(u), f=fold(u,v), rag=0.012*Math.sin(u*17+sd)+0.009*Math.sin(u*41+sd*2);
        P.setXYZ(j*(NU+1)+i, c.x+f[0], c.y+f[1], z0+(z1-z0)*v+(v>0.99? rag:0)+0.02*Math.sin(u*5+sd)*v);
        U.setXY(j*(NU+1)+i, u*1.6, v*3.4);
      }
    }
    geo.computeVertexNormals(); part(geo,coatMat);
    /* and its lining: the same sheet turned over, since one double-sided
       material would be one more shader for the whole floor */
    const lin=geo.clone(), I=lin.index.array, Nn=lin.attributes.normal.array;
    for(let i=0;i<I.length;i+=3){ const t=I[i]; I[i]=I[i+1]; I[i+1]=t; }
    for(let i=0;i<Nn.length;i++) Nn[i]=-Nn[i];
    part(lin,coatMat);
  };
  const rid=x=>{ const s=1-Math.abs(Math.sin(x)); return s*s; };
  front(v=>{ const b=v<0.42? 0:Math.min(1,(v-0.42)/0.3), top=0.186-0.040*b-0.010*Math.max(0,v-0.8);
    return [[-0.030-0.05*b-0.02*Math.sin(v*7+sd),top-0.004],[-0.085-0.03*b,top],[-0.150-0.02*b,top-0.030],[-0.196-0.02*b,0.090],[-0.222-0.03*b,0.022],[-0.285-0.05*b,0.010]]; },
    (u,v)=>{ const k=0.022*rid(u*6.5+v*5.2+1.2*Math.sin(v*4+sd))*(0.35+0.65*v); return [-k*0.5*u,k]; },-0.262,0.70);
  front(v=>{ const w=0.10+0.13*Math.sin(Math.min(1,v*1.5)*1.57);
    return [[0.135,0.055],[0.185,0.040],[0.215+w*0.25,0.012],[0.225+w*0.6,0.009],[0.235+w,0.009],[0.245+w*1.35,0.012]]; },
    (u,v)=>{ const k=rid(u*7.3+v*3.1+1.4*Math.sin(v*5+sd*2)); return [0.012*k,Math.max(0,(0.040*k)*Math.min(1,u*2.2)*(1-0.4*u))]; },-0.215,0.68);
  /* the skull, rolled to one side on its neck, the jaw dropped open */
  const sk=new THREE.Group();
  part(skullGeo(),boneMat,sk);
  for(const s of[-1,1]){ const o=part(new THREE.SphereGeometry(0.0165,9,7),voidMat,sk); o.position.set(s*0.0300,-0.011,-0.0555); }
  { const n=part(new THREE.SphereGeometry(0.010,7,5),voidMat,sk); n.scale.set(0.9,1.25,1); n.position.set(0,-0.038,-0.0675); }
  const lost=[]; for(let i=0;i<8;i++) lost.push(Math.random()<0.2);
  const tooth=(i,n,y,host,h)=>{ const a=(i/(n-1)-0.5)*2.1, t=part(new THREE.CylinderGeometry(0.0036,0.0026,h,5),boneMat,host);
    t.position.set(Math.sin(a)*0.0285,y,-0.0385-Math.cos(a)*0.040); t.scale.z=0.75; t.rotation.y=-a; };
  for(let i=0;i<12;i++) if(!lost[i%8]||i===5) tooth(i,12,-0.089,sk,0.013);
  const jaw=new THREE.Group(); jaw.position.set(0,-0.034,-0.006);
  sweep([[0.050,0.008,0,0.0045,0.008],[0.049,-0.026,0.002,0.0048,0.013],[0.043,-0.052,-0.012,0.0055,0.011],[0.029,-0.064,-0.046,0.006,0.010],[0.012,-0.070,-0.072,0.0065,0.011],
    [-0.012,-0.070,-0.072,0.0065,0.011],[-0.029,-0.064,-0.046,0.006,0.010],[-0.043,-0.052,-0.012,0.0055,0.011],[-0.049,-0.026,0.002,0.0048,0.013],[-0.050,0.008,0,0.0045,0.008]],
    boneMat,{seg:7,sub:2,up:[0,0.7,-0.7],tile:0.1},jaw);
  for(let i=0;i<10;i++) if(!lost[(i+3)%8]) tooth(i,10,-0.054,jaw,0.011);
  jaw.rotation.x=-0.34; sk.add(jaw);
  /* supine: crown away from the body, face to the vault, then turned */
  sk.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(-1,0,0),new THREE.Vector3(0,0,-1),new THREE.Vector3(0,-1,0)));
  sk.quaternion.premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.30,0.18,0.72)));
  sk.scale.setScalar(1.08); sk.position.set(0.018,0.094,-0.452); g.add(sk);
  /* the pack that came down with them: a canvas sack slumped on its side,
     its flap strapped down over a pocket */
  const pk=new THREE.Group(), pf=clothFold(0.010,sd+9,0.10);
  sweep([[0,0.02,0,0.10,0.055],[0,0.05,0,0.142,0.082],[0,0.17,0.004,0.150,0.092],[0,0.29,0,0.140,0.080],[0,0.345,-0.004,0.112,0.056],[0,0.36,-0.006,0.06,0.03]],coatMat,{seg:16,sub:3,sq:3.2,up:[0,0,1],fold:pf},pk);
  sweep([[0,0.055,0.088,0.090,0.018],[0,0.085,0.094,0.100,0.032],[0,0.155,0.096,0.098,0.030],[0,0.175,0.090,0.090,0.014]],coatMat,{seg:12,sub:2,sq:4,up:[0,0,1],fold:clothFold(0.004,sd+3,0.08)},pk);
  sweep([[0,0.352,-0.070,0.118,0.006],[0,0.372,-0.02,0.128,0.007],[0,0.350,0.058,0.134,0.007],[0,0.285,0.096,0.136,0.007],[0,0.205,0.112,0.132,0.007],[0,0.190,0.112,0.120,0.006]],coatMat,{seg:12,sub:4,sq:4,up:[0,0.5,1],fold:clothFold(0.005,sd+5,0.09)},pk);
  for(const s of[-1,1]){
    sweep([[s*0.066,0.360,0.045,0.011,0.003],[s*0.066,0.290,0.108,0.011,0.003],[s*0.066,0.195,0.126,0.011,0.003],[s*0.066,0.110,0.130,0.010,0.003]],beltMat,{seg:6,sub:3,sq:4,up:[0,0.3,1]},pk);
    const b=part(new THREE.TorusGeometry(0.013,0.0026,4,4),beltMat,pk); b.rotation.z=Math.PI/4; b.position.set(s*0.066,0.176,0.131);
  }
  pk.rotation.set(-1.32,0.55,0,"YXZ"); pk.position.set(-0.50,0.088,0.40); g.add(pk);
  sweep([[-0.44,0.10,0.10,0.014,0.004],[-0.36,0.055,-0.03,0.014,0.004],[-0.33,0.115,-0.18,0.014,0.004],[-0.24,0.158,-0.20,0.014,0.004],[-0.215,0.115,-0.09,0.014,0.004],[-0.27,0.016,0.03,0.014,0.004],[-0.42,0.03,0.14,0.014,0.004]],beltMat,{seg:6,sub:4,sq:4});
  /* a scatter of what the dark left: small bones, flared at the ends */
  for(let i=0;i<5;i++){
    const r=rand(0.0045,0.0075), L=rand(0.08,0.17), m=sweep([[0,-L/2,0,r*1.9,r*1.3],[0,-L*0.40,0,r*1.2],[0.004,0,0,r*0.85],[0,L*0.40,0,r*1.1],[0,L/2,0,r*1.7,r*1.4]],boneMat,{seg:6,sub:1,up:[0,0,1],tile:0.1});
    m.position.set(rand(-0.6,0.6),0.007,rand(-0.8,1.3));
    m.rotation.set(Math.PI/2+rand(-0.06,0.06),0,Math.random()*Math.PI);
  }
  /* the brood had begun on them: lines of silk over the legs and back,
     staked to the floor either side */
  const lines=[];
  for(let i=0;i<14;i++){
    const zz=rand(-0.2,1.3), side=Math.random()<0.5?-1:1;
    const top=[rand(-0.18,0.18),0.2+rand(0,0.08)*(zz<0.6?1:0.4),zz];
    lines.push(strandMesh(top[0],top[1],top[2], side*rand(0.45,0.9),0.005,zz+rand(-0.3,0.3), rand(0.025,0.04)));
    if(Math.random()<0.5) lines.push(strandMesh(top[0],top[1],top[2], -side*rand(0.45,0.9),0.005,zz+rand(-0.3,0.3), rand(0.025,0.04)));
  }
  g.add(mergeStatic(lines,webStrandMat));
  const veil=new THREE.Mesh(webSheetGeo(0.9,1.1,0.12),webSheetMats[0]);
  veil.rotation.x=-Math.PI/2; veil.position.set(0,0.16,0.95); g.add(veil);
  /* one draw per material: a body of fifty parts was fifty draws */
  g.updateMatrixWorld(true);
  const byMat=new Map(), keep=[];
  g.traverse(o=>{ if(!o.isMesh||o.material.transparent) return;
    let a=byMat.get(o.material); if(!a) byMat.set(o.material,a=[]); a.push(o); });
  const out=new THREE.Group();
  for(const[mat,arr]of byMat){ const m=mergeStatic(arr,mat); out.add(m); for(const o of arr) o.geometry.dispose(); }
  g.traverse(o=>{ if(o.isMesh&&o.material.transparent) keep.push(o); });
  for(const o of keep) out.add(o);
  return out;
}
/* ---------------- build ---------------- */
export function buildCave(){
  CAVE.obstacles=[]; CAVE.fires=[]; CAVE.lastBurn=null; CAVE.regionDim=[1,1,1,1];
  CAVE.shakeT=0; CAVE.dripT=2.5;
  ({rockMat,rockInMat,floorMat,dripMat:wetMat,curtainMat,pitMat}=caveSurfaces());
  const {entrance,central,broods,spawnC}=genCave();
  /* the arrival bore's mouth: where the library's shaft breaks through the
     entrance vault. Fixed before any mesh is laid so the ceiling pass can
     cut around it and every ceiling-hung placement can keep clear. The lip
     hangs below the lowest local ceiling so the collar hides the cut edge. */
  {
    const mx=CAVE.spawn.x, mz=CAVE.spawn.z+2.6;
    let lip=1e9;
    for(let a=0;a<24;a++)for(const rr of[0,1.7,3.4,5.1]){
      const th=a/24*Math.PI*2;
      lip=Math.min(lip,ceilYAt(mx+Math.cos(th)*rr, mz+Math.sin(th)*rr));
    }
    CAVE.stairMouth={x:mx, z:mz, rCut:3.0, lip:lip-0.6};
    CAVE.obstacles.push({x:mx, z:mz, r:1.9});   // the debris field at the stair's foot
    /* the corpse lies beside the dead stair (the wanderer never got far).
       Fixed HERE, before the dripstone/web passes run, so nothing grows
       through the body or the lantern — its obstacle is respected by
       every later clearOf. */
    {
      let px=mx-3.2, pz=mz+0.6;
      if(cellAt3(px,pz)===1){ px=mx+3.2; pz=mz-0.6; }
      CAVE.corpseP={x:px, z:pz};
      CAVE.obstacles.push({x:px, z:pz, r:1.0});
    }
    /* the clutches, for the same reason. Their keep-out used to be pushed
       with the clutch itself — the last build step — so the dripstone pass
       had already run and a full floor-to-vault column could be, and was,
       growing straight up through the middle of an egg pile. The brood
       centres are known from genCave, so reserve them now. */
    for(const b of CAVE.broods) CAVE.obstacles.push({x:b.center.x, z:b.center.z, r:1.5});
  }
  /* ---- floor, vault, walls & the pit: every surface is the shared field
     sampled per vertex — floorYAt underfoot, ceilYAt overhead, wallField
     for the lateral relief — faceted at sub-cell resolution so nothing
     planes off flat and nothing can drift from where gameplay thinks the
     rock is. Wall feet weld to the floor (the field is zero at the floor
     line) and wall crowns weld to the vault (same nominal points, same
     field), so the skin is watertight without a single box. ---- */
  const fAcc=new QuadAcc(), pAcc=new QuadAcc(), wAcc=new QuadAcc();
  const E=CELL/2;
  /* the stone is mapped by world position, so its uv carries what the vertex
     knows instead: x the shade of the crease it stands in, y silt */
  const FLOOR_SHADE=[0,0.42,0.5,0.6,0.6], VAULT_SHADE=[0,0.3,0.36,0.5,0.5];
  const fpc=CAVE.fissurePocket;
  for(let y=0;y<CH;y++)for(let x=0;x<CW;x++){
    const t=grid3[y][x];
    if(t===1) continue;
    const p=cellToWorld3(x,y);
    if(t===5){
      /* the chasm: CLIFFS, not four flat panels. Each face is a grid whose
         top row is the lip's own floor points (locked at 0, so it welds) and
         whose relief grows with depth; every vertex is a function of world
         position, so neighbouring faces meet at their corners. The bridge's
         flanks are built with the bridge. */
      chasmCell(pAcc,x,y,p);
    } else {
      /* the floor: 3×3 sub-quads riding floorYAt (fine enough that the mesh
         and the exact ground function never visibly disagree), SMOOTH-shaded
         from the field's own gradient — see floorNormalAt. The rock above
         stays faceted; only the ground you walk on rolls.
         A squeeze goes to 4×4 to match ITS vault and wall count — at a fixed
         3 the wall's bottom edge and the floor's edge sampled the same line
         at different x/z and split open along the crawl. */
      /* under the bridge the chasm goes on: its cliffs and its floor too */
      if(t===6) chasmCell(pAcc,x,y,p);
      const S=t===2? 4:3;
      for(let j=0;j<S;j++)for(let i=0;i<S;i++){
        const x0=p.x-E+i*CELL/S, x1=x0+CELL/S;
        const z0=p.z-E+j*CELL/S, z1=z0+CELL/S;
        const at=(xx,zz)=>{ const P=cornerPull(xx,zz,0); return P? [xx+P[0],zz+P[1]] : [xx,zz]; };
        const q=(xx,zz)=>{ const [a,b]=at(xx,zz); return [a,floorYAt(a,b),b]; };
        const nq=(xx,zz)=>floorNormalAt(...at(xx,zz));
        const uv=(xx,zz)=>[FLOOR_SHADE[rockRound(xx,zz)],0];
        fAcc.triN(q(x0,z1),q(x1,z1),q(x1,z0), nq(x0,z1),nq(x1,z1),nq(x1,z0),
                  [uv(x0,z1),uv(x1,z1),uv(x1,z0)]);
        fAcc.triN(q(x0,z1),q(x1,z0),q(x0,z0), nq(x0,z1),nq(x1,z0),nq(x0,z0),
                  [uv(x0,z1),uv(x1,z0),uv(x0,z0)]);
      }
    }
    /* the vault over this cell: faceted sub-tris on ceilYAt, crag-jittered
       laterally by the same field the walls use so the crowns weld. (The
       fissure pocket's cell stays open — its bore runs up through here.) */
    if(!(fpc&&x===fpc.cx&&y===fpc.cy)){
      const S=t===2? 4:3;
      const cq=(xx,zz)=>{
        const h=ceilYAt(xx,zz), F=wallField(xx,h,zz), P=cornerPull(xx,zz,h-floorYAt(xx,zz));
        return P? [xx+F.x+P[0],h,zz+F.z+P[1]] : [xx+F.x,h,zz+F.z];
      };
      const uv=(xx,zz)=>[VAULT_SHADE[rockRound(xx,zz)],0];
      const M=CAVE.stairMouth;
      for(let j=0;j<S;j++)for(let i=0;i<S;i++){
        const x0=p.x-E+i*CELL/S, x1=x0+CELL/S;
        const z0=p.z-E+j*CELL/S, z1=z0+CELL/S;
        /* the arrival bore cut its own mouth through this vault */
        if(Math.hypot((x0+x1)/2-M.x,(z0+z1)/2-M.z)<M.rCut) continue;
        wAcc.tri(cq(x0,z0),cq(x1,z0),cq(x1,z1),[uv(x0,z0),uv(x1,z0),uv(x1,z1)]);
        wAcc.tri(cq(x0,z0),cq(x1,z1),cq(x0,z1),[uv(x0,z0),uv(x1,z1),uv(x0,z1)]);
      }
    }
    /* rock walls: one displaced faceted sheet per exposed face, floor to
       vault. Vertices are functions of world position alone, so faces
       meeting at a corner column agree vertex for vertex. */
    for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
      if(codeAt(x+dx,y+dy)!==1) continue;
      const rx=-dy, rz=dx;                       // traverse dir: normal faces the room
      /* COLS must match the SUB-QUAD COUNT of the floor and vault over this
         cell (3, or 4 in a squeeze). At COLS=4 against a 3-sub-quad ceiling
         the two edges sampled the same curve at different x/z, so between
         shared points the polylines drifted apart and opened slivers you
         could see the void through. Same story at the floor line. */
      const COLS=t===2? 4:3;
      /* The first and last rows carry exactly the floor's and the vault's
         points; every row between has twice as many, which only this face
         and its neighbours' shared corner columns see. */
      const N2=COLS*2, tts=[];
      for(let i=0;i<=N2;i++) tts.push(i/N2*2-1);
      tts[1]=-0.76; tts[N2-1]=0.76;               // where a worn corner turns
      const side=[-1,1].map(s=>{
        const sx=x+rx*s, sy=y+rz*s;
        if(codeAt(sx,sy)===1) return 1;           // an inside corner: it holds the dark
        return cornerOut(x,y,sx,sy,sx+dx,sy+dy)? -1 : 0;
      });
      const pts=tts.map(tt=>{
        const px=p.x+dx*E+rx*E*tt, pz=p.z+dy*E+rz*E*tt;
        const s=tt<0? -1:1, a=E*(1-Math.abs(tt)), kind=side[tt<0? 0:1];
        const f=kind===-1&&a<CORNER_L? CORNER_R*Math.pow(1-a/CORNER_L,2) : 0;
        return {px,pz, foot:overDrop(px,pz)? 0:1, yb:floorYAt(px,pz), yt:ceilYAt(px,pz), mx:(dx-rx*s)*f, mz:(dy-rz*s)*f,
          dark:kind===1? 0.42*Math.exp(-a/0.55) : 0};
      });
      /* ROWS is GLOBAL, not per-face. It used to be ceil(span/1.1) off the
         face's own height, so two faces meeting at a corner column — or two
         coplanar faces either side of a cell boundary — subdivided that
         shared column into different numbers of steps. wallField is
         evaluated per vertex and varies with height, so the two edges
         approximated the same curve at different y and split apart. Any
         constant works as long as every face uses the same one. */
      const ROWS=WALL_ROWS, V=[], U=[];
      for(let r=0;r<=ROWS;r++){
        V[r]=[]; U[r]=[];
        for(let i=0;i<=N2;i++){
          const q=pts[i], yy=lerp(q.yb,q.yt,r/ROWS), up=yy-q.yb;
          const F=wallField(q.px,yy,q.pz), w=cornerW(up);
          let bx=q.px, bz=q.pz, fy=yy;
          if(r===0&&(q.mx||q.mz)) fy=floorYAt(bx+q.mx*w,bz+q.mz*w);   // the floor's own worn corner
          V[r][i]=[bx+F.x+q.mx*w,fy,bz+F.z+q.mz*w];
          const foot=q.foot*0.5*Math.exp(-up/0.55), crown=0.36*Math.exp(-(q.yt-yy)/0.8);
          const wash=0.55+0.45*Math.sin(bx*1.7+bz*2.3)*Math.sin(bx*0.6-bz*0.9+1.0);
          U[r][i]=[1-(1-foot)*(1-crown)*(1-q.dark), q.foot*Math.exp(-up/0.22)*wash];
        }
      }
      const tri=(ra,ia,rb,ib,rc,ic)=>wAcc.tri(V[ra][ia],V[rb][ib],V[rc][ic],[U[ra][ia],U[rb][ib],U[rc][ic]]);
      for(let r=0;r<ROWS;r++){
        if(r===0) for(let i=0;i<N2;i+=2){ tri(0,i,1,i+1,1,i); tri(0,i,0,i+2,1,i+1); tri(0,i+2,1,i+2,1,i+1); }
        else if(r===ROWS-1) for(let i=0;i<N2;i+=2){ tri(r,i,r,i+1,r+1,i); tri(r,i+1,r+1,i+2,r+1,i); tri(r,i+1,r,i+2,r+1,i+2); }
        else for(let i=0;i<N2;i++){ tri(r,i,r,i+1,r+1,i+1); tri(r,i,r+1,i+1,r+1,i); }
      }
    }
  }
  /* each of these is one skin across all 188m of cave, and as one mesh each
     was drawn whole from anywhere in it. Cut into 16m sectors (sectorSplit,
     scene.js) after the shading is settled, so a vertex on a cut carries the
     same welded normal into both pieces and the surface is unchanged. */
  const addSectors=m=>{ for(const s of sectorSplit(m,16)) scene.add(s); };
  const floor=fAcc.mesh(floorMat); addSectors(floor);
  buildBridge(pAcc);
  const pit=pAcc.mesh(pitMat); smoothShade(pit.geometry,0.2); addSectors(pit);
  /* the walls and the vault are one skin, welded vertex for vertex */
  const walls=wAcc.mesh(rockMat); smoothShade(walls.geometry); addSectors(walls);
  /* ---- the stream's water (see waterCompile above) ----
     The surface is the water LINE and nothing else, laid across the channel
     and the banks round it: where the bank rises through it the floor mesh,
     drawn first, cuts it to the pixel. Deciding here which quads are wet puts
     steps along the shore, and lifting the edge onto the rock leaves a film
     that flares beside every colony. */
  {
    /* which way it runs: down the steps from its western end */
    const dist=new Map(), sk=(x,y)=>y*CW+x, NB=[[1,0],[-1,0],[0,1],[0,-1]];
    const wet=[]; for(let x=0;x<CW;x++)for(let y=0;y<CH;y++) if(grid3[y][x]===3) wet.push([x,y]);
    for(const w0 of wet){
      if(dist.has(sk(...w0))) continue;
      dist.set(sk(...w0),0);
      for(let q=[w0],i=0;i<q.length;i++) for(const[dx,dy]of NB){
        const x=q[i][0]+dx, y=q[i][1]+dy;
        if(codeAt(x,y)===3&&!dist.has(sk(x,y))){ dist.set(sk(x,y),dist.get(sk(...q[i]))+1); q.push([x,y]); }
      }
    }
    const cellFlow=(x,y)=>{
      const d=dist.get(sk(x,y)); if(d===undefined) return null;
      let fx=0,fz=0;
      for(const[dx,dy]of NB){ const e=dist.get(sk(x+dx,y+dy)); if(e!==undefined){ fx+=dx*(e-d); fz+=dy*(e-d); } }
      const l=Math.hypot(fx,fz)||1; return [fx/l,fz/l];
    };
    /* smooth between cells, and slack over the banks */
    const flowAt=(X,Z)=>{
      const gx=X/CELL+CW/2, gz=Z/CELL+CH/2; let x=0,z=0,w=0;
      for(let j=Math.floor(gz-1.5);j<=gz+0.5;j++)for(let i=Math.floor(gx-1.5);i<=gx+0.5;i++){
        const f=cellFlow(i,j); if(!f) continue;
        const k=Math.max(0,1.3-Math.hypot(i+0.5-gx,j+0.5-gz)); x+=f[0]*k; z+=f[1]*k; w+=k;
      }
      return w>0? [x/Math.max(w,0.9),z/Math.max(w,0.9)] : [0,0];
    };
    const pos=[], nor=[], aw=[], idx=[]; wetCells=[];
    for(let y=0;y<CH;y++)for(let x=0;x<CW;x++){
      if(grid3[y][x]!==3 && !isBankCell(x,y)) continue;
      const p=cellToWorld3(x,y), o=pos.length/3;
      wetCells.push(new THREE.Sphere(new THREE.Vector3(p.x,WATER_Y,p.z),3.3));
      for(let j=0;j<=3;j++)for(let i=0;i<=3;i++){          // the floor mesh's own 3×3, corner pulls and all
        const x0=p.x-E+i*CELL/3, z0=p.z-E+j*CELL/3, P=cornerPull(x0,z0,0);
        const X=P? x0+P[0]:x0, Z=P? z0+P[1]:z0, f=flowAt(X,Z);
        pos.push(X,WATER_Y,Z); nor.push(0,1,0); aw.push(WATER_Y-floorYAt(X,Z),f[0],f[1]);
      }
      for(let j=0;j<3;j++)for(let i=0;i<3;i++){
        const a=o+j*4+i, b=a+1, c=a+4, d=a+5; idx.push(c,d,b, c,b,a);
      }
    }
    /* the plan the mirror walks: a cell's vault height, 0 for rock */
    const plan=new Uint8Array(CW*CH*3);
    for(let y=0;y<CH;y++)for(let x=0;x<CW;x++) if(grid3[y][x]!==1){ const p=cellToWorld3(x,y); plan[(y*CW+x)*3]=clamp(ceilYAt(p.x,p.z)*8,8,255); }
    if(WATER_U.uGrid.value) WATER_U.uGrid.value.dispose();
    const GT=WATER_U.uGrid.value=markShared(new THREE.DataTexture(plan,CW,CH,THREE.RGBFormat));
    GT.unpackAlignment=1; GT.needsUpdate=true;
    WATER_U.uWN.value=rippleNormals();
    const waterMat=new THREE.MeshPhongMaterial({color:0x10191a, specular:0x566a6b, shininess:260,
      transparent:true,
      /* toward the camera: along the shore the two planes are nearly tangent */
      polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1});
    waterMat.defines={};
    if(LOW_BAKE){                                   // no read-back: the bed shows through by blending
      waterMat.defines.WATER_PLAIN="";
      waterMat.blending=THREE.CustomBlending; waterMat.blendSrc=THREE.OneFactor; waterMat.blendDst=THREE.OneMinusSrcAlphaFactor;
    }
    waterMat.onBeforeCompile=waterCompile;
    CAVE.waterMat=waterMat;
    const geo=new THREE.BufferGeometry();
    geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
    geo.setAttribute("normal",new THREE.Float32BufferAttribute(nor,3));
    geo.setAttribute("aW",new THREE.Float32BufferAttribute(aw,3));
    geo.setIndex(idx);
    /* in two halves, so that no water in sight mostly means no read-back either */
    for(const half of[idx.filter((v,i)=>pos[idx[i-i%6]*3]<0),idx.filter((v,i)=>pos[idx[i-i%6]*3]>=0)]){
      const g=new THREE.BufferGeometry(), box=new THREE.Box3(), v=new THREE.Vector3();
      for(const k in geo.attributes) g.setAttribute(k,geo.attributes[k]);
      g.setIndex(half);
      for(const i of half) box.expandByPoint(v.fromArray(pos,i*3));
      g.boundingSphere=box.getBoundingSphere(new THREE.Sphere());
      const m=new THREE.Mesh(g,waterMat);
      m.renderOrder=-1; m.onBeforeRender=grabBack; scene.add(m);
    }
  }
  /* ---- the chasm breathes: mist rising out of it (cavefx.js) ---- */
  {
    const voids=[];
    for(let y=0;y<CH;y++)for(let x=0;x<CW;x++) if(grid3[y][x]===5) voids.push(cellToWorld3(x,y));
    initMist(voids);
    /* something far down there gives off a cold light: enough to stand the
       cliffs, the arch and the mist against, never enough to show a bottom.
       In the scene from the build, like every light the cave owns. */
    if(voids.length){
      const cx=voids.reduce((a,c)=>a+c.x,0)/voids.length, cz=voids.reduce((a,c)=>a+c.z,0)/voids.length;
      const l=new THREE.PointLight(0x3f8fa0,1.6,30,1.4); l.position.set(cx,-15,cz); scene.add(l);
    }
  }
  /* ---- the nest floors: loose silk laid over the ground round each brood,
     thick at the clutch and thinning out to wisps past the silk the matriarch
     hears through. It was one flat grey sheet at a third opacity, cut off
     square at every cell edge — pale plates lying on the floor. The threads
     are the alpha; the fade is a vertex alpha, lobed round each brood and
     run to zero along any edge it meets water or the drop, so no cell shows. ---- */
  let looseAcc, looseMesh;
  {
    const sq=new QuadAcc(), lob=CAVE.broods.map(()=>[Math.random()*7,Math.random()*7]);
    const ok=(x,y)=>{ const c=codeAt(x,y); return c!==3&&c!==5&&c!==7; };
    const cornerOK=(i,j)=>ok(i-1,j-1)&&ok(i,j-1)&&ok(i-1,j)&&ok(i,j)? 1 : 0;
    const dens=(xx,zz)=>{
      let f=0;
      CAVE.broods.forEach((b,k)=>{
        const dx=xx-b.center.x, dz=zz-b.center.z, a=Math.atan2(dz,dx);
        const d=Math.hypot(dx,dz)*(1+0.16*Math.sin(a*3+lob[k][0])+0.08*Math.sin(a*7+lob[k][1]));
        const t=clamp((d-5.5)/10.5,0,1); f=Math.max(f,1-t*t*(3-2*t));
      });
      return f;
    };
    const SU=2.2;
    for(let y=1;y<CH-1;y++)for(let x=1;x<CW-1;x++){
      const c=grid3[y][x];
      if(c===1||!ok(x,y)) continue;
      const p=cellToWorld3(x,y);
      if(Math.min(...CAVE.broods.map(b=>Math.hypot(p.x-b.center.x,p.z-b.center.z)))>21) continue;
      const k00=cornerOK(x,y), k10=cornerOK(x+1,y), k01=cornerOK(x,y+1), k11=cornerOK(x+1,y+1);
      const fa=(xx,zz)=>{ const u=(xx-(p.x-E))/CELL, v=(zz-(p.z-E))/CELL;
        const e=(k00*(1-u)+k10*u)*(1-v)+(k01*(1-u)+k11*u)*v;
        const f=dens(xx,zz)*e; return [f,f,f]; };
      const q=(xx,zz)=>[xx,floorYAt(xx,zz)+0.035,zz], nq=(xx,zz)=>floorNormalAt(xx,zz), uq=(xx,zz)=>[xx/SU,zz/SU];
      for(let j=0;j<3;j++)for(let i=0;i<3;i++){
        const x0=p.x-E+i*CELL/3, x1=x0+CELL/3, z0=p.z-E+j*CELL/3, z1=z0+CELL/3;
        const A=fa(x0,z1), B=fa(x1,z1), C2=fa(x1,z0), D2=fa(x0,z0);
        if(A[0]+B[0]+C2[0]+D2[0]<0.01) continue;
        sq.triNC(q(x0,z1),q(x1,z1),q(x1,z0), nq(x0,z1),nq(x1,z1),nq(x1,z0), [uq(x0,z1),uq(x1,z1),uq(x1,z0)], [A,B,C2]);
        sq.triNC(q(x0,z1),q(x1,z0),q(x0,z0), nq(x0,z1),nq(x1,z0),nq(x0,z0), [uq(x0,z1),uq(x1,z0),uq(x0,z0)], [A,C2,D2]);
      }
    }
    silkMats();
    const mat=silkMaterial(silkLayerTex(),{raw:true, color:0xe6eaec, haze:0.9, hazeRep:0.43, burn:0.45});
    mat.polygonOffset=true; mat.polygonOffsetFactor=-2; mat.polygonOffsetUnits=-2;
    looseAcc=sq; looseMesh=new THREE.Mesh(new THREE.BufferGeometry(),mat);     // filled once the drapes have joined it: one draw for both
  }
  /* ---- dripstone: wet, glossy, grown in matching pairs — merged into a
     single mesh each way (floor spires / ceiling hangers), plus one merged
     sheet of drapery curtains (their own DoubleSide material) ---- */
  const clearOf=(x,z,r)=>CAVE.obstacles.every(o=>Math.hypot(x-o.x,z-o.z)>=o.r+r+0.3)
    && Math.hypot(x-CAVE.spawn.x,z-CAVE.spawn.z)>2.2;
  /* nothing hangs inside the arrival bore's mouth — the cut is open sky */
  const inMouth=(wx,wz,pad=0.6)=>
    Math.hypot(wx-CAVE.stairMouth.x,wz-CAVE.stairMouth.z)<CAVE.stairMouth.rCut+pad;
  const stalUp=[], stalDown=[], curtains=[];
  for(const c of CAVE.chambers){
    const n=Math.round(c.r*3.6);
    for(let t=0,placed=0;t<85&&placed<n;t++){
      const a=srand()*Math.PI*2, rr=c.r*Math.sqrt(srand())*0.9;
      const x=Math.round(c.cx+Math.cos(a)*rr), y=Math.round(c.cy+Math.sin(a)*rr);
      if(!inB(x,y)||grid3[y][x]!==0) continue;
      const p=cellToWorld3(x,y);
      const px=p.x+rand(-1.2,1.2), pz=p.z+rand(-1.2,1.2);
      if(!clearOf(px,pz,0.5)) continue;
      const vault=Math.min(cH[y][x],cH[y][x+1],cH[y+1][x],cH[y+1][x+1]);
      const fy=floorYAt(px,pz);
      /* some pairs have had the ages they needed to meet: a full column,
         girth scaled to the height it had to bridge — under a chamber dome
         these are pillars you shelter behind, not furniture */
      if(srand()<0.16){
        const cv=ceilYAt(px,pz);
        const rCol=Math.min(1.6,(cv-fy)*rand(0.07,0.11));
        const col=new THREE.Mesh(columnGeo(rCol,cv-fy+0.3));
        col.position.set(px,fy-0.05,pz); col.rotation.y=Math.random()*7;
        stalUp.push(col);
        placed++;
        CAVE.obstacles.push({x:px,z:pz,r:Math.max(0.55,rCol*0.85)});
        continue;
      }
      const h=rand(0.9,Math.min(5.5,vault*0.42));
      /* a flowstone stack: noisy mound base, drip-ringed spire, a lean child */
      const base=new THREE.Mesh(moundGeo(h*0.36,0.34));
      base.position.set(px,fy-0.02,pz); base.rotation.y=Math.random()*7;
      stalUp.push(base);
      const spire=new THREE.Mesh(stalagmiteGeo(h*rand(0.15,0.22),h));
      spire.position.set(px,fy,pz); spire.rotation.y=Math.random()*7;
      stalUp.push(spire);
      if(Math.random()<0.6){
        const h2=h*rand(0.35,0.6);
        const kx=px+rand(-0.55,0.55), kz=pz+rand(-0.55,0.55);
        const kid=new THREE.Mesh(stalagmiteGeo(h2*rand(0.18,0.24),h2,0.16));
        kid.position.set(kx,floorYAt(kx,kz),kz);
        kid.rotation.y=Math.random()*7;
        stalUp.push(kid);
      }
      placed++;
      CAVE.obstacles.push({x:px,z:pz,r:0.45});
      /* its answer overhead — often directly above (they grow toward each other) */
      if(Math.random()<0.9){
        const above=Math.random()<0.5;
        const sx2=above? px+rand(-0.3,0.3) : px+rand(-1.6,1.6);
        const sz2=above? pz+rand(-0.3,0.3) : pz+rand(-1.6,1.6);
        if(!inMouth(sx2,sz2,0.9)){
          const hh=rand(0.7,Math.min(4.6,vault*0.4));
          const st=new THREE.Mesh(stalactiteGeo(hh*rand(0.12,0.18),hh));
          st.position.set(sx2, ceilYAt(sx2,sz2)+0.18, sz2);
          st.rotation.y=Math.random()*7;
          stalDown.push(st);
        }
      }
    }
    /* the domes keep their own stalactite fields besides the pairs: hanger
       clusters with no floor partner, thickest where the vault is highest —
       purely overhead, so they cost no floor space and no obstacles */
    const k=Math.round(c.r*5.2);
    for(let t=0,placed=0;t<150&&placed<k;t++){
      const a=srand()*Math.PI*2, rr=c.r*Math.sqrt(srand())*0.92;
      const x=Math.round(c.cx+Math.cos(a)*rr), y=Math.round(c.cy+Math.sin(a)*rr);
      if(!inB(x,y)) continue;
      const code=grid3[y][x];
      if(code===1||code===2||code===5||code===7) continue;
      const p=cellToWorld3(x,y);
      const hx=p.x+rand(-1.4,1.4), hz=p.z+rand(-1.4,1.4);
      if(inMouth(hx,hz,1.0)) continue;
      const vault=Math.min(cH[y][x],cH[y][x+1],cH[y+1][x],cH[y+1][x+1]);
      const n2=1+Math.floor(srand()*3);
      for(let i=0;i<n2;i++){
        const qx=hx+rand(-0.8,0.8), qz=hz+rand(-0.8,0.8);
        const hh=rand(0.5,Math.min(4.2,vault*0.38));
        const st=new THREE.Mesh(stalactiteGeo(hh*rand(0.11,0.18),hh));
        st.position.set(qx, ceilYAt(qx,qz)+0.18, qz);
        st.rotation.y=Math.random()*7;
        stalDown.push(st);
      }
      placed++;
    }
  }
  /* ---- tunnel country: soda straws, wall curtains, stream-bank
     cascades, and the scree's broken dead ---- */
  for(let y=1;y<CH-1;y++)for(let x=1;x<CW-1;x++){
    const code=grid3[y][x];
    if(code!==0&&code!==3&&code!==4) continue;
    const p=cellToWorld3(x,y);
    const vault=Math.min(cH[y][x],cH[y][x+1],cH[y+1][x],cH[y+1][x+1]);
    /* soda straws cluster around a shared seep point in the ceiling */
    if((code===0||code===3)&&srand()<0.38){
      const cx0=p.x+rand(-1.3,1.3), cz0=p.z+rand(-1.3,1.3);
      const n=inMouth(cx0,cz0,1.0)? 0 : 4+Math.floor(srand()*5);
      for(let i=0;i<n;i++){
        const hh=rand(0.25,0.85);
        const sx=cx0+rand(-0.5,0.5), sz=cz0+rand(-0.5,0.5);
        const st=new THREE.Mesh(strawGeo(rand(0.009,0.016),hh));
        st.position.set(sx, ceilYAt(sx,sz)+0.10, sz);
        st.rotation.z=(Math.random()-0.5)*0.06;
        stalDown.push(st);
      }
      /* a patient seep gets an answering nub on the floor below */
      if(n&&code===0&&Math.random()<0.4&&clearOf(cx0,cz0,0.2)){
        const nub=new THREE.Mesh(stalagmiteGeo(rand(0.05,0.10),rand(0.12,0.3),0.05));
        nub.position.set(cx0,floorYAt(cx0,cz0),cz0);
        stalUp.push(nub);
      }
    }
    /* stalactites along the tunnels too — the chambers had them all and a
       tunnel's vault was bare rock — in clusters round a seep, long carrots
       and short stubs together, the odd one answered from the floor.
       (Math.random, not srand: decoration must not shift the seeded maze.) */
    if((code===0||code===3)&&Math.random()<0.22){
      const cx0=p.x+rand(-1.3,1.3), cz0=p.z+rand(-1.3,1.3);
      if(!inMouth(cx0,cz0,1.2)){
        const room=ceilYAt(cx0,cz0)-floorYAt(cx0,cz0);
        for(let i=2+Math.floor(Math.random()*3);i--;){
          const sx=cx0+rand(-0.8,0.8), sz=cz0+rand(-0.8,0.8), hh=rand(0.3,Math.min(1.9,room*0.34));
          const st=new THREE.Mesh(stalactiteGeo(hh*rand(0.11,0.17),hh));
          st.position.set(sx, ceilYAt(sx,sz)+0.16, sz); st.rotation.y=Math.random()*7;
          stalDown.push(st);
        }
        if(code===0&&Math.random()<0.35&&clearOf(cx0,cz0,0.35)){
          const h2=rand(0.3,1.1), sm=new THREE.Mesh(stalagmiteGeo(h2*rand(0.16,0.22),h2));
          sm.position.set(cx0,floorYAt(cx0,cz0),cz0); sm.rotation.y=Math.random()*7; stalUp.push(sm);
          if(h2>0.6) CAVE.obstacles.push({x:cx0,z:cz0,r:0.3});
        }
      }
    }
    /* NO wall drapery here any more. It anchored at E−0.30, i.e. 0.30m in
       from the wall face, and then took another ~0.2m of wallField and
       fold depth on top — so a broad, shallowly-folded calcite sheet hung
       somewhere between a few inches and a foot clear of a wall that was
       already there. It did not read as a formation; it read as a stray
       slab of wall floating in the room. Flowstone that still exists is
       the kind that has somewhere real to attach: the stream-bank cascades
       below, and the collar around the arrival bore. */
    /* flowstone cascades spilling down the banks into the stream */
    if(code===0&&srand()<0.22){
      let sdx=0,sdy=0;
      for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]) if(codeAt(x+dx,y+dy)===3){sdx=dx;sdy=dy;break;}
      if(sdx||sdy){
        const bx=p.x+sdx*rand(0.6,1.2), bz=p.z+sdy*rand(0.6,1.2);
        const n=2+Math.floor(Math.random()*3);
        for(let i=0;i<n;i++){
          const f=i/n;
          const mx=bx+sdx*(f*1.5+rand(-0.2,0.2)), mz=bz+sdy*(f*1.5+rand(-0.2,0.2));
          const m=new THREE.Mesh(moundGeo(rand(0.28,0.5)*(1-f*0.4),rand(0.4,0.6)));
          m.position.set(mx, floorYAt(mx,mz)+0.02-f*0.16, mz);
          m.rotation.y=Math.random()*7;
          stalUp.push(m);
        }
      }
    }
    /* the scree keeps its dead: snapped stumps and toppled spires */
    if(code===4&&srand()<0.14){
      const sx=p.x+rand(-1.2,1.2), sz=p.z+rand(-1.2,1.2);
      if(clearOf(sx,sz,0.4)){
        const h=rand(0.3,0.9);
        const st=new THREE.Mesh(stumpGeo(rand(0.14,0.28),h));
        st.position.set(sx,floorYAt(sx,sz),sz);
        st.rotation.y=Math.random()*7; st.rotation.z=(Math.random()-0.5)*0.2;
        stalUp.push(st);
        if(h>0.5) CAVE.obstacles.push({x:sx,z:sz,r:0.35});
        if(Math.random()<0.5){         // its top half, lying where it fell
          const fa=Math.random()*7;
          const fx=sx+Math.cos(fa)*rand(0.5,1.1), fz=sz+Math.sin(fa)*rand(0.5,1.1);
          const frag=new THREE.Mesh(stalagmiteGeo(rand(0.08,0.13),rand(0.4,0.9),0.02));
          frag.position.set(fx, floorYAt(fx,fz)+0.10, fz);
          frag.rotation.z=Math.PI/2+rand(-0.2,0.2); frag.rotation.y=fa;
          stalUp.push(frag);
        }
      }
    }
  }
  /* every hanging tip, before the merge folds them away: the drips fall from these */
  {
    const tips=[], v=new THREE.Vector3();
    for(const m of stalDown){
      m.updateMatrix();
      const P=m.geometry.attributes.position; let lo=0;
      for(let i=1;i<P.count;i++) if(P.getY(i)<P.getY(lo)) lo=i;
      v.fromBufferAttribute(P,lo).applyMatrix4(m.matrix);
      if(cellAt3(v.x,v.z)!==5&&cellAt3(v.x,v.z)!==1) tips.push({x:v.x,y:v.y,z:v.z});
    }
    initDrips(tips, (x,z)=> cellAt3(x,z)===3? WATER_Y : floorYAt(x,z), (x,z)=>cellAt3(x,z)===3);
  }
  /* merged by region, not level-wide: one mesh for the whole cave's dripstone
     is drawn in full from anywhere, and the formations are not cheap now.
     The regions are 16m (4 cells), a quarter of the fog's reach: at the old
     48m the 1.2 million triangles of dripstone sat in 28 meshes so large
     that two thirds of them were in the frustum from any spot, most of that
     past the fog. This is where the level's triangle count went. */
  const mergeRegion=(arr,mat,sec=4)=>{
    const buckets=new Map();
    for(const m of arr){ const c=worldToCell3(m.position.x,m.position.z), k=Math.floor(c.cx/sec)+","+Math.floor(c.cy/sec);
      let l=buckets.get(k); if(!l) buckets.set(k,l=[]); l.push(m); }
    for(const l of buckets.values()) scene.add(mergeStatic(l,mat));
    for(const m of arr) m.geometry.dispose();
  };
  mergeRegion(stalUp,wetMat); mergeRegion(stalDown,wetMat);
  if(curtains.length){ scene.add(mergeStatic(curtains,curtainMat)); for(const m of curtains) m.geometry.dispose(); }
  /* ---- the webs: generations of brood have silked every junction ----
     No flat pasted quads. Corner sheets bridge two wall faces, junction
     fans hang off the wall-ceiling line, floor skirts slope from the wall
     base onto the floor, funnels dive into the junctions, hammocks hang
     from real guy-lines, streamers brush your face in low tunnels, torn
     veils choke the squeeze mouths, and the oldest stalagmites are
     wrapped. Density is still the wayfinding: it thickens toward broods. */
  {
    const sheets=[[],[]], fans=[], tornV=[], strands=[], funnels=[], keepS=new Set();
    const pickSheet=m=>sheets[Math.floor(Math.random()*2)].push(m);
    const pickFan=m=>{ if(Math.random()<0.5) m.geometry.attributes.uv.array.forEach((v,i,a)=>{ if(!(i&1)) a[i]=1-v; }); fans.push(m); };
    const broodDist=(x,y)=>Math.min(...broods.map(b=>Math.hypot(x-b.cx,y-b.cy)));
    const solid=c=>c===1||c===7;
    const faceYaw=(dx,dy)=> dx? (dx>0?-Math.PI/2:Math.PI/2) : (dy>0?Math.PI:0);
    for(let y=1;y<CH-1;y++)for(let x=1;x<CW-1;x++){
      const code=grid3[y][x];
      if(code===1||code===5||code===7) continue;
      const p=cellToWorld3(x,y);
      const vault=Math.min(cH[y][x],cH[y][x+1],cH[y+1][x],cH[y+1][x+1]);
      const density=clamp(1-broodDist(x,y)/16,0.12,1);
      const sq=code===2;                       // squeeze interiors: light silk only
      /* corner sheets: strung across the chord where two wall faces meet,
         pinned at both walls, bellying out into the room. The corner's own
         wall relief carries the pins with the rock. */
      for(const[dx,dy]of[[1,1],[1,-1],[-1,1],[-1,-1]]){
        if(!solid(codeAt(x+dx,y))||!solid(codeAt(x,y+dy))) continue;
        if(Math.random()>density*(sq?0.5:0.85)) continue;
        const cV=cH[y+(dy>0?1:0)][x+(dx>0?1:0)];
        const cx0=p.x+dx*(E-0.05), cz0=p.z+dy*(E-0.05);
        const fy=floorYAt(cx0,cz0);
        const n=1+(Math.random()<density*0.5?1:0);
        for(let i=0;i<n;i++){
          const d=rand(0.5,1.3);
          const hgt=rand(0.35,0.8);
          const hh=i===0? cV-rand(0.1,0.5) : fy+rand(0.7,1.5);
          const yy=Math.min(hh,cV-0.15)-hgt/2;
          const F=wallField(cx0,yy,cz0);
          const w=new THREE.Mesh(webSheetGeo(d*1.41,hgt,d*rand(0.12,0.28)));
          w.position.set(cx0-dx*d/2+F.x*0.8, yy, cz0-dy*d/2+F.z*0.8);
          w.rotation.y=Math.atan2(-dx,-dy);
          (i===0?pickFan:pickSheet)(w);
        }
      }
      for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
        if(!solid(codeAt(x+dx,y+dy))) continue;
        const jx=p.x+dx*(E-0.04)+(dx?0:rand(-1.2,1.2));
        const jz=p.z+dy*(E-0.04)+(dy?0:rand(-1.2,1.2));
        /* junction fans: top edge pinned along the wall-ceiling line —
           ceilYAt at the anchor, ridden out on the wall's own relief */
        if(!sq&&Math.random()<density*0.75){
          const eV=ceilYAt(jx,jz);
          const wdt=rand(0.8,2.0), hgt=rand(0.45,0.95), tilt=rand(0.5,1.0);
          const F=wallField(jx,eV-0.1,jz);
          const w=new THREE.Mesh(webSheetGeo(wdt,hgt,rand(0.08,0.18)));
          w.rotation.order="YXZ"; w.rotation.y=faceYaw(dx,dy); w.rotation.x=-tilt;
          w.position.set(jx+F.x-dx*Math.sin(tilt)*hgt/2, eV-0.03-Math.cos(tilt)*hgt/2,
                         jz+F.z-dy*Math.sin(tilt)*hgt/2);
          pickFan(w);
        }
        /* floor skirts: rooted low on the wall, radiating onto the floor */
        if(!sq&&code!==3&&Math.random()<density*0.35){
          const fy0=floorYAt(jx,jz);
          const h0=rand(0.25,0.6), tilt=rand(0.75,1.15);
          const hgt=Math.min(1.2,h0/Math.cos(tilt)), wdt=rand(0.6,1.4);
          const F=wallField(jx,fy0+h0,jz);
          const w=new THREE.Mesh(webSheetGeo(wdt,hgt,rand(0.05,0.12)));
          w.rotation.order="YXZ"; w.rotation.y=faceYaw(dx,dy); w.rotation.x=-tilt;
          w.position.set(jx+F.x-dx*Math.sin(tilt)*hgt/2, fy0+h0-Math.cos(tilt)*hgt/2,
                         jz+F.z-dy*Math.sin(tilt)*hgt/2);
          pickFan(w);
        }
        /* funnel retreats diving into the wall-floor junction */
        if(!sq&&code!==3&&funnels.length<140&&Math.random()<density*0.3){
          const r=rand(0.25,0.5), dep=rand(0.28,0.55);
          const fx0=p.x+dx*(E-0.15-r*0.5)+(dx?0:rand(-1.2,1.2));
          const fz0=p.z+dy*(E-0.15-r*0.5)+(dy?0:rand(-1.2,1.2));
          const f=new THREE.Mesh(funnelWebGeo(r,dep));
          f.position.set(fx0, floorYAt(fx0,fz0)+0.02, fz0);
          f.rotation.x=dy*0.3; f.rotation.z=-dx*0.3;      // throat leans into the wall
          funnels.push(f);
        }
      }
      /* torn veils choking the squeeze mouths — the brood's doors.
         (Separate scan: the loop above only visits SOLID neighbors.) */
      if(!sq) for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
        if(codeAt(x+dx,y+dy)!==2||Math.random()>0.55) continue;
        const vx=p.x+dx*(E-0.10), vz=p.z+dy*(E-0.10);
        const eV=ceilYAt(vx-dx*0.25,vz-dy*0.25);
        const room=Math.max(1.3, eV-floorYAt(vx,vz));
        const hgt=Math.min(rand(1.2,Math.max(1.3,room*0.62)), room-0.30);
        const wdt=rand(2.0,3.1);
        const w=new THREE.Mesh(webSheetGeo(wdt,hgt,rand(0.15,0.3)));
        w.position.set(vx, eV-0.02-hgt/2, vz);
        w.rotation.y=faceYaw(dx,dy);
        tornV.push(w);
        const ax_=dx?0:1, az_=dx?1:0;                     // wall-parallel axis
        for(let i=2+Math.floor(Math.random()*3);i--;)
          strands.push(strandMesh(
            p.x+dx*(E-0.1)-ax_*rand(1.0,1.7), rand(0.25,1.1), p.z+dy*(E-0.1)-az_*rand(1.0,1.7),
            p.x+dx*(E-0.1)+ax_*rand(1.0,1.7), rand(0.25,1.1), p.z+dy*(E-0.1)+az_*rand(1.0,1.7),
            rand(0.03,0.06)));
      }
      /* hammocks slung under the vault on real guy-lines — each guy runs
         to the actual ceiling above its own corner */
      if(!sq&&density>0.3&&Math.random()<(density-0.18)*0.9
         &&!inMouth(p.x,p.z,1.2)){
        const wdt=rand(1.1,2.4), dep=rand(1.0,2.2);
        const hx=p.x+rand(-0.9,0.9), hz=p.z+rand(-0.9,0.9);
        const yaw=Math.random()*Math.PI;
        const {hy,sag}=slung(ceilYAt(hx,hz),wdt,dep);
        const w=new THREE.Mesh(webHammockGeo(wdt,dep,sag));
        w.rotation.order="YXZ"; w.rotation.y=yaw; w.rotation.x=-Math.PI/2;
        w.position.set(hx,hy,hz);
        pickSheet(w);
        const cs=Math.cos(yaw), sn=Math.sin(yaw);
        for(const[lx,ly]of[[wdt/2,dep/2],[wdt/2,-dep/2],[-wdt/2,dep/2],[-wdt/2,-dep/2]]){
          const gx=hx+lx*cs-ly*sn+rand(-0.4,0.4), gz=hz-lx*sn-ly*cs+rand(-0.4,0.4);
          strands.push(strandMesh(hx+lx*cs-ly*sn, hy, hz-lx*sn-ly*cs,
            gx, Math.max(ceilYAt(gx,gz)+0.05,hy+0.25), gz, rand(0.03,0.06)));
        }
        if(Math.random()<0.4)
          strands.push(strandMesh(hx,hy-sag,hz, hx+rand(-0.2,0.2), hy-sag-rand(0.4,1.1),
            hz+rand(-0.2,0.2), 0.04));
      }
      /* streamers hanging from the vault — thickest in the low tunnels */
      {
        const pr= sq? 0.4 : density*(vault<5.4?0.75:0.6);
        let n=(Math.random()<pr?1:0)+(Math.random()<pr*0.55?1:0)+(Math.random()<pr*0.3?1:0);
        while(n--){
          const wx2=p.x+rand(-0.9,0.9), wz2=p.z+rand(-0.9,0.9);
          if(inMouth(wx2,wz2,0.5)) continue;
          const rootY=ceilYAt(wx2,wz2)+0.1;
          const len=rand(0.5,Math.min(3.4,rootY*0.55)), wdt=rand(0.12,0.35);
          const w=new THREE.Mesh(webStreamerGeo(wdt,len));
          w.position.set(wx2, rootY-len/2, wz2);
          w.rotation.y=Math.random()*Math.PI;
          pickSheet(w);
        }
      }
    }
    /* the oldest stalagmites near the broods are wrapped and staked */
    for(const o of CAVE.obstacles){
      if(o.r!==0.45&&o.r!==0.55) continue;
      const c=worldToCell3(o.x,o.z);
      if(broodDist(c.cx,c.cy)>9||Math.random()>0.30) continue;
      const hgt=rand(0.5,1.0);
      const fyW=floorYAt(o.x,o.z);
      const w=new THREE.Mesh(webWrapGeo(o.r+0.16,hgt));
      w.position.set(o.x,fyW+0.02,o.z); w.rotation.y=Math.random()*7;
      pickSheet(w);
      for(let i=2+Math.floor(Math.random()*2);i--;){
        const a=Math.random()*Math.PI*2;
        const ex=o.x+Math.cos(a)*(o.r+rand(0.7,1.3)), ez=o.z+Math.sin(a)*(o.r+rand(0.7,1.3));
        strands.push(strandMesh(o.x+Math.cos(a)*o.r*0.7, fyW+hgt*rand(0.7,1.0), o.z+Math.sin(a)*o.r*0.7,
          ex, floorYAt(ex,ez)+0.02, ez, rand(0.03,0.05)));
      }
    }
    /* the canopy: directly over every brood, generations of layered
       hammocks and long streamer tails. The DEPTH here comes from the
       streamer tails reaching for the clutch, not from dropping the sheets
       — under a 13m dome "two-thirds height on long guys" put flat silk
       five metres out in open air. The sheets ride the rock (see slung). */
    for(const b of broods){
      const bp=cellToWorld3(b.cx,b.cy);
      for(let i=0;i<8;i++){
        const hx=bp.x+rand(-6,6), hz=bp.z+rand(-6,6);
        const c=worldToCell3(hx,hz), cc=codeAt(c.cx,c.cy);
        if(cc===1||cc===5||cc===7) continue;
        const wdt=rand(1.6,3.4), dep=rand(1.4,3.0);
        const yaw=Math.random()*Math.PI;
        const {hy,sag}=slung(ceilYAt(hx,hz),wdt,dep);
        const w=new THREE.Mesh(webHammockGeo(wdt,dep,sag));
        w.rotation.order="YXZ"; w.rotation.y=yaw; w.rotation.x=-Math.PI/2;
        w.position.set(hx,hy,hz);
        pickSheet(w);
        const cs=Math.cos(yaw), sn=Math.sin(yaw);
        for(const[lx,ly]of[[wdt/2,dep/2],[wdt/2,-dep/2],[-wdt/2,dep/2],[-wdt/2,-dep/2]]){
          const gx=hx+lx*cs-ly*sn+rand(-0.5,0.5), gz=hz-lx*sn-ly*cs+rand(-0.5,0.5);
          strands.push(strandMesh(hx+lx*cs-ly*sn, hy, hz-lx*sn-ly*cs,
            gx, Math.max(ceilYAt(gx,gz)+0.05,hy+0.3), gz, rand(0.03,0.06)));
        }
      }
      for(let i=0;i<12;i++){
        const hx=bp.x+rand(-5.5,5.5), hz=bp.z+rand(-5.5,5.5);
        const c=worldToCell3(hx,hz), cc=codeAt(c.cx,c.cy);
        if(cc===1||cc===5||cc===7) continue;
        const lv=ceilYAt(hx,hz);
        const len=rand(1.2,Math.max(1.3,Math.min(5.5,(lv-floorYAt(hx,hz))*0.5)));
        const w=new THREE.Mesh(webStreamerGeo(rand(0.15,0.4),len));
        w.position.set(hx, lv+0.1-len/2, hz);
        w.rotation.y=Math.random()*Math.PI;
        pickSheet(w);
      }
    }
    /* the brood's own walls: old sheet laid from the rock down onto the
       floor, layer on layer, at the height a lantern reaches — the canopy is
       ten metres up and only ever a rumour. Hung round the edge of the room,
       never between you and the eggs. Placed off a hash, not the stream. It is the
       loose silk itself with a density to it: the drawn webs stretched over
       three metres were straw. */
    const drapes=looseAcc;
    /* from a line at (x,z), `top` up, down and out along (ox,oz) to the floor */
    const drape=(x,z,ox,oz,wTop,flare,top,out,sd,onRock)=>{
      const NU=7, NV=6, tx=-oz, tz=ox, V=[];
      for(let j=0;j<=NV;j++)for(let i=0;i<=NU;i++){
        const u=i/NU, v=j/NV;
        const uu=(u-0.5)*wTop*(1+(flare-1)*v-0.20*Math.sin(v*Math.PI))+0.2*Math.sin(v*5+sd)*v;
        const o2=out*Math.pow(v,1.5)*(0.8+0.3*Math.sin(u*6+sd));
        const wx=x+tx*uu+ox*o2, wz=z+tz*uu+oz*o2, k=onRock*(1-v), h=top-(onRock?0.4*Math.abs(Math.sin(u*Math.PI*3+sd)):0);
        const y=floorYAt(wx,wz)+0.04+h*Math.pow(1-v,1.25)+0.10*Math.sin(u*9+sd*2)*Math.sin(v*Math.PI), F=wallField(wx,y,wz);
        const edge=Math.min(1,Math.min(u,1-u)*3.4)*Math.min(1,(1-v)*4+0.25)*(onRock?Math.min(1,v*5):1);
        const f=clamp(edge*(0.72+0.45*Math.sin(u*7+sd)*Math.sin(v*5+sd*1.7)),0,1);
        V.push({p:[wx+F.x*k,y,wz+F.z*k], t:[uu/1.15+sd,v*Math.hypot(top,out)/1.15], c:[f*1.35,-1,0]});
      }
      const n=[ox,0,oz], W=NU+1;
      for(let j=0;j<NV;j++)for(let i=0;i<NU;i++){ const a=V[j*W+i], b=V[j*W+i+1], c=V[(j+1)*W+i+1], d=V[(j+1)*W+i];
        drapes.triNC(a.p,b.p,c.p,n,n,n,[a.t,b.t,c.t],[a.c,b.c,c.c]); drapes.triNC(a.p,c.p,d.p,n,n,n,[a.t,c.t,d.t],[a.c,c.c,d.c]); }
    };
    /* and off the formations standing round it, down to the floor on the side
       away from the eggs */
    for(const o of CAVE.obstacles){
      if(o.r!==0.45&&o.r!==0.55) continue;
      for(const b of broods){
        const bp=cellToWorld3(b.cx,b.cy), d=Math.hypot(o.x-bp.x,o.z-bp.z), H=k=>hash(o.x*3.1+o.z*7.7+k*5.3);
        if(d<4||d>17||H(1)>0.75) continue;
        for(let q=0;q<2;q++){
          const a=Math.atan2(o.z-bp.z,o.x-bp.x)+(H(2+q)-0.5)*3.4, out=1.1+1.3*H(4+q);
          if(cellAt3(o.x+Math.cos(a)*(out+0.6),o.z+Math.sin(a)*(out+0.6))!==0) continue;
          drape(o.x+Math.cos(a)*o.r*0.3,o.z+Math.sin(a)*o.r*0.3,Math.cos(a),Math.sin(a),0.35,5.5+3*H(6+q),(o.r===0.55?1.9:0.9)+0.7*H(8+q),out,H(9+q)*7,0);
        }
      }
    }
    broods.forEach((b,bi)=>{
      const bp=cellToWorld3(b.cx,b.cy);
      for(let q=0;q<13;q++){
        const H=k=>hash(bi*37.1+q*11.3+k*5.7+b.cx), ang=(q+H(1)*0.7)/13*Math.PI*2;
        let d=2, cx=0, cy=0, px=-1, py=-1;
        for(;d<20;d+=0.2){ const c=worldToCell3(bp.x+Math.cos(ang)*d,bp.z+Math.sin(ang)*d); cx=c.cx; cy=c.cy;
          const k=codeAt(cx,cy); if(k===1) break; if(k===2||k===5||k===6||k===7||k===3) { d=99; break; } px=cx; py=cy; }
        if(d>=20||px<0||Math.abs(cx-px)+Math.abs(cy-py)!==1||d<5.2) continue;
        const dx=cx-px, dy=cy-py, p=cellToWorld3(px,py), tx=dy?1:0, tz=dx?1:0;
        const hit=clamp((bp.x+Math.cos(ang)*d-p.x)*tx+(bp.z+Math.sin(ang)*d-p.z)*tz,-1.1,1.1);
        for(let lay=0,n=H(10)>0.6?2:1;lay<n;lay++){
          const top=Math.min(2.0+2.8*H(4+lay)*(lay?0.6:1),ceilH[py][px]-0.6), out=0.9+1.5*H(6+lay)*(lay?1.3:1);
          drape(p.x+dx*(E-0.05)+tx*hit, p.z+dy*(E-0.05)+tz*hit, -dx,-dy, 2.8+1.6*H(2+lay), 1.05, top, out, H(8+lay)*7, 1);
        }
      }
    });
    /* the den reads from the CEILING: every chamber dome is rigged —
       sheets slung under the vault, veils hanging off the stalactite
       line, long streamers, and lines crisscrossing between vault points.
       Heaviest over the broods, but even the entrance is webbed: this is
       their house, all of it. */
    for(const c of CAVE.chambers){
      const bd=Math.min(...broods.map(b=>Math.hypot(c.cx-b.cx,c.cy-b.cy)));
      const dens=clamp(1-bd/16,0.4,1);
      /* ×3 placements, and the roll re-weighted hard toward SHEETS: the
         vault is where the den reads from, and it was too sparse. Net
         effect is roughly 5× the ceiling sheets, with streamers about
         level and the free-strung lines down a little — every slung sheet
         now brings its own guy-lines, which more than replaces them. */
      const k=Math.round(c.r*c.r*2.1*dens*3);
      for(let t=0,placed=0;t<k*3&&placed<k;t++){
        const a=srand()*Math.PI*2, rr=c.r*Math.sqrt(srand())*0.95;
        const x=Math.round(c.cx+Math.cos(a)*rr), y=Math.round(c.cy+Math.sin(a)*rr);
        if(!inB(x,y)) continue;
        const code=grid3[y][x];
        if(code===1||code===5||code===7) continue;
        const p=cellToWorld3(x,y);
        const hx=p.x+rand(-1.6,1.6), hz=p.z+rand(-1.6,1.6);
        if(inMouth(hx,hz,0.8)) continue;
        const cv=ceilYAt(hx,hz);
        const roll=Math.random();
        if(roll<0.47){                     // a slung sheet under the vault
          /* slung CLOSE to the vault (see slung) and trussed to it on four
             corner guys — nothing visibly holding it and it reads as a
             sheet floating under a ceiling that isn't there */
          const wdt=rand(1.4,3.2), dep=rand(1.2,2.8);
          const yaw=Math.random()*Math.PI;
          const {hy,sag}=slung(cv,wdt,dep);
          const w=new THREE.Mesh(webHammockGeo(wdt,dep,sag));
          w.rotation.order="YXZ"; w.rotation.y=yaw;
          w.rotation.x=-Math.PI/2+rand(-0.18,0.18);
          w.position.set(hx,hy,hz);
          pickSheet(w);
          const cs=Math.cos(yaw), sn=Math.sin(yaw);
          for(const[lx,ly]of[[wdt/2,dep/2],[wdt/2,-dep/2],[-wdt/2,dep/2],[-wdt/2,-dep/2]]){
            const gx=hx+lx*cs-ly*sn, gz=hz-lx*sn-ly*cs;
            strands.push(strandMesh(gx,hy,gz, gx+rand(-0.25,0.25),
              Math.max(ceilYAt(gx,gz)+0.04,hy+0.22), gz+rand(-0.25,0.25), rand(0.025,0.05)));
          }
        } else if(roll<0.90){              // a veil hanging off the stalactite line
          /* sized against the LOCAL floor-to-vault room, never an absolute
             height: a veil that reaches the ground stops reading as silk
             and starts reading as a wall */
          const room=Math.max(1.2, cv-floorYAt(hx,hz));
          const wdt=rand(0.8,1.9), hgt=Math.min(rand(0.8,2.0), room*0.42);
          const w=new THREE.Mesh(webVeilGeo(wdt,hgt));
          w.rotation.y=Math.random()*Math.PI;
          w.position.set(hx,cv-0.15-hgt/2,hz);
          pickFan(w);
        } else if(roll<0.965){             // long streamers
          const len=rand(1.2,Math.max(1.3,Math.min(4.5,(cv-floorYAt(hx,hz))*0.45)));
          const w=new THREE.Mesh(webStreamerGeo(rand(0.15,0.4),len));
          w.position.set(hx,cv+0.05-len/2,hz);
          w.rotation.y=Math.random()*Math.PI;
          pickSheet(w);
        } else {                           // a line strung between vault points
          const a2=Math.random()*Math.PI*2, L2=rand(2.2,5.2);
          const ex=hx+Math.cos(a2)*L2, ez=hz+Math.sin(a2)*L2;
          if(!inMouth(ex,ez,0.5))
            strands.push(strandMesh(hx,cv-rand(0.1,0.5),hz,
              ex,ceilYAt(ex,ez)-rand(0.1,0.6),ez,rand(0.03,0.06)));
        }
        placed++;
      }
    }
    /* the way back up, silked shut: a torn lid across the bore's mouth,
       drapes down its flowstone collar, anchor lines radiating out along
       the vault, and guys trussing the broken flight that hangs below */
    {
      const M=CAVE.stairMouth, sx=M.x, sz=M.z, sh=M.lip;
      const lid=new THREE.Mesh(webHammockGeo(4.4,4.4,0.7));
      lid.rotation.order="YXZ"; lid.rotation.y=Math.random()*Math.PI; lid.rotation.x=-Math.PI/2;
      lid.position.set(sx,sh+0.25,sz);
      tornV.push(lid);
      for(let i=0;i<7;i++){
        const a=i/7*Math.PI*2+rand(-0.3,0.3), len=rand(1.4,2.6);
        const w=new THREE.Mesh(webSheetGeo(rand(1.1,1.9),len,rand(0.2,0.45)));
        w.position.set(sx+Math.cos(a)*2.5, sh+0.2-len/2, sz+Math.sin(a)*2.5);
        w.rotation.y=-a+Math.PI/2;
        pickSheet(w);
      }
      for(let i=0;i<10;i++){
        const a=Math.random()*Math.PI*2;
        const ex=sx+Math.cos(a)*rand(4.0,6.5), ez=sz+Math.sin(a)*rand(4.0,6.5);
        strands.push(strandMesh(sx+Math.cos(a)*2.3, sh+rand(0,0.4), sz+Math.sin(a)*2.3,
          ex, ceilYAt(ex,ez)-rand(0,0.6), ez, rand(0.03,0.07)));
      }
      /* the collapsed flight never fell all the way — the brood hung it back */
      for(let i=0;i<6;i++){
        const a=Math.random()*Math.PI*2;
        strands.push(strandMesh(sx+Math.cos(a)*2.1, rand(3.1,5.2), sz+Math.sin(a)*2.1,
          sx+Math.cos(a)*rand(2.6,4.6), rand(0.3,1.2), sz+Math.sin(a)*rand(2.6,4.6),
          rand(0.03,0.06)));
      }
    }
    /* cocoon bundles near the nests — almost all of them perfectly still.
       A hung one gets REAL SILK: two lines running the whole way up to the
       vault. Half of them used to be parked at floor+0.4..1.8 with nothing
       attached, which is just a wrapped body hovering at waist height.
       (Built here, before the flush, so the lines merge with the strands.) */
    {
      const cocoons=[];
      for(const b of broods){
        const n=2+Math.floor(srand()*2);
        for(let i=0;i<n;i++){
          const p=cellToWorld3(b.cx,b.cy);
          const px=p.x+rand(-5,5), pz=p.z+rand(-5,5);
          if(cellAt3(px,pz)===1||!clearOf(px,pz,0.4)) continue;
          const co=makeCocoon();
          const r=co.userData.r, half=co.userData.half;
          const fy=floorYAt(px,pz), cv=ceilYAt(px,pz);
          if(cv-fy>3.2&&Math.random()<0.5){
            /* dangling: the long axis stays roughly vertical, as a bundle
               on a thread would hang */
            const hy=fy+half+rand(0.5,1.4);
            co.position.set(px,hy,pz);
            co.rotation.set(rand(-0.25,0.25),Math.random()*7,rand(-0.25,0.25));
            for(let k=0;k<2;k++){
              const ox=rand(-0.16,0.16), oz=rand(-0.16,0.16);
              const ln=strandMesh(px+ox, hy+half*0.85, pz+oz,
                px+ox*3+rand(-0.4,0.4), cv-0.05, pz+oz*3+rand(-0.4,0.4), rand(0.03,0.055));
              keepS.add(ln); strands.push(ln);
            }
          }
          else {
            /* on the ground: it LIES DOWN. These are 1.5–2m bundles stood
               on end at floor+0.45, so half of each one was underneath the
               rock — seat them on their side, settled into the silt. */
            co.rotation.set(rand(-0.13,0.13), Math.random()*7,
              Math.PI/2+rand(-0.28,0.28));
            co.position.set(px, fy+r*0.86, pz);
            CAVE.obstacles.push({x:px,z:pz,r:0.5});
          }
          cocoons.push(co);
        }
      }
      addCocoons(scene,cocoons);
    }
    /* ---- the threads (weblines.js): orb webs across corners and between
       formations, cobweb tangles in the stalactite fields, and a tent of
       silk over every clutch — lit by the lantern, nearly nothing without it ---- */
    {
      /* 16m regions, not the default 48: the lines are additive, so how they
         are grouped changes no pixel, and a region small enough to sit behind
         one rock mass can be skipped when it does (cavevis.js) */
      const WL=new SilkLines(16);
      const up=[0,1,0];
      /* across the corners where two rock faces meet, at any height */
      for(let y=1;y<CH-1;y++)for(let x=1;x<CW-1;x++){
        const code=grid3[y][x];
        if(code!==0&&code!==4) continue;
        const p=cellToWorld3(x,y), density=clamp(1-broodDist(x,y)/16,0.15,1);
        for(const[dx,dy]of[[1,1],[1,-1],[-1,1],[-1,-1]]){
          if(!solid(codeAt(x+dx,y))||!solid(codeAt(x,y+dy))) continue;
          if(Math.random()>density*0.55) continue;
          const rad=rand(0.35,0.95), cx0=p.x+dx*(E-0.05), cz0=p.z+dy*(E-0.05);
          const fy=floorYAt(cx0,cz0), cv=ceilYAt(cx0,cz0);
          const hy=Math.random()<0.55? cv-rad-rand(0.15,0.6) : fy+rad+rand(0.2,1.3);
          const back=rad*1.05;                             // out of the corner along its diagonal
          const hub=[cx0-dx*back*0.7071, hy, cz0-dy*back*0.7071];
          const F=wallField(hub[0],hy,hub[2]);
          hub[0]+=F.x*0.8; hub[2]+=F.z*0.8;
          const u=[-dy*0.7071,0,dx*0.7071];
          /* moored: each corner of the frame runs on to the rock it faces */
          const moor=(q,a)=>{ const ca=Math.cos(a), sa=Math.sin(a);
            const vx=u[0]*ca, vz=u[2]*ca, tx=vx*dx>1e-3? (p.x+dx*E-q[0])/vx : 99, tz=vz*dy>1e-3? (p.z+dy*E-q[2])/vz : 99;
            const tv=sa>0? (ceilYAt(q[0],q[2])-q[1])/sa : sa<0? (floorYAt(q[0],q[2])-q[1])/sa : 99, t=Math.min(tx,tz,tv);
            if(t<0.02||t>2.2) return null;
            const x=q[0]+vx*t, y=q[1]+sa*t, z=q[2]+vz*t, F=wallField(x,y,z), k=t===tv?0:1;
            return [x+F.x*k,y,z+F.z*k]; };
          orbWeb(WL,hub,u,up,rad,{w:0.9+density*0.4, moor, maxU:back*0.96});
        }
      }
      /* strung between two formations standing close */
      const spires=CAVE.obstacles.filter(o=>o.r===0.45||o.r===0.55||o.r===0.35);
      for(let i=0;i<spires.length;i++)for(let j=i+1;j<spires.length;j++){
        const a=spires[i], b=spires[j], d=Math.hypot(a.x-b.x,a.z-b.z);
        if(d<1.3||d>3.4||Math.random()>0.45) continue;
        const mx=(a.x+b.x)/2, mz=(a.z+b.z)/2, fy=floorYAt(mx,mz), rad=d*0.42;
        const ux=(b.x-a.x)/d, uz=(b.z-a.z)/d;
        const hub=[mx, fy+Math.max(rad+0.2,rand(0.6,1.4)), mz];
        orbWeb(WL,hub,[ux,0,uz],up,rad,{anchors:[[a.x+ux*a.r,hub[1]+rand(-0.3,0.3),a.z+uz*a.r],[b.x-ux*b.r,hub[1]+rand(-0.3,0.3),b.z-uz*b.r]]});
      }
      /* cobwebs among the stalactites: threads from tip to tip and up to the vault */
      for(const c of CAVE.chambers){
        const cp=cellToWorld3(c.cx,c.cy);
        for(let k=0;k<Math.round(c.r*3);k++){
          const hx=cp.x+rand(-c.r,c.r)*CELL*0.8, hz=cp.z+rand(-c.r,c.r)*CELL*0.8;
          if(cellAt3(hx,hz)===1||inMouth(hx,hz,1.0)) continue;
          const cv=ceilYAt(hx,hz), drop=Math.min(1.6,(cv-floorYAt(hx,hz))*0.22);
          const pts=cloudPts([hx,cv-drop*0.5-0.1,hz],1.1,drop*0.5,1.1,22);
          tangleWeb(WL,pts,rand(40,70));
        }
      }
      /* the tent over each clutch: vault to heap, heap to floor, vault to vault */
      for(const b of broods){
        const bp=cellToWorld3(b.cx,b.cy), top=[], heap=[], ground=[];
        for(let q=0;q<14;q++){ const a=Math.random()*7, r=rand(0.5,4.2), px=bp.x+Math.cos(a)*r, pz=bp.z+Math.sin(a)*r;
          if(cellAt3(px,pz)!==1) top.push([px, ceilYAt(px,pz)-rand(0,0.5), pz]); }
        for(let q=0;q<12;q++){ const a=Math.random()*7, r=rand(0.2,1.3);
          heap.push([bp.x+Math.cos(a)*r, 0.45+(1.3-r)*0.35+rand(0,0.3), bp.z+Math.sin(a)*r]); }
        for(let q=0;q<10;q++){ const a=Math.random()*7, r=rand(2.2,4.5), px=bp.x+Math.cos(a)*r, pz=bp.z+Math.sin(a)*r;
          if(cellAt3(px,pz)!==1) ground.push([px, floorYAt(px,pz)+0.02, pz]); }
        for(let q=0;q<30;q++){
          const a=heap[Math.floor(Math.random()*heap.length)];
          const pool=Math.random()<0.4? top : ground;
          if(!pool.length) continue;
          const t=pool[Math.floor(Math.random()*pool.length)], d=Math.hypot(t[0]-a[0],t[1]-a[1],t[2]-a[2]);
          const dr=d*rand(0.02,0.06), n=Math.max(3,Math.round(d/0.8));
          WL.sag(a,t,dr*1.6,n,0.8);
          /* each is a hank, not a wire: finer threads leaving the same place and parting */
          for(let k=0;k<(t[1]>3?1:3);k++){ const h=j=>hash(a[0]*9.1+t[2]*5.3+k*3.7+j*1.9)-0.5;
            WL.sag([a[0]+h(1)*0.3,a[1]+h(2)*0.12,a[2]+h(3)*0.3],[t[0]+h(4)*1.5,t[1],t[2]+h(5)*1.5],dr*(2+2*h(6)),n,0.36); }
        }
        tangleWeb(WL,top,40,0.9);
        tangleWeb(WL,cloudPts([bp.x,1.1,bp.z],1.4,0.55,1.4,24),90,1.0);   // the tangle over the eggs
      }
      CAVE.silkLines=WL.build();
    }
    const flush=(arr,mat)=>{ if(arr.length){ scene.add(mergeStatic(arr,mat));
      for(const m of arr) m.geometry.dispose(); } };
    flush(sheets[0],webSheetMats[0]); flush(sheets[1],webSheetMats[1]);
    if(looseAcc.vc){ looseSilk(looseAcc,looseMesh.geometry); scene.add(looseMesh); }
    flush(fans,webFanMat);            flush(tornV,webTornMat);
    { const m=mergeStatic(strands,webStrandMat), a=new Float32Array(m.geometry.attributes.position.count*2);
      let o=0;                               // what holds up a cocoon outlives the fire beside it
      for(const s of strands){ const n=s.geometry.attributes.position.count; if(keepS.has(s)) for(let i=0;i<n;i++) a[(o+i)*2+1]=1; o+=n; s.geometry.dispose(); }
      m.geometry.setAttribute("aSk",new THREE.BufferAttribute(a,2)); scene.add(m); }
    flush(funnels,webFunnelMat);
  }
  /* ---- fungus: the level's light grid (cold records; silent; no buzz) ----
     Real mushrooms now, in location-driven varieties: shelf CONKS climb the
     chamber walls, TOADSTOOL families crowd the floors, green coral FINGERS
     line the stream banks, pale PUFFBALLS dot the scree — and every colony
     blushes violet as it nears a brood chamber. One light record + one
     merged mesh + halo + vein per colony (3 draws, same as the old blobs). */
  {
    const streamNear=(x,y)=>{
      for(let yy=y-2;yy<=y+2;yy++)for(let xx=x-2;xx<=x+2;xx++)
        if(codeAt(xx,yy)===3) return true;
      return false;
    };
    let placedCells=new Set();
    /* per-variety glow: e drives the emissive tint (lights.js cold branch),
       pool colors the bound point light, halo colors the additive bloom.
       e runs >1 because the emissive MAP averages well under white. */
    const TINTS={
      conk:  {e:[0.42,1.30,1.50], halo:0x58c8e6, pool:[0.36,0.86,1.00]},
      shroom:{e:[0.40,1.45,1.25], halo:0x54dcc4, pool:[0.34,0.95,0.85]},
      finger:{e:[0.45,1.50,1.00], halo:0x5ee6a8, pool:[0.36,1.00,0.70]},
      puff:  {e:[0.70,1.25,1.50], halo:0x86c8f0, pool:[0.50,0.85,1.00]},
    };
    const VIOLET={e:[1.05,0.85,1.65], halo:0x8d8af0, pool:[0.62,0.60,1.00]};
    const tryFungus=(x,y,bright,kind)=>{
      if(placedCells.has(K(x,y))) return;
      let faces=[];
      for(const[dx0,dy0]of[[1,0],[-1,0],[0,1],[0,-1]])
        if(codeAt(x+dx0,y+dy0)===1) faces.push([dx0,dy0]);
      /* conks need a wall: slide to the nearest cell that has one (the
         "dependable" spawn clusters rely on this), else become a floor family */
      if(kind==="conk"&&!faces.length){
        outer:
        for(let r=1;r<=3;r++)for(let oy=-r;oy<=r;oy++)for(let ox=-r;ox<=r;ox++){
          const nx=x+ox, ny=y+oy;
          if(!inB(nx,ny)||grid3[ny][nx]===1||grid3[ny][nx]===5||placedCells.has(K(nx,ny))) continue;
          for(const[dx0,dy0]of[[1,0],[-1,0],[0,1],[0,-1]])
            if(codeAt(nx+dx0,ny+dy0)===1){ x=nx; y=ny; faces.push([dx0,dy0]); }
          if(faces.length) break outer;
        }
        if(!faces.length) kind="shroom";
      }
      if(kind!=="conk"&&grid3[y][x]===3) return;   // nothing sprouts mid-stream
      const p=cellToWorld3(x,y);
      /* brood proximity first: the tint needs it */
      let region=-1, best=1e9;
      broods.forEach((b,i)=>{ const d=Math.hypot(x-b.cx,y-b.cy); if(d<best){best=d;region=i;} });
      const vk=clamp(1-best/5,0,1)*0.85;
      const T=TINTS[kind];
      const mix=(a,b)=>[lerp(a[0],b[0],vk),lerp(a[1],b[1],vk),lerp(a[2],b[2],vk)];
      const eTint=mix(T.e,VIOLET.e), poolCol=mix(T.pool,VIOLET.pool);
      const haloCol=new THREE.Color(T.halo).lerp(new THREE.Color(VIOLET.halo),vk);
      const g=new THREE.Group();
      /* Phong + the skin atlas: diffuse gives mushroom flesh under the
         lantern, emissiveMap gives gill-lines/rims/pores their own glow
         while lights.js drives the emissive COLOR (so shapes keep shading) */
      const glowMat=new THREE.MeshPhongMaterial({color:0xc9d2cf, map:FSKIN.map,
        emissive:0x081418, emissiveMap:FSKIN.emit, specular:0x0d1213, shininess:9,
        side:THREE.DoubleSide});           // the mycelium cords are open ribbons
      glowMat.onBeforeCompile=fungusCompile;
      glowMat.extensions={derivatives:true};   // WebGL1 has to ask for fwidth
      const parts=[];
      /* every fruiting body books the point its cords leave from: a root
         system that starts at the group's average position starts inside
         thin air between the mushrooms */
      const anchors=[];
      let ax=p.x, az=p.z, hh=0.55, fdx=0, fdy=0, faceRot=0, onWall=false;
      const fy0=floorYAt(p.x,p.z);
      if(kind==="conk"){
        const [dx,dy]=faces[Math.floor(srand()*faces.length)];
        fdx=dx; fdy=dy; onWall=true;
        const bx=p.x+dx*(E-0.10), bz=p.z+dy*(E-0.10);
        const fyc=floorYAt(bx,bz);
        /* the colony's size class: nothing smaller than 2× the old
           shelves, the rare ancient one a metre-plus across (heavily
           skewed — most sit 2-4×). The big ones ride HIGH on the face,
           above head height, like real bracket giants. */
        const sf=2+8*Math.pow(srand(),2.6);
        hh=fyc+rand(0.5+sf*0.22, Math.max(1.4+sf*0.22, Math.min(ceilH[y][x]-0.5, 1.6+sf*0.55)));
        faceRot = dx? (dx>0?-Math.PI/2:Math.PI/2) : (dy>0?Math.PI:0);
        ax=bx; az=bz;
        /* 1-2 shelf runs climbing the rock face, conks shrinking as they
           go — each shelf rides the wall's own relief so it stays socketed */
        const runs=1+(srand()<0.6?1:0);
        let maxRc=0, lowY=1e9;
        for(let rI=0;rI<runs;rI++){
          const off=(srand()-0.5)*1.7;                    // slide along the wall
          const cx2=bx+(dy!==0?off:0), cz2=bz+(dx!==0?off:0);
          let yy=Math.max(fyc+0.35,hh-rand(0.3,0.8));
          const n=sf>4? 2+Math.floor(srand()*2) : 3+Math.floor(srand()*3);
          for(let i=0;i<n;i++){
            if(yy>ceilYAt(cx2,cz2)-0.35) break;
            const rc=Math.min(1.15,rand(0.16,0.3)*sf*(1-0.4*i/n));
            maxRc=Math.max(maxRc,rc); lowY=Math.min(lowY,yy);
            const F=wallField(cx2,yy,cz2);
            const m=new THREE.Mesh(bracketGeo(rc));
            /* its back on the rock, the shelf out into the room */
            m.position.set(cx2+F.x+dx*0.10+(dy!==0?rand(-0.12,0.12):0),
                           yy,
                           cz2+F.z+dy*0.10+(dx!==0?rand(-0.12,0.12):0));
            m.rotation.set(rand(-0.12,0.04),faceRot+rand(-0.3,0.3),rand(-0.12,0.12));
            parts.push(m);
            /* cords leave from UNDER a shelf, where the bracket meets the
               rock — `off` is already this run's offset along the face,
               which is exactly the wall walker's u */
            anchors.push({u:off+rand(-0.10,0.10), y:yy-rc*0.30});
            yy+=rc*rand(0.9,1.6)+0.08;
          }
        }
        /* a low shelf big enough to walk into is solid */
        if(maxRc>0.5&&lowY<fyc+2.25)
          CAVE.obstacles.push({x:ax-dx*0.3, z:az-dy*0.3, r:Math.min(1.3,maxRc*0.8)});
        /* juveniles sprouting from the floor at the wall's foot */
        const nb=1+Math.floor(srand()*3);
        for(let i=0;i<nb;i++){
          const rc=rand(0.05,0.1);
          const jx=bx-dx*rand(0.25,0.7)+(dy!==0?rand(-0.5,0.5):0);
          const jz=bz-dy*rand(0.25,0.7)+(dx!==0?rand(-0.5,0.5):0);
          const m=new THREE.Mesh(toadstoolGeo(rc,rc*0.32,rand(0.05,0.14),rc*rand(0.6,1)));
          m.position.set(jx, floorYAt(jx,jz), jz);
          m.rotation.y=Math.random()*Math.PI*2;
          parts.push(m);
        }
      } else if(kind==="shroom"){
        /* a toadstool family: one or two elders ringed by juveniles */
        const nBig=1+(srand()<0.35?1:0), nSmall=3+Math.floor(srand()*4);
        for(let i=0;i<nBig+nSmall;i++){
          const big=i<nBig;
          const rc=big?rand(0.15,0.28):rand(0.05,0.12);
          const hs=big?rand(0.2,0.42):rand(0.07,0.18);
          const m=new THREE.Mesh(toadstoolGeo(rc,rc*rand(0.24,0.36),hs,rc*rand(0.38,0.85),big&&srand()<0.6));
          const a=Math.random()*Math.PI*2, rr=big?Math.random()*0.35:0.3+Math.random()*0.75;
          const mx=p.x+Math.cos(a)*rr, mz=p.z+Math.sin(a)*rr;
          m.position.set(mx,floorYAt(mx,mz),mz);
          m.rotation.set(rand(-0.09,0.09),Math.random()*Math.PI*2,rand(-0.09,0.09));
          parts.push(m);
          if(big||srand()<0.4) anchors.push({x:mx,z:mz});   // cords leave the stipe
        }
        hh=fy0+0.55;
      } else if(kind==="finger"){
        /* coral clumps: spindles leaning outward, tips alight */
        const clumps=2+(srand()<0.5?1:0);
        for(let c=0;c<clumps;c++){
          const a0=Math.random()*Math.PI*2, rr=c===0?Math.random()*0.3:0.45+Math.random()*0.7;
          const cx2=p.x+Math.cos(a0)*rr, cz2=p.z+Math.sin(a0)*rr;
          anchors.push({x:cx2,z:cz2});                      // one system per clump
          const n=5+Math.floor(Math.random()*5);
          for(let i=0;i<n;i++){
            const fa=Math.random()*Math.PI*2, fr=Math.random()*0.16;
            const mx=cx2+Math.cos(fa)*fr, mz=cz2+Math.sin(fa)*fr;
            const m=new THREE.Mesh(fingerGeo(rand(0.02,0.045),rand(0.14,0.42)));
            m.position.set(mx,floorYAt(mx,mz),mz);
            m.rotation.set(Math.sin(fa)*rand(0.05,0.35),0,-Math.cos(fa)*rand(0.05,0.35));
            parts.push(m);
          }
        }
        hh=fy0+0.4;
      } else {
        /* puffballs half-sunk in the grit */
        const n=5+Math.floor(srand()*5);
        for(let i=0;i<n;i++){
          const r=rand(0.05,0.15);
          const a=Math.random()*Math.PI*2, rr=Math.random()*0.85;
          const mx=p.x+Math.cos(a)*rr, mz=p.z+Math.sin(a)*rr;
          const m=new THREE.Mesh(puffGeo(r));
          m.position.set(mx, floorYAt(mx,mz)+r*0.72, mz);
          m.scale.y=0.85; m.rotation.y=Math.random()*Math.PI*2;
          parts.push(m);
          if(srand()<0.5) anchors.push({x:mx,z:mz});
        }
        hh=fy0+0.35;
      }
      /* the root system: branching cords leaving the fruiting bodies
         themselves and riding the displaced surface they grow over */
      {
        if(!anchors.length) anchors.push(onWall? {u:0,y:hh} : {x:ax,z:az});
        /* two or three SYSTEMS, each off a different mushroom — one per
           body would carpet the cell, and a colony's cords come off the
           big ones. Trunks are heavier than the old single cords were,
           because a trunk here is the thing that all the forks come out
           of; the tips end up finer than anything the old pass drew. */
        const pick=[];
        const want=Math.min(anchors.length, 2+Math.floor(srand()*2));
        while(pick.length<want){
          const a=anchors[Math.floor(srand()*anchors.length)];
          if(!pick.includes(a)) pick.push(a);
        }
        const sys=rhizoSystem({anchors:pick, onWall, fdx, fdy, ax, az,
                               w0:rand(0.026,0.040), budget:onWall?190:150});
        for(const pts of sys) parts.push(new THREE.Mesh(cordGeo(pts)));
      }
      g.add(mergeStatic(parts,glowMat));
      for(const m of parts) m.geometry.dispose();
      /* the glow on the ground: a small soft pool under floor colonies
         only — wall shelves rely on their own emissive faces + the bound
         pool light (no painted blobs on the rock anymore) */
      let haloMat=null;
      if(!onWall){
        haloMat=new THREE.MeshBasicMaterial({map:HALO_TEX, color:haloCol,
          transparent:true, opacity:0.16, blending:THREE.AdditiveBlending, depthWrite:false});
        const halo=new THREE.Mesh(new THREE.PlaneGeometry(rand(0.8,1.3),rand(0.8,1.3)),haloMat);
        halo.rotation.x=-Math.PI/2;
        halo.position.set(ax,floorYAt(ax,az)+0.05,az);
        g.add(halo);
      }
      scene.add(g);
      const rec=makeLightRecord(glowMat,glowMat,x,y,{x:ax,y:0,z:az},
        {warm:false, bright:bright, dimDen:0.5, flickery:Math.random()<0.35, fixY:hh});
      rec.cold=true; rec.buzz=false; rec.mul2=1;
      rec.tint=eTint; rec.poolCol=poolCol;
      rec.haloMat=haloMat;                       // may be null: wall colonies keep no decal
      rec.region = best<9? region : -1;
      lights.push(rec);
      placedCells.add(K(x,y));
    };
    for(let y=2;y<CH-2;y+=1)for(let x=2;x<CW-2;x+=1){
      const code=grid3[y][x];
      if(code===1||code===5||code===2) continue;
      const nearWater=streamNear(x,y);
      const inChamber=CAVE.chambers.some(c=>Math.hypot(x-c.cx,y-c.cy)<=c.r);
      let kind, pp;
      /* the map has ~2× the open cells now — per-cell odds come down so the
         colony count (and its light records) stays in the same band */
      if(code===3){ pp=0.07; kind="conk"; }                       // wall growth over the water
      else if(nearWater){ pp=0.20; kind=srand()<0.55?"finger":"shroom"; }
      else if(code===4){ pp=0.11; kind="puff"; }                  // scree fields
      else if(inChamber){ pp=0.15; kind=srand()<0.5?"conk":"shroom"; }
      else { pp=0.07; kind=srand()<0.65?"conk":"puff"; }          // tunnels
      if(srand()<pp) tryFungus(x,y, nearWater? rand(0.85,1):rand(0.6,0.9), kind);
    }
    /* the spawn is never pitch black: one dependable colony over the wreck
       of a stair, and a toadstool family beside it */
    tryFungus(spawnC.cx,spawnC.cy+0,1,"conk");
    tryFungus(spawnC.cx-1,spawnC.cy,0.95,"shroom");
    /* every colony sheds spores (cavefx.js) */
    initSpores(lights.filter(L=>L.cold).map(L=>({x:L.world.x, y:L.fixY, z:L.world.z,
      tint:L.poolCol, rec:L, big:L.bright})));
  }
  /* ---- loose stone over every floor: pebbles, scree, breakdown ---- */
  {
    const st=scatterStones(scene,rockMat,{CW,CH,CELL,codeAt,cellToWorld3,worldToCell3,floorYAt,clearOf});
    for(const o of st.obstacles) CAVE.obstacles.push(o);
    CAVE.stones=st.meshes;
  }
  /* ---- rubble piles over the sealed tunnels (and the fissure choke) ---- */
  /* a sealed tunnel is a chain of heaps; its talus keeps you off it */
  const makePile=(cells)=>cells.map(c=>{
    const h=rubbleHeap(c.x!==undefined?c.x:c.cx, c.y!==undefined?c.y:c.cy);
    for(const o of h.userData.obs) CAVE.obstacles.push(o);
    return h;
  });
  initRockDust();
  for(const ev of CAVE.events) ev.pile=makePile(ev.openCells);
  const chokePile=makePile([CAVE.fissureChoke]);
  /* ---- the fissure: a chimney of cold air behind the choke ---- */
  {
    const pc=cellToWorld3(CAVE.fissurePocket.cx,CAVE.fissurePocket.cy);
    const R=2.0, RISE=4.4, STEPS=16, N=58;
    const stair={a0:Math.PI/2, dir:1, rc:R-0.58, rise:RISE, steps:STEPS, n:N};
    const g=new THREE.Group(); g.visible=false;
    const TOP=18;
    /* pale stone where the daylight reaches it (a shade below zero lifts it), dusk at the foot */
    const day=y=>{ const k=clamp((y-5)/12.5,0,1); return lerp(0.2,-0.3,k*k); };
    /* the bore is the cave's own rock, seen from inside and knocked out of
       round. Above the last ledge it draws in to a ragged hole off to one
       side: what is up there is the open, not a lid */
    const LIP={x:-0.42, z:0.30};
    {
      const geo=new THREE.CylinderGeometry(R+0.05,R+0.3,TOP+2,40,26,true), P=geo.attributes.position, U=plainUV(geo).attributes.uv;
      for(let i=0;i<P.count;i++){
        const x=P.getX(i), y=P.getY(i), z=P.getZ(i), a=Math.atan2(z,x), h=y+TOP/2-1;
        let k=1+0.07*Math.sin(a*3+y*0.7)+0.05*Math.sin(a*5-y*1.3+1.1)+0.03*Math.sin(a*9+y*2.1);
        const w=clamp((h-10.4)/1.6,0,1); k+=0.75*w*w*(3-2*w);   // it widens past where you climb to: the last shot drifts out over the stair
        const c=clamp((h-13.6)/4.4,0,1), n=c*c*(3-2*c);
        k=lerp(k,0.46+0.12*Math.sin(a*2+0.8)+0.07*Math.sin(a*3+2.4)+0.05*Math.sin(a*5+h*1.3)+0.05*(hash(Math.round(a*6.4)*3.1+Math.round(h*2)*1.7)-0.5),n);
        P.setXYZ(i,x*k+LIP.x*n,y,z*k+LIP.z*n);
        U.setXY(i,day(h)-0.7*n,0);
      }
      geo.computeVertexNormals();
      const bore=new THREE.Mesh(geo,rockInMat);
      bore.position.set(pc.x,TOP/2-1,pc.z); bore.renderOrder=-1; g.add(bore);   // ledges, then the bore, then the cave it hides
    }
    /* the ledges: broken shelves of the bore's own rock, thick where they leave
       the wall and thin at the lip. Each spans exactly the sector caveGroundY
       calls its step, at that step's height (0.02 + i·rise/steps) */
    {
      const acc=new QuadAcc(), SA=Math.PI*2/STEPS, NA=4, NR=4;
      for(let i=0;i<N;i++){
        const j0=rand(-0.05,0.05), j1=rand(-0.08,0.08), j2=rand(-0.04,0.04);
        const ty=0.02+i*(RISE/STEPS), rOut=ty<5? 2.3 : 2.7+1.4*clamp((ty-9.6)/1.6,0,1), top=[], bot=[];
        for(let u=0;u<=NA;u++){
          const e=Math.abs(u/NA*2-1), n=hash(i*7.31+u*2.17), a=stair.a0+(i+u/NA)*SA+(u===NA? 0.05:0)+(u===0? 0.03*n:0);
          const rIn=0.94+0.20*n+0.14*e*e+j0*1.6;
          top[u]=[]; bot[u]=[];
          for(let v=0;v<=NR;v++){
            const t=v/NR, r=lerp(rIn,rOut,t), m=hash(i*3.77+u*5.13+v*9.41)-0.5;
            const x=pc.x+Math.cos(a)*r, z=pc.z+Math.sin(a)*r;
            top[u][v]=[x,ty-(v===0? 0.035+0.02*n : 0.012*Math.abs(m)*2),z];
            const rb=r+(v===0? 0.07+0.05*n : 0);
            bot[u][v]=[pc.x+Math.cos(a+m*0.05)*rb,ty-0.13-j2-(0.40+j1)*Math.pow(t,1.4)*(1-0.35*e)-0.09*(m+0.5),pc.z+Math.sin(a+m*0.05)*rb];
          }
        }
        const d=day(ty), T=[d,0.12], L=[d+0.12,0], S=[Math.min(0.55,d+0.42),0];
        const q=(A,B,C,D,w,k0,k1)=>{ acc.triF(A,B,C,[k0,k0,k1],w); acc.triF(A,C,D,[k0,k1,k1],w); };
        for(let u=0;u<NA;u++){
          const am=stair.a0+(i+(u+0.5)/NA)*SA;
          for(let v=0;v<NR;v++){
            q(top[u][v],top[u+1][v],top[u+1][v+1],top[u][v+1],[0,1,0],T,T);
            q(bot[u][v],bot[u+1][v],bot[u+1][v+1],bot[u][v+1],[-Math.cos(am)*0.4,-1,-Math.sin(am)*0.4],S,S);
          }
          q(top[u][0],top[u+1][0],bot[u+1][0],bot[u][0],[-Math.cos(am),0,-Math.sin(am)],T,L);
        }
        for(const[u,s]of[[0,-1],[NA,1]]){
          const a=stair.a0+(i+u/NA)*SA, w=[-Math.sin(a)*s,0,Math.cos(a)*s];
          for(let v=0;v<NR;v++) q(top[u][v],top[u][v+1],bot[u][v+1],bot[u][v],w,T,S);
        }
      }
      const m=acc.mesh(rockMat); smoothShade(m.geometry,0.72); m.renderOrder=-2; g.add(m);
    }
    /* daylight, or something like it: a pale hole, its glare in the damp air,
       a leaning shaft that has no edge to see, and where that shaft lands */
    const sky=new THREE.Mesh(new THREE.CircleGeometry(R+0.1,20),
      new THREE.MeshBasicMaterial({color:0xd3e4ea}));
    sky.rotation.x=Math.PI/2; sky.position.set(pc.x,TOP-0.1,pc.z); g.add(sky);
    const hazes=[];
    {
      const m=new THREE.SpriteMaterial({map:HALO_TEX, color:0xb4cad2, transparent:true, opacity:0,
        blending:THREE.AdditiveBlending, depthWrite:false});
      const s=new THREE.Sprite(m); s.position.set(pc.x+LIP.x*0.7,TOP-2.6,pc.z+LIP.z*0.7); s.scale.setScalar(4.2);
      g.add(s); hazes.push({mat:m,baseOp:0.45});
      const f=new THREE.MeshBasicMaterial({map:HALO_TEX, color:0x9fbac4, transparent:true, opacity:0,
        blending:THREE.AdditiveBlending, depthWrite:false});
      const pool=new THREE.Mesh(new THREE.PlaneGeometry(2.8,2.6),f);
      pool.rotation.x=-Math.PI/2; pool.position.set(pc.x+0.45,floorYAt(pc.x,pc.z)+0.03,pc.z-0.35);   // clear of the first ledges
      g.add(pool); hazes.push({mat:f,baseOp:0.32});
    }
    {
      const geo=new THREE.CylinderGeometry(0.5,1.05,1,28,10,true), P=geo.attributes.position;
      for(let i=0;i<P.count;i++){
        const t=P.getY(i)+0.5;                       // 0 on the floor, 1 at the hole
        P.setXYZ(i,P.getX(i)+lerp(0.45,LIP.x,t),t*(TOP-0.3),P.getZ(i)+lerp(-0.35,LIP.z,t));
      }
      /* brightest through the middle and gone at its outline: a cylinder at
         one opacity shows you the cylinder */
      const m=new THREE.ShaderMaterial({uniforms:{uO:{value:0}, uC:{value:new THREE.Color(0xa9c3cc)}},
        vertexShader:"varying vec3 vN; varying vec3 vP; varying vec2 vU; void main(){ vN=normalMatrix*normal; vec4 p=modelViewMatrix*vec4(position,1.0); vP=p.xyz; vU=uv; gl_Position=projectionMatrix*p; }",
        fragmentShader:`uniform float uO; uniform vec3 uC; varying vec3 vN; varying vec3 vP; varying vec2 vU;
void main(){
  float f=abs(dot(normalize(vN),normalize(vP)));
  float ray=0.72+0.28*sin(vU.x*37.7+1.0)*sin(vU.x*62.83+2.0);
  float a=f*f*ray*(0.42+0.58*vU.y*vU.y)*smoothstep(0.0,0.06,vU.y)*smoothstep(0.4,2.0,-vP.z);
  gl_FragColor=vec4(uC,a*uO);
}`,
        transparent:true, blending:THREE.AdditiveBlending, depthWrite:false, side:THREE.DoubleSide});
      const shaft=new THREE.Mesh(geo,m); shaft.position.set(pc.x,0.02,pc.z); g.add(shaft);
      hazes.push({mat:m,baseOp:0.62});
    }
    initShaftMotes(pc.x,pc.z,R*0.62,TOP-2);
    scene.add(g);
    /* its lights live in the scene from build, dark — the reveal must never
       change the light count (the v2.6 shader-recompile lesson) */
    const fLights=[];
    [[16.5,1.3,16],[9,0.7,12],[3,0.5,10]].forEach(([y,I,dist])=>{
      const l=new THREE.PointLight(0xcfe2ea,0,dist,1.6);
      l.position.set(pc.x,y,pc.z); scene.add(l);
      fLights.push({l,I});
    });
    CAVE.fissure={x:pc.x, z:pc.z, r:R, stair, group:g, lights:fLights, hazes,
                  choke:chokePile, open:false};
  }
  /* ---- clutch fire lights: parked dark from the first frame ---- */
  for(const b of CAVE.broods){
    const l=new THREE.PointLight(0xff8c3a,0,11,1.7);
    l.position.set(b.center.x,1.2,b.center.z); scene.add(l);
    b.fireLight=l;
  }
  /* ---- the arrival: the library's shaft, seen from the wrong end ----
     The bore you rode down comes THROUGH the vault: a stone throat ringed
     in flowstone, and the same stair — same treads, same pitch, the same
     helix you descended — winding up into a haze that swallows it (the
     library is a long way up). Its lowest flight collapsed under ages of
     silk: the way back reads, and refuses. */
  {
    const M=CAVE.stairMouth, sx=M.x, sz=M.z, yL=M.lip;
    const RISE=STAIR.RISE, STEPS=STAIR.STEPS, stepA=Math.PI*2/STEPS, COURSE=RISE/STEPS;
    const yTop=yL+12.6, yBreak=3.3, treadAt=i=>({y:yBreak+0.12+i*COURSE, th:Math.PI/2+(yTop-yBreak-i*COURSE)/RISE*Math.PI*2-stepA/2});
    const at=(a,r,y)=>[sx+Math.cos(a)*r,y,sz+Math.sin(a)*r];
    /* the flowstone collar: calcite run down over the broken end of the bore
       and rolled under it, so the masonry goes up INTO rock. The outer skirt
       is carried past the surrounding ceiling — no seam can show from below. */
    {
      const SEG=72, acc=new QuadAcc(), wob=(a,k)=>Math.sin(a*3+k)*0.5+Math.sin(a*7+k*2.3)*0.32+Math.sin(a*13+k*4.1)*0.18+Math.sin(a*23+k*7.7)*0.1;
      /* it has only grown over part of the ring: elsewhere it stops behind the
         stones and their broken foot hangs bare */
      const cover=a=>clamp(0.55+0.62*Math.sin(a*2+0.6)+0.5*Math.sin(a*3+4.1)+0.2*wob(a,3),0,1);
      const hang=a=>0.12+0.1*wob(a,1.3)+0.24*Math.pow(Math.max(0,wob(a,5.1)),2);     // how far the lip has run down
      const prof=[[2.92,()=>0.42],[2.72,()=>0.16],[2.64,a=>-hang(a)*0.55],[2.72,a=>-hang(a)],[2.94,a=>-hang(a)*0.72],[3.35,()=>0.05]]
        .map(([r,h],k)=>[a=>{ const c=cover(a); return lerp(3.10+k*0.03,r,c); },a=>lerp(0.42-0.05*k,h(a),cover(a))]);
      const cols=[];
      for(let s=0;s<=SEG;s++){
        const th=(s%SEG)/SEG*Math.PI*2, col=[];
        prof.forEach(([r,h],k)=>{ const rr=r(th)+0.05*wob(th,k*0.6+2)*(k?1:0); col.push([sx+Math.cos(th)*rr,yL+h(th),sz+Math.sin(th)*rr]); });
        for(const [r,k] of[[4.1,0.5],[5.05,1]]){ const rr=r+0.09*wob(th,r), px=sx+Math.cos(th)*rr, pz=sz+Math.sin(th)*rr;
          col.push([px,lerp(yL+0.12*wob(th,3.3),ceilYAt(px,pz)+0.5,k),pz]); }
        cols.push(col);
      }
      for(let s=0;s<SEG;s++)for(let r=0;r<cols[0].length-1;r++){
        const a=cols[s][r], b=cols[s+1][r], c=cols[s+1][r+1], d=cols[s][r+1], z=[0,0];
        acc.tri(a,b,c,[z,z,z]); acc.tri(a,c,d,[z,z,z]);
      }
      const collar=acc.mesh(curtainMat); plainUV(collar.geometry); smoothShade(collar.geometry,0.3);
      scene.add(collar);                         // DoubleSide calcite, like the drapery
    }
    /* the bore: it is the library's shaft, so it is laid in the library
       shaft's own stone, a course to a tread, block by block where the
       lantern reaches and as plain rings above. It darkens as it climbs into
       the library's dark, not the cave's. */
    const DARK=0x060d13, y0=yL-1.0, y1=yL+9.5;
    const k0=Math.ceil((yL-0.1-yBreak-0.12)/COURSE), foot=yBreak+0.12+k0*COURSE;
    {
      const wall=new ShaftAcc(), t0=treadAt(0);
      courseWall(wall,{x:sx,z:sz,y0:foot,courses:Math.ceil((yL+13.6-foot)/COURSE),R:2.83,seed:5,
        shade:stairShade(t0.th,t0.y,yTop,t0.y-0.01), plain:k=>k>7, open:k=>k<3, outer:true,
        skip:(k,a)=>k<2&&Math.sin(a*3+1)+Math.sin(a*7+4)*0.7>0.55+k*0.6});
      /* the lid: up there the haze has already taken it all the way to DARK */
      const lid=[0,1,2,3,4,5].map(i=>{ const p=at(i/6*Math.PI*2,3.3,yL+13.4); return wall.vert(p[0],p[1],p[2],0,-1,0,0,0,[0,0,0]); });
      for(let i=1;i<5;i++) wall.tri(lid[0],lid[i],lid[i+1]);
      scene.add(wall.mesh(shaftMaterial({map:texShaftMasonry, bumpMap:texShaftMasonryBump, bumpScale:0.03, color:0x8e8a84,
        emissive:0x04060a, specular:0x14181c, shininess:12},DARK,y0,y1,1)));
      /* one cold breath in the throat so the collar and the silk lid read */
      const l=new THREE.PointLight(0x6e94a6,0.5,9,1.7);
      l.position.set(sx,yL+1.4,sz); scene.add(l);
    }
    /* the stair: the library's own treads and rail (library.js builds
       both), on its numbers — phase locked to height so the helix runs
       unbroken from the haze down to the break. The treads are pivoted at
       the wall, so the sagging ones hang from it rather than from the air. */
    {
      const stepMat=shaftMaterial({map:texCaveRock, bumpScale:0.05, color:0xb4b2ac, emissive:0x020508, specular:0x0c1016, shininess:8},DARK,y0,y1,1);
      const railMat=shaftMaterial({map:texCaveRock, bumpScale:0.006, color:0x7c7068, specular:0x3a3836, shininess:30},DARK,y0,y1,1);
      const steps=new ShaftAcc(), rail=[], X=new THREE.Matrix4(), E=new THREE.Euler(), Q=new THREE.Quaternion(), P=new THREE.Vector3(), S=new THREE.Vector3();
      let seed=11; const dice=()=>hash(seed+=1.37);
      /* a length of tread snapped off square to nothing: its outline runs out
         from the wall to a ragged break */
      const stub=(from,to,f1,jag)=>{ const o=[], n=4; for(let k=0;k<=n;k++){ const f=f1*k/n, r=to+(dice()-0.5)*jag; o.push([Math.cos(f)*r,Math.sin(f)*r]); }
        for(let k=n;k>=0;k-=2){ const f=f1*k/n; o.push([Math.cos(f)*from,Math.sin(f)*from]); } return o; };
      const rock=(p,q)=>Math.abs(q[1])>Math.hypot(q[0],q[2])? [p[0]*0.5,p[2]*0.5] : [(p[0]+p[2])*0.5,p[1]*0.5];
      const n=Math.ceil((yTop-yBreak)/COURSE);
      for(let i=0;i<n;i++){
        const {th,y}=treadAt(i), sag=i<3;
        E.set(0,-th,0,"XYZ"); P.set(sx,y,sz); S.set(1,1,1);
        if(sag){                       // the break: the last treads sag toward the fall
          P.y-=(3-i)*0.08;
          E.order="YXZ"; E.z=(Math.random()-0.5)*0.12; E.x=(Math.random()-0.5)*0.1;
        } else rail.push({th,y});
        X.compose(P,Q.setFromEuler(E),S);
        if(i===0){ X.multiply(new THREE.Matrix4().makeTranslation(0,-STAIR.T/2,0)); steps.prism(stub(STAIR.OUT,2.25,stepA*0.95,0.5),STAIR.T,X,dice,rock,[0.95,0.94,0.92],[0.7,0.69,0.68]); }
        else steps.geo(stairTreadGeo(i>14? -1 : i%4),X);
      }
      /* the fallen flight, where it landed: treads snapped in two, half sunk
         in the silt, and stones out of the bore's own foot among them */
      for(let i=0;i<8;i++){
        const a=Math.random()*Math.PI*2, rr=rand(0.3,1.8);
        const bx=sx+Math.cos(a)*rr, bz=sz+Math.sin(a)*rr;
        const s=rand(0.45,0.8), fy=floorYAt(bx,bz);
        const y=rand(0.0,0.1); E.order="XYZ"; E.set(rand(-0.4,0.4),Math.random()*Math.PI*2,rand(-0.5,0.5));
        const inner=i%2===0, r0=inner? STAIR.IN : 2.15, r1=inner? 2.2 : STAIR.OUT, cm=(r0+r1)/2;
        const o=inner? stub(r0,r1,stepA*0.96,0.4) : stub(r1,r0,stepA*0.96,0.4);
        const k=0.75+s*0.3; for(const p of o){ p[0]=(p[0]-cm*Math.cos(stepA/2))*k; p[1]=(p[1]-cm*Math.sin(stepA/2))*k; }
        P.set(bx,fy+y+0.02,bz); X.compose(P,Q.setFromEuler(E),S.set(1,1,1));
        steps.prism(o,STAIR.T*0.85,X,dice,rock,[1.05,1.02,0.98],[0.72,0.7,0.68]);
      }
      for(let i=0;i<11;i++){
        const a=dice()*Math.PI*2, rr=0.4+1.45*dice(), w=0.07+0.17*dice(), bx=sx+Math.cos(a)*rr, bz=sz+Math.sin(a)*rr, h=w*(0.7+0.5*dice());
        E.set((dice()-0.5)*0.7,dice()*6,(dice()-0.5)*0.7); P.set(bx,floorYAt(bx,bz)+h*0.22,bz);
        steps.prism([[-w,-w*0.6],[w*0.9,-w*0.65],[w,w*0.55],[-w*0.85,w*0.6]],h,X.compose(P,Q.setFromEuler(E),S),dice,rock,[1.0,0.98,0.94],[0.72,0.7,0.67]);
      }
      scene.add(steps.mesh(stepMat));
      for(const r of stairRailMeshes(sx,sz,rail,railMat)) scene.add(r);
    }
    /* (the silk sealing this mouth is built with the web pass above;
       the debris obstacle was pushed with the mouth, before placement) */
  }
  /* ---- the corpse, the lantern, the journal ----
     Beside the dead stair, and it announces itself: the dropped lantern
     still holds a dying ember — a faint warm breath in all the fungus
     blue — with the journal lying open where it slid. */
  {
    const p=CAVE.corpseP;
    const body=makeCorpse();
    body.position.set(p.x+0.4,floorYAt(p.x+0.4,p.z),p.z);
    body.rotation.y=rand(3.2,3.9);                 // the lantern and the journal lie clear of the limbs only this way round
    scene.add(body);
    /* the same lantern you will carry (viewmodel.js), knocked over on its
       side where it was dropped, its mantle still holding an ember */
    const LM=makeLanternModel(), lant=LM.group;
    lant.position.set(p.x-0.55,floorYAt(p.x-0.55,p.z+0.3)+0.11,p.z+0.3);
    lant.rotation.order="YXZ"; lant.rotation.y=rand(0,7); lant.rotation.z=1.5;
    lant.scale.setScalar(1.2);
    lant.userData.animated=true;
    scene.add(lant);
    /* the journal, fallen open beside it */
    const jr=makeJournal();
    const jx=p.x-0.15, jz=p.z+0.75;
    jr.position.set(jx,floorYAt(jx,jz),jz);
    jr.rotation.y=rand(0,7); jr.rotation.z=0.05;
    scene.add(jr);
    /* the ember's light — warm, small, breathing (updateCave flickers it);
       killed (not removed: light count) when the lantern is taken */
    const glowL=new THREE.PointLight(0xffb46a,0.8,7,1.7);
    glowL.position.set(lant.position.x,lant.position.y+0.35,lant.position.z);
    scene.add(glowL);
    CAVE.corpse={body,lant,journal:jr,glowL,LM};
    addInteractable({kind:"corpse", mesh:lant, journal:jr, glowL,
      label:()=>"TAKE LANTERN", taken:false});
  }
  /* ---- the clutches (clutch.js) ---- */
  initClutchFire();
  CAVE.broods.forEach((b,i)=>{
    const cl=makeClutch({halo:HALO_TEX, strandMat:webStrandMat, strandMesh,
      floorAt:floorYAt}, b.center.x, b.center.z);
    cl.position.set(b.center.x,0,b.center.z);
    cl.rotation.y=srand()*Math.PI*2;
    cl.userData.animated=true;                     // the eggs breathe
    scene.add(cl);
    b.clutch=cl; b.burned=false;
    /* (the keep-out circle for this spot was reserved before the dripstone
       and web passes, up with the stair mouth and the corpse) */
    addInteractable({kind:"clutch", mesh:cl, idx:i, taken:false,
      label:()=> STATE.hasLantern? "HOLD TO BURN THE EGGS" : "YOU NEED A FLAME TO BURN THESE"});
  });
  /* freeze all the static matrices, then pre-warm every shader (the hidden
     fissure included) while the level is still behind the intro's black */
  bakeFlush();                            // the stone paints itself: its programs have been compiling since the build began
  freezeStaticScene();
  initViewmodel();
  CAVE.fissure.group.visible=true;
  renderer.compile(scene,camera);
  CAVE.fissure.group.visible=false;
}

/* ---------------- the burns ---------------- */
export function igniteClutch(it){
  const b=CAVE.broods[it.idx];
  if(!b||b.burned) return;
  b.burned=true; it.taken=true;
  STATE.clutchesLit++;
  sfxIgnite();
  /* the eggs die: ember out over a few seconds (updateCave animates) */
  b.burnT=0;
  /* fire — the one light the brood will not cross */
  const handle=startClutchFire();
  CAVE.fires.push({x:b.center.x, z:b.center.z, T:75, light:b.fireLight, handle, idx:it.idx});
  /* the level answers */
  STATE.frenzyT=rand(60,90);
  CAVE.lastBurn={x:b.center.x, z:b.center.z, idx:it.idx, at:STATE.time};
  CAVE.regionDim[it.idx]=0.30;                    // the local glow dies with the heat
  rockfall(STATE.clutchesLit-1);
  if(STATE.clutchesLit>=4) openFissure();
  renderObjectives();
}
/* ---------------- breakdown: a tunnel full of fallen roof ----------------
   It was a box the size of the cell with a few smooth spheres round its foot.
   A collapse is a HEAP: the cell packed to the vault with rough rock (a
   subdivided block, knocked about by the same position-keyed noise the
   stones use, so its edges never open), a talus of broken blocks spilling
   out of every open side of it, and a spread of rubble on the floor beyond.
   The heap and the talus are one group, hidden when a burn reopens the way;
   the floor rubble stays, because a collapse that clears itself away without
   a trace is a door. */
let RUB=null;
function rubbleShapes(){
  if(RUB) return RUB;
  RUB=[0,1,2,3].map(()=>markShared(stoneGeo({detail:1, cuts:5, facets:7, round:0.05, squash:0.8})));
  return RUB;
}
function rubbleHeap(cx,cy){
  const S=rubbleShapes();
  const p=cellToWorld3(cx,cy), E=CELL/2;
  let top=-1e9;
  for(let j=0;j<=4;j++)for(let i=0;i<=4;i++) top=Math.max(top,ceilYAt(p.x-E+i*E/2,p.z-E+j*E/2));
  top+=0.6;
  const heap=new THREE.Group(), floor=[];
  /* the core: wall to wall across the rock sides, knobbled on every face */
  const H=top+0.4, W=CELL*1.06;
  const geo=new THREE.BoxGeometry(W,H,W,7,9,7);
  { const P=geo.attributes.position, sd=Math.random()*9;
    for(let i=0;i<P.count;i++){
      const x=P.getX(i), y=P.getY(i), z=P.getZ(i);
      const wx=x+p.x, wy=y+H/2-0.4, wz=z+p.z;
      const n=Math.sin(wx*1.1+wy*0.9+sd)*Math.cos(wz*1.3-wy*0.7+sd)*0.26
             +Math.sin(wx*2.3+wy*1.7+sd)*Math.cos(wz*2.1-wy*1.3+sd)*0.16
             +Math.sin(wx*5.1-wz*4.3+wy*3.7+sd*2)*0.07;
      const k=1+n/(W/2);
      P.setXYZ(i,x*k,y+(y>0? n*0.3:0),z*k);
    }
    geo.computeVertexNormals(); }
  const core=new THREE.Mesh(plainUV(geo),rockMat);
  core.position.set(p.x,H/2-0.4,p.z); heap.add(core);
  /* the talus: blocks piled against every open face, densest and highest at it */
  const blocks=[], obs=[], faces=[];
  const put=(arr,x,z,y,s)=>{ const m=new THREE.Mesh(S[Math.floor(Math.random()*S.length)]);
    m.position.set(x,y,z); m.scale.set(s*rand(0.8,1.3),s,s*rand(0.8,1.3));
    m.rotation.set(rand(-0.6,0.6),Math.random()*7,rand(-0.6,0.6)); arr.push(m); };
  for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
    const n=codeAt(cx+dx,cy+dy);
    if(n===1||n===7||n===5) continue;
    faces.push([dx,dy]);
    const ax=dy!==0? 1:0, az=dx!==0? 1:0;             // along the face
    const face=(d,along)=>[p.x+dx*(E+d)+ax*along, p.z+dy*(E+d)+az*along];
    const hgt=top-0.6-floorYAt(p.x+dx*E,p.z+dy*E);
    /* the slope itself: a ramp of rock from well up the heap's face down to
       the floor, knobbled, so what shows between the blocks is more rubble */
    /* where the side is open the heap falls away there too: cut square, the
       ramp was a sheet standing on its edge */
    const openAt=s=>{ const c=codeAt(cx+dx+(dy!==0?s:0),cy+dy+(dx!==0?s:0)); return c!==1&&c!==7; };
    const oN=openAt(-1), oP=openAt(1);
    const edge=al=>{ const u=Math.abs(al)/(E*1.05); return (al<0? oN:oP)? 1-Math.pow(u,3) : 1; };
    const RUN=2.0, sl=d=>hgt*rand(0.40,0.46)*Math.pow(Math.max(0,1-d/RUN),1.35);
    const slope=d=>hgt*0.43*Math.pow(Math.max(0,1-d/RUN),1.35);
    {
      const NA=18, ND=13, pos=[], idx=[], uv=[], sd=Math.random()*9;
      for(let i=0;i<=NA;i++)for(let j=0;j<=ND;j++){
        const along=-E*1.05+i/NA*E*2.1, d=-0.3+j/ND*(RUN+0.3);
        const [bx,bz]=face(d,along);
        const cl=vnoise3(bx*2.6+sd,1.5,bz*2.6), nz=0.55*Math.abs(cl)+0.32*vnoise3(bx*6.1,sd,bz*6.1);
        pos.push(bx, floorYAt(bx,bz)-0.05+(slope(Math.max(0,d))+nz*(1-j/ND))*edge(along), bz);
        /* what shows between the blocks is dirt in their shade, darkest in the hollows */
        uv.push(clamp(0.5-nz*0.9,0.12,0.6),clamp(0.55-cl,0.15,0.75));
      }
      for(let i=0;i<NA;i++)for(let j=0;j<ND;j++){ const q=i*(ND+1)+j, r=q+ND+1; idx.push(q,q+1,r, r,q+1,r+1); }
      const rg=new THREE.BufferGeometry();
      rg.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
      rg.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
      rg.setIndex(idx); rg.computeVertexNormals();
      if(rg.attributes.normal.getY(0)<0){ for(let k=0;k<idx.length;k+=3){ const t=idx[k+1]; idx[k+1]=idx[k+2]; idx[k+2]=t; } rg.setIndex(idx); rg.computeVertexNormals(); }
      heap.add(new THREE.Mesh(rg,rockMat));
    }
    /* and the blocks lying ON it, the big ones rolled furthest */
    for(let i=0;i<44;i++){
      const d=Math.pow(Math.random(),1.3)*RUN*1.05, along=rand(-E,E);
      const [bx,bz]=face(d,along);
      const s=rand(0.14,0.42)*(0.7+0.5*d/RUN);
      put(blocks,bx,bz,floorYAt(bx,bz)+sl(d)*edge(along)+s*0.25,s);
    }
    for(let i=0;i<14;i++){                             // the spread beyond it
      const d=rand(0.8,2.8), along=rand(-E,E);
      const [bx,bz]=face(d,along), s=rand(0.07,0.22);
      put(floor,bx,bz,floorYAt(bx,bz)+s*0.2,s);
    }
    for(const along of[-E*0.55,0,E*0.55]){ const [ox,oz]=face(0.55,along); obs.push({x:ox,z:oz,r:0.62}); }
  }
  if(blocks.length){ heap.add(mergeStatic(blocks,rockMat)); }
  const g=new THREE.Group(); g.add(heap);
  if(floor.length) g.add(mergeStatic(floor,rockMat));
  g.userData={heap, obs, faces, x:p.x, z:p.z, top};
  scene.add(g);
  return g;
}
/* clear a heap away: the rubble on the floor stays, and its dust rolls out */
function clearHeap(g){
  if(!g) return;
  g.userData.heap.visible=false;
  for(const o of g.userData.obs){ const i=CAVE.obstacles.indexOf(o); if(i>=0) CAVE.obstacles.splice(i,1); }
  puffRockDust(g.userData.x,g.userData.z,g.userData.top,g.userData.faces);
}
/* each burn reshapes the maze: one sealed tunnel opens; one open corridor
   closes — but never one that would cut the player off from what's left */
function rockfall(evIdx){
  CAVE.shakeT=1.6;
  sfxRockfall();
  const ev=CAVE.events[evIdx];
  if(ev){
    for(const c of ev.openCells) grid3[c.y][c.x]=0;
    if(ev.pile) for(const h of ev.pile) clearHeap(h);
  }
  /* choose a corridor to bring down */
  const protect=new Set();
  const mark=(cx,cy,r)=>{ for(let y=cy-r;y<=cy+r;y++)for(let x=cx-r;x<=cx+r;x++) protect.add(K(x,y)); };
  for(const b of CAVE.broods) if(!b.burned) mark(b.cx,b.cy,2);
  mark(CAVE.entrance.cx,CAVE.entrance.cy,2);
  mark(CAVE.approachC.cx,CAVE.approachC.cy,2);    // the fissure approach…
  for(const b of CAVE.bridgeC) mark(b.cx,b.cy,1); // …and the bridge
  const pc=worldToCell3(STATE.pos.x,STATE.pos.z);
  mark(pc.cx,pc.cy,2);
  const cands=[];
  for(let y=2;y<CH-2;y++)for(let x=2;x<CW-2;x++){
    if(grid3[y][x]!==0||protect.has(K(x,y))) continue;
    const open=[[1,0],[-1,0],[0,1],[0,-1]].filter(([dx,dy])=>!crouchBlocked(x+dx,y+dy));
    if(open.length!==2) continue;                 // a true corridor cell
    const p=cellToWorld3(x,y);
    if(Math.hypot(p.x-STATE.pos.x,p.z-STATE.pos.z)<10) continue;
    cands.push({x,y});
  }
  for(let i=cands.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1)); [cands[i],cands[j]]=[cands[j],cands[i]];
  }
  const targets=[
    {cx:CAVE.entrance.cx, cy:CAVE.entrance.cy},
    CAVE.approachC,
    ...CAVE.broods.filter(b=>!b.burned).map(b=>({cx:b.cx,cy:b.cy})),
  ];
  for(const c of cands){
    grid3[c.y][c.x]=1;                            // tentatively down
    const seen=flood(pc.cx,pc.cy,crouchBlocked);
    const ok=targets.every(t=>seen.has(K(t.cx,t.cy)));
    if(!ok){ grid3[c.y][c.x]=0; continue; }
    /* it holds: raise the rubble */
    const pile=makeRubbleAt(c.x,c.y);
    if(ev) ev.closed={cells:[c], mesh:pile};
    break;
  }
  /* reach caches shift with the ground */
  const seen=flood(pc.cx,pc.cy,crouchBlocked);
  CAVE.reach=seen;
  CAVE.reachList=[...seen].map(k=>({cx:k%CW,cy:(k/CW)|0})).filter(c=>grid3[c.cy][c.cx]!==5);
  const mSeen=flood(CAVE.chambers[1].cx,CAVE.chambers[1].cy,isBlockedSpider3);
  if(mSeen.size>10) CAVE.mReachList=[...mSeen].map(k=>({cx:k%CW,cy:(k/CW)|0}));
}
/* a corridor brought down mid-level: the heap, and the dust it throws out */
function makeRubbleAt(cx,cy){
  const g=rubbleHeap(cx,cy);
  for(const o of g.userData.obs) CAVE.obstacles.push(o);   // it falls ≥10m from you, never on you
  puffRockDust(g.userData.x,g.userData.z,g.userData.top,g.userData.faces);
  return g;
}
function openFissure(){
  const f=CAVE.fissure;
  if(!f||f.open) return;
  f.open=true;
  grid3[CAVE.fissureChoke.cy][CAVE.fissureChoke.cx]=0;
  for(const h of f.choke) clearHeap(h);
  f.group.visible=true;
  f.revealT=0;
  /* the last thing this level has to tell you is WHERE, and 188m of cave is
     too much to sweep on a hunch: the draught it opened is the objectives
     log's one legitimate pointer (see STATE.guide / the bearing row in ui.js) */
  STATE.guide={x:f.x, z:f.z};
  toast("Something collapsed in the distance. There's a way out now.",5200);
}

/* The main loop stops calling updateCave the instant you die, so every loop
   the cave is holding open freezes exactly where it was — a clutch fire at
   full crackle, the stream at whatever bank you drowned on. Nothing runs
   again until the respawn, so they have to be closed by hand here. */
export function hushCave(){
  for(const f of CAVE.fires) if(f.handle&&f.handle.hush) f.handle.hush();
  if(AU.ctx&&AU.cave&&AU.cave.streamGain)
    AU.cave.streamGain.gain.setTargetAtTime(0.0001,AU.ctx.currentTime,0.25);
}

/* ---------------- per-frame ---------------- */
export function updateCave(dt){
  const tN=performance.now()/1000;
  /* falling into the dark under the bridge is its own ending */
  if(STATE.y<-9&&!STATE.dead) die("fall");
  /* and once you are dead this function must not run another line. die()
     calls hushCave() to close the fires and the stream — but main.js still
     has updateCave queued behind updateSpiderCave in the very frame she
     catches you, and the fall death kills two lines above this one. Either
     way the rest of the pass re-raised every gain hushCave had just let go,
     and since the world stops updating the moment STATE.dead is set, those
     writes were final: the loops droned on under the death card. */
  if(STATE.dead) return;
  /* rockfall shake, wearing off */
  if(CAVE.shakeT>0){
    CAVE.shakeT-=dt;
    STATE.shakeAmp=Math.max(STATE.shakeAmp, 0.05*clamp(CAVE.shakeT/1.6,0,1));
  } else {
    STATE.shakeAmp=lerp(STATE.shakeAmp, STATE.frenzyT>0? 0.008:0.004, Math.min(1,dt*0.8));
  }
  /* the frenzy clock */
  if(STATE.frenzyT>0) STATE.frenzyT=Math.max(0,STATE.frenzyT-dt);
  /* the dropped lantern's ember breathes until it's taken */
  if(CAVE.corpse&&CAVE.corpse.glowL&&!STATE.hasLantern){
    const e=0.75+0.16*Math.sin(tN*1.7+Math.sin(tN*0.6)*1.3)+0.14*hash(Math.floor(tN*6)*0.31);
    CAVE.corpse.glowL.intensity=e;
    const LM=CAVE.corpse.LM;
    if(LM){ LM.mantleMat.color.setRGB(0.55*e,0.26*e,0.08*e); LM.glow.material.opacity=0.42*e; LM.glow.scale.setScalar(0.24); }
  }
  /* fungus regions dim after their clutch burns (mul2 feeds lights.js's v,
     which owns the halo/vein opacity — one pipeline, no fighting) */
  for(const L of lights){
    if(L.region===undefined||L.region<0) continue;
    const tgt=CAVE.regionDim[L.region];
    if(Math.abs((L.mul2||1)-tgt)>0.002)
      L.mul2=lerp(L.mul2||1, tgt, Math.min(1,dt*0.35));
  }
  /* the clutches breathe, burn, and ember out (clutch.js) */
  CAVE.broods.forEach((b,i)=>{
    if(!b.clutch) return;
    if(b.burned) b.burnT=(b.burnT||0)+dt;
    updateClutch(b,i,dt,tN,camera);
  });
  updateClutchFire(dt,camera);
  /* the fires burn down */
  for(let i=CAVE.fires.length-1;i>=0;i--){
    const f=CAVE.fires[i];
    f.T-=dt;
    const life=clamp(f.T/75,0,1);
    const flick=0.75+0.25*hash(Math.floor(tN*17)+i*31);
    f.light.intensity=1.5*Math.pow(life,0.6)*flick;
    /* the crackle belongs to the fire's position, not to the whole level */
    if(f.handle) f.handle.set(Math.pow(life,0.7),
      Math.hypot(f.x-STATE.pos.x, f.z-STATE.pos.z), panTo(f.x,f.z));
    if(f.T<=0){
      f.light.intensity=0;
      if(f.handle) f.handle.stop();
      CAVE.fires.splice(i,1);
    }
  }
  /* the opened fissure breathes cold light */
  const fis=CAVE.fissure;
  if(fis&&fis.open){
    updateShaftMotes(dt,camera);
    fis.revealT=Math.min(6,(fis.revealT||0)+dt);
    const k=clamp(fis.revealT/4,0,1);
    for(const rec of fis.lights) rec.l.intensity=rec.I*k*(0.92+0.08*Math.sin(tN*0.6));
    for(const hz of fis.hazes){
      const o=hz.baseOp*k*(1+0.08*Math.sin(tN*0.5));
      if(hz.mat.uniforms) hz.mat.uniforms.uO.value=o; else hz.mat.opacity=o;
    }
  }
  WATER_U.uWT.value=tN%4096;
  /* the stream's voice, by distance */
  if(AU.cave&&AU.cave.streamGain&&AU.ctx){
    let best=1e9;
    for(const p of CAVE.streamCells){
      const d=(p.x-STATE.pos.x)*(p.x-STATE.pos.x)+(p.z-STATE.pos.z)*(p.z-STATE.pos.z);
      if(d<best) best=d;
    }
    const d=Math.sqrt(best);
    /* LOCAL. At the old 26m you heard the water from two chambers away as a
       featureless wash that never let up — and brood rooms 3 and 4 sit 12
       and 14m off it, so it played through every ignite. Squared falloff
       inside 11m: you hear it when you're at the water, and nowhere else. */
    const k=clamp(1-d/11,0,1);
    AU.cave.streamGain.gain.setTargetAtTime(k*k*0.15, AU.ctx.currentTime, 0.35);
  }
  /* dripwater percussion — and skitters that sound just like it. A drop
     from a tip near you when there is one; the plink plays when it lands. */
  CAVE.dripT-=dt;
  if(CAVE.dripT<=0){
    CAVE.dripT=rand(1.6,6.5);
    if(!releaseDrip()&&AU.cave&&AU.cave.drip) AU.cave.drip();
  }
  updateDrips(dt);
  if(CAVE.stones) cullStones(CAVE.stones,camera);
  updateSpores(dt,camera,STATE.lanternOn? 0.55+0.45*STATE.lanternCharge : 0);
  updateRockDust(dt,camera);
  { const U=SILK_LINE_MAT.uniforms;                 // the threads catch the flame
    U.uLP.value.copy(LANT.point.position); U.uLI.value=LANT.point.intensity;
    FUNGUS_LIFE.value=tN*0.55;
    CAVE.broods.forEach((b,i)=>burnSilk(i,b.center.x,0,b.center.z,b.burned?(b.burnT||0):-1)); }
  updateMist(dt,camera);
}

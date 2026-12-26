/* ---------------- THE END — the infinite library (level ∞) ----------------
   A single vast room rather than a maze: open areas and wide corridors,
   bookshelf runs that converge with one another and connect into the
   perimeter walls, tables the player can crouch under, and the librarian's
   desk at the heart of it with the one terminal that matters.

   Grid cell codes (grid2):
     0 open · 1 wall · 2 shelf run along x · 3 shelf run along z
     4 table (passable only while crouched; opaque to the spider)
     5 desk (solid to everyone, but low — it never blocks sight)

   Collision is type-aware (libCollide): shelves are slabs thinner than
   their cell across the run, tables are a smaller square island, walls and
   the desk fill their cells. The spider treats every nonzero cell as solid
   — it cannot crawl under the tables. */
import { rand, clamp, lerp, srand, hash } from "./utils.js";
import { CELL } from "./map.js";
import { STATE } from "./state.js";
import { scene, camera, renderer, lights, hemi, amb, makeLightRecord, markShared, mergeStatic, freezeStaticScene, batchStatic, tubeTex } from "./scene.js";
import { makeCanvas, texFor, texLibWall, texLibCarpet, texLibCeil, texShelfWood, texDeskWood,
         texCaveRock, texGalv, texBeige, makeKeyboardTexture, KB_LAYOUT, makeFloppyTexture,
         makeCrackTexture, makeEndTextTexture, makePosterTexture, makeArtTexture,
         makeWrapTexture, texStretchFilm, FILM_BANDS, texTape, texCartPaint, texMannequin,
         makeBookCoverTexture, BOOK_TITLES, BOOK_BASES,
         makeArchiveBoxTexture, BOX_LABELS,
         texPages, texPagesAged, makeOpenPagesTexture, scaleBoxUV,
         texCork, texGhost, texClockFace, makePlaqueAtlas, texExitSign, texStaffSign,
         texWetFloor, makeCatalogTexture, CATALOG_COLS, CATALOG_ROWS, texPaperSheets, PAPER_UV,
         texShaftMasonry, texShaftMasonryBump, texSpoil, texSlabSection } from "./textures.js";
import { texLibTrough } from "./textures.js";
import { MAS_COURSES, texDigDust, texWellGlow } from "./textures.js";
import { SPINE_BANDS } from "./textures.js";
import { makeElevator, ELEV, addInteractable } from "./props.js";
import { makeDustSystem, makeDebris } from "./particles.js";
import { sfxLightsOut, escalateLibraryAmbience, sfxComputerBoot, sfxComputerStatic } from "./audio.js";

texFor(1);                         // every map this file declares belongs to THE END (see makeCanvas)
export const LW=25, LH=25, LIB_WALL_H=24.0;      // −30% footprint; tall ceiling gives the spider room to climb
export const ROOM_SPAN=LW*CELL;                  // 100m — reaction times scale off this
export let grid2=null;
export const cellToWorld2=(cx,cy)=>({x:(cx-LW/2+0.5)*CELL, z:(cy-LH/2+0.5)*CELL});
export const worldToCell2=(x,z)=>({cx:Math.floor(x/CELL+LW/2), cy:Math.floor(z/CELL+LH/2)});
const inB=(cx,cy)=>cx>0&&cy>0&&cx<LW-1&&cy<LH-1;
const K=(cx,cy)=>cy*LW+cx;

/* shared level handles: the cutscenes and the spider read these */
export const LIB={
  elev:null, spawn:null, spawnYaw:0,
  deskPos:null, term:null,            // term: {group, screen} — the objective terminal
  reach:null,                         // Set of reachable open-cell keys
  runs:[],                            // shelf segments (visual + browse targets)
  obstacles:[],                       // free-standing circle colliders (chairs, lecterns, ladders)
  pcAnims:[],                         // decor computers mid-boot
  blackActive:false, blackElapsed:0, blackDur:0, nextBlack:35,   // periodic light failures (staggered 2s wave)
  webs:[], webGroup:null,             // the spider's silk: live rappel strands + shrivelled coils left on the ceiling
  hole:null,                          // the dug way down: {x,z,r,group,plug,lights,glow,stair} (see buildHole)
  weeping:false, weepT:0, weepPaint:0,// the terminal's last face, still crying after the cutscene hands you back
};
/* the stacks' shared dimensions: collision, the ladders and the disc sites
   all derive from these so a resize can never strand them again */
export const SHELF_H=1.84, SHELF_D=1.02;         // depth −15% per feedback
/* board centres, bottom → top; a board is 0.055 thick, so its top surface
   sits at BOARD_TOP(lv). The boards themselves, the books/accents standing
   on them AND the disc spawn sites all derive from this one table — these
   used to be three hardcoded copies that had already drifted a few mm. */
const BOARD_Y=[0.10,0.53,0.96,1.39,1.82];
const BOARD_TOP=lv=>BOARD_Y[lv]+0.0275;
const LADDER_H=2.0, LADDER_LEAN=0.28;
/* base setback from a shelf-run cell centre that rests the rails exactly on
   the stack's top edge (minus a hair so they visibly press into the wood) */
const LADDER_B=SHELF_D/2+SHELF_H*Math.tan(LADDER_LEAN)-0.04;

/* ---------------- queries ---------------- */
export const isBlockedSpider=(cx,cy)=> cx<0||cy<0||cx>=LW||cy>=LH||grid2[cy][cx]!==0;
/* sight: walls and shelf runs are tall; tables and the desk are waist-high */
const blocksSight=(cx,cy)=>{
  if(cx<0||cy<0||cx>=LW||cy>=LH) return true;
  const t=grid2[cy][cx]; return t===1||t===2||t===3;
};
export function losCells2(ax,az,bx,bz){
  const steps=Math.ceil(Math.hypot(bx-ax,bz-az)/(CELL*0.4));
  for(let i=1;i<steps;i++){
    const t=i/steps, c=worldToCell2(lerp(ax,bx,t),lerp(az,bz,t));
    if(blocksSight(c.cx,c.cy)) return false;
  }
  return true;
}
export const underTable=(x,z)=>{
  const c=worldToCell2(x,z);
  return c.cx>=0&&c.cy>=0&&c.cx<LW&&c.cy<LH&&grid2[c.cy][c.cx]===4;
};
/* type-aware player collision (crouching slips under the tables) */
export function libCollide(px,pz,r,crouched){
  const c=worldToCell2(px,pz);
  let nx=px, nz=pz;
  for(let gy=c.cy-1;gy<=c.cy+1;gy++)for(let gx=c.cx-1;gx<=c.cx+1;gx++){
    let t = (gx<0||gy<0||gx>=LW||gy>=LH)? 1 : grid2[gy][gx];
    if(t===0) continue;
    if(t===4&&crouched) continue;                  // under the table
    let hx=CELL/2, hz=CELL/2;
    const shr=SHELF_D/2+0.02;                      // shelf slab across the run (+ margin)
    if(t===2) hz=shr; else if(t===3) hx=shr;
    else if(t===4){ hx=1.55; hz=1.55; }            // table island
    else if(t===5) hz=1.0;                         // the desk counter (runs along x)
    const wp=cellToWorld2(gx,gy);
    const minX=wp.x-hx-r, maxX=wp.x+hx+r;
    const minZ=wp.z-hz-r, maxZ=wp.z+hz+r;
    if(nx>minX&&nx<maxX&&nz>minZ&&nz<maxZ){
      const dxl=nx-minX, dxr=maxX-nx, dzl=nz-minZ, dzr=maxZ-nz;
      const m=Math.min(dxl,dxr,dzl,dzr);
      if(m===dxl)nx=minX; else if(m===dxr)nx=maxX;
      else if(m===dzl)nz=minZ; else nz=maxZ;
    }
  }
  /* free-standing furniture: simple radial push-out */
  for(const o of LIB.obstacles){
    const dx=nx-o.x, dz=nz-o.z, d=Math.hypot(dx,dz), min=o.r+r;
    if(d<min){
      if(d>1e-4){ nx=o.x+dx/d*min; nz=o.z+dz/d*min; }
      else nx=o.x+min;                  // dead-centre (teleport) — pick a side
    }
  }
  return {x:nx,z:nz};
}
/* grid code at a world point — the spider's legs read the terrain with it */
export function cellAt(wx,wz){
  const c=worldToCell2(wx,wz);
  return (c.cx<0||c.cy<0||c.cx>=LW||c.cy>=LH)? 1 : grid2[c.cy][c.cx];
}
/* personal space around the tables: the spider refuses to press itself
   against furniture it can't reach under — margin in metres past the slab */
export function pushFromTables(px,pz,margin){
  const c=worldToCell2(px,pz);
  let nx=px, nz=pz;
  for(let gy=c.cy-1;gy<=c.cy+1;gy++)for(let gx=c.cx-1;gx<=c.cx+1;gx++){
    if(gx<0||gy<0||gx>=LW||gy>=LH||grid2[gy][gx]!==4) continue;
    const wp=cellToWorld2(gx,gy), hx=1.55+margin, hz=1.55+margin;
    const minX=wp.x-hx, maxX=wp.x+hx, minZ=wp.z-hz, maxZ=wp.z+hz;
    if(nx>minX&&nx<maxX&&nz>minZ&&nz<maxZ){
      const dxl=nx-minX, dxr=maxX-nx, dzl=nz-minZ, dzr=maxZ-nz;
      const m=Math.min(dxl,dxr,dzl,dzr);
      if(m===dxl)nx=minX; else if(m===dxr)nx=maxX;
      else if(m===dzl)nz=minZ; else nz=maxZ;
    }
  }
  return {x:nx,z:nz};
}
/* ---- the open hole: ground height & shaft containment (player physics) ----
   Once the dig has happened the stair is a real walkable level component.
   The spiral passes every bearing once per turn, so which lap you are on is
   disambiguated by your own height — it never picks a tread overhead. */
export function libGroundY(x,z,curY){
  const h=LIB.hole;
  if(!h||!STATE.holeOpen) return 0;
  const dx=x-h.x, dz=z-h.z, r=Math.hypot(dx,dz);
  if(r>=h.r-0.05) return 0;                       // carpet & the rim lip
  const st=h.stair;
  if(r<st.rc-0.72) return -999;                   // the open throat: nothing but the drop
  const stepA=Math.PI*2/st.steps, stepH=st.rise/st.steps;
  const a=Math.atan2(dz,dx);
  /* the lap whose tread height sits nearest the feet */
  const thTarget=st.a0+Math.PI*2*(-(curY+0.02)/st.rise);
  let k=Math.round((thTarget-a)/(Math.PI*2));
  for(let guard=0;guard<3;guard++){
    const i=Math.floor((a+Math.PI*2*k-st.a0)/stepA);
    if(i<0){ k++; continue; }                     // behind the entry seam: use the lap below
    const y=-0.02-i*stepH;
    if(y>curY+0.75){ k++; continue; }             // that lap is overhead — the next one down
    return i>=st.n? -999 : y;                     // past the last tread the stair is long gone
  }
  return -999;
}
/* below floor level the shaft wall is the only wall there is */
/* …and on the inside, the rail: nothing but the drop past it. Only the body
   is kept out (not its full radius) — the treads are a narrow flight. */
export function shaftClamp(x,z,py,pr){
  const h=LIB.hole;
  if(!h||!STATE.holeOpen||py>-0.05) return null;
  const dx=x-h.x, dz=z-h.z, r=Math.hypot(dx,dz), max=h.r-pr+0.05, min=STAIR.RAIL_R+0.28;
  if(r<1e-4) return {x:h.x+min, z:h.z};
  if(r>max) return {x:h.x+dx/r*max, z:h.z+dz/r*max};
  if(r<min) return {x:h.x+dx/r*min, z:h.z+dz/r*min};
  return null;
}
/* spider pathfinding: best-effort BFS — an unreachable target (say, the
   player under a table) routes to the closest cell it CAN stand in, so the
   spider always closes distance instead of standing inert */
export function bfsPath2(sx,sy,tx,ty){
  if(isBlockedSpider(sx,sy)) return null;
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
      if(!isBlockedSpider(nx,ny)&&!prev.has(nk)){prev.set(nk,K(x,y));q.push([nx,ny]);}
    }
  }
  const path=[]; let k=K(best[0],best[1]);
  while(k!==-1){path.push({cx:k%LW,cy:(k/LW)|0}); k=prev.get(k);}
  return path.reverse();
}
export function randomReachCell(){
  const keys=LIB.reachList;
  return keys[Math.floor(Math.random()*keys.length)];
}

/* ---------------- generation ---------------- */
function genLibrary(){
  grid2=Array.from({length:LH},()=>Array(LW).fill(0));
  for(let x=0;x<LW;x++){ grid2[0][x]=1; grid2[LH-1][x]=1; }
  for(let y=0;y<LH;y++){ grid2[y][0]=1; grid2[y][LW-1]=1; }
  const cx0=LW>>1, cy0=LH>>1;
  /* protected zones: the desk clearing and the arrival-elevator apron */
  const prot=new Set();
  for(let y=cy0-3;y<=cy0+3;y++)for(let x=cx0-3;x<=cx0+3;x++) prot.add(K(x,y));
  for(let y=LH-4;y<=LH-2;y++)for(let x=cx0-2;x<=cx0+2;x++) prot.add(K(x,y));
  /* the librarian's desk: a 3-cell counter across the heart of the room */
  for(let x=cx0-1;x<=cx0+1;x++) grid2[cy0][x]=5;
  /* shelf runs: random lengths, some anchored to the perimeter walls,
     free to converge with one another. Carving only marks grid cells —
     the visual/browse segments are derived from the FINAL grid below, so
     collision and graphics can never drift apart. */
  for(let t=0;t<32;t++){             // fewer runs → fewer disc-search spots (faster pace)
    /* the wall-hugging ring (cells 1 / LW-2) stays shelf-free: there is
       always a clear lap around the edge of the room */
    const fromWall=srand()<0.30;
    let ax,ay,axis;                      // start cell + run axis (0=x, 1=z)
    if(fromWall){
      /* "anchored" runs start one clear cell off the perimeter */
      const side=Math.floor(srand()*4);
      if(side===0){ ax=2;            ay=2+Math.floor(srand()*(LH-4)); axis=0; }
      else if(side===1){ ax=LW-3;    ay=2+Math.floor(srand()*(LH-4)); axis=0; }
      else if(side===2){ ax=2+Math.floor(srand()*(LW-4)); ay=2;       axis=1; }
      else            { ax=2+Math.floor(srand()*(LW-4)); ay=LH-3;     axis=1; }
    } else {
      ax=2+Math.floor(srand()*(LW-4)); ay=2+Math.floor(srand()*(LH-4));
      axis=srand()<0.5?0:1;
    }
    const len=2+Math.floor(srand()*5);   // 2–6 cells (runs ~20% shorter)
    const dir=fromWall? (axis===0?(ax===2?1:-1):(ay===2?1:-1)) : (srand()<0.5?1:-1);
    for(let i=0;i<len;i++){
      const x=axis===0? ax+dir*i : ax, y=axis===0? ay : ay+dir*i;
      if(x<2||y<2||x>LW-3||y>LH-3) break;
      if(prot.has(K(x,y))) break;
      const cur=grid2[y][x];
      if(cur===1||cur===4||cur===5) break;
      if(cur===0) grid2[y][x]=axis===0?2:3;
    }
  }
  /* tables: stratified over a coarse zone grid so every quarter of the
     room gets at least a refuge or two — pure uniform rolls clumped them
     and left whole stretches of open floor with nowhere to hide */
  const tables=[];
  const farFromTables=(x,y,min)=>tables.every(t=>Math.hypot(t.x-x,t.y-y)>=min);
  const tryTable=(x0,x1,y0,y1,minD)=>{
    for(let t=0;t<26;t++){
      const x=Math.floor(x0+srand()*(x1-x0)), y=Math.floor(y0+srand()*(y1-y0));
      if(x<2||y<2||x>=LW-2||y>=LH-2) continue;
      if(grid2[y][x]!==0||prot.has(K(x,y))) continue;
      if(!farFromTables(x,y,minD)) continue;
      /* the spider must be able to circle every table: the full ring of
         eight neighbours stays open, so no shelf can pinch the lap below
         a whole cell (≈3m clear — well over 1.3× its body width) */
      let ringOpen=true;
      for(let oy=-1;oy<=1&&ringOpen;oy++)for(let ox=-1;ox<=1;ox++)
        if(grid2[y+oy][x+ox]!==0){ ringOpen=false; break; }
      if(!ringOpen) continue;
      grid2[y][x]=4; tables.push({x,y}); return true;
    }
    return false;
  };
  const ZN=4, zw=(LW-4)/ZN, zh=(LH-4)/ZN;
  for(let zy=0;zy<ZN;zy++)for(let zx=0;zx<ZN;zx++)
    tryTable(2+zx*zw, 2+(zx+1)*zw, 2+zy*zh, 2+(zy+1)*zh, 3);
  for(let i=0;i<7;i++) tryTable(2,LW-2,2,LH-2,4);   // a few free-roaming extras
  /* connectivity repair: flood the open floor from the spawn apron; any
     shelf or table cutting off an open pocket gets a cell knocked out
     ("some shelves may collapse under slight pressure") */
  const spawnC={cx:cx0, cy:LH-3};
  const flood=()=>{
    const seen=new Set([K(spawnC.cx,spawnC.cy)]), q=[[spawnC.cx,spawnC.cy]];
    while(q.length){
      const [x,y]=q.shift();
      for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
        const nx=x+dx, ny=y+dy;
        if(nx<0||ny<0||nx>=LW||ny>=LH) continue;
        if(grid2[ny][nx]!==0||seen.has(K(nx,ny))) continue;
        seen.add(K(nx,ny)); q.push([nx,ny]);
      }
    }
    return seen;
  };
  for(let iter=0;iter<60;iter++){
    const seen=flood();
    let fixed=false;
    outer:
    for(let y=1;y<LH-1;y++)for(let x=1;x<LW-1;x++){
      if(grid2[y][x]!==0||seen.has(K(x,y))) continue;
      /* unreachable open cell: open a neighbouring blocker that touches
         the reachable region */
      for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
        const bx=x+dx, by=y+dy, t=grid2[by]&&grid2[by][bx];
        if(t!==2&&t!==3&&t!==4) continue;
        for(const[ex,ey]of[[1,0],[-1,0],[0,1],[0,-1]]){
          if(seen.has(K(bx+ex,by+ey))){
            grid2[by][bx]=0; fixed=true;
            break outer;
          }
        }
      }
    }
    if(!fixed) break;
  }
  /* the repair may have knocked out table cells too — drop their visuals */
  const liveTables=tables.filter(t=>grid2[t.y][t.x]===4);
  /* derive shelf segments from the final grid: every maximal contiguous
     row of type-2 (along x) or type-3 (along z) cells becomes exactly one
     visual unit, so the boards always cover precisely the cells that
     collide — no offsets, no phantom walls */
  LIB.runs=[];
  for(let y=1;y<LH-1;y++){
    let x=1;
    while(x<LW-1){
      if(grid2[y][x]===2){
        const cells=[];
        while(x<LW-1&&grid2[y][x]===2){ cells.push({x,y}); x++; }
        LIB.runs.push({axis:0,cells});
      } else x++;
    }
  }
  for(let x=1;x<LW-1;x++){
    let y=1;
    while(y<LH-1){
      if(grid2[y][x]===3){
        const cells=[];
        while(y<LH-1&&grid2[y][x]===3){ cells.push({x,y}); y++; }
        LIB.runs.push({axis:1,cells});
      } else y++;
    }
  }
  const seen=flood();
  LIB.reach=seen;
  LIB.reachList=[...seen].map(k=>({cx:k%LW, cy:(k/LW)|0}));
  return {cx0,cy0,spawnC,tables:liveTables};
}

/* ---------------- prop builders ---------------- */
/* THE GRAIN HAS A DIRECTION. Both wood canvases are drawn with the grain
   running down the image (v), which is right for an upright — a stile, a
   leg, a shelf end — and wrong for everything that lies along its length.
   Left alone with world-scaled UVs, a 3.6m tabletop wore its grain running
   across the 90mm edge and smeared flat over the face, which is what made
   every board in the building read as painted board rather than timber.
   A rotated CLONE fixes it for nothing: the same image, u and v swapped,
   so horizontal members get grain that runs the way they were cut. */
const grainH=t=>{ const c=t.clone(); c.center.set(0.5,0.5); c.rotation=Math.PI/2; c.needsUpdate=true; return c; };
const texDeskWoodH=grainH(texDeskWood);
/* satin varnish over open grain: the wood is its own relief, so a lamp's
   highlight breaks up along the figure instead of lying on it as one disc */
const woodMat=(t,color,specular,shininess)=>new THREE.MeshPhongMaterial({map:t, bumpMap:t, bumpScale:0.0022, color, specular, shininess});
const shelfMat=woodMat(texShelfWood,0xffffff,0x2a2118,22);
/* faces turned from the light: a deeper stain, and no highlight to break up */
const shelfMatIn=new THREE.MeshPhongMaterial({map:texShelfWood, color:0xa0917f, specular:0x120e0a, shininess:10});
const deskMat =woodMat(texDeskWood,0xffffff,0x2b2116,24);
const deskMatH=woodMat(texDeskWoodH,0xffffff,0x2b2116,24);
const ANI_LIB=Math.min(4,renderer.capabilities.getMaxAnisotropy());
for(const t of[texLibCarpet,texLibWall,texShelfWood,texDeskWood,texDeskWoodH]) t.anisotropy=ANI_LIB;
/* every wooden member is a box with world-scaled UVs — one grain density
   across the whole building, whatever the member's size */
const woodBox=(w,h,d,x,y,z,m)=>{
  const b=new THREE.Mesh(scaleBoxUV(new THREE.BoxGeometry(w,h,d),w,h,d,m||0.9));
  b.position.set(x,y,z);
  return b;
};
/* a box that narrows toward its LOW end on `axis` — the vertices past zero
   pulled in by k. A leg that tapers to the floor and a CRT that isn't a
   perfect cuboid are most of the distance between furniture and crates.
   Box vertices are per-face duplicates, so recomputing normals afterwards
   keeps the facets hard instead of rounding the whole thing off. */
function taperBox(w,h,d,k,axis){
  const g=scaleBoxUV(new THREE.BoxGeometry(w,h,d),w,h,d,0.9);
  const p=g.attributes.position, byZ=axis==="z";
  for(let i=0;i<p.count;i++){
    if((byZ? p.getZ(i):p.getY(i))>0) continue;      // the wide end stays put
    p.setX(i,p.getX(i)*k);
    if(byZ) p.setY(i,p.getY(i)*k); else p.setZ(i,p.getZ(i)*k);
  }
  g.computeVertexNormals();
  return g;
}
/* ---- joinery ----
   Every fixed wooden thing in the building is drawn quad by quad into one of
   these rather than stacked out of boxes: a moulding is a PROFILE run along a
   length, which is what puts a rounded nosing and a shadow line on a board
   for fewer triangles than boxes suggesting them would take, and only the
   faces somebody can see are made. The grain is laid by the face itself: v
   runs along `grain` (0 x · 1 y · 2 z) at one density everywhere, and `seed`
   slides each member to its own stretch of the timber, so no two boards in a
   top are cut from the same place. */
class Joiner{
  constructor(tile=0.9){ this.p=[]; this.n=[]; this.t=[]; this.i=[]; this.tile=tile; this.m=null; this.k=0; }
  /* four corners, counter-clockwise from the front; `ns` gives each its own normal */
  quad(a,b,c,d,grain,seed=0,ns=null){
    const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2], vx=d[0]-a[0],vy=d[1]-a[1],vz=d[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx; const l=Math.hypot(nx,ny,nz)||1; nx/=l; ny/=l; nz/=l;
    const n=[nx,ny,nz], g=Math.abs(n[grain])>0.9? (grain+1)%3 : grain, e=[0,0,0]; e[g]=1;
    /* across the grain: n × e */
    const w=[ny*e[2]-nz*e[1], nz*e[0]-nx*e[2], nx*e[1]-ny*e[0]], T=this.tile, ou=hash(seed*1.7+0.3), ov=hash(seed*3.1+0.7);
    const o=this.p.length/3, Q=[a,b,c,d];
    for(let k=0;k<4;k++){
      const q=Q[k]; let N=ns?ns[k]:n;
      this.t.push((q[0]*w[0]+q[1]*w[1]+q[2]*w[2])/T+ou, q[g]/T+ov);
      if(this.m){ _jv.set(q[0],q[1],q[2]).applyMatrix4(this.m); this.p.push(_jv.x,_jv.y,_jv.z);
                  _jv.set(N[0],N[1],N[2]).transformDirection(this.m); this.n.push(_jv.x,_jv.y,_jv.z); }
      else { this.p.push(q[0],q[1],q[2]); this.n.push(N[0],N[1],N[2]); }
    }
    this.i.push(o,o+1,o+2,o,o+2,o+3);
  }
  /* a box, less the faces named in `skip` ("+y-y…") */
  box(w,h,d,x,y,z,grain,seed=0,skip=""){
    const X0=x-w/2,X1=x+w/2,Y0=y-h/2,Y1=y+h/2,Z0=z-d/2,Z1=z+d/2, f=(s,...q)=>{ if(!skip.includes(s)) this.quad(...q,grain,seed); };
    f("+z",[X0,Y0,Z1],[X1,Y0,Z1],[X1,Y1,Z1],[X0,Y1,Z1]);
    f("-z",[X1,Y0,Z0],[X0,Y0,Z0],[X0,Y1,Z0],[X1,Y1,Z0]);
    f("+x",[X1,Y0,Z1],[X1,Y0,Z0],[X1,Y1,Z0],[X1,Y1,Z1]);
    f("-x",[X0,Y0,Z0],[X0,Y0,Z1],[X0,Y1,Z1],[X0,Y1,Z0]);
    f("+y",[X0,Y1,Z1],[X1,Y1,Z1],[X1,Y1,Z0],[X0,Y1,Z0]);
    f("-y",[X0,Y0,Z0],[X1,Y0,Z0],[X1,Y0,Z1],[X0,Y0,Z1]);
  }
  /* a profile [[out,y]…], read bottom to top, run round a hx×hz rectangle and
     mitred at the corners (read top to bottom it faces inward). `o`: cx, cz,
     sides (of "nsew"; n is −z), ch (a chamfered corner), up (grain vertical, as any tall face is anyway), seed */
  ring(hx,hz,prof,o={}){
    const cx=o.cx||0, cz=o.cz||0, sides=o.sides||"nsew", ch=o.ch||0, N=profNormals(prof);
    for(let k=0;k<prof.length-1;k++){
      const [f0,y0]=prof[k],[f1,y1]=prof[k+1], A=N[k][0], B=N[k][1];
      const x0=hx+f0,x1=hx+f1,z0=hz+f0,z1=hz+f1, up=o.up||y1-y0>0.4, sd=(o.seed||0)+(up?0:k*0.37);
      const side=(sx,sz)=>{                                     // outward direction of this side
        const along=sz? 0 : 2, h0=sz? x0-ch : z0-ch, h1=sz? x1-ch : z1-ch, d0=sz? z0 : x0, d1=sz? z1 : x1;
        const P=(t,d,y)=> sz? [cx+t*sz,y,cz+d*sz] : [cx+d*sx,y,cz-t*sx];
        const M=q=> sz? [0,q[1],q[0]*sz] : [q[0]*sx,q[1],0];
        this.quad(P(-h0,d0,y0),P(h0,d0,y0),P(h1,d1,y1),P(-h1,d1,y1),up?1:along,sd,[M(A),M(A),M(B),M(B)]);
      };
      if(sides.includes("s")) side(0,1);
      if(sides.includes("n")) side(0,-1);
      if(sides.includes("e")) side(1,0);
      if(sides.includes("w")) side(-1,0);
      if(ch) for(const[sx,sz]of[[1,1],[1,-1],[-1,-1],[-1,1]]){
        const p=(x,z,a,y)=>a? [cx+sx*x,y,cz+sz*(z-ch)] : [cx+sx*(x-ch),y,cz+sz*z], f=sx*sz>0;
        this.quad(p(x0,z0,f?0:1,y0),p(x0,z0,f?1:0,y0),p(x1,z1,f?1:0,y1),p(x1,z1,f?0:1,y1),1,sd);
      }
    }
  }
  /* the same profile run straight along x from a to b, its back at z=0 */
  strip(a,b,prof,seed=0,ends=""){
    const N=profNormals(prof);
    for(let k=0;k<prof.length-1;k++){
      const [z0,y0]=prof[k],[z1,y1]=prof[k+1], A=[0,N[k][0][1],N[k][0][0]], B=[0,N[k][1][1],N[k][1][0]];
      this.quad([a,y0,z0],[b,y0,z0],[b,y1,z1],[a,y1,z1],0,seed+k*0.37,[A,A,B,B]);
      if(ends.includes("b")) this.quad([b,y0,z0],[b,y0,0],[b,y1,0],[b,y1,z1],1,seed);
      if(ends.includes("a")) this.quad([a,y0,0],[a,y0,z0],[a,y1,z1],[a,y1,0],1,seed);
    }
  }
  /* a framed panel in a wall-like plane: `lev` steps [inset, height] inward
     from a w×h opening centred on O, `face` maps (u,v,height) to the group.
     The last step closes with the field unless `open` */
  panel(w,h,lev,face,seed=0,open=false,up=1){
    const c=k=>{ const [q,z]=lev[k], x=w/2-q, y=h/2-q; return [face(-x,-y,z),face(x,-y,z),face(x,y,z),face(-x,y,z)]; };
    const ax=(a,b)=>{ let g=0,m=-1; for(let k=0;k<3;k++){ const d=Math.abs(a[k]-b[k]); if(d>m){ m=d; g=k; } } return g; };
    let A=c(0);
    for(let k=0;k<lev.length-1;k++){
      const B=c(k+1);
      for(let j=0;j<4;j++){ const n=(j+1)%4; this.quad(A[j],A[n],B[n],B[j],ax(A[j],A[n]),seed+j*0.61); }
      A=B;
    }
    if(!open) this.quad(A[0],A[1],A[2],A[3],up,seed+2.3);
  }
  /* a round bar between two points, open-ended, smooth */
  rod(a,b,r,sides,r1=r){
    const d=_jv.set(b[0]-a[0],b[1]-a[1],b[2]-a[2]).normalize().toArray(), g=Math.abs(d[1])>0.9? 1 : Math.abs(d[0])>=Math.abs(d[2])? 0 : 2;
    const h=g===1? [1,0,0] : [0,1,0];
    const e=[d[1]*h[2]-d[2]*h[1], d[2]*h[0]-d[0]*h[2], d[0]*h[1]-d[1]*h[0]], el=Math.hypot(...e); e[0]/=el; e[1]/=el; e[2]/=el;
    const f=[d[1]*e[2]-d[2]*e[1], d[2]*e[0]-d[0]*e[2], d[0]*e[1]-d[1]*e[0]];
    const N=k=>{ const t=k/sides*Math.PI*2, c=Math.cos(t), s=Math.sin(t); return [e[0]*c+f[0]*s, e[1]*c+f[1]*s, e[2]*c+f[2]*s]; };
    const P=(o,n,q)=>[o[0]+n[0]*q,o[1]+n[1]*q,o[2]+n[2]*q];
    for(let k=0;k<sides;k++){ const n0=N(k), n1=N(k+1); this.quad(P(a,n0,r),P(a,n1,r),P(b,n1,r1),P(b,n0,r1),g,k*0.2,[n0,n1,n1,n0]); }
  }
  mesh(mat){
    const g=new THREE.BufferGeometry();
    g.setAttribute("position",new THREE.Float32BufferAttribute(this.p,3));
    g.setAttribute("normal",new THREE.Float32BufferAttribute(this.n,3));
    g.setAttribute("uv",new THREE.Float32BufferAttribute(this.t,2));
    g.setIndex(this.i);
    return new THREE.Mesh(g,mat);
  }
}
const _jv=new THREE.Vector3();
/* per segment, the normal [out,y] at each of its two ends: averaged across a
   shallow joint so a curve shades round, left hard at an arris */
function profNormals(prof){
  const S=[];
  for(let k=0;k<prof.length-1;k++){ const a=prof[k+1][1]-prof[k][1], b=prof[k][0]-prof[k+1][0], l=Math.hypot(a,b)||1; S.push([a/l,b/l]); }
  const mix=(p,q)=>{ if(!p||!q||p[0]*q[0]+p[1]*q[1]<0.55) return null; const x=p[0]+q[0], y=p[1]+q[1], l=Math.hypot(x,y); return [x/l,y/l]; };
  return S.map((s,k)=>[mix(S[k-1],s)||s, mix(s,S[k+1])||s]);
}
const darkMetalMat=new THREE.MeshPhongMaterial({color:0x474b50, specular:0x303336, shininess:36});
const beigePlastic=new THREE.MeshPhongMaterial({map:texBeige, specular:0x2a2822, shininess:18});
const beigePlasticDark=new THREE.MeshPhongMaterial({map:texBeige, color:0x6f6a5b,
  specular:0x222018, shininess:14});
/* ---- untouched objects, still in their packaging ----
   This was a BoxGeometry at 0.18 opacity wearing a flat blue-grey, and from
   any angle that is a cube of fog: a solid you can see a little way into,
   with six hard corners and not one fold. Three things had to change, and
   all three matter equally.
   1. A SHEET IS NOT A BOX. `wrapShape` is a closed surface of revolution
      about the bundle's axis with a rounded-rectangle section, standing off
      the object by the slack the film actually has, tucked under at the
      floor and GATHERED into a twist at the top — plus a fold field that
      pushes it out of symmetry. Nothing in it is straight.
   2. The alpha is CREASE-shaped (makeWrapTexture), so what you read is the
      white lines where the sheet has doubled, not a tinted volume.
   3. DoubleSide. Seeing the far wall of the bag THROUGH the near one is
      most of what says "bag" rather than "block" — and with depthWrite off
      the object inside still occludes the film behind it correctly.
   And flatShading, which is worth as much as the other three together:
   crumpled polythene is FACETS meeting at creases, and a smooth-shaded
   shell of the same silhouette is a bell jar. Each panel takes its own
   specular, so the bundle breaks up the moment any light moves. */
const texWrapFilm=makeWrapTexture();
const plasticWrap=new THREE.MeshPhongMaterial({map:texWrapFilm, color:0xdde6ea,
  specular:0xb8c4c8, shininess:88, transparent:true, opacity:0.62,
  depthWrite:false, side:THREE.DoubleSide, flatShading:true});
/* the tape is DULL and nearly grey: at any real saturation two bands round
   a wrapped chair read as brass hoops floating in the air, which is the
   opposite of the thing they are meant to be holding shut */
const wrapTapeMat=new THREE.MeshPhongMaterial({map:texTape, color:0x8c8a80,
  specular:0x3a3830, shininess:18, transparent:true, opacity:0.62,
  depthWrite:false, side:THREE.DoubleSide});
/* the bundle's surface, as a function of (u around, v base→gather). Both the
   film and the tape bands sample this one shape, so a band can never float
   off the sheet it is supposed to be holding shut. */
function wrapShape(w,d,h){
  const n=3.2;                                   // rounded-rectangle section
  const slack=0.035+Math.random()*0.02;          // how far off the object it stands
  const a=w/2+slack, b=d/2+slack;
  /* Fold harmonics. k is an INTEGER on purpose — u wraps, and a fractional
     wavelength puts a hard crease down the seam. The LOW orders carry most
     of the amplitude and that is the whole point: what makes a bundle read
     as crumpled is its SILHOUETTE, and the first pass spent its amplitude
     on k=5 and 7, which is surface ripple you cannot see against the sky.
     k=1 is the big asymmetric lobe — the side the sheet was pulled from. */
  const harm=[];
  for(const[k,a]of[[1,0.150],[2,0.165],[3,0.105],[5,0.045],[7,0.024]])
    harm.push({k, amp:a*(0.65+Math.random()*0.7),
               ph:Math.random()*7, vq:(Math.random()-0.5)*9});
  /* the vq spread above is the other half of it: with a small drift every
     ridge runs the full height of the bag and the thing comes out FLUTED,
     like a column. At this spread a fold wanders most of the way round as
     it rises, which is what a sheet gathered at one end actually does. */
  const vph=Math.random()*7, vph2=Math.random()*7;
  const lean=(Math.random()-0.5)*0.05;           // nothing hangs plumb
  /* envelope: tucked under at the foot, slack and uneven through the body,
     pinched into the twist at the top — but never to a POINT, which is a
     cone. It closes on a stub, and the knot sits on that. */
  const env=v=>{
    const lump=1+0.055*Math.sin(v*Math.PI*2.6+vph)+0.03*Math.sin(v*Math.PI*4.3+vph2);
    if(v<0.10) return (0.62+0.38*(v/0.10))*lump;
    if(v>0.80){ const k=(v-0.80)/0.20; return (1-0.80*(k*k*(3-2*k)))*lump; }
    return lump;
  };
  return (u,v,off)=>{
    const th=u*Math.PI*2;
    const e=env(v), taper=Math.min(1,e*1.6);     // folds die into the gather
    let f=0;
    for(const q of harm) f+=q.amp*Math.sin(th*q.k+q.ph+v*q.vq);
    f=f*taper+0.022*Math.sin(v*Math.PI*5+th*2)*taper;
    const s=(1+f)*e+(off||0);
    const ct=Math.cos(th), st=Math.sin(th);
    const r=Math.pow(Math.pow(Math.abs(ct/a),n)+Math.pow(Math.abs(st/b),n),-1/n);
    return [ct*r*s+lean*h*v, v*h, st*r*s];
  };
}
/* the sheet: a (NU+1)×(NV+1) grid closed with a fan at each pole. It CLOSES
   at both ends for the lathe reason — an open ring on a DoubleSide surface
   is a rim you can see the inside of the bag through end-on. */
function wrapSheetGeo(P,h){
  /* COARSE on purpose: with flatShading the panel count IS the fold count,
     and a 32×20 grid gives facets too small to read as anything but a
     smooth shell */
  const NU=20, NV=14, pos=[], uv=[], idx=[];
  const push=(p,u,v)=>{ pos.push(p[0],p[1],p[2]); uv.push(u,v); };
  for(let j=0;j<=NV;j++)for(let i=0;i<=NU;i++){
    const u=i/NU, v=j/NV;
    push(P(u===1?0:u,v),u,v);
  }
  const R=NU+1;
  for(let j=0;j<NV;j++)for(let i=0;i<NU;i++){
    const A=j*R+i, B=A+1, C=A+R, D=C+1;
    idx.push(A,C,B, B,C,D);
  }
  /* the foot: a fan closing onto the floor, just clear of it */
  const foot=pos.length/3;
  push([0,0.004,0],0.5,0);
  for(let i=0;i<NU;i++) idx.push(foot,i,i+1);
  /* the knot: the gather twisted up into a short stub, leaning off plumb */
  const knot=pos.length/3;
  push([(Math.random()-0.5)*0.05,h+0.055,(Math.random()-0.5)*0.05],0.5,1);
  const last=NV*R;
  for(let i=0;i<NU;i++) idx.push(knot,last+i+1,last+i);
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
/* a tape band riding the sheet, standing 6mm proud of it */
function wrapBandGeo(P,v0,v1){
  const NU=20, pos=[], uv=[], idx=[];
  for(let j=0;j<2;j++)for(let i=0;i<=NU;i++){
    const u=i/NU, p=P(u===1?0:u, j?v1:v0, 0.006);
    pos.push(p[0],p[1],p[2]); uv.push(u*5,j);
  }
  const R=NU+1;
  for(let i=0;i<NU;i++){ const A=i,B=A+1,C=A+R,D=C+1; idx.push(A,C,B, B,C,D); }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
/* Film is clear face-on and goes silvery where it turns away from you — the
   thinner the angle, the more sheet the eye looks through. Without that edge
   the wrap had no surface at all, only its creases, and a chair in film read
   as a chair with a few scratches floating round it. The sheen is scaled by
   the light actually falling on the film, so in the dark it stays dark. */
function filmCompile(sh){
  sh.uniforms.uFilmEdge={value:this.userData.filmEdge};
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>","#include <common>\nuniform float uFilmEdge;")
    .replace("#include <tonemapping_fragment>",
`{ float fres=pow(1.0-abs(dot(normalize(vViewPosition),normal)),2.2);
  float lit=dot(reflectedLight.directDiffuse+reflectedLight.indirectDiffuse,vec3(0.3333));
  gl_FragColor.a=clamp(gl_FragColor.a+fres*uFilmEdge,0.0,0.9);
  gl_FragColor.rgb+=fres*lit*0.6; }
#include <tonemapping_fragment>`);
}
plasticWrap.userData.filmEdge=0.3; plasticWrap.onBeforeCompile=filmCompile;
/* stretch film is two sheets to the eye — the near face and the far one
   seen through it — so it draws as two meshes, the inside first */
const filmMat=side=>{
  const m=new THREE.MeshPhongMaterial({map:texStretchFilm, color:0xe4ecef, specular:0xd0dadd,
    shininess:110, transparent:true, depthWrite:false, side});
  m.userData.filmEdge=side===THREE.BackSide? 0.32 : 0.5; m.onBeforeCompile=filmCompile;
  return m;
};
const filmBack=filmMat(THREE.BackSide), filmFront=filmMat(THREE.FrontSide);
/* A chair in stretch film. Not a bag: film WOUND round it, so it takes the
   chair's own shape — tight round the seat, drawn diagonally from the top
   of the back down to the seat's front edge, folded over the top rail —
   and it stops short of the floor in a ragged hem with the legs showing
   under it. The sections follow the chair built by makeChair. */
function makeChairWrap(){
  const g=new THREE.Group();
  const NU=40, NV=24, Y0=0.13, YS=0.5, YT=1.06, YF=1.1, N=5;
  const ph=Math.random()*9, ph2=Math.random()*9;
  const sect=y=>{
    if(y<=YS) return {a:0.262, zf:0.245, zb:-0.24, t:0};
    if(y<=YT){ const t=(y-YS)/(YT-YS); return {a:lerp(0.262,0.25,t), zf:lerp(0.245,-0.135,t), zb:-0.235, t}; }
    const t=(y-YT)/(YF-YT); return {a:lerp(0.25,0.235,t), zf:lerp(-0.135,-0.19,t), zb:lerp(-0.235,-0.19,t), t:1};
  };
  const pos=[], uv=[], idx=[];
  for(let j=0;j<=NV;j++)for(let i=0;i<=NU;i++){
    const u=i/NU, th=u*Math.PI*2, c=Math.cos(th), s=Math.sin(th);
    let y=Y0+(YF-Y0)*j/NV;
    if(j===0) y+=0.025*Math.sin(th*4+ph)+0.015*Math.sin(th*9+ph2);     // the ragged hem
    const S=sect(y), zc=(S.zf+S.zb)/2, b=(S.zf-S.zb)/2;
    const sx=Math.sign(c)*Math.pow(Math.abs(c),2/N), sz=Math.sign(s)*Math.pow(Math.abs(s),2/N);
    /* slack: the drape sags in toward the chair, the turns stand a hair
       proud at their edges, and nothing is perfectly true */
    const v=j/NV, band=((v*FILM_BANDS-u)%1+1)%1;
    let d=0.005*Math.sin(th*3+ph+y*7)+0.003*Math.sin(th*7+y*13+ph2)+0.003*Math.exp(-Math.pow(Math.min(band,1-band)*14,2));
    if(y>YS&&y<YT) d-=0.03*Math.sin(Math.PI*S.t)*Math.pow(Math.max(0,s),2);
    const k=1+d/Math.max(0.05,Math.hypot(S.a*sx,b*sz));
    pos.push(S.a*sx*k, y, zc+b*sz*k);
    uv.push(u, v);
  }
  const R=NU+1;
  for(let j=0;j<NV;j++)for(let i=0;i<NU;i++){
    const A=j*R+i, B=A+1, C=A+R, D=C+1;
    idx.push(A,C,B, B,C,D);                       // outward-facing
  }
  /* the cut tail of the last turn, hanging off one side */
  {
    const tx=(Math.random()<0.5?-1:1)*0.268, y0=rand(0.36,0.5), len=rand(0.28,0.42), o=pos.length/3;
    for(let k=0;k<=6;k++){
      const t=k/6, tw=Math.sin(t*2.2)*0.03;
      for(const e of[-1,1]){
        pos.push(tx+Math.sign(tx)*(0.006+t*0.03)+tw, y0-t*len, rand(-0.02,0.02)+e*(0.065-t*0.02));
        uv.push(e>0?0.08:0.0, 0.5-t*0.4);
      }
    }
    for(let k=0;k<6;k++){ const A=o+k*2; idx.push(A,A+1,A+2, A+1,A+3,A+2); }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(idx); geo.computeVertexNormals();
  const back=new THREE.Mesh(geo,filmBack), front=new THREE.Mesh(geo,filmFront);
  back.renderOrder=1; front.renderOrder=2;
  g.add(back,front);
  return g;
}
/* w×d footprint, h tall — the film clears the object on every side */
function makeWrap(w,d,h){
  const g=new THREE.Group();
  const P=wrapShape(w,d,h);
  g.add(new THREE.Mesh(wrapSheetGeo(P,h),plasticWrap));
  const bands=[];
  for(const v of[0.24+Math.random()*0.1, 0.58+Math.random()*0.1])
    if(Math.random()<0.45) bands.push(new THREE.Mesh(wrapBandGeo(P,v,v+0.022),wrapTapeMat));
  if(bands.length){
    g.add(mergeStatic(bands,wrapTapeMat));
    for(const b of bands) b.geometry.dispose();
  }
  g.rotation.y=Math.random()*Math.PI*2;          // the fold pattern faces anywhere
  return g;
}

/* ---- the books: a pool of distinct, properly 3D volumes ----
   Every design is a real closed book — two cover boards with fore-edge
   overhang, a shallow rounded spine wrapped in its own legible title strip,
   and a recessed page block — merged into one two-material geometry that
   each spawned copy shares. The pool is built once, lazily, on the first
   visit to THE END. */
/* rewrite one BoxGeometry face's UVs to a [u0,v0]-[u1,v1] window
   (face order: +x,−x,+y,−y,+z,−z; default per-face vertex pattern) */
function setFaceUV(geo,f,u0,v0,u1,v1){
  const uv=geo.attributes.uv;
  uv.setXY(f*4  ,u0,v1); uv.setXY(f*4+1,u1,v1);
  uv.setXY(f*4+2,u0,v0); uv.setXY(f*4+3,u1,v0);
}
/* accumulates translated geometries into one indexed BufferGeometry */
class GeoAcc{
  constructor(){this.pos=[];this.nor=[];this.uv=[];this.idx=[];this.vc=0;}
  add(geo){
    const p=geo.attributes.position,n=geo.attributes.normal,u=geo.attributes.uv,ix=geo.index;
    for(let i=0;i<p.count;i++){
      this.pos.push(p.getX(i),p.getY(i),p.getZ(i));
      this.nor.push(n.getX(i),n.getY(i),n.getZ(i));
      this.uv.push(u.getX(i),u.getY(i));
    }
    for(let i=0;i<ix.count;i++) this.idx.push(ix.getX(i)+this.vc);
    this.vc+=p.count; geo.dispose();
  }
  build(){
    const g=new THREE.BufferGeometry();
    g.setAttribute("position",new THREE.Float32BufferAttribute(this.pos,3));
    g.setAttribute("normal",new THREE.Float32BufferAttribute(this.nor,3));
    g.setAttribute("uv",new THREE.Float32BufferAttribute(this.uv,2));
    g.setIndex(this.idx);
    return g;
  }
}
/* concat two accumulators into one geometry with two material groups */
function mergeGroups(a,b){
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute([...a.pos,...b.pos],3));
  g.setAttribute("normal",new THREE.Float32BufferAttribute([...a.nor,...b.nor],3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute([...a.uv,...b.uv],2));
  g.setIndex([...a.idx,...b.idx.map(i=>i+a.vc)]);
  g.addGroup(0,a.idx.length,0);
  g.addGroup(a.idx.length,b.idx.length,1);
  return g;
}
/* every dimension of every volume — closed, open, and the ones riding a
   returns trolley — runs through this one factor. The base numbers describe a
   book that photographs correctly and reads a size too small in the room, and
   the tightest clearance in the building is the 0.375m between shelf boards:
   at 1.21 the tallest design stands 0.363, which is the ceiling on this.
   The trolley (CART_S) is scaled with it — a book truck whose decks are
   0.34 apart cannot carry a 0.363 volume. */
const BOOK_S=1.21;
let BOOKS=null;                 // [{geo, mats, h, tx, d}] — the design pool
let OPEN_BOOK=null;             // prototype group, cloned per placement
let pageMats=null;
/* the volumes are written face by face, so nothing hidden inside a closed book
   is ever built */
GeoAcc.prototype.face=function(pts,uvs,n,up){
  /* a convex fan; n is the way it must face, and the winding follows it.
     up(i) gives a vertex its own normal where the surface is round */
  const b=this.vc, [p,q,r]=pts;
  const cx=(q[1]-p[1])*(r[2]-p[2])-(q[2]-p[2])*(r[1]-p[1]), cy=(q[2]-p[2])*(r[0]-p[0])-(q[0]-p[0])*(r[2]-p[2]), cz=(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
  const flip=cx*n[0]+cy*n[1]+cz*n[2]<0;
  pts.forEach((v,i)=>{ this.pos.push(v[0],v[1],v[2]); const m=up? up(i) : n; this.nor.push(m[0],m[1],m[2]); this.uv.push(uvs[i][0],uvs[i][1]); });
  this.vc+=pts.length;
  for(let i=1;i<pts.length-1;i++) this.idx.push(b,b+(flip?i+1:i),b+(flip?i:i+1));
};
const rectUV=(u0,v0,u1,v1)=>[[u0,v0],[u1,v0],[u1,v1],[u0,v1]];
/* a bound book: two boards standing proud of the block on three sides, the
   hinge pressed in beside the spine, a spine that is an arc, and the sewn
   headband closing the gap behind it. Spine at -z, front board at +x. */
function boundGeo(cover,pages,h,tx,d,UV,bands){
  const X=tx/2, BT=0.0052, z0=-d/2+0.004, zg=z0+0.0055, zb=z0+0.011, z1=d/2+0.004, IN=0.0062, R=(tx/2)*0.46;
  const pu=(UV.plain[0]+UV.plain[1])/2, pl=rectUV(UV.plain[0],0.30,UV.plain[1],0.70), fu=z=>UV.front[0]+(z-zb)/(z1-zb)*(UV.front[1]-UV.front[0]);
  for(const s of[-1,1]){
    const o=s*X, i=s*(X-BT);
    cover.face([[o,0,zb],[o,0,z1],[o,h,z1],[o,h,zb]], s>0? [[fu(zb),0],[fu(z1),0],[fu(z1),1],[fu(zb),1]].map(([u,v])=>[UV.front[1]+UV.front[0]-u,v]) : pl, [s,0,0]);
    cover.face([[o,0,z1],[i,0,z1],[i,h,z1],[o,h,z1]],pl,[0,0,1]);
    for(const y of[0,h]) cover.face([[o,y,zg],[i,y,zg],[i,y,z1],[o,y,z1]],pl,[0,y?1:-1,0]);
    cover.face([[i,0,zg],[i,0,z1],[i,h,z1],[i,h,zg]],pl,[-s,0,0]);
    /* the hinge */
    const g=s*(X-0.0026), ns=0.42;
    cover.face([[o*0.985,0,z0],[g,0,zg],[g,h,zg],[o*0.985,h,z0]],pl,[s*0.9,0,ns]);
    cover.face([[g,0,zg],[o,0,zb],[o,h,zb],[g,h,zg]],pl,[s*0.9,0,-ns]);
  }
  /* the spine's arc, from the front board round to the back */
  const N=5, arc=[]; for(let k=0;k<=N;k++){ const a=k/N*Math.PI; arc.push([Math.cos(a),Math.sin(a)]); }
  const at=(k,y)=>[arc[k][0]*X,y,z0-arc[k][1]*R], nk=k=>{ const x=arc[k][0]*R, z=-arc[k][1]*X, l=Math.hypot(x,z)||1; return [x/l,0,z/l]; };
  const su=k=>UV.spine[0]+k/N*(UV.spine[1]-UV.spine[0]);
  for(let k=0;k<N;k++) cover.face([at(k,0),at(k+1,0),at(k+1,h),at(k,h)],[[su(k),0],[su(k+1),0],[su(k+1),1],[su(k),1]],nk(k),i=>nk(i===1||i===2?k+1:k));
  for(const y of[0,h]){
    const pts=arc.map((_,k)=>at(k,y)); pts.push([-(X-0.0026),y,zg],[X-0.0026,y,zg]);
    cover.face(pts,pts.map(()=>[pu,0.5]),[0,y?1:-1,0]);
    const yi=y? h-IN : IN;
    cover.face([[-X+BT,yi,zg],[X-BT,yi,zg],[X-BT,y,zg],[-X+BT,y,zg]],rectUV(...UV.band),[0,0,1]);
  }
  /* the cords the leather is drawn over; the lowest is left to the print */
  if(bands) for(const v of SPINE_BANDS.slice(0,3)){
    const y=h*(1-v), q=0.0032, e=0.002, out=(k,yy)=>[arc[k][0]*(X+e),yy,z0-arc[k][1]*(R+e)];
    for(let k=1;k<N-1;k++) for(const s of[-1,1])
      cover.face([at(k,y+s*q),at(k+1,y+s*q),out(k+1,y),out(k,y)],[[su(k),1-v+s*q/h],[su(k+1),1-v+s*q/h],[su(k+1),1-v],[su(k),1-v]],nk(k),
        i=>{ const n=nk(i===1||i===2?k+1:k), f=i<2?s*0.8:0, l=Math.hypot(1,f); return [n[0]/l,f/l,n[2]/l]; });
  }
  pageBlock(pages,X-BT,IN,h-IN,zg,z1-0.0065);
}
/* head, tail and fore edge: the three sides of the block anyone can see. The
   leaves lie across x, so u runs with x on all of them */
function pageBlock(pages,X,y0,y1,z0,z1){
  const u=X*2/0.05;
  pages.face([[-X,y0,z1],[X,y0,z1],[X,y1,z1],[-X,y1,z1]],[[0,0],[u,0],[u,1],[0,1]],[0,0,1]);
  for(const y of[y0,y1]) pages.face([[-X,y,z0],[X,y,z0],[X,y,z1],[-X,y,z1]],[[0,0],[u,0],[u,1],[0,1]],[0,y===y1?1:-1,0]);
}
/* a paperback: card creased round a glued block, trimmed flush with it */
function paperbackGeo(cover,pages,h,tx,d,UV){
  const X=tx/2, z0=-d/2, z1=d/2, pl=rectUV(UV.plain[0],0.30,UV.plain[1],0.70), F=UV.front;
  cover.face([[X,0,z0],[X,0,z1],[X,h,z1],[X,h,z0]],[[F[1],0],[F[0],0],[F[0],1],[F[1],1]],[1,0,0]);
  cover.face([[-X,0,z0],[-X,0,z1],[-X,h,z1],[-X,h,z0]],pl,[-1,0,0]);
  const S=UV.spine; cover.face([[X,0,z0],[-X,0,z0],[-X,h,z0],[X,h,z0]],[[S[0],0],[S[1],0],[S[1],1],[S[0],1]],[0,0,-1]);
  pageBlock(pages,X,0.0006,h-0.0006,z0,z1-0.0004);
}
/* four kinds of binding: tooled cloth and leather with gilt, dust jackets,
   and paperbacks — which are a different OBJECT, not a different print:
   flush-trimmed card covers and a flat spine, shorter and thinner */
function buildBookDesign(title,author,vol){
  const r=Math.random();
  const style=r<0.50?"cloth":r<0.64?"leather":r<0.82?"jacket":"paperback";
  const pb=style==="paperback";
  let base=BOOK_BASES[Math.floor(Math.random()*BOOK_BASES.length)];
  if(style==="leather") base=base.map(c=>Math.round(c*0.66));
  const h=(pb? 0.178+Math.random()*0.03 : 0.20+Math.random()*0.10)*BOOK_S;  // page length (standing height)
  const tx=(pb? 0.014+Math.random()*0.022 : 0.025+Math.random()*0.04)*BOOK_S; // thickness
  const d=(pb? 0.108+Math.random()*0.012 : 0.14+Math.random()*0.05)*BOOK_S;  // cover width (depth on the shelf)
  const {tex,uv:UV}=makeBookCoverTexture(title,author,base,
    Math.floor(Math.random()*6),pb?null:vol,h,tx,d,style);
  const cover=new GeoAcc(), pages=new GeoAcc();
  if(pb) paperbackGeo(cover,pages,h,tx,d,UV);
  else boundGeo(cover,pages,h,tx,d,UV,style==="leather");
  /* printed stock takes a hard little highlight; cloth and leather don't */
  const coverMat=new THREE.MeshPhongMaterial({map:tex,
    specular: pb? 0x3c3a34 : style==="jacket"? 0x2a2822 : style==="leather"? 0x2a2018 : 0x1a1610,
    shininess: pb? 36 : style==="jacket"? 24 : style==="leather"? 26 : 14});
  return {geo:mergeGroups(cover,pages),
          mats:[coverMat,pageMats[Math.floor(Math.random()*pageMats.length)]],
          h,tx,d};
}
function ensureBooks(){
  if(BOOKS) return;
  pageMats=[texPages,texPagesAged,texPagesAged].map(t=>
    new THREE.MeshPhongMaterial({map:t, specular:0x1c1812, shininess:8}));
  const titles=[...BOOK_TITLES];
  for(let i=titles.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));[titles[i],titles[j]]=[titles[j],titles[i]];
  }
  BOOKS=[];
  for(let i=0;i<28;i++){
    const [title,author]=titles[i%titles.length];
    const vol=Math.random()<0.2? "VOL. "+["I","II","III","IV","VII"][Math.floor(Math.random()*5)] : null;
    BOOKS.push(buildBookDesign(title,author,vol));
  }
  /* sized off the SAME base numbers the closed designs use (mid of the
     cover-width and page-length ranges) times BOOK_S, so it can never drift
     away from the volumes lying open beside it */
  OPEN_BOOK=openBook(0.165*BOOK_S,0.238*BOOK_S);
  /* the archive boxes share the books' design-pool treatment */
  const labels=[...BOX_LABELS];
  for(let i=labels.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));[labels[i],labels[j]]=[labels[j],labels[i]];
  }
  BOXES=[];
  for(let i=0;i<4;i++) BOXES.push(buildBoxDesign(labels[i%labels.length]));
  markPoolShared();
}
/* the open book: two boards flat on the table, and on each half a block whose
   leaves climb out of the sewing, roll over and run down to the fore edge */
function openBook(od,oh){
  const g=new THREE.Group(), cov=new GeoAcc(), edge=new GeoAcc(), leaf=new GeoAcc();
  const Z=oh/2-0.005, W=od-0.006, prof=[[0,0.0075],[0.07,0.0165],[0.20,0.0215],[0.45,0.0205],[0.75,0.0165],[1,0.0125]];
  const q=[[0,0],[1,0],[1,1],[0,1]];
  for(const s of[-1,1]){
    const x0=s*0.004, x1=s*(od+0.004), z=oh/2+0.003;
    cov.face([[x0,0.005,-z],[x1,0.005,-z],[x1,0.005,z],[x0,0.005,z]],q,[0,1,0]);
    cov.face([[x1,0,-z],[x1,0,z],[x1,0.005,z],[x1,0.005,-z]],q,[s,0,0]);
    for(const e of[-1,1]) cov.face([[x0,0,e*z],[x1,0,e*z],[x1,0.005,e*z],[x0,0.005,e*z]],q,[0,0,e]);
    const nr=prof.map((p,i)=>{ const a=prof[Math.max(0,i-1)], b=prof[Math.min(prof.length-1,i+1)], dx=(b[0]-a[0])*W, dy=b[1]-a[1], l=Math.hypot(dx,dy); return [-s*dy/l,dx/l,0]; });
    for(let i=0;i<prof.length-1;i++){
      const [a,ya]=prof[i], [b,yb]=prof[i+1], xa=s*a*W, xb=s*b*W, ua=0.5+s*a*0.5, ub=0.5+s*b*0.5;
      leaf.face([[xa,ya,Z],[xb,yb,Z],[xb,yb,-Z],[xa,ya,-Z]],[[ua,0],[ub,0],[ub,1],[ua,1]],[0,1,0],k=>nr[k===1||k===2?i+1:i]);
    }
    /* seen from the head the leaves are lines along the page */
    const rim=[[1,0.005],[0,0.005],...prof];
    for(const e of[-1,1]) edge.face(rim.map(([a,y])=>[s*a*W,y,e*Z]),rim.map(([a,y])=>[y*22,a]),[0,0,e]);
    edge.face([[s*W,0.005,Z],[s*W,0.005,-Z],[s*W,0.0125,-Z],[s*W,0.0125,Z]],[[0,0],[0,1],[0.3,1],[0.3,0]],[s,0,0]);
  }
  g.add(new THREE.Mesh(cov.build(),new THREE.MeshPhongMaterial({color:0x4a2c22, specular:0x161208, shininess:12})),
        new THREE.Mesh(edge.build(),pageMats[0]),
        new THREE.Mesh(leaf.build(),new THREE.MeshPhongMaterial({map:makeOpenPagesTexture(), specular:0x14100a, shininess:4})));
  return g;
}
/* the book/box/open-book pool is built once and cached for the lifetime of the
   tab, then cloned per placement — so its geometries, materials and cover
   canvases must survive every level teardown */
function markPoolShared(){
  for(const m of pageMats) markShared(m,m.map);
  for(const b of BOOKS) markShared(b.geo,b.mats[0],b.mats[0].map);
  for(const b of BOXES) markShared(b.geo,b.mat,b.mat.map);
  OPEN_BOOK.traverse(o=>{
    if(!o.isMesh) return;
    markShared(o.geometry);
    const mm=o.material;
    if(Array.isArray(mm)) mm.forEach(x=>markShared(x,x.map)); else markShared(mm,mm.map);
  });
}
const pickBook=()=>BOOKS[Math.floor(Math.random()*BOOKS.length)];
/* archive boxes built to the books' standard: textured body + creased lid */
let BOXES=null;
function buildBoxDesign(label){
  const bw=0.31+Math.random()*0.06, bh=0.19+Math.random()*0.04;
  const bd=0.24+Math.random()*0.05, lidH=0.045;
  const {tex,uv}=makeArchiveBoxTexture(label,bw,bh,bd,lidH);
  const acc=new GeoAcc();
  const body=new THREE.BoxGeometry(bw,bh,bd);
  for(const f of[0,1]) setFaceUV(body,f,...uv.side);     // handle holes in the ends
  for(const f of[2,3]) setFaceUV(body,f,...uv.plain);
  for(const f of[4,5]) setFaceUV(body,f,...uv.front);    // label both long faces
  body.translate(0,bh/2,0); acc.add(body);
  const lid=new THREE.BoxGeometry(bw+0.014,lidH,bd+0.014);
  setFaceUV(lid,2,...uv.top);
  setFaceUV(lid,3,...uv.plain);
  for(const f of[0,1,4,5]) setFaceUV(lid,f,...uv.rim);
  lid.translate(0,bh+lidH/2-0.012,0); acc.add(lid);
  return {geo:acc.build(),
          mat:new THREE.MeshPhongMaterial({map:tex, specular:0x131008, shininess:6})};
}
/* drop one copy of a design. Canonical pose: standing, base at y=0, spine
   facing −z; side s yaws it so the spine faces the aisle. flat lays it
   cover-up (the roll happens in local space — order YXZ, like the ladders) */
function spawnBook(g,des,x,yTop,z,s,opts={}){
  const m=new THREE.Mesh(des.geo,des.mats);
  m.rotation.order="YXZ";
  const yaw=(s>0?Math.PI:0)+(opts.yaw!==undefined?opts.yaw:(Math.random()-0.5)*0.07);
  if(opts.flat){
    m.rotation.set(0,yaw,Math.PI/2);
    m.position.set(x-s*des.h/2, yTop+(opts.lift||0)+des.tx/2, z);
  } else {
    m.rotation.set(0,yaw,opts.lean||0);
    m.position.set(x,yTop+(opts.lift||0),z);
  }
  g.add(m);
  return m;
}

/* brushed gunmetal for the bookends — a real texture, so the plates can
   never read as untextured "ghost books" again */
const texBrushed=makeCanvas(64,64,(g,w,h)=>{
  g.fillStyle="#3a3e44";g.fillRect(0,0,w,h);
  for(let y=0;y<h;y+=1){
    g.fillStyle=`rgba(${120+Math.random()*60|0},${126+Math.random()*60|0},${134+Math.random()*60|0},${0.05+Math.random()*0.12})`;
    g.fillRect(0,y,w,1);
  }
  for(let i=0;i<30;i++){                       // worn streaks and dings
    g.fillStyle=`rgba(16,18,20,${0.15+Math.random()*0.25})`;
    g.fillRect(Math.random()*w,Math.random()*h,2+Math.random()*10,1);
  }
});
const bookendMat=new THREE.MeshPhongMaterial({map:texBrushed, specular:0x6a6e74, shininess:64});
const accentWood=new THREE.MeshPhongMaterial({color:0x4a3522, specular:0x161208, shininess:10});
const accentBrass=new THREE.MeshPhongMaterial({color:0x6e5a2e, specular:0x8a7340, shininess:55});
const jarGlassMat=new THREE.MeshPhongMaterial({color:0x7e8a80, specular:0x8a9690, shininess:80,
  transparent:true, opacity:0.42, depthWrite:false});
const jarDregsMat=new THREE.MeshPhongMaterial({color:0x4a4632, specular:0x111111, shininess:6});
const hourGlassMat=new THREE.MeshPhongMaterial({color:0x9aa496, specular:0x6a7468,
  shininess:70, transparent:true, opacity:0.45, depthWrite:false});
const sandMat=new THREE.MeshPhongMaterial({color:0x9a8358, specular:0x111111, shininess:4});
const candleMat=new THREE.MeshPhongMaterial({color:0xd8d2c0, specular:0x222018, shininess:14});
const JAR_GEO=new THREE.LatheGeometry([[0.001,0],[0.07,0],[0.078,0.012],[0.08,0.17],
  [0.07,0.2],[0.052,0.215],[0.052,0.232]].map(([r,y])=>new THREE.Vector2(r,y)),14);
const JAR_LID_GEO=new THREE.CylinderGeometry(0.058,0.058,0.026,14).translate(0,0.244,0);
const JAR_DREGS_GEO=new THREE.CylinderGeometry(0.068,0.07,0.012,14);
/* a non-book accent sitting in line with the books: archive boxes, dusty
   jars, hourglasses, candle stubs — library things, abandoned mid-task.
   (sx,yTop,sz) = spot on the board. */
function placeAccent(g,sx,yTop,sz){
  const r=Math.random();
  if(r<0.32){
    const bd=BOXES[Math.floor(Math.random()*BOXES.length)];
    const box=new THREE.Mesh(bd.geo,bd.mat);
    box.position.set(sx,yTop,sz); box.rotation.y=(Math.random()-0.5)*0.5;
    g.add(box);
  } else if(r<0.52){
    /* a specimen jar: turned glass with a shoulder and a lid, the liquid long
       since gone to a cloudy stain at the bottom */
    const jar=new THREE.Mesh(JAR_GEO,jarGlassMat);
    jar.position.set(sx,yTop,sz); g.add(jar);
    const lid=new THREE.Mesh(JAR_LID_GEO,accentBrass);
    lid.position.set(sx,yTop,sz); g.add(lid);
    const dregs=new THREE.Mesh(JAR_DREGS_GEO,jarDregsMat);
    dregs.position.set(sx,yTop+0.006,sz); g.add(dregs);
  } else if(r<0.78){
    /* an hourglass, long since run out */
    const hg=new THREE.Group();
    for(const cy of[0.01,0.27]){
      const cap=new THREE.Mesh(new THREE.CylinderGeometry(0.075,0.075,0.02,10),accentWood);
      cap.position.y=cy; hg.add(cap);
    }
    for(let i=0;i<3;i++){
      const a=i/3*Math.PI*2;
      const rod=new THREE.Mesh(new THREE.CylinderGeometry(0.008,0.008,0.26,5),accentWood);
      rod.position.set(Math.cos(a)*0.062,0.14,Math.sin(a)*0.062); hg.add(rod);
    }
    for(const[cy,flip]of[[0.085,0],[0.195,Math.PI]]){
      const cone=new THREE.Mesh(new THREE.ConeGeometry(0.055,0.105,10),hourGlassMat);
      cone.position.y=cy; cone.rotation.x=flip; hg.add(cone);
    }
    /* the sand, all of it, in the bottom bulb */
    const sand=new THREE.Mesh(new THREE.ConeGeometry(0.042,0.05,10),sandMat);
    sand.position.y=0.057; hg.add(sand);
    hg.position.set(sx,yTop,sz); hg.rotation.y=Math.random()*Math.PI*2;
    g.add(hg);
  } else {
    /* a candlestick, burnt to a stub or never lit at all */
    const cs=new THREE.Group();
    const dish=new THREE.Mesh(new THREE.CylinderGeometry(0.055,0.07,0.018,10),accentBrass);
    dish.position.y=0.009; cs.add(dish);
    const stem=new THREE.Mesh(new THREE.CylinderGeometry(0.012,0.018,0.09,8),accentBrass);
    stem.position.y=0.062; cs.add(stem);
    const ch=0.04+Math.random()*0.11;
    const candle=new THREE.Mesh(new THREE.CylinderGeometry(0.017,0.019,ch,8),candleMat);
    candle.position.y=0.107+ch/2; candle.rotation.z=(Math.random()-0.5)*0.12; cs.add(candle);
    cs.position.set(sx,yTop,sz); cs.rotation.y=Math.random()*Math.PI*2;
    g.add(cs);
  }
}

/* the stack's mouldings, as [proud of the board's edge, y]. Nothing here may
   pass +0.02: that is the face of the collision slab */
const NOSING=[[-0.03,-0.0275],[-0.03,-0.050],[-0.006,-0.044],[0.004,-0.030],[0.006,-0.004],[0,0.018],[-0.012,0.0275]];
const PLINTH=[[0.020,0],[0.020,0.078],[0.016,0.092],[0.007,0.100],[0.004,0.112],[-0.012,0.1275]];
const CORNICE=[[-0.020,1.772],[0.002,1.772],[0.002,1.800],[-0.006,1.806],[-0.006,1.846],[0.001,1.856],[0.013,1.872],[0.020,1.880],[0.020,1.902],[0.012,1.910]];
function shelfCarcass(run,backed){
  /* a double-sided open stack: a plinth and a cornice mitred right round it,
     boards with a rounded nosing, a chamfered stile standing over the board
     ends at every cell seam, and a framed end with two raised panels. The
     faces that look into the dark (undersides, back, partitions) wear the
     deeper stain, which is what gives the bays depth under one lamp. */
  const g=new THREE.Group(), n=run.cells.length, len=n*CELL, H=SHELF_H, D=SHELF_D, J=new Joiner(), I=new Joiner();
  const hx=len/2, hz=D/2, sd=run.cells[0].x*7.3+run.cells[0].y*3.1;
  BOARD_Y.forEach((by,lv)=>{
    const top=lv===4;
    if(!top) for(const s of[-1,1]) for(let i=0;i<n;i++){           // each bay's boards are its own timber
      const x0=-hx+i*CELL, x1=x0+CELL, a=s>0?0:-hz, b=s>0?hz:0;
      J.quad([x0,by+0.0275,b-(s>0?0.012:0)],[x1,by+0.0275,b-(s>0?0.012:0)],[x1,by+0.0275,a+(s<0?0.012:0)],[x0,by+0.0275,a+(s<0?0.012:0)],0,sd+lv*1.3+i*2.1+s);
    }
    if(lv>0) I.quad([-hx,by-0.0275,-hz],[hx,by-0.0275,-hz],[hx,by-0.0275,hz],[-hx,by-0.0275,hz],0,sd+lv);
    if(lv>0&&!top) J.ring(hx,hz,NOSING.map(([o,y])=>[o,by+y]),{sides:"ns",seed:sd+lv*2.7});
  });
  /* the seams: a partition across the stack, and the stile over its edge */
  for(let i=0;i<=n;i++){
    const x=-hx+i*CELL, w=0.045, z=hz+0.013, c=0.010, y0=0.11, y1=1.79;
    if(i>0) I.quad([x-0.02,y0,-hz],[x-0.02,y0,hz],[x-0.02,y1,hz],[x-0.02,y1,-hz],1,sd+i);
    if(i<n) I.quad([x+0.02,y0,hz],[x+0.02,y0,-hz],[x+0.02,y1,-hz],[x+0.02,y1,hz],1,sd+i+0.5);
    for(const s of[-1,1]){
      const P=(u,y,q)=>[x+u*s,y,q*s], S=(u0,q0,u1,q1,k)=>J.quad(P(u0,y0,q0),P(u1,y0,q1),P(u1,y1,q1),P(u0,y1,q0),1,sd+i*1.9+s+k);
      S(-w,hz-0.03,-w,z-c,0); S(-w,z-c,-w+c,z,0); S(-w+c,z,w-c,z,0); S(w-c,z,w,z-c,0); S(w,z-c,w,hz-0.03,0);
    }
  }
  if(backed) for(const s of[-1,1]) I.quad([-hx*s,0.1,0.02*s],[hx*s,0.1,0.02*s],[hx*s,H-0.03,0.02*s],[-hx*s,H-0.03,0.02*s],0,sd+s);
  J.ring(hx+0.012,hz,PLINTH,{seed:sd}); J.ring(hx+0.028,hz,CORNICE,{seed:sd+4});
  J.quad([-hx-0.04,1.910,hz+0.012],[hx+0.04,1.910,hz+0.012],[hx+0.04,1.910,-hz-0.012],[-hx-0.04,1.910,-hz-0.012],0,sd+5);
  /* the ends: rails and stiles round two raised panels */
  for(const s of[-1,1]){
    const X=hx+0.045, F=(u,v,q)=>[s*(X-0.026+q),v,-s*u], y0=0.11, y1=1.79, st=0.10, W=hz+0.003, M=1.06, R=0.045;
    const flat=(u0,u1,v0,v1,gr,k)=>J.quad(F(u0,v0,0.026),F(u1,v0,0.026),F(u1,v1,0.026),F(u0,v1,0.026),gr,sd+k+s);
    flat(-W,-W+st,y0,y1,1,0.2); flat(W-st,W,y0,y1,1,0.4);
    for(const[a,b]of[[y0,0.25],[M-R,M+R],[1.70,y1]]) flat(-W+st,W-st,a,b,2,a);
    for(const[a,b]of[[0.25,M-R],[M+R,1.70]])
      J.panel(2*(W-st),b-a,[[0,0.026],[0.012,0.010],[0.024,0.006],[0.075,0.020]],(u,v,q)=>F(u,v+(a+b)/2,q),sd+a*5+s);
  }
  g.add(J.mesh(shelfMat),I.mesh(shelfMatIn));
  /* the card holders: what shelf this is, if anyone still filed by it */
  const B=new Joiner();
  for(const s of[-1,1])for(const f of[-1,1]) B.box(0.062,0.05,0.006, s*len/2,1.34,f*(D/2+0.015),0,0,f>0?"-z":"+z");
  g.add(B.mesh(accentBrass));
  return g;
}
function makeShelfRun(run){
  /* the carcass (shelfCarcass), stocked: rows of spines with gaps, strays
     and library clutter between. Most runs carry a centre back panel. */
  const g=shelfCarcass(run,Math.random()<0.75), len=run.cells.length*CELL, H=SHELF_H, D=SHELF_D;
  /* ---- the books ----
     Thinned out, not stripped: every board keeps 0–20 volumes (≈8 on
     average) in small arrangements — lone survivors, short rows, a leaner,
     books left flat or open mid-read. Every occupied interval is recorded
     in run.occ so the floppy disks can later pick spots the books left
     open. */
  run.occ={};
  const occAt=(s,lv)=>run.occ[s+"|"+lv]||(run.occ[s+"|"+lv]=[]);
  const claim=(occ,x0,x1)=>{
    if(x0<-len/2+0.10||x1>len/2-0.10) return false;
    if(occ.some(([a,b])=>a<x1+0.06&&b>x0-0.06)) return false;
    occ.push([x0,x1]); return true;
  };
  /* every run has a character: a third are nearly stripped, a fifth are
     still stocked, and the rest sit between — the same thinning on every
     board read as one decorator's hand, not as years of neglect. Stocking
     scales with the board's LENGTH, and it is kept LOW: the disks the level
     sends you after lie on these boards, and at ~7,000 volumes (13 a metre
     on a full run) they were lost among the spines. */
  const rc=Math.random(), rate= rc<0.3? 0.18 : rc<0.8? 0.52 : 1.95, full=rate>1;
  for(let lv=0;lv<4;lv++){
  let budget=Math.round(len*rate*(0.6+Math.random()*0.8));
  let tries=Math.round(budget*1.5)+30;
  const yTop=BOARD_TOP(lv);
  while(budget>0&&tries-->0){
    const s=Math.random()<0.5?1:-1;
    const occ=occAt(s,lv), z=s*0.20;
    const x=rand(-len/2+0.35,len/2-0.35);
    const r=Math.random();
    if(r<(full?0.5:0.2)&&budget>=6){
      /* a proper shelf of them, spine to spine — sometimes with one gone,
         and the gap left where it was taken */
      const n=Math.min(budget,6+Math.floor(Math.random()*(full?14:8)));
      const row=[];let w=0;
      for(let i=0;i<n;i++){const des=pickBook();row.push(des);w+=des.tx;}
      const gapAt=Math.random()<0.4? 1+Math.floor(Math.random()*(n-2)) : -1;
      if(gapAt>=0) w+=0.05;
      if(!claim(occ,x-w/2-0.02,x+w/2+0.02)) continue;
      let bx=x-w/2;
      row.forEach((des,i)=>{
        if(i===gapAt) bx+=0.05;
        spawnBook(g,des,bx+des.tx/2,yTop,z+rand(-0.012,0.012),s,{yaw:(Math.random()-0.5)*0.03});
        bx+=des.tx;
      });
      budget-=n;
    } else if(r<0.40){
      /* a lone survivor, sometimes slumped sideways */
      const des=pickBook();
      if(!claim(occ,x-des.tx/2-0.02,x+des.tx/2+0.02)) continue;
      spawnBook(g,des,x,yTop,z,s,{lean:Math.random()<0.3?(Math.random()-0.5)*0.4:0});
      budget--;
    } else if(r<0.58){
      /* a tight little row, often with one more leaning on its end */
      const n=Math.min(budget,2+Math.floor(Math.random()*3));
      const row=[];let w=0;
      for(let i=0;i<n;i++){const des=pickBook();row.push(des);w+=des.tx;}
      const leanOne=budget>n&&Math.random()<0.55;
      const lw=leanOne? 0.14:0;
      if(!claim(occ,x-w/2-0.02,x+w/2+lw+0.02)) continue;
      let bx=x-w/2;
      for(const des of row){ spawnBook(g,des,bx+des.tx/2,yTop,z,s,{yaw:0}); bx+=des.tx; }
      budget-=n;
      if(leanOne){
        /* tilts back onto the row's end — the local lean sign flips with
           the side yaw so it always falls TOWARD the row in world space */
        const des=pickBook(), th=0.32+Math.random()*0.12;
        spawnBook(g,des,bx+des.tx/2+des.h*Math.sin(th)*0.85,yTop,z,s,{lean:-s*th,yaw:0});
        budget--;
      }
    } else if(r<0.72){
      /* left lying flat, cover up */
      const des=pickBook();
      if(!claim(occ,x-des.h/2-0.02,x+des.h/2+0.02)) continue;
      spawnBook(g,des,x,yTop,z,s,{flat:true,yaw:(Math.random()-0.5)*0.3});
      budget--;
    } else if(r<0.85){
      /* a small abandoned stack */
      const n=Math.min(budget,2+Math.floor(Math.random()*2));
      if(!claim(occ,x-0.17,x+0.17)) continue;
      let lift=0;
      for(let i=0;i<n;i++){
        const des=pickBook();
        spawnBook(g,des,x+rand(-0.02,0.02),yTop,z+rand(-0.02,0.02),s,
          {flat:true,lift,yaw:(Math.random()-0.5)*0.4});
        lift+=des.tx;
      }
      budget-=n;
    } else if(r<0.94&&budget>=2){
      /* bookends still clamping the last few spines upright: thin brushed
         plates, each with a foot tongue the end books actually stand on */
      const n=Math.min(budget,2+Math.floor(Math.random()*3));
      const row=[];let w=0;
      for(let i=0;i<n;i++){const des=pickBook();row.push(des);w+=des.tx;}
      if(!claim(occ,x-w/2-0.06,x+w/2+0.06)) continue;
      for(const side of[-1,1]){
        const ex=x+side*(w/2+0.006);
        const up=new THREE.Mesh(new THREE.BoxGeometry(0.012,0.16,0.125),bookendMat);
        up.position.set(ex,yTop+0.004+0.08,z); g.add(up);
        const ft=new THREE.Mesh(new THREE.BoxGeometry(0.10,0.004,0.125),bookendMat);
        ft.position.set(ex-side*0.044,yTop+0.002,z); g.add(ft);
      }
      let bx=x-w/2;
      for(const des of row){
        spawnBook(g,des,bx+des.tx/2,yTop,z,s,{yaw:0,lift:0.004});
        bx+=des.tx;
      }
      budget-=n;
    } else {
      /* abandoned open, mid-read — the spread is 2·od wide, so the claim has
         to carry BOOK_S with it or the next arrangement lands on top of it */
      if(!claim(occ,x-0.23,x+0.23)) continue;
      const ob=OPEN_BOOK.clone();
      ob.position.set(x,yTop,z);
      ob.rotation.y=(s>0?Math.PI:0)+(Math.random()-0.5)*0.5;
      g.add(ob);
      budget--;
    }
  }
  }
  /* sparse non-book clutter — a couple of things per run at most */
  const nAcc=Math.random()<0.7? 1+Math.floor(Math.random()*2):0;
  for(let i=0;i<nAcc;i++){
    const s=Math.random()<0.5?1:-1, lv=1+Math.floor(Math.random()*3);
    const occ=occAt(s,lv), yTop=BOARD_TOP(lv);
    const x=rand(-len/2+0.35,len/2-0.35);
    if(!claim(occ,x-0.18,x+0.18)) continue;
    placeAccent(g,x,yTop,s*0.20+rand(-0.03,0.03));
  }
  /* temporal decay: a board off its cleats, one end down on the plinth, in
     a bottom bay the books left bare (disks never lie that low) */
  if(Math.random()<0.30){
    const want=rand(-len/2+2,len/2-2), tilt=0.075+Math.random()*0.02, yaw=(Math.random()-0.5)*0.03, B=CELL*0.86;
    const bare=run.cells.map((c,i)=>-len/2+(i+0.5)*CELL)
      .filter(x=>[1,-1].every(s=>!occAt(s,0).some(([a,b])=>a<x+B/2&&b>x-B/2)))
      .sort((a,b)=>Math.abs(a-want)-Math.abs(b-want));
    if(bare.length){
      const J=new Joiner(); J.box(B,0.05,D*0.42, 0,0,D*0.26,0,want);
      const fall=J.mesh(shelfMat);
      fall.position.set(bare[0],BOARD_TOP(0)+0.03+B/2*Math.sin(tilt),0);
      fall.rotation.set(0,yaw,tilt); g.add(fall);
    }
  }
  /* world placement: centre of the run */
  const a=run.cells[0], b=run.cells[run.cells.length-1];
  const pa=cellToWorld2(a.x,a.y), pb=cellToWorld2(b.x,b.y);
  g.position.set((pa.x+pb.x)/2,0,(pa.z+pb.z)/2);
  if(run.axis===1) g.rotation.y=Math.PI/2;
  return g;
}
/* a heavy reading table: just tall enough, easily wide and long enough to
   crouch under: a boarded top in a rounded border, a deep apron carrying a
   bead, and chamfered legs that taper to a spade foot.
   NOTHING GOES UNDER IT. The obvious next move is stretchers between the
   legs, and it is wrong: a table cell is passable to a crouched player and
   the collision island is a plain 3.1m square, so a bar down at shin height
   is a bar you crawl straight through while hiding under the only cover in
   the room. The apron carries the visual weight instead. */
const TABLE_W=3.6, TABLE_D=3.0, TABLE_Y=1.3;
const TABLE_EDGE=[[-0.09,1.255],[0.012,1.255],[0.027,1.267],[0.032,1.288],[0.027,1.314],[0.012,1.332],[-0.004,1.3375],[-0.075,1.3375]];
const TABLE_APRON=[[-0.03,1.041],[0,1.041],[0.009,1.050],[0.009,1.062],[0,1.071],[0,1.26]];
const TABLE_LEG=[[-0.024,0],[-0.016,0.022],[-0.016,0.10],[-0.030,0.118],[-0.002,1.005],[0.004,1.012],[0.004,1.028],[0,1.036],[0,1.255]];
function makeTable(){
  const g=new THREE.Group(), J=new Joiner(), I=new Joiner(), hx=TABLE_W/2, hz=TABLE_D/2;
  /* five boards inside a mitred, rounded border, a V between each pair */
  const nb=5, x=hx-0.075, z=hz-0.075, bw=2*z/nb, y=TABLE_Y+0.0375, v=0.004;
  for(let i=0;i<nb;i++){
    const z0=-z+bw*i, z1=z0+bw;
    J.quad([-x,y,z1-v],[x,y,z1-v],[x,y,z0+v],[-x,y,z0+v],0,i*3.7+1);
    if(i<nb-1){ I.quad([-x,y-0.007,z1],[x,y-0.007,z1],[x,y,z1-v],[-x,y,z1-v],0,i); I.quad([-x,y,z1+v],[x,y,z1+v],[x,y-0.007,z1],[-x,y-0.007,z1],0,i); }
  }
  J.ring(hx,hz,TABLE_EDGE,{seed:2});
  J.ring(hx-0.128,hz-0.128,TABLE_APRON,{seed:5});
  /* what you look up at from under it: the boards' backs, two battens, the
     apron's inner face */
  I.quad([-hx,1.262,-hz],[hx,1.262,-hz],[hx,1.262,hz],[-hx,1.262,hz],0,9);
  for(const s of[-1,1]) I.box(0.09,0.05,TABLE_D-0.32, s*0.62,1.237,0,2,s,"+y+z-z");
  I.ring(hx-0.158,hz-0.158,[[0,1.262],[0,1.041]],{seed:7});
  for(const[sx,sz]of[[-1,-1],[1,-1],[-1,1],[1,1]])
    J.ring(0.07,0.07,TABLE_LEG,{cx:sx*(hx-0.18),cz:sz*(hz-0.18),ch:0.013,up:1,seed:sx*2+sz});
  g.add(J.mesh(deskMat),I.mesh(shelfMatIn));
  return g;
}
function makeChair(wrapped){
  const g=new THREE.Group(), J=new Joiner();
  /* the seat: a rounded edge on every side, dished a finger's depth */
  J.ring(0.225,0.215,[[-0.03,0.446],[0,0.450],[0.006,0.464],[0.003,0.482],[-0.012,0.4925],[-0.035,0.491],[-0.10,0.482]],{seed:1});
  J.quad([-0.125,0.482,0.115],[0.125,0.482,0.115],[0.125,0.482,-0.115],[-0.125,0.482,-0.115],2,3);
  J.ring(0.198,0.192,[[-0.02,0.392],[0,0.392],[0,0.448]],{seed:4});
  /* legs taper to the floor; the back pair carries on up as the stiles */
  const leg=(sx,z,h,seed)=>J.ring(0.021,0.021,h,{cx:sx*0.19,cz:z,up:1,seed});
  for(const s of[-1,1]){
    leg(s,0.178,[[-0.008,0],[0.002,0.36],[0.002,0.448]],s);
    leg(s,-0.19,[[-0.008,0],[0.002,0.40],[0.002,0.60],[-0.004,1.0]],s*3);
    J.box(0.022,0.028,0.33, s*0.19,0.17,-0.006,2,s*5,"+z-z");
  }
  J.box(0.36,0.026,0.022, 0,0.17,-0.03,0,6,"+x-x");
  /* two bowed slats and a deeper crest, sprung back between the stiles */
  for(const[y0,y1,seed]of[[0.60,0.675,1],[0.76,0.835,2],[0.92,1.03,3]]){
    const crest=y1>1, W=crest? 0.222 : 0.18, bow=t=>-0.19-0.028*(1-t*t), t2=0.010;
    for(let k=0;k<4;k++){
      const a=-1+k*0.5, b=a+0.5, za=bow(a), zb=bow(b), xa=a*W, xb=b*W, ya=y1-(crest? 0.022*a*a : 0), yb=y1-(crest? 0.022*b*b : 0);
      const na=-0.056*a/W, nb=-0.056*b/W, N=(q,s)=>{ const l=Math.hypot(q,1); return [q/l*s,0,s/l]; };
      J.quad([xa,y0,za+t2],[xb,y0,zb+t2],[xb,yb,zb+t2],[xa,ya,za+t2],0,seed,[N(na,1),N(nb,1),N(nb,1),N(na,1)]);
      J.quad([xb,y0,zb-t2],[xa,y0,za-t2],[xa,ya,za-t2],[xb,yb,zb-t2],0,seed+0.5,[N(nb,-1),N(na,-1),N(na,-1),N(nb,-1)]);
      J.quad([xa,ya,za+t2],[xb,yb,zb+t2],[xb,yb,zb-t2],[xa,ya,za-t2],0,seed);
    }
    if(crest) for(const s of[-1,1]) J.box(0.002,0.088,0.02, s*W,0.964,-0.19,1,s,s>0?"-x+y-y":"+x+y-y");
  }
  g.add(J.mesh(deskMat));
  if(wrapped) g.add(makeChairWrap());
  return g;
}
/* a library ladder: tapered stiles, flat treads housed into them that sit
   level once it leans, brass hooks over the top of the stack and rubber
   shoes at the foot */
const HOOK_GEO=new THREE.TorusGeometry(0.05,0.010,5,7,Math.PI);
function makeLadder(){
  const g=new THREE.Group(), H=LADDER_H, J=new Joiner(); g.userData.prop="ladder";
  for(const sx of[-0.27,0.27]){
    J.ring(0.025,0.0425,[[-0.005,0.03],[0,H*0.6],[0,H-0.012],[-0.010,H]],{cx:sx,ch:0.007,up:1,seed:sx*9});
    J.quad([sx-0.015,H,0.0325],[sx+0.015,H,0.0325],[sx+0.015,H,-0.0325],[sx-0.015,H,-0.0325],2,1);
    const shoe=new THREE.Mesh(new THREE.BoxGeometry(0.066,0.05,0.1),cartRubberMat);
    shoe.position.set(sx,0.025,0); g.add(shoe);
    const hk=new THREE.Mesh(HOOK_GEO,accentBrass);
    hk.rotation.y=-Math.PI/2; hk.position.set(sx,H-0.02,0.05); g.add(hk);
  }
  const T=[[-0.034,-0.013],[0.040,-0.013],[0.048,-0.005],[0.048,0.005],[0.040,0.013],[-0.040,0.013],[-0.040,-0.013]];
  for(let i=0;i<6;i++){
    J.m=new THREE.Matrix4().makeRotationX(-LADDER_LEAN).setPosition(0,0.24+i*0.31,0);
    J.strip(-0.246,0.246,T,i*1.7);
  }
  J.m=null;
  g.add(J.mesh(deskMat));
  /* leant against the stack. YXZ so the lean happens AFTER the yaw — in
     the default XYZ order the tilt lands in world space and every ladder
     leans toward world −z whichever way it faces */
  g.rotation.order="YXZ";
  g.rotation.x=LADDER_LEAN;
  return g;
}
/* the reading stands: a moulded foot, a turned column, and a slanted desk
   with the ledge along its low edge that stops the book sliding off */
const COLUMN_GEO=(()=>{
  const p=[[0.074,0.112],[0.086,0.122],[0.086,0.146],[0.062,0.160],[0.056,0.176],[0.068,0.200],[0.070,0.230],[0.056,0.300],[0.047,0.56],
           [0.043,0.90],[0.052,0.915],[0.052,0.932],[0.043,0.945],[0.046,1.00],[0.074,1.06],[0.088,1.09]];
  const g=new THREE.LatheGeometry(p.map(q=>new THREE.Vector2(q[0],q[1])),12), uv=g.attributes.uv, P=g.attributes.position;
  for(let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)*0.45,P.getY(i)/0.9);
  return g;
})();
function makeLectern(){
  const g=new THREE.Group(), J=new Joiner();
  J.ring(0.25,0.25,[[0,0],[0,0.034],[-0.006,0.044],[-0.028,0.052],[-0.036,0.066],[-0.036,0.082],[-0.060,0.094],[-0.170,0.112],[-0.25,0.112]],{seed:1});
  g.add(new THREE.Mesh(COLUMN_GEO,deskMat));
  J.m=new THREE.Matrix4().makeRotationX(-0.25).setPosition(0,1.16,0);
  J.ring(0.31,0.24,[[-0.05,-0.034],[-0.012,-0.034],[-0.008,-0.022],[0,-0.014],[0,0.012],[-0.008,0.020]],{seed:3});
  J.quad([-0.302,0.020,0.232],[0.302,0.020,0.232],[0.302,0.020,-0.232],[-0.302,0.020,-0.232],0,4);
  J.quad([-0.26,-0.034,-0.19],[0.26,-0.034,-0.19],[0.26,-0.034,0.19],[-0.26,-0.034,0.19],0,5);
  J.box(0.60,0.030,0.022, 0,0.034,-0.216,0,6,"-y");
  J.m=null;
  g.add(J.mesh(deskMat));
  /* some still hold what their reader walked away from */
  if(OPEN_BOOK&&Math.random()<0.4){
    const ob=OPEN_BOOK.clone();
    ob.position.set(0,1.185,0);
    ob.rotation.x=-0.25; ob.rotation.z=(Math.random()-0.5)*0.1;
    g.add(ob);
  }
  return g;
}
/* ---- the display forms ----
   A cylinder with a sphere on it, a sphere for a head and a stick for an
   arm: a snowman on a pole, and the least convincing thing on the floor.
   A dress form is a PROFILE — hip, waist, bust, the shoulder slope and the
   sharp cut at the neck — and turning that profile is the whole difference,
   exactly as it was for the almond water bottle. Everything here is turned:
   the body, the head, the cast base, the collars on the pole. The arms are
   the one exception, and they are jointed rather than a single peg, because
   a straight stick hanging off a shoulder is a broom handle.
   Every lathe CLOSES at both poles (radius 0.001): an open ring on a
   backface-culled shell is a hole you see straight through, which is what
   put a window in the spider's face.
   texMannequin is fitted, u around and v base→neck, so its two mould
   parting seams land where a real two-part shell's do. */
/* the shell is a MATT painted fibreglass: at the old specular a warm light
   turned every form in the room into polished brass */
const mannequinMat=new THREE.MeshPhongMaterial({map:texMannequin, color:0x9a958d,
  specular:0x1c1b18, shininess:9});
const mannequinDark=new THREE.MeshPhongMaterial({map:texMannequin, color:0x5c564c,
  specular:0x141310, shininess:7});
const mannequinIron=new THREE.MeshPhongMaterial({color:0x3b3a37, specular:0x2a2c2e, shininess:26});
/* r at t up the body, as a fraction of the widest point. The SHOULDER is
   the load-bearing part of this list: the first pass ran the radius down
   smoothly from the chest to the neck, and a smooth taper to a point is a
   chess piece. A form holds its width to t≈0.86 and then falls off a
   cliff, and that cliff is the shoulder line. */
const FORM_PROFILE=[[0.001,0.00],[0.62,0.004],[0.94,0.030],[1.00,0.085],[0.97,0.19],
                    [0.88,0.30],[0.79,0.40],[0.82,0.49],[0.93,0.59],[1.00,0.68],
                    [1.00,0.78],[0.97,0.845],[0.86,0.875],[0.58,0.905],[0.33,0.94],
                    [0.26,0.975],[0.001,1.00]];
/* the head: an egg with a jaw, closed top and bottom */
const HEAD_PROFILE=[[0.001,0.00],[0.30,0.03],[0.52,0.12],[0.68,0.26],[0.78,0.44],
                    [0.80,0.60],[0.72,0.76],[0.52,0.90],[0.28,0.975],[0.001,1.00]];
const lathe=(prof,R,H,seg)=>new THREE.LatheGeometry(
  prof.map(([r,t])=>new THREE.Vector2(r*R,t*H)), seg||18);
function makeMannequin(){
  const g=new THREE.Group(); g.userData.prop="mannequin";
  const mat=Math.random()<0.76? mannequinMat : mannequinDark;
  const poleH=0.58+Math.random()*0.22, torsoH=0.66+Math.random()*0.13;
  const build=0.90+Math.random()*0.28;             // slender → broad
  /* a real form is ~0.42m across the shoulders. At the old 0.168 base it
     was 0.34 wide over a 0.7m body, which is a skittle. */
  const R=0.208*build;
  const iron=[], skin=[];
  /* the cast base: a turned disc with a cove rising into the pole boss */
  iron.push(new THREE.Mesh(new THREE.LatheGeometry([
    new THREE.Vector2(0.001,0),new THREE.Vector2(0.255,0),new THREE.Vector2(0.262,0.012),
    new THREE.Vector2(0.245,0.026),new THREE.Vector2(0.14,0.036),new THREE.Vector2(0.075,0.058),
    new THREE.Vector2(0.055,0.088),new THREE.Vector2(0.001,0.092)],20)));
  /* two-stage pole with a knurled collar and the thumbscrew nobody undid */
  const lower=new THREE.Mesh(new THREE.CylinderGeometry(0.021,0.023,poleH*0.55,10));
  lower.position.y=0.05+poleH*0.275; iron.push(lower);
  const upper=new THREE.Mesh(new THREE.CylinderGeometry(0.016,0.016,poleH*0.52,10));
  upper.position.y=0.05+poleH*0.74; iron.push(upper);
  const collar=new THREE.Mesh(new THREE.CylinderGeometry(0.030,0.030,0.036,12));
  collar.position.y=0.05+poleH*0.55; iron.push(collar);
  const screw=new THREE.Mesh(new THREE.CylinderGeometry(0.008,0.008,0.05,8));
  screw.rotation.z=Math.PI/2; screw.position.set(0.03,0.05+poleH*0.55,0); iron.push(screw);
  const wing=new THREE.Mesh(new THREE.BoxGeometry(0.008,0.028,0.014));
  wing.position.set(0.054,0.05+poleH*0.55,0); iron.push(wing);
  /* the body, on its own slump */
  const tg=new THREE.Group(); tg.position.y=0.05+poleH; g.add(tg);
  tg.rotation.x=(Math.random()-0.5)*0.14; tg.rotation.z=(Math.random()-0.5)*0.18;
  tg.rotation.y=Math.random()*Math.PI*2;
  const torso=new THREE.Mesh(lathe(FORM_PROFILE,R,torsoH,22));
  torso.scale.z=0.63; tg.add(torso); skin.push(torso);
  /* arms: shoulder → elbow → wrist, each joint a real break in the line.
     Each one independently still attached. */
  const shY=torsoH*0.855, shR=R*0.93;
  for(const sx of[-1,1]) if(Math.random()<0.6){
    const ag=new THREE.Group();
    ag.position.set(sx*shR,shY,0);
    ag.rotation.order="YXZ";
    ag.rotation.z=sx*(0.10+Math.random()*0.18);
    ag.rotation.x=(Math.random()-0.5)*0.3;
    tg.add(ag);
    const uL=0.27+Math.random()*0.04;
    const ball=new THREE.Mesh(new THREE.SphereGeometry(0.056,10,8));
    ball.scale.set(1,0.86,1); ag.add(ball); skin.push(ball);
    const up=new THREE.Mesh(new THREE.CylinderGeometry(0.050,0.038,uL,9));
    up.position.y=-uL/2; ag.add(up); skin.push(up);
    const eg=new THREE.Group(); eg.position.y=-uL; ag.add(eg);
    eg.rotation.x=-(0.14+Math.random()*0.55);      // the elbow, never locked
    const el=new THREE.Mesh(new THREE.SphereGeometry(0.040,9,8));
    eg.add(el); skin.push(el);
    const fL=0.25+Math.random()*0.04;
    const fore=new THREE.Mesh(new THREE.CylinderGeometry(0.037,0.026,fL,9));
    fore.position.y=-fL/2; eg.add(fore); skin.push(fore);
    /* and a bare wrist peg where the hand should have gone */
    const wr=new THREE.Mesh(new THREE.CylinderGeometry(0.018,0.014,0.055,8));
    wr.position.y=-fL-0.022; eg.add(wr); skin.push(wr);
  }
  /* the head. Turned, closed, faceless — with just enough of a nose that an
     egg on a neck resolves as looking somewhere. It has to be SMALL and
     sunk into the skull: at 22×55mm and standing clear of the surface it
     stopped being a nose and became a beak. */
  const makeHead=()=>{
    const hg=new THREE.Group();
    const hd=new THREE.Mesh(lathe(HEAD_PROFILE,0.118,0.245,18));
    hd.scale.set(0.90,1,0.96); hg.add(hd); skin.push(hd);
    const nose=new THREE.Mesh(new THREE.ConeGeometry(0.017,0.032,7));
    nose.rotation.x=Math.PI/2*0.86; nose.position.set(0,0.140,0.083); hg.add(nose); skin.push(nose);
    return hg;
  };
  const neck=new THREE.Mesh(new THREE.CylinderGeometry(0.030,0.048,0.105,10));
  neck.position.y=torsoH+0.042; tg.add(neck); skin.push(neck);
  /* the packaging is decided FIRST, because it constrains the head: a form
     still sealed in its film cannot have its head lying on the floor
     outside the bag, and the two rolled independently the first time */
  const wrapped=Math.random()<0.24;
  const r=wrapped? Math.random()*0.84 : Math.random();
  if(r<0.66){
    const hg=makeHead();
    hg.position.y=torsoH+0.088;
    hg.rotation.y=(Math.random()-0.5)*1.7;         // looking somewhere. Not at you. Probably.
    hg.rotation.z=(Math.random()-0.5)*0.22;
    tg.add(hg);
  } else if(r<0.84){
    /* the head came off, and lies on the floor beside the base. It rests on
       its own widest radius — parked at a fixed 0.115 it floated, and an
       egg hovering 2cm off a carpet reads as a dropped plate. */
    const hg=makeHead();
    const a=Math.random()*Math.PI*2, dd=0.34+Math.random()*0.26;
    hg.position.set(Math.sin(a)*dd,0.118*0.90,Math.cos(a)*dd);
    hg.rotation.set(Math.PI*0.5,Math.random()*7,(Math.random()-0.5)*0.5);
    g.add(hg);
  } else {
    /* neither: a turned finial capping the neck, the way an unused form
       leaves the factory */
    const fin=new THREE.Mesh(new THREE.LatheGeometry([
      new THREE.Vector2(0.001,0),new THREE.Vector2(0.034,0.004),new THREE.Vector2(0.024,0.022),
      new THREE.Vector2(0.038,0.048),new THREE.Vector2(0.022,0.070),new THREE.Vector2(0.001,0.078)],12));
    fin.position.y=torsoH+0.092; tg.add(fin); iron.push(fin);
  }
  /* two merged meshes, whatever the variant rolled: the shell and the iron.
     mergeStatic bakes each part's world matrix, so the slump, the arm poses
     and the non-uniform torso scale all come along — but ONLY if the pose
     groups above them are current. Object3D.updateMatrixWorld reads its
     PARENT's matrixWorld and does not walk up to build it, so without this
     one call every limb merges at the body's origin. */
  g.updateMatrixWorld(true);
  const merged=[];
  for(const[arr,m]of[[skin,mat],[iron,mannequinIron]]){
    if(!arr.length) continue;
    merged.push(mergeStatic(arr,m));
    for(const p of arr) p.geometry.dispose();
  }
  for(const c of[...g.children]) g.remove(c);      // the pose groups have done their job
  for(const m of merged) g.add(m);
  /* a few are still in their packaging */
  if(wrapped) g.add(makeWrap(0.60,0.48,poleH+torsoH+0.30));
  return g;
}
/* ---- the returns trolley ----
   It was eleven bare boxes wearing one flat grey — no finish, no formed
   edges, and four discs lying on their sides for castors, which is the
   detail that decided the whole object read as a shelf unit somebody had
   drawn wheels on. A book truck is SHEET STEEL: every edge of it is folded
   over, which is both how it gets its stiffness and the only reason it
   catches a light at all. So each deck here is a plate with a hemmed lip
   turned down on both long edges, the ends are pressed panels with a swage
   across them, the corners take real rubber bumpers, and each castor is a
   top plate + swivel + fork + a rubber tyre on a hub.
   Three merged draws (paint · rubber · bright steel) plus the load, where
   the old one cost eleven before a single book went on it. */
/* Institutional enamel, and DESATURATED — the first pass offered an oxide
   red, and a warm saturated tint over a bright map turns a hemmed steel
   deck into an orange plank: the whole truck read as joinery, in a room
   that is already made of joinery. Nothing here can be mistaken for wood. */
const cartPaintMats=[0x9aa39c,0x7c848c,0xa5a29a].map(c=>new THREE.MeshPhongMaterial(
  {map:texCartPaint, color:c, specular:0x35383a, shininess:34}));
const cartRubberMat=new THREE.MeshPhongMaterial({color:0x1b1c1e, specular:0x2a2c2e, shininess:14});
const cartSteelMat=new THREE.MeshPhongMaterial({map:texBrushed, color:0xa8aeb4,
  specular:0x8a9096, shininess:70});
const DECKS=[0.175,0.535,0.895];
/* the truck grows with the books. Its decks are 0.36 apart, which leaves
   0.34 of clear height between them — a volume standing on one at the new
   BOOK_S is 0.363 and would push its head straight through the deck above.
   Rather than re-typing thirty literals, the whole structure is scaled at
   the merge (positions AND geometry), and the load is placed in the scaled
   frame; the books themselves are already at BOOK_S and must NOT be scaled
   a second time, which is why they go on after the merge, unscaled. */
const CART_S=1.10;
const CART_R=0.52*CART_S;                     // its floor-population keep-out
function makeBookCart(){
  const g=new THREE.Group(); g.userData.prop="cart";
  const paint=[], rubber=[], steel=[];
  /* every painted box maps its finish at one world scale, so a 0.9m panel
     and an 18mm lip carry the same enamel */
  const pbox=(w,h,d,x,y,z)=>{
    const m=new THREE.Mesh(scaleBoxUV(new THREE.BoxGeometry(w,h,d),w,h,d,0.5));
    m.position.set(x,y,z); paint.push(m); return m;
  };
  const FRAME_B=0.115, TOP=0.965;                 // frame underside / top of the ends
  /* the two end panels: a skin, a rolled rib all the way round it, and a
     pressed swage across the middle. The rib is what stops a 3mm plate
     reading as card. */
  for(const sx of[-1,1]){
    const ex=sx*0.455;
    pbox(0.028,TOP-FRAME_B,0.50, ex,(TOP+FRAME_B)/2,0);
    for(const ey of[FRAME_B+0.022,TOP-0.022])     // top & bottom rails of the rib
      pbox(0.040,0.044,0.50, ex,ey,0);
    for(const ez of[-0.23,0.23])                  // and its stiles
      pbox(0.040,TOP-FRAME_B,0.044, ex,(TOP+FRAME_B)/2,ez);
    pbox(0.038,0.030,0.46, ex,(TOP+FRAME_B)/2,0); // the swage
  }
  /* the decks. Plate + a hem folded DOWN on each long edge — the shadow
     under that hem is most of what says "formed" rather than "cut". */
  for(const sy of DECKS){
    pbox(0.88,0.020,0.50, 0,sy,0);
    for(const sz of[-0.24,0.24]) pbox(0.88,0.046,0.018, 0,sy-0.031,sz);
  }
  /* the top deck alone gets retaining rails, standing proud */
  for(const sz of[-0.245,0.245]) pbox(0.88,0.052,0.020, 0,DECKS[2]+0.036,sz);
  /* a bottom apron tying the ends together under the lowest deck */
  for(const sz of[-0.235,0.235]) pbox(0.90,0.055,0.020, 0,FRAME_B+0.030,sz);
  /* corner bumpers: rubber, full height, and the reason a real truck can be
     driven into a shelf end for thirty years without marking either */
  for(const sx of[-1,1])for(const sz of[-1,1]){
    const b=new THREE.Mesh(new THREE.CylinderGeometry(0.019,0.019,TOP-FRAME_B,10));
    b.position.set(sx*0.452,(TOP+FRAME_B)/2,sz*0.245); rubber.push(b);
  }
  /* the push handle: a bent tube, so the corners are ELBOWS. Two uprights,
     two quarter-torus bends and a crossbar, with a grip sleeve on it. */
  const HX=0.455, HZ=0.20, HY=TOP+0.20, EB=0.055;   // elbow radius
  for(const sz of[-1,1]){
    const pl=HY-EB-TOP;
    const post=new THREE.Mesh(new THREE.CylinderGeometry(0.016,0.016,pl,10));
    post.position.set(HX,TOP+pl/2,sz*HZ); steel.push(post);
    /* a TorusGeometry sweeps in its own XY plane from +x toward +y. Turning
       it about Y by ∓90° swings that +x end onto ±z: the arc then leaves the
       upright travelling vertically and arrives at the crossbar travelling
       along z, which is exactly a bend. Get the sign wrong on one side and
       that elbow curls out into the room. */
    const el=new THREE.Mesh(new THREE.TorusGeometry(EB,0.016,7,9,Math.PI/2));
    el.rotation.y=sz>0? -Math.PI/2 : Math.PI/2;
    el.position.set(HX,HY-EB,sz*(HZ-EB));
    steel.push(el);
  }
  const bar=new THREE.Mesh(new THREE.CylinderGeometry(0.016,0.016,2*(HZ-EB),10));
  bar.rotation.x=Math.PI/2; bar.position.set(HX,HY,0); steel.push(bar);
  const grip=new THREE.Mesh(new THREE.CylinderGeometry(0.023,0.023,0.26,12));
  grip.rotation.x=Math.PI/2; grip.position.set(HX,HY,0); rubber.push(grip);
  /* castors. Two rigid under the far end, two swivel under the handle —
     and the swivel pair is left wherever it was last shoved. */
  for(const[sx,sz]of[[-1,-1],[-1,1],[1,-1],[1,1]]){
    const cg=new THREE.Group();
    cg.position.set(sx*0.375,0,sz*0.19);
    cg.rotation.y=sx>0? (Math.random()-0.5)*2.4 : 0;   // only the swivels wander
    g.add(cg);
    const plate=new THREE.Mesh(new THREE.BoxGeometry(0.072,0.008,0.072));
    plate.position.y=FRAME_B-0.004; cg.add(plate); steel.push(plate);
    const king=new THREE.Mesh(new THREE.CylinderGeometry(0.020,0.024,0.030,10));
    king.position.y=FRAME_B-0.023; cg.add(king); steel.push(king);
    const off=sx>0? 0.016:0;                      // a swivel castor trails its axle
    for(const fs of[-1,1]){                       // the fork cheeks
      const ch=new THREE.Mesh(new THREE.BoxGeometry(0.012,0.060,0.046));
      ch.position.set(fs*0.033,0.062,-off); cg.add(ch); steel.push(ch);
    }
    const axle=new THREE.Mesh(new THREE.CylinderGeometry(0.006,0.006,0.078,6));
    axle.rotation.z=Math.PI/2; axle.position.set(0,0.050,-off); cg.add(axle); steel.push(axle);
    const tyre=new THREE.Mesh(new THREE.CylinderGeometry(0.050,0.050,0.030,14));
    tyre.rotation.z=Math.PI/2; tyre.position.set(0,0.050,-off); cg.add(tyre); rubber.push(tyre);
    for(const hs of[-1,1]){
      const hub=new THREE.Mesh(new THREE.CylinderGeometry(0.024,0.024,0.006,10));
      hub.rotation.z=Math.PI/2; hub.position.set(hs*0.017,0.050,-off); cg.add(hub); steel.push(hub);
    }
  }
  /* blow the structure up to CART_S before anything is baked. The castor
     groups are real parents, so they take the factor on their own transform
     and their children ride it; every other part is still unparented, so it
     takes both its offset and its size directly. */
  for(const c of g.children){ c.position.multiplyScalar(CART_S); c.scale.setScalar(CART_S); }
  for(const arr of[paint,rubber,steel])
    for(const m of arr) if(!m.parent){ m.position.multiplyScalar(CART_S); m.scale.setScalar(CART_S); }
  g.updateMatrixWorld(true);                      // the castor groups carry a pose
  const tint=cartPaintMats[Math.floor(Math.random()*cartPaintMats.length)];
  const built=[];
  for(const[arr,m]of[[paint,tint],[rubber,cartRubberMat],[steel,cartSteelMat]]){
    built.push(mergeStatic(arr,m));
    for(const p of arr) p.geometry.dispose();
  }
  for(const c of[...g.children]) g.remove(c);
  for(const m of built) g.add(m);
  /* its last load: 2–12 real volumes nobody reshelved — some standing
     (one usually slumped), the rest lying flat on the decks */
  let load=2+Math.floor(Math.random()*11);
  let guard=40;
  const used=[];                       // [deckY, x0, x1] claims
  while(load>0&&guard-->0){
    const sy=(DECKS[Math.floor(Math.random()*DECKS.length)]+0.010)*CART_S;
    const s=Math.random()<0.5?1:-1;
    const des=pickBook();
    const flat=Math.random()<0.35;
    const hw=flat? des.h/2+0.02 : des.tx/2+0.02;
    const half=0.36*CART_S;
    if(hw>=half) continue;                        // nothing this long lies across a deck
    const bx=rand(-half+hw,half-hw);
    if(used.some(([uy,a,b])=>uy===sy&&a<bx+hw&&b>bx-hw)) continue;
    used.push([sy,bx-hw,bx+hw]);
    spawnBook(g,des,bx,sy,rand(-0.08,0.08)*CART_S,s,
      flat? {flat:true,yaw:(Math.random()-0.5)*0.5}
          : {lean:Math.random()<0.5?(Math.random()-0.5)*0.5:0});
    load--;
  }
  /* the RETURNS card, in a real holder screwed to the end panel */
  const hold=new THREE.Mesh(new THREE.BoxGeometry(0.010,0.13*CART_S,0.44*CART_S),cartSteelMat);
  hold.position.set(0.474*CART_S,0.72*CART_S,0); g.add(hold);
  const plq=new THREE.Mesh(new THREE.PlaneGeometry(0.40*CART_S,0.10*CART_S),
    new THREE.MeshPhongMaterial({map:makeEndTextTexture("RETURNS"), transparent:true,
      specular:0x000000, shininess:1}));
  plq.position.set(0.480*CART_S,0.72*CART_S,0); plq.rotation.y=Math.PI/2;
  g.add(plq);
  g.rotation.z=(Math.random()-0.5)*0.02;
  return g;
}
/* ================= framed artwork =================
   Fourteen flat planes with a brown border drawn into the canvas. A picture
   on a wall is not an image — it is a MOULDING with an image inside it, and
   the three things that say so are all things a print cannot do: the frame
   is a profile that steps forward out of the wall and catches the strip
   lights along its top edge, the mat has a bevel cut through it that takes
   a different angle of light than the board around it, and there is GLASS,
   which is most of what anyone actually looks at on a picture.
   All of it is real geometry here, and none of it is expensive, because
   every piece's frame/mat/glass is merged ACROSS the whole room by material
   at the end of the hang: 34 pictures cost ~40 draws, where the 14 flat
   planes cost 14. The art plates stay individual — each is its own canvas. */
const texGilt=makeCanvas(128,128,(g,w,h)=>{
  g.fillStyle="#b89a54";g.fillRect(0,0,w,h);
  for(let i=0;i<420;i++){                        // the burnish, laid one way
    g.fillStyle=`rgba(${Math.random()<0.5?142:236},${Math.random()<0.5?116:214},${Math.random()<0.5?58:148},${0.06+Math.random()*0.16})`;
    g.fillRect(Math.random()*w,Math.random()*h,3+Math.random()*22,1);
  }
  /* rubbed back to the red bole — small and few, or at this repeat the
     moulding comes out polka-dotted */
  for(let i=0;i<16;i++){
    const x=Math.random()*w,y=Math.random()*h,r=1+Math.random()*2.5;
    g.beginPath();
    for(let k=0;k<=8;k++){
      const a=k/8*Math.PI*2, rr=r*(0.5+Math.random()*0.8);
      const px=x+Math.cos(a)*rr, py=y+Math.sin(a)*rr;
      k? g.lineTo(px,py) : g.moveTo(px,py);
    }
    g.closePath();
    g.fillStyle=`rgba(${118+Math.random()*30|0},${62+Math.random()*24|0},${40+Math.random()*20|0},${0.2+Math.random()*0.25})`;
    g.fill();
  }
  for(let i=0;i<150;i++){                        // craquelure: short and kinked
    let px=Math.random()*w, py=Math.random()*h, a=Math.random()*7;
    g.strokeStyle=`rgba(74,54,26,${0.14+Math.random()*0.24})`;g.lineWidth=0.7;
    g.beginPath();g.moveTo(px,py);
    for(let s=0;s<3;s++){
      a+=(Math.random()-0.5)*1.6;
      px+=Math.cos(a)*(3+Math.random()*6); py+=Math.sin(a)*(3+Math.random()*6);
      g.lineTo(px,py);
    }
    g.stroke();
  }
  for(let i=0;i<300;i++){                        // dust in the hollows
    g.fillStyle=`rgba(58,48,30,${0.05+Math.random()*0.14})`;
    g.fillRect(Math.random()*w,Math.random()*h,1,1);
  }
});
texGilt.wrapS=texGilt.wrapT=THREE.RepeatWrapping;
/* mat board: paper, so almost featureless on purpose — a fibre tooth and
   the foxing forty damp years puts on rag board, and nothing else */
const texMatBoard=makeCanvas(128,128,(g,w,h)=>{
  g.fillStyle="#cdc4ac";g.fillRect(0,0,w,h);
  for(let i=0;i<1800;i++){
    const v=Math.random()<0.5;
    g.fillStyle=`rgba(${v?176:236},${v?168:230},${v?142:206},${0.05+Math.random()*0.1})`;
    g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*2,1);
  }
  for(let i=0;i<14;i++){
    const x=Math.random()*w,y=Math.random()*h,r=3+Math.random()*13;
    const gr=g.createRadialGradient(x,y,0.5,x,y,r);
    gr.addColorStop(0,`rgba(122,90,42,${0.06+Math.random()*0.13})`);
    gr.addColorStop(1,"rgba(122,90,42,0)");
    g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();
  }
});
texMatBoard.wrapS=texMatBoard.wrapT=THREE.RepeatWrapping;
/* the glazing's own dirt — alpha-shaped, so it is wipe MARKS and dust, never
   a translucent sheet. Without it a pane with no light on it is invisible. */
const texGlassFilm=makeCanvas(128,128,(g,w,h)=>{
  g.clearRect(0,0,w,h);
  for(let i=0;i<7;i++){                          // the arcs of a cloth, long ago
    const x=Math.random()*w, y=Math.random()*h, r=30+Math.random()*60, a=Math.random()*6;
    for(let k=0;k<5;k++){ g.strokeStyle=`rgba(226,232,234,${0.02+Math.random()*0.05})`; g.lineWidth=0.7;
      g.beginPath(); g.arc(x,y,r+k*2.2,a,a+0.5+Math.random()*0.7); g.stroke(); }
  }
  for(let i=0;i<360;i++){
    g.fillStyle=`rgba(212,216,214,${0.05+Math.random()*0.16})`;
    g.fillRect(Math.random()*w,Math.random()*h,1,1);
  }
});
texGlassFilm.wrapS=texGlassFilm.wrapT=THREE.RepeatWrapping;
const frameGiltMat =new THREE.MeshPhongMaterial({map:texGilt, specular:0xa08850, shininess:58});
const frameEbonyMat=new THREE.MeshPhongMaterial({map:texDeskWood, color:0x4a4038,
  specular:0x2a241c, shininess:26});
const frameOakMat  =new THREE.MeshPhongMaterial({map:texShelfWood, color:0x9a8a70,
  specular:0x241c12, shininess:14});
const artMatMat  =new THREE.MeshPhongMaterial({map:texMatBoard, specular:0x141210, shininess:4});
const artBackMat =new THREE.MeshPhongMaterial({color:0x2a251f, specular:0x0a0908, shininess:3});
const artGlassMat=new THREE.MeshPhongMaterial({map:texGlassFilm, color:0xcdd6da,
  specular:0xffffff, shininess:120, transparent:true, opacity:0.55, depthWrite:false});
const FRAME_MATS=[frameGiltMat,frameEbonyMat,frameOakMat];
/* the hang rejects pieces that will not fit their wall; these are the
   materials it must NOT dispose on the way out (every piece owns its own
   art canvas and crack decal, and those it must) */
const SHARED_ART=new Set([frameGiltMat,frameEbonyMat,frameOakMat,
                          artMatMat,artBackMat,artGlassMat]);
/* mouldings, as a framer would draw them: [out from the opening, off the wall],
   both 0–1. Gilt is a swept cove between two beads, ebony a broad Dutch flat
   with a ripple either side, oak a plain scoop. */
const PROFILES=new Map([
  [frameGiltMat,[[0,0],[0,0.16],[0.07,0.24],[0.14,0.20],[0.24,0.22],[0.44,0.38],[0.60,0.68],[0.67,0.94],[0.77,1],[0.88,0.92],[1,0.62],[1,-1]]],
  [frameEbonyMat,[[0,0],[0,0.30],[0.08,0.38],[0.16,0.28],[0.60,0.38],[0.66,0.80],[0.80,1],[0.94,0.90],[1,0.68],[1,-1]]],
  [frameOakMat,[[0,0],[0,0.20],[0.10,0.26],[0.30,0.24],[0.62,0.50],[0.80,0.92],[0.90,1],[1,0.84],[1,-1]]]]);
/* where the paper sits: the moulding's lip stands over all of it */
const LIP_Z=0.020, MAT_Z=0.0215, MAT_BV=0.007;
/* a picture hangs in a room lit from overhead and reads far darker than it
   was painted; the paint is given back what the wall loses */
const PLATE_OIL=new THREE.Color(1.55,1.5,1.45), PLATE_PAPER=new THREE.Color(1.1,1.1,1.1);
/* four mitred lengths of one profile round an opening hw×hh. Nothing behind
   the picture is built. */
function mouldingGeo(hw,hh,mw,md,mat){
  const acc=new GeoAcc(), prof=PROFILES.get(mat).map(([o,z])=>[o*mw, z<0? 0 : LIP_Z+z*md*0.86]), n=prof.length;
  /* a face's normal is shared with its neighbour where they roll into each
     other and kept where they meet at an edge */
  const sn=[]; for(let i=0;i<n-1;i++){ const a=prof[i+1][0]-prof[i][0], b=prof[i+1][1]-prof[i][1], l=Math.hypot(a,b); sn.push([-b/l,a/l]); }
  const vn=(i,e)=>{ const a=sn[i], b=sn[i+(e?1:-1)]; if(!b||a[0]*b[0]+a[1]*b[1]<0.72) return a; const x=a[0]+b[0], y=a[1]+b[1], l=Math.hypot(x,y); return [x/l,y/l]; };
  const K=1/0.35, along=mat!==frameGiltMat;       // wood grain is drawn down the image and has to run down the length
  for(const[nx,ny,H,L]of[[1,0,hw,hh],[-1,0,hw,hh],[0,1,hh,hw],[0,-1,hh,hw]]){
    let v=0; const tx=-ny, ty=nx;
    for(let i=0;i<n-1;i++){
      const [o0,z0]=prof[i], [o1,z1]=prof[i+1], dv=Math.hypot(o1-o0,z1-z0);
      const P=(o,z,s)=>[nx*(H+o)+tx*s*(L+o),ny*(H+o)+ty*s*(L+o),z], U=(o,vv,s)=>{ const a=s*(L+o)*K, b=vv*K; return along? [b,a] : [a,b]; };
      const na=vn(i,0), nb=vn(i,1), f=sn[i];
      acc.face([P(o0,z0,-1),P(o0,z0,1),P(o1,z1,1),P(o1,z1,-1)],[U(o0,v,-1),U(o0,v,1),U(o1,v+dv,1),U(o1,v+dv,-1)],
        [nx*f[0],ny*f[0],f[1]],k=>{ const m=k<2? na : nb; return [nx*m[0],ny*m[0],m[1]]; });
      v+=dv;
    }
  }
  return acc.build();
}
/* a flat or sloping band between two closed outlines: at(k,0) runs round the
   outside, at(k,1) round the inside */
function ringGeo(n,at){
  const acc=new GeoAcc(), K=1/0.35;
  for(let k=0;k<n;k++){
    const p=[at(k,0),at(k+1,0),at(k+1,1),at(k,1)], a=p[0], b=p[1], c=p[3];
    const u=[b[0]-a[0],b[1]-a[1],b[2]-a[2]], v=[c[0]-a[0],c[1]-a[1],c[2]-a[2]];
    let m=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]]; const l=Math.hypot(...m)*(m[2]<0?-1:1); m=m.map(x=>x/l);
    acc.face(p,p.map(q=>[q[0]*K,q[1]*K]),m);
  }
  return acc.build();
}
/* one hung picture. Everything is built in the piece's own frame with the
   wall at z=0 and the room at +z; the caller places the group, and the bulk
   parts are merged room-wide afterwards. */
/* opt: {land, frame, full} — `land` forces the plate's orientation (a pair
   or a row hangs matched), `frame` the moulding, `full` forbids an empty one */
function makeFramedArt(sw,opt={}){
  const g=new THREE.Group();
  const bulk=[];                                  // [mesh, material] — merged later
  const empty=!opt.full&&Math.random()<0.08;
  const art=empty? null : makeArtTexture(sw<0.7?"s":sw<1.25?"m":"l",opt.land);
  const land=art? art.land : !!opt.land;
  const sh=sw*(land?0.78:1.25);                   // the plate's own proportion
  const oil=!!(art&&art.paint);
  /* a canvas is framed straight into its moulding and hung bare; paper
     goes behind a mat and glass */
  const matted=!empty&&(oil? Math.random()<0.15 : Math.random()<0.85);
  const mb=matted? sw*(0.09+Math.random()*0.07) : 0;
  const oval=matted&&Math.random()<0.22;
  const glazed=!empty&&(oil? Math.random()<0.2 : Math.random()<0.85);
  const ow=sw+2*mb, oh=sh+2*mb;                   // the frame's opening
  const mw=(oil?0.05:0.030)+Math.random()*0.045, md=(oil?0.045:0.032)+Math.random()*0.036;
  const fm=opt.frame||FRAME_MATS[Math.floor(Math.random()*FRAME_MATS.length)];
  const put=(geo,mat,x,y,z)=>{
    const m=new THREE.Mesh(geo,mat); m.position.set(x,y,z); g.add(m);
    bulk.push([m,mat]); return m;
  };
  const fbox=(w,h,d,x,y,z,mat)=>
    put(scaleBoxUV(new THREE.BoxGeometry(w,h,d),w,h,d,0.35),mat,x,y,z);
  /* the backing board IS the picture once the plate has gone, which is what
     an empty frame in this building looks like */
  if(empty) put(new THREE.PlaneGeometry(ow,oh),artBackMat,0,0,0.014);
  put(mouldingGeo(ow/2,oh/2,mw,md,fm),fm,0,0,0);
  if(!empty){
    /* varnished oil takes a soft sheen off the strips; paper is dead matt */
    const plate=new THREE.Mesh(new THREE.PlaneGeometry(sw,sh),
      new THREE.MeshPhongMaterial({map:art.tex, color:oil?PLATE_OIL:PLATE_PAPER, specular:oil?0x1c1812:0x0a0a0a, shininess:oil?22:8}));
    plate.position.z=0.016; g.add(plate);         // its own canvas: never merged
  }
  if(matted){
    if(oval){
      /* an oval opening cannot be made of boxes, and the oval IS the point
         of it — a ShapeGeometry with an elliptical hole instead */
      const s=new THREE.Shape();
      s.moveTo(-ow/2,-oh/2); s.lineTo(ow/2,-oh/2); s.lineTo(ow/2,oh/2);
      s.lineTo(-ow/2,oh/2); s.closePath();
      const hole=new THREE.Path();
      hole.absellipse(0,0,sw*0.46,sh*0.46,0,Math.PI*2,true);
      s.holes.push(hole);
      put(new THREE.ShapeGeometry(s,24),artMatMat,0,0,MAT_Z);
      put(ringGeo(24,(k,o)=>{ const a=k/24*Math.PI*2, e=o? MAT_BV : 0; return [Math.cos(a)*(sw*0.46-e),Math.sin(a)*(sh*0.46-e),o?0.0165:MAT_Z]; }),artMatMat,0,0,0);
    } else {
      const cn=(k,x,y,z)=>[(k===0||k===3?1:-1)*x,(k<2?1:-1)*y,z];
      put(ringGeo(4,(k,o)=>o? cn(k&3,sw/2,sh/2,MAT_Z) : cn(k&3,ow/2,oh/2,MAT_Z)),artMatMat,0,0,0);
      /* the BEVEL: the same board as the mat, and it reads as a different
         tone purely because it faces somewhere else */
      put(ringGeo(4,(k,o)=>o? cn(k&3,sw/2-MAT_BV,sh/2-MAT_BV,0.0165) : cn(k&3,sw/2,sh/2,MAT_Z)),artMatMat,0,0,0);
    }
  }
  if(glazed){
    const gz=MAT_Z+0.003;
    put(new THREE.PlaneGeometry(ow*0.99,oh*0.99),artGlassMat,0,0,gz);
    if(Math.random()<0.16){
      /* and some of it has gone. makeCrackTexture grows a crack for a 3m
         wall — stretched over the whole pane it comes out as one black
         branch the size of the picture. It runs at a THIRD of the opening
         and off-centre, so it reads as a break from one impact instead. */
      const cs=Math.min(ow,oh)*0.62;
      const cr=new THREE.Mesh(new THREE.PlaneGeometry(cs*0.55,cs),
        new THREE.MeshPhongMaterial({map:makeCrackTexture(), transparent:true,
          opacity:0.6, depthWrite:false, specular:0x000000, shininess:1}));
      cr.position.set((Math.random()-0.5)*ow*0.34,(Math.random()-0.5)*oh*0.3,gz+0.002);
      cr.rotation.z=Math.random()*Math.PI*2;
      g.add(cr);
    }
  }
  return {g, bulk, w:ow+2*mw, h:oh+2*mw};
}

/* ---- a floor globe on a wooden stand — the geography is long gone ----
   The old sphere wore seven wobbly blobs on a 128×64 canvas and read, at
   any distance, as a mouldy ball. It is a real cartographic surface now:
   graticule at proper 15° spacing, a warm ocean plate with depth banding,
   plausible continental masses grown from lobed blobs at plate scale, an
   equator and tropics picked out heavier than the rest, and the varnish
   gone amber and crazed. You still cannot find anywhere you have been on
   it, which is the point. */
const globeTex=()=>makeCanvas(512,256,(c,w,h)=>{
  c.fillStyle="#3c5566";c.fillRect(0,0,w,h);
  for(let i=0;i<34;i++){                       // ocean depth plates
    const x=Math.random()*w,y=Math.random()*h,r=24+Math.random()*90;
    const gr=c.createRadialGradient(x,y,2,x,y,r);
    gr.addColorStop(0,`rgba(${Math.random()<0.5?"30,58,74":"86,116,132"},0.20)`);
    gr.addColorStop(1,"rgba(40,64,80,0)");
    c.fillStyle=gr;c.fillRect(x-r,y-r,r*2,r*2);
  }
  /* landmasses: a few seeds each grown from overlapping lobes, so the
     coastline comes out ragged instead of round */
  const land=(cx,cy,sc,n)=>{
    c.fillStyle="#8a8054";
    for(let i=0;i<n;i++){
      const a=Math.random()*Math.PI*2, rr=Math.random()*sc*0.8;
      const x=cx+Math.cos(a)*rr, y=cy+Math.sin(a)*rr*0.62;
      const r=sc*(0.20+Math.random()*0.34);
      c.beginPath();
      for(let t=0;t<Math.PI*2;t+=0.4)
        c.lineTo(x+Math.cos(t)*r*(0.6+Math.random()*0.8), y+Math.sin(t)*r*(0.5+Math.random()*0.8));
      c.closePath();c.fill();
    }
  };
  land(80,80,58,9); land(150,170,44,7); land(250,70,70,11);
  land(300,180,40,6); land(410,110,62,10); land(455,205,28,5);
  c.globalCompositeOperation="source-atop";     // relief, only on the land
  for(let i=0;i<900;i++){
    const v=Math.random();
    c.fillStyle=v<0.4? "rgba(112,96,58,0.30)" : v<0.7? "rgba(150,142,104,0.22)"
                                               : "rgba(74,86,52,0.22)";
    c.fillRect(Math.random()*w,Math.random()*h,2+Math.random()*7,1+Math.random()*4);
  }
  c.globalCompositeOperation="source-over";
  /* the graticule: 15° everywhere, the equator and tropics heavier */
  for(let i=1;i<12;i++){
    c.strokeStyle=i===6? "rgba(50,38,22,0.55)" : (i===4||i===8)? "rgba(60,46,26,0.32)"
                                               : "rgba(214,206,178,0.13)";
    c.lineWidth=i===6? 2:1;
    c.beginPath();c.moveTo(0,h*i/12);c.lineTo(w,h*i/12);c.stroke();
  }
  for(let i=0;i<24;i++){
    c.strokeStyle=i%6===0? "rgba(60,46,26,0.30)":"rgba(214,206,178,0.11)";
    c.lineWidth=1;
    c.beginPath();c.moveTo(w*i/24,0);c.lineTo(w*i/24,h);c.stroke();
  }
  /* varnish: gone amber, and crazed with age */
  const am=c.createLinearGradient(0,0,0,h);
  am.addColorStop(0,"rgba(120,88,34,0.26)");
  am.addColorStop(0.5,"rgba(150,116,52,0.10)");
  am.addColorStop(1,"rgba(120,88,34,0.26)");
  c.fillStyle=am;c.fillRect(0,0,w,h);
  c.strokeStyle="rgba(58,44,24,0.14)";c.lineWidth=1;
  for(let i=0;i<70;i++){
    c.beginPath();
    let x=Math.random()*w,y=Math.random()*h;
    c.moveTo(x,y);
    for(let k=0;k<4;k++){ x+=(Math.random()-0.5)*26; y+=(Math.random()-0.5)*20; c.lineTo(x,y); }
    c.stroke();
  }
});
function makeGlobe(){
  const g=new THREE.Group(); g.userData.prop="globe";
  const wood=new THREE.MeshPhongMaterial({map:texDeskWood, color:0x8a7050,
    specular:0x161208, shininess:12});
  /* a three-legged cradle rather than a post in a dinner plate */
  const parts=[];
  const ring=new THREE.Mesh(new THREE.TorusGeometry(0.205,0.016,6,18));
  ring.rotation.x=Math.PI/2; ring.position.y=0.055; parts.push(ring);
  for(let i=0;i<3;i++){
    const a=i/3*Math.PI*2;
    const leg=new THREE.Mesh(new THREE.CylinderGeometry(0.019,0.028,0.12,7));
    leg.position.set(Math.cos(a)*0.205,0.0,Math.sin(a)*0.205);
    parts.push(leg);
    const brace=new THREE.Mesh(new THREE.CylinderGeometry(0.013,0.013,0.30,6));
    brace.position.set(Math.cos(a)*0.105,0.24,Math.sin(a)*0.105);
    brace.rotation.z=-Math.cos(a)*0.36; brace.rotation.x=Math.sin(a)*0.36;
    parts.push(brace);
  }
  const col=new THREE.Mesh(new THREE.CylinderGeometry(0.030,0.048,0.44,8));
  col.position.y=0.31; parts.push(col);
  const knop=new THREE.Mesh(new THREE.SphereGeometry(0.052,9,7));
  knop.scale.y=0.7; knop.position.y=0.52; parts.push(knop);
  g.add(mergeStatic(parts,wood));
  for(const m of parts) m.geometry.dispose();
  /* the meridian and its yoke, in brass */
  const br=[];
  const mer=new THREE.Mesh(new THREE.TorusGeometry(0.305,0.014,6,26));
  mer.rotation.x=Math.PI/2-0.41; mer.position.y=0.85; br.push(mer);
  for(const s of[-1,1]){                        // the axle pins through the poles
    const pin=new THREE.Mesh(new THREE.CylinderGeometry(0.012,0.012,0.07,6));
    pin.position.set(s*Math.sin(0.41)*0.29,0.85+s*Math.cos(0.41)*0.29,0);
    pin.rotation.z=0.41; br.push(pin);
  }
  g.add(mergeStatic(br,accentBrass));
  for(const m of br) m.geometry.dispose();
  const globe=new THREE.Mesh(new THREE.SphereGeometry(0.27,20,16),
    new THREE.MeshPhongMaterial({map:globeTex(), specular:0x2a3038, shininess:44}));
  globe.position.y=0.85; globe.rotation.z=0.41; globe.rotation.y=Math.random()*Math.PI*2;
  g.add(globe);
  return g;
}
/* ---- a 3.5" floppy disk — the only thing in this library worth taking ----
   It was three untextured boxes, and it is the ONE prop the whole level
   asks you to look for: it earns a printed label somebody actually wrote
   on, the shutter with its window, the hub ring on the underside and the
   write-protect tab. The label keeps its faint phosphor sheen — that
   emissive is what makes it findable on a murky shelf and it is a gameplay
   property, not a decorative one. */
let FLOPPY=null;
function ensureFloppy(){
  if(FLOPPY) return FLOPPY;
  /* four labels, one geometry. The UV regions are identical across the
     variants, so the box is built once and only the map differs — twenty
     disks in one room all carrying the same handwriting reads as one prop
     copied twenty times, which is exactly what they are otherwise. */
  const mats=[];
  let uv=null;
  for(let i=0;i<4;i++){
    const f=makeFloppyTexture();
    uv=f.uv;
    const m=new THREE.MeshPhongMaterial({map:f.tex, emissive:0x1a1c14,
      specular:0x3a3e46, shininess:34});
    markShared(f.tex,m);
    mats.push(m);
  }
  /* the shell is a moulding, not a box: radiused corners, one corner cut
     off at 45° (the chamfer that stops it going in the drive the wrong way
     round), and a soft bevel on every edge for the light to run along.
     Shape y becomes world −z, so the shutter end (+y) is the −z end the
     print puts its shutter on. */
  const W=0.27, Dp=0.28, T=0.019, R=0.008, C=0.024;
  const s=new THREE.Shape();
  s.moveTo(-W/2+R,-Dp/2); s.lineTo(W/2-R,-Dp/2); s.quadraticCurveTo(W/2,-Dp/2,W/2,-Dp/2+R);
  s.lineTo(W/2,Dp/2-C); s.lineTo(W/2-C,Dp/2);
  s.lineTo(-W/2+R,Dp/2); s.quadraticCurveTo(-W/2,Dp/2,-W/2,Dp/2-R);
  s.lineTo(-W/2,-Dp/2+R); s.quadraticCurveTo(-W/2,-Dp/2,-W/2+R,-Dp/2);
  const body=new THREE.ExtrudeGeometry(s,{depth:T,bevelEnabled:true,bevelThickness:0.0016,
    bevelSize:0.0016,bevelSegments:1,curveSegments:3});
  body.rotateX(-Math.PI/2); body.translate(0,-T/2,0);
  {
    const p=body.attributes.position, n=body.attributes.normal, u=body.attributes.uv;
    const [t0,t1,t2,t3]=uv.top, [p0,p1,p2,p3]=uv.plain;
    for(let i=0;i<p.count;i++){
      const fx=(p.getX(i)+W/2)/W, fz=(-p.getZ(i)+Dp/2)/Dp;
      if(n.getY(i)>0.6) u.setXY(i,t0+fx*(t2-t0),t1+fz*(t3-t1));      // the label face
      else u.setXY(i,p0+fx*(p2-p0),p1+fz*(p3-p1));
    }
  }
  FLOPPY={mats, geo:markShared(body)};
  return FLOPPY;
}
const shutterMat=new THREE.MeshPhongMaterial({color:0x9aa0a6, emissive:0x0a0c0e,
  specular:0x70757c, shininess:74});
const discHubMat=new THREE.MeshPhongMaterial({color:0x5f666d, specular:0x40454a, shininess:40});
function makeDisc(){
  const F=ensureFloppy();
  const g=new THREE.Group();
  g.add(new THREE.Mesh(F.geo,F.mats[Math.floor(Math.random()*F.mats.length)]));
  /* the sprung steel shutter, standing a hair proud of the shell, with the
     window cut through it.
     −z, because that is the end the LABEL's printed shutter lands on with
     the top face's v mapped upright (makeFloppyTexture) — steel on one end
     and the printed slot on the other is the kind of mismatch nobody names
     but everybody sees, and the old cure for it was flipping v, which
     mirrored every letter on the label.
     The placement is baked into the PARTS, not applied to the merged mesh:
     mergeStatic ends in freezeStatic, so a .position.set afterwards writes a
     matrix that is never recomposed and the steel silently renders at the
     group's origin — which is where it has been sitting, dead centre on the
     label, since the merge went in. */
  const SX=-0.008, SY=0.001, SZ=-0.116;
  const sh=[];
  for(const [w,hh,d,dx,dz] of [[0.185,0.0245,0.045,0,0],[0.042,0.0255,0.052,-0.072,0],
                            [0.042,0.0255,0.052,0.072,0],[0.185,0.0245,0.004,0,-0.0245]]){
    const m=new THREE.Mesh(new THREE.BoxGeometry(w,hh,d));
    m.position.set(SX+dx,SY,SZ+dz); sh.push(m);                 // the last one wraps the edge
  }
  g.add(mergeStatic(sh,shutterMat));
  for(const m of sh) m.geometry.dispose();
  /* the hub, underneath, at the other end */
  const hub=new THREE.Mesh(new THREE.CylinderGeometry(0.043,0.043,0.006,12),discHubMat);
  hub.position.set(0,-0.012,0.03); g.add(hub);
  g.scale.setScalar(1.35);                       // readable from a few metres out
  g.userData.animated=true;                      // idle-spins/hovers in updateProps
  return g;
}
/* ---- vintage personal computer: CRT + case + keyboard ----
   The one machine you are sent to feed, and eight more scattered on the
   tables, so it is worth building properly: the CRT genuinely TAPERS to
   its neck now (a cuboid monitor is the single loudest "this is a box with
   a picture on it" tell), the tube is recessed behind a real bezel and
   bulges the way glass does, the case has vents and a drive bay and a
   badge, and the keyboard is a drawn keyfield rather than a dark slab.
   Everything static merges by material — 4 draws, down from 9 — and the
   pieces the cutscenes drive (the screen canvas, the drive LED) stay their
   own meshes because their materials are written to at runtime. */
const roundRect=(p,x,y,w,h,r)=>{
  p.moveTo(x+r,y); p.lineTo(x+w-r,y); p.quadraticCurveTo(x+w,y,x+w,y+r);
  p.lineTo(x+w,y+h-r); p.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
  p.lineTo(x+r,y+h); p.quadraticCurveTo(x,y+h,x,y+h-r);
  p.lineTo(x,y+r); p.quadraticCurveTo(x,y,x+r,y);
};
const BEZEL_GEO=(()=>{
  const s=new THREE.Shape(); roundRect(s,-0.28,-0.23,0.56,0.46,0.045);
  const h=new THREE.Path(); roundRect(h,-0.228,-0.172,0.456,0.344,0.03); s.holes.push(h);
  const g=new THREE.ExtrudeGeometry(s,{depth:0.026,bevelEnabled:true,bevelThickness:0.007,
    bevelSize:0.007,bevelSegments:2,curveSegments:5});
  const uv=g.attributes.uv; for(let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)/0.34,uv.getY(i)/0.34);
  return g;
})();
const MOUSE_GEO=new THREE.SphereGeometry(0.032,12,8).scale(0.95,0.5,1.45);
/* the board's caps: the canvas layout (KB_LAYOUT) laid out on the deck at
   0.48 × 0.175m, every cap tapered toward its top and printed with its
   own window of the keyboard canvas */
let KB_MAT=null, KB_GEO=null;
const keycapMat=()=>{
  if(!KB_MAT){ KB_MAT=new THREE.MeshPhongMaterial({map:makeKeyboardTexture(), specular:0x2a2620, shininess:22});
    markShared(KB_MAT,KB_MAT.map); }
  return KB_MAT;
};
function keycapGeo(){
  if(KB_GEO) return KB_GEO;
  const sx=0.48/256, sz=0.175/96, parts=[];
  for(const [x,y,w,h] of KB_LAYOUT){
    const bw=w*sx-0.0012, bd=h*sz-0.0012;
    const b=new THREE.BoxGeometry(bw,0.009,bd);
    const p=b.attributes.position;
    for(let i=0;i<p.count;i++) if(p.getY(i)>0){ p.setX(i,p.getX(i)*0.84); p.setZ(i,p.getZ(i)*0.82); }
    b.computeVertexNormals();
    for(let f=0;f<6;f++) setFaceUV(b,f,(x+1)/256,1-(y+h-1)/96,(x+w-1)/256,1-(y+1)/96);
    b.translate((x+w/2)*sx-0.24,0.0215+0.0045,(y+h/2)*sz-0.0875+0.004);
    parts.push(new THREE.Mesh(b));
  }
  KB_GEO=markShared(mergeStatic(parts,null).geometry);
  for(const m of parts) m.geometry.dispose();
  return KB_GEO;
}
export function makeVintagePC(scale=1){
  const g=new THREE.Group();
  const pale=[], dark=[];
  const paleBox=(w,h,d,x,y,z)=>{ pale.push(woodBox(w,h,d,x,y,z,0.34)); };
  const darkBox=(w,h,d,x,y,z)=>{ dark.push(woodBox(w,h,d,x,y,z,0.34)); };
  const CASE_W=0.62, CASE_H=0.16, CASE_D=0.5;
  paleBox(CASE_W,CASE_H,CASE_D, 0,CASE_H/2,0);            // the case
  paleBox(0.66,0.022,0.54, 0,0.163,0);                    // its lid overhang
  /* louvred cooling slots down each FLANK. They were spread along x (the
     case's WIDTH) and extruded 0.24 along z at z=±0.251 — i.e. jammed
     through the front and back faces, poking 0.12m out into the air over
     the keyboard. Fourteen of them, and from the seat they read as a row
     of brown tabs standing on a plate attached to nothing. A flank slot
     runs front-to-back: long in z, thin in y, a hair proud of the x face
     it is cut into (the drive bay's idiom, one axis over). */
  for(const sx of[-1,1])for(let i=0;i<3;i++)
    darkBox(0.012,0.009,0.30, sx*(CASE_W/2-0.002),0.052+i*0.032,0.02);
  /* the drive bay: a recessed face, the slot, the eject button */
  darkBox(0.30,0.075,0.014, -0.1,0.085,0.249);
  darkBox(0.245,0.012,0.02, -0.1,0.092,0.252);
  paleBox(0.03,0.022,0.018, 0.03,0.062,0.252);
  const led=new THREE.Mesh(new THREE.BoxGeometry(0.02,0.02,0.012),
    new THREE.MeshBasicMaterial({color:0x201008}));
  led.position.set(0.18,0.08,0.252); g.add(led); g.userData.led=led.material;
  /* the badge nobody has read in thirty years */
  const badge=new THREE.Mesh(new THREE.PlaneGeometry(0.17,0.028),
    new THREE.MeshPhongMaterial({map:makeEndTextTexture("ARCHIVE"), transparent:true,
      specular:0x000000, shininess:1}));
  badge.position.set(0.16,0.128,0.2515); g.add(badge);
  /* CRT: a real frustum, wide at the glass and pinched at the neck */
  const CRT_W=0.56, CRT_H=0.46, CRT_D=0.52, CRT_K=0.72, CRT_Y=CASE_H+0.25, CRT_Z=-0.01;
  const crt=new THREE.Mesh(taperBox(CRT_W,CRT_H,CRT_D,CRT_K,"z"));
  crt.position.set(0,CRT_Y,CRT_Z); pale.push(crt);
  paleBox(0.30,0.26,0.10, 0,0.40,-0.31);                  // the neck housing
  /* Vents on the crown, and the crown SLOPES: taperBox pinches the −z end,
     so the top face runs from (+D/2, +H/2) down to (−D/2, +H/2·k). Seat
     each vent on that line at its own z. Stacking them in y instead — the
     first pass climbed 0.615→0.685 at one fixed z — put all six of them in
     the air ABOVE the monitor, up to 0.1m clear of the glass, and a 0.34m
     plate floating over a CRT is the largest unattached thing in the room. */
  const crownY=z=>CRT_Y+CRT_H/2*(CRT_K+(1-CRT_K)*((z-CRT_Z)/CRT_D+0.5));
  for(let i=0;i<6;i++){
    const vz=-0.21+i*0.04;
    darkBox(0.34,0.008,0.016, 0,crownY(vz)+0.002,vz);
  }
  /* The bezel and the glass stack in front of the CRT's own front face, at
     z 0.25. Getting this order wrong is not subtle: with the glass BEHIND
     that face, the only part of the screen that showed was the patch where
     the tube's bulge cleared it — a black OVAL floating on a beige box. */
  darkBox(0.50,0.38,0.008, 0,0.41,0.2465);                // the dark surround
  /* the bezel is one moulding with rounded corners and a radiused lip —
     four butted boxes read as a picture frame round a photograph of a
     screen */
  {
    const b=new THREE.Mesh(BEZEL_GEO); b.position.set(0,0.41,0.2445); pale.push(b);
  }
  /* the swivel foot the tube sits on */
  {
    const f=new THREE.Mesh(new THREE.CylinderGeometry(0.17,0.19,0.018,20)); f.position.set(0,0.183,-0.02); pale.push(f);
  }
  /* the screen: its own canvas so each machine can boot/static/die alone */
  const cv=document.createElement("canvas"); cv.width=192; cv.height=144;
  const tex=new THREE.CanvasTexture(cv); tex.minFilter=THREE.LinearFilter; tex.generateMipmaps=false;
  const ctx=cv.getContext("2d");
  const screen={
    tex,
    /* dead glass still reflects: a soft window of the room across the top
       and dust on the curve — a flat black quad is a hole, not a screen */
    off(){ ctx.fillStyle="#0a0d0b"; ctx.fillRect(0,0,192,144);
      const gr=ctx.createRadialGradient(96,66,6,96,66,110);
      gr.addColorStop(0,"rgba(70,80,76,0.10)"); gr.addColorStop(1,"rgba(70,80,76,0)");
      ctx.fillStyle=gr; ctx.fillRect(0,0,192,144);
      const sh=ctx.createLinearGradient(40,0,120,70);
      sh.addColorStop(0,"rgba(150,160,156,0)"); sh.addColorStop(0.5,"rgba(150,160,156,0.07)"); sh.addColorStop(1,"rgba(150,160,156,0)");
      ctx.fillStyle=sh; ctx.beginPath(); ctx.moveTo(30,0); ctx.lineTo(110,0); ctx.lineTo(60,80); ctx.lineTo(0,80); ctx.closePath(); ctx.fill();
      ctx.fillStyle="rgba(120,124,118,0.05)";
      for(let i=0;i<120;i++) ctx.fillRect(Math.random()*192,Math.random()*144,1,1);
      tex.needsUpdate=true; },
    boot(alpha=1){ ctx.fillStyle="#05070a"; ctx.fillRect(0,0,192,144);
      ctx.fillStyle=`rgba(244,248,252,${alpha})`;
      ctx.font="bold 30px Courier New"; ctx.textAlign="center"; ctx.textBaseline="middle";
      ctx.fillText("THE END",96,72);
      ctx.fillStyle=`rgba(244,248,252,${alpha*0.25})`; ctx.fillText("THE END",96,72); // soft bloom
      tex.needsUpdate=true; },
    static(bright=1){ const d=ctx.createImageData(192,144);
      for(let i=0;i<d.data.length;i+=4){
        const v=Math.random()*255*bright;
        d.data[i]=d.data[i+1]=d.data[i+2]=v; d.data[i+3]=255;
      }
      ctx.putImageData(d,0,0); tex.needsUpdate=true; },
    dead(){ ctx.fillStyle="#060707"; ctx.fillRect(0,0,192,144);
      ctx.fillStyle="rgba(120,128,126,0.05)";       // the faintest burn-in ghost
      ctx.font="bold 30px Courier New"; ctx.textAlign="center"; ctx.textBaseline="middle";
      ctx.fillText("THE END",96,72); tex.needsUpdate=true; },
    /* the machine's last word, burning red — and it doesn't use words.
       A crying face, drawn on the coarsest grid the glass can hold: 8px
       cells, nothing off-grid, no antialiasing anywhere. The tears run on
       their own clock (`t`), so the thing goes on weeping for as long as
       you stand there. */
    warn(alpha=1,t=0){
      ctx.fillStyle="#0a0202"; ctx.fillRect(0,0,192,144);
      const gr=ctx.createRadialGradient(96,72,8,96,72,112);
      gr.addColorStop(0,`rgba(140,14,8,${0.55*alpha})`);
      gr.addColorStop(1,"rgba(30,3,2,0)");
      ctx.fillStyle=gr; ctx.fillRect(0,0,192,144);
      /* 24×18 cells of 8px. The grid's centre is the SEAM between columns
         11 and 12, so every feature is stamped as a mirrored pair and the
         face cannot come out lopsided.

         EVERY FEATURE HAS TO CLEAR THE OUTLINE. At this resolution the
         head is only about seven cells of radius and a one-cell ring, so
         anything drawn near the top of the face touches it — the first
         pass put a lid over each eye at r 7.1 straight through a ring that
         runs 6.5–7.5, and under the tube's bloom the whole top half fused
         into one lump with two dark holes in it. The head is an ELLIPSE
         (a face is taller than it is wide), the ring is tested in the
         ellipse's own normalised radius, and there is a clear cell of
         black between it and everything inside. */
      const P=8, CX=11.5, CY=8.5, RX=7.5, RY=8.0;
      const er=(x,y)=>Math.sqrt(((x-CX)/RX)**2+((y-CY)/RY)**2);
      const px=(x,y,w=1,h=1)=>{
        const yy=Math.round(y);
        if(yy>17||yy+h<0) return;
        ctx.fillRect(Math.round(x)*P,yy*P,w*P,h*P);
      };
      const mir=(x,y,w=1,h=1)=>{ px(x,y,w,h); px(23-x-(w-1),y,w,h); };
      const face=()=>{
        for(let y=0;y<18;y++)for(let x=0;x<24;x++){
          const r=er(x,y);
          if(r>0.875&&r<=1) px(x,y);
        }
        mir(8,6,2,2);                 // eyes
        /* THE STREAK IS THE WHOLE THING. Three loose drops under an eye
           read as noise on the tube; a standing wet line down the cheek is
           what makes the face crying rather than merely sad, and the drops
           below it are then legible as drops. */
        mir(8,9,1,3);
        /* the mouth: corners turned down — in screen space a frown is the
           middle riding HIGHEST, so the row grows with the offset. It is
           kept clear of column 8, which the tears own all the way down. */
        mir(11,13); mir(10,14); mir(9,14);
        for(let k=0;k<2;k++){
          const y0=12+((t*3.2+k*3.0)%6.2), y1=12+((t*3.2+k*3.0+1.5)%6.2);
          px(8,y0,1,y0>15?2:1); px(15,y1,1,y1>15?2:1);   // stretching as they fall
        }
      };
      /* the glass blooms: one soft halo pass under one hard one. Two blur
         passes closed every gap the layout just bought. */
      ctx.save();
      ctx.shadowColor=`rgba(255,58,34,${alpha})`; ctx.shadowBlur=5;
      ctx.fillStyle=`rgba(226,46,28,${alpha*0.8})`;
      face();
      ctx.restore();
      ctx.fillStyle=`rgba(255,138,112,${alpha})`;
      face();
      ctx.fillStyle="rgba(10,2,2,0.26)";            // the tube's own scanlines
      for(let y=0;y<144;y+=3) ctx.fillRect(0,y,192,1);
      tex.needsUpdate=true; },
  };
  screen.off();
  const scrMat=new THREE.MeshBasicMaterial({map:tex});
  /* the glass BULGES. A CRT face is a section of a very large sphere, and a
     dead-flat quad behind a bezel reads as a photograph in a frame */
  const glass=new THREE.PlaneGeometry(0.44,0.32,6,6);
  {
    const p=glass.attributes.position;
    for(let i=0;i<p.count;i++){
      const x=p.getX(i)/0.22, y=p.getY(i)/0.16;
      p.setZ(i, 0.019*Math.max(0,1-(x*x+y*y)*0.5));
    }
    glass.computeVertexNormals();
  }
  const scr=new THREE.Mesh(glass,scrMat);
  scr.position.set(0,0.41,0.2515); g.add(scr);   // clear of the tube face, under the bezel's lip
  g.userData.screen=screen; g.userData.scrMat=scrMat;
  /* the keyboard: a wedge with the keyfield printed on its top face */
  const kb=new THREE.Group();
  kb.position.set(0,0.012,0.46); kb.rotation.x=0.07; g.add(kb);
  const kbGeo=taperBox(0.52,0.042,0.21,0.86,"z");
  const kbody=new THREE.Mesh(kbGeo,beigePlastic); kb.add(kbody);
  /* real keycaps now, a hundred of them in one mesh, each capped with its
     own patch of the printed board */
  kb.add(new THREE.Mesh(keycapGeo(),keycapMat()));
  /* and the mouse, on its cord */
  {
    const ms=new THREE.Mesh(MOUSE_GEO,beigePlastic); ms.position.set(0.37,0.018,0.47); ms.rotation.y=rand(-0.4,0.3); g.add(ms);
    const pts=[new THREE.Vector3(0.37,0.02,0.43),new THREE.Vector3(0.36,0.008,0.34),new THREE.Vector3(0.3,0.006,0.28),new THREE.Vector3(0.22,0.03,0.24)];
    g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts),10,0.004,4,false),beigePlasticDark));
  }
  /* the coil back to the case, in two dropping arcs */
  {
    const c=[];
    for(let i=0;i<7;i++){
      const k=i/6, seg=new THREE.Mesh(new THREE.BoxGeometry(0.012,0.012,0.05));
      seg.position.set(-0.02+Math.sin(k*4.2)*0.03, 0.006+Math.sin(k*Math.PI)*0.012, 0.32-k*0.075);
      c.push(seg);
    }
    g.add(mergeStatic(c,beigePlasticDark));
    for(const m of c) m.geometry.dispose();
  }
  for(const arr of[[pale,beigePlastic],[dark,beigePlasticDark]]){
    g.add(mergeStatic(arr[0],arr[1]));
    for(const m of arr[0]) m.geometry.dispose();
  }
  g.scale.setScalar(scale);
  return g;
}
const deskShadeMat=new THREE.MeshPhongMaterial({color:0x3a3d40, specular:0x404448, shininess:40, side:THREE.DoubleSide});
const closedCardMat=new THREE.MeshPhongMaterial({specular:0x111111, shininess:4, side:THREE.DoubleSide,
  map:makeCanvas(256,96,(g,w,h)=>{
    g.fillStyle="#e4dcc4"; g.fillRect(0,0,w,h);
    g.strokeStyle="#2a2620"; g.lineWidth=3; g.strokeRect(6,6,w-12,h-12);
    g.fillStyle="#2a2620"; g.textAlign="center"; g.textBaseline="middle";
    g.font="bold 30px Georgia"; g.fillText("POSITION",w/2,34);
    g.font="bold 30px Georgia"; g.fillText("CLOSED",w/2,66);
  })});
function makeDesk(cx0,cy0){
  /* the circulation desk: a long counter spanning its three cells, the
     terminal at its middle under the one dependable lamp in the building */
  const g=new THREE.Group();
  const p=cellToWorld2(cx0,cy0);
  g.position.set(p.x,0,p.z);
  /* the circulation counter: panelled on all four sides over a deep plinth,
     a pilaster strip between panels, a moulded edge under the working top,
     and the raised transaction ledge */
  const len=3*CELL-1.2, J=new Joiner(), hx=len/2, hz=0.868, y0=0.19, y1=1.075;
  J.ring(hx,hz,[[0.022,0],[0.022,0.13],[0.016,0.15],[0.004,0.162],[0,0.19]],{seed:1});
  J.ring(hx,hz,[[0,1.03],[0.006,1.034],[0.006,1.05],[0.016,1.062],[0.040,1.074],[0.052,1.092],[0.107,1.092],[0.122,1.100],[0.127,1.118],[0.127,1.150],
    [0.121,1.172],[0.107,1.186],[0.095,1.19],[0,1.19]],{seed:2});
  for(let i=0;i<4;i++){ const w=2*hz/4, z=-hz+w*(i+1); J.quad([-hx,1.19,z],[hx,1.19,z],[hx,1.19,z-w],[-hx,1.19,z-w],0,i*2.9+3); }
  const front=(L,nP,face,seed)=>{
    const st=0.10, pw=(L-st)/nP, flat=(a,b,c,d,gr,k)=>J.quad(face(a,c,0),face(b,c,0),face(b,d,0),face(a,d,0),gr,seed+k), base=0.255, top=0.985;
    for(let i=0;i<=nP;i++){
      const u=-L/2+pw*i;
      flat(u,u+st,y0,y1,1,i*1.3);
      if(i===nP) break;
      flat(u+st,u+pw,y0,base,0,i+0.2); flat(u+st,u+pw,top,y1,0,i+0.6);
      J.panel(pw-st,top-base,[[0,0],[0.010,0.008],[0.022,0.004],[0.034,-0.020],[0.052,-0.020],[0.125,-0.004]],
        (a,b,q)=>face(u+st+(pw-st)/2+a,(base+top)/2+b,q),seed+i*2.3);
    }
  };
  front(len,7,(u,v,q)=>[u,v,hz+q],1); front(len,7,(u,v,q)=>[-u,v,-hz-q],21);
  front(2*hz,1,(u,v,q)=>[hx+q,v,-u],41); front(2*hz,1,(u,v,q)=>[-hx-q,v,u],51);
  J.ring((len-1.0)/2,0.20,[[0,1.19],[0,1.250],[0.008,1.256],[0.010,1.268],[0.004,1.279],[-0.006,1.28]],{cz:-0.62,seed:6});
  J.quad([-hx+0.506,1.28,-0.426],[hx-0.506,1.28,-0.426],[hx-0.506,1.28,-0.814],[-hx+0.506,1.28,-0.814],0,7);
  g.add(J.mesh(deskMat));
  /* the terminal, facing the south approach (toward the elevator) */
  const pc=makeVintagePC(1);
  pc.position.set(0,1.19,0.1); g.add(pc);
  /* the one dependable lamp in the building: a weighted foot, two jointed
     arms and a spun shade turned down over the machine, open end toward it */
  const CT=1.19;                                                  // the counter's top
  const rod=(a,b,r,mat)=>{
    const d=new THREE.Vector3().subVectors(b,a), m=new THREE.Mesh(new THREE.CylinderGeometry(r,r,d.length(),8),mat);
    m.position.copy(a).addScaledVector(d,0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),d.normalize());
    g.add(m); return m;
  };
  const foot=new THREE.Mesh(LAMP_BASE_GEO,darkMetalMat); foot.scale.set(1.1,1.4,1.1); foot.position.set(0.95,CT,-0.2); g.add(foot);
  const elbow=new THREE.Vector3(0.93,1.62,-0.2), apex=new THREE.Vector3(0.7,1.95,-0.2);
  rod(new THREE.Vector3(0.95,CT+0.06,-0.2),elbow,0.013,darkMetalMat);
  rod(elbow,apex,0.011,darkMetalMat);
  const knuckle=new THREE.Mesh(new THREE.SphereGeometry(0.022,8,6),darkMetalMat); knuckle.position.copy(elbow); g.add(knuckle);
  const shade=new THREE.Mesh(new THREE.ConeGeometry(0.13,0.17,14,1,true),darkMetalMat);
  shade.material=deskShadeMat;
  shade.position.set(0.66,1.88,-0.2); shade.rotation.z=-0.5; g.add(shade);
  const bulb=new THREE.Mesh(new THREE.SphereGeometry(0.05,8,8),
    new THREE.MeshBasicMaterial({color:0xffd9a0}));
  bulb.position.set(0.6,1.82,-0.2); g.add(bulb);
  const lamp=new THREE.PointLight(0xffcf92,0.85,9,1.9);
  lamp.position.set(0.55,2.0,-0.1); g.add(lamp);
  /* the rest of the counter: returns nobody checked in, a bell nobody
     answers, the stamp still set to a date, and a sign on the only
     position in the building */
  const tray=new THREE.Mesh(new THREE.BoxGeometry(0.5,0.07,0.34),beigePlasticDark);
  tray.position.set(-1.4,1.23,0.2); g.add(tray);
  scatterPapers(g,-1.4,1.265,0.2,4,0.06);
  for(const [x,z,n] of[[-2.5,0.3,5],[-2.9,-0.2,3],[2.3,0.35,4]]){
    let lift=0;
    for(let i=0;i<n;i++){ const des=pickBook();
      spawnBook(g,des,x+rand(-0.02,0.02),CT,z+rand(-0.02,0.02),1,{flat:true,lift,yaw:rand(-0.25,0.25)+Math.PI/2}); lift+=des.tx; }
  }
  {
    const bell=new THREE.Group(); bell.position.set(1.35,CT,0.55); g.add(bell);
    const bb=new THREE.Mesh(new THREE.CylinderGeometry(0.05,0.055,0.018,16),darkMetalMat); bb.position.y=0.009; bell.add(bb);
    const dome=new THREE.Mesh(new THREE.SphereGeometry(0.045,16,8,0,Math.PI*2,0,Math.PI/2),accentBrass); dome.position.y=0.018; bell.add(dome);
    const btn=new THREE.Mesh(new THREE.CylinderGeometry(0.006,0.006,0.02,8),accentBrass); btn.position.y=0.07; bell.add(btn);
    const stamp=new THREE.Group(); stamp.position.set(-0.75,CT,0.45); g.add(stamp);
    const sb=new THREE.Mesh(new THREE.BoxGeometry(0.07,0.03,0.04),darkMetalMat); sb.position.y=0.015; stamp.add(sb);
    const sh=new THREE.Mesh(new THREE.CylinderGeometry(0.014,0.018,0.08,8),darkWoodMat); sh.position.y=0.07; stamp.add(sh);
    const pad=new THREE.Mesh(new THREE.BoxGeometry(0.12,0.012,0.08),bakeliteMat); pad.position.set(-0.92,CT+0.006,0.42); g.add(pad);
    /* POSITION CLOSED, on a tent card, facing whoever walks up */
    const card=new THREE.Group(); card.position.set(0.55,CT,0.62); g.add(card);
    for(const s of[-1,1]){
      const p=new THREE.Mesh(new THREE.PlaneGeometry(0.3,0.12),closedCardMat);
      p.rotation.order="YXZ"; p.rotation.set(-0.35,s<0?Math.PI:0,0);
      p.position.set(0,0.056,s*0.02); card.add(p);
    }
    /* a card file with its lid up */
    const fb=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.12,0.3),darkWoodMat); fb.position.set(-2.0,CT+0.06,-0.35); g.add(fb);
    const cards=new THREE.Mesh(new THREE.BoxGeometry(0.18,0.1,0.26),cardMat); cards.position.set(-2.0,CT+0.07,-0.35); g.add(cards);
  }
  /* the librarian's chair, pushed back from the counter */
  {
    const ch=makeChair(false); ch.position.set(0.35,0,-1.35); ch.rotation.y=rand(-0.5,0.5); g.add(ch);
  }
  /* lamp + bulb ride out with the handle: the terminal cutscene kills them
     at the blackout beat (they were unreachable locals before — the one
     dependable light in the building used to survive "every light lets go") */
  return {group:g, pc, lamp, bulbMat:bulb.material};
}
/* ---- a hanging twin-tube strip light, chained down from the high dark ----
   It used to be a flat slab with two sticks under it: from directly below —
   which is how you see a hundred of them — a lit rectangle with no depth,
   and from the side a floating plank. It is one pressed SECTION: a wiring
   channel, two wings splayed down and out, a rolled lip; plates close the
   ends, lampholders take the glass, a wire guard hangs off the lips and two
   stems carry it up into the dark. All of that is galvanized sheet and one
   mesh. The inside of the trough is the backplate, wings and all, so the lit
   fixture has a shape; it and the tubes stay separate because lights.js
   repaints their materials every frame. */
const tubeGeo2=new THREE.CylinderGeometry(0.036,0.036,2.0,8,1,true); tubeGeo2.rotateZ(Math.PI/2);
const housingMat2=new THREE.MeshPhongMaterial({map:texGalv,color:0x7c8078,emissive:0x070706,
  specular:0x3a3c36,shininess:40});
const FIX_LEN=2.2;
/* the pressed section, [z, height over the hang line], from one lip up over
   the wiring channel to the middle; the other half mirrors it */
const FIX_OUT=[[0.262,0.020],[0.266,0.036],[0.172,0.112],[0.086,0.118],[0.074,0.168],[0,0.172]];
const FIX_IN =[[0.250,0.026],[0.162,0.100],[0,0.100]];
/* the lit inside of the trough, one mesh for every strip: v runs from lip to lip */
const TROUGH_GEO=(()=>{
  const p=[...FIX_IN.map(([z,y])=>[z,y]),...FIX_IN.slice(0,-1).reverse().map(([z,y])=>[-z,y])], pos=[], uv=[], idx=[], h=FIX_LEN/2-0.006;
  p.forEach(([z,y])=>{ for(const s of[-1,1]){ pos.push(s*h,y,z); uv.push(s<0?0:1,0.5-z/0.5); } });
  for(let k=0;k<p.length-1;k++){ const a=k*2; idx.push(a,a+2,a+3, a,a+3,a+1); }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3)); g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2)); g.setIndex(idx);
  return g;
})();
function fixtureShell(FY){
  const J=new Joiner(0.5), h=FIX_LEN/2;
  const sec=[...FIX_OUT.map(([z,y])=>[z,FY+y]),...FIX_OUT.slice(0,-1).reverse().map(([z,y])=>[-z,FY+y])];
  J.strip(-h,h,sec);
  for(const s of[-1,1]){
    J.quad(...(s>0? [[-h,FY+0.020,0.262],[-h,FY+0.026,0.250],[h,FY+0.026,0.250],[h,FY+0.020,0.262]] : [[-h,FY+0.026,-0.250],[-h,FY+0.020,-0.262],[h,FY+0.020,-0.262],[h,FY+0.026,-0.250]]),0);
    /* the end plate closes the trough and turns a flange down past the tubes */
    const X=s*h, out=[[-0.270,-0.095],[0.270,-0.095],[0.270,0.040],[0.176,0.120],[-0.176,0.120],[-0.270,0.040]];
    for(const f of[1,-1]){
      const q=k=>{ const [z,y]=out[k]; return [X+s*(f>0?0.012:-0.004),FY+y,-s*f*z]; };
      J.quad(q(0),q(1),q(2),q(5),2); J.quad(q(5),q(2),q(3),q(4),2);
    }
    J.box(0.016,0.008,0.54, X+s*0.004,FY-0.099,0,2,0,"+z-z");
    /* lampholders: the glass seats in these */
    for(const tz of[-0.09,0.09]){
      const a=[X-s*0.004,FY-0.02,tz], b=[X-s*0.13,FY-0.02,tz];
      if(s>0) { J.rod(b,a,0.050,6); J.rod([b[0]-0.006,b[1],b[2]],b,0.037,6,0.050); } else { J.rod(a,b,0.050,6); J.rod(b,[b[0]+0.006,b[1],b[2]],0.050,6,0.037); }
    }
    /* the drop: a stem to the ceiling, seated in a cup on the channel */
    const x=s*0.95, y=FY+0.172;
    J.rod([x,y,0],[x,y+0.05,0],0.040,6,0.018);
    J.rod([x,y+0.05,0],[x,LIB_WALL_H,0],0.012,5);
    J.rod([x,LIB_WALL_H-0.09,0],[x,LIB_WALL_H,0],0.02,4,0.075);
  }
  /* the guard: four rods the length of the trough on three cross ribs */
  for(const z of[-0.16,-0.055,0.055,0.16]) J.rod([-h,FY-0.085,z],[h,FY-0.085,z],0.0075,4);
  for(const x of[-0.72,0,0.72]){
    const Y=FY-0.071;
    J.rod([x,Y,-0.215],[x,Y,0.215],0.0075,4);
    for(const s of[-1,1]) J.rod(...(s>0? [[x,Y,0.215],[x,FY+0.028,0.256]] : [[x,Y,-0.215],[x,FY+0.028,-0.256]]),0.0075,4);
  }
  return J.mesh(housingMat2);
}
function makeFixture(wx,wz,alongZ,fy=3.78){     // base layer hung +20% higher (3.15→3.78) to widen each pool against the new dropoff
  const g=new THREE.Group();
  const glowMat=new THREE.MeshBasicMaterial({map:texLibTrough, color:0x111008});
  const tubeMat=new THREE.MeshBasicMaterial({map:tubeTex, color:0x111008});
  const FY=fy;                                     // hung this high; the stems reach up from here to the ceiling
  g.add(fixtureShell(FY));
  const plate=new THREE.Mesh(TROUGH_GEO,glowMat);
  plate.position.y=FY; g.add(plate);
  {
    const t=[];
    for(const tz of[-0.09,0.09]){
      const tube=new THREE.Mesh(tubeGeo2); tube.position.set(0,FY-0.02,tz); t.push(tube);
    }
    g.add(mergeStatic(t,tubeMat));                 // both tubes, one draw, one material
  }
  g.position.set(wx,0,wz);
  if(alongZ) g.rotation.y=Math.PI/2;
  return {group:g, glowMat, tubeMat, fixY:FY-0.35};
}

/* Silk hung in open air: a thread is far thinner than a pixel from across the
   room and a pipe if it is drawn wide enough to see. So a line is a ribbon
   turned to the eye in the vertex shader, never narrower than about a pixel:
   what it lacks in width it gives back in alpha, and most of what shows is
   GLINT, broken up along its length. */
const silkMat=new THREE.ShaderMaterial({transparent:true, depthWrite:false, fog:true, side:THREE.DoubleSide,
  uniforms:THREE.UniformsUtils.merge([THREE.UniformsLib.fog,{uH:{value:720}, uCol:{value:new THREE.Color(0xd9dee1)}}]),
  vertexShader:`attribute vec3 aT; attribute vec4 aS; uniform float uH; varying vec3 vS;
#include <fog_pars_vertex>
void main(){
  vec4 mvPosition=modelViewMatrix*vec4(position,1.0);
  vec2 t=normalize((modelViewMatrix*vec4(aT,0.0)).xy+vec2(1e-5,0.0));
  float px=2.0*max(0.05,-mvPosition.z)/(projectionMatrix[1][1]*uH), w=max(aS.y,px*0.62);
  mvPosition.xy+=vec2(-t.y,t.x)*aS.x*w;
  vS=vec3(aS.x,aS.z,aS.w*min(1.0,0.42+0.58*aS.y/w));
  gl_Position=projectionMatrix*mvPosition;
  #include <fog_vertex>
}`,
  fragmentShader:`uniform vec3 uCol; varying vec3 vS;
#include <fog_pars_fragment>
float h1(float n){ return fract(sin(n)*43758.5453); }
void main(){
  float s=vS.y*2.3, i=floor(s), f=fract(s), g=mix(h1(i),h1(i+1.0),f*f*(3.0-2.0*f));
  float bead=smoothstep(0.86,1.0,h1(floor(vS.y*31.0)));
  gl_FragColor=vec4(uCol*(0.62+0.55*g*g+0.5*bead),vS.z*(0.45+0.8*g)*(1.0-0.6*vS.x*vS.x));
  #include <fog_fragment>
}`});
class SilkAcc{
  constructor(){ this.p=[]; this.t=[]; this.s=[]; this.i=[]; }
  /* a thread through `pts`: half-width in metres and how strongly it shows */
  line(pts,w,a,fade=0){
    let d=0; const o=this.p.length/3, n=pts.length, d0=pts[0].x*7.1+pts[0].z*3.3;
    pts.forEach((p,k)=>{
      const q=pts[Math.min(n-1,k+1)], r=pts[Math.max(0,k-1)]; if(k) d+=p.distanceTo(pts[k-1]);
      for(const s of[-1,1]){ this.p.push(p.x,p.y,p.z); this.t.push(q.x-r.x,q.y-r.y,q.z-r.z); this.s.push(s,w,d+d0,a*(1-fade*k/(n-1))); }
      if(k){ const b=o+k*2; this.i.push(b-2,b-1,b, b-1,b+1,b); }
    });
  }
  geometry(){
    const g=new THREE.BufferGeometry();
    g.setAttribute("position",new THREE.Float32BufferAttribute(this.p,3)); g.setAttribute("aT",new THREE.Float32BufferAttribute(this.t,3));
    g.setAttribute("aS",new THREE.Float32BufferAttribute(this.s,4)); g.setIndex(this.i); return g;
  }
  mesh(){ const m=new THREE.Mesh(this.geometry(),silkMat); m.onBeforeRender=silkSize; return m; }
}
const silkSize=()=>{ silkMat.uniforms.uH.value=renderer.domElement.height; };
/* ---------------- the way down ----------------
   A round shaft behind the desk: the floor torn open in section, the earth
   the librarian clawed through, and under that the dressed stone of a stair
   that was down here long before the library was built on top of it —
   wedge treads let into the wall, worn hollow in the middle, an iron rail
   spiralling down the open well, and a blue light below that fills the
   depth like water. Built with the level, hidden under a carpet plug until
   the terminal ending digs it open. */
const HOLE_R=2.7, HOLE_DEPTH=22;
const STAIR_RISE=4.48, STAIR_STEPS=16;           // rise per revolution / steps per revolution
/* the treads run from the well's edge right into the masonry */
export const STAIR={RISE:STAIR_RISE, STEPS:STAIR_STEPS, IN:1.36, OUT:2.9, T:0.32, RAIL_R:1.47};
const STEP_A=Math.PI*2/STAIR_STEPS, COURSE=STAIR_RISE/STAIR_STEPS;
/* the shaft's builders roll their own dice, so what they draw never moves a
   prop dealt after them */
const seeded=s=>()=>{ s=(s+0x6D2B79F5)|0; let t=Math.imul(s^(s>>>15),1|s); t=(t+Math.imul(t^(t>>>7),61|t))^t; return ((t^(t>>>14))>>>0)/4294967296; };
const fmod=(a,b)=>((a%b)+b)%b, smooth=(a,b,x)=>{ const t=clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
/* noise round a ring: whole harmonics, so it closes */
const ringNoise=(rnd,lo,hi,n=5)=>{
  const h=[]; for(let i=0;i<n;i++) h.push([Math.round(lerp(lo,hi,n>1? i/(n-1):0)),rnd()*7,0.6+rnd()*0.8]);
  const k=1/Math.sqrt(n*0.7);
  return (a,ph=0)=>{ let s=0; for(const [f,p,w] of h) s+=Math.sin(a*f+p+ph*(1+f*0.13))*w; return s*k; };
};
/* Everything in the shaft is one accumulator a material: position, normal,
   uv and a baked tone per vertex (contact shade, wear, damp) in one mesh. */
export class ShaftAcc{
  constructor(){ this.pos=[]; this.nor=[]; this.uv=[]; this.col=[]; this.idx=[]; }
  get n(){ return this.pos.length/3; }
  vert(x,y,z,nx,ny,nz,u,v,c){ this.pos.push(x,y,z); this.nor.push(nx,ny,nz); this.uv.push(u,v); this.col.push(c[0],c[1],c[2]); return this.n-1; }
  tri(a,b,c){ this.idx.push(a,b,c); }
  /* an (nu × nv) sheet from fn(i,j)=[x,y,z,u,v,[r,g,b]], wound to face `want`
     (a function of a point); `ring` closes the normals over the uv seam,
     `flat` gives every triangle its own */
  grid(nu,nv,fn,want,{ring=false,flat=false}={}){
    const W=nu+1, P=[], T=[], N=[];
    for(let j=0;j<=nv;j++) for(let i=0;i<=nu;i++){ P.push(fn(i,j)); N.push([0,0,0]); }
    for(let j=0;j<nv;j++) for(let i=0;i<nu;i++){ const a=j*W+i; T.push([a,a+1,a+W],[a+1,a+W+1,a+W]); }
    const face=t=>{ const [p,q,r]=t.map(k=>P[k]), ax=q[0]-p[0],ay=q[1]-p[1],az=q[2]-p[2],bx=r[0]-p[0],by=r[1]-p[1],bz=r[2]-p[2];
      return [ay*bz-az*by, az*bx-ax*bz, ax*by-ay*bx]; };
    let s=0; const F=T.map(face);
    F.forEach((f,k)=>{ const w=want(P[T[k][0]]); s+=f[0]*w[0]+f[1]*w[1]+f[2]*w[2]; });
    const sg=s<0? -1 : 1;
    if(flat){
      F.forEach((f,k)=>{ const l=(Math.hypot(f[0],f[1],f[2])||1)*sg, t=sg>0? T[k] : [T[k][0],T[k][2],T[k][1]];
        this.idx.push(...t.map(i=>{ const p=P[i]; return this.vert(p[0],p[1],p[2],f[0]/l,f[1]/l,f[2]/l,p[3],p[4],p[5]); })); });
      return;
    }
    F.forEach((f,k)=>{ for(const i of T[k]) for(let c=0;c<3;c++) N[i][c]+=f[c]*sg; });
    if(ring) for(let j=0;j<=nv;j++){ const a=N[j*W], b=N[j*W+nu]; for(let c=0;c<3;c++) a[c]=b[c]=a[c]+b[c]; }
    const o=this.n;
    P.forEach((p,i)=>{ const q=N[i], l=Math.hypot(q[0],q[1],q[2])||1; this.vert(p[0],p[1],p[2],q[0]/l,q[1]/l,q[2]/l,p[3],p[4],p[5]); });
    for(const t of T){ if(sg>0) this.idx.push(o+t[0],o+t[1],o+t[2]); else this.idx.push(o+t[0],o+t[2],o+t[1]); }
  }
  /* any finished geometry under a matrix; uvf/colf (point, normal, index) replace what it carries */
  geo(g,M,uvf,colf){
    const p=g.attributes.position, q=g.attributes.normal, t=g.attributes.uv, k=g.attributes.color, o=this.n;
    const a=new THREE.Vector3(), b=new THREE.Vector3(), nm=new THREE.Matrix3().getNormalMatrix(M);
    for(let i=0;i<p.count;i++){
      a.fromBufferAttribute(p,i).applyMatrix4(M); b.fromBufferAttribute(q,i).applyMatrix3(nm).normalize();
      const w=uvf? uvf(a,b,i) : [t.getX(i),t.getY(i)], c=k? [k.getX(i),k.getY(i),k.getZ(i)] : [1,1,1], f=colf? colf(a,b,i) : [1,1,1];
      this.vert(a.x,a.y,a.z,b.x,b.y,b.z,w[0],w[1],[c[0]*f[0],c[1]*f[1],c[2]*f[2]]);
    }
    if(g.index) for(let i=0;i<g.index.count;i++) this.idx.push(o+g.index.getX(i)); else for(let i=0;i<p.count;i++) this.idx.push(o+i);
  }
  /* a tapering rod through `pts` */
  rod(pts,r0,r1,sides,segs,col,uvS=1.4){
    const cv=new THREE.CatmullRomCurve3(pts), F=cv.computeFrenetFrames(segs,false), L=cv.getLength();
    this.grid(sides,segs,(i,j)=>{
      const t=j/segs, p=cv.getPointAt(t), a=i/sides*Math.PI*2, r=lerp(r0,r1,t), n=F.normals[j], b=F.binormals[j], c=Math.cos(a)*r, s=Math.sin(a)*r;
      const k=0.85+0.3*hash(Math.floor(t*segs)*7.1+pts[0].x*31);
      return [p.x+n.x*c+b.x*s, p.y+n.y*c+b.y*s, p.z+n.z*c+b.z*s, i/sides*0.15, t*L*uvS, [col[0]*k,col[1]*k,col[2]*k]];
    },(()=>{ const q=new THREE.Vector3(); return p=>{ let d=1e9, m=null; q.set(p[0],p[1],p[2]);
        for(const c of pts){ const e=c.distanceToSquared(q); if(e<d){ d=e; m=c; } } return [p[0]-m.x,p[1]-m.y,p[2]-m.z]; }; })(),{ring:true});
  }
  /* a broken slab: a convex outline [[x,z]…] with a thickness, every face flat,
     the underside knocked in so no two edges are square */
  prism(out,h,M,rnd,uvf,cTop,cSide){
    const n=out.length, v=new THREE.Vector3(), at=(x,y,z)=>{ v.set(x,y,z).applyMatrix4(M); return [v.x,v.y,v.z]; };
    const cx=out.reduce((s,p)=>s+p[0],0)/n, cz=out.reduce((s,p)=>s+p[1],0)/n;
    const T=out.map(([x,z])=>[x,h/2-rnd()*h*0.08,z]), B=out.map(([x,z])=>{ const k=0.8+rnd()*0.28; return [cx+(x-cx)*k,-h/2+rnd()*h*0.25,cz+(z-cz)*k]; });
    const E=T.map(p=>[cx+(p[0]-cx)*1.03,p[1]-0.018-rnd()*0.02,cz+(p[2]-cz)*1.03]);
    const face=(ps,c)=>{
      const w=ps.map(p=>at(...p)), [a,b,d]=w, ax=b[0]-a[0],ay=b[1]-a[1],az=b[2]-a[2],bx=d[0]-a[0],by=d[1]-a[1],bz=d[2]-a[2];
      let q=[ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx]; const l=Math.hypot(...q)||1;
      const o=at(cx,0,cz), out1=(a[0]-o[0])*q[0]+(a[1]-o[1])*q[1]+(a[2]-o[2])*q[2]>0, s=out1? 1/l : -1/l;
      const ids=ps.map((p,i)=>{ const u=uvf(p,q); return this.vert(w[i][0],w[i][1],w[i][2],q[0]*s,q[1]*s,q[2]*s,u[0],u[1],c); });
      if(out1) this.idx.push(...ids); else this.idx.push(ids[0],ids[2],ids[1]);
    };
    for(let i=0;i<n;i++){
      const j=(i+1)%n, k=0.8+rnd()*0.35, cs=cSide.map(x=>x*k);
      face([[cx,h/2,cz],T[i],T[j]],cTop); face([[cx,-h/2,cz],B[i],B[j]],cs);
      face([T[i],E[i],E[j]],cTop); face([T[i],E[j],T[j]],cTop);
      face([E[i],B[i],B[j]],cs); face([E[i],B[j],E[j]],cs);
    }
  }
  mesh(mat){
    const g=new THREE.BufferGeometry();
    g.setAttribute("position",new THREE.Float32BufferAttribute(this.pos,3));
    g.setAttribute("normal",new THREE.Float32BufferAttribute(this.nor,3));
    g.setAttribute("uv",new THREE.Float32BufferAttribute(this.uv,2));
    g.setAttribute("color",new THREE.Float32BufferAttribute(this.col,3));
    g.setIndex(this.idx);
    const m=new THREE.Mesh(g,mat); m.matrixAutoUpdate=false; m.updateMatrix(); return m;
  }
}
/* One tread, in its own frame: an annular sector from angle 0 to one step
   (plus a nosing), top at y=0. Placed with rotation.y=−θ its span starts at
   world angle θ — the same convention libGroundY reads the stair with, so
   what you see under your feet is what you are standing on. The tone baked
   into it is the stair's age: dirt in the angle under the next riser and
   along the wall, the walking line rubbed pale, a nosing chipped somewhere
   different on each `variant` (−1 is the plain one for the depths). */
const TREAD_GEO=new Map();
export function stairTreadGeo(variant=0){
  if(TREAD_GEO.has(variant)) return TREAD_GEO.get(variant);
  const {IN,OUT,T}=STAIR, rnd=seeded(variant*977+5), far=variant<0;
  const phiF=STEP_A+0.0225, top=phiF-0.024, A=new ShaftAcc();
  const RS=far? [IN,2.1,OUT] : [IN,1.62,1.88,2.12,2.36,2.6,OUT], AS=far? [0,1] : [0,0.24,0.62,1], nr=RS.length-1;
  const chip=RS.map(r=>far? 0 : (rnd()<0.3? 0.03+rnd()*0.045 : rnd()*0.012)/r);
  const walk=r=>Math.exp(-Math.pow((r-2.06)/0.34,2)), wall=r=>smooth(OUT-0.05,2.3,r);
  const edge=i=>top-chip[i], grain=(r,f)=>0.9+0.2*hash(Math.round(r*50)*3.7+Math.round(f*300)*1.9+variant*11);
  const yTop=(i,k)=>k===0||far? 0 : -0.02*walk(RS[i])*AS[k]-(AS[k]===1? chip[i]*0.25 : 0);
  const P=(r,f,y,u,v,t)=>[r*Math.cos(f),y,r*Math.sin(f),u,v,[t*1.0,t*0.99,t*0.97]];
  const planar=(r,f)=>[r*Math.cos(f)*0.5+variant*0.31, r*Math.sin(f)*0.5+variant*0.17];
  A.grid(nr,AS.length-1,(i,k)=>{ const r=RS[i], f=AS[k]*edge(i), w=planar(r,f);
    return P(r,f,yTop(i,k),w[0],w[1],grain(r,f)*(0.42+0.58*smooth(0,0.45,AS[k]))*(0.5+0.5*wall(r))*(0.86+0.5*walk(r)*AS[k])); },()=>[0,1,0]);
  const fr=[-Math.sin(phiF),0,Math.cos(phiF)], ek=AS.length-1;
  A.grid(nr,1,(i,k)=>{ const r=RS[i], y=yTop(i,ek);
    return k? P(r,phiF-chip[i]*0.5,y-0.035,r*0.5,-0.02,1.0*(0.5+0.5*wall(r))) : P(r,edge(i),y,r*0.5,0,(1.2+0.35*walk(r))*(0.5+0.5*wall(r))); },()=>[fr[0],1,fr[2]]);
  A.grid(nr,1,(i,k)=>{ const r=RS[i];
    return k? P(r,phiF,-T,r*0.5,-T*0.5,0.34) : P(r,phiF-chip[i]*0.5,yTop(i,ek)-0.035,r*0.5,-0.02,0.85*(0.5+0.5*wall(r))); },()=>fr);
  A.grid(1,1,(i,k)=>P(i?OUT:IN,0,k?-T:0,(i?OUT:IN)*0.5,k?-T*0.5:0,0.55),()=>[0,0,-1]);
  const fs=far? 2 : 4;
  A.grid(1,fs,(i,k)=>{ const r=i?OUT:IN, f=phiF*k/fs, w=planar(r,f); return P(r,f,-T,w[0],w[1],i? 0.3 : 0.6); },()=>[0,-1,0]);
  A.grid(fs,1,(k,j)=>{ const f=phiF*k/fs; return P(IN,f,j? -T : (k===fs? yTop(0,ek)-0.035 : 0),f*IN*0.5,j? -T*0.5 : 0,j? 0.6 : 1.05); },p=>[-p[0],0,-p[2]]);
  const g=A.mesh(null).geometry;
  TREAD_GEO.set(variant,markShared(g));
  return g;
}
/* The iron rail, one mesh: a post on every other tread, a handrail and a
   mid-rail following the treads. `list` is the treads it runs over, each
   {th, y} (span start angle, top height), about the centre (cx,cz). It is
   torn off at the list's first end: the last of the bar hangs bent into the
   well. `more(acc)` adds iron of the caller's own to the same mesh. */
export function stairRailMeshes(cx,cz,list,mat,more){
  const R=STAIR.RAIL_R, A=new ShaftAcc(), hi=[], lo=[];
  if(list.length>1){
    const t0=list[0], sg=Math.sign(list[1].th-t0.th)||1, dy=list[1].y-t0.y;
    const torn=(h,back,drop,inn)=>{ const a=t0.th+STEP_A*(0.5-sg*back), r=R-inn; return new THREE.Vector3(cx+Math.cos(a)*r,t0.y-dy*back+h-drop,cz+Math.sin(a)*r); };
    hi.push(torn(0.95,1.15,0.42,0.30),torn(0.95,0.72,0.1,0.10)); lo.push(torn(0.45,0.9,0.3,0.06),torn(0.45,0.5,0.06,0));
  }
  list.forEach((t,i)=>{
    const a=t.th+STEP_A*0.5, x=cx+Math.cos(a)*R, z=cz+Math.sin(a)*R;
    hi.push(new THREE.Vector3(x,t.y+0.95,z)); lo.push(new THREE.Vector3(x,t.y+0.45,z));
    if(i%2===0){
      const M=new THREE.Matrix4(), v=0.7+0.5*hash(i*3.3);
      A.geo(RAIL_POST,M.makeTranslation(x,t.y,z),null,p=>{ const k=p.y-t.y<0.2? 1.25 : v; return [k*1.15,k*0.95,k*0.8]; });
    }
  });
  if(hi.length>3){
    A.rod(hi,0.021,0.021,6,Math.round(hi.length*2),[1.5,1.4,1.3]);
    A.rod(lo,0.010,0.010,3,lo.length*2,[1.0,0.85,0.72]);
  }
  if(more) more(A);
  return A.n? [A.mesh(mat)] : [];
}
/* foot, shank, a knop at the mid-rail and a saddle under the hand: turned as one */
const RAIL_POST=(()=>{
  const g=new THREE.LatheGeometry([[0.045,0],[0.040,0.016],[0.0165,0.035],[0.0145,0.42],[0.025,0.45],[0.0145,0.49],[0.017,0.945]].map(p=>new THREE.Vector2(p[0],p[1])),5);
  return markShared(g);
})();
/* The shaft's own weather: every surface in it drifts toward one colour the
   further along the shaft it sits, so the stair fades into the light below
   (or, from THE NEST, into the dark above) and nothing has to be a plane
   stood across the shaft for the camera to walk through. */
function hazeCompile(sh){
  const h=this.userData.haze;
  sh.uniforms.uHaze={value:h.col}; sh.uniforms.uHazeY={value:h.range};
  sh.vertexShader=sh.vertexShader.replace("#include <common>","#include <common>\nvarying float vHzY;")
    .replace("#include <project_vertex>","#include <project_vertex>\n  vHzY=(modelMatrix*vec4(transformed,1.0)).y;");
  sh.fragmentShader=sh.fragmentShader.replace("#include <common>","#include <common>\nuniform vec3 uHaze; uniform vec3 uHazeY; varying float vHzY;")
    .replace("#include <fog_fragment>","gl_FragColor.rgb=mix(gl_FragColor.rgb,uHaze,smoothstep(0.0,1.0,(vHzY-uHazeY.x)/(uHazeY.y-uHazeY.x))*uHazeY.z);\n#include <fog_fragment>");
}
/* every shaft material is this one program: map, bump and baked tone, facing
   front (geometry is wound to face the well), hazed between heights y0 → y1 */
export function shaftMaterial(opt,col=0x1d5374,y0=-2.5,y1=-18,amount=0.8){
  const m=new THREE.MeshPhongMaterial({vertexColors:true, bumpMap:opt.map, ...opt});
  m.userData.haze={col:new THREE.Color(col), range:new THREE.Vector3(y0,y1,amount)};
  m.onBeforeCompile=hazeCompile;
  return m;
}
/* The masonry, laid block by block off the same table its map is painted
   from: each stone stands a little in or out of its neighbours with its
   arrises worn round, so the light coming along the shaft finds every joint.
   Course k runs from y0+k·COURSE; a course is one tread's rise, so the stair
   climbs the wall on the coursing. `shade(a,y)` is the baked contact tone,
   `skip(k,a)` leaves a stone out,
   courses where `open(k)` get the stones' other faces (with `outer`, the
   back as well, for a ring seen from outside), and courses where `plain(k)`
   are bare rings, for the stretch nobody gets near. */
export function courseWall(A,o){
  const {x,z,y0,courses,shade,skip,plain,open}=o, R=o.R||2.8, rnd=seeded(o.seed||1), REP=6, rows=[0,0.05,0.95,1];
  const tone=ringNoise(rnd,2,17,6), damp=ringNoise(rnd,5,31,5);
  const put=(a,y,r,nr,na,ny,c)=>{ const ca=Math.cos(a), sa=Math.sin(a), l=Math.hypot(nr,na,ny);
    return A.vert(x+ca*r,y,z+sa*r,(-ca*nr-sa*na)/l,ny/l,(-sa*nr+ca*na)/l,a/(Math.PI*2)*REP,(y-y0)/(8*COURSE),c); };
  for(let k=0;k<courses;k++){
    const yb=y0+k*COURSE;
    if(plain&&plain(k)){
      const N=48, o0=A.n;
      for(let i=0;i<=N;i++){ const a=i/N*Math.PI*2; for(const j of[0,1]){ const s=shade(a+(i<N?0.01:-0.01),yb+(j?0.96:0.04)*COURSE)*0.8; put(a,yb+j*COURSE,R,1,0,0,[s,s,s]); } }
      for(let i=0;i<N;i++){ const q=o0+i*2; A.idx.push(q,q+2,q+1, q+1,q+2,q+3); }
      continue;
    }
    const table=MAS_COURSES[7-fmod(k,8)];
    for(let rep=0;rep<REP;rep++) for(const [u0,u1] of table){
      const a0=(rep+u0)/REP*Math.PI*2, a1=(rep+u1)/REP*Math.PI*2, am=(a0+a1)/2, q=rnd(), set=rnd(), tl=(rnd()-0.5)*0.05, ty=(rnd()-0.5)*0.07;
      if(skip&&skip(k,am)) continue;
      const d=q<0.05? -0.035 : q>0.95? 0.034 : 0.004+0.017*set, cols=a1-a0>0.34? 3 : 2, b=Math.min(0.0075,(a1-a0)*0.2), o0=A.n;
      const own=(0.84+0.26*rnd())*(1+0.13*tone(am,yb*1.7)), wet=smooth(0.5,1.5,damp(am,yb*0.35))*0.4;
      const C=[a0]; for(let i=0;i<=cols;i++) C.push(lerp(a0+b,a1-b,i/cols)); C.push(a1);
      C.forEach((a,i)=>rows.forEach((v,j)=>{
        const side=i===0||i===C.length-1, cap=j===0||j===3, face=!side&&!cap;
        const e=(a-am)/(a1-a0), rr=face||(!side&&cap)||side? (side||cap? R+0.016 : R-d+e*tl) : R;
        const na=i<=1? -0.5 : i>=C.length-2? 0.5 : 0, ny=j<=1? -0.45 : 0.45;
        const s=shade(clamp(a,a0+0.004,a1-0.004),yb+v*COURSE)*own*(face? 1 : 0.5)*(1-wet);
        put(a,yb+v*COURSE,rr,1,(face? 0.35:1)*na-tl,(face? 0.35:1)*ny+ty,[s*1.03,s*(1+wet*0.06),s*(0.97+wet*0.2)]);
      }));
      for(let i=0;i<C.length-1;i++) for(let j=0;j<3;j++){ const p=o0+i*4+j; A.idx.push(p,p+4,p+1, p+1,p+4,p+5); }
      if(open&&open(k)) A.grid(4,1,(i,j)=>{ const a=i===0||i===3||i===4? a0 : a1, y=yb+(i>1&&i<4? COURSE : 0), r=R+(j? 0.24 : 0.014), t=own*(j? 0.25 : 0.62);
        return [x+Math.cos(a)*r,y,z+Math.sin(a)*r,am+(i%2)*0.3+j*0.1,(y-y0)/(8*COURSE)+j*0.08,[t,t,t]]; },
        p=>{ const c=Math.cos(am), s=Math.sin(am), rc=R+0.12; return [p[0]-x-c*rc,p[1]-yb-COURSE/2,p[2]-z-s*rc]; },{flat:true});
      if(open&&open(k)&&o.outer){ const t=own*0.8, q=[[a1,0],[a0,0],[a0,1],[a1,1]].map(([a,j])=>{ const c=Math.cos(a), s=Math.sin(a), r=R+0.24; return A.vert(x+c*r,yb+j*COURSE,z+s*r,c,0,s,a/(Math.PI*2)*REP,(yb+j*COURSE-y0)/(8*COURSE),[t,t,t]); }); A.idx.push(q[0],q[1],q[2],q[0],q[2],q[3]); }
    }
  }
}
/* contact shade off the stair: dark in the angle over a tread and under the
   next flight's soffit. The tread spanning from angle a0 has its top at y0; the
   stair has none above `top` or below `foot` */
export function stairShade(a0,y0,top=1e9,foot=-1e9){
  return (a,y)=>{
    const j=Math.floor(fmod(a-a0,Math.PI*2)/STEP_A), q=fmod(y-(y0-j*COURSE),STAIR_RISE), u=STAIR_RISE-STAIR.T-q;
    const over=y-q+STAIR_RISE<=top, under=y-q>=foot;
    return over&&u<0? 0.3 : (under? 0.42+0.58*smooth(-0.05,0.55,q) : 1)*(over? 0.45+0.55*smooth(0,0.8,u) : 1);
  };
}
/* declared nearest first: r128 draws opaque meshes of one program in material
   order, and the masonry is behind all of it */
const ironMat=shaftMaterial({map:texSpoil, bumpScale:0.006, color:0x8a8078, specular:0x5a5652, shininess:34});
const slabMat=shaftMaterial({map:texSlabSection, bumpScale:0.03, color:0xeae2d4, specular:0x0e0e0e, shininess:5});
const stepMat=shaftMaterial({map:texCaveRock, bumpScale:0.05, color:0xc8c8c4, emissive:0x05080c, specular:0x181c22, shininess:12});
const earthMat=shaftMaterial({map:texSpoil, bumpScale:0.075, color:0xffffff, specular:0x0a0806, shininess:4});
const masonryMat=shaftMaterial({map:texShaftMasonry, bumpMap:texShaftMasonryBump, bumpScale:0.03, color:0x94908a, specular:0x1a1e24, shininess:14, emissive:0x03060a});
/* multiplied, so it wears the carpet's own light instead of working it out again */
const dustMat=new THREE.MeshBasicMaterial({map:texDigDust, transparent:true, blending:THREE.MultiplyBlending, depthWrite:false, fog:false, toneMapped:false,
  polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2});
/* the light in the well: a stack of soft discs in one mesh, deepest first,
   which is back to front from anywhere you can look down it */
const wellMat=new THREE.MeshBasicMaterial({map:texWellGlow, color:0x3a93c6, transparent:true, opacity:0.13, depthWrite:false});
for(const t of[texShaftMasonry,texShaftMasonryBump,texSpoil,texSlabSection]) t.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
let dotTex=null;
function motesTex(){
  if(dotTex) return dotTex;
  dotTex=makeCanvas(32,32,(g,w,h)=>{ const gr=g.createRadialGradient(16,16,0,16,16,16);
    gr.addColorStop(0,"rgba(255,255,255,1)"); gr.addColorStop(0.4,"rgba(255,255,255,0.35)"); gr.addColorStop(1,"rgba(255,255,255,0)");
    g.fillStyle=gr; g.fillRect(0,0,w,h); });
  markShared(dotTex);
  return dotTex;
}
/* a clod: an icosahedron knocked about by where its corners are, flat-faced */
const CLOD=new THREE.IcosahedronGeometry(1,0);
function clod(A,x,y,z,s,sq,seed,c){
  const p=CLOD.attributes.position, ry=seed*2.4, cr=Math.cos(ry), sr=Math.sin(ry);
  for(let i=0;i<p.count;i+=3){
    const v=[0,1,2].map(k=>{ const a=p.getX(i+k), b=p.getY(i+k), d=p.getZ(i+k), n=0.62+0.6*hash(Math.round(a*9)*1.7+Math.round(b*9)*5.3+Math.round(d*9)*9.1+seed);
      return [(a*cr-d*sr)*n*s,b*n*s*sq,(a*sr+d*cr)*n*s*(0.75+0.4*hash(seed))]; });
    if(v[0][1]<-0.35*s*sq&&v[1][1]<-0.35*s*sq&&v[2][1]<-0.35*s*sq) continue;      // buried
    const ax=v[1][0]-v[0][0],ay=v[1][1]-v[0][1],az=v[1][2]-v[0][2],bx=v[2][0]-v[0][0],by=v[2][1]-v[0][1],bz=v[2][2]-v[0][2];
    const n=[ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx], l=Math.hypot(...n)||1;
    A.idx.push(...v.map(q=>{ const k=0.72+0.4*clamp(q[1]/(s*sq),-1,1); return A.vert(x+q[0],y+q[1],z+q[2],n[0]/l,n[1]/l,n[2]/l,(x+q[0]+q[1])*0.7,(z+q[2])*0.7+q[1],[c[0]*k,c[1]*k,c[2]*k]); }));
  }
}
function buildHole(hc,carpetMat){
  const SZ=LW*CELL, TAU=Math.PI*2, RC=HOLE_R-0.62;
  const g=new THREE.Group();
  g.visible=false;
  const roll=()=>Math.floor(Math.random()*1e9), rnd=seeded(roll()^roll()^roll()), rr=(a,b)=>a+rnd()*(b-a);
  const stair={a0:Math.PI/2, dir:1, rc:RC, rise:STAIR_RISE, steps:STAIR_STEPS, n:Math.round(4.5*STAIR_STEPS)};
  const shade=stairShade(stair.a0,-0.02,-0.01), V3=(a,r,y)=>new THREE.Vector3(hc.x+Math.cos(a)*r,y,hc.z+Math.sin(a)*r);
  const inward=p=>[hc.x-p[0],0,hc.z-p[2]], up=()=>[0,1,0], dirt=new ShaftAcc(), spoil=new ShaftAcc(), slab=new ShaftAcc(), wall=new ShaftAcc(), steps=new ShaftAcc(), rug=new ShaftAcc();
  const EARTH=[1.25,0.84,0.90], SPOIL=[0.95,0.84,0.86], tint=(c,k)=>[c[0]*k,c[1]*k,c[2]*k];
  /* ---- the floor, broken through ----
     The slab's broken edge leans in past the circle the floor is cut on, by
     as much as a head coming down the flight below it leaves room for. */
  const room=a=>{ const j=fmod(a-stair.a0,TAU)/STEP_A; return j<3? 0.07 : j<10.5? lerp(0.07,0.17,smooth(3,4,j)) : j<14.5? 0.25 : lerp(0.25,0.07,smooth(14.5,15.6,j)); };
  const brk=[]; for(let a=0;a<TAU-0.06;a+=rr(0.09,0.30)) brk.push([a,rnd()<0.22? rr(0,0.15) : rr(0.3,1)]);
  const lip=a=>{ a=fmod(a,TAU); let i=brk.length-1; while(i>0&&brk[i][0]>a) i--; const p=brk[i], q=brk[(i+1)%brk.length], w=i+1<brk.length? q[0] : TAU;
    return HOLE_R-room(a)*lerp(p[1],q[1],(a-p[0])/(w-p[0]))-0.012*hash(Math.round(a*60)); };
  {
    const SEG=132, n1=ringNoise(rnd,9,41), n2=ringNoise(rnd,7,37);
    const rows=[[a=>2.76,-0.006,0.86,0.62],[a=>lip(a),-0.012,0.875,0.7],[a=>lip(a)+0.02,-0.05,0.8,0.62],[a=>lip(a)+0.035+0.02*n1(a),-0.2,0.6,0.5],[a=>Math.min(2.8,lip(a)+0.07+0.035*n2(a)),-0.36,0.33,0.4],[a=>2.84,-0.5,0.14,0.2]];
    slab.grid(SEG,rows.length-1,(i,j)=>{ const a=i/SEG*TAU, [f,y,v,t]=rows[j], b=i===SEG? 0 : a, r=f(b), yy=y-(j>1&&j<5? 0.03*hash((i%SEG)*3.1+j) : 0);
      const k=t*(0.72+0.5*hash(Math.floor((i%SEG)/3)*7.7+j)); return [hc.x+Math.cos(a)*r,yy,hc.z+Math.sin(a)*r,i/SEG*4,v,[k,k*0.98,k*0.94]]; },
      p=>[(hc.x-p[0]),1.2,(hc.z-p[2])],{flat:true});
  }
  /* ---- the carpet, torn ----
     Sheets of it round the edge, each lifted off the screed and either
     buckled, sagging over the break under its own weight, or folded back on
     itself with the jute up. The steps in are left clear of the big folds. */
  const sheets=[];
  {
    const NS=12, off=rr(0,1), cut=[]; for(let i=0;i<NS;i++) cut.push((i+rr(-0.3,0.3))/NS*TAU+off);
    for(let s=0;s<NS;s++){
      const a0=cut[s], a1=s+1<NS? cut[s+1] : cut[0]+TAU, mid=(a0+a1)/2, j=fmod(mid-stair.a0,TAU)/STEP_A, way=j<2.5||j>14, d=rnd();
      const kind=way? 0 : d<0.36? 1 : d<0.62? 2 : 0;                              // 0 sags · 1 folded back · 2 buckled
      sheets.push({a0,a1,kind,rb:HOLE_R+(kind===1? rr(0.45,0.85) : rr(0.25,0.6)),curl:rr(2.3,3.3),ph:rr(0,9),lift:rr(0.6,1.2),way});
    }
    const NV=7;
    for(const S of sheets){
      const nu=Math.max(4,Math.round((S.a1-S.a0)*2.7/0.12)), cols=[];
      for(let i=0;i<=nu;i++){
        const e=i/nu, jag=hash(i*5.3+S.ph)*0.5+hash(i*1.7+S.ph*3)*0.5, am=lerp(S.a0,S.a1,e);
        const over=S.kind===1? -0.06-0.16*jag : S.kind===2? 0.02-0.14*jag : (S.way? 0.03 : 0.06)+0.16*jag*(S.way? 0.4 : 1);
        const L=S.rb-lip(am)+over, ds=L/NV, col=[]; let r=S.rb, y=0.014, th=0;
        for(let k=0;k<=NV;k++){
          const t=k/NV, side=1-(S.kind===1? 0.26 : 0.06)*t, wob=(hash(k*3.1+S.ph+(e>0.5?7:0))-0.5)*0.05*t;
          const a=lerp((S.a0+S.a1)/2, am, side)+(i===0||i===nu? wob : 0);
          col.push([hc.x+Math.cos(a)*r,y,hc.z+Math.sin(a)*r,S.rb-t*L,am]);
          if(S.kind===1) th=S.curl*Math.pow(t,1.25)*(0.9+0.2*hash(S.ph+i*0.9|0));
          else if(S.kind===2) th=0.62*S.lift*Math.sin(t*TAU*0.92)+0.12*Math.sin(e*9+S.ph);
          else th=r<lip(am)+0.015? Math.max(-1.35,th-1.0) : 0.16*S.lift*Math.sin(t*5+S.ph+e*5);
          r-=Math.cos(th)*ds; y+=Math.sin(th)*ds;
          if(r>lip(am)-0.01) y=Math.max(0.014,y);
        }
        cols.push(col);
      }
      /* judged on the flat end of the sheet, which always faces up */
      const flatUp=(A,want,uvc)=>{ const B=new ShaftAcc();
        B.grid(nu,NV,(i,k)=>{ const c=cols[i][k], w=uvc(c,i,k); return [c[0],c[1],c[2],w[0],w[1],w[2]]; },p=>{ const r=Math.hypot(p[0]-hc.x,p[2]-hc.z); return r>S.rb-0.12? want : [0,0,0]; });
        const o=A.n; A.pos.push(...B.pos); A.nor.push(...B.nor); A.uv.push(...B.uv); A.col.push(...B.col); for(const q of B.idx) A.idx.push(o+q); };
      flatUp(rug,[0,1,0],(c,i,k)=>{ const q=(0.78-0.25*smooth(NV-2,NV,k))*(0.9+0.2*hash(i*2.9+k)); return [(hc.x+Math.cos(c[4])*c[3])/SZ+0.5,0.5-(hc.z+Math.sin(c[4])*c[3])/SZ,[q*1.04,q*0.98,q*0.93]]; });
      if(S.kind) flatUp(dirt,[0,-1,0],(c,i,k)=>{ const q=0.85+0.5*hash(i*2.3+k*5.9); return [c[4]*4,c[3]*1.5,[1.25*q,0.86*q,0.92*q]]; });
    }
    /* what was under it: a ring of dusty screed, seen where a sheet is folded back */
    const base=a=>{ for(const S of sheets){ const f=fmod(a-S.a0,TAU); if(f<=S.a1-S.a0) return S.rb; } return HOLE_R+0.3; };
    slab.grid(72,1,(i,k)=>{ const a=i/72*TAU, r=k? base(a)+0.01 : HOLE_R-0.03, q=0.6+0.25*hash((i%72)*3.7+k); return [hc.x+Math.cos(a)*r,0.007,hc.z+Math.sin(a)*r,i/72*4,k? 0.70 : 0.87,[q,q*0.95,q*0.88]]; },up);
  }
  /* ---- the earth it clawed through ----
     Undercut beneath the slab, dragged into sets of three grooves, slumped
     onto the old stair's broken top course. */
  {
    const SEG=192, NR=11, Y0=-0.44, Y1=-3.45, big=ringNoise(rnd,3,11), mid=ringNoise(rnd,13,31), fine=ringNoise(rnd,37,71), claws=[];
    for(let i=0;i<26;i++) claws.push({a:rr(0,TAU),y:rr(-0.45,-2.0),l:rr(0.7,1.5),s:rr(-0.2,0.2),w:rr(0.034,0.046),d:rr(0.07,0.13)});
    dirt.grid(SEG,NR,(i,j)=>{
      const b=(i%SEG)/SEG*TAU, a=i/SEG*TAU, y=lerp(Y0,Y1,j/NR);
      let cut=0; for(const c of claws){ const t=(c.y-y)/c.l; if(t<0||t>1) continue; const da=fmod(b-c.a-c.s*t+Math.PI,TAU)-Math.PI;
        for(let q=-1;q<=1;q++){ const e=(da-q*c.w*2.4)/c.w; if(e>-1.6&&e<1.6) cut=Math.max(cut,Math.exp(-e*e*2.2)*Math.sin(Math.PI*Math.pow(t,0.45))*c.d*(q? 0.8 : 1)); } }
      const under=0.09*smooth(-1.0,-0.5,y), low=0.2*smooth(-2.0,-2.75,y);
      const r=2.72+under+low+0.045*big(b,y*1.3)+0.022*mid(b,y*2.6)+0.012*fine(b,y*5)+cut;
      const k=(0.62+0.5*smooth(0.05,-0.05,0.022*mid(b,y*2.6)+0.03*big(b,y*1.3)))*(1-6*cut)*(0.3+0.7*smooth(-0.46,-1.0,y))*(0.35+0.65*shade(b+0.002,y))*1.15;
      return [hc.x+Math.cos(a)*r,y,hc.z+Math.sin(a)*r,i/SEG*10,y*0.58,tint(EARTH,Math.max(0.12,k))];
    },inward,{ring:true});
    for(let i=0;i<46;i++){                                    // stones and clods still half in it
      const a=rr(0,TAU), y=-0.62-rnd()*2.2, s=0.03+0.08*Math.pow(rnd(),2.2), p=V3(a,2.79+0.09*smooth(-1.0,-0.5,y)+0.2*smooth(-2.0,-2.75,y),y), q=1.0*(0.4+0.6*shade(a,y));
      clod(dirt,p.x,p.y,p.z,s,0.8,rnd()*50,rnd()<0.4? [1.5*q,1.5*q,1.6*q] : tint(EARTH,q*1.1));
    }
  }
  /* roots, hanging out of the earth it cut: they taper, and fork */
  for(let i=0;i<13;i++){
    const a=rr(0,TAU), y0=rr(-0.6,-1.7), len=rr(0.35,1.1), w=rr(0.004,0.011), bend=rr(-0.12,0.12), pts=[];
    for(let k=0;k<=4;k++){ const t=k/4; pts.push(V3(a+bend*t+rr(-0.02,0.02),2.84-0.34*Math.sin(t*1.9)*rr(0.7,1),y0-t*t*len+0.05*t)); }
    const c=[0.95,0.72,0.55]; dirt.rod(pts,w,w*0.2,4,8,c);
    for(let f=0;f<2;f++){ const p=pts[1+f], q=p.clone(); q.x+=rr(-0.14,0.14); q.z+=rr(-0.14,0.14); q.y-=rr(0.12,0.4); dirt.rod([p,p.clone().lerp(q,0.5).add(new THREE.Vector3(rr(-0.03,0.03),0,rr(-0.03,0.03))),q],w*0.5,w*0.1,3,3,c); }
  }
  /* ---- the masonry, its top courses broken and buried ---- */
  const NC=78, MAS_B=-0.02-NC*COURSE, top=ringNoise(rnd,2,5);
  courseWall(wall,{x:hc.x,z:hc.z,y0:MAS_B,courses:69,shade,seed:Math.floor(rnd()*1e6),
    skip:(k,a)=>k>65&&k-65>1.9+1.3*top(a), plain:k=>k<51, open:k=>k>63});
  /* ---- the stair ---- */
  const list=[];
  for(let i=0;i<stair.n;i++){
    const th=stair.a0+i*STEP_A, y=-0.02-i*COURSE, q=0.9+0.2*hash(i*7.7);
    const M=new THREE.Matrix4().makeRotationY(-th).setPosition(hc.x,y,hc.z);
    /* soil has washed down over the first of them */
    steps.geo(stairTreadGeo(i>32? -1 : i%4),M,null,(p,n)=>{ const e=i<11&&n.y>0.5? smooth(11,2,i)*smooth(1.9,2.7,Math.hypot(p.x-hc.x,p.z-hc.z)) : 0; return [q*(1-0.1*e),q*(1-0.32*e),q*(1-0.45*e)]; });
    list.push({th,y});
  }
  for(let i=0;i<46;i++){                                      // crumbs of the dig, down the first turn
    const j=Math.floor(Math.pow(rnd(),1.6)*15), a=stair.a0+(j+rr(0.12,0.9))*STEP_A, r=rnd()<0.7? rr(2.3,2.66) : rr(1.5,2.3), p=V3(a,r,-0.02-j*COURSE);
    clod(dirt,p.x,p.y,p.z,0.018+0.06*Math.pow(rnd(),2.5),0.7,rnd()*50,tint(EARTH,0.9));
  }
  /* ---- iron: the rail, and the slab's own bars bent out of the break ---- */
  for(const r of stairRailMeshes(hc.x,hc.z,list,ironMat,A=>{
    for(let i=0;i<15;i++){
      const a=(i+rr(0.1,0.8))/15*TAU, ro=room(a), R0=lip(a), y=-0.2-rnd()*0.06, len=ro<0.1? rr(0.03,0.07) : rr(0.08,ro+0.1), dn=rr(-0.05,0.16);
      const e=Math.max(2.42,R0-len);
      A.rod([V3(a,R0+0.14,y),V3(a,lerp(R0,e,0.35),y),V3(a+rr(-0.02,0.02),lerp(R0,e,0.8),y-dn*0.5),V3(a+rr(-0.04,0.04),e,y-dn)],0.0085,0.008,5,5,[1.7,1.05,0.7],3);
    }
  })) g.add(r);
  /* ---- what came up ---- */
  /* one long bank of spoil flung back behind the digger (it faced the desk,
     south), its foot run out under the carpet's own line */
  const bankN=(x,z)=>0.5*Math.sin(x*2.3+z*1.1)*Math.sin(z*2.9-x*0.7)+0.3*Math.sin(x*5.1+z*4.3)+0.22*Math.sin(x*9.7-z*8.1)*Math.sin(z*6.1);
  const side=ringNoise(rnd,2,7,4);
  const bank=(a,r)=>{ const d=Math.abs(fmod(a+Math.PI/2+Math.PI,TAU)-Math.PI), w=smooth(1.55,0.55,d)*(0.8+0.25*side(a));
    const c=3.75+0.25*side(a+1), p=smooth(2.72,c,r)*smooth(5.25+0.35*side(a+2),c+0.1,r);
    return w*p*0.42*(1+0.5*bankN(r*Math.cos(a)*1.3,r*Math.sin(a)*1.3))-0.035+0.02*bankN(r*5*Math.cos(a),r*5*Math.sin(a)); };
  spoil.grid(50,11,(i,j)=>{ const a=-Math.PI/2+(i/50-0.5)*3.3, r=lerp(2.75,5.7,j/11), y=bank(a,r), k=0.5+1.0*smooth(-0.03,0.4,y)+0.2*bankN(r*7*Math.cos(a),r*7*Math.sin(a));
    return [hc.x+Math.cos(a)*r,y,hc.z+Math.sin(a)*r,Math.cos(a)*r*0.62,Math.sin(a)*r*0.62,tint(SPOIL,k)]; },up);
  for(let i=0;i<120;i++){
    const north=i<78, a=north? -Math.PI/2+rr(-1.35,1.35)*rr(0.5,1) : rr(0,TAU), r=north? rr(2.9,5.6) : HOLE_R+0.25+2.9*Math.pow(rnd(),1.7);
    const s=0.022+(north? 0.13 : 0.08)*Math.pow(rnd(),2.6), y=north? Math.max(0,bank(a,r)) : 0, p=V3(a,r,y+0.01);
    clod(spoil,p.x,p.y,p.z,s,0.72,rnd()*50,rnd()<0.14? [1.5,1.5,1.55] : tint(SPOIL,rr(0.8,1.25)));
  }
  /* the slab came up in plates, screed side pale, and one is still hanging */
  {
    const plate=(M,w,h,n=6)=>{ const o=[], q=rnd()*6; for(let i=0;i<n;i++){ const a=(i+rr(-0.28,0.28))/n*TAU+q; o.push([Math.cos(a)*w*rr(0.75,1.1),Math.sin(a)*w*rr(0.6,0.95)]); }
      const u0=rnd()*3; slab.prism(o,h,M,rnd,p=>[u0+(p[0]+p[1]*0.3)*0.9,0.48+clamp((p[2]*0.6+p[1])*0.6,-0.2,0.2)],[0.78,0.76,0.72],[0.5,0.48,0.45]); };
    const M=new THREE.Matrix4(), E=new THREE.Euler(), Q=new THREE.Quaternion(), one=new THREE.Vector3(1,1,1), lay=(a,r,y,rx,ry,rz)=>M.compose(V3(a,r,y),Q.setFromEuler(E.set(rx,ry,rz)),one);
    for(let i=0;i<13;i++){
      const north=i<8, a=north? -Math.PI/2+rr(-1.5,1.5) : rr(0,TAU), r=HOLE_R+rr(0.55,2.1), w=rr(0.1,0.34), y=north? Math.max(0,bank(a,r)) : 0;
      plate(lay(a,r,y+0.05+w*0.12,rr(-0.35,0.35),rnd()*6,rr(-0.35,0.35)),w,rr(0.07,0.13));
    }
    const ah=stair.a0+12.6*STEP_A; plate(lay(ah,2.58,-0.62,0.25,-ah,-0.95),0.3,0.15,7);
  }
  /* ---- the light below, filling the well ---- */
  const glow=[];
  {
    const N=13, pos=[], uv=[], idx=[], S=1.42;
    for(let i=0;i<N;i++){ const y=lerp(-19.5,-2.6,Math.pow(i/(N-1),0.85)), o=i*4;
      pos.push(hc.x-S,y,hc.z-S, hc.x+S,y,hc.z-S, hc.x+S,y,hc.z+S, hc.x-S,y,hc.z+S); uv.push(0,0,1,0,1,1,0,1); idx.push(o,o+2,o+1,o,o+3,o+2); }
    const geo=new THREE.BufferGeometry(); geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3)); geo.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2)); geo.setIndex(idx);
    g.add(new THREE.Mesh(geo,wellMat)); glow.push({mat:wellMat, baseOp:0.13});
  }
  const cap=new THREE.Mesh(new THREE.CircleGeometry(2.85,40), new THREE.MeshBasicMaterial({color:0x2a6f94}));
  cap.rotation.x=-Math.PI/2; cap.position.set(hc.x,-HOLE_DEPTH+0.1,hc.z); g.add(cap);
  /* dust hanging in the light */
  const motes=(()=>{
    const N=912, pos=new Float32Array(N*3);
    for(let i=0;i<N;i++){ const a=Math.random()*TAU, r=Math.sqrt(Math.random())*2.55;
      pos[i*3]=Math.cos(a)*r; pos[i*3+1]=-0.4-Math.random()*19; pos[i*3+2]=Math.sin(a)*r; }
    const geo=new THREE.BufferGeometry(); geo.setAttribute("position",new THREE.BufferAttribute(pos,3));
    const pts=new THREE.Points(geo,new THREE.PointsMaterial({map:motesTex(), color:0x9ed4f0, size:0.024,
      transparent:true, opacity:0.5, depthWrite:false, blending:THREE.AdditiveBlending}));
    pts.position.set(hc.x,0,hc.z); pts.userData.animated=true;
    return pts;
  })();
  g.add(motes);
  /* its silk: the lines it went down on, still hanging in the shaft */
  {
    const S=new SilkAcc();
    for(let i=0;i<6;i++){
      const a=rr(0,TAU), r0=lip(a)-0.02, len=rr(7,15), lean=rr(0.25,0.8), pts=[];
      for(let k=0;k<=10;k++){ const t=k/10; pts.push(V3(a+0.05*Math.sin(t*5+i),r0-lean*Math.sqrt(t)*(1-0.3*t),-0.02-t*len)); }
      S.line(pts,0.0016,0.3); if(i<3) S.line(pts.map((p,k)=>p.clone().add(new THREE.Vector3(0.05*Math.sin(k*2.1+i),0,0.05*Math.cos(k*1.7)))),0.0008,0.2);
    }
    g.add(S.mesh());
  }
  /* the dirt ground into the carpet round it */
  {
    const m=new THREE.Mesh(new THREE.RingGeometry(HOLE_R+0.02,6.3,48,1),dustMat), p=m.geometry.attributes.position, uv=m.geometry.attributes.uv;
    for(let i=0;i<uv.count;i++) uv.setXY(i,p.getX(i)/12.6+0.5,p.getY(i)/12.6+0.5);
    m.rotation.x=-Math.PI/2; m.position.set(hc.x,0.011,hc.z); m.renderOrder=-1; g.add(m);
  }
  g.add(wall.mesh(masonryMat)); g.add(steps.mesh(stepMat)); g.add(dirt.mesh(earthMat)); g.add(slab.mesh(slabMat));
  const onFloor=[spoil.mesh(earthMat), rug.mesh(shaftMaterial({map:carpetMat.map, bumpMap:carpetMat.bumpMap, bumpScale:carpetMat.bumpScale, specular:0x0a0c10, shininess:3}))];
  g.add(...onFloor);
  /* what lies on the floor goes ahead of it and what is under it goes last, so
     neither is shaded where the other hides it */
  g.children.forEach(m=>{ if(m.isMesh&&!m.material.transparent) m.renderOrder=onFloor.includes(m)? -1 : 1; });
  /* the glow leaks: lights in the throat and one washing up over the rim.
     They live OUTSIDE the hidden group, in the scene and awake-but-dark from
     the first frame: revealing the hole must never change the scene's light
     count, because that forces three.js to recompile every shader program at
     once — a hard mid-cutscene hitch right as the dust began to clear. The
     reveal cutscene breathes their intensity up from 0. */
  const holeLights=[];
  [[1.6,0.55,9],[-2.6,1.35,11],[-8.5,1.2,12],[-14,0.9,12]].forEach(([y,I,dist])=>{
    const l=new THREE.PointLight(0x54bcf2,0,dist,1.7);
    l.position.set(hc.x,y,hc.z); scene.add(l);
    holeLights.push({l,I});
  });
  for(const t of[texSlabSection,texSpoil,texShaftMasonry,texShaftMasonryBump,texCaveRock]) renderer.initTexture(t);
  scene.add(g);
  /* the plug: a carpet-matched disc hiding all of it until the dig */
  const plugGeo=new THREE.CircleGeometry(HOLE_R+0.14,44);
  {
    const uv=plugGeo.attributes.uv, ps=plugGeo.attributes.position;
    for(let i=0;i<uv.count;i++)
      uv.setXY(i,(hc.x+ps.getX(i)+SZ/2)/SZ,(SZ/2-hc.z+ps.getY(i))/SZ);
  }
  const plug=new THREE.Mesh(plugGeo,carpetMat);
  plug.rotation.x=-Math.PI/2; plug.position.set(hc.x,0.006,hc.z);
  plug.userData.noBatch=true;         // revealHole takes it away; baked into the floor's batch it would stay
  scene.add(plug);
  LIB.hole={x:hc.x, z:hc.z, r:HOLE_R, depth:HOLE_DEPTH, group:g, plug, lights:holeLights, glow, stair, motes};
}
/* the dig breaks through: swap the carpet plug for the open shaft. The
   cutscene calls this at peak dust, so the pop is never seen; it also owns
   ramping LIB.hole.lights[].l.intensity up to their .I targets. */
export function revealHole(){
  const h=LIB.hole;
  if(!h||STATE.holeOpen) return;
  STATE.holeOpen=true;
  STATE.guide={x:h.x, z:h.z};       // the HUD's one legitimate pointer (see ui.js)
  h.group.visible=true;
  if(h.plug){ scene.remove(h.plug); h.plug.geometry.dispose(); h.plug=null; }
}

/* ================= the walls =================
   Twenty-four metres of bare plaster with pictures scattered over it at
   random heights read as a warehouse somebody had hung pictures in. What
   makes a room a READING ROOM is architecture you can measure it by:
   pilasters marching round it on one pitch, an oak wainscot at hand height,
   and a picture rail the frames hang from on wires. The hang then follows
   the architecture — one bay, one arrangement, at one height, all the way
   round — which is what an institution does, and the REPETITION is what
   makes the room liminal. Then it goes wrong in small ways: a bay where
   only the wires are left and the paint is paler where the frame was,
   every clock stopped at the same minute, doors that don't open.
   Everything is built in each wall's own frame (x along the wall, z out
   into the room) and left for batchStatic to merge. */
const BAYS=11, PIL_W=0.72, PIL_D=0.22, WAIN_H=1.12, RAIL_Y=3.3;
const WALL_IN=ROOM_SPAN/2-CELL;                  // the inner wall plane
const BAY_W=2*WALL_IN/BAYS;
const bayS=b=>-WALL_IN+(b+0.5)*BAY_W;
const pilS=k=>-WALL_IN+k*BAY_W;
/* clockwise from the north wall; `ry` turns local +z into the room */
const WALLS=[{id:"A",ry:0,cx:0,cz:-WALL_IN},{id:"B",ry:-Math.PI/2,cx:WALL_IN,cz:0},
             {id:"C",ry:Math.PI,cx:0,cz:WALL_IN},{id:"D",ry:Math.PI/2,cx:-WALL_IN,cz:0}];
const wallPt=(W,s,d)=>({x:W.cx+Math.cos(W.ry)*s+Math.sin(W.ry)*d, z:W.cz-Math.sin(W.ry)*s+Math.cos(W.ry)*d});
const wainPanelMat=new THREE.MeshPhongMaterial({map:texDeskWood, color:0xb09a80, specular:0x261d12, shininess:22});
const wireMat=new THREE.MeshPhongMaterial({color:0x5a5448, specular:0x6a6456, shininess:50});
const ghostMat=new THREE.MeshPhongMaterial({map:texGhost, transparent:true, depthWrite:false,
  specular:0x000000, shininess:1, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2});
const corkMat=new THREE.MeshPhongMaterial({map:texCork, specular:0x080604, shininess:3});
const clockFaceMat=new THREE.MeshPhongMaterial({map:texClockFace, specular:0x2a2a26, shininess:30});
const bakeliteMat=new THREE.MeshPhongMaterial({color:0x1c1a17, specular:0x3a3834, shininess:60});
const exitSignMat=new THREE.MeshBasicMaterial({map:texExitSign, color:0x9a9a9a});
const staffSignMat=new THREE.MeshPhongMaterial({map:texStaffSign, specular:0x111111, shininess:6});
const darkWoodMat=new THREE.MeshPhongMaterial({map:texDeskWood, color:0x3a2e22, specular:0x0a0806, shininess:6});
const doorGlassMat=new THREE.MeshPhongMaterial({color:0x0b0d0e, specular:0x8a9296, shininess:110});
const pinMats=[0xa02820,0x2a5a9a,0xd8c030,0x2a7a40].map(c=>new THREE.MeshPhongMaterial({color:c, specular:0x444444, shininess:60}));
let plaqueMat=null;
const wallBox=(g,mat,w,h,d,x,y,z,m)=>{
  const b=new THREE.Mesh(scaleBoxUV(new THREE.BoxGeometry(w,h,d),w,h,d,m||0.9),mat);
  b.position.set(x,y,z); g.add(b); return b;
};
/* a stopped clock: every one of them reads 3:17 */
function makeWallClock(){
  const g=new THREE.Group(), R=0.34;
  /* a bezel ring standing proud of a recessed dial */
  const rim=new THREE.Mesh(new THREE.TorusGeometry(R+0.02,0.035,8,32),bakeliteMat);
  rim.position.z=0.06; g.add(rim);
  const back=new THREE.Mesh(new THREE.CylinderGeometry(R+0.03,R+0.05,0.05,28),bakeliteMat);
  back.rotation.x=Math.PI/2; back.position.z=0.025; g.add(back);
  const face=new THREE.Mesh(new THREE.CircleGeometry(R+0.004,28),clockFaceMat);
  face.position.z=0.052; g.add(face);
  const hand=(len,w,ang)=>{
    const m=new THREE.Mesh(new THREE.BoxGeometry(w,len,0.006),bakeliteMat);
    m.geometry.translate(0,len/2-0.03,0);
    m.rotation.z=-ang; m.position.z=0.06; g.add(m);
  };
  hand(R*0.58,0.026,(3+17/60)/12*Math.PI*2);
  hand(R*0.86,0.016,17/60*Math.PI*2);
  const cap=new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.02,0.012,10),bakeliteMat);
  cap.rotation.x=Math.PI/2; cap.position.z=0.066; g.add(cap);
  return g;
}
/* a panelled pair of doors in an oak architrave. Locked. */
function makeLockedDoor(exit){
  const g=new THREE.Group(), J=new Joiner();
  const DW=2.0, DH=2.44, F=0.0525, wall=(cx,cy)=>(u,v,q)=>[cx+u,cy+v,q];
  /* the architrave is one moulding mitred round the opening; its foot runs on
     under the floor, which hides the fourth side */
  J.panel(DW+0.36,DH+0.16+0.4,[[0,0],[0,0.046],[0.010,0.058],[0.034,0.058],[0.048,0.044],[0.122,0.038],[0.138,0.030],[0.160,0.026],[0.175,0]],wall(0,(DH+0.16-0.4)/2),1,true);
  J.ring((DW+0.38)/2,0.04,[[-0.01,DH+0.150],[0,DH+0.158],[0,DH+0.186],[0.010,DH+0.200],[0.030,DH+0.222],[0.036,DH+0.234],[0.036,DH+0.252],[0,DH+0.256],[-0.04,DH+0.256]],{cz:0.04,sides:"sew",seed:3});
  wallBox(g,darkWoodMat,DW,DH,0.02, 0,DH/2,0.01);
  for(const s of[-1,1]){
    const x0=0.012, x1=DW/2-0.006, st=0.13, lx=s*(x0+x1)/2, w=x1-x0-2*st, sd=s*7;
    const flat=(a,b,c,d,gr,k)=>{ const p=s>0?[a,b]:[-b,-a]; J.quad([p[0],c,F],[p[1],c,F],[p[1],d,F],[p[0],d,F],gr,sd+k); };
    flat(x0,x0+st,0.012,DH-0.01,1,1); flat(x1-st,x1,0.012,DH-0.01,1,2);
    for(const[a,b]of[[0.012,0.27],[0.98,1.24],[2.20,DH-0.01]]) flat(x0+st,x1-st,a,b,0,a);
    J.quad([s>0?x0:-x0,0.012,s>0?0.02:F],[s>0?x0:-x0,0.012,s>0?F:0.02],[s>0?x0:-x0,DH-0.01,s>0?F:0.02],[s>0?x0:-x0,DH-0.01,s>0?0.02:F],1,sd);
    J.panel(w,0.71,[[0,F],[0.008,F+0.008],[0.022,F+0.004],[0.034,0.030],[0.050,0.030],[0.110,0.046]],wall(lx,0.625),sd+3);
    J.panel(w,0.96,[[0,F],[0.008,F+0.008],[0.022,F+0.004],[0.034,0.030],[0.050,0.030],[0.110,0.046]],wall(lx,1.72),sd+4);
    J.panel(0.28,0.52,[[0,0.046],[0.004,0.068],[0.016,0.074],[0.028,0.070],[0.032,0.060]],wall(lx,1.72),sd+5,true);
    const win=new THREE.Mesh(new THREE.PlaneGeometry(0.22,0.46),doorGlassMat);
    win.position.set(lx,1.72,0.0655); g.add(win);
    wallBox(g,accentBrass,0.075,0.32,0.006, s*0.078,1.1,0.056);
    wallBox(g,accentBrass,DW/2-0.12,0.2,0.004, lx,0.135,0.054);
  }
  g.add(J.mesh(deskMat));
  wallBox(g,accentBrass,DW+0.1,0.02,0.14, 0,0.01,0.07);
  if(exit){
    wallBox(g,darkMetalMat,0.66,0.26,0.1, 0,DH+0.52,0.05);
    const f=new THREE.Mesh(new THREE.PlaneGeometry(0.6,0.22),exitSignMat);
    f.position.set(0,DH+0.52,0.101); g.add(f);
  } else {
    const f=new THREE.Mesh(new THREE.PlaneGeometry(0.62,0.23),staffSignMat);
    f.position.set(0,DH+0.46,0.075); g.add(f);
  }
  return g;
}
/* a cork noticeboard in an oak frame, with what is left pinned to it */
function makeNoticeBoard(){
  const g=new THREE.Group(), BW=1.7, BH=1.1;
  const cork=new THREE.Mesh(new THREE.PlaneGeometry(BW,BH),corkMat);
  cork.position.z=0.022; g.add(cork);
  wallBox(g,darkWoodMat,BW,BH,0.02, 0,0,0.01);
  for(const s of[-1,1]){
    wallBox(g,deskMatH,BW+0.12,0.06,0.04, 0,s*(BH/2+0.03),0.02);
    wallBox(g,deskMat,0.06,BH,0.04, s*(BW/2+0.03),0,0.02);
  }
  const n=2+Math.floor(Math.random()*4), taken=[];
  for(let i=0;i<n;i++){
    const pw=0.34, ph=0.46;
    let x=0,y=0,ok=false;
    for(let t=0;t<12&&!ok;t++){
      x=rand(-BW/2+0.24,BW/2-0.24); y=rand(-BH/2+0.28,BH/2-0.28);
      ok=taken.every(q=>Math.abs(q[0]-x)>0.3||Math.abs(q[1]-y)>0.36);
    }
    if(!ok) continue;
    taken.push([x,y]);
    const po=new THREE.Mesh(new THREE.PlaneGeometry(pw,ph),
      new THREE.MeshPhongMaterial({map:makePosterTexture(), specular:0x000000, shininess:2}));
    po.position.set(x,y,0.026+i*0.0015); po.rotation.z=(Math.random()-0.5)*0.12; g.add(po);
    const pin=new THREE.Mesh(new THREE.SphereGeometry(0.012,6,5),pinMats[Math.floor(Math.random()*pinMats.length)]);
    pin.position.set(x+(Math.random()-0.5)*0.04,y+ph/2-0.03,0.04); g.add(pin);
  }
  return g;
}
/* The architecture: pilasters, wainscot, picture rail, entablature. `cut`
   lists the stretches each wall must leave bare (doorways). */
function buildWallArchitecture(libWallMat,cut){
  const labels=[];
  for(const W of WALLS) for(let k=1;k<BAYS;k++) labels.push(["SECTION",`${W.id} ${String(k).padStart(2,"0")}`]);
  const atlas=makePlaqueAtlas(labels);
  plaqueMat=new THREE.MeshPhongMaterial({map:atlas.tex, specular:0x3a3a36, shininess:40});
  let li=0;
  const shaftH=LIB_WALL_H-1.6-(WAIN_H+0.1);
  for(const W of WALLS){
    const g=new THREE.Group(); g.position.set(W.cx,0,W.cz); g.rotation.y=W.ry; scene.add(g);
    W.group=g;
    const oak=new Joiner(), dark=new Joiner(), field=new Joiner(), plaster=new Joiner(4);
    const cuts=cut[W.id]||[];
    const inCut=s=>cuts.some(([a,b])=>s>a&&s<b);
    /* the pilasters */
    for(let k=1;k<BAYS;k++,li++){
      const s=pilS(k);
      if(inCut(s)) continue;
      const hw=(PIL_W+0.14)/2, pz=(PIL_D+0.1)/2, sd=li*1.7;
      oak.ring(hw,pz,PEDESTAL,{cx:s,cz:pz,sides:"sew",seed:sd});
      oak.quad([s-hw,WAIN_H+0.11,2*pz],[s+hw,WAIN_H+0.11,2*pz],[s+hw,WAIN_H+0.11,0],[s-hw,WAIN_H+0.11,0],0,sd);
      oak.panel(PIL_W-0.10,WAIN_H-0.44,[[0,0],[0.007,0.013],[0.020,0.013],[0.032,0.002]],(u,v,q)=>[s+u,0.60+v,2*pz+q],sd);
      /* the shaft, its arrises taken off */
      { const x=PIL_W/2, z=PIL_D, c=0.045, a=WAIN_H+0.1, b=a+shaftH, S=(x0,z0,x1,z1)=>plaster.quad([s+x0,a,z0],[s+x1,a,z1],[s+x1,b,z1],[s+x0,b,z0],1,sd);
        S(-x,0,-x,z-c); S(-x,z-c,-x+c,z); S(-x+c,z,x-c,z); S(x-c,z,x,z-c); S(x,z-c,x,0); }
      wallBox(g,libWallMat,PIL_W+0.2,0.5,PIL_D+0.12, s,LIB_WALL_H-1.35,(PIL_D+0.12)/2,4);
      wallBox(g,libWallMat,PIL_W+0.36,0.16,PIL_D+0.22, s,LIB_WALL_H-1.02,(PIL_D+0.22)/2,4);
      const pq=new THREE.PlaneGeometry(0.34,0.21);
      setFaceUVPlane(pq,...atlas.uv(li));
      const plate=new THREE.Mesh(pq,plaqueMat);
      plate.position.set(s,2.55,PIL_D+0.004); g.add(plate);
      const p=wallPt(W,s,PIL_D/2);
      LIB.obstacles.push({x:p.x, z:p.z, r:0.36});
    }
    /* the entablature the pilasters carry, far up in the dark */
    wallBox(g,libWallMat,2*WALL_IN,0.55,0.3, 0,LIB_WALL_H-0.66,0.15,4);
    wallBox(g,libWallMat,2*WALL_IN,0.22,0.46, 0,LIB_WALL_H-0.28,0.23,4);
    /* the wainscot and the picture rail, bay by bay between the pilasters */
    const ends=[-WALL_IN]; for(let k=1;k<BAYS;k++) ends.push(pilS(k)); ends.push(WALL_IN);
    for(let i=0;i<ends.length-1;i++){
      let a=ends[i]+(i>0? (PIL_W+0.14)/2 : 0), b=ends[i+1]-(i<ends.length-2? (PIL_W+0.14)/2 : 0);
      /* split the stretch around any cut */
      let spans=[[a,b]];
      for(const[c0,c1]of cuts) spans=spans.flatMap(([p,q])=> c1<=p||c0>=q? [[p,q]] : [[p,Math.min(q,c0)],[Math.max(p,c1),q]].filter(([u,v])=>v-u>0.2));
      for(const[p,q]of spans) wainscot(oak,dark,field,p,q,(p>a?"a":"")+(q<b?"b":""),p);
      /* the rail only has to clear the elevator, not a doorway */
      let rails=[[a,b]];
      for(const[c0,c1]of cuts.filter(c=>c.rail)) rails=rails.flatMap(([p,q])=> c1<=p||c0>=q? [[p,q]] : [[p,Math.min(q,c0)],[Math.max(p,c1),q]].filter(([u,v])=>v-u>0.2));
      for(const[p,q]of rails) dark.strip(p,q,PICRAIL,p*1.3,(p>a?"a":"")+(q<b?"b":""));
    }
    g.add(oak.mesh(deskMat),dark.mesh(shelfMat),field.mesh(wainPanelMat),plaster.mesh(libWallMat));
  }
}
/* [out from the wall, y], bottom to top */
const PEDESTAL=[[0.030,0],[0.030,0.150],[0.024,0.166],[0.010,0.178],[0.006,0.196],[0,0.204],[0,1.062],[0.008,1.070],[0.008,1.088],[0.016,1.104],[0.028,1.120],[0.030,1.130],[0.030,1.158],[0.022,1.172],[0,1.23]];
const SKIRTING=[[0.045,0],[0.045,0.158],[0.041,0.172],[0.034,0.180],[0.038,0.190],[0.036,0.204],[0.026,0.214]];
const DADO=[[0.026,0.985],[0.034,0.992],[0.034,1.006],[0.040,1.022],[0.056,1.040],[0.064,1.052],[0.070,1.066],[0.070,1.088],[0.060,1.104],[0.044,1.110],[0,1.112]];
/* the picture rail: a quirk over a cove, and the lip the hooks sit on */
const PICRAIL=[[0,3.248],[0.012,3.252],[0.016,3.268],[0.030,3.286],[0.036,3.296],[0.036,3.314],[0.026,3.324],[0.018,3.318],[0,3.318]];
function wainscot(oak,dark,field,a,b,ends,seed){
  const L=b-a, Z=0.026, n=Math.max(1,Math.round(L/1.15)), pw=L/n, st=0.09;
  dark.strip(a,b,SKIRTING,seed,ends); oak.strip(a,b,DADO,seed+1,ends);
  const flat=(x0,x1,y0,y1,g,k)=>oak.quad([x0,y0,Z],[x1,y0,Z],[x1,y1,Z],[x0,y1,Z],g,seed+k);
  flat(a,b,0.21,0.29,0,2); flat(a,b,0.915,0.985,0,3);
  for(let i=0;i<=n;i++) flat(Math.max(a,a+i*pw-st/2),Math.min(b,a+i*pw+st/2),0.29,0.915,1,i*1.1);
  /* raised and fielded, set in the frame with its edge in shadow */
  for(let i=0;i<n;i++){
    const l=a+i*pw+st/2, w=pw-st;
    field.panel(w,0.625,[[0,Z],[0.013,0.007],[0.026,0.005],[0.078,0.019]],(u,v,q)=>[l+w/2+u,0.6025+v,q],seed+i*2.9);
  }
}
/* PlaneGeometry is (u0,v1)(u1,v1)(u0,v0)(u1,v0) in vertex order */
function setFaceUVPlane(geo,u0,v0,u1,v1){
  const uv=geo.attributes.uv;
  uv.setXY(0,u0,v1); uv.setXY(1,u1,v1); uv.setXY(2,u0,v0); uv.setXY(3,u1,v0);
}
/* two wires down from hooks on the rail to a frame's top corners — or to
   nothing at all */
function hangWires(g,x,halfW,yTop,loose){
  const hx=halfW*0.62;
  for(const s of[-1,1]){
    wallBox(g,accentBrass,0.03,0.05,0.035, x+s*hx*0.75,RAIL_Y+0.02,0.045);
    const x0=x+s*hx*0.75, y0=RAIL_Y-0.01, x1=x+s*hx, y1=loose? RAIL_Y-rand(0.35,0.9) : yTop;
    const len=Math.hypot(x1-x0,y1-y0);
    const w=new THREE.Mesh(new THREE.BoxGeometry(0.004,len,0.004),wireMat);
    w.position.set((x0+x1)/2,(y0+y1)/2,0.05);
    w.rotation.z=Math.atan2(x1-x0,y0-y1);
    g.add(w);
    if(loose) wallBox(g,wireMat,0.02,0.035,0.008, x1,y1-0.015,0.05);
  }
}
function dressWalls(elevS){
  const occ={A:[],B:[],C:[],D:[]};
  occ.C.push({s:elevS,y:(ELEV.OPEN_H+1.6)/2,w:ELEV.OPEN_W+1.6,h:ELEV.OPEN_H+1.6});
  const free=(W,s,y,w,h)=>Math.abs(s)+w/2<WALL_IN-0.3 &&
    !occ[W.id].some(q=>Math.abs(q.s-s)<(q.w+w)/2+0.06&&Math.abs(q.y-y)<(q.h+h)/2+0.06);
  const book=(W,s,y,w,h)=>occ[W.id].push({s,y,w,h});
  const front=(W,s)=>{ const p=wallPt(W,s,2.0), c=worldToCell2(p.x,p.z);
    return c.cx>=0&&c.cy>=0&&c.cx<LW&&c.cy<LH&&grid2[c.cy][c.cx]===0; };
  const hangFramed=(W,s,sw,yc,opt,maxH)=>{
    const p=makeFramedArt(sw,opt);
    const k=Math.min(1,maxH/p.h);
    const w=p.w*k, h=p.h*k;
    const y=yc===null? Math.max(WAIN_H+0.25+h/2,2.2) : yc;
    if(!free(W,s,y,w,h)){ disposeArt(p); return null; }
    p.g.scale.setScalar(k);
    p.g.position.set(s,y,0.012); p.g.rotation.z=(Math.random()-0.5)*0.03;
    W.group.add(p.g); book(W,s,y,w,h);
    return {p,w,h,y};
  };
  for(const W of WALLS){
    W.frame=FRAME_MATS[Math.floor(Math.random()*FRAME_MATS.length)];
    for(let b=0;b<BAYS;b++){
      if(W.doorBay===b) continue;
      if(W.id==="C"&&Math.abs(b-(BAYS>>1))<1) continue;
      const s=bayS(b);
      if(!front(W,s)) continue;
      const wide=front(W,s-2.4)&&front(W,s+2.4);
      const fm=Math.random()<0.8? W.frame : null;
      const r=Math.random();
      const yTopMax=RAIL_Y-0.14;
      if(r<0.34||(!wide&&r<0.6)){
        const q=hangFramed(W,s,rand(1.05,1.55),null,{frame:fm,full:true},yTopMax-WAIN_H-0.25);
        if(q) hangWires(W.group,s,q.w/2,q.y+q.h/2,false);
      } else if(r<0.54&&wide){
        const land=Math.random()<0.4, sw=rand(0.72,0.95);
        for(const side of[-1,1]){
          const q=hangFramed(W,s+side*1.35,sw,2.25,{frame:fm||W.frame,land},1.7);
          if(q) hangWires(W.group,s+side*1.35,q.w/2,q.y+q.h/2,false);
        }
      } else if(r<0.64&&wide){
        const sw=rand(0.5,0.6);
        for(const side of[-1,0,1]){
          const q=hangFramed(W,s+side*1.3,sw,2.2,{frame:fm||W.frame,land:false},0.95);
          if(q) hangWires(W.group,s+side*1.3,q.w/2,q.y+q.h/2,false);
        }
      } else if(r<0.76){
        /* the frame has gone; the paint under it hasn't forgotten */
        const gw=rand(0.9,1.4), gh=rand(1.1,1.5), y=2.25;
        if(free(W,s,y,gw,gh)){
          const gp=new THREE.Mesh(new THREE.PlaneGeometry(gw,gh),ghostMat);
          gp.position.set(s,y,0.004); W.group.add(gp);
          hangWires(W.group,s,gw/2,0,true);
          book(W,s,y,gw,gh);
        }
      } else if(r<0.84){
        if(free(W,s,2.05,1.84,1.24)){
          const nb=makeNoticeBoard(); nb.position.set(s,2.05,0); W.group.add(nb);
          book(W,s,2.05,1.84,1.24);
        }
      }
      /* the rest of the bays stay bare, which is the point of them */
    }
    /* one clock per wall, over the rail — all of them at the same minute */
    for(let t=0;t<8;t++){
      const b=Math.floor(Math.random()*BAYS), s=bayS(b)+(Math.random()<0.5?0:BAY_W/2);
      if(!free(W,s,4.3,0.9,0.9)) continue;
      const c=makeWallClock(); c.position.set(s,4.3,0); W.group.add(c);
      book(W,s,4.3,0.9,0.9); break;
    }
    /* and one very large canvas, hung too high to see properly */
    for(let t=0;t<6;t++){
      const b=Math.floor(Math.random()*BAYS), s=bayS(b);
      if(W.id==="C"&&Math.abs(s)<BAY_W) continue;
      const q=hangFramed(W,s,rand(2.3,3.1),6.6,{frame:frameGiltMat,land:true,full:true},3.2);
      if(q) break;
    }
  }
  /* the level's own name, lettered big and high the way a stack hall's
     section headers are — and twice where it has no business being */
  const lettering=(W,s,y,rot,scale)=>{
    const txt=new THREE.Mesh(new THREE.PlaneGeometry(3.4*scale,0.85*scale),
      new THREE.MeshPhongMaterial({map:makeEndTextTexture(), transparent:true, specular:0x000000, shininess:1}));
    txt.position.set(s,y,0.02); txt.rotation.z=rot; W.group.add(txt);
  };
  const order=[...WALLS].sort(()=>Math.random()-0.5);
  for(const W of order.slice(0,3)){
    const b=1+Math.floor(Math.random()*(BAYS-2)), s=bayS(b);
    if(W.id==="C"&&Math.abs(s)<BAY_W) continue;
    if(free(W,s,10.2,6.4,1.6)){ lettering(W,s,10.2,0,1.9); book(W,s,10.2,6.4,1.6); }
  }
  for(let i=0;i<2;i++){
    const W=WALLS[Math.floor(Math.random()*4)], s=bayS(Math.floor(Math.random()*BAYS));
    const side=Math.random()<0.5, y=rand(4.8,8);
    if(free(W,s,y,side?0.85:3.4,side?3.4:0.85)){ lettering(W,s,y,side?Math.PI/2:Math.PI,1); book(W,s,y,side?0.85:3.4,side?3.4:0.85); }
  }
  /* cracks in the plaster, up where nothing else is */
  for(let i=0;i<10;i++){
    const W=WALLS[Math.floor(Math.random()*4)];
    const cw=rand(0.8,1.3), ch=rand(2.4,3.8), s=rand(-WALL_IN+2,WALL_IN-2), y=rand(4.6,15);
    if(!free(W,s,y,cw,ch)) continue;
    const cr=new THREE.Mesh(new THREE.PlaneGeometry(cw,ch),
      new THREE.MeshPhongMaterial({map:makeCrackTexture(), transparent:true,
        depthWrite:false, specular:0x000000, shininess:1}));
    cr.position.set(s,y,0.012); W.group.add(cr); book(W,s,y,cw,ch);
  }
}
function disposeArt(p){
  p.g.traverse(o=>{ if(o.isMesh){ o.geometry.dispose();
    if(!SHARED_ART.has(o.material)){ if(o.material.map) o.material.map.dispose(); o.material.dispose(); } } });
}
/* the doors are chosen before any wainscot is cut: at most one a wall, in
   a bay the stacks leave open, and never beside the arrival */
function chooseDoors(){
  const cut={A:[],B:[],C:[],D:[]}, doors=[];
  const front=(W,s)=>{ const p=wallPt(W,s,2.0), c=worldToCell2(p.x,p.z);
    return c.cx>=0&&c.cy>=0&&c.cx<LW&&c.cy<LH&&grid2[c.cy][c.cx]===0&&LIB.reach.has(c.cy*LW+c.cx); };
  const elevS=0;
  cut.C.push([elevS-ELEV.OPEN_W/2-0.62,elevS+ELEV.OPEN_W/2+0.62]);
  cut.C[0].rail=true;
  for(const W of WALLS){
    W.doorBay=-1;
    if(Math.random()<0.2&&doors.length>1) continue;
    for(let t=0;t<10;t++){
      const b=1+Math.floor(Math.random()*(BAYS-2));
      if(W.id==="C"&&Math.abs(b-(BAYS>>1))<=1) continue;
      const s=bayS(b);
      if(!front(W,s)||!front(W,s-1.2)||!front(W,s+1.2)) continue;
      W.doorBay=b; cut[W.id].push([s-1.18,s+1.18]);
      doors.push({W,s});
      break;
    }
  }
  return {cut,doors};
}

/* ================= the floor's furniture =================
   The reading room's other furniture: the card catalogue (the one object
   that says LIBRARY louder than a book does), green banker's lamps on the
   tables, the rope stanchions somebody closed a section with, a wet-floor
   sign on carpet — the most out-of-place object in the building, which is
   why it is here — and paper, everywhere, the way a place that emptied in
   a hurry leaves it. */
let catalogFaceMat=null;
const drawerHoleMat=new THREE.MeshBasicMaterial({color:0x080604});
const cardMat=new THREE.MeshPhongMaterial({color:0xd8cfb4, specular:0x111111, shininess:4});
const wetFloorMat=new THREE.MeshPhongMaterial({map:texWetFloor, specular:0x3a3420, shininess:40});
const ropeMat=new THREE.MeshPhongMaterial({color:0x5a1418, specular:0x1a0808, shininess:10});
const paperMat=new THREE.MeshPhongMaterial({map:texPaperSheets, side:THREE.DoubleSide, specular:0x111111, shininess:4});
const greenGlassMat=new THREE.MeshPhongMaterial({color:0x1d5a3c, specular:0x9ab8a8, shininess:90,
  emissive:0x02100a, side:THREE.DoubleSide});
const pencilMat=new THREE.MeshPhongMaterial({color:0xc89a2a, specular:0x3a3020, shininess:30});
const LAMP_BASE_GEO=new THREE.LatheGeometry([[0.001,0],[0.095,0],[0.1,0.012],[0.075,0.03],
  [0.03,0.042],[0.018,0.05],[0.001,0.052]].map(([r,y])=>new THREE.Vector2(r,y)),16);
function makeCardCatalog(){
  if(!catalogFaceMat){
    catalogFaceMat=new THREE.MeshPhongMaterial({map:makeCatalogTexture(), specular:0x2a2010, shininess:18});
    markShared(catalogFaceMat,catalogFaceMat.map);
  }
  const g=new THREE.Group(); g.userData.prop="catalog";
  const W=1.28, H=1.04, D=0.54, LEG=0.34;
  wallBox(g,deskMat,W,H,D, 0,LEG+H/2,0);
  wallBox(g,deskMatH,W+0.07,0.045,D+0.07, 0,LEG+H+0.0225,0);
  wallBox(g,deskMatH,W+0.02,0.07,D+0.02, 0,LEG-0.035,0);
  for(const sx of[-1,1])for(const sz of[-1,1]){
    const leg=new THREE.Mesh(taperBox(0.07,LEG-0.07,0.07,0.7),deskMat);
    leg.position.set(sx*(W/2-0.05),(LEG-0.07)/2,sz*(D/2-0.05)); g.add(leg);
  }
  const face=new THREE.Mesh(new THREE.PlaneGeometry(W-0.02,H-0.02),catalogFaceMat);
  face.position.set(0,LEG+H/2,D/2+0.002); g.add(face);
  /* somebody was looking something up */
  const dw=(W-0.02)/CATALOG_COLS, dh=(H-0.02)/CATALOG_ROWS;
  const n=Math.floor(Math.random()*3.2);
  for(let i=0;i<n;i++){
    const c=Math.floor(Math.random()*CATALOG_COLS), r=Math.floor(Math.random()*CATALOG_ROWS);
    const x=-W/2+0.01+(c+0.5)*dw, y=LEG+H-0.01-(r+0.5)*dh, out=rand(0.12,0.34);
    const hole=new THREE.Mesh(new THREE.PlaneGeometry(dw-0.012,dh-0.012),drawerHoleMat);
    hole.position.set(x,y,D/2+0.003); g.add(hole);
    const zf=D/2+out;
    wallBox(g,deskMat,dw-0.012,dh-0.012,0.014, x,y,zf-0.007);
    wallBox(g,deskMat,dw-0.02,0.008,0.4, x,y-dh/2+0.012,zf-0.2);
    for(const s of[-1,1]) wallBox(g,deskMat,0.008,dh-0.03,0.4, x+s*(dw/2-0.014),y-0.004,zf-0.2);
    wallBox(g,cardMat,dw-0.04,dh-0.04,0.3, x,y-0.01,zf-0.2);
    wallBox(g,accentBrass,0.03,0.012,0.012, x,y-0.006,zf+0.006);
  }
  /* and one drawer never went back in */
  if(Math.random()<0.3){
    const x=rand(-0.5,0.5), z=D/2+rand(0.4,0.8);
    const dr=new THREE.Group(); dr.position.set(x,0,z); dr.rotation.y=Math.random()*6.28; g.add(dr);
    wallBox(dr,deskMat,dw-0.012,dh-0.012,0.4, 0,(dh-0.012)/2,0);
    for(let k=0;k<12;k++){
      const cd=new THREE.Mesh(new THREE.BoxGeometry(0.125,0.0008,0.076),cardMat);
      cd.position.set(rand(-0.3,0.3),0.001+k*0.0009,rand(-0.1,0.45)); cd.rotation.y=Math.random()*6.28; dr.add(cd);
    }
  }
  return g;
}
function makeWetFloorSign(){
  const g=new THREE.Group(); g.userData.prop="wetfloor";
  const PW=0.3, PH=0.62, A=0.2;
  for(const s of[-1,1]){
    const geo=new THREE.BoxGeometry(PW,PH,0.012); geo.translate(0,-PH/2,0);
    const p=new THREE.Mesh(geo,wetFloorMat);
    p.position.y=PH*Math.cos(A)+0.004; p.rotation.x=s*A; g.add(p);
  }
  wallBox(g,wetFloorMat,0.14,0.05,0.035, 0,PH*Math.cos(A)+0.03,0);
  return g;
}
/* brass posts and a velvet rope — and one end of it let down */
function makeStanchions(n){
  const g=new THREE.Group(); g.userData.prop="stanchion";
  const xs=[]; for(let i=0;i<n;i++) xs.push((i-(n-1)/2)*1.6);
  for(const x of xs){
    const base=new THREE.Mesh(new THREE.CylinderGeometry(0.15,0.17,0.035,16),accentBrass); base.position.set(x,0.0175,0); g.add(base);
    const pole=new THREE.Mesh(new THREE.CylinderGeometry(0.024,0.024,0.9,10),accentBrass); pole.position.set(x,0.48,0); g.add(pole);
    const knob=new THREE.Mesh(new THREE.SphereGeometry(0.045,10,8),accentBrass); knob.position.set(x,0.95,0); g.add(knob);
  }
  const dropAt=Math.random()<0.5? Math.floor(Math.random()*(n-1)) : -1;
  for(let i=0;i<n-1;i++){
    const a=new THREE.Vector3(xs[i]+0.03,0.9,0), b=new THREE.Vector3(xs[i+1]-0.03,0.9,0), pts=[];
    for(let k=0;k<=12;k++){
      const t=k/12;
      if(i===dropAt){ const hang=new THREE.Vector3(xs[i]+0.06,0.02,0.05); pts.push(a.clone().lerp(hang,t).add(new THREE.Vector3(Math.sin(t*Math.PI)*0.1,0,0))); }
      else pts.push(a.clone().lerp(b,t).add(new THREE.Vector3(0,-Math.sin(t*Math.PI)*0.2,0)));
    }
    if(i===dropAt) pts.push(new THREE.Vector3(xs[i]+0.25,0.02,0.1),new THREE.Vector3(xs[i]+0.5,0.02,0.02));
    g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts),24,0.02,6,false),ropeMat));
  }
  return {g,xs};
}
/* one sheet, curling off whatever it landed on */
function paperSheet(){
  const geo=new THREE.PlaneGeometry(0.21,0.297,2,2);
  const [u0,v0,u1,v1]=PAPER_UV[Math.floor(Math.random()*PAPER_UV.length)];
  const uv=geo.attributes.uv, ps=geo.attributes.position;
  for(let i=0;i<uv.count;i++){ uv.setXY(i,u0+uv.getX(i)*(u1-u0),v0+uv.getY(i)*(v1-v0)); }
  const lift=[0,2,6,8][Math.floor(Math.random()*4)];
  ps.setZ(lift,0.012+Math.random()*0.025); ps.setZ(4,0.003);
  geo.rotateX(-Math.PI/2); geo.computeVertexNormals();
  return new THREE.Mesh(geo,paperMat);
}
function scatterPapers(parent,x,y,z,n,spread){
  for(let i=0;i<n;i++){
    const p=paperSheet();
    p.position.set(x+rand(-spread,spread),y+0.002+i*0.0012,z+rand(-spread,spread));
    p.rotation.y=Math.random()*6.28; parent.add(p);
  }
}
function makeBankersLamp(){
  const g=new THREE.Group();
  g.add(new THREE.Mesh(LAMP_BASE_GEO,accentBrass));
  const stem=new THREE.Mesh(new THREE.CylinderGeometry(0.011,0.011,0.34,8),accentBrass);
  stem.position.y=0.21; g.add(stem);
  const yoke=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.012,0.012),accentBrass);
  yoke.position.set(0,0.37,0); g.add(yoke);
  const shade=new THREE.Mesh(new THREE.CylinderGeometry(0.1,0.1,0.36,18,1,false,0,Math.PI),greenGlassMat);
  shade.rotation.z=Math.PI/2; shade.rotation.y=0.18; shade.position.set(0,0.40,0.02); g.add(shade);
  const chain=new THREE.Mesh(new THREE.CylinderGeometry(0.002,0.002,0.12,4),accentBrass);
  chain.position.set(0.08,0.33,0.06); g.add(chain);
  return g;
}
/* what the last readers left on a table: a lamp, a stack, an open book,
   paper. Kept to the ENDS of the table — the middle is where the disks go */
const TABLE_TOP=TABLE_Y+0.0375;
function dressTable(tb,ends){
  for(const e of ends){
    const x=e*rand(1.1,1.45), z=rand(-1.0,1.0), r=Math.random();
    if(r<0.4&&!tb.userData.lamp){
      const l=makeBankersLamp(); l.position.set(x,TABLE_TOP,z); l.rotation.y=-e*Math.PI/2+rand(-0.4,0.4);
      tb.add(l); tb.userData.lamp=true;
      if(Math.random()<0.6) scatterPapers(tb,x-e*0.25,TABLE_TOP,z,1+Math.floor(Math.random()*2),0.12);
    } else if(r<0.65){
      let lift=0;
      for(let i=0,n=2+Math.floor(Math.random()*4);i<n;i++){
        const des=pickBook();
        spawnBook(tb,des,x+rand(-0.02,0.02),TABLE_TOP,z+rand(-0.02,0.02),1,{flat:true,lift,yaw:rand(-0.3,0.3)+Math.PI/2});
        lift+=des.tx;
      }
    } else if(r<0.82){
      const ob=OPEN_BOOK.clone(); ob.position.set(x,TABLE_TOP,z); ob.rotation.y=rand(-0.6,0.6)+(e>0?Math.PI/2:-Math.PI/2); tb.add(ob);
    } else scatterPapers(tb,x,TABLE_TOP,z,2+Math.floor(Math.random()*3),0.15);
    if(Math.random()<0.4){
      const pc=new THREE.Mesh(new THREE.CylinderGeometry(0.004,0.004,0.18,6),pencilMat);
      pc.rotation.z=Math.PI/2; pc.rotation.y=Math.random()*6.28; pc.position.set(x-e*0.3,TABLE_TOP+0.004,z+rand(-0.2,0.2)); tb.add(pc);
    }
  }
}
/* the wooden book truck: sloped shelves either side of a spine so the
   books lie back against it, and a load nobody reshelved */
function makeBookTruck(){
  const g=new THREE.Group(); g.userData.prop="cart";
  const L=0.9, W=0.5, B=0.13, TOP=1.02, SL=0.2;
  for(const s of[-1,1]) wallBox(g,deskMat,0.03,TOP-B,W, s*L/2,(TOP+B)/2,0);
  wallBox(g,deskMatH,L+0.06,0.035,W+0.04, 0,B,0);
  wallBox(g,deskMatH,L,TOP-B-0.05,0.018, 0,(TOP+B)/2,0);
  wallBox(g,deskMatH,L+0.08,0.03,0.08, 0,TOP+0.015,0);
  const levels=[B+0.05,B+0.36,B+0.66];
  for(const y of levels) for(const s of[-1,1]){
    const b=wallBox(g,deskMatH,L-0.01,0.016,W/2-0.02, 0,y,s*(W/4));
    b.rotation.x=-s*SL;                          // falling away toward the spine
    wallBox(g,deskMatH,L-0.01,0.05,0.012, 0,y+(W/4-0.01)*Math.tan(SL)+0.022,s*(W/2-0.012));
  }
  for(const sx of[-1,1])for(const sz of[-1,1]){
    const t=new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.045,0.028,12),cartRubberMat);
    t.rotation.z=Math.PI/2; t.position.set(sx*(L/2-0.07),0.045,sz*(W/2-0.07)); g.add(t);
    wallBox(g,cartSteelMat,0.05,0.06,0.04, sx*(L/2-0.07),0.09,sz*(W/2-0.07));
  }
  /* the load, leaning back against the spine */
  for(const y of levels) for(const s of[-1,1]){
    if(Math.random()<0.25) continue;
    let x=-L/2+0.04+Math.random()*0.15;
    while(x<L/2-0.08){
      const des=pickBook();
      if(x+des.tx>L/2-0.04) break;
      if(des.d>W/2-0.03){ x+=des.tx; continue; }
      const m=new THREE.Mesh(des.geo,des.mats);
      m.rotation.order="YXZ"; m.rotation.set(SL,s>0?Math.PI:0,0);
      const zc=s*(W/2-0.03-des.d/2);
      m.position.set(x+des.tx/2, y+0.009+(Math.abs(zc)-W/4)*Math.tan(SL), zc);
      g.add(m);
      x+=des.tx+(Math.random()<0.1? 0.08:0.002);
    }
  }
  return g;
}

/* ---- where things stand on the carpet ----
   One sheet over the whole floor, black, whose alpha is the shade each thing
   throws round its own foot plus the dirt that has been walked into the pile.
   Without it every stack and table floated; and a mark that must not repeat
   cannot go in the carpet's own tile. Unlit, so it costs a texture read a
   pixel. It stays clear of the hidden shaft, which opens through it. */
const SHADE_N=1024;
function floorShade(hc,cx0,cy0,tables){
  const N=SHADE_N, SZ=LW*CELL, px=SZ/N, A=new Float32Array(N*N).fill(1), at=v=>(v+SZ/2)/px;
  const stamp=(x,z,hx,hz,fall,amt)=>{
    const i0=Math.max(0,Math.floor(at(x-hx-fall))), i1=Math.min(N-1,Math.ceil(at(x+hx+fall))),
          j0=Math.max(0,Math.floor(at(z-hz-fall))), j1=Math.min(N-1,Math.ceil(at(z+hz+fall)));
    for(let j=j0;j<=j1;j++){
      const dz=Math.max(0,Math.abs((j+0.5)*px-SZ/2-z)-hz);
      for(let i=i0;i<=i1;i++){
        const dx=Math.max(0,Math.abs((i+0.5)*px-SZ/2-x)-hx), d=Math.sqrt(dx*dx+dz*dz)/fall;
        if(d<1) A[j*N+i]*=1-amt*(1-d)*(1-d);
      }
    }
  };
  for(const run of LIB.runs){
    const a=cellToWorld2(run.cells[0].x,run.cells[0].y), n=run.cells.length, b=cellToWorld2(run.cells[n-1].x,run.cells[n-1].y);
    const L=n*CELL/2, x=(a.x+b.x)/2, z=(a.z+b.z)/2, W=SHELF_D/2, al=run.axis===0;
    stamp(x,z,al?L:W,al?W:L,0.32,0.62); stamp(x,z,al?L:W,al?W:L,1.3,0.34);
  }
  for(const {x,z,ry} of tables){
    const f=Math.abs(Math.sin(ry))>0.5, hx=(f?TABLE_D:TABLE_W)/2, hz=(f?TABLE_W:TABLE_D)/2;
    stamp(x,z,hx-0.75,hz-0.75,1.15,0.55);
    for(const sx of[-1,1])for(const sz of[-1,1]) stamp(x+sx*(hx-0.18),z+sz*(hz-0.18),0.03,0.03,0.26,0.6);
  }
  const d=cellToWorld2(cx0,cy0), dl=(3*CELL-1.2)/2;
  stamp(d.x,d.z,dl,0.88,0.34,0.62); stamp(d.x,d.z,dl,0.88,1.4,0.34);
  for(const o of LIB.obstacles) stamp(o.x,o.z,o.r*0.35,o.r*0.35,o.r*1.15,0.5);
  /* the wear, on a coarse grid read back bilinearly: broad, uneven, heaviest
     on the way from the lift to the desk and along the fronts of the stacks */
  const G=128, wear=new Float32Array((G+1)*(G+1)), h2=(x,y)=>hash(x*12.9898+y*78.233), sm=t=>t*t*(3-2*t);
  const vn=(x,y)=>{ const i=Math.floor(x), j=Math.floor(y), u=sm(x-i), v=sm(y-j); return lerp(lerp(h2(i,j),h2(i+1,j),u),lerp(h2(i,j+1),h2(i+1,j+1),u),v); };
  for(let j=0;j<=G;j++)for(let i=0;i<=G;i++){
    const x=i/G*SZ-SZ/2, z=j/G*SZ-SZ/2;
    const n=vn(i*0.11,j*0.11)*0.6+vn(i*0.37+9,j*0.37)*0.4, lane=Math.max(0,1-Math.abs(x-d.x)/2.4)*(z>d.z? 1 : 0);
    wear[j*(G+1)+i]=clamp((n-0.44)*0.85+lane*0.10,0,0.34);
  }
  const out=new Uint8Array(N*N), W2=WALL_IN;
  for(let j=0;j<N;j++){
    const z=(j+0.5)*px-SZ/2, gy=(j+0.5)/N*G, y0=gy|0, fy=gy-y0;
    for(let i=0;i<N;i++){
      const x=(i+0.5)*px-SZ/2, gx=(i+0.5)/N*G, a=gx|0, fx=gx-a, o=y0*(G+1)+a;
      const w=(wear[o]*(1-fx)+wear[o+1]*fx)*(1-fy)+(wear[o+G+1]*(1-fx)+wear[o+G+2]*fx)*fy;
      const e=clamp(1-(W2-Math.max(Math.abs(x),Math.abs(z)))/0.8,0,1), r=Math.hypot(x-hc.x,z-hc.z), k=clamp((r-HOLE_R-0.25)/0.9,0,1);
      out[j*N+i]=255*(1-A[j*N+i]*(1-w)*(1-0.5*e*e))*k;
    }
  }
  const t=new THREE.DataTexture(out,N,N,THREE.AlphaFormat);
  t.minFilter=THREE.LinearMipmapLinearFilter; t.magFilter=THREE.LinearFilter; t.generateMipmaps=true; t.anisotropy=2; t.needsUpdate=true;
  /* only the squares with any shade in them are drawn, joined along each row */
  const C=64, q=N/C, on=(a,b)=>{ for(let y=b*q;y<(b+1)*q;y++) for(let x=a*q;x<(a+1)*q;x++) if(out[y*N+x]>7) return true; return false; };
  const pos=[], uv=[], nor=[], idx=[], P=k=>k/C*SZ-SZ/2;
  for(let b=0;b<C;b++) for(let a=0;a<C;a++){
    if(!on(a,b)) continue;
    let e=a+1; while(e<C&&on(e,b)) e++;
    const o=pos.length/3;
    for(const[x,y]of[[a,b+1],[e,b+1],[e,b],[a,b]]){ pos.push(P(x),0,P(y)); uv.push(x/C,y/C); nor.push(0,1,0); }
    idx.push(o,o+1,o+2,o,o+2,o+3); a=e;
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3)); geo.setAttribute("normal",new THREE.Float32BufferAttribute(nor,3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2)); geo.setIndex(idx);
  const m=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({map:t, color:0x000000, transparent:true, depthWrite:false,
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1}));
  m.position.y=0.004; m.renderOrder=-2;
  scene.add(m);
}
/* ---------------- build ---------------- */
export function buildLibrary(){
  ensureBooks();                       // the design pool, built on first visit
  LIB.hole=null;
  LIB.weeping=false; LIB.weepT=0; LIB.weepPaint=0;
  LIB.obstacles=[]; LIB.pcAnims=[]; LIB.blackActive=false; LIB.blackElapsed=0; LIB.nextBlack=35;
  LIB.webs=[]; LIB.webGroup=new THREE.Group(); LIB.webGroup.userData.animated=true;   // strands spawn/reskin at runtime
  scene.add(LIB.webGroup);
  const {cx0,cy0,spawnC,tables}=genLibrary();
  const SZ=LW*CELL;
  /* a very faint warm self-glow on the walls & ceiling: not light to see BY,
     just enough that the dark spider reads as a silhouette against them */
  const libWallMat=new THREE.MeshPhongMaterial({map:texLibWall, specular:0x0c0b09, shininess:5,
    emissive:0x010101});
  /* floor & high ceiling. The carpet is cast with a circular hole already cut
     two cells behind the desk (the protected clearing keeps those cells open)
     — the librarian's way down. A carpet plug covers it seamlessly until the
     terminal ending digs it open (revealHole). */
  texLibCarpet.repeat.set(LW*2,LH*2);
  /* a whisper of specular: broadloom is not matte, it just isn't shiny. No
     bump: the loops' shading is in the map, and this floor is half the frame */
  const carpetMat=new THREE.MeshPhongMaterial({map:texLibCarpet,
    specular:0x0a0c10, shininess:3});
  const holeC=cellToWorld2(cx0,cy0-2);
  {
    const shape=new THREE.Shape();
    shape.moveTo(-SZ/2,-SZ/2); shape.lineTo(SZ/2,-SZ/2);
    shape.lineTo(SZ/2,SZ/2);   shape.lineTo(-SZ/2,SZ/2);
    const hp=new THREE.Path();
    hp.absarc(holeC.x,-holeC.z,HOLE_R,0,Math.PI*2,true);   // shape y = −world z (the −π/2 roll)
    shape.holes.push(hp);
    const fg=new THREE.ShapeGeometry(shape,48);
    /* remap UVs to the mapping a full SZ×SZ plane had, so the plug and the
       surrounding carpet tile as one uninterrupted surface */
    const uv=fg.attributes.uv, ps=fg.attributes.position;
    for(let i=0;i<uv.count;i++) uv.setXY(i,(ps.getX(i)+SZ/2)/SZ,(ps.getY(i)+SZ/2)/SZ);
    const floor=new THREE.Mesh(fg,carpetMat);
    floor.rotation.x=-Math.PI/2; scene.add(floor);
  }
  buildHole(holeC,carpetMat);
  /* the dig's dust and spoil are built now, hidden, so their programs are
     compiled with everything else rather than mid-cutscene */
  {
    const fxg=new THREE.Group(); fxg.visible=false; fxg.userData.animated=true;
    const dust=makeDustSystem(360), debris=makeDebris(140,0x3a4658);
    fxg.add(dust.mesh,debris.clods,debris.shreds); scene.add(fxg);
    LIB.digFx={group:fxg,dust,debris};
  }
  texLibCeil.repeat.set(LW/2,LH/2);
  const ceilMat=new THREE.MeshPhongMaterial({map:texLibCeil, specular:0x000000, shininess:1, emissive:0x020100});
  ceilMat.emissive.setRGB(1.25/255, 1.0/255, 0.75/255);  // hue nudged 75% from warm 0x020100 toward the neutral wall backlight (0x010101)
  ceilMat.emissiveIntensity=3.00;     // ceiling backlight brightness (renderer scales the emissive)
  const ceil=new THREE.Mesh(new THREE.PlaneGeometry(SZ,SZ), ceilMat);
  ceil.rotation.x=Math.PI/2; ceil.position.y=LIB_WALL_H; scene.add(ceil);
  /* perimeter walls — one cell is the crashed elevator's. UVs are scaled
     to 4m-per-tile world space so the plaster maps at one density on every
     box, however it's sized (this is what un-distorts the walls). */
  const exC=cx0, eyC=LH-1;
  const wallGeo2=scaleBoxUV(new THREE.BoxGeometry(CELL,LIB_WALL_H,CELL),CELL,LIB_WALL_H,CELL,4);
  const wallBoxes=[];
  for(let y=0;y<LH;y++)for(let x=0;x<LW;x++){
    if(grid2[y][x]!==1) continue;
    if(x===exC&&y===eyC) continue;
    const m=new THREE.Mesh(wallGeo2,libWallMat);
    const p=cellToWorld2(x,y);
    m.position.set(p.x,LIB_WALL_H/2,p.z);
    wallBoxes.push(m);
  }
  /* one merged mesh instead of ~80 wall draw calls (the elevator cell is
     already excluded above, so no post-build carve is needed here) */
  scene.add(mergeStatic(wallBoxes,libWallMat));
  wallGeo2.dispose();                        // its shape is now baked into the merged geometry
  /* the architecture the hang follows, with its doorways cut first */
  const {cut,doors}=chooseDoors();
  buildWallArchitecture(libWallMat,cut);
  doors.forEach((d,i)=>{
    const dg=makeLockedDoor(i===0), p=wallPt(d.W,d.s,0);
    dg.position.set(p.x,0,p.z); dg.rotation.y=d.W.ry; scene.add(dg);
    addInteractable({kind:"lockedDoor", mesh:dg, label:"OPEN DOOR", taken:false});
  });
  /* the crashed arrival cab, carved into the south wall */
  {
    const p=cellToWorld2(exC,eyC);
    const dp=new THREE.Vector3(p.x,0,p.z-CELL/2);
    /* `wrecked` is what makes this cab the one the brakes failed on rather
       than a second working elevator: the inspection hatch forced open and
       hanging into the car, the egg-crate short two bars, the back panel
       broken, one leaf out of its track. The 0.022 lean was all the damage
       it used to carry, and a lean on its own just reads as sloppy build. */
    const elev=makeElevator(dp,Math.PI,{wallH:LIB_WALL_H, wallMat:libWallMat, uvTile:4,
                                        wrecked:true});
    elev.rotation.z=0.022;                       // it did not land well
    scene.add(elev);
    LIB.elev=elev;
    addInteractable({kind:"deadElev", mesh:elev, label:"CALL ELEVATOR", taken:false});
    LIB.spawn=new THREE.Vector3(dp.x, 0, dp.z-2.6);
    LIB.spawnYaw=0;                              // facing -z: into the library
  }
  /* shelf runs */
  for(const run of LIB.runs) scene.add(makeShelfRun(run));
  /* free-standing prop spacing: nothing may spawn touching (or inside)
     anything already placed — a clear hand-span between colliders. The dig
     zone stays bare too: nothing may sit over (or lean into) the hidden hole. */
  const clearOf=(x,z,r)=>Math.hypot(x-holeC.x,z-holeC.z)>=HOLE_R+r+0.7 &&
    LIB.obstacles.every(o=>Math.hypot(x-o.x,z-o.z)>=o.r+r+0.25);
  /* tables + chairs + the occasional vintage machine */
  const pcTables=new Set(), stood=[];
  while(pcTables.size<Math.min(8,tables.length)) pcTables.add(Math.floor(srand()*tables.length));
  let eggArmed=false;
  tables.forEach((tc,i)=>{
    const p=cellToWorld2(tc.x,tc.y);
    const tb=makeTable();
    tb.position.set(p.x,0,p.z); tb.rotation.y=Math.floor(srand()*2)*Math.PI/2;
    scene.add(tb); stood.push({x:p.x, z:p.z, ry:tb.rotation.y});
    const nCh=srand()<0.85? 1+Math.floor(srand()*3) : 0;
    for(let c=0;c<nCh;c++){
      const ang=srand()*Math.PI*2;
      const cx=p.x+Math.sin(ang)*2.2, cz=p.z+Math.cos(ang)*2.2;
      if(!clearOf(cx,cz,0.34)) continue;           // a chair already sits there
      const wrapped=srand()<0.35;
      const ch=makeChair(wrapped);
      ch.position.set(cx,0,cz);
      ch.rotation.y=ang+Math.PI+(srand()-0.5)*0.6;
      /* one in eight went over and nobody picked it up */
      if(!wrapped&&Math.random()<0.13){ ch.rotation.order="YXZ"; ch.rotation.z=Math.PI/2; ch.position.y=0.245; }
      scene.add(ch);
      LIB.obstacles.push({x:cx, z:cz, r:0.34});
    }
    /* a machine sits at one end of its table; the readers' leavings take
       the ends the machine left free */
    const pcEnd=pcTables.has(i)? (Math.random()<0.5?-1:1) : 0;
    dressTable(tb, pcEnd? [-pcEnd] : [-1,1]);
    if(pcTables.has(i)){
      const pc=makeVintagePC(0.85);
      const lp=new THREE.Vector3(pcEnd*rand(0.55,0.8),0,rand(-0.4,0.4)).applyAxisAngle(new THREE.Vector3(0,1,0),tb.rotation.y);
      pc.position.set(p.x+lp.x,1.345,p.z+lp.z);
      pc.rotation.y=srand()*Math.PI*2;
      scene.add(pc);
      tc.pc=true;
      if(!eggArmed){
        /* exactly one of them still has a breath left in it */
        eggArmed=true;
        addInteractable({kind:"deadpc", mesh:pc, label:"TURN ON", taken:false});
      }
    }
  });
  /* the librarian's desk + terminal */
  {
    const d=makeDesk(cx0,cy0);
    scene.add(d.group);
    LIB.deskPos=new THREE.Vector3().copy(d.group.position);
    LIB.obstacles.push({x:LIB.deskPos.x+0.35, z:LIB.deskPos.z-1.35, r:0.34});   // the librarian's chair
    LIB.term={group:d.group, pc:d.pc, screen:d.pc.userData.screen,
              lamp:d.lamp, bulbMat:d.bulbMat};
    addInteractable({kind:"terminal", mesh:d.group,
      label:()=> STATE.discsCarried>0
        ? `INSERT ${STATE.discsCarried} DISK${STATE.discsCarried>1?"S":""}`
        : "NO DISKS TO INSERT", taken:false});
  }
  /* ladders: leant against the stacks, base set back exactly far enough
     that the rails rest on the top edge */
  let placed=0;
  for(let t=0;t<900&&placed<24;t++){
    const run=LIB.runs[Math.floor(srand()*LIB.runs.length)];
    if(!run) break;
    const c=run.cells[Math.floor(srand()*run.cells.length)];
    const [dx,dy]=run.axis===0? [0,srand()<0.5?1:-1] : [srand()<0.5?1:-1,0];
    if(!LIB.reach.has(K(c.x+dx,c.y+dy))) continue;
    const p=cellToWorld2(c.x,c.y);
    const lx=p.x+dx*LADDER_B, lz=p.z+dy*LADDER_B;
    if(!clearOf(lx,lz,0.42)) continue;
    const lad=makeLadder();
    lad.position.set(lx,0,lz);
    lad.rotation.y=Math.atan2(-dx,-dy);
    scene.add(lad); placed++;
    LIB.obstacles.push({x:lx, z:lz, r:0.42});
  }
  /* free-standing floor population: lecterns, mannequins, return carts,
     dead globes — the smaller floor is the denser one now */
  const dropFloor=(maker,n,r)=>{
    for(let i=0;i<n;i++){
      /* a handful of tries per object: skip rather than overlap */
      let px=null,pz=null;
      for(let t=0;t<12;t++){
        const c=LIB.reachList[Math.floor(srand()*LIB.reachList.length)];
        const p=cellToWorld2(c.cx,c.cy);
        const x=p.x+rand(-1,1), z=p.z+rand(-1,1);
        if(!clearOf(x,z,r)) continue;
        px=x; pz=z; break;
      }
      if(px===null) continue;
      const o=maker();
      o.position.set(px,0,pz);
      o.rotation.y=srand()*Math.PI*2;
      scene.add(o);
      LIB.obstacles.push({x:px, z:pz, r});
    }
  };
  dropFloor(makeLectern,10,0.36);
  dropFloor(makeMannequin,9,0.3);
  dropFloor(makeBookCart,5,CART_R);
  dropFloor(makeBookTruck,4,0.55);
  dropFloor(makeGlobe,4,0.34);
  dropFloor(makeCardCatalog,6,0.72);
  dropFloor(makeWetFloorSign,3,0.26);
  /* a section roped off — from what, nobody says */
  for(let i=0;i<2;i++){
    const n=3+Math.floor(Math.random()*2), half=(n-1)*0.8;
    for(let t=0;t<14;t++){
      const c=LIB.reachList[Math.floor(srand()*LIB.reachList.length)], p=cellToWorld2(c.cx,c.cy);
      const yaw=Math.floor(Math.random()*2)*Math.PI/2, ax=Math.cos(yaw), az=-Math.sin(yaw);
      const posts=[]; for(let k=0;k<n;k++){ const o=(k-(n-1)/2)*1.6; posts.push({x:p.x+ax*o, z:p.z+az*o}); }
      if(!posts.every(q=>clearOf(q.x,q.z,0.22)&&LIB.reach.has(K(worldToCell2(q.x,q.z).cx,worldToCell2(q.x,q.z).cy)))) continue;
      const st=makeStanchions(n); st.g.position.set(p.x,0,p.z); st.g.rotation.y=yaw; scene.add(st.g);
      for(const q of posts) LIB.obstacles.push({x:q.x, z:q.z, r:0.2});
      break;
    }
  }
  /* paper on the carpet, in drifts, and books that came off the shelves */
  const floorFree=(x,z)=>Math.hypot(x-holeC.x,z-holeC.z)>HOLE_R+1.2;
  for(let i=0;i<14;i++){
    const c=LIB.reachList[Math.floor(srand()*LIB.reachList.length)], p=cellToWorld2(c.cx,c.cy);
    const x=p.x+rand(-1.4,1.4), z=p.z+rand(-1.4,1.4);
    if(floorFree(x,z)) scatterPapers(scene,x,0.001,z,1+Math.floor(Math.random()*4),0.5);
  }
  for(const run of LIB.runs){
    if(Math.random()>0.4) continue;
    const c=run.cells[Math.floor(Math.random()*run.cells.length)], p=cellToWorld2(c.x,c.y);
    const [dx,dz]=run.axis===0? [0,Math.random()<0.5?1:-1] : [Math.random()<0.5?1:-1,0];
    if(!LIB.reach.has(K(c.x+dx,c.y+dz))) continue;
    for(let k=0,n=1+Math.floor(Math.random()*3);k<n;k++){
      const off=SHELF_D/2+rand(0.25,0.9), along=rand(-1.4,1.4);
      const x=p.x+dx*off+(run.axis===0?along:0), z=p.z+dz*off+(run.axis===1?along:0);
      if(!floorFree(x,z)) continue;
      if(Math.random()<0.2){ const ob=OPEN_BOOK.clone(); ob.position.set(x,0.002,z); ob.rotation.y=Math.random()*6.28; scene.add(ob); }
      else spawnBook(scene,pickBook(),x,0.002,z,1,{flat:true,yaw:Math.random()*6.28});
    }
  }
  floorShade(holeC,cx0,cy0,stood);
  dressWalls(0);
  /* every pane of picture glass in the room, merged: it is transparent, so
     batchStatic leaves it alone */
  {
    scene.updateMatrixWorld(true);
    const panes=[];
    for(const W of WALLS) W.group.traverse(o=>{ if(o.isMesh&&o.material===artGlassMat) panes.push(o); });
    if(panes.length){
      scene.add(mergeStatic(panes,artGlassMat));
      for(const m of panes){ m.parent.remove(m); m.geometry.dispose(); }
    }
  }
  /* hanging lights: faulty and uneven, but no longer rare — and every one
     of them is a standard makeLightRecord, the same self-contained
     filament asset as level 0's troffers. The wider dimDen band means the
     strips idle a deep yellow; the burnout's warmth push drags the same
     pipeline on into orange-red. */
  for(let gy=2;gy<LH-2;gy+=3)for(let gx=2;gx<LW-2;gx+=3){
    /* marginal jitter: mostly grid-true, an occasional ±1 — softens the lattice without clustering */
    const x=clamp(gx+(srand()<0.6?0:(srand()<0.5?-1:1)),1,LW-2), y=clamp(gy+(srand()<0.6?0:(srand()<0.5?-1:1)),1,LH-2);
    if(grid2[y][x]!==0) continue;
    if(Math.abs(x-cx0)<2&&Math.abs(y-cy0)<2) continue;     // the desk gets its own
    if(x===cx0&&y===LH-3) continue;                         // …and so does the wreck apron
    if(srand()<0.19) continue;                              // a few dark slots remain
    const p=cellToWorld2(x,y);
    const fx=makeFixture(p.x,p.z,srand()<0.5);
    scene.add(fx.group);
    const warm=Math.random()<0.12;
    lights.push(makeLightRecord(fx.glowMat,fx.tubeMat,x,y,p,
      {warm, bright:warm?1:rand(0.72,0.92), dimDen:0.28,
       flickery:Math.random()<0.40, fixY:fx.fixY}));
  }
  /* v2.3: a second, higher tier of strips — same count, but scattered UP
     through the new air so the tall space doesn't read as empty. Elevations
     run from ~50% above the low strips (4.7m) to within a floor-to-strip gap
     of the ceiling. Offset half a grid step to intersperse with the low set. */
  {
    const HI_LO=3.15*1.5, HI_HI=LIB_WALL_H-3.15;
    for(let gy=3;gy<LH-2;gy+=3)for(let gx=3;gx<LW-2;gx+=3){
      /* fully even grid, NO xz jitter and NO random skip — every interior cell gets a
         strip, floating free above everything (clips nothing, never clusters). Only the
         elevation varies, so the layer reads as an even canopy at mixed heights. */
      if(Math.abs(gx-cx0)<2&&Math.abs(gy-cy0)<2) continue;     // the desk has its own beacon
      const fy=HI_LO+srand()*(HI_HI-HI_LO);
      const p=cellToWorld2(gx,gy);
      const fx=makeFixture(p.x,p.z,srand()<0.5,fy);
      scene.add(fx.group);
      const warm=Math.random()<0.12;
      lights.push(makeLightRecord(fx.glowMat,fx.tubeMat,gx,gy,p,
        {warm, bright:warm?1:rand(0.72,0.92), dimDen:0.28,
         flickery:Math.random()<0.40, fixY:fx.fixY}));
    }
  }
  /* two strips are never left dark or faulty: one over the desk (the beacon
     you steer by) and one over the wreck apron (the first to wake) */
  for(const[fcx,fcy]of[[cx0,cy0+1],[cx0,LH-3]]){
    const p=cellToWorld2(fcx,fcy);
    const fx=makeFixture(p.x,p.z,false);
    scene.add(fx.group);
    lights.push(makeLightRecord(fx.glowMat,fx.tubeMat,fcx,fcy,p,
      {warm:false, bright:1, flickery:false, fixY:fx.fixY}));
  }
  /* the intro wakes the grid in a wave rolling away from the elevator */
  for(const L of lights)
    L.wakeAt=0.4+Math.hypot(L.world.x-LIB.spawn.x,L.world.z-LIB.spawn.z)*0.055+Math.random()*0.3;
  /* ---- the floppy disks ---- */
  STATE.discTotal=15+Math.floor(srand()*6);                 // 15–20 (−3 min/max for a shorter hunt)
  const sites=[];
  for(const run of LIB.runs){
    const [dx,dy]=run.axis===0? [0,1] : [1,0];
    const n=run.cells.length;
    run.cells.forEach((c,i)=>{
      /* the cell centre in the run group's LOCAL frame (the axis-1 group is
         yawed +90°, which flips the along-run direction) */
      const lx=run.axis===0? (i-(n-1)/2)*CELL : ((n-1)/2-i)*CELL;
      for(const s of[1,-1]){
        if(!LIB.reach.has(K(c.x+dx*s,c.y+dy*s))) continue;
        /* only boards the books left open at this spot may hold a disk —
           a collectible buried inside a packed row is unfindable */
        const freeLv=[1,2,3].filter(lv=>{
          const occ=(run.occ&&run.occ[s+"|"+lv])||[];
          return !occ.some(([a,b])=>a<lx+0.17&&b>lx-0.17);
        });
        if(!freeLv.length) continue;
        const lv=freeLv[Math.floor(srand()*freeLv.length)];
        const p=cellToWorld2(c.x,c.y);
        sites.push({cx:c.x, cy:c.y,
          x:p.x+dx*s*(SHELF_D/2-0.18), z:p.z+dy*s*(SHELF_D/2-0.18),
          y:BOARD_TOP(lv)+0.02, kind:"shelf"});
      }
    });
  }
  for(const tc of tables){
    let near=false;
    for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]])
      if(LIB.reach.has(K(tc.x+dx,tc.y+dy))) near=true;
    if(!near) continue;
    const p=cellToWorld2(tc.x,tc.y);
    /* the middle of the table: the machines and the readers' leavings
       have the ends, and a disk dropped onto a keyboard is a disk inside a PC */
    if(tc.pc) continue;
    sites.push({cx:tc.x, cy:tc.y, x:p.x+rand(-0.55,0.55), z:p.z+rand(-0.5,0.5), y:1.37, kind:"table"});
  }
  for(let i=sites.length-1;i>0;i--){
    const j=Math.floor(srand()*(i+1)); [sites[i],sites[j]]=[sites[j],sites[i]];
  }
  const chosen=[];
  for(const s of sites){
    if(chosen.length>=STATE.discTotal) break;
    if(chosen.some(c=>Math.hypot(c.cx-s.cx,c.cy-s.cy)<2.5)) continue;
    chosen.push(s);
  }
  /* if spacing starved us below the minimum, relax it */
  for(const s of sites){
    if(chosen.length>=STATE.discTotal) break;
    if(chosen.includes(s)) continue;
    if(chosen.some(c=>Math.hypot(c.cx-s.cx,c.cy-s.cy)<1.5)) continue;
    chosen.push(s);
  }
  STATE.discTotal=chosen.length;                  // honest count if the map ran tight
  for(const s of chosen){
    const d=makeDisc();
    d.position.set(s.x,s.y,s.z);
    d.rotation.y=Math.random()*Math.PI*2;
    scene.add(d);
    addInteractable({kind:"disc", mesh:d, label:"TAKE FLOPPY DISK", taken:false, baseY:s.y});
  }
  /* ~2400 meshes, most of them books, drew one call each — two for a book.
     Regrouped by material the room draws in ~200-350. Splitting the batches
     by region to let far ones cull cost more calls than it saved triangles. */
  LIB.batch=batchStatic(scene);
  /* the room's own shell is behind everything in it: drawn last, whatever
     stands in front has already cost it those pixels */
  scene.traverse(o=>{ if(o.isMesh&&(o.material===carpetMat||o.material===libWallMat||o.material===ceilMat)) o.renderOrder=2;
    else if(o.isMesh&&o.material===shelfMatIn) o.renderOrder=1; });
  /* freeze every static object's matrix (shelves, furniture, dressing,
     fixtures, merged walls). The spider is added after this returns; the discs
     and the elevator are tagged animated, so the sweep skips them. */
  freezeStaticScene();
  /* pre-warm every shader program and texture — the hidden hole's included —
     while the level is still behind the intro's black. First-use compilation
     at reveal time was a visible frame stall in the ending cutscene. */
  LIB.hole.group.visible=true; LIB.digFx.group.visible=true;
  renderer.compile(scene,camera);
  LIB.hole.group.visible=false; LIB.digFx.group.visible=false;
}

/* ---------------- per-frame level logic ---------------- */
/* ---------------- the librarian's silk ----------------
   Webs hang from the ceiling. A LIVE strand follows the spider as it shoots
   up to / rappels down from the ceiling; on severing it shrivels into a
   shorter, wavy coil that stays forever (they accumulate). None of them
   collide — they are pure dressing. */
/* a strand hanging from ceiling point `top`, `len` metres long: a dragline
   with two looser threads wound round it, spread into a splayed foot where
   it is stuck to the ceiling. `wavy` (0..1) bows it out of plumb and frays
   the cut end, so a settled coil reads as silk, not wire. */
function buildStrand(top,len,wavy,seed){
  const N=wavy>0? 18 : 12, S=new SilkAcc(), at=(f,k)=>{
    const amp=wavy*0.24*Math.sin(f*Math.PI*0.86), w=k? (0.010+0.022*wavy)*Math.min(1,f*len*3)*(1+wavy*f) : 0, q=f*len*(k===1?5.1:-3.7)+seed+k*2;
    return new THREE.Vector3(top.x+Math.sin(seed*1.7+f*8.5)*amp+Math.cos(q)*w, top.y-len*f*(1-0.06*wavy*k), top.z+Math.cos(seed*2.3+f*7.1)*amp+Math.sin(q)*w); };
  for(let k=0;k<3;k++){ const pts=[]; for(let i=0;i<=N;i++) pts.push(at(i/N,k)); S.line(pts,k? 0.0022 : 0.0075,k? 0.3 : 0.42,wavy*0.5); }
  const j=Math.min(0.45,len*0.3), hub=at(j/len,0);
  for(let i=0;i<6;i++){ const a=i/6*Math.PI*2+hash(seed+i)*0.8, r=0.12+0.3*hash(seed*3+i); S.line([new THREE.Vector3(top.x+Math.cos(a)*r,top.y-0.01,top.z+Math.sin(a)*r),hub],0.002,0.3); }
  if(wavy>0) for(let i=0;i<4;i++){ const e=at(1,0), a=hash(seed*5+i)*6.28, p=[e]; for(let k=1;k<=4;k++) p.push(new THREE.Vector3(e.x+Math.cos(a+k*0.7)*0.05*k*wavy,e.y+0.05*k*Math.sin(k+i)-0.03*k,e.z+Math.sin(a+k*0.7)*0.05*k*wavy)); S.line(p,0.0016,0.28*wavy,0.8); }
  return S.geometry();
}
function reskin(rec,len,wavy){
  if(rec.mesh.geometry) rec.mesh.geometry.dispose();
  rec.mesh.geometry=buildStrand(rec.top,len,wavy,rec.seed);
}
/* begin a live strand from ceiling `top` down to world point `bottom` */
export function spawnWeb(top,bottom){
  const rec={top:top.clone(), len:Math.max(0.1,top.y-bottom.y), botY:bottom.y,
             seed:Math.random()*99, live:true, dirty:false, sever:false,
             shrivelT:0, fullLen:0, finalLen:0};
  rec.mesh=new THREE.Mesh(buildStrand(rec.top,rec.len,0,rec.seed),silkMat); rec.mesh.onBeforeRender=silkSize;
  LIB.webGroup.add(rec.mesh); LIB.webs.push(rec);
  return rec;
}
/* the spider has moved: re-anchor the live strand's lower end */
export function updateWeb(rec,bottomY){ if(rec&&rec.live){ rec.botY=bottomY; rec.dirty=true; } }
/* pull the strand back in (floor→ceiling ascent leaves no trace) */
export function removeWeb(rec){
  if(!rec) return;
  if(rec.mesh.geometry) rec.mesh.geometry.dispose();
  LIB.webGroup.remove(rec.mesh);
  LIB.webs=LIB.webs.filter(w=>w!==rec);
}
/* cut it loose at the floor: it shrivels to 40–70% length, bows, and stays */
export function severWeb(rec){
  if(!rec||!rec.live) return;
  rec.live=false; rec.sever=true; rec.shrivelT=0;
  rec.fullLen=Math.max(0.1,rec.top.y-rec.botY);
  rec.finalLen=rec.fullLen*rand(0.4,0.7);
}

const FOG_LIB=new THREE.Color(0x030404), FOG_HOLE=new THREE.Color(0x11303f);
export function updateLibrary(dt){
  /* the intro's wake-up wave clock */
  if(STATE.libWakeT>=0){
    STATE.libWakeT+=dt;
    if(STATE.libWakeT>14) STATE.libWakeT=-1;      // every fixture is long awake
  }
  /* 125 seconds after the first disk leaves its shelf, the building answers:
     every light drops to a quarter of its brightness and goes sodium-warm */
  if(!STATE.libDim && STATE.libFirstPickup>=0 && STATE.time-STATE.libFirstPickup>=125){
    STATE.libDim=true;
    /* deal each strip its burn: most settle at orange (warmth ≈1 is the
       brightest hue the grid will reach again), ~40% burn past it into
       deep red */
    for(const L of lights)
      L.burnW = Math.random()<0.4? rand(1.45,1.8) : rand(0.9,1.1);
    sfxLightsOut();
    escalateLibraryAmbience();
    hemi.color.setHex(0xffc890); hemi.groundColor.setHex(0x191008);
    amb.color.setHex(0x584024);
  }
  /* post-drop: an almost unnoticeable, slow sway in the world */
  STATE.shakeAmp=lerp(STATE.shakeAmp, STATE.libDim?0.013:0, Math.min(1,dt*0.5));
  /* the lights sometimes shut off temporarily — not all at once: over a 2s
     window each strip flickers for 1s at its own random moment, drops dark for
     the failure's length, then flicks back on. Each strip's blackMul (read in
     lights.js) carries its state; STATE.libBlackout stays reserved for the
     scripted cutscene black. */
  if(LIB.blackActive){
    LIB.blackElapsed+=dt;
    const tN=performance.now()/1000;
    const total=2+1+LIB.blackDur;                       // onset window + 1s flicker + dark
    for(const L of lights){
      const e=LIB.blackElapsed-(L.blackStart||0);
      if(e<=0) L.blackMul=1;                                                  // not its turn yet
      else if(e<1) L.blackMul=(hash(Math.floor(tN*22)+(L.seed||0))<e*0.85)? 0.04:1;  // 1s dying flicker
      else if(e<1+LIB.blackDur) L.blackMul=0.03;                             // out cold
      else L.blackMul=1;                                                      // flicked back on
    }
    if(LIB.blackElapsed>=total){ LIB.blackActive=false; for(const L of lights) L.blackMul=1; LIB.nextBlack=rand(45,70); }
  } else if(STATE.libWakeT<0){
    LIB.nextBlack-=dt;
    if(LIB.nextBlack<=0){
      LIB.blackActive=true; LIB.blackElapsed=0; LIB.blackDur=rand(1.3,2.6)*0.7;   // −30% time fully dark
      for(const L of lights) L.blackStart=Math.random()*2;                   // stagger the onset across 2s
      sfxLightsOut();
    }
  }
  /* decor machines mid-boot: seconds of life, then static, then never again */
  for(const a of LIB.pcAnims){
    a.t+=dt;
    if(a.phase==="boot"){
      a.screen.boot(Math.min(1,a.t*2.5));
      if(a.t>=1.6){ a.phase="static"; a.t=0; sfxComputerStatic(2.0); }
    } else if(a.phase==="static"){
      if(a.t-(a.last||0)>0.08){ a.last=a.t; a.screen.static(Math.max(0.05,1-a.t/2)); }
      if(a.t>=2.0){ a.phase="dead"; a.screen.dead(); }
    }
  }
  LIB.pcAnims=LIB.pcAnims.filter(a=>a.phase!=="dead");
  /* the terminal keeps crying once the cutscene hands you back — a tear
     frozen halfway down the glass is a picture, not a face */
  if(LIB.weeping&&LIB.term){
    LIB.weepT+=dt;
    if(LIB.weepT-LIB.weepPaint>0.085){ LIB.weepPaint=LIB.weepT; LIB.term.screen.warn(1,LIB.weepT); }
  }
  /* the open hole breathes: its glow discs swell and settle, out of phase */
  if(STATE.holeOpen&&LIB.hole){
    const tN=performance.now()/1000;
    /* the discs are for looking DOWN the well from the rim; from inside the
       shaft you would see them edge-on as plates, so they go as you descend */
    const fromRim=clamp(1+camera.position.y/4,0,1);
    LIB.digFx.dust.glow.set(LIB.hole.x,-0.4,LIB.hole.z,LIB.hole.lights[1].l.intensity/LIB.hole.lights[1].I);
    LIB.hole.glow.forEach((gl,i)=>{ gl.mat.opacity=gl.baseOp*(1+0.10*Math.sin(tN*0.7+i*1.7))*fromRim; });
    if(LIB.hole.motes){ LIB.hole.motes.rotation.y+=dt*0.03; LIB.hole.motes.position.y=Math.sin(tN*0.21)*0.25; }
    /* the shaft's own weather: the deeper you walk the stairs, the bluer and
       denser the fog — a couple of turns down the world is nearly gone.
       Pure function of depth, so climbing back up restores the library. */
    const sink=clamp(-STATE.y/8,0,1);
    scene.fog.color.copy(FOG_LIB).lerp(FOG_HOLE,sink);
    if(scene.background&&scene.background.isColor) scene.background.copy(scene.fog.color);
    scene.fog.near=lerp(10,2,sink);
    scene.fog.far=lerp(190,18,sink);
  }
  /* silk: live strands track the spider; severed ones shrivel once, then rest */
  for(const rec of LIB.webs){
    if(rec.live){
      if(rec.dirty){ rec.len=Math.max(0.1,rec.top.y-rec.botY); reskin(rec,rec.len,0); rec.dirty=false; }
    } else if(rec.sever){
      rec.shrivelT+=dt;
      const p=Math.min(1,rec.shrivelT/0.5);
      reskin(rec, lerp(rec.fullLen,rec.finalLen,p), p);
      if(p>=1) rec.sever=false;                          // settled — it stays forever
    }
  }
}
/* the one decor machine that still turns on — once */
export function startDeadPC(it){
  it.taken=true;
  sfxComputerBoot(0.5);
  const screen=it.mesh.userData.screen;
  LIB.pcAnims.push({screen, phase:"boot", t:0});
}

/* ---- shared-asset registration (module-level singletons reused across every
   library build; teardown must never dispose these) ---- */
markShared(texLibWall,texLibCarpet,texLibCeil,texShelfWood,texDeskWood,texPages,texPagesAged,texBrushed,
           texCaveRock,   // the way down is cut in THE NEST's rock (cave.js marks it too — the Set dedupes)
           texGalv,housingMat2,tubeGeo2,
           TROUGH_GEO,texLibTrough,HOOK_GEO,COLUMN_GEO);
markShared(shelfMat,shelfMatIn,deskMat,deskMatH,texDeskWoodH,texBeige,
           darkMetalMat,beigePlastic,beigePlasticDark,plasticWrap,shutterMat,discHubMat,
           bookendMat,accentWood,accentBrass,mannequinMat,mannequinDark,silkMat);
markShared(jarGlassMat,jarDregsMat,hourGlassMat,sandMat,candleMat,JAR_GEO,JAR_LID_GEO,JAR_DREGS_GEO);
markShared(wainPanelMat,wireMat,ghostMat,corkMat,clockFaceMat,bakeliteMat,exitSignMat,
           staffSignMat,darkWoodMat,doorGlassMat,...pinMats,
           texCork,texGhost,texClockFace,texExitSign,texStaffSign);
markShared(deskShadeMat,closedCardMat,closedCardMat.map,MOUSE_GEO,BEZEL_GEO,filmBack,filmFront,texStretchFilm);
markShared(ironMat,masonryMat,stepMat,earthMat,slabMat,dustMat,wellMat,CLOD,texShaftMasonry,texShaftMasonryBump,texSpoil,texSlabSection,texDigDust,texWellGlow);
markShared(drawerHoleMat,cardMat,wetFloorMat,ropeMat,paperMat,greenGlassMat,pencilMat,LAMP_BASE_GEO,
           texWetFloor,texPaperSheets);
markShared(texWrapFilm,texTape,texCartPaint,texMannequin,             // the graphics pass's own
           wrapTapeMat,cartRubberMat,cartSteelMat,mannequinIron,
           ...cartPaintMats, frameGiltMat,frameEbonyMat,frameOakMat,artGlassMat,artMatMat,artBackMat);

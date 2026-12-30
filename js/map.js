/* ---------------- map generation ---------------- */
import { lerp, srand } from "./utils.js";

export const W=33, H=33, CELL=4, WALL_H=3.97;
export let grid;                // 1 = wall, 0 = open
export function genMap(){
  grid = Array.from({length:H},()=>Array(W).fill(1));
  let x=(W>>1), y=(H>>1), carved=0, target=Math.floor(W*H*0.52);
  while(carved<target){
    if(grid[y][x]===1){grid[y][x]=0;carved++;}
    const d=Math.floor(srand()*4);
    if(d===0&&x>1)x--; else if(d===1&&x<W-2)x++;
    else if(d===2&&y>1)y--; else if(d===3&&y<H-2)y++;
    if(srand()<0.018){
      for(let ry=-1;ry<=1;ry++)for(let rx=-1;rx<=1;rx++){
        const nx=x+rx, ny=y+ry;
        if(nx>0&&nx<W-1&&ny>0&&ny<H-1&&grid[ny][nx]===1){grid[ny][nx]=0;carved++;}
      }
    }
  }
  for(let i=0;i<46;i++){
    const px=2+Math.floor(srand()*(W-4)), py=2+Math.floor(srand()*(H-4));
    if(grid[py][px]===0){
      let open=0;
      for(let ry=-1;ry<=1;ry++)for(let rx=-1;rx<=1;rx++) if(grid[py+ry][px+rx]===0) open++;
      if(open>=8 && !(Math.abs(px-(W>>1))<3 && Math.abs(py-(H>>1))<3)) grid[py][px]=1;
    }
  }
  layEdges();
}

/* ---------------- the outer parts ----------------
   The walk leaves whatever it happens to leave, and out there that is few corners the entity can wait behind
   (monster.js, takePost). So pieces of a badly remembered building are laid over it, one at a time and anywhere,
   and a piece stays only if it leaves more of those corners ahead of someone walking through.
   It works on `rock`, a flat copy of the grid with a margin wide enough that no look ahead leaves it. */
const MIDDLE=7;                        // cells each way from the centre that stay as the walk dug them
const OPEN=0.53, TRIES=200, MOST=0.02;   // a piece costing more than MOST hardly ever earns it back, so it is not scored
const M=5, S=W+2*M, at=(x,y)=>(y+M)*S+x+M, HOME=at(W>>1,H>>1), ROUND=[1,-1,S,-S];
const outer=(x,y)=>x>0&&y>0&&x<W-1&&y<H-1&&Math.max(Math.abs(x-(W>>1)),Math.abs(y-(H>>1)))>MIDDLE;
/* the lies of a corner worth having, in cells [ahead, aside]: how often the entity was made out at one like it,
   the cell that is rock, then those that must be open to see past it, lean out from it and, last, stand behind it */
const CORNERS=[
  [0.40,[3,1],[1,0],[2,0],[3,0],[4,0],[4,1]],
  [0.40,[4,1],[1,0],[2,0],[3,0],[4,0],[5,0],[5,1]],
  [0.18,[2,2],[1,0],[1,1],[2,1],[3,2]],
  [0.18,[3,2],[1,0],[1,1],[2,1],[3,1],[4,2]],
  [0.18,[3,2],[1,1],[2,2],[3,3]],
  [0.04,[2,3],[1,1],[2,2],[3,3]],
  [0.04,[3,3],[1,0],[1,1],[2,1],[2,2],[3,2],[4,3]]
];
/* the same as steps through `rock`, for each way of walking and each side of it;
   LIKELY is the odds again for a cell on each parity, since the entity will not stand
   under a lamp and they hang on the odd cells */
const WAYS=[[1,0],[-1,0],[0,1],[0,-1]], LOOKS=CORNERS.length*2, FREE=6;
const BACK=WAYS.map(([a,b])=>-a-b*S), WALL=new Int32Array(4*LOOKS), CLEAR=new Int32Array(4*LOOKS*FREE), LIKELY=new Float32Array(4*4*LOOKS);
WAYS.forEach(([a,b],way)=>CORNERS.forEach(([odds,...cells],c)=>[1,-1].forEach((s,side)=>{
  const i=way*LOOKS+c*2+side, turn=([u,v])=>[u*a-s*v*b,u*b+s*v*a], step=([x,y])=>x+y*S;
  const [wall,...open]=cells.map(turn), stand=open[open.length-1], lane=[stand[0]+s*b,stand[1]-s*a];
  WALL[i]=step(wall); for(let k=0;k<FREE;k++) CLEAR[i*FREE+k]=step(open[k]||stand);
  for(let odd=0;odd<4;odd++) LIKELY[odd*4*LOOKS+i]=[stand,lane].some(([x,y])=>(x+odd)&(y+(odd>>1))&1)? odds*0.35 : odds;
})));
const PIECES=[
  /* a row of pillars, with a gap or two walled up */
  {long:[7,9,11],deep:[4,5],lay(o,put,r){ for(let u=1;u<o.long;u+=2){ put(u,o.deep>>1); if(r()<0.3&&u+2<o.long) put(u+1,o.deep>>1); } }},
  /* the same bay again, but not quite */
  {long:[7,9,11],deep:[5,6],lay(o,put,r){ const odd=Math.floor(r()*3); for(let u=1,i=0;u<o.long;u+=4,i++){ put(u,0); if(i!==odd) put(u,1); } for(let u=3;u<o.long;u+=4) put(u,o.deep-1); }},
  /* a partition that stops short, and another that starts past it */
  {long:[7,9],deep:[6,7],lay(o,put){ for(const v of [0,1,2]){ put(1,v); put(5,o.deep-1-v); } }},
  /* a passage off to nowhere much */
  {long:[7,9],deep:[3],lay(o,put,r){ for(let u=1;u<o.long;u+=2) put(u,r()<0.5?0:2); }},
  /* solid again; twice, or the pieces only ever open the place up */
  ...Array(2).fill({long:[3,5],deep:[2,3],lay(o,put){ for(let v=0;v<o.deep;v++) for(let u=0;u<o.long;u++) put(u,v); }})
];
function layEdges(){
  let seed=7; for(const row of grid) for(const c of row) seed=(Math.imul(seed,31)+c+1)|0;
  /* its own generator, off the layout: on srand the next layout would not be the one it always was */
  const r=()=>{ seed=(seed+0x6D2B79F5)|0; let t=Math.imul(seed^(seed>>>15),1|seed); t=(t+Math.imul(t^(t>>>7),61|t))^t; return ((t^(t>>>14))>>>0)/4294967296; };
  const pick=a=>a[Math.floor(r()*a.length)];
  let rock=new Uint8Array(S*(H+2*M)).fill(1), hope=new Float32Array(rock.length), ways=new Uint8Array(rock.length);
  for(let y=0;y<H;y++) for(let x=0;x<W;x++) rock[at(x,y)]=grid[y][x];
  /* what someone in this cell has ahead of them, over the ways they could be walking */
  const look=(x,y)=>{
    const k=at(x,y); hope[k]=ways[k]=0; if(rock[k]||!outer(x,y)) return;
    const likely=((x&1)+(y&1)*2)*4*LOOKS;
    for(let way=0;way<4;way++){
      if(rock[k+BACK[way]]) continue;
      let top=0, sum=0, n=0; ways[k]++;
      for(let i=way*LOOKS;i<(way+1)*LOOKS;i++){
        if(!rock[k+WALL[i]]) continue;
        let c=i*FREE; const end=c+FREE; while(c<end&&!rock[k+CLEAR[c]]) c++;
        if(c<end) continue;
        const odds=LIKELY[likely+i]; n++; sum+=odds; if(odds>top) top=odds;
      }
      if(n) hope[k]+=(top+sum/n)/2;
    }
  };
  const cover=()=>{ let h=0, w=0; for(let k=0;k<rock.length;k++){ h+=hope[k]; w+=ways[k]; } return 3*h/w; };
  /* what a plan costs: too much or too little floor, dead ends, and any pillar standing in no row, which is a car park */
  const cost=()=>{
    let open=0, dead=0, lone=0;
    for(let y=1;y<H-1;y++) for(let x=1,k=at(1,y);x<W-1;x++,k++){
      const beside=rock[k+1]+rock[k-1]+rock[k+S]+rock[k-S];
      if(!rock[k]){ open++; if(beside>2&&outer(x,y)) dead++; }
      else if(!beside&&!(rock[k+2]+rock[k-2]+rock[k+2*S]+rock[k-2*S])&&outer(x,y)) lone++;
    }
    return 3*Math.abs(open/(W*H)-OPEN)+0.005*dead+0.006*lone;
  };
  for(let y=1;y<H-1;y++) for(let x=1;x<W-1;x++) look(x,y);
  let had=cover(), paid=cost();
  for(let t=0;t<TRIES;t++){
    const kind=pick(PIECES), o={long:pick(kind.long),deep:pick(kind.deep)}, turned=r()<0.5, flip=r()<0.5, back=r()<0.5;
    const w=turned?o.deep:o.long, h=turned?o.long:o.deep; let x0, y0;
    do{ x0=1+Math.floor(r()*(W-1-w)); y0=1+Math.floor(r()*(H-1-h)); }while(!outer(x0+(w>>1),y0+(h>>1)));
    const was=rock.slice();
    for(let y=y0;y<y0+h;y++) for(let x=x0;x<x0+w;x++) if(outer(x,y)) rock[at(x,y)]=0;
    kind.lay(o,(u,v)=>{ if(back) u=o.long-1-u; if(flip) v=o.deep-1-v; const x=x0+(turned?v:u), y=y0+(turned?u:v); if(outer(x,y)) rock[at(x,y)]=1; },r);
    joinUp(rock);
    const price=cost();
    if(price-paid>MOST){ rock=was; continue; }
    let x1=W, x2=0, y1=H, y2=0;
    for(let y=1;y<H-1;y++) for(let x=1,k=at(1,y);x<W-1;x++,k++) if(rock[k]!==was[k]){ if(x<x1) x1=x; if(x>x2) x2=x; if(y<y1) y1=y; if(y>y2) y2=y; }
    const wasHope=hope.slice(), wasWays=ways.slice();
    for(let y=Math.max(1,y1-M);y<=Math.min(H-2,y2+M);y++) for(let x=Math.max(1,x1-M);x<=Math.min(W-2,x2+M);x++) look(x,y);
    const now=cover();
    if(now-price>had-paid){ had=now; paid=price; } else { rock=was; hope=wasHope; ways=wasWays; }
  }
  for(let y=0;y<H;y++) for(let x=0;x<W;x++) grid[y][x]=rock[at(x,y)];
}
/* nothing may be out of reach of the middle: a scrap that is gets filled in, anything bigger is dug through to */
function joinUp(rock){
  const flood=(from,seen)=>{ const q=[from]; seen[from]=1; for(let i=0;i<q.length;i++) for(let j=0;j<4;j++){ const k=q[i]+ROUND[j]; if(!seen[k]&&!rock[k]){ seen[k]=1; q.push(k); } } return q; };
  const near=new Uint8Array(rock.length); flood(HOME,near);
  for(let y=1;y<H-1;y++) for(let x=1;x<W-1;x++){
    const k=at(x,y); if(rock[k]||near[k]) continue;
    const part=flood(k,new Uint8Array(rock.length));
    if(part.length<9){ for(const c of part) rock[c]=1; continue; }
    const from=new Map(part.map(c=>[c,0])), q=part.slice(); let hit=0;
    for(let i=0;!hit;i++) for(const d of ROUND){
      const c=q[i]+d, cx=c%S-M, cy=((c/S)|0)-M;
      if(from.has(c)||cx<1||cy<1||cx>W-2||cy>H-2) continue;
      from.set(c,q[i]); q.push(c); if(near[c]){ hit=c; break; }
    }
    for(let c=hit;c;c=from.get(c)) rock[c]=0;
    flood(k,near);
  }
}
export const cellToWorld = (cx,cy)=>({x:(cx-W/2+0.5)*CELL, z:(cy-H/2+0.5)*CELL});
export const worldToCell = (x,z)=>({cx:Math.floor(x/CELL+W/2), cy:Math.floor(z/CELL+H/2)});
export const isWall=(cx,cy)=> cx<0||cy<0||cx>=W||cy>=H||grid[cy][cx]===1;

export function losCells(ax,az,bx,bz){
  const steps = Math.ceil(Math.hypot(bx-ax,bz-az)/(CELL*0.4));
  for(let i=1;i<steps;i++){
    const t=i/steps, c=worldToCell(lerp(ax,bx,t),lerp(az,bz,t));
    if(isWall(c.cx,c.cy)) return false;
  }
  return true;
}
export function bfsPath(sx,sy,tx,ty){
  if(isWall(tx,ty)||isWall(sx,sy)) return null;
  const prev=new Map(), key=(x,y)=>y*W+x, q=[[sx,sy]];
  prev.set(key(sx,sy),-1);
  while(q.length){
    const [x,y]=q.shift();
    if(x===tx&&y===ty){
      const path=[]; let k=key(x,y);
      while(k!==-1){path.push({cx:k%W,cy:(k/W)|0}); k=prev.get(k);}
      return path.reverse();
    }
    for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1]]){
      const nx=x+dx, ny=y+dy, nk=key(nx,ny);
      if(!isWall(nx,ny)&&!prev.has(nk)){prev.set(nk,key(x,y));q.push([nx,ny]);}
    }
  }
  return null;
}
export function randomOpenCell(minDistFromCenter=0){
  for(let t=0;t<500;t++){
    const cx=1+Math.floor(Math.random()*(W-2)), cy=1+Math.floor(Math.random()*(H-2));
    if(grid[cy][cx]===0){
      const d=Math.hypot(cx-(W>>1),cy-(H>>1));
      if(d>=minDistFromCenter) return {cx,cy};
    }
  }
  return {cx:W>>1,cy:H>>1};
}
export function farOpenWorldPoint(fromX,fromZ,minDist){
  let p=cellToWorld(W>>1,H>>1);
  for(let t=0;t<500;t++){
    const c=randomOpenCell(0), q=cellToWorld(c.cx,c.cy);
    if(Math.hypot(q.x-fromX,q.z-fromZ)>minDist){p=q;break;}
  }
  return p;
}

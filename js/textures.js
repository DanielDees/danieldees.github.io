/* ---------------- procedural textures ---------------- */
import { readSettings } from "./settings.js";
/* the few maps big enough to matter drop a size on the low graphics setting */
const LOW_TEX=(()=>{ const s=readSettings(); return !!(s&&s.quality==="low"); })();
/* ---------------- a generated map is drawn when it is first needed ----------------
   Every map in the game is painted at runtime, and ~120 of them are declared
   at module scope across this file, props.js, library.js, cave.js… They used
   to be painted where they were declared, so loading the page drew all three
   floors' worth — 63MB of canvas and most of the startup time — before the
   menu could answer a tap, to show a level that uses a third of them.

   A map declared while the module graph is still evaluating (DEFER) is now
   only a PROMISE: the texture object exists at once, so every `map:texFoo`,
   `.repeat.set()` and `markShared()` that follows works untouched, but its
   `image` is an accessor that runs the painter the first time anything reads
   it — three's own upload, a builder slicing it, another painter using it as
   a pattern. main.js calls sealTextures() once every module has evaluated,
   and from then on makeCanvas paints at once exactly as it always did: the
   per-build maps (decals, book covers, posters) are made inside a level
   build, where the time is already paid for.

   Each promise is tagged with the floors that use it (texFor), which buys
   the two things laziness alone cannot:
     · levelTextures(n) — a floor's maps, so they can be painted and uploaded
       under the loading bar or the black between floors instead of in the
       frame that first shows them;
     · releaseTexturesExcept(n) — on the way DOWN (there is no way back up)
       every map only the old floor used gives back its GPU texture and its
       canvas.
   A wrong tag costs a hitch, never a picture: a released or not-yet-warmed
   map simply paints itself again the next time something asks for it.

   The trap this sets is a painter with a SIDE OUTPUT. `texCeilFoam.mean` was
   a variable the painter assigned and module code read on the next line —
   before the painter has run, now. Anything a painter computes for the world
   outside goes through lazyValue() below, which runs the painter first. */
const LAZY=[];                       // every deferred map: {tex, lv, built(), drop()}
let DEFER=true, LV=7;                // module phase · the floors (bit per level) the maps being declared belong to
/* the floors the maps declared from here on belong to; no arguments = all of them */
export function texFor(...levels){ LV=levels.length? levels.reduce((m,l)=>m|(1<<l),0) : 7; }
export function sealTextures(){ DEFER=false; LV=7; }
function lazify(t,make,lv,register,owns=true){
  let img=null, peek=false, cloned=false;
  Object.defineProperty(t,"image",{configurable:true,enumerable:true,
    get(){ if(img===null&&!peek) img=make(); return img; },
    /* three's constructor and copy() assign whatever they were handed,
       undefined included; only a real image may replace the promise */
    set(v){ if(v) img=v; }});
  /* a clone shares the canvas, so it must share the promise: three's own
     clone() copies `image`, which would run the painter on the spot */
  t.clone=function(){
    cloned=true;
    const c=new THREE.CanvasTexture();
    lazify(c,()=>t.image,lv,DEFER,false);
    peek=true; THREE.Texture.prototype.copy.call(c,t); peek=false;
    return c;
  };
  /* the canvas if it exists, without painting it (teardown asks which canvases are still owned) */
  t.peekImage=()=>img;
  /* releasing empties the canvas at once (freeCanvas) unless a clone may
     still be showing it — then it is only let go, for the collector */
  if(register) LAZY.push({tex:t, lv, built:()=>img!==null, drop(){ if(owns&&!cloned) freeCanvas(img); img=null; }});
  return t;
}
/* ---- a blurred fill, on every browser ----
   `g.filter="blur()"` is the easy way and Safari does not have it: there the
   assignment is silently ignored and the shape comes out hard-edged — the
   breaker's soft shadow as a dark rectangle stuck to the wall, on exactly
   the phones this is for. Where the filter is missing the same Gaussian is
   had from the canvas's own shadow: the shape is drawn a canvas-width off
   to the side and only its shadow lands in view (a shadow's blur is twice
   its standard deviation; the CSS filter's radius IS the deviation).
   `rgb` is the fill's colour; the fill's own alpha still shapes the result.
   `draw` must build its own path: one begun before the call keeps the
   transform it was drawn under and would be filled in place, unblurred. */
const FILTER_OK=(()=>{ try{ const g=document.createElement("canvas").getContext("2d");
  g.filter="blur(2px)"; return g.filter==="blur(2px)"; }catch(e){ return false; } })();
export function blurFill(g,px,rgb,draw){
  if(FILTER_OK){ g.filter=`blur(${px}px)`; draw(); g.filter="none"; return; }
  const off=g.canvas.width+g.canvas.height+px*8;
  g.save();
  g.shadowColor=rgb; g.shadowBlur=px*2; g.shadowOffsetX=off; g.shadowOffsetY=0;
  g.translate(-off,0); draw();
  g.restore();
}
/* a canvas keeps its pixel store until the collector gets round to the
   element, and on an iPhone that store counts against a hard cap on canvas
   memory in the meantime: a level's worth of dead decal and book-cover
   canvases is exactly what gets a tab killed. A canvas nobody will read
   again is emptied by hand, which gives the memory back at once. */
export function freeCanvas(c){ if(c&&c.getContext&&c.width){ c.width=0; c.height=0; } }
/* every canvas a deferred map currently holds — they outlive any one level */
export function ownedCanvases(into){ for(const r of LAZY){ const c=r.tex.peekImage(); if(c) into.add(c); } return into; }
export function makeCanvas(w,h,fn){
  const make=()=>{ const c=document.createElement("canvas"); c.width=w; c.height=h; fn(c.getContext("2d"),w,h); return c; };
  const t=new THREE.CanvasTexture(DEFER? undefined : make());
  t.wrapS=t.wrapT=THREE.RepeatWrapping;
  return DEFER? lazify(t,make,LV,true) : t;
}
/* a deferred map built from OTHER maps (a bleached copy, a recolour): `make`
   returns the finished canvas and may read whatever images it likes */
export function lazyTexture(make){
  if(!DEFER) return new THREE.CanvasTexture(make());
  return lazify(new THREE.CanvasTexture(),make,LV,true);
}
/* a number a painter works out for the world outside (a map's mean): reading
   it paints the map first */
export function lazyValue(tex,key,get){
  Object.defineProperty(tex,key,{configurable:true,enumerable:true,get(){ void tex.image; return get(); }});
}
export function levelTextures(level){ const b=1<<level; return LAZY.filter(r=>r.lv&b).map(r=>r.tex); }
export function releaseTexturesExcept(level){
  const b=1<<level; let n=0;
  for(const r of LAZY) if(!(r.lv&b)&&r.built()){ r.tex.dispose(); r.drop(); n++; }
  return n;
}
/* for smoke tests: how many promises, how many kept, and the canvas they hold */
export function textureStats(){
  let built=0, px=0;
  for(const r of LAZY) if(r.built()){ built++; const c=r.tex.image; px+=c.width*c.height; }
  return {declared:LAZY.length, built, mb:+(px*4/1048576).toFixed(1)};
}


/* signed per-pixel grain without reading the canvas back: the positive half
   is ADDED (lighter) and the negative half taken away (difference, exact while
   every pixel is brighter than the grain is deep). Reading a 2048² GPU canvas
   back to walk it pixel by pixel was nine-tenths of the wallpaper's startup
   cost. The grain is one 512² block of white noise laid edge to edge — noise
   has no feature to repeat. `amp` is the full spread per channel. */
function addGrain(g,w,h,amp){
  const T=Math.min(512,w), mk=()=>{ const c=document.createElement("canvas"); c.width=c.height=T; return c; };
  const pc=mk(), nc=mk(), pi=pc.getContext("2d").createImageData(T,T), ni=nc.getContext("2d").createImageData(T,T);
  const P=pi.data, N=ni.data;
  for(let i=0;i<P.length;i+=4){
    const n=Math.random()-0.5;
    for(let c=0;c<3;c++){ const v=Math.round(n*amp[c]); P[i+c]=v>0?v:0; N[i+c]=v<0?-v:0; }
    P[i+3]=N[i+3]=255;
  }
  pc.getContext("2d").putImageData(pi,0,0); nc.getContext("2d").putImageData(ni,0,0);
  g.save();
  g.globalCompositeOperation="lighter";    g.fillStyle=g.createPattern(pc,"repeat"); g.fillRect(0,0,w,h);
  g.globalCompositeOperation="difference"; g.fillStyle=g.createPattern(nc,"repeat"); g.fillRect(0,0,w,h);
  g.restore();
}
texFor(0);
/* ================= LEVEL 0 — the yellow backrooms =================
   These three maps were rebuilt once before with drops, seams, batch tones,
   berber flecks, tide rings and printed grime, and every one of those came
   out as a defect — veneered plywood, ceramic tile, crop circles — and went
   back to the originals. So this pass keeps the originals' DESIGN exactly
   (the same eight stripes, the same mottle and fleck, the same stains) and
   raises only the resolution and the MATERIAL: what paper, print and pile
   look like up close. Anything nameable that would repeat every four metres
   down a corridor is still forbidden. */
/* the wall: 2048² over one 4m face, 512 px/m (the original was 64; 1024² on
   the low setting). The eight stripes are the original's; what is new is
   what real wallpaper has and a drawn wall does not — a faint PRINT (a
   floral sprig on a half-drop in the pale stripes, a double pinstripe in the
   dark ones, at a contrast that averages out to the plain stripe from across
   a room), the paper's tooth, dirt that is SOFT, a skirting with a lip, and
   the ceiling's wall angle along the top. Every horizontal pitch divides the
   canvas, so the print runs unbroken from one wall box into the next.
   No mark in here is a filled shape with an edge: at this resolution a
   solid dab is a visible rectangle or oval from a metre away, so dirt is
   radial falloff and the grain is a per-pixel pass. */
export const texWall = makeCanvas(LOW_TEX?1024:2048, LOW_TEX?1024:2048, (g,w,h)=>{
  const S=w/256, K=w/1024, SK=14*S, WA=7*K;        // skirting, wall-angle heights (px)
  g.fillStyle="#b3a04a";g.fillRect(0,0,w,h);
  for(let x=0;x<w;x+=32*S){ if((x/(32*S))%2){ g.fillStyle="#a99440"; g.fillRect(x,0,32*S,h); } }
  /* the print, drawn in 1024-canvas units and scaled: FIVE rounded petals,
     one pointing up. A four-petal rosette turned 45° is an X, and columns of
     little X's down a wall in this place read as a message, not a paper. */
  /* a sprig spans −8.2…+15 of its own units: top/bot keep the petals off the
     wall angle and the stem out of the skirting */
  const PK=2.25*K, P=101*K, top=WA+24*K, bot=h-SK-40*K;
  const sprig=(x,y,a)=>{
    g.save(); g.translate(x+(Math.random()-0.5)*1.4*K,y+(Math.random()-0.5)*1.4*K); g.scale(PK,PK);
    g.fillStyle=`rgba(118,96,34,${a})`;
    for(let k=0;k<5;k++){
      g.save(); g.rotate(k*Math.PI*2/5);
      g.beginPath(); g.ellipse(0,-4.6,3.0,3.6,0,0,7); g.fill(); g.restore();
    }
    g.beginPath(); g.moveTo(0,5.5); g.quadraticCurveTo(2.2,10,0.6,15);
    g.lineWidth=1.1; g.strokeStyle=`rgba(118,96,34,${a*0.9})`; g.stroke();
    g.beginPath(); g.ellipse(3.4,11,1.7,3.4,0.95,0,7); g.fill();   // one leaf, on the stem's outer curve
    g.fillStyle=`rgba(226,208,138,${a*1.1})`;      // the pale eye of it
    g.beginPath(); g.arc(0,0,1.8,0,7); g.fill();
    g.restore();
  };
  for(let i=0;i<8;i+=2){
    const cx=i*32*S+16*S, off=((i/2)%2)*P/2;
    for(let y=top+off;y<bot;y+=P){
      sprig(cx,y,0.10+Math.random()*0.035);
      const da=0.08+Math.random()*0.03, dx=(Math.random()-0.5)*K;
      if(y+P/2<h-SK-8*K){
        g.fillStyle=`rgba(118,96,34,${da})`;                          // the dot between
        g.beginPath(); g.arc(cx+dx,y+P/2,1.4*PK,0,7); g.fill();
      }
    }
  }
  for(let i=1;i<8;i+=2){
    for(const dx of[40,44,84,88]){
      g.fillStyle="rgba(206,186,106,0.075)";
      g.fillRect(i*32*S+dx*K,0,1.6*K,h);
    }
  }
  /* dirt: soft spots and faint vertical runs, all radial falloff */
  const blot=(x,y,r,ey,rgba)=>{
    g.save(); g.translate(x,y); g.scale(1,ey);
    const gr=g.createRadialGradient(0,0,0,0,0,r);
    gr.addColorStop(0,rgba); gr.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=gr; g.beginPath(); g.arc(0,0,r,0,7); g.fill(); g.restore();
  };
  for(let i=0;i<1600;i++)
    blot(Math.random()*w,Math.random()*h,(1.5+Math.random()*7)*K,1+Math.random()*2.2,
      `rgba(${60+Math.random()*40|0},${50+Math.random()*35|0},20,${0.02+Math.random()*0.05})`);
  for(let i=0;i<7;i++)
    blot(Math.random()*w,Math.random()*h,(20+Math.random()*40)*S,1,"rgba(70,58,20,0.18)");
  /* floor dirt kicked up the bottom of the paper */
  const kick=g.createLinearGradient(0,h-SK-70*K,0,h-SK);
  kick.addColorStop(0,"rgba(58,46,16,0)");kick.addColorStop(1,"rgba(58,46,16,0.20)");
  g.fillStyle=kick;g.fillRect(0,h-SK-70*K,w,70*K);
  /* the skirting: the original band, with the lip its top edge catches the
     light on and the shadow under that lip */
  g.fillStyle="rgba(40,32,12,.35)";g.fillRect(0,h-SK,w,SK);
  g.fillStyle="rgba(214,196,128,0.22)";g.fillRect(0,h-SK,w,2*K);
  g.fillStyle="rgba(24,18,6,0.28)";g.fillRect(0,h-SK+2*K,w,4*K);
  /* scuffs: rubber dragged along it by shoes — a streak, darkest in the
     middle, gone at both ends. Filled ovals here read as a row of spots. */
  g.lineCap="round";
  for(let i=0;i<46;i++){
    const x=Math.random()*w, y=h-SK+10*K+Math.random()*(SK-16*K), l=(14+Math.random()*50)*K;
    const lt=Math.random()<0.3, a=lt? 0.04+Math.random()*0.05 : 0.05+Math.random()*0.09;
    const c=lt? "150,132,80":"14,10,4";
    const gr=g.createLinearGradient(x-l/2,0,x+l/2,0);
    gr.addColorStop(0,`rgba(${c},0)`);gr.addColorStop(0.5,`rgba(${c},${a})`);gr.addColorStop(1,`rgba(${c},0)`);
    g.strokeStyle=gr; g.lineWidth=(1.5+Math.random()*3.5)*K;
    g.beginPath(); g.moveTo(x-l/2,y+(Math.random()-0.5)*3*K); g.lineTo(x+l/2,y+(Math.random()-0.5)*3*K); g.stroke();
  }
  /* the wall angle: the drop ceiling's L-trim, and the dust that settles
     in the shadow just under it */
  g.fillStyle="#b3a98c";g.fillRect(0,0,w,WA);
  g.fillStyle="rgba(255,250,228,0.25)";g.fillRect(0,WA-2*K,w,K);
  g.fillStyle="rgba(40,34,18,0.45)";g.fillRect(0,WA,w,1.5*K);
  const dust=g.createLinearGradient(0,WA,0,WA+26*K);
  dust.addColorStop(0,"rgba(62,52,24,0.22)");dust.addColorStop(1,"rgba(62,52,24,0)");
  g.fillStyle=dust;g.fillRect(0,WA,w,26*K);
  /* the paper's tooth: a per-pixel grain, finer than any drawn mark */
  addGrain(g,w,h,[9,9,5.4]);
});
/* ---- the carpet ----
   Also back to the original — flat mustard, a fine speckle, eleven soft
   stains, 512² over an 8m tile. The upgrade attempt on this floor went the
   whole way to ceramic tile before it came back, and what it proved is only
   what the floor must NOT have: no half-metre lattice, no tuft grid, no
   embossed grout in a bump map, no pale flecks (that is terrazzo aggregate),
   no roll seam.
   What the original is genuinely missing is not detail, it is VARIATION. An
   even speckle at one alpha over one flat colour is a product swatch; what
   makes a floor look LAID is that it is blotchy at the metre scale and the
   yarn is flecked rather than flipped between two values. Those two things,
   and nothing else, are the difference from the original here. */
export const texCarpet = makeCanvas(512,512,(g,w,h)=>{
  g.fillStyle="#7a6c35";g.fillRect(0,0,w,h);
  /* the broad mottle goes down FIRST: traffic lanes, old damp and thirty
     years of one bulb over one patch, at 0.6–2.5m across. Stamped wrapped so
     nothing ends at the tile seam. */
  for(let i=0;i<54;i++){
    const x=Math.random()*w, y=Math.random()*h, r=40+Math.random()*120;
    const col=Math.random()<0.45? "146,132,78":"48,41,17";
    const a=0.05+Math.random()*0.07;
    for(const ox of[-w,0,w])for(const oy of[-h,0,h]){
      if(Math.abs(x+ox-w/2)>w/2+r || Math.abs(y+oy-h/2)>h/2+r) continue;
      const gr=g.createRadialGradient(x+ox,y+oy,2,x+ox,y+oy,r);
      gr.addColorStop(0,`rgba(${col},${a})`);gr.addColorStop(1,`rgba(${col},0)`);
      g.fillStyle=gr;g.fillRect(x+ox-r,y+oy-r,r*2,r*2);
    }
  }
  /* the pile: the original's scatter, with the yarn flecked across five tones
     instead of flipped between two. The brightest stays 120 short of white and
     the darkest well short of black — at 64 px/m a 2px dab is 3cm of floor, so
     a hard dark speck at that size is not a fibre, it is GRIT, and the whole
     floor goes over to wet sand. The metre-scale mottle above carries the
     variation; the fleck only has to break the field. */
  const YARN=["58,50,22","110,96,46","76,66,30","128,114,58","92,78,34"];
  for(let i=0;i<30000;i++){
    const s=1.0+Math.random()*1.5;
    g.fillStyle=`rgba(${YARN[(Math.random()*YARN.length)|0]},${0.13+Math.random()*0.14})`;
    g.fillRect(Math.random()*w,Math.random()*h,s,s);
  }
  /* varied stains: random rotation, squash, size, and strength */
  for(let i=0;i<11;i++){
    const x=Math.random()*w,y=Math.random()*h,r=18+Math.random()*70;
    g.save();g.translate(x,y);g.rotate(Math.random()*Math.PI);g.scale(1,0.45+Math.random()*0.9);
    const a=0.10+Math.random()*0.22;
    const gr=g.createRadialGradient(0,0,2,0,0,r);
    gr.addColorStop(0,`rgba(35,28,8,${a})`);gr.addColorStop(1,"rgba(35,28,8,0)");
    g.fillStyle=gr;g.fillRect(-r,-r,r*2,r*2);g.restore();
  }
});
/* ---- the pile ----
   Why the upgraded carpet read as sealed concrete: a sharper colour map and
   a damp SHEEN is exactly what a smooth, sealed floor is — and carpet has no
   sheen at all; it has DEPTH. Round tufts did not give it any: a scatter of
   dots is sand. This is yarn: a 0.5m tile of short fibres lying over one
   another, each rising from its root to its tip, matted a little this way and
   that. It is data and holds no colour: height in R, its slope in G and B, so
   one read gives the floor shader (scene.js) tone, relief and the way in
   between the fibres. Past a few metres the mip chain averages height to its
   mean and slope to none, and the floor is exactly the original. */
export const texCarpetPile = makeCanvas(LOW_TEX?256:512,LOW_TEX?256:512,(g,N)=>{
  const F=pileField(N), im=g.createImageData(N,N), d=im.data, s=N/512*300;
  for(let y=0,k=0;y<N;y++)for(let x=0;x<N;x++,k++){
    const o=k*4, r=y*N;
    d[o]=F[k]*255;
    d[o+1]=128+(F[r+((x+1)&(N-1))]-F[r+((x-1)&(N-1))])*s;
    d[o+2]=128+(F[((y+1)&(N-1))*N+x]-F[((y-1)&(N-1))*N+x])*s;
    d[o+3]=255;
  }
  g.putImageData(im,0,0);
});
let pileMean=0;
function pileField(N){
  const F=new Float32Array(N*N).fill(0.24), K=N/512, C=9, G=110, L=[];
  let s=4177, t=0; const r=()=>{ s=(Math.imul(s,1103515245)+12345)&0x7fffffff; return ((s>>>8)&0x3fffff)/0x400000; };
  for(let i=0;i<C*C;i++) L.push(r()-0.5);
  /* which way the yarn lies, wandering over 5cm */
  const lie=(x,y)=>{ const a=x*C/N, b=y*C/N, i=a|0, j=b|0, f=a-i, h=b-j, q=(u,v)=>L[(v%C)*C+u%C];
    return (q(i,j)*(1-f)+q(i+1,j)*f)*(1-h)+(q(i,j+1)*(1-f)+q(i+1,j+1)*f)*h; };
  /* dealt out one to a square: scattered freely, the thin spots come back every half metre */
  for(let n=0;n<G*G;n++){
    const x=(n%G+r())*N/G, y=((n/G|0)+r())*N/G, a=0.7+2.6*lie(x,y)+1.5*(r()-0.5);
    const len=(7+7*r())*K, cx=Math.cos(a), cy=Math.sin(a), tip=0.50+0.50*r(), w=(1.1+0.9*r())*Math.max(K,0.7);
    for(let q=0;q<=len;q+=1){
      const X=x+cx*q, Y=y+cy*q, e=q/len, h=tip*(0.40+0.60*e);
      for(let v=Math.ceil(Y-w-0.5);v<=Y+w+0.5;v++)for(let u=Math.ceil(X-w-0.5);u<=X+w+0.5;u++){
        const c=1-Math.sqrt((u-X)*(u-X)+(v-Y)*(v-Y))/(w+0.5); if(c<=0) continue;
        const k=(v&(N-1))*N+(u&(N-1)), z=h*Math.min(1,c*1.7); if(z>F[k]) F[k]=z;
      }
    }
  }
  for(const v of F) t+=v;
  pileMean=t/F.length;
  return F;
}
lazyValue(texCarpetPile,"mean",()=>pileMean);
/* ---- the suspended ceiling ----
   1024² over a 4m repeat: 256 px/m, one metre per tile, sixteen tiles a
   canvas. It was a 256² at 64 px/m holding a flat cream fill, a 3px grey grid
   and 1800 dots — from the floor that is a drawn grid on paper, and it is the
   single largest surface in the level.

   Three things make a drop ceiling read, and it had none of them:
     · the GRID IS HARDWARE. A T-bar is a narrow metal cap with the tile edge
       falling away into shadow either side of it. That reveal — a dark line
       flanking a lit one — is the whole illusion of depth; one grey stroke is
       a pencil line.
     · every tile is a slightly different tone. They were cut from different
       batches and have been up there for decades under different leaks.
     · the FACE IS MINERAL FIBRE — see ceilFace below, which is where the
       first version of this went wrong: it got the grid right and left the
       face as smooth plaster with a few scratches in it. */
const CEIL_TILES=4;                              // 1m tiles across the 4m repeat
const CAP=7, REV=3;                              // T-bar face / the reveal each side
/* every tile is clipped to its own edges: a fissure that crawls across a grid
   bar instantly stops being a tile and becomes wallpaper on a plane */
const ceilTiles=(g,w,fn)=>{
  const T=w/CEIL_TILES;
  for(let ty=0;ty<CEIL_TILES;ty++)for(let tx=0;tx<CEIL_TILES;tx++){
    g.save();g.beginPath();g.rect(tx*T,ty*T,T,T);g.clip();
    fn(tx*T,ty*T,T,ty*CEIL_TILES+tx);
    g.restore();
  }
};
/* ---- the tile FACE: mineral fibre, not plaster ----
   The grid was right and the face was wrong: a fine even stipple over a flat
   fill with a few faint scratches in it is smooth troweled PLASTER, and a
   plaster ceiling doesn't take the brown tide rings and mold this level hangs
   on it. This map carries what reads from across a room:
     · the PERFORATION. A needle-punched field. At 256 px/m a real 1.5mm hole
       is under half a pixel, so these run 2px and read as the pattern rather
       than as holes — which is what you actually see from four metres.
     · the WOOL. It is a pressed mat and it is LUMPY at the centimetre scale
       before any fine detail goes on. Plaster is not.
   The FISSURES are texCeilFoam's, at 1 px/mm. Drawn here, at 4mm a pixel, a
   fissure is a 10–40cm slit — long straight lines across the tile that read
   as scratches (and with a lip, as bark); a real one is 1–3cm and wormy.

   Both maps are drawn from one per-tile SEEDED sequence. They used to roll
   their own randoms, so the relief and the print described two different
   tiles — a slit shaded dark in one place and a groove pressed in another,
   which is most of why the face read as a drawing rather than a surface.
   Every random below is therefore drawn UNCONDITIONALLY and up front: the
   two passes must walk the same sequence or they diverge. */
const seeded=s=>()=>{ s=(s*1664525+1013904223)>>>0; return s/4294967296; };
function ceilFace(g,x0,y0,T,i,relief){
  const R=seeded((0x51ed+i*7919)>>>0);
  const wool=[],perf=[],fib=[];
  for(let k=0;k<70;k++)  wool.push([x0+R()*T, y0+R()*T, 6+R()*30, R()<0.5, R()]);
  for(let k=0;k<700;k++) perf.push([x0+2+R()*(T-4), y0+2+R()*(T-4), 0.9+R()*0.8, R(), R()<0.34]);
  for(let k=0;k<900;k++){
    const x=x0+R()*T, y=y0+R()*T, a=R()*Math.PI, l=1.6+R()*4.2;
    fib.push([x,y,x+Math.cos(a)*l,y+Math.sin(a)*l,R()]);
  }
  /* the mat */
  for(const[x,y,r,up]of wool){
    const c=relief? (up?"172,172,172":"78,78,78") : (up?"240,234,210":"138,128,96");
    const gr=g.createRadialGradient(x,y,0.5,x,y,r);
    gr.addColorStop(0,`rgba(${c},${relief?0.07:0.075})`);gr.addColorStop(1,`rgba(${c},0)`);
    g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();
  }
  /* the fibre in it — batched by tone, or 900 separate strokes a tile is most
     of this module's load time on its own */
  const FTONE=relief? ["74,74,74","168,168,168","88,88,88"]
                    : ["104,95,68","250,246,226","70,64,44"];
  for(let b=0;b<3;b++){
    g.strokeStyle=`rgba(${FTONE[b]},${relief?0.10:0.13})`;
    g.lineWidth=b===1? 1.0:1.3;
    g.beginPath();
    for(const f of fib){ const t=f[4]<0.42?0:f[4]<0.80?1:2; if(t!==b) continue;
      g.moveTo(f[0],f[1]); g.lineTo(f[2],f[3]); }
    g.stroke();
  }
  /* the punch: the burr the needle pushed up, then the hole */
  g.fillStyle=relief? "rgba(198,198,198,0.11)":"rgba(250,246,228,0.13)";
  g.beginPath();
  for(const p of perf) if(p[4]){ g.moveTo(p[0]+p[2]+0.9,p[1]); g.arc(p[0],p[1],p[2]+0.9,0,7); }
  g.fill();
  for(let b=0;b<3;b++){                           // three depth buckets
    g.fillStyle=relief? `rgba(56,56,56,${0.14+b*0.07})`:`rgba(84,76,52,${0.17+b*0.09})`;
    g.beginPath();
    for(const p of perf){ if(((p[3]*3)|0)!==b) continue; g.moveTo(p[0]+p[2],p[1]); g.arc(p[0],p[1],p[2],0,7); }
    g.fill();
  }
}
/* the bars, drawn wrapped so the one on the seam arrives whole */
const ceilBars=(g,w,h,fn)=>{
  const T=w/CEIL_TILES;
  for(let i=0;i<CEIL_TILES;i++){
    for(const o of(i===0? [0,w]:[0])){ fn(i*T+o,true); fn(i*T+o,false); }
  }
};
export const texCeil = makeCanvas(1024,1024,(g,w,h)=>{
  g.fillStyle="#c9c0a0";g.fillRect(0,0,w,h);
  ceilTiles(g,w,(x0,y0,T,ti)=>{
    const v=(Math.random()-0.5)*24;                        // this tile's batch
    g.fillStyle=`rgb(${206+v|0},${199+v|0},${170+v*0.8|0})`;
    g.fillRect(x0,y0,T,T);
    ceilFace(g,x0,y0,T,ti,false);
    for(let i=0;i<5;i++){                                  // age blotching within the tile
      const x=x0+Math.random()*T, y=y0+Math.random()*T, r=24+Math.random()*70;
      const gr=g.createRadialGradient(x,y,2,x,y,r);
      gr.addColorStop(0,`rgba(120,108,74,${0.04+Math.random()*0.06})`);
      gr.addColorStop(1,"rgba(120,108,74,0)");
      g.fillStyle=gr;g.fillRect(x-r,y-r,r*2,r*2);
    }
    /* it sits DOWN in the grid: its own edges fall into shadow */
    for(const[gx,gy,gw,gh]of[[x0,y0,T,10],[x0,y0+T-10,T,10],[x0,y0,10,T],[x0+T-10,y0,10,T]]){
      const vert=gw<gh;
      const gr=vert? g.createLinearGradient(gx,0,gx+gw,0) : g.createLinearGradient(0,gy,0,gy+gh);
      const near=(vert? gx===x0 : gy===y0);
      gr.addColorStop(near?0:1,"rgba(46,42,28,0.30)");
      gr.addColorStop(near?1:0,"rgba(46,42,28,0)");
      g.fillStyle=gr;g.fillRect(gx,gy,gw,gh);
    }
  });
  ceilBars(g,w,h,(p,vert)=>{
    const R=(off,thick)=>vert? g.fillRect(p+off,0,thick,h) : g.fillRect(0,p+off,w,thick);
    g.fillStyle="rgba(24,22,15,0.55)";  R(-CAP/2-REV,CAP+REV*2);     // the reveal
    g.fillStyle="#b9ad8a";              R(-CAP/2,CAP);               // the cap
    g.fillStyle="rgba(255,252,236,0.30)";R(-CAP/2,1.5);              // lit edge / shadowed edge
    g.fillStyle="rgba(38,35,24,0.40)";  R(CAP/2-1.5,1.5);
    for(let i=0;i<70;i++){                                           // dirt in the runners
      const t=Math.random()*h, l=6+Math.random()*40;
      g.fillStyle=`rgba(62,56,38,${0.05+Math.random()*0.14})`;
      if(vert) g.fillRect(p-CAP/2,t,CAP,l); else g.fillRect(t,p-CAP/2,l,CAP);
    }
  });
  ceilJoints(g,w,(x,y)=>{
    g.fillStyle="rgba(34,30,20,0.55)";g.fillRect(x-CAP/2-2,y-CAP/2-2,CAP+4,CAP+4);   // the cross tee's cut end
    g.fillStyle="#bdb18f";g.fillRect(x-CAP/2,y-CAP/2,CAP,CAP);
    g.fillStyle="rgba(255,250,230,0.35)";g.fillRect(x-CAP/2,y-CAP/2,CAP,1.2);
  });
});
/* every point where a cross tee butts into a main runner, wrapped like the
   bars so the ones on the seam arrive whole */
function ceilJoints(g,w,fn){
  const T=w/CEIL_TILES;
  for(let i=0;i<=CEIL_TILES;i++)for(let j=0;j<=CEIL_TILES;j++) fn(i*T,j*T);
}
/* the grid's relief. From underneath the T-bar cap is the LOWEST thing up
   there — nearest your eye — and the tile face is recessed behind it, so the
   cap reads bright and the fissures cut into the dark. */
export const texCeilBump = makeCanvas(1024,1024,(g,w,h)=>{
  g.fillStyle="#6e6e6e";g.fillRect(0,0,w,h);
  ceilTiles(g,w,(x0,y0,T,ti)=>{ ceilFace(g,x0,y0,T,ti,true); });
  ceilBars(g,w,h,(p,vert)=>{
    const R=(off,thick)=>vert? g.fillRect(p+off,0,thick,h) : g.fillRect(0,p+off,w,thick);
    g.fillStyle="rgba(26,26,26,0.9)"; R(-CAP/2-REV,CAP+REV*2);
    g.fillStyle="rgba(246,246,246,0.95)"; R(-CAP/2,CAP);
  });
  ceilJoints(g,w,(x,y)=>{ g.fillStyle="rgba(255,255,255,0.9)";g.fillRect(x-CAP/2-1,y-CAP/2-1,CAP+2,CAP+2); });
});
/* ---- the level's WEAR grain ----
   What roughens the edge of every stain, tear and tide line on level 0. The
   shapes come from the plan of the level (bakeHistory, scene.js), which is
   true in one place only, so this may repeat: it holds nothing but noise.
   R is lumps from half a metre down to a couple of centimetres, stretched to
   the full range so a threshold on it tears cleanly; G is fine tooth; B and A
   are the slope of the plaster behind the paper, already differentiated. */
export function makeWearTexture(){
  const N=LOW_TEX?256:512, F=new Float32Array(N*N), P=new Float32Array(N*N);
  let s=90210; const rnd=()=>{ s=(Math.imul(s,1103515245)+12345)&0x7fffffff; return ((s>>>8)&0x3fffff)/0x400000; };
  /* one octave of wrapped value noise, `c` lattice cells across the tile */
  const octave=(D,c,amp)=>{
    const L=new Float32Array(c*c); for(let i=0;i<L.length;i++) L[i]=rnd()*2-1;
    const ix=new Int32Array(N), fx=new Float32Array(N);
    for(let i=0;i<N;i++){ const u=i*c/N; ix[i]=u|0; const f=u-ix[i]; fx[i]=f*f*(3-2*f); }
    for(let y=0;y<N;y++){
      const r0=ix[y]*c, r1=((ix[y]+1)%c)*c, fy=fx[y];
      for(let x=0,k=y*N;x<N;x++,k++){
        const a=ix[x], b=a+1===c? 0 : a+1, f=fx[x];
        const p=L[r0+a]+(L[r0+b]-L[r0+a])*f, q=L[r1+a]+(L[r1+b]-L[r1+a])*f;
        D[k]+=(p+(q-p)*fy)*amp;
      }
    }
  };
  octave(F,5,1); octave(F,11,0.7); octave(F,23,0.5); octave(F,47,0.34); octave(F,97,0.22);
  octave(P,4,1); octave(P,7,0.55); octave(P,17,0.16);
  const d=new Uint8Array(N*N*4), W=2.2*N/512;
  for(let y=0,k=0;y<N;y++) for(let x=0;x<N;x++,k++){
    const xr=y*N+((x+1)&(N-1)), yu=((y+1)&(N-1))*N+x, o=k*4;
    d[o]=Math.max(0,Math.min(255,128+F[k]*92));
    d[o+1]=rnd()*256;
    d[o+2]=Math.max(0,Math.min(255,128+(P[xr]-P[k])*W*2600));
    d[o+3]=Math.max(0,Math.min(255,128+(P[yu]-P[k])*W*2600));
  }
  const t=new THREE.DataTexture(d,N,N,THREE.RGBAFormat);
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.magFilter=THREE.LinearFilter; t.minFilter=THREE.LinearMipmapLinearFilter;
  t.generateMipmaps=true; t.needsUpdate=true;
  return t;
}
/* ---- how the paper TEARS ----
   The grain above is centimetres at its finest, which is right for damp and is
   clay for a tear. This is the tear's own: 0.64m a tile, 1.25mm a texel, read
   only close to (wallCompile). R moves the torn edge: every shard of paper has
   its own offset and tilt, so an outline cut through it runs straight for a
   little, then notches. G is loose fibre, B the plaster's face with the light
   from overhead already in its pits, A the hairlines. R averages to a half, so
   the mip chain puts the edge back where the plan had it. */
export const TEAR_M=0.64;
export function makeTearTexture(){
  const N=LOW_TEX?256:512, K=N/512, n2=N*N;
  let s=40417; const rnd=()=>{ s=(Math.imul(s,1103515245)+12345)&0x7fffffff; return ((s>>>8)&0x3fffff)/0x400000; };
  const noise=(D,cx,cy,amp)=>{
    const L=new Float32Array(cx*cy); for(let i=0;i<L.length;i++) L[i]=rnd()*2-1;
    for(let y=0,k=0;y<N;y++){
      const v=y*cy/N, j=v|0, g=v-j, fy=g*g*(3-2*g), r0=j*cx, r1=(j+1)%cy*cx;
      for(let x=0;x<N;x++,k++){
        const u=x*cx/N, i=u|0, f=u-i, fx=f*f*(3-2*f), b=(i+1)%cx;
        const p=L[r0+i]+(L[r0+b]-L[r0+i])*fx, q=L[r1+i]+(L[r1+b]-L[r1+i])*fx;
        D[k]+=(p+(q-p)*fy)*amp;
      }
    }
    return D;
  };
  const F=()=>new Float32Array(n2), wx=noise(noise(F(),13,13,0.5),41,41,0.22), wy=noise(noise(F(),13,13,0.5),41,41,0.22);
  /* shards: nearest seed of a jittered lattice, bent a little by wx/wy */
  const shards=(D,cx,cy,amp,bend)=>{
    const C=new Float32Array(cx*cy*5); for(let i=0;i<C.length;i++) C[i]=rnd();
    for(let y=0,k=0;y<N;y++)for(let x=0;x<N;x++,k++){
      const u=(x/N)*cx+wx[k]*bend+cx, v=(y/N)*cy+wy[k]*bend+cy, iu=u|0, iv=v|0, i0=u-iu<0.5? iu-1:iu, j0=v-iv<0.5? iv-1:iv;
      let best=9, val=0;
      for(let j=j0;j<j0+2;j++)for(let i=i0;i<i0+2;i++){
        const o=(j%cy*cx+i%cx)*5, dx=u-i-0.2-0.6*C[o], dy=v-j-0.2-0.6*C[o+1], d=dx*dx+dy*dy;
        if(d<best){ best=d; val=C[o+2]*2-1+(C[o+3]*2-1)*dx*1.3+(C[o+4]*2-1)*dy*1.3; }
      }
      D[k]+=val*amp;
    }
  };
  const T=F(), P=F(), G=F(), A=F();
  shards(T,7,5,0.50,0.7); shards(T,17,13,0.34,0.6); shards(T,41,31,0.20,0.7); noise(T,151,113,0.16);
  noise(P,7,7,1); noise(P,17,19,0.6); noise(P,43,41,0.34); noise(P,97,101,0.2);
  const at=(x,y)=>((y|0)&(N-1))*N+((x|0)&(N-1));
  /* a fibre is a short bent hair; brighter ones lie over the rest */
  for(let i=0;i<5200;i++){
    let x=rnd()*N, y=rnd()*N, a=rnd()*6.283; const n=(6+rnd()*26)*K, t=0.35+0.65*rnd(), b=(rnd()-0.5)*0.12/K;
    for(let j=0;j<n;j++){ const k=at(x,y); if(G[k]<t) G[k]=t; x+=Math.cos(a); y+=Math.sin(a); a+=b; }
  }
  for(let i=0;i<4;i++){
    let x=rnd()*N, y=rnd()*N, a=rnd()*6.283, h=a;
    for(let j=0,n=(230+rnd()*240)*K;j<n;j++){
      const k=at(x,y), t=0.55+0.45*rnd(); A[k]=t; if(rnd()<0.35) A[at(x+1,y)]=0.5*t;
      if(rnd()<0.09/K) a=h+(rnd()-0.5)*1.9;
      x+=Math.cos(a)*0.8; y+=Math.sin(a)*0.8;
    }
  }
  for(let i=0;i<420;i++){
    const X=rnd()*N, Y=rnd()*N, r=(0.8+2.4*rnd()*rnd())*K, e1=rnd()*1.2-0.6, q=Math.ceil(r*1.5+1);
    for(let j=-q;j<=q;j++)for(let e=-q;e<=q;e++){ const d=Math.hypot(e+j*e1,j)/r*(0.7+0.6*rnd()); if(d<1) P[at(X+e,Y+j)]-=0.6*(1-d*d)*Math.min(1,r); }
  }
  let mean=0; for(let k=0;k<n2;k++) mean+=T[k]; mean/=n2;
  const d=new Uint8Array(n2*4), c8=v=>v<0?0:v>255?255:v;
  for(let y=0,k=0;y<N;y++)for(let x=0;x<N;x++,k++){
    const o=k*4;
    d[o]=c8(127.5+(T[k]-mean)*127.5); d[o+1]=c8(G[k]*215+rnd()*40);
    d[o+2]=c8(128+(P[k]-P[at(x,y+1)])*K*150+P[k]*17+(rnd()-0.5)*26); d[o+3]=c8(A[k]*255);
  }
  const t=new THREE.DataTexture(d,N,N,THREE.RGBAFormat);
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.magFilter=THREE.LinearFilter; t.minFilter=THREE.LinearMipmapLinearFilter;
  t.generateMipmaps=true; t.needsUpdate=true;
  return t;
}
/* ---- what has come off the building ----
   One 512×256 sheet for all the litter on level 0's floor (strewLitter,
   scene.js): two drifts of dust (one thrown, one swept along a wall that
   stands at its v=0) and a swatch of each thing that breaks. Board comes in
   five tones, because no two pieces of it rotted alike. LITTER gives the
   windows in pixels, already clear of the neighbour. */
export const LITTER={dust:[0,0,128,128], sweep:[128,128,128,128], mould:[134,6,116,116], soaked:[6,134,116,116],
  face:[262,6,116,116], wet:[262,134,116,116], core:[390,6,116,116],
  paper:[390,134,52,52], plaster:[454,134,52,52], steel:[390,198,52,52], shade:[454,198,52,52]};
export function makeLitterTexture(){
  const W=512, H=256, d=new Uint8Array(W*H*4);
  let s=5150; const rnd=()=>{ s=(Math.imul(s,1103515245)+12345)&0x7fffffff; return ((s>>>8)&0x3fffff)/0x400000; };
  const L=new Float32Array(4096); for(let i=0;i<4096;i++) L[i]=rnd();
  const noise=(x,y)=>{ const X=Math.floor(x), Y=Math.floor(y), f=x-X, g=y-Y, u=f*f*(3-2*f), v=g*g*(3-2*g), a=X&63, b=X+1&63, p=(Y&63)*64, q=(Y+1&63)*64;
    return (L[p+a]*(1-u)+L[p+b]*u)*(1-v)+(L[q+a]*(1-u)+L[q+b]*u)*v; };
  const put=(x,y,r,g,b,a=1)=>{ const o=(y*W+x)*4; d[o]=r; d[o+1]=g; d[o+2]=b; d[o+3]=Math.max(0,Math.min(255,a*255)); };
  const K=[LITTER.dust,LITTER.sweep];
  K.forEach(([X,Y,w,h],k)=>{
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const u=(x+0.5)/w*2-1, v=(y+0.5)/h*2-1, n=noise(x/21+k*51,y/21+k*27), m=noise(x/6+k*15,y/6+31), g=rnd();
      let q;                                       // 1 where it lies thickest, 0 before the window's edge
      if(k<1) q=1-Math.hypot(u,v)*(1.02+0.75*n);
      else q=Math.min(1-Math.abs(u)*(1.02+0.5*n),1-(v+1)*(0.62+0.55*n));
      q=Math.max(0,q);
      const thin=q*q*(3-2*q), a=thin*(0.16+0.55*m*n)+(g>1-0.20*thin? 0.30*Math.min(1,q*3):0), t=0.86+0.24*rnd();
      put(X+x,Y+y,152*t,141*t,110*t,a);
    }
  });
  const fill=([X,Y,w,h],f)=>{ for(let y=Y-6;y<Y+h+6;y++)for(let x=X-6;x<X+w+6;x++) { const c=f(x-X,y-Y); put(x,y,c[0],c[1],c[2],c[3]); } };
  const tone=(c,k)=>[c[0]*k,c[1]*k,c[2]*k];
  const board=(base,stain)=>(x,y)=>{
    const n=noise(x/19+3,y/19), m=noise(x/5,y/5+11), g=rnd();
    let k=0.72+0.24*n+0.16*m; if(g>0.95) k*=0.72; else k*=0.94+0.12*g;
    const w=stain*Math.min(1,Math.max(0,(noise(x/38+7,y/38)*0.8+n*0.2-0.30)*2.4));
    return tone([base[0]*(1-0.34*w),base[1]*(1-0.42*w),base[2]*(1-0.52*w)],k);
  };
  fill(LITTER.face,board([146,135,97],0)); fill(LITTER.wet,board([140,128,90],1));
  fill(LITTER.soaked,board([84,69,46],0.6));
  fill(LITTER.mould,(x,y)=>{ const n=noise(x/9+5,y/9+20)*0.65+noise(x/3,y/3+9)*0.35, k=Math.min(1,Math.max(0,(n-0.38)*3.2)); return tone([112-54*k,104-44*k,80-38*k],0.80+0.22*rnd()); });
  fill(LITTER.core,(x,y)=>tone([142,129,95],0.58+0.22*noise(x/3,y/3)+0.20*noise(x/13,y/13+3)+0.20*rnd()));
  fill(LITTER.plaster,(x,y)=>tone([124,114,86],0.74+0.20*noise(x/7,y/7+5)+0.12*rnd()));
  fill(LITTER.paper,(x,y)=>tone((x/26|0)&1? [150,130,58]:[160,142,68],0.62+0.34*noise(x/11,y/11+40)));
  fill(LITTER.steel,(x,y)=>{ const r=noise(x/6+9,y/6); return r>0.72? [92,66,40]:tone([138,132,114],0.7+0.3*noise(x/14,y/14)); });
  fill(LITTER.shade,(x,y)=>{ const k=1-Math.max(0,Math.min(1,y/52)); return [8,7,4,0.55*k*k]; });
  const t=new THREE.DataTexture(d,W,H,THREE.RGBAFormat);
  t.magFilter=THREE.LinearFilter; t.minFilter=THREE.LinearMipmapLinearFilter; t.generateMipmaps=true; t.needsUpdate=true;
  return t;
}
/* a soft round dab — alpha falling linearly to the rim, which is exactly what
   a radial gradient to transparent gives — laid straight into a float field
   and wrapped at its edges. Tens of thousands of them through canvas
   gradients cost a third of a second at startup. `max` lays a cone instead
   (the lighten blend). */
function dab(F,w,h,x,y,r,v,a,max){
  const ir=1/r, x0=Math.floor(x-r), x1=Math.ceil(x+r), y0=Math.floor(y-r), y1=Math.ceil(y+r);
  for(let py=y0;py<y1;py++){
    const dy=py+0.5-y, row=(((py%h)+h)%h)*w;
    for(let px=x0;px<x1;px++){
      const dx=px+0.5-x, d=Math.sqrt(dx*dx+dy*dy);
      if(d>=r) continue;
      const k=row+(((px%w)+w)%w), f=1-d*ir;
      if(max){ const q=v*f; if(q>F[k]) F[k]=q; }
      else F[k]+=(v-F[k])*a*f;
    }
  }
}
/* one canvas stroke() of round-capped polylines, into the field: coverage is
   the UNION of the segments (a path does not darken where it crosses itself),
   anti-aliased over a pixel, and the colour is laid at `al` times that */
const _cov=[], _hit=[];
function strokeField(F,w,h,lines,lw,v,al){
  const n=w*h, C=_cov[n]||(_cov[n]=new Float32Array(n)), H=_hit[n]||(_hit[n]=new Int32Array(n));
  let nh=0; const r=lw/2;
  for(const L of lines)for(let k=0;k+3<L.length;k+=2){
    const ax=L[k], ay=L[k+1], bx=L[k+2], by=L[k+3], ex=bx-ax, ey=by-ay, ee=ex*ex+ey*ey||1e-9;
    const x0=Math.floor(Math.min(ax,bx)-r-1), x1=Math.ceil(Math.max(ax,bx)+r+1);
    const y0=Math.floor(Math.min(ay,by)-r-1), y1=Math.ceil(Math.max(ay,by)+r+1);
    for(let py=y0;py<y1;py++){
      const cy=py+0.5, row=(((py%h)+h)%h)*w;
      for(let px=x0;px<x1;px++){
        const cx=px+0.5, t=Math.max(0,Math.min(1,((cx-ax)*ex+(cy-ay)*ey)/ee));
        const dx=cx-ax-ex*t, dy=cy-ay-ey*t, c=r+0.5-Math.sqrt(dx*dx+dy*dy);
        if(c<=0) continue;
        const q=row+(((px%w)+w)%w), cv=c>1?1:c;
        if(C[q]===0) H[nh++]=q;
        if(cv>C[q]) C[q]=cv;
      }
    }
  }
  for(let i=0;i<nh;i++){ const q=H[i]; F[q]+=(v-F[q])*al*C[q]; C[q]=0; }
}
const fieldToCanvas=(g,F,w,h)=>{
  const img=g.createImageData(w,h), d=img.data;
  for(let i=0,j=0;i<F.length;i++,j+=4){ d[j]=d[j+1]=d[j+2]=F[i]; d[j+3]=255; }
  g.putImageData(img,0,0);
};
/* ---- the tile's FOAM ----
   What a mineral-fibre tile is at arm's length, which 256 px/m cannot hold:
   an orange-peel mat full of pits and short WORM fissures running every
   way. One 1m tile of it at 1 px/mm, laid by the ceiling shader (scene.js)
   over each tile at its own quarter-turn and offset, so no two neighbours
   match — the tee hides the cut. Grey height, used as both tone and bump.
   Laid out in 1024 units into a float field (`dab`, `strokeField`), which
   wraps at its edges; the canvas only receives the result. */
let foamMean=0.55;
export const texCeilFoam = makeCanvas(LOW_TEX?512:1024, LOW_TEX?512:1024, (g,w,h)=>{
  const U=1024, s=w/U, F=new Float32Array(w*h).fill(156);
  const soft=(x,y,r,v,a)=>dab(F,w,h,x*s,y*s,r*s,v,a);
  /* the mat: lumpy at the centimetre scale before anything is cut into it */
  for(let i=0;i<2400;i++){
    const up=Math.random()<0.5;
    soft(Math.random()*U,Math.random()*U,3+Math.random()*13,up?196:112,0.10+Math.random()*0.14);
  }
  /* worm fissures: short, bent, every direction. Each is a soft trough with
     a dark floor — never a lip, which is what turned the long slits to bark */
  const worms=[];
  for(let i=0;i<2800;i++){
    let x=Math.random()*U, y=Math.random()*U, a=Math.random()*Math.PI*2;
    const n=3+(Math.random()*3|0), l=(6+Math.random()*22)/n, pts=[x*s,y*s];
    for(let k=0;k<n;k++){ a+=(Math.random()-0.5)*1.2; x+=Math.cos(a)*l; y+=Math.sin(a)*l; pts.push(x*s,y*s); }
    worms.push({pts, wd:1.0+Math.random()*1.5});
  }
  for(const[mul,v,al]of[[2.4,118,0.22],[1,54,0.62]])
    for(let b=0;b<3;b++)
      strokeField(F,w,h,worms.filter(q=>Math.min(2,((q.wd-1.0)/0.5)|0)===b).map(q=>q.pts),(1.0+b*0.6)*mul*s,v,al);
  /* the pits: a soft dished rim, then the hole */
  for(let i=0;i<11000;i++){
    const r=0.6+Math.pow(Math.random(),2.2)*1.9;
    soft(Math.random()*U,Math.random()*U,r*2.2,40+Math.random()*50,0.55+Math.random()*0.35);
  }
  /* the pinholes: fewer, deeper */
  for(let i=0;i<700;i++) soft(Math.random()*U,Math.random()*U,2.6+Math.random()*2.2,24,0.85);
  /* loose wool on the face catching the light */
  const wool=[];
  for(let i=0;i<3200;i++){
    const x=Math.random()*U, y=Math.random()*U, a=Math.random()*Math.PI, l=1.5+Math.random()*3.5;
    wool.push([x*s,y*s,(x+Math.cos(a)*l)*s,(y+Math.sin(a)*l)*s]);
  }
  strokeField(F,w,h,wool,0.7*s,214,0.28);
  { let t=0; for(let i=0;i<F.length;i++) t+=Math.min(255,Math.max(0,Math.round(F[i]))); foamMean=t/F.length/255; }
  fieldToCanvas(g,F,w,h);
  addGrain(g,w,h,[12,12,12]);
});
/* the grain is zero-mean, so the field it went onto is the map's mean — no
   read-back */
lazyValue(texCeilFoam,"mean",()=>foamMean);
/* ---- the filament: the one asset every electric light in the game shares ----
   Level 0's troffers and THE END's hanging strips run the same tubes, so
   they get the same map. CylinderGeometry's v axis runs end-to-end, so this
   canvas's HEIGHT is the length of the tube — which is what makes the two
   details that sell a fluorescent lamp possible at all:

     · END BLACKENING. A tube that has been burning since before you were
       born has its mercury baked onto the glass at the electrodes. Without
       it a "tube" is a uniformly glowing stick, i.e. a neon rod.
     · the cathode caps themselves, and the faint mottle of worn phosphor
       between them.

   It must stay BRIGHT on average: lights.js drives tubeMat.color every
   frame and the map multiplies it, so anything dark here comes straight
   off the fixture's output. The blackening is deliberately short. */
export function makeTubeTexture(warm){
  return makeCanvas(16,256,(g,w,h)=>{
    if(warm){
      const gr=g.createLinearGradient(0,0,0,h);      // end-of-life hue drift
      gr.addColorStop(0,"#ffdf94"); gr.addColorStop(0.5,"#ff9742"); gr.addColorStop(1,"#ffdf94");
      g.fillStyle=gr;
    } else g.fillStyle="#fffaf0";
    g.fillRect(0,0,w,h);
    /* worn phosphor: faint rings of uneven coating along the bore */
    for(let i=0;i<70;i++){
      const y=Math.random()*h, hh=1+Math.random()*5;
      g.fillStyle=`rgba(${warm?"255,214,150":"236,240,255"},${0.05+Math.random()*0.10})`;
      g.fillRect(0,y,w,hh);
    }
    for(let i=0;i<26;i++){                            // and its cold spots
      const y=Math.random()*h, hh=1+Math.random()*4;
      g.fillStyle=`rgba(150,140,120,${0.04+Math.random()*0.07})`;
      g.fillRect(0,y,w,hh);
    }
    /* the burn at each end, then the metal cap over it */
    for(const end of[0,1]){
      const y0=end? h:0, y1=end? h*0.86:h*0.14;
      const gr=g.createLinearGradient(0,y0,0,y1);
      gr.addColorStop(0,"rgba(38,30,24,0.92)");
      gr.addColorStop(0.35,"rgba(96,80,62,0.55)");
      gr.addColorStop(1,"rgba(150,132,110,0)");
      g.fillStyle=gr; g.fillRect(0,Math.min(y0,y1),w,Math.abs(y1-y0));
      g.fillStyle="#3b3a36";
      g.fillRect(0,end? h-9:0,w,9);
    }
  });
}
/* ---- the troffer's painted-steel reflector ----
   Lives on the backplate, whose material lights.js repaints every frame, so
   like the tube map this MULTIPLIES the driven colour and has to stay bright
   on average — anything dark in here comes straight off the fixture's output.
   What it buys is SHAPE: a MeshBasic backplate is one flat value, so a
   trough pressed out of it would look identical to a flat sheet. The two
   bright lanes under the lamps, the shadow the side walls throw, and thirty
   years of dust and grime all have to be printed. */
export const texReflector = makeCanvas(256,128,(g,w,h)=>{
  /* The lamps sit on the thirds (v = 1/3 and 2/3): a wide wash over each, and
     inside it the lamp's own reflection in the enamel. The folded sides (the
     outer 8% of the depth, 4% of the length) lean away from the lamps and
     darken to the mouth, with a line at the fold itself, and it dims past the
     tubes' burnt ends. Written as pixels: a canvas gradient of more than a few
     stops costs the page ~130ms the first time one is drawn. */
  const img=g.createImageData(w,h), d=img.data, bell=(t,r)=>{ const k=1-(t/r)*(t/r); return k>0? k*k : 0; };
  const side=s=>s<0.9? 0.62-0.46*s/0.9 : s<0.97? 0.16+0.18*(s-0.9)/0.07 : s<1? 0.34*(1-s)/0.03 : 0;
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=4){
    const v=(y+0.5)/h, e=Math.min(x+0.5,w-x-0.5)/w, f=Math.min(v,1-v), t=Math.abs(f-1/3);
    const lit=1-(1-0.72*bell(t,0.21))*(1-0.75*bell(t,0.055));
    const dark=(1-side(f/0.081))*(1-side(e/0.040))*(1-0.42*Math.max(0,1-e/0.15));
    const c=[210,206,192];
    for(let k=0;k<3;k++) d[i+k]=(c[k]+(254-c[k])*lit)*dark+[60,56,46][k]*(1-dark);
    d[i+3]=255;
  }
  g.putImageData(img,0,0);
  for(let i=0;i<420;i++){                                  // dust film
    const v=Math.random()<0.5? 176:236;
    g.fillStyle=`rgba(${v},${v-3},${v-14},${0.05+Math.random()*0.12})`;
    g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*4,1+Math.random()*2);
  }
  for(let i=0;i<7;i++){                                    // grime run off the pan
    const x=Math.random()*w, ww=6+Math.random()*22;
    const gr=g.createLinearGradient(x,0,x+ww,0);
    gr.addColorStop(0,"rgba(112,104,84,0)");
    gr.addColorStop(0.5,`rgba(112,104,84,${0.06+Math.random()*0.10})`);
    gr.addColorStop(1,"rgba(112,104,84,0)");
    g.fillStyle=gr;g.fillRect(x,0,ww,h);
  }
  /* and a whisper of rust where the damp got into the paint. It had dead
     flies printed on it — the legs and all — which from below is a scatter of
     small dark bodies in a lit tray, i.e. cockroaches, and there is no such
     thing anywhere else in this world. A stain has no legs and no symmetry:
     wobbling closed blobs at the edge of visible, and no more than that. */
  for(let i=0,n=3+Math.random()*4;i<n;i++){
    const x=Math.random()*w, y=6+Math.random()*(h-12), r=3+Math.random()*7;
    const a=0.05+Math.random()*0.07, p1=Math.random()*7, p2=Math.random()*7;
    g.fillStyle=`rgba(146,104,58,${a})`;
    g.beginPath();
    for(let t=0;t<=Math.PI*2+0.01;t+=0.25){
      const rr=r*(1+0.34*Math.sin(t*2+p1)+0.22*Math.sin(t*3+p2));
      const px=x+Math.cos(t)*rr, py=y+Math.sin(t)*rr*0.8;
      t? g.lineTo(px,py) : g.moveTo(px,py);
    }
    g.closePath();g.fill();
    g.fillStyle=`rgba(122,84,44,${a*0.9})`;                // a darker core to it
    g.beginPath();g.ellipse(x,y,r*0.45,r*0.34,0,0,7);g.fill();
  }
});
/* ---- the guard grid's rod ----
   The grid under the lamps was 20 single quads wearing a top-to-bottom
   gradient, which is a real louvre blade and a bad object: 1.4mm of steel
   seen edge-on from directly underneath is NOTHING, so the grid vanished
   exactly where you look at a ceiling light from, and reappeared as graph
   paper from anywhere else. It is round bar now — 16mm rods, always the same
   16mm from every angle — and this map wraps one.
   So u runs AROUND the rod, not down a face: the geometry is turned (see
   scene.js) so that u=0.25 is the top of the bar, facing the tube 90mm above
   it, and u=0.75 is the underside you actually stand below. A cosine keeps
   both edges of the canvas at the same mid value, so the wrap is seamless. */
export const texLouvre = makeCanvas(64,8,(g,w,h)=>{
  for(let x=0;x<w;x++){
    const k=Math.cos((x/w-0.25)*Math.PI*2);          // +1 at the top, −1 below
    const v=142+k*96;
    g.fillStyle=`rgb(${v|0},${v*0.99|0},${v*0.94|0})`;
    g.fillRect(x,0,1,h);
  }
  for(let i=0;i<70;i++){                             // dust along the top of the bar
    const x=Math.random()*w;
    const lit=Math.cos((x/w-0.25)*Math.PI*2);
    g.fillStyle=`rgba(${Math.random()<0.5?"92,86,70":"222,218,202"},${0.05+Math.random()*0.11*Math.max(0,lit)})`;
    g.fillRect(x,Math.random()*h,1+Math.random()*3,1);
  }
});
/* galvanized sheet for every fixture shell — spangle crystals, a scatter of
   dust and old water runs. Non-directional and seam-safe, because it maps
   at a fixed world scale (scaleBoxUV) across members of wildly different
   sizes: a 2.2m reflector spine and a 0.09m end cap wear the same steel. */
texFor(0,1);                          // level 0's troffers and breaker, THE END's strips
export const texGalv = makeCanvas(256,256,(g,w,h)=>{
  g.fillStyle="#8e918c";g.fillRect(0,0,w,h);
  for(let i=0;i<440;i++){                 // spangle: the frozen-crystal facets
    const x=Math.random()*w, y=Math.random()*h, r=5+Math.random()*20;
    const v=Math.random()<0.5? 168:120;
    g.fillStyle=`rgba(${v},${v+3},${v-2},${0.07+Math.random()*0.12})`;
    g.beginPath();
    for(let a=0;a<Math.PI*2;a+=Math.PI/3) g.lineTo(x+Math.cos(a)*r*(0.6+Math.random()*0.6),
                                                   y+Math.sin(a)*r*(0.6+Math.random()*0.6));
    g.closePath();g.fill();
  }
  g.lineWidth=0.8;
  for(let i=0;i<3600;i++){                 // mill grain, along the roll
    const x=Math.random()*w, y=Math.random()*h, l=2+Math.random()*7;
    g.strokeStyle=`rgba(${60+Math.random()*120|0},${62+Math.random()*120|0},${58+Math.random()*118|0},${0.05+Math.random()*0.09})`;
    g.beginPath();g.moveTo(x,y);g.lineTo(x+l,y+(Math.random()-0.5)*0.6);g.stroke();
  }
  for(let i=0;i<18;i++){                    // dust settled in the pressings
    const x=Math.random()*w, ww=5+Math.random()*16;
    const gr=g.createLinearGradient(x,0,x+ww,0);
    gr.addColorStop(0,"rgba(52,46,36,0)");
    gr.addColorStop(0.5,`rgba(52,46,36,${0.08+Math.random()*0.12})`);
    gr.addColorStop(1,"rgba(52,46,36,0)");
    g.fillStyle=gr;g.fillRect(x,0,ww,h);
  }
});
texFor(0);
/* slime-mold for the baseboards: blackish with hints of dark green. Each
   call grows ONE unique colony and renders it onto a paired wall canvas and
   floor canvas: the same lobes appear in both, so the growth visibly wraps
   the wall/floor seam instead of reading as two unrelated decals.
   Wall canvas: dense at the bottom edge (= wall base, flipY).
   Floor canvas: dense at the top edge (= laid against the wall).
   Canvas resolution tracks the decal's WORLD size, so the colony is grown at
   its final aspect ratio — stretching a fixed canvas onto an arbitrary
   rectangle squashed the blobs into a photoshop-resize look.
   THE GROWTH IS THE ORIGINAL'S and must stay so: lobes, walks, counts and
   placement are untouched. It is drawn at 1.5× the old 72 px/m, with every
   pixel constant in it scaled by the same K so the colony comes out the same
   shape, only sharper — and each dab is a colony now, a dense core under a
   soft margin, instead of one even blur. */
const DECAL_K=1.5;
/* ---- the mold's GRAIN ----
   A colony canvas is a soft coverage field, and a soft field is an airbrushed
   smudge — up close the mold was a blur. Mold is SPOTS: round colonies that
   appear, swell and merge as it gets denser. This is that as a threshold
   field, R = how early each point is covered: a scatter of cones (a big
   colony with satellites round it, then medium and fine spatter). The mold
   shader (scene.js) shows a point once coverage + R clears 1, so a thin
   dusting is a few isolated specks and a dense core is solid. G is a tone
   grain. One 0.7m tile world-mapped over every decal: the colony shapes stay
   the canvases', and nothing is added per decal. */
export const texMoldGrain = makeCanvas(LOW_TEX?256:512, LOW_TEX?256:512, (g,w,h)=>{
  const U=512, s=w/U, F=new Float32Array(w*h);
  const cone=(x,y,r,p)=>dab(F,w,h,x*s,y*s,r*s,Math.round(p*255),0,true);
  for(let i=0;i<120;i++) cone(Math.random()*U,Math.random()*U,10+Math.random()*22,0.12+Math.random()*0.16);
  for(let i=0;i<240;i++){
    const x=Math.random()*U, y=Math.random()*U, r=4+Math.random()*4.5;
    cone(x,y,r,0.78+Math.random()*0.22);
    for(let k=0,n=5+(Math.random()*8|0);k<n;k++){
      const a=Math.random()*7, d=r*(1.1+Math.random()*1.6);
      cone(x+Math.cos(a)*d,y+Math.sin(a)*d,0.9+Math.random()*2.6,0.45+Math.random()*0.45);
    }
  }
  for(let i=0;i<1300;i++) cone(Math.random()*U,Math.random()*U,2+Math.random()*2.4,0.40+Math.random()*0.55);
  for(let i=0;i<4200;i++) cone(Math.random()*U,Math.random()*U,0.9+Math.random()*1.3,0.30+Math.random()*0.55);
  const img=g.createImageData(w,h), d=img.data;
  for(let i=0,j=0;i<F.length;i++,j+=4){
    d[j]=Math.max(F[i],Math.random()*40);
    d[j+1]=150+(Math.random()-0.5)*150;
    d[j+2]=d[j]; d[j+3]=255;
  }
  g.putImageData(img,0,0);
});
export function makeMoldTextures(wid,hgt,dep){
  const K=DECAL_K, PPM=72*K;
  const wW=Math.round(Math.min(256*K,Math.max(48*K,wid*PPM)));
  const wH=Math.round(Math.min(128*K,Math.max(20*K,hgt*PPM)));
  const fH=Math.round(Math.min(64*K, Math.max(12*K,dep*PPM)));
  /* lobes: anchors along the seam, CHAINED outward from one colony centre
     in small steps so neighbouring lobes always overlap — independent
     scatter let big colonies split into separate-looking growths */
  const cx0=0.3+Math.random()*0.4;
  /* d = per-lobe vigor: some patches of a colony are dense rot, others a
     thin dusting — uniform density read as a homogeneous stamp */
  const lobes=[{x:cx0, s:0.75+Math.random()*0.25, d:0.7+Math.random()*0.3}];
  const nL=Math.max(3,Math.round(wid*2.2+Math.random()*2));
  let xL=cx0, xR=cx0;
  for(let i=1;i<nL;i++){
    const step=0.06+Math.random()*0.10;
    let x;
    if(Math.random()<0.5){ xL=Math.max(0.08,xL-step); x=xL; }
    else                 { xR=Math.min(0.92,xR+step); x=xR; }
    lobes.push({x, s:(0.45+Math.random()*0.55)*(1-Math.abs(x-cx0)*0.45),
                d:0.35+Math.random()*0.65});
  }
  /* this colony's own cast: some are greener, some are near-black */
  const tint=Math.random();
  const dab=(g,x,y,r,boost=1)=>{
    /* clamp sideways so no blob crosses the canvas border — a clipped blob
       leaves a dead-straight cut along the decal edge. Top/bottom edges are
       left alone: they meet the floor seam / fade out by design. */
    x=Math.min(g.canvas.width-r,Math.max(r,x));
    const green=Math.random()<0.25+tint*0.3;
    const col=green? "26,46,22" : "10,14,9";
    const a=(0.16+Math.random()*0.46)*boost;     // wide alpha spread: patchy, not uniform
    const gr=g.createRadialGradient(x,y,0.3,x,y,r);
    gr.addColorStop(0,`rgba(${col},${Math.min(1,a*1.35)})`);
    gr.addColorStop(0.42,`rgba(${col},${a*0.9})`);
    gr.addColorStop(1,`rgba(${col},0)`);
    g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();
  };
  const wall=makeCanvas(wW,wH,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    for(const lo of lobes){
      /* branching walk climbing up from the seam; a wide angle fan lets it
         also creep sideways so neighboring lobes knit together */
      const nodes=[{x:lo.x*w, y:h, r:h*(0.11+Math.random()*0.13)*lo.s+3*K}];
      const nN=Math.round((28+Math.random()*44)*lo.d);
      for(let i=0;i<nN;i++){
        /* parent choice biased to early (big, low) nodes: growth stays
           bottom-heavy instead of spraying fine speckles up the wall */
        const n=nodes[Math.floor(Math.pow(Math.random(),1.6)*nodes.length)];
        const r=n.r*(0.55+Math.random()*0.4);
        if(r<K) continue;
        const a=-Math.PI/2+(Math.random()-0.5)*2.8;     // climbs, creeps sideways
        nodes.push({x:Math.min(w-r,Math.max(r,n.x+Math.cos(a)*n.r*1.4)),
                    y:Math.min(h,Math.max(r,n.y+Math.sin(a)*n.r*1.4)), r});
      }
      for(const n of nodes){
        if(Math.random()<0.22) continue;                // dropout: gaps inside the mass
        dab(g,n.x,n.y,n.r, (0.45+0.75*lo.d)*(0.55+0.45*(n.y/h)));   // thins with height
      }
      /* heavier rot right at the seam, only under this lobe — never a
         uniform full-width band (that read as a hard slab edge) */
      for(let i=0,nC=3+5*lo.d;i<nC;i++)
        dab(g, lo.x*w+(Math.random()-0.5)*w*0.16*lo.s, h-Math.random()*3*K, (2.5+Math.random()*4*lo.s)*h/64+K, 1.25*lo.d);
    }
    /* connective crust: low dabs strung between the outermost lobes so the
       colony stays one organism, thinning toward its edges */
    const lx=lobes.map(l=>l.x), x0=Math.min(...lx), x1=Math.max(...lx);
    const span=(x1-x0)*w;
    for(let i=0,n=10+span/(9*K);i<n;i++){
      const t=Math.random(), x=(x0+(x1-x0)*t)*w;
      const edge=1-Math.abs(t-0.5)*1.2;
      dab(g, x+(Math.random()-0.5)*6*K, h-Math.random()*h*0.16*edge,
          (1.5+Math.random()*3.5)*edge*h/40+K, 0.8*edge);
    }
  });
  const floor=makeCanvas(wW,fH,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    for(const lo of lobes){
      /* the same lobe spilling outward: speckles crowd the wall edge and
         thin out across the carpet */
      const n=(24+Math.random()*18)*lo.d;
      for(let i=0;i<n;i++){
        const y=Math.pow(Math.random(),2)*h*lo.s;
        const x=lo.x*w+(Math.random()-0.5)*w*(0.10+0.14*lo.s)*(0.4+y/h);
        dab(g, x, y, (1.2+Math.random()*4.2*lo.s)*(1.1-y/h*0.6)*K, 0.7+0.6*lo.d);
      }
      for(let i=0,nC=2+4*lo.d;i<nC;i++)   // seam crust mirroring the wall side
        dab(g, lo.x*w+(Math.random()-0.5)*w*0.14*lo.s, Math.random()*2.5*K, (2+Math.random()*3.5*lo.s)*K, 1.2*lo.d);
    }
  });
  /* decals never tile and their canvases aren't power-of-two: clamp +
     mipmap-free filtering keeps WebGL1 from resizing (and blurring) them */
  for(const t of [wall,floor]){
    t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;
    t.minFilter=THREE.LinearFilter;
    t.generateMipmaps=false;
  }
  return {wall,floor};
}
/* brown ceiling-leak drips: each call grows ONE unique stain pair — a
   stalactite-shaped run of rivulets bleeding down the wall from the ceiling
   seam, plus the small ceiling blotch feeding it from above. Same world-size
   canvas policy and the same K as the mold.
   The runs themselves are unchanged — where each one goes, how far, how it
   wanders — but they are drawn as ONE tapering ribbon each. They used to be
   stacked 3px rectangles, and up close a leak was a column of bricks with a
   sawtooth down both edges. */
export function makeDripTextures(wid,len){
  const K=DECAL_K, PPM=72*K;
  const wW=Math.round(Math.min(128*K,Math.max(24*K,wid*PPM)));
  const wH=Math.round(Math.min(256*K,Math.max(48*K,len*PPM)));
  const wall=makeCanvas(wW,wH,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    /* contact smudge where the water exits the ceiling seam */
    for(let i=0,n=6+Math.random()*6;i<n;i++){
      const x=w*(0.2+Math.random()*0.6), r=(2.5+Math.random()*5)*K;
      const gr=g.createRadialGradient(x,1.5*K,0.3,x,1.5*K,r);
      gr.addColorStop(0,`rgba(86,58,24,${0.3+Math.random()*0.22})`);
      gr.addColorStop(1,"rgba(86,58,24,0)");
      g.fillStyle=gr;g.beginPath();g.arc(x,1.5*K,r,0,7);g.fill();
    }
    /* the wet sheet: a faint wash widest at the seam, narrowing downward —
       it's what makes the rivulet cluster read as one stalactite shape */
    const sheetH=h*(0.3+Math.random()*0.25);
    const sg=g.createLinearGradient(0,0,0,sheetH);
    sg.addColorStop(0,"rgba(92,62,26,0.06)");sg.addColorStop(1,"rgba(92,62,26,0)");
    g.fillStyle=sg;
    g.beginPath();g.moveTo(w*0.14,0);g.lineTo(w*0.86,0);
    g.quadraticCurveTo(w*0.7,sheetH*0.6,w*0.61,sheetH);g.lineTo(w*0.39,sheetH);
    g.quadraticCurveTo(w*0.3,sheetH*0.6,w*0.14,0);g.fill();
    /* rivulets: wandering tapering streaks; the first is the long center
       run, the rest hang shorter at its sides */
    const nR=2+Math.floor(Math.random()*4);
    for(let i=0;i<nR;i++){
      const long=i===0;
      let x=w*(0.5+(long?(Math.random()-0.5)*0.2:(Math.random()-0.5)*0.6));
      const yEnd=h*(long? 0.78+Math.random()*0.22 : 0.25+Math.random()*0.5);
      const baseW=(long?1.6:1.0)*(1.2+Math.random()*1.6)*(w/40+0.4*K);
      const col=Math.random()<0.5? "96,64,26" : "74,50,22";
      const a=0.28+Math.random()*0.22;
      const steps=Math.max(10,Math.floor(yEnd/(3*K)));
      const L=[], R=[], flecks=[];
      for(let s=0;s<steps;s++){
        const t=s/(steps-1), y=t*yEnd;
        x+=(Math.random()-0.5)*1.5*K;
        const ww=Math.max(0.6*K,baseW*(1-t*0.85));   // taper to a point
        L.push([x-ww/2,y]); R.push([x+ww/2,y]);
        if(Math.random()<0.06)                       // dried tide flecks beside the run
          flecks.push([x+(Math.random()<0.5?-1:1)*(ww/2+(1+Math.random()*2)*K),y]);
      }
      const rg=g.createLinearGradient(0,0,0,yEnd);
      rg.addColorStop(0,`rgba(${col},${a})`);rg.addColorStop(1,`rgba(${col},${a*0.55})`);
      /* water runs in long curves: each edge is the walk averaged over its
         neighbours, or the step shows as a sawtooth */
      for(const S of[L,R]){
        const X=S.map(q=>q[0]);
        S.forEach((q,k)=>{ let t=0,n=0; for(let u=Math.max(0,k-2);u<=Math.min(X.length-1,k+2);u++){ t+=X[u]; n++; } q[0]=t/n; });
      }
      /* every other point, and no outline stroke: ~100 leaks are rasterised while
         the page loads, and a stroke round each costs it ~100ms */
      const thin=S=>S.filter((q,k)=>!(k&1)||k===S.length-1), Le=thin(L), Re=thin(R);
      g.fillStyle=rg;
      g.beginPath();g.moveTo(Le[0][0],Le[0][1]);
      for(const q of Le) g.lineTo(q[0],q[1]);
      for(let k=Re.length-1;k>=0;k--) g.lineTo(Re[k][0],Re[k][1]);
      g.closePath();g.fill();
      g.fillStyle=`rgba(${col},${a*0.8})`;
      for(const[fx,fy]of flecks){ g.beginPath();g.ellipse(fx,fy,0.6*K,1.1*K,0,0,7);g.fill(); }
      /* the hanging droplet bead at the tip */
      const br=baseW*(0.5+Math.random()*0.45)*0.62, xT=(L[steps-1][0]+R[steps-1][0])/2, yT=yEnd-br;
      g.save(); g.translate(xT,yT); g.scale(1,2.1);
      const gr=g.createRadialGradient(0,0,0.3,0,0,br);
      gr.addColorStop(0,`rgba(${col},${a*1.25})`);gr.addColorStop(1,`rgba(${col},0)`);
      g.fillStyle=gr;g.beginPath();g.arc(0,0,br,0,7);g.fill(); g.restore();
    }
  });
  /* the small feed stain on the ceiling above the run: an irregular brown
     blotch with a darker waterlogged core */
  const ceil=makeCanvas(Math.round(48*K),Math.round(48*K),(g,w,h)=>{
    g.clearRect(0,0,w,h);
    const p1=Math.random()*7,p2=Math.random()*7;
    for(let a=0;a<Math.PI*2;a+=0.16){
      const rr=(w*0.27)*(1+0.22*Math.sin(a*2+p1)+0.16*Math.sin(a*3+p2))*Math.sqrt(Math.random()*0.6+0.4);
      const px=w/2+Math.cos(a)*rr, py=h/2+Math.sin(a)*rr;
      const sr=(3+Math.random()*5)*K;
      const gr=g.createRadialGradient(px,py,0.4,px,py,sr);
      gr.addColorStop(0,`rgba(88,60,26,${0.2+Math.random()*0.18})`);
      gr.addColorStop(1,"rgba(88,60,26,0)");
      g.fillStyle=gr;g.beginPath();g.arc(px,py,sr,0,7);g.fill();
    }
    const core=g.createRadialGradient(w/2,h/2,0.5,w/2,h/2,w*0.18);
    core.addColorStop(0,"rgba(58,38,16,0.4)");core.addColorStop(1,"rgba(58,38,16,0)");
    g.fillStyle=core;g.beginPath();g.arc(w/2,h/2,w*0.18,0,7);g.fill();
  });
  for(const t of [wall,ceil]){
    t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;
    t.minFilter=THREE.LinearFilter;
    t.generateMipmaps=false;
  }
  return {wall,ceil};
}
/* ---- the light a troffer throws back onto the tiles around it ----
   The pool lights hang half a metre under the ceiling, so they light the
   tiles only at a grazing angle and the ceiling beside a burning fixture sat
   as dark as the one beside a dead one. A drop ceiling in a lit room is
   brightest right around its lights. This is that spill: a soft
   rounded-rectangle falloff, drawn additively under every lit fixture (see
   scene.js) and driven by its tube colour, so it flickers with it.
   (cu,cv) is the fraction of the quad the fixture itself covers, per axis:
   the falloff starts at the trim and reaches zero at the quad's edge, and
   over the fixture's own mouth it holds at `core` so the lamps aren't
   washed flat. */
export function makeSpillTexture(cu,cv,core){
  const t=makeCanvas(256,128,(g,w,h)=>{
    const img=g.createImageData(w,h), d=img.data;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const u=Math.abs(x+0.5-w/2)/(w/2), v=Math.abs(y+0.5-h/2)/(h/2);
      const ex=Math.max(0,u-cu)/(1-cu), ey=Math.max(0,v-cv)/(1-cv);
      const e=Math.min(1,Math.hypot(ex,ey));
      const k=(u<cu&&v<cv)? core : Math.pow(1-e,2.4);
      const c=Math.round(255*k);
      const i=(y*w+x)*4; d[i]=d[i+1]=d[i+2]=c; d[i+3]=255;
    }
    g.putImageData(img,0,0);
  });
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;
  return t;
}
/* ---- what polished metal reflects down here ----
   A tiny cube map of the level as a mirror sees it: a pale ceiling with two
   bright lamps in it, walls at the horizon, a dark floor. It is used with
   MULTIPLY blending, so it never adds light a surface doesn't already have —
   steel in a dark corridor stays dark — it only puts the floor-to-ceiling
   falloff of a reflection into a lit face. That falloff is what stainless
   steel looks like; without it a door is grey paint with a hotspot on it.
   Kept close to neutral so it also serves THE END's crashed cab. */
export const envMetal=(()=>{
  const face=(fn)=>{ const c=document.createElement("canvas"); c.width=c.height=64; fn(c.getContext("2d"),64); return c; };
  const side=face((g,n)=>{
    const gr=g.createLinearGradient(0,0,0,n);
    gr.addColorStop(0,"#e6e2d6");gr.addColorStop(0.46,"#b8b09a");gr.addColorStop(0.54,"#6e6858");gr.addColorStop(1,"#3a372f");
    g.fillStyle=gr;g.fillRect(0,0,n,n);
    for(let i=0;i<5;i++){ g.fillStyle=`rgba(255,255,255,${0.05+Math.random()*0.08})`; g.fillRect(Math.random()*n,0,2+Math.random()*6,n*0.5); }
  });
  const top=face((g,n)=>{
    g.fillStyle="#d6d2c6";g.fillRect(0,0,n,n);
    g.fillStyle="#ffffff";g.fillRect(n*0.3,n*0.18,n*0.4,n*0.12);g.fillRect(n*0.3,n*0.70,n*0.4,n*0.12);
  });
  const bottom=face((g,n)=>{ g.fillStyle="#34312a";g.fillRect(0,0,n,n); });
  const t=new THREE.CubeTexture([side,side,top,bottom,side,side]);
  t.needsUpdate=true;
  return t;
})();
texFor(1);
/* ================= THE END — the infinite library ================= */
/* the building's own random stream: its surfaces come out the same on every
   build and never disturb the shared one */
const libRng=s=>()=>{ s=(s*1103515245+12345)&0x7fffffff; return s/0x7fffffff; };
/* aged institutional plaster, TILEABLE: the walls are 8m boxes mixed with
   odd-sized elevator flanks, so the texture must map at a fixed world
   scale (scaleBoxUV below) and wrap seamlessly — no baked-in baseboard
   (that's real geometry now), no features that betray the tile seam. */
export const texLibWall = makeCanvas(512,512,(g,w,h)=>{
  const r=libRng(71);
  g.fillStyle="#878173";g.fillRect(0,0,w,h);
  const soft=(x,y,rad,sx,sy,rot,rgb,a)=>{
    for(const ox of[0,-w,w]) for(const oy of[0,-h,h]){
      if(x+ox+rad*2<0||x+ox-rad*2>w||y+oy+rad*2<0||y+oy-rad*2>h) continue;
      g.save(); g.translate(x+ox,y+oy); g.rotate(rot); g.scale(sx,sy);
      const gr=g.createRadialGradient(0,0,0,0,0,rad); gr.addColorStop(0,`rgba(${rgb},${a})`); gr.addColorStop(1,`rgba(${rgb},0)`);
      g.fillStyle=gr; g.fillRect(-rad,-rad,rad*2,rad*2); g.restore();
    }
  };
  /* the float's passes: long shallow lenses of plaster lying every way */
  for(let i=0;i<230;i++) soft(r()*w,r()*h,22+r()*46,1,0.16+r()*0.2,r()*Math.PI,r()<0.5?"98,92,80":"158,151,134",0.10+r()*0.12);
  for(let i=0;i<26;i++) soft(r()*w,r()*h,50+r()*70,1,0.6+r()*0.4,r()*Math.PI,r()<0.5?"104,98,84":"146,140,124",0.10);
  /* pinholes and grit left in the skim coat */
  for(let i=0;i<240;i++) soft(r()*w,r()*h,1.2+r()*1.6,1,1,0,r()<0.6?"70,65,55":"170,163,146",0.12+r()*0.16);
  addGrain(g,w,h,[9,9,8]);
});
/* rescale a BoxGeometry's per-face UVs so a RepeatWrapping texture maps at
   `m` meters per tile on every face, whatever the box dimensions — adjacent
   odd-sized boxes (walls, elevator flanks, headers) then share one scale.
   `skip` lists face indices (±x, ±y, ±z = 0..5) to leave alone: a box with
   one FITTED face — the troffer's trim flange, a printed label — must keep
   that face's 0–1 mapping while the rest of it tiles. */
export function scaleBoxUV(geo,w,h,d,m,skip){
  const uv=geo.attributes.uv;
  const dims=[[d,h],[d,h],[w,d],[w,d],[w,h],[w,h]];   // ±x, ±y, ±z face sizes
  for(let f=0;f<6;f++){
    if(skip&&skip.includes(f)) continue;
    const [fw,fh]=dims[f];
    for(let i=0;i<4;i++){
      const idx=f*4+i;
      uv.setXY(idx, uv.getX(idx)*fw/m, uv.getY(idx)*fh/m);
    }
  }
  uv.needsUpdate=true;
  return geo;
}
/* ---- the thick grey-blue carpet that mutes every footstep ----
   A looped berber at 256 px/m over a 2m tile: every loop is a small dome
   with a dark gap round it, each its own height and its own dye lot, one in
   nine a contrasting yarn (rust, ochre, bone). The same canvas is the bump
   map, so the light rakes the loops that are drawn. The rows are knocked off
   true loop by loop — a lattice at any contrast is ceramic tile — and
   NOTHING unique is in it: at a 2m repeat a single stain would march across
   the room. The blotches and the walked-in dirt are floorShade's (library.js),
   which covers the whole floor once. */
export const texLibCarpet = makeCanvas(512,512,(g,w,h)=>{
  const r=libRng(33), P=4, n=w/P, L=[];
  const FLECK=[[176,140,88],[142,84,54],[190,182,160],[78,100,126],[108,76,64]];
  for(let i=0;i<n*n;i++){
    const f=r()<0.11, v=0.80+r()*0.34, k=f? 0.16+r()*0.26 : 0, F=FLECK[Math.floor(r()*FLECK.length)];
    L.push([(r()-0.5)*1.9,(r()-0.5)*1.9,v,k,F]);
  }
  const im=g.createImageData(w,h), D=im.data, B=[60,70,86];
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    /* the nearest loop of the nine round this pixel */
    const cy=Math.floor(y/P); let bd=1e9, bl=null;
    for(let j=-1;j<=1;j++){
      const ry=cy+j, off=(ry&1)?P/2:0, cx=Math.floor((x-off)/P);
      for(let i=-1;i<=1;i++){
        const c=L[((ry+n)%n)*n+((cx+i+n)%n)], dx=x+0.5-((cx+i+0.5)*P+off+c[0]), dy=(y+0.5-((ry+0.5)*P+c[1]))*0.85, d=dx*dx+dy*dy;
        if(d<bd){ bd=d; bl=c; }
      }
    }
    const s=(0.52+0.58*Math.max(0,1-bd/7.5))*bl[2], o=(y*w+x)*4;
    for(let c=0;c<3;c++) D[o+c]=(B[c]*(1-bl[3])+bl[4][c]*bl[3])*s;
    D[o+3]=255;
  }
  g.putImageData(im,0,0);
});
/* high dark ceiling: old planks, swallowed by the murk anyway */
export const texLibCeil = makeCanvas(256,256,(g,w,h)=>{
  g.fillStyle="#241f1a";g.fillRect(0,0,w,h);
  for(let y=0;y<=h;y+=32){g.fillStyle="rgba(10,8,6,0.7)";g.fillRect(0,y,w,2);}
  for(let i=0;i<1200;i++){
    g.fillStyle=`rgba(${40+Math.random()*26|0},${34+Math.random()*20|0},${24+Math.random()*14|0},${Math.random()*0.16})`;
    g.fillRect(Math.random()*w,Math.random()*h,Math.random()*22+4,1.5);
  }
});
/* worn dark walnut for the stacks; a warmer oak for tables & the desk.
   Grain runs down the image (v). What says timber is GROWTH: broad seasons,
   each fading up from pale spring wood to a hard dark edge and starting
   again, wandering together the way rings cut on the slope do, with the open
   pores strung along those edges. Evenly scattered lines are corduroy. Every
   stroke runs the full height on whole sine cycles, so it meets itself across
   the v seam. No knots — this tiles every 0.9m, and a knot would stamp itself
   down every board in the building on that pitch. It is its own bump map. */
function woodTex(base,dark,light,seed){
  return makeCanvas(512,512,(g,w,h)=>{
    const r=libRng(seed);
    g.fillStyle=base;g.fillRect(0,0,w,h);
    const wrapX=(x,fn)=>{ fn(x); if(x<70) fn(x+w); if(x>w-70) fn(x-w); };
    /* the drift is one field across the board, so neighbouring rings keep company */
    const p1=r()*7,p2=r()*7,p3=r()*7;
    const drift=(x,y)=>{ const u=x/w*Math.PI*2, v=y/h*Math.PI*2;
      return 9*Math.sin(v+p1+Math.sin(u)*1.1)+4*Math.sin(v*2+p2+Math.cos(u+1)*1.4)+1.4*Math.sin(v*5+p3+u); };
    const line=(x0,lw,style)=>{ g.strokeStyle=style; g.lineWidth=lw;
      wrapX(x0,x=>{ g.beginPath(); for(let y=0;y<=h;y+=16){ const q=x+drift(x0,y); y? g.lineTo(q,y) : g.moveTo(q,y); } g.stroke(); }); };
    /* the seasons */
    const edges=[]; let x=0;
    while(x<w-7){ const s=7+r()*r()*34; edges.push([x,Math.min(s,w-x)]); x+=s; }
    for(const [x0,s] of edges){
      const a=0.10+r()*0.15, m=Math.max(3,Math.round(s/2.2));
      for(let k=0;k<m;k++){ const t=k/m; line(x0-s*t,s/m+0.8,`rgba(${dark},${a*Math.pow(1-t,2.2)})`); }
      line(x0+1.4,1.2,`rgba(${light},${0.10+r()*0.12})`);
    }
    for(let i=0;i<110;i++) line(r()*w,0.5+r()*0.9,`rgba(${r()<0.5?dark:light},${0.04+r()*0.08})`);
    /* pores: short dark slots, most of them just behind a ring's edge */
    for(let i=0;i<4200;i++){
      const e=edges[Math.floor(r()*edges.length)], px=r()<0.65? e[0]-r()*r()*e[1]*0.7 : r()*w, y=r()*h, l=3+r()*13;
      g.fillStyle=`rgba(${dark},${0.10+r()*0.20})`;
      g.fillRect((px+drift(px,y)+w)%w,y,0.9,l);
    }
    /* handling: soft lighter wear and darker grime, no edges anywhere */
    for(let i=0;i<10;i++){
      const x0=r()*w, y0=r()*h, q=30+r()*90, col=r()<0.5? "16,11,7" : light, a=0.04+r()*0.05;
      wrapX(x0,xx=>{
        const gr=g.createRadialGradient(xx,y0,1,xx,y0,q);
        gr.addColorStop(0,`rgba(${col},${a})`); gr.addColorStop(1,`rgba(${col},0)`);
        g.fillStyle=gr; g.fillRect(xx-q,y0-q,q*2,q*2);
      });
    }
  });
}
export const texShelfWood = woodTex("#493521","22,14,8","108,82,50",5);
export const texDeskWood  = woodTex("#624a2d","36,23,11","140,110,66",17);
/* the inside of a strip light, lip to lip up the image: brightest behind the
   two tubes, falling away down the wings and into the ends. It multiplies a
   colour lights.js drives, so it stays bright on average */
export const texLibTrough = makeCanvas(64,64,(g,w,h)=>{
  const im=g.createImageData(w,h), D=im.data;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const z=(y+0.5)/h*0.5-0.25, u=(x+0.5)/w, q=t=>Math.exp(-Math.pow((z-t)/0.055,2));
    const wing=Math.abs(z)>0.162? 0.66-(Math.abs(z)-0.162)*2.4 : 0.66, end=Math.min(1,0.42+Math.min(u,1-u)*7);
    const v=255*Math.min(1,(wing+0.34*(q(-0.09)+q(0.09))))*end, o=(y*w+x)*4;
    D[o]=v; D[o+1]=v*0.985; D[o+2]=v*0.95; D[o+3]=255;
  }
  g.putImageData(im,0,0);
});
/* ---- the machines ----
   Moulded beige ABS, thirty years yellowed. Flat colour was doing the whole
   job before, which is why every computer in the building read as a stack
   of untextured primitives: no mould grain, no dust in the corners, and —
   worst — no sign that the plastic near the vents has cooked browner than
   the plastic on the sides. */
/* moulded plastic of a certain age: a fine leather grain, and the yellowing
   that comes on in broad uneven fields and never in marks */
export const texBeige = makeCanvas(256,256,(g,w,h)=>{
  g.fillStyle="#b9b09a";g.fillRect(0,0,w,h);
  for(let i=0;i<16;i++){                // sun and cigarette smoke, unevenly
    const x=Math.random()*w,y=Math.random()*h,r=40+Math.random()*80, c=i%3? "150,120,58" : "196,192,178", a=0.06+Math.random()*0.10;
    for(const ox of[-w,0,w])for(const oy of[-h,0,h]){
      const gr=g.createRadialGradient(x+ox,y+oy,1,x+ox,y+oy,r);
      gr.addColorStop(0,`rgba(${c},${a})`); gr.addColorStop(1,`rgba(${c},0)`);
      g.fillStyle=gr;g.fillRect(x+ox-r,y+oy-r,r*2,r*2);
    }
  }
  addGrain(g,w,h,[18,18,18]);
  for(let i=0;i<1500;i++){              // the grain's own pits
    g.fillStyle=`rgba(${i&1?"92,84,64":"226,220,204"},${0.05+Math.random()*0.10})`;
    g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*1.4,1);
  }
  for(let i=0;i<9;i++){                 // scuffs
    g.strokeStyle=`rgba(84,76,60,${0.06+Math.random()*0.10})`; g.lineWidth=0.8;
    const x=Math.random()*w,y=Math.random()*h,a=Math.random()*7,l=6+Math.random()*22;
    g.beginPath();g.moveTo(x,y);g.lineTo(x+Math.cos(a)*l,y+Math.sin(a)*l);g.stroke();
  }
});
/* a keyboard, drawn rather than built: ~90 keycaps of real geometry on a
   prop you only ever see from standing height is ninety draws of nothing */
/* the board's layout in canvas px ([x,y,w,h] per key, on a 256×96 canvas):
   the keycaps in makeVintagePC are built from this same table, so a legend
   can never sit off the cap it is printed on */
export const KB_LAYOUT=(()=>{
  const k=[];
  for(let i=0;i<12;i++) k.push([6+i*15,5,13,9]);                 // function row
  for(let r=0;r<4;r++){                                            // the main block, stepped
    const x0=6+[0,4,7,10][r], n=[13,12,11,10][r];
    for(let i=0;i<n;i++) k.push([x0+i*13,18+r*13,12,12]);
    const xe=x0+n*13; k.push([xe,18+r*13,186-xe,12]);              // backspace, enter, shift
  }
  k.push([6,70,20,12],[28,70,16,12],[46,70,94,12],[142,70,16,12],[160,70,26,12]);
  for(let i=0;i<5;i++)for(let j=0;j<4;j++) k.push([194+j*15,18+i*13,14,12]);   // the pad
  return k;
})();
const KB_ROWS=["`1234567890-=","QWERTYUIOP[]","ASDFGHJKL;'","ZXCVBNM,./"], KB_PAD=["7 8 9 -","4 5 6 +","1 2 3 *","0 . / =","    "].map(r=>r.split(" "));
export function makeKeyboardTexture(){
  return makeCanvas(512,192,(g,w,h)=>{
    g.fillStyle="#2b2822"; g.fillRect(0,0,w,h); g.scale(2,2);
    g.textAlign="center"; g.textBaseline="middle";
    const legend=[]; KB_ROWS.forEach((r,j)=>[...r].forEach((c,i)=>{ legend[12+KB_ROWS.slice(0,j).reduce((a,b)=>a+b.length+1,0)+i]=c; }));
    KB_LAYOUT.forEach(([x,y,kw,kh],i)=>{
      const pad=i-(KB_LAYOUT.length-20), dark=i<12||(pad<0? legend[i]===undefined&&kw<60 : pad%4===3);
      /* the lit top of the cap, dished: brighter toward the hand that wore it */
      g.fillStyle=dark?"#90866f":"#c3baa2"; g.fillRect(x,y,kw,kh);
      const d=g.createLinearGradient(0,y,0,y+kh); d.addColorStop(0,"rgba(50,42,26,0.16)"); d.addColorStop(0.45,"rgba(255,252,240,0.16)"); d.addColorStop(0.86,"rgba(255,252,240,0.02)"); d.addColorStop(0.9,"rgba(44,38,26,0.42)"); d.addColorStop(1,"rgba(44,38,26,0.42)");
      g.fillStyle=d; g.fillRect(x,y,kw,kh);
      const t=pad>=0? KB_PAD[pad>>2][pad&3] : legend[i];
      if(t){ g.fillStyle="rgba(38,34,26,0.85)"; g.font="bold 6px Arial"; g.fillText(t,x+4.4,y+4.6); }
      else if(i<12){ g.fillStyle="rgba(30,27,20,0.8)"; g.font="bold 4.2px Arial"; g.fillText("F"+(i+1),x+4.8,y+4); }
      if(Math.random()<0.25){ g.fillStyle="rgba(255,250,230,0.10)"; g.beginPath(); g.ellipse(x+kw/2,y+kh*0.5,kw*0.34,kh*0.3,0,0,7); g.fill(); }
    });
  });
}
/* a 3.5" disk, as one sheet for every disk in the room: four written labels,
   the black plastic, the steel of the shutter and the hub. The labels take
   most of it: they lie FLAT and are read at arm's length down their own
   length, so they need the texels and the anisotropy both. */
export function makeFloppyTexture(){
  const scrawl=["BACKUP 7","DO NOT COPY","ROOMS 0-9","INDEX ??","LAST ONE",
                "FLOOR PLAN","MY NOTES","RETURN TO","AUDIT 4","DIAGNOSTIC"];
  const LW=372, LH=248, W=1024, H=512;
  const names=[], burn=n=>{ while(n-->0) Math.random(); };
  /* the room is laid out from this stream: spend exactly what four separately drawn labels came to */
  for(let i=0;i<4;i++){
    burn(9600); names.push(scrawl[Math.floor(Math.random()*scrawl.length)]);
    for(let r=0;r<2;r++){ let x=30+Math.random()*20; while(x<208) x+=14+Math.random()*16+Math.random()*12; }
    burn(5428);
  }
  const box=i=>[(i&1)*(LW+4),(i>>1)*(LH+8)], R=seeded(7919), rr=(a,b)=>a+R()*(b-a);
  const tex=makeCanvas(W,H,(g)=>{
    g.fillStyle="#14161a"; g.fillRect(0,0,W,H);
    g.textBaseline="middle";
    for(let i=0;i<4;i++){
      const [x0,y0]=box(i);
      g.save(); g.beginPath(); g.rect(x0,y0,LW,LH); g.clip(); g.translate(x0,y0);
      g.fillStyle="#d3ccb4"; g.fillRect(0,0,LW,LH);
      /* sun and thumbs, uneven, before the ink */
      for(let k=0;k<9;k++){ const x=rr(0,LW), y=rr(0,LH), r=rr(24,90), gr=g.createRadialGradient(x,y,0,x,y,r);
        gr.addColorStop(0,`rgba(118,88,40,${rr(0.05,0.15)})`); gr.addColorStop(1,"rgba(118,88,40,0)"); g.fillStyle=gr; g.fillRect(x-r,y-r,r*2,r*2); }
      /* the printed band is at the end furthest from the shutter, the way a
         real one is: nobody prints under their own thumb */
      g.fillStyle="#8f2b22"; g.fillRect(0,LH-46,LW,38); g.fillStyle="rgba(143,43,34,0.8)"; g.fillRect(0,LH-52,LW,2);
      g.fillStyle="#ece6d2"; g.font="bold 23px Courier New"; g.textAlign="left"; g.fillText("THE END  ·  ARCHIVE",16,LH-26);
      g.fillStyle="rgba(70,84,120,0.45)"; for(let k=0;k<4;k++) g.fillRect(14,66+k*34,LW-28,1.4);
      /* the name, in somebody's hand: each letter set down on its own */
      g.fillStyle="#1d2036"; g.strokeStyle="#1d2036"; g.font='34px "Segoe Print","Bradley Hand","Chalkboard SE","Comic Sans MS",cursive'; g.lineWidth=0.9;
      let x=20; for(const ch of names[i]){ g.save(); g.translate(x,42+rr(-2,2)); g.rotate(rr(-0.07,0.04)); g.fillText(ch,0,0); g.strokeText(ch,0,0); g.restore(); x+=g.measureText(ch).width*0.98; }
      /* and two lines nobody can read: a pen running along, kept thin */
      g.lineWidth=1.7; g.lineJoin="round"; g.strokeStyle="rgba(34,36,66,0.62)";
      for(let l=0;l<2;l++){ let px=22; const by=94+l*34, end=l? rr(150,250) : rr(270,340);
        while(px<end){ const n=3+Math.floor(R()*6); g.beginPath(); g.moveTo(px,by); for(let k=0;k<n;k++){ const up=R()<0.25? 13 : 6; g.quadraticCurveTo(px+rr(1,4),by-up,px+rr(4,7),by+rr(-1,1)); px+=rr(6,9); } g.stroke(); px+=rr(8,15); } }
      /* a corner that has lifted and been thumbed down again */
      g.strokeStyle="rgba(96,80,52,0.35)"; g.lineWidth=1.2; g.beginPath(); const cx=rr(16,34); g.moveTo(LW-cx,0); g.lineTo(LW,rr(14,30)); g.stroke();
      const ed=g.createLinearGradient(0,0,0,LH); ed.addColorStop(0,"rgba(60,46,22,0.28)"); ed.addColorStop(0.05,"rgba(60,46,22,0)"); ed.addColorStop(1,"rgba(60,46,22,0)"); g.fillStyle=ed; g.fillRect(0,0,LW,LH);
      g.restore();
    }
    /* the shell, laid to the disk's own plan: fine grain, a moulded border
       round the label, thumb grips, the two square holes, an arrow */
    const sx=760, sy=0, sw=264, sh=274;
    g.save(); g.beginPath(); g.rect(sx,sy,sw,sh); g.clip(); g.translate(sx,sy);
    g.fillStyle="#1d2026"; g.fillRect(0,0,sw,sh);
    for(let i=0;i<900;i++){ g.fillStyle=R()<0.5?"rgba(0,0,0,0.16)":"rgba(120,128,142,0.07)"; g.fillRect(R()*sw,R()*sh,1.4,1.4); }
    g.strokeStyle="rgba(140,148,162,0.35)"; g.lineWidth=1.5; g.strokeRect(17,64,sw-34,sh-60); g.strokeStyle="rgba(0,0,0,0.6)"; g.strokeRect(19,66,sw-38,sh-60);
    g.strokeStyle="rgba(0,0,0,0.55)"; g.strokeRect(36,-6,172,53);
    g.fillStyle="#050506"; g.fillRect(7,sh-22,9,11); g.fillRect(sw-16,sh-22,9,11);
    g.fillStyle="rgba(150,158,172,0.5)"; g.beginPath(); g.moveTo(22,14); g.lineTo(28,26); g.lineTo(16,26); g.closePath(); g.fill();
    for(let i=0;i<5;i++){ g.fillStyle="rgba(130,138,152,0.22)"; g.fillRect(5,96+i*7,8,2); g.fillRect(sw-13,96+i*7,8,2); }
    for(let i=0;i<14;i++){ g.strokeStyle=`rgba(150,158,170,${rr(0.05,0.16)})`; g.lineWidth=0.8; const x=R()*sw,y=R()*sh,a=R()*7,l=rr(8,40); g.beginPath(); g.moveTo(x,y); g.lineTo(x+Math.cos(a)*l,y+Math.sin(a)*l); g.stroke(); }
    g.restore();
    /* the steel: brushed along its length, a slot through it, a pressed rib */
    const mx=760, my=280, mw=262, mh=78;
    g.fillStyle="#8f969d"; g.fillRect(mx,my,mw,mh);
    for(let i=0;i<260;i++){ g.fillStyle=R()<0.5?`rgba(40,46,52,${rr(0.03,0.12)})`:`rgba(235,240,245,${rr(0.03,0.13)})`; g.fillRect(mx+rr(-60,mw),my+R()*mh,rr(40,200),1); }
    g.fillStyle="#0c0d0f"; g.fillRect(mx+164,my+10,46,58); g.strokeStyle="rgba(235,240,245,0.7)"; g.lineWidth=1.5; g.strokeRect(mx+163,my+9,48,60);
    g.fillStyle="rgba(24,28,32,0.5)"; g.fillRect(mx+22,my+14,112,3); g.fillRect(mx+22,my+60,112,3); g.fillStyle="rgba(240,244,248,0.45)"; g.fillRect(mx+22,my+17,112,2); g.fillRect(mx+22,my+63,112,2);
    /* the hub plate */
    const hx=830, hy=436, hr=66, hg=g.createRadialGradient(hx,hy,4,hx,hy,hr); g.fillStyle="#1d2026"; g.fillRect(760,364,140,148);
    hg.addColorStop(0,"#7b828a"); hg.addColorStop(0.55,"#9aa1a8"); hg.addColorStop(0.92,"#6a7178"); hg.addColorStop(1,"#30353a");
    g.fillStyle=hg; g.beginPath(); g.arc(hx,hy,hr,0,7); g.fill(); g.fillStyle="#0c0d0f"; g.fillRect(hx-9,hy-9,18,18); g.fillRect(hx+20,hy-34,20,12);
  });
  tex.anisotropy=8;              // read at a grazing angle; clamped to the GPU max at upload
  const labels=names.map((_,i)=>{ const [x,y]=box(i); return [(x+1)/W,1-(y+LH-1)/H,(x+LW-1)/W,1-(y+1)/H]; });
  return {tex, uv:{labels, shell:[760/W,1-274/H,1,1], steel:[761/W,1-357/H,1021/W,1-281/H], hub:[764/W,1-502/H,896/W,1-370/H]}};
}
/* ---- proper 3D books ----
   Each book DESIGN gets its own cover canvas: a cloth/leather base shared
   across the whole canvas (so mipmap bleed between regions is invisible),
   with three UV regions — the spine strip, the front-cover plate, and a
   plain patch for back cover, board edges and endpapers. Titles are real,
   legible, and very much of this place. */
/* (regions are computed per design — see makeBookCoverTexture) */
export const BOOK_TITLES=[
  ["HOW TO LEAVE","ANON"],
  ["ROOMS WITHOUT DOORS","E. VOSS"],
  ["THE LOWER FLOORS","M. ASHWORTH"],
  ["THE SILENT PATRON","L. HALE"],
  ["WHAT THE WALLS REMEMBER","I. MERCER"],
  ["NOTES ON THE HUM","DR. P. FINCH"],
  ["EXIT","ANON"],
  ["THE ART OF STANDING STILL","B. QUILL"],
  ["BELOW THE BELOW","M. ASHWORTH"],
  ["THE LAST BORROWER","C. WREN"],
  ["INDEX OF UNMARKED HOURS","THE DESK"],
  ["MAPS FOR LOST PLACES","T. LOOM"],
  ["THE SECOND SILENCE","L. HALE"],
  ["ON BEING FOLLOWED","J. KEEN"],
  ["THE YELLOW MAZE","S. OKEN"],
  ["DO NOT READ ALOUD","ANON"],
  ["EIGHT QUIET FEET","DR. P. FINCH"],
  ["WHERE THE CARPET ENDS","T. LOOM"],
  ["LIGHT MAINTENANCE","FACILITIES"],
  ["FORGOTTEN RETURNS","C. WREN"],
  ["A FIELD GUIDE TO ABSENCE","I. MERCER"],
  ["THE SHELVER'S HYMNAL","CHOIR OF ∅"],
  ["ROOMS I HAVE WAITED IN","A. PELL"],
  ["AFTER HOURS","N. GRAYE"],
  ["THE EMPTY POOL","R. SAYLE"],
  ["A HISTORY OF CORRIDORS","T. LOOM"],
  ["FLUORESCENCE","DR. P. FINCH"],
  ["THE WAITING ROOM","E. VOSS"],
  ["CARPET, A MEMOIR","S. OKEN"],
  ["STILL LIFE WITH CHAIR","A. PELL"],
];
/* Dewey-ish classes for the spine labels, keyed loosely to nothing */
const CALL_CLASS=["001.9","028.1","133.2","152.4","153.7","306.4","364.1","398.2",
  "720.9","747.8","808.8","823.9","910.4","914.2","028.7","616.8"];
/* muted cloth and leather bindings */
export const BOOK_BASES=[[110,44,38],[84,36,32],[52,74,54],[40,58,70],[66,54,90],
  [112,86,46],[72,52,36],[48,42,38],[120,104,70],[58,66,82],[96,62,50],[44,54,44]];
/* fit-and-draw a line of text, shrinking the font until it fits maxW */
function fitText(g,txt,x,y,maxW,size,minSize,font){
  for(let s=size;s>=minSize;s--){
    g.font=`${font[0]} ${s}px ${font[1]}`;
    if(g.measureText(txt).width<=maxW){ g.fillText(txt,x,y); return s; }
  }
  g.font=`${font[0]} ${minSize}px ${font[1]}`;
  g.fillText(txt,x,y); return minSize;
}
/* The canvas is laid out PER DESIGN at a uniform pixels-per-meter, so the
   spine strip matches the spine's real arc width and the front plate
   matches the board's real aspect — text maps 1:1 with no stretching.
   Returns {tex, uv} with the design's own region windows. */
/* the library's own mark on a spine: a typed class number and the first
   letters of the author, on a sticker gone the colour of old teeth. It is
   the one detail that says LIBRARY rather than bookshop. */
function callLabel(g,author,x0,sw,yBot,sans){
  const lw=sw-8, lh=Math.min(46,Math.max(30,Math.round(sw*0.9)));
  const x=x0+4, y=yBot-lh;
  const age=Math.random();
  g.save();
  g.shadowColor="rgba(0,0,0,0)";
  g.fillStyle=age<0.5?"#e6dfcb":age<0.85?"#d8cba4":"#c9b98a";
  g.fillRect(x,y,lw,lh);
  g.fillStyle="rgba(90,70,40,0.18)"; g.fillRect(x,y+lh-3,lw,3);          // grime along its foot
  g.strokeStyle="rgba(60,48,28,0.35)"; g.lineWidth=1; g.strokeRect(x+0.5,y+0.5,lw-1,lh-1);
  const surname=author.replace(/^(DR\.|[A-Z]\.)\s*/g,"").replace(/[^A-Z]/g,"")||"ANO";
  g.fillStyle="rgba(30,26,20,0.9)"; g.textAlign="center"; g.textBaseline="middle";
  const fs=Math.max(9,Math.min(13,Math.round(lw*0.27)));
  g.font=`bold ${fs}px ${sans? "Arial":"Courier New"}`;
  g.fillText(CALL_CLASS[Math.floor(Math.random()*CALL_CLASS.length)],x+lw/2,y+lh*0.32);
  g.fillText(surname.slice(0,3),x+lw/2,y+lh*0.70);
  g.restore();
  return y;
}
/* where a spine is divided, in fractions of its height from the head: rules on
   cloth, and on leather the raised bands, shaded as if lit from above */
export const SPINE_BANDS=[0.105,0.24,0.66,0.87];
/* a title down a spine: one line if it fits, else two broken near the middle */
function spineTitle(g,title,x,y0,y1,sw,font,cap){
  const len=y1-y0-10, max=Math.min(cap,Math.round(sw*0.56)), sz=l=>{ g.font=`${font[0]} 20px ${font[1]}`; return 20*len/g.measureText(l).width; };
  let ls=[title], s=Math.min(max,sz(title));
  if(s<Math.min(15,max)&&title.includes(" ")){
    let best=null; const wd=title.split(" ");
    for(let i=1;i<wd.length;i++){ const a=wd.slice(0,i).join(" "), b=wd.slice(i).join(" "), q=Math.min(sw*0.36,cap,sz(a),sz(b)); if(!best||q>best[0]) best=[q,a,b]; }
    if(best[0]>s){ s=best[0]; ls=[best[1],best[2]]; }
  }
  g.save(); g.translate(x,(y0+y1)/2); g.rotate(Math.PI/2); g.font=`${font[0]} ${s}px ${font[1]}`; g.textAlign="center"; g.textBaseline="middle";
  ls.forEach((l,i)=>g.fillText(l,0,(i-(ls.length-1)/2)*s*1.08+1)); g.restore();
}
/* a title set in the plate; returns the y under its last line */
function plateTitle(g,title,cx,y,maxW,size,minSize,font){
  g.textAlign="center"; g.textBaseline="alphabetic"; g.font=`${font[0]} ${size}px ${font[1]}`;
  const lines=[]; let ln="";
  for(const wd of title.split(" ")){ const tl=ln? ln+" "+wd : wd; if(ln&&g.measureText(tl).width>maxW){ lines.push(ln); ln=wd; } else ln=tl; }
  lines.push(ln);
  for(const l of lines){ y+=size; fitText(g,l,cx,y,maxW,size,minSize,font); y+=size*0.22; }
  return y;
}
/* wear goes where hands and shelves go: the corners, the board edges, and the
   head of the spine, which is what everyone pulls a book out by */
function coverWear(g,w,h,spineW,fx,fw,c,k){
  const rub=(x,y,r,a)=>glow(g,x,y,r,c,a*k);
  for(const y of[0,h]){ rub(fx+fw,y,26+Math.random()*16,0.55); rub(fx,y,14,0.35); for(let i=0;i<4;i++) rub(fx+Math.random()*fw,y,5+Math.random()*7,0.26); }
  for(const y of[0,h]) for(let i=0;i<4;i++) rub(Math.random()*spineW,y,6+Math.random()*(y?9:16),0.42);
  for(const x of[1,spineW-1,fx+1,fx+fw-1]) for(let i=0;i<9;i++){ const y=Math.random()*h, l=10+Math.random()*46; g.strokeStyle=rgbs(c,(0.10+Math.random()*0.2)*k); g.lineWidth=0.8+Math.random()*1.4; g.beginPath(); g.moveTo(x,y); g.lineTo(x+(Math.random()-0.5)*2,y+l); g.stroke(); }
}
/* the sewn silk at the head and tail of a bound book, under the plain patch */
function headband(g,x,w,h){
  const a=["#a8332a","#c9b88a","#2c4a3c","#d8cba4","#6a2a26"], i=Math.floor(Math.random()*3);
  for(let k=0;k*3<w;k++){ g.fillStyle=a[k%2? i+1 : i]; g.fillRect(x+k*3,h-22,3,22); }
}
function finishCover(t){
  /* non-power-of-two by design: clamp + mipmap-free filtering keeps WebGL1
     from resampling (and blurring) the text */
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearFilter; t.generateMipmaps=false;
  return t;
}
const coverUV=(W,H,spineW,gd,frontW,plainW)=>({
  spine:[0,spineW/W],
  front:[(spineW+gd)/W,(spineW+gd+frontW)/W],
  plain:[(W-plainW+4)/W,(W-4)/W],
  band:[(W-plainW+4)/W,4/H,(W-4)/W,18/H]});
export function makeBookCoverTexture(title,author,base,motif,vol,bh,btx,bd,style="cloth"){
  if(style==="paperback"||style==="jacket") return makePrintedCoverTexture(title,author,base,motif,bh,btx,bd,style);
  const H=384, ppm=H/bh, hide=style==="leather";
  const spineW=Math.max(30,Math.round(btx*1.3*ppm));   // ≈ the arc's unrolled width
  const frontW=Math.round(bd*ppm), plainW=40, gd=8;
  const W=spineW+gd+frontW+gd+plainW;
  const t=makeCanvas(W,H,(g,w,h)=>{
    const [br,bg,bb]=hide? base : base.map(c=>Math.min(255,c*1.22));
    g.fillStyle=rgbs([br,bg,bb],1); g.fillRect(0,0,w,h);
    if(hide){
      /* calf: cloudy where the dye took unevenly, then the pores */
      for(let i=0;i<34;i++) glow(g,Math.random()*w,Math.random()*h,16+Math.random()*54,Math.random()<0.5?[br*0.4,bg*0.4,bb*0.4]:[br*1.7+14,bg*1.5+8,bb*1.4+4],0.12+Math.random()*0.16);
      for(let i=0;i<w*h/110;i++){ g.fillStyle=Math.random()<0.6?"rgba(0,0,0,0.16)":"rgba(255,220,180,0.07)"; g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*1.6,1); }
    } else {
      for(let i=0;i<w*h/150;i++){                 // cloth: threads both ways, slubbed
        g.fillStyle=Math.random()<0.5?"rgba(0,0,0,0.10)":"rgba(255,246,226,0.075)";
        const l=3+Math.random()*9; if(i&1) g.fillRect(Math.random()*w,Math.random()*h,l,1); else g.fillRect(Math.random()*w,Math.random()*h,1,l);
      }
    }
    const bright=br*0.3+bg*0.59+bb*0.11<96, G=bright? [214,180,104] : [34,28,22];     // gilt, or blocked in black
    const gilt=rgbs(G,0.94), dim=rgbs(G,0.6), serif=["bold","Georgia, 'Times New Roman', serif"];
    /* ---- spine strip (x 0..spineW) ---- */
    g.save(); g.beginPath(); g.rect(0,0,spineW,h); g.clip();
    const Y=SPINE_BANDS.map(v=>v*h), y0=vol||hide? Y[1] : Y[0], panel=hide||Math.random()<0.4;
    /* the light has had the spine for longer than it has had the boards */
    g.fillStyle=hide?"rgba(0,0,0,0.16)":`rgba(206,196,170,${0.04+Math.random()*0.12})`; g.fillRect(0,0,spineW,h);
    if(panel){ const p=[[74,20,18],[18,38,30],[22,20,24]][Math.floor(Math.random()*3)]; g.fillStyle=rgbs(p,0.92); g.fillRect(0,y0+7,spineW,Y[2]-y0-14); }
    for(const y of hide? Y : [Y[0],y0,Y[2],Y[3]]){
      if(hide){ g.fillStyle="rgba(0,0,0,0.34)"; g.fillRect(0,y+4,spineW,4); g.fillStyle="rgba(255,226,180,0.13)"; g.fillRect(0,y-5,spineW,4); }
      g.fillStyle=dim; g.fillRect(0,y-(hide?9:3),spineW,1.6); g.fillRect(0,y+(hide?9:2),spineW,1.6);
    }
    g.fillStyle=panel? "rgba(214,180,104,0.95)" : gilt;
    spineTitle(g,title,spineW*0.5,y0+8,Y[2]-8,spineW,serif,30);
    g.fillStyle=gilt; g.textAlign="center"; g.textBaseline="middle";
    if(vol){ const [a,b]=vol.split(" "), s=Math.min(18,Math.round(spineW*0.34)); g.font=`bold ${Math.round(s*0.6)}px Georgia`; g.fillText(a,spineW/2,(Y[0]+Y[1])/2-s*0.52); g.font=`bold ${s}px Georgia`; g.fillText(b,spineW/2,(Y[0]+Y[1])/2+s*0.44); }
    if(Math.random()<0.85) callLabel(g,author,0,spineW,Y[3]-11,false);
    g.restore();
    /* ---- front cover plate ---- */
    const fx=spineW+gd, fw=frontW, cx=fx+fw/2;
    g.save(); g.beginPath(); g.rect(fx,0,fw,h); g.clip();
    /* blind tooling: a groove with a lit lip, then the gilt inside it */
    for(const[o,c,l]of[[11,"rgba(0,0,0,0.30)",3],[13.5,"rgba(255,236,206,0.10)",1.5]]){ g.strokeStyle=c; g.lineWidth=l; g.strokeRect(fx+o,o,fw-o*2,h-o*2); }
    g.strokeStyle=dim; g.lineWidth=1.6; g.strokeRect(fx+20,20,fw-40,h-40);
    g.fillStyle=gilt;
    const ty=plateTitle(g,title,cx,40,fw-64,Math.min(28,Math.round(fw*0.135)),13,serif);
    g.fillStyle=dim; g.fillRect(cx-fw*0.16,ty+4,fw*0.32,1.6);
    const ay=h-38, aS=Math.min(16,Math.round(fw*0.09)); fitText(g,author,cx,ay,fw-64,aS,10,serif);
    const my=(ty+ay-aS)/2+2, ms=Math.min(fw/180,(ay-aS-ty-26)/80);
    g.strokeStyle=gilt; g.lineWidth=2.2; g.save(); g.translate(cx,my); g.scale(ms,ms);
    if(motif===0){            // an eye
      g.beginPath();g.ellipse(0,0,32,17,0,0,7);g.stroke();
      g.beginPath();g.arc(0,0,8,0,7);g.stroke();
    } else if(motif===1){     // a door, ajar
      g.strokeRect(-19,-33,38,62);
      g.beginPath();g.moveTo(-19,-33);g.lineTo(5,-25);g.lineTo(5,37);g.lineTo(-19,29);g.closePath();g.stroke();
    } else if(motif===2){     // a spiral
      g.beginPath();
      for(let a=0;a<Math.PI*5;a+=0.25) g.lineTo(Math.cos(a)*a*2.1,Math.sin(a)*a*2.1);
      g.stroke();
    } else if(motif===3){     // an hourglass
      g.beginPath();g.moveTo(-21,-30);g.lineTo(21,-30);g.lineTo(-21,30);g.lineTo(21,30);g.closePath();g.stroke();
    } else if(motif===4){     // a key
      g.beginPath();g.arc(-19,0,12,0,7);g.stroke();
      g.beginPath();g.moveTo(-7,0);g.lineTo(30,0);g.moveTo(20,0);g.lineTo(20,10);g.moveTo(28,0);g.lineTo(28,10);g.stroke();
    } else {                  // a stair descending
      g.beginPath();let sx=-32,sy=-28;
      for(let i=0;i<4;i++){g.lineTo(sx,sy);sx+=15;g.lineTo(sx,sy);sy+=14;}
      g.lineTo(sx,sy);g.stroke();
    }
    g.restore();
    /* years of the next book along standing against it */
    glow(g,cx,h*0.5,h*0.5,[0,0,0],0.10);
    g.restore();
    coverWear(g,w,h,spineW,fx,fw,hide?[176,124,82]:[br*0.55+104,bg*0.55+98,bb*0.55+84],hide?0.75:0.9);
    headband(g,w-plainW,plainW,h);
  });
  return {tex:finishCover(t), uv:coverUV(W,H,spineW,gd,frontW,plainW)};
}
/* paperbacks and dust jackets: PRINTED, not tooled — flat ink on coated
   stock, bleached along the spine where the shelf light fell on it, and on
   a paperback the white creases a read spine gets, which are most of what
   says it was ever opened. Same canvas layout and return shape as the cloth
   bindings, so buildBookDesign maps either the same way. */
const PRINT_BASES=[[196,160,70],[70,120,126],[192,112,92],[214,200,168],
  [112,140,170],[150,70,60],[60,70,90],[176,176,150],[120,150,110]];
function makePrintedCoverTexture(title,author,base,motif,bh,btx,bd,style){
  const H=384, ppm=H/bh;
  const spineW=Math.max(24,Math.round(btx*(style==="paperback"?1.02:1.3)*ppm));
  const frontW=Math.round(bd*ppm), plainW=40, gd=8;
  const W=spineW+gd+frontW+gd+plainW;
  const pb=style==="paperback";
  const [br,bg,bb]=PRINT_BASES[Math.floor(Math.random()*PRINT_BASES.length)];
  const t=makeCanvas(W,H,(g,w,h)=>{
    g.fillStyle=`rgb(${br},${bg},${bb})`; g.fillRect(0,0,w,h);
    for(let i=0;i<w*h/220;i++){ g.fillStyle=i&1?"rgba(0,0,0,0.06)":"rgba(255,255,255,0.06)"; g.fillRect(Math.random()*w,Math.random()*h,2,1); }
    const light=br*0.3+bg*0.59+bb*0.11>128;
    const ink="rgba(26,23,20,0.92)", paper="rgba(238,230,208,0.96)";
    const acc=`rgb(${Math.max(0,br-86)},${Math.max(0,bg-86)},${Math.max(0,bb-76)})`, on=light? ink : paper;
    const font=pb? ["bold","Arial, Helvetica, sans-serif"] : ["bold","Georgia, 'Times New Roman', serif"];
    const Y=SPINE_BANDS.map(v=>v*h);
    /* ---- spine ---- */
    g.save(); g.beginPath(); g.rect(0,0,spineW,h); g.clip();
    if(!pb){ g.fillStyle=acc; g.fillRect(0,0,spineW,Y[0]); g.fillRect(0,Y[3],spineW,h-Y[3]); }
    else if(motif&1){ g.fillStyle=paper; g.fillRect(0,Y[0]+8,spineW,Y[2]-Y[0]-8); }
    g.fillStyle=pb&&(motif&1)? ink : on;
    spineTitle(g,title,spineW*0.5,Y[0]+12,Y[2]-4,spineW,font,26);
    g.fillStyle=pb? on : paper;                              // the publisher's mark
    g.beginPath(); g.arc(spineW/2,20,Math.min(8,spineW*0.22),0,7); g.fill();
    if(pb) for(let i=0,n=3+Math.floor(Math.random()*5);i<n;i++){
      const x=spineW*(0.2+Math.random()*0.6), y=Math.random()*h*0.6, l=h*(0.2+Math.random()*0.4);
      g.strokeStyle=`rgba(244,240,228,${0.25+Math.random()*0.3})`; g.lineWidth=0.8+Math.random()*0.8;
      g.beginPath(); g.moveTo(x,y); g.quadraticCurveTo(x+(Math.random()-0.5)*4,y+l/2,x+(Math.random()-0.5)*2,y+l); g.stroke();
    }
    if(Math.random()<0.85) callLabel(g,author,0,spineW,Y[3]-4,true);
    g.restore();
    /* ---- front ---- */
    const fx=spineW+gd, fw=frontW, cx=fx+fw/2;
    g.save(); g.beginPath(); g.rect(fx,0,fw,h); g.clip();
    let top, bot; const tS=Math.min(pb?24:28,Math.round(fw*0.13));
    if(pb){
      g.font=`bold ${tS}px Arial`;
      g.fillStyle=paper; g.fillRect(fx,26,fw,118);
      g.fillStyle=ink; const y=plateTitle(g,title,cx,34,fw-36,tS,11,font);
      g.fillStyle="rgba(26,23,20,0.72)"; fitText(g,author,cx,Math.min(136,y+14),fw-40,13,9,font);
      g.fillStyle=acc; g.fillRect(fx,144,fw,4); top=150; bot=h-16;
    } else {
      g.fillStyle=acc; g.fillRect(fx,0,fw,Y[0]); g.fillRect(fx,Y[3],fw,h-Y[3]);
      g.fillStyle=on; top=plateTitle(g,title,cx,Y[0]+8,fw-36,tS,12,font)+4; bot=Y[3]-6;
      g.fillStyle=paper; fitText(g,author,cx,h-20,fw-36,15,10,font);
    }
    /* one flat graphic, the kind a paperback line used for a whole series */
    const s=Math.min(fw/150,(bot-top)/112);
    g.save(); g.translate(cx,(top+bot)/2); g.scale(s,s);
    g.strokeStyle=on; g.fillStyle=on; g.lineWidth=3;
    if(motif===0){ for(let r=8;r<=48;r+=10){ g.beginPath(); g.arc(0,0,r,0,7); g.stroke(); } }
    else if(motif===1){ g.fillRect(-24,-44,48,88); g.fillStyle=acc; g.beginPath(); g.moveTo(-20,-40); g.lineTo(8,-32); g.lineTo(8,44); g.lineTo(-20,44); g.fill(); }
    else if(motif===2){ for(let i=0;i<6;i++) g.fillRect(-50+i*4,-42+i*15,100-i*8,7); }
    else if(motif===3){ for(let i=0;i<4;i++)for(let j=0;j<4;j++) if((i+j)%2) g.fillRect(-44+i*22,-44+j*22,22,22); }
    else if(motif===4){ g.fillRect(-60,34,120,3); g.fillRect(-2,-34,4,70); g.beginPath(); g.arc(0,-38,9,0,7); g.fill(); }
    else { g.beginPath(); let sx=-50,sy=-42; g.moveTo(sx,46); for(let i=0;i<5;i++){ g.lineTo(sx,sy); sx+=20; g.lineTo(sx,sy); sy+=17.6; } g.lineTo(sx,46); g.closePath(); g.fill(); }
    g.restore(); g.restore();
    /* sun on the spine for thirty years */
    const fade=g.createLinearGradient(0,0,spineW*1.8,0);
    fade.addColorStop(0,"rgba(238,228,204,0.24)"); fade.addColorStop(1,"rgba(238,228,204,0)");
    g.fillStyle=fade; g.fillRect(0,0,spineW*1.8,h);
    if(!pb) for(let i=0;i<5;i++){                         // the jacket has chipped along its head: white core, cloth behind
      const x=i<2? Math.random()*spineW : fx+Math.random()*fw, r=3+Math.random()*7;
      for(const[k,c]of[[1.18,"rgba(232,224,204,0.75)"],[1,"rgb(52,42,34)"]]){ g.fillStyle=c; g.beginPath(); g.moveTo(x-r*k*1.6,0); for(let q=1;q<6;q++) g.lineTo(x-r*k*1.6+q/6*r*k*3.2,r*k*Math.sin(q/6*Math.PI)*(0.6+NOI[(i*7+q*3)&4095]*0.5)); g.lineTo(x+r*k*1.6,0); g.fill(); }
    }
    coverWear(g,w,h,spineW,fx,fw,[240,233,216],pb?0.9:0.7);
    headband(g,w-plainW,plainW,h);
  });
  return {tex:finishCover(t), gloss:pb, uv:coverUV(W,H,spineW,gd,frontW,plainW)};
}
/* ---- archive boxes: banker's boxes done to the books' standard ----
   Per-design canvas at uniform px/m (no stretching), kraft cardboard with
   fiber, a pasted label on the front, oval handle holes in the ends, and a
   creased lid. Returns {tex, uv} with 2D face windows. */
export const BOX_LABELS=[
  ["ARCHIVE","BOX ∅∅7 — DO NOT SORT"],
  ["RETURNS","UNSORTED · NEVER"],
  ["LOST & FOUND","UNCLAIMED, ALL"],
  ["CARD CATALOG","A–? (OLD SYSTEM)"],
  ["CIRCULATION","RECORDS, 19∅∅–"],
  ["HOURS","UNMARKED — KEEP SEALED"],
  ["PATRON FILES","SEE FRONT DESK"],
  ["DO NOT OPEN","(IT PREFERS THE DARK)"],
];
export function makeArchiveBoxTexture(label,bw,bh,bd,lidH){
  const ppm=560;
  const fw=Math.round(bw*ppm), fh=Math.round(bh*ppm);     // front
  const sw=Math.round(bd*ppm);                            // end (handle)
  const td=Math.round(bd*ppm);                            // lid top depth
  const rh=Math.max(14,Math.round(lidH*ppm));             // lid rim
  const gd=6, plW=34;
  const W=Math.max(fw+gd+sw+gd+plW, fw+gd+fw), H=fh+gd+Math.max(td,rh+gd+rh);
  const t=makeCanvas(W,H,(g,w,h)=>{
    /* kraft base + paper fiber everywhere (regions can bleed harmlessly) */
    g.fillStyle="#8f7146";g.fillRect(0,0,w,h);
    for(let i=0;i<w*h/120;i++){
      const v=Math.random()<0.5?-16:14;
      g.fillStyle=`rgba(${143+v},${113+v},${70+v},${0.06+Math.random()*0.10})`;
      g.fillRect(Math.random()*w,Math.random()*h,2+Math.random()*9,1);
    }
    const edge=(x,y,ww,hh)=>{          // darkened border = worn box edges
      g.strokeStyle="rgba(52,38,20,0.5)";g.lineWidth=3;g.strokeRect(x+1.5,y+1.5,ww-3,hh-3);
      g.strokeStyle="rgba(40,28,14,0.25)";g.lineWidth=7;g.strokeRect(x+3.5,y+3.5,ww-7,hh-7);
    };
    /* ---- front (0,0,fw,fh): pasted label ---- */
    edge(0,0,fw,fh);
    const lw=fw*0.62, lh=fh*0.52, lx=fw*0.19+(Math.random()-0.5)*8, ly=fh*0.2+(Math.random()-0.5)*6;
    g.save();g.translate(lx+lw/2,ly+lh/2);g.rotate((Math.random()-0.5)*0.05);
    g.fillStyle="rgba(0,0,0,0.25)";g.fillRect(-lw/2+3,-lh/2+3,lw,lh);     // peel shadow
    g.fillStyle="#d9d2bc";g.fillRect(-lw/2,-lh/2,lw,lh);
    g.strokeStyle="rgba(150,52,40,0.75)";g.lineWidth=2.5;
    g.strokeRect(-lw/2+5,-lh/2+5,lw-10,lh-10);
    g.fillStyle="rgba(46,40,30,0.9)";g.textAlign="center";
    g.font=`bold ${Math.round(lh*0.24)}px Courier New`;
    g.fillText(label[0],0,-lh*0.08);
    g.font=`${Math.round(lh*0.15)}px Courier New`;g.fillStyle="rgba(46,40,30,0.7)";
    g.fillText(label[1],0,lh*0.18);
    g.strokeStyle="rgba(46,40,30,0.5)";g.lineWidth=1.5;
    g.beginPath();g.moveTo(-lw*0.32,lh*0.3);g.lineTo(lw*0.32,lh*0.3);g.stroke();
    g.restore();
    /* coffee-ring stain, sometimes */
    if(Math.random()<0.5){
      const cx=fw*(0.15+Math.random()*0.7), cy=fh*(0.15+Math.random()*0.7);
      g.strokeStyle="rgba(92,58,26,0.3)";g.lineWidth=3;
      g.beginPath();g.arc(cx,cy,9+Math.random()*8,0,7);g.stroke();
    }
    /* ---- end with handle (fw+gd,0,sw,fh) ---- */
    const sx=fw+gd;
    edge(sx,0,sw,fh);
    g.fillStyle="#241a0e";
    g.beginPath();g.ellipse(sx+sw/2,fh*0.34,sw*0.17,fh*0.10,0,0,7);g.fill();
    g.strokeStyle="rgba(30,22,12,0.6)";g.lineWidth=4;
    g.beginPath();g.ellipse(sx+sw/2,fh*0.34+2,sw*0.17,fh*0.10,0,0,Math.PI);g.stroke();
    /* ---- lid top (0,fh+gd,fw,td): creases & dust ---- */
    const ty=fh+gd;
    edge(0,ty,fw,td);
    g.strokeStyle="rgba(58,42,22,0.45)";g.lineWidth=2;
    g.beginPath();g.moveTo(fw/2,ty+3);g.lineTo(fw/2,ty+td-3);g.stroke();   // fold seam
    for(let i=0;i<3;i++){                                                   // stress creases
      const cy2=ty+td*(0.2+Math.random()*0.6);
      g.strokeStyle=`rgba(58,42,22,${0.15+Math.random()*0.2})`;g.lineWidth=1.5;
      g.beginPath();g.moveTo(fw*Math.random()*0.4,cy2);
      g.lineTo(fw*(0.6+Math.random()*0.4),cy2+(Math.random()-0.5)*14);g.stroke();
    }
    const dg=g.createRadialGradient(fw/2,ty+td/2,4,fw/2,ty+td/2,fw*0.6);
    dg.addColorStop(0,"rgba(190,176,150,0.16)");dg.addColorStop(1,"rgba(190,176,150,0)");
    g.fillStyle=dg;g.fillRect(0,ty,fw,td);                                  // settled dust
    /* ---- lid rim (fw+gd,fh+gd,fw,rh): corrugation hint ---- */
    const rx=fw+gd;
    g.fillStyle="rgba(0,0,0,0.10)";g.fillRect(rx,ty,fw,rh);
    for(let x=rx;x<rx+fw;x+=5){
      g.fillStyle=`rgba(58,42,22,${0.10+Math.random()*0.14})`;
      g.fillRect(x,ty+2,2,rh-4);
    }
    g.fillStyle="rgba(40,28,14,0.4)";g.fillRect(rx,ty+rh-3,fw,3);
  });
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;
  t.minFilter=THREE.LinearFilter;
  t.generateMipmaps=false;
  const u=(x)=>x/W, v=(y)=>1-y/H;       // canvas y → flipY v
  return {tex:t, uv:{
    front:[u(2),v(fh-2),u(fw-2),v(2)],
    side:[u(fw+gd+2),v(fh-2),u(fw+gd+sw-2),v(2)],
    top:[u(2),v(fh+gd+td-2),u(fw-2),v(fh+gd+2)],
    rim:[u(fw+gd+2),v(fh+gd+rh-2),u(fw+gd+fw-2),v(fh+gd+2)],
    plain:[u(W-plW+4),v(fh-6),u(W-6),v(6)],
  }};
}

/* page-block edges: fine layered striations. The leaves laminate through
   the book's THICKNESS, which maps to u on the exposed faces — so the
   lines run vertically in the canvas. */
const pageEdge=(c,a,n)=>(g,w,h)=>{
  g.fillStyle=c; g.fillRect(0,0,w,h);
  /* leaves in gatherings: a dark line where one sewn section meets the next */
  for(let x=0;x<w;x++){ g.fillStyle=`rgba(70,56,34,${(x%9===0?0.30:0)+Math.random()*a})`; g.fillRect(x,0,1,h); }
  for(let i=0;i<n;i++){ const x=Math.random()*w, y=Math.random()*h; g.fillStyle=i&1?"rgba(60,46,26,0.28)":"rgba(244,234,204,0.25)"; g.fillRect(x,y,1,6+Math.random()*22); }
};
export const texPages = makeCanvas(64,64,pageEdge("#d2c6a4",0.22,50));
export const texPagesAged = makeCanvas(64,64,pageEdge("#ad9d76",0.26,70));
/* a rule of words: a line of type too small to read is a run of short dashes
   with spaces in it, never one solid bar */
function typeLine(g,x,y,len,t,em){
  for(const e=x+len;x<e;){ const l=Math.min(e-x,em*(1+Math.random()*4.5)); g.fillRect(x,y,l,t); x+=l+em*0.8; }
}
/* an open spread: two columns of unreadable lines under one legible epigraph */
export function makeOpenPagesTexture(){
  const t=makeCanvas(512,320,(g,w,h)=>{
    g.fillStyle="#d9ceae"; g.fillRect(0,0,w,h);
    for(let i=0;i<10;i++) glow(g,Math.random()*w,Math.random()<0.5?Math.random()*20:h-Math.random()*20,20+Math.random()*60,[134,104,56],0.14);
    const phrases=["and the lights went out.","no one was shelving.","the hum stopped.",
      "it reads us back.","quiet, quiet, quiet.","the floor forgot us."];
    const ph=phrases[Math.floor(Math.random()*phrases.length)];
    g.fillStyle="rgba(48,38,26,0.85)"; g.font="italic 17px Georgia"; g.textAlign="center"; g.fillText(ph,w*0.25,58);
    for(const x0 of[32,w/2+30]){
      const L=w/2-62; let y=x0<w/2? 86 : 34, n=0, end=3+Math.random()*6;
      while(y<h-36){
        g.fillStyle="rgba(50,41,29,0.66)"; const first=n===0, last=n>end;
        typeLine(g,x0+(first?14:0),y,last? L*(0.3+Math.random()*0.5) : L-(first?14:0),2.2,4);
        n++; if(last){ n=0; end=3+Math.random()*6; } y+=7.6;
      }
      g.fillStyle="rgba(50,41,29,0.6)"; g.fillRect(x0+L/2-4,h-22,8,2.4);
    }
    /* the leaves go down into the sewing, and the light doesn't */
    const gt=g.createLinearGradient(w/2-46,0,w/2+46,0); gt.addColorStop(0,"rgba(56,42,22,0)"); gt.addColorStop(0.5,"rgba(44,32,16,0.72)"); gt.addColorStop(1,"rgba(56,42,22,0)");
    g.fillStyle=gt; g.fillRect(w/2-46,0,92,h);
  });
  /* non-POT: keep WebGL1 from resampling it blurry */
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearFilter; t.generateMipmaps=false;
  return t;
}
/* temporal decay: a jagged dark crack wandering down a wall, with branches.
   Alpha decal — each call grows a unique one. */
export function makeCrackTexture(){
  const t=makeCanvas(96,224,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    const branch=(x,y,ang,len,wid)=>{
      while(len>0&&y<h&&x>2&&x<w-2){
        const nx=x+Math.sin(ang)*3, ny=y+Math.cos(ang)*3;
        g.strokeStyle=`rgba(22,18,12,${0.5+Math.random()*0.4})`;
        g.lineWidth=wid;
        g.beginPath();g.moveTo(x,y);g.lineTo(nx,ny);g.stroke();
        /* hairline halo */
        g.strokeStyle="rgba(60,54,42,0.18)";g.lineWidth=wid+2;
        g.beginPath();g.moveTo(x,y);g.lineTo(nx,ny);g.stroke();
        x=nx;y=ny;len-=3;
        ang+=(Math.random()-0.5)*0.7;
        ang=ang*0.86;                       // keep falling mostly downward
        if(Math.random()<0.06&&wid>0.8) branch(x,y,ang+(Math.random()<0.5?-0.9:0.9),len*0.45,wid*0.6);
        wid*=0.995;
      }
    };
    branch(w*(0.3+Math.random()*0.4),2,(Math.random()-0.5)*0.6,h*1.2,2.2+Math.random()*1.4);
  });
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearFilter; t.generateMipmaps=false;
  return t;
}
/* short texts and labels, meaninglessly placed — most just say the level's
   name. Stenciled paint, eroded. */
export function makeEndTextTexture(txt="THE END"){
  const t=makeCanvas(512,128,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    g.fillStyle="rgba(28,24,18,0.88)";
    g.font="bold 86px Courier New";g.textAlign="center";g.textBaseline="middle";
    g.fillText(txt,w/2,h/2+4);
    /* erosion: eat random holes out of the paint */
    g.globalCompositeOperation="destination-out";
    for(let i=0;i<260;i++){
      g.fillStyle=`rgba(0,0,0,${0.3+Math.random()*0.7})`;
      g.beginPath();g.arc(Math.random()*w,Math.random()*h,Math.random()*3.2,0,7);g.fill();
    }
    g.globalCompositeOperation="source-over";
  });
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearFilter; t.generateMipmaps=false;
  return t;
}
/* faded posters: aged notices and clippings. Most of the copy now reads
   like real signage for THIS place — rules, warnings, half-useful advice —
   with roughly one line in five still sliding off into the old nonsense. */
const P_HEAD=["DO NOT RUN IN THE STACKS","QUIET HOURS NOW PERMANENT","ELEVATOR OUT OF SERVICE",
  "RETURN ALL ARCHIVE DISKS","REPORT MISSING PATRONS TO THE DESK","STAY LOW DURING OUTAGES",
  "THE LIBRARIAN IS LISTENING","KEEP THE AISLES CLEAR","NO OPEN FLAMES IN THE STACKS",
  "READING TABLES ARE FOR EVERYONE","ALL RETURNS ARE FINAL","THE STACKS CLOSE AT NEVER",
  "LATE FEES ACCRUE INWARD"];
const P_MAST=["THE DAILY STACK","THE CIRCULAR","END TIMES","THE RETURNS DESK","THE QUIET PAGE"];
/* coherent body copy — house rules for a library at the end of everything;
   several double as honest gameplay advice */
const P_SENSE=[
  "Please keep your voice down. Sound carries farther in the stacks than you expect.",
  "Do not run between the aisles. Footsteps disturb the other residents.",
  "If the lights go out, stay where you are and wait. They usually come back.",
  "During a disturbance, crouch beneath the nearest reading table and stay still.",
  "Archive disks are library property. Return every disk to the front terminal.",
  "The elevator is out of service. Maintenance has been notified.",
  "The librarian is large, patient, and listens for footsteps. Do not give it any.",
  "Ladders are provided for reaching the upper shelves. Climb quietly.",
  "Lost patrons should remain calm and stop moving. Staff will come to you.",
  "Food, candles, and open flames are strictly forbidden in the stacks.",
  "Report damaged books to the front desk before leaving.",
  "Power conservation begins at dusk. There are no windows to tell you when.",
  "Do not shelve anything yourself. Leave returns on the carts provided.",
  "The reading room closes when the last patron leaves. No patron has left.",
  "Keep the aisles clear at all times. You may need them in a hurry.",
  "Unattended belongings will be reshelved and never found again.",
  "If you hear more than two footsteps, none of them should be yours.",
  "Section ∅ remains closed for repairs.",
  "Floppy disks found between the books belong to the archive. The archive wants them back.",
  "In the event of total darkness, do not light matches near the shelves.",
  "Overdue materials must be returned in person, during whatever hours remain.",
  "New patrons are asked to register at the front desk. The desk remembers everyone.",
];
const P_SUBJ=["Patrons","Borrowers","The shelves","All visitors","Lost items","The hours",
  "Quiet readers","Overdue persons","The aisles","Returning members","Unattended books"];
const P_VERB=["must remain","will be considered","are reminded to become","may not exceed",
  "should report","have always been","will be shelved as","must not describe",
  "are encouraged to misplace","remain the property of","were never issued"];
const P_OBJ=["the library","their own absence","section ∅","the second silence",
  "whatever is missing","the front desk","themselves","the floor below the floor",
  "unmarked hours","the last page","a quieter shape"];
const P_TAIL=["until further notice.","before closing.","at all times.","without exception.",
  "upon request.","in alphabetical order.","quietly.","as scheduled.","for your safety.","again."];
const pick=a=>a[Math.floor(Math.random()*a.length)];
const nonsense=()=>`${pick(P_SUBJ)} ${pick(P_VERB)} ${pick(P_OBJ)} ${pick(P_TAIL)}`;
/* the 80/20 mix: mostly sensible, one line in five still slips */
const sentence=()=>Math.random()<0.8? pick(P_SENSE) : nonsense();
/* word-wrap a string into lines that fit `maxW` with the current font */
function wrapText(g,txt,maxW){
  const words=txt.split(" "), lines=[]; let line="";
  for(const wd of words){
    const t=line? line+" "+wd : wd;
    if(g.measureText(t).width>maxW&&line){ lines.push(line); line=wd; }
    else line=t;
  }
  if(line) lines.push(line);
  return lines;
}
export function makePosterTexture(){
  const t=makeCanvas(256,344,(g,w,h)=>{
    const tone=204+Math.random()*26|0;
    g.fillStyle=`rgb(${tone-22},${tone-26},${tone-52})`;g.fillRect(0,0,w,h);
    g.strokeStyle="rgba(40,34,22,0.55)";g.lineWidth=5;g.strokeRect(6,6,w-12,h-12);
    const ink="rgba(34,30,20,0.85)", inkSoft="rgba(40,36,26,0.66)";
    const layout=Math.random();
    if(layout<0.42){
      /* ---- official notice: header, ruled line, numbered directives ---- */
      g.fillStyle=ink; g.textAlign="center";
      g.font="bold 19px Courier New";
      const head=wrapText(g,pick(P_HEAD),w-44);
      let y=40;
      for(const ln of head){ g.fillText(ln,w/2,y); y+=22; }
      g.fillRect(24,y-8,w-48,2); y+=18;
      g.textAlign="left"; g.font="11px Courier New"; g.fillStyle=inkSoft;
      const n=3+Math.floor(Math.random()*3);
      for(let i=0;i<n&&y<h-46;i++){
        for(const ln of wrapText(g,`${i+1}. ${sentence()}`,w-52)){
          if(y>h-40) break;
          g.fillText(ln,26,y); y+=14;
        }
        y+=7;
      }
      g.textAlign="center"; g.font="bold 11px Courier New"; g.fillStyle=ink;
      g.fillText("— BY ORDER OF THE DESK —",w/2,h-26);
    } else if(layout<0.62){
      /* ---- missing-patron notice: silhouette, particulars, a plea ---- */
      g.fillStyle=ink; g.textAlign="center";
      g.font="bold 20px Courier New";
      g.fillText("MISSING",w/2,38);
      g.font="bold 12px Courier New";
      g.fillText("HAVE YOU SEEN THIS PATRON?",w/2,56);
      /* head-and-shoulders silhouette in a thin frame */
      const fx=w/2-46, fy=68, fw=92, fh=104;
      g.strokeStyle=ink; g.lineWidth=2; g.strokeRect(fx,fy,fw,fh);
      g.fillStyle="rgba(52,48,38,0.55)"; g.fillRect(fx+2,fy+2,fw-4,fh-4);
      g.fillStyle="rgba(24,22,16,0.9)";
      g.beginPath();g.ellipse(w/2,fy+42,17,21,0,0,7);g.fill();
      g.beginPath();g.ellipse(w/2,fy+fh-6,34,30,0,Math.PI,0);g.fill();
      let y=fy+fh+20;
      g.textAlign="left"; g.font="11px Courier New"; g.fillStyle=inkSoft;
      const lines=[
        `Last seen: section ${"ABCDEFGH"[Math.floor(Math.random()*8)]}, aisle ${1+Math.floor(Math.random()*9)}, reading.`,
        ["Did not check anything out.","Left their belongings at a table.",
         "Was asked to keep their voice down.","Was last heard, not seen."][Math.floor(Math.random()*4)],
        Math.random()<0.8? "If found, do not call out to them. Notify the front desk."
                         : nonsense(),
      ];
      for(const txt of lines){
        for(const ln of wrapText(g,txt,w-52)){
          if(y>h-40) break;
          g.fillText(ln,26,y); y+=14;
        }
        y+=6;
      }
      g.textAlign="center"; g.font="bold 11px Courier New"; g.fillStyle=ink;
      g.fillText("REWARD: ONE QUIET HOUR",w/2,h-26);
    } else {
      /* ---- newspaper clipping: masthead, dateline, headline, columns ---- */
      g.fillStyle=ink; g.textAlign="center";
      g.font="bold 22px Courier New"; g.fillText(pick(P_MAST),w/2,34);
      g.font="9px Courier New"; g.fillStyle=inkSoft;
      g.fillText(`VOL. ∅ · NO. ${1000+Math.floor(Math.random()*9000)} · PRICE: ONE HOUR`,w/2,48);
      g.fillStyle=ink; g.fillRect(20,54,w-40,2);
      g.font="bold 15px Courier New";
      let y=74;
      for(const ln of wrapText(g,pick(P_HEAD),w-44)){ g.fillText(ln,w/2,y); y+=17; }
      y+=8;
      /* two columns of small print */
      g.textAlign="left"; g.font="9px Courier New"; g.fillStyle=inkSoft;
      const colW=(w-56)/2, x1=22, x2=22+colW+12;
      for(const x of[x1,x2]){
        let cy=y;
        while(cy<h-30){
          for(const ln of wrapText(g,sentence(),colW)){
            if(cy>h-30) break;
            g.fillText(ln,x,cy); cy+=11;
          }
          cy+=5;
        }
      }
    }
    /* foxing stains */
    for(let i=0;i<6;i++){
      const x=Math.random()*w,y=Math.random()*h,r=10+Math.random()*28;
      const gr=g.createRadialGradient(x,y,2,x,y,r);
      gr.addColorStop(0,"rgba(110,82,40,0.16)");gr.addColorStop(1,"rgba(110,82,40,0)");
      g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();
    }
    /* torn corner */
    g.globalCompositeOperation="destination-out";
    g.beginPath();g.moveTo(w,0);g.lineTo(w-22-Math.random()*36,0);g.lineTo(w,26+Math.random()*36);g.closePath();g.fill();
    g.globalCompositeOperation="source-over";
  });
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearFilter; t.generateMipmaps=false;
  return t;
}

/* ================= the paintings =================
   Most of what hangs here is OIL PAINTINGS OF EMPTY PLACES: a reading room
   with every lamp lit and nobody at the tables, a corridor of shut doors, a
   drained pool, a stair going down, a field with one pole in it. That is the
   aesthetic of the floor in one sentence — a place built for people with
   none in it — and a wall of them reads as the building remembering itself.
   No jokes: a joke on a wall stops being unsettling the second time you
   read it.
   A painting is made the way one is painted. A subject returns {px, over,
   flow, fine, gain}: `px(x,y)` LIGHTS the place a pixel at a time at half
   size (a real room with real lamps in it, because the light is the subject);
   `over(g)` puts in what stands in that light; then oilPaint lays the whole
   thing down again in BRUSH STROKES — every stroke one colour, taken from
   under its own middle — with bristle relief, varnish and craquelure. `flow`
   picks which way the brush went at a point and must follow the picture: a
   wall is brushed down, a floor across. `size` picks the canvas off the
   sight size; `land` turns it, and every subject composes for both. */
const ART_PX={s:[256,320],m:[384,480],l:[512,640]};
const rgbs=(c,a)=>`rgba(${c[0]|0},${c[1]|0},${c[2]|0},${a})`;
const mix3=(a,b,k)=>[a[0]+(b[0]-a[0])*k,a[1]+(b[1]-a[1])*k,a[2]+(b[2]-a[2])*k];
function poly(g,pts,fill){ g.beginPath(); pts.forEach(([x,y],i)=>i?g.lineTo(x,y):g.moveTo(x,y)); g.closePath(); g.fillStyle=fill; g.fill(); }
function glow(g,x,y,r,c,a){
  const gr=g.createRadialGradient(x,y,0,x,y,r);
  gr.addColorStop(0,rgbs(c,a)); gr.addColorStop(1,rgbs(c,0));
  g.fillStyle=gr; g.fillRect(x-r,y-r,r*2,r*2);
}
/* one-point perspective for the interiors: X across, Y down from the eye,
   Z into the picture */
const persp=(vx,vy,f)=>(X,Y,Z)=>[vx+X*f/Z, vy+Y*f/Z];
/* the brushwork, kept for the life of the tab: 256² tiles of overlapping
   strokes, one a direction. dx,dy lead from a pixel back to the middle of the
   stroke it belongs to; sh is the ridge the bristles left there, lit from the
   upper left. One tile of craquelure over all of them. */
const ST=256;
let BRUSH=null;
function brushes(){
  if(BRUSH) return BRUSH;
  const rnd=seeded(90210), row=new Float32Array(64);
  const tile=ang=>{
    const dx=new Int8Array(ST*ST), dy=new Int8Array(ST*ST), ht=new Float32Array(ST*ST), sh=new Float32Array(ST*ST);
    for(let i=0;i<1200;i++){
      const cx=rnd()*ST, cy=rnd()*ST, a=ang+(rnd()-0.5)*0.55, hl=(9+rnd()*11), hw=2.4+rnd()*2.6;
      const c=Math.cos(a), s=Math.sin(a), ex=Math.abs(c)*hl+Math.abs(s)*hw, ey=Math.abs(s)*hl+Math.abs(c)*hw, lay=rnd()*0.5;
      for(let k=0;k<16;k++) row[k]=rnd();
      for(let y=Math.ceil(cy-ey);y<=cy+ey;y++)for(let x=Math.ceil(cx-ex);x<=cx+ex;x++){
        const u=(x-cx)*c+(y-cy)*s, v=(y-cy)*c-(x-cx)*s, b=row[((v+hw)*1.6)&15];
        if(Math.abs(v)>hw||Math.abs(u)>hl*(0.72+0.28*b)) continue;
        const j=((y&255)<<8)|(x&255);
        dx[j]=Math.round(cx-x); dy[j]=Math.round(cy-y);
        ht[j]=lay+b*0.5+(Math.abs(v)>hw-1.1?0.45:0)+(u>hl*0.6?0.3:0);
      }
    }
    return {dx,dy,ht,sh};
  };
  /* two directions are laid and the other two are those turned over: laying is the dear part */
  const turn=(T,at,sx,swap)=>{
    const o={dx:new Int8Array(ST*ST),dy:new Int8Array(ST*ST),ht:new Float32Array(ST*ST),sh:new Float32Array(ST*ST)};
    for(let y=0,j=0;y<ST;y++)for(let x=0;x<ST;x++,j++){ const k=at(x,y); o.dx[j]=sx*(swap?T.dy:T.dx)[k]; o.dy[j]=(swap?T.dx:T.dy)[k]; o.ht[j]=T.ht[k]; }
    return o;
  };
  const flat=tile(0), slant=tile(0.62);
  const dir=[flat,turn(flat,(x,y)=>(x<<8)|y,1,true),slant,turn(slant,(x,y)=>(y<<8)|(255-x),-1,false)];
  for(const T of dir) for(let y=0;y<ST;y++)for(let x=0;x<ST;x++)
    T.sh[(y<<8)|x]=T.ht[(y<<8)|x]-T.ht[(((y-1)&255)<<8)|((x-1)&255)];
  /* craquelure: a net of short kinked splits, never a long line */
  const crack=new Float32Array(ST*ST).fill(1);
  for(let i=0;i<110;i++){
    let x=rnd()*ST, y=rnd()*ST, a=rnd()*7;
    for(let s=0,n=14+rnd()*26;s<n;s++){ if(rnd()<0.16) a+=(rnd()-0.5)*2.4; x+=Math.cos(a); y+=Math.sin(a);
      crack[((y&255)<<8)|(x&255)]=0.84+rnd()*0.10; }
  }
  return BRUSH={dir,crack};
}
/* a little value noise for skies, water and plaster */
const NOI=(()=>{ const r=seeded(4177), a=new Float32Array(4096); for(let i=0;i<4096;i++) a[i]=r(); return a; })();
function vn(x,y){
  const xi=Math.floor(x), yi=Math.floor(y); let u=x-xi, v=y-yi; u=u*u*(3-2*u); v=v*v*(3-2*v);
  const a=(yi&63)<<6, b=((yi+1)&63)<<6, p=xi&63, q=(xi+1)&63;
  const t=NOI[a|p]+(NOI[a|q]-NOI[a|p])*u, w=NOI[b|p]+(NOI[b|q]-NOI[b|p])*u;
  return t+(w-t)*v;
}
const vn3=(x,y)=>vn(x,y)*0.57+vn(x*2.1+9,y*2.1+4)*0.29+vn(x*4.3+3,y*4.3+17)*0.14;
const PX=[0,0,0];                     // the colour px() leaves behind
const HIT=[0,0,0,0];                  // what a ray into a room meets: x, y, z, and 0 floor · 1 ceiling · 2 left · 3 right · 4 the end
function box(dx,dy,L,R,E,C,Z){
  let t=Z, s=4;
  if(dy>0){ const k=E/dy; if(k<t){ t=k; s=0; } } else if(dy<0){ const k=-C/dy; if(k<t){ t=k; s=1; } }
  if(dx<0){ const k=-L/dx; if(k<t){ t=k; s=2; } } else if(dx>0){ const k=R/dx; if(k<t){ t=k; s=3; } }
  HIT[0]=dx*t; HIT[1]=dy*t; HIT[2]=t; HIT[3]=s;
}
const put3=(r,g,b)=>{ PX[0]=r; PX[1]=g; PX[2]=b; };

let EASEL=null;                       // the smaller underpainting, read back on the CPU and used by every picture
function oilPaint(out,w,h,make){
  const B=brushes(), q0=Math.min(w,h), scale=q0>400?0.38:q0>300?0.44:0.5, W=w*scale|0, H=h*scale|0, crack=B.crack;
  if(!EASEL) EASEL=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
  EASEL.canvas.width=W; EASEL.canvas.height=H;
  const P=make(W,H), under=EASEL.createImageData(W,H), U=under.data;
  for(let y=0,i=0;y<H;y++)for(let x=0;x<W;x++,i+=4){ P.px(x,y); U[i]=PX[0]; U[i+1]=PX[1]; U[i+2]=PX[2]; U[i+3]=255; }
  EASEL.putImageData(under,0,0);
  if(P.over) P.over(EASEL);
  const S=P.over? EASEL.getImageData(0,0,W,H).data : U, im=out.createImageData(w,h), O=im.data;
  const drawn=new Uint8Array(W*H);
  if(S!==U) for(let p=0,i=0;p<drawn.length;p++,i+=4) if(S[i]!==U[i]||S[i+1]!==U[i+1]) drawn[p]=1;
  const k=512/Math.min(w,h), fine=P.fine/k*scale, gain=P.gain||1, flow=P.flow;
  const ox=Math.random()*ST|0, oy=Math.random()*ST|0;
  for(let y=0,i=0;y<h;y++){
    const v=y/h, ky=((y*k+oy)&255)<<8, cy=((y+ox)&255)<<8, ev=(v-0.5)*(v-0.5), row=(y*scale|0)*W;
    let dx=null, dy=null, sh=null;
    for(let x=0;x<w;x++,i+=4){
      const u=x/w, j=ky|((x*k+ox)&255); if(!(x&7)) ({dx,dy,sh}=B.dir[flow(u,v)]);
      const t=sh[j]; let sx=(x*scale+dx[j]*fine)|0, sy=(y*scale+dy[j]*fine)|0;
      sx=sx<0?0:sx>=W?W-1:sx; sy=sy<0?0:sy>=H?H-1:sy;
      let q=sy*W+sx; const own=row+(x*scale|0);
      /* what over() drew is drawn with the point of the brush: no stroke of
         the ground crosses it and none of its own strays */
      if(drawn[own]|drawn[q]) q=own;
      q*=4;
      const r=S[q], g=S[q+1], b=S[q+2], lum=(r+g+b)/765;
      /* paint stands up in the lights and is rubbed thin in the darks */
      const e=ev+(u-0.5)*(u-0.5), m=gain*(1+t*(0.09+0.17*lum))*(e>0.12?1-(e-0.12)*0.95:1)*crack[cy|((x+oy)&255)];
      const a=t*3;
      O[i]=r*m+a; O[i+1]=g*m*0.965+a; O[i+2]=b*m*0.86+a; O[i+3]=255;
    }
  }
  out.putImageData(im,0,0);
}

/* the long room, every lamp lit, dusk in the windows, one chair pulled out */
function paintReadingRoom(w,h){
  const s=Math.min(w,h), vx=w*(0.40+Math.random()*0.08), vy=h*0.42, f=s*0.84, P=persp(vx,vy,f);
  const L=4.4, R=5.4, E=1.75, C=4.4, Z=27, rows=[-2.0,2.7], lz=[]; for(let i=0;i<6;i++) lz.push(4.2+i*3.7);
  const LY=E-1.12, out=Math.random()<0.5?1:2;
  return {fine:0.30, flow:(u,v)=>v>0.62?0:v<0.2?0:1,
    px(x,y){
      box((x-vx)/f,(y-vy)/f,L,R,E,C,Z);
      const [X,Y,D,q]=HIT; let r=24,g=20,b=20, em=0;
      if(q===0){ const n=vn(X*3,D*1.4); r=92+n*22; g=66+n*16; b=48; const e=Math.abs(X-0.35); if(e<0.75){ r=66+n*14; g=38; b=40; if(e>0.62&&e<0.68){ r=120; g=88; b=52; } } }
      else if(q===1){ const bm=((D+0.4)%3.7)<0.5; r=bm?46:74; g=bm?34:60; b=bm?24:44; }
      else if(q===4){ r=92; g=74; b=52; if(Math.abs(X-0.5)<1.5&&Y>-3.4+0.35*Math.abs(X-0.5)&&Y<0.4){ em=1; r=92; g=116; b=150; if(Math.abs(X-0.5)<0.07||((Y+4)%0.9)<0.09) em=0; } }
      else if(q===2&&Y<0.2&&Y>-3.7+0.5*Math.pow(Math.abs(((D+0.6)%3.7)-1.85),2)&&Math.abs(((D+0.6)%3.7)-1.85)<1.05){
        /* the tall windows: the last blue of the day, behind glazing bars */
        const m=((D+0.6)%3.7)-1.85; em=1; const k=0.55+0.45*(Y+3.7)/4; r=74*k+30; g=104*k+22; b=150*k+14;
        if(Math.abs(m)<0.06||((Y+4)%0.78)<0.08){ em=0; r=34; g=26; b=20; }
      }
      else {
        const by=(Y+C)%0.46, z=Math.floor(D*7+Math.floor((Y+C)/0.46)*13);
        if(Y<E-0.3&&by>0.07&&(D%3.7)>0.25){ const c=NOI[z&4095]; r=70+c*84; g=44+c*46; b=34+c*28; if(by<0.12+c*0.1){ r*=0.3; g*=0.3; b*=0.3; } }
        else { r=112; g=76; b=44; }
      }
      if(em){ put3(r,g,b); return; }
      let lit=0.05; const dusk= q===0||q===3 ? 0.16*Math.exp(-(X+L)*0.16) : 0.05;
      for(let i=0;i<6;i++){ const dz=D-lz[i]; if(dz>6||dz<-6) continue;
        for(let c=0;c<2;c++){ const dx=X-rows[c], dy=Y-LY, d2=dx*dx+dy*dy+dz*dz; let I=1/(0.45+d2);
          if(q===1) I*=0.35; else if(Y<LY) I*=0.6; else if(q===0) I*=0.8+0.5*(d2>1.6?1:0); lit+=I; } }
      put3(r*(lit*2.0+dusk*0.6),g*(lit*1.55+dusk*0.9),b*(lit*0.95+dusk*1.7));
    },
    over(g){
      for(let i=5;i>=0;i--) for(let c=0;c<2;c++){
        const X=rows[c], z=lz[i], tY=E-0.76, k=f/z;
        const side=c?-1:1;                      // the aisle side of each table
        /* chairs, pushed in — all but one */
        for(const cz of[-0.75,0.75]){ const po=(i===out&&c===1&&cz<0)? 0.62 : 0.12, cx=X+side*(1.0+po), z2=z+cz;
          poly(g,[P(cx,E-0.98,z2-0.2),P(cx,E-0.98,z2+0.2),P(cx,E-0.42,z2+0.2),P(cx,E-0.42,z2-0.2)],"rgba(38,22,12,0.95)");
          g.fillStyle="rgba(26,15,9,0.95)"; for(const l of[0,0.36]) for(const e of[-0.19,0.19]){ const[a,b]=P(cx-side*l,E-0.46,z2+e),[,d]=P(cx-side*l,E,z2+e); g.fillRect(a-k*0.02,b,k*0.04,d-b); } }
        const [ax,ay]=P(X-1,E,z-0.95),[bx]=P(X+1,E,z-0.95),[,cy]=P(0,tY,z-0.95);
        g.fillStyle="rgba(8,5,4,0.55)"; g.beginPath(); g.ellipse((ax+bx)/2,ay-k*0.1,(bx-ax)*0.55,k*0.22,0,0,7); g.fill();
        poly(g,[P(X-1,tY,z-0.95),P(X+1,tY,z-0.95),P(X+1,tY,z+0.95),P(X-1,tY,z+0.95)],"rgb(122,74,36)");
        g.fillStyle="rgb(36,21,12)"; g.fillRect(ax,cy,bx-ax,k*0.12);
        for(const lx of[ax,bx-k*0.1]) g.fillRect(lx,cy,k*0.1,ay-cy);
        const [lx,ly]=P(X,tY-0.40,z), rr=k*0.24;
        g.save(); g.globalCompositeOperation="lighter";
        g.beginPath(); [P(X-1,tY,z-0.95),P(X+1,tY,z-0.95),P(X+1,tY,z+0.95),P(X-1,tY,z+0.95)].forEach(([a,b],n)=>n?g.lineTo(a,b):g.moveTo(a,b)); g.clip();
        glow(g,lx,ly+k*0.42,k*1.05,[255,190,96],0.95); g.restore();
        g.fillStyle="rgb(150,110,48)"; g.fillRect(lx-k*0.015,ly,k*0.03,k*0.4);
        g.save(); g.globalCompositeOperation="lighter"; glow(g,lx,ly+rr*0.3,rr*3.6,[255,176,84],0.30); g.restore();
        g.fillStyle="rgb(255,240,190)"; g.fillRect(lx-rr*0.8,ly+rr*0.18,rr*1.6,Math.max(1,rr*0.22));
        g.fillStyle="rgb(28,104,64)"; g.beginPath(); g.ellipse(lx,ly+rr*0.22,rr,rr*0.62,0,Math.PI,0); g.fill();
        g.fillStyle="rgba(150,232,170,0.8)"; g.fillRect(lx-rr*0.5,ly-rr*0.25,rr*0.7,Math.max(1,rr*0.10));
      }
    }};
}
/* a hotel corridor with no hotel: the near lights out, the far ones on */
function paintCorridor(w,h){
  const s=Math.min(w,h), vx=w*(0.44+Math.random()*0.12), vy=h*0.46, f=s*0.78, P=persp(vx,vy,f);
  const L=1.25, R=1.25, E=1.55, C=1.15, Z=34, z0=2.2+Math.random(), dead=[1,0,1,1,0,1,1,1,1], ajar=Math.random()<0.5?1:2;
  return {fine:0.32, flow:(u,v)=>{ const a=Math.abs(u-vx/w)*w, b=Math.abs(v-vy/h)*h; return b>a*1.05?0:1; },
    px(x,y){
      box((x-vx)/f,(y-vy)/f,L,R,E,C,Z);
      const [X,Y,D,q]=HIT; let r,g,b, wall=false;
      const pk=(D-1.4)/4, pi=Math.floor(pk), pf=(pk-pi)*4;
      if(q===1){ if(Math.abs(X)<0.42&&pf<1.3&&pi>=0){ if(dead[pi]){ const e=Math.abs(X)>0.37?0.7:1; put3(255*e,248*e,214*e); return; } r=112; g=106; b=84; } else { r=150; g=142; b=112; if((D%0.62)<0.03||Math.abs(Math.abs(X)-0.6)<0.012){ r=96; g=90; b=68; } } }
      else if(q===0){ const n=vn(X*5,D*2); const e=Math.abs(X)>0.95; r=(e?84:122)+n*22; g=(e?56:54)+n*12; b=e?38:42; if(Math.abs(Math.abs(X)-0.84)<0.025){ r=170; g=122; b=66; } }
      else if(q===4){ r=150; g=124; b=70; if(Math.abs(X)<0.5&&Y>E-2.05){ r=70; g=44; b=24; if(Y>E-0.07){ put3(255,238,180); return; } } }
      else { wall=true; r=198; g=172; b=96; const st=(D*2.6)%1; if(st<0.5){ r=178; g=150; b=82; }
        const dz=(D-z0+44)%4.4, dn=Math.floor((D-z0+44)/4.4)-10;
        if(Y>E-2.16&&dz<1.16){ r=96; g=66; b=36;
          if(dz>0.09&&dz<1.07&&Y>E-2.06){ r=118; g=66; b=34;
            const pn=dz>0.24&&dz<0.92&&((Y>E-1.85&&Y<E-1.15)||(Y>E-0.95&&Y<E-0.25)); if(pn){ r=102; g=56; b=28; }
            if(q===3&&dn===ajar&&dz>0.86){ put3(255,214,130); return; } } }
        else if(Y>E-0.2){ r=74; g=50; b=28; } else if(Y>E-0.86&&Y<E-0.80){ r=120; g=88; b=48; } }
      let lit=0.035; for(let i=0;i<9;i++){ if(!dead[i]) continue; const dz=D-(2.05+i*4); if(dz>9||dz<-9) continue; const dy=Y+C, d2=X*X*0.8+dy*dy+dz*dz;
        lit+=(wall?1.0+dy*0.3:q===0?2.1:0.5)/(0.7+d2); }
      if(wall&&Y<-C+0.10) lit*=0.6; if(q===0&&Math.abs(X)>1.12) lit*=0.5;
      const k=Math.min(1.35,lit*0.98), hz=Math.min(1,D/60);
      put3(r*k+(255-r*k)*hz*0.35,g*k*0.98+(236-g*k)*hz*0.34,b*k*0.86+(170-b*k)*hz*0.32);
    },
    over(g){ g.fillStyle="rgb(236,196,104)";
      for(let n=0;n<4;n++) for(const sd of[-1,1]){ const z=z0+n*4.4+(sd<0?0.96:0.2); if(z<1.5) continue; const[a,b]=P(sd*1.21,E-1.0,z); const k=Math.max(1,f/z*0.035); g.fillRect(a-k/2,b,k,k); } }};
}
/* a drained pool in the afternoon: the windows lie down across the tiles */
function paintPool(w,h){
  const s=Math.min(w,h), vx=w*(0.52+Math.random()*0.12), vy=h*0.30, f=s*0.80, P=persp(vx,vy,f);
  const L=5.6, R=5.0, E=1.75, C=4.6, Z=25, x0=-2.7, x1=2.6, z0=3.4, z1=20, dp=2.0;
  const pit=E+dp;
  /* where the ray back to the sun leaves through the left-hand wall */
  const sun=(X,Y,D)=>{ const t=(X+L), yy=Y-t*0.60, zz=D-t*0.42, m=((zz+0.5)%3.4); return yy<-0.7&&yy>-3.9&&m>0.55&&m<2.95&&zz>0&&((m-0.55)%0.8)>0.07&&((yy+4)%1.06)>0.07; };
  const grid=(a,b,D,c)=>{ const q=c*0.5+D*0.0065; return (D<15&&((a%c)+c)%c<q-c*0.42+0.012)||(D<15&&((b%c)+c)%c<q-c*0.42+0.012); };
  return {fine:0.26, flow:(u,v)=>v<0.34?1:v>0.5?0:0,
    px(x,y){
      const dx=(x-vx)/f, dy=(y-vy)/f; box(dx,dy,L,R,E,C,Z);
      let [X,Y,D,q]=HIT, r=206,g=214,b=200, lit=0.42, tl=false;
      if(q===0&&X>x0&&X<x1&&D>z0&&D<z1){
        /* over the edge: the basin, which gets deeper as it goes */
        let t=pit/dy, k=5; const tx=dx<0? x0/dx : dx>0? x1/dx : 1e9, tz=z1; if(tx<t){ t=tx; k=dx<0?6:7; } if(tz<t){ t=tz; k=8; }
        X=dx*t; Y=dy*t; D=t; r=112; g=172; b=172; lit=k===5?0.50:k===6?0.24:k===7?0.46:0.38; lit*=1-0.22*(Y-E)/dp;
        if(Y-E<0.16&&k!==5){ r=60; g=92; b=128; }
        if(k===5&&Math.abs(((X-x0)%1.766)-0.883)<0.09&&D<z1-1.4){ r=30; g=54; b=92; }
        tl=k===5? grid(X,D,D,0.42) : k===8? grid(X,Y,D,0.42) : grid(D,Y,D,0.42);
        /* what never drained */
        if(k===5&&D>13.4+vn(X*0.9,3)*2.4+vn(X*2.6,7)){ const e=1-Math.min(1,(D-13)/7); put3(96+e*70,140+e*60,140+e*46); return; }
      } else if(q===0){ tl=grid(X,D,D,0.5); if((X>x0-0.34&&X<x1+0.34&&D>z0-0.34&&D<z1+0.34)){ r=232; g=232; b=214; } }
      else if(q===2){ const m=((D+0.5)%3.4); r=176; g=184; b=172; lit=0.36; if(Y<-0.7&&Y>-3.9&&m>0.55&&m<2.95){ if(((m-0.55)%0.8)>0.07&&((Y+4)%1.06)>0.07){ put3(255,250,226); return; } r=90; g=98; b=94; } }
      else if(q===1){ r=164; g=166; b=150; lit=0.34; if((D%2.2)<0.3){ r=116; g=118; b=106; } }
      else { r=198; g=204; b=186; lit=q===3?0.44:0.40; if(Y>0.55){ r=88; g=140; b=140; tl=grid(q===3?D:X,Y,D,0.42); }
        if(q===4&&Math.abs(X-3.7)<0.55&&Y>E-2.1){ r=20; g=26; b=28; } }
      const S=sun(X,Y,D)&&q!==2;
      if(tl){ r*=0.80; g*=0.84; b*=0.84; }
      if(S){ put3(r*1.16,g*1.06,b*0.84); return; }
      const n=0.94+vn(X*0.7+D*0.3,Y*0.9+D*0.4)*0.14;
      put3(r*lit*n*0.92,g*lit*n*1.02,b*lit*n*1.10);
    },
    over(g){ const z=7.2, k=f/z, S=[[-0.24],[0.24]];
      g.lineWidth=Math.max(1,k*0.055); g.strokeStyle="rgb(236,236,222)";
      for(const[d]of S){ const a=P(x1+0.42,E-0.02,z+d),b=P(x1+0.34,E-0.95,z+d),c=P(x1-0.12,E-0.95,z+d),e=P(x1-0.14,E+dp*0.72,z+d);
        g.beginPath(); g.moveTo(...a); g.quadraticCurveTo(b[0],b[1],(b[0]+c[0])/2,b[1]); g.quadraticCurveTo(c[0],c[1],c[0],c[1]+k*0.3); g.lineTo(...e); g.stroke(); }
      for(let i=0;i<4;i++){ const a=P(x1-0.14,E+0.2+i*0.32,z-0.24),b=P(x1-0.14,E+0.2+i*0.32,z+0.24); g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); } }};
}
/* the last of the light, and one lamp somebody still pays for */
function paintField(w,h){
  const hy=h*(0.60+Math.random()*0.06), s=Math.min(w,h), px=w*(0.62+Math.random()*0.14), top=hy-h*0.40, bx=px-s*0.075, by=top+h*0.055, foot=hy+h*0.09;
  const sx=w*(0.18+Math.random()*0.14), o=Math.random()*50;
  return {fine:0.40, flow:(u,v)=>v<hy/h?0:(u<0.5?3:2),
    px(x,y){
      if(y<hy){ const t=y/hy, d=Math.hypot((x-sx)/w*1.1,(y-hy)/h*2.1), g0=Math.exp(-d*3.4);
        const n=vn3(x/w*3+o,t*t*9+o), c=Math.max(0,Math.min(1,(n-0.46)*4.2))*(0.35+0.65*t);
        let r=34+t*92+g0*170, g=46+t*70+g0*92, b=66+t*44+g0*10;
        const lit=Math.max(0,Math.min(1,(vn3(x/w*3+o,t*t*9+o+0.35)-0.46)*4.2));
        /* the bellies of the clouds catch it; their backs are the night */
        const e=Math.max(0,c-lit*0.8); r=r*(1-c*0.52)+e*(150+g0*120); g=g*(1-c*0.50)+e*(66+g0*70); b=b*(1-c*0.36)+e*34;
        const tl=hy-(1.5+vn(x/w*22+o,1)*5+vn(x/w*70,2)*2)*h/256; if(y>tl){ r=26; g=26; b=30; }
        put3(r,g,b); return; }
      const t=(y-hy)/(h-hy), D=1/(t+0.05), X=(x-w*0.45)*D/w, rut=Math.min(Math.abs(X-0.35),Math.abs(X+0.55));
      const n=vn(X*7+o,D*5)*0.6+vn(x*0.35,y*0.5)*0.4; let r=50+n*46-t*14, g=48+n*38-t*8, b=34+n*14;
      if(rut<0.10){ r=96+n*26; g=82+n*22; b=70; }
      const lx=(x-bx)/s, ly=(y-foot)/s*3.2, I=Math.exp(-(lx*lx+ly*ly)*26); r*=0.72+I*2.2; g*=0.72+I*1.7; b*=0.75+I*1.0;
      const gl=Math.exp(-Math.abs(x-sx)/w*4)*(1-t)*0.6; put3(r*(1+gl),g*(1+gl*0.5),b);
    },
    over(g){ const k=s/256;
      g.strokeStyle="rgb(20,17,16)"; g.lineCap="round"; g.lineWidth=3.6*k; g.beginPath(); g.moveTo(px,foot); g.lineTo(px+k,top); g.stroke();
      g.lineWidth=2.4*k; g.beginPath(); g.moveTo(px-14*k,top+9*k); g.lineTo(px+15*k,top+8*k); g.stroke();
      g.beginPath(); g.moveTo(px,by-3*k); g.quadraticCurveTo(px-10*k,by-9*k,bx,by-2*k); g.stroke();
      g.lineWidth=Math.max(0.6,0.8*k);
      for(const d of[-13,14]){ g.beginPath(); g.moveTo(px+d*k,top+8*k); g.quadraticCurveTo(px-w*0.35,top+34*k,-4,top+(d>0?-6:2)*k); g.stroke(); g.beginPath(); g.moveTo(px+d*k,top+8*k); g.quadraticCurveTo(px+w*0.25,top+38*k,w+4,top+30*k); g.stroke(); }
      g.globalCompositeOperation="lighter"; glow(g,bx,by,s*0.20,[255,186,96],0.55); glow(g,bx,by,s*0.06,[255,226,160],0.9); g.globalCompositeOperation="source-over";
      g.fillStyle="rgb(255,246,214)"; g.beginPath(); g.arc(bx,by,2.3*k,0,7); g.fill(); }};
}
/* leaning over the rail of a square stair. It goes on down, and there is a
   colour at the bottom */
function paintStairwell(w,h){
  const s=Math.min(w,h), vx=w*(0.47+Math.random()*0.10), vy=h*(0.50+Math.random()*0.05), f=s*0.78, tw=Math.random()<0.5?1:-1, ph=Math.random();
  const RI=0.50, D0=1.32, FH=0.86;
  return {fine:0.26, gain:1.1, flow:(u,v)=>Math.abs((u-vx/w)*w)>Math.abs((v-vy/h)*h)?1:0,
    px(x,y){
      const a=(x-vx)/f, b=(y-vy)/f, A=Math.abs(a), B=Math.abs(b), q=Math.max(A,B)||1e-4;
      /* once round the well: 0–4, a side at a time */
      let p= A>=B? (a>0? 0.5+b/A*0.5 : 2.5-b/A*0.5) : (b>0? 1.5-a/B*0.5 : 3.5+a/B*0.5);
      if(tw<0) p=4-p;
      const th=((p/4+ph)%1); let D=0, r=0, k=0, wall=false;
      for(;k<15;k++){ D=D0+(k+th)*FH; r=q*D; if(r>=1){ D=1/q; r=1; wall=true; break; } if(r>RI) break; }
      const dep=Math.exp(-(D-D0)*0.33), blue=1-Math.exp(-Math.max(0,D-D0-1.2)*0.24);
      if(k>=15){ const c=Math.max(0,1-q/0.055); put3(70+c*130,158+c*80,206+c*49); return; }
      let R,G,Bl;
      if(wall){ const n=vn(p*9,D*5)*0.2; R=170*(0.9+n); G=150*(0.9+n); Bl=112*(0.9+n); const u=(D-D0)/FH-(th); const run=((u%1)+1)%1; if(run<0.17){ R=96; G=62; Bl=38; } if(run<0.03){ R=30; G=20; Bl=14; } }
      else {
        const side=p%1, land=side<0.24||side>0.76, st=(side*13)%1, e=(r-RI)/(1-RI);
        R=182; G=166; Bl=134; if(!land){ const v=0.50+0.50*st; R*=v; G*=v; Bl*=v; if(st<0.13){ R*=0.35; G*=0.35; Bl*=0.35; } }
        if(e>0.24&&e<0.78){ R=R*0.56+14; G=G*0.40+8; Bl=Bl*0.36+8; }
        if(e<0.075){ R=150; G=84; Bl=38; if(e>0.05){ R=26; G=16; Bl=10; } } else if(e<0.15){ R*=0.42; G*=0.42; Bl*=0.45; }
        if(e>0.94){ R*=0.55; G*=0.55; Bl*=0.55; }
      }
      const hot=0.62+0.38*Math.max(-1,Math.min(1,(a*0.8-b)*1.6)), l=dep*hot*1.25;
      put3(R*l+30*blue,G*l*0.95+96*blue*(wall?0.6:0.95)*(R+60)/240,Bl*l*0.86+150*blue*(R+70)/240);
    }};
}
/* one yellow room after another, and at the end of them a dark one */
function paintDoorway(w,h){
  const s=Math.min(w,h), vx=w*(0.50+Math.random()*0.10), vy=h*0.50, f=s*0.92, C=1.25, E=1.5, dh=2.08;
  const zs=[3.1,6.3,9.6,13], off=[-0.35,0.22,-0.12,0.02], half=[0.62,0.55,0.55,0.55], on=[0.85,2.0,0.75,0.05,0];
  return {fine:0.30, flow:(u,v)=>v>0.80?0:v<0.09?0:1,
    px(x,y){
      const dx=(x-vx)/f, dy=(y-vy)/f; let rm=0, D=0, X=0, Y=0, q=4, jamb=0;
      for(;rm<4;rm++){
        const z=zs[rm]; box(dx,dy,1.95+rm*0.1,2.1,E,C,z); X=HIT[0]; Y=HIT[1]; D=HIT[2]; q=HIT[3];
        if(q!==4) break;
        const e=Math.abs(X-off[rm])-half[rm], t=E-dh-Y;
        if(e<0&&t<0) continue;
        if(e<0.10&&t<0.10) jamb=1; break;
      }
      if(rm===4){ put3(9,8,8); return; }
      const z0=rm?zs[rm-1]:0, zc=(z0+zs[rm])/2+(rm?0:0.5); let r=214,g=186,b=92, l;
      if(q===4||q===2||q===3){ const t=(q===4?X+9:D+4)*2.3; if((t%1)<0.5){ r=192; g=160; b=74; } if((t%0.5)<0.035){ r=170; g=128; b=60; }
        if(jamb){ r=228; g=212; b=162; } else if(Y>E-0.17){ r=112; g=84; b=44; } }
      else if(q===0){ const n=vn(X*6,D*6); r=118+n*26; g=94+n*20; b=52+n*8; }
      else { r=206; g=196; b=150; if(Math.abs(X)<0.5&&Math.abs(D-zc)<0.42){ const o=on[rm]; if(o>0.1){ const p=Math.min(1,0.72+o*0.25); put3(255*p,249*p,214*p); return; } r=70; g=64; b=46; } }
      const dy2=Y+C, dz=D-zc, d2=X*X+dy2*dy2+dz*dz, I=on[rm];
      l=I*(q===0?2.0:q===1?0.55:1.15+0.35*dy2)/(0.8+d2*0.42);
      /* light falls through a doorway onto the floor of the next room */
      if(q===0&&rm<3&&zs[rm]-D<1.5&&Math.abs(X-off[rm])<half[rm]+(zs[rm]-D)*0.25) l+=on[rm+1]*0.55*(1-(zs[rm]-D)/1.5);
      if(q===4&&!jamb&&Y<-C+0.12) l*=0.7; if(q!==4&&zs[rm]-D<0.25) l*=0.8;
      l=Math.min(1.25,l+0.035); put3(r*l,g*l*0.98,b*l*0.88);
    }};
}
/* an empty chair, and the sun from a window you can't see */
function paintChair(w,h){
  const s=Math.min(w,h), vx=w*0.42, vy=h*0.44, f=s*1.05, P=persp(vx,vy,f), E=1.45, C=1.35, Z=4.3, L=1.9+(w>h?0.6:0), R=2.4+(w>h?0.6:0);
  const cx=0.40+Math.random()*0.18, cz=3.35, o=Math.random()*40;
  /* back along the light to the window's own plane */
  const pane=(X,Y,D)=>{ const t=X+2.6, yy=Y-t*0.80, zz=D-t*0.84, m=zz-1.75, n=yy+2.45; return m>0&&m<1.35&&n>0&&n<1.75&&Math.abs(m-0.675)>0.03&&(n%0.585)>0.045; };
  return {fine:0.30, flow:(u,v)=>v>(vy+E/Z*f)/h?0:1,
    px(x,y){
      box((x-vx)/f,(y-vy)/f,L,R,E,C,Z); const [X,Y,D,q]=HIT;
      let r=142,g=150,b=138,l;
      if(q===4||q>1){ const n=vn3(X*1.3+o,Y*1.3)*0.5+0.75; r*=n; g*=n; b*=n; if(Y>E-0.24){ r=172; g=168; b=150; if(Y<E-0.215||Y>E-0.03){ r*=0.45; g*=0.45; b*=0.45; } } }
      else if(q===0){ const bd=((X+9)*4.2), n=NOI[(bd|0)*7&4095]; r=112+n*36+vn(X*30,D*2)*18; g=74+n*24+vn(X*30,D*2)*12; b=46+n*12; if((bd%1)<0.05){ r*=0.4; g*=0.4; b*=0.4; } }
      else { r=150; g=148; b=134; }
      l=0.36+0.26*Math.max(0,1-(X+L)/4)+(q===0?0.03:0); if(q===2) l*=0.5; if(q===4&&Y<-C+0.3) l*=0.8;
      if(pane(X,Y,D)){ const e=q===2?0:1; put3(r*(l+e*0.98)*1.10,g*(l+e*0.86),b*(l+e*0.56)); return; }
      put3(r*l*0.94,g*l,b*l*1.08);
    },
    over(g){
      const k=f/cz, dk="rgb(48,28,16)", md="rgb(92,54,28)", hi="rgb(214,150,84)";
      const leg=(x0,y0,z0,x1,y1,z1,wd,c)=>{ const a=P(x0,y0,z0),b=P(x1,y1,z1); g.strokeStyle=c; g.lineWidth=k*wd; g.lineCap="round"; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); };
      const sY=E-0.46, H=0.21, F=0.21;
      /* its shadow, thrown the way the window throws everything */
      g.save(); g.globalAlpha=0.62; const sh=(x,y,z)=>{ const t=(E-y)/0.80; return P(x+t,E,Math.min(Z,z+t*0.84)); }, Q=(a,b,wd)=>{ g.strokeStyle="rgb(20,13,10)"; g.lineWidth=k*wd; g.lineCap="butt"; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); };
      poly(g,[sh(cx-H,sY,cz-F),sh(cx+H,sY,cz-F),sh(cx+H,sY,cz+F),sh(cx-H,sY,cz+F)],"rgb(20,13,10)");
      for(const a of[-H,H]) for(const b of[-F,F]) Q(P(cx+a,E,cz+b),sh(cx+a,sY,cz+b),0.035);
      g.restore();
      for(const a of[-H,H]) leg(cx+a,sY,cz+F,cx+a*1.08,E,cz+F*1.05,0.034,dk);
      for(const a of[-H,H]) leg(cx+a,sY,cz+F,cx+a*0.94,sY-0.54,cz+F+0.10,0.040,a<0?hi:md);
      for(const[y,t,c]of[[0.50,0.085,hi],[0.33,0.045,md],[0.18,0.045,md]]) leg(cx-H*0.92,sY-y,cz+F+0.08,cx+H*0.92,sY-y,cz+F+0.08,t,c);
      poly(g,[P(cx-H-0.02,sY,cz-F),P(cx+H+0.02,sY,cz-F),P(cx+H,sY,cz+F),P(cx-H,sY,cz+F)],"rgb(206,164,96)");
      poly(g,[P(cx-H-0.02,sY,cz-F),P(cx+H+0.02,sY,cz-F),P(cx+H+0.02,sY+0.045,cz-F),P(cx-H-0.02,sY+0.045,cz-F)],md);
      for(const a of[-H,H]) leg(cx+a,sY+0.05,cz-F,cx+a*1.04,E,cz-F*1.05,0.040,a<0?hi:dk);
      leg(cx-H,E-0.18,cz-F,cx+H,E-0.18,cz-F,0.022,md);
      leg(cx-H*0.95,sY+0.02,cz-F,cx+H*0.95,sY+0.02,cz-F,0.012,hi);
    }};
}
/* a donor portrait: the coat is finished and the face was left */
function paintPortrait(w,h){
  const s=Math.min(w,h), cx=w*(0.50+(Math.random()-0.5)*0.06), k=Math.min(w/0.8,h)/92, y0=h*0.5-46*k, o=Math.random()*40;
  const hx=cx, hy=y0+32*k, rx=9.4*k, ry=13.4*k;
  return {fine:0.36, gain:1.08, flow:(u,v)=>{ const X=(u*w-cx)/k, Y=(v*h-y0)/k; return Y>50&&Math.abs(X)<40?(X<0?3:2):Math.abs(X)<11&&Y>19&&Y<47?0:(X+Y)%23<12?2:1; },
    px(x,y){
      const X=(x-cx)/k, Y=(y-y0)/k, n=vn3(x/s*4+o,y/s*4+o);
      const bg=0.22+0.62*Math.exp(-((X+16)*(X+16)+(Y-38)*(Y-38))/900); put3((96+n*50)*bg,(76+n*38)*bg,(48+n*22)*bg);
      /* the coat: a sloped shoulder either side of the neck, turned a little */
      const ax=Math.abs(X), sl=48.5+Math.max(0,ax-6)*0.30-Math.max(0,9-ax)*0.4+Math.pow(Math.max(0,ax-24),2)*0.13;
      if(Y>sl&&ax<42){ const d=Y-sl, e=Math.max(0,1-d/7), fold=vn(X*0.16+Y*0.05,Y*0.055+o); const l=0.34+0.5*e*(X<4?1:0.35)+0.42*Math.max(0,fold-0.5)*(X<8?1:0.5); put3(64*l+8,54*l+7,50*l+8);
        const v=(Y-47)*0.30; if(ax<v&&Y<78){ const m=v-ax; if(m>3.2){ put3(196-ax*4,186-ax*4,164-ax*3); if(ax<2.0+(Y-52)*0.05&&Y>51.5){ const q=X<0?1:0.55; put3(46*q,52*q,58*q); } } else { const q=X<0?1.15:0.6; put3(66*q,56*q,52*q); } } }
      /* the neck and collar */
      if(ax<5.6&&Y>42&&Y<50){ const q=X<-1?0.72:0.36; put3(176*q,126*q,92*q); } if(Y>47.6-ax*0.12&&Y<52&&ax<7.4&&ax>(Y-47.6)*0.9){ const q=X<0?1:0.6; put3(212*q,204*q,184*q); }
      /* the head: lit from the left, and nothing ever put in */
      const u=(x-hx)/rx, v=(y-hy)/ry, tp=v>0?1+v*0.24:1, uu=u*tp, d=uu*uu+v*v;
      if(d<1){ const z=Math.sqrt(1-d), l=Math.max(0,-uu*0.62-v*0.30+z*0.60), q=0.10+l*l*1.02; let r=206*q,g=158*q,b=120*q; const m=0.93+n*0.14; r*=m; g*=m; b*=m;
        if(v<-0.56-uu*0.10-0.10*uu*uu||(Math.abs(uu)>0.86&&v<-0.05)){ const q2=0.20+l*0.7+vn(X*1.3,Y*0.5)*0.25; r=74*q2; g=58*q2; b=46*q2; } put3(r,g,b); }
      else { const ex=(x-hx+rx*0.98)/(1.7*k), ey=(y-hy-0.6*k)/(3.4*k); if(ex*ex+ey*ey<1) put3(170,114,82); }
    }};
}
/* a lake at night, a house on the far side of it with a lamp in one window */
function paintNocturne(w,h){
  const s=Math.min(w,h), mx=w*(0.26+Math.random()*0.42), my=h*0.20, wl=h*0.63, o=Math.random()*50, hx=w*(mx<w/2?0.66:0.24), c=s/256, hyy=wl-h*0.035;
  const ridge=(x,a)=>wl-h*(a?0.055+vn(x/w*5+o,3)*0.09+vn(x/w*19+o,8)*0.018 : 0.10+vn(x/w*2.6+o,12)*0.18+vn(x/w*9,15)*0.03);
  const sky=(x,y)=>{ const d=Math.hypot(x-mx,y-my)/s, n=vn3(x/s*3.2+o,y/s*7+o), cl=Math.max(0,Math.min(1,(n-0.47)*4.5)), g0=Math.exp(-d*4.2), t=y/wl;
    const m=1-cl*0.45, e=cl*(0.22+g0*1.5); put3((24+t*26)*m+g0*96+e*70,(36+t*36)*m+g0*102+e*78,(62+t*42)*m+g0*88+e*76);
    if(d<0.043){ const q=1-cl*0.35; put3(250*q,244*q,214*q); } };
  return {fine:0.40, gain:1.15, flow:(u,v)=>v*h>wl?0:v*h>ridge(u*w,0)?2:0,
    px(x,y){
      if(y<wl){ if(y>ridge(x,1)){ const n=vn(x*0.4,y*0.4); put3(12+n*8,16+n*10,20+n*10); } else if(y>ridge(x,0)){ const q=(y-ridge(x,0))/(h*0.2), n=vn(x*0.12,y*0.2)*10; put3(34+n+q*14,46+n+q*20,66+n+q*20); } else sky(x,y); return; }
      /* the water: the night upside down, dragged sideways, with the moon's road on it */
      const t=(y-wl)/(h-wl), rp=(vn(x/w*(9-t*5)+o,y/h*90/(0.35+t))-0.5), yy=wl-(y-wl)*0.86+rp*h*0.05, xx=x+rp*w*0.03;
      if(yy>ridge(xx,1)) put3(10,14,19); else if(yy>ridge(xx,0)) put3(28,38,54); else sky(xx,Math.max(0,yy));
      PX[0]*=0.74; PX[1]*=0.78; PX[2]*=0.84;
      const rd=Math.abs(x-mx+rp*w*0.09)/(w*(0.022+t*0.075)); if(rd<1&&rp>-0.10+rd*0.28){ const q=(1-rd*0.6)*(1-t*0.3); PX[0]+=176*q; PX[1]+=172*q; PX[2]+=146*q; }
      const ld=Math.abs(x-hx-4*c+rp*w*0.05)/(w*0.012); if(ld<1&&t<0.55&&rp>-0.12){ const q=(1-ld)*(1-t/0.55); PX[0]+=236*q; PX[1]+=146*q; PX[2]+=48*q; }
      if(t>0.86+vn(x/w*8+o,5)*0.16){ const n=vn(x*0.5,y*0.3)*10; put3(12+n,14+n,15+n); }
    },
    over(g){ g.fillStyle="rgb(14,15,19)"; g.fillRect(hx-13*c,hyy-7*c,28*c,16*c); poly(g,[[hx-16*c,hyy-6*c],[hx-9*c,hyy-17*c],[hx+11*c,hyy-17*c],[hx+18*c,hyy-6*c]],"rgb(34,38,48)"); g.fillRect(hx-7*c,hyy-22*c,3.4*c,8*c);
      g.globalCompositeOperation="lighter"; glow(g,hx+4*c,hyy,20*c,[255,160,70],0.5); g.globalCompositeOperation="source-over"; g.fillStyle="rgb(255,222,140)"; g.fillRect(hx+2*c,hyy-3*c,4*c,5*c);
      g.fillStyle="rgb(12,14,16)"; g.lineCap="round"; g.strokeStyle="rgb(12,14,16)"; const rx=hx<w/2?w*0.90:w*0.08;
      for(let i=0;i<11;i++){ const x=rx+(i-5)*3.4*c, l=(26+NOI[i*31]*34)*c; g.lineWidth=(0.8+NOI[i*7])*c; g.beginPath(); g.moveTo(x,h); g.quadraticCurveTo(x+(NOI[i*13]-0.5)*6*c,h-l*0.6,x+(NOI[i*17]-0.4)*16*c,h-l); g.stroke(); } }};
}
/* the few documents that stay: the plan of the collection, the building in
   section with one floor too many, the staff photograph whose faces never
   developed, and a certificate nobody was ever given */
const INK=a=>`rgba(44,36,25,${a})`;
const paperGround=(g,w,h,c)=>{ g.fillStyle=c; g.fillRect(0,0,w,h); for(let i=0;i<7;i++) glow(g,Math.random()*w,Math.random()*h,w*(0.15+Math.random()*0.3),[120,96,54],0.10); };
function docMap(g,w,h,k){
  paperGround(g,w,h,"#cfc3a2");
  const m=20*k, x0=m, y0=40*k, x1=w-m, y1=h-40*k;
  /* rooms split out of rooms, every partition with one door through it */
  const rooms=[], walls=[];
  const split=(a,b,c,d,n)=>{
    const W=c-a, H=d-b;
    if(n===0||(Math.min(W,H)<44*k)||(n<3&&Math.random()<0.18)){ rooms.push([a,b,c,d]); return; }
    const t=0.34+Math.random()*0.32, dr=0.2+Math.random()*0.6;
    if(W>H){ const x=a+W*t; walls.push([x,b,x,d,dr]); split(a,b,x,d,n-1); split(x,b,c,d,n-1); }
    else { const y=b+H*t; walls.push([a,y,c,y,dr]); split(a,b,c,y,n-1); split(a,y,c,d,n-1); }
  };
  split(x0,y0,x1,y1,5);
  for(const[a,b,c,d]of rooms){
    const W=c-a, H=d-b, p=6*k, r=Math.random();
    if(r<0.62){ g.fillStyle=INK(0.42); const s=7*k; if(W>H) for(let x=a+p;x<c-p-2*k;x+=s) g.fillRect(x,b+p,2.4*k,H-p*2); else for(let y=b+p;y<d-p-2*k;y+=s) g.fillRect(a+p,y,W-p*2,2.4*k); }
    else if(r<0.72){ g.fillStyle=INK(0.75); g.fillRect(a,b,W,H); }
    else if(r<0.86){ g.strokeStyle=INK(0.5); g.lineWidth=0.8*k; const R=Math.min(W,H)*0.32; for(let i=0;i<12;i++){ const q=i/12*6.283; g.beginPath(); g.moveTo((a+c)/2,(b+d)/2); g.lineTo((a+c)/2+Math.cos(q)*R,(b+d)/2+Math.sin(q)*R); g.stroke(); } g.beginPath(); g.arc((a+c)/2,(b+d)/2,R,0,7); g.stroke(); }
  }
  g.strokeStyle=INK(0.9); g.lineCap="butt"; g.lineWidth=2.6*k;
  for(const[a,b,c,d,t]of walls){ const L=Math.hypot(c-a,d-b), u=(c-a)/L, v=(d-b)/L, q=L*t, e=6*k; g.beginPath(); g.moveTo(a,b); g.lineTo(a+u*(q-e),b+v*(q-e)); g.moveTo(a+u*(q+e),b+v*(q+e)); g.lineTo(c,d); g.stroke(); }
  g.lineWidth=4*k; g.strokeRect(x0,y0,x1-x0,y1-y0);
  g.fillStyle=INK(0.9); g.textAlign="center"; g.textBaseline="alphabetic"; fitText(g,"PLAN OF THE COLLECTION",w/2,27*k,w-50*k,15*k|0,8,["bold","Georgia, serif"]);
  g.fillStyle=INK(0.65); fitText(g,"scale: one floor to one floor",w/2,h-17*k,w-60*k,10*k|0,7,["italic","Georgia, serif"]);
}
function docSection(g,w,h,k){
  paperGround(g,w,h,"#d9cfb4");
  const bx=w*0.20, bw=w*0.62, top=h*0.24, fl=6, fh=(h*0.88-top)/fl, gy=top+fh*4;
  g.fillStyle=INK(0.10); g.fillRect(0,gy,w,h-gy);
  g.strokeStyle=INK(0.28); g.lineWidth=0.7*k; for(let x=-h;x<w;x+=6*k){ g.beginPath(); g.moveTo(x,h); g.lineTo(x+(h-gy),gy); g.stroke(); }
  g.fillStyle="#d9cfb4"; g.fillRect(bx,top,bw,fh*fl);
  g.strokeStyle=INK(0.9); g.lineJoin="miter"; g.lineWidth=2*k; g.beginPath(); g.moveTo(bx-7*k,top); g.lineTo(bx+bw/2,top-h*0.085); g.lineTo(bx+bw+7*k,top); g.closePath(); g.stroke();
  for(let i=0;i<fl;i++){
    const y=top+fh*i, sx=bx+bw*(i&1?0.40:0.52), sw=bw*0.13;
    if(i===fl-1){ g.fillStyle="rgb(34,28,22)"; g.fillRect(bx,y,bw,fh); }
    else {
      g.fillStyle=INK(0.55);
      for(let x=bx+6*k;x<bx+bw-8*k;x+=8*k){ if(x>sx-8*k&&x<sx+sw+4*k) continue; g.fillRect(x,y+fh*0.30,4.6*k,fh*0.70); }
      g.fillStyle="rgba(217,207,180,0.8)"; for(let q=1;q<5;q++) g.fillRect(bx+2*k,y+fh*(0.30+q*0.14),bw-4*k,0.8*k);
    }
    g.fillStyle=INK(0.95); g.fillRect(bx,y+fh-1.4*k,bw,2.8*k);
    g.strokeStyle=i===fl-2||i===fl-1? "rgb(196,184,150)" : INK(0.9); if(i===fl-2) g.strokeStyle=INK(0.9); g.lineWidth=1.3*k;
    if(i<fl-1){ g.beginPath(); const n=7; for(let s=0;s<=n;s++){ const a=i&1? sx+sw*(1-s/n) : sx+sw*s/n, b=y+fh*s/n; g.lineTo(a,b); if(s<n) g.lineTo(a,y+fh*(s+1)/n); } g.stroke(); }
    if(i<fl-1){ g.fillStyle=INK(0.85); g.textAlign="right"; g.textBaseline="middle"; g.font=`${11*k}px Georgia`; g.fillText(["III","II","I","G","B"][i],bx-10*k,y+fh*0.55); }
  }
  g.strokeStyle=INK(0.95); g.lineWidth=3.4*k; g.strokeRect(bx,top,bw,fh*fl);
  g.lineWidth=2*k; g.beginPath(); g.moveTo(0,gy); g.lineTo(bx,gy); g.moveTo(bx+bw,gy); g.lineTo(w,gy); g.stroke();
  g.fillStyle=INK(0.9); g.textAlign="center"; g.textBaseline="alphabetic"; fitText(g,"LONGITUDINAL SECTION",w/2,26*k,w-50*k,15*k|0,8,["bold","Georgia, serif"]);
  g.fillStyle=INK(0.6); fitText(g,"looking north, as surveyed",w/2,40*k,w-60*k,10*k|0,7,["italic","Georgia, serif"]);
}
function docStaff(g,w,h,k){
  /* a mounted print: card, then the photograph, then the caption under it */
  paperGround(g,w,h,"#c9bd9f");
  const x0=18*k, y0=18*k, pw=w-36*k, ph=h-58*k, fy=y0+ph;
  g.save(); g.beginPath(); g.rect(x0,y0,pw,ph); g.clip();
  const bk=g.createLinearGradient(0,y0,0,fy); bk.addColorStop(0,"#4a3e2f"); bk.addColorStop(1,"#6e5d45"); g.fillStyle=bk; g.fillRect(x0,y0,pw,ph);
  for(let r=0;r<7;r++){ const y=y0+ph*(0.04+r*0.10); g.fillStyle="rgba(26,20,14,0.6)"; g.fillRect(x0,y+ph*0.082,pw,2*k); for(let x=x0;x<x0+pw;x+=3.4*k){ const t=Math.random(); g.fillStyle=`rgba(${60+t*70|0},${50+t*56|0},${36+t*40|0},0.75)`; g.fillRect(x,y+ph*0.082*(0.1+Math.random()*0.25),2.8*k,ph*0.08); } }
  glow(g,w/2,y0+ph*0.42,pw*0.6,[186,164,124],0.34);
  for(let row=0;row<3;row++){
    const n=(w>h?8:5)+(row&1), s=pw/n*(0.36+row*0.03);
    for(let i=0;i<n;i++){
      const x=x0+pw*(i+0.5+(row&1?0:0.0))/n+(Math.random()-0.5)*4*k, y=y0+ph*(0.36+row*0.20)+(Math.random()-0.5)*7*k, t=Math.random(), c=[34+t*34,28+t*28,21+t*20];
      g.fillStyle=rgbs(c,1); g.beginPath(); g.moveTo(x-s*1.12,fy+4); g.lineTo(x-s*1.06,y+s*1.6); g.quadraticCurveTo(x-s*1.0,y+s*1.0,x-s*0.30,y+s*0.74); g.lineTo(x+s*0.30,y+s*0.74); g.quadraticCurveTo(x+s*1.0,y+s*1.0,x+s*1.06,y+s*1.6); g.lineTo(x+s*1.12,fy+4); g.fill();
      g.fillStyle="rgba(214,198,162,0.85)"; g.beginPath(); g.moveTo(x-s*0.26,y+s*0.70); g.lineTo(x+s*0.26,y+s*0.70); g.lineTo(x,y+s*1.35); g.fill();
      g.fillStyle="rgb(30,24,18)"; g.beginPath(); g.ellipse(x,y-s*0.05,s*0.45,s*0.56,0,0,7); g.fill();
      /* the plate moved, or they did */
      const fc=g.createRadialGradient(x,y+s*0.08,0,x,y+s*0.08,s*0.5); fc.addColorStop(0,"rgba(206,186,146,0.95)"); fc.addColorStop(0.6,"rgba(176,154,116,0.8)"); fc.addColorStop(1,"rgba(120,100,72,0)");
      g.fillStyle=fc; g.beginPath(); g.ellipse(x,y+s*0.08,s*0.42,s*0.54,0,0,7); g.fill();
    }
  }
  const sv=g.createRadialGradient(w/2,h/2,Math.min(w,h)*0.3,w/2,h/2,Math.hypot(w,h)*0.55);
  sv.addColorStop(0,"rgba(160,170,180,0)"); sv.addColorStop(1,"rgba(158,166,172,0.34)"); g.fillStyle=sv; g.fillRect(x0,y0,pw,ph);
  g.restore();
  g.strokeStyle=INK(0.5); g.lineWidth=k; g.strokeRect(x0,y0,pw,ph);
  g.fillStyle=INK(0.85); g.textAlign="center"; g.textBaseline="alphabetic"; fitText(g,"Staff of the Reading Room",w/2,h-17*k,w-60*k,13*k|0,8,["italic","Georgia, serif"]);
}
function docCertificate(g,w,h,k){
  paperGround(g,w,h,"#e0d6b8");
  const c=w/2; g.strokeStyle="rgba(116,90,42,0.85)";
  g.lineWidth=2.4*k; g.strokeRect(13*k,13*k,w-26*k,h-26*k); g.lineWidth=0.9*k; g.strokeRect(25*k,25*k,w-50*k,h-50*k);
  /* a guilloche between the two rules */
  for(const ph of[0,Math.PI]) for(const[x0,y0,x1,y1]of[[19,19,1,0],[19,19,0,1],[19,-19,1,0],[-19,19,0,1]]){
    const sx=x0<0? w+x0*k : x0*k, sy=y0<0? h+y0*k : y0*k, L=x1? w-38*k : h-38*k; g.beginPath();
    for(let s=0;s<=L;s+=2*k){ const o=Math.sin(s/(5*k)+ph)*3.6*k; g.lineTo(sx+(x1?s:o),sy+(x1?o:s)); } g.stroke(); }
  const s=h/320/k*k; g.textAlign="center"; g.textBaseline="alphabetic"; const F=(t,y,z,st,a)=>{ g.fillStyle=`rgba(56,44,24,${a})`; fitText(g,t,c,y*s,w-76*k,z*k|0,8,[st,"Georgia, serif"]); };
  F("Certificate of Service",72,23,"bold",0.92); F("awarded to",96,11,"italic",0.7);
  F("for service to the collection,",166,13,"italic",0.8); F("rendered without interruption",184,13,"italic",0.8);
  g.strokeStyle=INK(0.55); g.lineWidth=k; for(const[a,b,y]of[[0.2,0.8,136],[0.50,0.86,262]]){ g.beginPath(); g.moveTo(w*a,y*s); g.lineTo(w*b,y*s); g.stroke(); }
  g.fillStyle="rgba(56,44,24,0.6)"; g.font=`italic ${9*k}px Georgia`; g.fillText("the Librarian",w*0.68,274*s);
  const sx=w*0.27, sy=248*s;
  for(const d of[-1,1]) poly(g,[[sx+d*3*k,sy+10*k],[sx+d*17*k,sy+38*k],[sx+d*9*k,sy+35*k],[sx+d*4*k,sy+41*k],[sx-d*4*k,sy+12*k]],"rgb(104,30,24)");
  g.fillStyle="rgb(142,44,34)"; g.beginPath(); for(let q=0;q<48;q++){ const a=q/48*6.283, r=(q&1?19:21.5)*k; g.lineTo(sx+Math.cos(a)*r,sy+Math.sin(a)*r); } g.closePath(); g.fill();
  g.strokeStyle="rgba(236,176,150,0.5)"; g.lineWidth=k; g.beginPath(); g.arc(sx,sy,14*k,0,7); g.stroke(); glow(g,sx-6*k,sy-7*k,13*k,[240,170,146],0.4);
}
const PAINTINGS=[paintReadingRoom,paintCorridor,paintPool,paintField,paintStairwell,
                 paintDoorway,paintChair,paintPortrait,paintNocturne];
/* landscape-shaped subjects, which want a landscape plate */
const LANDSCAPE=new Set([paintReadingRoom,paintPool,paintField,paintNocturne,paintCorridor]);
const DOCS=[docMap,docSection,docStaff,docCertificate];
/* {tex, land}. `land` says which way round the plate wants hanging. */
export function makeArtTexture(size="m",pickLand){
  const paint=Math.random()<0.8;
  const fn=paint? PAINTINGS[Math.floor(Math.random()*PAINTINGS.length)] : DOCS[Math.floor(Math.random()*DOCS.length)];
  const land=pickLand===undefined? LANDSCAPE.has(fn) : pickLand;
  const [pw,ph]=ART_PX[size]||ART_PX.m;
  const [w,h]=land? [ph,pw] : [pw,ph];
  const t=makeCanvas(w,h,(g,W,H)=>{
    if(paint) oilPaint(g,W,H,fn);
    else {
      fn(g,W,H,Math.min(W,H)/256);
      /* paper under glass for decades: foxing and a bloom of dust */
      for(let i=0;i<9;i++) glow(g,Math.random()*W,Math.random()*H,(8+Math.random()*30)*W/256,[108,80,38],0.05+Math.random()*0.11);
      const dust=g.createLinearGradient(0,0,0,H);
      dust.addColorStop(0,"rgba(196,190,172,0.12)"); dust.addColorStop(0.4,"rgba(196,190,172,0.02)"); dust.addColorStop(1,"rgba(60,54,44,0.10)");
      g.fillStyle=dust; g.fillRect(0,0,W,H);
    }
  });
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearFilter; t.generateMipmaps=false;
  return {tex:t, land, paint};
}

/* ================= THE END: the room's furniture =================
   Everything the reading room is furnished with that isn't a book: the
   noticeboards, the clocks, the section plaques on the pilasters, the one
   EXIT sign, the card catalogue, the wet-floor sign, and the paper. */
export const texCork=makeCanvas(256,256,(g,w,h)=>{
  g.fillStyle="#94704a"; g.fillRect(0,0,w,h);
  /* pressed granules a pixel or three across, angular, mostly one tone */
  for(let i=0;i<9000;i++){
    const v=Math.random(), x=Math.random()*w, y=Math.random()*h, r=0.8+Math.random()*1.7;
    g.fillStyle=v<0.45? "rgba(120,86,52,0.45)" : v<0.92? "rgba(178,140,96,0.38)" : "rgba(64,42,24,0.55)";
    g.beginPath(); g.moveTo(x-r,y-r*Math.random()); g.lineTo(x+r*Math.random(),y-r); g.lineTo(x+r,y+r*Math.random()); g.lineTo(x-r*Math.random(),y+r); g.fill();
  }
  for(let i=0;i<50;i++){                        // pin holes where notices used to be
    g.fillStyle="rgba(20,14,8,0.75)"; g.fillRect(Math.random()*w,Math.random()*h,1.3,1.3);
  }
});
/* where a frame hung for forty years and doesn't any more: the paint under
   it stayed the colour the room used to be, and dust drew the top edge */
export const texGhost=makeCanvas(128,160,(g,w,h)=>{
  g.clearRect(0,0,w,h);
  for(let i=0;i<14;i++){
    const inset=i*1.1;
    g.fillStyle=`rgba(222,214,190,${0.02})`;
    g.fillRect(8+inset,8+inset,w-16-inset*2,h-16-inset*2);
  }
  g.fillStyle="rgba(48,40,30,0.30)"; g.fillRect(9,8,w-18,2);
  g.fillStyle="rgba(48,40,30,0.12)"; g.fillRect(9,10,w-18,3);
});
texGhost.wrapS=texGhost.wrapT=THREE.ClampToEdgeWrapping;
/* the clock face. Every clock in the building is stopped at the same
   minute — the hands are geometry, so this carries only the dial. */
export const texClockFace=makeCanvas(256,256,(g,w,h)=>{
  const c=w/2;
  g.fillStyle="#1a1814"; g.fillRect(0,0,w,h);
  const dial=g.createRadialGradient(c,c*0.9,10,c,c,c);
  dial.addColorStop(0,"#e8e0c8"); dial.addColorStop(1,"#c8bc98");
  g.fillStyle=dial; g.beginPath(); g.arc(c,c,c-4,0,7); g.fill();
  g.strokeStyle="#1c1a16";
  for(let i=0;i<60;i++){
    const a=i/60*Math.PI*2, r0=i%5? c-18 : c-28;
    g.lineWidth=i%5? 1.5:4;
    g.beginPath(); g.moveTo(c+Math.sin(a)*r0,c-Math.cos(a)*r0); g.lineTo(c+Math.sin(a)*(c-12),c-Math.cos(a)*(c-12)); g.stroke();
  }
  g.fillStyle="#1c1a16"; g.font="bold 26px Arial"; g.textAlign="center"; g.textBaseline="middle";
  for(let i=1;i<=12;i++){ const a=i/12*Math.PI*2; g.fillText(String(i),c+Math.sin(a)*(c-48),c-Math.cos(a)*(c-48)); }
  g.font="bold 11px Arial"; g.fillStyle="rgba(28,26,22,0.7)"; g.fillText("STANDARD TIME",c,c+40);
  const age=g.createRadialGradient(c,c,c*0.4,c,c,c);
  age.addColorStop(0,"rgba(120,96,50,0)"); age.addColorStop(1,"rgba(120,96,50,0.3)");
  g.fillStyle=age; g.beginPath(); g.arc(c,c,c-4,0,7); g.fill();
});
texClockFace.wrapS=texClockFace.wrapT=THREE.ClampToEdgeWrapping;
/* enamel section plates for the pilasters, all in one atlas so forty of
   them draw as one. PLAQUE_UV(i) gives cell i's window. */
export const PLAQUE_COLS=8, PLAQUE_ROWS=6;
export function makePlaqueAtlas(labels){
  const cw=128, ch=80;
  const t=makeCanvas(cw*PLAQUE_COLS,ch*PLAQUE_ROWS,(g,w,h)=>{
    g.fillStyle="#1f2e28"; g.fillRect(0,0,w,h);
    labels.forEach((lb,i)=>{
      const x=(i%PLAQUE_COLS)*cw, y=Math.floor(i/PLAQUE_COLS)*ch;
      g.fillStyle="#24382f"; g.fillRect(x+2,y+2,cw-4,ch-4);
      g.strokeStyle="rgba(214,204,170,0.8)"; g.lineWidth=2.5; g.strokeRect(x+7,y+7,cw-14,ch-14);
      g.fillStyle="rgba(222,212,178,0.92)"; g.textAlign="center"; g.textBaseline="middle";
      g.font="bold 11px Arial"; g.fillText(lb[0],x+cw/2,y+23);
      g.font="bold 30px Arial"; g.fillText(lb[1],x+cw/2,y+50);
      for(let k=0;k<30;k++){                     // chipped enamel
        g.fillStyle=`rgba(${Math.random()<0.6?"70,58,40":"20,18,14"},${0.3+Math.random()*0.5})`;
        const ex=Math.random()<0.5? x+3+Math.random()*10 : x+cw-13+Math.random()*10;
        g.fillRect(ex,y+3+Math.random()*(ch-6),1+Math.random()*3,1+Math.random()*3);
      }
    });
  });
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.anisotropy=4;
  return {tex:t, uv:i=>{ const c=i%PLAQUE_COLS, r=Math.floor(i/PLAQUE_COLS);
    return [c/PLAQUE_COLS, 1-(r+1)/PLAQUE_ROWS, (c+1)/PLAQUE_COLS, 1-r/PLAQUE_ROWS]; }};
}
/* an EXIT sign over a door that doesn't open */
export const texExitSign=makeCanvas(256,96,(g,w,h)=>{
  g.fillStyle="#140404"; g.fillRect(0,0,w,h);
  g.fillStyle="#ff3a26"; g.font="bold 64px Arial"; g.textAlign="center"; g.textBaseline="middle";
  g.fillText("EXIT",w/2,h/2+3);
  g.fillStyle="rgba(0,0,0,0.35)";
  for(let y=0;y<h;y+=3) g.fillRect(0,y,w,1);
});
texExitSign.wrapS=texExitSign.wrapT=THREE.ClampToEdgeWrapping;
export const texStaffSign=makeCanvas(256,96,(g,w,h)=>{
  g.fillStyle="#d8d0b8"; g.fillRect(0,0,w,h);
  g.strokeStyle="#2a2620"; g.lineWidth=4; g.strokeRect(6,6,w-12,h-12);
  g.fillStyle="#2a2620"; g.font="bold 34px Arial"; g.textAlign="center"; g.textBaseline="middle";
  g.fillText("STAFF ONLY",w/2,h/2+2);
  for(let i=0;i<8;i++){ const x=Math.random()*w,y=Math.random()*h,r=6+Math.random()*20;
    const gr=g.createRadialGradient(x,y,1,x,y,r); gr.addColorStop(0,"rgba(110,82,40,0.18)"); gr.addColorStop(1,"rgba(110,82,40,0)");
    g.fillStyle=gr; g.fillRect(x-r,y-r,r*2,r*2); }
});
texStaffSign.wrapS=texStaffSign.wrapT=THREE.ClampToEdgeWrapping;
/* the wet-floor sign: the most out-of-place object in a carpeted library,
   which is exactly why it is here */
export const texWetFloor=makeCanvas(256,384,(g,w,h)=>{
  g.fillStyle="#d8b020"; g.fillRect(0,0,w,h);
  g.fillStyle="#141414"; g.font="bold 40px Arial"; g.textAlign="center"; g.textBaseline="middle";
  g.fillText("CAUTION",w/2,52);
  g.beginPath(); g.moveTo(w/2,92); g.lineTo(w/2+70,212); g.lineTo(w/2-70,212); g.closePath();
  g.lineWidth=9; g.strokeStyle="#141414"; g.stroke();
  g.font="bold 64px Arial"; g.fillText("!",w/2,172);
  g.font="bold 32px Arial"; g.fillText("WET FLOOR",w/2,262);
  g.font="bold 16px Arial"; g.fillText("PISO MOJADO",w/2,300);
  for(let i=0;i<40;i++){ g.fillStyle=`rgba(90,70,20,${0.1+Math.random()*0.2})`;
    g.fillRect(Math.random()*w,Math.random()*h,2+Math.random()*16,1+Math.random()*2); }
  const dirt=g.createLinearGradient(0,h*0.6,0,h); dirt.addColorStop(0,"rgba(60,48,20,0)"); dirt.addColorStop(1,"rgba(60,48,20,0.35)");
  g.fillStyle=dirt; g.fillRect(0,0,w,h);
});
/* the card catalogue's drawer fronts: six cuts of oak with the brass frame
   screwed to each, and twenty typed cards to go in the frames. makeCardCatalog
   deals them out over sixty real fronts: the same canvas spread once over the
   whole bank was four times coarser than you can stand to it */
export const CATALOG_COLS=6, CATALOG_ROWS=10;
export function makeCatalogTexture(){
  for(let k=0;k<30*CATALOG_COLS*CATALOG_ROWS;k++) Math.random();      // what the drawn bank came to (see spend, library.js)
  const R=seeded(4410), rr=(a,b)=>a+R()*(b-a);
  return makeCanvas(512,512,(g,w,h)=>{
    g.fillStyle="#6d4e2e"; g.fillRect(0,0,w,h);
    for(let i=0;i<6;i++){
      const x=(i&1)*256, y=(i>>1)*124, t=rr(0.88,1.1);
      g.save(); g.beginPath(); g.rect(x,y,256,124); g.clip(); g.translate(x,y);
      g.fillStyle=`rgb(${120*t|0},${86*t|0},${51*t|0})`; g.fillRect(0,0,256,124);
      /* the grain runs across the drawer and opens round a heart */
      const hy=rr(20,104), hx=rr(-60,316);
      for(let k=0;k<64;k++){ const y0=k*2.4-14+rr(-1,1), a=rr(0.06,0.24); g.strokeStyle=R()<0.72?`rgba(44,27,12,${a})`:`rgba(190,146,92,${a*0.8})`; g.lineWidth=rr(0.5,1.7); g.beginPath();
        for(let q=0;q<=8;q++){ const px=q*32, d=(y0-hy)/40, b=Math.exp(-(((px-hx)/90)**2))*11*Math.sign(d)*Math.exp(-Math.abs(d)); g[q?"lineTo":"moveTo"](px,y0+b+Math.sin(px*0.012+k*0.21)*1.6); } g.stroke(); }
      for(let k=0;k<70;k++){ g.fillStyle=`rgba(36,22,10,${rr(0.10,0.30)})`; g.fillRect(rr(0,256),rr(0,124),rr(5,18),1); }
      /* handled dark round the pull, polished under the frame */
      const p=g.createRadialGradient(128,88,4,128,88,62); p.addColorStop(0,"rgba(30,18,8,0.34)"); p.addColorStop(1,"rgba(30,18,8,0)"); g.fillStyle=p; g.fillRect(0,0,256,124);
      const e=g.createLinearGradient(0,0,0,124); e.addColorStop(0,"rgba(255,226,180,0.08)"); e.addColorStop(0.05,"rgba(255,226,180,0)"); e.addColorStop(0.93,"rgba(0,0,0,0)"); e.addColorStop(1,"rgba(0,0,0,0.45)"); g.fillStyle=e; g.fillRect(0,0,256,124);
      /* the frame: brass with a lit upper edge, the slot in it, two screws */
      g.fillStyle="rgba(20,12,5,0.45)"; g.fillRect(50,24,158,40);
      g.fillStyle="#8c7136"; g.fillRect(48,21,160,40); g.fillStyle="#c2a45a"; g.fillRect(48,21,160,2); g.fillStyle="#54421c"; g.fillRect(48,59,160,2);
      g.fillStyle="#1e150b"; g.fillRect(58,26,140,30);
      for(const sx of[53,203]){ g.fillStyle="#5a4720"; g.beginPath(); g.arc(sx,41,2.6,0,7); g.fill(); g.fillStyle="#d8bd78"; g.fillRect(sx-1.6,40.6,3.2,0.9); }
      g.restore();
    }
    const L="ABCDEFGHIJKLMNOPRSTW"; g.textAlign="center"; g.textBaseline="middle";
    for(let i=0;i<20;i++){
      const x=(i%4)*128, y=372+Math.floor(i/4)*28, t=rr(0.92,1.05);
      g.fillStyle=`rgb(${238*t|0},${228*t|0},${198*t|0})`; g.fillRect(x,y,128,28);
      const s=g.createLinearGradient(0,y,0,y+28); s.addColorStop(0,"rgba(60,44,20,0.28)"); s.addColorStop(0.2,"rgba(60,44,20,0.06)"); s.addColorStop(1,"rgba(60,44,20,0.12)"); g.fillStyle=s; g.fillRect(x,y,128,28);
      g.fillStyle="rgba(150,40,30,0.5)"; g.fillRect(x,y+22,128,1.2);
      g.save(); g.translate(x+64+rr(-6,6),y+14); g.rotate(rr(-0.02,0.02)); g.fillStyle="rgba(34,30,26,0.9)"; g.font="bold 21px Courier New"; g.fillText(`${L[i]} – ${L[Math.min(L.length-1,i+1)]}`,0,0); g.restore();
    }
  });
}
/* loose paper: four kinds on one canvas — a typed page, a ruled form, an
   index card, a torn notebook sheet. PAPER_UV[i] is each one's window. */
export const texPaperSheets=makeCanvas(512,512,(g,w,h)=>{
  const cell=(x,y,cw,ch,fn)=>{ g.save(); g.beginPath(); g.rect(x,y,cw,ch); g.clip(); fn(x,y,cw,ch); g.restore(); };
  cell(0,0,256,256,(x,y,cw,ch)=>{
    g.fillStyle="#d6ceb6"; g.fillRect(x,y,cw,ch);
    g.fillStyle="rgba(40,36,30,0.55)";
    for(let l=0;l<22;l++) typeLine(g,x+26,y+30+l*9,(cw-52)*(l%7===6?0.4:0.86+Math.random()*0.14),2,3.4);
  });
  cell(256,0,256,256,(x,y,cw,ch)=>{
    g.fillStyle="#cfd2c4"; g.fillRect(x,y,cw,ch);
    g.strokeStyle="rgba(60,80,110,0.45)"; g.lineWidth=1;
    for(let l=0;l<14;l++){ g.beginPath(); g.moveTo(x+14,y+40+l*14); g.lineTo(x+cw-14,y+40+l*14); g.stroke(); }
    g.beginPath(); g.moveTo(x+cw*0.4,y+34); g.lineTo(x+cw*0.4,y+ch-20); g.stroke();
    g.fillStyle="rgba(40,36,30,0.7)"; g.font="bold 12px Arial"; g.fillText("RETURN SLIP",x+14,y+22);
  });
  cell(0,256,256,256,(x,y,cw,ch)=>{
    g.fillStyle="#e2dcc6"; g.fillRect(x,y,cw,ch);
    g.strokeStyle="rgba(170,60,50,0.5)"; g.beginPath(); g.moveTo(x+10,y+46); g.lineTo(x+cw-10,y+46); g.stroke();
    g.strokeStyle="rgba(60,90,130,0.3)";
    for(let l=0;l<10;l++){ g.beginPath(); g.moveTo(x+10,y+66+l*18); g.lineTo(x+cw-10,y+66+l*18); g.stroke(); }
    g.fillStyle="rgba(30,28,24,0.75)"; g.font="bold 14px Courier New"; g.fillText("823.9  VOS",x+14,y+32);
  });
  cell(256,256,256,256,(x,y,cw,ch)=>{
    g.fillStyle="#d8d4c2"; g.fillRect(x,y,cw,ch);
    g.strokeStyle="rgba(80,110,150,0.35)";
    for(let l=0;l<16;l++){ g.beginPath(); g.moveTo(x,y+24+l*14); g.lineTo(x+cw,y+24+l*14); g.stroke(); }
    g.fillStyle="rgba(30,34,60,0.55)";
    for(let l=0;l<8;l++){ let px=x+20; while(px<x+cw-30){ const ww=6+Math.random()*24; g.fillRect(px,y+36+l*28,ww,1.6); px+=ww+6+Math.random()*10; } }
  });
  for(let i=0;i<20;i++){ const x=Math.random()*w,y=Math.random()*h,r=8+Math.random()*30;
    const gr=g.createRadialGradient(x,y,1,x,y,r); gr.addColorStop(0,"rgba(110,82,40,0.14)"); gr.addColorStop(1,"rgba(110,82,40,0)");
    g.fillStyle=gr; g.fillRect(x-r,y-r,r*2,r*2); }
});
export const PAPER_UV=[[0.02,0.52,0.48,0.98],[0.52,0.52,0.98,0.98],[0.02,0.02,0.48,0.48],[0.52,0.02,0.98,0.48]];
/* ================= the way down =================
   The shaft behind the desk, from the top: the floor in SECTION (carpet,
   underlay, screed, a slab with its rebar cut), then the earth the
   librarian dug through, then the dressed stone of a stair that was down
   there long before the library was built over it. */
/* ashlar: eight courses to the tile, each course one tread's rise, so the
   stair climbs the wall on the coursing. 1024² — you walk the stair an arm's
   length from this, and at 512 it was soft. The colour map and the height
   map are drawn from ONE layout (every random drawn up front into it), the
   ceiling foam's lesson: two maps that roll their own randoms describe two
   different walls. The relief is its own map because the colour's shading
   used as a bump tilted every block the same way and left the faces flat.
   Blocks are polygons with softened, chipped arrises, dressed with chisel
   striations and pitted — a rectangle with a gradient in it is a tile. */
const MAS_S=1024, MAS_C=8;
const MAS_LAYOUT=(()=>{
  const W=MAS_S, CH=MAS_S/MAS_C, blocks=[];
  for(let c=0;c<MAS_C;c++){
    let x=Math.random()*W; const x0=x;
    while(x<x0+W-60){
      const bw=Math.min(200+Math.random()*220,x0+W-x);
      const y0=c*CH, j=()=>2+Math.random()*5;
      /* the face, inset from the joint by an uneven margin */
      const poly=[[x+j(),y0+j()],[x+bw*0.5,y0+2+Math.random()*3],[x+bw-j(),y0+j()],
                  [x+bw-2-Math.random()*3,y0+CH*0.5],[x+bw-j(),y0+CH-j()],[x+bw*0.5,y0+CH-2-Math.random()*3],
                  [x+j(),y0+CH-j()],[x+2+Math.random()*3,y0+CH*0.5]];
      const chips=[];
      for(let k=0,n=Math.floor(Math.random()*4);k<n;k++){
        const top=Math.random()<0.5, cx=x+10+Math.random()*(bw-20), cy=top? y0+4 : y0+CH-4, r=6+Math.random()*16;
        const pts=[]; for(let q=0;q<7;q++){ const a=q/7*Math.PI*2; pts.push([cx+Math.cos(a)*r*(0.5+Math.random()*0.6), cy+Math.sin(a)*r*(0.35+Math.random()*0.4)]); }
        chips.push(pts);
      }
      const ang=(Math.random()-0.5)*1.2+(Math.random()<0.5?0.6:-0.6), strokes=[];
      for(let k=0;k<70;k++){
        const sx=x+Math.random()*bw, sy=y0+6+Math.random()*(CH-12), l=6+Math.random()*16;
        strokes.push([sx,sy,sx+Math.cos(ang)*l,sy+Math.sin(ang)*l,Math.random()]);
      }
      const pits=[]; for(let k=0;k<30;k++) pits.push([x+Math.random()*bw,y0+4+Math.random()*(CH-8),0.6+Math.random()*1.8]);
      const mottle=[]; for(let k=0;k<14;k++) mottle.push([x+Math.random()*bw,y0+Math.random()*CH,10+Math.random()*34,(Math.random()-0.5)*0.24]);
      blocks.push({x,bw,y0,poly,chips,strokes,pits,mottle,t:44+Math.random()*26,warm:Math.random()*8,
                   cx:x+bw*(0.3+Math.random()*0.4), cy:y0+CH*(0.3+Math.random()*0.4)});
      x+=bw;
    }
  }
  const damp=[]; for(let i=0;i<14;i++) damp.push([Math.random()*W,Math.random()*W,14+Math.random()*50,160+Math.random()*400]);
  const salts=[]; for(let i=0;i<50;i++) salts.push([Math.random()*W,Math.random()*W,4+Math.random()*18]);
  return {blocks,damp,salts,CH};
})();
/* the same layout as a table for the geometry: course by course down the
   canvas, each block's span as a fraction of the tile's width, the mortar
   left at a course's end included */
export const MAS_COURSES=(()=>{
  const out=Array.from({length:MAS_C},()=>[]);
  for(const b of MAS_LAYOUT.blocks) out[Math.round(b.y0/MAS_LAYOUT.CH)].push([b.x/MAS_S,(b.x+b.bw)/MAS_S]);
  for(const c of out){ const e=c[c.length-1]; e[1]=c[0][0]+1; }
  return out;
})();
function drawMasonry(g,w,h,bump){
  const L=MAS_LAYOUT;
  const wrapX=fn=>{ for(const ox of[0,-w,w]) fn(ox); };
  const path=(pts,ox)=>{ g.beginPath(); pts.forEach(([px,py],i)=>i?g.lineTo(px+ox,py):g.moveTo(px+ox,py)); g.closePath(); };
  g.fillStyle=bump? "#7c7c7c" : "#3a352e"; g.fillRect(0,0,w,h);
  for(let i=0;i<(bump?4000:9000);i++){                           // the joints are sand and lime, not paint
    const v=Math.random();
    g.fillStyle=bump? `rgba(${v<0.5?20:70},${v<0.5?20:70},${v<0.5?20:70},0.5)`
                    : (v<0.5? `rgba(30,27,22,0.3)` : `rgba(96,90,78,0.22)`);
    g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*2,1+Math.random()*2);
  }
  for(const b of L.blocks) wrapX(ox=>{
    if(b.x+b.bw+ox<0||b.x+ox>w) return;
    g.save(); path(b.poly,ox); g.clip();
    /* the face: pillowed in relief, mottled in colour, a little lighter
       toward its top where the light down the shaft falls */
    const r=Math.max(b.bw,L.CH);
    const gr=g.createRadialGradient(b.cx+ox,b.cy,4,b.cx+ox,b.cy,r*0.75);
    if(bump){ gr.addColorStop(0,"#d8d8d8"); gr.addColorStop(1,"#a4a4a4"); }
    else { const t=b.t; gr.addColorStop(0,`rgb(${t+10+b.warm|0},${t+6|0},${t-2|0})`); gr.addColorStop(1,`rgb(${t-10+b.warm|0},${t-14|0},${t-22|0})`); }
    g.fillStyle=gr; g.fillRect(b.x+ox,b.y0,b.bw,L.CH);
    /* stone: a mottle of soft patches and a fine grain, so the face is
       rock and not a flat fill */
    for(const [mx,my,mr,mv] of b.mottle){
      const mg=g.createRadialGradient(mx+ox,my,0,mx+ox,my,mr);
      const c=bump? (mv>0?"255,255,255":"0,0,0") : (mv>0?"150,140,122":"10,9,7");
      mg.addColorStop(0,`rgba(${c},${Math.abs(mv)})`); mg.addColorStop(1,`rgba(${c},0)`);
      g.fillStyle=mg; g.fillRect(mx+ox-mr,my-mr,mr*2,mr*2);
    }
    if(!bump){
      const lg=g.createLinearGradient(0,b.y0,0,b.y0+L.CH);
      lg.addColorStop(0,"rgba(255,240,210,0.06)"); lg.addColorStop(1,"rgba(0,0,0,0.12)");
      g.fillStyle=lg; g.fillRect(b.x+ox,b.y0,b.bw,L.CH);
    }
    /* the dressing: parallel chisel strokes and the pits between them */
    for(const [x0,y0,x1,y1,k] of b.strokes){
      g.strokeStyle= bump? `rgba(${k<0.6?90:210},${k<0.6?90:210},${k<0.6?90:210},0.22)`
                         : (k<0.6? `rgba(14,12,10,0.07)` : `rgba(170,160,140,0.05)`);
      g.lineWidth=0.9;
      g.beginPath(); g.moveTo(x0+ox,y0); g.lineTo(x1+ox,y1); g.stroke();
    }
    for(const [px,py,pr] of b.pits){
      g.fillStyle=bump? "rgba(60,60,60,0.6)" : "rgba(12,10,8,0.22)";
      g.beginPath(); g.arc(px+ox,py,pr*0.6,0,7); g.fill();
    }
    g.restore();
    /* spalled arrises: bites out of the edge, down toward the joint */
    for(const c of b.chips){
      path(c,ox);
      g.fillStyle=bump? "rgba(112,112,112,1)" : `rgba(${b.t-18|0},${b.t-20|0},${b.t-24|0},1)`;
      g.fill();
    }
  });
  /* the fine grain of the stone: noise, not dots, and cheap */
  addGrain(g,w,h,bump?[16,16,16]:[13,12,10]);
  if(bump) return;
  for(const [x,y,wd,ln] of L.damp) for(const ox of[0,-w,w]) for(const oy of[0,-h]){
    const gr=g.createLinearGradient(0,y+oy,0,y+oy+ln);
    gr.addColorStop(0,"rgba(10,12,12,0)"); gr.addColorStop(0.3,"rgba(10,12,12,0.24)"); gr.addColorStop(1,"rgba(10,12,12,0)");
    g.fillStyle=gr; g.fillRect(x+ox-wd/2,y+oy,wd,ln);
  }
  for(const [x,y,r] of L.salts){
    const gr=g.createRadialGradient(x,y,0,x,y,r);
    gr.addColorStop(0,"rgba(200,204,196,0.2)"); gr.addColorStop(1,"rgba(200,204,196,0)");
    g.fillStyle=gr; g.fillRect(x-r,y-r,r*2,r*2);
  }
}
texFor(1,2);                          // THE NEST's arrival shaft is this same bore, wrong side out
export const texShaftMasonry=makeCanvas(MAS_S,MAS_S,(g,w,h)=>drawMasonry(g,w,h,false));
export const texShaftMasonryBump=makeCanvas(MAS_S,MAS_S,(g,w,h)=>drawMasonry(g,w,h,true));
texFor(1);
/* loose earth: soft blotches under clods lit on top, pebbles, root hairs,
   all drawn wrapped. 512² for the same reason as the stone. */
export const texSpoil=makeCanvas(512,512,(g,w,h)=>{
  g.fillStyle="#3a2b1c"; g.fillRect(0,0,w,h);
  const wrap=(x,y,fn)=>{ for(const ox of[0,-w,w]) for(const oy of[0,-h,h]) fn(x+ox,y+oy); };
  for(let i=0;i<34;i++){
    const x=Math.random()*w, y=Math.random()*h, r=40+Math.random()*100, dk=Math.random()<0.5;
    wrap(x,y,(px,py)=>{ const gr=g.createRadialGradient(px,py,1,px,py,r);
      gr.addColorStop(0,dk?"rgba(20,14,8,0.35)":"rgba(96,74,48,0.3)"); gr.addColorStop(1,"rgba(40,30,20,0)");
      g.fillStyle=gr; g.fillRect(px-r,py-r,r*2,r*2); });
  }
  for(let i=0;i<5000;i++){                                       // the fine grain of it
    const v=Math.random();
    g.fillStyle=v<0.5? `rgba(18,12,6,${0.15+Math.random()*0.2})` : `rgba(110,86,58,${0.1+Math.random()*0.15})`;
    g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*1.5,1+Math.random()*1.5);
  }
  for(let i=0;i<1300;i++){
    const x=Math.random()*w, y=Math.random()*h, r=1.2+Math.random()*4.5;
    const t=Math.random();
    wrap(x,y,(px,py)=>{
      g.fillStyle=`rgba(18,12,6,${0.14+Math.random()*0.16})`; g.beginPath(); g.ellipse(px+1,py+1.5,r,r*0.7,0,0,7); g.fill();
      g.fillStyle=t<0.8? `rgba(${70+Math.random()*24|0},${52+Math.random()*16|0},${34+Math.random()*12|0},0.36)`
                       : `rgba(${74+Math.random()*16|0},${66+Math.random()*14|0},${54+Math.random()*12|0},0.3)`;
      g.beginPath(); g.ellipse(px,py,r,r*0.7,Math.random()*3,0,7); g.fill();
    });
  }
  for(let i=0;i<26;i++){                                         // stones, each with a lit crown
    const x=Math.random()*w, y=Math.random()*h, r=4+Math.random()*9, t=46+Math.random()*18;
    wrap(x,y,(px,py)=>{
      g.globalAlpha=0.4;
      g.fillStyle="rgba(16,12,8,0.6)"; g.beginPath(); g.ellipse(px+1.5,py+2.5,r,r*0.75,0,0,7); g.fill();
      const gr=g.createRadialGradient(px-r*0.3,py-r*0.4,1,px,py,r);
      gr.addColorStop(0,`rgb(${t+14|0},${t+10|0},${t+4|0})`); gr.addColorStop(1,`rgb(${t-24|0},${t-26|0},${t-30|0})`);
      g.fillStyle=gr; g.beginPath(); g.ellipse(px,py,r,r*0.75,Math.random()*3,0,7); g.fill(); g.globalAlpha=1;
    });
  }
  g.strokeStyle="rgba(130,104,72,0.16)"; g.lineWidth=1;
  for(let i=0;i<50;i++){
    let x=Math.random()*w, y=Math.random()*h, a=Math.random()*7;
    g.beginPath(); g.moveTo(x,y);
    for(let k=0;k<10;k++){ a+=(Math.random()-0.5)*0.9; x+=Math.cos(a)*9; y+=Math.sin(a)*9; g.lineTo(x,y); }
    g.stroke();
  }
});
/* the floor in section, top to bottom over the canvas height: carpet pile,
   underlay, screed, the structural slab with its rebar cut through, and the
   earth under it */
export const texSlabSection=makeCanvas(1024,128,(g,w,h)=>{
  g.fillStyle="#4a4a48"; g.fillRect(0,0,w,h);
  for(let x=0;x<w;x++){ g.fillStyle=`rgba(${60+Math.random()*30|0},${70+Math.random()*30|0},${86+Math.random()*30|0},1)`; g.fillRect(x,0,1,6+Math.random()*4); }
  g.fillStyle="#1e1a16"; g.fillRect(0,10,w,6);
  g.fillStyle="#7a766c"; g.fillRect(0,16,w,18);
  for(let i=0;i<9600;i++){
    g.fillStyle=Math.random()<0.5? "rgba(40,38,34,0.5)" : "rgba(160,154,140,0.4)";
    g.fillRect(Math.random()*w,34+Math.random()*72,1+Math.random()*3,1+Math.random()*3);
  }
  for(let i=0;i<260;i++){                                         // aggregate, cut through
    const x=Math.random()*w, y=36+Math.random()*68, r=1.5+Math.random()*3.5;
    g.fillStyle=`rgba(${110+Math.random()*50|0},${104+Math.random()*44|0},${92+Math.random()*40|0},0.9)`;
    g.beginPath(); g.ellipse(x,y,r,r*0.7,Math.random()*3,0,7); g.fill();
  }
  g.fillStyle="rgba(20,18,16,0.6)"; g.fillRect(0,34,w,2);
  for(let x=36;x<w;x+=76){
    const rx=x+Math.random()*12;
    g.fillStyle="rgba(120,60,20,0.45)"; g.beginPath(); g.arc(rx,76,9,0,7); g.fill();
    g.fillStyle="#3a2210"; g.beginPath(); g.arc(rx,72,5.2,0,7); g.fill();
  }
  const e=g.createLinearGradient(0,100,0,128); e.addColorStop(0,"rgba(62,46,30,0)"); e.addColorStop(1,"rgba(62,46,30,1)");
  g.fillStyle=e; g.fillRect(0,100,w,28);
  for(let i=0;i<120;i++){ const x=Math.random()*w; g.fillStyle="rgba(20,16,12,0.5)"; g.fillRect(x,34,1+Math.random()*2,Math.random()*60); }
});
/* the dirt trodden and thrown round the hole, heaviest to the north where the
   spoil went: one disc MULTIPLIED over the carpet, white where there is none */
export const texDigDust=makeCanvas(256,256,(g,w,h)=>{
  const im=g.createImageData(w,h), d=im.data, hs=(x,y)=>{ const s=Math.sin(x*127.1+y*311.7)*43758.5453; return s-Math.floor(s); };
  const vn=(x,y)=>{ const i=Math.floor(x), j=Math.floor(y), f=x-i, e=y-j, u=f*f*(3-2*f), v=e*e*(3-2*e);
    return (hs(i,j)*(1-u)+hs(i+1,j)*u)*(1-v)+(hs(i,j+1)*(1-u)+hs(i+1,j+1)*u)*v; };
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const px=x/w-0.5, py=y/h-0.5, r=Math.hypot(px,py), n=vn(x/21,y/21)*0.5+vn(x/9,y/9)*0.3+vn(x/3.5,y/3.5)*0.2, north=r? Math.max(0,-py/r) : 0;
    const reach=0.29+0.15*north+0.13*(n-0.5), t=Math.max(0,Math.min(1,(reach+0.06-r)/0.17)), i=(y*w+x)*4, k=0.9*t*t*(3-2*t)*Math.min(1,0.45+n);
    d[i]=255-115*k; d[i+1]=255-137*k; d[i+2]=255-152*k; d[i+3]=255;
  }
  g.putImageData(im,0,0);
});
texDigDust.wrapS=texDigDust.wrapT=THREE.ClampToEdgeWrapping;
/* one soft disc of light, for the stack that fills the well */
export const texWellGlow=makeCanvas(64,64,(g,w,h)=>{
  const im=g.createImageData(w,h), d=im.data;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const r=Math.min(1,Math.hypot(x-31.5,y-31.5)/31), i=(y*w+x)*4; d[i]=d[i+1]=d[i+2]=255; d[i+3]=255*Math.pow(1-r*r,1.2); }
  g.putImageData(im,0,0);
});
texWellGlow.wrapS=texWellGlow.wrapT=THREE.ClampToEdgeWrapping;
/* ================= polythene: the film things are left wrapped in ==========
   The wrap was a box at 0.18 opacity with a flat blue-grey on it, which from
   any angle is a CUBE OF FOG — a solid you can partly see through, not a
   sheet. What makes film read as film is never the tint: it is the CREASES.
   A sheet of polythene is optically almost nothing across its faces and goes
   milk-white exactly where it has folded back on itself, so the alpha here is
   CREASE-SHAPED — the cave's silk rule again, and for the same reason. Break
   it with one broad translucent fill and the bundle turns back into frosted
   glass. u wraps the bundle, v runs base → gather at the top.
   POT + mipmapped: distant wrapped chairs must soften to haze rather than
   alias their creases into a field of scratches. */
export function makeWrapTexture(){
  const t=makeCanvas(256,256,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    /* the body of the sheet: barely there at all */
    g.fillStyle="rgba(222,230,234,0.045)";g.fillRect(0,0,w,h);
    const wrapX=fn=>{ for(const ox of[0,-w,w]) fn(ox); };
    /* THERE ARE NO SOFT BLOOMS HERE, and there must never be. The first pass
       laid down nine radial gradients up to a third of the canvas across as
       "where the sheet lies doubled" — and a 60px soft ellipse at 0.12 alpha
       is not a fold, it is a milky PATCH, which on the bag came out as a
       glowing oval floating over the object inside. Same rule, same reason
       as the cave's silk: alpha is CREASE-shaped, full stop. Everything
       below is a stroke. */
    /* a crease is a WALK, not a line — but an ANGULAR one. The polythene
       here folds and folds back; smooth arcs across a translucent shell read
       as scratches on glass, which is what turned the first bundle into a
       bell jar. Big heading jitter, long steps, hard kinks. */
    const crease=(x,y,ang,len,a,wid)=>{
      const pts=[[x,y]];
      let cx=x, cy=y, ca=ang;
      for(let s=0;s<len;s+=11){
        ca+=(Math.random()-0.5)*1.15;
        cx+=Math.sin(ca)*11; cy+=Math.cos(ca)*11;
        pts.push([cx,cy]);
      }
      wrapX(ox=>{
        for(const[lw,al]of[[wid+2.6,a*0.16],[wid,a]]){
          g.strokeStyle=`rgba(244,249,251,${al})`;g.lineWidth=lw;
          g.lineJoin="miter";g.lineCap="butt";     // a fold has a corner on it
          g.beginPath();g.moveTo(pts[0][0]+ox,pts[0][1]);
          for(let i=1;i<pts.length;i++) g.lineTo(pts[i][0]+ox,pts[i][1]);
          g.stroke();
        }
      });
    };
    /* Heading matters more than count. A field of long near-parallel
       verticals is a HAIRNET, which is what the first pass came out as — so
       most of these run at a real angle, and they are short: a crease is
       where the sheet folded once, not a thread running the height of the
       bundle. */
    for(let i=0;i<26;i++){
      const diag=Math.random()<0.6;
      crease(Math.random()*w, Math.random()*h,
        diag? (Math.random()<0.5?1:-1)*(0.6+Math.random()*0.8) : (Math.random()-0.5)*0.5,
        34+Math.random()*90, 0.22+Math.random()*0.32, 0.8+Math.random()*1.4);
    }
    /* the gather: a few converging on the twist at the top, and no more —
       this family IS parallel by construction, so it has to stay small */
    const apex=Math.random()*w;
    for(let i=0;i<7;i++){
      const x0=Math.random()*w;
      let dx=apex-x0; if(dx>w/2) dx-=w; if(dx<-w/2) dx+=w;
      crease(x0,h*(0.5+Math.random()*0.26),Math.atan2(dx*0.55,-h*0.4),
        40+Math.random()*60, 0.18+Math.random()*0.26, 0.7+Math.random());
    }
    /* fine wrinkle: short, every angle, well under the crease alpha */
    for(let i=0;i<300;i++){
      const x=Math.random()*w,y=Math.random()*h,a=Math.random()*7,l=4+Math.random()*18;
      wrapX(ox=>{
        g.strokeStyle=`rgba(238,244,246,${0.06+Math.random()*0.13})`;g.lineWidth=1;
        g.beginPath();g.moveTo(x+ox,y);g.lineTo(x+ox+Math.cos(a)*l,y+Math.sin(a)*l);g.stroke();
      });
    }
    /* dust settled on the outside, and the grey of a storeroom */
    for(let i=0;i<380;i++){
      wrapX(ox=>{
        g.fillStyle=`rgba(198,202,201,${0.06+Math.random()*0.16})`;
        g.fillRect(Math.random()*w+ox,Math.random()*h,1,1);
      });
    }
    /* storeroom grime, as SMEARS rather than blooms — same rule again */
    for(let i=0;i<26;i++){
      const x=Math.random()*w,y=Math.random()*h,a=Math.random()*7,l=8+Math.random()*26;
      wrapX(ox=>{
        g.strokeStyle=`rgba(112,120,124,${0.05+Math.random()*0.1})`;
        g.lineWidth=1+Math.random()*2.4;
        g.beginPath();g.moveTo(x+ox,y);g.lineTo(x+ox+Math.cos(a)*l,y+Math.sin(a)*l);g.stroke();
      });
    }
    /* somebody started opening one: torn holes, ragged, never a rectangle */
    g.globalCompositeOperation="destination-out";
    for(let i=0;i<3;i++){
      const x=Math.random()*w, y=h*(0.15+Math.random()*0.45);
      wrapX(ox=>{
        g.beginPath();g.moveTo(x+ox,y);
        let tx=x+ox, ty=y, ta=Math.random()*7;
        for(let s=0;s<9;s++){
          ta+=(Math.random()-0.5)*1.6;
          tx+=Math.cos(ta)*(4+Math.random()*11); ty+=Math.sin(ta)*(4+Math.random()*11);
          g.lineTo(tx,ty);
        }
        g.closePath();g.fillStyle="rgba(0,0,0,1)";g.fill();
      });
    }
    g.globalCompositeOperation="source-over";
  });
  t.wrapS=THREE.RepeatWrapping; t.wrapT=THREE.ClampToEdgeWrapping;
  t.anisotropy=4;
  return t;
}
/* the tape holding it shut: frosted, stretched along its length, and dull
   where the adhesive has crept out past the edge */
/* stretch film, as it comes off the roll and round a chair. It is WOUND,
   so what you see is the winding: each turn's edge a crisp pale line where
   the film doubles over the turn below, climbing one band a turn (a helix,
   so it meets itself across the u seam), and the fine streaks stretching
   leaves running along the wind. The body is near-clear — the material's
   edge term (filmCompile) is what gives the sheet a surface. u runs round
   the chair, v from the hem to the fold over the top. */
export const FILM_BANDS=5;
export const texStretchFilm=makeCanvas(512,512,(g,w,h)=>{
  g.clearRect(0,0,w,h);
  g.fillStyle="rgba(230,236,238,0.05)"; g.fillRect(0,0,w,h);
  const bandH=h/FILM_BANDS, rise=bandH/w;           // one band a turn
  const helix=(fn)=>{ for(let b=-1;b<=FILM_BANDS;b++) fn(b*bandH); };
  /* the doubled strip under each turn's edge, and the edge itself */
  helix(y0=>{
    for(const ox of[0,-w,w]){
      g.save(); g.translate(ox,0);
      g.beginPath(); g.moveTo(0,h-y0); g.lineTo(w,h-y0-bandH); g.lineTo(w,h-y0-bandH+bandH*0.32); g.lineTo(0,h-y0+bandH*0.32); g.closePath();
      g.fillStyle="rgba(232,238,240,0.07)"; g.fill();
      g.strokeStyle="rgba(244,248,250,0.5)"; g.lineWidth=1.6;
      g.beginPath(); g.moveTo(0,h-y0); g.lineTo(w,h-y0-bandH); g.stroke();
      g.strokeStyle="rgba(244,248,250,0.14)"; g.lineWidth=5;
      g.beginPath(); g.moveTo(0,h-y0+1.5); g.lineTo(w,h-y0-bandH+1.5); g.stroke();
      g.restore();
    }
  });
  /* stretch streaks, running with the wind */
  for(let i=0;i<900;i++){
    const x=Math.random()*w, y=Math.random()*h, l=10+Math.random()*70;
    for(const ox of[0,-w,w]){
      g.strokeStyle=`rgba(240,246,248,${0.04+Math.random()*0.1})`; g.lineWidth=0.5+Math.random()*0.9;
      g.beginPath(); g.moveTo(x+ox,y); g.lineTo(x+ox+l,y-l*rise); g.stroke();
    }
  }
  /* where it folds over the top rail, the sheet bunches */
  for(let i=0;i<60;i++){
    const x=Math.random()*w, y=Math.random()*h*0.12, a=(Math.random()-0.5)*1.6+Math.PI/2, l=8+Math.random()*30;
    g.strokeStyle=`rgba(244,248,250,${0.12+Math.random()*0.2})`; g.lineWidth=0.8+Math.random();
    g.beginPath(); g.moveTo(x,y); g.lineTo(x+Math.cos(a)*l,y+Math.sin(a)*l); g.stroke();
  }
  /* dust on the outside of it */
  for(let i=0;i<500;i++){ g.fillStyle=`rgba(200,196,184,${0.08+Math.random()*0.16})`; g.fillRect(Math.random()*w,Math.random()*h,1,1); }
});
texStretchFilm.wrapT=THREE.ClampToEdgeWrapping;
texStretchFilm.anisotropy=4;
export const texTape=makeCanvas(128,32,(g,w,h)=>{
  g.fillStyle="rgba(212,204,182,0.72)";g.fillRect(0,0,w,h);
  for(let i=0;i<180;i++){                        // adhesive drawn out into fibres
    const y=Math.random()*h;
    g.fillStyle=`rgba(${Math.random()<0.5?168:238},${Math.random()<0.5?160:234},${Math.random()<0.5?138:214},${0.10+Math.random()*0.2})`;
    g.fillRect(Math.random()*w,y,6+Math.random()*40,1);
  }
  for(let i=0;i<8;i++){                          // trapped air, in lens shapes
    const x=Math.random()*w,y=Math.random()*h,r=2+Math.random()*5;
    const gr=g.createRadialGradient(x,y,0,x,y,r);
    gr.addColorStop(0,"rgba(252,250,240,0.55)");gr.addColorStop(1,"rgba(252,250,240,0)");
    g.fillStyle=gr;g.beginPath();g.ellipse(x,y,r*1.9,r,0,0,7);g.fill();
  }
  g.fillStyle="rgba(150,142,120,0.35)";g.fillRect(0,0,w,1.5);g.fillRect(0,h-1.5,w,1.5);
});
texTape.wrapS=THREE.RepeatWrapping; texTape.wrapT=THREE.ClampToEdgeWrapping;

/* ================= the returns trolley's paintwork =================
   Institutional enamel over sheet steel, TILEABLE at a fixed world scale
   (scaleBoxUV), so an end panel and a 20mm deck lip carry the same finish.
   It is kept BRIGHT and near-neutral on purpose: three cart colours are the
   same map under three different material tints, and a map that multiplies a
   colour has to average high or every truck comes out black.
   Chips are PATHS, never fillRect — a rectangular chip is a decal, not
   damage — and nothing here is unique enough to notice repeating. */
export const texCartPaint=makeCanvas(256,256,(g,w,h)=>{
  g.fillStyle="#c8cbc8";g.fillRect(0,0,w,h);
  /* orange peel: the fine roll of a sprayed enamel */
  for(let i=0;i<2600;i++){
    const v=Math.random()<0.5;
    g.fillStyle=`rgba(${v?176:236},${v?180:240},${v?176:238},${0.05+Math.random()*0.12})`;
    g.beginPath();g.arc(Math.random()*w,Math.random()*h,0.8+Math.random()*1.8,0,7);g.fill();
  }
  /* broad tonal drift so no facet is ever one flat value */
  for(let i=0;i<20;i++){
    const x=Math.random()*w,y=Math.random()*h,r=30+Math.random()*80;
    const gr=g.createRadialGradient(x,y,r*0.1,x,y,r);
    gr.addColorStop(0,Math.random()<0.5?"rgba(160,164,162,0.10)":"rgba(246,248,246,0.10)");
    gr.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();
  }
  /* scratches down to the primer — thin, short, at every angle */
  for(let i=0;i<130;i++){
    const x=Math.random()*w,y=Math.random()*h,a=Math.random()*7,l=4+Math.random()*26;
    g.strokeStyle=`rgba(${118+Math.random()*30|0},${104+Math.random()*26|0},${92+Math.random()*24|0},${0.16+Math.random()*0.3})`;
    g.lineWidth=0.7+Math.random();
    g.beginPath();g.moveTo(x,y);g.lineTo(x+Math.cos(a)*l,y+Math.sin(a)*l);g.stroke();
    g.strokeStyle="rgba(250,252,250,0.18)";g.lineWidth=0.6;
    g.beginPath();g.moveTo(x,y+1);g.lineTo(x+Math.cos(a)*l,y+Math.sin(a)*l+1);g.stroke();
  }
  /* chips: a ragged loop of oxide primer with a bright lifted lip, and a
     bare-steel eye in the deepest few. Sparse — at 512 px/m an end panel
     covers about two tiles, and 58 a tile put a hundred dark specks on it,
     which reads as sandpaper rather than as a truck that has been shoved
     into a shelf end a few thousand times. */
  for(let i=0;i<24;i++){
    const x=Math.random()*w,y=Math.random()*h,r=1.6+Math.random()*3.6;
    const path=()=>{
      g.beginPath();
      for(let k=0;k<=9;k++){
        const a=k/9*Math.PI*2, rr=r*(0.55+Math.random()*0.75);
        const px=x+Math.cos(a)*rr, py=y+Math.sin(a)*rr;
        k? g.lineTo(px,py) : g.moveTo(px,py);
      }
      g.closePath();
    };
    g.fillStyle=`rgba(${128+Math.random()*26|0},${106+Math.random()*22|0},${88+Math.random()*20|0},0.7)`;
    path();g.fill();
    g.strokeStyle="rgba(252,254,252,0.3)";g.lineWidth=0.8;path();g.stroke();
    if(Math.random()<0.35){
      g.fillStyle="rgba(158,164,168,0.65)";
      g.beginPath();g.arc(x,y,r*0.42,0,7);g.fill();
    }
  }
});
texCartPaint.wrapS=texCartPaint.wrapT=THREE.RepeatWrapping;
texCartPaint.anisotropy=4;

/* ================= the display forms' fibreglass =================
   A FITTED map, not a tiling one: u wraps the body, v runs base → neck, so
   the two MOULD PARTING SEAMS are VERTICAL strokes at u=0 and u=0.5 — the
   lathe orientation contract the spider's carapace had to learn. Everything
   else is what forty years does to a painted shell: crazing (short and
   angular; long smooth curves tile into worms and, on a body, read as
   veins), chips down to the dark core, dust caught on the upward faces.
   Bright and near-neutral — two materials tint it light and dark. */
export const texMannequin=makeCanvas(256,512,(g,w,h)=>{
  g.fillStyle="#d6d0c4";g.fillRect(0,0,w,h);
  const wrapX=fn=>{ for(const ox of[0,-w,w]) fn(ox); };
  for(let i=0;i<40;i++){                          // the mottle of an old finish
    const x=Math.random()*w,y=Math.random()*h,r=18+Math.random()*70;
    wrapX(ox=>{
      const gr=g.createRadialGradient(x+ox,y,r*0.1,x+ox,y,r);
      gr.addColorStop(0,Math.random()<0.5?`rgba(168,158,142,${0.05+Math.random()*0.08})`
                                         :`rgba(240,236,226,${0.05+Math.random()*0.08})`);
      gr.addColorStop(1,"rgba(0,0,0,0)");
      g.fillStyle=gr;g.beginPath();g.arc(x+ox,y,r,0,7);g.fill();
    });
  }
  /* dust on the shoulders (high v), grime gathered at the hip cut (low v) */
  let gr=g.createLinearGradient(0,h*0.72,0,h);
  gr.addColorStop(0,"rgba(228,224,214,0)");gr.addColorStop(1,"rgba(228,224,214,0.22)");
  g.fillStyle=gr;g.fillRect(0,h*0.72,w,h*0.28);
  gr=g.createLinearGradient(0,h*0.16,0,0);
  gr.addColorStop(0,"rgba(96,88,74,0)");gr.addColorStop(1,"rgba(96,88,74,0.20)");
  g.fillStyle=gr;g.fillRect(0,0,w,h*0.16);
  /* crazing: a mesh of SHORT kinked hairlines, never a long sweep */
  for(let i=0;i<220;i++){
    const x=Math.random()*w, y=Math.random()*h;
    let cx=x, cy=y, a=Math.random()*7;
    wrapX(ox=>{
      g.strokeStyle=`rgba(122,112,96,${0.14+Math.random()*0.26})`;g.lineWidth=0.7;
      g.beginPath();g.moveTo(cx+ox,cy);
      let px=cx, py=cy, pa=a;
      for(let s=0;s<4;s++){
        pa+=(Math.random()-0.5)*1.5;
        px+=Math.cos(pa)*(3+Math.random()*7); py+=Math.sin(pa)*(3+Math.random()*7);
        g.lineTo(px+ox,py);
      }
      g.stroke();
    });
  }
  /* chips down to the darker core, with a lifted lip. Sparse: 34 of them
     drawn three times each for the u-wrap put a hundred dark specks on a
     body, and a hundred dark specks on a pale shell is not damage, it is
     flies. */
  for(let i=0;i<15;i++){
    const x=Math.random()*w,y=Math.random()*h,r=2+Math.random()*4;
    wrapX(ox=>{
      g.beginPath();
      for(let k=0;k<=8;k++){
        const a=k/8*Math.PI*2, rr=r*(0.5+Math.random()*0.8);
        const px=x+ox+Math.cos(a)*rr, py=y+Math.sin(a)*rr;
        k? g.lineTo(px,py) : g.moveTo(px,py);
      }
      g.closePath();
      g.fillStyle=`rgba(${128+Math.random()*26|0},${118+Math.random()*22|0},${102+Math.random()*20|0},0.52)`;g.fill();
      g.strokeStyle="rgba(252,250,244,0.30)";g.lineWidth=0.7;g.stroke();
    });
  }
  /* the two mould seams, wavering slightly the way a hand-finished one does */
  for(const sx of[0,w/2]){
    let x=sx;
    for(let y=0;y<h;y+=4){
      x+=(Math.random()-0.5)*0.7; x=sx+Math.max(-2,Math.min(2,x-sx));
      wrapX(ox=>{
        g.fillStyle="rgba(128,118,102,0.36)";g.fillRect(x+ox,y,1.1,4.2);
        g.fillStyle="rgba(250,248,242,0.24)";g.fillRect(x+ox+1.1,y,0.9,4.2);
      });
    }
  }
  /* the maker's stamp, low on the hip where a real form carries it */
  g.save();
  g.translate(w*0.22,h*0.07);g.rotate(-0.05);
  g.fillStyle="rgba(96,88,74,0.5)";g.font="bold 11px Courier New";g.textAlign="center";
  g.fillText("FORM 7 · SIZE ∅",0,0);
  g.restore();
});
texMannequin.wrapS=THREE.RepeatWrapping; texMannequin.wrapT=THREE.ClampToEdgeWrapping;
texMannequin.anisotropy=4;

/* cut a vertical strip [u0,u1] out of a colony texture — used when a colony
   overhangs its wall section and continues around a corner. flip mirrors the
   strip for wrap planes whose u-axis runs back toward the fold, so the
   growth stays pixel-continuous across the corner. */
export function sliceTexture(tex,u0,u1,flip=false){
  const src=tex.image;
  const sw=Math.max(2,Math.round(src.width*(u1-u0)));
  const c=document.createElement("canvas"); c.width=sw; c.height=src.height;
  const g=c.getContext("2d");
  if(flip){ g.translate(sw,0); g.scale(-1,1); }
  g.drawImage(src, src.width*u0,0,src.width*(u1-u0),src.height, 0,0,sw,src.height);
  const t=new THREE.CanvasTexture(c);
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;
  t.minFilter=THREE.LinearFilter;
  t.generateMipmaps=false;
  return t;
}

texFor(1,2);                          // the cave's rock is also the library stair's treads
/* ================= THE NEST — the cave below ================= */
/* wet karst rock, TILEABLE at a fixed world scale (scaleBoxUV again):
   dark limestone with mineral mottling and seep-streaks that fade in and
   out so the tile seam never betrays itself */
export const texCaveRock = makeCanvas(512,512,(g,w,h)=>{
  /* 512, not 256: the walls are UV'd at 4 m per tile, so 256 gave only
     64 px/m and a facet you stand next to was a smooth gradient. The old
     pass also drew 14 full-width sine curves as "strata" — at this scale
     they tiled into unmistakable dark worms crawling across every wall.
     Rock does not undulate: it fractures. Everything below is either
     multi-scale blotching (so no magnification is ever smooth) or SHORT
     angular joints that carry no repeating rhythm. */
  g.fillStyle="#332f2b";g.fillRect(0,0,w,h);
  const wrap=(fn)=>{ for(const ox of[0,-w,w]) for(const oy of[0,-h,h]) fn(ox,oy); };
  /* 1. broad tonal drift — the biggest scale, keeps whole facets from
     reading as one flat colour. Soft and low-contrast on purpose. */
  for(let i=0;i<26;i++){
    const x=Math.random()*w, y=Math.random()*h, r=60+Math.random()*130;
    const lite=Math.random()<0.45;
    wrap((ox,oy)=>{
      const gr=g.createRadialGradient(x+ox,y+oy,r*0.1,x+ox,y+oy,r);
      gr.addColorStop(0,lite?`rgba(86,79,66,${0.07+Math.random()*0.06})`
                           :`rgba(20,18,15,${0.08+Math.random()*0.07})`);
      gr.addColorStop(1,"rgba(0,0,0,0)");
      g.fillStyle=gr;g.beginPath();g.arc(x+ox,y+oy,r,0,7);g.fill();
    });
  }
  /* 2. mid-scale mineral patches — the mottling you read as "stone" */
  for(let i=0;i<300;i++){
    const x=Math.random()*w, y=Math.random()*h, r=6+Math.random()*26;
    const v=Math.random();
    g.fillStyle=`rgba(${v<0.5?30:82},${v<0.5?28:75},${v<0.5?24:63},${0.05+Math.random()*0.08})`;
    g.beginPath();
    /* irregular blob, not a disc */
    for(let k=0;k<=9;k++){ const a=k/9*Math.PI*2, rr=r*(0.6+Math.random()*0.7);
      const px=x+Math.cos(a)*rr, py=y+Math.sin(a)*rr;
      k?g.lineTo(px,py):g.moveTo(px,py); }
    g.closePath();g.fill();
  }
  /* 3. joints and fractures: short, straight-ish, angular, in a couple of
     dominant directions like real bedding — drawn wrapped so the tile
     seam never cuts one in half */
  for(let fam=0;fam<3;fam++){
    const base=Math.random()*Math.PI;
    for(let i=0;i<26;i++){
      const a=base+(Math.random()-0.5)*0.55;
      const len=w*(0.06+Math.random()*0.20);
      const x0=Math.random()*w, y0=Math.random()*h;
      const segs=2+Math.floor(Math.random()*3);
      const dark=0.10+Math.random()*0.16;
      wrap((ox,oy)=>{
        g.strokeStyle=`rgba(14,12,10,${dark})`;
        g.lineWidth=0.6+Math.random()*1.3;
        g.beginPath();g.moveTo(x0+ox,y0+oy);
        let cx=x0+ox, cy=y0+oy, aa=a;
        for(let s=0;s<segs;s++){                 // kinked, never curved
          aa+=(Math.random()-0.5)*0.5;
          cx+=Math.cos(aa)*len/segs; cy+=Math.sin(aa)*len/segs;
          g.lineTo(cx,cy);
        }
        g.stroke();
        /* the pale lip where the fracture face catches light */
        g.strokeStyle=`rgba(122,114,96,${dark*0.5})`;
        g.lineWidth=0.5; g.beginPath();
        g.moveTo(x0+ox+1,y0+oy+1); g.lineTo(cx+1,cy+1); g.stroke();
      });
    }
  }
  /* 4. seep streaks (fade both ends — seam-safe), fewer and fainter */
  for(let i=0;i<9;i++){
    const x=Math.random()*w, ww=4+Math.random()*16, y0=Math.random()*h*0.5;
    const gr=g.createLinearGradient(0,y0,0,y0+h*0.5);
    const a=0.05+Math.random()*0.08;
    gr.addColorStop(0,"rgba(14,16,14,0)");
    gr.addColorStop(0.5,`rgba(14,16,14,${a})`);
    gr.addColorStop(1,"rgba(14,16,14,0)");
    g.fillStyle=gr;g.fillRect(x,y0,ww,h*0.5);
  }
  /* 5. grain: the close-up layer. Cheap, and the reason a facet you press
     your face against still has something to look at. */
  for(let i=0;i<7000;i++){
    const v=Math.random();
    g.fillStyle=`rgba(${v<0.5?24:96},${v<0.5?22:88},${v<0.5?18:74},${0.05+Math.random()*0.12})`;
    g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*2,1+Math.random()*2);
  }
  /* 6. pits and chips — small dark spots with a bright lower lip */
  for(let i=0;i<220;i++){
    const x=Math.random()*w, y=Math.random()*h, r=1+Math.random()*3.5;
    g.fillStyle=`rgba(16,14,12,${0.14+Math.random()*0.2})`;
    g.beginPath();g.arc(x,y,r,0,7);g.fill();
    g.fillStyle=`rgba(120,112,94,${0.08+Math.random()*0.12})`;
    g.beginPath();g.arc(x+r*0.4,y+r*0.5,r*0.55,0,7);g.fill();
  }
});
texFor(2);
/* ---- the silk family: four textures for THE NEST's web system ----
   All alpha-on-transparency; the geometry they dress is 3D (sagging
   sheets, fans, funnels, strands), so these only carry the weave.

   The rule these all obey: ALPHA IS THREAD-SHAPED. Nothing here paints a
   broad translucent fill — a fill is what turned a sheet web into a pane
   of dirty glass hanging in the air. Every pixel that is not on a thread
   is fully clear, and the sheets fade out at their border so the quad's
   own rectangle never shows up as an edge. Mipmaps are ON (these are all
   power-of-two): a metre of 1px threads seen from 20m should soften into
   grey haze the way a real web does, not crawl and sparkle. */
const silkClamp=t=>{
  t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;
  t.minFilter=THREE.LinearMipmapLinearFilter; t.magFilter=THREE.LinearFilter;
  t.generateMipmaps=true; t.anisotropy=4;
  t.premultiplyAlpha=true;                   // the ink's angle has to average by how much thread there is
  return t;
};
/* a thread's colour is its DIRECTION, not its colour (all silk is one colour):
   the angle doubled, as cos/sin in R/G, so the silk shader can light each one
   along its length and a mip of many crossing threads averages to "no
   direction" by itself. dx,dy in canvas pixels; the canvas runs down, v up */
const silkInk=(dx,dy,a)=>{ const t=2*Math.atan2(-dy,dx);
  return `rgba(${Math.round(127.5+127.5*Math.cos(t))},${Math.round(127.5+127.5*Math.sin(t))},230,${a})`; };
const SILK_MOTE=a=>`rgba(128,128,230,${a})`;
/* one slightly wavering thread from a to b — silk never runs dead straight */
function silkThread(g,x0,y0,x1,y1,a,lw,waver){
  const dx=x1-x0, dy=y1-y0, L=Math.hypot(dx,dy)||1;
  const nx=-dy/L, ny=dx/L, ph=Math.random()*9;
  g.strokeStyle=silkInk(dx,dy,a); g.lineWidth=lw;
  g.beginPath(); g.moveTo(x0,y0);
  const seg=Math.max(3,Math.round(L/9));
  for(let i=1;i<=seg;i++){
    const t=i/seg, s=Math.sin(t*Math.PI)*(waver||0)*Math.sin(ph+t*4.1);
    g.lineTo(x0+dx*t+nx*s, y0+dy*t+ny*s);
  }
  g.stroke();
}
/* DEW: beads of condensation strung along a thread — a short chain of
   bright pinpoints, the thing that makes silk glitter when a
   lamp swings past. Drawn in whatever space the canvas is scaled to. */
function silkDew(g,w,h,chains){
  for(let i=0;i<chains;i++){
    const x=Math.random()*w, y=Math.random()*h, a=Math.random()*Math.PI*2, n=3+Math.floor(Math.random()*7);
    const gap=2.2+Math.random()*3.5;
    for(let k=0;k<n;k++){
      const bx=x+Math.cos(a)*gap*k+(Math.random()-0.5)*0.6, by=y+Math.sin(a)*gap*k+(Math.random()-0.5)*0.6;
      const r=0.35+Math.random()*0.75;
      g.fillStyle=SILK_MOTE(0.55+Math.random()*0.4); g.beginPath(); g.arc(bx,by,r,0,7); g.fill();
    }
  }
}
/* fade the border so a sheet dissolves instead of ending on the quad's edge */
function silkFeather(g,w,h,inset){
  g.globalCompositeOperation="destination-out";
  const band=(x,y,ww,hh,x0,y0,x1,y1)=>{
    const gr=g.createLinearGradient(x0,y0,x1,y1);
    gr.addColorStop(0,"rgba(0,0,0,1)"); gr.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=gr; g.fillRect(x,y,ww,hh);
  };
  band(0,0,w,inset, 0,0,0,inset);            // top
  band(0,h-inset,w,inset, 0,h,0,h-inset);    // bottom
  band(0,0,inset,h, 0,0,inset,0);            // left
  band(w-inset,0,inset,h, w,0,w-inset,0);    // right
  g.globalCompositeOperation="source-over";
}
/* a woven silk sheet: a real tangle — long anchor lines spanning the panel,
   a dense drift of cross-threads caught between them, and the small snarls
   where the weave doubled back on itself. torn=true punches the big ragged
   pass-through something left when it went through (the squeeze veils). */
export function makeWebSheetTexture(torn){
  /* 512 drawn in 256 units: the same web, twice as crisp */
  return silkClamp(makeCanvas(512,512,(g,W,H)=>{
    g.clearRect(0,0,W,H); g.scale(2,2);
    const w=256, h=256;
    g.lineCap="round";
    /* 1. anchor lines: long, taut, spanning the sheet in two loose families */
    for(let L=0;L<2;L++){
      const baseA=Math.random()*Math.PI;
      for(let i=0;i<11;i++){
        const a=baseA+(Math.random()-0.5)*0.42, len=w*(1.1+Math.random()*0.5);
        const cx=Math.random()*w, cy=Math.random()*h;
        silkThread(g, cx-Math.cos(a)*len/2, cy-Math.sin(a)*len/2,
                      cx+Math.cos(a)*len/2, cy+Math.sin(a)*len/2,
                   0.20+Math.random()*0.22, 0.7+Math.random()*0.5, 5+Math.random()*7);
      }
    }
    /* 2. the drift: many fine cross-threads at every angle — this is the
       body of the web, and it is all line, no fill */
    for(let i=0;i<150;i++){
      const a=Math.random()*Math.PI*2, len=w*(0.16+Math.random()*0.5);
      const cx=Math.random()*w, cy=Math.random()*h;
      silkThread(g, cx, cy, cx+Math.cos(a)*len, cy+Math.sin(a)*len,
                 0.07+Math.random()*0.14, 0.45+Math.random()*0.45, 3+Math.random()*6);
    }
    /* 3. snarls: little knots where the weave is old and doubled */
    for(let k=0;k<9;k++){
      const sx=Math.random()*w, sy=Math.random()*h, r=7+Math.random()*17;
      for(let i=0;i<11;i++){
        const a0=Math.random()*7, a1=a0+1.4+Math.random()*3;
        silkThread(g, sx+Math.cos(a0)*r*Math.random(), sy+Math.sin(a0)*r*Math.random(),
                      sx+Math.cos(a1)*r, sy+Math.sin(a1)*r,
                   0.10+Math.random()*0.16, 0.5+Math.random()*0.5, 2);
      }
    }
    /* 4. what the web caught: motes strung ON the threads, tiny and few */
    for(let i=0;i<26;i++){
      g.fillStyle=SILK_MOTE(0.14+Math.random()*0.22);
      g.beginPath();g.arc(Math.random()*w,Math.random()*h,0.6+Math.random()*1.5,0,7);g.fill();
    }
    /* 5. bite holes and the torn pass-through */
    g.globalCompositeOperation="destination-out";
    const bite=(x,y,r)=>{const gr=g.createRadialGradient(x,y,r*0.25,x,y,r);
      gr.addColorStop(0,"rgba(0,0,0,1)");gr.addColorStop(1,"rgba(0,0,0,0)");
      g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();};
    for(let i=0;i<(torn?5:9);i++) bite(Math.random()*w,Math.random()*h,7+Math.random()*17);
    let hx=0,hy=0;
    if(torn){
      hx=w*(0.35+Math.random()*0.3); hy=h*(0.35+Math.random()*0.3);
      for(let i=0;i<11;i++) bite(hx+(Math.random()-0.5)*62, hy+(Math.random()-0.5)*54, 20+Math.random()*30);
    }
    g.globalCompositeOperation="source-over";
    /* 6. frayed ends waving into the hole */
    if(torn) for(let i=0;i<14;i++){
      const a=Math.random()*Math.PI*2, r0=52+Math.random()*22;
      silkThread(g, hx+Math.cos(a)*r0, hy+Math.sin(a)*r0,
                    hx+Math.cos(a)*(r0-18-Math.random()*16)+(Math.random()-0.5)*12,
                    hy+Math.sin(a)*(r0-18-Math.random()*16)+(Math.random()-0.5)*12,
                 0.24+Math.random()*0.2, 0.6, 3);
    }
    silkDew(g,w,h,torn? 8:16);
    silkFeather(g,w,h,26);
  }));
}
/* a corner cobweb fan: anchored along the TOP edge, radial anchor threads
   dropping into sagging capture rows — the geometry pins that edge into a
   wall/ceiling junction, so the fan genuinely hangs off it. */
export function makeCobwebTexture(){
  return silkClamp(makeCanvas(512,512,(g,W,H)=>{
    g.clearRect(0,0,W,H); g.scale(2,2);
    const w=256, h=256;
    g.lineCap="round";
    const cx=w*(0.35+Math.random()*0.3), cy=0;
    const n=11+Math.floor(Math.random()*6), angs=[];
    for(let i=0;i<n;i++) angs.push((i+0.5)/n*Math.PI*0.94+0.03*Math.PI+(Math.random()-0.5)*0.1);
    const maxR=h*(0.82+Math.random()*0.22);
    const rr=[];
    for(const a of angs){                         // radial anchor threads
      const len=maxR*(0.72+Math.random()*0.36); rr.push(len);
      silkThread(g,cx,cy,cx+Math.cos(a)*len,cy+Math.sin(a)*len,
                 0.22+Math.random()*0.2, 0.7+Math.random()*0.5, 5);
    }
    for(let r=10;r<maxR;r+=6+Math.random()*9+r*0.05){   // sagging capture rows
      for(let i=0;i<angs.length-1;i++){
        if(Math.random()<0.2) continue;           // gaps where rows broke
        if(r>rr[i]||r>rr[i+1]) continue;          // rows stop with their anchors
        const x0=cx+Math.cos(angs[i])*r,   y0=cy+Math.sin(angs[i])*r;
        const x1=cx+Math.cos(angs[i+1])*r, y1=cy+Math.sin(angs[i+1])*r;
        const mx=(x0+x1)/2, my=(y0+y1)/2+r*0.14;  // the sag between anchors
        g.strokeStyle=silkInk(x1-x0,y1-y0,0.12+Math.random()*0.16);
        g.lineWidth=0.5+Math.random()*0.35;
        g.beginPath();g.moveTo(x0,y0);g.quadraticCurveTo(mx,my,x1,y1);g.stroke();
      }
    }
    for(let i=0;i<10;i++){                        // broken threads curling off the rim
      const j=Math.floor(Math.random()*angs.length), a=angs[j];
      const r=rr[j]*(0.8+Math.random()*0.22);
      const x=cx+Math.cos(a)*r, y=cy+Math.sin(a)*r;
      silkThread(g,x,y,x+(Math.random()-0.5)*22,y+12+Math.random()*20,
                 0.12+Math.random()*0.12, 0.55, 4);
    }
    for(let i=0;i<14;i++){                        // dust caught in the rows
      g.fillStyle=SILK_MOTE(0.12+Math.random()*0.16);
      g.beginPath();g.arc(cx+(Math.random()-0.5)*w*0.8, Math.random()*h*0.75, 0.6+Math.random()*1.5,0,7);g.fill();
    }
    silkDew(g,w,h*0.8,10);
    silkFeather(g,w,h,20);
  }));
}
/* guy-line strands: a couple of wavering threads with silk-wrapped beads,
   drawn tall for thin quads strung point-to-point in 3D. Kept dim — a lit
   guy-line at full white reads as a wire, or worse, a scratch on the lens. */
export function makeStrandTexture(){
  return silkClamp(makeCanvas(32,256,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    g.lineCap="round";
    const n=2+Math.floor(Math.random()*2);
    for(let i=0;i<n;i++){
      const x0=w*(0.36+Math.random()*0.28);
      /* a soft halo under the core so the thread has a little body */
      for(const[lw,al]of[[2.6,0.03],[1.0,0.30+Math.random()*0.16]]){
        g.strokeStyle=silkInk(0,1,al); g.lineWidth=lw;
        g.beginPath();g.moveTo(x0,0);
        for(let y=8;y<=h;y+=8) g.lineTo(x0+Math.sin(y*0.03+i*3)*2.4,y);
        g.stroke();
      }
    }
    for(let i=0;i<7;i++){                         // beads of wrapped debris
      g.fillStyle=SILK_MOTE(0.20+Math.random()*0.22);
      g.beginPath();g.arc(w*0.5+(Math.random()-0.5)*7,Math.random()*h,0.7+Math.random()*1.5,0,7);g.fill();
    }
  }));
}
/* the funnel weave: wraps a lathe (u repeats around it), dense circular
   rows at the throat (v=0, canvas bottom) fraying apart toward the rim.
   Deliberately open: this dresses a closed lathe, so anything approaching
   a solid alpha turns a funnel retreat into a ceramic cone. */
export function makeFunnelTexture(){
  const t=makeCanvas(256,128,(g,w,h)=>{
    g.clearRect(0,0,w,h);
    g.lineCap="round";
    for(let i=0;i<64;i++){               // circular rows, throat-dense
      const y0=h-Math.pow(Math.random(),1.9)*h;
      const dens=y0/h;                   // 1 at the throat, 0 at the rim
      g.strokeStyle=silkInk(1,0,0.04+dens*(0.09+Math.random()*0.15));
      g.lineWidth=0.45+Math.random()*0.6;
      g.beginPath();g.moveTo(0,y0+Math.sin(i)*2.2);
      for(let x=8;x<=w;x+=8) g.lineTo(x, y0+Math.sin(x*(Math.PI*4/w)+i)*2.2);
      g.stroke();
    }
    for(let i=0;i<18;i++){               // radial support strands (wrap-safe)
      const x0=Math.random()*w, drift=(Math.random()-0.5)*16;
      g.strokeStyle=silkInk(0,1,0.10+Math.random()*0.12); g.lineWidth=0.55;
      for(const off of[0,-w,w]){
        g.beginPath();g.moveTo(x0+off,h);g.lineTo(x0+off+drift,0);g.stroke();
      }
    }
    /* the rim frays away to nothing — no hard lathe edge in the air */
    g.globalCompositeOperation="destination-out";
    const gr=g.createLinearGradient(0,0,0,h*0.46);
    gr.addColorStop(0,"rgba(0,0,0,1)"); gr.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=gr; g.fillRect(0,0,w,h*0.46);
    for(let i=0;i<14;i++){
      g.fillStyle="rgba(0,0,0,0.9)";
      g.beginPath();g.arc(Math.random()*w,h*0.42+Math.random()*20,7+Math.random()*13,0,7);g.fill();
    }
    g.globalCompositeOperation="source-over";
  });
  t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearMipmapLinearFilter; t.premultiplyAlpha=true;
  t.generateMipmaps=true; t.anisotropy=4;   // wrapS stays repeating for the lathe
  return t;
}
/* the fungus SKIN atlas: one diffuse + one emissive canvas, laid out as seven
   horizontal strips that the cave's mushrooms UV into (u wraps around a
   lathe, or across a bracket's fan; v runs along the strip):
     STEM   pale fibrous flesh; a few glow threads, a bloom where the gills meet
     GILL   radial slits under a toadstool cap; the brightest glow
     CAP    a toadstool's top: dark umber centre, pale margin, scattered scales
     BULB   puffball / coral-tip skin: pores, a bright crown
     CONK   a bracket's top: concentric growth zones and a pale growing margin
     PORE   a bracket's underside: a field of glowing pores, densest at the margin
     CORD   mycelium: dark, fibrous, a thread of light down the middle
   The caps and the conk tops are MATTE and barely glow: the first skin put
   a broad emissive rim on every cap, and under the lantern's highlight the
   toadstools read as glass bubbles. The light lives in the gills and pores.
   Strips carry bleed guards, so the atlas can mipmap. */
export const FUNGUS_STRIPS={STEM:[0.022,0.122],GILL:[0.162,0.262],CAP:[0.302,0.402],
  BULB:[0.442,0.542],CONK:[0.582,0.722],PORE:[0.762,0.862],CORD:[0.902,0.978]};
export function makeFungusSkin(){
  const S=512, B=FUNGUS_STRIPS;
  /* a strip's canvas-y extent, with bleed so a mip never samples a neighbour */
  const band=(k,bl=6)=>{ const [v0,v1]=B[k]; const y0=(1-v1)*S-bl, y1=(1-v0)*S+bl; return [y0,y1-y0]; };
  const dots=(g,x0,y,w,hh,n,r0,r1,col)=>{ for(let i=0;i<n;i++){ g.fillStyle=col(Math.random());
    g.beginPath(); g.arc(x0+Math.random()*w,y+Math.random()*hh,r0+Math.random()*(r1-r0),0,7); g.fill(); } };
  const map=makeCanvas(S,S,(g,w,h)=>{
    g.fillStyle="#1e2224";g.fillRect(0,0,w,h);
    { const [y,hh]=band("STEM");
      const gr=g.createLinearGradient(0,y,0,y+hh); gr.addColorStop(0,"#767c72"); gr.addColorStop(1,"#4b4e47");
      g.fillStyle=gr; g.fillRect(0,y,w,hh);
      for(let i=0;i<160;i++){ const x=Math.random()*w, lite=Math.random()<0.5;
        g.fillStyle=lite?`rgba(176,188,182,${0.10+Math.random()*0.14})`:`rgba(52,62,58,${0.12+Math.random()*0.18})`;
        g.fillRect(x,y,0.8+Math.random()*2,hh); } }
    { const [y,hh]=band("GILL");
      g.fillStyle="#56625f"; g.fillRect(0,y,w,hh);
      for(let x=0;x<w;x+=2.2+Math.random()*2.6){
        g.fillStyle=`rgba(30,38,38,${0.55+Math.random()*0.3})`; g.fillRect(x,y,1.1+Math.random(),hh);
        if(Math.random()<0.3){ g.fillStyle="rgba(136,150,146,0.35)"; g.fillRect(x+1.5,y,0.8,hh); } } }
    { const [y,hh]=band("CAP");              // v runs rim (bottom of band) to crown (top)
      const gr=g.createLinearGradient(0,y+hh,0,y);
      gr.addColorStop(0,"#78735f"); gr.addColorStop(0.3,"#4d4739"); gr.addColorStop(1,"#2a251d");
      g.fillStyle=gr; g.fillRect(0,y,w,hh);
      for(let i=0;i<220;i++){                // radial striation at the margin
        const x=Math.random()*w; g.fillStyle=`rgba(40,36,30,${0.06+Math.random()*0.1})`;
        g.fillRect(x,y+hh*0.55,0.8,hh*0.45); }
      for(let i=0;i<140;i++){                // scales, bigger toward the crown
        const t=Math.random(), yy=y+t*hh, r=0.8+(1-t)*2.6*Math.random();
        g.fillStyle=`rgba(${150+Math.random()*40|0},${146+Math.random()*34|0},${126+Math.random()*28|0},${0.18+Math.random()*0.3})`;
        g.beginPath(); g.ellipse(Math.random()*w,yy,r*1.3,r*0.8,0,0,7); g.fill(); } }
    { const [y,hh]=band("BULB");
      const gr=g.createLinearGradient(0,y,0,y+hh); gr.addColorStop(0,"#6f7469"); gr.addColorStop(1,"#4a4d45");
      g.fillStyle=gr; g.fillRect(0,y,w,hh);
      dots(g,0,y,w,hh,260,0.7,2.0,()=>`rgba(48,58,55,${0.25+Math.random()*0.3})`); }
    { const [y,hh]=band("CONK");             // v: margin (bottom of band) to the wall (top)
      const gr=g.createLinearGradient(0,y+hh,0,y);
      gr.addColorStop(0,"#6e6550"); gr.addColorStop(0.3,"#4a4232"); gr.addColorStop(1,"#26221b");
      g.fillStyle=gr; g.fillRect(0,y,w,hh);
      /* growth zones: rings round the fan that wander and break — ruled
         straight they were the stripes on a thrown pot */
      for(let yy=y+2;yy<y+hh;){
        const bh=3+Math.random()*7, v=Math.random(), p1=Math.random()*7, p2=Math.random()*7;
        const wy=x=>yy+1.5*Math.sin(x/w*Math.PI*6+p1)+1.0*Math.sin(x/w*Math.PI*14+p2);
        g.lineWidth=bh*(0.4+Math.random()*0.5);
        g.strokeStyle=v<0.45?`rgba(112,100,74,${0.18+Math.random()*0.2})`:`rgba(28,25,19,${0.25+Math.random()*0.25})`;
        for(let x0=0;x0<w;){ const L=40+Math.random()*170; g.beginPath(); g.moveTo(x0,wy(x0));
          for(let x=x0+16;x<=Math.min(w,x0+L);x+=16) g.lineTo(x,wy(x)); g.stroke(); x0+=L+Math.random()*26; }
        yy+=bh; }
      for(let i=0;i<150;i++){                // wrinkles running out to the margin
        g.fillStyle=`rgba(${Math.random()<0.5?"24,21,16":"128,116,88"},${0.05+Math.random()*0.12})`;
        g.fillRect(Math.random()*w,y+hh*Math.random()*0.6,0.8+Math.random()*1.6,hh*(0.2+Math.random()*0.4)); }
      const mg=g.createLinearGradient(0,y+hh,0,y+hh*0.8);   // the pale growing margin
      mg.addColorStop(0,"rgba(150,142,116,0.8)"); mg.addColorStop(1,"rgba(150,142,116,0)");
      g.fillStyle=mg; g.fillRect(0,y+hh*0.8,w,hh*0.2+6); }
    { const [y,hh]=band("PORE");             // the pores themselves are the shader's (fungusCompile)
      const gr=g.createLinearGradient(0,y+hh,0,y); gr.addColorStop(0,"#77766a"); gr.addColorStop(1,"#48463d");
      g.fillStyle=gr; g.fillRect(0,y,w,hh); }
    { const [y,hh]=band("CORD");
      g.fillStyle="#3a3934"; g.fillRect(0,y,w,hh);
      for(let i=0;i<120;i++){ const d=Math.random()<0.5;
        g.fillStyle=`rgba(${d?20:92},${d?20:90},${d?18:80},${0.2+Math.random()*0.2})`;
        g.fillRect(Math.random()*w,y+Math.random()*hh,4+Math.random()*16,0.8); } }
  });
  const emit=makeCanvas(S,S,(g,w,h)=>{
    g.fillStyle="#000";g.fillRect(0,0,w,h);
    { const [y,hh]=band("STEM");
      for(let i=0;i<22;i++){ g.fillStyle=`rgba(40,130,150,${0.12+Math.random()*0.14})`;
        g.fillRect(Math.random()*w,y,0.8+Math.random(),hh); }
      const gr=g.createLinearGradient(0,y,0,y+12); gr.addColorStop(0,"rgba(70,180,200,0.4)"); gr.addColorStop(1,"rgba(70,180,200,0)");
      g.fillStyle=gr; g.fillRect(0,y,w,12); }
    { const [y,hh]=band("GILL");
      g.fillStyle="rgba(42,115,135,0.5)"; g.fillRect(0,y,w,hh);
      for(let x=0;x<w;x+=2.2+Math.random()*2.6){
        g.fillStyle=Math.random()<0.6?`rgba(170,242,255,${0.8+Math.random()*0.2})`:`rgba(110,210,235,${0.55+Math.random()*0.25})`;
        g.fillRect(x,y,0.9+Math.random()*0.8,hh); } }
    { const [y,hh]=band("CAP");              // a hairline at the rim, a few spores
      const gr=g.createLinearGradient(0,y+hh,0,y+hh*0.86);
      gr.addColorStop(0,"rgba(115,222,242,0.75)"); gr.addColorStop(1,"rgba(115,222,242,0)");
      g.fillStyle=gr; g.fillRect(0,y+hh*0.86,w,hh*0.14+6);
      /* the gills' light coming through the thin of the cap, in rays between them */
      for(let i=0;i<190;i++){ const x=Math.random()*w, L=hh*(0.18+0.42*Math.random()*Math.random()), a=0.10+Math.random()*0.26;
        const rg=g.createLinearGradient(0,y+hh,0,y+hh-L);
        rg.addColorStop(0,`rgba(96,206,226,${a})`); rg.addColorStop(1,"rgba(96,206,226,0)");
        g.fillStyle=rg; g.fillRect(x,y+hh-L,0.8+Math.random()*2.2,L+6); } }
    { const [y,hh]=band("BULB");
      const gr=g.createLinearGradient(0,y,0,y+hh);
      gr.addColorStop(0,"rgba(140,235,255,0.80)"); gr.addColorStop(0.45,"rgba(64,160,186,0.42)"); gr.addColorStop(1,"rgba(24,72,90,0.25)");
      g.fillStyle=gr; g.fillRect(0,y,w,hh); }
    { const [y,hh]=band("CONK");             // only the growing margin glows
      const gr=g.createLinearGradient(0,y+hh,0,y+hh*0.84);
      gr.addColorStop(0,"rgba(120,226,244,0.75)"); gr.addColorStop(1,"rgba(120,226,244,0)");
      g.fillStyle=gr; g.fillRect(0,y+hh*0.84,w,hh*0.16+6);
      dots(g,0,y,w,hh,60,0.5,1.0,()=>`rgba(120,226,244,${0.08+Math.random()*0.12})`); }
    { const [y,hh]=band("PORE");             // a lit field of pores, brightest at the margin
      const gr=g.createLinearGradient(0,y+hh,0,y);
      gr.addColorStop(0,"rgb(74,178,200)"); gr.addColorStop(0.5,"rgb(58,142,162)"); gr.addColorStop(1,"rgb(22,60,72)");
      g.fillStyle=gr; g.fillRect(0,y,w,hh); }
    { const [y,hh]=band("CORD");
      g.fillStyle="rgba(50,150,170,0.5)"; g.fillRect(0,y+hh*0.44,w,hh*0.12);
      for(let i=0;i<40;i++){ g.fillStyle=`rgba(120,220,240,${0.3+Math.random()*0.4})`;
        g.fillRect(Math.random()*w,y+hh*0.45,2+Math.random()*6,hh*0.1); } }
  });
  for(const t of[map,emit]){
    t.wrapS=THREE.RepeatWrapping; t.wrapT=THREE.ClampToEdgeWrapping;
    t.minFilter=THREE.LinearMipmapLinearFilter; t.generateMipmaps=true; t.anisotropy=4;
  }
  return {map,emit};
}

texFor(1,2);
/* ================= the spider — shared by THE END and THE NEST =================
   Chitin is not plastic. It is layered and waxy, darker along the sclerotised
   seams, pitted with the sockets every bristle grows out of, and HAIRED — a
   short pile over everything that runs one way, like a pelt.
   UV contract (the mesh builds to match):
     · abdomen / carapace are LATHES rotated onto the body axis, so u runs
       around the body with u=0.5 on the DORSAL midline (u=0/1 is the belly),
       and v runs front → rear. A stroke along v is a line running nose to
       tail; a stroke along u is a RING.
     · the legs and palps are SWEEPS: v runs down the whole limb in metres
       (one repeat per 1.5m) and u around it, with u=0 on the dorsal side.
       Annulation lives in vertex colour, not here — a band printed into a
       map that repeats every 1.5m lands at the same place on every segment
       whatever its length. */
const chitinSpeck=(g,w,h,n,al)=>{
  for(let i=0;i<n;i++){
    const v=Math.random(), x=Math.random()*w, y=Math.random()*h, r=0.5+Math.random()*0.9;
    g.fillStyle=`rgba(${v<0.5?6:70},${v<0.5?5:66},${v<0.5?4:60},${al*(0.4+Math.random())})`;
    g.beginPath();g.arc(x,y,r,0,7);g.fill();
  }
};
/* bristle sockets: a dark pit with a pale rim, the texture that makes a
   carapace read as living cuticle instead of painted shell */
const chitinPores=(g,w,h,n)=>{
  for(let i=0;i<n;i++){
    const x=Math.random()*w, y=Math.random()*h, r=0.8+Math.random()*1.7;
    g.fillStyle=`rgba(4,3,2,${0.30+Math.random()*0.35})`;
    g.beginPath();g.arc(x,y,r,0,7);g.fill();
    g.fillStyle=`rgba(92,88,80,${0.10+Math.random()*0.16})`;
    g.beginPath();g.arc(x-r*0.35,y-r*0.4,r*0.5,0,7);g.fill();
  }
};
/* the pile: short strokes all laid the same way (along v, nose to tail) —
   what makes a dark surface read as hair rather than as rubber */
const chitinPile=(g,w,h,n,len,al)=>{
  g.lineCap="round";
  for(let i=0;i<n;i++){
    const x=Math.random()*w, y=Math.random()*h, l=len*(0.5+Math.random());
    const lt=Math.random()<0.55;
    g.strokeStyle=lt? `rgba(90,88,84,${al*(0.5+Math.random())})` : `rgba(2,2,1,${al*1.4*(0.5+Math.random())})`;
    g.lineWidth=0.6+Math.random()*0.8;
    g.beginPath();g.moveTo(x,y);g.lineTo(x+(Math.random()-0.5)*2,y+l);g.stroke();
  }
};
/* a soft blotch drawn wrapped in u, so the seam of the lathe never shows */
const wrapBlot=(g,w,x,y,r,rgba)=>{
  for(const ox of[-w,0,w]){
    const gr=g.createRadialGradient(x+ox,y,0.5,x+ox,y,r);
    gr.addColorStop(0,rgba);gr.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=gr;g.beginPath();g.arc(x+ox,y,r,0,7);g.fill();
  }
};
/* the abdomen: near-black cuticle under a folium — the pale jagged
   heart-marking down the dorsal midline — with the belly's anatomy on the
   ventral side where it belongs: book-lung covers and the epigastric
   furrow at the front, the spinneret field darkening at the tail. */
export const texSpiderAbd = makeCanvas(512,512,(g,w,h)=>{
  g.fillStyle="#0f0e0d";g.fillRect(0,0,w,h);
  /* metre-scale mottle first: an even field is a product swatch */
  for(let i=0;i<46;i++){
    const lt=Math.random()<0.5;
    wrapBlot(g,w,Math.random()*w,Math.random()*h,30+Math.random()*60,
      lt? `rgba(64,58,50,${0.05+Math.random()*0.06})` : `rgba(0,0,0,${0.10+Math.random()*0.12})`);
  }
  /* the belly (u at the edges) is darker and duller than the back */
  for(const x0 of[0,w*0.8]){
    const gr=g.createLinearGradient(x0,0,x0+w*0.2,0);
    gr.addColorStop(0,x0?"rgba(0,0,0,0)":"rgba(0,0,0,0.55)");
    gr.addColorStop(1,x0?"rgba(0,0,0,0.55)":"rgba(0,0,0,0)");
    g.fillStyle=gr;g.fillRect(x0,0,w*0.2,h);
  }
  const cx=w*0.5;
  /* flank stripes: faint dark obliques sweeping back and down */
  for(let i=0;i<7;i++){
    const y=h*(0.16+i*0.11);
    for(const s of[-1,1]){
      g.strokeStyle=`rgba(2,2,1,${0.20+Math.random()*0.1})`;g.lineWidth=5+Math.random()*4;g.lineCap="round";
      g.beginPath();g.moveTo(cx+s*w*0.13,y);
      g.quadraticCurveTo(cx+s*w*0.20,y+h*0.03,cx+s*w*0.27,y+h*0.075);g.stroke();
    }
  }
  /* the cardiac mark: a dark lance down the front of the back */
  const cg=g.createLinearGradient(cx-w*0.03,0,cx+w*0.03,0);
  cg.addColorStop(0,"rgba(0,0,0,0)");cg.addColorStop(0.5,"rgba(0,0,0,0.45)");cg.addColorStop(1,"rgba(0,0,0,0)");
  g.fillStyle=cg;
  g.beginPath();g.moveTo(cx,h*0.05);g.quadraticCurveTo(cx+w*0.035,h*0.2,cx,h*0.38);
  g.quadraticCurveTo(cx-w*0.035,h*0.2,cx,h*0.05);g.fill();
  /* the folium: a chain of chevrons narrowing toward the spinnerets */
  for(let i=0;i<13;i++){
    const t=i/12, y=h*(0.12+t*0.74);
    const half=w*(0.13*Math.sin(Math.PI*(0.15+t*0.8))+0.025);
    g.fillStyle=`rgba(${100-t*28|0},${97-t*27|0},${91-t*25|0},${0.13+0.09*Math.sin(t*Math.PI)})`;
    g.beginPath();
    g.moveTo(cx-half,y);
    g.quadraticCurveTo(cx-half*0.45,y-h*0.012,cx,y-h*0.03);
    g.quadraticCurveTo(cx+half*0.45,y-h*0.012,cx+half,y);
    g.quadraticCurveTo(cx+half*0.4,y+h*0.018,cx,y+h*0.04);
    g.quadraticCurveTo(cx-half*0.4,y+h*0.018,cx-half,y);
    g.fill();
    g.strokeStyle=`rgba(6,5,3,${0.26+Math.random()*0.14})`;g.lineWidth=2;g.stroke();
    /* the pale edge is HAIR: strokes laid back off each chevron, longest
       outside, so the marking frays into the dark instead of ending at a line */
    g.lineCap="round";
    for(let q=0;q<90;q++){
      const s=(Math.random()*2-1), x=cx+s*half*1.15, y0=y-h*0.03*(1-Math.abs(s))+(Math.random()-0.5)*4, l=6+Math.random()*12;
      g.strokeStyle=`rgba(150,146,138,${(0.05+0.14*Math.random())*(1-t*0.45)})`;g.lineWidth=0.8+Math.random();
      g.beginPath();g.moveTo(x,y0);g.lineTo(x+s*3,y0+l);g.stroke();
    }
  }
  /* paired sigilla — the muscle attachment dimples flanking the midline */
  for(let i=0;i<4;i++){
    const y=h*(0.20+i*0.15);
    for(const s of[-1,1]) wrapBlot(g,w,cx+s*w*(0.055+i*0.004),y,9,"rgba(1,1,0,0.6)");
  }
  /* the belly: book-lung covers either side of the ventral midline (u=0),
     the epigastric furrow across behind them, the spinneret field at the tail */
  for(const x of[w*0.075,w*0.925]){
    g.save();g.translate(x,h*0.17);g.scale(1,1.6);
    const gr=g.createRadialGradient(0,0,1,0,0,16);
    gr.addColorStop(0,"rgba(92,84,70,0.32)");gr.addColorStop(1,"rgba(92,84,70,0)");
    g.fillStyle=gr;g.beginPath();g.arc(0,0,16,0,7);g.fill();g.restore();
  }
  g.strokeStyle="rgba(0,0,0,0.6)";g.lineWidth=3;
  for(const ox of[0,w]){
    g.beginPath();g.moveTo(ox-w*0.16,h*0.25);g.quadraticCurveTo(ox,h*0.21,ox+w*0.16,h*0.25);g.stroke();
  }
  const tg=g.createLinearGradient(0,h*0.86,0,h);
  tg.addColorStop(0,"rgba(0,0,0,0)");tg.addColorStop(1,"rgba(0,0,0,0.5)");
  g.fillStyle=tg;g.fillRect(0,h*0.86,w,h*0.14);
  /* a broad waxy sheen along the dorsal ridge */
  const sh=g.createLinearGradient(cx-w*0.14,0,cx+w*0.14,0);
  sh.addColorStop(0,"rgba(112,108,100,0)");
  sh.addColorStop(0.5,"rgba(112,108,100,0.07)");
  sh.addColorStop(1,"rgba(112,108,100,0)");
  g.fillStyle=sh;g.fillRect(cx-w*0.14,0,w*0.28,h);
  chitinPile(g,w,h,5200,7,0.10);
  chitinSpeck(g,w,h,2400,0.10);
  chitinPores(g,w,h,260);
});
/* the carapace: hard and glossy, striae fanning back from the fovea, a pale
   median band and pale margins — the wolf-spider livery — and a darker
   cephalic region where the eyes sit */
export const texSpiderCarapace = makeCanvas(512,256,(g,w,h)=>{
  /* ORIENTATION MATTERS HERE. u wraps the body, v runs front→rear, so a
     horizontal stroke is a RING — striae drawn that way turn the carapace
     into a cut tree stump. Striae are VERTICAL strokes on this canvas. */
  g.fillStyle="#100f0e";g.fillRect(0,0,w,h);
  for(let i=0;i<30;i++)
    wrapBlot(g,w,Math.random()*w,Math.random()*h,18+Math.random()*34,
      Math.random()<0.5? `rgba(60,54,46,${0.05+Math.random()*0.05})` : `rgba(0,0,0,${0.12+Math.random()*0.1})`);
  const cx=w*0.5;
  /* median band down the thorax, and a pale margin where the shell rolls under */
  const mb=g.createLinearGradient(cx-w*0.05,0,cx+w*0.05,0);
  mb.addColorStop(0,"rgba(90,84,72,0)");mb.addColorStop(0.5,"rgba(90,84,72,0.13)");mb.addColorStop(1,"rgba(90,84,72,0)");
  g.fillStyle=mb;g.fillRect(cx-w*0.05,h*0.34,w*0.1,h*0.62);
  for(const x of[w*0.27,w*0.73]){
    const gr=g.createLinearGradient(x-w*0.04,0,x+w*0.04,0);
    gr.addColorStop(0,"rgba(84,78,68,0)");gr.addColorStop(0.5,"rgba(84,78,68,0.10)");gr.addColorStop(1,"rgba(84,78,68,0)");
    g.fillStyle=gr;g.fillRect(x-w*0.04,h*0.12,w*0.08,h*0.84);
  }
  for(let i=0;i<120;i++){                // striae, running front→rear
    const x=Math.random()*w;
    const y0=h*(0.22+Math.random()*0.28), y1=h*(0.64+Math.random()*0.34);
    g.strokeStyle=Math.random()<0.5
      ? `rgba(${74+Math.random()*30|0},${68+Math.random()*26|0},${58+Math.random()*20|0},${0.04+Math.random()*0.07})`
      : `rgba(0,0,0,${0.12+Math.random()*0.12})`;
    g.lineWidth=0.8+Math.random()*1.4;
    g.beginPath();g.moveTo(x,y0);
    g.quadraticCurveTo(x+(Math.random()-0.5)*9,(y0+y1)/2, x+(Math.random()-0.5)*16, y1);
    g.stroke();
  }
  /* the livery in hair: a pale stripe down the thorax that opens behind the
     eyes, and a pale edge low on each side */
  g.lineCap="round";
  for(let i=0;i<900;i++){
    const t=0.42+Math.random()*0.54, m=Math.random()<0.55;
    const wd=w*(0.018+0.030*Math.exp(-Math.pow((t-0.46)/0.10,2)));
    const x=m? cx+(Math.random()+Math.random()-1)*wd : cx+(Math.random()<0.5?-1:1)*w*(0.205+Math.random()*0.04);
    g.strokeStyle=`rgba(146,142,134,${0.10+Math.random()*0.20})`;g.lineWidth=0.7+Math.random()*0.7;
    g.beginPath();g.moveTo(x,t*h);g.lineTo(x+(Math.random()-0.5)*2,t*h+4+Math.random()*7);g.stroke();
  }
  /* the fovea: a compact dark pit on the dorsal midline, never a ring */
  wrapBlot(g,w,cx,h*0.6,15,"rgba(0,0,0,0.7)");
  /* the cephalic shield darkens toward the eyes */
  const cg=g.createLinearGradient(0,0,0,h*0.36);
  cg.addColorStop(0,"rgba(0,0,0,0.55)");cg.addColorStop(1,"rgba(0,0,0,0)");
  g.fillStyle=cg;g.fillRect(0,0,w,h*0.36);
  chitinPile(g,w,h,1600,5,0.07);
  chitinSpeck(g,w,h,1500,0.09);
  chitinPores(g,w,h,200);
});
/* the limbs: the pile running down the leg, a pair of faint pale lines
   along the dorsal side (u≈0.1 / 0.9 either side of the top), and the
   sockets of every hair that has been rubbed off */
export const texSpiderLimb = makeCanvas(128,512,(g,w,h)=>{
  g.fillStyle="#0e0d0b";g.fillRect(0,0,w,h);
  for(let i=0;i<20;i++)
    wrapBlot(g,w,Math.random()*w,Math.random()*h,10+Math.random()*24,
      Math.random()<0.5? "rgba(58,52,44,0.06)" : "rgba(0,0,0,0.14)");
  for(const x of[w*0.1,w*0.9]){
    const gr=g.createLinearGradient(x-5,0,x+5,0);
    gr.addColorStop(0,"rgba(92,86,76,0)");gr.addColorStop(0.5,"rgba(92,86,76,0.10)");gr.addColorStop(1,"rgba(92,86,76,0)");
    g.fillStyle=gr;g.fillRect(x-5,0,10,h);
  }
  chitinPile(g,w,h,2600,16,0.12);
  /* a specular ridge down one side so a tube reads as round even flat-lit */
  const sh=g.createLinearGradient(w*0.18,0,w*0.5,0);
  sh.addColorStop(0,"rgba(84,82,78,0)");
  sh.addColorStop(1,"rgba(84,82,78,0.05)");
  g.fillStyle=sh;g.fillRect(w*0.18,0,w*0.32,h);
  chitinSpeck(g,w,h,900,0.12);
  chitinPores(g,w,h,110);
});
/* the coat: not a colour map — a field of strand cross-sections for the
   spider's pelt. Red peaks at each strand's LENGTH and falls away at its
   edge, so a ray at height h stops only on what is taller than h and every
   strand thins toward its tip; green is that strand's own tone and
   blue the way it leans. Drawn wrapped both ways (it tiles). */
export const texSpiderFur = makeCanvas(512,512,(g,w,h)=>{
  g.fillStyle="#008080";g.fillRect(0,0,w,h);
  for(let i=0;i<15000;i++){
    const x=Math.random()*w, y=Math.random()*h, r=1.7+Math.random()*1.7;
    const v=Math.round(255*(0.3+0.7*Math.pow(i/15000,0.8)));       // the tallest go down last, over the rest
    const id=`${Math.random()*255|0},${Math.random()*255|0}`;
    for(const ox of[-w,0,w]) for(const oy of[-h,0,h]){
      const X=x+ox, Y=y+oy;
      if(X<-r||X>w+r||Y<-r||Y>h+r) continue;
      const gr=g.createRadialGradient(X,Y,0,X,Y,r);
      gr.addColorStop(0,`rgb(${v},${id})`);gr.addColorStop(0.65,`rgb(${v*0.6|0},${id})`);gr.addColorStop(1,`rgba(${v*0.4|0},${id},0)`);
      g.fillStyle=gr;g.beginPath();g.arc(X,Y,r,0,7);g.fill();
    }
  }
});


texFor(2);
/* ---- THE NEST: the one who came before -------------------------------
   The corpse was six boxes and a sphere in two flat colours, and the
   journal beside it two more boxes. It is the first thing the level shows
   you and the reason you have a lantern at all, so it earns real skin. */
/* rotted canvas workwear: a diagonal twill, damp worked into it at the scale
   of a hand, threadbare where it rubbed. No holes: a dark round mark in a
   map that repeats is a leopard's spots */
export const texCloth = makeCanvas(256,256,(g,w,h)=>{
  g.fillStyle="#7c766a";g.fillRect(0,0,w,h);
  const wrap=(x,y,r,fn)=>{ for(const ox of[0,-w,w]) for(const oy of[0,-h,h])
    if(x+ox>-r&&x+ox<w+r&&y+oy>-r&&y+oy<h+r) fn(x+ox,y+oy); };
  for(let i=0;i<30;i++){          // damp, mud and fade
    const x=Math.random()*w,y=Math.random()*h,r=18+Math.random()*60,dark=Math.random()<0.58,al=0.12+Math.random()*0.2;
    wrap(x,y,r,(X,Y)=>{
      const gr=g.createRadialGradient(X,Y,1,X,Y,r);
      gr.addColorStop(0,dark?`rgba(34,28,20,${al})`:`rgba(168,160,140,${al*0.8})`);
      gr.addColorStop(1,"rgba(0,0,0,0)");
      g.fillStyle=gr;g.beginPath();g.arc(X,Y,r,0,7);g.fill(); });
  }
  g.lineCap="round";
  for(let d=-h;d<w;d+=4){         // the twill's diagonal, broken so it is yarn and not a rule
    for(let y=0;y<h;y+=8+Math.random()*10){
      const L=6+Math.random()*10;
      g.strokeStyle=`rgba(24,20,15,${0.16+Math.random()*0.2})`;g.lineWidth=1.3;
      g.beginPath();g.moveTo(d+y,y);g.lineTo(d+y+L,y+L);g.stroke();
      g.strokeStyle=`rgba(186,178,158,${0.08+Math.random()*0.14})`;g.lineWidth=1;
      g.beginPath();g.moveTo(d+y+2,y);g.lineTo(d+y+2+L,y+L);g.stroke();
    }
  }
  for(let i=0;i<16;i++){          // threadbare: pale crossing fibre, never a filled patch
    const cx=Math.random()*w,cy=Math.random()*h,R=8+Math.random()*18;
    for(let k=0;k<46;k++){
      const a=Math.random()*7,rr=Math.sqrt(Math.random())*R,b=k%2?0.1:1.6,L=3+Math.random()*7;
      const x=cx+Math.cos(a)*rr,y=cy+Math.sin(a)*rr*0.7,al=0.1+Math.random()*0.2;
      wrap(x,y,12,(X,Y)=>{ g.strokeStyle=`rgba(200,192,172,${al})`;g.lineWidth=0.8;
        g.beginPath();g.moveTo(X,Y);g.lineTo(X+Math.cos(b)*L,Y+Math.sin(b)*L);g.stroke(); });
    }
  }
  for(let i=0;i<700;i++){         // grit worked into the fibres
    g.fillStyle=`rgba(${i%3?40:170},${i%3?34:160},${i%3?26:138},${0.08+Math.random()*0.16})`;
    g.fillRect(Math.random()*w,Math.random()*h,1+Math.random()*1.4,1+Math.random()*1.4);
  }
});
texCloth.wrapS=texCloth.wrapT=THREE.RepeatWrapping; texCloth.anisotropy=4;
/* dry bone: porous, blotched with the cave's minerals, hairline cracks */
export const texBone = makeCanvas(128,128,(g,w,h)=>{
  g.fillStyle="#b3ab99";g.fillRect(0,0,w,h);
  for(let i=0;i<16;i++){          // mineral staining picked up off the rock
    const x=Math.random()*w,y=Math.random()*h,r=8+Math.random()*30;
    const gr=g.createRadialGradient(x,y,1,x,y,r);
    gr.addColorStop(0,Math.random()<0.6?`rgba(96,86,62,${0.12+Math.random()*0.18})`
                                       :`rgba(214,208,192,${0.12+Math.random()*0.14})`);
    gr.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();
  }
  for(let i=0;i<18;i++){          // hairline cracks along the grain
    const x=Math.random()*w, y=Math.random()*h, a=(Math.random()-0.5)*0.9+Math.PI/2;
    g.strokeStyle=`rgba(72,64,48,${0.14+Math.random()*0.2})`;g.lineWidth=0.5+Math.random()*0.7;
    g.beginPath();g.moveTo(x,y);
    let cx=x,cy=y,aa=a;
    for(let k=0;k<4;k++){ aa+=(Math.random()-0.5)*0.5; cx+=Math.cos(aa)*9; cy+=Math.sin(aa)*9; g.lineTo(cx,cy); }
    g.stroke();
  }
  for(let i=0;i<500;i++){         // the porosity
    g.fillStyle=`rgba(${86+Math.random()*30|0},${80+Math.random()*26|0},${62+Math.random()*22|0},${0.10+Math.random()*0.16})`;
    g.beginPath();g.arc(Math.random()*w,Math.random()*h,0.5+Math.random()*1.2,0,7);g.fill();
  }
});
texBone.wrapS=texBone.wrapT=THREE.RepeatWrapping;
/* a swollen page block: damp-rippled edges and the ghost of handwriting */
export const texJournalPages = makeCanvas(128,128,(g,w,h)=>{
  g.fillStyle="#c2b79a";g.fillRect(0,0,w,h);
  for(let y=0;y<h;y+=2+Math.random()*2){       // the leaves, seen edge-on
    g.fillStyle=`rgba(${132+Math.random()*46|0},${124+Math.random()*40|0},${100+Math.random()*34|0},${0.18+Math.random()*0.22})`;
    g.fillRect(0,y,w,0.9);
    g.fillStyle=`rgba(84,76,58,${0.10+Math.random()*0.14})`;
    g.fillRect(0,y+1,w,0.6);
  }
  for(let i=0;i<9;i++){                        // water damage creeping in
    const x=Math.random()*w,y=Math.random()*h,r=10+Math.random()*30;
    const gr=g.createRadialGradient(x,y,1,x,y,r);
    gr.addColorStop(0,`rgba(96,78,48,${0.14+Math.random()*0.16})`);
    gr.addColorStop(0.75,`rgba(120,100,64,${0.08})`);
    gr.addColorStop(1,"rgba(0,0,0,0)");
    g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();
  }
  for(let i=0;i<40;i++){                       // the ghost of writing
    const y=Math.random()*h, x0=Math.random()*w*0.5, len=w*(0.2+Math.random()*0.4);
    g.strokeStyle=`rgba(48,40,30,${0.06+Math.random()*0.10})`;g.lineWidth=0.7;
    g.beginPath();g.moveTo(x0,y);
    for(let x=x0;x<x0+len;x+=4) g.lineTo(x,y+Math.sin(x*0.8)*0.9);
    g.stroke();
  }
});
/* every module that declares maps of its own names its floors first; a
   module that forgets inherits "all of them", which is merely never released */
texFor();

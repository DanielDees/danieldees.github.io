/* ---------------- three.js scene & level geometry ---------------- */
import { rand, clamp } from "./utils.js";
import { W, H, CELL, WALL_H, grid, genMap, cellToWorld, isWall, bfsPath } from "./map.js";
import { texWall, texCarpet, texCarpetPile, texCeil, texCeilBump, texCeilFoam, texMoldGrain,
         makeMoldTextures, makeDripTextures, sliceTexture, makeSpillTexture, makeWearTexture, makeLitterTexture, LITTER,
         makeTubeTexture, texGalv, texReflector, texLouvre, scaleBoxUV, texFor,
         freeCanvas, ownedCanvases } from "./textures.js";
import { $ } from "./utils.js";
import { readSettings } from "./settings.js";
import { makeTearTexture, TEAR_M } from "./textures.js";

/* every lit pixel walked all thirty pool lights, though each reaches 11m and
   the unbound ones are dark. Past its distance a light's falloff is exactly
   zero and a black one adds nothing, so skipping them changes no pixel and
   roughly halves the lighting cost. three unrolls this loop, which cannot
   branch round a light, so it is kept a loop (nothing here casts shadows,
   the only other thing the block did), and three's own irradiance function
   is written out in it: called inside a real loop, its early return makes
   the D3D compiler warn on every shader. */
{
  const c=THREE.ShaderChunk.lights_fragment_begin;
  const a=c.indexOf("\t#pragma unroll_loop_start\n\tfor ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {");
  const b=a<0? -1 : c.indexOf("\t#pragma unroll_loop_end",a);
  if(b>0) THREE.ShaderChunk.lights_fragment_begin=c.slice(0,a)+
`	for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
		pointLight = pointLights[ i ];
		vec3 lv = pointLight.position - geometry.position;
		float ld = length( lv );
		if ( ( pointLight.distance <= 0.0 || ld <= pointLight.distance ) && pointLight.color != vec3( 0.0 ) ) {
		#if defined( PHYSICALLY_CORRECT_LIGHTS )
			getPointDirectLightIrradiance( pointLight, geometry, directLight );
		#else
			directLight.direction = normalize( lv );
			directLight.color = pointLight.color * ( ( pointLight.distance > 0.0 && pointLight.decay > 0.0 )
				? pow( saturate( -ld / pointLight.distance + 1.0 ), pointLight.decay ) : 1.0 );
			directLight.visible = ( directLight.color != vec3( 0.0 ) );
		#endif
			RE_Direct( directLight, geometry, material, reflectedLight );
		}
	}
`+c.slice(b+"\t#pragma unroll_loop_end".length);
}
export const FOG_COLOR = 0x050402;       // ~98% black, a whisper of yellow: full darkness, never backlit
export const scene = new THREE.Scene();
/* linear fog: explicit start/end so the transition band is tunable.
   Start 5.4m (two 10% pulls from the original ≈6.7m exp2 onset), end 55m
   (two 20% stretches) — a long readable band where a silhouette survives
   deep into the murk before it's swallowed. */
scene.fog = new THREE.Fog(FOG_COLOR, 5.4, 55);
scene.background = new THREE.Color(FOG_COLOR);
export const camera = new THREE.PerspectiveCamera(72, innerWidth/innerHeight, 0.1, 200);
/* graphics quality is read straight from saved settings HERE: antialias can only
   be chosen when the GL context is created, so ui.js can't flip it live — it
   reads back at construction and a change takes effect on the next reload. The
   pixel ratio, by contrast, can be set live (setRenderQuality below). */
const _sv=readSettings();
const _lowQ = !!(_sv && _sv.quality==="low");
const _maxDPR=()=>Math.min(devicePixelRatio,2);
export const renderer = new THREE.WebGLRenderer({antialias:!_lowQ, powerPreference:"high-performance"});
renderer.setSize(innerWidth,innerHeight);
renderer.setPixelRatio(_lowQ?1:_maxDPR());
$("game").appendChild(renderer.domElement);
/* live quality switch — pixel ratio applies immediately (1× on low-end halves the
   fragment load), antialias waits for a reload */
export function setRenderQuality(low){ renderer.setPixelRatio(low?1:_maxDPR()); }
/* a phone resizes the page more often than a desktop ever does — turning it,
   the browser's bars sliding in and out — and Safari reports the new size a
   beat after the rotation event. So the fit is re-read on every signal there
   is, and applied only when the numbers actually changed. */
let _fw=innerWidth, _fh=innerHeight;
function fitView(){
  const w=innerWidth, h=innerHeight;
  if(w===_fw&&h===_fh||!w||!h) return;
  _fw=w; _fh=h;
  camera.aspect=w/h; camera.updateProjectionMatrix();
  renderer.setSize(w,h);
}
addEventListener("resize",fitView);
addEventListener("orientationchange",()=>{ setTimeout(fitView,120); setTimeout(fitView,500); });
if(window.visualViewport) visualViewport.addEventListener("resize",fitView);

/* modest base light — the fixture pool below does the real work.
   Kept LOW: this pair is the brightness floor for corridors far from any
   fixture, and those should sit in real murk (another −40% from v1.2). */
export const hemi = new THREE.HemisphereLight(0xffe9b0, 0x2c2414, 0.08);
scene.add(hemi);
export const amb = new THREE.AmbientLight(0x6b5d35, 0.05);
scene.add(amb);
export const playerLight = new THREE.PointLight(0xffeeb0, 0.12, 9, 1.8); // faint readability fill
scene.add(playerLight);

/* pool of real point lights bound to the nearest ceiling panels.
   Per-pixel (Phong) materials + decay give a smooth radial gradient that
   reaches the carpet; intensity fades out across the outer band of the
   bind radius so fixtures ease in at a distance instead of popping. */
export const LIGHT_POOL_N = 30, LIGHT_BIND_RADIUS = 27, LIGHT_FADE_START = 17;
export const lightPool=[];
for(let i=0;i<LIGHT_POOL_N;i++){
  /* tight falloff (range 11, decay 2.2): each fixture owns a pool a few
     meters wide. Long ranges made every floor point sit inside many
     overlapping radii — contributions summed past 1.0 and the whole
     carpet clipped to uniform max. Tight pools keep visible gradients
     between fixtures even when several are lit. */
  const pl=new THREE.PointLight(0xffeec0, 0, 11, 2.2);
  pl.position.y=WALL_H-0.5;
  scene.add(pl); lightPool.push(pl);
}

/* everything added so far survives a level change; buildLevel/buildLibrary
   meshes (and the entities/props added later) don't get the tag, so
   clearLevelScene sweeps them all without each module keeping lists */
for(const o of scene.children) o.userData.persist=true;

/* ---------------- GPU-resource disposal ----------------
   scene.remove() only detaches from the graph — geometry/material/texture GPU
   buffers persist until .dispose(). Per-build assets (decal canvases, the
   per-fixture flicker materials, wall geometry, …) are created fresh every
   build, so without this they leak on every respawn and level change and
   eventually exhaust VRAM. We dispose by traversal on teardown, skipping the
   SHARED singletons (module-level materials/textures + the cached book pool),
   which are reused across builds and must survive. Each module registers its
   own shared assets via markShared. */
export const SHARED=new Set();
export function markShared(...res){ for(const r of res) if(r) SHARED.add(r); return res[0]; }
// level-0 tileable textures (repeat is mutated per build, and they're reused)
markShared(texWall,texCarpet,texCarpetPile,texCeil,texCeilBump,texCeilFoam,texMoldGrain);
/* the walls and ceiling are mostly seen at a grazing angle, which is
   exactly where an isotropic mip chain smears a 1024² map into mud */
const ANISO=Math.min(_lowQ?4:8, renderer.capabilities.getMaxAnisotropy());
for(const t of[texWall,texCarpetPile,texCeil,texCeilBump,texCeilFoam,texMoldGrain]) t.anisotropy=ANISO;
const _MAT_MAPS=["map","alphaMap","aoMap","bumpMap","displacementMap","emissiveMap",
  "envMap","lightMap","metalnessMap","normalMap","roughnessMap","specularMap","gradientMap"];
/* the material itself is NOT disposed. Disposing releases its shader
   program, three destroys a program with its last material, and so every
   rebuild recompiled every shader — 35–60ms apiece, one after another, which
   was most of a respawn. Left to the garbage collector, the program stays
   linked and the rebuilt level's materials pick it straight back up. */
function disposeMaterial(m,done){
  if(!m||SHARED.has(m)||done.has(m)) return;
  done.add(m);
  for(const k of _MAT_MAPS){ const t=m[k]; if(t&&!SHARED.has(t)&&!done.has(t)){ done.add(t); t.dispose(); } }
}
/* a texture's canvas, without making a deferred map paint itself to answer */
const canvasOf=t=>{ const im=t.peekImage? t.peekImage() : t.image; return im instanceof HTMLCanvasElement? im : null; };
function disposeNode(o,done){
  const g=o.geometry;
  if(g&&!SHARED.has(g)&&!done.has(g)){ done.add(g); g.dispose(); }
  /* a skeleton owns a float texture of its bone matrices */
  if(o.isSkinnedMesh&&o.skeleton&&!done.has(o.skeleton)){ done.add(o.skeleton); if(o.skeleton.dispose) o.skeleton.dispose(); }
  const m=o.material;
  if(Array.isArray(m)) for(const mm of m) disposeMaterial(mm,done);
  else if(m) disposeMaterial(m,done);
}
export function clearLevelScene(){
  const done=new Set();                              // dedupe assets shared across many meshes in this build
  for(const o of [...scene.children]){
    if(o.userData.persist) continue;
    o.traverse(c=>{ if(c.isMesh||c.isSprite||c.isLine) disposeNode(c,done); });
    scene.remove(o);
  }
  /* the canvases behind the textures that just went: hundreds of decals,
     covers and posters whose pixels would otherwise sit in memory until the
     collector found them — through the build of the NEXT level, which is the
     moment a phone has least to spare (freeCanvas, textures.js). A canvas a
     shared or deferred map still owns is left alone: a per-build clone of
     one shares its canvas. */
  const keep=ownedCanvases(new Set());
  for(const r of SHARED) if(r.isTexture){ const c=canvasOf(r); if(c) keep.add(c); }
  for(const r of done) if(r.isTexture){ const c=canvasOf(r); if(c&&!keep.has(c)) freeCanvas(c); }
  _fogList.length=0; _fogXYZR.length=0;
  lights.length=0;
  wallMeshes=new Map();
  wallDecals.length=0;
}

/* ---------------- static draw-call merging & matrix freezing ----------------
   r128 has no auto-batching: every Mesh is a draw call, and matrixAutoUpdate
   (default true) recomputes every static object's world matrix each frame.
   mergeStatic collapses many identical-material static meshes into one; freeze
   stops their per-frame matrix work. */
export function concatGeos(geos){
  let vc=0, ic=0;
  /* extrusions and lathes arrive non-indexed; they index themselves in order */
  for(const g of geos){ vc+=g.attributes.position.count; ic+=g.index? g.index.count : g.attributes.position.count; }
  const pos=new Float32Array(vc*3), nor=new Float32Array(vc*3), uv=new Float32Array(vc*2);
  const idx=(vc>65535? new Uint32Array(ic):new Uint16Array(ic));
  /* vertex colour rides along when any part has it; the parts without it are white */
  const col=geos.some(g=>g.attributes.color)? new Float32Array(vc*3).fill(1) : null;
  let vo=0, io=0;
  for(const g of geos){
    pos.set(g.attributes.position.array, vo*3);
    nor.set(g.attributes.normal.array, vo*3);
    uv.set(g.attributes.uv.array, vo*2);
    if(col&&g.attributes.color&&g.attributes.color.itemSize===3) col.set(g.attributes.color.array, vo*3);
    const n=g.attributes.position.count;
    if(g.index){ const gi=g.index.array; for(let i=0;i<gi.length;i++) idx[io+i]=gi[i]+vo; io+=gi.length; }
    else { for(let i=0;i<n;i++) idx[io+i]=vo+i; io+=n; }
    vo+=n;
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.BufferAttribute(pos,3));
  geo.setAttribute("normal",new THREE.BufferAttribute(nor,3));
  geo.setAttribute("uv",new THREE.BufferAttribute(uv,2));
  if(col) geo.setAttribute("color",new THREE.BufferAttribute(col,3));
  geo.setIndex(new THREE.BufferAttribute(idx,1));
  return geo;
}
/* bake each mesh's world transform into a clone of its geometry, concat into
   one geometry, return a single static Mesh (the inputs are NOT added). */
export function mergeStatic(meshes,material){
  const geos=[];
  for(const m of meshes){ m.updateMatrixWorld(true); const g=m.geometry.clone(); g.applyMatrix4(m.matrixWorld); geos.push(g); }
  const merged=concatGeos(geos);
  for(const g of geos) g.dispose();
  return freezeStatic(new THREE.Mesh(merged,material));
}
/* Regroup every static opaque mesh left standing on its own by material and
   merge each group — books, bookends, ladders, fixture shells, furniture —
   so a room of two thousand small meshes draws in a couple of hundred calls.
   `region` (metres) optionally splits the buckets by floor area so a far
   corner can still be frustum-culled. A mesh only goes in if EVERY material it wears
   is opaque and shared by at least one other mesh; transparent layers keep
   their own draw order, and anything tagged persist/animated/noBatch (or
   hidden) is left exactly where it is, subtree and all. */
const _bv=new THREE.Vector3(), _bn=new THREE.Vector3(), _nm=new THREE.Matrix3();
export function batchStatic(root,region=0){
  root.updateMatrixWorld(true);
  const cand=[];
  const walk=o=>{
    if(o.userData.persist||o.userData.animated||o.userData.noBatch||!o.visible) return;
    if(o.isMesh&&!o.isInstancedMesh&&!o.isSkinnedMesh&&o.geometry.attributes.normal){
      const mats=Array.isArray(o.material)? o.material : [o.material];
      if(mats.every(m=>m&&!m.transparent&&!m.userData.noBatch&&!m.vertexColors)) cand.push(o);
    }
    for(const c of o.children) walk(c);
  };
  walk(root);
  /* how many meshes wear each material: a singleton gains nothing */
  const uses=new Map();
  for(const o of cand){
    const mats=Array.isArray(o.material)? o.material : [o.material];
    for(const m of new Set(mats)) uses.set(m,(uses.get(m)||0)+1);
  }
  const buckets=new Map();
  const taken=[];
  for(const o of cand){
    const mats=Array.isArray(o.material)? o.material : [o.material];
    if(!mats.every(m=>uses.get(m)>1)) continue;
    const g=o.geometry;
    const groups=Array.isArray(o.material)&&g.groups.length? g.groups
      : [{start:0, count:g.index? g.index.count : g.attributes.position.count, materialIndex:0}];
    const e=o.matrixWorld.elements;
    const rk=region>0? Math.floor(e[12]/region)+":"+Math.floor(e[14]/region) : "";
    for(const gr of groups){
      const m=mats[gr.materialIndex||0]; if(!m) continue;
      const key=m.uuid+"|"+rk;
      let b=buckets.get(key);
      if(!b){ b={mat:m, parts:[], vc:0, ic:0}; buckets.set(key,b); }
      b.parts.push({o,gr}); b.ic+=gr.count;
    }
    taken.push(o);
  }
  const takenSet=new Set(taken), keep=new Set();
  root.traverse(o=>{ if(o.isMesh&&!takenSet.has(o)) keep.add(o.geometry); });
  let made=0;
  for(const b of buckets.values()){
    /* vertices are remapped per part, so the merge stays indexed */
    const pos=[], nor=[], uv=[], idx=new Uint32Array(b.ic);
    let vc=0, io=0;
    for(const {o,gr} of b.parts){
      const g=o.geometry, P=g.attributes.position, N=g.attributes.normal, U=g.attributes.uv, I=g.index;
      _nm.getNormalMatrix(o.matrixWorld);
      const remap=new Int32Array(P.count).fill(-1);
      const flip=o.matrixWorld.determinant()<0;          // a mirror turns every triangle inside out
      for(let k=gr.start;k<gr.start+gr.count;k++){
        const i=I? I.getX(k) : k;
        if(remap[i]<0){
          remap[i]=vc++;
          _bv.fromBufferAttribute(P,i).applyMatrix4(o.matrixWorld);
          _bn.fromBufferAttribute(N,i).applyMatrix3(_nm).normalize();
          pos.push(_bv.x,_bv.y,_bv.z); nor.push(_bn.x,_bn.y,_bn.z);
          uv.push(U? U.getX(i):0, U? U.getY(i):0);
        }
        idx[io++]=remap[i];
        if(flip&&(k-gr.start)%3===2){ const t=idx[io-1]; idx[io-1]=idx[io-2]; idx[io-2]=t; }
      }
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
    geo.setAttribute("normal",new THREE.Float32BufferAttribute(nor,3));
    geo.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
    geo.setIndex(new THREE.BufferAttribute(vc>65535? idx : Uint16Array.from(idx),1));
    geo.computeBoundingSphere();
    scene.add(freezeStatic(new THREE.Mesh(geo,b.mat)));
    made++;
  }
  for(const o of taken){
    if(o.parent) o.parent.remove(o);
    const g=o.geometry;
    if(!SHARED.has(g)&&!keep.has(g)){ keep.add(g); g.dispose(); }
  }
  return {merged:taken.length, draws:made};
}
/* stop per-frame matrix recompute on a positioned static object (+ subtree) */
export function freezeStatic(o){
  o.updateMatrixWorld(true);
  o.traverse(c=>{ c.matrixAutoUpdate=false; });
  return o;
}
/* ---------------- one mesh a level cannot be culled ----------------
   three culls an object by its bounding sphere, so a mesh merged across a
   whole level is drawn in full from anywhere in it — every triangle through
   the vertex shader, whether it is behind you, round three corners or two
   hundred metres down a tunnel the fog closed off at sixty-six. sectorSplit
   cuts a static mesh into a grid of pieces by triangle centroid (x/z), each
   with its own tight bounds, so the frustum and updateFogCull below can drop
   the ones that cannot be seen. Nothing about the surface changes: a vertex
   on a cut is simply duplicated into both pieces with the same normal.

   OPAQUE meshes only, and called where the mesh is made: transparent layers
   are drawn in creation order, and pieces created later would change it. */
export function sectorSplit(mesh,size=16){
  const g=mesh.geometry, P=g.attributes.position.array, I=g.index? g.index.array : null;
  const nTri=(I? I.length : P.length/3)/3;
  const key=new Int32Array(nTri), count=new Map();
  for(let t=0;t<nTri;t++){
    const a=(I? I[t*3]:t*3)*3, b=(I? I[t*3+1]:t*3+1)*3, c=(I? I[t*3+2]:t*3+2)*3;
    const k=((Math.floor((P[a]+P[b]+P[c])/3/size)+2048)<<12)|(Math.floor((P[a+2]+P[b+2]+P[c+2])/3/size)+2048);
    key[t]=k; count.set(k,(count.get(k)||0)+1);
  }
  if(count.size<2) return [mesh];
  /* triangles grouped by sector, in their original order within each */
  const start=new Map(); let o=0;
  for(const[k,n]of count){ start.set(k,o); o+=n; }
  const order=new Int32Array(nTri), fill=new Map(start);
  for(let t=0;t<nTri;t++){ const k=key[t], at=fill.get(k); order[at]=t; fill.set(k,at+1); }
  const names=Object.keys(g.attributes), vCount=P.length/3;
  const remap=new Int32Array(vCount), stamp=new Int32Array(vCount).fill(-1), list=new Int32Array(vCount);
  const out=[]; let sid=0;
  for(const[k,n]of count){
    const s0=start.get(k), idx=new Uint32Array(n*3); let nv=0;
    for(let j=0;j<n;j++){
      const t=order[s0+j];
      for(let e=0;e<3;e++){
        const v=I? I[t*3+e] : t*3+e;
        if(stamp[v]!==sid){ stamp[v]=sid; remap[v]=nv; list[nv++]=v; }
        idx[j*3+e]=remap[v];
      }
    }
    const ng=new THREE.BufferGeometry();
    for(const name of names){
      const src=g.attributes[name], sz=src.itemSize, sa=src.array, da=new sa.constructor(nv*sz);
      for(let i=0;i<nv;i++){ const v=list[i]*sz; for(let c=0;c<sz;c++) da[i*sz+c]=sa[v+c]; }
      ng.setAttribute(name,new THREE.BufferAttribute(da,sz,src.normalized));
    }
    ng.setIndex(new THREE.BufferAttribute(nv>65535? idx : new Uint16Array(idx),1));
    const m=new THREE.Mesh(ng,mesh.material);
    m.position.copy(mesh.position); m.quaternion.copy(mesh.quaternion); m.scale.copy(mesh.scale);
    m.renderOrder=mesh.renderOrder; m.name=mesh.name; Object.assign(m.userData,mesh.userData);
    out.push(m); sid++;
  }
  g.dispose();
  return out;
}
/* ---------------- nothing wholly past the fog is drawn ----------------
   Every floor is fogged out to its own colour — the same colour the frame
   is cleared to — by a view depth of fog.far (55m in the backrooms, 66m in
   the cave), but the camera's far plane is 200m: everything in the frustum
   between the two was drawn, shaded and textured to produce exactly the
   pixels the clear had already put there. An object whose whole bounding
   sphere lies past fog.far in VIEW DEPTH (three's fog is depth along the
   view axis, not distance — measure it radially and the corners of a wide
   screen lose things that are still showing) is skipped.

   It is done through the object's LAYER mask, not `.visible`: visibility
   belongs to the game (a cleared rubble heap, a hidden shaft, the stones'
   own range cull), and a second writer would un-hide what the game hid.
   Only static things are registered — a frozen matrix all the way up, a
   material that takes the scene's fog — so nothing that moves can be
   culled on a stale position; whatever is added to the scene later is
   simply never culled. Lights are never touched: their count is part of
   every shader program.

   LEVEL 0 ONLY, and that is a measured decision, not an oversight. The cull
   is exact only while everything past the fog really is the fog's colour,
   and an ADDITIVE layer is not: three fogs it toward the fog colour and then
   ADDS that. On level 0 the colour is near-black and nothing overlaps, and
   renders with and without the cull agree to 2/255 on a handful of pixels.
   In THE NEST the silk threads (weblines.js) stack dozens deep in a pixel,
   so a web far past the fog shows as a small bright dot — an accident, but
   part of the picture — and culling the rock in front of one, or the web
   itself, moves those dots. The cave gets its saving from sectorSplit and
   the frustum alone, which change nothing. THE END's room is smaller than
   its fog, so there is nothing there to cull. */
const _fogList=[], _fogXYZR=[];
export function registerFogCull(){
  _fogList.length=0; _fogXYZR.length=0;
  scene.updateMatrixWorld(true);
  const s=new THREE.Sphere();
  for(const root of scene.children){
    if(root.userData.persist) continue;
    root.traverse(o=>{
      if(!(o.isMesh||o.isLine||o.isPoints)||o.isSkinnedMesh||o.frustumCulled===false) return;
      for(let p=o;p&&p!==scene;p=p.parent) if(p.matrixAutoUpdate||p.userData.animated) return;
      const ms=Array.isArray(o.material)? o.material : [o.material];
      for(const m of ms) if(!m||m.fog!==true) return;
      const g=o.geometry; if(!g||!g.attributes.position) return;
      if(!g.boundingSphere) g.computeBoundingSphere();
      s.copy(g.boundingSphere).applyMatrix4(o.matrixWorld);
      _fogList.push(o); _fogXYZR.push(s.center.x,s.center.y,s.center.z,s.radius+0.5);
    });
  }
}
/* a capture from somewhere other than the player's eye (the elevator's
   reflection) wants everything back for its one frame */
export function fogCullShowAll(){ for(const o of _fogList) o.layers.mask=1; }
export function updateFogCull(){
  const n=_fogList.length; if(!n||!scene.fog) return;
  camera.updateMatrixWorld();
  const e=camera.matrixWorld.elements, far=scene.fog.far;
  const fx=-e[8], fy=-e[9], fz=-e[10], px=e[12], py=e[13], pz=e[14];
  for(let i=0,j=0;i<n;i++,j+=4){
    const depth=(_fogXYZR[j]-px)*fx+(_fogXYZR[j+1]-py)*fy+(_fogXYZR[j+2]-pz)*fz;
    const mask= depth-_fogXYZR[j+3]>=far? 0 : 1;
    const L=_fogList[i].layers;
    if(L.mask!==mask) L.mask=mask;
  }
}
/* sweep the freshly built level: freeze every static top-level object. Skips
   persistent rig, animated props (idle-spinning pickups), and anything a
   cutscene drives by transform (elevators, the breaker) — all tagged
   userData.animated. Entities are added AFTER this runs, so they're untouched. */
export function freezeStaticScene(){
  for(const o of scene.children){
    if(o.userData.persist||o.userData.animated) continue;
    freezeStatic(o);
  }
}
/* level 0 only: the elevator carve (placeProps) removes one wall cell's mesh,
   so walls are merged AFTER props — collapsing ~400 draw calls to one. */
export function mergeWallMeshes(){
  const arr=[]; for(const m of wallMeshes.values()) if(m.parent) arr.push(m);
  if(!arr.length) return;
  const srcGeo=arr[0].geometry, mat=arr[0].material;
  const merged=mergeStatic(arr,mat);
  for(const m of arr) scene.remove(m);
  srcGeo.dispose();                                  // the shared box geo is now baked into `merged`
  scene.add(merged);
}
/* fog & ambient floor per level. THE END sits in a cooler, deeper murk:
   its minimum ambient light level is roughly HALF of level 0's. */
export function setLevelEnvironment(level){
  if(level===1){
    scene.background.setHex(0x030404);
    /* linear fog, pinned at both ends: clear within 10m, ~50% at the 100m far wall.
       three's linear fog is a smoothstep over [10,190], so 50% sits at the midpoint —
       far=190 puts that midpoint at (10+190)/2 = 100m. */
    scene.fog = new THREE.Fog(0x030404, 10, 190);
    hemi.color.setHex(0xe8e2d0); hemi.groundColor.setHex(0x14161c);
    hemi.intensity=0.048;
    amb.color.setHex(0x4a5060); amb.intensity=0.03;
  } else if(level===2){
    /* THE NEST: close air, blue-black dark — the fog eats a tunnel in ~50m
       (stretched with the caverns: the far side of the central vault is a
       silhouette, not a wall of black at arm's length) */
    scene.background = new THREE.Color(0x020506);
    scene.fog = new THREE.Fog(0x020506, 6, 66);
    hemi.color.setHex(0x9fc4d2); hemi.groundColor.setHex(0x0a1114);
    hemi.intensity=0.030;
    amb.color.setHex(0x24404a); amb.intensity=0.026;
  }
}
/* one fixture record, one behavior: every light in the game — level-0
   troffer or library hanging strip — is driven by the same lights.js
   pipeline (panelValue flicker patterns, warmth hue, dimY yellowing,
   pool binding, buzz voices). Builders only choose the knobs.
   dimDen: how hard a below-max `bright` yellows the tube (level 0: 0.15;
   the library's poorer current uses a wider band, so its strips idle a
   deeper yellow before the burnout pushes them orange-red). */
export function makeLightRecord(glowMat,tubeMat,cx,cy,world,opts={}){
  const warm = opts.warm!==undefined? opts.warm : Math.random()<0.10;
  const bright = opts.bright!==undefined? opts.bright : (warm?1:rand(0.85,1));
  const dimDen = opts.dimDen||0.15;
  return {glowMat, tubeMat, cx, cy, world,
    louvMat:opts.louvMat,                    // level-0 troffers only; lights.js dims the blades
    fixY:opts.fixY, wakeAt:opts.wakeAt||0,
    flickery: opts.flickery!==undefined? opts.flickery : Math.random()<0.22,
    warm, warmth:warm?1:0, bright, dimY:warm?0:(1-bright)/dimDen,
    phase:Math.random()*100, on:1, blackMul:1, blackStart:0,
    mode:"steady", timer:rand(1,12), pattern:0, rate:20,
    burstDur:0, burstT:0, descT:2, riseT:0.5, seed:Math.random()*1000, lastTick:0,
    near:0, shocked:false, shockT:0};
}

/* build level meshes */
export let lights=[];           // {glowMat, cx, cy, world, flickery, phase, on, ...}
export let wallMeshes=new Map(); // cell key (cy*W+cx) → wall box mesh; props.js carves the elevator out of one
/* every mold/drip decal, tagged with the wall cell(s) it lies against —
   so carving a wall (the elevator) can take its decals with it instead of
   leaving them floating in the doorway */
export let wallDecals=[];
export function removeDecalsOnWall(key){
  /* the decals carved out here leave the scene mid-build, so clearLevelScene
     never sees them — dispose their (per-decal) texture/material/geometry now
     and drop them from the registry instead of leaving dead entries */
  for(let i=wallDecals.length-1;i>=0;i--){
    const m=wallDecals[i];
    if(!m.userData.wallKeys || !m.userData.wallKeys.includes(key)) continue;
    scene.remove(m);
    m.geometry.dispose();
    if(m.material.map) m.material.map.dispose();
    m.material.dispose();
    wallDecals.splice(i,1);
  }
}
/* ---------------- the level-0 troffer fixture ----------------
   A recessed housing with an OPEN bottom, the lamps hung inside it and a real
   egg-crate louvre below them. The record driving it (makeLightRecord) is the
   shared one; only the shell differs from the library's hanging strip.
   Assets live at module level and are markShared'd: buildLevel runs on every
   respawn, and regenerating identical canvases/geometry each time was pure
   churn (the library's makeFixture already worked this way).

   THE GRID UNDER THE LAMPS IS ROUND BAR, and it has to be. It was twenty
   single quads — a real egg-crate louvre blade, 1.4mm of steel — and that is
   an object that DISAPPEARS from the one place everybody looks at a ceiling
   light from, straight up at it, then reappears as graph paper the moment you
   step aside. Round bar presents the same 16mm from every angle. The housing
   was also six draws (a box with a six-material array); merged, the shell is
   one, and the guard grid is still one.

   IT IS RECESSED, half its depth up inside the ceiling — which needs a real
   HOLE in the ceiling, not just a shift. Everything above WALL_H (the pan,
   the reflector, both lamps) is otherwise occluded by the very plane it is
   set into: the fixture would come out as a dark slot with a grid over it.
   scene.js cuts the openings (see ceilingGeometry), and the TRIM FLANGE stays
   down at the ceiling line lapping over the cut edge — that flange is the
   only thing hiding the 6mm clearance the opening is cut with. */
const FW=CELL*0.66, FD=CELL*0.34;    // the fixture's footprint
const HOUSE_D=0.165;                 // deep enough to actually recess the lamps
const RISE=HOUSE_D*0.5;              // half of that goes up inside the ceiling
const FLANGE=0.035;                  // the trim's reach onto the tile (was 0.05)
const OPEN_C=0.006;                  // clearance the ceiling opening is cut with
const TUBE_Y=-0.068, TUBE_Z=FD/6, TUBE_L=CELL*0.55, TUBE_R=0.042;
const ROD_R=0.008, ROD_Y=-HOUSE_D+0.005+ROD_R;
const TEE=0.035;                      // the ceiling grid's half width
const SHEET=0.014;                   // the steel's thickness
/* the tubes themselves are the shared filament asset (textures.js): burnt
   electrodes, worn phosphor, and — on the dying ones — the end-of-life hue
   drift toward orange at the centre. The library's hanging strips import
   the same two maps. */
texFor(0,1);                       // which floors these maps belong to (see makeCanvas in textures.js)
export const tubeTex = makeTubeTexture(false), warmTubeTex = makeTubeTexture(true);
texFor(0);
/* galvanized-steel fixture frame — clearly a piece of metal hardware,
   not a patch of ceiling; faint emissive keeps it readable right next
   to its own glowing tubes */
const housingSide=new THREE.MeshPhongMaterial({map:texGalv,color:0xb4b2aa,emissive:0x0d0d0b,
  specular:0x2c2b26,shininess:26});
/* build a set of positioned boxes and hand back ONE geometry. mergeStatic
   returns a Mesh (and freezes it) — the geometry is what's wanted here, so
   every fixture can hang its own Mesh on the same buffers. */
function bakeParts(parts,mat){
  const mg=mergeStatic(parts,mat);
  for(const p of parts) p.geometry.dispose();
  return mg.geometry;
}
/* a rectangular ring of four mitred faces between two outlines (half-width,
   half-depth, height), facing `out`ward or into the box */
function ringFaces(w0,d0,y0,w1,d1,y1,out,uvOf){
  const pos=[],nor=[],uv=[],idx=[], s=out?1:-1;
  for(let k=0;k<4;k++){
    const C=(w,d,q)=>[[w,-d],[w,d],[-w,d],[-w,-d]][q&3];
    const [ax,az]=C(w0,d0,k),[bx,bz]=C(w0,d0,k+1),[cx,cz]=C(w1,d1,k+1),[ex,ez]=C(w1,d1,k);
    const b=pos.length/3, N=new THREE.Vector3(cx-ax,y1-y0,cz-az).cross(new THREE.Vector3(bx-ax,0,bz-az)).normalize();
    const away=N.x*ax+N.z*az+N.x*bx+N.z*bz, flat=Math.abs(N.y)>0.999;
    if(flat? N.y>0 : away*s<0) N.negate();
    for(const[x,y,z]of[[ax,y0,az],[bx,y0,bz],[cx,y1,cz],[ex,y1,ez]]){
      pos.push(x,y,z); nor.push(N.x,N.y,N.z);
      uv.push(...(uvOf? uvOf(x,z) : [(k&1? x:z)/0.5,(k&1? z:x)/0.5+y/0.5]));
    }
    const f=new THREE.Vector3(bx-ax,0,bz-az).cross(new THREE.Vector3(cx-ax,y1-y0,cz-az)).dot(N)>0;
    idx.push(...(f? [b,b+1,b+2, b,b+2,b+3] : [b,b+2,b+1, b,b+3,b+2]));
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("normal",new THREE.Float32BufferAttribute(nor,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx);
  return g;
}
const shellGeo=(()=>{
  const parts=[], P=(w,hh,d,x,y,z)=>{
    const m=new THREE.Mesh(scaleBoxUV(new THREE.BoxGeometry(w,hh,d),w,hh,d,0.5));
    m.position.set(x,y,z); parts.push(m);
  };
  // open-topped: the pan is above the ceiling, where nobody can be
  const H2=HOUSE_D-0.012, CY=-0.012-H2/2;
  for(const s of[-1,1]) P(SHEET,H2,FD, s*(FW/2-SHEET/2),CY,0);
  for(const s of[-1,1]) P(FW-2*SHEET,H2,SHEET, 0,CY,s*(FD/2-SHEET/2));
  /* the trim flange: a RING, at the ceiling line, lapping outward over the cut
     tile edge. Its outer lip starts 1.5mm above the ceiling plane so the two
     intersect rather than fight for the same depth, and it must never be a
     solid plate — that would close the opening it is trimming. A short edge,
     then a face that slopes in to the housing, so each side takes the room's
     light at its own angle. */
  const FY=-RISE+0.0015, hw=FW/2, hd=FD/2;
  for(const g of[ringFaces(hw+FLANGE,hd+FLANGE,FY,hw+FLANGE,hd+FLANGE,FY-0.006,true),
                 ringFaces(hw+FLANGE,hd+FLANGE,FY-0.006,hw,hd,FY-0.020,true)]) parts.push(new THREE.Mesh(g));
  for(const s of[-1,1]) P(0.028,0.018,FD, s*(FW/2-0.014),-HOUSE_D+0.009,0);   // the rim the
  for(const s of[-1,1]) P(FW-0.056,0.018,0.028, 0,-HOUSE_D+0.009,s*(FD/2-0.014)); // grid sits in
  return bakeParts(parts,housingSide);
})();
/* lampholders. Ivory plastic, not steel — and they are the detail that says
   the tube is SEATED in something rather than floating in a box. */
const holderMat=new THREE.MeshPhongMaterial({color:0xcfc8b2,emissive:0x131208,
  specular:0x3a382c,shininess:24});
const holderGeo=(()=>{
  const parts=[];
  for(const sx of[-1,1])for(const sz of[-1,1]){
    const m=new THREE.Mesh(new THREE.BoxGeometry(0.042,0.088,0.058));
    m.position.set(sx*(TUBE_L/2+0.024),TUBE_Y+0.004,sz*TUBE_Z); parts.push(m);
  }
  return bakeParts(parts,holderMat);
})();
const tubeGeo=(()=>{
  const parts=[];
  for(const sz of[-1,1]){
    const g=new THREE.CylinderGeometry(TUBE_R,TUBE_R,TUBE_L,10);
    g.rotateZ(Math.PI/2);                              // lie along x
    const m=new THREE.Mesh(g); m.position.set(0,TUBE_Y,sz*TUBE_Z); parts.push(m);
  }
  return bakeParts(parts,null);
})();
/* the guard grid: 12 × 6 cells at a ~0.22m pitch of 16mm round bar, all twenty
   rods merged into one buffer. Every rod is turned the SAME way about its own
   axis — rotateZ then rotateY for the cross runs — so that texLouvre's wrap
   puts u=0.25 (its bright side) on top of every one of them, facing the lamps.
   Getting that inconsistent lights half the grid from underneath. */
const louvreGeo=(()=>{
  const NX=12, NY=6, parts=[];
  const rod=(len,cross)=>{
    const g=new THREE.CylinderGeometry(ROD_R,ROD_R,len,6,1,true);
    g.rotateZ(Math.PI/2);                              // lie along x
    if(cross) g.rotateY(Math.PI/2);                    // …or along z, same way up
    return g;
  };
  /* the two families are one bar-diameter apart in y, because a welded grid is
     welded: bars at the same height interpenetrate, and every crossing then
     eats a bite out of whichever run is behind it — the long runs came out
     visibly DASHED. Long runs up against the lamps, cross bars under them. */
  for(let i=0;i<=NX;i++){
    const m=new THREE.Mesh(rod(FD,true)); m.position.set(-FW/2+i*(FW/NX),ROD_Y,0); parts.push(m);
  }
  for(let j=0;j<=NY;j++){
    const m=new THREE.Mesh(rod(FW,false)); m.position.set(0,ROD_Y+2*ROD_R,-FD/2+j*(FD/NY)); parts.push(m);
  }
  return bakeParts(parts,null);
})();
/* the reflector is a TROUGH: a flat pan over the lamps and four sides folded
   down to the mouth. It is one unlit draw, so the folds are told apart by the
   print, which is laid straight down through it (texReflector) and keeps its
   lanes over the tubes. */
const glowGeo=(()=>{
  const w=FW/2-SHEET-0.001, d=FD/2-SHEET-0.001, IN=0.105, Y0=-HOUSE_D+0.019, Y1=-0.016;
  const at=(x,z)=>[0.5+x/(2*w),0.5+z/(2*d)];
  const pan=new THREE.PlaneGeometry(2*(w-IN),2*(d-IN)); pan.rotateX(Math.PI/2); pan.translate(0,Y1,0);
  const P=pan.attributes.position, U=pan.attributes.uv;
  for(let i=0;i<P.count;i++) U.setXY(i,...at(P.getX(i),P.getZ(i)));
  return bakeParts([pan,ringFaces(w,d,Y0,w-IN,d-IN,Y1,false,at)].map(g=>new THREE.Mesh(g)),null);
})();
markShared(tubeTex,warmTubeTex,texGalv,texReflector,texLouvre,
           shellGeo,holderGeo,tubeGeo,louvreGeo,glowGeo,housingSide,holderMat);
/* the TUBES are the light source — the housing interior only catches spill,
   so every backplate sits darker than its tubes: a faint glow on dying
   fixtures, a brighter (but still secondary) wash on healthy ones.
   glowMat = backplate, tubeMat = tubes, louvMat = the guard rods; all three
   stay per-fixture (lights.js drives their colors every frame), created fresh
   here and disposed with the level. */
function makeTroffer(warm){
  const glowMat=new THREE.MeshBasicMaterial({map:texReflector,
    color: warm?0x4d3419:0xb8b2a2});
  const tubeMat=new THREE.MeshBasicMaterial({map: warm? warmTubeTex:tubeTex,
                                             color: warm?0xffffff:0xfff6cf});
  /* painted steel a few centimetres under a burning lamp: lights.js drives
     the emissive so the rods go dark WITH the fixture instead of hanging
     there lit under a dead one */
  const louvMat=new THREE.MeshPhongMaterial({map:texLouvre,
    color:0x33322d,emissive:0x000000,specular:0x8e8b80,shininess:70});
  louvMat.onBeforeCompile=wallCompile; louvMat.extensions={derivatives:true};
  const fix=new THREE.Group();
  /* the whole fixture rides up by RISE — see the header: the ceiling has a
     hole cut for it, so everything above WALL_H is seen THROUGH that hole */
  const add=(geo,mat,y)=>{ const m=new THREE.Mesh(geo,mat); m.position.y=WALL_H+RISE+(y||0); fix.add(m); return m; };
  add(shellGeo,housingSide);
  add(holderGeo,holderMat);
  add(glowGeo,glowMat);
  add(tubeGeo,tubeMat);
  add(louvreGeo,louvMat);
  return {fix, glowMat, tubeMat, louvMat};
}
/* ---------------- the ceiling field ----------------
   One plane with a texture on it can't hold a recessed fixture: the plane is
   opaque and 8cm of the troffer lives above it. So the field is emitted in
   pieces: rows of cells run together into long quads round the openings cut
   for the fixtures (straight over the walls, which hide them), and a cell with
   a tile gone, hanging, sagging or badly seated (planTiles) is laid tile by tile. No cell
   has both. UVs come straight from world position, so the tiling runs across
   the joins exactly as the single plane's did, and the whole thing is still one
   draw call.
   Winding: a face is turned to agree with the normal it is given, or the field
   faces up into the void and the level has no ceiling at all. */
function ceilingGeometry(SZ,openings,tiles){
  const pos=[],uv=[],nor=[],idx=[], half=SZ/2;
  const face=(P,n,UV)=>{
    const b=pos.length/3, [A,B,C]=P;
    const u=[B[0]-A[0],B[1]-A[1],B[2]-A[2]], v=[C[0]-A[0],C[1]-A[1],C[2]-A[2]];
    const N=n.length===3&&typeof n[0]==="number"? [n,n,n,n] : n, m=N[0];
    const s=(u[1]*v[2]-u[2]*v[1])*m[0]+(u[2]*v[0]-u[0]*v[2])*m[1]+(u[0]*v[1]-u[1]*v[0])*m[2];
    P.forEach((p,i)=>{ pos.push(...p); nor.push(...N[i]); const q=UV? UV[i]:[p[0],p[2]]; uv.push((q[0]+half)/SZ,(q[1]+half)/SZ); });
    if(s>0) idx.push(b,b+1,b+2, b,b+2,b+3); else idx.push(b,b+2,b+1, b,b+3,b+2);
  };
  const quad=(x0,z0,x1,z1)=>face([[x0,0,z0],[x1,0,z0],[x1,0,z1],[x0,0,z1]],[0,-1,0]);
  /* the tee that a lifted-out tile leaves standing round its hole */
  const tee=(x,z)=>{ const a=TEE, b=1-TEE; quad(x,z,x+1,z+a); quad(x,z+b,x+1,z+1); quad(x,z+a,x+a,z+b); quad(x+b,z+a,x+1,z+b); };
  /* a tile hanging by one edge is wet board, not a hatch: level where the tees
     still hold it, steeper all the way to a broken edge, one side further gone
     than the other. Its normals go half the way with the bend: the lamps
     hang under the ceiling and only graze it, so a face turned square to one
     shone out yellow, and past 30 degrees shadeCompile takes it for a wall.
     It wears the plan's corner tile, whose hash is exactly 0 on every GPU: the
     darkest of them, and never one of the yellowed ones. */
  const soaked=(t,x,z,L)=>{
    const r=placeRng(0x6b8e21); r.at(x,z);
    const M=6, V=[0,0.10,0.21,0.40,0.60,0.80,1], TH=0.021, end=0.50+(t.hang-0.16)*2.3, tw=r(0.14,0.30)*(r()<0.5?-1:1), low=r(0.02,0.06), pw=r(1.1,1.6);
    const cut=[], lip=[]; for(let i=0;i<=M;i++){ const f=tw>0? i/M:1-i/M; cut.push(1-r(0.01,0.07)-r(0.7,1)*[0,0,0,0.02,0.05,0.16,0.30][Math.round(f*M)]); lip.push(r(-0.004,0.022)); }
    const S=80, bend=cut.map((_,i)=>{ const f=i/M*2-1, A=end*(1+tw*f), P=[[0,0]]; let X=0,Y=0;
      for(let k=1;k<=S;k++){ const a=A*Math.pow((k-0.5)/S,pw); X+=Math.cos(a)*(L+0.012)/S; Y-=Math.sin(a)*(L+0.012)/S; P.push([X,Y]); } return P; });
    const turn=(X,Z)=>t.turn===0? [X,Z] : t.turn===1? [-X,-Z] : t.turn===2? [-Z,X] : [Z,-X];
    /* i across, q out along the board: wide enough to lie on the side tees until it drops between them */
    const at=(i,q)=>{ const P=bend[i], k=Math.min(S-1,Math.floor(q*S)), g=q*S-k, f=i/M*2-1, w=(L/2)*(q<0.15? 1.02:0.982);
      const s=Math.max(0,tw>0? f:-f), e=Math.max(0,q-0.55)/0.45;
      const [X,Z]=turn(-L/2-0.012+P[k][0]+(P[k+1][0]-P[k][0])*g,f*w); return [x+0.5+X,0.005+P[k][1]+(P[k+1][1]-P[k][1])*g-low*s*s*e*e,z+0.5+Z]; };
    const lie=n=>{ const h=Math.hypot(n[0],n[2]), g=Math.min(0.42,h*0.5), k=h>0? g/h:1, y=Math.sqrt(1-g*g); return [n[0]*k,n[1]<0?-y:y,n[2]*k]; };
    const lo=[],nl=[],hi=[],uvs=[];
    for(let i=0;i<=M;i++){ lo.push([]); nl.push([]); hi.push([]); uvs.push([]); for(let j=0;j<V.length;j++){
      const q=V[j]*cut[i], p=at(i,q), A=at(Math.max(0,i-1),q), B=at(Math.min(M,i+1),q), C=at(i,Math.max(0,q-0.04)), D=at(i,Math.min(1,q+0.04));
      const u=[B[0]-A[0],B[1]-A[1],B[2]-A[2]], v=[D[0]-C[0],D[1]-C[1],D[2]-C[2]]; let n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      const l=Math.hypot(...n)*(n[1]>0?-1:1); n=n.map(k=>k/l);
      const o=j===V.length-1? at(i,Math.min(1,q+lip[i])) : p;
      lo[i].push(p); nl[i].push(lie(n)); hi[i].push([o[0]-n[0]*TH,o[1]-n[1]*TH,o[2]-n[2]*TH]);
      const U=turn((q-0.5)*0.88,(i/M-0.5)*0.88); uvs[i].push([0.5-half+U[0],0.5-half+U[1]]); } }
    const up=n=>[-n[0],-n[1],-n[2]];
    for(let i=0;i<M;i++)for(let j=0;j+1<V.length;j++){
      const c=[[i,j],[i+1,j],[i+1,j+1],[i,j+1]], UV=c.map(([a,b])=>uvs[a][b]), n=c.map(([a,b])=>nl[a][b]);
      face(c.map(([a,b])=>lo[a][b]),n,UV); face(c.map(([a,b])=>hi[a][b]),n.map(up),UV);
    }
    const rim=(a,b)=>{ const A=lo[a[0]][a[1]], B=lo[b[0]][b[1]], P=[A,B,hi[b[0]][b[1]],hi[a[0]][a[1]]], m=[(A[0]+B[0])/2-x-0.5,-0.8,(A[2]+B[2])/2-z-0.5], l=Math.hypot(...m), n=lie(m.map(v=>v/l));
      const e=[uvs[a[0]][a[1]],uvs[b[0]][b[1]]], k=o=>[o[0]*0.97-half*0.03+0.015,o[1]*0.97-half*0.03+0.015]; face(P,n,[e[0],e[1],k(e[1]),k(e[0])]); };
    const J=V.length-1; for(let i=0;i<M;i++) rim([i,J],[i+1,J]);
    for(let j=1;j<J;j++){ rim([0,j],[0,j+1]); rim([M,j],[M,j+1]); }
  };
  for(let cz=0;cz<H;cz++)for(let cx=0;cx<W;cx++){
    const x0=-half+cx*CELL, z0=-half+cz*CELL, z1=z0+CELL, k=cz*W+cx;
    const T=tiles.get(k);
    if(!T){
      /* a run of whole cells: strips above and below its fixtures' openings,
         and the pieces between them */
      const O=[]; let e=cx;
      for(;;e++){ const o=openings.get(k+e-cx); if(o) O.push(o); if(e+1>=W||tiles.has(k+e+1-cx)) break; }
      const xe=x0+(e-cx+1)*CELL; cx=e;
      if(!O.length){ quad(x0,z0,xe,z1); continue; }
      const oz0=O[0].z-O[0].d/2, oz1=O[0].z+O[0].d/2; let x=x0;
      quad(x0,z0,xe,oz0); quad(x0,oz1,xe,z1);
      for(const o of O){ quad(x,oz0,o.x-o.w/2,oz1); x=o.x+o.w/2; }
      quad(x,oz0,xe,oz1);
      continue;
    }
    for(let j=0;j<4;j++)for(let i=0;i<4;i++){
      const t=T[j*4+i], x=x0+i, z=z0+j;
      if(!t){ let e=i; while(e<3&&!T[j*4+e+1]) e++; quad(x,z,x0+e+1,z+1); i=e; continue; }
      tee(x,z);
      const a=TEE, b=1-TEE;
      if(t.sag){
        /* pinned on the tee all round and bellied by the water it has held */
        const G=[-1,-0.45,0.45,1], c=(a+b)/2, r=(b-a)/2;
        const pt=(u,v)=>[x+c+u*r,-t.sag*(1-u*u)*(1-v*v),z+c+v*r];
        const nn=(u,v)=>{ const gx=2*u*(1-v*v)*t.sag/r, gz=2*v*(1-u*u)*t.sag/r, l=Math.hypot(gx,1,gz); return [gx/l,-1/l,gz/l]; };
        for(let v=0;v<3;v++)for(let u=0;u<3;u++){
          const Q=[[G[u],G[v]],[G[u+1],G[v]],[G[u+1],G[v+1]],[G[u],G[v+1]]];
          face(Q.map(q=>pt(...q)),Q.map(q=>nn(...q)));
        }
        continue;
      }
      /* the hole: four short steel sides, and then nothing */
      const U=0.26, e0=[x+a,z+a], e1=[x+b,z+b];
      for(const[A,B,n]of[[[e0[0],e0[1]],[e1[0],e0[1]],[0,0,1]],[[e0[0],e1[1]],[e1[0],e1[1]],[0,0,-1]],
                         [[e0[0],e0[1]],[e0[0],e1[1]],[1,0,0]],[[e1[0],e0[1]],[e1[0],e1[1]],[-1,0,0]]]){
        const s=[[A[0]-n[0]*a,A[1]-n[2]*a],[B[0]-n[0]*a,B[1]-n[2]*a]];
        face([[A[0],0,A[1]],[B[0],0,B[1]],[B[0],U,B[1]],[A[0],U,A[1]]],n,[s[0],s[1],s[1],s[0]]);
      }
      if(!t.hang&&!t.slip) continue;
      const L=b-a, c=x+0.5, d=z+0.5;
      if(t.hang){ soaked(t,x,z,L); continue; }
      /* the tile that belongs there, out of true in its frame */
      const ca=Math.cos(t.rot), sa=Math.sin(t.rot), TH=0.018;
      const at=(s,q,up)=>{ const h=t.slip, X=(s-0.5)*L, Z=(q-0.5)*L;
        return [c+t.dx+X*ca-Z*sa,0.004+up+(h[0]*(1-s)+h[1]*s)*(1-q)+(h[3]*(1-s)+h[2]*s)*q,d+t.dz+X*sa+Z*ca];
      };
      const uvAt=(s,q)=>[x+0.05+0.9*s,z+0.05+0.9*q];
      const C4=[[0,0],[1,0],[1,1],[0,1]], lo=C4.map(p=>at(...p,0)), hi=C4.map(p=>at(...p,TH)), U4=C4.map(p=>uvAt(...p));
      const gx=at(1,0.5,0)[1]-at(0,0.5,0)[1], gz=at(0.5,1,0)[1]-at(0.5,0,0)[1], gl=Math.hypot(gx,1,gz), dn=[(gx*ca-gz*sa)/gl,-1/gl,(gx*sa+gz*ca)/gl];
      face(lo,dn,U4); face(hi,dn.map(v=>-v),U4);
      const mid=at(0.5,0.5,TH/2);
      for(let e=0;e<4;e++){
        const f=(e+1)%4, m=[0,1,2].map(q=>(lo[e][q]+lo[f][q]+hi[e][q]+hi[f][q])/4-mid[q]), l=Math.hypot(...m);
        face([lo[e],lo[f],hi[f],hi[e]],m.map(v=>v/l),[U4[e],U4[f],U4[f],U4[e]]);
      }
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute("normal",new THREE.Float32BufferAttribute(nor,3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(idx);
  return geo;
}

/* ---- the wall of one cell ----
   Only the faces that look into a room, each carrying its two mouldings as
   real sections: the skirting stands SKIRT_P proud with a bevelled top, and
   the ceiling's L-trim has a leg down the paper and a leg out under the
   tiles. Both sit exactly on the bands texWall prints for them, so the paper
   is untouched. SKIRT_P must stay under the 20mm the mold hangs off the wall.
   A strip runs past its cell at an outside corner and stops short at an
   inside one, which mitres it against its neighbour. */
const SKIRT_H=WALL_H*14/256, SKIRT_P=0.014, SKIRT_B=0.011;
const TRIM_H=WALL_H*7/1024, TRIM_W=0.022, TRIM_T=0.003;
/* `door` (a face's dx,dz) dresses the carved elevator cell: mouldings only,
   and on that face the skirting stops under the jambs */
const JAMB=1.21;
function wallCellGeo(cx,cy,mouldOnly,door){
  const pos=[],nor=[],uv=[],idx=[], E=CELL/2;
  for(const[dx,dz]of[[1,0],[-1,0],[0,1],[0,-1]]){
    if(isWall(cx+dx,cy+dz)) continue;
    const rx=dz, rz=-dx;                                  // the viewer's right along the face
    const end=s=> !isWall(cx+rx*s,cy+rz*s)? 1 : isWall(cx+rx*s+dx,cy+rz*s+dz)? -1 : 0;
    const eL=end(-1), eR=end(1);
    const strip=(o0,y0,o1,y1,a=-E,b=E,dv=0)=>{                 // offset from the wall and height, bottom then top
      const L=Math.hypot(y1-y0,o0-o1), no=(y1-y0)/L, ny=(o0-o1)/L, i=pos.length/3;
      for(const[t,o,y,e]of[[a,o0,y0,eL],[b,o0,y0,eR],[b,o1,y1,eR],[a,o1,y1,eL]]){
        const r=t+(Math.abs(t)===E? Math.sign(t)*e*o : 0);
        pos.push(dx*(E+o)+rx*r, y-WALL_H/2, dz*(E+o)+rz*r);
        nor.push(dx*no,ny,dz*no);
        uv.push(r/CELL+0.5,Math.min(0.9985,(y+dv)/WALL_H));
      }
      idx.push(i,i+1,i+2, i,i+2,i+3);
    };
    const isDoor=door&&door[0]===dx&&door[1]===dz;
    for(const[a,b]of isDoor? [[-E,-JAMB],[JAMB,E]] : [[-E,E]]){
      strip(SKIRT_P,0,SKIRT_P,SKIRT_H-SKIRT_B,a,b);
      strip(SKIRT_P,SKIRT_H-SKIRT_B,0.0,SKIRT_H,a,b,-0.03);     // clear of the lit lip the map prints
    }
    if(!mouldOnly) strip(0,SKIRT_H,0,WALL_H-TRIM_H);
    strip(0.002,WALL_H-TRIM_H,0.002,WALL_H-TRIM_T);
    /* the leg under the tiles, seen from below: wall to lip, then the lip */
    strip(0.002,WALL_H-TRIM_T,TRIM_W,WALL_H-TRIM_T-0.0004);
    strip(TRIM_W,WALL_H-TRIM_T,TRIM_W,WALL_H+0.001);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("normal",new THREE.Float32BufferAttribute(nor,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(idx);
  return g;
}
/* ---- the room's own shade ----
   The pool lights cast no shadows, so a lamp lit the far side of every wall
   it stood behind and nothing in the level touched the thing next to it. The
   walls run floor to ceiling, so whether a lamp is seen from a point does not
   depend on height: ONE small map over the plan holds it for carpet, tiles
   and paper alike. Eight texels a cell, one shared texture rewritten a build:
     R  the share of the lamps' light that arrives, for anything level
     G  the same for a wall facing ±x, B for one facing ±z — weighted by the
        angle, or a lamp behind the wall would darken the lit side of it
     A  distance to the nearest wall face, −0.25…2m, for the contact shade
   A lamp is a 2.2m tube and is sampled along its length, which is where the
   soft edges come from. It is a RATIO on the live light, so flicker, surge and
   shockwave go through it unchanged. Texels inside a wall carry the average
   of the open ones beside them, for the filter to read at the wall line. */
const SHADE_N=8, SHADE_W=W*SHADE_N, SHADE_H=H*SHADE_N;
const shadeTex=markShared(new THREE.DataTexture(new Uint8Array(SHADE_W*SHADE_H*4),SHADE_W,SHADE_H,THREE.RGBAFormat));
shadeTex.minFilter=shadeTex.magFilter=THREE.LinearFilter;
function bakeRoomShade(slots){
  const D=shadeTex.image.data, solid=new Uint8Array(W*H);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++) solid[y*W+x]=isWall(x,y)?1:0;
  const N=SHADE_N, F=slots.map(s=>({x:(s.x+0.5)*N,z:(s.y+0.5)*N,cx:s.x,cy:s.y,k:s.warm?0.5:1}));
  const TUBE=[-1.0,-0.6,-0.2,0.2,0.6,1.0], M=CELL/N;
  /* a straight walk through the plan, in cells */
  const clear=(ax,az,bx,bz)=>{
    let x=Math.floor(ax), z=Math.floor(az); const ex=Math.floor(bx), ez=Math.floor(bz);
    const dx=bx-ax, dz=bz-az, sx=dx>0?1:-1, sz=dz>0?1:-1;
    const tx=dx?Math.abs(1/dx):1e9, tz=dz?Math.abs(1/dz):1e9;
    let nx=dx? (dx>0? x+1-ax : ax-x)*tx : 1e9, nz=dz? (dz>0? z+1-az : az-z)*tz : 1e9;
    for(let i=0;i<12&&(x!==ex||z!==ez);i++){
      if(nx<nz){ x+=sx; nx+=tx; } else { z+=sz; nz+=tz; }
      if(solid[z*W+x]) return false;
    }
    return true;
  };
  for(let cy=0;cy<H;cy++)for(let cx=0;cx<W;cx++){
    if(solid[cy*W+cx]) continue;
    const near=F.filter(f=>Math.abs(f.cx-cx)<=3&&Math.abs(f.cy-cy)<=3);
    /* nothing solid in the box between two cells: no ray across it can stop */
    for(const f of near){
      f.free=true;
      for(let v=Math.min(cy,f.cy);v<=Math.max(cy,f.cy);v++)for(let u=Math.min(cx,f.cx);u<=Math.max(cx,f.cx);u++)
        if(solid[v*W+u]) f.free=false;
    }
    const beside=[];
    for(let v=-1;v<=1;v++)for(let u=-1;u<=1;u++) if(isWall(cx+u,cy+v)) beside.push([u,v]);
    for(let j=0;j<N;j++)for(let i=0;i<N;i++){
      const X=cx*N+i+0.5, Z=cy*N+j+0.5, fx=i<N/2?1:-1, fz=j<N/2?1:-1;
      let a=0,b=0, ax=0,bx=0, az=0,bz=0;
      for(const f of near){
        const dx=(f.x-X)*M, dz=(f.z-Z)*M, d=Math.hypot(dx,dz,2);
        if(d>=11) continue;
        let see=f.free?6:0;
        if(!see) for(let k=0;k<6;k++) if(clear(X/N,Z/N,f.x/N+TUBE[k]/CELL,f.z/N+(k&1?0.08:-0.08))) see++;
        const e=f.k*Math.pow(1-d/11,2.2), v=see/6, gx=Math.max(0,fx*dx/d)*e, gz=Math.max(0,fz*dz/d)*e;
        a+=e*v; b+=e; ax+=gx*v; bx+=gx; az+=gz*v; bz+=gz;
      }
      let q=2;                                            // to the nearest wall cell, in metres
      for(const[u,v]of beside){
        const du=u<0? i+0.5 : u>0? N-i-0.5 : 0, dv=v<0? j+0.5 : v>0? N-j-0.5 : 0;
        q=Math.min(q,Math.hypot(du,dv)*M);
      }
      const o=((cy*N+j)*SHADE_W+cx*N+i)*4, s=0.004;        // no lamp near: nothing to shade
      D[o]=255*(a+s)/(b+s); D[o+1]=255*(ax+s)/(bx+s); D[o+2]=255*(az+s)/(bz+s); D[o+3]=255*(q+0.25)/2.25;
    }
  }
  bleedPlan(D,255);
  shadeTex.needsUpdate=true;
}
/* texels inside a wall take the average of the open ones beside them */
function bleedPlan(D,none){
  const N=SHADE_N, open=(x,y)=>x>=0&&y>=0&&x<SHADE_W&&y<SHADE_H&&!isWall((x/N)|0,(y/N)|0);
  for(let y=0;y<SHADE_H;y++)for(let x=0;x<SHADE_W;x++){
    if(open(x,y)) continue;
    const o=(y*SHADE_W+x)*4, i=x%N, j=y%N; let n=0,r=0,g=0,b=0,a=0;
    if(i===0||j===0||i===N-1||j===N-1)
      for(let v=-1;v<=1;v++)for(let u=-1;u<=1;u++) if(open(x+u,y+v)){ const k=((y+v)*SHADE_W+x+u)*4; r+=D[k]; g+=D[k+1]; b+=D[k+2]; a+=D[k+3]; n++; }
    D[o]=n?r/n:none; D[o+1]=n?g/n:none; D[o+2]=n?b/n:none; D[o+3]=none||!n? 0 : a/n;
  }
}
/* ---------------- what has happened to this floor ----------------
   A tiling map may only say what is true everywhere, so everything that is
   true in one place is written here: a second small map over the plan, laid
   out like the shade map and read at the same point by carpet, paper and tile.
     R  damp that has come up out of the slab, strongest where the mold is
     G  the lanes people wore into the carpet, along the ways one would walk
     B  water that came down through the ceiling, above the drips and tiles
     A  how badly the place has been let go, over tens of metres
   It holds only soft shapes at half a metre a texel; texWear's grain gives them
   their edges in the shaders. All of it runs on its own generator, seeded from
   the plan, so the game's randoms fall where they always did. */
const histTex=markShared(new THREE.DataTexture(new Uint8Array(SHADE_W*SHADE_H*4),SHADE_W,SHADE_H,THREE.RGBAFormat));
histTex.minFilter=histTex.magFilter=THREE.LinearFilter;
const WEAR_M=3.1;                            // metres a repeat of the grain
let texWear=null, _hs=1;
const hr=(a=0,b=1)=>{ _hs=(Math.imul(_hs,1103515245)+12345)&0x7fffffff; return a+(b-a)*((_hs>>>8)&0x3fffff)/0x400000; };
/* a generator started again at each place it is used, so moving a lamp or a
   bottle changes only what lies beside it, not every piece drawn after */
function placeRng(salt){
  let s=1;
  const r=(a=0,b=1)=>{ s=(Math.imul(s,1103515245)+12345)&0x7fffffff; return a+(b-a)*((s>>>8)&0x3fffff)/0x400000; };
  r.at=(x,z)=>{ let n=Math.imul(Math.round(x*8),374761393)^Math.imul(Math.round(z*8),668265263)^_hseed^salt; n=Math.imul(n^(n>>>13),1274126177); s=((n^(n>>>16))&0x7fffffff)||1; return r(); };
  return r;
}
/* smooth value noise in metres, 0…1 */
function planNoise(x,z,s,o){
  x=x/s+o*17.3+500; z=z/s+o*9.1+500;
  const ix=Math.floor(x), iz=Math.floor(z), f=x-ix, g=z-iz, u=f*f*(3-2*f), v=g*g*(3-2*g);
  const h=(a,b)=>{ let n=Math.imul(a,374761393)+Math.imul(b,668265263)+_hseed|0; n=Math.imul(n^(n>>>13),1274126177); return ((n^(n>>>16))>>>0)/4294967296; };
  const p=h(ix,iz), q=h(ix,iz+1);
  return (p+(h(ix+1,iz)-p)*u)*(1-v)+(q+(h(ix+1,iz+1)-q)*u)*v;
}
let _hseed=1;
const sstep=(a,b,x)=>{ const t=clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
const neglect=(x,z)=>sstep(0.34,0.72,planNoise(x,z,19,1)*0.68+planNoise(x,z,7,2)*0.32);
function seedHistory(){
  let h=7; for(const row of grid) for(const c of row) h=(Math.imul(h,31)+c+1)|0;
  _hs=_hseed=(h&0x7fffffff)||1;
  if(!texWear){ texWear=markShared(makeWearTexture()); texWear.anisotropy=Math.min(2,ANISO); }
}
/* the ceiling's bad patches: a tile or two gone, others hanging or bellied
   beside them. Never against a wall (the leaks and the breaker's conduit are
   there) nor in reach of a fixture's spill, which would hang across the hole. */
function planTiles(slots){
  const out=new Map(), ok=(gx,gz,m=0.55)=>{
    const cx=gx>>2, cz=gz>>2, i=gx&3, j=gz&3;
    if(isWall(cx,cz)||i===0&&isWall(cx-1,cz)||i===3&&isWall(cx+1,cz)||j===0&&isWall(cx,cz-1)||j===3&&isWall(cx,cz+1)) return false;
    const x=(gx+0.5)-W*2, z=(gz+0.5)-H*2;
    return slots.every(s=>Math.abs(s.p.x-x)>SPILL_W/2+m||Math.abs(s.p.z-z)>SPILL_D/2+m);
  };
  const list=[];
  const put=(gx,gz,t)=>{
    if(!ok(gx,gz)) return false;
    const k=(gz>>2)*W+(gx>>2), a=out.get(k)||out.set(k,[]).get(k), i=(gz&3)*4+(gx&3);
    if(a[i]) return false;
    a[i]=t; list.push({x:(gx+0.5)-W*2,z:(gz+0.5)-H*2,sag:!!t.sag,hang:!!t.hang}); return true;
  };
  const hang=()=>({hang:hr(0.16,0.42),turn:hr(0,4)|0}), sag=()=>({sag:hr(0.05,0.11)});
  for(let t=0,n=0;t<900&&n<22;t++){
    const gx=hr(4,W*4-4)|0, gz=hr(4,H*4-4)|0;
    if(neglect(gx-W*2,gz-H*2)<hr(0.2,0.9)||list.some(l=>Math.hypot(l.x+W*2-gx,l.z+H*2-gz)<9)) continue;
    if(!put(gx,gz,{})) continue;
    n++;
    for(const[a,b]of[[1,0],[0,1],[-1,0],[0,-1],[1,1]]){
      const r=hr();
      if(r<0.16) put(gx+a,gz+b,{}); else if(r<0.34) put(gx+a,gz+b,hang()); else if(r<0.62) put(gx+a,gz+b,sag());
    }
  }
  for(let t=0,n=0;t<600&&n<18;t++) if(put(hr(4,W*4-4)|0,hr(4,H*4-4)|0,hr()<0.25? hang():sag())) n++;
  out.list=list;
  /* everywhere else, and most of all where the place was looked after: a tile
     somebody lifted and did not seat again. Not drawn from hr, whose later
     draws would move; `slipped` is kept apart because no water came through it */
  const r=placeRng(0x51f3a7);
  const slip=()=>{
    const h=[0,0,0,0], c=r(0,4)|0, k=r();
    /* one in three is far enough out to be noticed in passing */
    if(r()<0.34){
      if(k<0.5){ h[c]=-r(0.065,0.105); h[(c+1)&3]=h[(c+3)&3]=-r(0.004,0.02); return {slip:h,rot:r(-0.035,0.035),dx:r(-0.03,0.03),dz:r(-0.03,0.03)}; }
      const s=r(0.055,0.095)*(r()<0.5?-1:1), o=r(-0.03,0.03); return {slip:h,rot:r(-0.05,0.05),dx:k<0.75?s:o,dz:k<0.75?o:s};
    }
    if(k<0.42){ h[c]=-r(0.028,0.055); h[(c+1)&3]=h[(c+3)&3]=-0.004; return {slip:h,rot:r(-0.025,0.025),dx:r(-0.03,0.03),dz:r(-0.03,0.03)}; }
    if(k<0.76) return {slip:h,rot:r(0.03,0.075)*(r()<0.5?-1:1),dx:r(-0.05,0.05),dz:r(-0.05,0.05)};
    h[c]=h[(c+1)&3]=r(0.055,0.12); return {slip:h,rot:r(-0.02,0.02),dx:r(-0.01,0.01),dz:r(-0.01,0.01)};
  };
  out.slipped=[];
  const nudge=(gx,gz)=>{
    if(!ok(gx,gz,-0.4)||list.some(l=>Math.hypot(l.x+W*2-gx-0.5,l.z+H*2-gz-0.5)<3)) return false;
    const k=(gz>>2)*W+(gx>>2), a=out.get(k)||out.set(k,[]).get(k), i=(gz&3)*4+(gx&3);
    if(a[i]) return false;
    a[i]=slip(); out.slipped.push({x:(gx+0.5)-W*2,z:(gz+0.5)-H*2}); return true;
  };
  for(let t=0,n=0;t<9000&&n<SLIPPED;t++){
    r.at(t,0);
    const gx=r(4,W*4-4)|0, gz=r(4,H*4-4)|0;
    if(r()<0.6&&slots.every(l=>Math.hypot(l.p.x+W*2-gx-0.5,l.p.z+H*2-gz-0.5)>4.5)) continue;       // the lamps are what people went up there for
    if(neglect(gx-W*2,gz-H*2)>r(0.25,0.9)||out.slipped.some(l=>Math.hypot(l.x+W*2-gx,l.z+H*2-gz)<3.5)||!nudge(gx,gz)) continue;
    n++;
    if(r()<0.3){ const e=r(0,4)|0; nudge(gx+[1,-1,0,0][e],gz+[0,0,1,-1][e]); }
  }
  return _tiles=out;
}
let _tiles=null;
const SLIPPED=240;                            // places, over some 9000 tiles
function bakeHistory(tiles){
  const D=histTex.image.data, N=SHADE_N, M=CELL/N, n2=SHADE_W*SHADE_H;
  const R=new Float32Array(n2), G=new Float32Array(n2), B=new Float32Array(n2);
  /* a soft mark, metres across, pulled out of round: a leak that dries in a
     true circle is a ring on the carpet from the far end of the hall */
  const mark=(F,x,z,r,a)=>{
    const X=x/M+SHADE_W/2, Z=z/M+SHADE_H/2, q=r/M;
    for(let j=Math.max(0,Math.ceil(Z-q-0.5));j<Math.min(SHADE_H,Z+q-0.5);j++)
      for(let i=Math.max(0,Math.ceil(X-q-0.5));i<Math.min(SHADE_W,X+q-0.5);i++){
        const d=Math.hypot(i+0.5-X,j+0.5-Z)/q*(0.80+0.75*planNoise(i*M,j*M,1.15,6)); if(d>=1) continue;
        const k=j*SHADE_W+i;
        F[k]+=a*(1-d*d)*(1-d*d)*(1-F[k]);
      }
  };
  for(const m of wallDecals){
    if(m.rotation.x!==0) continue;
    const p=m.position, bad=neglect(p.x,p.z);
    if(m.material.onBeforeCompile===moldCompile){
      const a=(0.35+0.65*bad)*hr(0.75,1.1), r=hr(2.2,3.6)+bad*1.6;
      mark(R,p.x,p.z,r,a);
    } else mark(B,p.x,p.z,hr(1.5,2.4),hr(0.6,0.85)+0.2*bad);
  }
  for(const t of tiles.list) mark(B,t.x,t.z,t.sag? hr(1.1,1.7):hr(1.5,2.6),t.sag? hr(0.8,1):hr(0.6,0.95));
  for(let i=0;i<60;i++) mark(B,hr(-60,60),hr(-60,60),hr(0.7,1.9),hr(0.45,0.9));
  /* lanes: the walks between places nobody goes to any more, cut across the
     corners as feet do. Each cell keeps its own offset, so walks share a lane */
  const open=()=>{ for(;;){ const x=hr(1,W-1)|0, y=hr(1,H-1)|0; if(!isWall(x,y)) return [x,y]; } };
  for(let w=0;w<20;w++){
    const path=bfsPath(...open(),...open()); if(!path||path.length<5) continue;
    let P=path.map(c=>{ const p=cellToWorld(c.cx,c.cy), k=c.cy*W+c.cx;
      return [p.x+(planNoise(k*3.7,1,1,3)-0.5)*1.3,p.z+(planNoise(k*5.1,2,1,4)-0.5)*1.3]; });
    for(let r=0;r<2;r++){ const Q=[P[0]]; for(let i=0;i+1<P.length;i++){ const a=P[i],b=P[i+1];
      Q.push([a[0]*0.75+b[0]*0.25,a[1]*0.75+b[1]*0.25],[a[0]*0.25+b[0]*0.75,a[1]*0.25+b[1]*0.75]); } P=Q; }
    for(const p of P) mark(G,p[0],p[1],1.25,0.34);
  }
  for(let y=0,k=0;y<SHADE_H;y++)for(let x=0;x<SHADE_W;x++,k++){
    if(isWall((x/N)|0,(y/N)|0)) continue;
    const wx=(x+0.5-SHADE_W/2)*M, wz=(y+0.5-SHADE_H/2)*M, o=k*4, a=neglect(wx,wz);
    D[o]=255*clamp(R[k]+(0.16+0.24*a)*planNoise(wx,wz,3.4,5),0,1);
    D[o+1]=255*clamp(G[k],0,1); D[o+2]=255*clamp(B[k],0,1); D[o+3]=255*a;
  }
  bleedPlan(D,0);
  histTex.needsUpdate=true;
}
/* wire the map into a level-0 surface's shader. A wall reads it a quarter
   metre out in front of itself — the centre of the first open texel — where
   the distance only falls short of 0.25 beside an inside corner.
   The surface's own colour and gloss go on after the lamps are summed: carried
   through the loop over them, they cost a tenth of the frame. Matt unless
   the surface sets shGloss; a branch on it inside that loop costs more than
   the highlight does. */
function shadeCompile(sh){
  sh.uniforms.uShade={value:shadeTex};
  sh.vertexShader=sh.vertexShader
    .replace("#include <common>","#include <common>\nvarying vec2 vShUv;\nvarying vec4 vShSel;")
    .replace("#include <project_vertex>",`#include <project_vertex>
  {
    vec3 wn=normalize(mat3(modelMatrix)*objectNormal), wp=(modelMatrix*vec4(transformed,1.0)).xyz;
    bool up=dot(wn.xz,wn.xz)>0.25;
    vShUv=(wp.xz+(up? normalize(wn.xz)*0.25 : vec2(0.0)))/${(W*CELL).toFixed(1)}+0.5;
    vShSel=vec4(up? (abs(wn.x)>abs(wn.z)? vec2(1.0,0.0):vec2(0.0,1.0)) : vec2(0.0), up?1.0:0.0, wp.y);
  }`);
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>","#include <common>\nuniform sampler2D uShade;\nvarying vec2 vShUv;\nvarying vec4 vShSel;\nvec4 shS;\nfloat shGloss;")
    .replace("#include <map_fragment>","shS=texture2D(uShade,vShUv);\nshGloss=0.0;\n#include <map_fragment>")
    .replace("#include <lights_phong_fragment>","vec3 shCol=diffuseColor.rgb;\ndiffuseColor.rgb=vec3(1.0);\n#include <lights_phong_fragment>")
    .replace("#include <lights_fragment_end>",`#include <lights_fragment_end>
  {
    vec4 S=shS;
    float d=S.a*2.25-0.25, up=vShSel.z, h=vShSel.w, t=${WALL_H.toFixed(2)}-h;
    float lit, ao;
    if(up>0.5){
      float k=1.0-clamp(d*4.0,0.0,1.0);
      vec3 e=exp(vec3(-h*2.0,-h*22.0,-t*3.6));
      lit=dot(S.gb,vShSel.xy);
      ao=(1.0-0.46*k*k)*(1.0-0.38*e.x)*(1.0-0.25*e.y)*(1.0-0.55*e.z);
    } else {
      vec2 e=exp(-max(d,0.0)*vec2(1.9,14.0));
      lit=S.r; ao=(1.0-0.50*e.x)*(1.0-0.45*e.y);
    }
    reflectedLight.directDiffuse*=shCol*1.08*ao*mix(0.26,1.0,lit);      // the lift keeps the floor's mean level
    reflectedLight.directSpecular*=ao*lit*shGloss;
    reflectedLight.indirectDiffuse*=shCol*ao;
  }`);
}
/* the history map and its grain, for whichever surface asks */
function historyCompile(sh){
  sh.uniforms.uHist={value:histTex};
  sh.uniforms.uWear={value:texWear};
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>","#include <common>\nuniform sampler2D uHist;\nuniform sampler2D uWear;\nvec4 hiS;\nvec4 weS;");
}
/* ---- the paper ----
   The print is the tiling map's; what the years did to it is the plan's. Damp
   climbs from the skirting to a tide line, leaks come down from the ceiling,
   and where either has been at it long enough the paper has let go and torn,
   down to the plaster. Behind all of it the plaster was never flat, which only
   a lamp raking down the wall gives away.
   The drips and the guard rods share this one program (uPaper 0): a drip
   shades with the wall it is on, and the rods' emissive takes their map. */
let texTear=null;
function wallCompile(sh){
  shadeCompile(sh);
  historyCompile(sh);
  if(!texTear) texTear=markShared(makeTearTexture());
  sh.uniforms.uTear={value:texTear};
  sh.uniforms.uPaper={value:this.userData.paper?1:0};
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>","#include <common>\nuniform float uPaper;\nuniform sampler2D uTear;\nvec2 paperN;\n#if __VERSION__>=300\n#define rdAt(t,p,l) textureLod(t,p,l)\n#else\n#define rdAt(t,p,l) texture2D(t,p)\n#endif")
    .replace("#include <map_fragment>",`#include <map_fragment>
  paperN=vec2(0.0);
  /* everything that needs a derivative stays outside the branches, or the D3D
     compiler flattens them and every dry wall pays for a wet one */
  float h=vShSel.w;
  hiS=texture2D(uHist,vShUv);
  vec2 q=vec2(dot(vShUv,vShSel.yx)*${(W*CELL).toFixed(1)}+vShSel.x*1.37,h), qx=dFdx(q), qy=dFdy(q);
  weS=texture2D(uWear,q/${WEAR_M.toFixed(1)});
  vec2 dn=vec2(dFdx(weS.r),dFdy(weS.r)), dh=vec2(qx.y,qy.y);
  if(uPaper>0.5){
    float n=weS.r-0.5, wet=max(hiS.r,hiS.b), damp=0.0, on=smoothstep(${SKIRT_H.toFixed(3)},${(SKIRT_H+0.02).toFixed(3)},h);
    float old=smoothstep(0.25,0.9,hiS.a+n*0.5);
    vec3 c=diffuseColor.rgb;
    c=mix(c,dot(c,vec3(0.35,0.5,0.15))*vec3(1.10,1.0,0.62),0.45*old)*(1.0-0.22*old);
    /* metres inside each tide line. A stain is darkest at the line it dried
       back to and pales behind it: filled evenly it is a bush painted on the wall */
    float rise=hiS.r*1.25-h+n*0.50, fall=hiS.b*1.9-${WALL_H.toFixed(2)}+h+n*0.75;
    /* every wall is a little damp: these margins are the furthest any of what follows reaches */
    if(wet>0.03&&max(rise+0.45,fall+0.05)>0.0){
      vec3 e=exp(-max(vec3(rise,rise+0.17,fall),0.0)*vec3(7.0,14.0,4.0));
      float wetR=smoothstep(-0.02,0.025,rise)*(0.40+0.60*e.x)
        +0.35*smoothstep(-0.02,0.02,rise+0.17+0.1*n)*e.y+0.22*smoothstep(0.25,1.0,rise);
      wetR*=smoothstep(0.03,0.13,hiS.r);
      float wetF=smoothstep(-0.05,0.06,fall)*(0.36+0.64*e.z)*smoothstep(0.10,0.30,hiS.b);
      damp=min(1.0,max(wetR,wetF));
      c*=mix(vec3(1.0),vec3(0.46,0.40,0.28),damp);
      float up=rise-0.42-h*0.25-max(0.0,1.0-3.0*hiS.r), down=fall-0.85-max(0.0,1.0-3.0*hiS.b);
      float gone=max(up,down)*0.8+n*0.75+(hiS.a-0.72)*0.6;
      /* Close to, a tear is not a stain's outline: it is cut again off its own
         map. Past a few millimetres a pixel it goes back to the soft one. */
      float px=max(length(qx),length(qy)), near=(1.0-smoothstep(0.0036,0.0064,px))*on;
      vec3 dry=vec3(0.42,0.36,0.215)*(0.70+0.38*weS.r+0.16*weS.g)*(1.0-0.40*damp), paper=c;
      if(near<1.0){
        float bare=smoothstep(0.0,0.012,gone)*on, lip=smoothstep(-0.022,-0.006,gone)*(1.0-bare)*on;
        /* light comes from above: the torn edge overhead throws shade on the
           plaster, the one underneath catches the lamp */
        vec2 dg=1.15*dn+(up>down? -1.0:0.8)*dh;
        float over=clamp(-dot(dg,dh)/(length(dg)*length(dh)+1e-7),-1.0,1.0);
        vec3 plaster=dry*(1.0-(0.40+0.28*over)*(1.0-smoothstep(0.0,0.055+0.03*over,gone)));
        c=mix(c,c*(1.25-0.45*over)+0.012,lip);
        c=mix(c,plaster,bare);
      }
      /* The reads in here name their own mip, so only torn wall pays for them */
      if(near>0.0&&gone>-0.09){
        const float S=${(1/TEAR_M).toFixed(5)};
        /* the field falls about 1.5 a metre, so over that it is metres from the edge.
           Not measured off dn: that is flat across a grain texel, and shows as squares */
        const float sl=1.5;
        float aa=max(px*0.6,0.0005), lod=max(0.0,log2(px*${(texTear.image.width/TEAR_M).toFixed(1)})-0.5);
        vec4 T=rdAt(uTear,q*S,lod);
        /* scraps still stuck where the rest came away: whole shards of the same map */
        float stuck=0.36-0.65*max(weS.a-0.56,0.0);
        float d=min(gone+(T.r-0.5)*0.17,(T.r-0.5+stuck)*0.6)/sl;
        float lift=smoothstep(0.50,0.68,weS.a+(weS.g-0.5)*0.2);
        vec3 sheet=paper*(1.0+0.16*lift*smoothstep(-0.010,0.0,d));       // where it curls off the wall it meets the lamp
        if(d>-aa){
          /* neither the shadow nor the pale margin may be lost between two pixels */
          float len=max(0.0022+0.017*lift,px*1.4), w=max(0.0018+0.0085*smoothstep(0.42,0.62,weS.b),px);
          vec2 o=q+vec2(0.22,1.0)*len;
          vec4 T2=rdAt(uTear,o*S,lod);
          float n2=rdAt(uWear,o*${(1/WEAR_M).toFixed(5)},0.0).r-0.5;
          float g2=gone+(n2-n)*(up>down? 1.15:1.35)+(up>down? -1.0:0.8)*len;
          float d2=min(g2+(T2.r-0.5)*0.17,(T2.r-0.5+stuck)*0.6)/sl;
          /* the print goes first; the paper's own thickness reaches on past it */
          float off=smoothstep(-aa,aa,d-w*(0.3+1.4*T.g)), off2=smoothstep(-aa,aa,d2-w*(0.3+1.4*T2.g));
          vec3 pulp=vec3(0.92,0.81,0.54)*(0.62+0.50*T.g)*(1.0-0.42*damp);
          vec3 face=dry*(0.40+1.20*T.b)*(1.0-0.62*T.a*smoothstep(0.44,0.54,weS.b));
          /* backing paper that never let go of the paste */
          float skin=smoothstep(0.0,0.03,(0.5-weS.b)*0.9+(n-0.1)*0.25+(T.r-0.5)*0.30-0.05+(T.g-0.4)*0.05);
          face=mix(face,vec3(0.58,0.50,0.325)*(0.80+0.16*T.g)*(0.70+0.6*T.b)*(1.0-0.42*damp),skin*0.8);
          face*=(1.0-(0.62-0.20*lift)*(1.0-off2))*(1.0-0.22*(1.0-smoothstep(0.0,0.045,d)));
          sheet=mix(mix(sheet,pulp,smoothstep(-aa,aa,d)),face,off);
        }
        c=mix(c,sheet,near);
      }
    }
    diffuseColor.rgb=c;
    paperN=(weS.ba-0.5)*on*(0.07+0.08*old+0.30*damp);
  }`)
    .replace("#include <normal_fragment_maps>",`#include <normal_fragment_maps>
  normal=normalize(normal+mat3(viewMatrix)*vec3(paperN.x*vShSel.y,paperN.y,paperN.x*vShSel.x));`)
    .replace("#include <emissivemap_fragment>","totalEmissiveRadiance*=texelColor.rgb;");
}
let wallMat=null;

export function buildLevel(){
  genMap();
  wallMeshes=new Map();
  wallDecals=[];
  /* Phong = per-fragment lighting. Lambert is per-vertex in three r128,
     which is why huge planes/boxes lit "all or nothing" — the floor's only
     vertices are its corners. Near-black specular keeps it matte. */
  wallMat = new THREE.MeshPhongMaterial({map:texWall, specular:0x0d0c07, shininess:6});
  wallMat.userData.paper=true;
  wallMat.onBeforeCompile=wallCompile; wallMat.extensions={derivatives:true};
  const wallGeo = new THREE.BoxGeometry(CELL,WALL_H,CELL);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    if(grid[y][x]===1){
      if(isWall(x-1,y)&&isWall(x+1,y)&&isWall(x,y-1)&&isWall(x,y+1)) continue;
      const m=new THREE.Mesh(wallGeo,wallMat);           // a stand-in: dressWalls gives it its faces
      const p=cellToWorld(x,y);
      m.position.set(p.x,WALL_H/2,p.z);
      scene.add(m);
      wallMeshes.set(y*W+x,m);
    }
  }
  const SZ=W*CELL;
  /* The ceiling repeats once per CELL, which puts its four tiles at 1m — the
     classic drop-tile size. The carpet keeps its original 8m tile. */
  texCarpet.repeat.set(W/2,H/2);
  texCeil.repeat.set(W,H); texCeilBump.repeat.set(W,H);
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(SZ,SZ),carpetMaterial());
  floor.rotation.x=-Math.PI/2; scene.add(floor);
  /* ---- where the troffers go ----
     Decided BEFORE the ceiling is built, because each one needs an opening cut
     for it. ~30% of fixture slots stay dark. A truly independent per-slot roll
     produces runs of adjacent misses, which read as whole missing ROWS at this
     8m slot spacing — so a slot may only go dark if its left and up neighbors
     spawned, and the base rate is raised to keep net density near 30%. Same
     average, no long gaps. */
  const slots=[], openings=new Map();
  const darkSlots=new Set(), slotKey=(sx,sy)=>sy*W+sx;
  for(let y=1;y<H-1;y+=2)for(let x=1;x<W-1;x+=2){
    if(grid[y][x]!==0) continue;
    if(Math.random()<0.55 && !darkSlots.has(slotKey(x-2,y)) && !darkSlots.has(slotKey(x,y-2))){
      darkSlots.add(slotKey(x,y));
      continue;
    }
    /* ~10% of fixtures are end-of-life: warm orange, half brightness,
       slower dim-down cycles instead of random flicker bursts */
    const p=cellToWorld(x,y);
    slots.push({x,y,p,warm:Math.random()<0.10});
    openings.set(y*W+x,{x:p.x,z:p.z,w:FW+2*OPEN_C,d:FD+2*OPEN_C});
  }
  bakeRoomShade(slots);
  seedHistory();
  const tiles=planTiles(slots);
  const ceil=new THREE.Mesh(ceilingGeometry(SZ,openings,tiles),ceilingMaterial());
  ceil.position.y=WALL_H; scene.add(ceil);

  /* ---- slime-mold at the baseboards ----
     Each colony is a UNIQUE procedural growth on a paired wall+floor
     texture (width 20–80% of a wall section, height locked to 3.3–5.5:1).
     Placement is a global lottery: shuffled candidate faces are taken until
     the quota is met, skipping any face whose 3×3 cell neighbourhood
     already hosts a colony — spreads mold across the map instead of
     clustering while raising the total count (a skipped face simply
     re-rolls to the next shuffled candidate).
     A colony may sit anywhere along its section, INCLUDING overhanging an
     edge: it then continues onto the co-planar neighbour wall, or wraps
     around a convex/concave corner — the texture is sliced at the fold so
     it reads as one organism bending around the geometry. */
  const E=CELL/2;
  const moldFaces=[];
  for(let y=1;y<H-1;y++)for(let x=1;x<W-1;x++){
    if(grid[y][x]!==0) continue;
    for(const[dx,dz]of[[1,0],[-1,0],[0,1],[0,-1]])
      if(isWall(x+dx,y+dz)) moldFaces.push({x,y,dx,dz});
  }
  for(let i=moldFaces.length-1;i>0;i--){
    const j=(Math.random()*(i+1))|0; [moldFaces[i],moldFaces[j]]=[moldFaces[j],moldFaces[i]];
  }
  const moldCells=new Set(), mKey=(cx,cy)=>cy*W+cx;
  let quota=Math.round(moldFaces.length*0.5);
  for(const fc of moldFaces){
    if(quota<=0) break;
    let near=false;
    for(let by=-1;by<=1&&!near;by++)for(let bx=-1;bx<=1&&!near;bx++)
      if(moldCells.has(mKey(fc.x+bx,fc.y+by))) near=true;
    if(near) continue;
    const {x,y,dx,dz}=fc;
    const p=cellToWorld(x,y);
    const wid=CELL*rand(0.20,0.80);
    const hgt=clamp(wid*rand(0.18,0.30), WALL_H*0.04, WALL_H*0.18);
    const dep=WALL_H*rand(0.025,0.06);
    /* anywhere along the section — overhang past the edge becomes the
       continued/wrapped part */
    let off=rand(-1,1)*(E-0.3);
    const s=off>=0?1:-1;                                  // side it may overhang
    let o=s*off+wid/2-E;                                  // overhang length
    const lcx=dx?0:s, lcy=dx?s:0;                         // lateral cell step
    let mode="none";
    if(o>0.12){
      o=Math.min(o,CELL*0.45);
      if(isWall(x+lcx,y+lcy)) mode="concave";             // wall turns INTO the room
      else if(isWall(x+dx+lcx,y+dz+lcy)) mode="coplanar"; // wall plane keeps going
      else mode="convex";                                 // wall ends — wrap its side
    } else { off-=s*Math.max(0,o); o=0; }                 // tuck fully inside
    const tex=makeMoldTextures(wid,hgt,dep);
    const ry = dx? (dx>0?-Math.PI/2:Math.PI/2) : (dz>0?Math.PI:0);
    const fzMain = dx>0?-Math.PI/2 : dx<0?Math.PI/2 : dz>0?Math.PI : 0;
    const addWall=(t,wd,wx,wz,rot,keys)=>{
      const mm=new THREE.Mesh(new THREE.PlaneGeometry(wd,hgt),moldMat(t));
      mm.position.set(wx,hgt/2,wz); mm.rotation.y=rot;
      mm.userData.wallKeys=keys; wallDecals.push(mm); scene.add(mm);
    };
    const addFloor=(t,wd,wx,wz,rot,keys)=>{
      const ff=new THREE.Mesh(new THREE.PlaneGeometry(wd,dep),moldMat(t));
      /* Euler XYZ applies Z first: spin so the dense edge meets its wall,
         then X lays it flat on the carpet */
      ff.rotation.x=-Math.PI/2; ff.rotation.z=rot;
      ff.position.set(wx,0.022,wz);
      ff.userData.wallKeys=keys; wallDecals.push(ff); scene.add(ff);
    };
    /* main segment, clipped at the fold when wrapping */
    const wrap = mode==="convex"||mode==="concave";
    const w1 = wrap? wid-o : wid;
    const t1 = wrap? s*(E-w1/2) : off;
    /* which texture-u end the overhang lives on: u runs +z,−z,−x,+x for the
       four face directions (plane local +x after its Y-rotation) */
    const overAtU1 = (dx? dx*s : -dz*s) > 0;
    const q=o/wid;
    const wallT = wrap? sliceTexture(tex.wall,  overAtU1?0:q, overAtU1?1-q:1) : tex.wall;
    const floorT= wrap? sliceTexture(tex.floor, overAtU1?0:q, overAtU1?1-q:1) : tex.floor;
    /* wall-cell tags: the main face; a coplanar overhang also lies on the
       neighbour's wall */
    const kMain=mKey(x+dx,y+dz);
    const keysMain = mode==="coplanar"? [kMain,mKey(x+lcx+dx,y+lcy+dz)] : [kMain];
    if(dx){ addWall(wallT,w1, p.x+dx*(E-0.02), p.z+t1, ry, keysMain);
            addFloor(floorT,w1, p.x+dx*(E-dep/2-0.025), p.z+t1, fzMain, keysMain); }
    else  { addWall(wallT,w1, p.x+t1, p.z+dz*(E-0.02), ry, keysMain);
            addFloor(floorT,w1, p.x+t1, p.z+dz*(E-dep/2-0.025), fzMain, keysMain); }
    if(wrap){
      /* the wrapped remainder on the perpendicular face */
      const Sx=dx?0:s, Sz=dx?s:0;                         // lateral world axis
      const conv = mode==="convex";
      const Nx=conv?Sx:-Sx, Nz=conv?Sz:-Sz;               // wrap plane normal
      const Cx=conv?dx:-dx, Cz=conv?dz:-dz;               // direction away from the fold
      const ryW = Nx>0? Math.PI/2 : Nx<0? -Math.PI/2 : Nz>0? 0 : Math.PI;
      const fzW = -Nx>0? -Math.PI/2 : -Nx<0? Math.PI/2 : -Nz>0? Math.PI : 0;
      /* u-axis of the wrap plane in world; mirror the strip if it runs back
         toward the fold so the cut edges stay glued together */
      const Ux=Nz, Uz=-Nx;
      const flip = overAtU1? (Ux*Cx+Uz*Cz)<0 : (Ux*Cx+Uz*Cz)>0;
      const wallW = sliceTexture(tex.wall,  overAtU1?1-q:0, overAtU1?1:q, flip);
      const floorW= sliceTexture(tex.floor, overAtU1?1-q:0, overAtU1?1:q, flip);
      const dA = conv? E+o/2 : E-o/2;                     // distance along the face direction
      const sWall = conv? E+0.02 : E-0.02;                // wrap plane offsets on the lateral axis
      const sFloor= conv? E+dep/2+0.012 : E-dep/2-0.012;
      /* convex wraps stay on the same wall box (its side face); concave
         wraps land on the lateral wall cell */
      const keysWrap = conv? [kMain] : [mKey(x+lcx,y+lcy)];
      addWall(wallW,o, p.x+dx*dA+Sx*sWall, p.z+dz*dA+Sz*sWall, ryW, keysWrap);
      addFloor(floorW,o, p.x+dx*dA+Sx*sFloor, p.z+dz*dA+Sz*sFloor, fzW, keysWrap);
      if(conv) moldCells.add(mKey(x+dx+lcx,y+dz+lcy));    // the wrap lives in that open cell
    }
    if(mode==="coplanar") moldCells.add(mKey(x+lcx,y+lcy));
    moldCells.add(mKey(x,y));
    quota--;
  }

  /* ---- ceiling-leak drips ----
     periodic brown water stains running from the ceiling seam down the
     wall, each with its own small feed blotch on the ceiling above it.
     Reuses the shuffled face lottery; the 3×3 spacing rule keeps leaks
     scattered rather than clustered. Mold and drips may share a wall —
     one lives at the baseboard, the other at the ceiling. */
  const dripCells=new Set();
  let dQuota=Math.max(40,Math.round(moldFaces.length*0.20));   // 4× the original count
  for(const fc of moldFaces){
    if(dQuota<=0) break;
    let near=false;
    for(let by=-1;by<=1&&!near;by++)for(let bx=-1;bx<=1&&!near;bx++)
      if(dripCells.has(mKey(fc.x+bx,fc.y+by))) near=true;
    if(near) continue;
    const {x,y,dx,dz}=fc;
    const p=cellToWorld(x,y);
    const wid=rand(0.5,1.56);                                  // 2× base, +30% max width
    const len=Math.min(WALL_H*0.99, rand(1.98,5.72));          // 2× base, +10% height
    const off=rand(-1,1)*(E-wid/2-0.2);          // anywhere along the section, fully inside
    const tex=makeDripTextures(wid,len);
    const ry = dx? (dx>0?-Math.PI/2:Math.PI/2) : (dz>0?Math.PI:0);
    const wp=new THREE.Mesh(new THREE.PlaneGeometry(wid,len),dripMat(tex.wall));
    wp.position.set(dx? p.x+dx*(E-0.03) : p.x+off,
                    WALL_H-len/2,
                    dx? p.z+off : p.z+dz*(E-0.03));
    wp.rotation.y=ry;
    wp.userData.wallKeys=[mKey(x+dx,y+dz)]; wallDecals.push(wp);
    scene.add(wp);
    /* the ceiling blotch sits against the wall, directly over the run */
    const cw=wid*rand(1.1,1.6), cd=rand(0.36,0.8);
    const cp=new THREE.Mesh(new THREE.PlaneGeometry(cw,cd),dripMat(tex.ceil));
    cp.rotation.x=Math.PI/2;
    cp.rotation.z = dx? (dx>0?-Math.PI/2:Math.PI/2) : (dz>0?Math.PI:0);
    cp.position.set(dx? p.x+dx*(E-cd/2-0.04) : p.x+off,
                    WALL_H-0.022,
                    dx? p.z+off : p.z+dz*(E-cd/2-0.04));
    cp.userData.wallKeys=[mKey(x+dx,y+dz)]; wallDecals.push(cp);
    scene.add(cp);
    dripCells.add(mKey(x,y));
    dQuota--;
  }

  bakeHistory(tiles);

  /* fluorescent troffers (built by makeTroffer above) into the slots chosen
     up at the top of the build, where the ceiling took its openings from */
  const spill=[];
  for(const {x,y,p,warm} of slots){
    const f=makeTroffer(warm);
    f.fix.position.set(p.x,0,p.z);
    scene.add(f.fix);
    /* healthy panels idle at 85–100% of max; dimY (0 at full, 1 at the
       floor) faintly yellows the dimmer ones — same idea as the dying
       tubes' orange gradient, far subtler */
    const L=makeLightRecord(f.glowMat,f.tubeMat,x,y,p,{warm,louvMat:f.louvMat});
    if(!warm){ L.bright*=1-0.09*neglect(p.x,p.z); L.dimY=Math.min(1,(1-L.bright)/0.15); }   // the worst rooms have the oldest tubes
    lights.push(L);
    spill.push({p,mat:f.tubeMat,warm});
  }
  const sp=spillMesh(spill); sp.renderOrder=LAYER_SPILL; scene.add(sp);
}
/* ---- the carpet ----
   The original map, and over it the PILE (texCarpetPile) at its own 0.5m
   repeat. What makes it cloth and not a slab with cloth printed on it is how
   it answers the EYE: you look down between the fibres and only across their
   tips, the yarn lies one way here and another there, so patches turn lighter
   and darker as you walk round them, and at the wall it is tucked under. None
   of it may lift the floor past ten metres. Matte wherever it is dry: a sheen
   all over is what turns carpet into sealed concrete. */
const PILE_REP=16;                           // per carpet tile (8m) → 0.5m of pile
const PILE_D=0.014;                          // metres from the tips down to the backing
function carpetMaterial(){
  const m=new THREE.MeshPhongMaterial({map:texCarpet, specular:0x3a3629, shininess:30});
  m.onBeforeCompile=sh=>{
    shadeCompile(sh);
    historyCompile(sh);
    sh.uniforms.uPile={value:texCarpetPile};
    sh.uniforms.uPileMean={value:texCarpetPile.mean};
    sh.fragmentShader=sh.fragmentShader
      .replace("#include <common>","#include <common>\nuniform sampler2D uPile;\nuniform float uPileMean;\nvec2 pileN;")
      .replace("#include <map_fragment>",
`#include <map_fragment>
  {
    hiS=texture2D(uHist,vShUv); weS=texture2D(uWear,vShUv*${(W*CELL/WEAR_M).toFixed(4)});
    float d=max(shS.a*2.25-0.25,0.0), n=weS.r-0.5;
    float lane=smoothstep(0.12,0.85,hiS.g+n*0.30);
    float wet=max(hiS.r*exp(-d*0.55),hiS.b*0.72)+n*0.17*smoothstep(0.05,0.4,max(hiS.r,hiS.b));
    float soak=smoothstep(0.33,0.60,wet), rim=smoothstep(0.27,0.33,wet)*(1.0-smoothstep(0.33,0.50,wet));
    float dirt=exp(-d*2.4)*(0.35+0.65*hiS.a)+0.25*hiS.a*weS.r;
    vec3 V=cameraPosition-vec3((vShUv.x-0.5)*${(W*CELL).toFixed(1)},0.0,(vShUv.y-0.5)*${(W*CELL).toFixed(1)});
    float far=length(V); V/=far;
    float up=1.0-0.6*max(lane,soak);
    vec2 slip=V.xz/(V.y+0.30)*vec2(1.0,-1.0)*(${(PILE_D*PILE_REP/8).toFixed(5)}*up), pu=vUv*${PILE_REP.toFixed(1)};
    float h0=texture2D(uPile,pu).r;
    vec3 P=texture2D(uPile,pu-slip*(1.0-h0)).rgb;
    float near=1.0-smoothstep(5.0,10.0,far);
    float nap=dot(weS.ba-0.5+0.10*(hiS.ra-vec2(0.25,0.5)),V.xz);
    vec3 c=diffuseColor.rgb;
    c=mix(c,dot(c,vec3(0.35,0.5,0.15))*vec3(1.62,1.44,0.92),0.80*lane);
    c*=1.0-0.58*dirt*(1.0-lane);
    c*=mix(vec3(1.0),vec3(0.40,0.37,0.30),soak);
    c*=1.0-0.26*rim;
    c*=1.0+near*up*(0.055*clamp(nap*2.5,-1.0,1.0)-0.10*V.y*V.y);
    c*=1.0-0.62*(1.0-smoothstep(0.016,0.050,d+0.022*(P.r-0.5)));
    diffuseColor.rgb=c*mix(1.0,P.r/uPileMean,0.60*(1.0-0.4*lane)+0.12*soak);
    pileN=(P.gb-0.502)*(1.1*up); shGloss=soak;
  }`)
      .replace("#include <normal_fragment_maps>",`#include <normal_fragment_maps>
  normal=normalize(normal-mat3(viewMatrix)*vec3(pileN.x,0.0,pileN.y));`);
  };
  return m;
}
/* three's bump chunk with the height's derivative supplied by the caller:
   the stock one can only read bumpMap at the colour map's UVs */
const bumpChunk=dH=>{
  const c=THREE.ShaderChunk.bumpmap_pars_fragment;
  const a=c.indexOf("vec2 dHdxy_fwd()"), b=c.indexOf("vec3 perturbNormalArb");
  return c.slice(0,a)+"vec2 dHdxy_fwd(){\n"+dH+"\n}\n"+c.slice(b);
};
/* ---- the ceiling ----
   texCeil/texCeilBump carry the grid and each tile's tone; texCeilFoam is
   the face at 1 px/mm. Every 1m tile takes the foam at its own quarter-turn
   and offset (hashed off its index) so no two tiles match, and it is masked
   off the tee, which is steel and which hides the cut between tiles. */
const FOAM_REV=0.034;                        // tee + reveal half-width, in tiles
function ceilingMaterial(){
  const m=new THREE.MeshPhongMaterial({map:texCeil, bumpMap:texCeilBump, bumpScale:0.008,
    specular:0x000000, shininess:1});
  m.onBeforeCompile=sh=>{
    shadeCompile(sh);
    historyCompile(sh);
    sh.uniforms.uFoam={value:texCeilFoam};
    sh.uniforms.uFoamMean={value:texCeilFoam.mean};
    sh.fragmentShader=sh.fragmentShader
      .replace("#include <common>",`#include <common>
uniform sampler2D uFoam;
uniform float uFoamMean;
vec2 foamUv;
float foamK;
float foamH;`)
      .replace("#include <bumpmap_pars_fragment>",bumpChunk(`
  vec2 dSTdx=dFdx(vUv), dSTdy=dFdy(vUv);
  float Hll=bumpScale*texture2D(bumpMap,vUv).x;
  float dBx=bumpScale*texture2D(bumpMap,vUv+dSTdx).x-Hll;
  float dBy=bumpScale*texture2D(bumpMap,vUv+dSTdy).x-Hll;
  vec2 fx=dFdx(foamUv), fy=dFdy(foamUv);
  float F=foamH, fb=0.008*foamK;
  return vec2(dBx+fb*(texture2D(uFoam,foamUv+fx).r-F), dBy+fb*(texture2D(uFoam,foamUv+fy).r-F));`))
      .replace("#include <map_fragment>",`float tileK, tileE;
  {
    vec2 t=vUv*4.0, id=floor(t), l=fract(t);
    float hs=fract(sin(dot(id,vec2(12.9898,78.233)))*43758.5453);
    float k=floor(hs*4.0);
    vec2 r=k<1.0? l : k<2.0? vec2(1.0-l.y,l.x) : k<3.0? 1.0-l : vec2(l.y,1.0-l.x);
    foamUv=r+vec2(fract(hs*7.13),fract(hs*3.71));
    tileK=fract(hs*5.77);
    float de=min(min(l.x,1.0-l.x),min(l.y,1.0-l.y));
    tileE=de;
    foamK=smoothstep(${FOAM_REV.toFixed(3)},${(FOAM_REV+0.01).toFixed(3)},de);
  }
  #include <map_fragment>
  foamH=texture2D(uFoam,foamUv).r;
  diffuseColor.rgb*=mix(1.0,foamH/uFoamMean,0.3*foamK);
  {
    hiS=texture2D(uHist,vShUv); weS=texture2D(uWear,vShUv*${(W*CELL/WEAR_M).toFixed(4)});
    float w=hiS.b+(weS.r-0.5)*0.34+(tileK-0.5)*0.10*foamK;     // a joint stops the water, so each tile has drunk its own share
    float stainA=smoothstep(0.255,0.28,w)*(0.42+0.58*exp(-max(w-0.28,0.0)*11.0));
    stainA=max(stainA,smoothstep(0.50,0.53,w)*(0.62+0.38*exp(-max(w-0.53,0.0)*8.0)));
    float old=hiS.a*foamK;
    vec3 c=diffuseColor.rgb*mix(1.0,0.72+0.36*tileK,0.45+0.55*old);
    c*=mix(vec3(1.0),vec3(0.86,0.74,0.50),0.7*old);
    /* a looked-after ceiling is a mended one: here a tile from a later box,
       there one gone yellow or grey, and dust along some of the tees */
    float kept=foamK*(1.0-smoothstep(0.1,0.7,hiS.a)), pk=fract(tileK*61.7);
    c*=mix(vec3(1.0),pk<0.045? vec3(1.12,1.14,1.20) : pk<0.115? vec3(0.92,0.82,0.62) : pk<0.18? vec3(0.76,0.76,0.77) : vec3(1.0),kept*(0.45+0.45*fract(pk*311.0)+0.4*(weS.r-0.5)));
    c*=1.0-0.45*kept*exp(-tileE*16.0)*smoothstep(0.42,0.72,weS.r);
    c*=mix(vec3(1.0),vec3(0.46,0.33,0.17),stainA*0.9);
    diffuseColor.rgb=c;
  }`);
  };
  return m;
}
/* slime is wet: a tight dull glint where a lamp catches it, on every colony
   crown the grain raises */
function moldMat(t){
  const m=new THREE.MeshPhongMaterial({map:t, bumpMap:texMoldGrain, bumpScale:0.004,
    transparent:true, depthWrite:false, specular:0x1c2216, shininess:38});
  m.onBeforeCompile=moldCompile;
  return m;
}
function dripMat(t){
  const m=new THREE.MeshPhongMaterial({map:t,
    transparent:true, depthWrite:false, specular:0x000000, shininess:1});
  m.onBeforeCompile=wallCompile; m.extensions={derivatives:true};
  return m;
}
/* transparent layers that lie ON a surface draw before everything that
   floats in front of one: the ceiling spill, then the decals, then (at 0,
   depth-sorted) the entity's aura, glass and the rest. The merged decals and
   the spill both sit at the origin, so a depth sort alone would put them in
   front of or behind the aura depending on where you stood. */
const LAYER_SPILL=-2, LAYER_LITTER=-1.5, LAYER_DECAL=-1;
/* ---------------- what has come down ----------------
   The floor's litter, ONE mesh and one draw for the level: board from the
   broken ceiling under the place it broke, and a thin line of plaster, dust and
   paper at the foot of the walls that shed it. Each piece has a cause overhead
   or beside it, it thins out where people walked, and it stays under 5cm. The
   sheet is alpha, so it wears a drip's material and program; the solid pieces go
   into the buffer ahead of the shade and dust that lie round them, and write
   depth, or the dust would be drawn over the board. `keep` is [{x,z,r}]: where
   the things you are sent for are, and no litter may be. */
let texLitter=null;
export function strewLitter(keep){
  if(!texLitter){ texLitter=markShared(makeLitterTexture()); texLitter.anisotropy=Math.min(4,ANISO); }
  const r=placeRng(0x2b5d91);
  const bell=()=>(r()+r()+r()-1.5)/1.5;
  const buf=()=>({p:[],n:[],u:[],i:[]}), grit=buf(), solid=buf(), shade=buf(), dust=buf();
  /* a flat convex fan, turned to agree with its normal */
  const fan=(B,P,n,U)=>{
    const b=B.p.length/3, [A,C,D]=P;
    const a=[C[0]-A[0],C[1]-A[1],C[2]-A[2]], c=[D[0]-A[0],D[1]-A[1],D[2]-A[2]];
    const f=(a[1]*c[2]-a[2]*c[1])*n[0]+(a[2]*c[0]-a[0]*c[2])*n[1]+(a[0]*c[1]-a[1]*c[0])*n[2];
    for(let k=0;k<P.length;k++){ const p=P[k], u=U[k]; B.p.push(p[0],p[1],p[2]); B.n.push(n[0],n[1],n[2]); B.u.push(u[0]/512,u[1]/256); }
    for(let k=1;k+1<P.length;k++) f>0? B.i.push(b,b+k,b+k+1) : B.i.push(b,b+k+1,b+k);
  };
  const norm=(A,B,C)=>{ const a=[B[0]-A[0],B[1]-A[1],B[2]-A[2]], c=[C[0]-A[0],C[1]-A[1],C[2]-A[2]];
    const x=a[1]*c[2]-a[2]*c[1], y=a[2]*c[0]-a[0]*c[2], z=a[0]*c[1]-a[1]*c[0], l=Math.sqrt(x*x+y*y+z*z)||1; return [x/l,y/l,z/l]; };
  /* an edge a centimetre high is lit as part of the floor it lies on, not as a wall */
  const low=n=>{ const h=Math.hypot(n[0],n[2])||1; return [n[0]/h*0.48,0.877,n[2]/h*0.48]; };
  const H4=histTex.image.data, lane=(x,z)=>H4[((Math.floor((z/CELL+H/2)*SHADE_N))*SHADE_W+Math.floor((x/CELL+W/2)*SHADE_N))*4+1]/255;
  const wallAt=(x,z)=>isWall(Math.floor(x/CELL+W/2),Math.floor(z/CELL+H/2));
  const free=(x,z,q)=>{ q+=0.02; for(const[a,b]of[[q,q],[q,-q],[-q,q],[-q,-q]]) if(wallAt(x+a,z+b)) return false;
    return !keep.some(k=>Math.hypot(k.x-x,k.z-z)<k.r+q); };
  const win=(w,m=0)=>[w[0]+r(0,Math.max(0,w[2]-m)),w[1]+r(0,Math.max(0,w[3]-m))];

  /* a piece of board. O is its outline in metres, each point flagged where the
     edge leaving it is a break: a break slopes out from the face to the core */
  const board=(O,x,z,rot,k,wet,TH=0.016)=>{
    const c=Math.cos(rot), t=Math.sin(rot), up=r()<0.55, y0=0.0015*(k%5), gx=r(-0.035,0.035), gz=r(-0.035,0.035);
    const R=Math.max(...O.map(o=>Math.hypot(o[0],o[1]))), lift=R*0.05;
    const at=(a,b,h)=>[x+a*c-b*t,h>0? y0+h+lift+a*gx+b*gz : 0.001,z+a*t+b*c];
    const S=TH<0.01? LITTER.plaster : up? (wet? LITTER.wet:LITTER.face) : LITTER.core, m=S[2], px=Math.min(250,m*0.5/R), o0=win(S,2*R*px);
    const uv=o=>[clamp(o0[0]+(o[0]+R)*px,S[0],S[0]+S[2]),clamp(o0[1]+(o[1]+R)*px,S[1],S[1]+S[3])];
    const n=O.length, top=O.map(o=>at(o[0],o[1],TH)), nn=norm(at(0,0,TH),at(0,1,TH),at(1,0,TH));
    const mid=at(0,0,TH);
    for(let i=0;i<n;i++){
      const j=(i+1)%n, A=O[i], B=O[j], l=Math.hypot(B[0]-A[0],B[1]-A[1])||1, q=A[2]? A[3]:0;
      fan(solid,[mid,top[i],top[j]],nn,[uv([0,0]),uv(A),uv(B)]);
      const out=(o,w)=>{ const h=Math.hypot(o[0],o[1])||1; return [o[0]*(1+w/h),o[1]*(1+w/h)]; };
      const a=out(A,q), b=out(B,q), P=[top[i],top[j],at(b[0],b[1],0),at(a[0],a[1],0)];
      let f=norm(P[0],P[1],P[2]); const w=at((A[0]+B[0])/2,(A[1]+B[1])/2,0); if((w[0]-x)*f[0]+(w[2]-z)*f[2]<0) f=f.map(v=>-v); f=low(f);
      const e=win(TH<0.01? LITTER.plaster:LITTER.core,24), L=Math.min(24,l*250); fan(solid,P,f,[[e[0],e[1]],[e[0]+L,e[1]],[e[0]+L,e[1]+5],[e[0],e[1]+5]]);
      if(R<0.07) continue;                                 // a chip is too small to need its shade
      const ys=0.003+0.0004*(k%5), a2=out(A,q+0.035), b2=out(B,q+0.035), ground=o=>{ const g=at(o[0],o[1],0); g[1]=ys; return g; };
      const Z=LITTER.shade, u=Z[0]+Z[2]/2;
      fan(shade,[ground(a),ground(b),ground(b2),ground(a2)],[0,1,0],[[u,Z[1]+1],[u,Z[1]+1],[u,Z[1]+Z[3]+5],[u,Z[1]+Z[3]+5]]);
    }
  };
  /* a crumb: three or four faces up to a blunt point */
  const crumb=(x,z,q,sw)=>{
    if(!free(x,z,q)||r()<lane(x,z)*1.1) return;
    const n=r()<0.8?3:4, a0=r(0,6.28), P=[]; for(let i=0;i<n;i++){ const a=a0+(i+r(-0.25,0.25))/n*6.283, d=q*r(0.7,1.15); P.push([x+Math.cos(a)*d,0.001,z+Math.sin(a)*d]); }
    const T=[x+q*r(-0.3,0.3),q*r(0.45,0.85)+0.002,z+q*r(-0.3,0.3)], e=win(sw,8);
    for(let i=0;i<n;i++){ let f=norm(P[i],P[(i+1)%n],T); if(f[1]<0) f=f.map(v=>-v); fan(grit,[P[i],P[(i+1)%n],T],low(f),[e,[e[0]+6,e[1]],[e[0]+3,e[1]+6]]); }
  };
  /* a scrap of wallpaper that has let go and curled, print side up or not */
  const scrap=(x,z,rot,len,wd)=>{
    if(!free(x,z,len*0.55)||r()<lane(x,z)) return;
    const c=Math.cos(rot), t=Math.sin(rot), N=4, curl=r(0.006,0.026), side=r()<0.45, e=win(LITTER.paper,50), b=win(LITTER.plaster,40), rows=[];
    for(let i=0;i<=N;i++){ const f=i/N, a=(f-0.5)*len, y=0.006+curl*Math.pow(Math.abs(f-0.35)/0.65,2), w0=-wd/2*r(0.65,1.1), w1=wd/2*r(0.65,1.1), k=r(-0.12,0.12)*wd;
      rows.push([w0,w1].map(w=>[x+a*c-(w+k)*t,y,z+a*t+(w+k)*c])); }
    for(let i=0;i<N;i++){ const P=[rows[i][0],rows[i+1][0],rows[i+1][1],rows[i][1]]; let n=norm(P[0],P[1],P[3]); if(n[1]<0) n=n.map(v=>-v);
      const U=(o,k)=>[[o[0]+i*k,o[1]],[o[0]+i*k+k,o[1]],[o[0]+i*k+k,o[1]+k*2],[o[0]+i*k,o[1]+k*2]], pr=U(e,11), bk=U(b,9);
      fan(solid,P,n,side? pr:bk); fan(solid,P,n.map(v=>-v),side? bk:pr); }
  };
  /* a length of the lighter cross tee, on its flange, bent where it was pulled */
  const steel=(x,z,rot,len)=>{
    if(!free(x,z,len*0.6)) return;
    let px=x-Math.cos(rot)*len/2, pz=z-Math.sin(rot)*len/2; const bend=r(0.2,0.55)*(r()<0.5?-1:1), k=r(0.3,0.7);
    for(const[a,l]of[[rot,len*k],[rot+bend,len*(1-k)]]){
      const c=Math.cos(a), t=Math.sin(a), qx=px+c*l, qz=pz+t*l, e=win(LITTER.steel,40), L=Math.min(40,l*90);
      const at=(E,w,y)=>[(E?qx:px)-t*w,y,(E?qz:pz)+c*w], U=[[e[0],e[1]],[e[0]+L,e[1]],[e[0]+L,e[1]+4],[e[0],e[1]+4]];
      fan(solid,[at(0,-0.012,0.006),at(1,-0.012,0.006),at(1,0.012,0.006),at(0,0.012,0.006)],[0,1,0],U);
      for(const w of[-1,1]) fan(solid,[at(0,w*0.0015,0.006),at(1,w*0.0015,0.006),at(1,w*0.0015,0.028),at(0,w*0.0015,0.028)],[-t*w,0,c*w],U);
      fan(solid,[at(0,-0.003,0.028),at(1,-0.003,0.028),at(1,0.003,0.028),at(0,0.003,0.028)],[0,1,0],U);
      px=qx; pz=qz;
    }
  };
  /* dust never lies over dust: two sheets this close to the carpet would fight */
  const laid=[], powder=(x,z,rot,w,d,W4)=>{
    const R=Math.max(w,d)/2; if(laid.some(l=>Math.hypot(l[0]-x,l[1]-z)<(l[2]+R)*0.8)) return;
    const c=Math.cos(rot), t=Math.sin(rot), C=[[-1,-1],[1,-1],[1,1],[-1,1]];
    const P=C.map(([a,b])=>[x+a*w/2*c-b*d/2*t,0.006,z+a*w/2*t+b*d/2*c]);
    if(W4!==LITTER.sweep&&P.some(p=>wallAt(p[0],p[2]))||keep.some(k=>Math.hypot(k.x-x,k.z-z)<k.r+R*0.5)) return;
    laid.push([x,z,R]); fan(dust,P,[0,1,0],C.map(([a,b])=>[W4[0]+0.5+(a+1)/2*(W4[2]-1),W4[1]+0.5+(b+1)/2*(W4[3]-1)]));
  };

  /* the outline of a fragment: a few corners, no two sides alike, and between
     them a break that wanders; now and then one side is the factory's */
  const shard=(R,fine)=>{
    const n=4+(r()*3|0), a0=r(0,6.283), sq=r(0.58,0.88), C=[], O=[], mill=r()<0.35? 0:-1;
    for(let i=0;i<n;i++){ const a=a0+(i+r(-0.32,0.32))/n*6.283, d=R*(i? r(0.62,1):1); C.push([Math.cos(a)*d,Math.sin(a)*d*sq]); }
    C.forEach((A,i)=>{ const B=C[(i+1)%n], l=Math.hypot(B[0]-A[0],B[1]-A[1]), m=fine&&i!==mill? Math.max(1,Math.round(l/0.06)):1;
      for(let k=0;k<m;k++){ const f=k? (k+r(-0.3,0.3))/m:0, w=k? r(-0.10,0.10)*l/m+r(-0.006,0.006):0; O.push([A[0]+(B[0]-A[0])*f-(B[1]-A[1])/l*w,A[1]+(B[1]-A[1])*f+(B[0]-A[0])/l*w,i===mill?0:r(0.002,0.012)]); } });
    return O;
  };
  const area=O=>Math.abs(O.reduce((q,A,i)=>{ const B=O[(i+1)%O.length]; return q+A[0]*B[1]-A[1]*B[0]; },0))/2;
  /* one fragment as a slab lying at the slope (gx,gz) on its lowest corner,
     its broken sides paler than its skin, with the dark that is under it */
  const slab=(O,x,z,R,skin,TH,gx,gz)=>{
    const sl=O.map(o=>o[0]*gx+o[1]*gz), base=0.002-Math.min(...sl), px=Math.min(250,skin[2]*0.5/R), o0=win(skin,2*R*px), n=O.length;
    const uv=(a,b)=>[clamp(o0[0]+(a+R)*px,skin[0],skin[0]+skin[2]),clamp(o0[1]+(b+R)*px,skin[1],skin[1]+skin[3])];
    const at=(a,b,h)=>[x+a,base+a*gx+b*gz+h,z+b], l=Math.hypot(gx,1,gz), nn=[-gx/l,1/l,-gz/l], mid=at(0,0,TH), Z=LITTER.shade, u=Z[0]+Z[2]/2;
    for(let i=0;i<n;i++){
      const A=O[i], B=O[(i+1)%n], out=(o,w)=>{ const h=Math.hypot(o[0],o[1])||1; return [o[0]*(1+w/h),o[1]*(1+w/h)]; }, a=out(A,A[2]), b=out(B,B[2]);
      fan(solid,[mid,at(A[0],A[1],TH),at(B[0],B[1],TH)],nn,[uv(0,0),uv(A[0],A[1]),uv(B[0],B[1])]);
      const m=low([a[0]+b[0],0,a[1]+b[1]]), e=win(LITTER.core,26), L=Math.min(26,Math.hypot(B[0]-A[0],B[1]-A[1])*250);
      fan(solid,[at(A[0],A[1],TH),at(B[0],B[1],TH),at(b[0],b[1],0),at(a[0],a[1],0)],m,[[e[0],e[1]],[e[0]+L,e[1]],[e[0]+L,e[1]+5],[e[0],e[1]+5]]);
      const w=0.018+0.6*Math.max(sl[i],sl[(i+1)%n])+0.4*base, a2=out(A,A[2]+w), b2=out(B,B[2]+w), g=o=>[x+o[0],0.0032,z+o[1]], D=[u,Z[1]+1], F=[u,Z[1]+Z[3]+5];
      fan(shade,[g(a),g(b),g(b2),g(a2)],[0,1,0],[D,D,F,F]); fan(shade,[g([0,0]),g(a),g(b)],[0,1,0],[D,D,D]);
    }
  };
  /* what is left of a tile that came down: most of it has rotted into the carpet
     or gone. Two fragments off to one side of the hole, the second lying up
     against the first, what broke off them beside them, and crumbs trailing one
     way; all of it inside the metre it fell from */
  const SKINS=[LITTER.soaked,LITTER.mould,LITTER.wet,LITTER.face,LITTER.core];
  const heap=t=>{
    const a=r(0,6.283), d=r(0.05,0.20), go=a+r(-0.9,0.9), set=[], bag=SKINS.slice(); for(let i=4;i>0;i--){ const j=r(0,i+1)|0, k=bag[i]; bag[i]=bag[j]; bag[j]=k; }
    const X=t.x+Math.cos(a)*d, Z=t.z+Math.sin(a)*d, inside=(x,z,R)=>Math.max(Math.abs(x-t.x),Math.abs(z-t.z))+R*0.85<0.55;
    let left=r(0.115,0.155)*(1-0.3*lane(X,Z)), i=0;
    for(let g=0;g<90&&i<8&&left>0.006;g++){
      const R=i===0? r(0.15,0.18) : i===1? r(0.13,0.16) : r(0.06,0.11), O=shard(R,true), on=i? set[i===1?0:r(0,set.length)|0] : null, b=r(0,6.283);
      const x=on? on.x+Math.cos(b)*(on.R*0.72+R*0.55) : X, z=on? on.z+Math.sin(b)*(on.R*0.72+R*0.55) : Z;
      if(!free(x,z,R)||!inside(x,z,R)){ if(!on) return; continue; }
      if(set.some(s=>s!==on&&Math.hypot(s.x-x,s.z-z)<(s.R+R)*0.7)) continue;
      const s=on&&(i===1||r()<0.4)? -r(0.20,0.34) : r(0.03,0.11);
      slab(O,x,z,R,bag[i%5],r(0.015,0.021),Math.cos(b)*s,Math.sin(b)*s); set.push({x,z,R}); left-=area(O); i++;
    }
    for(let k=0,n=r(3,7)|0;k<n;k++){ const s=set[r(0,set.length)|0], q=r(0.012,0.034), b=r()<0.65? go+r(-0.7,0.7):r(0,6.283), e=s.R*r(0.85,1.15)+q+0.10*r()*r(), x=s.x+Math.cos(b)*e, z=s.z+Math.sin(b)*e;
      if(free(x,z,q)&&inside(x,z,q)) slab(shard(q,false),x,z,q,bag[r(0,5)|0],q*r(0.35,0.6),r(-0.25,0.25),r(-0.25,0.25)); }
    for(let k=0,n=r(12,24)|0;k<n;k++){ const e=0.08+0.42*Math.pow(r(),1.6), w=(0.05+0.35*e)*bell(), x=X+Math.cos(go)*e-Math.sin(go)*w, z=Z+Math.sin(go)*e+Math.cos(go)*w;
      if(inside(x,z,0)) crumb(x,z,r(0.004,0.009)+0.010*Math.pow(r(),4),bag[r(0,5)|0]); }
    powder(X+Math.cos(go)*0.13,Z+Math.sin(go)*0.13,go,r(0.5,0.7),r(0.3,0.44),LITTER.dust);
  };
  const chip=(q)=>{ const n=5+(r()<0.5?1:0), O=[], a0=r(0,6.28); for(let i=0;i<n;i++){ const a=a0+(i+r(-0.3,0.3))/n*6.283, d=q*r(0.6,1.1); O.push([Math.cos(a)*d,Math.sin(a)*d*0.8,1,r(0.002,0.007)]); } return O; };
  let K=0;
  const lay=(O,x,z,R,rot,wet,th)=>{ if(!free(x,z,R)||r()<lane(x,z)*0.9) return false; board(O,x,z,rot,K++,wet,th); return true; };
  const spill=(x,z,n,far)=>{ for(let i=0;i<n;i++){ const a=r(0,6.283), d=far*Math.abs(bell())*1.5; crumb(x+Math.cos(a)*d,z+Math.sin(a)*d,r(0.006,0.013)+0.020*Math.pow(r(),4),r()<0.6? LITTER.core:LITTER.face); } };

  /* along the foot of a wall: (nx,nz) points into the room */
  const foot=(x,z,nx,nz,len,bad)=>{
    if(!free(x+nx*0.12,z+nz*0.12,0.06)) return;
    for(let i=0,n=6+len*(6+16*bad);i<n;i++){ const a=bell()*len*0.62, d=0.022+0.22*Math.pow(r(),2.6); crumb(x+nx*d-nz*a,z+nz*d+nx*a,r(0.005,0.011)+0.016*Math.pow(r(),5),LITTER.plaster); }
    for(let i=0,n=r(0,2+7*bad)|0;i<n;i++){ const a=bell()*len*0.55, q=0.014+0.036*Math.pow(r(),2), d=q*1.1+0.05+0.20*Math.pow(r(),2); lay(chip(q),x+nx*d-nz*a,z+nz*d+nx*a,q*1.1,0,false,0.007); }
    for(let i=0,n=r(0,1.2+3*bad)|0;i<n;i++){ const a=bell()*len*0.55, q=r(0.07,0.21), d=q*0.55+r(0.04,0.20); scrap(x+nx*d-nz*a,z+nz*d+nx*a,Math.atan2(nx,-nz)+r(-0.7,0.7),q,q*r(0.3,0.55)); }
    const w=len*1.25, d=r(0.28,0.45);
    if([-1,1].every(e=>!wallAt(x+nx*0.1-nz*e*w/2,z+nz*0.1+nx*e*w/2)&&wallAt(x-nx*0.2-nz*e*w/2,z-nz*0.2+nx*e*w/2))) powder(x+nx*(d/2+0.016),z+nz*(d/2+0.016),Math.atan2(-nx,nz),w,d,LITTER.sweep);
  };
  for(const t of _tiles.list){
    if(t.sag) continue;
    r.at(t.x,t.z);
    if(t.hang){ for(let i=0,n=r(0,3)|0;i<n;i++) crumb(t.x+bell()*0.4,t.z+bell()*0.4,r(0.006,0.013),LITTER.soaked); continue; }
    heap(t);
    if(r()<0.10) steel(t.x+r(-0.2,0.2),t.z+r(-0.2,0.2),r(0,6.28),r(0.25,0.42));
    /* and what was kicked out of the way ended up along the nearest wall */
    for(const[dx,dz]of[[1,0],[-1,0],[0,1],[0,-1]]) for(let d=1;d<=4;d+=0.5) if(wallAt(t.x+dx*d,t.z+dz*d)){
      const e=dx? (Math.floor((t.x+dx*d)/CELL+W/2)+(dx>0?0:1)-W/2)*CELL : (Math.floor((t.z+dz*d)/CELL+H/2)+(dz>0?0:1)-H/2)*CELL;
      if(r()<0.3) foot(dx?e:t.x+r(-0.5,0.5),dx?t.z+r(-0.5,0.5):e,-dx,-dz,r(0.9,1.8),0.8); break; }
  }
  for(const t of _tiles.slipped) if(r.at(t.x,t.z)<0.3) spill(t.x,t.z,r(3,9),0.3);
  /* the walls that shed: under a leak, under the worst mold, and in a corner or two */
  for(const m of wallDecals){
    if(m.rotation.x!==0) continue;
    const p=m.position, a=neglect(p.x,p.z); r.at(p.x,p.z);
    const mold=m.material.onBeforeCompile===moldCompile;
    if(r()<(mold? 0.30*a:0.20+0.45*a)){ const nx=Math.sin(m.rotation.y), nz=Math.cos(m.rotation.y); foot(p.x-nx*0.02+nz*r(-0.3,0.3),p.z-nz*0.02-nx*r(-0.3,0.3),Math.round(nx),Math.round(nz),r(0.6,1.5),a); }
  }
  for(let cy=1;cy<H-1;cy++)for(let cx=1;cx<W-1;cx++){
    if(isWall(cx,cy)) continue;
    for(const[a,b]of[[1,1],[1,-1],[-1,1],[-1,-1]]){
      if(!isWall(cx+a,cy)||!isWall(cx,cy+b)) continue;
      const p=cellToWorld(cx,cy), x=p.x+a*CELL/2, z=p.z+b*CELL/2, bad=neglect(p.x,p.z); if(r.at(x+a*0.5,z+b*0.5)>0.14+0.30*bad) continue;
      for(let i=0,n=9+14*bad;i<n;i++) crumb(x-a*(0.022+0.5*Math.pow(r(),2.5)),z-b*(0.022+0.5*Math.pow(r(),2.5)),r(0.004,0.011),LITTER.plaster);
      for(let i=0,n=r(1,3+3*bad)|0;i<n;i++){ const q=r(0.012,0.034); lay(chip(q),x-a*(0.05+0.3*Math.pow(r(),2)),z-b*(0.05+0.3*Math.pow(r(),2)),q*1.1,0,false,0.007); }
      if(r()<0.35+0.4*bad){ const q=r(0.07,0.17); scrap(x-a*r(0.13,0.24),z-b*r(0.13,0.24),r(0,6.28),q,q*r(0.35,0.6)); }
    }
  }
  scene.add(litterMesh([grit,solid,shade,dust]));
}
/* One draw, but not the whole level's triangles: they are kept by the 12m square
   they lie in, and the index holds only the squares in view and short of the
   fog, layer by layer, and is rewritten only when that set changes. The crumbs
   (layer 0) stop at GRIT_R, past which one is under a pixel and still shades four. */
const GRIT_R=14;
function litterMesh(layers){
  const nv=layers.reduce((n,B)=>n+B.p.length,0), P=new Float32Array(nv), N=new Float32Array(nv), U=new Float32Array(nv/3*2), sq=new Map(), bs=new THREE.Sphere(), fr=new THREE.Frustum(), pm=new THREE.Matrix4(), fwd=new THREE.Vector3();
  let b=0;
  layers.forEach((B,l)=>{
    P.set(B.p,b*3); N.set(B.n,b*3); U.set(B.u,b*2);
    for(let k=0;k<B.i.length;k+=3){
      const a=B.i[k]*3, x=Math.floor(B.p[a]/12), z=Math.floor(B.p[a+2]/12), key=x*64+z;
      let s=sq.get(key); if(!s) sq.set(key,s={x:(x+0.5)*12,z:(z+0.5)*12,on:0,i:layers.map(()=>[])});
      s.i[l].push(B.i[k]+b,B.i[k+1]+b,B.i[k+2]+b);
    }
    b+=B.p.length/3;
  });
  const S=[...sq.values()], g=new THREE.BufferGeometry(), R=12.2;   // the square's half diagonal, and a sheet of dust hung over its edge
  for(const s of S) s.i=s.i.map(a=>Uint32Array.from(a));
  g.setAttribute("position",new THREE.BufferAttribute(P,3)); g.setAttribute("normal",new THREE.BufferAttribute(N,3)); g.setAttribute("uv",new THREE.BufferAttribute(U,2));
  const idx=new THREE.BufferAttribute(new Uint32Array(layers.reduce((n,B)=>n+B.i.length,0)),1); idx.usage=THREE.DynamicDrawUsage; g.setIndex(idx); g.setDrawRange(0,0);
  const mat=dripMat(texLitter); mat.depthWrite=true;
  const m=new THREE.Mesh(g,mat); m.renderOrder=LAYER_LITTER;
  const fill=()=>{ let n=0; for(let l=0;l<layers.length;l++) for(const s of S) if(s.on>(l?0:1)){ idx.array.set(s.i[l],n); n+=s.i[l].length; }
    g.setDrawRange(0,n); idx.updateRange.count=n; idx.needsUpdate=true; };
  m.onBeforeRender=(_,{fog},cam)=>{
    fr.setFromProjectionMatrix(pm.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse)); cam.getWorldDirection(fwd);
    const e=cam.matrixWorld.elements; let was=false;
    for(const s of S){
      bs.center.set(s.x,0,s.z); bs.radius=R;
      const dx=s.x-e[12], dz=s.z-e[14], seen=dx*fwd.x-e[13]*fwd.y+dz*fwd.z-R<fog.far&&fr.intersectsSphere(bs);
      const on=!seen? 0 : Math.max(Math.abs(dx),Math.abs(dz))-6<GRIT_R? 2 : 1;
      if(on!==s.on){ s.on=on; was=true; }
    }
    if(was) fill();
  };
  return m;
}
/* the walls get their real faces only once everything is placed: a geometry
   draws from Math.random for its uuid, and one a cell would move every fixture
   and decal rolled after it. The elevator has carved its cell out by then and
   stands its own flat boxes there: they take the room's paper material, or
   that one wall would go unshaded, and the mouldings its neighbours carry run
   on up to the jambs. */
function dressWalls(){
  const ex=scene.children.find(o=>o.userData.doorL);
  if(ex) ex.traverse(o=>{ if(o.isMesh&&o.material.map===texWall) o.material=wallMat; });
  for(const[key,m]of wallMeshes){
    const cx=key%W, cy=(key/W)|0;
    if(m.parent){ m.geometry=wallCellGeo(cx,cy); continue; }
    if(!ex) continue;
    const p=cellToWorld(cx,cy);
    const dx=Math.round((ex.position.x-p.x)/(CELL/2)), dz=Math.round((ex.position.z-p.z)/(CELL/2));
    const r=new THREE.Mesh(wallCellGeo(cx,cy,true,[dx,dz]),wallMat);
    r.position.copy(m.position); scene.add(r); wallMeshes.set(key,r);
  }
}
/* ---- the decals, packed ----
   Every colony and leak grows on its own canvas, and drawn that way each was
   its own material: ~300 draws a frame, each re-uploading the whole 30-light
   uniform block — half the frame, CPU and GPU — and ~300 texture uploads at
   build. Once the elevator has carved its wall they are packed into shared
   atlas pages, each canvas ringed by copies of its own edge pixels (which is
   what ClampToEdge gave it on its own), and merged into one mesh a page. */
const ATLAS=2048, APAD=2;
export function mergeDecals(){
  dressWalls();
  const kinds={mold:[], drip:[]};
  for(const m of wallDecals) kinds[m.material.onBeforeCompile===moldCompile? "mold":"drip"].push(m);
  for(const[kind,list]of Object.entries(kinds)){
    list.sort((a,b)=>b.material.map.image.height-a.material.map.image.height);
    /* lay out first, so each page is only as tall as what went on it */
    const pages=[]; let pg=null, x=0, y=0, rowH=0;
    const newPage=()=>{ pg={items:[], h:0}; pages.push(pg); x=0; y=0; rowH=0; };
    newPage();
    for(const m of list){
      const src=m.material.map.image, w=src.width, h=src.height;
      if(x+w+2*APAD>ATLAS){ x=0; y+=rowH; rowH=0; }
      if(y+h+2*APAD>ATLAS) newPage();
      pg.items.push({m,src,w,h,X:x+APAD,Y:y+APAD});
      x+=w+2*APAD; rowH=Math.max(rowH,h+2*APAD); pg.h=Math.max(pg.h,y+rowH);
    }
    for(const p of pages){
      if(!p.items.length) continue;
      const c=document.createElement("canvas"); c.width=ATLAS; c.height=p.h;
      const g=c.getContext("2d"); g.imageSmoothingEnabled=false;
      for(const{m,src,w,h,X,Y}of p.items){
        g.drawImage(src,X,Y);
        g.drawImage(src,0,0,1,h,X-APAD,Y,APAD,h);   g.drawImage(src,w-1,0,1,h,X+w,Y,APAD,h);
        g.drawImage(src,0,0,w,1,X,Y-APAD,w,APAD);   g.drawImage(src,0,h-1,w,1,X,Y+h,w,APAD);
        g.drawImage(src,0,0,1,1,X-APAD,Y-APAD,APAD,APAD);   g.drawImage(src,w-1,0,1,1,X+w,Y-APAD,APAD,APAD);
        g.drawImage(src,0,h-1,1,1,X-APAD,Y+h,APAD,APAD);    g.drawImage(src,w-1,h-1,1,1,X+w,Y+h,APAD,APAD);
        /* v runs up the canvas (flipY), in the decal and in the page alike */
        const uv=m.geometry.attributes.uv;
        for(let i=0;i<uv.count;i++) uv.setXY(i,(X+uv.getX(i)*w)/ATLAS, 1-(Y+(1-uv.getY(i))*h)/p.h);
      }
      const t=new THREE.CanvasTexture(c);
      t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping; t.minFilter=THREE.LinearFilter; t.generateMipmaps=false;
      const merged=mergeStatic(p.items.map(it=>it.m), kind==="mold"? moldMat(t):dripMat(t));
      merged.renderOrder=LAYER_DECAL;
      scene.add(merged);
    }
    /* the page holds every pixel now: the ~300 canvases the decals grew on
       are finished with, and are emptied rather than left for the collector */
    for(const m of list){ scene.remove(m); m.geometry.dispose(); m.material.map.dispose(); m.material.dispose();
      freeCanvas(m.material.map.image); }
  }
  wallDecals.length=0;
}
/* ---- the mold's grain ----
   Coverage (the colony canvas's alpha) plus texMoldGrain's R must clear 1
   for a point to show, so the soft field comes out as round colonies that
   swell and merge toward the core, over a faint stain of the soft field
   itself. Grain is world-mapped (0.7m a repeat) off whichever axis the decal
   faces, so a colony runs on unbroken across a wrap. It fades back to the
   plain field once a grain texel is smaller than a few pixels — thresholded
   there it only shimmers. */
const MOLD_REP=1/0.7;
function moldCompile(sh){
  shadeCompile(sh);
  sh.uniforms.uMold={value:texMoldGrain};
  sh.vertexShader=sh.vertexShader
    .replace("#include <common>","#include <common>\nvarying vec2 vMoldP;")
    .replace("#include <project_vertex>",`#include <project_vertex>
  {
    vec3 wn=abs(mat3(modelMatrix)*objectNormal);
    vec3 wp=(modelMatrix*vec4(transformed,1.0)).xyz;
    vMoldP=(wn.y>0.5? wp.xz : wn.x>0.5? wp.zy : wp.xy)*${MOLD_REP.toFixed(4)};
  }`);
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>","#include <common>\nuniform sampler2D uMold;\nvarying vec2 vMoldP;\nfloat moldH;")
    .replace("#include <bumpmap_pars_fragment>",bumpChunk("  return bumpScale*vec2(dFdx(moldH),dFdy(moldH));"))
    .replace("#include <map_fragment>",`#include <map_fragment>
  {
    vec4 D=texture2D(uMold,vMoldP);
    float C=diffuseColor.a;
    float e=D.r*0.92+C*1.38-1.0+(D.g-0.59)*0.1;   // the grain roughs up every edge
    float dots=smoothstep(-0.04,0.05,e);
    vec2 fw=fwidth(vMoldP)*512.0;
    float far=smoothstep(2.5,6.0,sqrt(fw.x*fw.y));   // geometric mean: anisotropic filtering holds the grazing axis
    float body=smoothstep(0.0,0.45,e);
    vec3 rim=diffuseColor.rgb*mix(1.35,mix(1.15,0.45,D.r),body)*(0.8+0.4*D.g);
    rim=mix(rim,vec3(dot(rim,vec3(0.3,0.5,0.2)))*vec3(1.0,1.0,0.8),0.45);
    diffuseColor.rgb=mix(diffuseColor.rgb,mix(diffuseColor.rgb,rim,dots),1.0-far);
    diffuseColor.a=mix(max(dots*mix(0.78,1.0,C)*mix(0.82,1.0,D.r),
      0.6*smoothstep(0.06,0.85,C*1.15+(D.r-0.3)*0.55*min(1.0,C*4.0))),C,far);   // the stain breaks up on the grain too
    moldH=dots*(0.35+0.65*D.r)*(1.0-far);
  }`);
}
/* ---- the ceiling spill ----
   Every lit troffer's glow on the tiles around it, as ONE mesh: a quad per
   fixture carrying a vertex colour that is re-read from that fixture's tube
   material every frame (lights.js already drives those), so each patch
   flickers, dies, and goes red in the shockwave with its own lamp. */
const SPILL_M=1.35;                         // how far past the trim the glow reaches (m)
const SPILL_W=FW+2*SPILL_M, SPILL_D=FD+2*SPILL_M;
const spillTex=markShared(makeSpillTexture(FW/SPILL_W,FD/SPILL_D,0.35));
function spillMesh(list){
  const pos=[],uv=[],col=[],idx=[];
  for(const{p}of list){
    const b=pos.length/3, y=WALL_H-0.02;
    for(const[dx,dz,u,v]of[[-1,-1,0,0],[1,-1,1,0],[1,1,1,1],[-1,1,0,1]]){
      pos.push(p.x+dx*SPILL_W/2,y,p.z+dz*SPILL_D/2); uv.push(u,v); col.push(0,0,0);
    }
    idx.push(b,b+1,b+2, b,b+2,b+3);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  geo.setAttribute("color",new THREE.Float32BufferAttribute(col,3));
  geo.setIndex(idx);
  const mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({map:spillTex, vertexColors:true,
    transparent:true, depthWrite:false, blending:THREE.AdditiveBlending}));
  const ca=geo.attributes.color, K=0.24;
  mesh.onBeforeRender=()=>{
    for(let i=0;i<list.length;i++){
      const c=list[i].mat.color, w=list[i].warm;
      const r=c.r*K, g=c.g*K*(w?0.62:0.97), b=c.b*K*(w?0.3:0.86);
      for(let k=0;k<4;k++) ca.setXYZ(i*4+k,r,g,b);
    }
    ca.needsUpdate=true;
  };
  mesh.renderOrder=1;
  return mesh;
}

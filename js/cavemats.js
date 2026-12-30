/* ---------------- THE NEST's stone: baked surfaces, mapped in world space ----------------
   The cave was dressed in 512² canvases on per-face UVs, with the colour map
   doubling as its own bump. Up close the bump showed its texels as a grid —
   bilinear height has a flat slope per texel — and the lathes wore one map
   stretched over formations from a hand's height to eighteen metres.

   Every stone surface here samples a GPU-baked set (albedo, normal, fine
   normal) by WORLD POSITION: rock and dripstone triplanar, the floor
   straight down. Nothing stretches, a stalagmite a metre tall and a column
   eighteen tall carry calcite at the same scale, and a facet you press your
   face against still has a fine map under the coarse one. The albedo's
   alpha is wetness and the normal's alpha is cavity; wetness drives the
   specular, so seeps, flowstone and puddles glisten under the lantern and
   dry rock does not.

   Built lazily on the first descent: the bakes and their programs cost a
   few hundred milliseconds, and that belongs behind the black, not on the
   start screen. */
import { bakeTexture, spendRandom, LOW_BAKE } from "./bake.js";
import { markShared } from "./scene.js";

/* ---- limestone: a 4m tile ----
   BROKEN rock: big blocks, the pieces they shed and the chips off those, each
   a flat tilted face meeting its neighbours at a real edge (blocks(), bake.js),
   worn smooth in patches where water has run. The faces are the drawing.
   Nothing in here is a LINE: a drawn crack is a mark you can name, and one
   hooked joint came round again every 4m on every wall in the cave. And the
   joints must never close into a NET: every block outlined is a dry-stone
   wall, so the breaks come in patches and the rest is worn, scalloped rock.
   The WALL set's blocks lie in courses, wider than tall; the set the vault
   and the tops of things wear (NO_BEDS) has none, because beds seen from
   below are a plank ceiling. */
const ROCK_GLSL=`
struct RS { vec3 col; float h; float wet; float ao; };
RS rockAt(vec2 t){
  RS r;
  vec2 w=vec2(fbm4(t*3.0,vec2(3.0)), fbm4(t*3.0+vec2(5.0,1.0),vec2(3.0)));
  vec2 q=t+w*0.05;
  float mac=fbm4(q*4.0,vec2(4.0));
#ifdef NO_BEDS
  vec3 A=blocks(q*3.0+w*0.5,vec2(3.0),0.75), B=blocks(q*8.0+w*1.6,vec2(8.0),0.8);
#else
  vec3 A=blocks(q*vec2(2.0,5.0)+w*0.5,vec2(2.0,5.0),0.75), B=blocks(q*vec2(6.0,11.0)+w*1.6,vec2(6.0,11.0),0.8);
#endif
  vec3 C=blocks(q*vec2(23.0,29.0)+w*5.0,vec2(23.0,29.0),0.9);
  /* fresh breaks here, water-worn rock there */
  float brk=smoothstep(-0.10,0.16,fbm4(q*3.0+3.3,vec2(3.0)));
  float chip=brk*smoothstep(-0.25,0.2,gn(q*7.0+1.7,vec2(7.0)));
  /* scallops: the dishes moving water carves, crest to crest */
  vec3 sc=cell(q*vec2(12.0,17.0)+w*3.0,vec2(12.0,17.0));
  float scal=sc.x*sc.x*(1.0-brk)*smoothstep(-0.2,0.2,fbm3(q*3.0+8.3,vec2(3.0)));
  float knob=fbm4(q*9.0+w*2.0,vec2(9.0)), rough=fbm4(q*32.0,vec2(32.0));
  float seepN=gn(vec2(q.x*9.0,q.y)+5.5,vec2(9.0,1.0))+0.3*gn(vec2(q.x*24.0,q.y*2.0),vec2(24.0,2.0));
  float seep=smoothstep(0.0,0.75,seepN+mac*0.4)*smoothstep(-0.2,0.3,gn(q*2.0+8.8,vec2(2.0)));
  float coat=smoothstep(0.12,0.4,fbm3(vec2(q.x*5.0,q.y)+2.2,vec2(5.0,1.0))+0.18*gn(q*3.0,vec2(3.0)))*(1.0-brk);
  float h=0.05+mac*0.18+A.x*0.17+B.x*0.21*brk+C.x*0.065*chip+knob*0.07+scal*0.08+rough*0.03*(1.0-coat*0.7);
  float jB=(1.0-smoothstep(0.0,0.14,B.y))*brk, jC=(1.0-smoothstep(0.0,0.2,C.y))*chip;
  vec3 c=vec3(0.30,0.29,0.268);
  c*=0.90+(0.24*(fract(B.z*5.7)-0.4)+0.16*(C.z-0.5))*brk;
  c*=0.90+0.36*(mac+0.3)+0.16*knob;
  c=mix(c,vec3(0.20,0.215,0.225),smoothstep(0.0,0.4,fbm4(q*3.0+40.0,vec2(3.0)))*0.5);
  c=mix(c,vec3(0.37,0.27,0.185),smoothstep(0.08,0.45,fbm4(q*2.0+12.1,vec2(2.0)))*0.45);
  c=mix(c,vec3(0.10,0.095,0.09),smoothstep(0.2,0.5,fbm4(q*5.0+21.7,vec2(5.0)))*0.5);
  c=mix(c,vec3(0.50,0.475,0.42),coat*0.5);
  c*=1.0-seep*0.38;
  c*=(1.0-jB*0.16)*(1.0-jC*0.12)*(0.92+0.25*scal);
  c*=0.88+0.36*(rough+0.33);
  r.col=c; r.h=h;
  r.wet=clamp(seep*0.5+coat*0.22,0.0,1.0);
  r.ao=clamp(1.0-jB*0.22-jC*0.15-(1.0-smoothstep(-0.35,0.1,knob+mac))*0.25,0.0,1.0);
  return r;
}
vec4 OUT(vec2 uv,float m){ RS r=rockAt(uv); return m<0.5? vec4(r.col,r.wet) : vec4(r.h,r.ao,0.0,1.0); }`;
/* the close-up layer every stone shares: grain, granules, pinholes */
const FINE_GLSL=`
vec2 fineAt(vec2 uv){
  float g1=fbm5(uv*8.0,vec2(8.0));
  vec3 c=cell(uv*20.0,vec2(20.0));
  vec3 c2=cell(uv*46.0,vec2(46.0));
  float pits=(1.0-smoothstep(0.0,0.2,c2.x))*step(c2.z,0.10)*smoothstep(0.0,0.3,fbm3(uv*3.0+8.0,vec2(3.0)));
  float h=0.5+g1*0.45+smoothstep(0.0,0.5,c.x)*0.12-pits*0.3;
  float a=0.5+fbm3(uv*16.0+3.3,vec2(16.0))*0.8+(c.z-0.5)*0.25-pits*0.3;
  return vec2(clamp(h,0.0,1.0),clamp(a,0.0,1.0));
}
vec4 OUT(vec2 uv,float m){ return vec4(fineAt(uv),0.0,1.0); }`;
/* ---- the floor: packed silt, a 4m tile ----
   Broad damp and dry patches (the metre scale is what makes a floor look
   LAID rather than printed), sediment ripples where water last ran, patches
   of polygonal drying cracks, and stones of every size bedded in it. A bedded
   stone is a low DOME: a step round it is a black ring, and a drift of black
   rings is a field of bubbles. */
const FLOOR_GLSL=`
struct FS { vec3 col; float h; float wet; float ao; };
FS floorAt(vec2 t){
  FS f;
  vec2 w=vec2(fbm4(t*2.0,vec2(2.0)),fbm4(t*2.0+4.1,vec2(2.0)));
  vec2 q=t+w*0.08;
  float lob=fbm5(q*3.0,vec2(3.0)), clod=fbm4(q*11.0+3.0,vec2(11.0));
  float damp=smoothstep(-0.15,0.3,fbm4(q*2.0+50.0,vec2(2.0)));
  vec3 mc=cell(q*10.0+w*2.0,vec2(10.0));
  float mudZ=smoothstep(0.10,0.34,fbm3(q*2.0+6.6,vec2(2.0)))*(1.0-damp);
  float mcr=(1.0-smoothstep(0.0,0.07,mc.y-mc.x+0.03*gn(q*60.0,vec2(60.0))))*mudZ;
  float plate=smoothstep(0.02,0.35,mc.y-mc.x)*mudZ;
  vec3 g1=cell(q*17.0+w*3.0,vec2(17.0)), g2=cell(q*47.0+w*4.0,vec2(47.0));
  float gravZ=smoothstep(-0.02,0.35,fbm3(q*3.0+14.2,vec2(3.0)));
  float s1=0.16+0.26*fract(g1.z*7.3), s2=0.18+0.3*fract(g2.z*7.3);
  float d1=max(0.0,1.0-g1.x*g1.x/(s1*s1))*step(g1.z,0.08+0.26*gravZ), d2=max(0.0,1.0-g2.x*g2.x/(s2*s2))*step(g2.z,0.05+0.6*gravZ);
  float ripZ=smoothstep(0.05,0.4,gn(q*2.0+9.9,vec2(2.0)))*(1.0-mudZ)*(1.0-gravZ);
  float rip=(sin(6.2831853*(q.x*11.0+q.y*14.0)+fbm3(q*4.0,vec2(4.0))*6.0)*0.5+0.5)*ripZ;
  float pud=smoothstep(0.22,0.30,fbm4(q*2.0+30.3,vec2(2.0)));
  float grit=fbm3(q*40.0,vec2(40.0));
  float h=0.45+lob*0.34+clod*0.16+sqrt(d1)*0.16+sqrt(d2)*0.07+rip*0.05-mcr*0.10+plate*0.03+grit*0.05;
  h=mix(h,0.36+lob*0.05,pud*(1.0-0.6*step(0.02,d1)));
  vec3 c=mix(vec3(0.13,0.12,0.105),vec3(0.275,0.25,0.21),smoothstep(-0.35,0.4,lob+clod*0.35));
  c*=mix(1.12,0.68,damp);
  c=mix(c,vec3(0.20,0.20,0.195),smoothstep(0.05,0.45,fbm4(q*2.0+51.0,vec2(2.0)))*0.4);
  c=mix(c,vec3(0.31,0.285,0.24),plate*0.4);
  c*=1.0-mcr*0.5;
  vec3 s1c=mix(vec3(0.15,0.15,0.145),vec3(0.37,0.35,0.31),fract(g1.z*31.1)), s2c=mix(vec3(0.13,0.125,0.12),vec3(0.40,0.375,0.33),fract(g2.z*23.1));
  c=mix(c,s2c,smoothstep(0.0,0.25,d2)*0.85);
  c=mix(c,s1c,smoothstep(0.0,0.2,d1));
  c*=0.86+0.4*(grit+0.35);
  c*=1.0-pud*0.4;
  c=mix(vec3(dot(c,vec3(0.3,0.59,0.11))),c,0.7);     // silt is grey-brown: the lantern brings the warmth
  f.col=c; f.h=h;
  f.wet=clamp(pud+damp*0.22,0.0,1.0);
  /* the soft shade a stone sits in */
  float n1=(1.0-smoothstep(s1,s1*2.0,g1.x))*step(g1.z,0.08+0.26*gravZ), n2=(1.0-smoothstep(s2,s2*1.8,g2.x))*step(g2.z,0.05+0.6*gravZ);
  f.ao=clamp(1.0-mcr*0.4-n1*(1.0-smoothstep(0.0,0.5,d1))*0.45-n2*(1.0-smoothstep(0.0,0.5,d2))*0.3,0.0,1.0);
  return f;
}
vec4 OUT(vec2 uv,float m){ FS f=floorAt(uv); return m<0.5? vec4(f.col,f.wet) : vec4(f.h,f.ao,0.0,1.0); }`;
/* sand and grit at arm's length, for the floor's fine layer */
const GRIT_GLSL=`
vec2 gritAt(vec2 uv){
  vec3 c=cell(uv*38.0,vec2(38.0));
  vec3 c2=cell(uv*90.0,vec2(90.0));
  float grain=(1.0-smoothstep(0.1,0.6,c.x))*step(c.z,0.45);
  float sand=(1.0-smoothstep(0.1,0.55,c2.x));
  float h=0.35+grain*0.45+sand*0.15+fbm3(uv*12.0,vec2(12.0))*0.2;
  float a=0.5+(c.z-0.5)*grain*0.9+(c2.z-0.5)*0.35+fbm3(uv*6.0+2.0,vec2(6.0))*0.4;
  return vec2(clamp(h,0.0,1.0),clamp(a,0.0,1.0));
}
vec4 OUT(vec2 uv,float m){ return vec4(gritAt(uv),0.0,1.0); }`;
/* dripstone's close-up layer: no pinholes (on a smooth formation a field
   of pits reads as drilled) and no cells (a cell field on a round body is
   SNAKESKIN) — the streaked ripple of a water film over a fine grain */
const DFINE_GLSL=`
vec2 dfAt(vec2 uv){
  float r=fbm5(vec2(uv.x*10.0,uv.y*3.0),vec2(10.0,3.0));
  float g=fbm4(uv*34.0,vec2(34.0));
  float h=0.5+r*0.45+g*0.14;
  float a=0.5+r*0.35+g*0.2;
  return vec2(clamp(h,0.0,1.0),clamp(a,0.0,1.0));
}
vec4 OUT(vec2 uv,float m){ return vec4(dfAt(uv),0.0,1.0); }`;
/* ---- dripstone: calcite, a 2m tile ----
   Two sets. The sides: broad soft flutes down the film's path (the X/Z
   projections keep texture-v on world-y), growth terraces that wander and
   die out, popcorn in patches, stains that run and fade. What faces up
   (TOPS) has no "down" to run: its terraces follow the contours of a height
   field, as flowstone's do — the sides' streaks laid flat on a mound came
   out as wood grain. No line anywhere: a dark thread down every runnel made
   planking of the whole formation. */
const DRIP_GLSL=`
struct DS { vec3 col; float h; float wet; float ao; };
DS dripAt(vec2 t){
  DS d;
  vec2 w=vec2(fbm3(t*3.0,vec2(3.0)),fbm3(t*3.0+2.7,vec2(3.0)));
  vec2 q=t+w*0.06;
  float mac=fbm4(q*4.0,vec2(4.0));
#ifdef TOPS
  float run=0.5+0.5*gn(q*7.0+9.0,vec2(7.0));
  float tc=fbm3(q*3.0+17.0,vec2(3.0))*17.0+mac*3.0;
  float stain=fbm3(q*4.0+27.0,vec2(4.0));
#else
  float f1=gn(vec2(q.x*7.0,q.y)+w,vec2(7.0,1.0)), f2=gn(vec2(q.x*17.0,q.y*2.0)+w*2.0+3.3,vec2(17.0,2.0));
  float run=0.5+f1*0.75+f2*0.35;
  float tc=q.y*17.0+fbm3(q*vec2(4.0,2.0),vec2(4.0,2.0))*7.0;
  float stain=gn(vec2(q.x*11.0,q.y)+w*1.5+27.0,vec2(11.0,1.0))+0.6*gn(vec2(q.x*27.0,q.y*2.0)+w*2.0,vec2(27.0,2.0));
#endif
  /* a terrace: a slow swell and a quick undercut */
  float tf=fract(tc), tz=smoothstep(-0.15,0.3,fbm3(q*vec2(3.0,4.0)+19.0,vec2(3.0,4.0)));
  float ter=smoothstep(0.0,0.35,tf)*(1.0-smoothstep(0.35,1.0,tf))*tz;
  vec3 p1=cell(q*19.0+w*2.0,vec2(19.0)), p2=cell(q*43.0+w*3.0,vec2(43.0));
  float popZ=smoothstep(0.02,0.32,fbm3(q*3.0+5.0,vec2(3.0)));
  float pop=max(0.0,1.0-p1.x*p1.x*4.0)*step(p1.z,0.7)*popZ, pop2=max(0.0,1.0-p2.x*p2.x*3.5)*smoothstep(0.0,0.5,popZ);
  vec3 X=blocks(q*58.0,vec2(58.0),0.9);            // the calcite's own broken crystal
  float grain=fbm3(q*40.0,vec2(40.0));
  float h=0.3+run*0.30+ter*0.055+mac*0.30+sqrt(pop)*0.10+sqrt(pop2)*0.035+X.x*0.022+grain*0.02;
  /* a cool grey-green, dim and near-neutral: pale and warm, a formation went
     to brass and then to wax under the lantern's orange */
  vec3 c=mix(vec3(0.24,0.26,0.25),vec3(0.47,0.49,0.46),smoothstep(-0.35,0.35,mac));
  c=mix(c,vec3(0.40,0.345,0.27),smoothstep(0.1,0.5,fbm3(q*vec2(2.0,3.0)+11.0,vec2(2.0,3.0)))*0.4);
  c*=1.0-0.42*smoothstep(0.05,0.65,stain);
  c=mix(c,vec3(0.60,0.62,0.58),smoothstep(0.1,0.7,-stain)*0.35);
  c=mix(c,vec3(0.13,0.14,0.13),smoothstep(0.2,0.55,fbm4(q*3.0+33.0,vec2(3.0)))*0.4);
  c*=0.9+0.2*run+0.10*ter;
  c*=0.88+0.24*X.z*0.7+0.25*grain;
  c=mix(c,c*1.18,max(pop,pop2*0.6));
  d.col=c; d.h=h;
  d.wet=clamp(0.35+(0.6-run)*0.5+0.3*mac+smoothstep(0.05,0.5,stain)*0.4,0.0,1.0);
  d.ao=clamp(1.0-(1.0-run)*0.3-(1.0-smoothstep(0.0,0.25,tf))*tz*0.22-popZ*0.35*(1.0-max(smoothstep(0.0,0.5,pop),smoothstep(0.0,0.4,pop2)*0.7)),0.0,1.0);
  return d;
}
vec4 OUT(vec2 uv,float m){ DS d=dripAt(uv); return m<0.5? vec4(d.col,d.wet) : vec4(d.h,d.ao,0.0,1.0); }`;

/* one program per surface, run twice: mode 0 writes albedo + wetness, mode
   1 writes height + cavity into a FLOAT target. The normal map is then taken
   off that height by a tiny shared pass — an 8-bit height differenced would
   terrace every gentle slope into steps, and evaluating the whole surface
   four more times per texel for its normal was most of the bake. */
const BAKE_MAIN=`
uniform float uMode;
vec4 bake(vec2 uv){ return OUT(uv,uMode); }`;
const NORMAL_BODY=`
uniform sampler2D uH;
uniform vec2 uNrm;   // relief per tile (m/m), one texel in uv
vec4 bake(vec2 uv){
  float e=uNrm.y;
  float hx=texture2D(uH,uv+vec2(e,0.0)).r-texture2D(uH,uv-vec2(e,0.0)).r;
  float hy=texture2D(uH,uv+vec2(0.0,e)).r-texture2D(uH,uv-vec2(0.0,e)).r;
  vec3 n=normalize(vec3(-hx/(2.0*e)*uNrm.x,-hy/(2.0*e)*uNrm.x,1.0));
  return vec4(n*0.5+0.5,texture2D(uH,uv).g);
}`;

/* ---------------- the runtime shader ----------------
   Rides on MeshPhongMaterial so the lights, fog and the patched point-light
   loop are all three's own. The relief is a NORMAL map, not a bump: a bump
   differentiates bilinear height, which is flat across each texel, and at
   arm's length that shows every texel as a facet. Normals interpolate.
   Triplanar normals use the whiteout blend: each projection's tangent-space
   normal is swizzled onto the world axes its uv runs along (X plane: u→z,
   v→y; Y plane: u→x, v→z; Z plane: u→x, v→y) and summed by weight. */
const SURF_PARS=`
uniform sampler2D uSA; uniform sampler2D uSN; uniform sampler2D uSF;
uniform sampler2D uSAY; uniform sampler2D uSNY;   // what the up/down-facing projection wears
uniform vec4 uSP;   // tile, fine tile, coarse normal strength, fine normal strength
uniform vec4 uSQ;   // dry specular, wet darkening, fine albedo, cavity strength
uniform vec4 uSR;   // depth fade: y it starts, y it is total, strength
uniform vec3 uSDeep;
varying vec3 vCW; varying vec3 vCN; varying vec3 vCA;   // vCA: baked shade, silt, slow drift of tone
vec3 cW; float cWet;
/* every map is read once a pixel: tone, cavity and normal come off one fetch */
vec4 nAx,nAy,nAz,nBx,nBy,nBz;
vec3 tnrm(vec4 a,vec4 b){
  return vec3((a.xy*2.0-1.0)*uSP.z+(b.xy*2.0-1.0)*uSP.w, a.z*2.0-1.0);
}
`;
function surfCompile(sh){
  const s=this.userData.surf;
  sh.uniforms.uSA={value:s.A};
  sh.uniforms.uSN={value:s.N}; sh.uniforms.uSF={value:s.F};
  sh.uniforms.uSAY={value:s.AY||s.A}; sh.uniforms.uSNY={value:s.NY||s.N};
  sh.uniforms.uSP={value:new THREE.Vector4(s.tile,s.ftile,s.nA,s.nF)};
  sh.uniforms.uSQ={value:new THREE.Vector4(s.dry,s.wetDark,s.fineK,s.aoK)};
  sh.uniforms.uSR={value:new THREE.Vector4(s.fade? s.fade[0]:0, s.fade? s.fade[1]:-1, s.fade? s.fade[2]:0, 0)};
  sh.uniforms.uSDeep={value:new THREE.Color(s.deep||0x000000)};
  sh.vertexShader=sh.vertexShader
    .replace("#include <common>","#include <common>\nvarying vec3 vCW; varying vec3 vCN; varying vec3 vCA;")
    .replace("#include <project_vertex>",`#include <project_vertex>
  { vec4 cwp=vec4(transformed,1.0); vec3 cwn=objectNormal;
  #ifdef USE_INSTANCING
    cwp=instanceMatrix*cwp; cwn=mat3(instanceMatrix)*cwn;
  #endif
    cwp=modelMatrix*cwp; vCW=cwp.xyz;
    /* a slow drift of tone and damp, metres across and never repeating, so a
       wall does not show that its stone comes round again every tile */
    float dr=sin(vCW.x*0.61+1.3*sin(vCW.z*0.37+vCW.y*0.5))*sin(vCW.z*0.53+1.1*sin(vCW.x*0.29-vCW.y*0.41))
      +0.5*sin(vCW.x*1.7+vCW.y*0.9+1.2*sin(vCW.z*1.3))*sin(vCW.z*1.9-vCW.y*1.1);
    vCA=vec3(uv,dr); vCN=mat3(modelMatrix)*cwn; }`);
  sh.fragmentShader=sh.fragmentShader
    .replace("#include <common>","#include <common>\n"+SURF_PARS)
    .replace("#include <map_fragment>",`{
    vec3 n=normalize(vCN); cW=pow(abs(n),vec3(4.0)); cW/=cW.x+cW.y+cW.z;
    vec3 p=vCW/uSP.x, pf=vCW/uSP.y;
    nAy=texture2D(uSNY,p.xz); nBy=texture2D(uSF,pf.xz);
    vec4 A=texture2D(uSAY,p.xz); float ao=nAy.a, fa=nBy.a;
#ifndef CAVE_PLANAR
    nAx=texture2D(uSN,p.zy); nBx=texture2D(uSF,pf.zy);
    nAz=texture2D(uSN,p.xy); nBz=texture2D(uSF,pf.xy);
    A=texture2D(uSA,p.zy)*cW.x+A*cW.y+texture2D(uSA,p.xy)*cW.z;
    ao=nAx.a*cW.x+ao*cW.y+nAz.a*cW.z;
    fa=nBx.a*cW.x+fa*cW.y+nBz.a*cW.z;
#endif
    vec3 al=A.rgb*(1.0+0.30*vCA.z); cWet=clamp(A.a-0.16*vCA.z,0.0,1.0);
    al*=mix(1.0,0.6+0.8*fa,uSQ.z);
    al*=1.0-uSQ.y*cWet;
    al*=mix(1.0,ao,uSQ.w);
    al=mix(al,vec3(0.19,0.17,0.14)*(0.6+0.8*fa),vCA.y);
    al*=1.0-vCA.x;
    diffuseColor.rgb*=al;
  }`)
    .replace("#include <specularmap_fragment>","float specularStrength=mix(uSQ.x,1.0,cWet);")
    .replace("#include <normal_fragment_maps>",`{
    vec3 g=normalize(vCN)*faceDirection;
#ifdef FLIP_SIDED
    g=-g;                                  // a bore, seen from inside
#endif
#ifdef CAVE_PLANAR
    vec3 tY=tnrm(nAy,nBy);
    vec3 nw=normalize(vec3(tY.x+g.x, abs(tY.z)*g.y, tY.y+g.z));
#else
    vec3 tX=tnrm(nAx,nBx), tY=tnrm(nAy,nBy), tZ=tnrm(nAz,nBz);
    vec3 nX=vec3(tX.xy+g.zy, abs(tX.z)*g.x);
    vec3 nY=vec3(tY.xy+g.xz, abs(tY.z)*g.y);
    vec3 nZ=vec3(tZ.xy+g.xy, abs(tZ.z)*g.z);
    vec3 nw=normalize(nX.zyx*cW.x+nY.xzy*cW.y+nZ.xyz*cW.z);
#endif
    normal=normalize(mat3(viewMatrix)*nw);
  }`)
    .replace("#include <fog_fragment>",`{ float dk=uSR.z*(1.0-smoothstep(uSR.y,uSR.x,vCW.y));
    gl_FragColor.rgb=mix(gl_FragColor.rgb,uSDeep,dk); }
  #include <fog_fragment>`);
}
function surfMat(set,o){
  const m=new THREE.MeshPhongMaterial({color:o.color!==undefined? o.color:0xffffff,
    specular:o.spec, shininess:o.shin, emissive:o.emissive||0x000000,
    side:o.side||THREE.FrontSide, vertexColors:!!o.vc});
  m.defines=o.planar? {CAVE_PLANAR:""} : {};
  m.userData.surf={A:set.A, N:set.N, F:set.F, AY:set.AY, NY:set.NY, tile:o.tile, ftile:o.ftile,
    nA:o.nA===undefined? 1:o.nA, nF:o.nF===undefined? 1:o.nF,
    dry:o.dry, wetDark:o.wetDark||0, fineK:o.fineK, aoK:o.aoK, fade:o.fade, deep:o.deep};
  m.onBeforeCompile=surfCompile;
  return markShared(m);
}

/* a tangent-space normal map off any grey texture (its R as height, its G
   carried into the alpha), for the canvas-drawn skins that want relief */
export function normalFromHeight(H,size,tile,relief){
  spendRandom(1);
  return normalOf(H,size,tile,relief);
}
function normalOf(H,size,tile,relief){
  return bakeTexture(size,NORMAL_BODY,{uniforms:{uH:H, uNrm:new THREE.Vector2(relief/tile,1/size)}, drop:H.bakeRT&&H});
}

/* ripples for the stream: capillary wavelets over a slower swell. The normal
   rides in rgb; alpha carries the caustic net, bright lines round dark cells
   piling up where they cross — the shader keeps the darker of two copies of
   it, which is what makes the net swim */
const RIPPLE_GLSL=`
vec4 OUT(vec2 uv,float m){
  float h=fbm4(uv*6.0,vec2(6.0))*0.5+fbm3(uv*14.0+3.1,vec2(14.0))*0.35;
  vec3 c=cell(uv*10.0,vec2(10.0));
  h+=0.18*smoothstep(0.0,0.6,c.x);
  vec2 w=vec2(fbm3(uv*4.0+7.3,vec2(4.0)),fbm3(uv*4.0+1.9,vec2(4.0)));
  vec3 k=cell(uv*6.0+w*1.3,vec2(6.0));
  float net=exp(-(k.y-k.x)*7.0)*(0.65+0.7*smoothstep(0.35,0.9,k.x));
  return vec4(h,clamp(net,0.0,1.0),0.0,1.0);
}`;
let RIPPLE=null;
export function rippleNormals(){
  if(RIPPLE) return RIPPLE;
  const S=LOW_BAKE? 256:512;
  const H=bakeTexture(S,RIPPLE_GLSL+BAKE_MAIN,{uniforms:{uMode:1},float:true});
  spendRandom(1);
  RIPPLE=normalFromHeight(H,S,1.5,0.012);
  return RIPPLE;
}

let SURF=null;
export function caveSurfaces(){
  if(SURF) return SURF;
  const S=LOW_BAKE? 512:1024, SF=LOW_BAKE? 256:512;
  /* relief is in METRES over the tile, so the normals come out at the
     slope the stone actually has */
  const set=(glsl,size,tile,relief)=>{
    const seed=Math.random()*97, body=glsl+BAKE_MAIN;
    const A=bakeTexture(size,body,{seed,uniforms:{uMode:0}});
    const H=bakeTexture(size,body,{seed,uniforms:{uMode:1},float:true});
    return {A, N:normalOf(H,size,tile,relief)};
  };
  const fineN=(glsl,tile,relief)=>
    normalOf(bakeTexture(SF,glsl+BAKE_MAIN,{uniforms:{uMode:1},float:true}),SF,tile,relief);
  const rock=set(ROCK_GLSL,S,4.0,0.80);
  const top=set("#define NO_BEDS\n"+ROCK_GLSL,S,4.0,0.80);
  rock.AY=top.A; rock.NY=top.N;
  const floor=set(FLOOR_GLSL,S,4.0,0.13);
  const drip=set(DRIP_GLSL,S,2.0,0.16);
  const dtop=set("#define TOPS\n"+DRIP_GLSL,S/2,2.0,0.16);
  drip.AY=dtop.A; drip.NY=dtop.N;
  rock.F=fineN(FINE_GLSL,0.9,0.006);
  drip.F=fineN(DFINE_GLSL,0.8,0.005);
  floor.F=fineN(GRIT_GLSL,0.6,0.004);
  spendRandom(9);
  const rockOpts={tile:4.0, ftile:0.9, spec:0x30363a, shin:30,
    dry:0.10, wetDark:0.22, fineK:0.35, aoK:0.8, emissive:0x010101};
  SURF={rock, floor, drip,
    rockMat:surfMat(rock,rockOpts),
    rockInMat:surfMat(rock,Object.assign({},rockOpts,{side:THREE.BackSide})),
    /* the chasm's walls: the same rock, sinking into the cold as it falls */
    pitMat:surfMat(rock,Object.assign({},rockOpts,{fade:[-1.5,-15.0,0.92], deep:0x0a1d24})),
    floorMat:surfMat(floor,{planar:true, tile:4.0, ftile:0.6,
      spec:0x464c50, shin:80, dry:0.0, wetDark:0, fineK:0.4, aoK:0.75}),
    /* vertex colour carries each formation's mineral bands and cavity */
    dripMat:surfMat(drip,{tile:2.0, ftile:0.8, spec:0x1c2124, shin:14, vc:true, nA:1.3, nF:1.6,
      dry:0.12, wetDark:0.2, fineK:0.45, aoK:0.7, emissive:0x020303}),
    curtainMat:surfMat(drip,{tile:2.0, ftile:0.9, spec:0x22282c, shin:22,
      dry:0.3, wetDark:0.15, fineK:0.3, aoK:0.6, emissive:0x020303, side:THREE.DoubleSide}),
  };
  return SURF;
}

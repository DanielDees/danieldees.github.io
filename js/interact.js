/* ---------------- interaction ---------------- */
import { STATE, KEYS, TOUCH, monster } from "./state.js";
import { CELL, worldToCell, isWall } from "./map.js";
import { scene } from "./scene.js";
import { interactables, spawnFuse } from "./props.js";
import { sfxPickup, sfxClunk, sfxDiscPickup, sfxDiscInsert, sfxStrikerTick, sfxDoorRattle } from "./audio.js";
import { ui, renderObjectives, toast } from "./ui.js";
import { escalateMonster } from "./monster.js";
import { CINE, startBreakerCine, startElevatorCine, startTerminalCine } from "./cutscene.js";
import { spiderHearDisc } from "./spider.js";
import { startDeadPC } from "./library.js";
import { igniteClutch } from "./cave.js";

let focusedItem=null;
/* is there something under the crosshair to use? (the touch USE button lights on this) */
export function hasFocus(){ return !!focusedItem; }
/* the prompt names the control you actually have: a key, or the on-screen button */
const useKey=()=> TOUCH.on? "[USE]" : "[E]";
/* the prompt is rewritten every frame; an identical innerHTML write still
   throws the element's layout away, so only a changed string reaches the DOM */
let promptHTML="";
function setPrompt(html){
  if(html!==promptHTML){ promptHTML=html; ui.prompt.innerHTML=html; }
  ui.prompt.classList.add("show");
}
export function tryInteract(){
  if(!STATE.playing||STATE.paused||STATE.dead||CINE.active||!focusedItem) return;
  const it=focusedItem;
  if(it.kind==="bottle"){
    it.taken=true; scene.remove(it.mesh); sfxPickup();
    STATE.bottles++;
    /* the first bottle lights a ~4s fuse instead of waking it instantly —
       updateMonster runs the countdown and fires wakeMonster. Every later
       pickup is an objective step, so the entity escalates. */
    if(STATE.bottles===1){
      if(!monster.active && monster.wakeT<=0) monster.wakeT=4;
    } else escalateMonster();
    if(STATE.bottles>=3 && STATE.objective===0){ STATE.objective=1; spawnFuse(); }
  } else if(it.kind==="fuse"){
    if(STATE.objective<1){sfxClunk();return;}            // not yet — water first
    it.taken=true; scene.remove(it.mesh); sfxPickup();
    STATE.hasFuse=true; STATE.objective=2; escalateMonster();
  } else if(it.kind==="breaker"){
    if(STATE.objective<2){sfxClunk();return;}            // dead panel, no fuse yet
    it.taken=true; STATE.objective=3; escalateMonster();
    /* the cutscene flips STATE.powerOn, the lamp, lever & exit sign itself —
       and sends the entity sprinting for this exact spot */
    startBreakerCine(it);
  } else if(it.kind==="exit"){
    if(STATE.objective<3){sfxClunk();return;}            // call button dead until power's on
    it.taken=true;
    startElevatorCine(it);
  }
  /* ---- THE END ---- */
  else if(it.kind==="disc"){
    it.taken=true; scene.remove(it.mesh); sfxDiscPickup();
    STATE.discsCarried++; STATE.discsFound++;
    if(STATE.libFirstPickup<0) STATE.libFirstPickup=STATE.time;
    /* the sound carries. It ALWAYS carries. */
    spiderHearDisc(it.mesh.position.x,it.mesh.position.z);
  } else if(it.kind==="terminal"){
    if(STATE.discsCarried<=0){ sfxClunk(); return; }     // empty-handed
    const n=STATE.discsCarried;
    for(let i=0;i<Math.min(n,8);i++) sfxDiscInsert(i*0.16);
    STATE.discsDelivered+=n; STATE.discsCarried=0;
    if(STATE.discsDelivered>=STATE.discTotal) startTerminalCine();
  } else if(it.kind==="deadpc"){
    startDeadPC(it);
  } else if(it.kind==="deadElev"){
    sfxClunk();
  } else if(it.kind==="lockedDoor"){
    sfxDoorRattle();
  }
  /* ---- THE NEST ---- */
  else if(it.kind==="corpse"){
    it.taken=true; scene.remove(it.mesh); sfxPickup();
    if(it.journal) scene.remove(it.journal);
    if(it.glowL) it.glowL.intensity=0;          // the ember comes with you (never remove: light count)
    STATE.hasLantern=true; STATE.lanternCharge=0.65; STATE.lanternOn=false;
    toast(TOUCH.on? "You picked up a crank lantern. Tap LIGHT to light it, hold WIND to wind it up."
                  : "You picked up a crank lantern. Press F to light it, hold R to wind it up.",6200);
  } else if(it.kind==="clutch"){
    /* not a press — a commitment. The channel runs in updateInteractHold. */
    if(!STATE.hasLantern) sfxClunk();
  }
  renderObjectives();
}
/* ---- the ignite channel: three seconds, stationary, sparking ---- */
let holdT=0, tickT=0;
export function updateInteractHold(dt){
  const it=focusedItem;
  const valid = STATE.level===2 && it && it.kind==="clutch" && !it.taken &&
    STATE.hasLantern && KEYS["KeyE"] && !CINE.active && !STATE.dead &&
    STATE.grounded && !STATE.moving;
  if(!valid){ holdT=0; return; }
  holdT+=dt; tickT-=dt;
  if(tickT<=0){ tickT=0.38; sfxStrikerTick(1); }
  const pct=Math.min(99,Math.round(holdT/3*100));
  setPrompt(`<b>${useKey()}</b> BURNING — ${pct}%`);
  if(holdT>=3){
    holdT=0;
    igniteClutch(it);
    ui.prompt.classList.remove("show");
  }
}
/* the reach below is a circle and knows nothing of walls: beside the elevator,
   behind its face, the call button counts only if you could step round to it */
function walledOff(g){
  const ox=Math.sin(g.rotation.y), oz=Math.cos(g.rotation.y);
  if((STATE.pos.x-g.position.x)*ox+(STATE.pos.z-g.position.z)*oz>=0) return false;
  const c=worldToCell(STATE.pos.x+ox*CELL,STATE.pos.z+oz*CELL);
  return isWall(c.cx,c.cy);
}
export function updateFocus(){
  focusedItem=null;
  let best=2.7;
  /* plain numbers: this runs every frame over every interactable, and a
     cloned Vector3 apiece was a steady drip of garbage */
  const fx=-Math.sin(STATE.yaw), fz=-Math.cos(STATE.yaw);
  for(const it of interactables){
    if(it.taken&&it.kind!=="exit"&&it.kind!=="terminal"&&it.kind!=="deadElev") continue;
    const p=it.mesh.position, dx=p.x-STATE.pos.x, dz=p.z-STATE.pos.z;
    const dist=Math.hypot(dx,dz);
    if(dist<best && (dist>0? (dx*fx+dz*fz)/dist : 0)>0.45 &&
       !(it.kind==="exit"&&walledOff(it.mesh))){ best=dist; focusedItem=it; }
  }
  if(focusedItem){
    const lbl = typeof focusedItem.label==="function"? focusedItem.label() : focusedItem.label;
    setPrompt(`<b>${useKey()}</b> ${lbl}`);
  } else ui.prompt.classList.remove("show");
}

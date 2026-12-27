/* =====================================================================
   NOCLIP — Escape the Backrooms (v3.0)
   - Three levels now: LEVEL 0 (the backrooms), THE END (the infinite
     library) below the failed elevator, and THE NEST (the cave) below the
     library's stair. STATE.level picks which update path runs; the light
     pool, audio buses, interaction and cutscene systems are shared.
   - Lighting originates from fixtures: a pool of point lights is bound to
     the nearest sources each frame — troffers, hanging strips, or the
     cave's fungus. Flicker is the hunter-radar on every floor.
   - Player: jumping w/ gravity; sprint stamina drains at half rate while
     airborne; crouching slips under the library's tables and through the
     cave's squeezes; the crank lantern is THE NEST's other heartbeat.
   ===================================================================== */
import { STATE, TOUCH, LOOK, monster, spider } from "./state.js";
import { scene, camera, renderer, lights, updateFogCull } from "./scene.js";
import { updatePlayer } from "./player.js";
import { updateMonster } from "./monster.js";
import { updateSpider, updateSpiderCave, debugSpiderToWall, debugSpiderToCeiling, spiderHearDisc, debugSpiderDiscTransit } from "./spider.js";
import { updateLights } from "./lights.js";
import { updateProps, interactables, exitDoor } from "./props.js";
import { updateFocus, updateInteractHold } from "./interact.js";
import { CINE, updateCinematic, startBreakerCine, startElevatorCine,
         startTheEndIntro, startTerminalCine, startDescentEnd, startAscentEnd,
         DEATH, updateDeathCam } from "./cutscene.js";
import { W, H, CELL, grid, cellToWorld } from "./map.js";
import { updateLibrary, LIB, grid2, revealHole } from "./library.js";
import { updateCave, CAVE, grid3 } from "./cave.js";
import { updateCaveVis, caveVisStats } from "./cavevis.js";
import { updateHatchlings, HATCH } from "./hatchling.js";
import { updateLantern, LANT } from "./lantern.js";
import { updateViewmodel, renderViewmodel } from "./viewmodel.js";
import { drawShockBend, debugShock } from "./shockbend.js";
import { enterTheEnd, enterTheNest, debugSkipToTheEnd, debugWarpToTerminal, debugWarpToNest,
         respawn, die, win, prewarmLevel0 } from "./lifecycle.js";
import { ui, renderObjectives } from "./ui.js";
import "./input.js";
import { updateTouch } from "./touch.js";
import { sealTextures, textureStats } from "./textures.js";

/* every module has evaluated by the time this body runs: from here on a
   generated map is painted where it is made (see makeCanvas) */
sealTextures();

/* ---------------- main loop ---------------- */
let last=performance.now(), uiTick=0;
function loop(now){
  requestAnimationFrame(loop);
  const dt=Math.min((now-last)/1000,0.05); last=now;
  /* the HUD fades out (CSS, ~1s) whenever a cinematic owns the camera — and
     dying is one: nothing should be floating over your own corpse */
  ui.hud.classList.toggle("cine",CINE.active||STATE.dead||STATE.won);
  /* the death camera runs outside the play gate on purpose: the world is
     frozen exactly as it was when it caught you, and only the view moves */
  if(STATE.dead&&DEATH.active) updateDeathCam(dt);
  updateTouch();                                // the on-screen controls follow the game's state
  if(STATE.playing&&!STATE.paused&&!STATE.dead&&!STATE.won){
    STATE.time+=dt;
    if(CINE.active){
      /* a cinematic owns the camera; the breaker scene keeps the entity AI
         alive (it's sprinting for the panel), the others script their cast */
      updateCinematic(dt);
      if(CINE.kind==="breaker") updateMonster(dt);
    } else {
      updatePlayer(dt);
      if(STATE.level===2){ updateSpiderCave(dt); updateHatchlings(dt); }
      else if(STATE.level===1) updateSpider(dt);
      else updateMonster(dt);
      updateFocus();
      if(STATE.level===2) updateInteractHold(dt);
      /* THE END's stairs are real and yours to walk — the dark only takes
         over a couple of turns down, once the fog has already won */
      if(STATE.level===1&&STATE.holeOpen&&STATE.y<-8.5) startDescentEnd();
      /* …and THE NEST's chimney is the same climb in the other direction */
      if(STATE.level===2&&CAVE.fissure&&CAVE.fissure.open&&STATE.y>9) startAscentEnd();
    }
    if(STATE.level===1) updateLibrary(dt);        // light drop, blackouts, old machines
    else if(STATE.level===2) updateCave(dt);      // frenzy clock, fires, fungus, drips
    updateLantern(dt);                            // no-op outside THE NEST
    updateViewmodel(dt,LANT.flick,CINE.active);
    updateLights(dt,now/1000);
    updateProps(now/1000);
    uiTick-=dt;
    if(uiTick<=0){ renderObjectives(); uiTick=1; }
  }
  /* neither of these is game logic: they run on every frame that is drawn,
     paused or dying included, because the eye can move in any of them */
  updateFogCull();                              // level 0: past the fog (scene.js)
  if(STATE.level===2) updateCaveVis();          // THE NEST: behind the rock (cavevis.js)
  renderer.render(scene,camera);
  drawShockBend();                              // level 0: the red ring's front, bending what it crosses
  renderViewmodel();                            // the lantern in your hand, over the world
}
requestAnimationFrame(loop);
/* once the start screen has painted, build and warm level 0 behind it */
setTimeout(prewarmLevel0,120);

/* console/debug handle (also used by automated smoke tests) */
window.NOCLIP_DEBUG={STATE, TOUCH, LOOK, monster, spider, CINE, scene, camera, renderer,
  startBreakerCine, startElevatorCine, startTheEndIntro, startTerminalCine,
  startDescentEnd, startAscentEnd, revealHole, debugShock,
  enterTheEnd, enterTheNest, debugSkipToTheEnd, debugWarpToTerminal, debugWarpToNest, respawn,
  die, win, DEATH,                              // the death/win cards, for smoke tests
  debugSpiderToWall, debugSpiderToCeiling, spiderHearDisc, debugSpiderDiscTransit,
  W, H, CELL, cellToWorld, textureStats, updateFogCull, updateCaveVis, caveVisStats,
  get interactables(){ return interactables; },
  get exitDoor(){ return exitDoor; },
  get grid(){ return grid; },                   // level 0's, for parity with grid2/grid3
  get LIB(){ return LIB; },
  get grid2(){ return grid2; },
  get CAVE(){ return CAVE; },
  get grid3(){ return grid3; },
  get HATCH(){ return HATCH; },
  get LANT(){ return LANT; },
  get lights(){ return lights; }};

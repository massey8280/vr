import * as THREE from 'three';
import { Physics, FIXED_DT } from './engine/physics.js';
import { XRInput, DesktopInput } from './engine/input.js';
import { GrabSystem, PokeSystem } from './engine/grab.js';
import { InputModels } from './engine/xr-visuals.js';
import { Sfx } from './engine/audio.js';
import { buildWorld } from './game/world.js';
import { PAL, loadFonts } from './engine/toy.js';
import { Game } from './game/game.js';
import { PerfOverlay } from './engine/perf.js';

// Boards and labels are canvases drawn with the vendored display font: have it
// ready before anything is drawn (resolves either way, see loadFonts()).
await loadFonts();

const params = new URLSearchParams(location.search);
const TEST_MODE = params.has('test');
const SHOW_STATS = params.has('stats');
const TARGET_FPS = 72;

// ---------- Renderer / scene ----------
// antialias: in XR three renders into a 4x multisampled target that the Quest
// resolves on-tile (WEBGL_multisampled_render_to_texture), which is close to free
// and much cheaper than raising the resolution. alpha is needed for passthrough.
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
// Desktop: with MSAA, more than 1.5x pixel ratio costs a lot of fill for little gain.
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// The shadow map is re-rendered only when something moved (see renderFrame()).
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
// The palette is authored for direct output: no tone mapping (and none of its
// per-fragment cost). Baked (unlit) and live-lit surfaces then match exactly.
renderer.toneMapping = THREE.NoToneMapping;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
// Native per-eye resolution (Quest Pro: ~1800x1920). Fixed foveation at the
// maximum lowers the resolution only at the lens edges, where it is blurry anyway.
renderer.xr.setFramebufferScaleFactor(1.0);
renderer.xr.setFoveation(1.0);
renderer.xr.addEventListener('sessionstart', () => {
  const session = renderer.xr.getSession();
  // 72 Hz is the frame budget this game is built for (13.9 ms). The Quest browser
  // starts WebXR sessions at 90 Hz when it can, so ask for 72 explicitly: a steady
  // 72 is far smoother than a 90 that sometimes misses.
  try {
    const rates = session && session.supportedFrameRates;
    if (rates && session.updateTargetFrameRate && Array.from(rates).includes(TARGET_FPS) && session.frameRate !== TARGET_FPS) {
      session.updateTargetFrameRate(TARGET_FPS).catch(() => {});
    }
  } catch (e) { /* optional feature */ }
  physics.requestShadowUpdate();
});
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
// The room is a closed box, so the clear colour only shows through the round
// window's far edges: sky blue. No fog, no environment map (see STYLE.md).
const background = new THREE.Color(PAL.skyLow);
scene.background = background;

// The rig holds the camera and the tracked controllers; moving/rotating the rig is locomotion.
const rig = new THREE.Group();
scene.add(rig);
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.02, 50);
camera.position.set(0, 1.6, 0.35);
rig.add(camera);

// ---------- Systems ----------
const physics = new Physics();
const world = buildWorld(scene, physics);
const sfx = new Sfx();
const grab = new GrabSystem(physics, scene);
const poke = new PokeSystem(physics, grab);
const xrInput = new XRInput(renderer, rig);
for (const v of xrInput.worldVisuals) scene.add(v);
const desktop = new DesktopInput(camera, renderer.domElement);
const game = new Game({ scene, physics, grab, sfx });
if (TEST_MODE) game.autoAdvance = false;
poke.setManipulators(xrInput.manipulators);
// The pointing ray presses the console buttons and the level buttons alike.
game.rayui.buttonSources = [game.ui, game.props];
// Controller models compile their shaders off the render path before they are shown.
InputModels.prepare = (object) => (renderer.compileAsync ? renderer.compileAsync(object, camera, scene) : null);

// Held objects are drawn at their live physics pose (no interpolation lag behind the hand).
grab.on('grab', (body) => { sfx.grab(); physics.setInterpolated(body, false); });
grab.on('release', (body) => { sfx.release(); physics.setInterpolated(body, true); });
grab.on('drop', (body) => physics.setInterpolated(body, true));

const startLevel = Math.min(Number(params.get('level') || 0), game.levels.length - 1);
if (params.has('level') || TEST_MODE) game.load(Number.isFinite(startLevel) ? startLevel : 0); else game.showMenu();

// ---------- Locomotion (controllers) ----------
const loco = { snapReady: { left: true, right: true } };
// Face buttons act only when held: a brush of the thumb must not wipe the level.
const HOLD_TO_CONFIRM = 0.7; // seconds
const faceHold = { left: { a: 0, b: 0 }, right: { a: 0, b: 0 }, none: { a: 0, b: 0 } };
const _rigPrev = new THREE.Vector3(), _held = new THREE.Vector3(), _heldQ = new THREE.Quaternion(), _turnQ = new THREE.Quaternion();
const _head = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _fwd = new THREE.Vector3(), _right = new THREE.Vector3();
function clampRig() {
  rig.position.x = THREE.MathUtils.clamp(rig.position.x, -4, 4);
  rig.position.z = THREE.MathUtils.clamp(rig.position.z, -4, 4);
}
/** Returns true once, when a face button has been held long enough (never while something is in a hand). */
function heldLongEnough(m, key, dt, notice) {
  const h = faceHold[m.side] || faceHold.none;
  if (!m.buttons[key] || grab.holds.size > 0 || game.mode === 'menu') { h[key] = 0; return false; }
  if (h[key] < 0) return false; // already fired: wait for the button to come up
  if (h[key] === 0) { m.pulse(0.25, 20); if (game.mode === 'level') game.flashNotice(notice); }
  h[key] += dt;
  if (h[key] < HOLD_TO_CONFIRM) return false;
  h[key] = -1;
  m.pulse(0.8, 60);
  return true;
}
function locomotion(dt) {
  let moved = false;
  const manips = xrInput.manipulators;
  for (let i = 0; i < manips.length; i++) {
    const m = manips[i];
    if (!m.active || m.tracked === false || m.mode !== 'controller') continue;
    const sx = m.stick.x, sy = m.stick.y;
    if (m.side === 'right') {
      // Snap turn around the user's head position.
      if (Math.abs(sx) > 0.7 && loco.snapReady.right) {
        loco.snapReady.right = false;
        const angle = -Math.sign(sx) * Math.PI / 6;
        // `camera` is the rig child that three updates from the XR head pose, so its
        // world position includes the rig transform (the XR ArrayCamera does not).
        camera.getWorldPosition(_head);
        rig.position.sub(_head).applyAxisAngle(_up, angle).add(_head);
        rig.rotation.y += angle;
        clampRig();
        // Carry held objects around with the turn instead of dragging them through things.
        _turnQ.setFromAxisAngle(_up, angle);
        for (const hold of grab.holds.values()) {
          const b = hold.body;
          _held.set(b.position.x, b.position.y, b.position.z).sub(_head).applyAxisAngle(_up, angle).add(_head);
          b.position.set(_held.x, _held.y, _held.z);
          _heldQ.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w).premultiply(_turnQ);
          b.quaternion.set(_heldQ.x, _heldQ.y, _heldQ.z, _heldQ.w);
          b.velocity.set(0, 0, 0);
          b.angularVelocity.set(0, 0, 0);
          if (hold.pull < 1) {
            hold.startPos.sub(_head).applyAxisAngle(_up, angle).add(_head);
            hold.startQuat.premultiply(_turnQ);
          }
          physics.snap(b);
        }
        // Hands jump in world space: don't let the jump count as hand velocity.
        for (const mm of xrInput.manipulators) { mm.history.length = 0; mm.velocity.set(0, 0, 0); mm.angularVelocity.set(0, 0, 0); }
        poke.teleportAll();
      } else if (Math.abs(sx) < 0.3) loco.snapReady.right = true;
    } else if (m.side === 'left') {
      if (Math.hypot(sx, sy) > 0.15) {
        const fwd = camera.getWorldDirection(_fwd);
        fwd.y = 0;
        if (fwd.lengthSq() < 1e-6) continue;
        fwd.normalize();
        _right.set(-fwd.z, 0, fwd.x);
        _rigPrev.copy(rig.position);
        rig.position.addScaledVector(fwd, -sy * 1.4 * dt).addScaledVector(_right, sx * 1.4 * dt);
        clampRig();
        if (dt > 0) xrInput.rigVelocity.subVectors(rig.position, _rigPrev).divideScalar(dt);
        moved = true;
      }
    }
    if (heldLongEnough(m, 'a', dt, 'Tieni premuto A / X per ricominciare')) game.reset();
    if (heldLongEnough(m, 'b', dt, 'Tieni premuto B / Y per il prossimo esperimento')) game.next();
  }
  if (!moved) xrInput.rigVelocity.set(0, 0, 0);
}

// ---------- XR session buttons ----------
const overlay = document.getElementById('overlay');
const statusEl = document.getElementById('status');
const btnVR = document.getElementById('btn-vr');
const btnAR = document.getElementById('btn-ar');
const btnDesktop = document.getElementById('btn-desktop');
const hud = document.getElementById('hud');
const crosshair = document.getElementById('crosshair');
let currentSession = null;
let mixedReality = false;

async function checkSupport() {
  if (!('xr' in navigator)) {
    statusEl.textContent = 'WebXR non disponibile in questo browser: apri la pagina dal browser del Meta Quest (serve HTTPS). Puoi comunque provare su desktop.';
    return;
  }
  try {
    const [vr, ar] = await Promise.all([
      navigator.xr.isSessionSupported('immersive-vr').catch(() => false),
      navigator.xr.isSessionSupported('immersive-ar').catch(() => false),
    ]);
    btnVR.disabled = !vr;
    btnAR.disabled = !ar;
    statusEl.textContent = vr ? 'Pronto! Indossa il visore e premi “Entra in VR”.' : 'Visore VR non rilevato. Puoi provare su desktop.';
  } catch (e) {
    statusEl.textContent = 'Errore WebXR: ' + e.message;
  }
}

async function startSession(mode) {
  sfx.unlock();
  const init = {
    requiredFeatures: ['local-floor'],
    optionalFeatures: ['hand-tracking', 'bounded-floor', 'layers'],
  };
  try {
    const session = await navigator.xr.requestSession(mode, init);
    mixedReality = mode === 'immersive-ar';
    world.setMixedReality(mixedReality);
    scene.background = mixedReality ? null : background;
    session.addEventListener('end', onSessionEnd);
    await renderer.xr.setSession(session);
    currentSession = session;
    desktop.enabled = false;
    grab.setHover(desktop.manip, null);
    overlay.classList.add('hidden');
    hud.classList.add('hidden');
    crosshair.classList.add('hidden');
    rig.position.set(0, 0, 0);
    rig.rotation.set(0, 0, 0);
    camera.position.set(0, 0, 0);
    camera.rotation.set(0, 0, 0);
  } catch (e) {
    statusEl.textContent = 'Impossibile avviare la sessione: ' + e.message;
  }
}

function onSessionEnd() {
  game.rayui.hideDots();
  xrInput.hidePointers();
  currentSession = null;
  // Drop anything still held by XR hands so it doesn't hang in mid-air.
  for (const m of xrInput.manipulators) {
    if (m.held) grab.release(m, false);
    grab.setHover(m, null);
    m.pokeBlock = null;
    m.history.length = 0;
    m.velocity.set(0, 0, 0);
    m.angularVelocity.set(0, 0, 0);
  }
  rig.position.set(0, 0, 0);
  rig.rotation.set(0, 0, 0);
  camera.rotation.set(0, 0, 0);
  mixedReality = false;
  world.setMixedReality(false);
  scene.background = background;
  overlay.classList.remove('hidden');
  camera.position.set(0, 1.6, 0.35);
  physics.requestShadowUpdate();
}

btnVR.addEventListener('click', () => startSession('immersive-vr'));
btnAR.addEventListener('click', () => startSession('immersive-ar'));
btnDesktop.addEventListener('click', () => {
  sfx.unlock();
  desktop.enabled = true;
  overlay.classList.add('hidden');
  hud.classList.remove('hidden');
  crosshair.classList.remove('hidden');
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && desktop.enabled) {
    desktop.enabled = false;
    overlay.classList.remove('hidden');
    hud.classList.add('hidden');
    crosshair.classList.add('hidden');
  }
});
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
if (TEST_MODE) overlay.classList.add('hidden');

// ---------- Main loop ----------
const timer = new THREE.Timer();
let time = 0;
const _clickRay = { origin: new THREE.Vector3(), direction: new THREE.Vector3(), consumed: false };
const desktopManips = [desktop.manip];

// Optional perf readout (?stats), floating left of the info panel.
let perf = null;
if (SHOW_STATS) {
  perf = new PerfOverlay(renderer);
  perf.mesh.position.set(-0.78, 1.6, -1.22);
  perf.mesh.rotation.set(-0.1, 0.45, 0);
  scene.add(perf.mesh);
}

// Where the JS time of a frame goes (milliseconds): sums and worst cases since the
// last reset(). Read by tests/xr/perf-probe.mjs; six clock reads per frame.
const frameStats = {
  now: () => performance.now(), // replaceable: the test harness runs the page on a virtual clock
  frames: 0, steps: 0,
  input: 0, game: 0, grab: 0, physics: 0, render: 0, total: 0,
  maxInput: 0, maxGame: 0, maxGrab: 0, maxPhysics: 0, maxRender: 0, maxTotal: 0,
  calls: 0, triangles: 0, maxCalls: 0, maxTriangles: 0,
  add(input, gameMs, grabMs, physicsMs, renderMs, steps) {
    const total = input + gameMs + grabMs + physicsMs + renderMs;
    this.frames++; this.steps += steps || 0;
    this.input += input; this.game += gameMs; this.grab += grabMs; this.physics += physicsMs; this.render += renderMs; this.total += total;
    if (input > this.maxInput) this.maxInput = input;
    if (gameMs > this.maxGame) this.maxGame = gameMs;
    if (grabMs > this.maxGrab) this.maxGrab = grabMs;
    if (physicsMs > this.maxPhysics) this.maxPhysics = physicsMs;
    if (renderMs > this.maxRender) this.maxRender = renderMs;
    if (total > this.maxTotal) this.maxTotal = total;
    // renderer.info is reset by each render() call: in XR one call draws both eyes (plus the shadow pass, when it ran).
    const r = renderer.info.render;
    this.calls += r.calls; this.triangles += r.triangles;
    if (r.calls > this.maxCalls) this.maxCalls = r.calls;
    if (r.triangles > this.maxTriangles) this.maxTriangles = r.triangles;
  },
  reset() {
    for (const k in this) if (typeof this[k] === 'number') this[k] = 0;
  },
};

function frame(timestamp) {
  const t0 = frameStats.now();
  timer.update(timestamp);
  let dt = Math.min(timer.getDelta(), 0.05);
  const inXR = renderer.xr.isPresenting;
  if (inXR) {
    // XR frame timestamps jitter by a millisecond or so; when the frame is on time,
    // advance by exactly one display period so physics/interpolation stay regular.
    const session = renderer.xr.getSession();
    const fr = session && session.frameRate;
    if (fr) {
      const ideal = 1 / fr;
      if (Math.abs(dt - ideal) < ideal * 0.25) dt = ideal;
    }
  }
  time += dt;

  let manips;
  let clickRay = null;
  if (inXR) {
    // Move the rig first so this frame's hand poses already include it.
    locomotion(dt);
    xrInput.update(time);
    manips = xrInput.manipulators;
  } else {
    desktop.update(dt, time);
    manips = desktopManips;
    if (desktop.enabled && desktop.consumeClick()) {
      _clickRay.origin.copy(desktop.manip.rayOrigin);
      _clickRay.direction.copy(desktop.manip.rayDirection);
      _clickRay.consumed = false;
      clickRay = _clickRay;
    }
    if (desktop.consumeReset()) game.reset();
  }

  const t1 = frameStats.now();
  // Overlay showing (not in XR, desktop not active): freeze level timers and hints.
  game.update(dt, manips, clickRay, !inXR && !desktop.enabled && !TEST_MODE);
  if (clickRay && clickRay.consumed) desktop.manip.grabStarted = false;
  const t2 = frameStats.now();
  grab.update(manips, dt);
  const t3 = frameStats.now();
  const steps = physics.update(dt);
  // Things that follow physics objects or this frame's hover state.
  grab.syncVisuals();
  if (inXR) xrInput.updatePointers();
  const t4 = frameStats.now();
  renderFrame(dt);
  const t5 = frameStats.now();
  frameStats.add(t1 - t0, t2 - t1, t3 - t2, t4 - t3, t5 - t4, steps);
  if (perf) perf.update(dt, t4 - t3, t5 - t4, steps);
}

// The shadow map is re-rendered only when something that casts a shadow moved,
// and then at most every second frame (a shadow 14 ms late is invisible; a
// second scene pass every frame while carrying something is not free).
// Safety net for casters that move outside the physics links (button caps,
// level animations): refresh at least once a second.
const SHADOW_REFRESH = 1.0;
const SHADOW_MIN_FRAMES = 2;
let shadowAge = 0;
let shadowFrames = SHADOW_MIN_FRAMES;
function renderFrame(dt = 0) {
  shadowAge += dt;
  shadowFrames++;
  if (shadowFrames >= SHADOW_MIN_FRAMES && (physics.consumeShadowUpdate() || shadowAge >= SHADOW_REFRESH)) {
    renderer.shadowMap.needsUpdate = true;
    shadowAge = 0;
    shadowFrames = 0;
  }
  renderer.render(scene, camera);
}

// Compile every shader up front (including objects that start hidden: confetti,
// hand joints, MR shadow catcher) and upload textures with one off-screen frame,
// so neither the first frame nor the first appearance of something hitches.
// The VR / MR buttons are enabled only once this is done.
function revealHidden() {
  const hidden = [];
  scene.traverse(o => { if ((o.isMesh || o.isPoints || o.isLine) && !o.visible) { hidden.push(o); o.visible = true; } });
  const instanced = [];
  for (const m of xrInput.worldVisuals) if (m.isInstancedMesh && m.count === 0) { instanced.push(m); m.count = 1; }
  return () => {
    for (const o of hidden) o.visible = false;
    for (const m of instanced) m.count = 0;
  };
}
async function warmUp() {
  const restore = revealHidden();
  try {
    // compileAsync only helps with KHR_parallel_shader_compile (the Quest browser has it).
    const parallel = renderer.extensions && renderer.extensions.has('KHR_parallel_shader_compile');
    if (TEST_MODE || !parallel || !renderer.compileAsync) renderer.compile(scene, camera);
    else await renderer.compileAsync(scene, camera);
  } catch (e) { /* best effort */ }
  restore();
}

// The hand models are fetched and parked (hidden) in the scene before the warm-up,
// so their geometry, skeleton and shader are ready long before the first time the
// controllers are put down. A slow or failed download never blocks the game.
const handsLoaded = InputModels.preload().then((park) => { if (park && !park.parent) scene.add(park); }).catch(() => {});
const handsOrTimeout = Promise.race([handsLoaded, new Promise((resolve) => setTimeout(resolve, 4000))]);

if (TEST_MODE) {
  warmUp();
  checkSupport();
} else {
  btnDesktop.disabled = true;
  statusEl.textContent = 'Caricamento del laboratorio…';
  handsOrTimeout.then(warmUp).then(() => {
    renderFrame(); // uploads textures / geometry before the first visible frame
    btnDesktop.disabled = false;
    checkSupport();
    renderer.setAnimationLoop(frame);
  });
}

// ---------- Test harness (used by automated tests) ----------
window.__game = {
  game, physics, grab, poke, xrInput, rig, scene, world, frameStats, THREE, camera, desktop, renderer,
  levels: game.levels,
  load: (i) => game.load(i),
  /** Run the simulation headlessly for `seconds` (no input). */
  simulate(seconds) {
    const steps = Math.round(seconds / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      physics.stepOnce();
      if (i % 2 === 0) {
        physics.syncAll();
        grab.update([], FIXED_DT * 2);
        game.update(FIXED_DT * 2, [], null);
      }
    }
    physics.syncAll();
    return game.lastCheck;
  },
  render() {
    camera.position.set(0, 1.55, 0.45);
    camera.lookAt(0, 0.85, -0.75);
    renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
  },
  /** One render as the main loop does it (shadow map only when needed). */
  renderFrame(dt = 1 / 90) {
    camera.position.set(0, 1.55, 0.45);
    camera.lookAt(0, 0.85, -0.75);
    renderFrame(dt);
  },
  state() {
    return { index: game.index, completed: game.completed, check: game.lastCheck, unlocked: game.progress.unlocked };
  },
  /** Helpers handed to level solve() functions. */
  tools: {
    place(entry, pos, rot) {
      const b = entry.body;
      b.position.set(pos[0], pos[1], pos[2]);
      if (rot) {
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0] || 0, rot[1] || 0, rot[2] || 0));
        b.quaternion.set(q.x, q.y, q.z, q.w);
      }
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      b.wakeUp();
      physics.syncAll();
    },
    launch(entry, pos, vel) {
      const b = entry.body;
      b.position.set(pos[0], pos[1], pos[2]);
      b.velocity.set(vel[0], vel[1], vel[2]);
      b.angularVelocity.set(0, 0, 0);
      b.wakeUp();
      physics.snap(b);
    },
    press(btn) { btn.press(); },
    wait(seconds) { return window.__game.simulate(seconds); },
  },
  /** Run a level's own solve() and report whether the level completes. */
  async autoSolve(i, extraSeconds = 6) {
    const logic = game.load(i);
    if (!logic.solve) return { ok: false, reason: 'no solve()' };
    await logic.solve(window.__game.tools, logic);
    window.__game.simulate(extraSeconds);
    return { ok: game.completed, check: game.lastCheck };
  },
};

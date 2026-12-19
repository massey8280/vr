import * as THREE from 'three';
import { Physics, FIXED_DT } from './engine/physics.js';
import { XRInput, DesktopInput } from './engine/input.js';
import { GrabSystem, PokeSystem } from './engine/grab.js';
import { Sfx } from './engine/audio.js';
import { buildWorld } from './game/world.js';
import { Game } from './game/game.js';

const params = new URLSearchParams(location.search);
const TEST_MODE = params.has('test');

// ---------- Renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(0.5);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const background = new THREE.Color(0x151a23);
scene.background = background;
scene.fog = new THREE.Fog(0x151a23, 6, 14);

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
const poke = new PokeSystem(physics);
const xrInput = new XRInput(renderer, rig);
for (const v of xrInput.worldVisuals) scene.add(v);
const desktop = new DesktopInput(camera, renderer.domElement);
const game = new Game({ scene, physics, grab, sfx });
if (TEST_MODE) game.autoAdvance = false;
poke.setManipulators(xrInput.manipulators);

grab.on('grab', () => sfx.grab());
grab.on('release', () => sfx.release());

const startLevel = Math.min(Number(params.get('level') || 0), game.levels.length - 1);
game.load(Number.isFinite(startLevel) ? startLevel : 0);

// ---------- Locomotion (controllers) ----------
const loco = { snapReady: { left: true, right: true } };
function locomotion(dt) {
  for (const m of xrInput.manipulators) {
    if (!m.active || m.mode !== 'controller') continue;
    const sx = m.stick.x, sy = m.stick.y;
    if (m.side === 'right') {
      // Snap turn around the user's head position.
      if (Math.abs(sx) > 0.7 && loco.snapReady.right) {
        loco.snapReady.right = false;
        const angle = -Math.sign(sx) * Math.PI / 6;
        const head = new THREE.Vector3();
        renderer.xr.getCamera().getWorldPosition(head);
        rig.position.sub(head).applyAxisAngle(new THREE.Vector3(0, 1, 0), angle).add(head);
        rig.rotation.y += angle;
      } else if (Math.abs(sx) < 0.3) loco.snapReady.right = true;
    } else if (m.side === 'left') {
      if (Math.hypot(sx, sy) > 0.15) {
        const xrCam = renderer.xr.getCamera();
        const fwd = new THREE.Vector3();
        xrCam.getWorldDirection(fwd);
        fwd.y = 0; fwd.normalize();
        const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
        const move = fwd.multiplyScalar(-sy).add(right.multiplyScalar(sx)).multiplyScalar(1.4 * dt);
        rig.position.add(move);
        rig.position.x = THREE.MathUtils.clamp(rig.position.x, -4, 4);
        rig.position.z = THREE.MathUtils.clamp(rig.position.z, -4, 4);
      }
    }
    if (m.buttons.aStarted) game.reset();
    if (m.buttons.bStarted) game.next();
  }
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
    scene.fog.far = mixedReality ? 1000 : 14;
    session.addEventListener('end', onSessionEnd);
    await renderer.xr.setSession(session);
    currentSession = session;
    desktop.enabled = false;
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
  currentSession = null;
  mixedReality = false;
  world.setMixedReality(false);
  scene.background = background;
  scene.fog.far = 14;
  overlay.classList.remove('hidden');
  camera.position.set(0, 1.6, 0.35);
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
checkSupport();
if (TEST_MODE) overlay.classList.add('hidden');

// ---------- Main loop ----------
const timer = new THREE.Timer();
let time = 0;

function frame(timestamp) {
  timer.update(timestamp);
  const dt = Math.min(timer.getDelta(), 0.05);
  time += dt;
  const inXR = renderer.xr.isPresenting;

  let manips;
  let clickRay = null;
  if (inXR) {
    xrInput.update(time);
    locomotion(dt);
    manips = xrInput.manipulators;
  } else {
    desktop.update(dt, time);
    manips = [desktop.manip];
    if (desktop.enabled && desktop.consumeClick()) {
      clickRay = { origin: desktop.manip.rayOrigin.clone(), direction: desktop.manip.rayDirection.clone() };
    }
    if (desktop.consumeReset()) game.reset();
  }

  game.update(dt, manips, clickRay);
  if (clickRay && clickRay.consumed) desktop.manip.grabStarted = false;
  grab.update(manips, dt);
  physics.update(dt);
  updateRayVisuals();
  renderer.render(scene, camera);
}

function updateRayVisuals() {
  for (const slot of xrInput.slots) {
    const m = slot.manip;
    const { rayLine, rayDot } = slot.visuals;
    const show = renderer.xr.isPresenting && m.active && m.rayValid && !m.held;
    const distantHover = show && m.hovered && grab.findCandidate && m.hovered;
    rayLine.visible = !!show && (m.mode === 'controller' || !!distantHover);
    rayDot.visible = false;
    if (distantHover) {
      const mesh = m.hovered.userData.mesh;
      if (mesh) {
        rayDot.position.copy(mesh.position);
        rayDot.visible = m.position.distanceTo(mesh.position) > 0.2;
      }
    }
  }
}

if (!TEST_MODE) renderer.setAnimationLoop(frame);

// ---------- Test harness (used by automated tests) ----------
window.__game = {
  game, physics, grab, THREE,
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
    renderer.render(scene, camera);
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

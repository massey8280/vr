// End-to-end XR tests on an emulated Meta Quest Pro (see harness.mjs).
//
//   node tests/xr/xr-tests.mjs                 run everything
//   node tests/xr/xr-tests.mjs grab throw      only tests whose id contains a word
//   node tests/xr/xr-tests.mjs --list          list test ids
//   node tests/xr/xr-tests.mjs --render        draw every frame (10x slower, same results)
//
// Left-eye screenshots go to $XR_SHOT_DIR (default tests/xr/shots/), together
// with results.json (every check, measurement and note, for reports).
//
// A test FAILS when any of its checks fails. Checks describe what a player with
// a headset must be able to do or see; a failing check is a defect in the game
// (or a deliberate design choice that hurts the player), not in the harness.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, quatFromEuler, lookRotation, v, worldToXr, xrToWorld } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = process.env.XR_SHOT_DIR || path.join(HERE, 'shots');
const ARGS = process.argv.slice(2);
const RENDER = ARGS.includes('--render');
const LIST = ARGS.includes('--list');
const FILTER = ARGS.filter((a) => !a.startsWith('--'));

// ---------------------------------------------------------------- player model
const HEAD = [0, 1.6, 0];            // standing player, eyes at 1.6 m, at the spawn point
const SHOULDER_DROP = 0.22;          // shoulders below the eyes
const SHOULDER_HALF = 0.18;          // half shoulder width
const ARM_REACH = 0.68;              // comfortable reach from the shoulder to the grip (no leaning)
const REST = {
  left: { pos: [-0.2, 1.05, -0.25], quat: quatFromEuler(-0.3, 0, 0) },
  right: { pos: [0.2, 1.05, -0.25], quat: quatFromEuler(-0.3, 0, 0) },
};
const REACH_Q = quatFromEuler(-0.8, 0, 0);   // controller pitched down, reaching onto the bench
const HAND_Q = quatFromEuler(-0.9, 0, 0);    // hand reaching down onto the bench
const shoulder = (side) => [side === 'left' ? -SHOULDER_HALF : SHOULDER_HALF, HEAD[1] - SHOULDER_DROP, 0];

// ---------------------------------------------------------------- tiny test framework
const tests = [];
function test(id, title, fn) { tests.push({ id, title, fn }); }

class Ctx {
  constructor(id) { this.id = id; this.checks = []; this.notes = []; this.shots = []; this.data = {}; }
  /** Soft assertion: records the result and carries on. */
  check(label, ok, detail = '') { this.checks.push({ label, ok: !!ok, detail: String(detail) }); return !!ok; }
  note(text) { this.notes.push(text); }
  async shot(xr, name, opts) {
    const file = path.join(SHOT_DIR, `${this.id}-${name}.png`);
    await xr.eyeShot(file, opts);
    this.shots.push(file);
    return file;
  }
}
const f3 = (a) => (Array.isArray(a) ? '[' + a.map((x) => x.toFixed(3)).join(', ') + ']' : Number(a).toFixed(3));
const cm = (m) => (m * 100).toFixed(1) + ' cm';

// ---------------------------------------------------------------- shared steps
async function start(opts = {}) {
  const xr = await launch({ render: RENDER, ...opts });
  await xr.enterVR(opts.vr);
  await xr.setHead(HEAD, quatFromEuler(-0.2, 0, 0));
  await restControllers(xr);
  return xr;
}
async function restControllers(xr) {
  await xr.setController('left', REST.left);
  await xr.setController('right', REST.right);
  await xr.frames(4);
}
async function restHands(xr, pose = 'default') {
  await xr.setHand('left', { pos: [-0.2, 1.1, -0.25], quat: HAND_Q, pose, pinch: 0 });
  await xr.setHand('right', { pos: [0.2, 1.1, -0.25], quat: HAND_Q, pose, pinch: 0 });
  await xr.frames(8);
}
/** Turn the head (kept at its XR-space position) toward a WORLD point. */
async function look(xr, target) {
  const r = await xr.rig();
  const h = await xr.getHead();
  await xr.setHead(h.pos, lookRotation(h.pos, worldToXr(r, target)));
  await xr.frames(2);
}
async function press(xr, side, id, hold = 3) {
  await xr.setButton(side, id, 1);
  await xr.frames(hold);
  await xr.setButton(side, id, 0);
  await xr.frames(3);
}
async function waitFor(xr, pred, maxFrames = 216, step = 6) {
  for (let n = 0; n < maxFrames; n += step) {
    const s = await xr.state();
    if (pred(s)) return s;
    await xr.frames(step);
  }
  const s = await xr.state();
  return pred(s) ? s : null;
}
const sideManip = (s, side) => s.manips.find((m) => m.side === side);
async function pinchRamp(xr, side, from, to, n = 8, each = null) {
  for (let i = 1; i <= n; i++) {
    const p = from + ((to - from) * i) / n;
    await xr.setHand(side, { pinch: p });
    await xr.frames(1);
    if (each && (await each(p)) === true) return p;
  }
  return to;
}
/** Per-frame recorder (runs after the game's frame): hand grab point, object mesh, physics steps. */
async function startRecorder(xr, side, objIndex = 0) {
  await xr.evaluate(([sd, oi]) => {
    const G = window.__game, H = window.__xrh;
    const rec = H.rec = { rows: [], on: true };
    const session = window.xrd.activeSession;
    const raf = session.__rawRAF;
    const tick = () => {
      if (!rec.on) return;
      const m = [...G.game.rayui.dots.keys()].find((x) => x.side === sd);
      const e = G.game.props.dynamics[oi];
      if (m && e) {
        rec.rows.push({
          t: H.clock.t, steps: G.physics.lastSteps,
          hand: [m.position.x, m.position.y, m.position.z],
          mesh: [e.mesh.position.x, e.mesh.position.y, e.mesh.position.z],
          body: [e.body.position.x, e.body.position.y, e.body.position.z],
          held: G.grab.isHeld(e.body),
        });
      }
      raf(tick);
    };
    raf(tick);
  }, [side, objIndex]);
}
async function stopRecorder(xr) {
  return xr.evaluate(() => { const r = window.__xrh.rec; r.on = false; return r.rows; });
}
/** Overlap between an object's mesh box and a controller model / hand model box (fraction of the object's volume). */
async function overlapWithInput(xr, objIndex, slotIndex) {
  return xr.evaluate(([oi, si]) => {
    const G = window.__game, T = G.THREE;
    const e = G.game.props.dynamics[oi];
    const xrm = G.renderer.xr;
    const model = xrm.getControllerGrip(si).getObjectByName('controller-model');
    if (!e || !model) return null;
    const a = new T.Box3().setFromObject(e.mesh), b = new T.Box3().setFromObject(model);
    if (a.isEmpty() || b.isEmpty()) return null;
    const i = a.clone().intersect(b);
    const vol = (x) => (x.isEmpty() ? 0 : (x.max.x - x.min.x) * (x.max.y - x.min.y) * (x.max.z - x.min.z));
    return { fraction: vol(i) / vol(a), objBox: [a.min.toArray(), a.max.toArray()], modelBox: [b.min.toArray(), b.max.toArray()] };
  }, [objIndex, slotIndex]);
}
function noErrors(t, xr) {
  const errs = xr.consoleErrors();
  t.check('no console / page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  if (xr.missing.length) t.check('no missing files (404)', false, xr.missing.join(', '));
}

// Level 1 ("Primo contatto") geometry, read from the running game.
async function level0Geometry(xr) {
  return xr.evaluate(() => {
    const G = window.__game;
    const cube = G.game.props.dynamics[0];
    const plate = G.game.props.plates[0];
    return {
      cube: [cube.body.position.x, cube.body.position.y, cube.body.position.z], size: cube.size[0],
      plate: [plate.position.x, plate.top, plate.position.z],
    };
  });
}

/** Near-grab the level-1 cube with the right controller. Returns { held, offset, pushed }. */
async function controllerGrabCube(xr, t, button = 'squeeze', side = 'right') {
  const g = await level0Geometry(xr);
  const top = [g.cube[0], g.cube[1] + g.size / 2, g.cube[2]];
  await xr.setController(side, { quat: REACH_Q });
  await xr.frames(2);
  await xr.movePointTo('controller', side, v.add(top, [0, 0.2, 0.05]), { steps: 24 });
  await xr.movePointTo('controller', side, v.add(top, [0, 0.02, 0]), { steps: 18 });
  let s = await xr.state();
  const pushed = v.dist(s.objects[0].pos, g.cube);
  const hover = sideManip(s, side);
  await xr.setButton(side, button, 1);
  await xr.frames(3);
  s = await xr.state();
  const m = sideManip(s, side);
  return { g, held: m.held, hovered: hover.hovered, hoverDistant: hover.hoverDistant, pushed, offset: v.sub(s.objects[0].pos, m.position), state: s };
}

// ================================================================ TESTS

test('01-enter-vr-menu', 'Enter VR → the menu is in front of the player', async (t) => {
  const xr = await launch({ render: RENDER });
  try {
    const before = await xr.state();
    t.check('game starts in the menu (desktop)', before.mode === 'menu');
    await xr.enterVR();
    await xr.setHead(HEAD, [0, 0, 0, 1]);
    await xr.frames(4);
    await t.shot(xr, 'default-controllers');   // controllers where the runtime puts them by default
    await restControllers(xr);
    let s = await xr.state();
    t.check('session is presenting', s.presenting);
    t.check('HTML overlay is hidden in VR', s.overlayHidden);
    t.check('mode is "menu"', s.mode === 'menu', s.mode);
    const menu = s.boards.find((b) => b.name === 'level-menu');
    t.check('level menu board is visible', menu && menu.visible);
    t.check('info panel is hidden behind the menu', !s.boards.find((b) => b.name === 'info-panel').visible);
    t.check('two controller input sources', s.session.inputSources.length === 2 && s.session.inputSources.every((i) => !i.hand));
    t.data.frameRate = s.session.frameRate;
    t.note(`session.frameRate = ${s.session.frameRate} Hz (the game asks the runtime for 72 Hz, the rate its 13.9 ms frame budget is built for)`);
    const init = await xr.evaluate(() => window.__xrh.lastSessionInit);
    t.data.sessionInit = init;
    // Controller models load asynchronously.
    let vis = null;
    for (let i = 0; i < 40; i++) {
      vis = await xr.visuals();
      if (vis.slots.every((sl) => sl.controllerModelMeshes > 0)) break;
      await xr.frames(6);
    }
    t.check('real controller models are shown for both hands', vis.slots.every((sl) => sl.controllerModelMeshes > 0), JSON.stringify(vis.slots.map((sl) => sl.controllerModelMeshes)));
    t.check('primitive fallback controllers are hidden once the models load', vis.slots.every((sl) => !sl.fallbackControllerVisible));
    // The menu must sit inside the comfortable field of view from the spawn point.
    const el = Math.atan2(menu.pos[1] - HEAD[1], Math.hypot(menu.pos[0], menu.pos[2])) * 180 / Math.PI;
    t.data.menuElevationDeg = el; t.data.menuDistance = v.dist(menu.pos, HEAD);
    t.check('menu centre within ±20° of eye level', Math.abs(el) < 20, `${el.toFixed(1)}°`);
    // Anything hanging close above the player's head shows up as blobs at the top of the view.
    const overhead = await xr.evaluate(() => {
      const G = window.__game, T = G.THREE;
      const rc = new T.Raycaster();
      const origin = new T.Vector3(0, 1.6, 0);
      let nearest = null;
      for (let el = 25; el <= 55; el += 5) for (let az = -40; az <= 40; az += 5) {
        const e = el * Math.PI / 180, a = az * Math.PI / 180;
        const dir = new T.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
        rc.set(origin, dir); rc.far = 6;
        const hit = rc.intersectObjects(G.game.scene.children, true).find((h) => h.object.visible && h.object.name !== 'ceiling' && h.point.y < 3.15);
        if (hit && (!nearest || hit.distance < nearest.distance)) nearest = { distance: hit.distance, name: hit.object.name, point: hit.point.toArray(), el, az };
      }
      return nearest;
    });
    t.data.overhead = overhead;
    t.check('nothing hangs within 1.5 m in the upper field of view', !overhead || overhead.distance > 1.5,
      overhead ? `"${overhead.name}" ${overhead.distance.toFixed(2)} m away at elevation ${overhead.el}°, azimuth ${overhead.az}° (point ${f3(overhead.point)})` : '');
    await t.shot(xr, 'menu-forward');
    await xr.stereoShot(path.join(SHOT_DIR, `${t.id}-menu-stereo.png`));
    await xr.setHead(HEAD, quatFromEuler(0.9, 0, 0)); await xr.frames(2);
    await t.shot(xr, 'look-up');
    await xr.setHead(HEAD, quatFromEuler(-0.75, 0, 0)); await xr.frames(2);
    await t.shot(xr, 'look-down-controllers');
    s = await xr.state();
    t.data.render = await xr.renderInfo();
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('02-menu-select-controller-ray', 'Select level 1 with the controller ray + trigger', async (t) => {
  const xr = await start();
  try {
    const card = await xr.regionCenter({ board: 'level-menu', id: 'level', data: 0 });
    t.check('level 1 card exists', !!card);
    await xr.aimAt('controller', 'right', card.pos);
    let s = await xr.state();
    const menu = s.boards.find((b) => b.name === 'level-menu');
    const m = sideManip(s, 'right');
    t.check('card under the ray is highlighted', menu.hovered && menu.hovered.id === 'level' && menu.hovered.data === 0, JSON.stringify(menu.hovered));
    t.check('hit dot is shown on the board', m.dotVisible);
    const vis = await xr.visuals();
    const rays = vis.pointers['pointer-ray'] || [];
    const ray = rays.find((r) => r.visible && v.dist(r.start, m.rayOrigin) < 0.05);
    t.check('a pointer ray is drawn from the controller', !!ray);
    if (ray) {
      const hitPoint = v.add(m.rayOrigin, v.scale(m.rayDirection, m.uiHitDistance));
      const gap = v.dist(ray.end, hitPoint);
      t.data.pointer = { length: v.dist(ray.start, ray.end), startWidthMm: ray.startWidth * 1000, peakAlpha: ray.peakAlpha, gapToHit: gap, hitDistance: m.uiHitDistance };
      t.check('the ray reaches what it points at', gap < 0.05, `ray is ${v.dist(ray.start, ray.end).toFixed(2)} m long, the board is ${m.uiHitDistance.toFixed(2)} m away: it stops ${gap.toFixed(2)} m short`);
      t.check('the ray is thick / opaque enough to see (≥ 3 mm at the hand, alpha ≥ 0.5)', ray.startWidth >= 0.003 && ray.peakAlpha >= 0.5, `width ${(ray.startWidth * 1000).toFixed(1)} mm tapering to ~1 mm, peak alpha ${ray.peakAlpha.toFixed(2)}`);
    }
    await t.shot(xr, 'aim-card');
    // A locked card must not start anything.
    const locked = await xr.regionCenter({ board: 'level-menu', id: 'level', data: 1 });
    await xr.aimAt('controller', 'right', locked.pos);
    await press(xr, 'right', 'trigger');
    s = await xr.state();
    t.check('locked card does nothing', s.mode === 'menu', s.mode);
    await xr.aimAt('controller', 'right', card.pos);
    await press(xr, 'right', 'trigger');
    s = await xr.state();
    t.check('trigger on the card loads level 1', s.mode === 'level' && s.index === 0, `${s.mode} ${s.index}`);
    await xr.frames(6);
    await xr.setHead(HEAD, [0, 0, 0, 1]); await xr.frames(2);
    await t.shot(xr, 'level-forward-gaze');     // what the player sees first, looking straight ahead
    await xr.setHead(HEAD, quatFromEuler(-0.6, 0, 0)); await xr.frames(2);
    await t.shot(xr, 'level-look-down');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('03-controller-grab-carry-release', 'Grab the cube (squeeze), carry it, release on the plate → level completes', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const r = await controllerGrabCube(xr, t, 'squeeze');
    t.check('approaching hand does not knock the cube away', r.pushed < 0.01, `cube moved ${cm(r.pushed)} before the grab`);
    t.check('cube highlights (near hover) with the controller 2 cm above it', r.hovered === 'weight' && !r.hoverDistant, `${r.hovered} distant=${r.hoverDistant}`);
    t.check('squeeze grabs the cube', r.held === 'weight', String(r.held));
    await look(xr, r.g.cube);
    await t.shot(xr, 'held');
    const clip = await overlapWithInput(xr, 0, 1);
    if (clip) { t.data.clipFraction = clip.fraction; t.note(`near grab: ${(clip.fraction * 100).toFixed(0)}% of the cube's box overlaps the controller model's box`); }
    // Carry: up, across, down onto the plate. Record how the cube follows the hand.
    await startRecorder(xr, 'right', 0);
    const c0 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [0, 0.18, 0]) }, 14);
    const dx = r.g.plate[0] - r.g.cube[0];
    await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [dx, 0.18, 0]) }, 30);
    const rows = await stopRecorder(xr);
    const d0 = v.len(r.offset);
    let maxDev = 0;
    for (const row of rows) maxDev = Math.max(maxDev, Math.abs(v.dist(row.mesh, row.hand) - d0));
    t.data.carryMaxDeviation = maxDev;
    t.check('cube stays in the hand while carried (drift < 3 cm at ~1.3 m/s)', maxDev < 0.03 && rows.every((x) => x.held), `max deviation ${cm(maxDev)}`);
    await look(xr, r.g.plate);
    await t.shot(xr, 'carry');
    const target = [r.g.plate[0], r.g.plate[1] + r.g.size / 2 + 0.004, r.g.plate[2]];
    let s = await xr.state();
    const off = v.sub(s.objects[0].pos, sideManip(s, 'right').position);
    await xr.movePointTo('controller', 'right', v.sub(target, off), { steps: 16 });
    await xr.setButton('right', 'squeeze', 0);
    await xr.frames(3);
    s = await xr.state();
    t.check('releasing the squeeze lets go', sideManip(s, 'right').held === null);
    t.check('a gentle release does not fling the cube', s.objects[0].speed < 0.5, `speed ${s.objects[0].speed.toFixed(2)} m/s`);
    await xr.movePointTo('controller', 'right', REST.right.pos, { steps: 20 });
    const done = await waitFor(xr, (st) => st.completed, 288);
    t.check('level completes with the cube on the plate', !!done, JSON.stringify((await xr.state()).check));
    await look(xr, [-0.86, 1.3, -0.68]);
    await t.shot(xr, 'completed-panel');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('04-distance-grab', 'Point at the cube from the hip and pull it with the trigger', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const g = await level0Geometry(xr);
    await xr.aimAt('controller', 'right', g.cube);
    let s = await xr.state();
    let m = sideManip(s, 'right');
    t.check('cube is hovered from a distance', m.hovered === 'weight' && m.hoverDistant, `${m.hovered} distant=${m.hoverDistant}`);
    const vis = await xr.visuals();
    const reticle = (vis.pointers['pointer-reticle'] || []).find((r) => r.visible);
    t.check('lock-on reticle is shown on the cube', !!reticle && v.dist(reticle.pos, g.cube) < 0.12, reticle ? f3(reticle.pos) : 'none');
    await look(xr, g.cube);
    await t.shot(xr, 'aim');
    await xr.setButton('right', 'trigger', 1);
    await xr.frames(3);
    s = await xr.state();
    t.check('trigger grabs it', sideManip(s, 'right').held === 'weight');
    await xr.frames(40);
    s = await xr.state();
    m = sideManip(s, 'right');
    const d = v.dist(s.objects[0].pos, m.position);
    t.data.pulledDistance = d;
    t.check('cube flies to the hand within 0.6 s', d < 0.15, `${cm(d)} from the grab point`);
    await look(xr, m.position);
    await t.shot(xr, 'pulled');
    const clip = await overlapWithInput(xr, 0, 1);
    if (clip) {
      t.data.clipFraction = clip.fraction;
      t.check('pulled cube does not sit inside the controller model', clip.fraction < 0.15, `${(clip.fraction * 100).toFixed(0)}% of the cube's bounding box is inside the controller's bounding box`);
    }
    // Where is the controller's poke tip relative to the held cube? (it becomes solid again on release)
    const tipDepth = await xr.evaluate(() => {
      const G = window.__game, T = G.THREE;
      const m = [...G.game.rayui.dots.keys()].find((x) => x.side === 'right');
      const e = G.game.props.dynamics[0];
      const local = e.mesh.worldToLocal(m.tip.clone());
      const h = e.size[0] / 2;
      return h - Math.max(Math.abs(local.x), Math.abs(local.y), Math.abs(local.z));   // > 0: inside the cube
    });
    t.data.tipDepthInsideCube = tipDepth;
    await xr.setButton('right', 'trigger', 0);
    await xr.frames(3);
    s = await xr.state();
    t.check('releasing the trigger drops it', sideManip(s, 'right').held === null);
    t.check('dropped with a still hand → falls straight down, no sideways fling', Math.hypot(s.objects[0].vel[0], s.objects[0].vel[2]) < 0.3,
      `velocity 3 frames after release ${f3(s.objects[0].vel)} m/s; the controller's poke tip was ${cm(tipDepth)} inside the held cube (it must stay non-solid until it is clear of the cube)`);
    // The obvious way to play level 1 with a controller: point, pull, hold it over the plate, let go.
    await xr.evaluate(() => window.__game.load(0));
    await xr.frames(10);
    await restControllers(xr);
    await xr.aimAt('controller', 'right', g.cube);
    await xr.setButton('right', 'trigger', 1);
    await xr.frames(40);
    s = await xr.state();
    const off = v.sub(s.objects[0].pos, sideManip(s, 'right').position);
    await xr.movePointTo('controller', 'right', v.sub(v.add(g.plate, [0, g.size / 2 + 0.03, 0]), off), { steps: 30 });
    await xr.frames(10);
    await look(xr, g.plate);
    await t.shot(xr, 'over-plate-before-release');
    await xr.setButton('right', 'trigger', 0);
    await xr.frames(20);
    await t.shot(xr, 'after-release-over-plate');
    const done = await waitFor(xr, (st) => st.completed, 216);
    s = await xr.state();
    t.check('pull the cube, hold it 3 cm above the plate, release → it lands on the plate and the level completes', !!done,
      `cube ended at ${f3(s.objects[0].pos)}, ${cm(Math.hypot(s.objects[0].pos[0] - g.plate[0], s.objects[0].pos[2] - g.plate[2]))} from the plate centre; status "${s.check.status}"`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('05-throw-controller', 'Throw a ball: release velocity matches the hand', async (t) => {
  const xr = await start({ query: 'level=1' });
  try {
    let s = await xr.state();
    t.check('level 2 (Canestro) loaded with 3 balls', s.title === 'Canestro' && s.objects.length === 3, `${s.title} ${s.objects.length}`);
    let idx = 1;
    const throwOnce = async (label, profile) => {
      s = await xr.state();
      const ball = s.objects[idx].pos;
      await xr.setController('right', { quat: REACH_Q });
      await xr.movePointTo('controller', 'right', v.add(ball, [0, 0.25, 0.05]), { steps: 20 });
      await xr.movePointTo('controller', 'right', v.add(ball, [0, 0.06, 0]), { steps: 14 });
      await xr.setButton('right', 'squeeze', 1);
      await xr.frames(3);
      s = await xr.state();
      if (!t.check(`${label}: ball grabbed`, sideManip(s, 'right').held === 'ball', String(sideManip(s, 'right').held))) return null;
      await xr.movePointTo('controller', 'right', [0.15, 1.1, -0.1], { steps: 24 });
      const dir = v.norm([0, 0.45, -1]);
      let pos = (await xr.getController('right')).pos;
      let release = null, handSpeedAtRelease = 0, peak = 0;
      for (let i = 0; i < profile.speeds.length; i++) {
        const sp = profile.speeds[i];
        peak = Math.max(peak, sp);
        pos = v.add(pos, v.scale(dir, sp / 72));
        await xr.setController('right', { pos });
        if (i === profile.releaseAt) { await xr.setButton('right', 'squeeze', 0); handSpeedAtRelease = sp; }
        await xr.frames(1);
        if (!release && i >= profile.releaseAt) {
          const st = await xr.state();
          if (!st.objects[idx].held) release = { vel: st.objects[idx].vel, speed: st.objects[idx].speed, pos: st.objects[idx].pos, frame: i };
        }
      }
      if (!t.check(`${label}: ball leaves the hand`, !!release)) return null;
      const cos = v.dot(v.norm(release.vel), dir);
      t.data[label] = { releaseSpeed: release.speed, handSpeedAtRelease, peakHandSpeed: peak, cos, vel: release.vel };
      t.check(`${label}: thrown along the hand's direction (within 10°)`, cos > 0.985, `angle ${(Math.acos(Math.min(1, cos)) * 180 / Math.PI).toFixed(1)}°, v=${f3(release.vel)}`);
      t.check(`${label}: speed within −20%/+25% of the hand's ${profile.expect.toFixed(1)} m/s`, release.speed > profile.expect * 0.8 && release.speed < profile.expect * 1.25, `${release.speed.toFixed(2)} m/s (hand at release ${handSpeedAtRelease.toFixed(1)}, peak ${peak.toFixed(1)})`);
      return release;
    };
    // (a) release in the middle of a steady 3 m/s swing
    const steady = { speeds: [0.5, 1, 1.5, 2, 2.5, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 1, 0.3], releaseAt: 9, expect: 3 };
    const a = await throwOnce('steady', steady);
    if (a) { await xr.frames(8); await look(xr, [0.2, 0.9, -1.6]); await t.shot(xr, 'in-flight'); }
    await xr.setHead(HEAD, quatFromEuler(-0.2, 0, 0));
    await xr.frames(72);
    idx = 0;   // a ball that is still on the bench
    // (b) natural throw: release late, while the hand is already slowing down
    const late = { speeds: [0.6, 1.2, 1.8, 2.4, 3, 3.4, 3.4, 3, 2.4, 1.8, 1.2, 0.8, 0.4, 0.2], releaseAt: 8, expect: 3.2 };
    await throwOnce('late-release', late);
    const landed = await waitFor(xr, (st) => st.completed || st.objects[idx].speed < 0.05, 360);
    s = await xr.state();
    t.note(`after two throws: status "${s.check.status}", completed=${s.completed}`);
    t.note('IWER supplies no XRPose.linearVelocity, so this exercises the least-squares fallback; on a Quest the game uses the runtime velocity (grip.linearVelocity), a path this test cannot cover.');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('06-controller-poke-console', 'Press console buttons with the controller tip, and by ray + trigger', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const btn = await xr.consoleButton('aiuto');
    t.check('console "? Aiuto" button exists', !!btn);
    const reach = v.dist(btn.top, shoulder('right'));
    t.data.reach = reach;
    t.check(`console button is within arm's reach (${ARM_REACH} m) of the spawn point`, reach <= ARM_REACH, `${reach.toFixed(2)} m from the right shoulder`);
    await xr.setController('right', { quat: quatFromEuler(-1.0, -0.4, 0) });
    await xr.frames(2);
    const above = v.add(btn.top, v.scale(btn.up, 0.1));
    await xr.movePointTo('controller', 'right', above, { what: 'tip', steps: 30 });
    await look(xr, btn.top);
    await t.shot(xr, 'tip-above-button');
    let s0 = await xr.state();
    await xr.movePointTo('controller', 'right', v.add(btn.top, v.scale(btn.up, -0.012)), { what: 'tip', steps: 10 });
    let s = await xr.state();
    t.check('pushing the tip into "? Aiuto" shows the hint', s.hintLevel === s0.hintLevel + 1, `hintLevel ${s0.hintLevel} → ${s.hintLevel}`);
    await t.shot(xr, 'button-pressed');
    await xr.movePointTo('controller', 'right', above, { what: 'tip', steps: 10 });
    await xr.movePointTo('controller', 'right', v.add(btn.top, v.scale(btn.up, -0.012)), { what: 'tip', steps: 10 });
    s = await xr.state();
    t.check('a second press gives the stronger hint', s.hintLevel === s0.hintLevel + 2, `hintLevel ${s.hintLevel}`);
    await xr.movePointTo('controller', 'right', above, { what: 'tip', steps: 10 });
    await look(xr, [-0.86, 1.3, -0.68]);
    await t.shot(xr, 'panel-with-hints');
    // Ray + trigger on the console from the rest pose.
    await restControllers(xr);
    const menuBtn = await xr.consoleButton('menu');
    await xr.aimAt('controller', 'right', menuBtn.top);
    await look(xr, menuBtn.top);
    await t.shot(xr, 'ray-on-console');
    await press(xr, 'right', 'trigger');
    s = await xr.state();
    t.check('ray + trigger on the console "Menu" button opens the menu', s.mode === 'menu', s.mode);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('07-hands-appear-and-switch', 'Hand tracking: hand models appear, match the joints, and switching back restores controllers', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.useHands();
    await restHands(xr);
    let vis = null;
    for (let i = 0; i < 40; i++) {
      vis = await xr.visuals();
      if (vis.slots.every((sl) => sl.handModelMeshes > 0)) break;
      await xr.frames(6);
    }
    let s = await xr.state();
    t.check('both input sources are hands', s.session.inputSources.length === 2 && s.session.inputSources.every((i) => i.hand));
    t.check('game sees two tracked hands', s.manips.filter((m) => m.mode === 'hand' && m.tracked).length === 2, JSON.stringify(s.manips.map((m) => [m.side, m.mode, m.tracked])));
    t.check('skinned hand models are shown for both hands', vis.slots.every((sl) => sl.handModelMeshes > 0), JSON.stringify(vis.slots.map((sl) => sl.handModelMeshes)));
    t.check('controller models are hidden while hands are tracked', vis.slots.every((sl) => !sl.gripVisible || sl.controllerModelMeshes === 0), JSON.stringify(vis.slots.map((sl) => [sl.gripVisible, sl.controllerModelMeshes])));
    for (const sl of vis.slots) {
      if (!sl.handModelBox || !sl.joints.wrist) continue;
      const inside = (p) => p.every((x, k) => x > sl.handModelBox.min[k] - 0.025 && x < sl.handModelBox.max[k] + 0.025);
      t.check(`hand model ${sl.index} is drawn where the tracked joints are`, inside(sl.joints.wrist.pos) && inside(sl.joints['index-finger-tip'].pos), `wrist ${f3(sl.joints.wrist.pos)} tip ${f3(sl.joints['index-finger-tip'].pos)} box ${f3(sl.handModelBox.min)}…${f3(sl.handModelBox.max)}`);
    }
    await xr.setHead(HEAD, quatFromEuler(-0.55, 0, 0)); await xr.frames(2);
    await t.shot(xr, 'hands-open');
    await xr.setHand('right', { pose: 'fist' }); await xr.setHand('left', { pose: 'point' }); await xr.frames(6);
    await t.shot(xr, 'left-point-right-fist');
    await xr.setHand('right', { pose: 'default', pinch: 1 }); await xr.setHand('left', { pose: 'default' }); await xr.frames(6);
    await t.shot(xr, 'right-pinch');
    await xr.setHand('right', { pinch: 0 }); await xr.frames(4);
    // Put the hands down and pick the controllers up again.
    await xr.useControllers();
    await restControllers(xr);
    await xr.frames(20);
    vis = await xr.visuals();
    s = await xr.state();
    t.check('back to controllers: game sees two controllers', s.manips.filter((m) => m.mode === 'controller' && m.tracked).length === 2, JSON.stringify(s.manips.map((m) => [m.side, m.mode, m.tracked])));
    t.check('back to controllers: controller models are shown again', vis.slots.every((sl) => sl.gripVisible && sl.controllerModelMeshes > 0), JSON.stringify(vis.slots.map((sl) => [sl.gripVisible, sl.controllerModelMeshes])));
    t.check('back to controllers: no primitive fallback drawn on top of the model', vis.slots.every((sl) => !sl.fallbackControllerVisible), JSON.stringify(vis.slots.map((sl) => sl.fallbackControllerVisible)));
    t.check('back to controllers: hand models are gone', vis.slots.every((sl) => !sl.handVisible || sl.handModelMeshes === 0), JSON.stringify(vis.slots.map((sl) => [sl.handVisible, sl.handModelMeshes])));
    await t.shot(xr, 'controllers-again');
    // …and hands once more (models must come back).
    await xr.useHands();
    await restHands(xr);
    await xr.frames(30);
    vis = await xr.visuals();
    t.check('hands again: hand models are shown again', vis.slots.every((sl) => sl.handModelMeshes > 0), JSON.stringify(vis.slots.map((sl) => sl.handModelMeshes)));
    await t.shot(xr, 'hands-again');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('08-hand-pinch-grab-carry-release', 'Hands: pinch the cube, carry it, open the fingers on the plate → level completes', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.useHands();
    await restHands(xr);
    const g = await level0Geometry(xr);
    const top = [g.cube[0], g.cube[1] + g.size / 2, g.cube[2]];
    await xr.movePointTo('hand', 'right', v.add(top, [0, 0.2, 0.04]), { steps: 24, settle: 8 });
    await xr.movePointTo('hand', 'right', v.add(top, [0, 0.015, 0]), { steps: 18, settle: 10 });
    let s = await xr.state();
    let m = sideManip(s, 'right');
    const pushed = v.dist(s.objects[0].pos, g.cube);
    t.check('reaching hand does not knock the cube away', pushed < 0.01, `cube moved ${cm(pushed)} before the pinch`);
    t.check('cube highlights with the open hand 1.5 cm above it', m.hovered === 'weight' && !m.hoverDistant, `${m.hovered} distant=${m.hoverDistant}`);
    await look(xr, g.cube);
    await t.shot(xr, 'hover');
    let grabbedAt = null;
    await pinchRamp(xr, 'right', 0, 1, 10, async (p) => {
      const st = await xr.state();
      if (sideManip(st, 'right').held && grabbedAt === null) grabbedAt = p;
    });
    await xr.frames(3);
    s = await xr.state(); m = sideManip(s, 'right');
    t.check('pinch grabs the cube', m.held === 'weight', `held=${m.held} grabType=${m.grabType}`);
    t.data.grabbedAtPinch = grabbedAt;
    const pushed2 = v.dist(s.objects[0].pos, g.cube);
    t.check('closing the fingers does not shove the cube (< 1.5 cm)', pushed2 < 0.015, cm(pushed2));
    await t.shot(xr, 'pinched');
    await startRecorder(xr, 'right', 0);
    const c0 = await xr.getHand('right');
    await xr.moveInput('hand', 'right', { pos: v.add(c0.pos, [0, 0.18, 0]) }, 14);
    const dx = g.plate[0] - g.cube[0];
    await xr.moveInput('hand', 'right', { pos: v.add(c0.pos, [dx, 0.18, 0]) }, 30);
    await xr.frames(6);
    const rows = await stopRecorder(xr);
    t.check('cube stays pinched while carried', rows.length > 0 && rows.every((x) => x.held), `${rows.filter((x) => !x.held).length} of ${rows.length} frames not held`);
    // Lag of the drawn cube behind the hand's grab point.
    s = await xr.state(); m = sideManip(s, 'right');
    const settledOffset = v.sub(s.objects[0].pos, m.position);
    let maxLag = 0;
    for (const row of rows) maxLag = Math.max(maxLag, v.dist(v.sub(row.mesh, row.hand), settledOffset));
    t.data.carryMaxLag = maxLag;
    t.note(`hand carry at ~1.3 m/s: cube deviates up to ${cm(maxLag)} from its rest offset relative to the hand's grab point`);
    await look(xr, g.plate);
    await t.shot(xr, 'carry');
    const target = [g.plate[0], g.plate[1] + g.size / 2 + 0.004, g.plate[2]];
    await xr.movePointTo('hand', 'right', v.sub(target, settledOffset), { steps: 16, settle: 10 });
    await pinchRamp(xr, 'right', 1, 0, 8);
    await xr.frames(3);
    s = await xr.state();
    t.check('opening the fingers lets go', sideManip(s, 'right').held === null);
    t.check('a gentle release does not fling the cube', s.objects[0].speed < 0.5, `speed ${s.objects[0].speed.toFixed(2)} m/s`);
    await xr.movePointTo('hand', 'right', [0.2, 1.1, -0.25], { steps: 20 });
    const done = await waitFor(xr, (st) => st.completed, 288);
    s = await xr.state();
    t.check('level completes with the cube on the plate', !!done, `${JSON.stringify(s.check)} cube at ${f3(s.objects[0].pos)}`);
    await t.shot(xr, 'after-release');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('09-hand-poke', 'Hands: press a console button and touch a menu card with the index finger', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.useHands();
    await restHands(xr, 'point');
    const btn = await xr.consoleButton('aiuto');
    const reach = v.dist(btn.top, shoulder('right'));
    t.check(`console button is within arm's reach (${ARM_REACH} m) — hands have no locomotion`, reach <= ARM_REACH, `${reach.toFixed(2)} m from the right shoulder; the player must physically walk ${(reach - ARM_REACH).toFixed(2)} m`);
    const above = v.add(btn.top, v.scale(btn.up, 0.1));
    await xr.movePointTo('hand', 'right', above, { what: 'tip', steps: 30, settle: 6 });
    await look(xr, btn.top);
    await t.shot(xr, 'finger-above-button');
    const s0 = await xr.state();
    await xr.movePointTo('hand', 'right', v.add(btn.top, v.scale(btn.up, -0.012)), { what: 'tip', steps: 10, settle: 4 });
    let s = await xr.state();
    t.check('pressing "? Aiuto" with the index finger shows the hint', s.hintLevel === s0.hintLevel + 1, `hintLevel ${s0.hintLevel} → ${s.hintLevel}`);
    await t.shot(xr, 'finger-pressing');
    await xr.movePointTo('hand', 'right', above, { what: 'tip', steps: 10 });
    // Menu button by finger → menu; then touch the level-1 card on the board.
    const menuBtn = await xr.consoleButton('menu');
    await xr.movePointTo('hand', 'right', v.add(menuBtn.top, v.scale(menuBtn.up, 0.1)), { what: 'tip', steps: 12, settle: 4 });
    await xr.movePointTo('hand', 'right', v.add(menuBtn.top, v.scale(menuBtn.up, -0.012)), { what: 'tip', steps: 10, settle: 4 });
    s = await xr.state();
    t.check('pressing "Menu" with the finger opens the menu', s.mode === 'menu', s.mode);
    const card = await xr.regionCenter({ board: 'level-menu', id: 'level', data: 0 });
    const cardReach = v.dist(card.pos, shoulder('right'));
    t.data.cardReach = cardReach;
    t.check('the menu says "toccalo col dito": the card is within arm\'s reach of the spawn point', cardReach <= ARM_REACH, `${cardReach.toFixed(2)} m from the shoulder`);
    await xr.setHand('right', { quat: quatFromEuler(0, 0, 0) });
    await xr.movePointTo('hand', 'right', v.add(card.pos, v.scale(card.normal, 0.1)), { what: 'tip', steps: 30, settle: 6 });
    await look(xr, card.pos);
    await t.shot(xr, 'finger-at-card');
    await xr.movePointTo('hand', 'right', v.add(card.pos, v.scale(card.normal, -0.03)), { what: 'tip', steps: 10, settle: 4 });
    s = await xr.state();
    t.check('touching the level-1 card with the fingertip loads it', s.mode === 'level' && s.index === 0, `${s.mode} ${s.index}`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('10-hand-ray-pinch-menu', 'Hands: point at a menu card and pinch', async (t) => {
  const xr = await start();
  try {
    await xr.useHands();
    await xr.setHand('left', { pos: [-0.2, 1.1, -0.25], quat: HAND_Q, pose: 'default', pinch: 0 });
    await xr.setHand('right', { pos: [0.2, 1.15, -0.3], quat: quatFromEuler(0, 0, 0), pose: 'default', pinch: 0 });
    await xr.frames(10);
    const card = await xr.regionCenter({ board: 'level-menu', id: 'level', data: 0 });
    await xr.aimAt('hand', 'right', card.pos, { settle: 6 });
    let s = await xr.state();
    let m = sideManip(s, 'right');
    const menu = s.boards.find((b) => b.name === 'level-menu');
    t.check('card under the hand ray is highlighted', menu.hovered && menu.hovered.id === 'level' && menu.hovered.data === 0, JSON.stringify(menu.hovered));
    t.check('hit dot is shown on the board', m.dotVisible);
    const vis = await xr.visuals();
    const ray = (vis.pointers['pointer-ray'] || []).find((r) => r.visible);
    t.check('a pointer ray is drawn from the hand while aiming at the menu', !!ray, ray ? `ray ${ray.mode}, ${(ray.length || 0).toFixed(2)} m long` : 'no ray drawn: only the dot on the board shows where the hand points');
    await xr.setHead(HEAD, [0, 0, 0, 1]); await xr.frames(2);
    await t.shot(xr, 'hand-aiming');
    // Does the aim hold while the fingers close? (a pinch moves the hand's ray on real devices)
    let selectedAt = null;
    await pinchRamp(xr, 'right', 0, 1, 10, async (p) => {
      const st = await xr.state();
      if (st.mode === 'level' && selectedAt === null) selectedAt = p;
    });
    await xr.frames(3);
    s = await xr.state();
    t.check('pinch selects the card → level 1 loads', s.mode === 'level' && s.index === 0, `${s.mode} ${s.index}`);
    t.data.selectedAtPinch = selectedAt;
    await pinchRamp(xr, 'right', 1, 0, 6);
    await xr.frames(4);
    s = await xr.state();
    t.check('the same pinch does not also grab or click something in the level', s.mode === 'level' && s.holds === 0 && s.hintLevel === 0, `mode=${s.mode} holds=${s.holds} hint=${s.hintLevel}`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('11-hand-fist-and-point', 'Hands: closed fist grabs with the palm, never clicks UI; a pointing finger is not a grab', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.useHands();
    await restHands(xr);
    const g = await level0Geometry(xr);
    const top = [g.cube[0], g.cube[1] + g.size / 2, g.cube[2]];
    // Where is the palm grab point relative to the hand pose? Measure it with a fist, away from everything.
    const away = [0.3, 1.35, -0.3];
    await xr.setHand('right', { pos: away, quat: HAND_Q, pose: 'fist' });
    await xr.frames(14);
    let s = await xr.state(); let m = sideManip(s, 'right');
    t.check('fist in mid-air: recognised as a palm grab gesture', m.grab && m.grabType === 'palm', `grab=${m.grab} type=${m.grabType} curl=${m.curl.toFixed(2)}`);
    t.check('fist in mid-air holds nothing', m.held === null);
    const palmOffset = v.sub(m.position, away);
    await xr.setHand('right', { pose: 'default' });
    await xr.frames(10);
    s = await xr.state(); m = sideManip(s, 'right');
    t.check('open hand: no grab', !m.grab, `curl=${m.curl.toFixed(2)} pinch=${m.pinch.toFixed(2)}`);
    const pinchOffset = v.sub(m.position, away);
    t.data.grabPointJump = v.dist(palmOffset, pinchOffset);
    t.note(`grab point: ${cm(v.dist(palmOffset, pinchOffset))} apart between an open hand and a fist (one grab point between thumb and index for every gesture, plus a palm probe)`);
    // Open hand over the cube so that the PALM point is 3 cm above it, then close the fist.
    const handPos = v.sub(v.add(top, [0, 0.03, 0]), palmOffset);
    await xr.moveInput('hand', 'right', { pos: v.add(handPos, [0, 0.2, 0]) }, 20);
    await xr.moveInput('hand', 'right', { pos: handPos }, 18);
    await xr.frames(10);
    s = await xr.state();
    const pushed = v.dist(s.objects[0].pos, g.cube);
    t.check('open hand lowered over the cube does not knock it away', pushed < 0.01, `cube moved ${cm(pushed)}`);
    await look(xr, g.cube);
    await t.shot(xr, 'open-hand-over-cube');
    let shovedBeforeGrab = 0;
    for (let i = 1; i <= 8; i++) {
      await xr.setFingers('right', 'fist', i / 8); await xr.frames(1);
      const st = await xr.state();
      if (!sideManip(st, 'right').held) shovedBeforeGrab = Math.max(shovedBeforeGrab, v.dist(st.objects[0].pos, g.cube));
    }
    await xr.frames(6);
    s = await xr.state(); m = sideManip(s, 'right');
    t.check('closing the fist over the cube grabs it', m.held === 'weight', `held=${m.held} type=${m.grabType} curl=${m.curl.toFixed(2)}`);
    t.check('the closing fingers do not shove the cube away before the grab registers (< 1.5 cm)', shovedBeforeGrab < 0.015, `cube pushed ${cm(shovedBeforeGrab)} by the index fingertip while the hand was closing (a bending finger is not solid)`);
    await t.shot(xr, 'fist-closed');
    if (m.held) {
      await xr.moveInput('hand', 'right', { pos: v.add(handPos, [0, 0.2, 0]) }, 16);
      await xr.frames(8);
      s = await xr.state(); m = sideManip(s, 'right');
      t.check('cube follows the fist when lifted', s.objects[0].pos[1] > g.cube[1] + 0.15, f3(s.objects[0].pos));
      const inPalm = v.dist(s.objects[0].pos, m.position);
      t.note(`fist hold: cube centre ${cm(inPalm)} from the palm grab point`);
      await t.shot(xr, 'fist-lifted');
      for (let i = 7; i >= 0; i--) { await xr.setFingers('right', 'fist', i / 8); await xr.frames(1); }
      await xr.frames(6);
      s = await xr.state();
      t.check('opening the hand releases the cube', sideManip(s, 'right').held === null);
    }
    await xr.setFingers('right', 'fist', 0);
    // A fist while the hand's ray happens to cross a UI chip must not click it.
    await xr.frames(60);
    const chip = await xr.regionCenter({ board: 'info-panel', id: 'menu' });
    await xr.setHand('right', { pos: [0.1, 1.2, -0.3], pose: 'default', pinch: 0 });
    await xr.frames(8);
    await xr.aimAt('hand', 'right', chip.pos, { settle: 6 });
    s = await xr.state();
    const hoveredChip = s.boards.find((b) => b.name === 'info-panel').hovered;
    t.check('open hand ray hovers the "Menu" chip', hoveredChip && hoveredChip.id === 'menu', JSON.stringify(hoveredChip));
    const trace = [];
    for (let i = 1; i <= 8; i++) {
      await xr.setFingers('right', 'fist', i / 8); await xr.frames(1);
      const st = await xr.state(); const mm = sideManip(st, 'right');
      trace.push(`${(i / 8).toFixed(2)}:curl ${mm.curl.toFixed(2)} pinch ${mm.pinch.toFixed(2)} ${mm.grab ? mm.grabType : '-'}${st.mode !== 'level' ? ' →' + st.mode : ''}`);
    }
    await xr.frames(6);
    s = await xr.state();
    t.check('closing a fist while the ray is on a chip does not click it', s.mode === 'level', `mode=${s.mode}; closing trace (fist blend: curl, pinch, grab) ${trace.join(' | ')}`);
    await xr.setFingers('right', 'fist', 0);
    await xr.frames(6);
    // Pointing with the index finger (other fingers curled) is the natural poke gesture.
    await xr.setHand('right', { pos: away, quat: HAND_Q, pose: 'point' });
    await xr.frames(12);
    s = await xr.state(); m = sideManip(s, 'right');
    t.data.pointCurl = m.curl;
    t.check('pointing finger is not treated as a fist grab', !m.grab, `grab=${m.grab} type=${m.grabType} curl=${m.curl.toFixed(2)} (fist threshold 0.62)`);
    // Push the cube sideways with the index fingertip.
    const pushWith = async (pose, label) => {
      await xr.evaluate(() => window.__game.load(0));
      await xr.frames(10);
      await xr.setHand('right', { pos: away, quat: HAND_Q, pose });
      await xr.frames(10);
      const side = [g.cube[0] + 0.12, g.cube[1], g.cube[2]];
      await xr.movePointTo('hand', 'right', v.add(side, [0, 0.15, 0]), { what: 'tip', steps: 16, settle: 6 });
      await xr.movePointTo('hand', 'right', side, { what: 'tip', steps: 12, settle: 6 });
      const h = await xr.getHand('right');
      await xr.moveInput('hand', 'right', { pos: v.add(h.pos, [-0.14, 0, 0]) }, 36);   // 0.28 m/s through the cube
      await xr.frames(20);
      const st = await xr.state();
      const moved = g.cube[0] - st.objects[0].pos[0];
      t.data['push-' + label] = moved;
      return { moved, st };
    };
    const open = await pushWith('default', 'open');
    t.check('open hand: the index fingertip pushes the cube', open.moved > 0.03, `cube pushed ${cm(open.moved)}`);
    const point = await pushWith('point', 'point');
    await look(xr, g.cube);
    await t.shot(xr, 'pointing-finger-through-cube');
    t.check('pointing hand: the index fingertip pushes the cube', point.moved > 0.03, `cube pushed ${cm(point.moved)} (held=${sideManip(point.st, 'right').held})`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('12-locomotion-then-grab', 'Snap turn + smooth locomotion: visuals stay on the hands, then grab and poke again', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const aligned = async (label) => {
      const s = await xr.state();
      const vis = await xr.visuals();
      const r = s.rig;
      let ok = true; const details = [];
      for (const [i, side] of [[0, 'left'], [1, 'right']]) {
        const dev = await xr.getController(side);
        const expectRay = xrToWorld(r, dev.pos);
        const m = sideManip(s, side);
        const sl = vis.slots.find((x) => v.dist(x.rayPos, expectRay) < 0.02) || vis.slots[i];
        const e1 = v.dist(sl.rayPos, expectRay);            // tracked space follows the rig
        const e2 = v.dist(m.rayOrigin, expectRay);          // game ray origin
        const e3 = v.dist(m.position, sl.gripPos);          // grab point ≈ 3 cm in front of the grip
        const box = sl.controllerModelBox;
        const inBox = box ? sl.gripPos.every((x, k) => x > box.min[k] - 0.03 && x < box.max[k] + 0.03) : false;
        const ray = (vis.pointers['pointer-ray'] || []).filter((p) => p.visible).map((p) => v.dist(p.start, m.rayOrigin)).sort((a, b) => a - b)[0];
        if (e1 > 0.005 || e2 > 0.005 || e3 > 0.05 || !inBox || (ray !== undefined && ray > 0.02)) ok = false;
        details.push(`${side}: space ${cm(e1)}, ray ${cm(e2)}, grab-to-grip ${cm(e3)}, model@grip ${inBox}, pointer ${ray === undefined ? 'hidden' : cm(ray)}`);
      }
      t.check(`${label}: controller model, pointer and grab point are where the controllers are`, ok, details.join(' · '));
    };
    // Controller models first.
    for (let i = 0; i < 40; i++) { if ((await xr.visuals()).slots.every((sl) => sl.controllerModelMeshes > 0)) break; await xr.frames(6); }
    await aligned('before moving');
    let s0 = await xr.state();
    // Snap turn right.
    await xr.setThumbstick('right', 1, 0); await xr.frames(4);
    let s = await xr.state();
    t.check('snap turn right rotates the rig by 30°', Math.abs(s.rig.yaw + Math.PI / 6) < 0.01, `yaw ${(s.rig.yaw * 180 / Math.PI).toFixed(1)}°`);
    t.check('snap turn pivots around the head (head does not move)', v.dist(s.head.pos, s0.head.pos) < 0.02, cm(v.dist(s.head.pos, s0.head.pos)));
    await xr.frames(20);
    s = await xr.state();
    t.check('holding the stick does not keep spinning', Math.abs(s.rig.yaw + Math.PI / 6) < 0.01, `yaw ${(s.rig.yaw * 180 / Math.PI).toFixed(1)}°`);
    await xr.setThumbstick('right', 0, 0); await xr.frames(4);
    await aligned('after snap turn');
    await t.shot(xr, 'after-snap-turn');
    // Smooth move forward for 0.5 s.
    s0 = await xr.state();
    await xr.setThumbstick('left', 0, -1); await xr.frames(36);
    await xr.setThumbstick('left', 0, 0); await xr.frames(3);
    s = await xr.state();
    const moved = v.sub(s.rig.pos, s0.rig.pos);
    const fwd = v.norm([Math.sin(-s.rig.yaw) * 1, 0, -Math.cos(s.rig.yaw)]);
    const headQ = s.head.quat;
    // forward of the head in world (rotate [0,0,-1] by the head quaternion), flattened
    const hf = v.norm([-2 * (headQ[0] * headQ[2] + headQ[3] * headQ[1]), 0, -(1 - 2 * (headQ[0] * headQ[0] + headQ[1] * headQ[1]))]);
    t.data.locomotion = { moved, headForward: hf };
    t.check('left stick forward moves ~0.7 m in 0.5 s along the gaze', Math.abs(v.len(moved) - 0.7) < 0.12 && v.dot(v.norm(moved), hf) > 0.98, `moved ${f3(moved)} (|${v.len(moved).toFixed(2)}| m), gaze ${f3(hf)}`);
    await aligned('after smooth locomotion');
    // Turn back left, face the bench again and walk back to it with the stick.
    await xr.setThumbstick('right', -1, 0); await xr.frames(4); await xr.setThumbstick('right', 0, 0); await xr.frames(4);
    s = await xr.state();
    t.check('snap turn left returns to 0°', Math.abs(s.rig.yaw) < 0.01, `yaw ${(s.rig.yaw * 180 / Math.PI).toFixed(1)}°`);
    await aligned('after turning back');
    // Grab the cube from the new standpoint (closed loop in world space).
    const r = await controllerGrabCube(xr, t, 'trigger');
    t.check('after locomotion: trigger near the cube grabs it', r.held === 'weight', `held=${r.held} hovered=${r.hovered}`);
    await look(xr, r.g.cube);
    await t.shot(xr, 'grab-after-locomotion');
    // Snap turn while holding: the cube must come along.
    s0 = await xr.state();
    await xr.setThumbstick('right', 1, 0); await xr.frames(4); await xr.setThumbstick('right', 0, 0); await xr.frames(6);
    s = await xr.state();
    const mR = sideManip(s, 'right');
    t.check('snap turn while holding keeps the cube in the hand', mR.held === 'weight' && Math.abs(v.dist(s.objects[0].pos, mR.position) - v.len(r.offset)) < 0.03, `held=${mR.held}, cube ${cm(v.dist(s.objects[0].pos, mR.position))} from the grab point (was ${cm(v.len(r.offset))})`);
    await xr.setThumbstick('right', -1, 0); await xr.frames(4); await xr.setThumbstick('right', 0, 0); await xr.frames(6);
    // Carry to the plate and release.
    s = await xr.state();
    const off = v.sub(s.objects[0].pos, sideManip(s, 'right').position);
    const target = [r.g.plate[0], r.g.plate[1] + r.g.size / 2 + 0.004, r.g.plate[2]];
    await xr.movePointTo('controller', 'right', v.sub(v.add(target, [0, 0.15, 0]), off), { steps: 30 });
    await xr.movePointTo('controller', 'right', v.sub(target, off), { steps: 14 });
    await xr.setButton('right', 'trigger', 0); await xr.frames(4);
    await xr.movePointTo('controller', 'right', v.add(target, [0, 0.3, 0.2]), { steps: 16 });
    const done = await waitFor(xr, (st) => st.completed, 288);
    t.check('after locomotion: level still completes', !!done, JSON.stringify((await xr.state()).check));
    // Poke a console button after having moved.
    const btn = await xr.consoleButton('menu');
    await xr.setController('left', { quat: quatFromEuler(-1.0, 0, 0) });
    await xr.movePointTo('controller', 'left', v.add(btn.top, v.scale(btn.up, 0.1)), { what: 'tip', steps: 24 });
    await xr.movePointTo('controller', 'left', v.add(btn.top, v.scale(btn.up, -0.012)), { what: 'tip', steps: 10 });
    s = await xr.state();
    t.check('after locomotion: poking "Menu" with the left controller works', s.mode === 'menu', s.mode);
    // Hands cannot move at all.
    t.note('Hand tracking has no locomotion or turning at all (sticks only): with hands the player can reach only what is within a step of the spawn point.');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('13-session-end-reenter', 'End the session while holding the cube, re-enter: everything works again', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const r = await controllerGrabCube(xr, t, 'squeeze');
    t.check('cube grabbed before leaving', r.held === 'weight');
    const c0 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [0, 0.25, 0]) }, 14);
    // Walk away a little so the rig is not at the origin when the session ends.
    await xr.setThumbstick('left', 1, 0); await xr.frames(20); await xr.setThumbstick('left', 0, 0); await xr.frames(2);
    await xr.exitVR();
    let s = await xr.state();
    t.check('session ended: not presenting', !s.presenting);
    t.check('session ended: HTML overlay is back', !s.overlayHidden);
    t.check('session ended: nothing is still held', s.holds === 0, String(s.holds));
    t.check('session ended: rig is back at the origin', v.len(s.rig.pos) < 1e-6 && Math.abs(s.rig.yaw) < 1e-6, f3(s.rig.pos));
    await xr.frames(40);
    s = await xr.state();
    t.check('dropped cube fell back onto the bench or floor (not hanging in the air)', s.objects[0].speed < 0.2 && s.objects[0].pos[1] < 0.95, `${f3(s.objects[0].pos)} speed ${s.objects[0].speed.toFixed(2)}`);
    await xr.eyeShot(path.join(SHOT_DIR, `${t.id}-desktop-after-exit.png`));
    const framesBefore = s.xrFrames;
    // Re-enter.
    await xr.setButton('right', 'squeeze', 0);
    await xr.enterVR();
    await xr.setHead(HEAD, quatFromEuler(-0.2, 0, 0));
    await restControllers(xr);
    await xr.frames(30);
    s = await xr.state();
    t.check('re-entered: presenting again', s.presenting && s.xrFrames > framesBefore);
    t.check('re-entered: still in level 1', s.mode === 'level' && s.index === 0, `${s.mode} ${s.index}`);
    t.check('re-entered: two tracked controllers', s.manips.filter((m) => m.mode === 'controller' && m.tracked && m.active).length === 2, JSON.stringify(s.manips.map((m) => [m.side, m.mode, m.tracked, m.active])));
    const vis = await xr.visuals();
    t.check('re-entered: controller models are shown', vis.slots.every((sl) => sl.gripVisible && sl.controllerModelMeshes > 0), JSON.stringify(vis.slots.map((sl) => [sl.gripVisible, sl.controllerModelMeshes])));
    t.check('re-entered: no primitive fallback controller drawn on top of the model', vis.slots.every((sl) => !sl.fallbackControllerVisible), JSON.stringify(vis.slots.map((sl) => sl.fallbackControllerVisible)));
    await t.shot(xr, 'reentered');
    const r2 = await controllerGrabCube(xr, t, 'squeeze');
    t.check('re-entered: the cube can be grabbed again', r2.held === 'weight', `held=${r2.held} hovered=${r2.hovered}`);
    await look(xr, r2.g.cube);
    await t.shot(xr, 'reentered-grab');
    // Third time: mixed reality.
    await xr.setButton('right', 'squeeze', 0); await xr.frames(3);
    await xr.exitVR();
    await xr.enterVR({ mode: 'ar' });
    await xr.setHead(HEAD, quatFromEuler(-0.5, 0, 0));
    await restControllers(xr);
    s = await xr.state();
    t.check('mixed reality session starts', s.presenting && s.session.blend !== 'opaque', s.session ? s.session.blend : 'no session');
    const roomHidden = await xr.evaluate(() => { const g = window.__game.game.scene.getObjectByName('roomVisuals'); return g ? !g.visible : null; });
    t.check('mixed reality hides the virtual room', roomHidden === true, String(roomHidden));
    await t.shot(xr, 'mixed-reality');
    await xr.exitVR();
    s = await xr.state();
    const roomBack = await xr.evaluate(() => { const g = window.__game.game.scene.getObjectByName('roomVisuals'); return g ? g.visible : null; });
    t.check('leaving mixed reality restores the room', roomBack === true, String(roomBack));
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('14-sandbox', 'Sandbox: open it from the menu, spawn objects from the board, grab one, change gravity, clear', async (t) => {
  const xr = await start();
  try {
    const sb = await xr.regionCenter({ board: 'level-menu', id: 'sandbox' });
    await xr.aimAt('controller', 'right', sb.pos);
    await press(xr, 'right', 'trigger');
    let s = await xr.state();
    t.check('"Laboratorio libero" card opens the sandbox', s.mode === 'sandbox', s.mode);
    const board = s.boards.find((b) => b.name === 'sandbox-board');
    t.check('dispenser board is visible', board && board.visible);
    await xr.frames(6);
    await xr.setHead(HEAD, [0, 0, 0, 1]); await xr.frames(2);
    await t.shot(xr, 'sandbox-forward');
    const spawnItem = async (i) => {
      const c = await xr.regionCenter({ board: 'sandbox-board', id: 'item', data: i });
      await xr.aimAt('controller', 'right', c.pos);
      await press(xr, 'right', 'trigger');
      await xr.frames(10);
    };
    await spawnItem(0);
    s = await xr.state();
    t.check('trigger on "Cubo 1 kg" spawns one object', s.objects.length === 1, `${s.objects.length} objects`);
    for (const i of [6, 3, 9, 11, 5, 7]) await spawnItem(i);
    await xr.frames(100);
    s = await xr.state();
    t.check('seven objects spawned', s.objects.length === 7, `${s.objects.length}`);
    const onBench = s.objects.filter((o) => o.pos[1] > 0.78).length;
    t.data.onBench = onBench;
    t.check('spawned objects come to rest on the bench (at most one rolls off)', onBench >= 6, `${onBench} of ${s.objects.length} on the bench: ${s.objects.map((o) => `${o.kind}@${f3(o.pos)}`).join(' ')}`);
    await xr.setHead(HEAD, quatFromEuler(-0.55, 0, 0)); await xr.frames(2);
    await t.shot(xr, 'sandbox-objects');
    t.data.render = await xr.renderInfo();
    // Pick the first cube by ray.
    const target = s.objects[0];
    await xr.aimAt('controller', 'left', target.pos);
    s = await xr.state();
    const mL = sideManip(s, 'left');
    t.check('spawned cube can be hovered by ray', mL.hovered !== null && mL.hoverDistant, `hovered=${mL.hovered}`);
    await xr.setButton('left', 'trigger', 1); await xr.frames(40);
    s = await xr.state();
    t.check('spawned cube can be pulled to the hand', sideManip(s, 'left').held !== null, String(sideManip(s, 'left').held));
    await xr.setButton('left', 'trigger', 0); await xr.frames(6);
    // Zero gravity.
    const zero = await xr.regionCenter({ board: 'sandbox-board', id: 'gravity', data: 'zero' });
    await xr.aimAt('controller', 'right', zero.pos);
    await press(xr, 'right', 'trigger');
    await xr.frames(72);
    const gY = await xr.evaluate(() => window.__game.physics.world.gravity.y);
    t.check('"Zero-g" chip switches gravity off', gY === 0, String(gY));
    s = await xr.state();
    t.check('objects start to float in zero-g', s.objects.some((o) => o.vel[1] > 0.01), s.objects.map((o) => o.vel[1].toFixed(3)).join(' '));
    await t.shot(xr, 'sandbox-zero-g');
    const clear = await xr.regionCenter({ board: 'sandbox-board', id: 'clear' });
    await xr.aimAt('controller', 'right', clear.pos);
    await press(xr, 'right', 'trigger');
    await xr.frames(6);
    s = await xr.state();
    t.check('"Svuota" removes every object', s.objects.length === 0, `${s.objects.length}`);
    const menu = await xr.regionCenter({ board: 'sandbox-board', id: 'menu' });
    await xr.aimAt('controller', 'right', menu.pos);
    await press(xr, 'right', 'trigger');
    s = await xr.state();
    t.check('"Menu" chip returns to the menu', s.mode === 'menu', s.mode);
    const g2 = await xr.evaluate(() => window.__game.physics.world.gravity.y);
    t.check('gravity is back to Earth after leaving the sandbox', Math.abs(g2 + 9.82) < 1e-6, String(g2));
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('15-throw-hand', 'Hands: pinch a ball and throw it', async (t) => {
  const xr = await start({ query: 'level=1' });
  try {
    await xr.useHands();
    await restHands(xr);
    let s = await xr.state();
    const idx = 1;
    const ball = s.objects[idx].pos;
    await xr.movePointTo('hand', 'right', v.add(ball, [0, 0.25, 0.05]), { steps: 20, settle: 8 });
    await xr.movePointTo('hand', 'right', v.add(ball, [0, 0.06, 0]), { steps: 14, settle: 10 });
    s = await xr.state();
    const pushed = v.dist(s.objects[idx].pos, ball);
    t.check('reaching for the ball does not roll it away', pushed < 0.015, `ball moved ${cm(pushed)}`);
    await pinchRamp(xr, 'right', 0, 1, 8);
    await xr.frames(3);
    s = await xr.state();
    if (t.check('pinch grabs the ball', sideManip(s, 'right').held === 'ball', `held=${sideManip(s, 'right').held}, ball moved ${cm(v.dist(s.objects[idx].pos, ball))}`)) {
      await xr.moveInput('hand', 'right', { pos: [0.15, 1.15, -0.1] }, 24);
      await xr.frames(6);
      const dir = v.norm([0, 0.45, -1]);
      let pos = (await xr.getHand('right')).pos;
      const speeds = [0.5, 1, 1.5, 2, 2.5, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 1, 0.3];
      const releaseAt = 8;   // the fingers start opening here and take 3 frames
      let release = null;
      for (let i = 0; i < speeds.length; i++) {
        pos = v.add(pos, v.scale(dir, speeds[i] / 72));
        const pinch = i < releaseAt ? 1 : Math.max(0, 1 - (i - releaseAt + 1) / 3);
        await xr.setHand('right', { pos, pinch });
        await xr.frames(1);
        if (!release && i >= releaseAt) {
          const st = await xr.state();
          if (!st.objects[idx].held) release = { vel: st.objects[idx].vel, speed: st.objects[idx].speed, frame: i };
        }
      }
      if (t.check('ball leaves the hand when the fingers open', !!release)) {
        const cos = v.dot(v.norm(release.vel), dir);
        t.data.release = { ...release, cos };
        t.check('thrown along the hand\'s direction (within 10°)', cos > 0.985, `angle ${(Math.acos(Math.min(1, cos)) * 180 / Math.PI).toFixed(1)}°, v=${f3(release.vel)}`);
        t.check('speed within −20%/+25% of the hand\'s 3.0 m/s', release.speed > 2.4 && release.speed < 3.75, `${release.speed.toFixed(2)} m/s`);
      }
    }
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('16-ergonomics', 'From the spawn point: can the player reach and read what the game asks them to use?', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const s = await xr.state();
    const g = await level0Geometry(xr);
    const reachOf = (p) => Math.min(v.dist(p, shoulder('left')), v.dist(p, shoulder('right')));
    // 1. Things on the bench.
    const cubeReach = reachOf(g.cube), plateReach = reachOf(g.plate);
    t.data.cubeReach = cubeReach; t.data.plateReach = plateReach;
    t.check(`tutorial cube within arm's reach (${ARM_REACH} m) without leaning`, cubeReach <= ARM_REACH, `${cubeReach.toFixed(2)} m from the nearer shoulder (bench top at 0.80 m, cube 0.60 m in front)`);
    t.check('tutorial plate within arm\'s reach without leaning', plateReach <= ARM_REACH, `${plateReach.toFixed(2)} m`);
    const bench = await xr.evaluate(() => {
      const G = window.__game, T = G.THREE;
      const b = new T.Box3().setFromObject(G.game.scene.getObjectByName('benchWood'));
      return { min: b.min.toArray(), max: b.max.toArray() };
    });
    t.data.bench = bench;
    t.note(`bench top y=0.80 m; its near edge is ${(-bench.max[2]).toFixed(2)} m in front of the player's body centre and its far edge ${(-bench.min[2]).toFixed(2)} m away`);
    const farCorner = reachOf([0.6, 0.85, -0.9]);
    t.check('far corners of the bench (±0.6, −0.9) reachable without stepping', farCorner <= ARM_REACH + 0.25, `${farCorner.toFixed(2)} m from the shoulder even leaning 25 cm`);
    // 2. Console.
    for (const name of ['prec', 'reset', 'succ', 'menu', 'aiuto']) {
      const b = await xr.consoleButton(name);
      t.data['console-' + name] = reachOf(b.top);
    }
    const worst = Math.max(...['prec', 'reset', 'succ', 'menu', 'aiuto'].map((n) => t.data['console-' + n]));
    t.check('console buttons within arm\'s reach', worst <= ARM_REACH, `farthest button ${worst.toFixed(2)} m from the shoulder`);
    // 3. Info panel: is it in view while working at the bench?
    const panel = s.boards.find((b) => b.name === 'info-panel');
    const az = Math.atan2(-panel.pos[0], -panel.pos[2]) * 180 / Math.PI;
    const half = Math.atan2(panel.width / 2, v.dist(panel.pos, HEAD)) * 180 / Math.PI;
    t.data.panelAzimuthDeg = az; t.data.panelHalfWidthDeg = half;
    t.check('instructions panel is readable without turning the head more than 30°', Math.abs(az) - half < 30 && Math.abs(az) < 40, `panel centre is ${Math.abs(az).toFixed(0)}° to the ${az > 0 ? 'left' : 'right'} (spans ${(Math.abs(az) - half).toFixed(0)}°…${(Math.abs(az) + half).toFixed(0)}°)`);
    // 4. Text sizes (angular height of a capital letter as seen from the head; Quest Pro ≈ 20 px/°).
    const text = await xr.evaluate(() => {
      const G = window.__game, T = G.THREE, game = G.game;
      const head = new T.Vector3(0, 1.6, 0);
      const out = [];
      const deg = (h, d) => 2 * Math.atan2(h / 2, d) * 180 / Math.PI;
      // Console button labels: find label meshes under the persistent console group.
      const btn = game.btnHint;
      const p = new T.Vector3(); btn.group.getWorldPosition(p);
      let labelH = null;
      btn.group.traverse((o) => { if (o.isMesh && o.geometry && o.geometry.type === 'PlaneGeometry') { const b = new T.Box3().setFromObject(o); labelH = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z); labelH = o.geometry.parameters.height; } });
      if (labelH) out.push({ what: 'console button label ("? Aiuto")', capDeg: deg(labelH * 0.55 * 0.7, p.distanceTo(head)), distance: p.distanceTo(head) });
      const panel = game.panel, menu = game.menu;
      const pp = new T.Vector3(); panel.mesh.getWorldPosition(pp);
      const mp = new T.Vector3(); menu.mesh.getWorldPosition(mp);
      const px = (board, px, pos) => deg((px * 0.7) * (board.height / board.H), pos.distanceTo(head));
      out.push({ what: 'info panel body text (42 px)', capDeg: px(panel, 42, pp), distance: pp.distanceTo(head) });
      out.push({ what: 'info panel status line (40 px)', capDeg: px(panel, 40, pp), distance: pp.distanceTo(head) });
      out.push({ what: 'menu card title (≈25 px after scaling)', capDeg: px(menu, 25, mp), distance: mp.distanceTo(head) });
      out.push({ what: 'menu card "Bloccato" / best time (≈19 px)', capDeg: px(menu, 19, mp), distance: mp.distanceTo(head) });
      out.push({ what: 'menu subtitle (32 px)', capDeg: px(menu, 32, mp), distance: mp.distanceTo(head) });
      return out;
    });
    t.data.text = text;
    for (const e of text) t.check(`${e.what} is at least 0.6° tall (≈12 px on a Quest Pro)`, e.capDeg >= 0.6, `${e.capDeg.toFixed(2)}° at ${e.distance.toFixed(2)} m`);
    await xr.setHead(HEAD, quatFromEuler(-0.45, 0, 0)); await xr.frames(2);
    await t.shot(xr, 'working-view-bench');
    await look(xr, [-0.86, 1.3, -0.68]);
    await t.shot(xr, 'panel');
    const b = await xr.consoleButton('reset');
    await look(xr, b.top);
    await t.shot(xr, 'console');
    await xr.setHead(HEAD, quatFromEuler(0, Math.PI, 0)); await xr.frames(2);
    await t.shot(xr, 'behind');
    await xr.setHead(HEAD, quatFromEuler(0, Math.PI / 2, 0)); await xr.frames(2);
    await t.shot(xr, 'left');
    await xr.setHead(HEAD, quatFromEuler(0, -Math.PI / 2, 0)); await xr.frames(2);
    await t.shot(xr, 'right');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('17-render-budget', 'Draw calls, triangles, shader compiles and frame-rate request per scene', async (t) => {
  const xr = await start();
  try {
    const BUDGET_CALLS = 150;       // per stereo frame (both eyes + shadow pass), three.js on a Quest at 72–90 Hz
    const BUDGET_TRIS = 300000;     // per stereo frame
    const rows = [];
    const menu = await xr.renderInfo();
    rows.push({ scene: 'menu', ...menu });
    const count = await xr.evaluate(() => window.__game.levels.length);
    let programs = menu.programs;
    let newProgramsTotal = 0;
    const hitches = [];
    for (let i = 0; i < count; i++) {
      const title = await xr.evaluate((k) => { window.__game.load(k); return window.__game.game.def.title; }, i);
      await xr.frames(4);
      const info = await xr.renderInfo();
      const fresh = info.programs - programs;
      if (fresh > 0) { newProgramsTotal += fresh; hitches.push(`${i + 1} ${title}: +${fresh}`); }
      programs = info.programs;
      rows.push({ scene: `${i + 1} ${title}`, ...info });
      await xr.setHead(HEAD, quatFromEuler(-0.45, 0, 0)); await xr.frames(2);
      await xr.eyeShot(path.join(SHOT_DIR, `${t.id}-level-${String(i + 1).padStart(2, '0')}.png`));
    }
    t.data.rows = rows;
    for (const r of rows) t.note(`${r.scene.padEnd(24)} calls ${String(r.calls).padStart(4)}  tris ${String(r.triangles).padStart(7)}  programs ${r.programs}  textures ${r.textures}`);
    const worstCalls = rows.reduce((a, b) => (b.calls > a.calls ? b : a));
    const worstTris = rows.reduce((a, b) => (b.triangles > a.triangles ? b : a));
    t.check(`draw calls per stereo frame ≤ ${BUDGET_CALLS} in every scene`, worstCalls.calls <= BUDGET_CALLS, `worst: "${worstCalls.scene}" with ${worstCalls.calls} (${rows.filter((r) => r.calls > BUDGET_CALLS).length} of ${rows.length} scenes over budget)`);
    t.check(`triangles per stereo frame ≤ ${BUDGET_TRIS}`, worstTris.triangles <= BUDGET_TRIS, `worst: "${worstTris.scene}" with ${worstTris.triangles}`);
    t.check('no shader program is compiled when a level is first opened (each compile is a visible hitch in the headset)', newProgramsTotal === 0, `${newProgramsTotal} new programs: ${hitches.join(', ')}`);
    const fr = (await xr.state()).session.frameRate;
    t.check('session runs at the 72 Hz the frame budget was set for', fr === 72, `the session runs at ${fr} Hz = ${(1000 / fr).toFixed(1)} ms per frame instead of 13.9 ms (72 Hz has to be requested with updateTargetFrameRate(72) when the runtime starts at 90)`);
    const cfg = await xr.evaluate(() => {
      const r = window.__game.renderer;
      let sun = null; window.__game.game.scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow) sun = o; });
      const gl = r.getContext();
      const base = r.xr.getBaseLayer ? r.xr.getBaseLayer() : null;
      return {
        shadowMap: sun ? [sun.shadow.mapSize.x, sun.shadow.mapSize.y] : null, shadowType: r.shadowMap.type, shadowAutoUpdate: r.shadowMap.autoUpdate,
        toneMapping: r.toneMapping, antialias: gl.getContextAttributes().antialias,
        framebuffer: base ? [base.framebufferWidth, base.framebufferHeight] : null,
      };
    });
    t.data.config = cfg;
    t.note(`renderer: shadow map ${cfg.shadowMap}, type ${cfg.shadowType}, antialias ${cfg.antialias}, toneMapping ${cfg.toneMapping}`);
    // What every pixel costs: lights, material models, transparency, texture memory (last level loaded = the heaviest).
    const inv = await xr.evaluate(() => {
      const G = window.__game, scene = G.game.scene;
      const shown = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
      const mats = {}, lights = [], tex = new Set();
      let drawables = 0, transparent = 0, casters = 0, texBytes = 0, biggest = 0;
      scene.traverse((o) => {
        if (o.isLight) { lights.push(o.type.replace('Light', '') + (o.castShadow ? '+shadow' : '')); return; }
        if (!(o.isMesh || o.isPoints || o.isLine) || !shown(o)) return;
        drawables++;
        if (o.castShadow) casters++;
        for (const m of [].concat(o.material)) {
          if (!m) continue;
          mats[m.type] = (mats[m.type] || 0) + 1;
          if (m.transparent) transparent++;
          for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'bumpMap']) {
            const x = m[k];
            if (!x || !x.image || tex.has(x.uuid)) continue;
            tex.add(x.uuid);
            const w = x.image.width || 0, h = x.image.height || 0;
            biggest = Math.max(biggest, w, h);
            texBytes += w * h * 4 * (x.generateMipmaps ? 4 / 3 : 1);
          }
        }
      });
      return { lights, mats, drawables, transparent, casters, textures: tex.size, texMB: texBytes / 1048576, biggest, environment: !!scene.environment, fog: !!scene.fog };
    });
    t.data.inventory = inv;
    const pbr = (inv.mats.MeshStandardMaterial || 0) + (inv.mats.MeshPhysicalMaterial || 0);
    t.note(`"${rows[rows.length - 1].scene}": ${inv.drawables} visible drawables (${inv.casters} shadow casters, ${inv.transparent} transparent), materials ${JSON.stringify(inv.mats)}, lights [${inv.lights.join(', ')}], image-based lighting ${inv.environment}, fog ${inv.fog}, ${inv.textures} textures ≈ ${inv.texMB.toFixed(0)} MB (largest side ${inv.biggest} px)`);
    t.check('cheap materials: at most 10% of the visible meshes use the PBR shader (MeshStandard/Physical)', pbr <= inv.drawables * 0.1, `${pbr} of ${inv.drawables} drawables are PBR, lit by ${inv.lights.length} lights${inv.environment ? ' + an environment map' : ''}, with ACES tone mapping, fog and PCF shadows, at native resolution (framebuffer scale 1.0, 4× MSAA)`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('18-held-object-smoothness', 'A held object is drawn rigidly on the hand every frame (no stutter) and shadows are not redrawn needlessly', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const r = await controllerGrabCube(xr, t, 'squeeze');
    t.check('cube grabbed', r.held === 'weight');
    const c0 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [0, 0.2, 0]) }, 16);
    await xr.frames(10);
    // Count shadow-map redraws while things happen.
    await xr.evaluate(() => {
      const sm = window.__game.renderer.shadowMap;
      const H = window.__xrh;
      H.shadowRedraws = 0;
      let val = sm.needsUpdate;
      Object.defineProperty(sm, 'needsUpdate', { configurable: true, get: () => val, set: (x) => { if (x) H.shadowRedraws++; val = x; } });
    });
    const sweep = async (label, hz, speed) => {
      await xr.setFrameStep(1000 / hz);
      await xr.frames(6);
      const p0 = (await xr.getController('right')).pos;
      await xr.evaluate(() => { window.__xrh.shadowRedraws = 0; });
      await startRecorder(xr, 'right', 0);
      const n = Math.min(48, Math.round((0.6 * hz) / speed));   // at most 0.6 m, so the cube never reaches the console
      for (let i = 1; i <= n; i++) {
        await xr.setController('right', { pos: v.add(p0, [(speed / hz) * i, 0, 0]) });
        await xr.frames(1);
      }
      const rows = await stopRecorder(xr);
      const redraws = await xr.evaluate(() => window.__xrh.shadowRedraws);
      // Skip the acceleration at the start: judge the steady part.
      const steady = rows.slice(Math.min(12, Math.floor(rows.length / 3)));
      const offs = steady.map((x) => v.sub(x.mesh, x.hand));
      const mean = offs.reduce((a, b) => v.add(a, b), [0, 0, 0]).map((x) => x / offs.length);
      const dev = offs.map((o) => v.dist(o, mean));
      const jitter = Math.max(...dev);
      const lag = mean[0] - r.offset[0];
      const steps = steady.map((x) => x.steps);
      t.data[label] = { jitter, lagX: lag, steps: steps.join(''), shadowRedraws: redraws, frames: rows.length };
      await xr.moveInput('controller', 'right', { pos: p0 }, 30);
      return { jitter, lag, steps, redraws, n: rows.length };
    };
    const a = await sweep('72Hz-1ms', 72, 1.0);
    t.check('72 Hz, hand at 1 m/s: held cube wobbles < 3 mm relative to the hand', a.jitter < 0.003, `frame-to-frame wobble up to ${(a.jitter * 1000).toFixed(1)} mm, steady lag ${(a.lag * 1000).toFixed(1)} mm; physics steps per frame: ${a.steps.join('')}`);
    const b = await sweep('90Hz-1ms', 90, 1.0);
    t.check('90 Hz, hand at 1 m/s: held cube wobbles < 3 mm relative to the hand', b.jitter < 0.003, `wobble up to ${(b.jitter * 1000).toFixed(1)} mm, steady lag ${(b.lag * 1000).toFixed(1)} mm; physics steps per frame: ${b.steps.join('')}`);
    t.check('while an object is carried the shadow map is not re-rendered every frame', a.redraws < a.n * 0.6, `${a.redraws} shadow-map renders in ${a.n} frames (1024² PCF, every caster redrawn)`);
    await xr.setFrameStep(1000 / 72);
    // A missed frame (the headset drops to half rate for a moment).
    await xr.setFrameStep(1000 / 36);
    const c = await sweep('36Hz-1ms', 36, 1.0);
    t.note(`at 36 fps (missed frames) the game runs ${c.steps.join('')} physics steps per frame; wobble ${(c.jitter * 1000).toFixed(1)} mm`);
    await xr.setFrameStep(1000 / 72);
    // Idle scene: nothing moves → no shadow redraws at all.
    await xr.setButton('right', 'squeeze', 0);
    await xr.frames(200);
    await xr.evaluate(() => { window.__xrh.shadowRedraws = 0; });
    await xr.frames(144);
    const idle = await xr.evaluate(() => window.__xrh.shadowRedraws);
    t.data.idleShadowRedraws = idle;
    t.check('idle level: shadow map is re-rendered at most ~twice in 2 s', idle <= 3, `${idle} shadow-map renders in 144 idle frames`);
    const perf = await xr.perf({ reset: true });
    t.note(`JS cost of the frame callback without drawing (desktop CPU): avg ${perf.avgMs.toFixed(2)} ms, max ${perf.maxMs.toFixed(1)} ms over ${perf.n} frames`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('19-heavy-object-follow', 'Heavier objects: how far behind the hand do they trail?', async (t) => {
  const xr = await start();
  try {
    await xr.evaluate(() => window.__game.game.startSandbox());
    await xr.frames(6);
    const spawn = async (id) => xr.evaluate((itemId) => {
      const G = window.__game;
      const sb = G.game.sandbox;
      const list = sb.board.regions.filter((r) => r.id === 'item');
      // find by label through a spawn of the matching SANDBOX item index
      const idx = { 'cubo-1': 0, 'cubo-2': 1, 'cubo-3': 2, 'cubo-5': 3 }[itemId];
      sb.board.onSelect(list[idx]);
      return G.game.props.dynamics.length - 1;
    }, id);
    for (const [id, mass] of [['cubo-1', 1], ['cubo-3', 3], ['cubo-5', 5]]) {
      const oi = await spawn(id);
      await xr.frames(90);
      let s = await xr.state();
      const o = s.objects[oi];
      await xr.setController('right', { quat: REACH_Q });
      await xr.movePointTo('controller', 'right', v.add(o.pos, [0, 0.3, 0.05]), { steps: 20 });
      await xr.movePointTo('controller', 'right', v.add(o.pos, [0, 0.07, 0]), { steps: 14 });
      await xr.setButton('right', 'squeeze', 1); await xr.frames(3);
      s = await xr.state();
      if (!t.check(`${mass} kg cube grabbed`, sideManip(s, 'right').held === 'weight', String(sideManip(s, 'right').held))) continue;
      const c0 = (await xr.getController('right')).pos;
      await xr.moveInput('controller', 'right', { pos: v.add(c0, [0, 0.25, 0.1]) }, 24);
      await xr.frames(20);
      s = await xr.state();
      const rest = v.sub(s.objects[oi].pos, sideManip(s, 'right').position);
      const p0 = (await xr.getController('right')).pos;
      await startRecorder(xr, 'right', oi);
      // Quick sideways move: 0 → 2 m/s within 4 frames, 16 frames at speed, stop dead.
      let x = 0;
      const speeds = [0.5, 1, 1.5, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (const sp of speeds) { x -= sp / 72; await xr.setController('right', { pos: v.add(p0, [x, 0, 0]) }); await xr.frames(1); }
      const rows = await stopRecorder(xr);
      let maxLag = 0, overshoot = 0, settleFrames = null;
      rows.forEach((row, i) => {
        const d = v.sub(v.sub(row.mesh, row.hand), rest);
        maxLag = Math.max(maxLag, d[0]);
        if (i >= 16) { overshoot = Math.max(overshoot, -d[0]); if (settleFrames === null && Math.abs(d[0]) < 0.005) settleFrames = i - 16; }
      });
      t.data[`${mass}kg`] = { maxLag, overshoot, settleFrames };
      t.check(`${mass} kg cube trails a 2 m/s hand by < 5 cm`, maxLag < 0.05, `trails by up to ${cm(maxLag)}, overshoots ${cm(overshoot)} when the hand stops, settles after ${settleFrames} frames`);
      await xr.setButton('right', 'squeeze', 0); await xr.frames(40);
    }
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('20-free-object-smoothness', 'A free-flying object moves evenly from frame to frame (render interpolation at 72 / 90 Hz)', async (t) => {
  const xr = await start();
  try {
    const oi = await xr.evaluate(() => {
      const G = window.__game, g = G.game;
      g.startSandbox();
      g.sandbox.setGravity('zero');
      const ball = g.sandbox.board.regions.filter((r) => r.id === 'item')[6];   // "Palla"
      g.sandbox.board.onSelect(ball);
      return g.props.dynamics.length - 1;
    });
    await xr.frames(6);
    const run = async (hz) => {
      await xr.setFrameStep(1000 / hz);
      await xr.evaluate(async (rate) => { try { await window.xrd.activeSession.updateTargetFrameRate(rate); } catch (e) { /* optional */ } }, hz);
      await xr.evaluate((i) => {
        const G = window.__game, b = G.game.props.dynamics[i].body;
        b.linearDamping = 0;
        b.position.set(-0.5, 1.45, -0.55); b.velocity.set(1, 0, 0); b.angularVelocity.set(0, 0, 0);
        b.wakeUp(); G.physics.snap(b);
      }, oi);
      await xr.frames(5);
      await startRecorder(xr, 'right', oi);
      await xr.frames(40);
      const rows = await stopRecorder(xr);
      const dx = [];
      for (let i = 1; i < rows.length; i++) dx.push(rows[i].mesh[0] - rows[i - 1].mesh[0]);
      const mean = dx.reduce((a, b) => a + b, 0) / dx.length;
      const worst = Math.max(...dx.map((d) => Math.abs(d - mean))) / mean;
      t.data[`${hz}Hz`] = { meanMm: mean * 1000, unevenness: worst, steps: rows.map((r) => r.steps).join('') };
      t.check(`${hz} Hz: a ball flying at 1 m/s advances by the same amount every frame (±5%)`, worst < 0.05,
        `mean ${(mean * 1000).toFixed(2)} mm/frame (ideal ${(1000 / hz).toFixed(2)}), worst frame off by ${(worst * 100).toFixed(1)}%; physics steps per frame ${rows.slice(0, 24).map((r) => r.steps).join('')}`);
    };
    await run(72);
    await run(90);
    await xr.setFrameStep(1000 / 72);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('21-hitches', 'Texture uploads and shader compiles while playing (each one is a dropped frame on a Quest)', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const fmt = (g) => `${g.links} shader links, ${g.texUploads} texture uploads (${(g.texPixels / 1e6).toFixed(2)} Mpx${g.uploads.length ? ': ' + [...new Set(g.uploads)].slice(0, 6).join(', ') : ''}), ${g.mipmaps} mipmap generations in ${g.frames} frames`;
    const big = (g) => g.uploads.filter((u) => { const [w, h] = u.split('x').map(Number); return w * h >= 128 * 128; }).length;
    const measure = async (label, during, frames = 30) => {
      const g = await xr.glStats(during ? { during } : { frames });
      t.data[label] = g;
      return g;
    };
    await xr.frames(20);
    // (a) Nothing happening.
    let g = await measure('idle-level', null, 30);
    t.check('idle level: no texture upload, no shader compile', g.links === 0 && big(g) === 0, fmt(g));
    // (b) Hover the cube, grab it, carry it.
    const geo = await level0Geometry(xr);
    g = await measure('first-grab', async () => {
      await xr.aimAt('controller', 'right', geo.cube);
      await xr.frames(4);
      await xr.setButton('right', 'trigger', 1);
      await xr.frames(24);
      const c = await xr.getController('right');
      await xr.moveInput('controller', 'right', { pos: v.add(c.pos, [0.1, 0.1, 0]) }, 8);
      await xr.setButton('right', 'trigger', 0);
      await xr.frames(6);
    });
    t.check('first hover + distance grab + release: no shader compile, no texture upload', g.links === 0 && big(g) === 0, fmt(g));
    // (c) First hint (panel redraw).
    g = await measure('first-hint', async () => { await xr.evaluate(() => window.__game.game.showHint()); await xr.frames(6); });
    t.note(`showing a hint: ${fmt(g)}`);
    t.check('showing a hint re-uploads at most one panel texture', g.links === 0 && big(g) <= 1, fmt(g));
    // (d) Level completes: confetti + results panel.
    g = await measure('level-complete', async () => {
      await xr.evaluate(() => { const G = window.__game; const p = G.game.props.plates[0]; G.tools.place(G.game.props.dynamics[0], [p.position.x, p.top + 0.05, p.position.z]); });
      await waitFor(xr, (s) => s.completed, 200, 4);
      await xr.frames(12);
    });
    t.check('level completion (confetti, results panel): no shader compile', g.links === 0, fmt(g));
    t.note(`level completion: ${fmt(g)}`);
    // (e) Loading the next level from inside the headset.
    g = await measure('load-level-2', async () => { await xr.evaluate(() => window.__game.load(1)); await xr.frames(10); });
    t.check('opening the next level: no shader compile', g.links === 0, fmt(g));
    t.note(`opening level 2: ${fmt(g)}`);
    // (f) Back to the menu and sweeping the ray over the cards.
    g = await measure('menu-hover', async () => {
      await xr.evaluate(() => window.__game.game.showMenu());
      await xr.frames(6);
      await xr.evaluate(() => window.__xrh.resetGl());
      for (const i of [0, 1, 2, 3, 4, 5, 11, 10, 9]) {
        const c = await xr.regionCenter({ board: 'level-menu', id: 'level', data: i });
        await xr.aimAt('controller', 'right', c.pos, { settle: 1 });
      }
    });
    t.check('sweeping the ray across menu cards: no texture upload, no shader compile', g.links === 0 && big(g) === 0, fmt(g));
    // (g) Putting the controllers down: hands appear for the first time.
    g = await measure('first-hands', async () => {
      await xr.useHands();
      await restHands(xr);
      for (let i = 0; i < 12; i++) { if ((await xr.visuals()).slots.every((sl) => sl.handModelMeshes > 0)) break; await xr.frames(4); }
      await xr.frames(8);
    });
    const boneOnly = g.uploads.every((u) => { const [w, h] = u.split('x').map(Number); return w * h < 128 * 128; });
    t.check('first appearance of the hands: no shader compile', g.links === 0, fmt(g));
    t.note(`hands: ${fmt(g)}${boneOnly ? ' — only the small per-frame bone textures' : ''}`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('22-push-with-controller', 'Physical presence: the controller tip nudges and swats objects', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const g = await level0Geometry(xr);
    const pushOnce = async (label, speed, expect) => {
      await xr.evaluate(() => window.__game.load(0));
      await xr.frames(10);
      await xr.setController('right', { pos: [0.3, 1.3, -0.3], quat: REACH_Q });
      await xr.frames(4);
      const side = [g.cube[0] + 0.14, g.cube[1], g.cube[2]];
      await xr.movePointTo('controller', 'right', v.add(side, [0, 0.15, 0]), { what: 'tip', steps: 16 });
      await xr.movePointTo('controller', 'right', side, { what: 'tip', steps: 12 });
      const c = await xr.getController('right');
      const n = Math.max(4, Math.round((0.24 / speed) * 72));
      await xr.moveInput('controller', 'right', { pos: v.add(c.pos, [-0.24, 0, 0]) }, n);   // the tip travels straight through the cube
      await xr.frames(30);
      const s = await xr.state();
      const moved = g.cube[0] - s.objects[0].pos[0];
      t.data[label] = moved;
      t.check(`${label}: the cube is pushed along (≥ ${expect} cm)`, moved >= expect / 100, `cube moved ${cm(moved)}; tip travelled 24 cm at ${speed} m/s through where the cube stands (hovered=${sideManip(s, 'right').hovered})`);
      return moved;
    };
    await pushOnce('slow push with the controller tip', 0.3, 5);
    await look(xr, g.cube);
    await t.shot(xr, 'after-slow-push');
    await pushOnce('fast swat with the controller', 2.0, 5);
    t.note('The tip is solid whenever nothing is held, the trigger is not touched and the tip is not just resting on what the hand is about to grab (2.5 cm of slack into a near-hovered object).');
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('23-hand-distance-grab', 'Hands: point at the cube from a distance, pinch, it flies to the hand; open → it drops', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.useHands();
    await xr.setHand('left', { pos: [-0.2, 1.1, -0.25], quat: HAND_Q, pose: 'default', pinch: 0 });
    await xr.setHand('right', { pos: [0.22, 1.2, -0.2], quat: quatFromEuler(-0.5, 0, 0), pose: 'default', pinch: 0 });
    await xr.frames(12);
    const g = await level0Geometry(xr);
    await xr.aimAt('hand', 'right', g.cube, { settle: 6 });
    let s = await xr.state();
    let m = sideManip(s, 'right');
    t.check('cube is hovered by the hand ray', m.hovered === 'weight' && m.hoverDistant, `hovered=${m.hovered} distant=${m.hoverDistant} allowDistant=${m.allowDistant} curl=${m.curl.toFixed(2)}`);
    const vis = await xr.visuals();
    const ray = (vis.pointers['pointer-ray'] || []).find((r) => r.visible);
    const reticle = (vis.pointers['pointer-reticle'] || []).find((r) => r.visible);
    t.check('pointer ray + reticle are drawn from the hand to the cube', !!ray && !!reticle);
    if (ray) {
      const startGap = Math.min(v.dist(ray.start, m.tip), v.dist(ray.start, m.position));
      t.data.rayStartGap = startGap;
      t.check('the ray starts at the fingers (within 6 cm of the pinch point or index tip)', startGap < 0.06, `ray starts ${cm(startGap)} from the fingers (at the runtime's target-ray origin ${f3(m.rayOrigin)}; pinch point ${f3(m.position)})`);
    }
    await look(xr, g.cube);
    await t.shot(xr, 'aim');
    let grabbedAt = null;
    await pinchRamp(xr, 'right', 0, 1, 10, async (p) => { const st = await xr.state(); if (sideManip(st, 'right').held && grabbedAt === null) grabbedAt = p; });
    await xr.frames(40);
    s = await xr.state(); m = sideManip(s, 'right');
    t.check('pinch grabs the cube from a distance', m.held === 'weight', `held=${m.held}`);
    const d = v.dist(s.objects[0].pos, m.position);
    t.check('cube flies to the fingers within 0.6 s', m.held === 'weight' && d < 0.15, `${cm(d)} from the pinch point`);
    await look(xr, m.position);
    await t.shot(xr, 'pulled');
    await pinchRamp(xr, 'right', 1, 0, 6);
    await xr.frames(3);
    s = await xr.state();
    t.check('opening the fingers drops it', sideManip(s, 'right').held === null);
    t.check('dropped with a still hand → falls straight down', Math.hypot(s.objects[0].vel[0], s.objects[0].vel[2]) < 0.3, `velocity 3 frames after release ${f3(s.objects[0].vel)} m/s`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('24-hands-after-locomotion', 'Move with the sticks, put the controllers down: hands stay aligned and can still grab', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.setThumbstick('right', 1, 0); await xr.frames(4); await xr.setThumbstick('right', 0, 0); await xr.frames(4);
    await xr.setThumbstick('left', 0.6, 0.8); await xr.frames(20); await xr.setThumbstick('left', 0, 0); await xr.frames(4);
    const r = await xr.rig();
    t.check('rig has turned and moved', Math.abs(r.yaw) > 0.4 && v.len(r.pos) > 0.2, `yaw ${(r.yaw * 180 / Math.PI).toFixed(0)}°, pos ${f3(r.pos)}`);
    await xr.useHands();
    await restHands(xr);
    let vis = null;
    for (let i = 0; i < 40; i++) { vis = await xr.visuals(); if (vis.slots.every((sl) => sl.handModelMeshes > 0)) break; await xr.frames(6); }
    const s = await xr.state();
    for (const side of ['left', 'right']) {
      const dev = await xr.getHand(side);
      const expect = xrToWorld(r, dev.pos);
      const m = sideManip(s, side);
      const sl = vis.slots.find((x) => x.joints.wrist && v.dist(x.joints.wrist.pos, expect) < 0.25);
      const e1 = v.dist(m.rayOrigin, expect);
      const box = sl && sl.handModelBox;
      const inside = (p) => !!box && p.every((x, k) => x > box.min[k] - 0.025 && x < box.max[k] + 0.025);
      const tipOk = !!sl && v.dist(m.tip, sl.joints['index-finger-tip'].pos) < 0.005;
      t.check(`${side} hand after locomotion: ray origin, fingertip and hand model follow the rig`, e1 < 0.01 && !!sl && inside(sl.joints.wrist.pos) && inside(sl.joints['index-finger-tip'].pos) && tipOk,
        `ray origin off by ${cm(e1)}, model ${sl ? (inside(sl.joints.wrist.pos) ? 'on' : 'OFF') : 'not found near'} the wrist, poke tip ${tipOk ? 'on' : 'OFF'} the index tip`);
    }
    // Grab the cube with a pinch from the new standpoint.
    const g = await level0Geometry(xr);
    const top = [g.cube[0], g.cube[1] + g.size / 2, g.cube[2]];
    await xr.movePointTo('hand', 'right', v.add(top, [0, 0.2, 0]), { steps: 24, settle: 8 });
    await xr.movePointTo('hand', 'right', v.add(top, [0, 0.015, 0]), { steps: 18, settle: 10 });
    await pinchRamp(xr, 'right', 0, 1, 8);
    await xr.frames(4);
    let s2 = await xr.state();
    t.check('pinch grab works after locomotion', sideManip(s2, 'right').held === 'weight', `held=${sideManip(s2, 'right').held} hovered=${sideManip(s2, 'right').hovered}`);
    await look(xr, g.cube);
    await t.shot(xr, 'pinch-after-locomotion');
    const h = await xr.getHand('right');
    await xr.moveInput('hand', 'right', { pos: v.add(h.pos, [0, 0.2, 0]) }, 16);
    await xr.frames(8);
    s2 = await xr.state();
    t.check('cube follows the hand', s2.objects[0].pos[1] > g.cube[1] + 0.15, f3(s2.objects[0].pos));
    await pinchRamp(xr, 'right', 1, 0, 6);
    const rAfter = await xr.rig();
    t.note(`with hands there is no way to turn or move back: the rig stays at yaw ${(rAfter.yaw * 180 / Math.PI).toFixed(0)}°, ${v.len(rAfter.pos).toFixed(2)} m from the spawn point until the controllers are picked up again`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('25-face-buttons', 'A / X held reset the level, B / Y held go to the next one; a tap, or a press while carrying something, does nothing', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const holdButton = async (side, id, n) => { await xr.setButton(side, id, 1); await xr.frames(n); await xr.setButton(side, id, 0); await xr.frames(3); };
    const HOLD = 60;   // 0.83 s: longer than the 0.7 s the game asks for
    const r = await controllerGrabCube(xr, t, 'squeeze');
    t.check('cube grabbed', r.held === 'weight');
    const c0 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [0.2, 0.2, 0]) }, 14);
    await xr.frames(72);
    let s = await xr.state();
    let before = s.elapsed;
    // The A button sits under the thumb of the hand that is squeezing.
    await holdButton('right', 'a-button', HOLD);
    s = await xr.state();
    t.check('A held while carrying something does not reset', s.holds === 1 && sideManip(s, 'right').held === 'weight' && s.elapsed > before, `holds=${s.holds} elapsed ${before.toFixed(1)} → ${s.elapsed.toFixed(1)} s`);
    await xr.setButton('right', 'squeeze', 0); await xr.frames(40);
    s = await xr.state(); before = s.elapsed;
    const dropped = s.objects[0].pos;
    await press(xr, 'right', 'a-button');
    s = await xr.state();
    t.check('a tap on A does nothing', s.elapsed > before && v.dist(s.objects[0].pos, r.g.cube) > 0.05, `elapsed ${before.toFixed(2)} → ${s.elapsed.toFixed(2)} s, cube ${f3(s.objects[0].pos)} (dropped at ${f3(dropped)})`);
    const notice = await xr.evaluate(() => window.__game.game.notice);
    t.check('the tap explains itself in Italian ("Tieni premuto …")', /Tieni premuto/.test(notice || ''), String(notice));
    await holdButton('right', 'a-button', 36);   // 0.5 s: not long enough
    s = await xr.state();
    t.check('A held for 0.5 s does nothing', s.elapsed > before, `elapsed ${s.elapsed.toFixed(2)} s`);
    await holdButton('right', 'a-button', HOLD);
    s = await xr.state();
    t.check('A held for 0.8 s resets the level: cube back at its start', s.holds === 0 && v.dist(s.objects[0].pos, r.g.cube) < 0.02 && s.elapsed < 0.5, `holds=${s.holds} cube ${f3(s.objects[0].pos)} elapsed ${s.elapsed.toFixed(2)} s`);
    await xr.setButton('right', 'a-button', 1); await xr.frames(200); 
    s = await xr.state();
    t.check('keeping A down resets only once', s.elapsed > 2.0, `elapsed ${s.elapsed.toFixed(2)} s after 2.8 s with the button down`);
    await xr.setButton('right', 'a-button', 0); await xr.frames(3);
    const r2 = await controllerGrabCube(xr, t, 'squeeze');
    t.check('cube can be grabbed again after the reset', r2.held === 'weight', `held=${r2.held} hovered=${r2.hovered}`);
    await xr.setButton('right', 'squeeze', 0); await xr.frames(3);
    await holdButton('left', 'x-button', HOLD);
    s = await xr.state();
    t.check('X (left) held also resets', s.mode === 'level' && s.index === 0 && s.elapsed < 0.5, `elapsed ${s.elapsed.toFixed(2)}`);
    await holdButton('right', 'b-button', HOLD);
    s = await xr.state();
    t.check('B does nothing while the next level is locked', s.mode === 'level' && s.index === 0, `${s.mode} ${s.index}`);
    await xr.evaluate(() => { window.__game.game.progress.unlocked = 3; });
    await press(xr, 'right', 'b-button');
    s = await xr.state();
    t.check('a tap on B does not change level', s.index === 0, `index ${s.index}`);
    await holdButton('right', 'b-button', HOLD);
    s = await xr.state();
    t.check('B held opens the next unlocked level', s.index === 1, `index ${s.index}`);
    await holdButton('left', 'y-button', HOLD);
    s = await xr.state();
    t.check('Y (left) held opens the next level too', s.index === 2, `index ${s.index}`);
    // In the menu the face buttons must not do anything.
    await xr.evaluate(() => window.__game.game.showMenu());
    await xr.frames(4);
    await holdButton('right', 'a-button', HOLD);
    await holdButton('right', 'b-button', HOLD);
    s = await xr.state();
    t.check('A / B do nothing in the menu', s.mode === 'menu', s.mode);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('26-hand-to-hand-and-tracking-loss', 'Pass the cube from one controller to the other; a controller that disconnects drops it', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const r = await controllerGrabCube(xr, t, 'squeeze');
    t.check('right hand grabs the cube', r.held === 'weight');
    const c0 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [0.15, 0.22, 0.1]) }, 20);
    await xr.frames(6);
    let s = await xr.state();
    const cube = s.objects[0].pos;
    await xr.setController('left', { quat: REACH_Q });
    await xr.movePointTo('controller', 'left', v.add(cube, [-0.2, 0.05, 0.05]), { steps: 20 });
    await xr.movePointTo('controller', 'left', v.add(cube, [-0.06, 0.0, 0]), { steps: 12 });
    s = await xr.state();
    t.check('the other hand can hover an object that is already held', sideManip(s, 'left').hovered === 'weight', `left hovered=${sideManip(s, 'left').hovered}`);
    await xr.setButton('left', 'squeeze', 1); await xr.frames(4);
    s = await xr.state();
    t.check('left squeeze takes the cube over', sideManip(s, 'left').held === 'weight' && sideManip(s, 'right').held === null && s.holds === 1, `left=${sideManip(s, 'left').held} right=${sideManip(s, 'right').held} holds=${s.holds}`);
    await look(xr, cube);
    await t.shot(xr, 'handed-over');
    await xr.setButton('right', 'squeeze', 0); await xr.frames(4);
    s = await xr.state();
    t.check('letting go with the first hand does not drop it', sideManip(s, 'left').held === 'weight' && s.objects[0].held, `left=${sideManip(s, 'left').held}`);
    // Controller goes to sleep / loses tracking while holding.
    await xr.setConnected('controller', 'left', false);
    await xr.frames(20);
    s = await xr.state();
    t.check('holding controller disconnects → the cube is released', s.holds === 0 && !s.objects[0].held, `holds=${s.holds}`);
    await xr.frames(60);
    s = await xr.state();
    t.check('…and falls instead of hanging in the air', s.objects[0].pos[1] < cube[1] - 0.1, f3(s.objects[0].pos));
    await xr.setButton('left', 'squeeze', 0);
    await xr.setConnected('controller', 'left', true);
    await xr.frames(20);
    s = await xr.state();
    const mL = sideManip(s, 'left');
    t.check('controller reconnects: tracked again, model shown', !!mL && mL.active && mL.tracked && mL.mode === 'controller', JSON.stringify(s.manips.map((m) => [m.side, m.mode, m.active, m.tracked])));
    const vis = await xr.visuals();
    t.check('after reconnecting: two controller models, no leftover fallback', vis.slots.every((sl) => sl.gripVisible && sl.controllerModelMeshes > 0 && !sl.fallbackControllerVisible), JSON.stringify(vis.slots.map((sl) => [sl.gripVisible, sl.controllerModelMeshes, sl.fallbackControllerVisible])));
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('27-level-survey', 'Every level from the spawn point: what is out of reach, and can its buttons be pressed without walking?', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.evaluate(() => { window.__game.game.progress.unlocked = 99; });
    const count = await xr.evaluate(() => window.__game.levels.length);
    const LEAN = 0.25;
    const reachOf = (p) => Math.min(v.dist(p, shoulder('left')), v.dist(p, shoulder('right')));
    let farButtons = 0, rayFail = 0, buttons = 0, farObjects = 0, objects = 0;
    const rows = [];
    for (let i = 0; i < count; i++) {
      const info = await xr.evaluate((k) => {
        const G = window.__game, T = G.THREE;
        G.load(k);
        const out = { title: G.game.def.title, buttons: [], objects: [] };
        for (const btn of G.game.props.buttons) {
          btn.group.updateWorldMatrix(true, true);
          const top = new T.Vector3(0, 0.04, 0).applyMatrix4(btn.group.matrixWorld);
          btn.__presses = 0;
          const orig = btn.onPress;
          btn.onPress = () => { btn.__presses++; };   // count only: do not trigger the level's mechanism
          btn.__orig = orig;
          out.buttons.push(top.toArray());
        }
        for (const e of G.game.props.dynamics) if (G.grab.grabbables.has(e.body)) out.objects.push([e.body.position.x, e.body.position.y, e.body.position.z]);
        return out;
      }, i);
      await xr.frames(6);
      await restControllers(xr);
      const btnRows = [];
      for (let b = 0; b < info.buttons.length; b++) {
        const top = info.buttons[b];
        const reach = reachOf(top);
        await xr.aimAt('controller', 'right', top);
        await press(xr, 'right', 'trigger');
        const pressed = await xr.evaluate((k) => window.__game.game.props.buttons[k].__presses, b);
        // Do not leave anything in the hand if the trigger grabbed something instead.
        const s = await xr.state();
        buttons++;
        if (reach > ARM_REACH + LEAN) farButtons++;
        if (!pressed) rayFail++;
        btnRows.push(`button at ${f3(top)}: ${reach.toFixed(2)} m from the shoulder, ray+trigger ${pressed ? 'presses it' : 'does NOT press it'}${s.holds ? ' (the trigger grabbed an object instead)' : ''}`);
      }
      const far = info.objects.filter((p) => reachOf(p) > ARM_REACH + LEAN).length;
      objects += info.objects.length; farObjects += far;
      rows.push({ level: i + 1, title: info.title, buttons: info.buttons.length, objects: info.objects.length, far });
      t.note(`${String(i + 1).padStart(2)} ${info.title.padEnd(20)} ${info.objects.length} grabbables, ${far} beyond a leaning arm (${(ARM_REACH + LEAN).toFixed(2)} m)${btnRows.length ? ' · ' + btnRows.join(' · ') : ''}`);
    }
    t.data.rows = rows;
    t.check('level buttons ("Via!", "Apri cancello", …) can be pressed by ray + trigger like the console buttons', rayFail === 0, `${rayFail} of ${buttons} level buttons ignore ray + trigger (they only react to a physical poke)`);
    t.check('level buttons are within a leaning arm of the spawn point', farButtons === 0, `${farButtons} of ${buttons} are farther than ${(ARM_REACH + LEAN).toFixed(2)} m from the shoulder`);
    t.note(`${farObjects} of ${objects} grabbable objects across the ${count} levels start beyond a leaning arm: they need the distance grab or a step toward the bench`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('28-ui-does-not-steal-grabs', 'The pointer clicks only on a deliberate aim: not while reaching for an object, not in passing', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const g = await level0Geometry(xr);
    const top = [g.cube[0], g.cube[1] + g.size / 2, g.cube[2]];
    const menuChip = await xr.regionCenter({ board: 'info-panel', id: 'menu' });
    const hintChip = await xr.regionCenter({ board: 'info-panel', id: 'hint' });
    // 1. Hand a few centimetres from the cube (about to grab it) while its ray happens to cross the "Menu" chip.
    await xr.setController('right', { quat: REACH_Q });
    await xr.movePointTo('controller', 'right', v.add(top, [0, 0.07, 0]), { steps: 20 });
    await xr.aimAt('controller', 'right', menuChip.pos, { settle: 8 });
    let s = await xr.state(); let m = sideManip(s, 'right');
    t.data.nearDistance = m.nearDistance;
    t.check('set-up: the hand is within 10 cm of the cube and its ray crosses the "Menu" chip', m.nearDistance !== null && m.nearDistance < 0.1 && m.uiHitDistance !== null, `grab point ${cm(m.nearDistance ?? NaN)} from the cube, board hit at ${m.uiHitDistance === null ? 'none' : m.uiHitDistance.toFixed(2) + ' m'}`);
    t.check('no UI pointer / highlight while reaching for an object', !m.uiAim && !m.dotVisible && !s.boards.find((b) => b.name === 'info-panel').hovered, `uiAim=${m.uiAim} dot=${m.dotVisible}`);
    await press(xr, 'right', 'trigger');
    s = await xr.state();
    t.check('trigger next to the cube does not click the chip behind it', s.mode === 'level', s.mode);
    // 2. A trigger pulled in the same frame the ray lands on a chip is not a click (no dwell).
    await xr.setController('right', REST.right); await xr.frames(6);
    await xr.aimAt('controller', 'right', hintChip.pos, { settle: 8 });
    const aimed = await xr.getController('right');
    s = await xr.state(); m = sideManip(s, 'right');
    t.check('away from the cube the same ray highlights the chip', m.uiAim && m.dotVisible, `uiAim=${m.uiAim} dot=${m.dotVisible}`);
    await xr.setController('right', { quat: REST.right.quat }); await xr.frames(8);
    await xr.setController('right', { quat: aimed.quat });
    await xr.setButton('right', 'trigger', 1); await xr.frames(4);
    await xr.setButton('right', 'trigger', 0); await xr.frames(3);
    s = await xr.state();
    t.check('trigger pulled while the ray sweeps onto a chip does not click it', s.hintLevel === 0, `hintLevel ${s.hintLevel}`);
    // 3. A steady aim followed by the trigger clicks, once.
    await xr.frames(8);
    await press(xr, 'right', 'trigger');
    s = await xr.state();
    t.check('steady aim + trigger clicks the chip', s.hintLevel === 1, `hintLevel ${s.hintLevel}`);
    // 4. An object in front of the board wins the press.
    await xr.evaluate(() => window.__game.load(0)); await xr.frames(10);
    await xr.setController('right', REST.right); await xr.frames(4);
    await xr.aimAt('controller', 'right', g.cube, { settle: 8 });
    await press(xr, 'right', 'trigger', 30);
    s = await xr.state();
    t.check('trigger on a distant object never also clicks UI', s.mode === 'level' && s.hintLevel === 0, `mode=${s.mode} hint=${s.hintLevel}`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('29-hover-outline', 'What a press would grab gets an outline; its own colours are left alone', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const g = await level0Geometry(xr);
    const top = [g.cube[0], g.cube[1] + g.size / 2, g.cube[2]];
    const look3 = () => xr.evaluate(() => {
      const out = [];
      window.__game.game.props.dynamics[0].mesh.traverse((o) => { if (o.isMesh && o.material && o.material.color) out.push([o.material.color.getHex(), o.material.emissive ? o.material.emissive.getHex() : 0, o.material.emissiveIntensity ?? 0]); });
      return JSON.stringify(out);
    });
    const shownOutlines = async () => (await xr.visuals()).outlines.filter((o) => o.visible).length;
    const mat0 = await look3();
    t.check('nothing is outlined when no hand is near or pointing', (await shownOutlines()) === 0);
    await xr.aimAt('controller', 'right', g.cube, { settle: 6 });
    let s = await xr.state();
    t.check('pointing at the cube from a distance outlines it', sideManip(s, 'right').hoverDistant === true && (await shownOutlines()) === 1, `hoverDistant=${sideManip(s, 'right').hoverDistant} outlines=${await shownOutlines()}`);
    t.check('the cube keeps its own material (no glow that washes the colour out)', (await look3()) === mat0, `${mat0} → ${await look3()}`);
    await look(xr, g.cube);
    await t.shot(xr, 'far-outline');
    await xr.setController('right', { quat: REACH_Q });
    await xr.movePointTo('controller', 'right', v.add(top, [0, 0.02, 0]), { steps: 18 });
    s = await xr.state();
    t.check('reaching the cube outlines it (near)', sideManip(s, 'right').hovered === 'weight' && !sideManip(s, 'right').hoverDistant && (await shownOutlines()) === 1, `outlines=${await shownOutlines()}`);
    await t.shot(xr, 'near-outline');
    await xr.setButton('right', 'squeeze', 1); await xr.frames(4);
    s = await xr.state();
    t.check('a held object is not outlined', sideManip(s, 'right').held === 'weight' && (await shownOutlines()) === 0, `held=${sideManip(s, 'right').held} outlines=${await shownOutlines()}`);
    t.check('holding does not change the material either', (await look3()) === mat0);
    await xr.setButton('right', 'squeeze', 0); await xr.frames(3);
    await xr.setController('right', REST.right); await xr.frames(6);
    t.check('the outline goes away with the hand', (await shownOutlines()) === 0, `outlines=${await shownOutlines()}`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('30-hand-hold-is-rigid', 'Hands: moving the fingers while holding neither shifts nor drops the object', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    await xr.useHands();
    await restHands(xr);
    const g = await level0Geometry(xr);
    const top = [g.cube[0], g.cube[1] + g.size / 2, g.cube[2]];
    await xr.movePointTo('hand', 'right', v.add(top, [0, 0.2, 0.04]), { steps: 24, settle: 8 });
    await xr.movePointTo('hand', 'right', v.add(top, [0, 0.015, 0]), { steps: 18, settle: 10 });
    await pinchRamp(xr, 'right', 0, 1, 10);
    await xr.frames(3);
    const h0 = await xr.getHand('right');
    await xr.moveInput('hand', 'right', { pos: v.add(h0.pos, [0.1, 0.2, 0.05]) }, 20);
    await xr.frames(10);
    let s = await xr.state();
    t.check('cube pinched and lifted', sideManip(s, 'right').held === 'weight', `held=${sideManip(s, 'right').held}`);
    const rest = s.objects[0].pos;
    // Loosen and tighten the pinch without letting go.
    let shift = 0, heldAll = true;
    for (const p of [0.9, 0.8, 0.75, 0.8, 0.9, 1, 0.85, 1]) {
      await xr.setHand('right', { pinch: p }); await xr.frames(2);
      const st = await xr.state();
      if (!st.objects[0].held) heldAll = false;
      shift = Math.max(shift, v.dist(st.objects[0].pos, rest));
    }
    t.data.fingerShift = shift;
    t.check('loosening and tightening the pinch does not drop the cube', heldAll);
    t.check('…and does not move it (< 3 mm): the grab point is rigid with the wrist', shift < 0.003, `cube moved up to ${(shift * 1000).toFixed(1)} mm while the fingers moved`);
    // One noisy frame with the fingers apart is not a release.
    await xr.setHand('right', { pinch: 0.6 }); await xr.frames(1);
    await xr.setHand('right', { pinch: 1 }); await xr.frames(3);
    s = await xr.state();
    t.check('a single frame with the fingers slightly apart does not drop it', s.objects[0].held, `pinch as the game saw it: ${sideManip(s, 'right').pinch.toFixed(2)}`);
    // Opening the hand with the wrist still: the cube is let go where it is.
    await pinchRamp(xr, 'right', 1, 0, 6);
    await xr.frames(2);
    s = await xr.state();
    const side = Math.hypot(s.objects[0].vel[0], s.objects[0].vel[2]);
    t.check('opening the fingers with a still wrist lets go', !s.objects[0].held);
    t.check('…and the cube falls straight down (opening fingers are not hand velocity)', side < 0.1, `sideways speed ${side.toFixed(2)} m/s, velocity ${f3(s.objects[0].vel)}`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('31-tracking-loss', 'Tracking lost while holding: a slow hand keeps the object briefly then drops it; a fast hand was throwing', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const r = await controllerGrabCube(xr, t, 'squeeze');
    t.check('cube grabbed', r.held === 'weight');
    const c0 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [0.1, 0.25, 0.05]) }, 20);
    await xr.frames(20);
    let s = await xr.state();
    const held = s.objects[0].pos;
    // Short drop-out (0.14 s) with a still hand.
    await xr.setTracking('right', false);
    await xr.frames(10);
    s = await xr.state();
    t.check('0.14 s without tracking: the cube is still held, frozen in place', s.objects[0].held && v.dist(s.objects[0].pos, held) < 0.005 && s.objects[0].speed < 0.05, `held=${s.objects[0].held} moved ${cm(v.dist(s.objects[0].pos, held))} speed ${s.objects[0].speed.toFixed(2)}`);
    await xr.setTracking('right', true);
    await xr.frames(4);
    const c1 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c1.pos, [0.1, 0, 0]) }, 12);
    await xr.frames(6);
    s = await xr.state();
    t.check('tracking back: the cube follows the hand again', s.objects[0].held && Math.abs(s.objects[0].pos[0] - held[0] - 0.1) < 0.01, `cube x ${held[0].toFixed(3)} → ${s.objects[0].pos[0].toFixed(3)}`);
    // Long drop-out.
    const before = s.objects[0].pos;
    await xr.setTracking('right', false);
    await xr.frames(40);
    s = await xr.state();
    const side = Math.hypot(s.objects[0].vel[0], s.objects[0].vel[2]);
    t.check('0.55 s without tracking: the cube is dropped', !s.objects[0].held && s.holds === 0 && s.objects[0].pos[1] < before[1] - 0.02, `held=${s.objects[0].held} y ${before[1].toFixed(3)} → ${s.objects[0].pos[1].toFixed(3)}`);
    t.check('…straight down, not thrown', side < 0.1, `sideways speed ${side.toFixed(2)} m/s`);
    const vis = await xr.visuals();
    t.check('an untracked controller is not drawn (no model frozen in the air)', !vis.slots.some((sl) => sl.gripVisible && sl.controllerModelMeshes > 0 && v.dist(sl.gripPos, c1.pos) < 0.3), JSON.stringify(vis.slots.map((sl) => [sl.gripVisible, sl.controllerModelMeshes])));
    await xr.setButton('right', 'squeeze', 0);
    await xr.setTracking('right', true);
    await xr.frames(6);
    // Fast hand: tracking is lost in the middle of a throw.
    await xr.evaluate(() => window.__game.load(0)); await xr.frames(10);
    const r2 = await controllerGrabCube(xr, t, 'squeeze');
    t.check('cube grabbed again', r2.held === 'weight');
    const c2 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c2.pos, [0, 0.25, 0.1]) }, 16);
    await xr.frames(6);
    const c3 = await xr.getController('right');
    await xr.moveInput('controller', 'right', { pos: v.add(c3.pos, [0, 0.1, -0.4]) }, 12);   // ~2.5 m/s forward
    await xr.setTracking('right', false);
    await xr.frames(2);
    s = await xr.state();
    t.check('tracking lost mid-throw: the cube leaves at once with the hand\'s speed', !s.objects[0].held && s.objects[0].vel[2] < -1.5, `held=${s.objects[0].held} velocity ${f3(s.objects[0].vel)} m/s (hand was moving at ~2.5 m/s toward −z)`);
    await xr.setTracking('right', true);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('32-frame-rate-request', 'The session is asked for 72 Hz (never 90), also when the runtime starts at 90', async (t) => {
  const xr = await launch({ render: RENDER, query: 'level=0' });
  try {
    // Make the emulated runtime start sessions at 90 Hz, as the Quest browser does, and record what the page asks for.
    await xr.evaluate(() => {
      const P = window.XRSession.prototype;
      const orig = P.updateTargetFrameRate;
      window.__fr = { calls: [] };
      Object.defineProperty(P, 'frameRate', { configurable: true, get() { return this.__rate || 90; } });
      Object.defineProperty(P, 'supportedFrameRates', { configurable: true, get() { return new Float32Array([72, 80, 90, 120]); } });
      P.updateTargetFrameRate = function (rate) { window.__fr.calls.push(rate); this.__rate = rate; return orig ? orig.call(this, rate).catch(() => {}) : Promise.resolve(); };
    });
    await xr.enterVR();
    await xr.frames(10);
    const fr = await xr.evaluate(() => ({ calls: window.__fr.calls, rate: window.__game.renderer.xr.getSession().frameRate }));
    t.check('the game asks for 72 Hz when the session starts at 90', fr.calls.includes(72), `updateTargetFrameRate calls: [${fr.calls.join(', ')}]`);
    t.check('the game never asks for 90 Hz', !fr.calls.some((r) => r > 72), `calls: [${fr.calls.join(', ')}]`);
    t.check('session ends up at 72 Hz', fr.rate === 72, `${fr.rate} Hz`);
    await xr.exitVR();
    await xr.frames(4);
    await xr.evaluate(() => { window.__fr.calls.length = 0; Object.defineProperty(window.XRSession.prototype, 'frameRate', { configurable: true, get() { return this.__rate || 72; } }); });
    await xr.enterVR();
    await xr.frames(6);
    const again = await xr.evaluate(() => window.__fr.calls);
    t.check('a session that already runs at 72 Hz is left alone', again.length === 0, `calls: [${again.join(', ')}]`);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('33-pointer-rules', 'The pointer ray: full length only on a target, a short faint stub otherwise, nothing for a closed or busy hand', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    const rayOf = async (side) => {
      const s = await xr.state(); const m = sideManip(s, side);
      const vis = await xr.visuals();
      let best = null;
      for (const r of vis.pointers['pointer-ray'] || []) if (r.visible && (!best || v.dist(r.start, m.rayOrigin) < v.dist(best.start, m.rayOrigin))) best = r;
      return best && v.dist(best.start, m.rayOrigin) < 0.08 ? best : null;
    };
    const g = await level0Geometry(xr);
    // Controller pointing at nothing (up and to the right, away from every panel and object).
    await xr.setController('right', { pos: [0.3, 1.2, -0.2], quat: quatFromEuler(0.5, -1.2, 0) }); await xr.frames(8);
    let ray = await rayOf('right');
    t.check('controller pointing at nothing: a short faint stub (≤ 0.35 m, alpha ≤ 0.4)', !!ray && ray.mode === 'idle' && ray.length <= 0.35 && ray.peakAlpha <= 0.4, ray ? `${ray.mode} ${ray.length.toFixed(2)} m alpha ${ray.peakAlpha}` : 'no ray');
    await xr.aimAt('controller', 'right', g.cube, { settle: 6 });
    ray = await rayOf('right');
    let s = await xr.state();
    const dist = v.dist(sideManip(s, 'right').rayOrigin, g.cube);
    t.check('controller on a grabbable: the ray runs to the object', !!ray && ray.mode === 'aim' && Math.abs(ray.length - dist) < 0.09, ray ? `${ray.mode} ${ray.length.toFixed(2)} m, cube centre ${dist.toFixed(2)} m away` : 'no ray');
    await xr.setButton('right', 'trigger', 1); await xr.frames(30);
    ray = await rayOf('right');
    s = await xr.state();
    t.check('while holding something there is no ray', sideManip(s, 'right').held === 'weight' && !ray, `held=${sideManip(s, 'right').held} ray=${ray ? ray.mode : 'none'}`);
    await xr.setButton('right', 'trigger', 0); await xr.frames(20);
    // Hands.
    await xr.useHands();
    await xr.setHand('left', { pos: [-0.2, 1.1, -0.25], quat: HAND_Q, pose: 'default', pinch: 0 });
    await xr.setHand('right', { pos: [0.25, 1.2, -0.2], quat: quatFromEuler(-0.3, 0, 0), pose: 'default', pinch: 0 });
    await xr.frames(12);
    const chip = await xr.regionCenter({ board: 'info-panel', id: 'menu' });
    await xr.aimAt('hand', 'right', chip.pos, { settle: 8 });
    ray = await rayOf('right');
    t.check('open hand aimed at a chip: the ray runs to the panel', !!ray && ray.mode === 'aim', ray ? `${ray.mode} ${ray.length.toFixed(2)} m` : 'no ray');
    await xr.setHand('right', { pose: 'fist' }); await xr.frames(20);
    ray = await rayOf('right');
    s = await xr.state();
    t.check('a fist has no ray and highlights nothing', !ray && !sideManip(s, 'right').uiAim && !s.boards.find((b) => b.name === 'info-panel').hovered, `ray=${ray ? ray.mode : 'none'} uiAim=${sideManip(s, 'right').uiAim}`);
    t.check('…and has not clicked anything', s.mode === 'level', s.mode);
    noErrors(t, xr);
  } finally { await xr.close(); }
});

test('34-place-after-fast-move', 'Carry something quickly, stop, let go: it stays where it was put (a stop is not a throw)', async (t) => {
  const xr = await start({ query: 'level=0' });
  try {
    for (const [label, stillFrames] of [['stop for 0.1 s', 7], ['stop for 0.05 s', 4]]) {
      await xr.evaluate(() => window.__game.load(0)); await xr.frames(10);
      await xr.setController('right', REST.right); await xr.frames(4);
      const r = await controllerGrabCube(xr, t, 'squeeze');
      t.check(`${label}: cube grabbed`, r.held === 'weight');
      const c0 = await xr.getController('right');
      await xr.moveInput('controller', 'right', { pos: v.add(c0.pos, [0, 0.2, 0]) }, 12);
      await xr.frames(6);
      const c1 = await xr.getController('right');
      await xr.moveInput('controller', 'right', { pos: v.add(c1.pos, [0.5, 0, 0]) }, 14);   // ~2.6 m/s to the right
      await xr.frames(stillFrames);
      await xr.setButton('right', 'squeeze', 0);
      await xr.frames(2);
      const s = await xr.state();
      const side = Math.hypot(s.objects[0].vel[0], s.objects[0].vel[2]);
      t.check(`${label}, then release: the cube is not thrown`, !s.objects[0].held && side < 0.3, `sideways speed ${side.toFixed(2)} m/s two frames after release (the hand had been moving at 2.6 m/s)`);
    }
    noErrors(t, xr);
  } finally { await xr.close(); }
});

// ================================================================ runner

if (LIST) { for (const x of tests) console.log(`${x.id}  ${x.title}`); process.exit(0); }
await fs.promises.mkdir(SHOT_DIR, { recursive: true });
const selected = tests.filter((x) => !FILTER.length || FILTER.some((f) => x.id.includes(f)));
const results = [];
let failed = 0;
const t00 = Date.now();
for (const x of selected) {
  const ctx = new Ctx(x.id);
  const t0 = Date.now();
  let crash = null;
  try { await x.fn(ctx); } catch (e) { crash = e; ctx.check('test ran to the end', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e)); }
  const bad = ctx.checks.filter((c) => !c.ok);
  const ok = bad.length === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${x.id} — ${x.title}  (${ctx.checks.length - bad.length}/${ctx.checks.length} checks, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  for (const c of ctx.checks) console.log(`   ${c.ok ? 'ok  ' : 'FAIL'} ${c.label}${c.detail ? ' — ' + c.detail : ''}`);
  for (const n of ctx.notes) console.log(`   note ${n}`);
  results.push({ id: x.id, title: x.title, ok, checks: ctx.checks, notes: ctx.notes, shots: ctx.shots, data: ctx.data, seconds: (Date.now() - t0) / 1000 });
}
await fs.promises.writeFile(path.join(SHOT_DIR, 'results.json'), JSON.stringify(results, null, 2));
const totalChecks = results.reduce((n, r) => n + r.checks.length, 0);
const badChecks = results.reduce((n, r) => n + r.checks.filter((c) => !c.ok).length, 0);
console.log(`\n${selected.length - failed}/${selected.length} tests passed, ${badChecks} of ${totalChecks} checks failed  (${((Date.now() - t00) / 1000).toFixed(0)} s)  — screenshots and results.json in ${SHOT_DIR}`);
process.exit(failed ? 1 : 0);

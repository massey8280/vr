// Frame-cost probe: where does the JS time of an XR frame go?
//
//   node tests/xr/perf-probe.mjs                 menu, three levels, sandbox with 30 objects
//   node tests/xr/perf-probe.mjs --rate 1        no CPU throttling (default: 4x, a rough stand-in for a Quest's CPU)
//   node tests/xr/perf-probe.mjs --frames 240    frames measured per phase (default 90)
//   node tests/xr/perf-probe.mjs --json out.json also write the numbers as JSON
//
// The game runs in an emulated Quest Pro session (see harness.mjs) with real
// rendering and Chrome's CPU throttled through CDP. For every scene it reports
// the average and the worst JS time per XR frame, split the way main.js runs a
// frame:
//
//   input    locomotion + reading controllers / hands
//   game     game.update (level logic, UI ray, panels)
//   grab     grab.update (hover search, grab / release)
//   physics  physics.update (cannon-es steps, incl. the held-object drive) + outline / pointer sync
//   render   renderer.render (three.js scene walk + WebGL submission for both eyes, and the shadow pass when it ran)
//
// "xr cb" is the whole XR frame callback (the five above plus three's own XR
// bookkeeping). Draw calls and triangles are renderer.info for one frame: both
// eyes, plus the shadow map on the frames that redraw it.
//
// Each scene is measured twice: "idle" (things at rest, hands hovering over
// the bench) and "busy" (every loose object kicked into motion, one of them
// held and shaken by the right hand). The budget at 72 Hz is 13.9 ms per frame
// for everything, GPU included; these are JS times on a desktop CPU slowed 4x,
// to compare builds and find the expensive part, not a prediction of the
// frame rate in the headset. GPU cost is not measured (software GL here).
// "steps" is physics steps per frame, "awake" the dynamic bodies not asleep.
import fs from 'node:fs';
import { launch, quatFromEuler } from './harness.mjs';

const ARGS = process.argv.slice(2);
const arg = (name, def) => { const i = ARGS.indexOf(name); return i >= 0 && ARGS[i + 1] !== undefined ? ARGS[i + 1] : def; };
const RATE = Number(arg('--rate', 4));
const FRAMES = Number(arg('--frames', 90));
const JSON_OUT = arg('--json', null);
const SANDBOX_OBJECTS = 30;

const SCENES = [
  { name: 'menu', menu: true },
  { name: 'level 5 Smistamento', level: 4 },
  { name: 'level 8 Effetto domino', level: 7 },
  { name: 'level 16 La grande macchina', level: 15 },
  { name: `sandbox, ${SANDBOX_OBJECTS} objects`, sandbox: SANDBOX_OBJECTS },
];

const xr = await launch({ query: 'level=0' });
const client = await xr.page.context().newCDPSession(xr.page);
const throttle = (rate) => client.send('Emulation.setCPUThrottlingRate', { rate });

await xr.enterVR();
await xr.setHead([0, 1.6, 0], quatFromEuler(-0.35, 0, 0));
await xr.setController('left', { pos: [-0.25, 1.05, -0.3], quat: quatFromEuler(-0.7, 0.2, 0) });
await xr.setController('right', { pos: [0.25, 1.05, -0.3], quat: quatFromEuler(-0.7, -0.2, 0) });
await xr.frames(6);
await xr.evaluate(() => {
  const G = window.__game, H = window.__xrh;
  G.game.progress.unlocked = 99;
  G.frameStats.now = H.realNow;   // the page clock is virtual: time with the real one
  // Hands that keep moving, driven from inside the page (no round trip per frame).
  H.probe = { mode: 'off', t: 0, center: [0.1, 1.0, -0.5] };
  const session = window.xrd.activeSession;
  const tick = () => {
    const p = H.probe;
    if (window.xrd.activeSession !== session) return;
    p.t += 1 / 72;
    const R = window.xrd.controllers.right, L = window.xrd.controllers.left;
    if (p.mode === 'hover') {
      // Both rays sweep the bench; the right hand passes close over the objects.
      R.position.set(0.15 + 0.3 * Math.cos(p.t * 2.2), 0.98 + 0.05 * Math.sin(p.t * 3.1), -0.5 + 0.15 * Math.sin(p.t * 2.2));
      L.position.set(-0.25 + 0.05 * Math.sin(p.t * 1.7), 1.05, -0.3);
    } else if (p.mode === 'shake') {
      // Carry whatever is held around above the bench, fast.
      R.position.set(p.center[0] + 0.25 * Math.cos(p.t * 6), p.center[1] + 0.25 + 0.1 * Math.sin(p.t * 9), p.center[2] + 0.12 * Math.sin(p.t * 6));
    }
    session.__rawRAF(tick);
  };
  session.__rawRAF(tick);
});

async function measure(label) {
  await xr.setRendering(true);
  await throttle(1);
  await xr.frames(8);    // first drawn frames of the scene: uploads, shadow map
  await throttle(RATE);
  await xr.frames(12);   // settle under throttling
  await xr.evaluate(() => { window.__game.frameStats.reset(); window.__xrh.resetPerf(); });
  await xr.frames(FRAMES);
  const out = await xr.evaluate(() => {
    const f = window.__game.frameStats, p = window.__xrh.perf, G = window.__game;
    const n = Math.max(1, f.frames);
    return {
      frames: f.frames, stepsPerFrame: f.steps / n,
      avg: { input: f.input / n, game: f.game / n, grab: f.grab / n, physics: f.physics / n, render: f.render / n, total: f.total / n, xrCallback: p.n ? p.sum / p.n : 0 },
      worst: { input: f.maxInput, game: f.maxGame, grab: f.maxGrab, physics: f.maxPhysics, render: f.maxRender, total: f.maxTotal, xrCallback: p.max },
      calls: { avg: f.calls / n, max: f.maxCalls }, triangles: { avg: f.triangles / n, max: f.maxTriangles },
      bodies: G.physics.world.bodies.length, awake: G.physics.world.bodies.filter((b) => b.type === 1 && b.sleepState !== 2).length,
      holds: G.grab.holds.size, programs: G.renderer.info.programs.length,
    };
  });
  await throttle(1);
  await xr.setRendering(false);   // set-up between measurements runs without drawing (software GL is slow)
  out.label = label;
  return out;
}

const results = [];
await xr.setRendering(false);
for (const scene of SCENES) {
  await xr.evaluate(() => { window.__xrh.probe.mode = 'off'; });
  await xr.setButton('right', 'squeeze', 0);
  await xr.setController('right', { pos: [0.25, 1.05, -0.3], quat: quatFromEuler(-0.7, -0.2, 0) });
  await xr.frames(4);
  if (scene.menu) await xr.evaluate(() => window.__game.game.showMenu());
  else if (scene.sandbox) {
    await xr.evaluate(() => window.__game.game.startSandbox());
    await xr.frames(6);
    for (let i = 0; i < scene.sandbox; i++) {
      await xr.evaluate(async (k) => {
        const mod = await import('/src/game/sandbox.js');
        const items = mod.SANDBOX_ITEMS;
        window.__game.game.sandbox.spawn(items[k % items.length]);
      }, i);
      await xr.frames(5);
    }
  } else await xr.evaluate((k) => window.__game.load(k), scene.level);
  await xr.frames(90);   // let things settle and the panels draw

  const row = { name: scene.name };
  await xr.evaluate(() => { window.__xrh.probe.mode = 'hover'; window.__xrh.probe.t = 0; });
  row.idle = await measure('idle');
  if (!scene.menu) {
    await xr.evaluate(() => { window.__xrh.probe.mode = 'off'; });
    // Take the first grabbable object in the right hand (if the level has one)…
    const target = await xr.evaluate(() => {
      const G = window.__game;
      const e = G.game.props.dynamics.find((d) => G.grab.grabbables.has(d.body));
      return e ? [e.body.position.x, e.body.position.y, e.body.position.z] : null;
    });
    if (target) {
      await xr.movePointTo('controller', 'right', [target[0], target[1] + 0.02, target[2]], { steps: 8, settle: 3 });
      await xr.setButton('right', 'squeeze', 1);
      await xr.frames(4);
    }
    // …and kick everything else into motion: every body awake and colliding.
    await xr.evaluate((c) => {
      const G = window.__game;
      for (const e of G.game.props.dynamics) {
        const b = e.body;
        if (G.grab.isHeld(b)) continue;
        b.wakeUp();
        b.velocity.set((Math.random() - 0.5) * 0.6, 1.2 + Math.random() * 0.6, (Math.random() - 0.5) * 0.3);
        b.angularVelocity.set(Math.random() * 4, Math.random() * 4, Math.random() * 4);
      }
      const p = window.__xrh.probe;
      if (c) p.center = c;
      p.mode = 'shake'; p.t = 0;
    }, target);
    row.busy = await measure('busy');
  }
  results.push(row);
}
await throttle(1);
const errors = xr.consoleErrors();
await xr.close();

// ---------------------------------------------------------------- report
const ms = (x) => x.toFixed(2).padStart(6);
const line = (name, r) => `${name.padEnd(36)} ${ms(r.avg.input)} ${ms(r.avg.game)} ${ms(r.avg.grab)} ${ms(r.avg.physics)} ${ms(r.avg.render)} | ${ms(r.avg.total)} ${ms(r.avg.xrCallback)} | ${ms(r.worst.game)} ${ms(r.worst.grab)} ${ms(r.worst.physics)} ${ms(r.worst.render)} ${ms(r.worst.total)} | ${String(Math.round(r.calls.avg)).padStart(4)}/${String(r.calls.max).padEnd(4)} ${String(Math.round(r.triangles.avg)).padStart(6)}/${String(r.triangles.max).padEnd(6)} | ${r.stepsPerFrame.toFixed(2)} ${String(r.awake).padStart(3)}/${String(r.bodies).padEnd(3)}`;
console.log(`JS time per XR frame in milliseconds, CPU throttled ${RATE}x, ${FRAMES} frames per row (72 Hz budget: 13.9 ms, GPU included)`);
console.log(`${'scene'.padEnd(36)} ${'input'.padStart(6)} ${'game'.padStart(6)} ${'grab'.padStart(6)} ${'phys'.padStart(6)} ${'render'.padStart(6)} | ${'total'.padStart(6)} ${'xr cb'.padStart(6)} | ${'game'.padStart(6)} ${'grab'.padStart(6)} ${'phys'.padStart(6)} ${'render'.padStart(6)} ${'total'.padStart(6)} | ${'calls'.padEnd(9)} ${'triangles'.padEnd(13)} | steps awake/bodies`);
console.log(`${''.padEnd(36)} ${'---------------- average ---------------'.padEnd(34)} | ${''.padEnd(13)} | ${'-------------- worst --------------'.padEnd(34)} | avg/max   avg/max`);
for (const row of results) {
  console.log(line(`${row.name} · idle`, row.idle));
  if (row.busy) console.log(line(`${row.name} · busy${row.busy.holds ? ' (1 held)' : ''}`, row.busy));
}
if (errors.length) console.log(`console errors: ${errors.slice(0, 3).join(' | ')}`);
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ rate: RATE, frames: FRAMES, results }, null, 2));
process.exit(errors.length ? 1 : 0);

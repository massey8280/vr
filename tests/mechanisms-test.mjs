// Behaviour tests for src/game/mechanisms.js.
// Usage: node tests/mechanisms-test.mjs [name]
// Serves the repo, opens it in headless Chromium, and for every mechanism loads
// level 0, builds a small test rig on window.__game.game.props and checks that
// the mechanism does what it should (and that the physics stays finite).
// SHOT_DIR=/some/dir also saves a screenshot of a showcase scene.
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(root, url === '/' ? 'index.html' : url);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, r));
const port = server.address().port;

const only = process.argv[2] || null;
const shotDir = process.env.SHOT_DIR || null;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push(String(e)));

await page.goto(`http://localhost:${port}/?test`);
await page.waitForFunction(() => window.__game, null, { timeout: 20000 });
await page.evaluate(async () => {
  window.__mech = await import('/src/game/mechanisms.js');
  // Shared helpers for the test bodies below.
  window.__t = {
    fresh() {
      const G = window.__game;
      G.load(0);
      return { G, props: G.game.props, M: window.__mech };
    },
    /** A static test bench at (x, y, z), top at y. */
    bench(props, x, y, z, size = [0.8, 0.8]) {
      props.solid({ pos: [x, y - 0.025, z], size: [size[0], 0.05, size[1]], color: 0x444b5a });
    },
    /** Simulate `seconds` in slices, calling fn after each slice. */
    run(seconds, fn, slice = 1 / 45) {
      const G = window.__game;
      for (let t = 0; t < seconds - 1e-6; t += slice) { G.simulate(slice); if (fn) fn(); }
    },
    finite(props) {
      for (const b of props.physics.world.bodies) {
        const p = b.position, v = b.velocity;
        if (!Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)) return false;
        if (v.length() > 60) return false;
      }
      return true;
    },
  };
});

const tests = {
  async springPad() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      T.bench(props, 2, 1, 1);
      const pad = M.springPad(props, { pos: [2, 1, 1], speed: 4 });
      const ball = props.ball({ pos: [2, 1.35, 1], radius: 0.045, mass: 0.3 });
      const heavy = props.box({ pos: [2.25, 1.05, 1], size: [0.1, 0.1, 0.1], mass: 2 });
      let maxY = 0;
      T.run(1.2, () => { maxY = Math.max(maxY, ball.body.position.y); });
      // Impulse mode: a 2 kg box gets v = 3/2 = 1.5 m/s → ~11 cm rise.
      const pad2 = M.springPad(props, { pos: [2.25, 1, 1.25], impulse: 3 });
      window.__game.tools.place(heavy, [2.25, 1.13, 1.25]);
      let maxHeavy = 0;
      T.run(0.6, () => { maxHeavy = Math.max(maxHeavy, heavy.body.position.y); });
      pad.setOn(false);
      return { maxY, launches: pad.launches, maxHeavy, launches2: pad2.launches, finite: T.finite(props),
        ok: maxY > 1.6 && pad.launches >= 1 && maxHeavy > 1.17 && maxHeavy < 1.4 && T.finite(props) };
    });
  },

  async magnet() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      T.bench(props, 2, 1, 1);
      const mag = M.magnet(props, { pos: [2, 1.25, 1], radius: 0.5, strength: 30 });
      const iron = M.setMagnetic(props.box({ pos: [2.18, 1.03, 1], size: [0.06, 0.06, 0.06], mass: 0.4, color: 0x9aa4b5 }));
      const wood = props.box({ pos: [1.82, 1.03, 1], size: [0.06, 0.06, 0.06], mass: 0.4 });
      const d0 = iron.body.position.distanceTo(new window.__game.THREE.Vector3(2, 1.165, 1));
      T.run(1.5);
      const pole = mag.pole;
      const dist = Math.hypot(iron.body.position.x - pole.x, iron.body.position.y - pole.y, iron.body.position.z - pole.z);
      const woodMoved = Math.hypot(wood.body.position.x - 1.82, wood.body.position.z - 1);
      const stuckY = iron.body.position.y;
      mag.setOn(false);
      T.run(1.0);
      const fellY = iron.body.position.y;
      return { d0, dist, woodMoved, stuckY, fellY, finite: T.finite(props),
        ok: dist < 0.08 && stuckY > 1.12 && woodMoved < 0.01 && fellY < 1.06 && T.finite(props) };
    });
  },

  async fan() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      T.bench(props, 2, 1, 1);
      const f = M.fan(props, { pos: [2, 1, 1], radius: 0.12, length: 0.8, strength: 14, on: false });
      const ball = props.ball({ pos: [2, 1.1, 1], radius: 0.04, mass: 0.2 });
      T.run(0.5);
      const restY = ball.body.position.y;
      f.setOn(true);
      let minY = 9, maxY = 0;
      T.run(3, () => { const y = ball.body.position.y; maxY = Math.max(maxY, y); });
      T.run(1, () => { const y = ball.body.position.y; minY = Math.min(minY, y); });
      const r = Math.hypot(ball.body.position.x - 2, ball.body.position.z - 1);
      return { restY, maxY, hoverMin: minY, r, finite: T.finite(props),
        ok: restY < 1.1 && minY > 1.2 && maxY < 1.85 && T.finite(props) };
    });
  },

  async conveyor() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      T.bench(props, 2, 1, 1, [1.4, 0.6]);
      const cv = M.conveyor(props, { pos: [2, 1, 1], length: 1.0, width: 0.16, speed: 0.3, rails: true });
      const box = props.box({ pos: [1.6, cv.top + 0.04, 1], size: [0.08, 0.08, 0.08], mass: 0.5 });
      T.run(0.3);
      const x0 = box.body.position.x;
      let vmax = 0;
      T.run(1.0, () => { vmax = Math.max(vmax, box.body.velocity.x); });
      const x1 = box.body.position.x;
      cv.setOn(false);
      T.run(0.5);
      const x2 = box.body.position.x;
      T.run(0.5);
      const x3 = box.body.position.x;
      // Reverse.
      cv.speed = -0.3; cv.setOn(true);
      T.run(0.8);
      const x4 = box.body.position.x;
      return { x0, x1, x2, x3, x4, vmax, finite: T.finite(props),
        ok: x1 - x0 > 0.25 && x1 - x0 < 0.35 && vmax < 0.34 && Math.abs(x3 - x2) < 0.005 && x4 < x3 - 0.15 && T.finite(props) };
    });
  },

  async gravityZone() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      const zero = M.gravityZone(props, { pos: [2, 1.5, 1], size: [0.4, 0.6, 0.4], gravity: 'zero' });
      const rev = M.gravityZone(props, { pos: [2.6, 1.5, 1], size: [0.4, 0.6, 0.4], gravity: 'reversed' });
      const low = M.gravityZone(props, { pos: [1.4, 1.5, 1], size: [0.4, 0.6, 0.4], gravity: 'low' });
      const a = props.ball({ pos: [2, 1.5, 1] });
      const b = props.ball({ pos: [2.6, 1.4, 1] });
      const c = props.ball({ pos: [1.4, 1.7, 1] });
      const ctrl = props.ball({ pos: [3.2, 1.7, 1] });
      T.run(0.4);
      const ay = a.body.position.y, by = b.body.position.y, cy = c.body.position.y, cty = ctrl.body.position.y;
      zero.setOn(false);
      T.run(0.3);
      const aOff = a.body.position.y;
      return { ay, by, cy, cty, aOff, finite: T.finite(props),
        ok: Math.abs(ay - 1.5) < 0.005 && by > 1.45 && cy < 1.7 - 0.08 && cy > 1.7 - 0.3 && cty < 1.0 && aOff < 1.1 && T.finite(props) };
    });
  },

  async rope() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      const r = M.rope(props, { anchor: [2, 2, 1], length: 0.6, segments: 8, end: 'weight', endMass: 1 });
      const p = M.pendulum(props, { anchor: [2.6, 2, 1], length: 0.5, startAngle: 0.8 });
      let maxStretch = 0, minX = 9, maxX = -9;
      T.run(3, () => {
        maxStretch = Math.max(maxStretch, r.tension() / r.length);
        const x = p.end.body.position.x;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      });
      const hang = r.end.body.position;
      return { maxStretch, hangY: hang.y, hangX: hang.x, pend: p.tension(), minX, maxX, finite: T.finite(props),
        ok: maxStretch < 1.08 && Math.abs(hang.y - 1.4) < 0.06 && Math.abs(hang.x - 2) < 0.02 && Math.abs(p.tension() - 0.5) < 0.01 && minX < 2.4 && maxX > 2.8 && T.finite(props) };
    });
  },

  async portal() {
    return page.evaluate(() => {
      const { props, M, G } = window.__t.fresh();
      const T = window.__t;
      // A faces +x (rot y = +90°), B faces −z somewhere else.
      const pp = M.portalPair(props, { a: { pos: [2, 1.5, 1], rot: [0, Math.PI / 2, 0] }, b: { pos: [3, 1.5, 2.5], rot: [0, Math.PI, 0] } });
      const ball = props.ball({ pos: [2.4, 1.5, 1.02] });
      // Zero gravity for a clean straight shot.
      M.gravityZone(props, { pos: [2.5, 1.5, 1.7], size: [3, 1, 3], gravity: 'zero', damping: 0, label: null });
      G.tools.launch(ball, [2.4, 1.5, 1.02], [-2, 0, 0]);
      let teleportedAt = null;
      T.run(0.6, () => { if (pp.count && !teleportedAt) teleportedAt = [ball.body.position.x, ball.body.position.y, ball.body.position.z, ball.body.velocity.x, ball.body.velocity.y, ball.body.velocity.z]; });
      const v = ball.body.velocity;
      // Cooldown: an immediate re-entry is ignored, after it it works again.
      return { count: pp.count, teleportedAt, pos: [ball.body.position.x, ball.body.position.y, ball.body.position.z], vel: [v.x, v.y, v.z], finite: T.finite(props),
        ok: pp.count === 1 && teleportedAt && Math.abs(teleportedAt[0] - 3) < 0.15 && teleportedAt[2] < 2.5 && v.z < -1.9 && Math.abs(v.x) < 0.1 && ball.body.position.z < 2.5 && T.finite(props) };
    });
  },

  async leverAndGate() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      T.bench(props, 2, 1, 1);
      const lv = M.lever(props, { pos: [1.8, 1, 1] });
      const g = M.gate(props, { pos: [2.2, 1, 1], size: [0.3, 0.25, 0.04], signal: lv, holdOpen: 1 });
      const mag = M.magnet(props, { pos: [2, 1.6, 1.3], signal: lv });
      T.run(1);
      const s0 = { on: lv.on, ang: lv.angle(), gate: g.openAmount, mag: mag.on };
      // Push the lever physically: spin it toward +z.
      // Swing it about its pivot at 8 rad/s (like a hand flicking it).
      const w = 8, b = lv.body;
      const ry = b.position.y - lv.pivot.y, rz = b.position.z - lv.pivot.z;
      b.angularVelocity.set(w, 0, 0);
      b.velocity.set(0, -w * rz, w * ry);
      T.run(1);
      const s1 = { on: lv.on, ang: lv.angle(), gate: g.openAmount, mag: mag.on };
      lv.setOn(false);
      T.run(0.5);
      const s2 = { on: lv.on, gate: g.openAmount, timer: g.timer };
      T.run(1.5);
      const s3 = { gate: g.openAmount };
      g.openFor(0.5);
      T.run(0.4);
      const s4 = { gate: g.openAmount };
      T.run(1);
      const s5 = { gate: g.openAmount };
      return { s0, s1, s2, s3, s4, s5, finite: T.finite(props),
        ok: !s0.on && s0.ang < -0.5 && s0.gate === 0 && !s0.mag && s1.on && s1.ang > 0.5 && s1.gate > 0.95 && s1.mag && !s2.on && s2.gate > 0.95 && s3.gate < 0.01 && s4.gate > 0.5 && s5.gate < 0.01 && T.finite(props) };
    });
  },

  async gateBlocks() {
    return page.evaluate(() => {
      const { props, M, G } = window.__t.fresh();
      const T = window.__t;
      T.bench(props, 2, 1, 1, [1.2, 0.6]);
      const tb = M.toggleButton(props, { pos: [1.6, 1, 1.25] });
      const g = M.gate(props, { pos: [2, 1, 1], yaw: Math.PI / 2, size: [0.3, 0.2, 0.04], signal: tb });
      const ball = props.ball({ pos: [1.7, 1.05, 1] });
      G.tools.launch(ball, [1.7, 1.05, 1], [1.5, 0, 0]);
      T.run(0.8);
      const blockedX = ball.body.position.x;
      tb.button.press();
      T.run(0.6);
      G.tools.launch(ball, [1.7, 1.05, 1], [1.5, 0, 0]);
      T.run(0.8);
      const passedX = ball.body.position.x;
      return { blockedX, passedX, open: g.open, finite: T.finite(props), ok: blockedX < 1.98 && passedX > 2.1 && g.open && T.finite(props) };
    });
  },

  async dominoes() {
    return page.evaluate(() => {
      const { props, M } = window.__t.fresh();
      const T = window.__t;
      T.bench(props, 2, 1, 1, [1.2, 1.2]);
      const d = M.dominoes(props, { path: [[1.6, 1, 0.8], [2.1, 1, 0.8], [2.4, 1, 1.1]], count: 14 });
      T.run(1);
      const before = d.fallen();
      d.push();
      T.run(4);
      return { before, after: d.fallen(), total: d.pieces.length, finite: T.finite(props), ok: before === 0 && d.allFallen() && T.finite(props) };
    });
  },

  async teardown() {
    return page.evaluate(() => {
      const { props, M, G } = window.__t.fresh();
      const hooks0 = props.physics.preStepHooks.size, bodies0 = props.physics.world.bodies.length, cons0 = props.physics.world.constraints.length;
      G.load(0);
      const base = { hooks: props.physics.preStepHooks.size, bodies: props.physics.world.bodies.length, cons: props.physics.world.constraints.length };
      M.springPad(props, { pos: [2, 1, 1] });
      M.magnet(props, { pos: [2, 1.5, 1], button: { pos: [2.3, 1, 1] } });
      M.fan(props, { pos: [1, 1, 1] });
      M.conveyor(props, { pos: [1, 1, 1.5], rails: true });
      M.gravityZone(props, { pos: [0, 1.5, 1.5] });
      M.rope(props, { anchor: [0, 2, 1] });
      M.pendulum(props, { anchor: [0.5, 2, 1] });
      M.portalPair(props, { a: { pos: [0, 1, 2] }, b: { pos: [1, 1, 2] } });
      const lv = M.lever(props, { pos: [-1, 1, 1] });
      M.gate(props, { pos: [-1.5, 1, 1], signal: lv });
      M.dominoes(props, { from: [-1, 1, 2], to: [-0.5, 1, 2], count: 5 });
      M.toggleButton(props, { pos: [-2, 1, 1] });
      window.__game.simulate(0.5);
      const built = { hooks: props.physics.preStepHooks.size, bodies: props.physics.world.bodies.length };
      G.load(0);
      const after = { hooks: props.physics.preStepHooks.size, bodies: props.physics.world.bodies.length, cons: props.physics.world.constraints.length };
      void hooks0; void bodies0; void cons0;
      return { base, built, after, ok: after.hooks === base.hooks && after.bodies === base.bodies && after.cons === base.cons && built.bodies > base.bodies };
    });
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  if (only && name !== only) continue;
  let r;
  try { r = await fn(); } catch (e) { r = { ok: false, error: String(e) }; }
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} — ${JSON.stringify(r, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))}`);
}

if (shotDir) {
  await page.evaluate(() => {
    const { props, M } = window.__t.fresh();
    const TOP = 0.8, Z = -0.62;
    for (const e of [...props.dynamics]) { e.body.position.set(9, -9, 9); }
    M.springPad(props, { pos: [-0.6, TOP, Z + 0.15] });
    M.magnet(props, { pos: [-0.3, TOP + 0.45, Z - 0.1] });
    M.setMagnetic(props.box({ pos: [-0.3, TOP + 0.03, Z - 0.1], size: [0.06, 0.06, 0.06], color: 0x9aa4b5 }));
    M.fan(props, { pos: [0.05, TOP, Z - 0.2] });
    props.ball({ pos: [0.05, TOP + 0.4, Z - 0.2], radius: 0.04 });
    M.conveyor(props, { pos: [0.1, TOP, Z + 0.2], length: 0.5, rails: true });
    M.gravityZone(props, { pos: [0.5, TOP + 0.3, Z - 0.15], size: [0.3, 0.6, 0.3], gravity: 'zero' });
    M.pendulum(props, { anchor: [0.62, TOP + 0.75, Z + 0.25], length: 0.4, startAngle: 0.6 });
    M.portalPair(props, { a: { pos: [-0.75, TOP + 0.35, Z - 0.25], rot: [0, 0.3, 0] }, b: { pos: [0.95, TOP + 0.35, Z - 0.25], rot: [0, -0.3, 0] } });
    const lv = M.lever(props, { pos: [-0.35, TOP, Z + 0.25] });
    M.gate(props, { pos: [0.3, TOP, Z + 0.3], size: [0.2, 0.15, 0.04], signal: lv });
    M.dominoes(props, { from: [-0.6, TOP, Z - 0.3], to: [-0.4, TOP, Z + 0.0], count: 5 });
    window.__game.simulate(0.6);
    window.__game.render();
  });
  await page.screenshot({ path: path.join(shotDir, 'mechanisms.png') });
}

if (errors.length) { console.log('CONSOLE ERRORS:\n' + errors.join('\n')); failed++; }
await browser.close();
server.close();
console.log(failed ? `\n${failed} failure(s)` : '\nAll mechanism tests passed');
process.exit(failed ? 1 : 0);

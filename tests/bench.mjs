// Headless frame-time benchmark (desktop mode, SwiftShader).
// Usage: node tests/bench.mjs [frames=300] [levels=0,3,7|all] [kick|idle]
// For each level: loads it, kicks every dynamic object so the scene is moving,
// then runs `frames` frames of the real per-frame work (game.update, physics.update,
// render) at a simulated 72 Hz and reports mean / p95 ms for physics and render.
// Absolute numbers are CPU/SwiftShader numbers, only useful for before/after comparisons.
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
const frames = Number(process.argv[2] || 300);
const levelArg = process.argv[3] || '0,3,7';
const idle = process.argv[4] === 'idle'; // 'idle': leave the scene at rest (no kick)

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: Number(process.env.BENCH_W || 1280), height: Number(process.env.BENCH_H || 800) } });
page.on('pageerror', e => console.log('pageerror', e));
await page.goto(`http://localhost:${port}/?test`);
await page.waitForFunction(() => window.__game, null, { timeout: 20000 });
const levels = levelArg === 'all' ? [...Array(await page.evaluate(() => window.__game.levels.length)).keys()] : levelArg.split(',').map(Number);

for (const i of levels) {
  const r = await page.evaluate(({ i, frames, idle }) => {
    const G = window.__game;
    G.load(i);
    const dt = 1 / 72;
    const draw = () => (G.renderFrame ? G.renderFrame() : G.render());
    for (let k = 0; k < (idle ? 400 : 20); k++) { G.game.update(dt, [], null); G.physics.update(dt); draw(); } // warm-up / settle
    let n = 0;
    if (!idle) for (const e of G.game.props.dynamics) {
      n++;
      e.body.velocity.set(Math.sin(n) * 1.5, 2 + (n % 3), Math.cos(n) * 1.5);
      e.body.angularVelocity.set(n % 5, 1, 0);
      e.body.wakeUp();
    }
    const gl = document.querySelector('canvas').getContext('webgl2');
    const px = new Uint8Array(4);
    const phys = [], rend = [], full = [];
    let calls = 0;
    for (let k = 0; k < frames; k++) {
      G.game.update(dt, [], null);
      let t = performance.now();
      G.physics.update(dt);
      phys.push(performance.now() - t);
      t = performance.now();
      draw();
      const t1 = performance.now();
      rend.push(t1 - t);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // wait for the GPU (SwiftShader)
      full.push(performance.now() - t);
      if (G.renderer) calls += G.renderer.info.render.calls;
    }
    const stat = a => { const s = [...a].sort((x, y) => x - y); return { mean: a.reduce((x, y) => x + y, 0) / a.length, med: s[Math.floor(s.length / 2)], p95: s[Math.floor(s.length * 0.95)] }; };
    return { title: G.game.def.title, physics: stat(phys), render: stat(rend), full: stat(full), calls: calls / frames };
  }, { i, frames, idle });
  const f = o => `${o.mean.toFixed(2)} ms (med ${o.med.toFixed(2)}, p95 ${o.p95.toFixed(2)})`;
  console.log(`[${i}] ${r.title.padEnd(14)} physics.update ${f(r.physics)}   render submit ${f(r.render)}   render+finish ${f(r.full)}${r.calls ? `   draw calls/frame ${r.calls.toFixed(1)}` : ''}`);
}
await browser.close();
server.close();

// Headless smoke + solvability tests.
// Usage: node tests/run-tests.mjs [levelIndex]
// Serves the repo, opens it in Chromium (no headset), and for every level:
//  1. checks that it is NOT solved by itself after a few seconds of idle physics
//  2. runs the level's solve() helper and checks that it completes
// Also fails on any console error / page error.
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

const only = process.argv[2] !== undefined ? Number(process.argv[2]) : null;
const shotDir = process.env.SHOT_DIR || null;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push(String(e)));

await page.goto(`http://localhost:${port}/?test`);
await page.waitForFunction(() => window.__game, null, { timeout: 20000 });
const count = await page.evaluate(() => window.__game.levels.length);
let failed = 0;
const results = [];
for (let i = 0; i < count; i++) {
  if (only !== null && i !== only) continue;
  const r = await page.evaluate(async (i) => {
    const G = window.__game;
    G.load(i);
    const title = G.game.def.title;
    G.simulate(5);
    const idle = { completed: G.game.completed, check: G.game.lastCheck };
    const solved = await G.autoSolve(i, 6);
    return { title, idle, solved };
  }, i);
  const ok = !r.idle.completed && r.solved.ok;
  if (!ok) failed++;
  results.push({ i, ...r, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${i}] ${r.title} — idle completed: ${r.idle.completed}; solve: ${JSON.stringify(r.solved)}`);
  if (shotDir) {
    await page.evaluate((i) => { window.__game.load(i); window.__game.simulate(0.5); window.__game.render(); }, i);
    await page.screenshot({ path: path.join(shotDir, `level-${String(i).padStart(2, '0')}.png`) });
  }
}
if (errors.length) { console.log('CONSOLE ERRORS:\n' + errors.join('\n')); failed++; }
await browser.close();
server.close();
console.log(failed ? `\n${failed} failure(s)` : '\nAll tests passed');
process.exit(failed ? 1 : 0);

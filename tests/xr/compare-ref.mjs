// Side-by-side of two builds in the emulated headset: the working tree against
// any git ref (e.g. the first version the user liked).
//
//   node tests/xr/compare-ref.mjs <git-ref> [level-index ...]
//   node tests/xr/compare-ref.mjs 27d7fef 0 1
//
// For each build and level it enters VR, looks at the bench from the spawn
// point and reports what is sent to the GPU per stereo frame (draw calls,
// triangles: counted at the WebGL API, so it works on builds that do not expose
// their renderer), plus a left-eye screenshot in $XR_SHOT_DIR (default
// tests/xr/shots/) named compare-<label>-level<N>.png.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch, quatFromEuler, ROOT } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = process.env.XR_SHOT_DIR || path.join(HERE, 'shots');
const [ref, ...levelArgs] = process.argv.slice(2);
if (!ref) { console.error('usage: node tests/xr/compare-ref.mjs <git-ref> [level-index ...]'); process.exit(2); }
const levels = levelArgs.length ? levelArgs.map(Number) : [0];

// Export the ref into a temporary directory and serve it from there.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-ref-'));
const tar = execFileSync('git', ['-C', ROOT, 'archive', '--format=tar', ref], { maxBuffer: 1 << 30 });
execFileSync('tar', ['-x', '-C', tmp], { input: tar });

const VIEWS = [
  ['forward', quatFromEuler(0, 0, 0)],
  ['bench', quatFromEuler(-0.55, 0, 0)],
];

async function measure(label, root, level) {
  const xr = await launch({ root, query: `level=${level}` });
  try {
    await xr.enterVR();
    await xr.setController('left', { pos: [-0.2, 1.05, -0.25], quat: quatFromEuler(-0.3, 0, 0) });
    await xr.setController('right', { pos: [0.2, 1.05, -0.25], quat: quatFromEuler(-0.3, 0, 0) });
    await xr.frames(30); // controller models load asynchronously
    const out = { label, level, views: {} };
    for (const [name, quat] of VIEWS) {
      await xr.setHead([0, 1.6, 0], quat);
      await xr.frames(3);
      const g = await xr.glStats({ frames: 3, freeze: true });
      out.views[name] = { draws: Math.round(g.drawsPerFrame), tris: Math.round(g.trisPerFrame) };
      await xr.eyeShot(path.join(SHOT_DIR, `compare-${label}-level${level + 1}-${name}.png`));
    }
    // A moving frame: what happens while the player carries nothing but the game runs.
    const run = await xr.glStats({ frames: 12 });
    out.running = { draws: Math.round(run.drawsPerFrame), texUploads: run.texUploads, links: run.links };
    out.frameRate = await xr.evaluate(() => (window.xrd.activeSession ? window.xrd.activeSession.frameRate : null));
    out.errors = xr.consoleErrors().length;
    return out;
  } finally { await xr.close(); }
}

const rows = [];
try {
  for (const level of levels) {
    rows.push(await measure(ref.replace(/[^\w.-]/g, '_'), tmp, level));
    rows.push(await measure('worktree', ROOT, level));
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const r of rows) {
  console.log(`${r.label.padEnd(12)} level ${r.level + 1}  forward: ${String(r.views.forward.draws).padStart(4)} draws ${String(r.views.forward.tris).padStart(7)} tris   bench: ${String(r.views.bench.draws).padStart(4)} draws ${String(r.views.bench.tris).padStart(7)} tris   running: ${r.running.draws} draws/frame   session ${r.frameRate} Hz   console errors ${r.errors}`);
}
await fs.promises.mkdir(SHOT_DIR, { recursive: true });
await fs.promises.writeFile(path.join(SHOT_DIR, 'compare.json'), JSON.stringify(rows, null, 2));
console.log(`screenshots and compare.json in ${SHOT_DIR}`);

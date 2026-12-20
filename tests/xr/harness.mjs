// Emulated-XR test harness for "Laboratorio Gravità".
//
// Runs the real game in headless Chromium with an emulated Meta Quest Pro WebXR
// runtime (IWER, vendored in tests/vendor/iwer) so XR-only code paths (stereo
// rendering, controllers, hand tracking, locomotion, session start/end) can be
// driven and inspected without a headset.
//
//   import { launch } from './harness.mjs';
//   const xr = await launch();
//   await xr.enterVR();
//   await xr.setController('right', { pos: [0.2, 1.2, -0.3] });
//   await xr.setButton('right', 'trigger', 1);
//   await xr.frames(3);
//   await xr.eyeShot('/tmp/shot.png');
//   console.log(await xr.state());
//   await xr.close();
//
// Every helper is also exported as a plain function taking the Playwright
// `page` first: enterVR(page), setHead(page, pos, quat), frames(page, n) …
//
// Coordinates: positions are [x, y, z] metres in the XR reference space
// (local-floor: origin on the floor under the player, -Z forward, +Y up).
// While the game's rig is at the origin this is also world space; after
// locomotion / snap turn use the *World helpers, which go through the rig.
// Orientations are quaternions [x, y, z, w]; quatFromEuler() / lookRotation()
// build them.
//
// Time: the page runs on a VIRTUAL clock. Every real animation frame advances
// performance.now() and the XR frame timestamp by exactly `frameStepMs`
// (default 1000/72), however long software rendering really took. So
// `frames(72)` is exactly one second of game time, and hand velocities are
// (distance moved per frame) × 72. See setFrameStep().
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const IWER_PATH = path.join(ROOT, 'tests', 'vendor', 'iwer', 'iwer.min.js');
export const DEFAULT_FRAME_STEP_MS = 1000 / 72;

/** Every hand pose id the vendored IWER build offers. */
export const HAND_POSES = ['default', 'pinch', 'point', 'open', 'flat', 'fist', 'thumbs-up', 'finger-gun', 'peace', 'three', 'four', 'ok', 'rock', 'call', 'pinch-middle', 'pinch-ring', 'pinch-pinky', 'tripod', 'key-pinch', 'microgesture', 'grip', 'claw', 'hook', 'cup'];
/** Touch Pro button ids (gamepad order: trigger, squeeze, -, thumbstick, a/x, b/y, thumbrest). */
export const BUTTONS = ['trigger', 'squeeze', 'thumbstick', 'a-button', 'b-button', 'x-button', 'y-button', 'thumbrest'];

// ---------------------------------------------------------------- math utils

export function quatFromEuler(x = 0, y = 0, z = 0) {
  // three.js 'YXZ' order (yaw, then pitch, then roll): the natural one for heads and hands.
  const c1 = Math.cos(y / 2), s1 = Math.sin(y / 2);
  const c2 = Math.cos(x / 2), s2 = Math.sin(x / 2);
  const c3 = Math.cos(z / 2), s3 = Math.sin(z / 2);
  return [
    c1 * s2 * c3 + s1 * c2 * s3,
    s1 * c2 * c3 - c1 * s2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3,
  ];
}

/** Quaternion whose -Z axis points from `from` to `to` (yaw + pitch, no roll). */
export function lookRotation(from, to) {
  const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.atan2(dy, Math.hypot(dx, dz));
  return quatFromEuler(pitch, yaw, 0);
}

export const v = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};

// ---------------------------------------------------------------- page side

/** Runs in the page before any game code (appended to the IWER bundle). */
function pageBootstrap(cfg) {
  /* global IWER */
  const realNow = performance.now.bind(performance);
  const realRAF = window.requestAnimationFrame.bind(window);
  const clock = { t: 0, step: cfg.frameStepMs, lastReal: -1, frame: 0, realStart: realNow() };
  // Virtual clock: one step per real animation frame.
  performance.now = () => clock.t;
  window.requestAnimationFrame = (cb) => realRAF((ts) => {
    if (ts !== clock.lastReal) { clock.lastReal = ts; clock.t += clock.step; clock.frame++; }
    cb(clock.t);
  });

  const device = new IWER.XRDevice(IWER[cfg.device], { stereoEnabled: true });
  device.installRuntime({ forceInstall: true });
  device.position.set(cfg.head[0], cfg.head[1], cfg.head[2]);
  window.xrd = device;

  const H = window.__xrh = {
    clock, realNow, device,
    xrFrames: 0,
    sessions: 0,
    events: [], // session / input events seen, for diagnostics
    hapticPulses: 0,
  };

  // What the app really sends to the GPU, counted at the WebGL API (independent
  // of three.js' own renderer.info, so it also works on builds that do not
  // expose their renderer): draw calls, triangles, texture uploads, shader links.
  const gl = H.gl = { draws: 0, tris: 0, texUploads: 0, texPixels: 0, links: 0, mipmaps: 0, uploads: [] };
  H.resetGl = () => { gl.draws = 0; gl.tris = 0; gl.texUploads = 0; gl.texPixels = 0; gl.links = 0; gl.mipmaps = 0; gl.uploads.length = 0; };
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const P = WebGL2RenderingContext.prototype;
    const wrap = (name, before) => {
      const orig = P[name];
      if (!orig) return;
      P[name] = function (...a) { before(a); return orig.apply(this, a); };
    };
    const tri = (mode, count, inst = 1) => { if (mode === 4) gl.tris += (count / 3) * inst; else if (mode === 5 || mode === 6) gl.tris += Math.max(0, count - 2) * inst; };
    wrap('drawElements', (a) => { gl.draws++; tri(a[0], a[1]); });
    wrap('drawArrays', (a) => { gl.draws++; tri(a[0], a[2]); });
    wrap('drawElementsInstanced', (a) => { gl.draws++; tri(a[0], a[1], a[4]); });
    wrap('drawArraysInstanced', (a) => { gl.draws++; tri(a[0], a[2], a[3]); });
    wrap('linkProgram', () => { gl.links++; });
    wrap('generateMipmap', () => { gl.mipmaps++; });
    const upload = (w, h) => { gl.texUploads++; gl.texPixels += w * h; if (gl.uploads.length < 200) gl.uploads.push([clock.frame, w, h]); };
    const size = (src) => (src && (src.videoWidth || src.naturalWidth || src.width) ? [src.videoWidth || src.naturalWidth || src.width, src.videoHeight || src.naturalHeight || src.height] : [0, 0]);
    // texImage2D(target, level, internalformat, width, height, border, format, type, src) | (target, level, internalformat, format, type, src)
    wrap('texImage2D', (a) => { if (a[1] !== 0) return; if (a.length >= 9) { if (a[8]) upload(a[3], a[4]); } else { const [w, h] = size(a[5]); if (w) upload(w, h); } });
    // texSubImage2D(target, level, x, y, width, height, format, type, src) | (target, level, x, y, format, type, src)
    wrap('texSubImage2D', (a) => { if (a[1] !== 0) return; if (a.length >= 9) upload(a[4], a[5]); else { const [w, h] = size(a[6]); if (w) upload(w, h); } });
  }

  // Real (wall-clock) milliseconds spent inside the app's XR frame callbacks.
  H.perf = { n: 0, sum: 0, max: 0 };
  H.resetPerf = () => { H.perf.n = 0; H.perf.sum = 0; H.perf.max = 0; };

  // Count XR frames of whatever session is active.
  const hookSession = (session) => {
    H.sessions++;
    H.events.push('sessionstart');
    const origRAF = session.requestAnimationFrame.bind(session);
    session.__rawRAF = origRAF; // untimed, for the harness's own callbacks
    session.requestAnimationFrame = (cb) => origRAF((t, frame) => {
      const t0 = realNow();
      try { return cb(t, frame); } finally {
        const ms = realNow() - t0;
        H.perf.n++; H.perf.sum += ms; if (ms > H.perf.max) H.perf.max = ms;
      }
    });
    const tick = () => { H.xrFrames++; if (device.activeSession === session) origRAF(tick); };
    origRAF(tick);
    session.addEventListener('end', () => H.events.push('sessionend'));
    for (const t of ['selectstart', 'selectend', 'select', 'squeezestart', 'squeezeend', 'squeeze', 'inputsourceschange']) {
      session.addEventListener(t, (e) => H.events.push(t + (e.inputSource ? ':' + e.inputSource.handedness : '')));
    }
  };
  const origRequest = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...args) => {
    H.lastSessionInit = args;
    const s = await origRequest(...args);
    hookSession(s);
    return s;
  };

  /** Resolves after n XR frames (or n window frames while no session is active). */
  H.frames = (n) => new Promise((resolve, reject) => {
    let k = 0;
    const started = realNow();
    const step = () => {
      if (++k >= n) return resolve(k);
      if (realNow() - started > 120000) return reject(new Error('frames(): timeout'));
      next();
    };
    const next = () => {
      const s = device.activeSession;
      if (s) (s.__rawRAF || s.requestAnimationFrame.bind(s))(step); else window.requestAnimationFrame(step);
    };
    next();
  });

  /**
   * Rendering on/off. Off replaces renderer.render() with only its non-drawing
   * side effects (world matrices, XR camera pose), which the game logic reads;
   * frames then cost ~16 ms instead of ~170 ms under software GL.
   */
  /** True while the app is presenting (falls back to the runtime when the app hides its renderer). */
  H.presenting = () => {
    const G = window.__game;
    if (G && G.renderer) return !!G.renderer.xr.isPresenting;
    return !!device.activeSession;
  };
  H.rendering = true;
  H.setRendering = (on) => {
    const G = window.__game;
    if (!G || !G.renderer) return false; // builds that do not expose their renderer always draw
    const r = G.renderer;
    if (!r.__xrhRender) r.__xrhRender = r.render;
    H.rendering = !!on;
    r.render = on ? r.__xrhRender : function (scene, camera) {
      if (scene.matrixWorldAutoUpdate === true) scene.updateMatrixWorld();
      if (camera.parent === null && camera.matrixWorldAutoUpdate === true) camera.updateMatrixWorld();
      if (r.xr.enabled === true && r.xr.isPresenting === true && r.xr.cameraAutoUpdate === true) r.xr.updateCamera(camera);
    };
    return true;
  };

  const input = (kind, side) => {
    const set = kind === 'hand' ? device.hands : device.controllers;
    const i = set[side];
    if (!i) throw new Error(`no ${kind} for side "${side}"`);
    return i;
  };
  H.input = input;
  H.setTransform = (target, pos, quat) => {
    if (pos) target.position.set(pos[0], pos[1], pos[2]);
    if (quat) target.quaternion.set(quat[0], quat[1], quat[2], quat[3]);
  };
  H.getTransform = (target) => ({
    pos: [target.position.x, target.position.y, target.position.z],
    quat: [target.quaternion.x, target.quaternion.y, target.quaternion.z, target.quaternion.w],
  });
}

// ---------------------------------------------------------------- launch

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

/** Static file server for the repo root on a free port. Records 404s. */
export async function serve(root = ROOT) {
  const missing = [];
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    const file = path.join(root, url === '/' ? 'index.html' : url);
    requests.push(url);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      missing.push(url);
      res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, missing, requests };
}

/**
 * Start a server + headless Chromium + a page with the emulated Quest Pro
 * installed, load the game and wait for window.__game.
 *
 * options:
 *   viewport      {width,height} of the stereo canvas (default 1600x800 → 800x800 per eye)
 *   query         extra URL query, e.g. 'level=1' or 'stats' (default '': start in the menu)
 *   frameStepMs   virtual time per frame (default 1000/72)
 *   device        IWER device config name (default 'metaQuestPro')
 *   head          initial headset position (default [0, 1.6, 0])
 *   storage       object to seed localStorage with (e.g. saved progress)
 *   root          directory to serve (default: repo root)
 *   render        false = start with drawing skipped (fast; screenshots still work)
 */
export async function launch(options = {}) {
  const {
    viewport = { width: 1600, height: 800 },
    query = '',
    frameStepMs = DEFAULT_FRAME_STEP_MS,
    device = 'metaQuestPro',
    head = [0, 1.6, 0],
    storage = null,
    root = ROOT,
    render = true,
  } = options;
  const { chromium } = require('playwright');
  const srv = await serve(root);
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport });
  const logs = [];
  const errors = [];
  page.on('console', (m) => {
    const type = m.type();
    const text = m.text();
    logs.push({ type, text });
    if (type === 'error') errors.push(text);
  });
  page.on('pageerror', (e) => { errors.push('PAGEERROR ' + (e && e.stack ? e.stack : String(e))); logs.push({ type: 'pageerror', text: String(e) }); });
  page.on('requestfailed', (r) => logs.push({ type: 'requestfailed', text: r.url() + ' ' + (r.failure() ? r.failure().errorText : '') }));

  const iwerSource = fs.readFileSync(IWER_PATH, 'utf8');
  const cfg = { frameStepMs, device, head };
  await page.addInitScript(`${iwerSource};\n(${pageBootstrap.toString()})(${JSON.stringify(cfg)});`);
  if (storage) {
    await page.addInitScript((data) => { for (const k of Object.keys(data)) localStorage.setItem(k, typeof data[k] === 'string' ? data[k] : JSON.stringify(data[k])); }, storage);
  }
  await page.goto(`http://127.0.0.1:${srv.port}/${query ? '?' + query : ''}`);
  // Poll (waitForFunction relies on rAF timing, which the virtual clock owns).
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    ready = await page.evaluate(() => typeof window.__game !== 'undefined');
    if (!ready) await page.waitForTimeout(250);
  }
  if (!ready) {
    await browser.close(); srv.server.close();
    throw new Error('window.__game never appeared. Console: ' + errors.join(' | '));
  }
  if (!render) await setRendering(page, false);
  return new XRHarness({ page, browser, server: srv.server, port: srv.port, missing: srv.missing, requests: srv.requests, logs, errors, viewport });
}

// ---------------------------------------------------------------- helpers (page first)

/** Click "Entra in VR" (or "Mixed Reality" with mode 'ar') and wait until the game presents. */
export async function enterVR(page, { mode = 'vr', timeoutMs = 60000 } = {}) {
  const id = mode === 'ar' ? '#btn-ar' : '#btn-vr';
  const t0 = Date.now();
  for (;;) {
    const disabled = await page.evaluate((sel) => { const b = document.querySelector(sel); return !b || b.disabled; }, id);
    if (!disabled) break;
    if (Date.now() - t0 > timeoutMs) throw new Error(`enterVR: ${id} stayed disabled (status: ${await page.evaluate(() => document.getElementById('status')?.textContent)})`);
    await page.waitForTimeout(200);
  }
  // A DOM click (not page.click): the overlay may be hidden by a previous session's CSS state.
  await page.evaluate((sel) => document.querySelector(sel).click(), id);
  for (;;) {
    const presenting = await page.evaluate(() => window.__xrh.presenting());
    if (presenting) break;
    if (Date.now() - t0 > timeoutMs) throw new Error('enterVR: session never started presenting');
    await page.waitForTimeout(100);
  }
  await frames(page, 3);
}

/** End the XR session (like pressing the Meta button → quit) and wait for the game to notice. */
export async function exitVR(page) {
  await page.evaluate(async () => { const s = window.xrd.activeSession; if (s) await s.end(); });
  for (let i = 0; i < 100; i++) {
    if (!(await page.evaluate(() => window.__xrh.presenting()))) break;
    await page.waitForTimeout(50);
  }
  await frames(page, 2);
}

/** Let n XR frames elapse (window animation frames when no session is active). */
export async function frames(page, n = 1) {
  if (n <= 0) return 0;
  return page.evaluate((k) => window.__xrh.frames(k), n);
}

/** Let `s` seconds of game time elapse (rounded up to whole frames). */
export async function seconds(page, s) {
  const step = await page.evaluate(() => window.__xrh.clock.step);
  return frames(page, Math.max(1, Math.ceil((s * 1000) / step)));
}

/** Virtual milliseconds added per frame. The game clamps its dt to 50 ms. */
export async function setFrameStep(page, ms) {
  await page.evaluate((m) => { window.__xrh.clock.step = m; }, ms);
}

/**
 * Turn drawing on/off (see launch({ render })). Game logic is unaffected;
 * eyeShot()/stereoShot() switch it back on for the capture.
 */
export async function setRendering(page, on) {
  await page.evaluate((v) => window.__xrh.setRendering(v), on);
}

/** Wall-clock cost of the app's XR frame callback since the last reset: { n, avgMs, maxMs }. */
export async function perf(page, { reset = false } = {}) {
  return page.evaluate((r) => {
    const p = window.__xrh.perf;
    const out = { n: p.n, avgMs: p.n ? p.sum / p.n : 0, maxMs: p.max };
    if (r) window.__xrh.resetPerf();
    return out;
  }, reset);
}

export async function setHead(page, pos, quat) {
  await page.evaluate(([p, q]) => window.__xrh.setTransform(window.xrd, p, q), [pos || null, quat || null]);
}
export async function getHead(page) {
  return page.evaluate(() => window.__xrh.getTransform(window.xrd));
}

/** Make controllers the active input (IWER's default) and connect both. */
export async function useControllers(page) {
  await page.evaluate(() => { window.xrd.primaryInputMode = 'controller'; });
  await frames(page, 3);
}
/** Switch the emulated device to hand tracking. */
export async function useHands(page) {
  await page.evaluate(() => { window.xrd.primaryInputMode = 'hand'; });
  await frames(page, 3);
}
export async function inputMode(page) {
  return page.evaluate(() => window.xrd.primaryInputMode);
}

/** Pose of the controller's target-ray space (the aim pose; the grip is offset from it). */
export async function setController(page, side, { pos, quat } = {}) {
  await page.evaluate(([s, p, q]) => window.__xrh.setTransform(window.__xrh.input('controller', s), p, q), [side, pos || null, quat || null]);
}
export async function getController(page, side) {
  return page.evaluate((s) => window.__xrh.getTransform(window.__xrh.input('controller', s)), side);
}
/** value 0..1. ids: trigger, squeeze, thumbstick, a-button, b-button (right), x-button, y-button (left), thumbrest. */
export async function setButton(page, side, id, value) {
  await page.evaluate(([s, b, val]) => {
    const c = window.__xrh.input('controller', s);
    c.updateButtonValue(b, val);
    c.updateButtonTouch(b, val > 0);
  }, [side, id, value]);
}
export async function setThumbstick(page, side, x, y) {
  await page.evaluate(([s, ax, ay]) => window.__xrh.input('controller', s).updateAxes('thumbstick', ax, ay), [side, x, y]);
}
/**
 * Tracking loss without a disconnect (a hand that leaves the cameras' view, a
 * controller held behind the back): the input source stays connected but the
 * runtime returns no pose for it. setTracking(page, 'right', false) / (…, true).
 */
export async function setTracking(page, side, tracked) {
  await page.evaluate(([sd, on]) => {
    const H = window.__xrh;
    if (!H.lost) {
      H.lost = new Set();
      const F = window.XRFrame.prototype;
      const getPose = F.getPose, getJointPose = F.getJointPose;
      const sources = (frame) => (frame.session ? frame.session.inputSources : []);
      F.getPose = function (space, base) {
        if (H.lost.size) for (const s of sources(this)) if (H.lost.has(s.handedness) && (space === s.gripSpace || space === s.targetRaySpace)) return null;
        return getPose.call(this, space, base);
      };
      if (getJointPose) F.getJointPose = function (joint, base) {
        if (H.lost.size) for (const s of sources(this)) if (H.lost.has(s.handedness) && s.hand) for (const j of s.hand.values()) if (j === joint) return null;
        return getJointPose.call(this, joint, base);
      };
    }
    if (on) H.lost.delete(sd); else H.lost.add(sd);
  }, [side, tracked]);
}
export async function setConnected(page, kind, side, connected) {
  await page.evaluate(([k, s, c]) => { window.__xrh.input(k, s).connected = c; }, [kind, side, connected]);
}

/**
 * Hand state. `pos`/`quat` place the hand's target-ray space; `pose` is one of
 * HAND_POSES ('open', 'fist', 'point', 'default' = relaxed, …); `pinch` 0..1
 * blends the pose toward IWER's pinch pose (the runtime's own select fires at
 * 0.9 and releases at 0.7).
 */
export async function setHand(page, side, { pos, quat, pose, pinch } = {}) {
  await page.evaluate(([s, p, q, poseId, pv]) => {
    const h = window.__xrh.input('hand', s);
    window.__xrh.setTransform(h, p, q);
    if (poseId) h.poseId = poseId;
    if (pv !== null) h.updatePinchValue(pv);
  }, [side, pos || null, quat || null, pose || null, pinch === undefined ? null : pinch]);
}
export async function getHand(page, side) {
  return page.evaluate((s) => {
    const h = window.__xrh.input('hand', s);
    return { ...window.__xrh.getTransform(h), pose: h.poseId, pinch: h.pinchValue, connected: h.connected };
  }, side);
}
/**
 * Blend fingers of the current pose toward another pose (IWER setFingerPose):
 * e.g. setFingers(page, 'right', 'fist', 0.5) half-closes the hand,
 * setFingers(page, 'right', 'fist', 1, ['middle', 'ring', 'pinky']) curls three fingers.
 * weight 0 clears the blend.
 */
export async function setFingers(page, side, poseId, weight, fingers = ['thumb', 'index', 'middle', 'ring', 'pinky']) {
  await page.evaluate(([s, id, w, fs]) => {
    const h = window.__xrh.input('hand', s);
    for (const f of fs) { if (w <= 0) h.clearFingerPoses(f); else h.setFingerPose(f, id, w); }
  }, [side, poseId, weight, fingers]);
}
export const setHandPose = (page, side, pose) => setHand(page, side, { pose });
export const setPinch = (page, side, pinch) => setHand(page, side, { pinch });

/** Generic setter: kind 'controller' | 'hand'. */
export async function setInput(page, kind, side, { pos, quat } = {}) {
  await page.evaluate(([k, s, p, q]) => window.__xrh.setTransform(window.__xrh.input(k, s), p, q), [kind, side, pos || null, quat || null]);
}
export async function getInput(page, kind, side) {
  return page.evaluate(([k, s]) => window.__xrh.getTransform(window.__xrh.input(k, s)), [kind, side]);
}

/**
 * Move an input from where it is to `pos` (and optionally `quat`) over `n`
 * frames in a straight line. Speed = distance / (n × frame step).
 */
export async function moveInput(page, kind, side, { pos, quat }, n = 12) {
  const start = await getInput(page, kind, side);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const p = pos ? v.lerp(start.pos, pos, t) : null;
    await setInput(page, kind, side, { pos: p, quat: i === n ? quat : undefined });
    await frames(page, 1);
  }
}

// ---------------------------------------------------------------- game state

/**
 * Everything observable about the running game in one object (plain JSON):
 * mode/level/completion, XR session, rig, head, both manipulators (as the
 * game sees them), dynamic objects, UI boards, render stats.
 */
export async function state(page) {
  return page.evaluate(() => {
    const G = window.__game;
    if (!G) return null;
    const T = G.THREE;
    const game = G.game;
    const arr = (o) => [o.x, o.y, o.z];
    const rig = G.camera.parent;
    const wp = new T.Vector3(), wq = new T.Quaternion(), ws = new T.Vector3();
    G.camera.updateWorldMatrix(true, false);
    G.camera.matrixWorld.decompose(wp, wq, ws);
    const xr = G.renderer.xr;
    const session = xr.getSession ? xr.getSession() : null;
    const manips = [...game.rayui.dots.keys()].map((m) => ({
      id: m.id, side: m.side, mode: m.mode, active: m.active, tracked: m.tracked,
      position: arr(m.position), quaternion: [m.quaternion.x, m.quaternion.y, m.quaternion.z, m.quaternion.w],
      tip: arr(m.tip), rayOrigin: arr(m.rayOrigin), rayDirection: arr(m.rayDirection), rayValid: m.rayValid,
      grab: m.grab, grabType: m.grabType, grabRadius: m.grabRadius, allowDistant: m.allowDistant,
      velocity: arr(m.velocity), speed: m.velocity.length(),
      held: m.held ? (m.held.userData.kind || 'object') : null,
      hovered: m.hovered ? (m.hovered.userData.kind || 'object') : null,
      hoverDistant: m.hoverDistant, pinch: m.pinch, curl: m.curl, stick: [m.stick.x, m.stick.y],
      indexCurl: m.indexCurl ?? null, pointing: m.pointing ?? null, pokeReady: m.pokeReady ?? null,
      nearDistance: Number.isFinite(m.nearDistance) ? m.nearDistance : null, uiAim: !!m.uiAim,
      uiHitDistance: Number.isFinite(m.uiHitDistance) ? m.uiHitDistance : null,
      dotVisible: !!(game.rayui.dots.get(m) && game.rayui.dots.get(m).visible),
    }));
    const objects = game.props.dynamics.map((e, i) => ({
      i, kind: e.kind, mass: e.body.mass,
      pos: arr(e.body.position), vel: arr(e.body.velocity), speed: e.body.velocity.length(),
      meshPos: arr(e.mesh.position),
      held: G.grab.isHeld(e.body), sleeping: e.body.sleepState === 2,
    }));
    const boards = game.rayui.boards.map((b) => {
      const p = new T.Vector3(); b.mesh.getWorldPosition(p);
      let shown = true; for (let o = b.mesh; o; o = o.parent) if (!o.visible) shown = false;
      return { name: b.mesh.name, visible: shown, pos: arr(p), width: b.width, height: b.height, hovered: b.hovered ? { id: b.hovered.id, data: b.hovered.data ?? null } : null, regions: b.regions.length };
    });
    const info = G.renderer.info;
    return {
      mode: game.mode, index: game.index, title: game.def ? game.def.title : null,
      completed: game.completed, check: game.lastCheck, elapsed: game.elapsed, hintLevel: game.hintLevel,
      unlocked: game.progress.unlocked,
      presenting: xr.isPresenting,
      session: session ? { frameRate: session.frameRate, blend: session.environmentBlendMode, inputSources: [...session.inputSources].map((s) => ({ handedness: s.handedness, hand: !!s.hand, profiles: [...s.profiles] })) } : null,
      overlayHidden: document.getElementById('overlay').classList.contains('hidden'),
      rig: { pos: arr(rig.position), yaw: rig.rotation.y },
      head: { pos: arr(wp), quat: [wq.x, wq.y, wq.z, wq.w] },
      manips, objects, boards,
      holds: G.grab.holds.size,
      render: { calls: info.render.calls, triangles: info.render.triangles, programs: info.programs ? info.programs.length : 0, textures: info.memory.textures, geometries: info.memory.geometries },
      xrFrames: window.__xrh.xrFrames, clock: window.__xrh.clock.t,
    };
  });
}

/** The game's manipulator for a side (null until the game has seen that input in XR). */
export async function manip(page, side) {
  const s = await state(page);
  return s.manips.find((m) => m.side === side && m.active) || s.manips.find((m) => m.side === side) || null;
}

/**
 * World-space transform of the game's rig (locomotion). XR-space → world:
 * world = rigPos + rotY(yaw) · xr.
 */
export async function rig(page) {
  return page.evaluate(() => { const r = window.__game.camera.parent; return { pos: [r.position.x, r.position.y, r.position.z], yaw: r.rotation.y }; });
}
export function xrToWorld(rigT, p) {
  const c = Math.cos(rigT.yaw), s = Math.sin(rigT.yaw);
  return [rigT.pos[0] + c * p[0] + s * p[2], rigT.pos[1] + p[1], rigT.pos[2] - s * p[0] + c * p[2]];
}
export function worldToXr(rigT, p) {
  const x = p[0] - rigT.pos[0], y = p[1] - rigT.pos[1], z = p[2] - rigT.pos[2];
  const c = Math.cos(rigT.yaw), s = Math.sin(rigT.yaw);
  return [c * x - s * z, y, s * x + c * z];
}
export function worldDeltaToXr(rigT, d) {
  const c = Math.cos(rigT.yaw), s = Math.sin(rigT.yaw);
  return [c * d[0] - s * d[2], d[1], s * d[0] + c * d[2]];
}

/**
 * Closed-loop placement: translate the input (keeping its orientation) until
 * the point the GAME uses for it — `what`: 'position' (grab point), 'tip'
 * (poke point) or 'rayOrigin' — is at world position `target`. Works for
 * controllers and hands, with any rig transform. Returns the remaining error
 * in metres.
 *   steps: frames the move is spread over (1 = teleport). Use more to mimic a
 *   real reach (hand filters and the poke system react to speed).
 */
export async function movePointTo(page, kind, side, target, { what = 'position', steps = 1, settle = 2, tolerance = 0.002, iterations = 4 } = {}) {
  let err = Infinity;
  for (let it = 0; it < iterations; it++) {
    const m = await manip(page, side);
    if (!m) throw new Error(`movePointTo: the game has no manipulator for ${side} yet`);
    const delta = v.sub(target, m[what]);
    err = v.len(delta);
    if (err < tolerance) break;
    const r = await rig(page);
    const dXr = worldDeltaToXr(r, delta);
    const cur = await getInput(page, kind, side);
    const dest = v.add(cur.pos, dXr);
    if (steps > 1 && it === 0) await moveInput(page, kind, side, { pos: dest }, steps);
    else await setInput(page, kind, side, { pos: dest });
    await frames(page, settle);
  }
  return err;
}

/** Aim an input's ray at a world point from where it is (sets the orientation only). */
export async function aimAt(page, kind, side, target, { settle = 2 } = {}) {
  const r = await rig(page);
  const cur = await getInput(page, kind, side);
  const from = cur.pos;
  const to = worldToXr(r, target);
  await setInput(page, kind, side, { quat: lookRotation(from, to) });
  await frames(page, settle);
  // Second pass: correct for any offset between the device pose and the game's ray.
  const m = await manip(page, side);
  if (m && m.rayValid) {
    const o = worldToXr(r, m.rayOrigin);
    await setInput(page, kind, side, { quat: lookRotation(o, to) });
    await frames(page, settle);
  }
}

/** World-space centre of a UI board region ({ board: 'level-menu', id: 'level', data: 0 }). */
export async function regionCenter(page, { board, id, data }) {
  return page.evaluate(([name, rid, rdata]) => {
    const G = window.__game, T = G.THREE;
    const b = G.game.rayui.boards.find((x) => x.mesh.name === name);
    if (!b) return null;
    const r = b.regions.find((x) => x.id === rid && (rdata === null || x.data === rdata));
    if (!r) return null;
    const sx = b.width / b.W, sy = b.height / b.H;
    const p = new T.Vector3((r.x + r.w / 2) * sx - b.width / 2, b.height / 2 - (r.y + r.h / 2) * sy, 0);
    b.mesh.updateWorldMatrix(true, false);
    const n = new T.Vector3(0, 0, 1).transformDirection(b.mesh.matrixWorld);
    p.applyMatrix4(b.mesh.matrixWorld);
    return { pos: [p.x, p.y, p.z], normal: [n.x, n.y, n.z], enabled: r.enabled !== false, sizeM: [r.w * sx, r.h * sy] };
  }, [board, id, data === undefined ? null : data]);
}

/** World pose of a console button by label fragment ('Reset', 'Menu', 'Aiuto', 'Prec', 'Succ'). */
export async function consoleButton(page, label) {
  return page.evaluate((text) => {
    const G = window.__game, T = G.THREE, game = G.game;
    const map = { reset: game.btnReset, menu: game.btnMenu, aiuto: game.btnHint, hint: game.btnHint, prec: game.btnPrev, succ: game.btnNext };
    const btn = map[String(text).toLowerCase()];
    if (!btn) return null;
    btn.group.updateWorldMatrix(true, true);
    const top = new T.Vector3(0, 0.04, 0).applyMatrix4(btn.group.matrixWorld);
    const base = new T.Vector3(0, 0, 0).applyMatrix4(btn.group.matrixWorld);
    const up = new T.Vector3(0, 1, 0).transformDirection(btn.group.matrixWorld);
    return { top: [top.x, top.y, top.z], base: [base.x, base.y, base.z], up: [up.x, up.y, up.z], radius: btn.radius, pressed: !!btn.pressed };
  }, label);
}

/**
 * Scene-graph facts about the XR visuals, for alignment checks: where the
 * controller/hand models and pointers are drawn versus where the tracked
 * spaces and the game's manipulators are.
 */
export async function visuals(page) {
  return page.evaluate(() => {
    const G = window.__game, T = G.THREE;
    const xr = G.renderer.xr;
    const out = [];
    const wpos = (o) => { const p = new T.Vector3(); o.updateWorldMatrix(true, false); o.getWorldPosition(p); return [p.x, p.y, p.z]; };
    const shown = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
    const bbox = (o) => {
      const b = new T.Box3().setFromObject(o);
      if (b.isEmpty()) return null;
      return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z], size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z] };
    };
    for (let i = 0; i < 2; i++) {
      const grip = xr.getControllerGrip(i), ray = xr.getController(i), hand = xr.getHand(i);
      const model = grip.getObjectByName('controller-model');
      const handModel = hand.getObjectByName('hand-model');
      let ctrlMeshes = 0, handMeshes = 0, fallbackVisible = false;
      if (model) model.traverse((o) => { if (o.isMesh && shown(o)) ctrlMeshes++; });
      if (handModel) handModel.traverse((o) => { if (o.isMesh && shown(o)) handMeshes++; });
      // The fallback controller visual is the grip's first Group child that is not the model root.
      for (const c of grip.children) if (c !== model && c.isGroup && c.children.length === 3) fallbackVisible = shown(c);
      const joints = {};
      for (const name of ['wrist', 'thumb-tip', 'index-finger-tip', 'middle-finger-tip', 'ring-finger-tip', 'pinky-finger-tip', 'index-finger-phalanx-proximal', 'middle-finger-phalanx-proximal', 'middle-finger-metacarpal']) {
        const j = hand.joints && hand.joints[name];
        if (j) joints[name] = { pos: wpos(j), visible: j.visible };
      }
      out.push({
        index: i,
        gripVisible: shown(grip), rayVisible: shown(ray), handVisible: shown(hand),
        gripPos: wpos(grip), rayPos: wpos(ray),
        controllerModelMeshes: ctrlMeshes, controllerModelBox: model && ctrlMeshes ? bbox(model) : null,
        fallbackControllerVisible: fallbackVisible,
        handModelMeshes: handMeshes, handModelBox: handModel && handMeshes ? bbox(handModel) : null,
        joints,
      });
    }
    const named = {};
    G.game.scene.traverse((o) => {
      if (o.name !== 'pointer-ray' && o.name !== 'pointer-reticle') return;
      const e = { visible: shown(o), pos: wpos(o) };
      if (o.name === 'pointer-ray') {
        // The pointer publishes what it draws: world start / end, width at the base, opacity, mode.
        const r = o.userData.ray;
        e.start = [r.start.x, r.start.y, r.start.z]; e.end = [r.end.x, r.end.y, r.end.z];
        e.startWidth = r.width; e.peakAlpha = r.alpha; e.mode = r.mode;
        e.length = Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1], e.end[2] - e.start[2]);
      } else e.scale = o.scale.x;
      (named[o.name] = named[o.name] || []).push(e);
    });
    const outlines = [];
    G.game.scene.traverse((o) => { if (o.name === 'hover-outline') { let n = 0; o.traverse((c) => { if (c.isMesh && shown(c)) n++; }); outlines.push({ visible: shown(o) && n > 0, meshes: n }); } });
    const jointMeshes = [];
    G.game.scene.children.forEach((o) => { if (o.isInstancedMesh) jointMeshes.push({ visible: o.visible, count: o.count }); });
    return { slots: out, pointers: named, jointMeshes, outlines };
  });
}

/** Run arbitrary code in the page (Playwright page.evaluate passthrough). */
export const evaluate = (page, fn, arg) => page.evaluate(fn, arg);

// ---------------------------------------------------------------- screenshots

async function ensureDir(file) { await fs.promises.mkdir(path.dirname(file), { recursive: true }); }

/**
 * Draw a few frames with the game clock stopped (so taking a picture never
 * changes the outcome of a test), run `fn`, then restore clock and render mode.
 */
async function withFrozenFrame(page, fn) {
  const prev = await page.evaluate(() => {
    const H = window.__xrh;
    const p = { step: H.clock.step, rendering: H.rendering };
    H.clock.step = 0;
    H.setRendering(true);
    return p;
  });
  try {
    await frames(page, 3);
    return await fn();
  } finally {
    await page.evaluate((p) => { window.__xrh.clock.step = p.step; window.__xrh.setRendering(p.rendering); }, prev);
  }
}

/**
 * renderer.info for one really drawn frame (both eyes + shadow pass), with the
 * game clock stopped: { calls, triangles, programs, textures, geometries, shadowPass }.
 */
export async function renderInfo(page) {
  return withFrozenFrame(page, () => page.evaluate(() => {
    const G = window.__game, info = G.renderer.info;
    return {
      calls: info.render.calls, triangles: info.render.triangles, lines: info.render.lines, points: info.render.points,
      programs: info.programs ? info.programs.length : 0, textures: info.memory.textures, geometries: info.memory.geometries,
    };
  }));
}

/**
 * GPU-facing cost of `n` really drawn frames, counted at the WebGL API (see the
 * bootstrap): per-frame draw calls and triangles (both eyes + shadow pass +
 * anything else), and the totals of texture uploads (level 0, with pixel
 * count), mipmap generations and shader program links over the n frames.
 *   freeze: true  → game clock stopped (a still picture: steady-state cost)
 *   freeze: false → the game keeps running (catches uploads / compiles caused by gameplay)
 *   during: async () => {}  → drive inputs while the frames are counted (then n is ignored)
 */
export async function glStats(page, { frames: n = 3, freeze = false, during = null } = {}) {
  const prev = await page.evaluate((fz) => {
    const H = window.__xrh;
    const p = { step: H.clock.step, rendering: H.rendering };
    if (fz) H.clock.step = 0;
    H.setRendering(true);
    return p;
  }, freeze);
  try {
    await frames(page, 2); // let the first drawn frame settle
    const f0 = await page.evaluate(() => { window.__xrh.resetGl(); return window.__xrh.xrFrames; });
    if (during) await during(); else await frames(page, n);
    return await page.evaluate((start) => {
      const H = window.__xrh, g = H.gl;
      const k = Math.max(1, H.xrFrames - start);
      return {
        frames: k, drawsPerFrame: g.draws / k, trisPerFrame: g.tris / k,
        texUploads: g.texUploads, texPixels: g.texPixels, mipmaps: g.mipmaps, links: g.links,
        uploads: g.uploads.map(([f, w, h]) => `${w}x${h}`),
      };
    }, f0);
  } finally {
    await page.evaluate((p) => { window.__xrh.clock.step = p.step; window.__xrh.setRendering(p.rendering); }, prev);
  }
}

/** Both eyes side by side, exactly as the emulated headset canvas shows them. */
export async function stereoShot(page, file) {
  await ensureDir(file);
  await withFrozenFrame(page, () => page.screenshot({ path: file }));
  return file;
}

/** LEFT eye only (readable). `eye: 'right'` for the other one. */
export async function eyeShot(page, file, { eye = 'left' } = {}) {
  await ensureDir(file);
  const size = page.viewportSize();
  await withFrozenFrame(page, async () => {
    const presenting = await page.evaluate(() => window.__xrh.presenting());
    if (!presenting) return page.screenshot({ path: file });
    const w = Math.floor(size.width / 2);
    return page.screenshot({ path: file, clip: { x: eye === 'right' ? w : 0, y: 0, width: w, height: size.height } });
  });
  return file;
}

// ---------------------------------------------------------------- object wrapper

/** Bound convenience wrapper returned by launch(). */
export class XRHarness {
  constructor(ctx) { Object.assign(this, ctx); }
  enterVR(o) { return enterVR(this.page, o); }
  exitVR() { return exitVR(this.page); }
  frames(n) { return frames(this.page, n); }
  seconds(s) { return seconds(this.page, s); }
  setFrameStep(ms) { return setFrameStep(this.page, ms); }
  setRendering(on) { return setRendering(this.page, on); }
  perf(o) { return perf(this.page, o); }
  setHead(pos, quat) { return setHead(this.page, pos, quat); }
  getHead() { return getHead(this.page); }
  useControllers() { return useControllers(this.page); }
  useHands() { return useHands(this.page); }
  inputMode() { return inputMode(this.page); }
  setController(side, t) { return setController(this.page, side, t); }
  getController(side) { return getController(this.page, side); }
  setButton(side, id, value) { return setButton(this.page, side, id, value); }
  setThumbstick(side, x, y) { return setThumbstick(this.page, side, x, y); }
  setConnected(kind, side, c) { return setConnected(this.page, kind, side, c); }
  setTracking(side, tracked) { return setTracking(this.page, side, tracked); }
  setHand(side, t) { return setHand(this.page, side, t); }
  getHand(side) { return getHand(this.page, side); }
  setHandPose(side, pose) { return setHandPose(this.page, side, pose); }
  setPinch(side, value) { return setPinch(this.page, side, value); }
  setFingers(side, poseId, weight, fingers) { return setFingers(this.page, side, poseId, weight, fingers); }
  renderInfo() { return renderInfo(this.page); }
  glStats(o) { return glStats(this.page, o); }
  setInput(kind, side, t) { return setInput(this.page, kind, side, t); }
  getInput(kind, side) { return getInput(this.page, kind, side); }
  moveInput(kind, side, t, n) { return moveInput(this.page, kind, side, t, n); }
  movePointTo(kind, side, target, o) { return movePointTo(this.page, kind, side, target, o); }
  aimAt(kind, side, target, o) { return aimAt(this.page, kind, side, target, o); }
  state() { return state(this.page); }
  manip(side) { return manip(this.page, side); }
  rig() { return rig(this.page); }
  visuals() { return visuals(this.page); }
  regionCenter(q) { return regionCenter(this.page, q); }
  consoleButton(label) { return consoleButton(this.page, label); }
  evaluate(fn, arg) { return this.page.evaluate(fn, arg); }
  eyeShot(file, o) { return eyeShot(this.page, file, o); }
  stereoShot(file) { return stereoShot(this.page, file); }
  /** Console errors + page errors collected so far. */
  consoleErrors() { return [...this.errors]; }
  async close() {
    try { await this.browser.close(); } catch (e) { /* already closed */ }
    await new Promise((r) => this.server.close(r));
  }
}

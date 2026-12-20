import * as THREE from 'three';
import { InputModels, Pointer } from './xr-visuals.js';

// ---------- Hand tracking tuning ----------
const PINCH_START = 0.02; // metres between thumb tip and index tip (joint centres)
const PINCH_END = 0.042;
const FIST_START = 0.62; // average curl of middle/ring/pinky (0 open … 1 closed)
const FIST_END = 0.38;
const FIST_HOVER = 0.32; // above this the hand aims with the palm instead of the pinch
const PALM_OFFSET = 0.045; // grab point in front of the palm (metres)
const TRACKING_GRACE = 0.14; // seconds a held object survives a tracking dropout
const NEAR_RADIUS = { controller: 0.05, pinch: 0.045, palm: 0.07, mouse: 0.045 };

// ---------- Velocity estimation ----------
const HISTORY_SIZE = 32;
const STRIDE = 14; // t, p(3), q(4), v(3), w(3)
const FIT_WINDOW = 0.08; // seconds of samples for the least-squares fit
const THROW_WINDOW = 0.12; // seconds searched for the throw peak

const HAND_JOINTS = [
  'wrist',
  'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip',
  'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate', 'index-finger-phalanx-distal', 'index-finger-tip',
  'middle-finger-metacarpal', 'middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip',
  'ring-finger-metacarpal', 'ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal', 'ring-finger-tip',
  'pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal', 'pinky-finger-tip',
];
const CURL_FINGERS = ['middle', 'ring', 'pinky'].map(f => ['proximal', 'intermediate', 'distal'].map(j => `${f}-finger-phalanx-${j}`).concat(`${f}-finger-tip`));

// Scratch objects (never allocate in per-frame paths).
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _rigQ = new THREE.Quaternion();
const _offset = new THREE.Vector3();
const _color = new THREE.Color();
const _eye = new THREE.Vector3();
const _hoverColor = new THREE.Color(0xffc66d);
const _idleColor = new THREE.Color(0xdfe8ff);

/**
 * Fixed-size ring buffer of pose samples. `length = 0` clears it (kept for
 * compatibility with code that used to reset a plain array).
 */
class PoseHistory {
  constructor(size) {
    this.size = size;
    this.data = new Float64Array(size * STRIDE);
    this.count = 0;
    this.head = 0; // next write slot
  }
  get length() { return this.count; }
  set length(n) { if (n <= 0) { this.count = 0; this.head = 0; } }
  /** Offset into data of the i-th newest sample (0 = newest). */
  at(i) { return ((this.head - 1 - i + this.size * 2) % this.size) * STRIDE; }
  push(t, p, q) {
    const o = this.head * STRIDE;
    const d = this.data;
    d[o] = t;
    d[o + 1] = p.x; d[o + 2] = p.y; d[o + 3] = p.z;
    d[o + 4] = q.x; d[o + 5] = q.y; d[o + 6] = q.z; d[o + 7] = q.w;
    d[o + 8] = d[o + 9] = d[o + 10] = 0;
    d[o + 11] = d[o + 12] = d[o + 13] = 0;
    this.head = (this.head + 1) % this.size;
    if (this.count < this.size) this.count++;
    return o;
  }
}

/** One Euro filter (Casiez et al.) for a single scalar channel. */
class OneEuro {
  constructor(minCutoff, beta, dCutoff = 1.0) {
    this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff;
    this.reset();
  }
  reset() { this.x = 0; this.dx = 0; this.ready = false; }
  static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  filter(x, dt) {
    if (!this.ready || dt <= 0) { this.x = x; this.dx = 0; this.ready = true; return x; }
    const dx = (x - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (x - this.x);
    return this.x;
  }
}

/** One Euro filter on a pose (position + orientation). */
class PoseFilter {
  constructor() {
    this.p = [new OneEuro(1.2, 6), new OneEuro(1.2, 6), new OneEuro(1.2, 6)];
    this.q = [new OneEuro(1.5, 1.2), new OneEuro(1.5, 1.2), new OneEuro(1.5, 1.2), new OneEuro(1.5, 1.2)];
    this.last = new THREE.Quaternion();
    this.ready = false;
  }
  reset() { for (const f of this.p) f.reset(); for (const f of this.q) f.reset(); this.ready = false; }
  apply(pos, quat, dt) {
    // Keep quaternions on one hemisphere so the per-component filter is continuous.
    if (this.ready && this.last.dot(quat) < 0) quat.set(-quat.x, -quat.y, -quat.z, -quat.w);
    pos.set(this.p[0].filter(pos.x, dt), this.p[1].filter(pos.y, dt), this.p[2].filter(pos.z, dt));
    quat.set(this.q[0].filter(quat.x, dt), this.q[1].filter(quat.y, dt), this.q[2].filter(quat.z, dt), this.q[3].filter(quat.w, dt)).normalize();
    this.last.copy(quat);
    this.ready = true;
  }
}

/**
 * A Manipulator is anything that can grab and poke: an XR controller,
 * a tracked hand, or the desktop mouse. All poses are in world space.
 */
export class Manipulator {
  constructor(id) {
    this.id = id;
    this.mode = 'none'; // 'controller' | 'hand' | 'mouse' | 'none'
    this.side = 'none';
    this.active = false;
    this.tracked = false; // pose currently valid (false while hand/controller tracking is lost)
    this.position = new THREE.Vector3(); // grab point
    this.quaternion = new THREE.Quaternion(); // grab orientation
    this.tip = new THREE.Vector3(); // poke point
    this.tipRadius = 0.012;
    this.rayOrigin = new THREE.Vector3();
    this.rayDirection = new THREE.Vector3(0, 0, -1);
    this.rayValid = false;
    this.grab = false;
    this.grabStarted = false;
    this.grabEnded = false;
    // How the current/next grab happens: 'controller' | 'pinch' | 'palm' | 'mouse'.
    this.grabType = 'controller';
    this.grabRadius = NEAR_RADIUS.controller; // near-grab reach from the object surface
    this.allowDistant = true; // distance grab (pointing) allowed in the current pose
    this.velocity = new THREE.Vector3(); // linear velocity of the grab point (world)
    this.angularVelocity = new THREE.Vector3(); // world
    this.history = new PoseHistory(HISTORY_SIZE);
    this.gamepad = null;
    this.buttons = { a: false, b: false, aStarted: false, bStarted: false };
    this.stick = new THREE.Vector2();
    this.held = null; // set by GrabSystem
    this.hovered = null; // set by GrabSystem
    this.hoverDistant = false; // set by GrabSystem
    this.hoverPoint = new THREE.Vector3(); // set by GrabSystem
    this.pokeEnabled = true;
    this.pinch = 0; // 0..1 pinch strength (hands)
    this.curl = 0; // 0..1 average finger curl (hands)
    this._lastPulse = -1;
  }

  setGrab(pressed) {
    this.grabStarted = pressed && !this.grab;
    this.grabEnded = !pressed && this.grab;
    this.grab = pressed;
  }

  /**
   * Record a pose sample. `vel`/`angVel` are measured velocities (e.g. from the
   * XR runtime, world space); when omitted they are estimated with a
   * least-squares fit over the last ~80 ms. Positions default to the current
   * grab pose; hands pass the raw (unfiltered) pose so smoothing adds no lag.
   */
  recordHistory(time, pos = this.position, quat = this.quaternion, vel = null, angVel = null) {
    const h = this.history;
    if (h.count > 0 && time - h.data[h.at(0)] < 1e-5) return; // same frame
    const o = h.push(time, pos, quat);
    const d = h.data;
    if (vel) { d[o + 8] = vel.x; d[o + 9] = vel.y; d[o + 10] = vel.z; } else this.fitVelocity(o);
    if (angVel) { d[o + 11] = angVel.x; d[o + 12] = angVel.y; d[o + 13] = angVel.z; } else this.fitAngular(o);
    this.velocity.set(d[o + 8], d[o + 9], d[o + 10]);
    this.angularVelocity.set(d[o + 11], d[o + 12], d[o + 13]);
  }

  fitVelocity(o) {
    const h = this.history, d = h.data;
    const tNow = d[o];
    // Samples inside the window (at least 3 if available and not too old).
    let n = 0;
    for (let i = 0; i < h.count; i++) {
      const t = d[h.at(i)];
      if (tNow - t > FIT_WINDOW && n >= 3) break;
      if (tNow - t > 0.25) break;
      n++;
    }
    if (n < 2) { d[o + 8] = d[o + 9] = d[o + 10] = 0; return; }
    let mt = 0, mx = 0, my = 0, mz = 0;
    for (let i = 0; i < n; i++) { const k = h.at(i); mt += d[k]; mx += d[k + 1]; my += d[k + 2]; mz += d[k + 3]; }
    mt /= n; mx /= n; my /= n; mz /= n;
    let stt = 0, sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < n; i++) {
      const k = h.at(i);
      const dt = d[k] - mt;
      stt += dt * dt; sx += dt * (d[k + 1] - mx); sy += dt * (d[k + 2] - my); sz += dt * (d[k + 3] - mz);
    }
    if (stt < 1e-9) { d[o + 8] = d[o + 9] = d[o + 10] = 0; return; }
    d[o + 8] = sx / stt; d[o + 9] = sy / stt; d[o + 10] = sz / stt;
  }

  fitAngular(o) {
    const h = this.history, d = h.data;
    const tNow = d[o];
    let k = -1;
    for (let i = 1; i < h.count; i++) {
      const kk = h.at(i);
      k = kk;
      if (tNow - d[kk] >= FIT_WINDOW * 0.6) break;
    }
    if (k < 0) { d[o + 11] = d[o + 12] = d[o + 13] = 0; return; }
    const dt = tNow - d[k];
    if (dt < 1e-4) { d[o + 11] = d[o + 12] = d[o + 13] = 0; return; }
    _q1.set(d[o + 4], d[o + 5], d[o + 6], d[o + 7]);
    _q2.set(d[k + 4], d[k + 5], d[k + 6], d[k + 7]).invert();
    _q1.multiply(_q2); // rotation from old to new (world frame)
    if (_q1.w < 0) { _q1.x = -_q1.x; _q1.y = -_q1.y; _q1.z = -_q1.z; _q1.w = -_q1.w; }
    const angle = 2 * Math.acos(Math.min(1, _q1.w));
    const s = Math.sqrt(Math.max(0, 1 - _q1.w * _q1.w));
    if (s > 1e-4) {
      const f = angle / dt / s;
      d[o + 11] = _q1.x * f; d[o + 12] = _q1.y * f; d[o + 13] = _q1.z * f;
    } else d[o + 11] = d[o + 12] = d[o + 13] = 0;
  }

  /**
   * Release velocity of the grab point. Looks back ~120 ms for the fastest
   * moment of the throw: if the hand was already slowing down when the grab
   * ended, the peak (averaged with its neighbours) is used instead of the
   * decelerated final sample.
   */
  getThrowVelocity(outV, outW) {
    const h = this.history, d = h.data;
    outV.copy(this.velocity); outW.copy(this.angularVelocity);
    if (h.count < 2) return outV;
    const tNow = d[h.at(0)];
    let peak = -1, peakSp = 0, n = 0;
    for (let i = 0; i < h.count; i++) {
      const k = h.at(i);
      if (tNow - d[k] > THROW_WINDOW) break;
      const sp = d[k + 8] * d[k + 8] + d[k + 9] * d[k + 9] + d[k + 10] * d[k + 10];
      if (sp > peakSp) { peakSp = sp; peak = i; }
      n++;
    }
    peakSp = Math.sqrt(peakSp);
    const nowSp = outV.length();
    if (peak <= 0 || peakSp < 1.0 || nowSp > 0.9 * peakSp) return outV;
    // Average the peak with its neighbours (weights 1-2-1) to reject single-frame spikes.
    let wsum = 0;
    outV.set(0, 0, 0); outW.set(0, 0, 0);
    for (let j = peak - 1; j <= peak + 1; j++) {
      if (j < 0 || j >= n) continue;
      const k = h.at(j);
      const w = j === peak ? 2 : 1;
      outV.x += d[k + 8] * w; outV.y += d[k + 9] * w; outV.z += d[k + 10] * w;
      outW.x += d[k + 11] * w; outW.y += d[k + 12] * w; outW.z += d[k + 13] * w;
      wsum += w;
    }
    outV.multiplyScalar(1 / wsum); outW.multiplyScalar(1 / wsum);
    return outV;
  }

  pulse(intensity = 0.5, duration = 40) {
    const gp = this.gamepad;
    if (!gp) return;
    const actuator = gp.hapticActuators && gp.hapticActuators[0];
    try {
      if (actuator && actuator.pulse) actuator.pulse(Math.min(1, intensity), duration);
      else if (gp.vibrationActuator) {
        gp.vibrationActuator.playEffect('dual-rumble', { duration, strongMagnitude: Math.min(1, intensity), weakMagnitude: Math.min(1, intensity) });
      }
    } catch (e) { /* haptics are optional */ }
  }
}

/**
 * Tracks XR controllers and hands and exposes them as Manipulators.
 */
export class XRInput {
  constructor(renderer, rig) {
    this.rigVelocity = new THREE.Vector3(); // world velocity of smooth locomotion (set by main.js)
    this.renderer = renderer;
    this.rig = rig;
    this.head = null; // the rig's camera (for camera-facing pointer)
    this.slots = [];
    for (let i = 0; i < 2; i++) this.slots.push(this.createSlot(i));
    this.manipulators = this.slots.map(s => s.manip);
    this.lastTime = -1;
    this._worldVisuals = null;
  }

  createSlot(index) {
    const xr = this.renderer.xr;
    const targetRay = xr.getController(index);
    const grip = xr.getControllerGrip(index);
    const hand = xr.getHand(index);
    this.rig.add(targetRay, grip, hand);

    const manip = new Manipulator('xr' + index);
    const slot = {
      index, targetRay, grip, hand, manip, source: null, visuals: null,
      lostTime: 0, filter: new PoseFilter(), rawPos: new THREE.Vector3(), rawQuat: new THREE.Quaternion(),
      xrVel: new THREE.Vector3(), xrAng: new THREE.Vector3(),
      pThumb: new THREE.Vector3(), pIndex: new THREE.Vector3(),
    };

    // Fallback controller visual (shown until/unless the real model loads).
    const ctrlVisual = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2a2f3a, roughness: 0.5, metalness: 0.2 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xffb347, emissive: 0x553300, roughness: 0.4 });
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.1, 16), bodyMat);
    handle.rotation.x = -Math.PI / 2 + 0.35;
    handle.position.set(0, -0.01, 0.03);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.028, 20, 14), bodyMat);
    head.scale.set(1, 0.6, 1);
    head.position.set(0, 0.012, -0.03);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.009, 12, 8), accentMat);
    tip.position.set(0, 0, -0.06);
    ctrlVisual.add(handle, head, tip);
    grip.add(ctrlVisual);

    // Fallback hand visual: instanced spheres for joints (one draw call).
    const jointMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xf0d6c2, roughness: 0.6, emissive: 0x201510 }),
      HAND_JOINTS.length,
    );
    jointMesh.frustumCulled = false;
    jointMesh.visible = false;

    const pointer = new Pointer();
    const models = new InputModels(grip, hand);

    // `rayLine` / `rayDot` are kept as inert placeholders for older callers;
    // the real pointer is drawn by `pointer`.
    slot.visuals = { ctrlVisual, jointMesh, pointer, models, rayLine: new THREE.Object3D(), rayDot: new THREE.Object3D() };

    targetRay.addEventListener('connected', (e) => {
      slot.source = e.data;
      manip.side = e.data.handedness || 'none';
      manip.mode = e.data.hand ? 'hand' : 'controller';
      manip.gamepad = e.data.gamepad || null;
      manip.active = true;
      manip.history.length = 0;
      slot.filter.reset();
      slot.lostTime = 0;
      models.connected(e.data);
    });
    targetRay.addEventListener('disconnected', () => {
      slot.source = null;
      manip.active = false;
      manip.mode = 'none';
      manip.gamepad = null;
      manip.setGrab(false);
      manip.history.length = 0;
      models.disconnected();
      pointer.hide();
      jointMesh.visible = false;
    });
    return slot;
  }

  /** Visuals that live in world space (added by caller to the scene). */
  get worldVisuals() {
    if (!this._worldVisuals) {
      this._worldVisuals = [];
      for (const s of this.slots) this._worldVisuals.push(s.visuals.jointMesh, ...s.visuals.pointer.objects);
    }
    return this._worldVisuals;
  }

  update(time) {
    const dt = this.lastTime < 0 ? 1 / 72 : Math.max(1e-4, Math.min(0.1, time - this.lastTime));
    this.lastTime = time;
    this.rig.updateMatrixWorld(true);
    this.rig.matrixWorld.decompose(_v1, _rigQ, _scale);
    if (!this.head) this.head = this.rig.children.find(o => o.isCamera) || null;
    if (this.head) this.head.getWorldPosition(_eye); else _eye.set(0, 1.6, 0);

    for (const slot of this.slots) {
      const { manip, source, targetRay, visuals } = slot;
      if (!source) {
        manip.tracked = false;
        manip.rayValid = false;
        visuals.ctrlVisual.visible = false;
        visuals.jointMesh.visible = false;
        visuals.pointer.hide();
        continue;
      }
      // An input source can switch between hand and controller.
      manip.mode = source.hand ? 'hand' : 'controller';
      manip.gamepad = source.gamepad || null;

      targetRay.updateMatrixWorld(true);
      manip.rayOrigin.setFromMatrixPosition(targetRay.matrixWorld);
      manip.rayDirection.set(0, 0, -1).transformDirection(targetRay.matrixWorld);
      manip.rayValid = targetRay.visible !== false;

      const ok = manip.mode === 'controller' ? this.updateController(slot) : this.updateHand(slot, dt);
      if (ok) {
        slot.lostTime = 0;
        manip.tracked = true;
      } else {
        this.trackingLost(slot, dt);
      }
      this.updatePointer(slot, dt);
    }
  }

  /**
   * Tracking dropped (common for hands during fast throws). Keep a held object
   * for a short grace period, coasting with the last velocity, then release it
   * with a throw instead of just dropping it.
   */
  trackingLost(slot, dt) {
    const { manip, visuals } = slot;
    slot.lostTime += dt;
    // No stale locomotion / button edges while the pose is lost.
    manip.stick.set(0, 0);
    manip.buttons.aStarted = manip.buttons.bStarted = false;
    visuals.jointMesh.visible = false;
    if (manip.mode === 'controller') visuals.ctrlVisual.visible = false;
    if (manip.grab && manip.tracked && slot.lostTime < TRACKING_GRACE) {
      const decay = Math.max(0, 1 - slot.lostTime / TRACKING_GRACE);
      manip.position.addScaledVector(manip.velocity, dt * decay);
      manip.setGrab(true); // keep holding, clear edge flags
      return;
    }
    if (manip.grab && manip.tracked) {
      // Last tracked frame: end the grab so GrabSystem throws with the recorded velocity.
      manip.setGrab(false);
      return;
    }
    if (manip.tracked) manip.history.length = 0;
    manip.tracked = false;
    manip.rayValid = false;
    manip.setGrab(false);
    slot.filter.reset();
  }

  updateController(slot) {
    const { manip, source, grip, visuals } = slot;
    visuals.jointMesh.visible = false;
    if (grip.visible === false) return false;
    if (!manip.tracked) manip.history.length = 0;
    visuals.ctrlVisual.visible = !visuals.models.controllerReady;
    grip.updateMatrixWorld(true);
    grip.matrixWorld.decompose(manip.position, manip.quaternion, _scale);
    // Grab point slightly in front of the grip, poke point at the tip of the controller.
    _offset.set(0, 0, -0.03).applyQuaternion(manip.quaternion);
    manip.position.add(_offset);
    manip.tip.set(0, 0, -0.06).applyMatrix4(grip.matrixWorld);
    manip.tipRadius = 0.014;
    manip.grabType = 'controller';
    manip.grabRadius = NEAR_RADIUS.controller;
    manip.allowDistant = true;

    const gp = source.gamepad;
    let pressed = false;
    if (gp) {
      const trig = gp.buttons[0] ? gp.buttons[0].value : 0;
      const squeeze = gp.buttons[1] ? gp.buttons[1].value : 0;
      pressed = manip.grab ? (trig > 0.35 || squeeze > 0.35) : (trig > 0.6 || squeeze > 0.6);
      const a = !!(gp.buttons[4] && gp.buttons[4].pressed);
      const b = !!(gp.buttons[5] && gp.buttons[5].pressed);
      manip.buttons.aStarted = a && !manip.buttons.a;
      manip.buttons.bStarted = b && !manip.buttons.b;
      manip.buttons.a = a; manip.buttons.b = b;
      manip.stick.set(gp.axes[2] || 0, gp.axes[3] || 0);
    }
    manip.setGrab(pressed);

    // Runtime-provided velocities (reference space) are far better than finite
    // differences: rotate them into world space with the rig.
    let vel = null, ang = null;
    if (grip.hasAngularVelocity) {
      ang = slot.xrAng.copy(grip.angularVelocity).applyQuaternion(_rigQ);
    }
    if (grip.hasLinearVelocity) {
      vel = slot.xrVel.copy(grip.linearVelocity).applyQuaternion(_rigQ);
      // Velocity of the grab point, which is offset from the grip origin: v + ω × r.
      if (ang) vel.add(_v4.crossVectors(ang, _offset));
      // Runtime velocity is relative to the play space: add smooth-locomotion motion.
      if (this.rigVelocity) vel.add(this.rigVelocity);
    }
    manip.recordHistory(this.lastTime, manip.position, manip.quaternion, vel, ang);
    return true;
  }

  updateHand(slot, dt) {
    const { manip, hand, visuals } = slot;
    visuals.ctrlVisual.visible = false;
    const joints = hand.joints;
    const thumb = joints['thumb-tip'];
    const index = joints['index-finger-tip'];
    const wrist = joints['wrist'];
    const middleProx = joints['middle-finger-phalanx-proximal'];
    const middleMeta = joints['middle-finger-metacarpal'];
    if (!thumb || !index || !wrist || !thumb.visible || !index.visible || !wrist.visible) return false;
    if (!manip.tracked) { manip.history.length = 0; slot.filter.reset(); }
    hand.updateMatrixWorld(true);

    // --- Pinch (hysteresis) ---
    const pThumb = slot.pThumb.setFromMatrixPosition(thumb.matrixWorld);
    const pIndex = slot.pIndex.setFromMatrixPosition(index.matrixWorld);
    const pinchDist = pThumb.distanceTo(pIndex);
    manip.pinch = THREE.MathUtils.clamp(1 - (pinchDist - PINCH_START) / (PINCH_END - PINCH_START), 0, 1);

    // --- Finger curl (palm / fist grab) ---
    manip.curl = this.handCurl(joints);

    // --- Grab state machine ---
    let pressed = manip.grab;
    if (manip.grab) {
      if (manip.grabType === 'palm') pressed = manip.curl > FIST_END;
      else pressed = pinchDist < PINCH_END;
    } else if (manip.curl > FIST_START) {
      // Closing the whole hand (a fist naturally brings thumb and index together too).
      manip.grabType = 'palm';
      pressed = true;
    } else if (pinchDist < PINCH_START) {
      manip.grabType = 'pinch';
      pressed = true;
    } else {
      manip.grabType = manip.curl > FIST_HOVER ? 'palm' : 'pinch';
    }
    manip.setGrab(pressed);
    manip.grabRadius = NEAR_RADIUS[manip.grabType];
    manip.allowDistant = manip.grabType === 'pinch';

    // --- Raw grab pose for the chosen grab type ---
    const raw = slot.rawPos;
    wrist.matrixWorld.decompose(_v3, slot.rawQuat, _scale);
    const pWrist = _v3;
    if (manip.grabType === 'palm' && middleProx && middleProx.visible) {
      const pKnuckle = _v4.setFromMatrixPosition(middleProx.matrixWorld);
      raw.copy(pWrist).lerp(pKnuckle, 0.6);
      // Palm normal: -Y of the metacarpal joint (WebXR joint frames have +Y out of the back of the hand).
      const ref = middleMeta && middleMeta.visible ? middleMeta : wrist;
      _offset.setFromMatrixColumn(ref.matrixWorld, 1).normalize().multiplyScalar(-PALM_OFFSET);
      raw.add(_offset);
    } else {
      raw.addVectors(pThumb, pIndex).multiplyScalar(0.5);
      // Anchor partly to the index knuckle so the point doesn't wobble as fingers move.
      const indexProx = joints['index-finger-phalanx-proximal'];
      if (indexProx && indexProx.visible) raw.lerp(_v4.setFromMatrixPosition(indexProx.matrixWorld), 0.25);
    }

    // Velocity is estimated from the raw pose (no filter lag); the held pose is smoothed.
    manip.position.copy(raw);
    manip.quaternion.copy(slot.rawQuat);
    slot.filter.apply(manip.position, manip.quaternion, dt);
    manip.recordHistory(this.lastTime, raw, slot.rawQuat);

    manip.tip.copy(pIndex);
    manip.tipRadius = 0.011;
    manip.stick.set(0, 0);
    manip.buttons.aStarted = manip.buttons.bStarted = false;

    // --- Visuals ---
    const models = visuals.models;
    if (models.handReady) {
      visuals.jointMesh.visible = false;
      models.setHandState(manip.held ? 2 : (manip.hovered ? 1 : 0), dt);
    } else this.drawJoints(slot, joints);
    return true;
  }

  /** Average curl (0 straight … 1 fully curled) of middle, ring and pinky. */
  handCurl(joints) {
    let sum = 0, n = 0;
    for (let i = 0; i < CURL_FINGERS.length; i++) {
      const names = CURL_FINGERS[i];
      const prox = joints[names[0]];
      const inter = joints[names[1]];
      const dist = joints[names[2]];
      const tip = joints[names[3]];
      if (!prox || !inter || !dist || !tip || !prox.visible || !tip.visible) continue;
      // Straightness: chord length / bone chain length (1 straight, ~0.35 fist).
      _v1.setFromMatrixPosition(prox.matrixWorld);
      _v2.setFromMatrixPosition(inter.matrixWorld);
      _v3.setFromMatrixPosition(dist.matrixWorld);
      _v4.setFromMatrixPosition(tip.matrixWorld);
      const chain = _v1.distanceTo(_v2) + _v2.distanceTo(_v3) + _v3.distanceTo(_v4);
      if (chain < 1e-4) continue;
      const ratio = _v1.distanceTo(_v4) / chain;
      sum += THREE.MathUtils.clamp((0.97 - ratio) / 0.55, 0, 1);
      n++;
    }
    return n ? sum / n : 0;
  }

  drawJoints(slot, joints) {
    const { visuals, manip } = slot;
    let n = 0;
    for (let i = 0; i < HAND_JOINTS.length; i++) {
      const name = HAND_JOINTS[i];
      const j = joints[name];
      if (!j || !j.visible) continue;
      const r = (j.jointRadius || 0.008) * (name.endsWith('tip') ? 1.0 : 1.1);
      _v1.setFromMatrixPosition(j.matrixWorld);
      _m4.makeScale(r, r, r).setPosition(_v1);
      visuals.jointMesh.setMatrixAt(n++, _m4);
    }
    visuals.jointMesh.count = n;
    visuals.jointMesh.instanceMatrix.needsUpdate = true;
    visuals.jointMesh.visible = n > 0;
    visuals.jointMesh.material.color.setHex(manip.grab ? 0xffc48a : (manip.hovered ? 0xffe2c4 : 0xf0d6c2));
  }

  /** Distance-grab pointer: bends onto the hovered object; faint straight ray otherwise. */
  updatePointer(slot, dt) {
    const { manip, visuals } = slot;
    const pointer = visuals.pointer;
    const show = manip.active && manip.tracked && manip.rayValid && !manip.held;
    if (!show) { pointer.hide(); return; }
    if (manip.hovered && manip.hoverDistant) {
      pointer.update(manip.rayOrigin, manip.rayDirection, manip.hoverPoint, _eye, dt, _hoverColor);
    } else if (manip.mode === 'controller' && !manip.hovered) {
      _color.copy(_idleColor);
      pointer.update(manip.rayOrigin, manip.rayDirection, null, _eye, dt, _color, 0.6);
    } else pointer.hide();
  }
}

/**
 * Desktop fallback: first-person camera with mouse grab, for testing without a headset.
 */
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _move = new THREE.Vector3();

export class DesktopInput {
  constructor(camera, dom) {
    this.camera = camera;
    this.dom = dom;
    this.enabled = false;
    this.manip = new Manipulator('mouse');
    this.manip.mode = 'mouse';
    this.manip.grabType = 'mouse';
    this.manip.grabRadius = NEAR_RADIUS.mouse;
    this.manip.tracked = true;
    this.manip.side = 'right';
    this.manip.tipRadius = 0.02;
    this.manip.setHoldDistance = (d) => {
      this.holdDistance = THREE.MathUtils.clamp(d, 0.25, 2.5);
      this.manip.position.copy(this.manip.rayOrigin).addScaledVector(this.manip.rayDirection, this.holdDistance);
    };
    this.yaw = 0;
    this.pitch = -0.35;
    this.keys = new Set();
    this.mouse = new THREE.Vector2();
    this.looking = false;
    this.holdDistance = 0.6;
    this.raycaster = new THREE.Raycaster();
    this.resetPressed = false;
    this.clicked = false;
    this.pointerDown = false;
    this.mouseDelta = new THREE.Vector2();
    this.position = new THREE.Vector3(0, 1.6, 0.35);

    dom.addEventListener('contextmenu', e => e.preventDefault());
    dom.addEventListener('pointerdown', e => {
      if (!this.enabled) return;
      if (e.button === 2) { this.looking = true; dom.setPointerCapture(e.pointerId); }
      if (e.button === 0) { this.pointerDown = true; this.clicked = true; }
      this.updateMouse(e);
    });
    dom.addEventListener('pointerup', e => {
      if (e.button === 2) this.looking = false;
      if (e.button === 0) this.pointerDown = false;
    });
    dom.addEventListener('pointermove', e => {
      if (!this.enabled) return;
      if (this.looking) {
        this.yaw -= e.movementX * 0.004;
        this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.004, -1.4, 1.4);
      }
      this.updateMouse(e);
    });
    dom.addEventListener('wheel', e => {
      if (!this.enabled) return;
      this.holdDistance = THREE.MathUtils.clamp(this.holdDistance - e.deltaY * 0.001, 0.25, 2.5);
    }, { passive: true });
    window.addEventListener('keydown', e => {
      if (!this.enabled) return;
      this.keys.add(e.code);
      if (e.code === 'KeyR') this.resetPressed = true;
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
  }

  updateMouse(e) {
    const rect = this.dom.getBoundingClientRect();
    this.mouse.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  }

  update(dt, time) {
    const cam = this.camera;
    if (!this.enabled) { this.manip.active = false; this.pointerDown = this.looking = this.clicked = false; return; }
    this.manip.active = true;
    // Movement
    _fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    _move.set(0, 0, 0);
    if (this.keys.has('KeyW')) _move.add(_fwd);
    if (this.keys.has('KeyS')) _move.sub(_fwd);
    if (this.keys.has('KeyD')) _move.add(_right);
    if (this.keys.has('KeyA')) _move.sub(_right);
    if (this.keys.has('KeyE')) _move.y += 1;
    if (this.keys.has('KeyQ')) _move.y -= 1;
    if (_move.lengthSq() > 0) this.position.addScaledVector(_move.normalize(), dt * 1.5);
    this.position.y = THREE.MathUtils.clamp(this.position.y, 0.4, 2.4);
    cam.position.copy(this.position);
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    cam.updateMatrixWorld(true);

    this.raycaster.setFromCamera(this.mouse, cam);
    const m = this.manip;
    m.rayOrigin.copy(this.raycaster.ray.origin);
    m.rayDirection.copy(this.raycaster.ray.direction);
    m.rayValid = true;
    m.position.copy(m.rayOrigin).addScaledVector(m.rayDirection, this.holdDistance);
    m.quaternion.copy(cam.quaternion);
    m.tip.copy(m.position);
    m.setGrab(this.pointerDown);
    m.recordHistory(time);
  }

  consumeClick() { const c = this.clicked; this.clicked = false; return c; }
  consumeReset() { const r = this.resetPressed; this.resetPressed = false; return r; }
}

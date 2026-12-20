import * as THREE from 'three';
import { InputModels, Pointer, HAND_JOINTS } from './xr-visuals.js';
import { PAL, ToyMaterial } from './toy.js';

// ---------- Hand tracking tuning ----------
// Pinch: distance between the thumb-tip and index-tip joints, with a wide
// hysteresis band so a carried object is never dropped by tracking jitter.
const PINCH_START = 0.023;
const PINCH_END = 0.040;
const PINCH_WIDE = 0.065; // beyond this the fingers are clearly open: release at once
const RELEASE_FRAMES = 2; // otherwise the hand must read "open" this many frames in a row
// Closed hand (conservative): EVERY finger, the index included, must be curled.
const FIST_START = 0.62; // curl of the least curled finger (0 straight … 1 closed)
const FIST_END = 0.40;
const POINT_MAX = 0.45; // a hand closing into a fist is not pointing: no UI click, no distance grab
const POKE_INDEX_MAX = 0.4; // the index finger pushes things only while it is extended
const POKE_PINCH_MAX = 0.3;
// A fingertip that is moving because the finger bends (rather than because the hand
// moves) is closing around something, not pushing it: it stays non-solid for a moment.
const FLEX_SPEED = 0.2;      // m/s, fingertip relative to the wrist, over two frames (tracking jitter stays below)
const FLEX_HOLD = 0.2;       // seconds
// Middle, ring and little finger curling together this fast (per second) is a fist
// in the making: a thumb that brushes the index on the way is not a pinch-click.
const CLOSE_RATE = 2.0;
const PALM_OFFSET = 0.045; // second grab probe, in front of the palm (metres)
const NEAR_RADIUS = { controller: 0.05, pinch: 0.045, palm: 0.06, mouse: 0.045 };
// Tracking dropouts while holding: a fast hand is a throw (let go at once with
// the recorded velocity), a slow one waits this long for tracking to come back.
const TRACKING_GRACE = 0.3;
const THROW_ON_LOSS_SPEED = 1.0;
const TRIGGER_TOUCH = 0.15; // a trigger pressed this far means "about to grab": the tip stops pushing

// ---------- Velocity estimation ----------
const HISTORY_SIZE = 32;
const STRIDE = 14; // t, p(3), q(4), v(3), w(3)
const FIT_WINDOW = 0.08; // seconds of samples for the least-squares fit
const THROW_WINDOW = 0.12; // seconds searched for the throw peak

const FINGERS = ['index', 'middle', 'ring', 'pinky'].map(f => ['proximal', 'intermediate', 'distal'].map(j => `${f}-finger-phalanx-${j}`).concat(`${f}-finger-tip`));

// Scratch objects (never allocate in per-frame paths).
const _v1 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _rigQ = new THREE.Quaternion();
const _offset = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _grabColor = new THREE.Color(0xffd166); // ray on something that can be pulled
const _uiColor = new THREE.Color(0xffffff); // ray on a button / menu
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
    // What triggered the current grab: 'controller' | 'pinch' | 'palm' (closed hand) | 'mouse'.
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
    this.hoverDistance = 0; // set by GrabSystem: distance along the ray to a distant hover
    this.nearDistance = Infinity; // set by GrabSystem: distance to the closest grabbable surface
    this.pokeEnabled = true;
    this.pokeReady = true; // the tip may push things (false while pinching / closing the hand / pressing a trigger)
    this.pokeBlock = null; // set by GrabSystem: the object just released (the tip ignores it until clear)
    this.pointing = true; // the pose is a pointing one: UI clicks and distance grabs allowed
    this.palm = new THREE.Vector3(); // second grab probe (hands): in front of the palm
    this.palmRadius = 0; // reach of the palm probe (0 = none)
    this.pinch = 0; // 0..1 pinch strength (hands)
    this.curl = 0; // 0..1 curl of the least curled finger (hands): 1 = fist
    this.indexCurl = 0; // 0..1 curl of the index finger (hands)
    this.uiHitDistance = Infinity; // set by RayUI: distance along the ray to a UI board
    this.uiAim = false; // set by RayUI: the ray is on something clickable
    this.uiAimDistance = 0;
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
    // The fit lags by half its window. A hand that has just stopped must read as
    // stopped (or what it puts down is flung): when the last two frames show less
    // than half the fitted speed, trust them instead.
    if (h.count >= 3) {
      const k = h.at(2);
      const dt = tNow - d[k];
      if (dt > 1e-4 && dt < 0.06) {
        const vx = (d[o + 1] - d[k + 1]) / dt, vy = (d[o + 2] - d[k + 2]) / dt, vz = (d[o + 3] - d[k + 3]) / dt;
        const fit = d[o + 8] * d[o + 8] + d[o + 9] * d[o + 9] + d[o + 10] * d[o + 10];
        if (vx * vx + vy * vy + vz * vz < 0.25 * fit) { d[o + 8] = vx; d[o + 9] = vy; d[o + 10] = vz; }
      }
    }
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
   * Release velocity of the grab point. A throw is usually let go a few frames
   * late, while the hand is already slowing down: if the hand is still moving
   * at a good part of the speed it had in the last ~120 ms, the peak (averaged
   * with its neighbours) is used. A hand that has all but stopped is putting
   * the object down: then it is the current velocity, whatever came before.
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
    if (peak <= 0 || peakSp < 1.0 || nowSp > 0.9 * peakSp || nowSp < Math.max(0.5, 0.4 * peakSp)) return outV;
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
 *
 * Poses are used exactly as the runtime reports them (no smoothing: a filter
 * here is latency in the hand). World poses are computed straight from the
 * tracked spaces' matrices and the rig, once per frame.
 */
export class XRInput {
  constructor(renderer, rig) {
    this.rigVelocity = new THREE.Vector3(); // world velocity of smooth locomotion (set by main.js)
    this.renderer = renderer;
    this.rig = rig;
    this.head = null; // the rig's camera (for the camera-facing reticle)
    this.slots = [];
    for (let i = 0; i < 2; i++) this.slots.push(this.createSlot(i));
    this.manipulators = this.slots.map(s => s.manip);
    this.lastTime = -1;
    this.dt = 1 / 72;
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
      lostTime: 0, openFrames: 0,
      tipLocal: new THREE.Vector3(), tipLocal2: new THREE.Vector3(), tipLocalValid: false, flexHold: 0,
      anchor: new THREE.Vector3(), anchorValid: false,
      grip0: 0, grip1: 0, grip2: 0, fistPinch: false,
      xrVel: new THREE.Vector3(), xrAng: new THREE.Vector3(),
      pThumb: new THREE.Vector3(), pIndex: new THREE.Vector3(),
    };

    // Fallback controller visual (shown until/unless the real model is ready).
    const ctrlVisual = new THREE.Group();
    const bodyMat = new ToyMaterial({ color: PAL.white, gloss: 0.35, shadow: false });
    const accentMat = new ToyMaterial({ color: PAL.orange, emissive: PAL.orange, emissiveIntensity: 0.2, gloss: 0.4, shadow: false });
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.1, 16), bodyMat);
    handle.rotation.x = -Math.PI / 2 + 0.35;
    handle.position.set(0, -0.01, 0.03);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.028, 20, 14), bodyMat);
    head.scale.set(1, 0.6, 1);
    head.position.set(0, 0.012, -0.03);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.009, 12, 8), accentMat);
    tip.position.set(0, 0, -0.06);
    ctrlVisual.add(handle, head, tip);
    ctrlVisual.visible = false;
    grip.add(ctrlVisual);

    // Fallback hand visual: instanced spheres for joints (one draw call).
    const jointMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 10, 8),
      new ToyMaterial({ color: PAL.white, gloss: 0.2, shadow: false }),
      HAND_JOINTS.length,
    );
    jointMesh.frustumCulled = false;
    jointMesh.visible = false;
    jointMesh.count = 0;

    const pointer = new Pointer();
    const models = new InputModels(grip, hand);
    slot.visuals = { ctrlVisual, jointMesh, pointer, models };

    targetRay.addEventListener('connected', (e) => {
      slot.source = e.data;
      manip.side = e.data.handedness || 'none';
      manip.mode = e.data.hand ? 'hand' : 'controller';
      manip.gamepad = e.data.gamepad || null;
      manip.active = true;
      manip.history.length = 0;
      slot.lostTime = 0;
      slot.openFrames = 0;
      models.connected(e.data);
    });
    targetRay.addEventListener('disconnected', () => {
      slot.source = null;
      manip.active = false;
      manip.tracked = false;
      manip.mode = 'none';
      manip.gamepad = null;
      manip.setGrab(false);
      manip.history.length = 0;
      models.disconnected();
      pointer.hide();
      jointMesh.visible = false;
      ctrlVisual.visible = false;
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

  /** Read this frame's tracked poses and buttons (call after moving the rig). */
  update(time) {
    const dt = this.lastTime < 0 ? 1 / 72 : Math.max(1e-4, Math.min(0.1, time - this.lastTime));
    this.lastTime = time;
    this.dt = dt;
    const rig = this.rig;
    rig.updateWorldMatrix(true, false);
    _rigQ.setFromRotationMatrix(rig.matrixWorld);

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const { manip, source, targetRay, visuals } = slot;
      if (!source) {
        manip.tracked = false;
        manip.rayValid = false;
        visuals.ctrlVisual.visible = false;
        visuals.jointMesh.visible = false;
        continue;
      }
      // An input source can switch between hand and controller.
      manip.mode = source.hand ? 'hand' : 'controller';
      manip.gamepad = source.gamepad || null;

      // Tracked spaces are children of the rig with matrices set by the runtime.
      manip.rayValid = targetRay.visible !== false;
      if (manip.rayValid) {
        _m4.multiplyMatrices(rig.matrixWorld, targetRay.matrix);
        manip.rayOrigin.setFromMatrixPosition(_m4);
        manip.rayDirection.set(0, 0, -1).transformDirection(_m4);
      }

      const ok = manip.mode === 'controller' ? this.updateController(slot) : this.updateHand(slot, dt);
      if (ok) {
        slot.lostTime = 0;
        manip.tracked = true;
      } else {
        this.trackingLost(slot, dt);
      }
    }
  }

  /**
   * Tracking dropped. Nothing is held: the hand simply goes away. Something is
   * held: a fast hand was throwing (hands often leave the cameras' view mid
   * throw), so let go right now with the velocity recorded so far; a slow hand
   * keeps the object frozen in place for a moment, then drops it.
   */
  trackingLost(slot, dt) {
    const { manip, visuals } = slot;
    const first = slot.lostTime === 0;
    slot.lostTime += dt;
    // No stale locomotion / button edges while the pose is lost.
    manip.stick.set(0, 0);
    manip.buttons.aStarted = manip.buttons.bStarted = false;
    manip.buttons.a = manip.buttons.b = false;
    manip.pokeReady = false;
    visuals.jointMesh.visible = false;
    visuals.ctrlVisual.visible = false;
    if (manip.tracked && manip.grab && manip.held) {
      if (first && manip.velocity.length() > THROW_ON_LOSS_SPEED) {
        manip.setGrab(false); // GrabSystem throws it this frame
        return;
      }
      if (slot.lostTime < TRACKING_GRACE) {
        manip.setGrab(true); // keep holding, clear edge flags
        manip.velocity.set(0, 0, 0);
        manip.angularVelocity.set(0, 0, 0);
        manip.history.length = 0;
        manip.rayValid = false;
        return;
      }
    }
    manip.history.length = 0;
    manip.tracked = false;
    manip.rayValid = false;
    manip.setGrab(false);
    slot.openFrames = 0;
  }

  updateController(slot) {
    const { manip, source, grip, visuals } = slot;
    visuals.jointMesh.visible = false;
    if (grip.visible === false) return false;
    if (!manip.tracked) manip.history.length = 0;
    visuals.ctrlVisual.visible = !visuals.models.controllerReady;
    _m4.multiplyMatrices(this.rig.matrixWorld, grip.matrix);
    _m4.decompose(manip.position, manip.quaternion, _scale);
    // Grab point slightly in front of the grip, poke point at the tip of the controller.
    _offset.set(0, 0, -0.03).applyQuaternion(manip.quaternion);
    manip.position.add(_offset);
    manip.tip.set(0, 0, -0.06).applyMatrix4(_m4);
    manip.tipRadius = 0.014;
    manip.grabType = 'controller';
    manip.grabRadius = NEAR_RADIUS.controller;
    manip.palmRadius = 0;
    manip.allowDistant = true;
    manip.pointing = true;

    const gp = source.gamepad;
    let pressed = false, touching = false;
    if (gp) {
      const trig = gp.buttons[0] ? gp.buttons[0].value : 0;
      const squeeze = gp.buttons[1] ? gp.buttons[1].value : 0;
      pressed = manip.grab ? (trig > 0.35 || squeeze > 0.35) : (trig > 0.6 || squeeze > 0.6);
      touching = trig > TRIGGER_TOUCH || squeeze > TRIGGER_TOUCH;
      const a = !!(gp.buttons[4] && gp.buttons[4].pressed);
      const b = !!(gp.buttons[5] && gp.buttons[5].pressed);
      manip.buttons.aStarted = a && !manip.buttons.a;
      manip.buttons.bStarted = b && !manip.buttons.b;
      manip.buttons.a = a; manip.buttons.b = b;
      manip.stick.set(gp.axes[2] || 0, gp.axes[3] || 0);
    }
    manip.setGrab(pressed);
    manip.pokeReady = !touching;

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
    if (hand.visible === false || !thumb || !index || !wrist || !thumb.visible || !index.visible || !wrist.visible) return false;
    if (!manip.tracked) { manip.history.length = 0; slot.openFrames = 0; slot.tipLocalValid = false; slot.flexHold = 0; slot.fistPinch = false; slot.anchorValid = false; }
    const rigM = this.rig.matrixWorld;

    // --- Gestures (measured in hand space: joint distances do not depend on the rig) ---
    const pinchDist = thumb.position.distanceTo(index.position);
    manip.pinch = THREE.MathUtils.clamp(1 - (pinchDist - PINCH_START) / (PINCH_END - PINCH_START), 0, 1);
    let fist = 1, grip = 0;
    for (let f = 0; f < 4; f++) {
      const c = this.fingerCurl(joints, FINGERS[f]);
      if (f === 0) manip.indexCurl = c; else grip += c / 3;
      if (c < fist) fist = c;
    }
    manip.curl = fist;
    // Is the whole hand closing right now? (curl of the three outer fingers over the last three frames)
    const closing = slot.tipLocalValid && dt > 0 && (grip - slot.grip2) / (3 * dt) > CLOSE_RATE;
    slot.grip2 = slot.grip1; slot.grip1 = slot.grip0; slot.grip0 = grip;
    // Is the index finger bending? (fingertip speed in the wrist's frame)
    _v1.copy(index.position).sub(wrist.position).applyQuaternion(_q1.copy(wrist.quaternion).invert());
    if (!slot.tipLocalValid) { slot.grip1 = slot.grip2 = grip; slot.tipLocal.copy(_v1); slot.tipLocal2.copy(_v1); slot.tipLocalValid = true; }
    if (dt > 0 && _v1.distanceTo(slot.tipLocal2) / (2 * dt) > FLEX_SPEED) slot.flexHold = FLEX_HOLD;
    else if (slot.flexHold > 0) slot.flexHold -= dt;
    slot.tipLocal2.copy(slot.tipLocal);
    slot.tipLocal.copy(_v1);

    // --- Grab state machine: a pinch, or (conservatively) the whole hand closing ---
    let pressed;
    if (manip.grab) {
      const open = manip.grabType === 'palm' ? fist < FIST_END : pinchDist > PINCH_END;
      slot.openFrames = open ? slot.openFrames + 1 : 0;
      const wide = manip.grabType === 'palm' ? fist < FIST_END * 0.5 : pinchDist > PINCH_WIDE;
      pressed = !(wide || slot.openFrames >= RELEASE_FRAMES);
    } else {
      slot.openFrames = 0;
      slot.fistPinch = false;
      if (pinchDist < PINCH_START) { manip.grabType = 'pinch'; pressed = true; slot.fistPinch = closing; }
      else if (fist > FIST_START) { manip.grabType = 'palm'; pressed = true; }
      else { manip.grabType = 'pinch'; pressed = false; }
    }
    manip.setGrab(pressed);
    // A hand that is closing is not pointing at anything.
    manip.pointing = fist < POINT_MAX && !closing && !slot.fistPinch;
    manip.allowDistant = manip.pointing;
    manip.pokeReady = !pressed && manip.indexCurl < POKE_INDEX_MAX && manip.pinch < POKE_PINCH_MAX && slot.flexHold <= 0;

    // --- World poses ---
    const pThumb = slot.pThumb.copy(thumb.position).applyMatrix4(rigM);
    const pIndex = slot.pIndex.copy(index.position).applyMatrix4(rigM);
    manip.quaternion.copy(_rigQ).multiply(wrist.quaternion);
    if (manip.held && slot.anchorValid) {
      // While something is held the grab point is rigid with the wrist: moving the
      // fingers (re-gripping, starting to let go) neither shifts the object nor
      // counts as hand velocity when it is thrown.
      manip.position.copy(slot.anchor).applyQuaternion(wrist.quaternion).add(wrist.position).applyMatrix4(rigM);
    } else {
      // One grab point for every gesture: between thumb and index, anchored partly
      // to the index knuckle so it does not wobble as the fingers move.
      _v4.addVectors(thumb.position, index.position).multiplyScalar(0.5);
      const indexProx = joints['index-finger-phalanx-proximal'];
      if (indexProx && indexProx.visible) _v4.lerp(indexProx.position, 0.25);
      slot.anchor.copy(_v4).sub(wrist.position).applyQuaternion(_q2.copy(wrist.quaternion).invert());
      slot.anchorValid = true;
      manip.position.copy(_v4).applyMatrix4(rigM);
    }
    manip.grabRadius = NEAR_RADIUS.pinch;
    // Second probe in front of the palm: whatever is under an open hand is in reach too.
    const middleProx = joints['middle-finger-phalanx-proximal'];
    const middleMeta = joints['middle-finger-metacarpal'];
    if (middleProx && middleProx.visible) {
      const ref = middleMeta && middleMeta.visible ? middleMeta : wrist;
      // Palm normal: -Y of the joint (WebXR joint frames have +Y out of the back of the hand).
      _offset.set(0, -PALM_OFFSET, 0).applyQuaternion(ref.quaternion);
      manip.palm.copy(wrist.position).lerp(middleProx.position, 0.6).add(_offset).applyMatrix4(rigM);
      manip.palmRadius = NEAR_RADIUS.palm;
    } else manip.palmRadius = 0;

    manip.recordHistory(this.lastTime, manip.position, manip.quaternion);

    manip.tip.copy(pIndex);
    manip.tipRadius = 0.011;
    manip.stick.set(0, 0);
    manip.buttons.aStarted = manip.buttons.bStarted = false;
    manip.buttons.a = manip.buttons.b = false;

    // --- Visuals ---
    const models = visuals.models;
    if (models.handReady) {
      visuals.jointMesh.visible = false;
      models.updateHand(joints, manip.held ? 2 : (manip.hovered ? 1 : 0), dt);
    } else this.drawJoints(slot, joints);
    return true;
  }

  /** Curl of one finger: 0 straight … 1 fully curled (chord length / bone chain length). */
  fingerCurl(joints, names) {
    const prox = joints[names[0]];
    const inter = joints[names[1]];
    const dist = joints[names[2]];
    const tip = joints[names[3]];
    if (!prox || !inter || !dist || !tip || !prox.visible || !tip.visible) return 0;
    const chain = prox.position.distanceTo(inter.position) + inter.position.distanceTo(dist.position) + dist.position.distanceTo(tip.position);
    if (chain < 1e-4) return 0;
    const ratio = prox.position.distanceTo(tip.position) / chain; // 1 straight, ~0.35 fist
    return THREE.MathUtils.clamp((0.97 - ratio) / 0.55, 0, 1);
  }

  drawJoints(slot, joints) {
    const { visuals, manip } = slot;
    const rigM = this.rig.matrixWorld;
    let n = 0;
    for (let i = 0; i < HAND_JOINTS.length; i++) {
      const name = HAND_JOINTS[i];
      const j = joints[name];
      if (!j || !j.visible) continue;
      const r = (j.jointRadius || 0.008) * (name.endsWith('tip') ? 1.0 : 1.1);
      _v1.copy(j.position).applyMatrix4(rigM);
      _m4.makeScale(r, r, r).setPosition(_v1);
      visuals.jointMesh.setMatrixAt(n++, _m4);
    }
    visuals.jointMesh.count = n;
    visuals.jointMesh.instanceMatrix.needsUpdate = true;
    visuals.jointMesh.visible = n > 0;
    visuals.jointMesh.material.color.setHex(manip.grab ? 0xffc48a : (manip.hovered ? 0xffe2c4 : 0xf0d6c2));
  }

  /**
   * Pointer rays (call after the UI and the GrabSystem ran this frame). A ray is
   * drawn only when it means something: to the UI element or to the object a
   * press would act on. Controllers also get a short faint stub while idle.
   */
  updatePointers() {
    if (!this.head) this.head = this.rig.children.find(o => o.isCamera) || null;
    if (this.head) this.head.getWorldPosition(_eye); else _eye.set(0, 1.6, 0);
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const { manip } = slot;
      const pointer = slot.visuals.pointer;
      if (!slot.source || !manip.active || !manip.tracked || !manip.rayValid || manip.held || slot.lostTime > 0) { pointer.hide(); continue; }
      if (manip.hovered && !manip.hoverDistant) pointer.hide(); // within reach: no ray needed
      else if (manip.hovered) pointer.aim(manip.rayOrigin, manip.rayDirection, manip.hoverDistance, _grabColor, true, _eye);
      else if (manip.uiAim) pointer.aim(manip.rayOrigin, manip.rayDirection, manip.uiAimDistance, _uiColor);
      else if (manip.mode === 'controller') pointer.idle(manip.rayOrigin, manip.rayDirection, _idleColor);
      else pointer.hide();
    }
  }

  /** Hide every pointer (session ended). */
  hidePointers() { for (const s of this.slots) s.visuals.pointer.hide(); }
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

import * as THREE from 'three';
import { CANNON, FIXED_DT, GROUP } from './physics.js';
import { HoverOutline } from './xr-visuals.js';

// ---------- Grabbing ----------
const NEAR_GRAB_DISTANCE = 0.05; // metres from the object's surface (default reach)
const NEAR_TRACK = 0.25; // objects further than this from the hand are skipped early
const DISTANT_EXCLUSION = 0.10; // no distance grab while the hand is this close to some object
const RAY_GRAB_DISTANCE = 4.0;
const PULL_TIME = 0.2; // seconds for a distance-grabbed object to fly to the hand
const PULL_ARC = 0.05; // metres the flight path lifts in the middle (clears neighbours)
const HOLD_GAP = 0.04; // gap between the controller's ray origin and a pulled object
const BREAK_DISTANCE = 0.6; // auto release if the object is stuck this far from the hand
const BREAK_TIME = 0.4;

// ---------- Holding (v1-style stiff velocity drive) ----------
// Every physics step the held body gets the velocity that takes it to the hand
// within that step. Nothing else: no force limit, no filter. Objects above ~3 kg
// get a response time slightly longer than one step, the only "weight" effect.
const MAX_DRIVE_SPEED = 14;
const MAX_DRIVE_SPIN = 40;
const HEAVY_TAU = 0.0035; // seconds of response time per kg
const MAX_TAU = 0.02;
const BLOCKED_SPEED = 1.2; // m/s cap while pressed against something (no jitter, no crushing)
const BLOCKED_SPIN = 5;
const BLOCKED_ERROR = 0.02; // metres of target error that counts as "pressed into something"

// ---------- Release ----------
const MAX_THROW_SPEED = 12;
const MAX_THROW_SPIN = 25;
const PLACE_SPEED = 0.12; // below this hand speed a release is a "put down": no drift
const PLACE_SPIN = 0.6;

// ---------- Poke ----------
const POKE_MAX_SPEED = 6;
const POKE_TELEPORT = 0.25;
const TOUCH_SLOP = 0.025; // a fingertip may dip this far into the object it is about to grab
const TOUCH_SLOP_OFF = 0.012;
const RELEASE_CLEARANCE = 0.015;

const _v = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _l = new THREE.Vector3();
const _d = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _tv = new THREE.Vector3();
const _tw = new THREE.Vector3();
const _box = new THREE.Box3();
const _box2 = new THREE.Box3();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _one = new THREE.Vector3(1, 1, 1);
const _bp = new THREE.Vector3();
const _bq = new THREE.Quaternion();
const SPHERE = CANNON.Shape.types.SPHERE;

/**
 * Lets manipulators pick up dynamic bodies. Held bodies stay dynamic and are
 * driven with velocities, so they still collide with the world (they cannot be
 * pushed through walls) and are thrown with the hand's velocity on release.
 */
export class GrabSystem {
  constructor(physics, scene) {
    this.physics = physics;
    this.scene = scene;
    this.grabbables = new Set(); // bodies
    this.holds = new Map(); // body -> hold
    // The same things as plain arrays, for the per-frame loops (iterating a Set / Map allocates).
    this.grabList = [];
    this.holdList = [];
    this.outlineList = [];
    this.listeners = { grab: [], release: [], drop: [] };
    this.raycaster = new THREE.Raycaster();
    this.time = 0;
    this.enabled = true;
    this.stamp = 0; // bumped once per update(): candidates are cached per frame
    this._hits = [];
    this.outlines = new Map(); // manip -> HoverOutline
    // One outline exists from the start, so its shader is compiled with everything else at load.
    this.spareOutline = scene ? new HoverOutline(scene) : null;

    this.physics.onPreStep(dt => this.drive(dt));
  }

  on(evt, fn) { this.listeners[evt].push(fn); }
  emit(evt, ...args) { for (const fn of this.listeners[evt]) fn(...args); }

  add(body) {
    if (!this.grabbables.has(body)) this.grabList.push(body);
    this.grabbables.add(body);
    if (body.userData && body.userData._grab) body.userData._grab.ready = false;
  }

  /** Forget a hold without throwing (level teardown etc.). */
  dropHold(hold) {
    hold.manip.held = null;
    hold.manip.pokeEnabled = true;
    hold.manip.hovered = null;
    hold.body.allowSleep = hold.prevSleep;
    hold.body.removeEventListener('collide', hold.onCollide);
    this.unhold(hold);
  }

  unhold(hold) {
    this.holds.delete(hold.body);
    const i = this.holdList.indexOf(hold);
    if (i >= 0) this.holdList.splice(i, 1);
  }

  remove(body) {
    if (this.grabbables.delete(body)) this.grabList.splice(this.grabList.indexOf(body), 1);
    const hold = this.holds.get(body);
    if (hold) {
      const manip = hold.manip;
      this.dropHold(hold);
      this.emit('drop', body, manip); // removed while held (not a throw)
    }
    this.forget(body);
  }

  clear() {
    while (this.holdList.length) this.dropHold(this.holdList[this.holdList.length - 1]);
    this.holds.clear();
    this.grabbables.clear();
    this.grabList.length = 0;
    for (const [manip, outline] of this.outlines) {
      outline.set(null);
      manip.hovered = null;
      manip.pokeBlock = null;
      if (manip._cand) manip._cand.stamp = -1;
    }
  }

  /** Drop every reference to a body that is going away. */
  forget(body) {
    for (const [manip, outline] of this.outlines) {
      if (manip.hovered === body) { manip.hovered = null; outline.set(null); }
      if (manip.pokeBlock === body) manip.pokeBlock = null;
      if (manip._cand && manip._cand.body === body) manip._cand.stamp = -1;
    }
  }

  meshOf(body) { return body.userData && body.userData.mesh; }

  // ---------- Geometry: every body is treated as a sphere or an oriented box ----------

  /** Cached bounds of a body in its own frame (from its mesh; a lone sphere shape stays a sphere). */
  bounds(body) {
    const ud = body.userData || (body.userData = {});
    let b = ud._grab;
    if (!b) b = ud._grab = { ready: false, sphere: 0, center: new THREE.Vector3(), half: new THREE.Vector3(0.05, 0.05, 0.05), radius: 0.05 };
    if (b.ready) return b;
    const mesh = ud.mesh;
    b.sphere = 0;
    if (body.shapes.length === 1 && body.shapes[0].type === SPHERE && body.shapeOffsets[0].lengthSquared() < 1e-10) {
      b.sphere = body.shapes[0].radius;
      b.center.set(0, 0, 0);
      b.half.setScalar(b.sphere);
    } else if (mesh) {
      // Union of the mesh's geometry boxes, expressed in the body frame (root scale included).
      mesh.updateWorldMatrix(true, true);
      _m.compose(mesh.getWorldPosition(_bp), mesh.getWorldQuaternion(_bq), _one).invert();
      _box.makeEmpty();
      mesh.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        _box2.copy(o.geometry.boundingBox).applyMatrix4(_m2.multiplyMatrices(_m, o.matrixWorld));
        _box.union(_box2);
      });
      if (_box.isEmpty()) { b.center.set(0, 0, 0); b.half.setScalar(0.05); } else { _box.getCenter(b.center); _box.getSize(b.half).multiplyScalar(0.5); }
    } else {
      b.center.set(0, 0, 0);
      b.half.setScalar(Math.max(0.02, body.boundingRadius * 0.6));
    }
    b.radius = b.sphere || Math.max(b.half.x, b.half.y, b.half.z);
    b.ready = !!mesh || b.sphere > 0;
    return b;
  }

  /** Signed distance from a world point to the body's surface (negative inside). */
  signedDistance(body, point) {
    const b = this.bounds(body);
    const p = body.position, q = body.quaternion;
    _l.set(point.x - p.x, point.y - p.y, point.z - p.z);
    if (b.sphere > 0) return _l.length() - b.sphere;
    _l.applyQuaternion(_q2.set(-q.x, -q.y, -q.z, q.w));
    const dx = Math.abs(_l.x - b.center.x) - b.half.x;
    const dy = Math.abs(_l.y - b.center.y) - b.half.y;
    const dz = Math.abs(_l.z - b.center.z) - b.half.z;
    const ox = dx > 0 ? dx : 0, oy = dy > 0 ? dy : 0, oz = dz > 0 ? dz : 0;
    const outside = Math.sqrt(ox * ox + oy * oy + oz * oz);
    return outside > 0 ? outside : Math.max(dx, dy, dz);
  }

  /** Distance from a world point to the body's surface (0 inside). */
  surfaceDistance(body, point) {
    const d = this.signedDistance(body, point);
    return d > 0 ? d : 0;
  }

  /** Distance along a ray to the body (sphere / oriented box), or -1. Allocation-free. */
  rayDistance(body, origin, direction, far) {
    const b = this.bounds(body);
    const p = body.position, q = body.quaternion;
    _l.set(origin.x - p.x, origin.y - p.y, origin.z - p.z);
    if (b.sphere > 0) {
      const bq = _l.dot(direction);
      const c = _l.lengthSq() - b.sphere * b.sphere;
      const disc = bq * bq - c;
      if (disc < 0) return -1;
      const t = -bq - Math.sqrt(disc);
      return t >= 0 && t <= far ? t : -1;
    }
    _q2.set(-q.x, -q.y, -q.z, q.w);
    _l.applyQuaternion(_q2);
    _d.copy(direction).applyQuaternion(_q2);
    let t0 = 0, t1 = far;
    for (let i = 0; i < 3; i++) {
      const o = _l.getComponent(i) - b.center.getComponent(i);
      const d = _d.getComponent(i);
      const h = b.half.getComponent(i);
      if (Math.abs(d) < 1e-9) { if (Math.abs(o) > h) return -1; continue; }
      let a = (-h - o) / d, c = (h - o) / d;
      if (a > c) { const s = a; a = c; c = s; }
      if (a > t0) t0 = a;
      if (c < t1) t1 = c;
      if (t0 > t1) return -1;
    }
    return t0;
  }

  // ---------- Candidates ----------

  /**
   * Best grab candidate for a manipulator: the nearest object within reach of
   * the hand, otherwise the first one along its pointing ray. Cached per frame
   * (the UI asks too). Returns a reused object: { body, distant, distance, point }.
   */
  findCandidate(manip) {
    const c = manip._cand || (manip._cand = { stamp: -1, ui: Infinity, valid: false, body: null, distant: false, distance: 0, point: new THREE.Vector3() });
    const ui = manip.uiHitDistance ?? Infinity;
    if (c.stamp === this.stamp && c.ui === ui) return c.valid ? c : null;
    c.stamp = this.stamp;
    c.ui = ui;
    c.valid = false;
    c.body = null;

    let near = Infinity;
    if (manip.mode !== 'mouse') {
      const reach = manip.grabRadius || NEAR_GRAB_DISTANCE;
      const palmReach = manip.palmRadius || 0;
      const mp = manip.position;
      let best = null, bestScore = Infinity, bestDist = 0;
      const list = this.grabList;
      for (let i = 0; i < list.length; i++) {
        const body = list[i];
        const mesh = this.meshOf(body);
        if (!mesh || !mesh.visible) continue;
        const hold = this.holds.get(body);
        if (hold && hold.manip === manip) continue;
        const bp = body.position;
        const dx = bp.x - mp.x, dy = bp.y - mp.y, dz = bp.z - mp.z;
        const far = body.boundingRadius + NEAR_TRACK;
        if (dx * dx + dy * dy + dz * dz > far * far) continue;
        const d = this.surfaceDistance(body, mp);
        if (d < near) near = d;
        let score = d, ok = d < reach;
        if (!ok && palmReach > 0) {
          // Second probe in the palm: an object under an open hand is in reach too.
          const d2 = this.surfaceDistance(body, manip.palm);
          if (d2 < palmReach) { ok = true; score = reach + d2; }
        }
        if (ok && score < bestScore) { bestScore = score; best = body; bestDist = d; }
      }
      manip.nearDistance = near;
      if (best) {
        c.valid = true; c.body = best; c.distant = false; c.distance = bestDist;
        c.point.set(best.position.x, best.position.y, best.position.z);
        return c;
      }
    }
    // Pointing: not while the hand is right next to something (that is a reach, not an aim).
    if (!manip.rayValid || manip.allowDistant === false || near < DISTANT_EXCLUSION) return null;
    let bestT = Math.min(RAY_GRAB_DISTANCE, ui), hit = null;
    const list = this.grabList;
    for (let i = 0; i < list.length; i++) {
      const body = list[i];
      const mesh = this.meshOf(body);
      if (!mesh || !mesh.visible) continue;
      if (this.holds.has(body)) continue; // take over from the other hand only by reaching for it
      const t = this.rayDistance(body, manip.rayOrigin, manip.rayDirection, bestT);
      if (t >= 0 && t < bestT) { bestT = t; hit = body; }
    }
    if (!hit) return null;
    if (this.occluded(manip, bestT)) return null;
    c.valid = true; c.body = hit; c.distant = true; c.distance = bestT;
    c.point.copy(manip.rayDirection).multiplyScalar(bestT).add(manip.rayOrigin);
    return c;
  }

  occluded(manip, distance) {
    const occluders = this.scene.userData.occluders;
    if (!occluders || !occluders.length) return false;
    this.raycaster.set(manip.rayOrigin, manip.rayDirection);
    this.raycaster.far = distance - 0.02;
    const hits = this._hits;
    hits.length = 0;
    this.raycaster.intersectObjects(occluders, false, hits);
    const blocked = hits.length > 0;
    hits.length = 0;
    return blocked;
  }

  // ---------- Frame update ----------

  update(manips, dt) {
    this.time += dt;
    for (let i = 0; i < manips.length; i++) {
      const manip = manips[i];
      if (!manip.active || manip.tracked === false) {
        if (manip.held) this.release(manip, false);
        this.setHover(manip, null);
        continue;
      }
      if (manip.held) {
        if (manip.grabEnded || !manip.grab) this.release(manip, true);
        else { this.setHover(manip, null); continue; }
      }
      const cand = this.enabled ? this.findCandidate(manip) : null;
      this.setHover(manip, cand);
      if (manip.grabStarted && cand) this.grab(manip, cand);
    }
    // Pull animation and "stuck behind something" check (backwards: a hold may be released inside).
    for (let i = this.holdList.length - 1; i >= 0; i--) {
      const hold = this.holdList[i];
      const body = hold.body;
      if (hold.pull < 1) hold.pull = Math.min(1, hold.pull + dt / PULL_TIME);
      this.computeTarget(hold);
      const dist = _v.set(body.position.x, body.position.y, body.position.z).distanceTo(hold.targetPos);
      if (hold.pull >= 1 && dist > BREAK_DISTANCE) {
        hold.stuckTime += dt;
        if (hold.stuckTime > BREAK_TIME) { hold.manip.pulse(0.5, 30); this.release(hold.manip, false); }
      } else hold.stuckTime = 0;
    }
    this.stamp++;
  }

  setHover(manip, cand) {
    const body = cand ? cand.body : null;
    const distant = !!(cand && cand.distant);
    if (body && body !== manip.hovered && manip.mode === 'controller') {
      // Subtle tick when a controller starts hovering something grabbable.
      manip.pulse(distant ? 0.08 : 0.14, 12);
    }
    manip.hovered = body;
    manip.hoverDistant = distant;
    if (cand) {
      if (manip.hoverPoint) manip.hoverPoint.copy(cand.point);
      manip.hoverDistance = cand.distance;
    }
    // Outline of what a press would grab (held objects are not outlined: you see them in your hand).
    let outline = this.outlines.get(manip);
    if (!outline) {
      if (!body) return;
      outline = this.spareOutline || new HoverOutline(this.scene);
      this.spareOutline = null;
      this.outlines.set(manip, outline);
      this.outlineList.push(outline);
    }
    outline.set(body ? this.meshOf(body) : null, distant);
  }

  /** Copy the outlined objects' current transforms (call after the physics sync). */
  syncVisuals() {
    for (let i = 0; i < this.outlineList.length; i++) this.outlineList[i].update();
  }

  grab(manip, cand) {
    const body = cand.body;
    // Taken from the other hand: that hand lets go without throwing.
    const existing = this.holds.get(body);
    if (existing) this.release(existing.manip, false);

    if (manip.mode === 'mouse' && cand.distant && manip.setHoldDistance) manip.setHoldDistance(cand.distance);

    const invQ = _q.copy(manip.quaternion).invert();
    const bodyPos = new THREE.Vector3(body.position.x, body.position.y, body.position.z);
    const bodyQuat = new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
    const offsetPos = bodyPos.clone().sub(manip.position).applyQuaternion(invQ);
    const offsetQuat = invQ.clone().multiply(bodyQuat);

    const pullFromWorld = cand.distant && manip.mode !== 'mouse';
    const mass = body.mass > 0 ? body.mass : 1;
    const hold = {
      body,
      manip,
      mass,
      offsetPos,
      offsetQuat,
      startPos: bodyPos,
      startQuat: bodyQuat,
      pull: pullFromWorld ? 0 : 1,
      targetPos: new THREE.Vector3(),
      targetQuat: new THREE.Quaternion(),
      stuckTime: 0,
      contacts: 0,
      blocked: false,
      lastBump: -1,
      prevSleep: body.allowSleep,
      tau: Math.min(MAX_TAU, HEAVY_TAU * mass),
      onCollide: null,
    };
    hold.onCollide = (e) => this.onHeldCollide(hold, e);
    body.addEventListener('collide', hold.onCollide);
    if (pullFromWorld) {
      // Fly to a spot just in front of the hand along the pointing ray, keeping the
      // object's orientation: a controller holds it clear of its own model, a hand
      // holds it between the fingers.
      const r = this.bounds(body).radius;
      if (manip.mode === 'controller') _v.copy(manip.rayDirection).multiplyScalar(HOLD_GAP + r).add(manip.rayOrigin);
      else _v.copy(manip.rayDirection).multiplyScalar(Math.min(0.1, r * 0.7)).add(manip.position);
      hold.offsetPos.copy(_v).sub(manip.position).applyQuaternion(invQ);
    }
    body.allowSleep = false;
    body.wakeUp();
    this.holds.set(body, hold);
    this.holdList.push(hold);
    manip.held = body;
    manip.pokeEnabled = false;
    manip.pokeBlock = null;
    manip.pulse(0.45, 30);
    this.computeTarget(hold);
    this.emit('grab', body, manip);
  }

  /** Haptic bump when a held object hits something, scaled by impact speed. */
  onHeldCollide(hold, e) {
    if (!this.holds.has(hold.body)) return;
    const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
    if (speed < 0.12) return;
    if (this.time - hold.lastBump < 0.06) return;
    hold.lastBump = this.time;
    const k = Math.min(1, speed / 2.5);
    hold.manip.pulse(0.15 + 0.75 * k, 14 + 30 * k);
  }

  release(manip, throwIt) {
    const body = manip.held;
    if (!body) return;
    const hold = this.holds.get(body);
    if (hold) this.unhold(hold); else this.holds.delete(body);
    manip.held = null;
    manip.pokeEnabled = true;
    // The fingertip is usually touching (or inside) what it just let go: it must
    // not turn solid there and kick the object away. See PokeSystem.
    manip.pokeBlock = body;
    if (hold) {
      body.allowSleep = hold.prevSleep;
      body.removeEventListener('collide', hold.onCollide);
    }
    if (throwIt && hold && hold.pull >= 1 && !hold.blocked) {
      // The object leaves with the hand's own velocity: v + ω × r, r from the grab
      // point to the object's centre. No scaling, no smoothing on top.
      if (manip.getThrowVelocity) manip.getThrowVelocity(_tv, _tw); else { _tv.copy(manip.velocity); _tw.copy(manip.angularVelocity); }
      if (_tw.length() < PLACE_SPIN) _tw.set(0, 0, 0);
      if (_tv.length() < PLACE_SPEED) {
        _tv.set(0, 0, 0); // put down: it stays where it was let go
      } else {
        _v.set(body.position.x, body.position.y, body.position.z).sub(manip.position);
        _tv.add(_v3.crossVectors(_tw, _v));
        if (_tv.length() > MAX_THROW_SPEED) _tv.setLength(MAX_THROW_SPEED);
      }
      if (_tw.length() > MAX_THROW_SPIN) _tw.setLength(MAX_THROW_SPIN);
      body.velocity.set(_tv.x, _tv.y, _tv.z);
      body.angularVelocity.set(_tw.x, _tw.y, _tw.z);
    } else if (hold && (hold.blocked || hold.pull < 1)) {
      // Released while pressed into something, or while still flying to the hand: let it settle.
      body.velocity.scale(0.3, body.velocity);
      body.angularVelocity.scale(0.3, body.angularVelocity);
    } else if (hold) {
      // Dropped (tracking lost, taken by the other hand, session end): no leftover drive velocity.
      body.velocity.set(0, 0, 0);
      body.angularVelocity.set(0, 0, 0);
    }
    manip.pulse(0.2, 15);
    this.emit('release', body, manip);
  }

  computeTarget(hold) {
    const { manip } = hold;
    const tp = _v.copy(hold.offsetPos).applyQuaternion(manip.quaternion).add(manip.position);
    const tq = _q.copy(manip.quaternion).multiply(hold.offsetQuat);
    if (hold.pull < 1) {
      const k = easeOutCubic(hold.pull);
      hold.targetPos.copy(hold.startPos).lerp(tp, k);
      hold.targetPos.y += PULL_ARC * Math.sin(Math.PI * k);
      hold.targetQuat.copy(hold.startQuat).slerp(tq, k);
    } else {
      hold.targetPos.copy(tp);
      hold.targetQuat.copy(tq);
    }
  }

  /** Count contacts of held bodies from the last physics step. */
  countContacts() {
    const holds = this.holdList;
    for (let i = 0; i < holds.length; i++) holds[i].contacts = 0;
    const contacts = this.physics.world.contacts;
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i];
      const a = this.holds.get(c.bi);
      if (a && c.bj.collisionResponse) a.contacts++;
      const b = this.holds.get(c.bj);
      if (b && c.bi.collisionResponse) b.contacts++;
    }
  }

  /** Runs before each physics substep. */
  drive(h) {
    if (!this.holds.size) return;
    this.countContacts();
    const g = this.physics.world.gravity;
    for (let i = 0; i < this.holdList.length; i++) {
      const hold = this.holdList[i];
      const body = hold.body;
      // The target is the hand pose of the current frame; with at least one
      // step per frame the body is exactly there when the frame is drawn.
      const tp = hold.targetPos;
      const ex = tp.x - body.position.x, ey = tp.y - body.position.y, ez = tp.z - body.position.z;
      const err = Math.hypot(ex, ey, ez);
      hold.blocked = hold.contacts > 0 && err > BLOCKED_ERROR && hold.pull >= 1;
      const t = h > hold.tau ? h : hold.tau;
      let speed = err / t;
      const cap = hold.blocked ? BLOCKED_SPEED : MAX_DRIVE_SPEED;
      if (speed > cap) speed = cap;
      if (err > 1e-7) { const s = speed / err; body.velocity.set(ex * s, ey * s, ez * s); } else body.velocity.set(0, 0, 0);
      // Cancel gravity for the held body (gravity force is added inside step()).
      body.force.x -= body.mass * g.x;
      body.force.y -= body.mass * g.y;
      body.force.z -= body.mass * g.z;

      // Angular velocity toward the target orientation.
      const cq = _q2.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w).invert();
      const dq = _q.copy(hold.targetQuat).multiply(cq);
      if (dq.w < 0) { dq.x = -dq.x; dq.y = -dq.y; dq.z = -dq.z; dq.w = -dq.w; }
      const angle = 2 * Math.acos(Math.min(1, dq.w));
      const s = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
      if (s > 1e-5) {
        let w = angle / t;
        const maxSpin = hold.blocked ? BLOCKED_SPIN : MAX_DRIVE_SPIN;
        if (w > maxSpin) w = maxSpin;
        body.angularVelocity.set((dq.x / s) * w, (dq.y / s) * w, (dq.z / s) * w);
      } else body.angularVelocity.set(0, 0, 0);
      body.wakeUp();
    }
  }

  isHeld(body) { return this.holds.has(body); }
}

/**
 * Small kinematic spheres at fingertips / controller tips so players can push
 * things physically.
 *
 * Rules, in order:
 *  1. Off while that hand holds something, and after a release until the tip
 *     has left the object it let go (no kick on release).
 *  2. Off while the hand is getting ready to grab (manip.pokeReady === false:
 *     pinching, closing the hand, trigger half pressed).
 *  3. While the hand is within grab reach of an object the tip may dip
 *     TOUCH_SLOP into it without moving it, so reaching for something never
 *     knocks it away; pushing further does move it.
 *  4. Contacts are soft on penetration (see `material`): an object is carried
 *     along with the fingertip's motion, never shot out because the tip started
 *     inside it.
 */
export class PokeSystem {
  constructor(physics, grab = null) {
    this.physics = physics;
    this.grab = grab;
    this.bodies = new Map(); // manip -> body
    this.pairs = []; // [manip, body, manip, body, …] for the per-step loop
    this.material = new CANNON.Material('poke');
    this.known = new Set();
    this.bodyCount = -1;
    physics.onPreStep(h => this.drive(h));
    this.manips = [];
  }

  setManipulators(manips) {
    this.manips = manips;
    for (const m of manips) {
      if (this.bodies.has(m) || m.mode === 'mouse') continue;
      const body = new CANNON.Body({
        mass: 0,
        type: CANNON.Body.KINEMATIC,
        shape: new CANNON.Sphere(m.tipRadius),
        material: this.material,
        collisionFilterGroup: GROUP.POKE,
        collisionFilterMask: GROUP.DYNAMIC,
        allowSleep: false, // a sleeping kinematic body would stop following the finger
      });
      body.position.set(0, -10, 0);
      body.collisionResponse = false;
      body.userData = { poke: true, soft: false };
      this.physics.add(body);
      this.bodies.set(m, body);
      this.pairs.push(m, body);
    }
  }

  /**
   * Fingertip contacts match velocities but correct penetration slowly (a high
   * SPOOK relaxation), for every material in the world.
   */
  ensureMaterials() {
    const world = this.physics.world;
    if (world.bodies.length === this.bodyCount) return;
    this.bodyCount = world.bodies.length;
    for (let i = 0; i < world.bodies.length; i++) this.softenAgainst(world.bodies[i].material);
    this.softenAgainst(this.physics.material);
    this.softenAgainst(this.physics.slippery);
    if (this.physics.bouncy) this.softenAgainst(this.physics.bouncy);
  }

  softenAgainst(mat) {
    if (!mat || mat === this.material || this.known.has(mat)) return;
    this.known.add(mat);
    this.physics.world.addContactMaterial(new CANNON.ContactMaterial(this.material, mat, {
      friction: 0.3, restitution: 0, contactEquationStiffness: 1e7, contactEquationRelaxation: 40,
    }));
  }

  /** Make every poke body jump (not sweep) to its next target, e.g. after a snap turn. */
  teleportAll() {
    for (const body of this.bodies.values()) body.collisionResponse = false;
  }

  /** Re-add bodies after the physics world was cleared. */
  reattach() {
    for (const body of this.bodies.values()) {
      if (!this.physics.world.bodies.includes(body)) this.physics.add(body);
    }
  }

  park(body) {
    body.collisionResponse = false;
    body.velocity.set(0, 0, 0);
    body.position.set(0, -10, 0);
  }

  drive(h) {
    this.ensureMaterials();
    const grab = this.grab;
    const pairs = this.pairs;
    for (let i = 0; i < pairs.length; i += 2) {
      const m = pairs[i], body = pairs[i + 1];
      let on = m.active && m.tracked !== false && m.pokeEnabled && !m.held && m.mode !== 'mouse' && m.pokeReady !== false;
      if (on && m.pokeBlock) {
        // Just released: stay off until the tip is clear of that object.
        const b = m.pokeBlock;
        if (!grab || b.world !== this.physics.world || grab.signedDistance(b, m.tip) > m.tipRadius + RELEASE_CLEARANCE) m.pokeBlock = null;
        else on = false;
      }
      if (on && grab && m.hovered && !m.hoverDistant) {
        // Within reach of something grabbable: tolerate a light touch.
        const depth = m.tipRadius - grab.signedDistance(m.hovered, m.tip);
        on = depth > (body.userData.soft ? TOUCH_SLOP_OFF : TOUCH_SLOP);
        body.userData.soft = on;
      } else body.userData.soft = false;
      if (!on) { this.park(body); continue; }
      body.wakeUp();
      if (body.shapes[0].radius !== m.tipRadius) {
        body.shapes[0].radius = m.tipRadius;
        body.shapes[0].updateBoundingSphereRadius();
        body.updateBoundingRadius();
        body.aabbNeedsUpdate = true;
      }
      const t = m.tip;
      const dx = t.x - body.position.x, dy = t.y - body.position.y, dz = t.z - body.position.z;
      if (!body.collisionResponse || dx * dx + dy * dy + dz * dz > POKE_TELEPORT * POKE_TELEPORT) {
        // Teleport when (re)activated or after a tracking jump.
        body.position.set(t.x, t.y, t.z);
        body.previousPosition.set(t.x, t.y, t.z);
        body.velocity.set(0, 0, 0);
        body.collisionResponse = true;
      } else {
        let vx = dx / h, vy = dy / h, vz = dz / h;
        const sp = Math.hypot(vx, vy, vz);
        if (sp > POKE_MAX_SPEED) { const s = POKE_MAX_SPEED / sp; vx *= s; vy *= s; vz *= s; }
        body.velocity.set(vx, vy, vz);
      }
    }
  }
}

function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
export { FIXED_DT };

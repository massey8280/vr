import * as THREE from 'three';
import { CANNON, FIXED_DT, GROUP } from './physics.js';

const NEAR_GRAB_DISTANCE = 0.045; // metres from object surface (default reach)
const RAY_GRAB_DISTANCE = 4.0;
const PULL_TIME = 0.22; // seconds for a distance-grabbed object to fly to the hand
const MAX_THROW_SPEED = 12;
const MAX_THROW_SPIN = 25;
const BREAK_DISTANCE = 0.6; // auto release if the object is stuck this far from the hand

// Weight feel: the hand can only apply so much force, so heavy objects accelerate
// (and settle) more slowly and trail the hand a little; light ones snap.
const MAX_GRAB_FORCE = 160; // N  → max acceleration = force / mass
const MIN_ACCEL = 30, MAX_ACCEL = 700; // m/s²
const MAX_DRIVE_SPEED = 14;
const MAX_DRIVE_SPIN = 40;
const BLOCKED_SPEED = 1.2; // m/s cap while pressed against something (no jitter)
const BLOCKED_SPIN = 5;
const BLOCKED_ERROR = 0.02; // metres of target error that counts as "pressed into something"

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _box = new THREE.Box3();
const _tv = new THREE.Vector3();
const _tw = new THREE.Vector3();
const _size = new THREE.Vector3();
const _invM = new THREE.Matrix4();

/**
 * Lets manipulators pick up dynamic bodies. Held bodies stay dynamic and are
 * driven with (force-limited) velocities so they still collide with the world
 * (they cannot be pushed through walls) and are thrown with the hand's
 * velocity on release.
 */
export class GrabSystem {
  constructor(physics, scene) {
    this.physics = physics;
    this.scene = scene;
    this.grabbables = new Set(); // bodies
    this.holds = new Map(); // body -> hold
    this.listeners = { grab: [], release: [], drop: [] };
    this.raycaster = new THREE.Raycaster();
    this.time = 0;
    this.enabled = true;
    this._meshes = [];
    this._hits = [];
    this._lit = new Set();
    this._wasLit = new Set();

    this.physics.onPreStep(dt => this.drive(dt));
  }

  on(evt, fn) { this.listeners[evt].push(fn); }
  emit(evt, ...args) { for (const fn of this.listeners[evt]) fn(...args); }

  add(body) {
    this.grabbables.add(body);
  }

  /** Forget a hold without throwing (level teardown etc.). */
  dropHold(hold) {
    hold.manip.held = null;
    hold.manip.pokeEnabled = true;
    hold.manip.hovered = null;
    hold.body.allowSleep = hold.prevSleep;
    hold.body.removeEventListener('collide', hold.onCollide);
    this.holds.delete(hold.body);
  }

  remove(body) {
    this.grabbables.delete(body);
    const hold = this.holds.get(body);
    if (hold) {
      const manip = hold.manip;
      this.dropHold(hold);
      this.emit('drop', body, manip); // removed while held (not a throw)
    }
    this._wasLit.delete(body);
  }

  clear() {
    for (const hold of [...this.holds.values()]) this.dropHold(hold);
    this.holds.clear();
    this.grabbables.clear();
    this._wasLit.clear();
  }

  meshOf(body) { return body.userData && body.userData.mesh; }

  /** Distance from a world point to the object's surface (oriented box of its mesh). */
  surfaceDistance(mesh, point) {
    if (mesh.isMesh && mesh.geometry) {
      const g = mesh.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      mesh.updateWorldMatrix(true, false);
      _invM.copy(mesh.matrixWorld).invert();
      _v2.copy(point).applyMatrix4(_invM);
      return g.boundingBox.distanceToPoint(_v2) * mesh.scale.x;
    }
    _box.setFromObject(mesh);
    return _box.distanceToPoint(point);
  }

  /** Find the best grab candidate for a manipulator. */
  findCandidate(manip) {
    let best = null;
    let bestDist = Infinity;
    if (manip.mode !== 'mouse') {
      const reach = manip.grabRadius || NEAR_GRAB_DISTANCE;
      for (const body of this.grabbables) {
        const mesh = this.meshOf(body);
        if (!mesh || !mesh.visible) continue;
        const hold = this.holds.get(body);
        if (hold && hold.manip === manip) continue;
        const d = this.surfaceDistance(mesh, manip.position);
        if (d < reach && d < bestDist) {
          bestDist = d;
          best = body;
        }
      }
      if (best) return this.candidate(best, false, bestDist, null);
    }
    if (!manip.rayValid || manip.allowDistant === false) return null;
    const meshes = this._meshes;
    meshes.length = 0;
    for (const body of this.grabbables) {
      const mesh = this.meshOf(body);
      if (mesh && mesh.visible) meshes.push(mesh);
    }
    if (!meshes.length) return null;
    this.raycaster.set(manip.rayOrigin, manip.rayDirection);
    this.raycaster.far = RAY_GRAB_DISTANCE;
    const hits = this._hits;
    hits.length = 0;
    this.raycaster.intersectObjects(meshes, true, hits);
    if (!hits.length) return null;
    const hit = hits[0];
    let obj = hit.object;
    while (obj && !obj.userData.body) obj = obj.parent;
    if (!obj) return null;
    const body = obj.userData.body;
    if (hit.distance > (manip.uiHitDistance ?? Infinity)) return null; // behind a UI board
    if (this.occluded(manip, hit.distance)) return null;
    return this.candidate(body, true, hit.distance, hit.point);
  }

  candidate(body, distant, distance, point) {
    // Reused result object (callers use it immediately).
    const c = this._cand || (this._cand = { body: null, distant: false, distance: 0, point: new THREE.Vector3() });
    c.body = body; c.distant = distant; c.distance = distance;
    if (point) c.point.copy(point); else c.point.set(body.position.x, body.position.y, body.position.z);
    return c;
  }

  occluded(manip, distance) {
    const occluders = this.scene.userData.occluders || [];
    if (!occluders.length) return false;
    this.raycaster.set(manip.rayOrigin, manip.rayDirection);
    this.raycaster.far = distance - 0.02;
    const hits = this._hits;
    hits.length = 0;
    this.raycaster.intersectObjects(occluders, false, hits);
    const blocked = hits.length > 0;
    hits.length = 0;
    return blocked;
  }

  update(manips, dt) {
    this.time += dt;
    for (const manip of manips) {
      if (!manip.active || manip.tracked === false) {
        if (manip.held) this.release(manip, false);
        this.setHover(manip, null);
        continue;
      }
      if (manip.held) {
        if (manip.grabEnded || !manip.grab) this.release(manip, true);
        continue;
      }
      const cand = this.enabled ? this.findCandidate(manip) : null;
      this.setHover(manip, cand);
      if (manip.grabStarted && cand) this.grab(manip, cand);
    }
    // Update pull animation & break checks
    for (const hold of this.holds.values()) {
      const body = hold.body;
      if (hold.pull < 1) hold.pull = Math.min(1, hold.pull + dt / hold.pullTime);
      this.computeTarget(hold);
      const dist = _v.set(body.position.x, body.position.y, body.position.z).distanceTo(hold.targetPos);
      if (hold.pull >= 1 && dist > BREAK_DISTANCE) {
        hold.stuckTime += dt;
        if (hold.stuckTime > 0.35) { hold.manip.pulse(0.5, 30); this.release(hold.manip, false); }
      } else hold.stuckTime = 0;
    }
    this.updateHighlights(manips);
  }

  setHover(manip, cand) {
    const body = cand ? cand.body : null;
    if (body && body !== manip.hovered && manip.mode === 'controller') {
      // Subtle tick when a controller starts hovering something grabbable.
      manip.pulse(cand.distant ? 0.08 : 0.14, 12);
    }
    manip.hovered = body;
    manip.hoverDistant = !!(cand && cand.distant);
    if (cand && manip.hoverPoint) manip.hoverPoint.copy(cand.point);
  }

  updateHighlights(manips) {
    const lit = this._lit;
    lit.clear();
    for (const m of manips) {
      if (m.hovered && !m.held) lit.add(m.hovered);
      if (m.held) lit.add(m.held);
    }
    // Only touch materials of objects whose state changed or that are lit (gentle pulse).
    const pulse = 0.04 * Math.sin(this.time * 6);
    for (const body of lit) {
      this.setGlow(body, this.holds.has(body) ? 0.3 : 0.2 + pulse);
    }
    for (const body of this._wasLit) {
      if (!lit.has(body)) this.setGlow(body, 0);
    }
    const tmp = this._wasLit;
    this._wasLit = lit;
    this._lit = tmp;
  }

  setGlow(body, amount) {
    const mesh = this.meshOf(body);
    if (!mesh) return;
    let mats = body.userData._glowMats;
    if (!mats) {
      mats = [];
      mesh.traverse(o => {
        if (!o.isMesh || !o.material) return;
        const list = Array.isArray(o.material) ? o.material : [o.material];
        for (const mat of list) {
          if (!mat.emissive || mats.some(e => e.mat === mat)) continue;
          let base = mat.emissiveIntensity;
          if (mat.emissive.getHex() === 0x000000) { mat.emissive.copy(mat.color || mat.emissive); base = 0; }
          mats.push({ mat, extra: 0, black: base === 0 && mat.emissiveIntensity !== 0 });
          if (base === 0) mat.emissiveIntensity = 0;
        }
      });
      body.userData._glowMats = mats;
    }
    // Apply as a delta so levels can keep animating emissiveIntensity themselves.
    for (let i = 0; i < mats.length; i++) {
      const e = mats[i];
      e.mat.emissiveIntensity = Math.max(0, e.mat.emissiveIntensity + amount - e.extra);
      e.extra = amount;
    }
  }

  grab(manip, cand) {
    const body = cand.body;
    // Steal from another hand if needed
    const existing = this.holds.get(body);
    if (existing) this.release(existing.manip, false);

    if (manip.mode === 'mouse' && cand.distant && manip.setHoldDistance) {
      manip.setHoldDistance(cand.distance);
    }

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
      pullTime: PULL_TIME * THREE.MathUtils.clamp(0.8 + 0.2 * Math.sqrt(mass), 0.85, 1.6),
      targetPos: new THREE.Vector3(),
      targetQuat: new THREE.Quaternion(),
      stuckTime: 0,
      contacts: 0,
      blocked: false,
      lastBump: -1,
      prevSleep: body.allowSleep,
      // Weight feel parameters.
      maxAccel: THREE.MathUtils.clamp(MAX_GRAB_FORCE / mass, MIN_ACCEL, MAX_ACCEL),
      tau: THREE.MathUtils.clamp(0.006 * mass, 0, 0.045), // response time beyond one step
      maxSpeed: THREE.MathUtils.clamp(MAX_DRIVE_SPEED - 1.2 * mass, 6, MAX_DRIVE_SPEED),
      onCollide: null,
    };
    hold.onCollide = (e) => this.onHeldCollide(hold, e);
    body.addEventListener('collide', hold.onCollide);
    if (pullFromWorld) {
      // Fly to the hand: keep the orientation relative to the hand, centre near the grab point.
      _box.setFromObject(this.meshOf(body)).getSize(_size);
      hold.offsetPos.set(0, 0, -Math.min(0.12, Math.max(_size.x, _size.y, _size.z) * 0.35));
    } else if (manip.grabType === 'palm') {
      // Palm grab: pull the object slightly into the palm so it sits in the hand.
      const len = hold.offsetPos.length();
      if (len > 0.06) hold.offsetPos.multiplyScalar(0.06 / len + (1 - 0.06 / len) * 0.85);
    }
    body.allowSleep = false;
    body.wakeUp();
    this.holds.set(body, hold);
    manip.held = body;
    manip.pokeEnabled = false;
    manip.pulse(THREE.MathUtils.clamp(0.35 + 0.08 * mass, 0.35, 0.8), 30);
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
    this.holds.delete(body);
    manip.held = null;
    manip.pokeEnabled = true;
    if (hold) {
      body.allowSleep = hold.prevSleep;
      body.removeEventListener('collide', hold.onCollide);
    }
    if (throwIt && hold && !hold.blocked) {
      manip.getThrowVelocity ? manip.getThrowVelocity(_tv, _tw) : (_tv.copy(manip.velocity), _tw.copy(manip.angularVelocity));
      // Velocity of the object's centre = hand velocity + ω × r (r: hand → where the object is held).
      _v.copy(hold.targetPos).sub(manip.position);
      _tv.add(_v3.crossVectors(_tw, _v));
      // Heavier objects are harder to throw far; light ones get a tiny boost.
      const scale = THREE.MathUtils.clamp(1.08 - 0.05 * hold.mass, 0.75, 1.06);
      _tv.multiplyScalar(scale);
      // A heavy object lagging behind the hand keeps part of its own momentum.
      const own = THREE.MathUtils.clamp((hold.mass - 1) * 0.08, 0, 0.35);
      _tv.x = _tv.x * (1 - own) + body.velocity.x * own;
      _tv.y = _tv.y * (1 - own) + body.velocity.y * own;
      _tv.z = _tv.z * (1 - own) + body.velocity.z * own;
      if (_tv.length() > MAX_THROW_SPEED) _tv.setLength(MAX_THROW_SPEED);
      body.velocity.set(_tv.x, _tv.y, _tv.z);
      if (_tw.length() > MAX_THROW_SPIN) _tw.setLength(MAX_THROW_SPIN);
      body.angularVelocity.set(_tw.x, _tw.y, _tw.z);
    } else if (hold && hold.blocked) {
      // Released while pressed into something: just let it settle.
      body.velocity.scale(0.3, body.velocity);
      body.angularVelocity.scale(0.3, body.angularVelocity);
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
      hold.targetQuat.copy(hold.startQuat).slerp(tq, k);
    } else {
      hold.targetPos.copy(tp);
      hold.targetQuat.copy(tq);
    }
  }

  /** Count contacts of held bodies from the last physics step. */
  countContacts() {
    for (const hold of this.holds.values()) hold.contacts = 0;
    const contacts = this.physics.world.contacts;
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i];
      const a = this.holds.get(c.bi);
      if (a) a.contacts++;
      const b = this.holds.get(c.bj);
      if (b) b.contacts++;
    }
  }

  /** Runs before each physics substep. */
  drive(h) {
    if (!this.holds.size) return;
    this.countContacts();
    const g = this.physics.world.gravity;
    for (const hold of this.holds.values()) {
      const body = hold.body;
      // The target is the hand pose at the current frame time, which is where the
      // physics clock ends up after this frame's substeps.
      const tp = hold.targetPos;
      const ex = tp.x - body.position.x, ey = tp.y - body.position.y, ez = tp.z - body.position.z;
      const err = Math.hypot(ex, ey, ez);
      hold.blocked = hold.contacts > 0 && err > BLOCKED_ERROR && hold.pull >= 1;

      // Desired velocity: reach the target in max(h, tau), but never faster than
      // we could brake with the available acceleration (no overshoot).
      let maxSpeed = hold.blocked ? BLOCKED_SPEED : hold.maxSpeed;
      const tau = hold.blocked ? Math.max(hold.tau, 0.04) : hold.tau;
      let speed = err / Math.max(h, tau);
      const brake = Math.sqrt(2 * hold.maxAccel * err) + hold.maxAccel * h;
      if (speed > brake) speed = brake;
      if (speed > maxSpeed) speed = maxSpeed;
      let dvx = 0, dvy = 0, dvz = 0;
      if (err > 1e-6) { const s = speed / err; dvx = ex * s; dvy = ey * s; dvz = ez * s; }
      // Accelerate toward it with a force limit (weight).
      dvx -= body.velocity.x; dvy -= body.velocity.y; dvz -= body.velocity.z;
      const dv = Math.hypot(dvx, dvy, dvz);
      const maxDv = hold.maxAccel * h;
      if (dv > maxDv) { const s = maxDv / dv; dvx *= s; dvy *= s; dvz *= s; }
      body.velocity.set(body.velocity.x + dvx, body.velocity.y + dvy, body.velocity.z + dvz);
      // Cancel gravity for the held body (gravity force is added inside step()).
      body.force.x -= body.mass * g.x;
      body.force.y -= body.mass * g.y;
      body.force.z -= body.mass * g.z;

      // Angular velocity toward target orientation
      const cq = _q2.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w).invert();
      const dq = _q.copy(hold.targetQuat).multiply(cq);
      if (dq.w < 0) { dq.x = -dq.x; dq.y = -dq.y; dq.z = -dq.z; dq.w = -dq.w; }
      const angle = 2 * Math.acos(Math.min(1, dq.w));
      const s = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
      if (s > 1e-5) {
        let w = angle / Math.max(h, tau);
        const maxSpin = hold.blocked ? BLOCKED_SPIN : MAX_DRIVE_SPIN;
        if (w > maxSpin) w = maxSpin;
        const wx = (dq.x / s) * w, wy = (dq.y / s) * w, wz = (dq.z / s) * w;
        // Heavy objects also turn with limited angular acceleration.
        const k = hold.mass > 1.5 ? Math.min(1, 1.5 / hold.mass + 0.25) : 1;
        body.angularVelocity.set(
          body.angularVelocity.x + (wx - body.angularVelocity.x) * k,
          body.angularVelocity.y + (wy - body.angularVelocity.y) * k,
          body.angularVelocity.z + (wz - body.angularVelocity.z) * k,
        );
      } else body.angularVelocity.set(0, 0, 0);
      body.wakeUp();
    }
  }

  isHeld(body) { return this.holds.has(body); }
}

/**
 * Small kinematic spheres at fingertips / controller tips so players can push
 * things and press buttons physically.
 */
export class PokeSystem {
  constructor(physics) {
    this.physics = physics;
    this.bodies = new Map(); // manip -> body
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
        collisionFilterGroup: GROUP.POKE,
        collisionFilterMask: GROUP.DYNAMIC,
        allowSleep: false, // a sleeping kinematic body would stop following the finger
      });
      body.position.set(0, -10, 0);
      body.collisionResponse = false;
      body.userData = { poke: true };
      this.physics.add(body);
      this.bodies.set(m, body);
    }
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

  drive(h) {
    for (const [m, body] of this.bodies) {
      // Off while reaching for a grabbable (the tip would shove it away before the grab closes).
      const reaching = (m.hovered && !m.hoverDistant) || (m.mode === 'hand' && (m.grab || (m.pinch || 0) > 0.5));
      const on = m.active && m.tracked !== false && m.pokeEnabled && !m.held && m.mode !== 'mouse' && !reaching;
      if (!on) {
        body.collisionResponse = false;
        body.velocity.set(0, 0, 0);
        body.position.set(0, -10, 0);
        continue;
      }
      body.wakeUp();
      const t = m.tip;
      const dx = t.x - body.position.x, dy = t.y - body.position.y, dz = t.z - body.position.z;
      if (!body.collisionResponse || dx * dx + dy * dy + dz * dz > 0.25 * 0.25) {
        // Teleport when (re)activated or after a tracking jump.
        body.position.set(t.x, t.y, t.z);
        body.previousPosition.set(t.x, t.y, t.z);
        body.velocity.set(0, 0, 0);
        body.collisionResponse = true;
      } else {
        let vx = dx / h, vy = dy / h, vz = dz / h;
        const sp = Math.hypot(vx, vy, vz);
        if (sp > 6) { const s = 6 / sp; vx *= s; vy *= s; vz *= s; }
        body.velocity.set(vx, vy, vz);
      }
    }
  }
}

function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
export { FIXED_DT };

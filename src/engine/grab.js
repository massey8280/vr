import * as THREE from 'three';
import { CANNON, FIXED_DT, GROUP } from './physics.js';

const NEAR_GRAB_DISTANCE = 0.045; // metres from object surface
const RAY_GRAB_DISTANCE = 4.0;
const PULL_TIME = 0.22; // seconds for a distance-grabbed object to fly to the hand
const MAX_DRIVE_SPEED = 14;
const MAX_DRIVE_SPIN = 40;
const MAX_THROW_SPEED = 12;
const BREAK_DISTANCE = 0.6; // auto release if the object is stuck this far from the hand

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _box = new THREE.Box3();

/**
 * Lets manipulators pick up dynamic bodies. Held bodies stay dynamic and are
 * driven with velocities so they still collide with the world (they cannot be
 * pushed through walls) and are thrown with the hand's velocity on release.
 */
export class GrabSystem {
  constructor(physics, scene) {
    this.physics = physics;
    this.scene = scene;
    this.grabbables = new Set(); // bodies
    this.holds = new Map(); // body -> hold
    this.listeners = { grab: [], release: [] };
    this.raycaster = new THREE.Raycaster();
    this.time = 0;
    this.enabled = true;

    this.physics.onPreStep(dt => this.drive(dt));

    // Hover ring shown under near-hovered objects
    this.hoverMarkers = new Map();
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
    this.holds.delete(hold.body);
  }

  remove(body) {
    this.grabbables.delete(body);
    const hold = this.holds.get(body);
    if (hold) this.dropHold(hold);
  }

  clear() {
    for (const hold of [...this.holds.values()]) this.dropHold(hold);
    this.holds.clear();
    this.grabbables.clear();
  }

  meshOf(body) { return body.userData && body.userData.mesh; }

  /** Find the best grab candidate for a manipulator. */
  findCandidate(manip) {
    let best = null;
    let bestDist = Infinity;
    if (manip.mode !== 'mouse') {
      for (const body of this.grabbables) {
        const mesh = this.meshOf(body);
        if (!mesh || !mesh.visible) continue;
        const hold = this.holds.get(body);
        if (hold && hold.manip === manip) continue;
        _box.setFromObject(mesh);
        const d = _box.distanceToPoint(manip.position);
        if (d < NEAR_GRAB_DISTANCE && d < bestDist) {
          bestDist = d;
          best = { body, distant: false, distance: d };
        }
      }
      if (best) return best;
    }
    if (!manip.rayValid) return null;
    const meshes = [];
    for (const body of this.grabbables) {
      const mesh = this.meshOf(body);
      if (mesh && mesh.visible) meshes.push(mesh);
    }
    if (!meshes.length) return null;
    this.raycaster.set(manip.rayOrigin, manip.rayDirection);
    this.raycaster.far = RAY_GRAB_DISTANCE;
    // Also consider occluders (static scene geometry) so we can't grab through walls.
    const hits = this.raycaster.intersectObjects(meshes, true);
    if (!hits.length) return null;
    const hit = hits[0];
    let obj = hit.object;
    while (obj && !obj.userData.body) obj = obj.parent;
    if (!obj) return null;
    const body = obj.userData.body;
    if (this.occluded(manip, hit.distance)) return null;
    return { body, distant: true, distance: hit.distance, point: hit.point };
  }

  occluded(manip, distance) {
    const occluders = this.scene.userData.occluders || [];
    if (!occluders.length) return false;
    this.raycaster.set(manip.rayOrigin, manip.rayDirection);
    this.raycaster.far = distance - 0.02;
    return this.raycaster.intersectObjects(occluders, false).length > 0;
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
      this.setHover(manip, cand ? cand.body : null);
      if (manip.grabStarted && cand) this.grab(manip, cand);
    }
    // Update pull animation & break checks
    for (const [body, hold] of this.holds) {
      if (hold.pull < 1) hold.pull = Math.min(1, hold.pull + dt / PULL_TIME);
      this.computeTarget(hold);
      const dist = _v.set(body.position.x, body.position.y, body.position.z).distanceTo(hold.targetPos);
      if (hold.pull >= 1 && dist > BREAK_DISTANCE) {
        hold.stuckTime += dt;
        if (hold.stuckTime > 0.35) this.release(hold.manip, false);
      } else hold.stuckTime = 0;
    }
    this.updateHighlights(manips);
  }

  setHover(manip, body) {
    manip.hovered = body;
  }

  updateHighlights(manips) {
    const lit = new Set();
    for (const m of manips) {
      if (m.hovered && !m.held) lit.add(m.hovered);
      if (m.held) lit.add(m.held);
    }
    for (const body of this.grabbables) {
      const mesh = this.meshOf(body);
      if (!mesh) continue;
      const want = lit.has(body) ? (this.holds.has(body) ? 0.35 : 0.22) : 0;
      mesh.traverse(o => {
        if (!o.isMesh || !o.material || !o.material.emissive) return;
        if (o.userData.baseEmissive === undefined) o.userData.baseEmissive = o.material.emissiveIntensity;
        if (!o.userData.highlightReady) {
          o.userData.highlightReady = true;
          if (o.material.emissive.getHex() === 0x000000) {
            o.material.emissive.copy(o.material.color);
            o.userData.baseEmissive = 0;
          }
        }
        o.material.emissiveIntensity = o.userData.baseEmissive + want;
      });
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

    const invQ = manip.quaternion.clone().invert();
    const bodyPos = new THREE.Vector3(body.position.x, body.position.y, body.position.z);
    const bodyQuat = new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
    const offsetPos = bodyPos.clone().sub(manip.position).applyQuaternion(invQ);
    const offsetQuat = invQ.clone().multiply(bodyQuat);

    const pullFromWorld = cand.distant && manip.mode !== 'mouse';
    const hold = {
      body,
      manip,
      offsetPos,
      offsetQuat,
      startPos: bodyPos,
      startQuat: bodyQuat,
      pull: pullFromWorld ? 0 : 1,
      targetPos: new THREE.Vector3(),
      targetQuat: new THREE.Quaternion(),
      stuckTime: 0,
      prevSleep: body.allowSleep,
    };
    if (pullFromWorld) {
      // Fly to the hand: keep the orientation relative to the hand, centre at the grab point.
      hold.offsetPos.set(0, 0, 0);
      const size = new THREE.Box3().setFromObject(this.meshOf(body)).getSize(new THREE.Vector3());
      hold.offsetPos.set(0, 0, -Math.min(0.12, Math.max(size.x, size.y, size.z) * 0.35));
    }
    body.allowSleep = false;
    body.wakeUp();
    this.holds.set(body, hold);
    manip.held = body;
    manip.pokeEnabled = false;
    manip.pulse(0.6, 35);
    this.emit('grab', body, manip);
  }

  release(manip, throwIt) {
    const body = manip.held;
    if (!body) return;
    const hold = this.holds.get(body);
    this.holds.delete(body);
    manip.held = null;
    manip.pokeEnabled = true;
    if (hold) body.allowSleep = hold.prevSleep;
    if (throwIt) {
      // Velocity of the object's centre = hand velocity + ω × r (r: hand → centre).
      const r = new THREE.Vector3(body.position.x, body.position.y, body.position.z).sub(manip.position);
      const v = manip.velocity.clone().add(new THREE.Vector3().crossVectors(manip.angularVelocity, r));
      if (v.length() > MAX_THROW_SPEED) v.setLength(MAX_THROW_SPEED);
      // Blend the physically-tracked velocity with the hand's smoothed velocity.
      body.velocity.set(
        body.velocity.x * 0.3 + v.x * 0.7,
        body.velocity.y * 0.3 + v.y * 0.7,
        body.velocity.z * 0.3 + v.z * 0.7,
      );
      const w = manip.angularVelocity.clone();
      if (w.length() > 30) w.setLength(30);
      body.angularVelocity.set(w.x, w.y, w.z);
    }
    manip.pulse(0.25, 20);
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

  /** Runs before each physics substep. */
  drive(h) {
    const g = this.physics.world.gravity;
    for (const hold of this.holds.values()) {
      const body = hold.body;
      const tp = hold.targetPos;
      let vx = (tp.x - body.position.x) / h;
      let vy = (tp.y - body.position.y) / h;
      let vz = (tp.z - body.position.z) / h;
      const sp = Math.hypot(vx, vy, vz);
      if (sp > MAX_DRIVE_SPEED) { const s = MAX_DRIVE_SPEED / sp; vx *= s; vy *= s; vz *= s; }
      body.velocity.set(vx, vy, vz);
      // Cancel gravity for the held body (gravity force is added inside step()).
      body.force.x -= body.mass * g.x;
      body.force.y -= body.mass * g.y;
      body.force.z -= body.mass * g.z;

      // Angular velocity toward target orientation
      const cq = new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
      const dq = hold.targetQuat.clone().multiply(cq.invert());
      if (dq.w < 0) { dq.x = -dq.x; dq.y = -dq.y; dq.z = -dq.z; dq.w = -dq.w; }
      const angle = 2 * Math.acos(Math.min(1, dq.w));
      const s = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
      if (s > 1e-5) {
        let w = angle / h;
        if (w > MAX_DRIVE_SPIN) w = MAX_DRIVE_SPIN;
        body.angularVelocity.set((dq.x / s) * w, (dq.y / s) * w, (dq.z / s) * w);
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
      const on = m.active && m.tracked !== false && m.pokeEnabled && !m.held && m.mode !== 'mouse';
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

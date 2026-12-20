import * as CANNON from 'cannon-es';
import * as THREE from 'three';

export const FIXED_DT = 1 / 90;
const MAX_SUBSTEPS = 4;
// A body that moves further than this in one fixed step was teleported (respawn,
// level code, test tools): show it at its new place instead of blending.
const TELEPORT_DIST_SQ = 0.35 * 0.35;
// Motion (metres / quaternion components) since the last shadow-map render that
// makes the shadows stale. The shadow map has ~4 mm texels (4 m / 1024), so 1 mm
// (or ~0.1 degrees) is invisible and keeps resting-but-jittering bodies from
// re-rendering it every frame.
const SHADOW_EPS = 1e-3;
const SLEEPING = CANNON.Body.SLEEPING;

// Collision groups
export const GROUP = {
  STATIC: 1,
  DYNAMIC: 2,
  POKE: 4,
  SENSOR: 8,
};

/**
 * Thin wrapper around a cannon-es world with a fixed time step, mesh syncing
 * and hooks that run before every substep (used to drive held objects).
 *
 * Rendering is decoupled from the 90 Hz simulation: every link keeps the
 * transform of the previous step, and meshes are drawn interpolated between the
 * previous and the current step with the accumulator's leftover fraction, so
 * motion is smooth at 72, 90 or 120 Hz display rates (at the cost of at most one
 * physics step, 11 ms, of visual latency).
 *
 * It also tracks whether anything that is linked to a mesh moved since the shadow
 * map was last rendered (see consumeShadowUpdate()).
 */
export class Physics {
  constructor() {
    const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.allowSleep = true;
    world.solver.iterations = 14;
    world.solver.tolerance = 1e-4;

    this.material = new CANNON.Material('default');
    this.slippery = new CANNON.Material('slippery');
    world.defaultContactMaterial.friction = 0.5;
    world.defaultContactMaterial.restitution = 0.08;
    world.defaultContactMaterial.contactEquationStiffness = 1e7;
    world.defaultContactMaterial.contactEquationRelaxation = 3;
    world.addContactMaterial(new CANNON.ContactMaterial(this.slippery, this.material, { friction: 0.02, restitution: 0.05 }));
    world.addContactMaterial(new CANNON.ContactMaterial(this.slippery, this.slippery, { friction: 0.02, restitution: 0.05 }));

    this.world = world;
    /** Array of links ({ body, mesh, ...interpolation state }). Kept as an array: iterated every frame. */
    this.links = [];
    this.preStepHooks = new Set();
    this.accumulator = 0;
    this.time = 0;
    /** Render interpolation on/off (off = meshes show the latest step). */
    this.interpolate = true;
    /** Interpolation fraction used for the last sync, in [0, 1]. */
    this.alpha = 1;
    /** Steps run by the last update() and time spent in them (ms), for the perf overlay. */
    this.lastSteps = 0;
    this.lastStepMs = 0;
    this.shadowsDirty = true;
  }

  /** Register a body (and optional mesh that follows it). */
  add(body, mesh = null) {
    // Bodies are usually positioned after construction; cannon computes the AABB
    // in the constructor (at the origin) and never refreshes it for static bodies,
    // which makes the SAP broadphase silently drop real contact pairs.
    body.aabbNeedsUpdate = true;
    body.updateAABB();
    this.world.addBody(body);
    if (mesh) {
      const link = {
        body, mesh,
        // previous step
        px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1,
        // transform at the last shadow-map render
        sx: NaN, sy: 0, sz: 0, sqx: 0, sqy: 0, sqz: 0, sqw: 1,
        // excluded from interpolation (set via setInterpolated)
        noInterp: false,
        // a lone sphere's spin doesn't change its shadow
        roundShadow: body.shapes.length === 1 && body.shapes[0].type === CANNON.Shape.types.SPHERE,
      };
      body.userData = body.userData || {};
      body.userData.link = link;
      body.userData.mesh = mesh;
      mesh.userData.body = body;
      this.links.push(link);
      this.syncLink(link);
    }
    this.shadowsDirty = true;
    return body;
  }

  remove(body) {
    if (!body) return;
    this.world.removeBody(body);
    const link = body.userData && body.userData.link;
    if (link) {
      const i = this.links.indexOf(link);
      if (i >= 0) this.links.splice(i, 1);
    }
    this.shadowsDirty = true;
  }

  onPreStep(fn) {
    this.preStepHooks.add(fn);
    return () => this.preStepHooks.delete(fn);
  }

  /** Copy the body's current transform to its mesh (no interpolation) and forget the previous step. */
  syncLink(link) {
    const { body, mesh } = link;
    const p = body.position, q = body.quaternion;
    link.px = p.x; link.py = p.y; link.pz = p.z;
    link.qx = q.x; link.qy = q.y; link.qz = q.z; link.qw = q.w;
    mesh.position.set(p.x, p.y, p.z);
    mesh.quaternion.set(q.x, q.y, q.z, q.w);
  }

  /**
   * Show a body at its current transform right away (call after teleporting it
   * between frames, e.g. respawn), so it doesn't blend from the old place.
   */
  snap(body) {
    const link = body && body.userData && body.userData.link;
    if (link) this.syncLink(link);
    this.shadowsDirty = true;
  }

  /** Opt a body out of (or back into) render interpolation. */
  setInterpolated(body, on) {
    const link = body && body.userData && body.userData.link;
    if (link) link.noInterp = !on;
  }

  /** Advance by a frame delta using a fixed-step accumulator. Returns substeps run. */
  update(frameDt) {
    this.accumulator += Math.min(frameDt, 0.1);
    let steps = 0;
    const t0 = performance.now();
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.stepOnce();
      this.accumulator -= FIXED_DT;
      steps++;
    }
    // Too far behind: drop time instead of spiralling.
    if (this.accumulator >= FIXED_DT) this.accumulator = 0;
    this.lastSteps = steps;
    this.lastStepMs = performance.now() - t0;
    this.alpha = this.interpolate ? this.accumulator / FIXED_DT : 1;
    this.syncInterpolated(this.alpha);
    return steps;
  }

  /** One fixed physics step (also used by the headless test harness). */
  stepOnce() {
    for (const hook of this.preStepHooks) hook(FIXED_DT);
    // Remember where everything was, for render interpolation.
    const links = this.links;
    for (let i = 0; i < links.length; i++) {
      const l = links[i], p = l.body.position, q = l.body.quaternion;
      l.px = p.x; l.py = p.y; l.pz = p.z;
      l.qx = q.x; l.qy = q.y; l.qz = q.z; l.qw = q.w;
    }
    this.world.step(FIXED_DT);
    this.time += FIXED_DT;
  }

  /** Place every mesh between the previous and the current step. */
  syncInterpolated(alpha) {
    const links = this.links;
    let dirty = false;
    for (let i = 0; i < links.length; i++) {
      const l = links[i];
      const b = l.body, p = b.position, q = b.quaternion;
      let x = p.x, y = p.y, z = p.z, qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      if (alpha < 1 && !l.noInterp && b.sleepState !== SLEEPING) {
        const dx = x - l.px, dy = y - l.py, dz = z - l.pz;
        if (dx * dx + dy * dy + dz * dz < TELEPORT_DIST_SQ) {
          const a = alpha, ia = 1 - alpha;
          x = l.px * ia + x * a; y = l.py * ia + y * a; z = l.pz * ia + z * a;
          // nlerp along the shorter arc
          const s = (l.qx * qx + l.qy * qy + l.qz * qz + l.qw * qw) < 0 ? -a : a;
          qx = l.qx * ia + qx * s; qy = l.qy * ia + qy * s; qz = l.qz * ia + qz * s; qw = l.qw * ia + qw * s;
          const len = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) || 1;
          qx /= len; qy /= len; qz /= len; qw /= len;
        } else {
          l.px = x; l.py = y; l.pz = z; l.qx = qx; l.qy = qy; l.qz = qz; l.qw = qw;
        }
      }
      const mp = l.mesh.position, mq = l.mesh.quaternion;
      if (mp.x !== x || mp.y !== y || mp.z !== z) mp.set(x, y, z);
      // Quaternion.set() also updates the Euler rotation: skip it when unchanged.
      if (mq.x !== qx || mq.y !== qy || mq.z !== qz || mq.w !== qw) mq.set(qx, qy, qz, qw);
      if (!dirty && (Math.abs(x - l.sx) > SHADOW_EPS || Math.abs(y - l.sy) > SHADOW_EPS || Math.abs(z - l.sz) > SHADOW_EPS || l.sx !== l.sx ||
        (!l.roundShadow && (Math.abs(qx - l.sqx) > SHADOW_EPS || Math.abs(qy - l.sqy) > SHADOW_EPS || Math.abs(qz - l.sqz) > SHADOW_EPS || Math.abs(qw - l.sqw) > SHADOW_EPS)))) {
        dirty = true;
      }
    }
    if (dirty) this.shadowsDirty = true;
  }

  /** Meshes show the latest step (used by the headless harness and after teleports). */
  syncAll() {
    for (let i = 0; i < this.links.length; i++) this.syncLink(this.links[i]);
    this.shadowsDirty = true;
  }

  /** Ask for the shadow map to be re-rendered (for things that move outside the physics links). */
  requestShadowUpdate() { this.shadowsDirty = true; }

  /**
   * True if the shadow map should be re-rendered this frame (something moved,
   * was added/removed, or an update was requested). Resets the flag and records
   * the current mesh transforms as the shadowed state.
   */
  consumeShadowUpdate() {
    if (!this.shadowsDirty) return false;
    this.shadowsDirty = false;
    const links = this.links;
    for (let i = 0; i < links.length; i++) {
      const l = links[i], mp = l.mesh.position, mq = l.mesh.quaternion;
      l.sx = mp.x; l.sy = mp.y; l.sz = mp.z;
      l.sqx = mq.x; l.sqy = mq.y; l.sqz = mq.z; l.sqw = mq.w;
    }
    return true;
  }

  clear() {
    for (const body of [...this.world.bodies]) this.world.removeBody(body);
    for (const c of [...this.world.constraints]) this.world.removeConstraint(c);
    this.links.length = 0;
    this.accumulator = 0;
    this.shadowsDirty = true;
  }
}

export const tmpVec = new THREE.Vector3();
export function v3(x, y, z) { return new CANNON.Vec3(x, y, z); }
export function toCannonVec(v) { return new CANNON.Vec3(v.x, v.y, v.z); }
export function toCannonQuat(q) { return new CANNON.Quaternion(q.x, q.y, q.z, q.w); }
export { CANNON };

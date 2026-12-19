import * as CANNON from 'cannon-es';
import * as THREE from 'three';

export const FIXED_DT = 1 / 90;
const MAX_SUBSTEPS = 4;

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
    this.links = new Set(); // { body, mesh }
    this.preStepHooks = new Set();
    this.accumulator = 0;
    this.time = 0;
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
      const link = { body, mesh };
      body.userData = body.userData || {};
      body.userData.link = link;
      body.userData.mesh = mesh;
      mesh.userData.body = body;
      this.links.add(link);
      this.syncLink(link);
    }
    return body;
  }

  remove(body) {
    if (!body) return;
    this.world.removeBody(body);
    const link = body.userData && body.userData.link;
    if (link) this.links.delete(link);
  }

  onPreStep(fn) {
    this.preStepHooks.add(fn);
    return () => this.preStepHooks.delete(fn);
  }

  syncLink(link) {
    const { body, mesh } = link;
    mesh.position.set(body.position.x, body.position.y, body.position.z);
    mesh.quaternion.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
  }

  /** Advance by a frame delta using a fixed-step accumulator. Returns substeps run. */
  update(frameDt) {
    this.accumulator += Math.min(frameDt, 0.1);
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.stepOnce();
      this.accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS) this.accumulator = 0; // drop time instead of spiralling
    for (const link of this.links) this.syncLink(link);
    return steps;
  }

  /** One fixed physics step (also used by the headless test harness). */
  stepOnce() {
    for (const hook of this.preStepHooks) hook(FIXED_DT);
    this.world.step(FIXED_DT);
    this.time += FIXED_DT;
  }

  syncAll() {
    for (const link of this.links) this.syncLink(link);
  }

  clear() {
    for (const body of [...this.world.bodies]) this.world.removeBody(body);
    for (const c of [...this.world.constraints]) this.world.removeConstraint(c);
    this.links.clear();
    this.accumulator = 0;
  }
}

export const tmpVec = new THREE.Vector3();
export function v3(x, y, z) { return new CANNON.Vec3(x, y, z); }
export function toCannonVec(v) { return new CANNON.Vec3(v.x, v.y, v.z); }
export function toCannonQuat(q) { return new CANNON.Quaternion(q.x, q.y, q.z, q.w); }
export { CANNON };

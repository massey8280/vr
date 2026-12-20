// Physics mechanisms for levels and the sandbox: spring pads, magnets, fans,
// conveyor belts, gravity zones, ropes / pendulums, portals, levers, dominoes
// and gates.
//
// Every function takes the level's Props instance first and registers its
// per-frame logic with props.every() and its per-physics-step logic with
// props.preStep(), so everything is torn down with the level (props.clear()).
// Bodies and constraints go through props.addBody / props.constraints for the
// same reason.
//
// Mechanisms that can be switched return an object with `on`, `setOn(bool)` and
// `toggle()`. Their `signal` option accepts anything with an on/off state: a
// lever, a toggle button, a pressure plate (`active`), another mechanism, or a
// function returning a boolean. The mechanism then follows that signal every
// frame.
//
// Hot paths (pre-step hooks, per-frame updates) use module-level scratch
// objects and never allocate.
import * as THREE from 'three';
import { CANNON, GROUP } from '../engine/physics.js';
import { COLORS } from './props.js';

const STATIC_FILTER = { collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC };

// ---------- Scratch objects (never escape a function call) ----------
const _a = new CANNON.Vec3();
const _b = new CANNON.Vec3();
const _c = new CANNON.Vec3();
const _q = new CANNON.Quaternion();
const _q2 = new CANNON.Quaternion();
const _m4 = new THREE.Matrix4();
const _tv = new THREE.Vector3();
const _tv2 = new THREE.Vector3();
const _tq = new THREE.Quaternion();
const _ts = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// ---------- Small helpers ----------

function vec(p, fallback = [0, 0, 0]) {
  p = p || fallback;
  if (Array.isArray(p)) return new THREE.Vector3(p[0] || 0, p[1] || 0, p[2] || 0);
  return new THREE.Vector3(p.x, p.y, p.z);
}

function quat(rot) {
  if (!rot) return new THREE.Quaternion();
  if (rot.isQuaternion) return rot.clone();
  if (typeof rot === 'number') return new THREE.Quaternion().setFromAxisAngle(UP, rot);
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0] || 0, rot[1] || 0, rot[2] || 0));
}

const cvec = (v) => new CANNON.Vec3(v.x, v.y, v.z);
const cquat = (q) => new CANNON.Quaternion(q.x, q.y, q.z, q.w);

/** Read an on/off state from a lever, button, plate, mechanism or function. */
export function readSignal(s) {
  if (s == null) return false;
  if (typeof s === 'function') return !!s();
  if (typeof s === 'boolean') return s;
  if ('on' in s) return !!s.on;
  if ('active' in s) return !!s.active;
  if ('open' in s) return !!s.open;
  return false;
}

/** Play a sound effect if the audio system has it. */
function sfx(props, name, arg) {
  const s = props.sfx;
  if (s && typeof s[name] === 'function') s[name](arg);
}

/**
 * Adds `on`, `setOn(v)` and `toggle()` to obj. apply(on) runs on every change
 * (and once now). With a signal, the state follows it every frame.
 */
function switchable(props, obj, initial, signal, apply) {
  let on = !!initial;
  Object.defineProperty(obj, 'on', { get: () => on, enumerable: true });
  obj.setOn = (v) => {
    v = !!v;
    if (v !== on) { on = v; if (apply) apply(on); }
    return obj;
  };
  obj.toggle = () => obj.setOn(!on);
  if (apply) apply(on, true);
  if (signal) props.every(() => obj.setOn(readSignal(signal)));
  return obj;
}

/**
 * Shared contact materials, registered once per physics world.
 * cannon-es clamps friction impulses per step (μ·m·g each step), so even small
 * friction acts like glue at low speed: the conveyor belt and domino-domino
 * contacts get zero friction and the mechanisms supply their own drive instead.
 */
function materials(physics) {
  const w = physics.world;
  if (!w.userData) w.userData = {};
  let m = w.userData.mechanisms;
  if (!m) {
    m = { belt: new CANNON.Material('mech-belt'), domino: new CANNON.Material('mech-domino'), known: new Set() };
    w.addContactMaterial(new CANNON.ContactMaterial(m.domino, m.domino, { friction: 0, restitution: 0.1 }));
    w.userData.mechanisms = m;
  }
  // The belt slides frictionlessly against every material in use so far.
  const mats = new Set([physics.material, physics.slippery, m.domino]);
  if (physics.bouncy) mats.add(physics.bouncy);
  for (const cm of w.contactmaterials) for (const x of cm.materials) mats.add(x);
  for (const x of mats) {
    if (x === m.belt || m.known.has(x)) continue;
    m.known.add(x);
    w.addContactMaterial(new CANNON.ContactMaterial(m.belt, x, { friction: 0, restitution: 0.05 }));
  }
  return m;
}

/** Static collider box (local frame of a mechanism) with an optional visual. */
function staticBox(props, { center, quaternion, size, material = null }) {
  const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(size[0] / 2, size[1] / 2, size[2] / 2)), material: material || props.physics.material, ...STATIC_FILTER });
  body.position.set(center.x, center.y, center.z);
  body.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
  props.addBody(body, null);
  return body;
}

/**
 * Merge [geometry, matrix] pairs into one non-indexed geometry (one draw call).
 * Keeps position, normal and uv (if all have it). Input geometries are disposed.
 */
export function mergeGeometries(parts) {
  const geos = parts.map(([g, m]) => {
    const n = g.index ? g.toNonIndexed() : g.clone();
    if (m) n.applyMatrix4(m);
    if (n !== g) g.dispose();
    return n;
  });
  const hasUv = geos.every(g => g.attributes.uv);
  let count = 0;
  for (const g of geos) count += g.attributes.position.count;
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = hasUv ? new Float32Array(count * 2) : null;
  let o = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    if (uv) uv.set(g.attributes.uv.array, o * 2);
    o += g.attributes.position.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (uv) out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}

const mat4 = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));

function stdMat(color, { emissive = 0, roughness = 0.5, metalness = 0.15, flat = true } = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, flatShading: flat, emissive: new THREE.Color(color), emissiveIntensity: emissive });
}

function glowMat(color, opacity = 0.6) {
  return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
}

/** Body-in-local-frame test: writes the local position of p into out. */
function toLocal(p, origin, invQ, out) {
  p.vsub(origin, out);
  invQ.vmult(out, out);
  return out;
}

// =====================================================================
// Spring pad
// =====================================================================

/**
 * Trampoline / bounce pad. Objects that land on (or rest on) the pad are
 * launched along the pad's normal.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.pos  Centre of the pad's bottom face (e.g. on the table top).
 * @param {number[]|number} [opts.rot]  Euler [x,y,z] or a yaw angle; tilt it to launch at an angle.
 * @param {number[]} [opts.size=[0.2,0.2]]  Pad top [width(x), depth(z)] in metres.
 * @param {number} [opts.speed=4]  Launch speed along the normal in m/s (≈ v²/2g metres of rise).
 * @param {number} [opts.impulse]  If set, launch with this impulse (N·s) instead: v = impulse / mass,
 *   so heavy objects fly lower. Capped at 12 m/s.
 * @param {number} [opts.cooldown=0.35]  Seconds before the spring re-arms.
 * @param {number} [opts.color]  Accent colour.
 * @param {boolean} [opts.on=true]
 * @param {*} [opts.signal]  Lever / button / plate / function controlling on.
 * @param {string|null} [opts.label='Molla']  Label text on the front, or null.
 * @param {(entry)=>boolean} [opts.filter]  Which objects can be launched.
 * @returns {{on:boolean,setOn:Function,toggle:Function,speed:number,impulse:number|null,launches:number,top:number,body:CANNON.Body,group:THREE.Group}}
 */
export function springPad(props, { pos, rot = null, size = [0.2, 0.2], speed = 4, impulse = null, cooldown = 0.35, color = COLORS.green, on = true, signal = null, label = 'Molla', filter = null } = {}) {
  const [w, d] = size;
  const H = 0.06; // pad top height above pos (collider is a 6 cm thick block)
  const p = vec(pos), q = quat(rot);
  const group = new THREE.Group();
  group.position.copy(p);
  group.quaternion.copy(q);
  props.group.add(group);

  const housing = new THREE.Mesh(mergeGeometries([
    [new THREE.BoxGeometry(w + 0.03, 0.025, d + 0.03), mat4(0, 0.0125, 0)],
    // corner posts
    ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz]) => [new THREE.BoxGeometry(0.02, H - 0.012, 0.02), mat4(sx * (w / 2 + 0.005), (H - 0.012) / 2, sz * (d / 2 + 0.005))]),
  ]), stdMat(0x2b303a, { roughness: 0.6 }));
  housing.castShadow = housing.receiveShadow = true;
  // Springs: three stacked low-poly rings, scaled together when the pad fires.
  const coilMat = stdMat(COLORS.metal, { metalness: 0.6, roughness: 0.35 });
  const coils = new THREE.Mesh(mergeGeometries([0, 1, 2].map(i => [new THREE.TorusGeometry(Math.min(w, d) * 0.3, 0.006, 4, 10), mat4(0, 0.012 + i * 0.008, 0, Math.PI / 2)])), coilMat);
  coils.position.y = 0.025;
  const topMat = stdMat(color, { emissive: 0.35, roughness: 0.4 });
  const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.014, d), topMat);
  top.position.y = H - 0.007;
  top.castShadow = top.receiveShadow = true;
  group.add(housing, coils, top);
  if (label) {
    const l = props.label(label, { pos: [0, 0, 0], width: Math.min(0.14, w * 0.7), height: 0.03 });
    l.position.set(0, H + 0.001, d / 2 - 0.022);
    l.rotation.set(-Math.PI / 2, 0, 0);
    group.add(l);
  }

  const center = new THREE.Vector3(0, H / 2, 0).applyQuaternion(q).add(p);
  const body = staticBox(props, { center, quaternion: q, size: [w, H, d] });

  const origin = cvec(p), invQ = cquat(q.clone().invert());
  const normal = cvec(new THREE.Vector3(0, 1, 0).applyQuaternion(q));
  let ready = 0; // seconds until re-armed
  let kick = 0;  // visual squash/extend 0..1

  const pad = { speed, impulse, launches: 0, top: p.y + H * normal.y, body, group };
  switchable(props, pad, on, signal, (v) => { topMat.emissiveIntensity = v ? 0.35 : 0.04; });

  props.preStep((h) => {
    if (ready > 0) { ready -= h; return; }
    if (!pad.on) return;
    let fired = false;
    for (const e of props.dynamics) {
      if (e.body.type !== CANNON.Body.DYNAMIC) continue; // forces only act on dynamic bodies
      const b = e.body;
      if (props.grab.isHeld(b) || (filter && !filter(e))) continue;
      const l = toLocal(b.position, origin, invQ, _a);
      if (Math.abs(l.x) > w / 2 + 0.01 || Math.abs(l.z) > d / 2 + 0.01) continue;
      if (l.y < H || l.y > H + b.boundingRadius + 0.025) continue;
      const v = b.velocity;
      const vn = v.dot(normal);
      if (vn > 0.3) continue; // already leaving
      let s = pad.impulse != null ? pad.impulse / b.mass : pad.speed;
      if (s > 12) s = 12;
      v.x += normal.x * (s - vn); v.y += normal.y * (s - vn); v.z += normal.z * (s - vn);
      b.wakeUp();
      fired = true;
    }
    if (fired) { pad.launches++; ready = cooldown; kick = 1; sfx(props, 'tone', { freq: 220, to: 660, dur: 0.15, vol: 0.18, type: 'triangle' }); }
  });

  props.every((dt) => {
    if (kick <= 0) return;
    kick = Math.max(0, kick - dt * 4);
    const k = Math.sin(kick * Math.PI);
    top.position.y = H - 0.007 + 0.025 * k;
    coils.scale.y = 1 + 2.5 * k;
    topMat.emissiveIntensity = pad.on ? 0.35 + 0.8 * kick : 0.04;
  });
  return pad;
}

// =====================================================================
// Magnet
// =====================================================================

/** Mark an object as magnetic (attracted by magnet()). Returns the entry. */
export function setMagnetic(entry, magnetic = true) {
  entry.magnetic = magnetic;
  return entry;
}

/**
 * Horseshoe electromagnet. Pulls objects whose entry.magnetic is true toward
 * its poles. The magnet body itself is solid, so objects stick to it.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.pos  Centre of the magnet.
 * @param {number[]|number} [opts.rot]  Euler or yaw. By default the poles face down (−y).
 * @param {number} [opts.radius=0.5]  Reach of the field in metres.
 * @param {number} [opts.strength=30]  Acceleration (m/s²) at the poles; falls off linearly to 0 at radius.
 *   Must exceed 9.8 near the poles to lift things off a table.
 * @param {boolean} [opts.on=true]
 * @param {*} [opts.signal]  Lever / button / plate / function controlling on.
 * @param {{pos:number[],rot?:number[]}|null} [opts.button]  Also build a push button that toggles it.
 * @param {string|null} [opts.label='Magnete']
 * @param {(entry)=>boolean} [opts.filter]  Extra filter on top of entry.magnetic.
 * @returns {{on:boolean,setOn:Function,toggle:Function,pole:THREE.Vector3,strength:number,radius:number,held:Array,body:CANNON.Body,button:object|null}}
 */
export function magnet(props, { pos, rot = null, radius = 0.5, strength = 30, on = true, signal = null, button = null, label = 'Magnete', filter = null } = {}) {
  const p = vec(pos), q = quat(rot);
  const group = new THREE.Group();
  group.position.copy(p);
  group.quaternion.copy(q);
  props.group.add(group);

  const R = 0.055, T = 0.022;
  const shell = new THREE.Mesh(mergeGeometries([
    [new THREE.TorusGeometry(R, T, 6, 10, Math.PI), mat4(0, -0.005, 0)],
    [new THREE.BoxGeometry(T * 2, 0.04, T * 2), mat4(-R, -0.025, 0)],
    [new THREE.BoxGeometry(T * 2, 0.04, T * 2), mat4(R, -0.025, 0)],
    [new THREE.CylinderGeometry(0.008, 0.008, 0.08, 6), mat4(0, R + 0.03, 0)], // mount rod
  ]), stdMat(COLORS.red, { roughness: 0.45, emissive: 0.05 }));
  shell.castShadow = true;
  const tipMat = stdMat(0xdfe6f2, { metalness: 0.7, roughness: 0.25, emissive: 0.0 });
  tipMat.emissive.setHex(0x7fc8ff);
  const tips = new THREE.Mesh(mergeGeometries([
    [new THREE.BoxGeometry(T * 2 + 0.002, 0.022, T * 2 + 0.002), mat4(-R, -0.056, 0)],
    [new THREE.BoxGeometry(T * 2 + 0.002, 0.022, T * 2 + 0.002), mat4(R, -0.056, 0)],
  ]), tipMat);
  // Field pulse rings below the poles.
  const ringMat = glowMat(0x7fc8ff, 0.5);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 24), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = -0.07;
  group.add(shell, tips, ring);
  if (label) {
    const l = props.label(label, { pos: [0, 0, 0], width: 0.13, height: 0.03 });
    l.position.set(0, R + 0.02, T + 0.003);
    group.add(l);
  }

  // Solid core: 15 x 9 x 5 cm.
  const body = staticBox(props, { center: new THREE.Vector3(0, -0.02, 0).applyQuaternion(q).add(p), quaternion: q, size: [2 * R + 2 * T, 0.09, 2 * T + 0.004] });
  const poleW = new THREE.Vector3(0, -0.085, 0).applyQuaternion(q).add(p);
  const pole = cvec(poleW);

  const mag = { pole: poleW, strength, radius, held: [], body, button: null };
  switchable(props, mag, on, signal, (v, init) => {
    tipMat.emissiveIntensity = v ? 0.9 : 0;
    ring.visible = v;
    if (init) return;
    // Let go: wake everything that was resting against the poles.
    if (!v) for (const e of props.dynamics) if (e.magnetic) e.body.wakeUp();
    sfx(props, v ? 'plateOn' : 'plateOff');
  });
  if (button) {
    mag.button = props.button({ pos: button.pos, rot: button.rot || [0, 0, 0], label: button.label || 'Magnete', color: COLORS.blue, onPress: () => mag.toggle() });
  }

  props.preStep((h) => {
    if (!mag.on) return;
    const r = mag.radius;
    for (const e of props.dynamics) {
      if (e.body.type !== CANNON.Body.DYNAMIC) continue; // forces only act on dynamic bodies
      if (!e.magnetic) continue;
      const b = e.body;
      if (props.grab.isHeld(b) || (filter && !filter(e))) continue;
      pole.vsub(b.position, _a);
      const dist = _a.length();
      if (dist > r || dist < 1e-4) continue;
      const acc = mag.strength * (1 - dist / r) + 2;
      const f = b.mass * acc / dist;
      b.force.x += _a.x * f; b.force.y += _a.y * f; b.force.z += _a.z * f;
      // Near the poles: soak up speed so objects snap on instead of rattling.
      if (dist < 0.08 + b.boundingRadius) {
        const k = Math.max(0, 1 - 6 * h);
        b.velocity.scale(k, b.velocity);
        b.angularVelocity.scale(k, b.angularVelocity);
      }
      if (b.sleepState) b.wakeUp();
    }
  });

  let t = 0;
  props.every((dt) => {
    if (!mag.on) return;
    t = (t + dt * 0.8) % 1;
    const s = 0.03 + t * (mag.radius * 0.5);
    ring.scale.set(s, s, s);
    ringMat.opacity = 0.55 * (1 - t);
  });
  return mag;
}

// =====================================================================
// Fan
// =====================================================================

/**
 * Fan: pushes objects inside a cylindrical wind column. Blades spin and dust
 * particles stream along the wind while it's on.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.pos  Centre of the fan's base (the wind starts here).
 * @param {number[]|number} [opts.rot]  Euler or yaw. Blows along local +y (up) by default;
 *   e.g. rot [0,0,-Math.PI/2] blows toward +x.
 * @param {number} [opts.radius=0.12]  Fan / wind column radius in metres.
 * @param {number} [opts.length=0.8]  Length of the wind column.
 * @param {number} [opts.strength=14]  Acceleration (m/s²) at the fan. Above 9.8 an upward fan makes things hover.
 * @param {number} [opts.falloff=0.6]  Fraction of strength lost at the far end of the column (0..1).
 * @param {number} [opts.drag=1.2]  Air drag inside the column (1/s), steadies hovering objects.
 * @param {boolean} [opts.on=true]
 * @param {*} [opts.signal]
 * @param {boolean} [opts.collider=true]  Solid grille so objects can rest on the fan.
 * @param {number} [opts.particles=36]  Wind particles (0 = none).
 * @param {(entry)=>boolean} [opts.filter]
 * @returns {{on:boolean,setOn:Function,toggle:Function,strength:number,contains:(body)=>boolean,group:THREE.Group}}
 */
export function fan(props, { pos, rot = null, radius = 0.12, length = 0.8, strength = 14, falloff = 0.6, drag = 1.2, on = true, signal = null, collider = true, particles = 36, filter = null } = {}) {
  const p = vec(pos), q = quat(rot);
  const group = new THREE.Group();
  group.position.copy(p);
  group.quaternion.copy(q);
  props.group.add(group);
  const BASE = 0.045; // housing height

  const housing = new THREE.Mesh(mergeGeometries([
    [new THREE.CylinderGeometry(radius + 0.02, radius + 0.025, BASE, 12, 1, true), mat4(0, BASE / 2, 0)],
    [new THREE.TorusGeometry(radius + 0.02, 0.008, 4, 12), mat4(0, BASE, 0, Math.PI / 2)],
    [new THREE.CylinderGeometry(radius + 0.025, radius + 0.025, 0.006, 12), mat4(0, 0.003, 0)],
    // grille bars
    [new THREE.BoxGeometry(2 * radius + 0.03, 0.004, 0.006), mat4(0, BASE - 0.002, 0)],
    [new THREE.BoxGeometry(0.006, 0.004, 2 * radius + 0.03), mat4(0, BASE - 0.002, 0)],
  ]), stdMat(0x39404f, { metalness: 0.4, roughness: 0.5 }));
  housing.material.side = THREE.DoubleSide;
  housing.castShadow = housing.receiveShadow = true;
  const bladeParts = [[new THREE.CylinderGeometry(0.02, 0.02, 0.02, 8), mat4(0, 0, 0)]];
  for (let i = 0; i < 4; i++) bladeParts.push([new THREE.BoxGeometry(radius * 0.85, 0.003, 0.04), mat4(Math.cos(i * Math.PI / 2) * radius * 0.45, 0, -Math.sin(i * Math.PI / 2) * radius * 0.45, 0.35, i * Math.PI / 2, 0)]);
  const bladeMat = stdMat(COLORS.teal, { emissive: 0.3, roughness: 0.4 });
  const blades = new THREE.Mesh(mergeGeometries(bladeParts), bladeMat);
  blades.position.y = BASE * 0.55;
  group.add(housing, blades);

  // Wind particles: one Points object in the fan's local frame.
  let pts = null, pPos = null, pSeed = null;
  if (particles > 0) {
    pPos = new Float32Array(particles * 3);
    pSeed = new Float32Array(particles * 3);
    for (let i = 0; i < particles; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * radius * 0.9;
      pSeed[i * 3] = Math.cos(a) * r; pSeed[i * 3 + 1] = Math.random(); pSeed[i * 3 + 2] = Math.sin(a) * r;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xbff6ff, size: 0.012, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }));
    pts.frustumCulled = false;
    group.add(pts);
  }

  if (collider) staticBox(props, { center: new THREE.Vector3(0, BASE / 2, 0).applyQuaternion(q).add(p), quaternion: q, size: [2 * radius + 0.04, BASE, 2 * radius + 0.04] });

  const origin = cvec(p), invQ = cquat(q.clone().invert());
  const axis = cvec(new THREE.Vector3(0, 1, 0).applyQuaternion(q));
  let spin = on ? 1 : 0; // blade speed 0..1

  const f = { strength, group };
  f.contains = (b) => {
    const l = toLocal(b.position, origin, invQ, _b);
    return l.y > BASE - 0.01 && l.y < length && l.x * l.x + l.z * l.z < radius * radius;
  };
  switchable(props, f, on, signal, (v) => { bladeMat.emissiveIntensity = v ? 0.3 : 0.02; });

  props.preStep((h) => {
    if (!f.on) return;
    for (const e of props.dynamics) {
      if (e.body.type !== CANNON.Body.DYNAMIC) continue; // forces only act on dynamic bodies
      const b = e.body;
      if (props.grab.isHeld(b) || (filter && !filter(e))) continue;
      const l = toLocal(b.position, origin, invQ, _a);
      if (l.y < BASE - 0.01 || l.y > length || l.x * l.x + l.z * l.z > radius * radius) continue;
      const acc = f.strength * (1 - falloff * Math.max(0, l.y) / length);
      const fm = b.mass * acc;
      b.force.x += axis.x * fm; b.force.y += axis.y * fm; b.force.z += axis.z * fm;
      const k = Math.max(0, 1 - drag * h);
      b.velocity.scale(k, b.velocity);
      if (b.sleepState) b.wakeUp();
    }
  });

  props.every((dt) => {
    spin += ((f.on ? 1 : 0) - spin) * Math.min(1, dt * 2);
    blades.rotation.y += spin * dt * 25;
    if (!pts) return;
    pts.visible = spin > 0.05;
    if (!pts.visible) return;
    for (let i = 0; i < particles; i++) {
      let t = pSeed[i * 3 + 1] + dt * spin * (1.4 + (i % 5) * 0.15) * (f.strength / 14) / Math.max(0.3, length);
      if (t > 1) t -= 1;
      pSeed[i * 3 + 1] = t;
      const spread = 1 + t * 0.3;
      pPos[i * 3] = pSeed[i * 3] * spread;
      pPos[i * 3 + 1] = BASE + t * (length - BASE);
      pPos[i * 3 + 2] = pSeed[i * 3 + 2] * spread;
    }
    pts.geometry.attributes.position.needsUpdate = true;
    pts.material.opacity = 0.7 * spin;
  });
  return f;
}

// =====================================================================
// Conveyor belt
// =====================================================================

function beltTexture(color) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#23272f';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#2d323c';
  ctx.fillRect(0, 0, 64, 4);
  ctx.fillRect(0, 60, 64, 4);
  ctx.strokeStyle = '#' + new THREE.Color(color).getHexString();
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath(); // chevron pointing to +u
  ctx.moveTo(22, 14); ctx.lineTo(40, 32); ctx.lineTo(22, 50);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Conveyor belt: a solid block whose top surface carries objects along local
 * +x at a set speed (the belt texture scrolls to match).
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.pos  Centre of the belt's bottom face (e.g. on the table top).
 * @param {number} [opts.yaw=0]  Rotation around y; the belt runs along local +x.
 * @param {number} [opts.tilt=0]  Incline around local z in radians (positive = climbs toward +x).
 * @param {number} [opts.length=0.6]
 * @param {number} [opts.width=0.16]
 * @param {number} [opts.height=0.05]  Block height (≥ 3 cm).
 * @param {number} [opts.speed=0.3]  Belt speed in m/s (negative runs backwards).
 * @param {number} [opts.grip=12]  How fast objects match the belt speed (1/s).
 * @param {boolean} [opts.rails=false]  Side rails that keep objects on the belt.
 * @param {boolean} [opts.on=true]
 * @param {*} [opts.signal]
 * @param {number} [opts.color]  Chevron colour.
 * @param {(entry)=>boolean} [opts.filter]
 * @returns {{on:boolean,setOn:Function,toggle:Function,speed:number,top:number,body:CANNON.Body,carrying:(body)=>boolean,group:THREE.Group}}
 */
export function conveyor(props, { pos, yaw = 0, tilt = 0, length = 0.6, width = 0.16, height = 0.05, speed = 0.3, grip = 12, rails = false, on = true, signal = null, color = COLORS.yellow, filter = null } = {}) {
  const p = vec(pos);
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, tilt, 'YXZ'));
  const H = Math.max(0.03, height);
  const group = new THREE.Group();
  group.position.copy(p);
  group.quaternion.copy(q);
  props.group.add(group);

  const parts = [
    [new THREE.BoxGeometry(length, H - 0.006, width + 0.02), mat4(0, (H - 0.006) / 2, 0)],
    [new THREE.CylinderGeometry(H / 2, H / 2, width + 0.024, 10), mat4(-length / 2, H / 2, 0, Math.PI / 2)],
    [new THREE.CylinderGeometry(H / 2, H / 2, width + 0.024, 10), mat4(length / 2, H / 2, 0, Math.PI / 2)],
  ];
  const RAIL_H = 0.035, RAIL_T = 0.03;
  if (rails) for (const s of [-1, 1]) parts.push([new THREE.BoxGeometry(length, RAIL_H, RAIL_T), mat4(0, H + RAIL_H / 2, s * (width / 2 + RAIL_T / 2))]);
  const frame = new THREE.Mesh(mergeGeometries(parts), stdMat(0x3a4152, { metalness: 0.35, roughness: 0.55 }));
  frame.castShadow = frame.receiveShadow = true;
  const tex = beltTexture(color);
  const tile = Math.min(width, 0.12);
  tex.repeat.set(length / tile, 1);
  const beltMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.25, roughness: 0.8 });
  const belt = new THREE.Mesh(new THREE.BoxGeometry(length, 0.006, width), beltMat);
  belt.position.y = H - 0.003;
  belt.receiveShadow = true;
  group.add(frame, belt);

  // Slippery collider: the belt drive below replaces friction.
  const body = staticBox(props, { center: new THREE.Vector3(0, H / 2, 0).applyQuaternion(q).add(p), quaternion: q, size: [length, H, width], material: materials(props.physics).belt });
  if (rails) for (const s of [-1, 1]) staticBox(props, { center: new THREE.Vector3(0, H + RAIL_H / 2, s * (width / 2 + RAIL_T / 2)).applyQuaternion(q).add(p), quaternion: q, size: [length, RAIL_H, RAIL_T] });

  const origin = cvec(p), invQ = cquat(q.clone().invert());
  const dirX = cvec(new THREE.Vector3(1, 0, 0).applyQuaternion(q));
  const dirZ = cvec(new THREE.Vector3(0, 0, 1).applyQuaternion(q));
  const cv = { speed, top: p.y + H, body, group };
  cv.carrying = (b) => {
    const l = toLocal(b.position, origin, invQ, _b);
    return Math.abs(l.x) < length / 2 + 0.01 && Math.abs(l.z) < width / 2 + 0.005 && l.y > H && l.y < H + b.boundingRadius + 0.02;
  };
  switchable(props, cv, on, signal, (v) => { beltMat.emissiveIntensity = v ? 0.25 : 0.05; });

  props.preStep((h) => {
    const target = cv.on ? cv.speed : 0;
    const k = Math.min(1, grip * h);
    for (const e of props.dynamics) {
      if (e.body.type !== CANNON.Body.DYNAMIC) continue; // forces only act on dynamic bodies
      const b = e.body;
      if (props.grab.isHeld(b) || (filter && !filter(e))) continue;
      if (!cv.carrying(b)) continue;
      const v = b.velocity;
      const along = v.dot(dirX), lat = v.dot(dirZ);
      const da = (target - along) * k, dl = -lat * k;
      if (Math.abs(da) < 1e-4 && Math.abs(dl) < 1e-4) continue;
      v.x += dirX.x * da + dirZ.x * dl;
      v.y += dirX.y * da + dirZ.y * dl;
      v.z += dirX.z * da + dirZ.z * dl;
      b.angularVelocity.scale(1 - k * 0.5, b.angularVelocity);
      if (b.sleepState) b.wakeUp();
    }
  });
  props.every((dt) => {
    if (cv.on) tex.offset.x -= cv.speed * dt / tile;
    if (tex.offset.x < -1000 || tex.offset.x > 1000) tex.offset.x %= 1;
  });
  return cv;
}

// =====================================================================
// Gravity zone
// =====================================================================

const ZONE_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vPos;
void main() {
  vUv = uv;
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const ZONE_FRAG = /* glsl */`
uniform vec3 uColor;
uniform float uTime;
uniform float uOn;
uniform float uDir;
uniform float uHeight;
varying vec2 vUv;
varying vec3 vPos;
void main() {
  vec2 c = abs(vUv - 0.5) * 2.0;
  float edge = smoothstep(0.82, 1.0, max(c.x, c.y));
  float band = 0.5 + 0.5 * sin(vPos.y / uHeight * 18.0 - uTime * uDir * 2.5 + vPos.x * 9.0);
  band = band * band * band;
  float sparkle = 0.5 + 0.5 * sin(vPos.x * 41.0 + vPos.z * 37.0 + uTime * 3.0);
  float a = (0.04 + 0.16 * band + 0.45 * edge + 0.05 * sparkle * band) * uOn;
  gl_FragColor = vec4(uColor * (0.7 + 0.6 * band), a);
}`;

/**
 * Box volume with its own gravity (low, zero or reversed). Shimmering
 * translucent visual with bands drifting in the gravity direction.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.pos  Centre of the volume.
 * @param {number[]|number} [opts.rot]  Euler or yaw.
 * @param {number[]} [opts.size=[0.4,0.6,0.4]]
 * @param {'zero'|'low'|'reversed'|number|number[]} [opts.gravity='zero']  'low' = ¼ g,
 *   'reversed' = −½ g (things drift up), a number = multiple of world gravity, or an explicit [x,y,z] in m/s².
 * @param {number} [opts.damping=0.4]  Extra linear damping (1/s) inside, so floating things settle.
 * @param {boolean} [opts.on=true]
 * @param {*} [opts.signal]
 * @param {number} [opts.color]  Defaults by mode (violet zero, cyan low, pink reversed).
 * @param {string|null} [opts.label]  Text above the zone, e.g. 'Gravità zero'. Default from mode, null for none.
 * @param {(entry)=>boolean} [opts.filter]
 * @returns {{on:boolean,setOn:Function,toggle:Function,gravity:CANNON.Vec3,contains:(body)=>boolean,mesh:THREE.Mesh}}
 */
export function gravityZone(props, { pos, rot = null, size = [0.4, 0.6, 0.4], gravity = 'zero', damping = 0.4, on = true, signal = null, color = null, label, filter = null } = {}) {
  const p = vec(pos), q = quat(rot);
  const world = props.physics.world;
  const gw = world.gravity;
  let g;
  if (Array.isArray(gravity)) g = new CANNON.Vec3(gravity[0], gravity[1], gravity[2]);
  else {
    const k = gravity === 'zero' ? 0 : gravity === 'low' ? 0.25 : gravity === 'reversed' ? -0.5 : Number(gravity);
    g = new CANNON.Vec3(gw.x * k, gw.y * k, gw.z * k);
  }
  const mode = Array.isArray(gravity) ? 'custom' : String(gravity);
  const defaultColor = { zero: 0xb08cff, low: 0x6fd8ff, reversed: 0xff7ad9 }[mode] ?? 0x9fe0ff;
  const col = new THREE.Color(color ?? defaultColor);
  const [sx, sy, sz] = size;

  const uniforms = {
    uColor: { value: col },
    uTime: { value: 0 },
    uOn: { value: on ? 1 : 0 },
    uDir: { value: g.y > 0.1 ? 1 : (g.y < -0.1 ? -0.5 : 0.25) },
    uHeight: { value: sy },
  };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: ZONE_VERT, fragmentShader: ZONE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
  mesh.position.copy(p);
  mesh.quaternion.copy(q);
  mesh.renderOrder = 5;
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.8 }));
  mesh.add(edges);
  props.group.add(mesh);
  if (label !== null) {
    const text = label ?? ({ zero: 'Gravità zero', low: 'Gravità ridotta', reversed: 'Gravità invertita' }[mode] || 'Gravità alterata');
    const l = props.label(text, { pos: [0, 0, 0], width: 0.24, height: 0.045, color: '#' + col.getHexString() });
    l.position.set(0, sy / 2 + 0.04, 0);
    mesh.add(l);
  }

  const origin = cvec(p), invQ = cquat(q.clone().invert());
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const zone = { gravity: g, mesh };
  zone.contains = (b) => {
    const l = toLocal(b.position, origin, invQ, _b);
    return Math.abs(l.x) < hx && Math.abs(l.y) < hy && Math.abs(l.z) < hz;
  };
  switchable(props, zone, on, signal, (v) => {
    edges.material.opacity = v ? 0.8 : 0.15;
    if (!v) for (const e of props.dynamics) if (zone.contains(e.body)) e.body.wakeUp();
  });

  props.preStep((h) => {
    if (!zone.on) return;
    const k = Math.max(0, 1 - damping * h);
    for (const e of props.dynamics) {
      if (e.body.type !== CANNON.Body.DYNAMIC) continue; // forces only act on dynamic bodies
      const b = e.body;
      if (props.grab.isHeld(b) || (filter && !filter(e))) continue;
      if (!zone.contains(b)) continue;
      const m = b.mass;
      b.force.x += m * (g.x - gw.x); b.force.y += m * (g.y - gw.y); b.force.z += m * (g.z - gw.z);
      b.velocity.scale(k, b.velocity);
      b.angularVelocity.scale(k, b.angularVelocity);
      if (b.sleepState) b.wakeUp();
    }
  });
  props.every((dt) => {
    uniforms.uTime.value += dt;
    const target = zone.on ? 1 : 0.12;
    uniforms.uOn.value += (target - uniforms.uOn.value) * Math.min(1, dt * 4);
  });
  return zone;
}

// =====================================================================
// Rope / pendulum
// =====================================================================

/**
 * Rope hanging from a fixed anchor: a chain of small bodies linked by
 * distance constraints, ending in a weight or a grabbable handle. With
 * rigid: true it's a pendulum (one rod constraint, links are only drawn).
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.anchor  Fixed hanging point.
 * @param {number} [opts.length=0.5]  Rope length (anchor to end centre).
 * @param {number} [opts.segments=8]  Number of rope segments.
 * @param {number} [opts.linkRadius=0.016]  Collision radius of each link (≥ 1.5 cm).
 * @param {'weight'|'handle'|null} [opts.end='weight']  What hangs at the end.
 * @param {number} [opts.endMass]  Default 1 kg for a weight, 0.2 kg for a handle.
 * @param {number} [opts.endRadius]  Default 0.045 for a weight, 0.03 for a handle.
 * @param {boolean} [opts.grabbable=true]  Whether the end can be grabbed.
 * @param {boolean} [opts.rigid=false]  Pendulum rod instead of a flexible rope.
 * @param {number} [opts.startAngle=0]  Initial swing angle (radians) around the swing axis.
 * @param {number} [opts.swingYaw=0]  Yaw of the initial swing plane (0 = swings in the x–y plane).
 * @param {number} [opts.color]  End colour.
 * @param {number} [opts.ropeColor]
 * @returns {{anchor:CANNON.Body,links:CANNON.Body[],end:object|null,constraints:CANNON.Constraint[],length:number,tension:()=>number}}
 */
export function rope(props, { anchor, length = 0.5, segments = 8, linkRadius = 0.016, end = 'weight', endMass = null, endRadius = null, grabbable = true, rigid = false, startAngle = 0, swingYaw = 0, color = COLORS.orange, ropeColor = 0xd9c7a0 } = {}) {
  const A = vec(anchor);
  const N = Math.max(1, Math.round(segments));
  const seg = length / N;
  const dir = new THREE.Vector3(Math.sin(startAngle), -Math.cos(startAngle), 0).applyAxisAngle(UP, swingYaw);
  const world = props.physics.world;

  // Anchor: static, no collisions, plus a small bracket visual.
  const anchorBody = new CANNON.Body({ mass: 0, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: 0 });
  anchorBody.position.set(A.x, A.y, A.z);
  props.addBody(anchorBody, null);
  const bracket = new THREE.Mesh(mergeGeometries([
    [new THREE.BoxGeometry(0.08, 0.02, 0.08), mat4(0, 0.02, 0)],
    [new THREE.TorusGeometry(0.014, 0.005, 4, 8), mat4(0, 0, 0)],
  ]), stdMat(0x39404f, { metalness: 0.5 }));
  bracket.position.copy(A);
  bracket.castShadow = true;
  props.group.add(bracket);

  // End object.
  let endEntry = null;
  const endPos = A.clone().addScaledVector(dir, length);
  if (end) {
    const isWeight = end === 'weight';
    endEntry = props.ball({ pos: endPos, radius: endRadius ?? (isWeight ? 0.045 : 0.03), mass: endMass ?? (isWeight ? 1 : 0.2), color: isWeight ? color : COLORS.yellow, grabbable, kind: isWeight ? 'pendulum' : 'handle' });
    endEntry.respawnFromFloor = false;
    endEntry.body.allowSleep = false;
    endEntry.body.linearDamping = 0.01;
  }

  const links = [];
  const constraints = [];
  const addC = (c) => { world.addConstraint(c); props.constraints.push(c); constraints.push(c); };
  if (rigid) {
    if (!endEntry) throw new Error('rope: rigid needs an end');
    addC(new CANNON.DistanceConstraint(anchorBody, endEntry.body, length, 1e6));
  } else {
    const nLinks = end ? N - 1 : N;
    const linkMass = Math.max(0.04, (endEntry ? endEntry.body.mass : 0.3) / 10);
    let prev = anchorBody;
    for (let i = 1; i <= nLinks; i++) {
      const lp = A.clone().addScaledVector(dir, seg * i);
      const b = new CANNON.Body({ mass: linkMass, shape: new CANNON.Sphere(Math.max(0.015, linkRadius)), material: props.physics.slippery,
        // Links touch the world and fingertips but not each other / other objects (no jitter).
        collisionFilterGroup: GROUP.DYNAMIC, collisionFilterMask: GROUP.STATIC | GROUP.POKE });
      b.position.set(lp.x, lp.y, lp.z);
      b.linearDamping = 0.25;
      b.angularDamping = 0.8;
      b.allowSleep = false;
      props.addBody(b, null);
      links.push(b);
      addC(new CANNON.DistanceConstraint(prev, b, seg, 1e6));
      prev = b;
    }
    if (endEntry) addC(new CANNON.DistanceConstraint(prev, endEntry.body, seg, 1e6));
    // An iterative solver lets a long chain with a heavy end stretch. One
    // anchor-outward sweep per step caps every segment at 102 % (no outward
    // drift either), so the rope keeps its length without stiffer settings.
    const chain = endEntry ? [...links, endEntry.body] : links;
    const maxSeg = seg * 1.02;
    props.preStep(() => {
      let px = A.x, py = A.y, pz = A.z;
      let pvx = 0, pvy = 0, pvz = 0;
      for (let i = 0; i < chain.length; i++) {
        const b = chain[i], bp = b.position, v = b.velocity;
        const dx = bp.x - px, dy = bp.y - py, dz = bp.z - pz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > maxSeg && !props.grab.isHeld(b)) {
          const nx = dx / d, ny = dy / d, nz = dz / d;
          bp.set(px + nx * maxSeg, py + ny * maxSeg, pz + nz * maxSeg);
          const out = (v.x - pvx) * nx + (v.y - pvy) * ny + (v.z - pvz) * nz;
          if (out > 0) { v.x -= nx * out; v.y -= ny * out; v.z -= nz * out; }
        }
        px = bp.x; py = bp.y; pz = bp.z;
        pvx = v.x; pvy = v.y; pvz = v.z;
      }
    });
  }

  // Visual: one instanced cylinder per segment (single draw call).
  const ropeMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.006, 0.006, 1, 5, 1, true), stdMat(ropeColor, { roughness: 0.9, metalness: 0 }), N);
  ropeMesh.frustumCulled = false;
  ropeMesh.castShadow = true;
  props.group.add(ropeMesh);
  const nodes = [anchorBody.position, ...links.map(b => b.position)];
  if (endEntry) nodes.push(endEntry.body.position);
  const nodeCount = nodes.length;
  const update = () => {
    for (let i = 0; i < N; i++) {
      let ax, ay, az, bx, by, bz;
      if (rigid) {
        const e = nodes[1];
        ax = A.x + (e.x - A.x) * i / N; ay = A.y + (e.y - A.y) * i / N; az = A.z + (e.z - A.z) * i / N;
        bx = A.x + (e.x - A.x) * (i + 1) / N; by = A.y + (e.y - A.y) * (i + 1) / N; bz = A.z + (e.z - A.z) * (i + 1) / N;
      } else {
        const a = nodes[Math.min(i, nodeCount - 1)], b = nodes[Math.min(i + 1, nodeCount - 1)];
        ax = a.x; ay = a.y; az = a.z; bx = b.x; by = b.y; bz = b.z;
      }
      _tv.set(bx - ax, by - ay, bz - az);
      const len = _tv.length();
      if (len > 1e-6) _tq.setFromUnitVectors(UP, _tv2.copy(_tv).multiplyScalar(1 / len)); else _tq.identity();
      _ts.set(1, Math.max(len, 1e-4), 1);
      _tv.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
      _m4.compose(_tv, _tq, _ts);
      ropeMesh.setMatrixAt(i, _m4);
    }
    ropeMesh.instanceMatrix.needsUpdate = true;
  };
  update();
  props.every(update);

  return {
    anchor: anchorBody, links, end: endEntry, constraints, length, mesh: ropeMesh,
    /** Current anchor-to-end distance (≈ length when taut). */
    tension: () => (endEntry ? endEntry.body.position.distanceTo(anchorBody.position) : 0),
  };
}

/** Rigid pendulum: rope() with rigid: true and a weight. Same options. */
export function pendulum(props, opts = {}) {
  return rope(props, { segments: 6, ...opts, rigid: true, end: opts.end || 'weight' });
}

// =====================================================================
// Portal pair
// =====================================================================

function swirlTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0.05)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.lineWidth = 5;
  for (let k = 0; k < 3; k++) {
    ctx.beginPath();
    for (let t = 0; t <= 1; t += 0.02) {
      const a = k * (Math.PI * 2 / 3) + t * 4.2, r = 6 + t * 56;
      const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r;
      if (t === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Pair of linked portals. An object that passes through the front of one
 * (local +z side, moving toward −z) comes out of the front of the other,
 * keeping its velocity and spin relative to the portal.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {{pos:number[],rot?:number[]|number}} opts.a  Portal A (faces local +z).
 * @param {{pos:number[],rot?:number[]|number}} opts.b  Portal B.
 * @param {number} [opts.radius=0.13]  Opening radius.
 * @param {number} [opts.cooldown=0.4]  Seconds a teleported object ignores both portals.
 * @param {number} [opts.colorA] @param {number} [opts.colorB]
 * @param {boolean} [opts.on=true]
 * @param {*} [opts.signal]
 * @param {boolean} [opts.labels=true]  'A' / 'B' tags above the rings.
 * @param {(entry)=>boolean} [opts.filter]
 * @returns {{on:boolean,setOn:Function,toggle:Function,count:number,lastBody:CANNON.Body|null,onTeleport:(fn)=>void}}
 */
export function portalPair(props, { a, b, radius = 0.13, cooldown = 0.4, colorA = COLORS.orange, colorB = COLORS.blue, on = true, signal = null, labels = true, filter = null } = {}) {
  const tex = swirlTexture();
  const make = (def, color, name) => {
    const p = vec(def.pos), q = quat(def.rot);
    const group = new THREE.Group();
    group.position.copy(p);
    group.quaternion.copy(q);
    const ringMat = stdMat(color, { emissive: 0.8, roughness: 0.3 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(radius + 0.012, 0.014, 6, 24), ringMat);
    const discMat = new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, 20), discMat);
    group.add(ring, disc);
    if (labels) {
      const l = props.label(name, { pos: [0, 0, 0], width: 0.06, height: 0.045, color: '#' + new THREE.Color(color).getHexString() });
      l.position.set(0, radius + 0.06, 0.005);
      group.add(l);
    }
    props.group.add(group);
    const iq = q.clone().invert();
    return { p: cvec(p), q: cquat(q), iq: cquat(iq), qT: q, disc, discMat, ringMat };
  };
  const A = make(a, colorA, 'A');
  const B = make(b, colorB, 'B');
  // Rotation that maps a body from entering one portal to leaving the other:
  // q_out = q_dst * Ry(π) * q_src⁻¹ * q_body.
  const flip = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);
  const rel = (src, dst) => cquat(dst.qT.clone().multiply(flip).multiply(src.qT.clone().invert()));
  A.toOther = rel(A, B); B.toOther = rel(B, A);
  A.other = B; B.other = A;

  const lastPort = new Map(); // body -> physics time of last teleport
  const listeners = [];
  const pp = { count: 0, lastBody: null, onTeleport: (fn) => listeners.push(fn) };
  switchable(props, pp, on, signal, (v) => {
    for (const P of [A, B]) { P.discMat.opacity = v ? 0.85 : 0.08; P.ringMat.emissiveIntensity = v ? 0.8 : 0.08; }
  });

  const r2 = radius * radius;
  const tryPortal = (P, b, now) => {
    const lc = toLocal(b.position, P.p, P.iq, _a);
    if (lc.z > 0) return false;
    const lp = toLocal(b.previousPosition, P.p, P.iq, _b);
    if (lp.z <= 0) return false;
    // Ignore jumps (respawns, teleports by other code): a real step moves < 25 cm.
    if (b.position.distanceSquared(b.previousPosition) > 0.25 * 0.25) return false;
    // Crossing point of the plane z = 0 inside the opening?
    const t = lp.z / (lp.z - lc.z);
    const cx = lp.x + (lc.x - lp.x) * t, cy = lp.y + (lc.y - lp.y) * t;
    if (cx * cx + cy * cy > r2) return false;
    const D = P.other;
    // Position: mirror across the portal (x → −x), come out in front of the other one.
    _c.set(-cx, cy, b.boundingRadius + 0.02);
    D.q.vmult(_c, _c);
    const nx = D.p.x + _c.x, ny = D.p.y + _c.y, nz = D.p.z + _c.z;
    // Velocity & spin: local (x,y,z) → (−x, y, −z) in the other portal's frame.
    P.iq.vmult(b.velocity, _c); _c.x = -_c.x; _c.z = -_c.z; D.q.vmult(_c, b.velocity);
    P.iq.vmult(b.angularVelocity, _c); _c.x = -_c.x; _c.z = -_c.z; D.q.vmult(_c, b.angularVelocity);
    P.toOther.mult(b.quaternion, _q);
    b.quaternion.copy(_q);
    b.quaternion.normalize();
    b.position.set(nx, ny, nz);
    b.previousPosition.set(nx, ny, nz);
    b.interpolatedPosition.set(nx, ny, nz);
    b.interpolatedQuaternion.copy(b.quaternion);
    b.aabbNeedsUpdate = true;
    b.wakeUp();
    lastPort.set(b, now);
    pp.count++;
    pp.lastBody = b;
    return true;
  };

  props.preStep(() => {
    if (!pp.on) return;
    const now = props.physics.time;
    for (const e of props.dynamics) {
      if (e.body.type !== CANNON.Body.DYNAMIC) continue; // forces only act on dynamic bodies
      const b = e.body;
      if (props.grab.isHeld(b) || (filter && !filter(e))) continue;
      const last = lastPort.get(b);
      if (last !== undefined && now - last < cooldown) continue;
      if (tryPortal(A, b, now) || tryPortal(B, b, now)) {
        sfx(props, 'tone', { freq: 300, to: 900, dur: 0.18, vol: 0.15, type: 'sine' });
        for (const fn of listeners) fn(e);
      }
    }
  });
  props.every((dt) => {
    A.disc.rotation.z += dt * 2.2;
    B.disc.rotation.z -= dt * 2.2;
  });
  return pp;
}

// =====================================================================
// Lever / switch
// =====================================================================

/**
 * Grabbable lever on a hinge with two stable positions. Tilted toward local
 * +z it's ACCESO (on), toward −z it's SPENTO (off). Use it as the `signal` of
 * other mechanisms, or listen with onChange.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.pos  Centre of the base's bottom face.
 * @param {number} [opts.yaw=0]  Rotation around y (0: the "on" side faces the player at +z).
 * @param {number} [opts.length=0.16]  Arm length.
 * @param {number} [opts.limit=0.6]  Max tilt each way, radians.
 * @param {boolean} [opts.on=false]  Initial state.
 * @param {(on:boolean)=>void} [opts.onChange]
 * @param {boolean} [opts.labels=true]  'ACCESO' / 'SPENTO' tags on the base.
 * @param {number} [opts.color]  Knob colour.
 * @returns {{on:boolean,setOn:Function,toggle:Function,angle:()=>number,onChange:(fn)=>void,entry:object,body:CANNON.Body,pivot:THREE.Vector3,axis:THREE.Vector3}}
 */
export function lever(props, { pos, yaw = 0, length = 0.16, limit = 0.6, on = false, onChange = null, labels = true, color = COLORS.red } = {}) {
  const p = vec(pos);
  const qBase = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
  const BASE_H = 0.04;
  const base = new THREE.Mesh(mergeGeometries([
    [new THREE.BoxGeometry(0.1, BASE_H, 0.13), mat4(0, BASE_H / 2, 0)],
    [new THREE.BoxGeometry(0.012, 0.03, 0.04), mat4(-0.03, BASE_H + 0.012, 0)],
    [new THREE.BoxGeometry(0.012, 0.03, 0.04), mat4(0.03, BASE_H + 0.012, 0)],
  ]), stdMat(0x2b303a, { roughness: 0.55 }));
  base.position.copy(p);
  base.quaternion.copy(qBase);
  base.castShadow = base.receiveShadow = true;
  const lampMat = stdMat(on ? COLORS.green : COLORS.red, { emissive: 0.9 });
  const lamp = new THREE.Mesh(new THREE.IcosahedronGeometry(0.01, 0), lampMat);
  lamp.position.set(0.038, BASE_H + 0.006, -0.048);
  base.add(lamp);
  props.group.add(base);
  if (labels) {
    for (const [txt, z, c] of [['ACCESO', 0.05, '#7fe3a8'], ['SPENTO', -0.05, '#ff9a9a']]) {
      const l = props.label(txt, { pos: [0, 0, 0], width: 0.075, height: 0.02, color: c, bg: null });
      l.position.set(-0.008, BASE_H + 0.001, z);
      l.rotation.set(-Math.PI / 2, 0, 0);
      base.add(l);
    }
  }
  staticBox(props, { center: new THREE.Vector3(0, BASE_H / 2, 0).applyQuaternion(qBase).add(p), quaternion: qBase, size: [0.1, BASE_H, 0.13] });

  const pivot = new THREE.Vector3(0, BASE_H + 0.012, 0).applyQuaternion(qBase).add(p);
  const pose = (ang, outPos, outQuat) => {
    const qq = qBase.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), ang));
    outPos.copy(new THREE.Vector3(0, length / 2, 0).applyQuaternion(qq).add(pivot));
    outQuat.copy(qq);
  };
  const sp = new THREE.Vector3(), sq = new THREE.Quaternion();
  pose(on ? limit : -limit, sp, sq);
  const arm = props.box({ pos: sp, rot: sq, size: [0.03, length, 0.03], mass: 0.3, color: COLORS.metal, grabbable: true, kind: 'lever' });
  props.dynamics = props.dynamics.filter(e => e !== arm); // anchored: never respawned or weighed
  const body = arm.body;
  body.addShape(new CANNON.Sphere(0.03), new CANNON.Vec3(0, length / 2, 0));
  body.updateMassProperties();
  body.updateBoundingRadius();
  body.aabbNeedsUpdate = true;
  body.allowSleep = false;
  body.angularDamping = 0.5;
  body.linearDamping = 0.2;
  body.collisionFilterMask = GROUP.DYNAMIC | GROUP.POKE; // never jams against its own base
  const knob = new THREE.Mesh(new THREE.IcosahedronGeometry(0.03, 1), stdMat(color, { emissive: 0.15, roughness: 0.35 }));
  knob.position.y = length / 2;
  knob.castShadow = true;
  arm.mesh.add(knob);

  const anchor = new CANNON.Body({ mass: 0, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: 0 });
  anchor.position.set(pivot.x, pivot.y, pivot.z);
  anchor.quaternion.set(qBase.x, qBase.y, qBase.z, qBase.w);
  props.addBody(anchor, null);
  const hinge = new CANNON.HingeConstraint(anchor, body, {
    pivotA: new CANNON.Vec3(0, 0, 0), axisA: new CANNON.Vec3(1, 0, 0),
    pivotB: new CANNON.Vec3(0, -length / 2, 0), axisB: new CANNON.Vec3(1, 0, 0),
    collideConnected: false,
  });
  props.physics.world.addConstraint(hinge);
  props.constraints.push(hinge);

  const axis = cvec(new THREE.Vector3(1, 0, 0).applyQuaternion(qBase));
  const invBase = cquat(qBase.clone().invert());
  const angle = () => {
    invBase.mult(body.quaternion, _q2);
    let ang = 2 * Math.atan2(_q2.x, _q2.w);
    if (ang > Math.PI) ang -= 2 * Math.PI; else if (ang < -Math.PI) ang += 2 * Math.PI;
    return ang;
  };

  const listeners = onChange ? [onChange] : [];
  let state = !!on;
  const lv = { entry: arm, body, angle, pivot, axis: new THREE.Vector3(1, 0, 0).applyQuaternion(qBase), onChange: (fn) => listeners.push(fn) };
  Object.defineProperty(lv, 'on', { get: () => state, enumerable: true });
  const setState = (v) => {
    if (v === state) return;
    state = v;
    lampMat.color.setHex(v ? COLORS.green : COLORS.red);
    lampMat.emissive.setHex(v ? COLORS.green : COLORS.red);
    sfx(props, 'click');
    for (const fn of listeners) fn(v);
  };
  lv.setOn = (v) => {
    v = !!v;
    if (props.grab.isHeld(body)) return lv;
    pose(v ? limit : -limit, sp, sq);
    body.position.set(sp.x, sp.y, sp.z);
    body.quaternion.set(sq.x, sq.y, sq.z, sq.w);
    body.velocity.setZero();
    body.angularVelocity.setZero();
    body.wakeUp();
    setState(v);
    return lv;
  };
  lv.toggle = () => lv.setOn(!state);

  // Soft end stops plus a small detent that snaps the lever to the nearer end.
  props.preStep((h) => {
    const ang = angle();
    const w = body.angularVelocity;
    const wa = w.dot(axis);
    let want = wa;
    if (ang > limit) want = Math.min(wa, -(ang - limit) * 0.5 / h);
    else if (ang < -limit) want = Math.max(wa, (-limit - ang) * 0.5 / h);
    else if (!props.grab.isHeld(body)) want = wa + (ang >= 0 ? 1 : -1) * 10 * h;
    if (want !== wa) {
      const d = want - wa;
      w.x += axis.x * d; w.y += axis.y * d; w.z += axis.z * d;
    }
  });
  props.every(() => {
    const ang = angle();
    if (!state && ang > limit * 0.4) setState(true);
    else if (state && ang < -limit * 0.4) setState(false);
  });
  return lv;
}

/**
 * Push button that latches on/off (usable as a signal).
 * @param {Props} props
 * @param {object} opts  Same as props.button (pos, rot, label, radius) plus:
 * @param {boolean} [opts.on=false]
 * @param {(on:boolean)=>void} [opts.onChange]
 * @returns {{on:boolean,setOn:Function,toggle:Function,button:object}}
 */
export function toggleButton(props, { on = false, onChange = null, label = 'Interruttore', ...opts } = {}) {
  const tb = {};
  tb.button = props.button({ ...opts, label, color: on ? COLORS.green : COLORS.red, onPress: () => tb.toggle() });
  switchable(props, tb, on, null, (v, init) => {
    tb.button.setColor(v ? COLORS.green : COLORS.red);
    if (onChange && !init) onChange(v);
  });
  return tb;
}

// =====================================================================
// Dominoes
// =====================================================================

/**
 * Row of dominoes along a straight line or a polyline.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} [opts.from]  Start point (bottom of the first domino).
 * @param {number[]} [opts.to]  End point.
 * @param {number[][]} [opts.path]  Polyline points instead of from/to (all at the same height).
 * @param {number} [opts.count=10]
 * @param {number[]} [opts.size=[0.06,0.12,0.03]]  [width, height, thickness]; thickness ≥ 3 cm.
 * @param {number} [opts.mass=0.12]
 * @param {number[]} [opts.colors]  Cycled per piece.
 * @param {boolean} [opts.grabbable=true]
 * @returns {{pieces:object[],fallen:()=>number,allFallen:()=>boolean,push:(speed?:number)=>void}}
 */
export function dominoes(props, { from, to, path = null, count = 10, size = [0.06, 0.12, 0.03], mass = 0.12, colors = [COLORS.white, COLORS.purple], grabbable = true } = {}) {
  const pts = (path || [from, to]).map(v => vec(v));
  const [w, h, t] = [size[0], size[1], Math.max(0.03, size[2])];
  const segLen = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) { const l = pts[i].distanceTo(pts[i - 1]); segLen.push(l); total += l; }
  const pieces = [];
  const n = Math.max(1, count);
  for (let k = 0; k < n; k++) {
    let s = n === 1 ? 0 : total * k / (n - 1);
    let i = 0;
    while (i < segLen.length - 1 && s > segLen[i]) { s -= segLen[i]; i++; }
    const a = pts[i], b = pts[i + 1] || pts[i];
    const dir = new THREE.Vector3().subVectors(b, a);
    if (dir.lengthSq() < 1e-9) dir.set(0, 0, 1);
    dir.y = 0; dir.normalize();
    const pos = a.clone().addScaledVector(dir, Math.min(s, segLen[i] || 0));
    const yaw = Math.atan2(dir.x, dir.z);
    const e = props.box({ pos: [pos.x, pos.y + h / 2 + 0.001, pos.z], rot: [0, yaw, 0], size: [w, h, t], mass, color: colors[k % colors.length], grabbable, kind: 'domino' });
    e.body.material = materials(props.physics).domino;
    e.dir = dir;
    pieces.push(e);
  }
  // A sleeping body is static to the solver: a slowly tipping domino would just
  // lean on a sleeping neighbour. Wake the neighbours of any moving piece.
  props.every(() => {
    for (let i = 0; i < pieces.length; i++) {
      const b = pieces[i].body;
      if (b.sleepState === CANNON.Body.SLEEPING || b.angularVelocity.lengthSquared() < 0.01) continue;
      if (i > 0) pieces[i - 1].body.wakeUp();
      if (i + 1 < pieces.length) pieces[i + 1].body.wakeUp();
    }
  });
  const cos40 = Math.cos(40 * Math.PI / 180);
  const isDown = (e) => {
    const q = e.body.quaternion; // local up's world y = 1 − 2(x² + z²)
    return 1 - 2 * (q.x * q.x + q.z * q.z) < cos40;
  };
  return {
    pieces,
    fallen: () => { let c = 0; for (const e of pieces) if (isDown(e)) c++; return c; },
    allFallen: () => pieces.every(isDown),
    /** Tip the first domino forward. */
    push(speed = 0.6) {
      const e = pieces[0];
      e.body.angularVelocity.set(e.dir.z * speed / (h / 2) * 0.5, 0, -e.dir.x * speed / (h / 2) * 0.5);
      e.body.velocity.set(e.dir.x * speed * 0.5, 0, e.dir.z * speed * 0.5);
      e.body.wakeUp();
    },
  };
}

// =====================================================================
// Gate / timed door
// =====================================================================

/**
 * Sliding gate. Opens while its signal is on (and for holdOpen seconds after
 * it turns off), or for a while after openFor(seconds). The door is a
 * kinematic body, so it pushes objects out of the way instead of tunnelling.
 *
 * @param {Props} props
 * @param {object} opts
 * @param {number[]} opts.pos  Centre of the door's bottom edge when closed.
 * @param {number} [opts.yaw=0]  Rotation around y; the door panel spans local x.
 * @param {number[]} [opts.size=[0.3,0.25,0.04]]  [width, height, thickness]; thickness ≥ 3 cm.
 * @param {*} [opts.signal]  Lever / button / plate / function: open while on.
 * @param {number} [opts.holdOpen=0]  Seconds it stays open after the signal turns off.
 * @param {'up'|'down'} [opts.slide='up']  Direction the door moves to open.
 * @param {number} [opts.speed=0.6]  Slide speed in m/s.
 * @param {boolean} [opts.posts=true]  Static guide posts on both sides.
 * @param {number} [opts.color]
 * @param {string|null} [opts.label=null]  Optional label above the gate.
 * @returns {{open:boolean,openAmount:number,timer:number,setOn:Function,on:boolean,openFor:(s:number)=>void,body:CANNON.Body}}
 */
export function gate(props, { pos, yaw = 0, size = [0.3, 0.25, 0.04], signal = null, holdOpen = 0, slide = 'up', speed = 0.6, posts = true, color = COLORS.orange, label = null } = {}) {
  const p = vec(pos);
  const q = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
  const [w, h, th0] = size;
  const th = Math.max(0.03, th0);
  const travel = h + 0.01;
  const dirY = slide === 'down' ? -1 : 1;

  const doorMat = stdMat(color, { emissive: 0.35, roughness: 0.45 });
  const stripeMat = stdMat(0x1d222c, { roughness: 0.6 });
  // Dark panel with two coloured bands that show the state (2 draw calls).
  const door = new THREE.Mesh(new THREE.BoxGeometry(w, h, th), stripeMat);
  const inset = new THREE.Mesh(mergeGeometries([
    [new THREE.BoxGeometry(w * 0.8, h * 0.14, th + 0.004), mat4(0, h * 0.25, 0)],
    [new THREE.BoxGeometry(w * 0.8, h * 0.14, th + 0.004), mat4(0, -h * 0.25, 0)],
  ]), doorMat);
  door.add(inset);
  door.castShadow = door.receiveShadow = true;
  const body = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, shape: new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, th / 2)), material: props.physics.material, ...STATIC_FILTER });
  const closed = new THREE.Vector3(0, h / 2, 0).applyQuaternion(q).add(p);
  body.position.set(closed.x, closed.y, closed.z);
  body.quaternion.set(q.x, q.y, q.z, q.w);
  body.allowSleep = false;
  props.addBody(body, door);

  if (posts) {
    const postH = slide === 'up' ? h + travel : h;
    for (const s of [-1, 1]) {
      const c = new THREE.Vector3(s * (w / 2 + 0.02), postH / 2, 0).applyQuaternion(q).add(p);
      props.solid({ pos: [c.x, c.y, c.z], rot: [0, yaw, 0], size: [0.04, postH, th + 0.03], color: 0x39404f });
    }
  }
  if (label) props.label(label, { pos: [p.x, p.y + (slide === 'up' ? h + travel : h) + 0.05, p.z], rot: [0, yaw, 0], width: 0.2, height: 0.045 });

  let timer = 0, manual = false, amount = 0, blink = 0;
  const g = { body };
  Object.defineProperty(g, 'open', { get: () => amount > 0.95, enumerable: true });
  Object.defineProperty(g, 'openAmount', { get: () => amount, enumerable: true });
  Object.defineProperty(g, 'timer', { get: () => timer, enumerable: true });
  Object.defineProperty(g, 'on', { get: () => wantOpen(), enumerable: true });
  const sig = () => (signal ? readSignal(signal) : false);
  const wantOpen = () => manual || sig() || timer > 0;
  /** Force the gate open (true) / back to signal control (false). */
  g.setOn = (v) => { if (manual && !v && holdOpen > 0) timer = holdOpen; manual = !!v; return g; };
  g.toggle = () => g.setOn(!manual);
  g.openFor = (s) => { timer = Math.max(timer, s); };

  let wasSignal = false;
  props.every((dt) => {
    const s = sig();
    if (wasSignal && !s && holdOpen > 0) timer = Math.max(timer, holdOpen);
    wasSignal = s;
    if (timer > 0 && !s && !manual) timer = Math.max(0, timer - dt);
    // Visual: green when open, red when closed, blinking during the last 1.5 s.
    const open = wantOpen();
    blink += dt;
    const closing = open && timer > 0 && timer < 1.5 && !s && !manual;
    const c = open ? COLORS.green : COLORS.red;
    doorMat.color.setHex(c);
    doorMat.emissive.setHex(c);
    doorMat.emissiveIntensity = closing ? (Math.sin(blink * 18) > 0 ? 0.9 : 0.1) : 0.35;
  });
  props.preStep((hh) => {
    const target = wantOpen() ? 1 : 0;
    const off = (body.position.y - closed.y) * dirY;
    amount = Math.max(0, Math.min(1, off / travel));
    let v = (target * travel - off) / hh;
    if (v > speed) v = speed; else if (v < -speed) v = -speed;
    if (Math.abs(target * travel - off) < 1e-4) v = 0;
    body.velocity.set(0, v * dirY, 0);
  });
  return g;
}

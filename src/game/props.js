import * as THREE from 'three';
import { CANNON, GROUP } from '../engine/physics.js';
import { makeLabel, roundRect, shade } from '../engine/ui.js';
import { GeoBuilder } from '../engine/geo-builder.js';
import { PAL, css, font, friendly, toyMat, ToyMaterial, roundedBox, roundedCylinder, domeCap, toyRadius } from '../engine/toy.js';

// Interactive things use the saturated half of the palette (see engine/toy.js).
export const COLORS = {
  orange: PAL.orange,
  blue: PAL.blue,
  green: PAL.green,
  red: PAL.red,
  purple: PAL.purple,
  yellow: PAL.yellow,
  teal: PAL.teal,
  white: PAL.white,
  grey: PAL.grey,
  wood: PAL.woodMid,
  metal: PAL.metal,
};

const DYN_FILTER = { collisionFilterGroup: GROUP.DYNAMIC, collisionFilterMask: GROUP.STATIC | GROUP.DYNAMIC | GROUP.POKE };
const STATIC_FILTER = { collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC };

const _local = new THREE.Vector3();
const _c1 = new THREE.Color();
const WHITE = new THREE.Color(0xffffff);

function vec(p) {
  if (!p) return new THREE.Vector3();
  if (Array.isArray(p)) return new THREE.Vector3(p[0], p[1], p[2]);
  return new THREE.Vector3(p.x, p.y, p.z);
}

function quatFrom(rot) {
  // rot: [x,y,z] euler radians, or THREE.Quaternion
  if (!rot) return new THREE.Quaternion();
  if (rot.isQuaternion) return rot.clone();
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0] || 0, rot[1] || 0, rot[2] || 0));
}

/** How many segments a rounded corner of radius r deserves (close-up toys get more). */
const cornerSegs = (r) => (r > 0.009 ? 3 : r > 0.0045 ? 2 : 1);

/** Rounded box for a prop; paper-thin slabs stay plain boxes. */
function toyBox(w, h, d, maxR = 0.014) {
  if (Math.min(w, h, d) < 0.006) return new THREE.BoxGeometry(w, h, d);
  const r = toyRadius(w, h, d, maxR);
  return roundedBox(w, h, d, r, cornerSegs(r));
}

// Printed faces (the mass on a weight cube): one small texture per colour + text,
// shared by every cube that shows it and kept for the whole session, so loading
// a level never re-uploads them.
const faceCache = new Map();
function faceTexture(color, text, unit = '') {
  const key = `${color}|${text}|${unit}`;
  let tex = faceCache.get(key);
  if (tex) return tex;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  const base = css(color);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);
  // Raised lighter panel, like a moulded toy block.
  roundRect(ctx, 30, 30, S - 60, S - 60, 46);
  ctx.fillStyle = shade(base, 1.2);
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = shade(base, 0.86);
  ctx.stroke();
  if (text) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    const big = unit ? 136 : 150;
    let size = big;
    ctx.font = font(700, size);
    while (ctx.measureText(text).width > S - 96 && size > 40) { size -= 6; ctx.font = font(700, size); }
    const y = unit ? 152 : S / 2 + size * 0.36;
    ctx.strokeStyle = shade(base, 0.58);
    ctx.lineWidth = 20;
    ctx.strokeText(text, S / 2, y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, S / 2, y);
    if (unit) {
      ctx.font = font(600, 50);
      ctx.fillStyle = shade(base, 0.5);
      ctx.fillText(unit, S / 2, 205);
    }
  }
  tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.userData.shared = true;
  faceCache.set(key, tex);
  return tex;
}

/**
 * Factory for everything a level is built from. Tracks what it created so a
 * level can be torn down completely with clear().
 */
export class Props {
  constructor({ scene, physics, grab, sfx }) {
    this.scene = scene;
    this.physics = physics;
    this.grab = grab;
    this.sfx = sfx;
    this.group = new THREE.Group();
    this.group.name = 'level';
    scene.add(this.group);
    this.bodies = [];
    this.constraints = [];
    this.dynamics = []; // { body, spawnPos, spawnQuat }
    this.buttons = [];
    this.plates = [];
    this.baskets = [];
    this.updaters = [];
    this.occluders = [];
    this.hooks = [];
  }

  clear() {
    this.removeHooks();
    for (const b of this.bodies) { this.grab.remove(b); this.physics.remove(b); }
    for (const c of this.constraints) this.physics.world.removeConstraint(c);
    this.bodies = [];
    this.constraints = [];
    this.dynamics = [];
    this.buttons = [];
    this.plates = [];
    this.baskets = [];
    this.updaters = [];
    const occ = this.scene.userData.occluders;
    for (const o of this.occluders) { const i = occ.indexOf(o); if (i >= 0) occ.splice(i, 1); }
    this.occluders = [];
    this.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        // Textures are freed, but materials are not disposed: three keeps their compiled
        // shader programs, so reloading a level doesn't stall on recompiles.
        for (const m of mats) { if (m.map && !m.map.userData.shared) m.map.dispose(); }
      }
    });
    this.scene.remove(this.group);
    this.group = new THREE.Group();
    this.group.name = 'level';
    this.scene.add(this.group);
  }

  addBody(body, mesh) {
    this.physics.add(body, mesh);
    this.bodies.push(body);
    if (mesh) this.group.add(mesh);
    return body;
  }

  makeDynamic(body, mesh, { grabbable = true, kind = 'object' } = {}) {
    body.userData = body.userData || {};
    body.userData.kind = kind;
    this.addBody(body, mesh);
    mesh.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    const entry = {
      body,
      mesh,
      kind,
      spawnPos: body.position.clone(),
      spawnQuat: body.quaternion.clone(),
      get position() { return body.position; },
      get held() { return false; },
    };
    const grab = this.grab;
    Object.defineProperty(entry, 'held', { get: () => grab.isHeld(body) });
    if (grabbable) grab.add(body);
    if (body.velocity) body.addEventListener('collide', (e) => {
      const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (this.sfx) this.sfx.impact(speed);
    });
    this.dynamics.push(entry);
    return entry;
  }

  // ---------- Dynamic objects ----------

  /** Box. size: [w,h,d] metres. */
  box({ pos, rot, size = [0.1, 0.1, 0.1], mass = 1, color = COLORS.orange, label = null, unit = '', grabbable = true, slippery = false, kind = 'box' } = {}) {
    const [w, h, d] = size;
    const wooden = kind === 'plank' || kind === 'seesaw';
    const mat = label
      ? new ToyMaterial({ map: faceTexture(color, label, unit), gloss: 0.3 })
      : toyMat({ color, gloss: wooden ? 0.08 : 0.32, raw: true });
    const mesh = new THREE.Mesh(toyBox(w, h, d), mat);
    const body = new CANNON.Body({ mass, shape: new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2)), material: slippery ? this.physics.slippery : this.physics.material, ...DYN_FILTER });
    body.linearDamping = 0.05;
    body.angularDamping = 0.1;
    const p = vec(pos), q = quatFrom(rot);
    body.position.set(p.x, p.y, p.z);
    body.quaternion.set(q.x, q.y, q.z, q.w);
    const e = this.makeDynamic(body, mesh, { grabbable, kind });
    e.size = size;
    e.mass = mass;
    return e;
  }

  /** Weight cube with its mass (kg) printed on every face. */
  weight({ pos, rot, mass = 1, size = null, color = null }) {
    const s = size || 0.08 + 0.02 * Math.cbrt(mass);
    const palette = { 1: COLORS.yellow, 2: COLORS.orange, 3: COLORS.red, 4: COLORS.purple, 5: COLORS.purple };
    return this.box({ pos, rot, size: [s, s, s], mass, color: color ?? (palette[mass] || COLORS.grey), label: `${mass}`, unit: 'kg', kind: 'weight' });
  }

  ball({ pos, radius = 0.045, mass = 0.3, color = COLORS.blue, grabbable = true, bouncy = false, kind = 'ball' } = {}) {
    // Two-tone toy ball: the light band shows how it spins and rolls. Colours live
    // in the vertices (material colour stays white) so it is still one draw call.
    const geo = new THREE.SphereGeometry(radius, 22, 16);
    {
      const n = geo.attributes.position.count, col = new Float32Array(n * 3);
      const body = new THREE.Color(color), band = body.clone().lerp(WHITE, 0.78);
      for (let i = 0; i < n; i++) {
        const lat = Math.abs(geo.attributes.position.getY(i)) / radius;
        (lat < 0.22 ? band : body).toArray(col, i * 3);
      }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    const mesh = new THREE.Mesh(geo, new ToyMaterial({ vertexColors: true, gloss: 0.55, emissive: color, emissiveIntensity: 0 }));
    const body = new CANNON.Body({ mass, shape: new CANNON.Sphere(radius), material: this.physics.material, ...DYN_FILTER });
    body.linearDamping = 0.02;
    body.angularDamping = 0.15;
    const p = vec(pos);
    body.position.set(p.x, p.y, p.z);
    const e = this.makeDynamic(body, mesh, { grabbable, kind });
    e.radius = radius;
    if (bouncy) {
      // Shared across levels so repeated loads don't leak contact materials.
      if (!this.physics.bouncy) {
        this.physics.bouncy = new CANNON.Material('bouncy');
        this.physics.world.addContactMaterial(new CANNON.ContactMaterial(this.physics.bouncy, this.physics.material, { friction: 0.4, restitution: 0.8 }));
      }
      body.material = this.physics.bouncy;
    }
    return e;
  }

  /** A flat board — ramps, bridges, levers. size: [length(x), thickness(y), width(z)] */
  plank({ pos, rot, size = [0.4, 0.02, 0.1], mass = 0.4, color = COLORS.wood, grabbable = true, slippery = true }) {
    return this.box({ pos, rot, size, mass, color, grabbable, slippery, kind: 'plank' });
  }

  cylinder({ pos, rot, radius = 0.04, height = 0.12, mass = 0.5, color = COLORS.teal, grabbable = true }) {
    const mesh = new THREE.Mesh(roundedCylinder(radius, height, Math.min(0.009, radius * 0.3), 22, 2), toyMat({ color, gloss: 0.4, raw: true }));
    const body = new CANNON.Body({ mass, shape: new CANNON.Cylinder(radius, radius, height, 16), material: this.physics.material, ...DYN_FILTER });
    const p = vec(pos), q = quatFrom(rot);
    body.position.set(p.x, p.y, p.z);
    body.quaternion.set(q.x, q.y, q.z, q.w);
    return this.makeDynamic(body, mesh, { grabbable, kind: 'cylinder' });
  }

  // ---------- Static geometry ----------

  /** Static box (walls, ramps, shelves). */
  solid({ pos, rot, size = [0.1, 0.1, 0.1], color = COLORS.metal, opacity = 1, slippery = false, occluder = false, visible = true }) {
    const [w, h, d] = size;
    const mat = toyMat({ color, gloss: opacity < 1 ? 0.6 : 0.2, transparent: opacity < 1, opacity });
    const mesh = new THREE.Mesh(toyBox(w, h, d, 0.012), mat);
    mesh.castShadow = opacity >= 1;
    mesh.receiveShadow = true;
    mesh.visible = visible;
    const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2)), material: slippery ? this.physics.slippery : this.physics.material, ...STATIC_FILTER });
    const p = vec(pos), q = quatFrom(rot);
    body.position.set(p.x, p.y, p.z);
    body.quaternion.set(q.x, q.y, q.z, q.w);
    this.addBody(body, mesh);
    if (occluder) { this.scene.userData.occluders.push(mesh); this.occluders.push(mesh); }
    return { body, mesh };
  }

  /** Decorative mesh with no physics. */
  decor(mesh) {
    this.group.add(mesh);
    return mesh;
  }

  /** Text label floating in the level. */
  label(text, { pos, rot = [0, 0, 0], width = 0.3, height = 0.06, color = '#ffffff', bg = 'rgba(14,18,28,0.75)' } = {}) {
    const m = makeLabel(text, { width, height, color, bg });
    m.position.copy(vec(pos));
    m.quaternion.copy(quatFrom(rot));
    this.group.add(m);
    return m;
  }

  // ---------- Puzzle mechanisms ----------

  /**
   * Pressure plate: active when at least `need` kg of resting, non-held
   * objects are on it (stacked objects count too).
   */
  plate({ pos, size = [0.16, 0.16], need = 1, color = COLORS.green, label = true, maxMass = Infinity }) {
    const [w, d] = size;
    const p = vec(pos);
    // White moulded base with a coloured pad: pastel when idle, saturated and glowing when satisfied.
    const base = new THREE.Mesh(roundedBox(w + 0.03, 0.012, d + 0.03, 0.005, 1), toyMat({ color: PAL.white, gloss: 0.3, raw: true }));
    base.position.set(p.x, p.y + 0.006, p.z);
    base.receiveShadow = true;
    const padMat = new ToyMaterial({ color, emissive: new THREE.Color(color), emissiveIntensity: 0, gloss: 0.35 });
    const pad = new THREE.Mesh(roundedBox(w, 0.01, d, 0.004, 1), padMat);
    pad.position.set(p.x, p.y + 0.014, p.z);
    pad.receiveShadow = true;
    this.group.add(base, pad);
    const top = p.y + 0.019;
    const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(w / 2 + 0.015, 0.0095, d / 2 + 0.015)), material: this.physics.material, ...STATIC_FILTER });
    body.position.set(p.x, p.y + 0.0095, p.z);
    this.addBody(body, null);
    let tag = null;
    if (label) {
      const txt = maxMass < Infinity && maxMass !== need ? `${need}–${maxMass} kg` : `${need} kg`;
      tag = this.label(txt, { pos: [p.x, p.y + 0.0205, p.z + d / 2 + 0.04], rot: [-Math.PI / 2, 0, 0], width: 0.11, height: 0.034 });
    }
    const plate = {
      position: new THREE.Vector3(p.x, top, p.z),
      top,
      size,
      need,
      maxMass,
      load: 0,
      active: false,
      objects: [],
      mesh: pad,
    };
    const props = this;
    const px = p.x, pz = p.z, hw = w / 2 + 0.02, hd = d / 2 + 0.02;
    let shown = -1, shownHex = -1;
    this.updaters.push(() => {
      // No per-frame allocations: plate.objects is reused (cleared and refilled).
      let load = 0;
      const objs = plate.objects;
      objs.length = 0;
      const dyn = props.dynamics;
      for (let i = 0; i < dyn.length; i++) {
        const e = dyn[i];
        const b = e.body, bp = b.position;
        if (Math.abs(bp.x - px) > hw || Math.abs(bp.z - pz) > hd) continue;
        if (bp.y < top || bp.y > top + 0.9) continue;
        if (b.velocity.lengthSquared() > 0.25) continue;
        if (props.grab.isHeld(b)) continue;
        load += b.mass;
        objs.push(e);
      }
      plate.load = Math.round(load * 100) / 100;
      const was = plate.active;
      plate.active = load + 1e-6 >= need && load <= maxMass + 1e-6;
      // Pad colour follows its emissive colour (levels may change it, e.g. red = too heavy).
      const state = plate.active ? 2 : (load > 0 ? 1 : 0);
      const hex = padMat.emissive.getHex();
      if (state !== shown || hex !== shownHex) {
        shown = state; shownHex = hex;
        padMat.color.copy(padMat.emissive).lerp(WHITE, state === 2 ? 0 : state === 1 ? 0.22 : 0.42);
        padMat.emissiveIntensity = state === 2 ? 0.55 : state === 1 ? 0.12 : 0;
      }
      const padY = p.y + (load > 0 ? 0.011 : 0.014);
      if (pad.position.y !== padY) {
        pad.position.y = padY;
        props.physics.requestShadowUpdate();
      }
      if (plate.active !== was && props.sfx) plate.active ? props.sfx.plateOn() : props.sfx.plateOff();
    });
    this.plates.push(plate);
    return plate;
  }

  /**
   * Open-top basket. Objects whose centre is inside count as scored.
   * size: inner [w, h, d]. filter(entry) decides which objects count.
   */
  basket({ pos, size = [0.22, 0.14, 0.22], color = COLORS.teal, wall = 0.012, filter = null, rot = 0 }) {
    const [w, h, d] = size;
    const p = vec(pos); // centre of basket floor
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot);
    const group = new THREE.Group();
    group.position.copy(p);
    group.quaternion.copy(q);
    // One merged, vertex-coloured mesh: rounded walls in the basket colour and a
    // fat white rim, like a toy crate. Material colour stays white; emissive glows
    // in the basket colour when something is inside.
    const mat = new ToyMaterial({ vertexColors: true, gloss: 0.3, emissive: new THREE.Color(color), emissiveIntensity: 0.04 });
    // [visual size, visual offset, physics size, physics offset]; physics walls are
    // thicker (extended outward/downward) so fast balls can't tunnel through.
    const T = 0.04;
    const parts = [
      [[w + 2 * wall, wall, d + 2 * wall], [0, wall / 2, 0], [w + 2 * wall, wall + T, d + 2 * wall], [0, (wall - T) / 2, 0]],
      [[wall, h, d + 2 * wall], [-(w / 2 + wall / 2), wall + h / 2, 0], [wall + T, h, d + 2 * wall + 2 * T], [-(w / 2 + (wall + T) / 2), wall + h / 2, 0]],
      [[wall, h, d + 2 * wall], [(w / 2 + wall / 2), wall + h / 2, 0], [wall + T, h, d + 2 * wall + 2 * T], [(w / 2 + (wall + T) / 2), wall + h / 2, 0]],
      [[w, h, wall], [0, wall + h / 2, -(d / 2 + wall / 2)], [w, h, wall + T], [0, wall + h / 2, -(d / 2 + (wall + T) / 2)]],
      [[w, h, wall], [0, wall + h / 2, (d / 2 + wall / 2)], [w, h, wall + T], [0, wall + h / 2, (d / 2 + (wall + T) / 2)]],
    ];
    const gb = new GeoBuilder();
    const body = friendly(color);
    const rimT = wall + 0.01, rimY = wall + h - rimT * 0.3;
    for (const [sz, o, ps, po] of parts) {
      gb.add(roundedBox(sz[0], sz[1], sz[2], wall * 0.42, 1), body, o);
      const cb = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(ps[0] / 2, ps[1] / 2, ps[2] / 2)), material: this.physics.material, ...STATIC_FILTER });
      const wp = new THREE.Vector3(...po).applyQuaternion(q).add(p);
      cb.position.set(wp.x, wp.y, wp.z);
      cb.quaternion.set(q.x, q.y, q.z, q.w);
      this.addBody(cb, null);
    }
    for (const sgn of [-1, 1]) {
      gb.add(roundedBox(rimT, rimT, d + 2 * wall + 0.01, rimT * 0.45, 2), PAL.white, [sgn * (w / 2 + wall / 2), rimY, 0]);
      gb.add(roundedBox(w + 2 * wall + 0.01, rimT, rimT, rimT * 0.45, 2), PAL.white, [0, rimY, sgn * (d / 2 + wall / 2)]);
    }
    const shell = gb.build(mat, 'basket');
    shell.castShadow = shell.receiveShadow = true;
    group.add(shell);
    this.group.add(group);
    const inv = q.clone().invert();
    const basket = {
      position: p.clone(),
      size,
      count: 0,
      contents: [],
      mesh: group,
      contains(body) {
        const local = _local.set(body.position.x - p.x, body.position.y - p.y, body.position.z - p.z).applyQuaternion(inv);
        return Math.abs(local.x) < w / 2 && Math.abs(local.z) < d / 2 && local.y > 0 && local.y < wall + h + 0.01;
      },
    };
    this.baskets.push(basket);
    const props = this;
    this.updaters.push(() => {
      // basket.contents is reused (cleared and refilled) to avoid per-frame garbage.
      const contents = basket.contents;
      contents.length = 0;
      const dyn = props.dynamics;
      for (let i = 0; i < dyn.length; i++) {
        const e = dyn[i];
        if (basket.contains(e.body) && !props.grab.isHeld(e.body) && (!filter || filter(e))) contents.push(e);
      }
      if (contents.length > basket.count && props.sfx) props.sfx.goal();
      basket.count = contents.length;
      mat.emissiveIntensity = contents.length ? 0.4 : 0.04;
    });
    return basket;
  }

  /**
   * Physical push button. Pressed by a fingertip / controller tip or a mouse click.
   * onPress() fires once per press.
   */
  button({ pos, rot = [0, 0, 0], label = '', color = COLORS.red, radius = 0.035, onPress = () => {}, labelWidth = 0.16, base: withBase = true }) {
    const group = new THREE.Group();
    group.position.copy(vec(pos));
    group.quaternion.copy(quatFrom(rot));
    // Big mushroom button: white collar, glossy domed cap that glows a little.
    if (withBase) {
      const base = new THREE.Mesh(roundedCylinder(radius * 1.45, 0.02, 0.008, 18, 2), toyMat({ color: PAL.white, gloss: 0.3, raw: true }));
      base.position.y = 0.01;
      base.castShadow = true; // the cap moves when pressed: no shadow (shadows update on demand)
      group.add(base);
    }
    const capMat = new ToyMaterial({ color, emissive: new THREE.Color(color), emissiveIntensity: 0.16, gloss: 0.7 });
    const capGeo = domeCap(radius, 0.025, 18, 4);
    capGeo.translate(0, -0.0125, 0);
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.y = 0.032;
    group.add(cap);
    if (label) {
      const l = makeLabel(label, { width: labelWidth, height: 0.036, bg: 'rgba(14,18,28,0.85)' });
      l.rotation.x = -Math.PI / 2;
      l.position.set(0, 0.0215, radius * 1.45 + 0.027);
      group.add(l);
    }
    this.group.add(group);
    const btn = {
      group, cap, radius, onPress, pressed: false, cooldown: 0, enabled: true,
      /** glow = false for a switched-off look (disabled console buttons). */
      setColor(c, glow = true) { capMat.color.setHex(c); capMat.emissive.setHex(c); capMat.emissiveIntensity = glow ? 0.16 : 0; },
      press() {
        if (!btn.enabled || btn.cooldown > 0) return;
        btn.cooldown = 0.35;
        if (this.sfx) this.sfx.click();
        btn.onPress();
      },
    };
    btn.sfx = this.sfx;
    this.buttons.push(btn);
    return btn;
  }

  /**
   * Seesaw / balance: a plank hinged at its centre on a static pivot.
   * Returns { plank, angle() } with angle in radians around the pivot axis (z).
   */
  seesaw({ pos, length = 0.8, width = 0.14, mass = 0.6, color = COLORS.wood, axis = 'z', damping = 0.3, limit = 0.35, baseY = 0.8 }) {
    const p = vec(pos); // pivot point
    const pivotH = Math.max(0.04, p.y - 0.012 - baseY);
    // Chunky rounded wedge under the plank.
    const tri = new THREE.Shape();
    const bw = Math.max(0.07, pivotH * 0.75), tr = 0.012;
    tri.moveTo(-bw, 0);
    tri.lineTo(bw, 0);
    tri.lineTo(tr, pivotH - 0.004);
    tri.quadraticCurveTo(0, pivotH + 0.004, -tr, pivotH - 0.004);
    tri.closePath();
    const depth = width * 0.86;
    const wedge = new THREE.ExtrudeGeometry(tri, { depth: depth - 0.016, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2, curveSegments: 6 });
    wedge.translate(0, 0, -(depth - 0.016) / 2);
    const pivotMesh = new THREE.Mesh(wedge, toyMat({ color: PAL.frame, gloss: 0.35, raw: true }));
    pivotMesh.position.set(p.x, baseY, p.z);
    if (axis !== 'z') pivotMesh.rotation.y = Math.PI / 2;
    pivotMesh.castShadow = true;
    this.group.add(pivotMesh);

    const along = axis === 'z' ? [length, 0.024, width] : [width, 0.024, length];
    const plank = this.box({ pos: [p.x, p.y, p.z], size: along, mass, color, grabbable: false, kind: 'seesaw' });
    plank.body.angularDamping = damping;
    plank.body.allowSleep = false;
    const anchor = new CANNON.Body({ mass: 0, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: 0 });
    anchor.position.set(p.x, p.y, p.z);
    this.addBody(anchor, null);
    const hingeAxis = axis === 'z' ? new CANNON.Vec3(0, 0, 1) : new CANNON.Vec3(1, 0, 0);
    const c = new CANNON.HingeConstraint(anchor, plank.body, {
      pivotA: new CANNON.Vec3(0, 0, 0), axisA: hingeAxis,
      pivotB: new CANNON.Vec3(0, 0, 0), axisB: hingeAxis,
      collideConnected: false,
    });
    this.physics.world.addConstraint(c);
    this.constraints.push(c);
    // Anchored: not part of the respawn / plate / height lists.
    this.dynamics = this.dynamics.filter(e => e !== plank);
    const euler = new THREE.Euler();
    const qq = new THREE.Quaternion();
    const angle = () => {
      const q = plank.body.quaternion;
      qq.set(q.x, q.y, q.z, q.w);
      euler.setFromQuaternion(qq, 'XYZ');
      return axis === 'z' ? euler.z : euler.x;
    };
    // Soft limits so it can't flip over.
    this.hooks.push(this.physics.onPreStep(() => {
      const a = angle();
      if (Math.abs(a) > limit) {
        const w = plank.body.angularVelocity;
        const comp = axis === 'z' ? w.z : w.x;
        if (Math.sign(comp) === Math.sign(a)) {
          if (axis === 'z') w.z = -0.2 * w.z; else w.x = -0.2 * w.x;
        }
      }
    }));
    return { plank, angle };
  }

  /** Horizontal height line: satisfied when a resting object's top is above y. */
  heightGoal({ pos, height, size = [0.3, 0.3], color = COLORS.yellow }) {
    const p = vec(pos);
    const [w, d] = size;
    // A chunky frame at the target height with a faint sheet inside (one mesh,
    // vertex alpha), plus a barely-there column down to the base.
    const gb = new GeoBuilder({ alpha: true });
    const t = 0.007;
    for (const sgn of [-1, 1]) {
      gb.add(new THREE.BoxGeometry(w + t, t, t), 0xffffff, [0, 0, sgn * d / 2], null, null, { alpha: 0.95 });
      gb.add(new THREE.BoxGeometry(t, t, d - t), 0xffffff, [sgn * w / 2, 0, 0], null, null, { alpha: 0.95 });
    }
    gb.add(new THREE.PlaneGeometry(w, d), 0xffffff, null, [-Math.PI / 2, 0, 0], null, { alpha: 0.16 });
    const mat = new THREE.MeshBasicMaterial({ color, vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
    const line = gb.build(mat, 'heightGoal');
    line.matrixAutoUpdate = true;
    line.position.set(p.x, height, p.z);
    const column = new THREE.Mesh(new THREE.BoxGeometry(w, height - p.y, d), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.05, depthWrite: false, toneMapped: false }));
    column.position.set(p.x, (height + p.y) / 2, p.z);
    this.group.add(line, column);
    const goal = { reached: false, best: p.y, height };
    const props = this;
    let shownReached = null;
    this.updaters.push(() => {
      let best = p.y;
      const dyn = props.dynamics;
      for (let i = 0; i < dyn.length; i++) {
        const b = dyn[i].body;
        if (Math.abs(b.position.x - p.x) > w / 2 || Math.abs(b.position.z - p.z) > d / 2) continue;
        if (b.velocity.lengthSquared() > 0.04) continue;
        if (props.grab.isHeld(b)) continue;
        // Top of the body's physics AABB, which cannon keeps up to date: cheaper than
        // Box3.setFromObject(mesh) every frame, and independent of render interpolation.
        if (b.aabbNeedsUpdate) b.updateAABB();
        if (b.aabb.upperBound.y > best) best = b.aabb.upperBound.y;
      }
      goal.best = best;
      goal.reached = best >= height;
      if (shownReached !== goal.reached) {
        shownReached = goal.reached;
        mat.color.setHex(goal.reached ? COLORS.green : color);
      }
    });
    return goal;
  }

  /** Something that runs every frame while the level is loaded. */
  every(fn) { this.updaters.push(fn); }

  /** Run fn(h) before every physics substep while the level is loaded. */
  preStep(fn) { this.hooks.push(this.physics.onPreStep(fn)); }

  removeHooks() {
    for (const off of this.hooks) off();
    this.hooks = [];
  }

  update(dt) {
    for (const b of this.buttons) b.cooldown = Math.max(0, b.cooldown - dt);
    for (const u of this.updaters) u(dt);
  }

  /**
   * Respawn objects that left the play area, or that have been lying on the
   * floor for a while (unless the level set entry.respawnFromFloor = false).
   */
  respawnLost(dt) {
    const dyn = this.dynamics;
    for (let k = 0; k < dyn.length; k++) {
      const e = dyn[k];
      const b = e.body;
      if (this.grab.isHeld(b)) { e.floorTime = 0; continue; }
      const p = b.position;
      if (p.y < -1 || Math.abs(p.x) > 4.8 || Math.abs(p.z) > 4.8 || !Number.isFinite(p.x + p.y + p.z)) {
        this.respawn(e);
        continue;
      }
      let inBasket = false;
      for (let i = 0; i < this.baskets.length && !inBasket; i++) inBasket = this.baskets[i].contains(b);
      if (inBasket) { e.floorTime = 0; continue; }
      if (e.respawnFromFloor !== false && p.y < 0.3 && b.velocity.lengthSquared() < 0.09) {
        e.floorTime = (e.floorTime || 0) + dt;
        if (e.floorTime > 1.5) this.respawn(e);
      } else e.floorTime = 0;
    }
  }

  respawn(e) {
    const b = e.body;
    e.floorTime = 0;
    b.position.copy(e.spawnPos);
    // If something now sits on the spawn spot, drop the object in from above instead.
    b.quaternion.copy(e.spawnQuat);
    for (let tries = 0; tries < 8; tries++) {
      b.aabbNeedsUpdate = true;
      b.updateAABB();
      const blocker = this.dynamics.find(o => o !== e && (o.body.updateAABB(), b.aabb.overlaps(o.body.aabb)));
      if (!blocker) break;
      b.position.y = blocker.body.aabb.upperBound.y + (b.position.y - b.aabb.lowerBound.y) + 0.01;
    }
    b.quaternion.copy(e.spawnQuat);
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
    b.wakeUp();
    // Show it at the spawn point right away instead of interpolating from where it fell.
    if (this.physics.snap) this.physics.snap(b);
  }
}

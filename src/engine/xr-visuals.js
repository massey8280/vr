import * as THREE from 'three';
import { ToyMaterial } from './toy.js';

/**
 * Visuals for XR input:
 *  - controller models (vendored WebXR input profiles, with a primitive fallback
 *    drawn by input.js until they are loaded and their shaders compiled);
 *  - skinned cartoon-glove hands, preloaded before the session starts so their
 *    first appearance costs no download and no shader compile;
 *  - the pointer ray and its reticle;
 *  - the outline around the object a press would grab.
 * Nothing here allocates per frame.
 */

// Resolved against the page, so it works from GitHub Pages sub-paths and offline.
export const PROFILES_PATH = 'assets/input-profiles';
const HAND_PATH = PROFILES_PATH + '/generic-hand/';

export const HAND_JOINTS = [
  'wrist',
  'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip',
  'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate', 'index-finger-phalanx-distal', 'index-finger-tip',
  'middle-finger-metacarpal', 'middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip',
  'ring-finger-metacarpal', 'ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal', 'ring-finger-tip',
  'pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal', 'pinky-finger-tip',
];

// ---------- Lazy addon loading ----------
let addonsPromise = null;
function loadAddons() {
  if (!addonsPromise) {
    addonsPromise = Promise.all([
      import('../../lib/addons/webxr/XRControllerModelFactory.js'),
      import('../../lib/addons/loaders/GLTFLoader.js'),
    ]).then(([c, g]) => ({
      XRControllerModelFactory: c.XRControllerModelFactory,
      GLTFLoader: g.GLTFLoader,
    })).catch((e) => { console.warn('Modelli XR non disponibili:', e); return null; });
  }
  return addonsPromise;
}

let controllerFactory = null;

// ---------- Hands ----------
const GLOVE = new THREE.Color(0xf3efe8);
const GLOVE_RIM = new THREE.Color(0x6f86b3);
const GLOW_HOVER = new THREE.Color(0x58c8ff);
const GLOW_GRAB = new THREE.Color(0xffa63d);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();

/**
 * Unlit cartoon glove: a light body with a soft top light and a darker rim (both
 * from the view-space normal, so it looks the same under any scene lighting and
 * costs no light loop), a coloured glow for hover / grab, and an alpha fade at
 * the wrist instead of a flat cut.
 */
function makeHandMaterial() {
  const mat = new THREE.MeshBasicMaterial({ color: GLOVE, transparent: true, toneMapped: false, fog: false });
  mat.userData.glow = { value: new THREE.Color(0x000000) };
  mat.userData.rim = { value: GLOVE_RIM.clone() };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.handGlow = mat.userData.glow;
    shader.uniforms.handRim = mat.userData.rim;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float handFade;\nvarying float vHandFade;\nvarying vec3 vHandN;\nvarying vec3 vHandV;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvHandFade = handFade;\nvHandN = normalize( transformedNormal );\nvHandV = normalize( - mvPosition.xyz );');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 handGlow;\nuniform vec3 handRim;\nvarying float vHandFade;\nvarying vec3 vHandN;\nvarying vec3 vHandV;')
      .replace('#include <opaque_fragment>', [
        'vec3 hn = normalize( vHandN );',
        'float ndv = clamp( dot( hn, normalize( vHandV ) ), 0.0, 1.0 );',
        'float rim = pow( 1.0 - ndv, 2.0 );',
        'outgoingLight *= 0.80 + 0.20 * ( 0.5 + 0.5 * hn.y );',
        'outgoingLight = mix( outgoingLight, handRim, rim * 0.85 );',
        'outgoingLight += handGlow * ( 0.18 + 0.82 * rim );',
        'diffuseColor.a *= vHandFade;',
        'if ( diffuseColor.a < 0.03 ) discard;',
        '#include <opaque_fragment>',
      ].join('\n'));
  };
  mat.customProgramCacheKey = () => 'cartoon-hand';
  return mat;
}

/** One skinned hand (left or right), driven by XR joint poses. */
class HandMesh {
  constructor(gltf, handedness) {
    this.handedness = handedness;
    const object = gltf.scene.children[0];
    this.root = new THREE.Group();
    this.root.name = 'hand-mesh-' + handedness;
    this.root.add(object);
    this.root.visible = false;
    this.bones = [];
    for (let i = 0; i < HAND_JOINTS.length; i++) this.bones.push(object.getObjectByName(HAND_JOINTS[i]) || null);
    const mesh = object.getObjectByProperty('type', 'SkinnedMesh');
    this.mesh = mesh;
    this.material = makeHandMaterial();
    this.glow = 0;
    if (mesh) {
      mesh.frustumCulled = false;
      mesh.castShadow = false; // shadows are redrawn on demand; a moving hand would leave a stale one
      mesh.receiveShadow = false;
      mesh.renderOrder = 5;
      this.addWristFade(object, mesh);
      mesh.material = this.material;
    }
  }

  /** Per-vertex alpha: 0 at the cut end of the forearm stub, 1 from the wrist joint on. */
  addWristFade(object, mesh) {
    object.updateMatrixWorld(true);
    const wrist = this.bones[0], knuckle = this.bones[11] || this.bones[10];
    const pos = mesh.geometry.attributes.position;
    const fade = new Float32Array(pos.count).fill(1);
    if (wrist && knuckle) {
      wrist.getWorldPosition(_a);
      knuckle.getWorldPosition(_b);
      _b.sub(_a).normalize(); // wrist → fingers
      let tMin = 0;
      const t = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) {
        _c.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).sub(_a);
        t[i] = _c.dot(_b);
        if (t[i] < tMin) tMin = t[i];
      }
      // Fade over the stub behind the wrist (and at most the first centimetre of the hand).
      const lo = tMin + 0.004, hi = Math.max(lo + 0.02, Math.min(0.012, tMin + 0.06));
      for (let i = 0; i < pos.count; i++) fade[i] = THREE.MathUtils.smoothstep(t[i], lo, hi);
    }
    mesh.geometry.setAttribute('handFade', new THREE.BufferAttribute(fade, 1));
  }

  /** Copy the tracked joint poses (hand-space) onto the bones. */
  update(joints) {
    const bones = this.bones;
    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i];
      if (!bone) continue;
      const j = joints[HAND_JOINTS[i]];
      if (j && j.visible) {
        bone.position.copy(j.position);
        bone.quaternion.copy(j.quaternion);
      }
    }
  }

  /** state: 0 idle, 1 hovering, 2 grabbing. */
  setState(state, dt) {
    const target = state === 2 ? 0.5 : state === 1 ? 0.3 : 0;
    this.glow += (target - this.glow) * Math.min(1, dt * 14);
    this.material.userData.glow.value.copy(state === 2 ? GLOW_GRAB : GLOW_HOVER).multiplyScalar(this.glow);
  }
}

const handMeshes = { left: null, right: null };
let handsPromise = null;
/** Holds preloaded hands that are not attached to a tracked hand (kept in the scene for the shader warm-up). */
const handPark = new THREE.Group();
handPark.name = 'hand-park';

function loadHands() {
  if (!handsPromise) {
    handsPromise = loadAddons().then((addons) => {
      if (!addons) return null;
      const loader = new addons.GLTFLoader();
      const one = (side) => new Promise((resolve) => {
        loader.load(`${HAND_PATH}${side}.glb`, (gltf) => {
          try {
            const h = new HandMesh(gltf, side);
            handMeshes[side] = h;
            handPark.add(h.root);
          } catch (e) { console.warn('Mano non disponibile:', e); }
          resolve();
        }, undefined, (e) => { console.warn('Modello mano non caricato:', e && e.message ? e.message : e); resolve(); });
      });
      return Promise.all([one('left'), one('right')]);
    });
  }
  return handsPromise;
}

/**
 * Per-slot model manager. `grip` gets the controller model, `hand` the skinned hand.
 * Exposes `controllerReady` / `handReady` so the caller can hide its fallback visuals.
 */
export class InputModels {
  constructor(grip, hand) {
    this.grip = grip;
    this.hand = hand;
    this.controllerRoot = new THREE.Group();
    this.controllerRoot.name = 'controller-model';
    grip.add(this.controllerRoot);
    this.handModel = new THREE.Group();
    this.handModel.name = 'hand-model';
    hand.add(this.handModel);
    this.controllerReady = false;
    this.handMesh = null; // the HandMesh currently attached to this slot
    this.connectionId = 0;
    this.controllerModel = null;
    InputModels.all.add(this);
  }

  get handReady() { return this.handMesh !== null; }

  /**
   * Download the hand models (and the loaders) ahead of the session. Returns the
   * group holding them: add it to the scene before compiling shaders.
   */
  static preload() { return loadHands().then(() => handPark); }

  connected(source) {
    const id = ++this.connectionId;
    if (source.hand) {
      const side = source.handedness === 'left' ? 'left' : 'right';
      loadHands().then(() => { if (id === this.connectionId) this.attachHand(side); });
    } else {
      loadAddons().then((addons) => { if (addons && id === this.connectionId) this.setupController(addons, source, id); });
    }
  }

  disconnected() {
    this.connectionId++;
    this.controllerReady = false;
    this.detachHand();
  }

  attachHand(side) {
    const h = handMeshes[side];
    if (!h) return;
    // The same hand may still be attached to the other slot for a frame (sources swapped).
    for (const m of InputModels.all) if (m !== this && m.handMesh === h) m.detachHand();
    this.handModel.add(h.root);
    h.root.visible = true;
    h.glow = 0;
    h.material.userData.glow.value.setRGB(0, 0, 0);
    this.handMesh = h;
  }

  detachHand() {
    const h = this.handMesh;
    if (!h) return;
    h.root.visible = false;
    handPark.add(h.root);
    this.handMesh = null;
  }

  setupController(addons, source, id) {
    if (!controllerFactory) {
      controllerFactory = new addons.XRControllerModelFactory(null, (scene) => {
        // Fired for every loaded controller: find the manager that owns it.
        for (const m of InputModels.all) {
          if (m.controllerModel && scene.parent === m.controllerModel) m.onControllerLoaded(scene);
        }
      });
      controllerFactory.setPath(PROFILES_PATH);
    }
    if (!this.controllerModel) {
      // The factory listens for 'connected' on the grip; we already missed this
      // connection, so replay it to the model's listener.
      this.controllerModel = controllerFactory.createControllerModel(this.grip);
      this.controllerRoot.add(this.controllerModel);
      if (id === this.connectionId) this.grip.dispatchEvent({ type: 'connected', data: source });
    }
  }

  onControllerLoaded(scene) {
    // The profile models ship PBR materials: swap them for the cheap toy shader
    // (same texture, no shadows) so controllers cost what everything else costs.
    const swapped = new Map();
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false; o.receiveShadow = false;
      const src = o.material;
      if (!src || !src.isMeshStandardMaterial) return;
      let mat = swapped.get(src);
      if (!mat) {
        mat = new ToyMaterial({ color: src.color, map: src.map, gloss: 0.3, rim: 0.6, shadow: false, transparent: src.transparent, opacity: src.opacity, side: src.side });
        swapped.set(src, mat);
      }
      o.material = mat;
    });
    const id = this.connectionId;
    const show = () => {
      scene.visible = true;
      if (id === this.connectionId && scene.parent === this.controllerModel) this.controllerReady = true;
    };
    // Compile its shaders off the render path first (the primitive fallback is shown meanwhile).
    if (InputModels.prepare) {
      scene.visible = false;
      Promise.resolve().then(() => InputModels.prepare(scene)).then(show, show);
    } else show();
  }

  /** Per-frame hand update: joints → bones, hover / grab glow. */
  updateHand(joints, state, dt) {
    const h = this.handMesh;
    if (!h) return;
    h.update(joints);
    h.setState(state, dt);
  }
}
InputModels.all = new Set();
/** Optional async hook (set by main.js): compile an object's shaders before it is first drawn. */
InputModels.prepare = null;

// ---------- Pointer (straight ray + reticle) ----------
const RAY_SIDES = 6;
const RAY_R0 = 0.0021; // radius at the hand (≈ 4 mm wide)
const RAY_R1 = 0.0009;

/** Unit ray along -Z (z 0 → -1), a thin tapered tube with the alpha profile baked into vertex colours. */
function rayGeometry(profile) {
  const rings = profile.length;
  const pos = new Float32Array(rings * RAY_SIDES * 3);
  const col = new Float32Array(rings * RAY_SIDES * 4);
  for (let r = 0; r < rings; r++) {
    const [t, alpha] = profile[r];
    const radius = RAY_R0 + (RAY_R1 - RAY_R0) * t;
    for (let s = 0; s < RAY_SIDES; s++) {
      const a = (s / RAY_SIDES) * Math.PI * 2;
      const i = r * RAY_SIDES + s;
      pos[i * 3] = Math.cos(a) * radius; pos[i * 3 + 1] = Math.sin(a) * radius; pos[i * 3 + 2] = -t;
      col[i * 4] = 1; col[i * 4 + 1] = 1; col[i * 4 + 2] = 1; col[i * 4 + 3] = alpha;
    }
  }
  const idx = [];
  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < RAY_SIDES; s++) {
      const a = r * RAY_SIDES + s, b = r * RAY_SIDES + (s + 1) % RAY_SIDES, c = a + RAY_SIDES, d = b + RAY_SIDES;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -0.5), 0.6);
  return g;
}
let aimGeo = null, idleGeo = null, reticleGeo = null;
const AIM_ALPHA = 0.8, IDLE_ALPHA = 0.32;
const _zAxis = new THREE.Vector3(0, 0, -1);

/**
 * The pointing ray of one hand / controller.
 *  - aim(): a clear straight ray from the hand to what it points at (UI or a
 *    grabbable object), with an optional reticle on the target;
 *  - idle(): a short faint stub that only shows where the controller points.
 */
export class Pointer {
  constructor() {
    if (!aimGeo) {
      aimGeo = rayGeometry([[0, 0], [0.04, AIM_ALPHA], [0.9, AIM_ALPHA * 0.8], [1, AIM_ALPHA * 0.45]]);
      idleGeo = rayGeometry([[0, 0], [0.15, IDLE_ALPHA], [0.5, IDLE_ALPHA * 0.5], [1, 0]]);
      reticleGeo = new THREE.RingGeometry(0.011, 0.017, 28);
    }
    this.ray = new THREE.Mesh(aimGeo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, fog: false,
    }));
    this.ray.frustumCulled = false;
    this.ray.visible = false;
    this.ray.renderOrder = 12;
    this.ray.name = 'pointer-ray';
    // Facts for tests / debugging: world-space ends, width at the hand, peak alpha.
    this.ray.userData.ray = { start: new THREE.Vector3(), end: new THREE.Vector3(), width: RAY_R0 * 2, alpha: 0, mode: 'none' };

    this.reticle = new THREE.Mesh(
      reticleGeo,
      new THREE.MeshBasicMaterial({ color: 0xffc66d, transparent: true, opacity: 0.95, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false, fog: false }),
    );
    this.reticle.visible = false;
    this.reticle.renderOrder = 13;
    this.reticle.name = 'pointer-reticle';
  }

  get objects() { return [this.ray, this.reticle]; }
  /** @deprecated old name of the ray mesh */
  get ribbon() { return this.ray; }

  hide() { this.ray.visible = false; this.reticle.visible = false; this.ray.userData.ray.mode = 'none'; }

  place(origin, direction, length, geo, color, mode, alpha) {
    const ray = this.ray;
    if (ray.geometry !== geo) ray.geometry = geo;
    ray.position.copy(origin);
    ray.quaternion.setFromUnitVectors(_zAxis, direction);
    ray.scale.set(1, 1, length);
    ray.material.color.copy(color);
    ray.visible = true;
    const info = ray.userData.ray;
    info.start.copy(origin);
    info.end.copy(direction).multiplyScalar(length).add(origin);
    info.alpha = alpha;
    info.mode = mode;
  }

  /** Ray to a target `distance` away; `reticle` draws a ring there, facing `eye`. */
  aim(origin, direction, distance, color, reticle = false, eye = null) {
    this.place(origin, direction, Math.max(0.02, distance), aimGeo, color, 'aim', AIM_ALPHA);
    if (reticle && eye) {
      const r = this.reticle;
      r.position.copy(this.ray.userData.ray.end);
      r.lookAt(eye);
      r.scale.setScalar(Math.max(0.4, eye.distanceTo(r.position)) * 0.9);
      r.material.color.copy(color);
      r.visible = true;
    } else this.reticle.visible = false;
  }

  /** Short faint stub (nothing under the ray). */
  idle(origin, direction, color, length = 0.3) {
    this.place(origin, direction, length, idleGeo, color, 'idle', IDLE_ALPHA);
    this.reticle.visible = false;
  }
}

// ---------- Hover outline ----------
const OUTLINE_WIDTH = 0.0035; // metres
const OUTLINE_NEAR = 0xffffff;
const OUTLINE_FAR = 0xffedb5;
let outlineDummy = null;
let outlineNear = null, outlineFar = null; // shared by every outline: one shader, compiled in the warm-up
const _size = new THREE.Vector3(), _center = new THREE.Vector3(), _scale = new THREE.Vector3();

/**
 * Cartoon outline (inverted hull) around one object: back faces of a slightly
 * larger copy, drawn with the object's own geometry. It does not touch the
 * object's materials, so it works with any shading and never washes colours out.
 */
export class HoverOutline {
  constructor(scene) {
    if (!outlineDummy) {
      outlineDummy = new THREE.BufferGeometry();
      outlineDummy.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
      // Normals too: three compiles a different shader variant for geometry with / without them.
      outlineDummy.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(9), 3));
    }
    if (!outlineNear) {
      outlineNear = new THREE.MeshBasicMaterial({ color: OUTLINE_NEAR, side: THREE.BackSide, toneMapped: false, fog: false });
      outlineFar = new THREE.MeshBasicMaterial({ color: OUTLINE_FAR, side: THREE.BackSide, toneMapped: false, fog: false });
    }
    this.group = new THREE.Group();
    this.group.name = 'hover-outline';
    this.pool = [];
    this.count = 0;
    this.target = null;
    this.distant = false;
    this.makeShell(); // one shell exists from the start so its shader is part of the warm-up
    scene.add(this.group);
  }

  makeShell() {
    const m = new THREE.Mesh(outlineDummy, outlineNear);
    m.matrixAutoUpdate = false;
    m.visible = false;
    m.frustumCulled = false;
    m.userData.source = null;
    m.userData.fix = new THREE.Matrix4();
    this.pool.push(m);
    this.group.add(m);
    return m;
  }

  /** Outline `root` (a mesh or a group of meshes), or nothing. */
  set(root, distant = false) {
    if (distant !== this.distant) {
      this.distant = distant;
      const material = distant ? outlineFar : outlineNear;
      for (const shell of this.pool) shell.material = material;
    }
    if (root === this.target) return;
    this.target = root;
    let n = 0;
    if (root) {
      root.traverse((o) => {
        if (!o.isMesh || !o.geometry || o.isSkinnedMesh || o.isInstancedMesh) return;
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        if (mat && mat.transparent && o !== root) return; // labels, glows
        const g = o.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        g.boundingBox.getSize(_size);
        if (Math.min(_size.x, _size.y, _size.z) < 1e-4 && o !== root) return; // flat decals
        g.boundingBox.getCenter(_center);
        const shell = this.pool[n] || this.makeShell();
        shell.material = this.distant ? outlineFar : outlineNear;
        n++;
        shell.geometry = g;
        shell.userData.source = o;
        // Grow by the outline width on every side, about the geometry's centre.
        o.getWorldScale(_scale);
        _scale.set(
          1 + (2 * OUTLINE_WIDTH) / Math.max(1e-4, _size.x * Math.abs(_scale.x)),
          1 + (2 * OUTLINE_WIDTH) / Math.max(1e-4, _size.y * Math.abs(_scale.y)),
          1 + (2 * OUTLINE_WIDTH) / Math.max(1e-4, _size.z * Math.abs(_scale.z)),
        );
        shell.userData.fix.makeScale(_scale.x, _scale.y, _scale.z).setPosition(
          _center.x * (1 - _scale.x), _center.y * (1 - _scale.y), _center.z * (1 - _scale.z),
        );
      });
    }
    for (let i = n; i < this.count; i++) {
      const shell = this.pool[i];
      shell.visible = false;
      shell.geometry = outlineDummy; // do not keep level geometry alive
      shell.userData.source = null;
    }
    this.count = n;
    this.update();
  }

  /** Follow the object (call after the physics sync, before rendering). */
  update() {
    for (let i = 0; i < this.count; i++) {
      const shell = this.pool[i];
      const src = shell.userData.source;
      let shown = !!src;
      for (let o = src; o && shown; o = o.parent) if (!o.visible) shown = false;
      shell.visible = shown;
      if (!shown) continue;
      src.updateWorldMatrix(true, false);
      shell.matrix.multiplyMatrices(src.matrixWorld, shell.userData.fix);
      shell.matrixWorldNeedsUpdate = true;
    }
  }
}

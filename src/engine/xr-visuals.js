import * as THREE from 'three';

/**
 * Visuals for XR input: realistic controller / hand models (loaded lazily from
 * the vendored WebXR input profiles, with a graceful fallback to simple shapes)
 * and the distance-grab pointer (curved, fading ribbon + reticle).
 */

// Resolved against the page, so it works from GitHub Pages sub-paths and offline.
export const PROFILES_PATH = 'assets/input-profiles';
const HAND_PATH = PROFILES_PATH + '/generic-hand/';

// ---------- Lazy addon loading ----------
let addonsPromise = null;
function loadAddons() {
  if (!addonsPromise) {
    addonsPromise = Promise.all([
      import('../../lib/addons/webxr/XRControllerModelFactory.js'),
      import('../../lib/addons/webxr/XRHandMeshModel.js'),
      import('../../lib/addons/loaders/GLTFLoader.js'),
    ]).then(([c, h, g]) => ({
      XRControllerModelFactory: c.XRControllerModelFactory,
      XRHandMeshModel: h.XRHandMeshModel,
      GLTFLoader: g.GLTFLoader,
    })).catch((e) => { console.warn('Modelli XR non disponibili:', e); return null; });
  }
  return addonsPromise;
}

let controllerFactory = null;
const handGltfCache = {}; // url -> gltf (shared with XRHandMeshModel's customCache format)
const handGltfPending = {};

function loadHandGltf(addons, handedness) {
  const url = `${HAND_PATH}${handedness}.glb`;
  if (handGltfCache[url]) return Promise.resolve(handGltfCache[url]);
  if (!handGltfPending[url]) {
    handGltfPending[url] = new Promise((resolve) => {
      const loader = new addons.GLTFLoader();
      loader.load(url, (gltf) => { handGltfCache[url] = gltf; resolve(gltf); }, undefined, (e) => {
        console.warn('Modello mano non caricato:', e && e.message ? e.message : e);
        resolve(null);
      });
    });
  }
  return handGltfPending[url];
}

/** Object3D whose world-matrix update drives the skinned hand mesh (like three's XRHandModel). */
class HandModel extends THREE.Object3D {
  constructor() { super(); this.motionController = null; }
  updateMatrixWorld(force) {
    super.updateMatrixWorld(force);
    if (this.motionController) this.motionController.updateMesh();
  }
}

const HAND_COLOR = new THREE.Color(0xe6ebf2);
const GLOW_HOVER = new THREE.Color(0x6fd3ff);
const GLOW_GRAB = new THREE.Color(0xffb347);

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
    this.handModel = new HandModel();
    this.handModel.name = 'hand-model';
    hand.add(this.handModel);
    this.controllerReady = false;
    this.handReady = false;
    this.handMaterial = null;
    this.connectionId = 0;
    this.controllerModel = null;
    this._glow = 0;
    InputModels.all.add(this);
  }

  connected(source) {
    const id = ++this.connectionId;
    loadAddons().then((addons) => {
      if (!addons || id !== this.connectionId) return;
      if (source.hand) this.setupHand(addons, source, id);
      else this.setupController(addons, source, id);
    });
  }

  disconnected() {
    this.connectionId++;
    this.controllerReady = false;
    this.handReady = false;
    this.handModel.clear();
    this.handModel.motionController = null;
    this.handMaterial = null;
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
    scene.traverse((o) => {
      if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; }
    });
    this.controllerReady = true;
  }

  setupHand(addons, source, id) {
    const handedness = source.handedness === 'left' ? 'left' : 'right';
    loadHandGltf(addons, handedness).then((gltf) => {
      if (!gltf || id !== this.connectionId) return;
      const url = `${HAND_PATH}${handedness}.glb`;
      this.handModel.clear();
      try {
        this.handModel.motionController = new addons.XRHandMeshModel(
          this.handModel, this.hand, HAND_PATH, handedness, null,
          (object) => this.onHandLoaded(object), { [url]: gltf },
        );
      } catch (e) {
        console.warn('Mano non disponibile:', e);
        this.handModel.motionController = null;
      }
    });
  }

  onHandLoaded(object) {
    const mesh = object.getObjectByProperty('type', 'SkinnedMesh');
    if (!mesh) return;
    // Light "lab glove" look; emissive is used for hover / grab feedback.
    const mat = new THREE.MeshStandardMaterial({ color: HAND_COLOR, roughness: 0.62, metalness: 0.0, emissive: 0x000000 });
    mesh.material = mat;
    mesh.receiveShadow = false;
    mesh.castShadow = false; // shadows are redrawn on demand; a moving hand would leave a stale shadow
    this.handMaterial = mat;
    this.handReady = true;
  }

  /** state: 0 idle, 1 hovering, 2 grabbing. */
  setHandState(state, dt) {
    const mat = this.handMaterial;
    if (!mat) return;
    const target = state === 2 ? 0.35 : state === 1 ? 0.18 : 0;
    this._glow += (target - this._glow) * Math.min(1, dt * 14);
    mat.emissive.copy(state === 2 ? GLOW_GRAB : GLOW_HOVER);
    mat.emissiveIntensity = this._glow;
  }
}
InputModels.all = new Set();

// ---------- Pointer (curved fading ribbon + reticle) ----------
const SEGMENTS = 24;
const _p0 = new THREE.Vector3(), _p1 = new THREE.Vector3(), _p2 = new THREE.Vector3();
const _pt = new THREE.Vector3(), _tan = new THREE.Vector3(), _toEye = new THREE.Vector3(), _side = new THREE.Vector3();
const _prev = new THREE.Vector3();

export class Pointer {
  constructor() {
    const n = SEGMENTS + 1;
    const geom = new THREE.BufferGeometry();
    this.positions = new Float32Array(n * 2 * 3);
    this.colors = new Float32Array(n * 2 * 4);
    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.colors, 4);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('position', posAttr);
    geom.setAttribute('color', colAttr);
    const idx = [];
    for (let i = 0; i < SEGMENTS; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, b, c, b, d, c);
    }
    geom.setIndex(idx);
    this.ribbon = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    }));
    this.ribbon.frustumCulled = false;
    this.ribbon.visible = false;
    this.ribbon.renderOrder = 10;
    this.ribbon.name = 'pointer-ray';

    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.011, 0.017, 28),
      new THREE.MeshBasicMaterial({ color: 0xffc66d, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false }),
    );
    this.reticle.visible = false;
    this.reticle.renderOrder = 11;
    this.reticle.name = 'pointer-reticle';
    this.time = 0;
  }

  get objects() { return [this.ribbon, this.reticle]; }

  hide() { this.ribbon.visible = false; this.reticle.visible = false; }

  /**
   * Draw a ray. If `target` is given the ray bends onto it (distance-grab lock-on)
   * and a reticle is shown; otherwise a short straight ray fades out.
   */
  update(origin, direction, target, eye, dt, color, idleLength = 0.7) {
    this.time += dt;
    const locked = !!target;
    _p0.copy(origin);
    if (locked) {
      _p2.copy(target);
      const d = _p0.distanceTo(_p2);
      _p1.copy(direction).multiplyScalar(d * 0.5).add(_p0);
    } else {
      _p2.copy(direction).multiplyScalar(idleLength).add(_p0);
      _p1.addVectors(_p0, _p2).multiplyScalar(0.5);
    }
    const pos = this.positions, col = this.colors;
    const r = color.r, g = color.g, b = color.b;
    const width0 = 0.0045, width1 = locked ? 0.0022 : 0.0012;
    for (let i = 0; i <= SEGMENTS; i++) {
      const t = i / SEGMENTS;
      bezier(_pt, _p0, _p1, _p2, t);
      if (i === 0) { bezier(_tan, _p0, _p1, _p2, 1 / SEGMENTS).sub(_pt); } else _tan.subVectors(_pt, _prev);
      _prev.copy(_pt);
      _toEye.subVectors(eye, _pt);
      _side.crossVectors(_tan, _toEye);
      const len = _side.length();
      if (len > 1e-8) _side.multiplyScalar(1 / len); else _side.set(1, 0, 0);
      const w = (width0 + (width1 - width0) * t) * 0.5;
      const o = i * 6;
      pos[o] = _pt.x - _side.x * w; pos[o + 1] = _pt.y - _side.y * w; pos[o + 2] = _pt.z - _side.z * w;
      pos[o + 3] = _pt.x + _side.x * w; pos[o + 4] = _pt.y + _side.y * w; pos[o + 5] = _pt.z + _side.z * w;
      // Alpha: fade in from the hand, fade out at the end when idle.
      let a;
      if (locked) a = 0.25 + 0.6 * smooth(Math.min(1, t * 1.6)) - 0.15 * Math.max(0, t - 0.9) * 10;
      else a = 0.4 * smooth(Math.min(1, t * 6)) * (1 - smooth(t));
      const c = i * 8;
      col[c] = r; col[c + 1] = g; col[c + 2] = b; col[c + 3] = a;
      col[c + 4] = r; col[c + 5] = g; col[c + 6] = b; col[c + 7] = a;
    }
    const geom = this.ribbon.geometry;
    geom.attributes.position.needsUpdate = true;
    geom.attributes.color.needsUpdate = true;
    this.ribbon.visible = true;

    if (locked) {
      this.reticle.visible = true;
      this.reticle.position.copy(_p2);
      this.reticle.lookAt(eye);
      const s = 1 + 0.12 * Math.sin(this.time * 7);
      const dist = Math.max(0.4, eye.distanceTo(_p2));
      this.reticle.scale.setScalar(s * dist * 0.9);
      this.reticle.material.color.copy(color);
    } else this.reticle.visible = false;
  }
}

function bezier(out, a, b, c, t) {
  const u = 1 - t;
  out.set(
    u * u * a.x + 2 * u * t * b.x + t * t * c.x,
    u * u * a.y + 2 * u * t * b.y + t * t * c.y,
    u * u * a.z + 2 * u * t * b.z + t * t * c.z,
  );
  return out;
}
function smooth(t) { return t * t * (3 - 2 * t); }

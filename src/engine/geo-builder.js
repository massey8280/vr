import * as THREE from 'three';
import { mergeGeometries } from '../../lib/addons/BufferGeometryUtils.js';
import { bakeLight } from './toy.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _nv = new THREE.Vector3();
const _lit = new THREE.Color();

/**
 * Collects many small static primitives and merges them into ONE mesh with
 * per-vertex colours, so a whole shelf of jars costs a single draw call.
 *
 *   const b = new GeoBuilder();
 *   b.add(new THREE.BoxGeometry(1, 1, 1), 0xff0000, [0, 1, 0], [0, 0.3, 0]);
 *   const mesh = b.build(material); // material must have vertexColors: true
 */
export class GeoBuilder {
  /**
   * @param bake  true: vertex colours are albedo × the toy lighting (see bakeLight),
   *              so the mesh can be drawn unlit with MeshBasicMaterial.
   * @param alpha true: RGBA vertex colours (for soft blobs / fades; transparent material).
   * @param ao    optional function(worldPos, worldNormal) -> 0..1 multiplied into baked colours.
   */
  constructor({ bake = false, alpha = false, ao = null } = {}) {
    this.parts = [];
    this.bake = bake;
    this.alpha = alpha;
    this.ao = ao;
  }

  get empty() { return this.parts.length === 0; }

  /**
   * @param geo   geometry (consumed: it is transformed in place and disposed on build)
   * @param color hex / THREE.Color, or function(worldPos: Vector3) -> hex for gradients
   * @param pos   [x,y,z]
   * @param rot   [x,y,z] euler radians
   * @param scale [x,y,z] (negative values flip the faces inside out)
   * @param opts  { unlit: true } keeps the colour as is in a baked builder (sky, lamps);
   *              { flat: 0..1 } blends the baked shading towards the plain colour;
   *              { ao: number | function(worldPos, worldNormal) } extra baked occlusion;
   *              { alpha: number | function(worldPos) } for alpha builders.
   */
  add(geo, color, pos = null, rot = null, scale = null, opts = null) {
    _p.set(0, 0, 0); _e.set(0, 0, 0); _s.set(1, 1, 1);
    if (pos) _p.set(pos[0], pos[1], pos[2]);
    if (rot) _e.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    if (scale) _s.set(scale[0], scale[1], scale[2]);
    _q.setFromEuler(_e);
    _m.compose(_p, _q, _s);
    return this.addMatrix(geo, color, _m, opts);
  }

  addMatrix(geo, color, matrix, opts = null) {
    geo.applyMatrix4(matrix);
    const srcColor = geo.attributes.color || null; // e.g. softBlob() brings its own RGBA
    for (const name of Object.keys(geo.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'uv') geo.deleteAttribute(name);
    }
    geo.morphAttributes = {};
    const pos = geo.attributes.position;
    const n = pos.count;
    if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
    if (!geo.attributes.normal) geo.computeVertexNormals();
    if (!geo.index) {
      const idx = new (n > 65535 ? Uint32Array : Uint16Array)(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    const stride = this.alpha ? 4 : 3;
    const col = new Float32Array(n * stride);
    const fn = typeof color === 'function' ? color : null;
    if (!fn && color != null) _c.set(color);
    const bake = this.bake && !(opts && opts.unlit);
    const nor = geo.attributes.normal;
    const aoOpt = opts ? opts.ao : undefined;
    const aoFn = typeof aoOpt === 'function' ? aoOpt : null;
    const aoK = typeof aoOpt === 'number' ? aoOpt : 1;
    const flatK = opts && opts.flat ? opts.flat : 0;
    const alphaOpt = opts ? opts.alpha : undefined;
    const alphaFn = typeof alphaOpt === 'function' ? alphaOpt : null;
    for (let i = 0; i < n; i++) {
      _v.fromBufferAttribute(pos, i);
      if (fn) _c.set(fn(_v));
      else if (color == null && srcColor) _c.setRGB(srcColor.getX(i), srcColor.getY(i), srcColor.getZ(i));
      let out = _c;
      if (bake) {
        _nv.fromBufferAttribute(nor, i).normalize();
        let ao = aoK;
        if (aoFn) ao *= aoFn(_v, _nv);
        if (this.ao) ao *= this.ao(_v, _nv);
        out = bakeLight(_lit, _c, _nv.x, _nv.y, _nv.z, 1);
        // flat: 0 = full shading, 1 = pure albedo (big calm surfaces keep their colour).
        if (flatK > 0) out.lerp(_c, flatK);
        if (ao !== 1) out.multiplyScalar(ao);
      }
      col[i * stride] = out.r; col[i * stride + 1] = out.g; col[i * stride + 2] = out.b;
      if (this.alpha) {
        col[i * stride + 3] = alphaFn ? alphaFn(_v) : (typeof alphaOpt === 'number' ? alphaOpt : (srcColor && srcColor.itemSize === 4 ? srcColor.getW(i) : 1));
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, stride));
    geo.groups = [];
    this.parts.push(geo);
    return geo;
  }

  /** Merge everything added so far into one BufferGeometry (or null if nothing was added). */
  buildGeometry() {
    if (!this.parts.length) return null;
    // Mixed index widths are fine: mergeGeometries rebuilds the index.
    const merged = mergeGeometries(this.parts, false);
    for (const p of this.parts) p.dispose();
    this.parts = [];
    if (!merged) return null;
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    return merged;
  }

  /** Merge everything added so far into one Mesh (or null if nothing was added). */
  build(material, name = '') {
    const merged = this.buildGeometry();
    if (!merged) return null;
    const mesh = new THREE.Mesh(merged, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
  }

  /** Number of triangles added so far (budget checks). */
  get triangles() {
    let n = 0;
    for (const p of this.parts) n += (p.index ? p.index.count : p.attributes.position.count) / 3;
    return n;
  }
}

/** Remaps a geometry's 0..1 UVs into a sub-rectangle of an atlas (pixel coords, y down). */
export function atlasUV(geo, rect, atlasSize = 1024) {
  const [x, y, w, h] = rect;
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    uv.setXY(i, (x + u * w) / atlasSize, 1 - (y + (1 - v) * h) / atlasSize);
  }
  return geo;
}

/** Scales a geometry's UVs (for tiling textures over big surfaces). */
export function scaleUV(geo, su, sv) {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  return geo;
}

/** Small deterministic PRNG (mulberry32) so the room looks the same every time. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

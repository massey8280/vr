import * as THREE from 'three';
import { GeoBuilder, atlasUV, rng } from '../engine/geo-builder.js';
import { decalAtlas, windowViewTexture, ATLAS } from './textures.js';

// Room dressing for the laboratory: everything here is decorative, static and
// hidden in mixed reality. Hundreds of primitives end up in ~9 draw calls:
// one merged mesh per material (wood, metal, glossy, matte, glass, glow,
// decals) plus an instanced mesh for the clock hands.

const _m = new THREE.Matrix4();
const _lm = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

const glowC = (hex, k) => new THREE.Color(hex).multiplyScalar(k);

/** Places geometry in a local frame (e.g. "on the back wall": u = along wall, y = up, w = out of wall). */
class Frame {
  constructor(x = 0, z = 0, ry = 0) {
    this.m = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(1, 1, 1));
  }
  add(builder, geo, color, pos = [0, 0, 0], rot = null, scale = null) {
    _p.set(pos[0], pos[1], pos[2]);
    _e.set(rot ? rot[0] || 0 : 0, rot ? rot[1] || 0 : 0, rot ? rot[2] || 0 : 0);
    _q.setFromEuler(_e);
    if (scale) _s.set(scale[0], scale[1], scale[2]); else _s.set(1, 1, 1);
    _lm.compose(_p, _q, _s);
    _m.multiplyMatrices(this.m, _lm);
    return builder.addMatrix(geo, color, _m);
  }
  box(b, w, h, d, color, pos, rot) { return this.add(b, new THREE.BoxGeometry(w, h, d), color, pos, rot); }
  cyl(b, rt, rb, h, color, pos, rot, seg = 16, open = false) { return this.add(b, new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), color, pos, rot); }
}

export function buildLabDressing(mats, { room, H, TABLE }) {
  const group = new THREE.Group();
  group.name = 'labDressing';
  const B = {
    wood: new GeoBuilder(), metal: new GeoBuilder(), glossy: new GeoBuilder(), matte: new GeoBuilder(),
    glass: new GeoBuilder(), glow: new GeoBuilder(), decal: new GeoBuilder(), view: new GeoBuilder(),
  };
  const r = rng(2024);
  const atlas = decalAtlas();

  const back = new Frame(0, -room, 0);              // u → +x, out → +z
  const front = new Frame(0, room, Math.PI);         // u → -x, out → -z
  const left = new Frame(-room, 0, Math.PI / 2);     // u → -z, out → +x
  const right = new Frame(room, 0, -Math.PI / 2);    // u → +z, out → -x

  const decal = (f, rect, w, h, pos, tint = 0xffffff, circle = false) => {
    const geo = circle ? new THREE.CircleGeometry(w / 2, 40) : new THREE.PlaneGeometry(w, h);
    atlasUV(geo, rect, ATLAS.size);
    f.add(B.decal, geo, tint, pos);
  };

  // ---------- Reusable little props ----------
  const LIQUIDS = [0x46d17a, 0x3fb7ff, 0xff7a3d, 0xc65bff, 0xffd84a, 0xff4d6d, 0x5ef2d6];
  const jar = (f, u, y, w, rad, h, { liquid = null, fill = 0.6, glow = false, lid = 0x8a6a48 } = {}) => {
    f.cyl(B.glass, rad, rad, h, 0xdff2ff, [u, y + h / 2, w], null, 14);
    if (liquid !== null) {
      const lh = h * fill;
      f.cyl(glow ? B.glow : B.glossy, rad * 0.9, rad * 0.9, lh, glow ? glowC(liquid, 1.2) : liquid, [u, y + lh / 2 + 0.004, w], null, 12);
    }
    if (lid !== null) f.cyl(B.matte, rad * 1.02, rad * 1.02, 0.02, lid, [u, y + h + 0.01, w], null, 14);
  };
  const flask = (f, u, y, w, s, liquid, glowing) => {
    // Erlenmeyer profile (radius, height) scaled by s
    const pts = [[0.001, 0], [0.07, 0], [0.075, 0.01], [0.03, 0.12], [0.022, 0.13], [0.022, 0.19], [0.026, 0.2]].map(([x, yy]) => new THREE.Vector2(x * s, yy * s));
    f.add(B.glass, new THREE.LatheGeometry(pts, 14), 0xe6f6ff, [u, y, w]);
    const lp = [[0.001, 0.004], [0.066, 0.004], [0.07, 0.012], [0.047, 0.07], [0.001, 0.07]].map(([x, yy]) => new THREE.Vector2(x * s, yy * s));
    f.add(glowing ? B.glow : B.glossy, new THREE.LatheGeometry(lp, 12), glowing ? glowC(liquid, 1.25) : liquid, [u, y, w]);
  };
  const bottle = (f, u, y, w, rad, h, color) => {
    f.cyl(B.glossy, rad, rad, h * 0.7, color, [u, y + h * 0.35, w], null, 12);
    f.cyl(B.glossy, rad * 0.4, rad, h * 0.15, color, [u, y + h * 0.775, w], null, 12);
    f.cyl(B.matte, rad * 0.42, rad * 0.42, h * 0.15, 0x2a2a2a, [u, y + h * 0.925, w], null, 10);
    f.box(B.matte, rad * 1.6, h * 0.25, 0.004, 0xf2ecd8, [u, y + h * 0.35, w + rad], null);
  };
  const BOOKS = [0x7a2a2a, 0x2a4a7a, 0x2f5f3a, 0x8a6a2a, 0x5a3a6a, 0x1f2f3f, 0xa0522d, 0x3b5b6b];
  const books = (f, u0, u1, y, w, depth) => {
    let u = u0;
    while (u < u1) {
      const t = 0.025 + r() * 0.03, h = 0.18 + r() * 0.1;
      if (u + t > u1) break;
      const lean = r() < 0.12 ? 0.18 : 0;
      f.box(B.matte, t, h, depth * (0.75 + r() * 0.2), BOOKS[Math.floor(r() * BOOKS.length)], [u + t / 2 + lean * h * 0.5, y + h / 2, w], [0, 0, -lean]);
      u += t + 0.002 + lean * h;
    }
  };
  /** Fills a shelf (u0..u1 at height y, centred at w) with a random mix of props. */
  const fillShelf = (f, u0, u1, y, w, depth, maxH) => {
    let u = u0 + 0.03;
    while (u < u1 - 0.08) {
      const k = r();
      if (k < 0.22) { const len = 0.15 + r() * 0.25; books(f, u, Math.min(u1, u + len), y, w, depth); u += len + 0.04; }
      else if (k < 0.55) {
        const rad = 0.035 + r() * 0.035, h = Math.min(maxH - 0.03, 0.1 + r() * 0.16);
        jar(f, u + rad, y, w, rad, h, { liquid: LIQUIDS[Math.floor(r() * LIQUIDS.length)], fill: 0.3 + r() * 0.55, glow: r() < 0.3 });
        u += rad * 2 + 0.03;
      } else if (k < 0.72) {
        flask(f, u + 0.06, y, w, 0.8 + r() * 0.4, LIQUIDS[Math.floor(r() * LIQUIDS.length)], r() < 0.4); u += 0.15;
      } else if (k < 0.88) {
        const rad = 0.03 + r() * 0.02, h = Math.min(maxH - 0.02, 0.16 + r() * 0.1);
        bottle(f, u + rad, y, w, rad, h, [0x5a2e16, 0x23512f, 0x2a3f6a, 0xeae6da][Math.floor(r() * 4)]); u += rad * 2 + 0.03;
      } else {
        const bw = 0.12 + r() * 0.12, bh = Math.min(maxH - 0.02, 0.08 + r() * 0.12);
        f.box(B.matte, bw, bh, depth * 0.7, [0xc9b38a, 0x8fa3a8, 0xd8cfc0, 0x9c7b5a][Math.floor(r() * 4)], [u + bw / 2, y + bh / 2, w], [0, (r() - 0.5) * 0.2, 0]);
        u += bw + 0.03;
      }
    }
  };
  const plant = (f, u, w, scale = 1) => {
    const s = scale;
    f.cyl(B.matte, 0.17 * s, 0.13 * s, 0.32 * s, 0xb0603a, [u, 0.16 * s, w], null, 16);
    f.cyl(B.matte, 0.18 * s, 0.18 * s, 0.035 * s, 0xa0522d, [u, 0.32 * s, w], null, 16);
    f.cyl(B.matte, 0.155 * s, 0.155 * s, 0.01, 0x3a2a1c, [u, 0.33 * s, w], null, 16);
    f.cyl(B.matte, 0.015 * s, 0.025 * s, 0.7 * s, 0x6a4a30, [u, 0.65 * s, w], null, 6);
    const greens = [0x3f7d3a, 0x4f8f3f, 0x2f6a35, 0x5a9a48];
    for (let i = 0; i < 9; i++) {
      const a = i * 2.4, rr = 0.08 + r() * 0.14, hy = 0.75 + r() * 0.5;
      f.add(B.matte, new THREE.IcosahedronGeometry((0.1 + r() * 0.07) * s, 0), greens[i % 4],
        [u + Math.cos(a) * rr * s, hy * s, w + Math.sin(a) * rr * s], [r() * 3, r() * 3, r() * 3], [1, 0.8, 1]);
    }
  };
  const snakePlant = (f, u, y, w, s = 1) => {
    f.cyl(B.glossy, 0.07 * s, 0.055 * s, 0.12 * s, 0xe8e2d4, [u, y + 0.06 * s, w], null, 12);
    for (let i = 0; i < 7; i++) {
      const a = i * 0.9 + r(), h = (0.22 + r() * 0.18) * s;
      f.add(B.matte, new THREE.ConeGeometry(0.025 * s, h, 4), i % 2 ? 0x4a7a3a : 0x6b8f3a,
        [u + Math.cos(a) * 0.025 * s, y + 0.12 * s + h / 2, w + Math.sin(a) * 0.025 * s], [Math.cos(a) * 0.15, a, Math.sin(a) * 0.15], [1, 1, 0.35]);
    }
  };

  // ================= BACK WALL: chalkboard, clock, lab counter =================
  {
    const f = back;
    // Chalkboard + frame + chalk tray
    const cu = -2.1, cy = 1.68, cw = 2.4, ch = 1.2;
    decal(f, ATLAS.chalkboard, cw, ch, [cu, cy, 0.025]);
    f.box(B.wood, cw + 0.12, 0.06, 0.04, 0x7a5236, [cu, cy + ch / 2 + 0.03, 0.02]);
    f.box(B.wood, cw + 0.12, 0.06, 0.04, 0x7a5236, [cu, cy - ch / 2 - 0.03, 0.02]);
    f.box(B.wood, 0.06, ch, 0.04, 0x7a5236, [cu - cw / 2 - 0.03, cy, 0.02]);
    f.box(B.wood, 0.06, ch, 0.04, 0x7a5236, [cu + cw / 2 + 0.03, cy, 0.02]);
    f.box(B.wood, cw, 0.025, 0.08, 0x6a4630, [cu, cy - ch / 2 - 0.07, 0.05]);
    const chalk = [0xf4f1e8, 0xf4f1e8, 0xffe58a, 0xffb0c8, 0xa8d8ff];
    for (let i = 0; i < chalk.length; i++) f.cyl(B.matte, 0.006, 0.006, 0.08, chalk[i], [cu - 0.9 + i * 0.13 + r() * 0.05, cy - ch / 2 - 0.05, 0.055], [0, r(), Math.PI / 2], 6);
    f.box(B.matte, 0.13, 0.03, 0.05, 0x3a3a44, [cu + 0.7, cy - ch / 2 - 0.042, 0.055]);
    f.box(B.matte, 0.13, 0.01, 0.05, 0xd8d2c4, [cu + 0.7, cy - ch / 2 - 0.022, 0.055]);
    // Brass plaque above it
    decal(f, ATLAS.plaque, 1.2, 0.2, [cu, cy + ch / 2 + 0.26, 0.02]);
    f.box(B.metal, 1.24, 0.24, 0.012, 0x7a5a2a, [cu, cy + ch / 2 + 0.26, 0.008]);

    // Wall clock (hands are an InstancedMesh, see below)
    const ku = 0.0, ky = 2.5;
    f.add(B.metal, new THREE.TorusGeometry(0.215, 0.022, 10, 40), 0x2a2a2e, [ku, ky, 0.035]);
    f.cyl(B.glossy, 0.22, 0.22, 0.03, 0x1e1e22, [ku, ky, 0.018], [Math.PI / 2, 0, 0], 32);
    decal(f, ATLAS.clock, 0.42, 0.42, [ku, ky, 0.036], 0xffffff, true);

    // Lab counter along the right half of the back wall
    const u0 = 0.9, u1 = 4.4, cl = u1 - u0, cc = (u0 + u1) / 2, dep = 0.62, ht = 0.92;
    f.box(B.matte, cl, 0.08, dep - 0.08, 0x2a2622, [cc, 0.04, dep / 2 - 0.04]);
    f.box(B.matte, cl, ht - 0.12, dep - 0.04, 0x5f7f6c, [cc, 0.08 + (ht - 0.12) / 2, dep / 2 - 0.02]);
    const doors = 6, dw = cl / doors;
    for (let i = 0; i < doors; i++) {
      const du = u0 + dw * (i + 0.5);
      f.box(B.matte, dw - 0.02, ht - 0.2, 0.014, 0x6f927c, [du, 0.1 + (ht - 0.2) / 2 + 0.01, dep - 0.03]);
      f.box(B.metal, 0.012, 0.11, 0.02, 0xc0c4c8, [du + (i % 2 ? -1 : 1) * (dw / 2 - 0.06), ht - 0.2, dep - 0.012]);
    }
    f.box(B.glossy, cl + 0.04, 0.04, dep + 0.02, 0x23262b, [cc, ht - 0.02, dep / 2]);
    f.box(B.glossy, cl, 0.32, 0.012, 0xe9e5da, [cc, ht + 0.16, 0.006]);
    const top = ht;
    // Microscope
    {
      const u = 1.25, w = 0.32;
      f.box(B.glossy, 0.16, 0.03, 0.2, 0x1e2024, [u, top + 0.015, w]);
      f.box(B.glossy, 0.05, 0.26, 0.05, 0xe8e4da, [u, top + 0.16, w - 0.06], [0.25, 0, 0]);
      f.box(B.glossy, 0.12, 0.012, 0.12, 0x1e2024, [u, top + 0.13, w + 0.01]);
      f.cyl(B.metal, 0.022, 0.022, 0.16, 0xd8d8dc, [u, top + 0.25, w + 0.02], [0.35, 0, 0], 12);
      f.cyl(B.metal, 0.016, 0.016, 0.05, 0x1e2024, [u, top + 0.34, w - 0.01], [0.35, 0, 0], 12);
      f.cyl(B.metal, 0.03, 0.03, 0.03, 0x1e2024, [u, top + 0.18, w + 0.04], null, 12);
    }
    // Bunsen burner with a little blue flame
    {
      const u = 1.75, w = 0.3;
      f.cyl(B.metal, 0.05, 0.055, 0.015, 0x2a2c30, [u, top + 0.008, w], null, 16);
      f.cyl(B.metal, 0.012, 0.012, 0.14, 0xc8a050, [u, top + 0.085, w], null, 10);
      f.add(B.glow, new THREE.ConeGeometry(0.012, 0.06, 8), glowC(0x5aa0ff, 1.4), [u, top + 0.185, w]);
      f.add(B.glow, new THREE.ConeGeometry(0.006, 0.03, 8), glowC(0xd0e8ff, 1.8), [u, top + 0.172, w]);
      // tripod + gauze + beaker
      for (let i = 0; i < 3; i++) { const a = i * 2.094; f.cyl(B.metal, 0.004, 0.004, 0.2, 0x303236, [u + Math.cos(a) * 0.08, top + 0.1, w + Math.sin(a) * 0.08], [Math.sin(a) * 0.25, 0, -Math.cos(a) * 0.25], 5); }
      f.cyl(B.metal, 0.07, 0.07, 0.006, 0x8a8a90, [u, top + 0.2, w], null, 16);
      jar(f, u, top + 0.203, w, 0.045, 0.1, { liquid: 0x3fb7ff, fill: 0.55, lid: null });
    }
    // Test-tube rack
    {
      const u = 2.3, w = 0.3;
      f.box(B.wood, 0.34, 0.02, 0.08, 0xb08860, [u, top + 0.01, w]);
      f.box(B.wood, 0.34, 0.015, 0.08, 0xb08860, [u, top + 0.09, w]);
      f.box(B.wood, 0.015, 0.1, 0.08, 0xb08860, [u - 0.165, top + 0.05, w]);
      f.box(B.wood, 0.015, 0.1, 0.08, 0xb08860, [u + 0.165, top + 0.05, w]);
      for (let i = 0; i < 6; i++) {
        const tu = u - 0.125 + i * 0.05, lc = LIQUIDS[i % LIQUIDS.length];
        f.cyl(B.glass, 0.011, 0.011, 0.16, 0xe6f6ff, [tu, top + 0.09, w], null, 8);
        const lh = 0.04 + r() * 0.07;
        f.cyl(i % 2 ? B.glow : B.glossy, 0.009, 0.009, lh, i % 2 ? glowC(lc, 1.2) : lc, [tu, top + 0.015 + lh / 2, w], null, 8);
      }
    }
    flask(f, 2.85, top, 0.32, 1.2, 0x46d17a, true);
    flask(f, 3.12, top, 0.28, 0.9, 0xff7a3d, false);
    jar(f, 3.42, top, 0.3, 0.06, 0.12, { liquid: 0xc65bff, fill: 0.4, glow: true, lid: null });
    jar(f, 3.6, top, 0.34, 0.04, 0.09, { liquid: 0xffd84a, fill: 0.7, lid: null });
    // Books lying flat
    const flat = [0x7a2a2a, 0x2a4a7a, 0x2f5f3a, 0x8a6a2a];
    for (let i = 0; i < 4; i++) f.box(B.matte, 0.24 - i * 0.015, 0.035, 0.18, flat[i], [4.0 + r() * 0.02, top + 0.0175 + i * 0.036, 0.3], [0, (r() - 0.5) * 0.3, 0]);

    // Wall shelves above the counter
    for (const sy of [1.48, 1.9]) {
      f.box(B.wood, 3.1, 0.03, 0.26, 0xd0a880, [2.65, sy, 0.13]);
      for (const bu of [1.3, 2.65, 4.0]) {
        f.box(B.metal, 0.02, 0.12, 0.02, 0x2a2c30, [bu, sy - 0.075, 0.01]);
        f.box(B.metal, 0.02, 0.02, 0.2, 0x2a2c30, [bu, sy - 0.03, 0.11]);
      }
      fillShelf(f, 1.1, 4.2, sy + 0.015, 0.13, 0.22, 0.38);
    }
  }

  // ================= LEFT WALL: tall windows, radiators, plants =================
  {
    const f = left;
    let wi = 0;
    for (const u of [3.2, 0.8, -1.6]) {
      const wy = 1.78, ww = 1.1, wh = 1.5;
      // panorama slice, brighter towards the top
      const pane = new THREE.PlaneGeometry(ww, wh, 1, 4);
      const uv = pane.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, (wi + 0.05 + uv.getX(i) * 0.9) / 3);
      wi++;
      f.add(B.view, pane, (v) => glowC(0xfff4e6, 1.35).lerp(glowC(0xffffff, 1.7), THREE.MathUtils.clamp((v.y - 1.0) / 1.55, 0, 1)), [u, wy, 0.004]);
      const FR = 0xe9e2d0;
      f.box(B.matte, ww + 0.16, 0.08, 0.09, FR, [u, wy + wh / 2 + 0.04, 0.045]);
      f.box(B.matte, ww + 0.16, 0.06, 0.09, FR, [u, wy - wh / 2 - 0.03, 0.045]);
      f.box(B.matte, 0.08, wh, 0.09, FR, [u - ww / 2 - 0.04, wy, 0.045]);
      f.box(B.matte, 0.08, wh, 0.09, FR, [u + ww / 2 + 0.04, wy, 0.045]);
      f.box(B.matte, 0.035, wh, 0.05, FR, [u, wy, 0.03]);
      for (const dy of [-0.25, 0.25]) f.box(B.matte, ww, 0.03, 0.05, FR, [u, wy + dy, 0.03]);
      f.box(B.glossy, ww + 0.3, 0.04, 0.22, 0xd8d0bc, [u, wy - wh / 2 - 0.08, 0.1]);
      // Radiator
      const fins = 13;
      for (let i = 0; i < fins; i++) f.box(B.glossy, 0.045, 0.56, 0.11, 0xd9d3c6, [u - 0.42 + i * 0.07, 0.47, 0.1]);
      f.cyl(B.glossy, 0.018, 0.018, 0.92, 0xd9d3c6, [u, 0.74, 0.1], [0, 0, Math.PI / 2], 8);
      f.cyl(B.glossy, 0.018, 0.018, 0.92, 0xd9d3c6, [u, 0.2, 0.1], [0, 0, Math.PI / 2], 8);
      f.cyl(B.metal, 0.012, 0.012, 0.2, 0xb8925a, [u - 0.5, 0.1, 0.1], null, 8);
    }
    // Plants on the sills and the floor
    snakePlant(f, 3.55, 0.97, 0.12);
    snakePlant(f, -1.25, 0.97, 0.12, 0.8);
    f.cyl(B.matte, 0.045, 0.04, 0.07, 0xb0603a, [0.5, 1.005, 0.11], null, 10);
    f.add(B.matte, new THREE.CapsuleGeometry(0.03, 0.08, 3, 8), 0x4f8a4a, [0.5, 1.1, 0.11]);
    plant(f, 2.0, 0.35, 1.05);
    plant(f, -2.9, 0.35, 0.9);
  }

  // ================= RIGHT WALL: big shelving, periodic table, cabinet, pipes =================
  {
    const f = right;
    // Shelving unit
    const su = -2.6, sw = 2.4, sh = 2.2, sd = 0.4;
    f.box(B.matte, sw, sh, 0.012, 0x4a3a2c, [su, sh / 2, 0.006]);
    for (const s of [-1, 1]) f.box(B.wood, 0.035, sh, sd, 0xb08a68, [su + s * (sw / 2 - 0.0175), sh / 2, sd / 2]);
    const levels = [0.08, 0.52, 0.96, 1.4, 1.84, sh - 0.015];
    for (const y of levels) f.box(B.wood, sw - 0.07, 0.03, sd - 0.02, 0xc29c78, [su, y, sd / 2]);
    for (let i = 0; i < levels.length - 1; i++) {
      const y = levels[i] + 0.015;
      fillShelf(f, su - sw / 2 + 0.04, su + sw / 2 - 0.04, y, sd / 2, sd - 0.06, levels[i + 1] - y - 0.02);
    }
    // a few things on top
    f.box(B.matte, 0.4, 0.25, 0.3, 0xc9b38a, [su - 0.6, sh + 0.125, 0.2], [0, 0.1, 0]);
    f.box(B.matte, 0.3, 0.18, 0.26, 0x9c7b5a, [su - 0.5, sh + 0.34, 0.2], [0, -0.15, 0]);
    f.add(B.glossy, new THREE.SphereGeometry(0.13, 20, 14), 0x3f6fae, [su + 0.6, sh + 0.2, 0.2]);
    f.add(B.metal, new THREE.TorusGeometry(0.145, 0.008, 6, 24, Math.PI), 0xc8a050, [su + 0.6, sh + 0.2, 0.2], [0, 0, -0.4]);
    f.cyl(B.metal, 0.06, 0.07, 0.04, 0x2a2c30, [su + 0.6, sh + 0.02, 0.2]);
    f.cyl(B.metal, 0.01, 0.01, 0.06, 0x2a2c30, [su + 0.6, sh + 0.06, 0.2]);

    // Periodic table poster
    decal(f, ATLAS.periodic, 1.4, 1.05, [0.6, 1.72, 0.012]);
    f.box(B.matte, 1.44, 1.09, 0.01, 0x2a2622, [0.6, 1.72, 0.005]);

    // Steel cabinet
    const cu = 2.75;
    f.box(B.glossy, 1.0, 1.95, 0.5, 0x58707e, [cu, 0.975, 0.25]);
    f.box(B.glossy, 0.006, 1.85, 0.01, 0x2a343c, [cu, 0.99, 0.502]);
    for (const s of [-1, 1]) f.box(B.metal, 0.02, 0.2, 0.03, 0xd0d4d8, [cu + s * 0.05, 1.05, 0.515]);
    f.add(B.glossy, new THREE.CircleGeometry(0.07, 3), 0xf5c22b, [cu + 0.3, 1.6, 0.503], [0, 0, Math.PI / 2]);
    f.box(B.matte, 0.32, 0.22, 0.3, 0xd8cfc0, [cu - 0.2, 2.06, 0.25], [0, 0.2, 0]);
    jar(f, cu + 0.25, 1.95, 0.25, 0.07, 0.18, { liquid: 0x5ef2d6, fill: 0.5, glow: true });

    // Pipes along the top of the wall, dropping down to a valve + gauge
    f.cyl(B.metal, 0.045, 0.045, room * 2, 0x8c949c, [0, 2.92, 0.12], [0, 0, Math.PI / 2], 12);
    f.cyl(B.metal, 0.028, 0.028, room * 2, 0xb87333, [0, 2.76, 0.1], [0, 0, Math.PI / 2], 10);
    for (let u = -4.4; u <= 4.4; u += 1.1) {
      f.box(B.metal, 0.04, 0.26, 0.03, 0x3a3c40, [u, 2.84, 0.04]);
      f.cyl(B.metal, 0.05, 0.05, 0.03, 0x3a3c40, [u, 2.92, 0.12], [0, 0, Math.PI / 2], 12);
    }
    const du = -4.3;
    f.add(B.metal, new THREE.SphereGeometry(0.04, 10, 8), 0xb87333, [du, 2.76, 0.1]);
    f.cyl(B.metal, 0.028, 0.028, 2.6, 0xb87333, [du, 1.46, 0.1], null, 10);
    f.add(B.glossy, new THREE.TorusGeometry(0.08, 0.012, 8, 20), 0xc0392b, [du, 1.25, 0.16]);
    for (let i = 0; i < 3; i++) f.box(B.glossy, 0.15, 0.01, 0.01, 0xc0392b, [du, 1.25, 0.16], [0, 0, i * Math.PI / 3]);
    f.cyl(B.metal, 0.02, 0.02, 0.07, 0x8c949c, [du, 1.25, 0.13], [Math.PI / 2, 0, 0], 8);
    f.cyl(B.metal, 0.075, 0.075, 0.04, 0x8c949c, [du, 1.62, 0.15], [Math.PI / 2, 0, 0], 20);
    decal(f, ATLAS.gauge, 0.13, 0.13, [du, 1.62, 0.171], 0xffffff, true);
  }

  // ================= FRONT WALL (behind the player): door, exit, safety poster =================
  {
    const f = front;
    const du = -1.8;
    f.box(B.matte, 1.16, 2.2, 0.04, 0x3e2c20, [du, 1.1, 0.02]);
    f.box(B.wood, 1.0, 2.1, 0.05, 0xc89a72, [du, 1.05, 0.04]);
    for (const [py, ph] of [[0.55, 0.7]]) f.box(B.wood, 0.7, ph, 0.012, 0xa87a56, [du, py, 0.07]);
    f.add(B.glow, new THREE.PlaneGeometry(0.5, 0.55), glowC(0xb8c8d8, 0.5), [du, 1.55, 0.067]);
    f.box(B.wood, 0.6, 0.05, 0.02, 0xa87a56, [du, 1.85, 0.07]);
    f.box(B.wood, 0.6, 0.05, 0.02, 0xa87a56, [du, 1.25, 0.07]);
    f.box(B.wood, 0.05, 0.65, 0.02, 0xa87a56, [du - 0.275, 1.55, 0.07]);
    f.box(B.wood, 0.05, 0.65, 0.02, 0xa87a56, [du + 0.275, 1.55, 0.07]);
    f.cyl(B.metal, 0.03, 0.03, 0.02, 0xc9a15a, [du + 0.4, 1.0, 0.075], [Math.PI / 2, 0, 0], 12);
    f.box(B.metal, 0.13, 0.02, 0.02, 0xc9a15a, [du + 0.35, 1.0, 0.095]);
    // Exit sign
    f.box(B.glossy, 0.44, 0.18, 0.05, 0xeeeeee, [du, 2.4, 0.025]);
    decal(f, ATLAS.exit, 0.4, 0.15, [du, 2.4, 0.051], glowC(0xffffff, 2.2));
    // Safety poster + bulletin board
    decal(f, ATLAS.safety, 0.5, 0.69, [0.0, 1.55, 0.012]);
    f.box(B.matte, 0.54, 0.73, 0.01, 0x2a2622, [0.0, 1.55, 0.005]);
    decal(f, ATLAS.notes, 0.6, 0.6, [0.85, 1.5, 0.022]);
    f.box(B.wood, 0.66, 0.66, 0.02, 0x6a4630, [0.85, 1.5, 0.01]);
    // Fire extinguisher
    f.cyl(B.glossy, 0.075, 0.075, 0.48, 0xc62a20, [-0.75, 0.42, 0.11], null, 16);
    f.add(B.glossy, new THREE.SphereGeometry(0.075, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0xc62a20, [-0.75, 0.66, 0.11]);
    f.cyl(B.metal, 0.02, 0.02, 0.06, 0x2a2a2a, [-0.75, 0.75, 0.11], null, 8);
    f.box(B.metal, 0.1, 0.015, 0.03, 0x2a2a2a, [-0.73, 0.79, 0.11]);
    f.cyl(B.matte, 0.01, 0.01, 0.35, 0x1a1a1a, [-0.66, 0.55, 0.13], [0, 0, 0.15], 6);
    f.box(B.metal, 0.12, 0.04, 0.08, 0x3a3c40, [-0.75, 0.55, 0.04]);
    // Sink counter with a glass-fronted wall cabinet above it
    {
      const u0 = 1.7, u1 = 4.3, cl = u1 - u0, cc = (u0 + u1) / 2, dep = 0.6, ht = 0.9;
      f.box(B.matte, cl, 0.08, dep - 0.08, 0x2a2622, [cc, 0.04, dep / 2 - 0.04]);
      f.box(B.matte, cl, ht - 0.12, dep - 0.04, 0x5f7f6c, [cc, 0.08 + (ht - 0.12) / 2, dep / 2 - 0.02]);
      for (let i = 0; i < 4; i++) {
        const du = u0 + cl / 4 * (i + 0.5);
        f.box(B.matte, cl / 4 - 0.02, ht - 0.2, 0.014, 0x6f927c, [du, 0.1 + (ht - 0.2) / 2 + 0.01, dep - 0.03]);
        f.box(B.metal, 0.012, 0.11, 0.02, 0xc0c4c8, [du + (i % 2 ? -1 : 1) * (cl / 8 - 0.06), ht - 0.2, dep - 0.012]);
      }
      f.box(B.glossy, cl + 0.04, 0.04, dep + 0.02, 0x23262b, [cc, ht - 0.02, dep / 2]);
      f.box(B.glossy, cl, 0.32, 0.012, 0xe9e5da, [cc, ht + 0.16, 0.006]);
      // basin + tap
      const su = u0 + 0.6;
      f.box(B.glossy, 0.5, 0.012, 0.38, 0xd8dcdf, [su, ht - 0.005, dep / 2 + 0.02]);
      f.box(B.glossy, 0.44, 0.01, 0.32, 0x8a9096, [su, ht + 0.002, dep / 2 + 0.02]);
      f.cyl(B.metal, 0.012, 0.012, 0.28, 0xd8dce0, [su, ht + 0.14, 0.08], null, 8);
      f.add(B.metal, new THREE.TorusGeometry(0.07, 0.012, 6, 12, Math.PI), 0xd8dce0, [su, ht + 0.28, 0.15], [0, Math.PI / 2, 0]);
      f.cyl(B.metal, 0.018, 0.018, 0.04, 0xd8dce0, [su - 0.08, ht + 0.02, 0.08], null, 8);
      f.cyl(B.metal, 0.018, 0.018, 0.04, 0xd8dce0, [su + 0.08, ht + 0.02, 0.08], null, 8);
      // things by the sink
      jar(f, su + 0.45, ht, 0.3, 0.05, 0.12, { liquid: 0x3fb7ff, fill: 0.5, lid: null });
      flask(f, su + 0.65, ht, 0.32, 1.0, 0xffd84a, false);
      bottle(f, su + 0.85, ht, 0.28, 0.035, 0.22, 0xeae6da);
      for (let i = 0; i < 3; i++) f.box(B.matte, 0.08, 0.14, 0.08, [0xe74c3c, 0x3498db, 0x2ecc71][i], [u1 - 0.5 + i * 0.12, ht + 0.07, 0.25], [0, r(), 0]);
      // wall cabinet with glass doors
      const wy = 1.62, wh = 0.72, wd = 0.32;
      f.box(B.wood, cl, 0.025, wd, 0xb08a68, [cc, wy, wd / 2]);
      f.box(B.wood, cl, 0.025, wd, 0xb08a68, [cc, wy + wh, wd / 2]);
      f.box(B.wood, cl, 0.02, wd - 0.02, 0xc29c78, [cc, wy + wh / 2, wd / 2]);
      for (const k of [0, 0.5, 1]) f.box(B.wood, 0.025, wh, wd, 0xb08a68, [u0 + cl * k + (k === 0 ? 0.0125 : k === 1 ? -0.0125 : 0), wy + wh / 2, wd / 2]);
      f.box(B.matte, cl, wh, 0.01, 0x4a3a2c, [cc, wy + wh / 2, 0.005]);
      fillShelf(f, u0 + 0.03, u1 - 0.03, wy + 0.0125, wd / 2 - 0.02, wd - 0.08, wh / 2 - 0.03);
      fillShelf(f, u0 + 0.03, u1 - 0.03, wy + wh / 2 + 0.01, wd / 2 - 0.02, wd - 0.08, wh / 2 - 0.04);
      f.box(B.glass, cl - 0.04, wh - 0.03, 0.006, 0xe6f6ff, [cc, wy + wh / 2, wd + 0.004]);
      for (const k of [0.25, 0.75]) f.box(B.wood, 0.03, wh, 0.02, 0xa07a5a, [u0 + cl * k, wy + wh / 2, wd + 0.012]);
      for (const k of [0.47, 0.53]) f.box(B.metal, 0.012, 0.08, 0.02, 0xc9a15a, [u0 + cl * k, wy + wh / 2, wd + 0.03]);
    }
    // Bin in the corner
    f.add(B.matte, new THREE.CylinderGeometry(0.16, 0.13, 0.42, 14, 1, true), 0x5f7f6c, [-3.6, 0.21, 0.3]);
    f.cyl(B.matte, 0.13, 0.13, 0.01, 0x222222, [-3.6, 0.01, 0.3], null, 14);
  }

  // ================= LAB STOOLS =================
  const stool = (x, z, ry) => {
    const f = new Frame(x, z, ry);
    f.cyl(B.wood, 0.17, 0.17, 0.04, 0xa07850, [0, 0.66, 0], null, 18);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      f.cyl(B.metal, 0.012, 0.012, 0.68, 0x30343a, [Math.cos(a) * 0.12, 0.33, Math.sin(a) * 0.12], [Math.sin(a) * 0.14, 0, -Math.cos(a) * 0.14], 6);
    }
    f.add(B.metal, new THREE.TorusGeometry(0.14, 0.008, 6, 20), 0x30343a, [0, 0.24, 0], [Math.PI / 2, 0, 0]);
  };
  stool(2.0, -3.9, 0.4);
  stool(3.4, -3.85, -0.2);

  // ================= CEILING: pendant lamps over the bench, panel lights =================
  {
    const f = new Frame(0, 0, 0);
    const warm = glowC(0xffe7c2, 1.9);
    for (const dx of [-0.45, 0.45]) {
      const x = TABLE.center.x + dx, z = TABLE.center.z, y = 2.36;
      f.cyl(B.metal, 0.004, 0.004, H - y - 0.1, 0x1a1a1a, [x, (H + y + 0.1) / 2, z], null, 4);
      f.cyl(B.metal, 0.03, 0.03, 0.06, 0x2a3a30, [x, y + 0.11, z], null, 12);
      f.add(B.glossy, new THREE.CylinderGeometry(0.045, 0.2, 0.16, 24, 1, true), 0x2f5a46, [x, y, z]);
      // inside of the shade, lit by the bulb (flipped faces)
      f.add(B.glow, new THREE.CylinderGeometry(0.045, 0.2, 0.16, 24, 1, true), glowC(0xffe2b8, 1.1), [x, y - 0.002, z], null, [-0.985, 1, 0.985]);
      f.add(B.glow, new THREE.SphereGeometry(0.045, 14, 10), warm, [x, y - 0.03, z]);
      f.cyl(B.metal, 0.204, 0.204, 0.012, 0x2a3a30, [x, y - 0.08, z], null, 24, true);
    }
    // ceiling roses
    for (const dx of [-0.45, 0.45]) f.cyl(B.metal, 0.05, 0.05, 0.02, 0x2a2a2a, [TABLE.center.x + dx, H - 0.01, TABLE.center.z], null, 12);
    const panel = glowC(0xfff3e0, 1.55);
    for (const x of [-2.6, 0, 2.6]) for (const z of [-3.3, 0.6, 3.6]) {
      f.box(B.metal, 1.3, 0.06, 0.36, 0xb8bcc0, [x, H - 0.03, z]);
      f.box(B.glow, 1.22, 0.012, 0.28, panel, [x, H - 0.063, z]);
    }
  }

  // ---------- Build merged meshes ----------
  const decalMat = new THREE.MeshLambertMaterial({ map: atlas, vertexColors: true });
  const order = [
    ['wood', mats.wood], ['metal', mats.metal], ['glossy', mats.glossy], ['matte', mats.matte],
    ['glow', mats.glow], ['decal', decalMat], ['view', new THREE.MeshBasicMaterial({ map: windowViewTexture(), vertexColors: true })], ['glass', mats.glass],
  ];
  for (const [k, mat] of order) {
    const mesh = B[k].build(mat, 'lab_' + k);
    if (mesh) group.add(mesh);
  }

  // ---------- Clock hands (1 draw call, updated once a second) ----------
  group.add(makeClockHands(new THREE.Vector3(0, 2.5, -room + 0.05)));

  return { group };
}

function makeClockHands(center) {
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.38, 0.5);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial(), 3);
  mesh.name = 'clockHands';
  mesh.frustumCulled = false;
  const sizes = [[0.018, 0.12, 0.006], [0.012, 0.17, 0.006], [0.004, 0.18, 0.004]];
  const colors = [0x1a1a1a, 0x1a1a1a, 0xc0392b];
  for (let i = 0; i < 3; i++) mesh.setColorAt(i, new THREE.Color(colors[i]));
  const tz = new Date().getTimezoneOffset() * 60000;
  const q = new THREE.Quaternion(), s = new THREE.Vector3(), m = new THREE.Matrix4(), axis = new THREE.Vector3(0, 0, 1);
  const z = [0, 0.006, 0.012];
  const pos = new THREE.Vector3();
  let lastSec = -1;
  const update = () => {
    const t = (Date.now() - tz) / 1000;
    const sec = Math.floor(t);
    if (sec === lastSec) return;
    lastSec = sec;
    const angles = [((t / 3600) % 12) / 12, ((t / 60) % 60) / 60, (sec % 60) / 60];
    for (let i = 0; i < 3; i++) {
      q.setFromAxisAngle(axis, -angles[i] * Math.PI * 2);
      s.set(sizes[i][0], sizes[i][1], sizes[i][2]);
      pos.copy(center); pos.z += z[i];
      m.compose(pos, q, s);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  update();
  mesh.onBeforeRender = update;
  return mesh;
}

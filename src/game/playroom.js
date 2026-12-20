import * as THREE from 'three';
import { GeoBuilder, rng } from '../engine/geo-builder.js';
import { PAL, LIGHT, roundedBox, roundedCylinder, domeCap, softBlob, starGeometry } from '../engine/toy.js';

// ============================================================================
//  The room: a sunny toy workshop. Everything here is static decoration, so it
//  is lit ONCE at build time (bakeLight → vertex colours) and drawn unlit:
//    * roomBaked   – every opaque surface, one mesh, MeshBasicMaterial
//    * roomOverlay – soft contact blobs, the sun pool, glass glints (vertex alpha)
//  No textures, no lights, no shadows: two draw calls for the whole room.
//  Hidden in mixed reality.
// ============================================================================

const TAU = Math.PI * 2;
const mix = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);

export function buildPlayroom({ half, H, rug }) {
  const group = new THREE.Group();
  group.name = 'playroom';
  const r = rng(11);
  const B = new GeoBuilder({ bake: true });
  const O = new GeoBuilder({ alpha: true });
  // Triangle budget per section (group.userData.budget), to keep the room honest.
  const budget = [];
  const mark = (name) => budget.push([name, B.triangles + O.triangles]);

  // ---- tiny modelling vocabulary ----
  /** Rounded box. `far` things get a single chamfer segment. */
  // Everything in the room is 3–5 m from the player: a corner only gets a second
  // segment when its radius is big enough to show (>= 5 cm).
  const box = (w, h, d, color, pos, rot = null, rad = null, seg = 1, opts = null) => {
    const rr = rad ?? Math.min(0.03, Math.min(w, h, d) * 0.28);
    return B.add(roundedBox(w, h, d, rr, rr >= 0.05 ? Math.max(seg, 2) : 1), color, pos, rot, null, opts);
  };
  const cyl = (radius, h, color, pos, rot = null, rad = 0.012, radial = 12, opts = null) =>
    B.add(roundedCylinder(radius, h, rad, Math.min(radial, 14), rad >= 0.03 ? 2 : 1), color, pos, rot, null, opts);
  const ball = (radius, color, pos, scale = null, opts = null, ws = 12, hs = 8) =>
    B.add(new THREE.SphereGeometry(radius, ws, hs), color, pos, null, scale, opts);
  const flat = (geo, color, pos, rot = null, opts = null) => B.add(geo, color, pos, rot, null, opts);
  /** Soft shadow blob on the floor under a piece of furniture. */
  const blob = (x, z, rx, rz, a = 0.26) => O.add(softBlob(rx, rz, 0x5a3418, a, { core: 0.5 }), null, [x, 0.004, z]);

  // Ambient occlusion for the shell: darker where surfaces meet.
  const edge = (d, reach) => Math.exp(-Math.max(0, d) / reach);
  const wallAO = (v) => {
    // Distance along the wall to the nearest vertical corner.
    const onZ = half - Math.abs(v.z) < 0.15;
    const dCorner = half - Math.abs(onZ ? v.x : v.z);
    return 1 - 0.13 * edge(dCorner, 0.9) - 0.1 * edge(v.y, 0.5) - 0.07 * edge(H - v.y, 0.5);
  };
  const SHELL = { flat: 0.62 };

  // ======================= FLOOR =======================
  mark('floor');
  // Wide honey planks running away from the player: flat tone per plank, no texture.
  {
    const pw = 10 / 32, tones = [PAL.floorA, PAL.floorB, PAL.floorC, PAL.floorA];
    for (let ix = 0; ix < (half * 2) / pw; ix++) {
      const x0 = -half + ix * pw;
      let z = -half - r() * 1.5;
      while (z < half) {
        const len = 1.6 + r() * 1.8, z0 = Math.max(z, -half), z1 = Math.min(z + len, half);
        z += len;
        if (z1 - z0 < 0.02) continue;
        const tone = mix(tones[Math.floor(r() * tones.length)], 0xffffff, (r() - 0.5) * 0.04);
        const n = Math.max(1, Math.round((z1 - z0) / 1.2));
        const g = new THREE.PlaneGeometry(pw, z1 - z0, 1, n);
        flat(g, (v) => {
          const d = half - Math.max(Math.abs(v.x), Math.abs(v.z));
          return tone.clone().multiplyScalar(1 - 0.16 * edge(d, 0.7));
        }, [x0 + pw / 2, 0, (z0 + z1) / 2], [-Math.PI / 2, 0, 0], SHELL);
      }
    }
  }

  // ======================= RUG =======================
  mark('rug');
  // Big round play rug under the work area: concentric pastel rings, 6 mm above the planks.
  {
    const rings = [[0, 0.5, PAL.rugA], [0.5, 0.86, PAL.rugC], [0.86, 1.2, PAL.rugA], [1.2, 1.42, PAL.rugB], [1.42, 1.54, PAL.rugA], [1.54, rug.r, PAL.rugD]];
    for (const [r0, r1, color] of rings) {
      const geo = r0 === 0 ? new THREE.CircleGeometry(r1, 48) : new THREE.RingGeometry(r0, r1, 48, 1);
      flat(geo, color, [rug.x, 0.006, rug.z], [-Math.PI / 2, 0, 0], SHELL);
    }
  }

  // ======================= WALLS =======================
  mark('walls');
  const RAIL = 1.02, SKIRT = 0.14;
  const walls = [
    { n: 'back', ry: 0, x: 0, z: -half },
    { n: 'front', ry: Math.PI, x: 0, z: half },
    { n: 'left', ry: Math.PI / 2, x: -half, z: 0 },
    { n: 'right', ry: -Math.PI / 2, x: half, z: 0 },
  ];
  /** Local wall frame → world: u along the wall (to the viewer's right), y up, w out of the wall. */
  const frames = {};
  for (const w of walls) {
    const m = new THREE.Matrix4().makeRotationY(w.ry).setPosition(w.x, 0, w.z);
    frames[w.n] = {
      m,
      ry: w.ry,
      p: (u, y, out = 0) => new THREE.Vector3(u, y, out).applyMatrix4(m).toArray(),
      rot: (rx = 0, ryy = 0, rz = 0) => {
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, w.ry, 0)).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ryy, rz)));
        const e = new THREE.Euler().setFromQuaternion(q);
        return [e.x, e.y, e.z];
      },
    };
  }
  const WIN = { u: 0, y: 2.22, r: 1.06 }; // round window in the back wall
  for (const w of walls) {
    const f = frames[w.n];
    // Skirting, mint boards, chair rail, crown
    box(half * 2, SKIRT, 0.05, PAL.trim, f.p(0, SKIRT / 2, 0.02), f.rot(), 0.02, 1, SHELL);
    const bw = 0.5;
    for (let i = 0; i < (half * 2) / bw; i++) {
      const u = -half + (i + 0.5) * bw;
      const tone = i % 2 ? PAL.wainscot : PAL.wainscotAlt;
      flat(new THREE.PlaneGeometry(bw, RAIL - SKIRT, 1, 2), (v) => new THREE.Color(tone).multiplyScalar(wallAO(v)), f.p(u, (RAIL + SKIRT) / 2, 0), f.rot(), SHELL);
    }
    box(half * 2, 0.075, 0.07, PAL.trim, f.p(0, RAIL + 0.03, 0.02), f.rot(), 0.03, 2, SHELL);
    box(half * 2, 0.11, 0.09, PAL.trim, f.p(0, H - 0.055, 0.03), f.rot(), 0.035, 1, SHELL);
    const wallCol = (v) => new THREE.Color(PAL.wall).multiplyScalar(wallAO(v));
    const y0 = RAIL + 0.06, y1 = H;
    if (w.n !== 'back') {
      flat(new THREE.PlaneGeometry(half * 2, y1 - y0, 16, 4), wallCol, f.p(0, (y0 + y1) / 2, 0), f.rot(), SHELL);
    } else {
      // Plaster with a round hole: side panels + a fan from the circle to a rectangle.
      const hw = WIN.r + 0.25;
      for (const s of [-1, 1]) {
        const pw = half - hw;
        flat(new THREE.PlaneGeometry(pw, y1 - y0, 6, 4), wallCol, f.p(s * (hw + pw / 2), (y0 + y1) / 2, 0), f.rot(), SHELL);
      }
      flat(holePanel(WIN.u - hw, WIN.u + hw, y0, y1, WIN.u, WIN.y, WIN.r, 64), wallCol, f.p(0, 0, 0), f.rot(), SHELL);
    }
  }
  // Ceiling
  flat(new THREE.PlaneGeometry(half * 2, half * 2, 8, 8), (v) => {
    const d = half - Math.max(Math.abs(v.x), Math.abs(v.z));
    return new THREE.Color(PAL.ceiling).multiplyScalar(1 - 0.1 * edge(d, 0.8));
  }, [0, H, 0], [Math.PI / 2, 0, 0], { flat: 0.8 });

  // ======================= ROUND WINDOW + OUTSIDE =======================
  mark('round window + outside');
  {
    const f = frames.back;
    const depth = 0.26;
    // Reveal (inside of the hole)
    flat(tubeInside(WIN.r, 0, -depth, 48), mix(PAL.wall, PAL.woodMid, 0.25), f.p(WIN.u, WIN.y, 0), f.rot(), { flat: 0.5 });
    // Chunky frame ring + cross bars
    const ring = new THREE.TorusGeometry(WIN.r + 0.03, 0.085, 8, 56);
    ring.scale(1, 1, 0.7);
    flat(ring, PAL.trim, f.p(WIN.u, WIN.y, 0.02), f.rot(), { flat: 0.45 });
    box(0.085, WIN.r * 2, 0.07, PAL.trim, f.p(WIN.u, WIN.y, -depth * 0.55), f.rot(), 0.03, 1, { flat: 0.45 });
    box(WIN.r * 2, 0.085, 0.07, PAL.trim, f.p(WIN.u, WIN.y, -depth * 0.55), f.rot(), 0.03, 1, { flat: 0.45 });
    // Glass glints
    for (const [du, w] of [[-0.42, 0.16], [-0.2, 0.07]]) {
      const g = new THREE.PlaneGeometry(w, 0.9);
      g.applyMatrix4(new THREE.Matrix4().makeShear(0, 0, 0.5, 0, 0, 0));
      O.add(g, 0xffffff, f.p(WIN.u + du, WIN.y + 0.35, -depth * 0.5), f.rot(), null, { alpha: 0.32 });
    }

    // Sky: a gradient backdrop far behind the wall, hills, lollipop trees, puffy clouds.
    const UNLIT = { unlit: true };
    const skyTop = new THREE.Color(PAL.skyTop), skyLow = new THREE.Color(PAL.skyLow);
    flat(new THREE.PlaneGeometry(60, 30, 1, 8), (v) => skyLow.clone().lerp(skyTop, THREE.MathUtils.smoothstep(v.y, 0.5, 11)), [0, 8, -half - 9], null, UNLIT);
    const hill = (x, y, z, rad, c0, c1) => ball(rad, (v) => new THREE.Color(c0).lerp(new THREE.Color(c1), THREE.MathUtils.smoothstep(v.y, y + rad * 0.86, y + rad)), [x, y, z], [1.25, 1, 0.1], UNLIT, 32, 12);
    hill(-6.5, -9.2, -half - 7.2, 11, PAL.hillB, PAL.hillA);
    hill(7, -11.3, -half - 6.4, 13, 0x58b552, 0x7fcf63);
    hill(0.5, -13.6, -half - 5.2, 15, 0x4aa84c, 0x6bc35a);
    const tree = (x, y, z, s) => {
      cyl(0.09 * s, 0.9 * s, 0x9a6a44, [x, y + 0.45 * s, z], null, 0.02, 8, UNLIT);
      ball(0.5 * s, (v) => new THREE.Color(0x2f9a4c).lerp(new THREE.Color(0x58c35f), THREE.MathUtils.smoothstep(v.y, y + 0.9 * s, y + 1.7 * s)), [x, y + 1.2 * s, z], [1, 1.1, 1], UNLIT, 10, 7);
    };
    tree(-3.4, 1.5, -half - 7.0, 1.3);
    tree(-4.6, 1.2, -half - 6.6, 0.9);
    tree(4.2, 1.3, -half - 6.2, 1.2);
    tree(1.9, 1.25, -half - 5.0, 0.8);
    const cloud = (x, y, z, s) => {
      const puff = (dx, dy, rad) => ball(rad * s, (v) => new THREE.Color(0xd4ecff).lerp(new THREE.Color(PAL.cloud), THREE.MathUtils.smoothstep(v.y, y + (dy - rad * 0.7) * s, y + (dy + rad * 0.1) * s)), [x + dx * s, y + dy * s, z], [1, 0.82, 0.8], UNLIT, 10, 6);
      puff(0, 0, 0.62); puff(-0.72, -0.12, 0.46); puff(0.74, -0.1, 0.5); puff(0.3, 0.3, 0.42);
    };
    cloud(-1.9, 3.9, -half - 6.5, 0.9);
    cloud(2.3, 4.7, -half - 7.5, 1.15);
    cloud(0.2, 6.3, -half - 8.0, 0.9);
    cloud(-5.5, 5.6, -half - 8.0, 1.2);
    cloud(6.0, 3.7, -half - 7.0, 0.9);
    // Friendly sun with a soft halo
    flat(new THREE.CircleGeometry(0.55, 28), 0xfff2a8, [-3.4, 5.6, -half - 8.6], null, UNLIT);
    const halo = softBlob(1.4, 1.4, 0xfff6c8, 0.55, { core: 0.42, segments: 28 });
    halo.rotateX(Math.PI / 2);
    O.add(halo, null, [-3.4, 5.6, -half - 8.55]);
  }

  // ======================= BACK WALL, LEFT: cubby shelf with toys =======================
  mark('back wall, left');
  {
    const f = frames.back;
    const u0 = -4.45, cw = 0.74, ch = 0.62, cols = 3, rows = 2, t = 0.05, depth = 0.42, base = 0.14;
    const totalW = cols * cw + (cols + 1) * t, totalH = base + rows * ch + (rows + 1) * t;
    const backs = [0xffd8b8, 0xcdeccf, 0xcfe6fb, 0xffeab0, 0xf7cfe0, 0xd9d2f6];
    box(totalW, base, depth - 0.03, PAL.woodMid, f.p(u0 + totalW / 2, base / 2, depth / 2 - 0.01), f.rot(), 0.02, 1);
    for (let j = 0; j <= rows; j++) box(totalW, t, depth, PAL.trim, f.p(u0 + totalW / 2, base + j * (ch + t) + t / 2, depth / 2), f.rot(), 0.018, 1);
    for (let i = 0; i <= cols; i++) box(t, totalH - base, depth, PAL.trim, f.p(u0 + i * (cw + t) + t / 2, base + (totalH - base) / 2, depth / 2), f.rot(), 0.018, 1);
    const cell = (i, j) => ({ u: u0 + t + i * (cw + t) + cw / 2, y: base + t + j * (ch + t) });
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const c = cell(i, j);
      flat(new THREE.PlaneGeometry(cw, ch), backs[(i + j * cols) % backs.length], f.p(c.u, c.y + ch / 2, 0.012), f.rot(), { ao: 0.86 });
    }
    const zc = depth * 0.55;
    // (0,0) big building blocks
    { const c = cell(0, 0);
      box(0.24, 0.24, 0.24, PAL.red, f.p(c.u - 0.16, c.y + 0.12, zc), f.rot(0, 0.2, 0), 0.04, 2);
      box(0.24, 0.24, 0.24, PAL.blue, f.p(c.u + 0.13, c.y + 0.12, zc), f.rot(0, -0.15, 0), 0.04, 2);
      box(0.22, 0.22, 0.22, PAL.yellow, f.p(c.u - 0.02, c.y + 0.35, zc), f.rot(0, 0.5, 0), 0.04, 2); }
    // (1,0) stacking rings
    { const c = cell(1, 0);
      const cols5 = [PAL.red, PAL.orange, PAL.yellow, PAL.green, PAL.blue];
      cyl(0.03, 0.46, PAL.wood, f.p(c.u, c.y + 0.23, zc));
      for (let k = 0; k < 5; k++) {
        const tor = new THREE.TorusGeometry(0.2 - k * 0.028, 0.045, 7, 18);
        tor.rotateX(Math.PI / 2);
        flat(tor, cols5[k], f.p(c.u, c.y + 0.05 + k * 0.085, zc));
      }
      ball(0.05, PAL.purple, f.p(c.u, c.y + 0.49, zc)); }
    // (2,0) ball + books lying flat
    { const c = cell(2, 0);
      ball(0.19, PAL.teal, f.p(c.u - 0.13, c.y + 0.19, zc));
      box(0.3, 0.07, 0.24, PAL.purple, f.p(c.u + 0.19, c.y + 0.035, zc), f.rot(0, 0.1, 0), 0.015);
      box(0.28, 0.06, 0.22, PAL.orange, f.p(c.u + 0.19, c.y + 0.1, zc), f.rot(0, -0.12, 0), 0.015);
      box(0.24, 0.06, 0.2, PAL.green, f.p(c.u + 0.2, c.y + 0.16, zc), f.rot(0, 0.2, 0), 0.015); }
    // (0,1) rocket
    { const c = cell(0, 1);
      rocket(B, f, c.u, c.y, zc, 0.52); }
    // (1,1) standing books + bookend star
    { const c = cell(1, 1);
      const bc = [PAL.blue, PAL.yellow, PAL.red, PAL.green, PAL.purple, PAL.orange];
      let u = c.u - 0.3;
      for (let k = 0; k < 6; k++) {
        const bt = 0.06 + r() * 0.03, bh = 0.36 + r() * 0.14;
        box(bt, bh, 0.26, bc[k], f.p(u + bt / 2, c.y + bh / 2, zc), f.rot(), 0.014);
        u += bt + 0.006;
      }
      box(0.07, 0.4, 0.26, PAL.pink, f.p(u + 0.075, c.y + 0.19, zc), f.rot(0, 0, -0.3), 0.014); }
    // (2,1) globe
    { const c = cell(2, 1);
      cyl(0.12, 0.04, PAL.woodDark, f.p(c.u, c.y + 0.02, zc));
      cyl(0.02, 0.12, PAL.woodDark, f.p(c.u, c.y + 0.09, zc));
      ball(0.2, 0x4aa8f0, f.p(c.u, c.y + 0.34, zc), null, null, 18, 12);
      ball(0.09, PAL.green, f.p(c.u - 0.07, c.y + 0.4, zc + 0.125), [1.3, 1, 0.6]);
      ball(0.07, PAL.green, f.p(c.u + 0.1, c.y + 0.28, zc + 0.14), [1, 1.4, 0.6]); }
    // On top: a leafy plant and a toy drum
    plant(B, f.p(u0 + 0.45, totalH, depth / 2), 0.75);
    cyl(0.19, 0.2, PAL.red, f.p(u0 + totalW - 0.5, totalH + 0.1, depth / 2), null, 0.02, 18);
    cyl(0.2, 0.03, PAL.trim, f.p(u0 + totalW - 0.5, totalH + 0.2, depth / 2), null, 0.012, 18);
    cyl(0.2, 0.03, PAL.yellow, f.p(u0 + totalW - 0.5, totalH + 0.015, depth / 2), null, 0.012, 18);
    blob(u0 + totalW / 2, -half + depth / 2 + 0.12, totalW / 2 + 0.25, depth / 2 + 0.3);
  }

  // ======================= BACK WALL, RIGHT: pegboard + drawer cabinet =======================
  mark('back wall, right');
  {
    const f = frames.back;
    const cu = 3.1;
    // Cabinet
    const cw = 2.3, chh = 0.86, cd = 0.5;
    box(cw, chh, cd, PAL.trim, f.p(cu, chh / 2 + 0.04, cd / 2), f.rot(), 0.04, 2);
    box(cw + 0.08, 0.06, cd + 0.06, PAL.wood, f.p(cu, chh + 0.07, cd / 2 + 0.01), f.rot(), 0.025, 2);
    const dcol = [0xffb3a8, 0xffe08a, 0xa8dcc0, 0xa9d4f5, 0xd6c8f7, 0xffcf9e];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
      const du = cu + (i - 1) * 0.74, dy = 0.26 + j * 0.39;
      box(0.68, 0.33, 0.05, dcol[(i * 2 + j) % 6], f.p(du, dy, cd + 0.005), f.rot(), 0.04, 2);
      ball(0.035, PAL.trim, f.p(du, dy, cd + 0.045), null, null, 10, 6);
    }
    blob(cu, -half + cd / 2 + 0.12, cw / 2 + 0.25, cd / 2 + 0.3);
    // On the cabinet: red toolbox, paint pots
    const ty = chh + 0.1;
    box(0.5, 0.22, 0.26, PAL.red, f.p(cu - 0.6, ty + 0.11, 0.26), f.rot(0, 0.12, 0), 0.04, 2);
    box(0.52, 0.05, 0.28, 0xd93a3a, f.p(cu - 0.6, ty + 0.235, 0.26), f.rot(0, 0.12, 0), 0.02, 1);
    box(0.2, 0.035, 0.035, PAL.bolt, f.p(cu - 0.6, ty + 0.3, 0.26), f.rot(0, 0.12, 0), 0.015, 1);
    const pots = [PAL.blue, PAL.yellow, PAL.green];
    pots.forEach((c, i) => {
      cyl(0.1, 0.2, PAL.trim, f.p(cu + 0.25 + i * 0.26, ty + 0.1, 0.24 + (i % 2) * 0.06), null, 0.015, 14);
      cyl(0.085, 0.02, c, f.p(cu + 0.25 + i * 0.26, ty + 0.2, 0.24 + (i % 2) * 0.06), null, 0.008, 14);
    });
    // Pegboard with chunky toy tools
    const py = 2.02, pw = 2.1, ph = 1.2;
    box(pw + 0.12, ph + 0.12, 0.05, PAL.wood, f.p(cu, py, 0.025), f.rot(), 0.04, 2);
    flat(new THREE.PlaneGeometry(pw, ph), 0xffe7b0, f.p(cu, py, 0.052), f.rot());
    // hammer
    box(0.07, 0.62, 0.05, PAL.woodMid, f.p(cu - 0.72, py - 0.06, 0.09), f.rot(0, 0, 0.12), 0.022);
    box(0.34, 0.15, 0.12, PAL.red, f.p(cu - 0.755, py + 0.27, 0.1), f.rot(0, 0, 0.12), 0.04, 2);
    // wrench
    box(0.07, 0.5, 0.035, PAL.blue, f.p(cu - 0.28, py - 0.05, 0.085), f.rot(0, 0, -0.1), 0.02);
    { const g = new THREE.TorusGeometry(0.09, 0.04, 6, 14, Math.PI * 1.5); g.rotateZ(Math.PI * 0.75 - 0.1); g.scale(1, 1, 0.5);
      flat(g, PAL.blue, f.p(cu - 0.25, py + 0.26, 0.085), f.rot()); }
    // saw
    { const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(0.62, 0.05); s.lineTo(0.62, 0.11); s.lineTo(0, 0.24); s.closePath();
      flat(new THREE.ExtrudeGeometry(s, { depth: 0.014, bevelEnabled: false }), 0xd9e2f0, f.p(cu + 0.02, py + 0.12, 0.07), f.rot());
      box(0.2, 0.3, 0.05, PAL.yellow, f.p(cu - 0.03, py + 0.24, 0.085), f.rot(0, 0, 0.1), 0.04, 2); }
    // screwdriver
    cyl(0.045, 0.22, PAL.green, f.p(cu + 0.2, py - 0.36, 0.1), f.rot(0, 0, Math.PI / 2), 0.03, 12);
    cyl(0.014, 0.3, 0xcdd6e6, f.p(cu + 0.46, py - 0.36, 0.1), f.rot(0, 0, Math.PI / 2), 0.006, 8);
    // set square
    { const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(0.5, 0); s.lineTo(0, 0.5); s.closePath();
      const hole = new THREE.Path(); hole.moveTo(0.1, 0.1); hole.lineTo(0.1, 0.28); hole.lineTo(0.28, 0.1); hole.closePath(); s.holes.push(hole);
      flat(new THREE.ExtrudeGeometry(s, { depth: 0.02, bevelEnabled: false }), PAL.orange, f.p(cu + 0.48, py - 0.02, 0.065), f.rot()); }
  }

  // ======================= RIGHT WALL: rainbow, toy chest, truck, door =======================
  mark('right wall');
  {
    const f = frames.right;
    // Painted rainbow
    const cu = -1.2, cy = RAIL + 0.3;
    const bands = [PAL.red, PAL.orange, PAL.yellow, PAL.green, PAL.blue];
    bands.forEach((c, i) => {
      const r1 = 1.55 - i * 0.2;
      flat(new THREE.RingGeometry(r1 - 0.2, r1, 40, 1, 0, Math.PI), mix(c, 0xffffff, 0.22), f.p(cu, cy, 0.006 + i * 0.0005), f.rot(), { flat: 0.6 });
    });
    for (const s of [-1, 1]) {
      for (const [du, dy, rad] of [[0, 0, 0.3], [0.3, -0.04, 0.22], [-0.3, -0.05, 0.2]]) {
        flat(new THREE.CircleGeometry(rad, 20), PAL.trim, f.p(cu + s * 1.05 + du, cy + 0.08 + dy, 0.012), f.rot(), { flat: 0.6 });
      }
    }
    // Toy chest
    box(1.2, 0.5, 0.55, PAL.blue, f.p(cu - 0.2, 0.27, 0.32), f.rot(), 0.06, 2);
    box(1.24, 0.12, 0.59, PAL.yellow, f.p(cu - 0.2, 0.56, 0.32), f.rot(), 0.05, 2);
    flat(starGeometry(0.14, 0.065), PAL.yellow, f.p(cu - 0.2, 0.28, 0.6), f.rot());
    blob(half - 0.38, cu - 0.2, 0.55, 0.85);
    // Toy truck
    truck(B, f, cu + 1.25, 0.72, 0.9);
    blob(half - 0.72, cu + 1.25, 0.4, 0.6, 0.22);
    // Door
    const du = 2.9;
    box(1.08, 2.24, 0.06, PAL.trim, f.p(du, 1.12, 0.02), f.rot(), 0.03, 1);
    box(0.92, 2.1, 0.06, 0xf9b9a7, f.p(du, 1.09, 0.045), f.rot(), 0.04, 2);
    flat(new THREE.CircleGeometry(0.2, 24), 0xbfe4ff, f.p(du, 1.62, 0.078), f.rot(), { unlit: true });
    { const g = new THREE.TorusGeometry(0.21, 0.035, 6, 24); flat(g, PAL.trim, f.p(du, 1.62, 0.075), f.rot()); }
    ball(0.05, PAL.bolt, f.p(du - 0.33, 1.05, 0.11), null, null, 10, 7);
  }

  // ======================= LEFT WALL: gears, cork board, plant, crate stack =======================
  mark('left wall');
  {
    const f = frames.left;
    // Wall gears (they "mesh")
    const gy = 2.25;
    flat(gearGeometry(0.62, 0.5, 12, 0.06), mix(PAL.yellow, 0xffffff, 0.15), f.p(1.9, gy, 0.02), f.rot(0, 0, 0.13));
    flat(gearGeometry(0.42, 0.31, 8, 0.06), mix(PAL.red, 0xffffff, 0.2), f.p(2.83, gy + 0.36, 0.02), f.rot(0, 0, 0.25));
    flat(gearGeometry(0.34, 0.24, 7, 0.06), mix(PAL.blue, 0xffffff, 0.2), f.p(1.25, gy - 0.6, 0.02), f.rot(0, 0, 0.1));
    for (const [u, y, rad] of [[1.9, gy, 0.14], [2.83, gy + 0.36, 0.1], [1.25, gy - 0.6, 0.08]]) cyl(rad, 0.1, PAL.trim, f.p(u, y, 0.06), f.rot(Math.PI / 2, 0, 0), 0.02, 14);
    // Cork board with drawings
    const bu = -1.5, by = 2.05;
    box(1.9, 1.2, 0.05, PAL.wood, f.p(bu, by, 0.025), f.rot(), 0.04, 2);
    flat(new THREE.PlaneGeometry(1.76, 1.06), 0xe9c9a0, f.p(bu, by, 0.052), f.rot());
    const sheet = (u, y, w, h, tilt, paper, draw) => {
      flat(new THREE.PlaneGeometry(w, h), paper, f.p(u, y, 0.056), f.rot(0, 0, tilt));
      draw(u, y);
      ball(0.022, PAL.red, f.p(u, y + h / 2 - 0.04, 0.066), null, null, 8, 5);
    };
    sheet(bu - 0.5, by + 0.14, 0.52, 0.66, 0.05, 0xfffdf4, (u, y) => { // rocket doodle
      flat(new THREE.CircleGeometry(0.11, 3), PAL.red, f.p(u, y + 0.13, 0.058), f.rot(0, 0, Math.PI / 2 + 0.05));
      flat(new THREE.PlaneGeometry(0.15, 0.24), PAL.blue, f.p(u, y - 0.05, 0.058), f.rot(0, 0, 0.05));
      flat(new THREE.CircleGeometry(0.04, 14), 0xfffdf4, f.p(u, y - 0.02, 0.0595), f.rot());
    });
    sheet(bu + 0.12, by - 0.12, 0.5, 0.5, -0.07, 0xdff1ff, (u, y) => { // sun doodle
      flat(new THREE.CircleGeometry(0.12, 20), PAL.yellow, f.p(u, y - 0.02, 0.058), f.rot());
      flat(starGeometry(0.2, 0.13, 10), mix(PAL.orange, 0xffffff, 0.3), f.p(u, y - 0.02, 0.0575), f.rot());
    });
    sheet(bu + 0.6, by + 0.2, 0.4, 0.5, 0.09, 0xfff1c9, (u, y) => { // planet doodle
      flat(new THREE.CircleGeometry(0.1, 20), PAL.purple, f.p(u, y - 0.03, 0.058), f.rot());
      flat(new THREE.RingGeometry(0.13, 0.16, 24), PAL.teal, f.p(u, y - 0.03, 0.0585), f.rot(1.1, 0, 0.3));
    });
    // Stack of crates and a big plant in the back-left corner
    box(0.7, 0.5, 0.6, 0xffcf9e, f.p(3.9, 0.25, 0.42), f.rot(0, 0.1, 0), 0.05, 2);
    box(0.6, 0.42, 0.52, 0xa8dcc0, f.p(3.86, 0.71, 0.42), f.rot(0, -0.12, 0), 0.05, 2);
    ball(0.17, PAL.orange, f.p(3.1, 0.17, 0.5));
    blob(-half + 0.45, -3.8, 0.6, 0.75);
    plant(B, f.p(0.1, 0, 0.5), 1.35);
    blob(-half + 0.5, -0.1, 0.5, 0.5, 0.22);
  }

  // ======================= FRONT WALL (behind the player): cupboard, pictures, bunting =======================
  mark('front wall');
  {
    const f = frames.front;
    box(1.7, 1.9, 0.5, 0xa9d4f5, f.p(-2.6, 0.99, 0.27), f.rot(), 0.05, 2);
    for (const s of [-1, 1]) {
      box(0.78, 1.7, 0.04, 0xcfe6fb, f.p(-2.6 + s * 0.41, 1.0, 0.53), f.rot(), 0.035, 2);
      ball(0.04, PAL.bolt, f.p(-2.6 + s * 0.08, 1.0, 0.57), null, null, 10, 6);
    }
    blob(2.6, half - 0.4, 1.1, 0.6);
    plant(B, f.p(-3.9, 0, 0.45), 1.1);
    const pics = [[0.4, PAL.blue, 0xdff1ff], [1.6, PAL.red, 0xfff1c9], [2.8, PAL.green, 0xffe3ea]];
    pics.forEach(([u, c, paper], i) => {
      box(0.9, 0.9, 0.05, PAL.trim, f.p(u, 2.05, 0.025), f.rot(), 0.04, 2);
      flat(new THREE.PlaneGeometry(0.74, 0.74), paper, f.p(u, 2.05, 0.052), f.rot());
      const g = i === 0 ? new THREE.CircleGeometry(0.22, 24) : i === 1 ? starGeometry(0.27, 0.12) : new THREE.CircleGeometry(0.27, 3);
      flat(g, c, f.p(u, 2.05, 0.055), f.rot(0, 0, i === 2 ? Math.PI / 2 : 0));
    });
    box(1.5, 0.5, 0.5, PAL.woodMid, f.p(1.6, 0.25, 0.3), f.rot(), 0.05, 2);
    box(1.4, 0.1, 0.44, PAL.red, f.p(1.6, 0.54, 0.3), f.rot(), 0.04, 2);
    blob(-1.6, half - 0.4, 0.95, 0.55);
  }

  // ======================= CEILING: pendant lamps, bunting =======================
  mark('ceiling');
  {
    const shades = [PAL.red, PAL.yellow, PAL.blue];
    [-1.9, 0, 1.9].forEach((x, i) => {
      const z = -2.9, y = 2.72;
      cyl(0.012, H - y - 0.2, PAL.ink, [x, (H + y + 0.2) / 2, z], null, 0.004, 6);
      const pts = [[0.05, 0.3], [0.12, 0.27], [0.27, 0.12], [0.36, 0], [0.37, -0.03]].map(([a, b]) => new THREE.Vector2(a, b));
      const shade = new THREE.LatheGeometry(pts, 20);
      B.add(shade, shades[i], [x, y, z], null, null, { flat: 0.4 });
      const inner = new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p.x * 0.96, p.y - 0.004)), 20);
      inner.scale(-1, 1, 1);
      B.add(inner, 0xfff6cf, [x, y, z], null, null, { unlit: true });
      ball(0.1, 0xfffbe0, [x, y + 0.02, z], null, { unlit: true }, 12, 8);
    });
    // Bunting along the back wall, sagging between three hooks
    const flags = [PAL.red, PAL.yellow, PAL.teal, PAL.orange, PAL.blue, PAL.pink, PAL.green];
    const span = (x0, x1, n, z) => {
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n, x = x0 + (x1 - x0) * t;
        const y = H - 0.22 - Math.sin(t * Math.PI) * 0.22;
        const slope = -Math.cos(t * Math.PI) * 0.22 * Math.PI / (x1 - x0);
        const tri = new THREE.BufferGeometry();
        tri.setAttribute('position', new THREE.Float32BufferAttribute([-0.13, 0, 0, 0.13, 0, 0, 0, -0.3, 0], 3));
        tri.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
        flat(tri, mix(flags[k % flags.length], 0xffffff, 0.1), [x, y, z], [0, 0, Math.atan(slope)], { flat: 0.5 });
      }
    };
    span(-half + 0.1, -1.25, 12, -half + 0.09);
    span(1.25, half - 0.1, 12, -half + 0.09);
  }

  // ======================= Overlays: warm light pool, soft shade under the rug edge =======================
  mark('overlays');
  O.add(softBlob(rug.r + 0.5, rug.r + 0.5, 0xfff2c4, 0.3, { core: 0.6, segments: 40 }), null, [rug.x, 0.003, rug.z]);

  const baked = B.build(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), 'roomBaked');
  const overlay = O.build(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false }), 'roomOverlay');
  overlay.renderOrder = 1;
  group.add(baked, overlay);
  group.userData.triangles = baked.geometry.index.count / 3 + overlay.geometry.index.count / 3;
  group.userData.budget = budget.map(([name, n], i) => [name, (i + 1 < budget.length ? budget[i + 1][1] : group.userData.triangles) - n]);
  return { group };
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/** Rectangle [x0,x1]×[y0,y1] with a round hole (centre cx,cy, radius R), facing +z. */
function holePanel(x0, x1, y0, y1, cx, cy, R, seg) {
  const angles = [];
  for (let i = 0; i < seg; i++) angles.push((i / seg) * TAU);
  for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) angles.push((Math.atan2(y - cy, x - cx) + TAU) % TAU);
  angles.sort((a, b) => a - b);
  const pos = [], idx = [];
  const rings = 3;
  for (const a of angles) {
    const dx = Math.cos(a), dy = Math.sin(a);
    const tx = dx > 1e-9 ? (x1 - cx) / dx : dx < -1e-9 ? (x0 - cx) / dx : Infinity;
    const ty = dy > 1e-9 ? (y1 - cy) / dy : dy < -1e-9 ? (y0 - cy) / dy : Infinity;
    const tOut = Math.min(tx, ty);
    for (let k = 0; k < rings; k++) {
      const t = R + (tOut - R) * (k / (rings - 1)) ** 1.5;
      pos.push(cx + dx * t, cy + dy * t, 0);
    }
  }
  const n = angles.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (let k = 0; k < rings - 1; k++) {
      const a = i * rings + k, b = j * rings + k, c = j * rings + k + 1, d = i * rings + k + 1;
      idx.push(a, c, b, a, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const nor = new Float32Array(pos.length);
  for (let i = 2; i < nor.length; i += 3) nor[i] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setIndex(idx);
  return geo;
}

/** Inside of a round hole: a tube around z from z0 to z1 with inward normals. */
function tubeInside(R, z0, z1, seg) {
  const pos = [], nor = [], idx = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * TAU, x = Math.cos(a), y = Math.sin(a);
    pos.push(x * R, y * R, z0, x * R, y * R, z1);
    nor.push(-x, -y, 0, -x, -y, 0);
  }
  for (let i = 0; i < seg; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, b, c, c, b, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setIndex(idx);
  return geo;
}

/** Flat toy gear, extruded along +z. */
function gearGeometry(rOut, rIn, teeth, depth) {
  const s = new THREE.Shape();
  const n = teeth * 4;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU - TAU / n / 2;
    const rr = (i % 4 === 0 || i % 4 === 1) ? rOut : rIn;
    const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
    if (i) s.lineTo(x, y); else s.moveTo(x, y);
  }
  s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 1, curveSegments: 4 });
}

/** Potted plant with big round leaves. `at` = [x, y, z] of the pot's base. */
function plant(B, at, s = 1) {
  const [x, y, z] = at;
  B.add(roundedCylinder(0.2 * s, 0.34 * s, 0.05 * s, 16, 3), 0xff9d6b, [x, y + 0.17 * s, z]);
  B.add(roundedCylinder(0.22 * s, 0.07 * s, 0.03 * s, 16, 2), 0xffb48a, [x, y + 0.33 * s, z]);
  const greens = [0x4fc06a, 0x3aa85a, 0x6dd07a, 0x2f9a52];
  const leaves = [[0, 0.78, 0, 0.3], [0.2, 0.62, 0.08, 0.22], [-0.2, 0.66, -0.05, 0.24], [0.05, 0.6, -0.2, 0.2], [-0.06, 0.58, 0.2, 0.2], [0.12, 1.0, -0.04, 0.2], [-0.12, 0.96, 0.06, 0.19]];
  leaves.forEach(([dx, dy, dz, rad], i) => {
    B.add(new THREE.SphereGeometry(rad * s, 10, 7), greens[i % greens.length], [x + dx * s, y + dy * s, z + dz * s], null, [1, 1.15, 1]);
  });
  B.add(roundedCylinder(0.03 * s, 0.4 * s, 0.01, 6, 1), 0x8a5a3a, [x, y + 0.5 * s, z]);
}

/** Toy rocket standing on its fins. (u, y) = base centre in the wall frame. */
function rocket(B, f, u, y, w, h) {
  const k = h / 0.52;
  const body = [[0.001, 0.08], [0.07, 0.07], [0.1, 0.16], [0.105, 0.3], [0.085, 0.4], [0.04, 0.48], [0.001, 0.52]].map(([a, b]) => new THREE.Vector2(a * k, b * k));
  B.add(new THREE.LatheGeometry(body, 16), PAL.trim, f.p(u, y, w));
  const nose = [[0.086, 0.395], [0.045, 0.475], [0.001, 0.525]].map(([a, b]) => new THREE.Vector2(a * k * 1.03, b * k));
  B.add(new THREE.LatheGeometry(nose, 16), PAL.red, f.p(u, y, w));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.5;
    B.add(roundedBox(0.03 * k, 0.17 * k, 0.11 * k, 0.012 * k, 1), PAL.blue, f.p(u + Math.sin(a) * 0.11 * k, y + 0.085 * k, w + Math.cos(a) * 0.11 * k), f.rot(0, a, 0));
  }
  B.add(new THREE.SphereGeometry(0.035 * k, 10, 7), 0x7fd0ff, f.p(u, y + 0.3 * k, w + 0.085 * k), null, [1, 1, 0.5]);
  B.add(new THREE.TorusGeometry(0.038 * k, 0.012 * k, 5, 12), PAL.yellow, f.p(u, y + 0.3 * k, w + 0.097 * k), f.rot());
}

/** Chunky toy dump truck parked along a wall. */
function truck(B, f, u, w, s) {
  const p = (du, y, dw) => f.p(u + du * s, y * s, w + dw * s);
  B.add(roundedBox(0.95 * s, 0.14 * s, 0.42 * s, 0.04 * s, 2), PAL.ink, p(0, 0.2, 0), f.rot());
  B.add(roundedBox(0.3 * s, 0.34 * s, 0.4 * s, 0.07 * s, 2), PAL.red, p(-0.3, 0.42, 0), f.rot());
  B.add(roundedBox(0.2 * s, 0.14 * s, 0.34 * s, 0.03 * s, 1), 0xbfe4ff, p(-0.32, 0.49, 0.0), f.rot(), null, { unlit: true });
  B.add(roundedBox(0.56 * s, 0.26 * s, 0.44 * s, 0.05 * s, 2), PAL.yellow, p(0.17, 0.39, 0), f.rot(0, 0, -0.06));
  for (const du of [-0.3, 0.26]) for (const dw of [-1, 1]) {
    B.add(roundedCylinder(0.12 * s, 0.09 * s, 0.035 * s, 14, 2), PAL.ink, p(du, 0.12, dw * 0.21), f.rot(Math.PI / 2, 0, 0));
    B.add(roundedCylinder(0.055 * s, 0.1 * s, 0.01 * s, 10, 1), PAL.trim, p(du, 0.12, dw * 0.215), f.rot(Math.PI / 2, 0, 0));
  }
}

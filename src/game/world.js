import * as THREE from 'three';
import { CANNON, GROUP } from '../engine/physics.js';
import { GeoBuilder } from '../engine/geo-builder.js';
import { PAL, addToyLights, ToyMaterial, roundedBox, roundedCylinder, domeCap, softBlob, css } from '../engine/toy.js';
import { buildPlayroom } from './playroom.js';
import { CONSOLE, addConsoleBody } from './console.js';

// Layout constants shared by levels.
export const TABLE = {
  center: new THREE.Vector3(0, 0, -0.62),
  width: 1.5,
  depth: 0.75,
  top: 0.8, // y of the table surface
};

export const ROOM = { half: 5, height: 3.6 };

/** The round rug under the work area (baked into the room mesh). */
const RUG = { x: 0, z: -0.35, r: 1.62 };

/**
 * The only volume with live shadows: the bench top (and the sandbox's second
 * bench and the console deck) plus the air above it where props are stacked.
 */
const SHADOW_BOX = new THREE.Box3(new THREE.Vector3(-1.78, TABLE.top - 0.06, TABLE.center.z - TABLE.depth / 2 - 0.02), new THREE.Vector3(1.24, TABLE.top + 0.85, TABLE.center.z + TABLE.depth / 2 + 0.02));

/**
 * Builds the static environment: a sunny toy workshop, the workbench, lighting.
 * Returns { group, roomVisuals, setMixedReality } — roomVisuals is hidden in
 * mixed reality, while the bench, the console and their contact shadows stay.
 *
 * Render budget (one eye): the whole room including the rug is 2 draw calls with
 * the cheapest shader there is (baked vertex colours, MeshBasicMaterial); bench
 * frame + console body (baked), bench top (lit, receives shadows) and the contact
 * blobs add 3. One small shadow map covers the bench top only and is re-rendered
 * only when something moved.
 */
export function buildWorld(scene, physics) {
  const group = new THREE.Group();
  group.name = 'world';
  scene.add(group);
  const roomVisuals = new THREE.Group();
  roomVisuals.name = 'roomVisuals';
  group.add(roomVisuals);
  scene.userData.occluders = scene.userData.occluders || [];

  const room = ROOM.half, H = ROOM.height;

  // ---------- Lights (see LIGHT in engine/toy.js) ----------
  addToyLights(group, SHADOW_BOX);

  // ---------- Physics shell ----------
  const floorBody = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  floorBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  physics.add(floorBody);
  // Ceiling (zero-g sandbox objects would otherwise drift away forever).
  const ceilBody = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  ceilBody.quaternion.setFromEuler(Math.PI / 2, 0, 0);
  ceilBody.position.set(0, H, 0);
  physics.add(ceilBody);
  // Walls, so thrown things come back.
  for (const [x, z, ry] of [[0, -room, 0], [0, room, Math.PI], [-room, 0, Math.PI / 2], [room, 0, -Math.PI / 2]]) {
    const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(room, H / 2, 0.1)), collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
    body.position.set(x - Math.sin(ry) * 0.1, H / 2, z - Math.cos(ry) * 0.1);
    body.quaternion.setFromEuler(0, ry, 0);
    physics.add(body);
  }
  const topBody = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(TABLE.width / 2, 0.025, TABLE.depth / 2)), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  topBody.position.set(TABLE.center.x, TABLE.top - 0.025, TABLE.center.z);
  physics.add(topBody);

  // ---------- Room (baked, 2 draw calls) ----------
  const playroom = buildPlayroom({ half: room, H, rug: RUG });
  roomVisuals.add(playroom.group);

  // ---------- Workbench (+ console trim), visible in MR too ----------
  const bench = buildBench();
  group.add(bench.group);
  scene.userData.occluders.push(bench.top);

  // Fake contact shadows (soft vertex-alpha blobs) under bench and console: one draw call.
  const blobs = new GeoBuilder({ alpha: true });
  blobs.add(softBlob(TABLE.width / 2 + 0.2, TABLE.depth / 2 + 0.18, 0x4a2c16, 0.34, { core: 0.55 }), null, [TABLE.center.x, 0.012, TABLE.center.z]);
  blobs.add(softBlob(CONSOLE.w / 2 + 0.16, CONSOLE.d / 2 + 0.16, 0x4a2c16, 0.36, { core: 0.5 }), null, [CONSOLE.x, 0.012, CONSOLE.z]);
  const blobMesh = blobs.build(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false }), 'contactShadows');
  blobMesh.renderOrder = 1;
  group.add(blobMesh);

  return {
    group,
    roomVisuals,
    setMixedReality(on) {
      roomVisuals.visible = !on;
    },
  };
}

/**
 * Work surface texture: a pale "blueprint" cutting mat with a 10 cm grid inset
 * in a birch border. Light and cool, so the saturated warm toys pop on it; the
 * grid gives the hands a sense of scale and distance.
 */
function benchTopTexture() {
  const W = 1024, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const ppm = W / TABLE.width;
  // Birch border with a few soft, hand-drawn grain strokes.
  ctx.fillStyle = css(PAL.wood);
  ctx.fillRect(0, 0, W, H);
  ctx.lineCap = 'round';
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 26; i++) {
    const y = rnd() * H, x = rnd() * W, len = 60 + rnd() * 220;
    ctx.strokeStyle = `rgba(190, 130, 70, ${0.16 + rnd() * 0.14})`;
    ctx.lineWidth = 2 + rnd() * 3;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + len / 2, y + (rnd() - 0.5) * 10, x + len, y);
    ctx.stroke();
  }
  // Mat
  const m = Math.round(0.05 * ppm), r = Math.round(0.035 * ppm);
  const rr = (x, y, w, h, rad) => {
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad); ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad); ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  };
  rr(m - 5, m - 3, W - 2 * m + 10, H - 2 * m + 10, r + 4);
  ctx.fillStyle = 'rgba(160, 105, 60, 0.45)'; // thin shade: the mat sits in a shallow recess
  ctx.fill();
  rr(m, m, W - 2 * m, H - 2 * m, r);
  ctx.fillStyle = css(PAL.mat);
  ctx.fill();
  ctx.save();
  ctx.clip();
  // Grid: every 10 cm from the bench centre, with finer 5 cm ticks.
  const cx = W / 2, cy = H / 2, step = 0.1 * ppm;
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let x = cx % step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
  for (let y = cy % step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  for (let x = (cx % step) + step / 2; x < W; x += step) {
    for (let y = (cy % step) + step / 2; y < H; y += step) { ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill(); }
  }
  ctx.restore();
  rr(m + 9, m + 9, W - 2 * m - 18, H - 2 * m - 18, r - 6);
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 4;
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Chunky toy workbench: thick birch top with a blueprint mat, fat painted legs
 * with yellow bolts, a shelf with toy bins. Frame and console trim are static
 * and baked into ONE unlit mesh; only the top (which receives shadows) is lit.
 */
function buildBench() {
  const g = new THREE.Group();
  g.name = 'bench';
  const { center: c, width: W, depth: D, top: T } = TABLE;
  const thick = 0.06;

  // --- Top: one rounded slab. Sides sample the plain birch border of the texture. ---
  const topGeo = roundedBox(W, thick, D, 0.02, 3);
  {
    const uv = topGeo.attributes.uv, nor = topGeo.attributes.normal, pos = topGeo.attributes.position;
    for (let i = 0; i < uv.count; i++) {
      // Planar mapping from above for everything that faces up; birch for the rest.
      if (nor.getY(i) > 0.3) uv.setXY(i, pos.getX(i) / W + 0.5, 0.5 - pos.getZ(i) / D);
      else uv.setXY(i, 0.012, 0.5);
    }
  }
  const top = new THREE.Mesh(topGeo, new ToyMaterial({ map: benchTopTexture(), gloss: 0.1, rim: 0.25 }));
  top.position.set(c.x, T - thick / 2, c.z);
  top.receiveShadow = true; // nothing below it receives shadows, so it does not cast
  top.name = 'benchTop';
  top.matrixAutoUpdate = false;
  top.updateMatrix();

  // --- Frame (baked) ---
  const b = new GeoBuilder({ bake: true });
  const legW = 0.095, legX = W / 2 - 0.1, legZ = D / 2 - 0.095, legH = T - thick;
  const under = (v) => (v.y > T - 0.2 ? 0.82 : 1); // soft occlusion right under the top
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = c.x + sx * legX, z = c.z + sz * legZ;
    b.add(roundedBox(legW, legH - 0.035, legW, 0.022, 2), PAL.frame, [x, 0.035 + (legH - 0.035) / 2, z], null, null, { ao: under });
    b.add(roundedCylinder(0.06, 0.045, 0.014, 12, 1), PAL.woodMid, [x, 0.0225, z]);
    // Bolts on the outer faces
    const bolt = () => domeCap(0.016, 0.008, 8, 2);
    b.add(bolt(), PAL.bolt, [x, legH - 0.06, z + sz * (legW / 2 - 0.001)], [sz * Math.PI / 2, 0, 0]);
    b.add(bolt(), PAL.bolt, [x + sx * (legW / 2 - 0.001), legH - 0.06, z], [0, 0, -sx * Math.PI / 2]);
  }
  const apronY = legH - 0.06;
  for (const s of [-1, 1]) {
    b.add(roundedBox(legX * 2 - legW + 0.01, 0.095, 0.04, 0.014, 1), PAL.frameDark, [c.x, apronY, c.z + s * legZ], null, null, { ao: under });
    b.add(roundedBox(0.04, 0.095, legZ * 2 - legW + 0.01, 0.014, 1), PAL.frameDark, [c.x + s * legX, apronY, c.z], null, null, { ao: under });
    b.add(roundedBox(0.045, 0.05, legZ * 2 - legW + 0.01, 0.016, 1), PAL.frame, [c.x + s * legX, 0.2, c.z]);
  }
  // Drawer front with a round yellow knob (player's side)
  b.add(roundedBox(0.44, 0.075, 0.03, 0.014, 2), PAL.wood, [c.x - 0.28, apronY, c.z + legZ + 0.022]);
  b.add(new THREE.SphereGeometry(0.02, 12, 8), PAL.bolt, [c.x - 0.28, apronY, c.z + legZ + 0.05]);
  // Lower shelf with toy bins and a ball
  b.add(roundedBox(legX * 2 + 0.02, 0.03, legZ * 2 + 0.02, 0.012, 1), PAL.wood, [c.x, 0.24, c.z]);
  b.add(roundedBox(0.36, 0.2, 0.3, 0.035, 2), PAL.yellow, [c.x - 0.36, 0.355, c.z - 0.02], [0, 0.1, 0]);
  b.add(roundedBox(0.3, 0.035, 0.24, 0.012, 1), 0xffe9a6, [c.x - 0.36, 0.452, c.z - 0.02], [0, 0.1, 0]);
  b.add(roundedBox(0.28, 0.17, 0.26, 0.035, 2), PAL.red, [c.x + 0.05, 0.34, c.z + 0.02], [0, -0.18, 0]);
  b.add(roundedBox(0.22, 0.035, 0.2, 0.012, 1), 0xffb3a8, [c.x + 0.05, 0.422, c.z + 0.02], [0, -0.18, 0]);
  b.add(new THREE.SphereGeometry(0.1, 14, 9), PAL.teal, [c.x + 0.4, 0.355, c.z - 0.02]);

  // --- Console body (foot, column, slanted head, button collars) ---
  addConsoleBody(b);

  const frame = b.build(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), 'benchFrame');
  g.add(top, frame);
  return { group: g, top };
}

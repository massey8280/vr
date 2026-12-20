import * as THREE from 'three';
import { CANNON, GROUP } from '../engine/physics.js';
import { GeoBuilder, scaleUV } from '../engine/geo-builder.js';
import { woodTexture, floorTexture, wallTexture, ceilingTexture, rugTexture, blobTexture } from './textures.js';
import { buildLabDressing } from './lab-dressing.js';

// Layout constants shared by levels.
export const TABLE = {
  center: new THREE.Vector3(0, 0, -0.62),
  width: 1.5,
  depth: 0.75,
  top: 0.8, // y of the table surface
};

// Where game.js puts the level console (kept in sync by hand: visual shell only).
const CONSOLE = { x: TABLE.width / 2 + 0.28, z: TABLE.center.z + 0.25, w: 0.34, d: 0.26, top: 0.95 };

export const ROOM = { half: 5, height: 3.2 };

/**
 * Builds the static lab environment: room, workbench, lighting.
 * Returns { group, roomVisuals, setMixedReality } — roomVisuals is hidden in
 * mixed reality, while the bench, its contact shadow and the MR shadow
 * catcher stay.
 *
 * Draw-call budget: the whole room is ~20 calls. Static props are merged per
 * material with vertex colours (see GeoBuilder), printed surfaces share one
 * canvas atlas, and only the bench casts into the (tight) shadow map.
 */
export function buildWorld(scene, physics) {
  const group = new THREE.Group();
  group.name = 'world';
  scene.add(group);
  const roomVisuals = new THREE.Group();
  roomVisuals.name = 'roomVisuals';
  group.add(roomVisuals);
  scene.userData.occluders = scene.userData.occluders || [];

  const mats = makeMaterials(scene.environment);
  const room = ROOM.half, H = ROOM.height;

  // ---------- Lights ----------
  // Cool sky / warm bounce: the IBL (env.js) does most of the ambient work.
  const hemi = new THREE.HemisphereLight(0xd6e4ff, 0x5a4030, 0.35);
  group.add(hemi);
  // ONE shadow caster: a warm key light from the windows' side, mostly overhead
  // so shadows land right under objects (good for judging where they'll drop).
  const sun = new THREE.DirectionalLight(0xffe4c4, 3.4);
  sun.position.set(TABLE.center.x - 1.1, TABLE.top + 3.0, TABLE.center.z + 0.9);
  sun.target.position.set(TABLE.center.x, TABLE.top, TABLE.center.z);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const S = 1.35; // tight frustum around bench + console
  sun.shadow.camera.left = -S;
  sun.shadow.camera.right = S;
  sun.shadow.camera.top = S;
  sun.shadow.camera.bottom = -S;
  sun.shadow.camera.near = 0.5;
  sun.shadow.camera.far = 6;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.012;
  group.add(sun, sun.target);

  // ---------- Floor ----------
  const floor = new THREE.Mesh(scaleUV(new THREE.PlaneGeometry(room * 2, room * 2), room * 2, room * 2), mats.floor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  floor.name = 'floor';
  roomVisuals.add(floor);
  // Shadow catcher for mixed reality (only visible when the room is hidden)
  const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(room * 2, room * 2), new THREE.ShadowMaterial({ opacity: 0.35 }));
  shadowCatcher.rotation.x = -Math.PI / 2;
  shadowCatcher.position.y = 0.001;
  shadowCatcher.receiveShadow = true;
  shadowCatcher.visible = false;
  group.add(shadowCatcher);

  const floorBody = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  floorBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  physics.add(floorBody);
  // Ceiling (zero-g sandbox objects would otherwise drift away forever).
  const ceilBody = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  ceilBody.quaternion.setFromEuler(Math.PI / 2, 0, 0);
  ceilBody.position.set(0, ROOM.height, 0);
  physics.add(ceilBody);

  // ---------- Walls (one merged mesh) + physics so thrown things come back ----------
  const wallDefs = [
    [0, H / 2, -room, 0],
    [0, H / 2, room, Math.PI],
    [-room, H / 2, 0, Math.PI / 2],
    [room, H / 2, 0, -Math.PI / 2],
  ];
  const walls = new GeoBuilder();
  for (const [x, y, z, ry] of wallDefs) {
    walls.add(scaleUV(new THREE.PlaneGeometry(room * 2, H), room, 1), 0xffffff, [x, y, z], [0, ry, 0]);
    const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(room, H / 2, 0.1)), collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
    body.position.set(x - Math.sin(ry) * 0.1, y, z - Math.cos(ry) * 0.1);
    body.quaternion.setFromEuler(0, ry, 0);
    physics.add(body);
  }
  roomVisuals.add(walls.build(mats.wall, 'walls'));
  // Ceiling
  const ceil = new THREE.Mesh(scaleUV(new THREE.PlaneGeometry(room * 2, room * 2), room * 2 / 0.6, room * 2 / 0.6), mats.ceiling);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H;
  ceil.name = 'ceiling';
  roomVisuals.add(ceil);

  // Rug under the work area
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.95), mats.rug);
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(TABLE.center.x, 0.002, TABLE.center.z + 0.3);
  rug.receiveShadow = true;
  rug.name = 'rug';
  roomVisuals.add(rug);

  // ---------- Workbench (+ console shell), visible in MR too ----------
  const bench = buildBench(mats);
  group.add(bench.group);
  scene.userData.occluders.push(bench.top);
  const topBody = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(TABLE.width / 2, 0.025, TABLE.depth / 2)), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  topBody.position.set(TABLE.center.x, TABLE.top - 0.025, TABLE.center.z);
  physics.add(topBody);

  // Fake contact shadows (soft blobs) under bench and console: one draw call.
  const blobs = new GeoBuilder();
  blobs.add(new THREE.PlaneGeometry(TABLE.width + 0.5, TABLE.depth + 0.45), 0xffffff, [TABLE.center.x, 0.006, TABLE.center.z], [-Math.PI / 2, 0, 0]);
  blobs.add(new THREE.PlaneGeometry(CONSOLE.w + 0.3, CONSOLE.d + 0.3), 0xffffff, [CONSOLE.x, 0.006, CONSOLE.z], [-Math.PI / 2, 0, 0]);
  const blobMesh = blobs.build(mats.blob, 'contactShadows');
  blobMesh.renderOrder = -1;
  group.add(blobMesh);

  // ---------- Room dressing (shelves, chalkboard, windows, lamps…) ----------
  const dressing = buildLabDressing(mats, { room, H, TABLE });
  roomVisuals.add(dressing.group);

  return {
    group,
    roomVisuals,
    setMixedReality(on) {
      roomVisuals.visible = !on;
      shadowCatcher.visible = on;
    },
  };
}

function makeMaterials(env) {
  // Shiny things get the IBL explicitly with a stronger reflection than the
  // scene-wide (deliberately low, it has no occlusion) environment intensity.
  const refl = (intensity) => (env ? { envMap: env, envMapIntensity: intensity } : {});
  const wood = woodTexture();
  const floorMap = floorTexture();
  const wallMap = wallTexture();
  const ceilMap = ceilingTexture();
  return {
    floor: new THREE.MeshStandardMaterial({ map: floorMap, roughness: 0.55, metalness: 0 }),
    wall: new THREE.MeshLambertMaterial({ map: wallMap, vertexColors: true }),
    ceiling: new THREE.MeshLambertMaterial({ map: ceilMap, emissive: 0x8a8274, emissiveMap: ceilMap, emissiveIntensity: 0.85 }),
    rug: new THREE.MeshLambertMaterial({ map: rugTexture(), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    blob: new THREE.MeshBasicMaterial({
      color: 0x000000, alphaMap: blobTexture(), transparent: true, opacity: 0.6, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }),
    // Vertex-coloured shared materials for merged props
    wood: new THREE.MeshStandardMaterial({ map: wood, vertexColors: true, roughness: 0.58, metalness: 0 }),
    metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.75, ...refl(0.7) }),
    glossy: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0, ...refl(0.3) }),
    matte: new THREE.MeshLambertMaterial({ vertexColors: true }),
    glass: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.28, depthWrite: false, ...refl(1.2) }),
    glow: new THREE.MeshBasicMaterial({ vertexColors: true }),
  };
}

/** Wooden butcher-block bench on a painted steel frame, plus a matching shell for the console. */
function buildBench(mats) {
  const g = new THREE.Group();
  g.name = 'bench';
  const { center: c, width: W, depth: D, top: T } = TABLE;
  const thick = 0.05, trim = 0.022;
  const wood = new GeoBuilder();
  const metal = new GeoBuilder();
  const WOOD = 0xffffff, TRIM = 0x8a6448, STEEL = 0x3b4656, DARK = 0x1c1f24, BRASS = 0xc9a15a;

  // Top: planks inset by the trim, so the outer size matches the physics box exactly.
  wood.add(new THREE.BoxGeometry(W - trim * 2, thick, D - trim * 2), WOOD, [c.x, T - thick / 2, c.z]);
  // Edge trim (darker hardwood band)
  for (const s of [-1, 1]) {
    wood.add(new THREE.BoxGeometry(W, thick + 0.004, trim), TRIM, [c.x, T - thick / 2 - 0.002, c.z + s * (D / 2 - trim / 2)]);
    wood.add(new THREE.BoxGeometry(trim, thick + 0.004, D - trim * 2), TRIM, [c.x + s * (W / 2 - trim / 2), T - thick / 2 - 0.002, c.z]);
  }
  // Steel frame: legs, aprons, stretchers, feet
  const legX = W / 2 - 0.07, legZ = D / 2 - 0.07, legH = T - thick;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = c.x + sx * legX, z = c.z + sz * legZ;
    metal.add(new THREE.BoxGeometry(0.05, legH - 0.03, 0.05), STEEL, [x, 0.03 + (legH - 0.03) / 2, z]);
    metal.add(new THREE.CylinderGeometry(0.022, 0.028, 0.03, 10), DARK, [x, 0.015, z]);
  }
  const apronY = T - thick - 0.04;
  for (const s of [-1, 1]) {
    metal.add(new THREE.BoxGeometry(legX * 2, 0.07, 0.025), STEEL, [c.x, apronY, c.z + s * legZ]);
    metal.add(new THREE.BoxGeometry(0.025, 0.07, legZ * 2), STEEL, [c.x + s * legX, apronY, c.z]);
    metal.add(new THREE.BoxGeometry(0.03, 0.035, legZ * 2), STEEL, [c.x + s * legX, 0.16, c.z]);
  }
  metal.add(new THREE.BoxGeometry(legX * 2, 0.035, 0.03), STEEL, [c.x, 0.16, c.z + legZ]);
  metal.add(new THREE.BoxGeometry(legX * 2, 0.035, 0.03), STEEL, [c.x, 0.16, c.z - legZ]);
  // Drawer front with a brass handle (on the player's side)
  wood.add(new THREE.BoxGeometry(0.42, 0.06, 0.012), TRIM, [c.x + 0.35, apronY, c.z + legZ + 0.016]);
  metal.add(new THREE.BoxGeometry(0.1, 0.012, 0.015), BRASS, [c.x + 0.35, apronY, c.z + legZ + 0.03]);
  // Lower shelf with a couple of wooden crates
  wood.add(new THREE.BoxGeometry(legX * 2 - 0.02, 0.02, legZ * 2 - 0.02), 0xb89a80, [c.x, 0.188, c.z]);
  wood.add(new THREE.BoxGeometry(0.34, 0.2, 0.3), 0xc8a582, [c.x - 0.38, 0.298, c.z - 0.05], [0, 0.12, 0]);
  wood.add(new THREE.BoxGeometry(0.26, 0.16, 0.26), 0xa07a5a, [c.x + 0.05, 0.278, c.z + 0.02], [0, -0.2, 0]);
  metal.add(new THREE.CylinderGeometry(0.07, 0.07, 0.2, 14), 0x9c3b2e, [c.x + 0.42, 0.298, c.z]);

  // Console shell: wooden cabinet panels + steel corner posts hugging game.js's console box.
  const K = CONSOLE, hh = K.top - 0.03;
  const ox = K.w / 2 + 0.011, oz = K.d / 2 + 0.011;
  for (const s of [-1, 1]) {
    wood.add(new THREE.BoxGeometry(0.02, hh - 0.08, K.d + 0.002), WOOD, [K.x + s * ox, 0.08 + (hh - 0.08) / 2, K.z]);
    wood.add(new THREE.BoxGeometry(K.w + 0.002, hh - 0.08, 0.02), WOOD, [K.x, 0.08 + (hh - 0.08) / 2, K.z + s * oz]);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    metal.add(new THREE.BoxGeometry(0.03, hh, 0.03), STEEL, [K.x + sx * ox, hh / 2, K.z + sz * oz]);
  }
  metal.add(new THREE.BoxGeometry(K.w + 0.04, 0.08, K.d + 0.04), STEEL, [K.x, 0.04, K.z]);
  metal.add(new THREE.BoxGeometry(K.w + 0.05, 0.02, K.d + 0.05), STEEL, [K.x, hh - 0.01, K.z]);
  // Brass nameplate on the console front
  metal.add(new THREE.BoxGeometry(0.16, 0.04, 0.006), BRASS, [K.x, hh - 0.12, K.z + oz + 0.012]);

  const top = wood.build(mats.wood, 'benchWood');
  top.castShadow = top.receiveShadow = true;
  const frame = metal.build(mats.metal, 'benchFrame');
  frame.castShadow = true;
  frame.receiveShadow = true;
  g.add(top, frame);
  return { group: g, top };
}

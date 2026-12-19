import * as THREE from 'three';
import { CANNON, GROUP } from '../engine/physics.js';

// Layout constants shared by levels.
export const TABLE = {
  center: new THREE.Vector3(0, 0, -0.62),
  width: 1.5,
  depth: 0.75,
  top: 0.8, // y of the table surface
};

/**
 * Builds the static lab environment: room, workbench, lighting.
 * Returns { group, roomVisuals } — roomVisuals is hidden in mixed reality.
 */
export function buildWorld(scene, physics) {
  const group = new THREE.Group();
  scene.add(group);
  const roomVisuals = new THREE.Group();
  group.add(roomVisuals);
  scene.userData.occluders = scene.userData.occluders || [];

  // Lights
  const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x2a2420, 1.1);
  group.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(1.5, 3.5, 1.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -2;
  sun.shadow.camera.right = 2;
  sun.shadow.camera.top = 2;
  sun.shadow.camera.bottom = -2;
  sun.shadow.camera.near = 0.5;
  sun.shadow.camera.far = 8;
  sun.shadow.bias = -0.0005;
  sun.target.position.set(0, 0.8, -0.6);
  group.add(sun, sun.target);

  // Floor
  const floorTex = makeGridTexture();
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(8, 8);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(10, 10),
    new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.9 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  roomVisuals.add(floor);
  // Shadow catcher for mixed reality (only visible when the room is hidden)
  const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.ShadowMaterial({ opacity: 0.35 }));
  shadowCatcher.rotation.x = -Math.PI / 2;
  shadowCatcher.position.y = 0.001;
  shadowCatcher.receiveShadow = true;
  shadowCatcher.visible = false;
  group.add(shadowCatcher);

  const floorBody = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  floorBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  physics.add(floorBody);

  // Walls (visual + physics so thrown things come back)
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x46506a, roughness: 0.95 });
  const room = 5;
  const H = 3.2;
  const wallDefs = [
    [0, H / 2, -room, 0],
    [0, H / 2, room, Math.PI],
    [-room, H / 2, 0, Math.PI / 2],
    [room, H / 2, 0, -Math.PI / 2],
  ];
  for (const [x, y, z, ry] of wallDefs) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(room * 2, H), wallMat);
    wall.position.set(x, y, z);
    wall.rotation.y = ry;
    roomVisuals.add(wall);
    const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(room, H / 2, 0.1)), collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
    body.position.set(x - Math.sin(ry) * 0.1, y, z - Math.cos(ry) * 0.1);
    body.quaternion.setFromEuler(0, ry, 0);
    physics.add(body);
  }
  // Ceiling glow strips for atmosphere
  const stripMat = new THREE.MeshBasicMaterial({ color: 0xfff2dd });
  for (let i = -1; i <= 1; i++) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 4), stripMat);
    strip.position.set(i * 1.6, H - 0.02, 0);
    roomVisuals.add(strip);
  }
  // Ceiling
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(room * 2, room * 2), new THREE.MeshStandardMaterial({ color: 0x3a4152 }));
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H;
  roomVisuals.add(ceil);

  // Workbench
  const bench = new THREE.Group();
  const topMat = new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.7 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0x3a3f4a, roughness: 0.5, metalness: 0.4 });
  const thick = 0.05;
  const top = new THREE.Mesh(new THREE.BoxGeometry(TABLE.width, thick, TABLE.depth), topMat);
  top.position.set(TABLE.center.x, TABLE.top - thick / 2, TABLE.center.z);
  top.castShadow = top.receiveShadow = true;
  bench.add(top);
  scene.userData.occluders.push(top);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, TABLE.top - thick, 0.05), legMat);
    leg.position.set(TABLE.center.x + sx * (TABLE.width / 2 - 0.06), (TABLE.top - thick) / 2, TABLE.center.z + sz * (TABLE.depth / 2 - 0.06));
    leg.castShadow = true;
    bench.add(leg);
  }
  group.add(bench);
  const topBody = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(TABLE.width / 2, thick / 2, TABLE.depth / 2)), material: physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
  topBody.position.set(TABLE.center.x, TABLE.top - thick / 2, TABLE.center.z);
  physics.add(topBody);

  return {
    group,
    roomVisuals,
    setMixedReality(on) {
      roomVisuals.visible = !on;
      shadowCatcher.visible = on;
    },
  };
}

function makeGridTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3a4150';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#4b5466';
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, 256, 256);
  ctx.strokeStyle = '#434b5c';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(128, 0); ctx.lineTo(128, 256);
  ctx.moveTo(0, 128); ctx.lineTo(256, 128);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

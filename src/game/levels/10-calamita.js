// Magnet relay: a steel key lies at the bottom of a tall glass case. Hands
// can't reach it (the glass blocks the pointer, and the key ignores grabs and
// fingertips while it is inside). Two electromagnets, each switched by a lever:
// magnet 1 sits on the glass roof and can lift the key to the ceiling of the
// case; magnet 2 hangs outside, level with a window at the top of the case,
// above the pressure plate, but is too far away to lift the key from the floor.
// Hand the key over (1 on, 2 on, 1 off), then switch 2 off to drop it on the plate.
import * as THREE from 'three';
import { GROUP } from '../../engine/physics.js';
import { magnet, lever, setMagnetic, mergeGeometries } from '../mechanisms.js';

const CASE_X = -0.22, CASE_Z = -0.76;
const IN = 0.15;          // inner width/depth of the case
const WALL = 0.03;        // glass thickness (thick colliders)
const ROOF_Y = 0.40;      // roof underside above the table
const WINDOW_Y = 0.29;    // top of the short (+x) wall: the window is above it
const M2_DX = 0.27;       // magnet 2 offset (+x) from the case centre
const KEY = 0.06;         // key block size
const KEY_MASS = 0.4;

/** Steel block with a key printed on its faces. */
function keyMaterial() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#c9a43a';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = 'rgba(0,0,0,0.25)';
  g.lineWidth = 8;
  g.strokeRect(4, 4, 120, 120);
  g.fillStyle = g.strokeStyle = '#3a2c0a';
  g.lineWidth = 11;
  g.beginPath(); g.arc(38, 64, 19, 0, Math.PI * 2); g.stroke();
  g.fillRect(56, 58, 52, 12);
  g.fillRect(90, 68, 9, 16);
  g.fillRect(76, 68, 8, 11);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.3, metalness: 0.6 });
}

export default {
  id: 'calamita',
  title: 'Calamita',
  goal: 'Tira fuori la chiave dalla teca di vetro e posala sulla piastra.',
  hint: 'Le leve accendono e spengono le due calamite. Una calamita attira la chiave solo se è abbastanza vicina.',
  hint2: 'Accendi la calamita 1: la chiave sale. Poi accendi la 2 e solo dopo spegni la 1: la chiave passa dalla finestra alla 2. Spegnendo la 2 cade sulla piastra.',
  stars: [35, 90],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top;
    const H = IN / 2 + WALL / 2; // wall centre offset from the case centre
    const glassMat = new THREE.MeshStandardMaterial({ color: 0xbfe6ff, roughness: 0.1, metalness: 0.1, transparent: true, opacity: 0.22, depthWrite: false });

    // ---------- Glass case: invisible colliders + one merged glass mesh ----------
    const parts = [
      // [size, centre]
      [[IN + 2 * WALL, ROOF_Y, WALL], [CASE_X, T + ROOF_Y / 2, CASE_Z - H]],         // back
      [[IN + 2 * WALL, ROOF_Y, WALL], [CASE_X, T + ROOF_Y / 2, CASE_Z + H]],         // front
      [[WALL, ROOF_Y, IN], [CASE_X - H, T + ROOF_Y / 2, CASE_Z]],                    // left
      [[WALL, WINDOW_Y, IN], [CASE_X + H, T + WINDOW_Y / 2, CASE_Z]],                // right, short: window above
      [[IN + 2 * WALL, WALL, IN + 2 * WALL], [CASE_X, T + ROOF_Y + WALL / 2, CASE_Z]], // roof
    ];
    for (const [size, pos] of parts) props.solid({ pos, size, visible: false });
    const glass = new THREE.Mesh(mergeGeometries(parts.map(([s, p]) => [new THREE.BoxGeometry(...s), new THREE.Matrix4().makeTranslation(...p)])), glassMat);
    glass.renderOrder = 2;
    props.decor(glass);
    // The glass blocks the pointer (distance grab) like a wall.
    props.scene.userData.occluders.push(glass);
    props.occluders.push(glass);
    // Dark frame along the vertical edges, the window sill and the base.
    const frameParts = [];
    const fy = T + ROOF_Y / 2 + WALL / 2;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) frameParts.push([new THREE.BoxGeometry(0.016, ROOF_Y + WALL, 0.016), new THREE.Matrix4().makeTranslation(CASE_X + sx * (H + WALL / 2), fy, CASE_Z + sz * (H + WALL / 2))]);
    frameParts.push([new THREE.BoxGeometry(0.012, 0.012, IN + 2 * WALL), new THREE.Matrix4().makeTranslation(CASE_X + H + WALL / 2, T + WINDOW_Y, CASE_Z)]);
    frameParts.push([new THREE.BoxGeometry(IN + 2 * WALL + 0.03, 0.01, IN + 2 * WALL + 0.03), new THREE.Matrix4().makeTranslation(CASE_X, T + 0.005, CASE_Z)]);
    const frame = new THREE.Mesh(mergeGeometries(frameParts), new THREE.MeshStandardMaterial({ color: 0x2b303a, roughness: 0.5, metalness: 0.4 }));
    frame.castShadow = true;
    props.decor(frame);

    // ---------- Key ----------
    const key = props.box({ pos: [CASE_X - 0.02, T + KEY / 2 + 0.001, CASE_Z + 0.01], size: [KEY, KEY, KEY], mass: KEY_MASS, color: COLORS.yellow, grabbable: false, kind: 'key' });
    key.mesh.material.dispose();
    key.mesh.material = keyMaterial();
    setMagnetic(key);
    key.body.allowSleep = false;
    // Inside the case the key can't be grabbed or pushed by fingertips (they pass through glass).
    const inCase = (p) => Math.abs(p.x - CASE_X) < H + WALL / 2 + 0.005 && Math.abs(p.z - CASE_Z) < H + WALL / 2 + 0.005 && p.y < T + ROOF_Y + WALL;
    let protectedNow = null;
    const setProtected = (v) => {
      if (v === protectedNow) return;
      protectedNow = v;
      if (v) {
        props.grab.remove(key.body);
        key.body.collisionFilterMask = GROUP.STATIC | GROUP.DYNAMIC;
      } else {
        props.grab.add(key.body);
        key.body.collisionFilterMask = GROUP.STATIC | GROUP.DYNAMIC | GROUP.POKE;
      }
    };
    setProtected(true);

    // ---------- Magnets ----------
    // Magnet 1 sits on the glass roof (core bottom = roof top).
    const m1Pos = [CASE_X, T + ROOF_Y + WALL + 0.065, CASE_Z];
    // Magnet 2 hangs outside: its poles are level with the window.
    const m2Pos = [CASE_X + M2_DX, T + ROOF_Y + 0.07, CASE_Z];
    const lv1 = lever(props, { pos: [-0.42, T, -0.42], color: COLORS.red });
    const lv2 = lever(props, { pos: [0.3, T, -0.42], color: COLORS.blue });
    const mag1 = magnet(props, { pos: m1Pos, radius: 0.5, strength: 60, on: false, signal: lv1, label: 'Calamita 1' });
    const mag2 = magnet(props, { pos: m2Pos, radius: 0.5, strength: 45, on: false, signal: lv2, label: 'Calamita 2' });
    props.label('Calamita 1', { pos: [-0.42, T + 0.002, -0.33], rot: [-Math.PI / 2, 0, 0], width: 0.13, height: 0.03, color: '#ff9a9a' });
    props.label('Calamita 2', { pos: [0.3, T + 0.002, -0.33], rot: [-Math.PI / 2, 0, 0], width: 0.13, height: 0.03, color: '#9ac8ff' });

    // Gantry holding magnet 2 (visual only, behind the key's path): post + arm.
    const gx = m2Pos[0], gTop = m2Pos[1] + 0.08;
    const gantry = new THREE.Mesh(mergeGeometries([
      [new THREE.BoxGeometry(0.035, gTop - T, 0.035), new THREE.Matrix4().makeTranslation(gx + 0.13, (gTop + T) / 2, CASE_Z - 0.1)],
      [new THREE.BoxGeometry(0.035, 0.035, 0.12), new THREE.Matrix4().makeTranslation(gx + 0.13, gTop, CASE_Z - 0.05)],
      [new THREE.BoxGeometry(0.16, 0.03, 0.03), new THREE.Matrix4().makeTranslation(gx + 0.06, gTop, CASE_Z)],
      [new THREE.BoxGeometry(0.1, 0.012, 0.1), new THREE.Matrix4().makeTranslation(gx + 0.13, T + 0.006, CASE_Z - 0.1)],
    ]), new THREE.MeshStandardMaterial({ color: 0x3a4152, roughness: 0.5, metalness: 0.3 }));
    gantry.castShadow = true;
    props.decor(gantry);

    // ---------- Plate under magnet 2 ----------
    const plate = props.plate({ pos: [m2Pos[0], T, CASE_Z], size: [0.16, 0.16], need: KEY_MASS, label: false, color: COLORS.yellow });
    props.label('Chiave', { pos: [m2Pos[0], T + 0.0205, CASE_Z + 0.115], rot: [-Math.PI / 2, 0, 0], width: 0.11, height: 0.03 });

    // Static bodies get their AABB before their position is set: refresh them.
    for (const b of props.physics.world.bodies) if (b.mass === 0 && b.shapes.length) b.updateAABB();
    props.physics.world.broadphase.dirty = true;

    props.every(() => setProtected(inCase(key.body.position)));

    // Stuck under a pole the key's centre sits right at the pull point, so the
    // field keeps flipping direction and the key spins in place (2-5 rad/s).
    // Released like that it lands on an edge and tumbles off the plate: hold it
    // still while it clings to a magnet.
    // The solver re-creates some spin every substep, so also let go of it cleanly
    // the moment the magnet holding it switches off.
    const kb = key.body;
    const mags = [mag1, mag2].map(m => ({ m, was: m.on }));
    props.preStep(() => {
      const held = props.grab.isHeld(kb);
      for (const s of mags) {
        const { m } = s;
        const dx = kb.position.x - m.pole.x, dy = kb.position.y - m.pole.y, dz = kb.position.z - m.pole.z;
        const clinging = !held && dx * dx + dy * dy + dz * dz < 0.05 * 0.05;
        if (clinging && m.on) kb.angularVelocity.scale(0.5, kb.angularVelocity);
        if (clinging && s.was && !m.on) {
          kb.angularVelocity.setZero();
          kb.velocity.x = kb.velocity.z = 0;
          kb.quaternion.set(0, kb.quaternion.y, 0, kb.quaternion.w).normalize(); // keep only the yaw: falls flat
        }
        s.was = m.on;
      }
    });

    return {
      check() {
        const p = key.body.position;
        // The plate weighs everything up to 90 cm above it: the key must be lying on it.
        if (plate.active && p.y < plate.top + KEY) return { done: true, status: 'Chiave recuperata!' };
        if (mag2.on && Math.abs(p.x - m2Pos[0]) < 0.06 && p.y > T + ROOF_Y - 0.05) return { done: false, status: 'Chiave appesa alla calamita 2…' };
        if (inCase(p)) {
          if (p.y > T + ROOF_Y - 0.08) return { done: false, status: 'La chiave è in cima alla teca…' };
          return { done: false, status: 'La chiave è chiusa nella teca.' };
        }
        if (props.grab.isHeld(key.body)) return { done: false, status: 'Posala sulla piastra!' };
        return { done: false, status: 'La chiave è fuori: ora sulla piastra!' };
      },
      async solve(t) {
        lv1.setOn(true);
        await t.wait(1.5);
        lv2.setOn(true);
        await t.wait(1.0);
        lv1.setOn(false);
        await t.wait(1.5);
        lv2.setOn(false);
        await t.wait(1.5);
      },
      _debug: { key, lv1, lv2, mag1, mag2, plate, inCase },
    };
  },
};

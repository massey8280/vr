// Torque: balance a seesaw that carries a fixed 5 kg weight on notch 2 by
// placing weight cubes in the notched pockets on the other side.
import * as THREE from 'three';
import { CANNON } from '../../engine/physics.js';
import { toyMat } from '../../engine/toy.js';

const NOTCH = 0.14;      // distance between notches (m)
const FIXED_MASS = 5;    // kg, glued on the left side
const FIXED_NOTCH = 2;
const TARGET = FIXED_MASS * FIXED_NOTCH; // "kg × tacca" the right side must match
const LEVEL_ANGLE = 0.035; // rad (~2°)
const SPRING = 20;         // N·m/rad restoring torque (like a real balance)
const DAMP = 4;            // N·m·s/rad hinge friction, keeps the swing gentle

export default {
  id: 'bilancia',
  title: 'Bilancia',
  holdTime: 2,
  goal: 'Rimetti l\'asse in piano mettendo pesi nelle tasche di destra.',
  hint: 'Conta massa × tacca: a sinistra 5 kg nella tacca 2 valgono 10. Anche a destra la somma deve fare 10.',
  hint2: 'Per esempio: il 3 kg nella tacca 3 (3 × 3 = 9) più l\'1 kg nella tacca 1 (1 × 1 = 1) fanno 10.',
  stars: [60, 180],
  setup({ props, TABLE, COLORS }) {
    const z = TABLE.center.z - 0.08;
    const pivotY = TABLE.top + 0.13;
    const L = 7 * NOTCH;  // 0.98 m
    const W = 0.27;
    const { plank, angle } = props.seesaw({ pos: [0, pivotY, z], length: L, width: W, mass: 6, damping: 0.6, limit: 0.35, baseY: TABLE.top });
    const body = plank.body;

    // ---- Pockets (fences + rims) welded onto the plank ----
    const fenceH = 0.12, fenceT = 0.012;
    // Pockets are centred on the hinge line (z = 0) so loads don't twist the plank.
    const pocketZ1 = 0.076;      // front rim centre
    const pocketZ0 = -pocketZ1;  // back rim centre
    const pocketZ = 0;
    const rimMat = toyMat({ color: 0x8a6a48, roughness: 0.6 });
    const addPart = (size, off) => {
      const [w, h, d] = size;
      body.addShape(new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2)), new CANNON.Vec3(...off));
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), rimMat);
      m.position.set(...off);
      m.castShadow = m.receiveShadow = true;
      plank.mesh.add(m);
    };
    const topY = 0.012;
    for (const s of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        const x = s * (NOTCH / 2 + i * NOTCH) - (i === 3 ? s * fenceT / 2 : 0);
        addPart([fenceT, fenceH, pocketZ1 - pocketZ0 + fenceT], [x, topY + fenceH / 2, pocketZ]);
      }
      // rims along the length, front and back
      for (const rz of [pocketZ0, pocketZ1]) addPart([3 * NOTCH, fenceH, fenceT], [s * 2 * NOTCH, topY + fenceH / 2, rz]);
    }
    body.updateMassProperties();
    body.aabbNeedsUpdate = true;

    // Notch numbers on the front strip of the plank (they tilt with it).
    const labelZ = (pocketZ1 + W / 2) / 2 + 0.003;
    for (const s of [-1, 1]) for (let n = 1; n <= 3; n++) {
      const l = props.label(`${n}`, { pos: [0, 0, 0], width: 0.07, height: 0.042, bg: s > 0 ? 'rgba(30,120,70,0.95)' : 'rgba(90,60,140,0.95)' });
      plank.mesh.add(l);
      l.position.set(s * n * NOTCH, topY + 0.001, labelZ);
      l.rotation.set(-Math.PI / 2, 0, 0);
    }
    // Centre marker.
    const mark = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.002, W * 0.9), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    mark.position.set(0, topY + 0.001, 0);
    plank.mesh.add(mark);

    // Level glow on the plank.
    const plankMat = plank.mesh.material;
    plankMat.emissive = new THREE.Color(COLORS.green);
    plankMat.emissiveIntensity = 0;

    // ---- Fixed 5 kg weight, glued in pocket 2 on the left ----
    // It is welded to the plank as an extra collision shape; its weight is
    // applied as a force at its centre every physics step.
    const fixedX = -FIXED_NOTCH * NOTCH;
    const FS = 0.114;
    const fixedLocal = new CANNON.Vec3(fixedX, topY + FS / 2 + 0.001, pocketZ);
    body.addShape(new CANNON.Box(new CANNON.Vec3(FS / 2, FS / 2, FS / 2)), fixedLocal);
    body.updateMassProperties();
    const fixed = props.box({ pos: [0, -5, 0], size: [FS, FS, FS], mass: 1, color: COLORS.purple, label: `${FIXED_MASS}`, grabbable: false, kind: 'fixed' });
    props.physics.remove(fixed.body);
    props.bodies = props.bodies.filter(b => b !== fixed.body);
    props.dynamics = props.dynamics.filter(e => e !== fixed);
    plank.mesh.add(fixed.mesh);
    fixed.mesh.position.set(fixedLocal.x, fixedLocal.y, fixedLocal.z);
    fixed.mesh.quaternion.identity();
    const fixedForce = new CANNON.Vec3(0, -FIXED_MASS * 9.82, 0);
    const fixedArm = new CANNON.Vec3();
    props.label('5 kg × 2 = 10', { pos: [fixedX, pivotY + 0.3, z + pocketZ], width: 0.24, height: 0.055, color: '#d9c2ff' });
    props.label('qui: ? = 10', { pos: [-fixedX, pivotY + 0.3, z + pocketZ], width: 0.24, height: 0.055, color: '#9ff0bf' });

    const snapInv = new CANNON.Quaternion(), snapTmp = new CANNON.Vec3(), snapLocal = new CANNON.Vec3();
    // Notch number (1..3) of the pocket a point (plank-local) is in, or 0.
    const inPocket = (p) => {
      const ax = Math.abs(p.x);
      if (ax < NOTCH / 2 || ax > L / 2 || Math.abs(p.z - pocketZ) > pocketZ1 || p.y < topY || p.y > 0.4) return 0;
      return Math.min(3, Math.round(ax / NOTCH));
    };
    let cubes = [];

    // Restoring torque (centre of mass below the pivot, like a real balance)
    // so a balanced load sits level instead of being a knife-edge.
    props.preStep(() => {
      body.quaternion.vmult(fixedLocal, fixedArm);
      body.applyForce(fixedForce, fixedArm);
      body.torque.z += -SPRING * angle() - DAMP * body.angularVelocity.z;
      // A cube resting anywhere inside a pocket counts as if it sat exactly on
      // the notch: the play inside the pocket must not spoil a correct answer.
      body.quaternion.conjugate(snapInv);
      for (const c of cubes) {
        if (c.held) continue;
        c.body.position.vsub(body.position, snapTmp);
        snapInv.vmult(snapTmp, snapLocal);
        const n = inPocket(snapLocal);
        if (!n) continue;
        const nominal = Math.sign(snapLocal.x) * n * NOTCH;
        body.torque.z -= c.mass * 9.82 * (nominal - snapLocal.x) * Math.cos(angle());
      }
    });

    // ---- Player's weights, along the front of the table ----
    const fz = TABLE.center.z + 0.25;
    cubes = [
      props.weight({ pos: [-0.45, TABLE.top + 0.051, fz], mass: 1 }),
      props.weight({ pos: [-0.2, TABLE.top + 0.054, fz], mass: 2 }),
      props.weight({ pos: [0.12, TABLE.top + 0.056, fz], mass: 3 }),
      props.weight({ pos: [0.42, TABLE.top + 0.056, fz], mass: 3 }),
    ];
    // Grippy rubber feet: weights shouldn't creep off a gently rocking plank.
    const ph = props.physics;
    if (!ph.bilanciaGrip) {
      ph.bilanciaGrip = new CANNON.Material('bilancia-grip');
      ph.world.addContactMaterial(new CANNON.ContactMaterial(ph.bilanciaGrip, ph.material, { friction: 0.9, restitution: 0.02 }));
      ph.world.addContactMaterial(new CANNON.ContactMaterial(ph.bilanciaGrip, ph.bilanciaGrip, { friction: 0.9, restitution: 0.02 }));
    }
    for (const c of cubes) {
      c.body.material = ph.bilanciaGrip;
      // A sleeping body has zero mass in the solver: on the (never sleeping)
      // plank it would act as a rigid prop and stop pressing on it.
      c.body.allowSleep = false;
    }

    const inv = new CANNON.Quaternion();
    const local = new CANNON.Vec3();
    const tmp = new CANNON.Vec3();
    const rightTorque = () => {
      // Sum of mass × notch distance of resting cubes sitting on the plank.
      body.quaternion.conjugate(inv);
      let sum = 0, count = 0;
      for (const c of cubes) {
        if (c.held) continue;
        if (c.body.velocity.lengthSquared() > 0.04) continue;
        c.body.position.vsub(body.position, tmp);
        inv.vmult(tmp, local);
        if (Math.abs(local.x) > L / 2 || Math.abs(local.z - pocketZ) > 0.09 || local.y < 0 || local.y > 0.4) continue;
        const n = inPocket(local);
        sum += c.mass * (n ? Math.sign(local.x) * n : local.x / NOTCH);
        count++;
      }
      return { sum, count };
    };

    // Workaround: static bodies whose position was set after construction keep
    // an AABB computed at the origin, which breaks SAPBroadphase's sorted sweep
    // (the long seesaw plank then never gets paired with cubes on its right side).
    for (const b of props.physics.world.bodies) if (b.mass === 0) b.aabbNeedsUpdate = true;

    // Where a player would put a cube: just above pocket n (right side), wherever the plank is now.
    const pocketWorld = (n, lift) => {
      const v = new CANNON.Vec3(n * NOTCH, 0.012 + lift, pocketZ);
      const w = body.quaternion.vmult(v).vadd(body.position);
      return [w.x, w.y, w.z];
    };
    const dropInPocket = async (t, cube, n, extra, dx = 0, dz = 0) => {
      const p = pocketWorld(n, cube.size[1] / 2 + 0.01 + extra);
      t.place(cube, [p[0] + dx, p[1], p[2] + dz]);
      await t.wait(1.5);
    };

    return {
      check() {
        const a = angle();
        const { sum, count } = rightTorque();
        const level = Math.abs(a) < LEVEL_ANGLE && Math.abs(body.angularVelocity.z) < 0.3;
        const done = level && count > 0 && Math.abs(sum - TARGET) < 0.4;
        plankMat.emissiveIntensity = done ? 0.35 : 0;
        const deg = Math.round(a * 180 / Math.PI);
        const side = deg > 0 ? 'pende a sinistra' : deg < 0 ? 'pende a destra' : 'in piano';
        const right = Math.round(sum * 10) / 10;
        return {
          done,
          status: done ? 'In equilibrio! Non toccare…' : `Sinistra 10 · destra ${right} · ${side}`,
        };
      },
      async solve(t) {
        // 3 kg × notch 3 + 1 kg × notch 1 = 10 = 5 kg × notch 2.
        await dropInPocket(t, cubes[2], 3, 0.02);
        await dropInPocket(t, cubes[0], 1, 0.02);
      },
    };
  },
};

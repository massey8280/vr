// Portals: the basket sits inside a closed glass display case behind the bench,
// so it can't be reached or hit by a throw. Portal A stands on the table at the
// foot of a ramp; whatever goes into A comes out of portal B (inside the case)
// with the same speed and flies across toward the basket. Too slow and the ball
// drops short, too fast and it flies past: release it from the right mark on
// the ramp (or throw it into A at the right speed).
import * as THREE from 'three';
import { portalPair, gravityZone, mergeGeometries } from '../mechanisms.js';

const M4 = (x, y, z, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));

export default {
  id: 'portali',
  title: 'Portali',
  goal: 'Fai finire la palla nel cesto chiuso nella vetrina, passando dai portali.',
  hint: 'Quello che entra nel portale arancione A esce dal portale blu B alla stessa velocità. Più veloce entra, più lontano vola.',
  hint2: 'Appoggia la palla sullo scivolo all\'altezza del segno 3 e lasciala andare senza spingerla: rotolerà dentro A alla velocità giusta.',
  stars: [45, 120],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top; // 0.8
    const R = 0.04;

    // ---------- Ramp (static chute along z, sloping down away from the player) ----------
    const RX = 0.25;              // x of the ramp and of portal A
    const Z0 = -0.30, Y0 = T + 0.22; // high end (surface)
    const Z1 = -0.68, Y1 = T;        // low end meets the table
    const dz = Z1 - Z0, dy = Y1 - Y0;
    const L = Math.hypot(dz, dy);
    const uz = dz / L, uy = dy / L;   // downhill direction (z, y)
    const nz = uy, ny = -uz;          // surface normal (z, y), pointing up
    const ang = Math.atan2(uy, -uz);  // rotation around x that lays a box along the ramp
    // Point on the ramp surface at distance s from the top, h above it: [z, y].
    const at = (s, h = 0) => [Z0 + uz * s + nz * h, Y0 + uy * s + ny * h];
    const TH = 0.04;
    const rampRot = [ang, 0, 0];
    {
      // Floor plate (extended below the table at the low end) and two side rails.
      const ext = 0.03;
      const [cz, cy] = at(L / 2 + ext / 2, -TH / 2);
      props.solid({ pos: [RX, cy, cz], rot: rampRot, size: [0.14, TH, L + ext], color: 0x5b6b8a });
      const rails = [];
      const railBox = (pos, size) => {
        props.solid({ pos, rot: rampRot, size, visible: false });
        rails.push([new THREE.BoxGeometry(...size), M4(pos[0], pos[1], pos[2], ang, 0, 0)]);
      };
      for (const s of [-1, 1]) {
        const [rz, ry] = at(L / 2 - 0.02, 0.02);
        railBox([RX + s * 0.07, ry, rz], [0.03, 0.06, L - 0.04]);
      }
      // End cap at the top so the ball can rest there.
      const [ez, ey] = at(-0.015, 0.03);
      railBox([RX, ey, ez], [0.17, 0.08, 0.03]);
      const railMesh = new THREE.Mesh(mergeGeometries(rails), new THREE.MeshStandardMaterial({ color: 0x46526b, roughness: 0.6, metalness: 0.2 }));
      railMesh.castShadow = railMesh.receiveShadow = true;
      props.decor(railMesh);
      // Legs (visual only, merged).
      const legs = [];
      for (const s of [0.03, 0.17]) {
        const [lz, ly] = at(s, -TH);
        const hgt = ly - T;
        if (hgt > 0.01) for (const sx of [-1, 1]) legs.push([new THREE.BoxGeometry(0.02, hgt, 0.02), M4(RX + sx * 0.05, T + hgt / 2, lz)]);
      }
      props.decor(new THREE.Mesh(mergeGeometries(legs), new THREE.MeshStandardMaterial({ color: COLORS.metal, metalness: 0.5, roughness: 0.4 })));
    }
    // Marks 1..5 beside the ramp (numbers on the left rail side, ticks on the floor).
    const MARKS = [0.31, 0.25, 0.19, 0.13, 0.07]; // distance from the top, mark 1 = lowest
    {
      const ticks = [];
      MARKS.forEach((s, i) => {
        const [mz, my] = at(s, 0.001);
        ticks.push([new THREE.BoxGeometry(0.11, 0.002, 0.008), M4(RX, my, mz, ang, 0, 0)]);
        ticks.push([new THREE.BoxGeometry(0.035, 0.065, 0.008), M4(RX - 0.07, my + 0.03, mz, ang, 0, 0)]);
        props.label(String(i + 1), { pos: [RX - 0.125, T + 0.002, mz], rot: [-Math.PI / 2, 0, 0], width: 0.042, height: 0.042, bg: 'rgba(14,18,28,0.85)' });
      });
      props.decor(new THREE.Mesh(mergeGeometries(ticks), new THREE.MeshBasicMaterial({ color: 0xffd84a })));
    }
    props.label('Scivolo', { pos: [RX + 0.16, T + 0.25, -0.36], rot: [-0.5, -0.3, 0], width: 0.13, height: 0.035 });

    // Low back stop behind portal A so missed balls stay on the bench.
    props.solid({ pos: [RX, T + 0.04, -0.975], size: [0.5, 0.08, 0.04], color: 0x39404f });

    // ---------- Display case with the basket ----------
    const CX0 = -0.62, CX1 = 0.62, CZ0 = -1.48, CZ1 = -1.12; // inner bounds
    const FLOOR = 1.15, ROOF = 2.02;
    const CZ = (CZ0 + CZ1) / 2, CW = CX1 - CX0, CD = CZ1 - CZ0, CXm = (CX0 + CX1) / 2;
    const G = 0.04; // glass collider thickness
    props.solid({ pos: [CXm, FLOOR - 0.03, CZ], size: [CW + 2 * G, 0.06, CD + 2 * G], color: 0x3a4152 });
    const glass = [
      [[CXm, (FLOOR + ROOF) / 2, CZ1 + G / 2], [CW + 2 * G, ROOF - FLOOR, G]], // front
      [[CXm, (FLOOR + ROOF) / 2, CZ0 - G / 2], [CW + 2 * G, ROOF - FLOOR, G]], // back
      [[CX0 - G / 2, (FLOOR + ROOF) / 2, CZ], [G, ROOF - FLOOR, CD]],          // left
      [[CX1 + G / 2, (FLOOR + ROOF) / 2, CZ], [G, ROOF - FLOOR, CD]],          // right
      [[CXm, ROOF + G / 2, CZ], [CW + 2 * G, G, CD + 2 * G]],                    // roof
    ];
    const glassGeo = [];
    for (const [p, s] of glass) {
      // Occluder: the ray can't distance-grab the ball through the glass.
      props.solid({ pos: p, size: s, visible: false, occluder: true });
      glassGeo.push([new THREE.BoxGeometry(...s), M4(...p)]);
    }
    const glassMesh = new THREE.Mesh(mergeGeometries(glassGeo), new THREE.MeshStandardMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.16, roughness: 0.1, metalness: 0.1, depthWrite: false }));
    glassMesh.renderOrder = 2;
    props.decor(glassMesh);
    // Frame edges + legs (one merged mesh).
    {
      const f = [];
      const xs = [CX0 - G, CX1 + G], zs = [CZ0 - G, CZ1 + G];
      for (const x of xs) for (const z of zs) {
        f.push([new THREE.BoxGeometry(0.03, ROOF - FLOOR + G, 0.03), M4(x, (FLOOR + ROOF + G) / 2, z)]);
        f.push([new THREE.BoxGeometry(0.04, FLOOR - 0.06, 0.04), M4(x, (FLOOR - 0.06) / 2, z)]);
      }
      for (const z of zs) f.push([new THREE.BoxGeometry(CW + 2 * G + 0.03, 0.03, 0.03), M4(CXm, ROOF + G, z)]);
      for (const x of xs) f.push([new THREE.BoxGeometry(0.03, 0.03, CD + 2 * G + 0.03), M4(x, ROOF + G, CZ)]);
      props.decor(new THREE.Mesh(mergeGeometries(f), new THREE.MeshStandardMaterial({ color: 0x2b303a, metalness: 0.4, roughness: 0.5 })));
    }
    const BASKET_X = 0.34;
    const basket = props.basket({ pos: [BASKET_X, FLOOR, CZ], size: [0.22, 0.13, 0.22], color: COLORS.teal });
    props.label('Cesto', { pos: [BASKET_X, FLOOR + 0.2, CZ1 - 0.02], width: 0.14, height: 0.04 });

    // ---------- Portals ----------
    const A_POS = [RX, T + 0.14, -0.86];
    const B_POS = [CX0 + 0.16, FLOOR + 0.22, CZ];
    // B faces +x tilted 45° up: the ball leaves it on a lob toward the basket.
    const B_TILT = Math.PI / 4;
    const qB = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -B_TILT));
    const portals = portalPair(props, {
      a: { pos: A_POS, rot: [0, 0, 0] },   // faces the player (+z)
      b: { pos: B_POS, rot: qB },
      radius: 0.13,
      colorA: COLORS.orange,
      colorB: COLORS.blue,
    });
    // Low gravity inside the case: slow, long lobs, so the entry speed really matters.
    gravityZone(props, { pos: [CXm, (FLOOR + ROOF) / 2, CZ], size: [CW - 0.01, ROOF - FLOOR - 0.01, CD - 0.01], gravity: 0.15, damping: 0, color: 0x6fd8ff, label: null });
    props.label('Gravità ridotta', { pos: [CXm, ROOF + 0.09, CZ1 + G], width: 0.26, height: 0.05, color: '#6fd8ff' });
    // Coloured stands / back plates that pair visually with each ring.
    {
      const standA = new THREE.Mesh(mergeGeometries([
        [new THREE.BoxGeometry(0.03, 0.3, 0.03), M4(A_POS[0] - 0.17, T + 0.15, A_POS[2])],
        [new THREE.BoxGeometry(0.03, 0.3, 0.03), M4(A_POS[0] + 0.17, T + 0.15, A_POS[2])],
        [new THREE.BoxGeometry(0.37, 0.03, 0.03), M4(A_POS[0], T + 0.3, A_POS[2])],
      ]), new THREE.MeshStandardMaterial({ color: COLORS.orange, emissive: new THREE.Color(COLORS.orange), emissiveIntensity: 0.25, roughness: 0.5 }));
      props.decor(standA);
      const fB = [];
      for (const [x, y, w, h] of [[0, 0.17, 0.37, 0.03], [0, -0.17, 0.37, 0.03], [0.17, 0, 0.03, 0.37], [-0.17, 0, 0.03, 0.37]]) {
        const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, -0.03).applyQuaternion(qB).add(new THREE.Vector3(...B_POS)), qB, new THREE.Vector3(1, 1, 1));
        fB.push([new THREE.BoxGeometry(w, h, 0.03), m]);
      }
      // post holding the frame up from the case floor
      fB.push([new THREE.BoxGeometry(0.03, B_POS[1] - 0.17 - FLOOR + 0.02, 0.03), M4(B_POS[0] - 0.1, (B_POS[1] - 0.12 + FLOOR) / 2, B_POS[2])]);
      const standB = new THREE.Mesh(mergeGeometries(fB), new THREE.MeshStandardMaterial({ color: COLORS.blue, emissive: new THREE.Color(COLORS.blue), emissiveIntensity: 0.25, roughness: 0.5 }));
      props.decor(standB);
      props.label('B', { pos: [B_POS[0] + 0.02, B_POS[1] + 0.22, B_POS[2]], width: 0.06, height: 0.045, color: '#4aa3ff' });
    }

    // ---------- Ball ----------
    const ball = props.ball({ pos: [-0.15, T + R + 0.002, -0.42], radius: R, mass: 0.2, color: COLORS.yellow });
    ball.ported = false;
    portals.onTeleport((e) => { if (e === ball) ball.ported = true; });

    // Display case helpers.
    const inCase = (p) => p.x > CX0 - 0.01 && p.x < CX1 + 0.01 && p.z > CZ0 - 0.01 && p.z < CZ1 + 0.01 && p.y > FLOOR - 0.02 && p.y < ROOF + 0.02;
    let message = '';
    let caseTime = 0, slowTime = 0, shots = 0, strayTime = 0;
    let lastX = 0;

    props.every((dt) => {
      const b = ball.body;
      if (props.grab.isHeld(b)) { ball.ported = false; caseTime = slowTime = 0; return; }
      if (!inCase(b.position)) { caseTime = slowTime = 0; return; }
      if (basket.contains(b)) {
        caseTime = slowTime = 0;
        // In the basket without going through the portals (carried in by hand):
        // send it back after a moment so the player isn't stuck.
        if (ball.ported) strayTime = 0;
        else if ((strayTime += dt) > 2.5) { strayTime = 0; message = 'La palla deve passare dai portali: riprova.'; props.respawn(ball); }
        return;
      }
      strayTime = 0;
      // Missed inside the case: tell short / long and send the ball back.
      caseTime += dt;
      if (b.position.y < FLOOR + R + 0.03) lastX = b.position.x;
      slowTime = b.velocity.lengthSquared() < 0.04 ? slowTime + dt : 0;
      if (slowTime > 0.5 || caseTime > 3) {
        shots++;
        message = `Tiro ${shots}: ${lastX < BASKET_X ? 'troppo corto, serve più velocità.' : 'troppo lungo, serve meno velocità.'}`;
        props.respawn(ball);
        ball.ported = false;
        caseTime = slowTime = 0;
      }
    });

    return {
      check() {
        const done = ball.ported && basket.contents.includes(ball);
        let status;
        if (done) status = 'Centro, attraverso il portale!';
        else if (basket.contents.includes(ball)) status = 'La palla deve passare dai portali.';
        else status = message || 'Palla nel cesto: 0 / 1';
        return { done, status };
      },
      async solve(t) {
        // Put the ball on the ramp at mark 3 and let go.
        const [mz, my] = at(MARKS[2], R + 0.002);
        t.place(ball, [RX, my, mz]);
        await t.wait(4);
      },
    };
  },
};

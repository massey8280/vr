// Zero gravity: a launcher fires a ball in a straight line through a zero-g
// zone above the bench. A barrier blocks the direct route to the receiver box,
// so the player floats two mirror panels in mid-air (they stay where they are
// released) to bounce the ball around it, periscope style. A guide beam shows
// the path the ball will take and turns green when it reaches the receiver.
// The ball can't be grabbed, and a run where a fingertip or a held object
// touched it doesn't count.
import * as THREE from 'three';
import { CANNON } from '../../engine/physics.js';
import { gravityZone, mergeGeometries } from '../mechanisms.js';

const Y = 1.17;          // height of the ball's flight
const R = 0.035;         // ball radius
const SPEED = 1.2;       // launch speed, m/s
const SPAWN = new THREE.Vector3(-0.52, Y, -0.82);
const PANEL = [0.22, 0.2, 0.035];
const PANEL_HOLD = 10;   // extra damping (1/s) on released panels inside the zone
const SNAP_TILT = 12 * Math.PI / 180; // a nearly upright panel locks exactly upright…
const SNAP_YAW = 15 * Math.PI / 180;  // …and turned to the nearest 15° step
const MOUTH_MARGIN = 0.006; // the beam turns green only with this much room in the receiver's mouth
const ZONE = { pos: [-0.05, Y, -0.66], size: [1.0, 0.5, 0.64] }; // x -0.55..0.45, y 0.92..1.42, z -0.98..-0.34
// Receiver box, open toward −x. Inner volume:
const GOAL = { x0: 0.47, x1: 0.66, y0: 1.06, y1: 1.285, z0: -0.56, z1: -0.36, mouth: 0.46, lip: 1.085 };
const PILLAR = { c: [0.12, 1.12, -0.8], s: [0.2, 0.64, 0.4] };

// Contact materials, registered once per physics world: the ball bounces off the
// mirrors almost elastically and without friction (no spin, clean reflections).
function materials(physics) {
  const w = physics.world;
  if (!w.userData) w.userData = {};
  if (!w.userData.zeroG) {
    const ball = new CANNON.Material('zg-ball');
    const mirror = new CANNON.Material('zg-mirror');
    w.addContactMaterial(new CANNON.ContactMaterial(ball, mirror, { friction: 0, restitution: 1.08 }));
    w.addContactMaterial(new CANNON.ContactMaterial(ball, physics.material, { friction: 0.3, restitution: 0.25 }));
    w.addContactMaterial(new CANNON.ContactMaterial(mirror, physics.material, { friction: 0.5, restitution: 0.05 }));
    w.addContactMaterial(new CANNON.ContactMaterial(mirror, physics.slippery, { friction: 0.1, restitution: 0.05 }));
    w.addContactMaterial(new CANNON.ContactMaterial(mirror, mirror, { friction: 0.3, restitution: 0.05 }));
    w.userData.zeroG = { ball, mirror };
  }
  return w.userData.zeroG;
}

function mirrorMaterial() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 128, 128);
  g.addColorStop(0, '#e9f3ff');
  g.addColorStop(0.45, '#a9bdd6');
  g.addColorStop(0.55, '#d6e4f5');
  g.addColorStop(1, '#8ea3bf');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#38d6c9';
  ctx.lineWidth = 12;
  ctx.strokeRect(6, 6, 116, 116);
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(30, 50); ctx.lineTo(50, 30);
  ctx.moveTo(30, 75); ctx.lineTo(75, 30);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map: tex, metalness: 0.55, roughness: 0.18, emissive: new THREE.Color(0x38d6c9), emissiveIntensity: 0.06 });
}

const box = (w, h, d, x, y, z) => [new THREE.BoxGeometry(w, h, d), new THREE.Matrix4().makeTranslation(x, y, z)];

export default {
  id: 'gravita-zero',
  title: 'Gravità zero',
  goal: 'Fai arrivare la palla nel ricevitore: in gravità zero vola dritta e rimbalza sugli specchi.',
  hint: 'Gli specchi restano sospesi dove li lasci e si girano da soli a scatti di 15°. Segui il raggio guida: quando è verde, premi «Lancia!».',
  hint2: 'Due specchi paralleli, girati di 45°: uno davanti al cannone devia la palla verso di te, l\'altro più vicino a te la manda a destra, dritta nel ricevitore.',
  stars: [75, 180],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top;
    const MAT = materials(props.physics);

    // ---------- Zero-g zone ----------
    const zone = gravityZone(props, { pos: ZONE.pos, size: ZONE.size, gravity: 'zero', damping: 0.4, label: 'Gravità zero' });

    // ---------- Static parts: colliders + merged visuals ----------
    const dark = [], glass = [], accent = [], barrier = [];
    const collider = (c, s, list = dark, visual = true) => {
      const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(s[0] / 2, s[1] / 2, s[2] / 2)), material: props.physics.material, collisionFilterGroup: 1, collisionFilterMask: 2 });
      body.position.set(c[0], c[1], c[2]);
      props.addBody(body, null);
      if (visual) list.push(box(s[0], s[1], s[2], c[0], c[1], c[2]));
      return body;
    };

    // Barrier between the launcher and the receiver.
    collider(PILLAR.c, PILLAR.s, barrier);

    // Launcher: a tube along +x on a post, the ball floats at its muzzle.
    const tube = new THREE.CylinderGeometry(0.055, 0.055, 0.2, 20, 1, true);
    dark.push([tube, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(SPAWN.x - 0.08, Y, SPAWN.z)]);
    const inner = new THREE.CylinderGeometry(0.05, 0.05, 0.2, 20, 1, true);
    inner.scale(-1, 1, 1); // inside faces
    dark.push([inner, new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(SPAWN.x - 0.08, Y, SPAWN.z)]);
    collider([SPAWN.x - 0.165, Y, SPAWN.z], [0.03, 0.11, 0.11]);
    collider([SPAWN.x - 0.1, (T + Y - 0.055) / 2, SPAWN.z], [0.04, Y - 0.055 - T, 0.04]);
    collider([SPAWN.x - 0.1, T + 0.01, SPAWN.z], [0.14, 0.02, 0.14]);
    const ring = new THREE.TorusGeometry(0.056, 0.008, 8, 24);
    accent.push([ring, new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(SPAWN.x + 0.02, Y, SPAWN.z)]);

    // Receiver box, open toward the launcher side (−x).
    const gz = (GOAL.z0 + GOAL.z1) / 2, gw = GOAL.z1 - GOAL.z0 + 0.06, gx0 = GOAL.mouth, gx1 = GOAL.x1 + 0.03;
    collider([(gx0 + gx1) / 2, GOAL.y0 - 0.015, gz], [gx1 - gx0, 0.03, gw]);                          // floor
    collider([GOAL.x1 + 0.015, (GOAL.y0 + GOAL.y1) / 2, gz], [0.03, GOAL.y1 - GOAL.y0, gw]);          // back
    collider([(gx0 + GOAL.x1) / 2, (GOAL.y0 + GOAL.y1) / 2, GOAL.z0 - 0.015], [GOAL.x1 - gx0, GOAL.y1 - GOAL.y0, 0.03], glass);
    collider([(gx0 + GOAL.x1) / 2, (GOAL.y0 + GOAL.y1) / 2, GOAL.z1 + 0.015], [GOAL.x1 - gx0, GOAL.y1 - GOAL.y0, 0.03], glass);
    collider([(gx0 + gx1) / 2, GOAL.y1 + 0.015, gz], [gx1 - gx0, 0.03, gw], glass);                     // roof
    collider([gx0 + 0.02, (GOAL.y0 + GOAL.lip) / 2, gz], [0.04, GOAL.lip - GOAL.y0, GOAL.z1 - GOAL.z0], accent); // lip
    collider([(gx0 + gx1) / 2, (T + GOAL.y0 - 0.03) / 2, gz], [0.05, GOAL.y0 - 0.03 - T, 0.05]);       // post
    collider([(gx0 + gx1) / 2, T + 0.01, gz], [0.14, 0.02, 0.14]);

    const metal = new THREE.MeshStandardMaterial({ color: 0x3a4152, roughness: 0.5, metalness: 0.4, side: THREE.DoubleSide });
    const accentMat = new THREE.MeshStandardMaterial({ color: COLORS.teal, roughness: 0.4, metalness: 0.2, emissive: new THREE.Color(COLORS.teal), emissiveIntensity: 0.2 });
    const glassMat = new THREE.MeshStandardMaterial({ color: COLORS.teal, roughness: 0.1, metalness: 0.1, transparent: true, opacity: 0.28, depthWrite: false });
    // Glowing frame around the receiver's mouth.
    const fy = (GOAL.lip + GOAL.y1) / 2, fh = GOAL.y1 - GOAL.lip;
    const frame = mergeGeometries([
      box(0.012, fh + 0.02, 0.012, gx0 - 0.004, fy, GOAL.z0),
      box(0.012, fh + 0.02, 0.012, gx0 - 0.004, fy, GOAL.z1),
      box(0.012, 0.012, GOAL.z1 - GOAL.z0, gx0 - 0.004, GOAL.y1, gz),
      box(0.012, 0.012, GOAL.z1 - GOAL.z0, gx0 - 0.004, GOAL.lip, gz),
    ]);
    const frameMat = new THREE.MeshStandardMaterial({ color: COLORS.yellow, emissive: new THREE.Color(COLORS.yellow), emissiveIntensity: 0.5 });
    const barrierMat = new THREE.MeshStandardMaterial({ color: 0xc0504a, roughness: 0.55, metalness: 0.1 });
    for (const [parts, mat, shadow] of [[dark, metal, true], [accent, accentMat, true], [glass, glassMat, false], [barrier, barrierMat, true]]) {
      const m = new THREE.Mesh(mergeGeometries(parts), mat);
      m.castShadow = shadow;
      m.receiveShadow = true;
      props.decor(m);
    }
    props.decor(new THREE.Mesh(frame, frameMat));
    props.label('Ricevitore', { pos: [(gx0 + gx1) / 2, GOAL.y1 + 0.06, gz], width: 0.2, height: 0.045 });
    props.label('Barriera', { pos: [PILLAR.c[0], T + 0.1, PILLAR.c[2] + PILLAR.s[2] / 2 + 0.003], width: 0.16, height: 0.04 });

    // ---------- Ball ----------
    const ball = props.ball({ pos: [SPAWN.x, SPAWN.y, SPAWN.z], radius: R, mass: 0.015, color: COLORS.orange, grabbable: false });
    ball.body.material = MAT.ball;
    ball.body.allowSleep = false;
    let touched = false;
    let FIXED_H = 1 / 90;
    let launches = 0;
    ball.body.addEventListener('collide', (e) => {
      const o = e.body;
      if ((o.userData && o.userData.poke) || props.grab.isHeld(o)) touched = true;
      // A mirror thrown (or still drifting) at the ball is a push too; locked mirrors are fine.
      else if (o.userData && o.userData.kind === 'mirror' && o.type === CANNON.Body.DYNAMIC && o.velocity.lengthSquared() > 0.04) touched = true;
      else if (o.userData && o.userData.kind === 'mirror' && o.type === CANNON.Body.KINEMATIC && !bounce.pending) mirrorHit(o, e.contact);
    });
    // Soft contacts make a sphere's bounce off a box vary by several degrees
    // (the contact is found up to a step late, often past the panel's edge),
    // enough to miss the receiver. Locked mirrors therefore reflect the ball
    // exactly like the guide beam does: same speed, mirrored direction, from
    // the point where the ball really reached the panel.
    const bounce = { pending: false, v0: new CANNON.Vec3(), v: new CANNON.Vec3(), p: new CANNON.Vec3(), move: false, n: new CANNON.Vec3(), l: new CANNON.Vec3(), qi: new CANNON.Quaternion() };
    const mirrorHit = (mb, contact) => {
      const bp = ball.body.position, v0 = bounce.v0, n = bounce.n, l = bounce.l;
      if (v0.lengthSquared() < 0.09) return; // slow touches: plain physics
      mb.quaternion.inverse(bounce.qi);
      bounce.qi.vmult(l.set(bp.x - mb.position.x, bp.y - mb.position.y, bp.z - mb.position.z), l);
      bounce.move = false;
      // Face hit? Trace back to where the ball's centre crossed the face grown by the radius.
      const sz = l.z >= 0 ? 1 : -1;
      mb.quaternion.vmult(n.set(0, 0, sz), n);
      const vin = -v0.dot(n);
      if (vin > 1e-3) {
        const back = Math.max(0, PANEL[2] / 2 + R - Math.abs(l.z)) / vin;
        const lx = l.x - (bounce.qi.vmult(v0, bounce.p).x) * back, ly = l.y - bounce.p.y * back;
        if (Math.abs(lx) <= PANEL[0] / 2 && Math.abs(ly) <= PANEL[1] / 2 && back < 0.05) {
          const k = 2 * vin;
          bounce.v.set(v0.x + k * n.x, v0.y + k * n.y, v0.z + k * n.z);
          // Ball centre one step from now on the ideal path.
          const t = back + FIXED_H;
          bounce.p.set(bp.x - v0.x * back + bounce.v.x * t, bp.y - v0.y * back + bounce.v.y * t, bp.z - v0.z * back + bounce.v.z * t);
          bounce.move = true;
          bounce.pending = true;
          return;
        }
      }
      // An edge or a corner: mirror about the contact normal.
      const s = contact.bi === ball.body ? -1 : 1;
      n.set(contact.ni.x * s, contact.ni.y * s, contact.ni.z * s);
      const vn = v0.dot(n);
      if (vn >= 0) return;
      bounce.v.set(v0.x - 2 * vn * n.x, v0.y - 2 * vn * n.y, v0.z - 2 * vn * n.z);
      bounce.pending = true;
    };
    props.preStep((h) => {
      FIXED_H = h;
      const b = ball.body;
      if (bounce.pending) {
        bounce.pending = false;
        b.velocity.copy(bounce.v);
        if (bounce.move) b.position.copy(bounce.p);
        b.angularVelocity.set(0, 0, 0);
      }
      bounce.v0.copy(b.velocity);
    });

    // ---------- Mirror panels (lying on the front of the bench) ----------
    const mMat = mirrorMaterial();
    const mirrors = [-0.27, -0.01, 0.25].map((x) => {
      const e = props.box({ pos: [x, T + PANEL[2] / 2 + 0.001, -0.37], rot: [-Math.PI / 2, 0, 0], size: PANEL, mass: 1.2, color: 0xffffff, kind: 'mirror' });
      e.mesh.material.dispose();
      e.mesh.material = mMat.clone(); // own emissive: lights up when locked in place
      e.body.material = MAT.mirror;
      return e;
    });
    // Released mirrors inside the zone come to rest quickly, then lock in place
    // (kinematic) until grabbed again: they hover exactly where they were left
    // and reflect the ball like a fixed mirror.
    const DYN = CANNON.Body.DYNAMIC, KIN = CANNON.Body.KINEMATIC;
    const pq = new THREE.Quaternion(), pn = new THREE.Vector3(), UPV = new THREE.Vector3(0, 1, 0);
    const park = (m, on) => {
      const b = m.body;
      b.type = on ? KIN : DYN;
      // Locking stops it dead; unlocking keeps whatever the hand drive just set.
      if (on) {
        b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0);
        // Hands aren't steady to a degree: a nearly upright panel clicks exactly
        // upright and to the nearest 15° turn (so 45° is easy to hit).
        pq.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
        pn.set(0, 0, 1).applyQuaternion(pq);
        if (Math.abs(pn.y) < Math.sin(SNAP_TILT)) {
          const yaw = Math.round(Math.atan2(pn.x, pn.z) / SNAP_YAW) * SNAP_YAW;
          pq.setFromAxisAngle(UPV, yaw);
          b.quaternion.set(pq.x, pq.y, pq.z, pq.w);
        }
      }
      b.wakeUp();
      m.parkTime = 0;
      m.mesh.material.emissiveIntensity = on ? 0.35 : 0.06;
    };
    props.preStep((h) => {
      const k = Math.max(0, 1 - PANEL_HOLD * h);
      for (const m of mirrors) {
        const b = m.body;
        if (props.grab.isHeld(b) || !zone.contains(b)) {
          if (b.type === KIN) park(m, false);
          m.parkTime = 0;
          continue;
        }
        if (b.type === KIN) {
          // Kinematic bodies still integrate forces: drop the zone's anti-gravity push.
          b.force.set(0, 0, 0);
          b.torque.set(0, 0, 0);
          b.velocity.set(0, 0, 0);
          b.angularVelocity.set(0, 0, 0);
          continue;
        }
        b.velocity.scale(k, b.velocity);
        b.angularVelocity.scale(k, b.angularVelocity);
        const still = b.velocity.lengthSquared() < 0.0025 && b.angularVelocity.lengthSquared() < 0.01;
        m.parkTime = still ? (m.parkTime || 0) + h : 0;
        if (m.parkTime > 0.25) park(m, true);
      }
    });

    // ---------- Launch button ----------
    props.button({
      pos: [-0.5, T, -0.36], label: 'Lancia!', color: COLORS.orange,
      onPress: () => {
        props.respawn(ball);
        ball.body.velocity.set(SPEED, 0, 0);
        touched = false;
        launches++;
      },
    });

    // ---------- Guide beam ----------
    // Traces the ball centre's straight path through the zone: mirrors are boxes
    // grown by the ball radius, so the bounce points match the real ones.
    const MAXSEG = 6;
    const beamMat = new THREE.MeshBasicMaterial({ color: COLORS.red, transparent: true, opacity: 0.75, toneMapped: false, depthWrite: false });
    const beam = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.004, 0.004, 1, 6, 1, true), beamMat, MAXSEG);
    beam.frustumCulled = false;
    beam.count = 0;
    props.decor(beam);
    const zmin = new THREE.Vector3(ZONE.pos[0] - ZONE.size[0] / 2, ZONE.pos[1] - ZONE.size[1] / 2, ZONE.pos[2] - ZONE.size[2] / 2);
    const zmax = new THREE.Vector3(ZONE.pos[0] + ZONE.size[0] / 2, ZONE.pos[1] + ZONE.size[1] / 2, ZONE.pos[2] + ZONE.size[2] / 2);
    const statics = [
      { min: [PILLAR.c[0] - PILLAR.s[0] / 2 - R, PILLAR.c[1] - PILLAR.s[1] / 2 - R, PILLAR.c[2] - PILLAR.s[2] / 2 - R], max: [PILLAR.c[0] + PILLAR.s[0] / 2 + R, PILLAR.c[1] + PILLAR.s[1] / 2 + R, PILLAR.c[2] + PILLAR.s[2] / 2 + R] },
      { goal: true, min: [gx0 - R, GOAL.y0 - 0.03 - R, GOAL.z0 - 0.03 - R], max: [gx1 + R, GOAL.y1 + 0.03 + R, GOAL.z1 + 0.03 + R] },
    ];
    const o = new THREE.Vector3(), d = new THREE.Vector3(), lo = new THREE.Vector3(), ld = new THREE.Vector3(), n = new THREE.Vector3();
    const q = new THREE.Quaternion(), qi = new THREE.Quaternion();
    const pts = [];
    for (let i = 0; i <= MAXSEG; i++) pts.push(new THREE.Vector3());
    const m4 = new THREE.Matrix4(), mid = new THREE.Vector3(), dir = new THREE.Vector3(), sc = new THREE.Vector3(), rq = new THREE.Quaternion();
    const UP = new THREE.Vector3(0, 1, 0);
    let pathOk = false;
    // Slab test of the ray (o, d) against an axis-aligned box in its own frame.
    // Returns entry distance and writes the entry face's axis/sign into hit.
    const hit = { t: 0, axis: 0, sign: 0 };
    const O = [0, 0, 0], D = [0, 0, 0], MN = [0, 0, 0], MX = [0, 0, 0];
    const slab = (ox, oy, oz, dx, dy, dz, minx, miny, minz, maxx, maxy, maxz) => {
      O[0] = ox; O[1] = oy; O[2] = oz; D[0] = dx; D[1] = dy; D[2] = dz;
      MN[0] = minx; MN[1] = miny; MN[2] = minz; MX[0] = maxx; MX[1] = maxy; MX[2] = maxz;
      let t0 = -Infinity, t1 = Infinity, axis = -1, sign = 0;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(D[a]) < 1e-9) { if (O[a] < MN[a] || O[a] > MX[a]) return false; continue; }
        let ta = (MN[a] - O[a]) / D[a], tb = (MX[a] - O[a]) / D[a];
        let s = -1;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
        if (ta > t0) { t0 = ta; axis = a; sign = s; }
        if (tb < t1) t1 = tb;
      }
      if (t0 > t1 || t0 < 1e-4 || axis < 0) return false;
      hit.t = t0; hit.axis = axis; hit.sign = sign;
      return true;
    };
    const traceBeam = () => {
      o.copy(SPAWN);
      d.set(1, 0, 0);
      pts[0].copy(o);
      let np = 1, skip = null;
      pathOk = false;
      for (let bounce = 0; bounce < MAXSEG; bounce++) {
        // Leaving the zone: there the ball starts to fall.
        let tEnd = Infinity;
        for (let a = 0; a < 3; a++) {
          const da = d.getComponent(a);
          if (Math.abs(da) < 1e-9) continue;
          const t = ((da > 0 ? zmax : zmin).getComponent(a) - o.getComponent(a)) / da;
          if (t < tEnd) tEnd = t;
        }
        let best = tEnd, bestMirror = null, endKind = 'exit';
        // Receiver mouth (just past the zone's +x face).
        if (d.x > 1e-6) {
          const t = (GOAL.mouth - o.x) / d.x;
          const y = o.y + d.y * t, z = o.z + d.z * t;
          if (t > 0 && t < tEnd + 0.05 && y > GOAL.lip + R + MOUTH_MARGIN && y < GOAL.y1 - R - MOUTH_MARGIN && z > GOAL.z0 + R + MOUTH_MARGIN && z < GOAL.z1 - R - MOUTH_MARGIN) { best = t; endKind = 'goal'; }
        }
        for (const s of statics) {
          if (s.goal && endKind === 'goal') continue;
          if (slab(o.x, o.y, o.z, d.x, d.y, d.z, ...s.min, ...s.max) && hit.t < best) { best = hit.t; endKind = 'wall'; }
        }
        let mAxis = 0, mSign = 0;
        for (const m of mirrors) {
          if (m === skip) continue;
          const b = m.body;
          q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
          qi.copy(q).invert();
          lo.set(o.x - b.position.x, o.y - b.position.y, o.z - b.position.z).applyQuaternion(qi);
          ld.copy(d).applyQuaternion(qi);
          const hx = PANEL[0] / 2 + R, hy = PANEL[1] / 2 + R, hz = PANEL[2] / 2 + R;
          if (slab(lo.x, lo.y, lo.z, ld.x, ld.y, ld.z, -hx, -hy, -hz, hx, hy, hz) && hit.t < best) {
            best = hit.t; bestMirror = m; endKind = 'mirror'; mAxis = hit.axis; mSign = hit.sign;
            // Near an edge or a corner the real (rounded) contact sends the ball
            // somewhere else: show the beam stopping there instead of guessing.
            const half = PANEL;
            for (let a = 0; a < 3; a++) {
              if (a === mAxis) continue;
              const c = (a === 0 ? lo.x + ld.x * best : a === 1 ? lo.y + ld.y * best : lo.z + ld.z * best);
              if (Math.abs(c) > half[a] / 2 - 0.004) endKind = 'edge';
            }
          }
        }
        if (endKind === 'goal') {
          // Draw on into the box.
          pts[np++].copy(o).addScaledVector(d, best + 0.1);
          pathOk = true;
          break;
        }
        pts[np++].copy(o).addScaledVector(d, Math.min(best, 3));
        if (endKind !== 'mirror') break;
        // Reflect about the face normal (world space).
        n.set(0, 0, 0).setComponent(mAxis, mSign);
        const b = bestMirror.body;
        n.applyQuaternion(q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w));
        o.copy(pts[np - 1]);
        d.addScaledVector(n, -2 * d.dot(n)).normalize();
        skip = bestMirror;
      }
      for (let i = 0; i < np - 1; i++) {
        dir.subVectors(pts[i + 1], pts[i]);
        const len = dir.length();
        if (len > 1e-6) rq.setFromUnitVectors(UP, dir.multiplyScalar(1 / len)); else rq.identity();
        mid.addVectors(pts[i], pts[i + 1]).multiplyScalar(0.5);
        sc.set(1, Math.max(len, 1e-4), 1);
        m4.compose(mid, rq, sc);
        beam.setMatrixAt(i, m4);
      }
      beam.count = np - 1;
      beam.instanceMatrix.needsUpdate = true;
      beamMat.color.setHex(pathOk ? COLORS.green : COLORS.red);
    };
    traceBeam();
    props.every(traceBeam);

    const inGoal = () => {
      const p = ball.body.position;
      return p.x > GOAL.x0 && p.x < GOAL.x1 && p.y > GOAL.y0 && p.y < GOAL.y1 && p.z > GOAL.z0 && p.z < GOAL.z1;
    };

    return {
      check: () => {
        const ok = inGoal();
        if (ok && !touched) return { done: true, status: 'Consegna riuscita!' };
        if (touched) return { done: false, status: 'La palla va lanciata, non spinta: premi «Lancia!»' };
        if (launches && ball.body.velocity.lengthSquared() > 0.0025) return { done: false, status: 'La palla è in volo…' };
        if (pathOk) return { done: false, status: 'Rotta libera! Premi «Lancia!»' };
        return { done: false, status: launches ? 'Mancato! Sistema gli specchi e rilancia.' : 'Il raggio guida mostra la rotta della palla' };
      },
      async solve(t) {
        // Two parallel mirrors at 45° (a periscope): one in front of the launcher
        // sends the ball toward the player, the second one sends it on to the right.
        // Positions put the bounce points near the middle of each mirror.
        t.place(mirrors[0], [-0.22, Y, -0.857], [0, -Math.PI / 4, 0]);
        await t.wait(0.5);
        t.place(mirrors[1], [-0.294, Y, -0.423], [0, -Math.PI / 4, 0]);
        await t.wait(0.5);
        t.press(props.buttons[0]);
        await t.wait(3);
      },
      // Exposed for tests.
      _debug: { pts, mirrors, ball, get pathOk() { return pathOk; }, get touched() { return touched; }, inGoal, button: () => props.buttons[0] },
    };
  },
};

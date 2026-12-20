// Counterweight catapult: a ball sits in a cup on the long arm of a lever.
// Dropping the heavy (3 kg) weight from 30-70 cm onto the yellow tray on the
// short arm flings the ball into a basket on a tall stand to the left. Pushing
// the lever by hand, setting a weight down gently or dropping the 1 kg weight
// only lobs the ball weakly. The ball can't be grabbed and respawns in the cup.
// The whole machine is mirrored (S = -1, lever yawed by 180°): it throws to the
// right, so the tall basket stand never cuts through the info panel on the left.
import * as THREE from 'three';
import { CANNON, GROUP } from '../../engine/physics.js';

const PIVOT_H = 0.28;  // pivot height above the table
const LEN = 0.62;      // lever length
const LONG_ARM = 0.41; // pivot to the cup end
const LEVER_MASS = 1.2;
const S = -1; // mirror in x: +1 throws towards -x, -1 towards +x
const REST_STOP_D = 0.355;  // rest stop under the cup block, distance from pivot
const LAUNCH_STOP_D = 0.15; // launch stop under the short arm
const REST = 0.4;      // rest tilt (cup arm down), rad
const LAUNCH = 0.75;   // tilt where the tray arm hits its stop, rad

// Contact materials, registered once per physics world.
// cannon-es clamps friction impulses by mu*m*g per step (not per second), so any
// friction behaves like glue: the lever stops and the ball get near-zero friction.
function materials(physics) {
  const w = physics.world;
  if (!w.userData) w.userData = {};
  if (!w.userData.catapult) {
    const stop = new CANNON.Material('catapult-stop');
    const ball = new CANNON.Material('catapult-ball');
    for (const other of [physics.material, physics.slippery]) {
      w.addContactMaterial(new CANNON.ContactMaterial(stop, other, { friction: 0, restitution: 0.02 }));
      w.addContactMaterial(new CANNON.ContactMaterial(ball, other, { friction: 0.01, restitution: 0.15 }));
    }
    w.addContactMaterial(new CANNON.ContactMaterial(ball, stop, { friction: 0, restitution: 0.15 }));
    // Backboard: soaks up the ball's speed so long shots drop into the basket.
    const board = new CANNON.Material('catapult-board');
    w.addContactMaterial(new CANNON.ContactMaterial(ball, board, { friction: 0, restitution: 0, contactEquationRelaxation: 20 }));
    w.userData.catapult = { stop, ball, board };
  }
  return w.userData.catapult;
}

export default {
  id: 'catapulta',
  title: 'Catapulta',
  goal: 'Fai volare la palla nel cesto in alto a destra.',
  hint: 'Spingere la leva con la mano non basta: serve un colpo secco e pesante sul vassoio giallo.',
  hint2: 'Solleva il peso da 3 kg circa mezzo metro sopra il vassoio giallo e lascialo cadere: il colpo lancia la palla.',
  stars: [40, 120],
  setup({ props, TABLE, COLORS }) {
    const top = TABLE.top;
    const z = TABLE.center.z - 0.14; // line of the machine: the basket stays clear of the console
    const MAT = materials(props.physics);

    // ---------- Lever ----------
    // A plank hinged off-centre: short arm (-x) with the yellow target tray,
    // long arm (+x) with the cup. The body origin (= centre of mass) sits on the
    // pivot, i.e. the lever is balanced (a counterweight hidden in the short arm):
    // only the ball tips it down, so a heavy hit keeps it swinging to the stop.
    const PIVOT = new THREE.Vector3(S * -0.05, top + PIVOT_H, z);
    const yaw = new CANNON.Quaternion();
    yaw.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), S > 0 ? 0 : Math.PI);
    const HALF = LEN / 2;
    const OFF = LONG_ARM - HALF; // lever centre relative to the pivot, along x
    const T = 0.012; // half thickness of the plank
    const lever = props.box({ pos: [PIVOT.x, PIVOT.y, z], size: [LEN, 2 * T, 0.12], mass: LEVER_MASS, color: COLORS.wood, grabbable: false, kind: 'lever' });
    props.dynamics = props.dynamics.filter(e => e !== lever); // anchored: never respawned
    const lb = lever.body;
    lb.shapeOffsets[0].set(OFF, 0, 0);
    lever.mesh.geometry.translate(OFF, 0, 0);
    lb.linearDamping = 0;
    lb.angularDamping = 0.05;
    lb.allowSleep = false;
    lb.collisionFilterMask = GROUP.STATIC | GROUP.DYNAMIC; // no fingertip collisions (see below)
    const anchor = new CANNON.Body({ mass: 0, collisionFilterGroup: 1, collisionFilterMask: 0 });
    anchor.position.set(PIVOT.x, PIVOT.y, PIVOT.z);
    anchor.quaternion.copy(yaw);
    props.addBody(anchor, null);
    const hinge = new CANNON.HingeConstraint(anchor, lb, {
      pivotA: new CANNON.Vec3(0, 0, 0), axisA: new CANNON.Vec3(0, 0, 1),
      pivotB: new CANNON.Vec3(0, 0, 0), axisB: new CANNON.Vec3(0, 0, 1),
      collideConnected: false,
    });
    props.physics.world.addConstraint(hinge);
    props.constraints.push(hinge);
    // Support (visual only) and axle.
    const metal = new THREE.MeshStandardMaterial({ color: COLORS.metal, metalness: 0.5, roughness: 0.4 });
    const support = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.07, PIVOT_H - 0.02, 3), metal);
    support.position.set(PIVOT.x, top + (PIVOT_H - 0.02) / 2, z);
    support.rotation.y = Math.PI / 2;
    support.castShadow = true;
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 12), metal);
    axle.rotation.x = Math.PI / 2;
    axle.position.copy(PIVOT);
    props.decor(support);
    props.decor(axle);

    // Cup at the +x end and a wide yellow tray at the -x end, fixed to the lever.
    // The outer cup lip is tall: at full swing the ball needs it as a backstop
    // (centripetal force), otherwise it rolls out before the arm hits the stop.
    const CUP_X = LONG_ARM - 0.05; // lever-local x (from the pivot) of the cup centre
    const SHORT = LEN - LONG_ARM;
    const TRAY_IN = 0.09; // tray spans from the short end to this distance from the pivot
    const TRAY_L = SHORT - TRAY_IN, TRAY_W = 0.2, TRAY_X = -(SHORT + TRAY_IN) / 2, TRAY_TH = 0.14;
    const CUP_TH = 0.12;
    const red = new THREE.MeshStandardMaterial({ color: COLORS.red, roughness: 0.5 });
    const yellow = new THREE.MeshStandardMaterial({ color: COLORS.yellow, roughness: 0.5, emissive: new THREE.Color(COLORS.yellow), emissiveIntensity: 0.25 });
    const parts = [
      // [size, offset, material]
      [[0.012, 0.022, 0.1], [CUP_X - 0.05, T + 0.011, 0], red],
      [[0.012, 0.06, 0.1], [CUP_X + 0.05, T + 0.03, 0], red],
      [[0.088, 0.022, 0.012], [CUP_X, T + 0.011, -0.044], red],
      [[0.088, 0.022, 0.012], [CUP_X, T + 0.011, 0.044], red],
      // Thick blocks under the cup and the tray: on a hard hit the lever moves
      // several cm per physics step, so thin parts would pass through the ball
      // (or a falling weight would sink through the tray).
      [[0.112, CUP_TH, 0.1], [CUP_X, T - CUP_TH / 2, 0], red],
      [[TRAY_L, TRAY_TH, TRAY_W], [TRAY_X, T - TRAY_TH / 2, 0], yellow],
    ];
    for (const [sz, o, mat] of parts) {
      lb.addShape(new CANNON.Box(new CANNON.Vec3(sz[0] / 2, sz[1] / 2, sz[2] / 2)), new CANNON.Vec3(...o));
      const m = new THREE.Mesh(new THREE.BoxGeometry(...sz), mat);
      m.position.set(...o);
      m.castShadow = m.receiveShadow = true;
      lever.mesh.add(m);
    }
    lb.updateMassProperties();
    lb.updateBoundingRadius();
    lb.aabbNeedsUpdate = true;

    // Rubber stops (frictionless): the cup arm rests on one, the tray arm slams onto the other.
    const stopH = (dist, ang, below) => PIVOT_H - dist * Math.sin(ang) - below * Math.cos(ang);
    const stops = [
      [PIVOT.x + S * REST_STOP_D * Math.cos(REST), stopH(REST_STOP_D, REST, CUP_TH - T)],
      [PIVOT.x - S * LAUNCH_STOP_D * Math.cos(LAUNCH), stopH(LAUNCH_STOP_D, LAUNCH, TRAY_TH - T)],
    ];
    for (const [sx, h] of stops) {
      const s = props.solid({ pos: [sx, top + h / 2, z], size: [0.05, h, 0.1], color: 0x30343d });
      s.body.material = MAT.stop;
    }

    // Start resting on the cup-side stop: tilt until the plank's underside just
    // touches the stop's far top edge (no initial overlap, no pop-up).
    const [restX, restH] = stops[0];
    const edgeX = S * (restX - PIVOT.x) + 0.025;
    let restAng = REST;
    while (restAng > 0 && PIVOT_H - edgeX * Math.tan(restAng) - (CUP_TH - T) / Math.cos(restAng) < restH) restAng -= 0.001;
    const tilt = new CANNON.Quaternion();
    tilt.setFromEuler(0, 0, -restAng);
    yaw.mult(tilt, lb.quaternion);

    // ---------- Ball ----------
    const R = 0.035;
    const cupWorld = () => {
      const p = lb.pointToWorldFrame(new CANNON.Vec3(CUP_X, T + R + 0.004, 0));
      return [p.x, p.y, p.z];
    };
    const ball = props.ball({ pos: cupWorld(), radius: R, mass: 0.15, color: COLORS.orange, grabbable: false });
    ball.respawnFromFloor = false; // handled below
    ball.body.angularDamping = 0.3;
    ball.body.material = MAT.ball;
    // A sleeping body acts as static in the solver: asleep in the cup, the ball
    // would lock the lever (the impact never wakes it up).
    ball.body.allowSleep = false;

    // ---------- Weights ----------
    const heavy = props.weight({ pos: [S * -0.3, top + 0.0545, z + 0.3], mass: 3 });
    props.weight({ pos: [S * -0.5, top + 0.05, z + 0.3], mass: 1 });

    // ---------- Basket on a tall stand (left), with a high backboard ----------
    const BX = S * -0.93, BY = 1.1;
    const BW = 0.44, BD = 0.38, BH = 0.2;
    props.solid({ pos: [BX, (BY - 0.04) / 2, z], size: [0.08, BY - 0.04, 0.08], color: 0x3a4152 });
    const basket = props.basket({ pos: [BX, BY, z], size: [BW, BH, BD], color: COLORS.teal, filter: e => e === ball && !ballState.touched });
    const boardX = BX - S * (BW / 2 + 0.035);
    const board = props.solid({ pos: [boardX, BY + 0.95, z], size: [0.04, 1.8, BD + 0.1], color: COLORS.teal, opacity: 0.35 });
    board.body.material = MAT.board;
    props.label('Cesto', { pos: [boardX + S * 0.025, BY + 0.45, z], rot: [0, S * Math.PI / 2, 0], width: 0.24, height: 0.07, color: '#7fe3d8' });
    // Where to drop the weight: a sign above the yellow tray.
    const trayW = lb.pointToWorldFrame(new CANNON.Vec3(-(LEN - LONG_ARM + 0.09) / 2, 0, 0));
    props.label('Lascia cadere qui ↓', { pos: [trayW.x, top + 0.5, z - 0.13], width: 0.28, height: 0.055, color: '#ffe08a' });

    // ---------- Ball tracking ----------
    // The ball only counts if no fingertip (or held object) touched it since it last sat in the cup.
    const ballState = { touched: false, awayTime: 0 };
    // Batting the ball with a held object (e.g. swinging a weight at it) doesn't count either.
    ball.body.addEventListener('collide', (e) => {
      const o = e.body;
      if ((o.userData && o.userData.poke) || props.grab.isHeld(o)) ballState.touched = true;
    });
    const pokes = () => props.physics.world.bodies.filter(b => b.userData && b.userData.poke && b.collisionResponse);
    // Fingertips don't collide with the lever (a kinematic hand would act like an
    // infinitely heavy hammer). Instead a hand on the lever pushes it along, but
    // never faster than a gentle push: only a heavy impact can fling the ball.
    const HAND_MAX_SPIN = 1.2; // rad/s
    props.preStep(() => {
      const bp = ball.body.position;
      const local = lb.pointToLocalFrame(bp);
      const inCup = Math.abs(local.x - CUP_X) < 0.05 && Math.abs(local.z) < 0.05 && local.y > 0 && local.y < 0.07;
      if (inCup && ball.body.velocity.lengthSquared() < 0.04) ballState.touched = false;
      for (const p of pokes()) {
        const pp = p.position;
        if (pp.distanceTo(bp) < R + 0.04) ballState.touched = true;
        const lp = lb.pointToLocalFrame(pp);
        if (lp.x < -SHORT - 0.01 || lp.x > LONG_ARM + 0.01 || Math.abs(lp.x) < 0.03) continue;
        if (Math.abs(lp.z) > (lp.x < 0 ? TRAY_W / 2 : 0.07) + 0.01) continue;
        const bottom = lp.x < -TRAY_IN ? T - TRAY_TH : -T;
        if (lp.y > T + 0.02 || lp.y < bottom - 0.02) continue;
        const vy = lb.vectorToLocalFrame(p.velocity).y;
        const above = lp.y > (T + bottom) / 2;
        if (above ? vy >= 0 : vy <= 0) continue; // only pushing into the lever
        const want = THREE.MathUtils.clamp(vy / lp.x, -HAND_MAX_SPIN, HAND_MAX_SPIN);
        const w = lb.angularVelocity; // world frame: lever-local z is S * world z
        const wz = S * w.z;
        if (want > 0 ? wz < want : wz > want) w.z = S * want;
      }
    });

    // Retry: the ball goes back in the cup once it has come to rest anywhere else.
    props.every((dt) => {
      const b = ball.body;
      const local = lb.pointToLocalFrame(b.position);
      const inCup = Math.abs(local.x - CUP_X) < 0.06 && Math.abs(local.z) < 0.06 && local.y > -0.01 && local.y < 0.09;
      const scored = basket.contains(b);
      const slow = b.velocity.lengthSquared() < 0.01;
      const away = (!inCup && !scored && slow) || (scored && ballState.touched && slow) || b.position.y < 0.3;
      ballState.awayTime = away ? ballState.awayTime + dt : 0;
      if (ballState.awayTime > (b.position.y < 0.3 ? 0.6 : 1.2)) {
        ballState.awayTime = 0;
        const p = cupWorld();
        b.position.set(p[0], p[1] + 0.03, p[2]);
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        b.wakeUp();
        ballState.touched = false;
      }
    });

    // Static bodies built by props get their AABB computed at the origin (before
    // their position is set); refresh them so the SAP broadphase sorts correctly
    // (otherwise it can skip real pairs, e.g. the weight falls through the lever).
    for (const b of props.physics.world.bodies) if (b.type === CANNON.Body.STATIC) b.updateAABB();
    props.physics.world.broadphase.dirty = true;

    return {
      check: () => {
        const n = basket.count;
        return {
          done: n > 0,
          status: n > 0 ? 'Canestro! Che lancio!' : 'Palla nel cesto: 0 / 1',
        };
      },
      async solve(t) {
        // Hold the 3 kg weight ~40 cm above the yellow tray and let go.
        const end = lb.pointToWorldFrame(new CANNON.Vec3(TRAY_X, 0, 0));
        t.place(heavy, [end.x, end.y + 0.45, end.z]);
        await t.wait(3);
      },
    };
  },
};

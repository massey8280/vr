// Trampoline: a long spring strip on the bench launches the ball up and
// backwards, always with the same velocity (the spring soaks up any sliding or
// falling speed). Where the ball lands therefore depends only on WHERE along the
// strip it is dropped: the player calibrates the drop point so the bounce ends
// in a basket on a tall stand behind the bench, out of reach.
// Only balls that bounced on the strip since they were last held count, so
// throwing (or walking over and dropping) the ball into the basket doesn't work.
import * as THREE from 'three';
import { springPad, mergeGeometries } from '../mechanisms.js';
import { toyMat } from '../../engine/toy.js';

const SPEED = 4.9;       // vertical launch speed (m/s)
const BACK = 1.0;        // backward launch speed (m/s, toward -z)
const STRIP = [0.18, 0.6]; // strip [width x, length z]
const STRIP_Z = -0.6;    // strip centre z
const BASKET_Z = -1.44;  // basket centre z (behind the bench, out of reach)
const BASKET_Y = 1.62;   // basket floor y
const BASKET = [0.3, 0.14, 0.2]; // inner [w, h, d]

export default {
  id: 'trampolino',
  title: 'Trampolino',
  goal: 'Fai rimbalzare la palla sul trampolino fino al cesto in alto.',
  hint: 'Il trampolino lancia la palla sempre allo stesso modo: conta solo DOVE la lasci cadere. Guarda dove atterra e correggi.',
  hint2: 'Se la palla va troppo lontano, lasciala cadere più vicino a te sul trampolino; se resta corta, più verso il fondo. Il punto giusto è poco oltre la tacca lunga di metà striscia, verso il fondo.',
  stars: [40, 100],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top;
    const [SW, SD] = STRIP;

    // ---------- Spring strip ----------
    const padPos = new THREE.Vector3(0, T, STRIP_Z);
    const H = 0.06; // springPad collider thickness
    const top = T + H;

    const balls = [];
    // Runs inside the pad's pre-step, just before it fires: replace the ball's
    // velocity with a fixed backward drift (the pad then sets the vertical
    // speed), so every launch is identical; remember the bounce.
    const filter = (e) => {
      if (!e.trampoline) return false;
      const b = e.body, p = b.position;
      if (Math.abs(p.x - padPos.x) > SW / 2 + 0.01 || Math.abs(p.z - padPos.z) > SD / 2 + 0.01) return true;
      if (p.y < top || p.y > top + b.boundingRadius + 0.025) return true;
      if (b.velocity.y > 0.3) return true;
      b.velocity.set(0, Math.min(0, b.velocity.y), -BACK);
      b.angularVelocity.set(0, 0, 0);
      e.bounced = true;
      e.flight = { reported: false };
      e.launchT = 0.05;
      return true;
    };
    springPad(props, { pos: padPos, size: STRIP, speed: SPEED, cooldown: 0.2, color: COLORS.green, label: 'Trampolino', filter });
    // A fast-falling ball is already touching the pad when it fires, and contact
    // friction in the same substep eats part of the backward drift (a 60 cm drop
    // flew ~25% shorter). Re-impose the drift for the first few substeps of the launch.
    props.preStep((h) => {
      for (const e of balls) {
        if (!(e.launchT > 0)) continue;
        e.launchT -= h;
        if (props.grab.isHeld(e.body)) { e.launchT = 0; continue; }
        e.body.velocity.x = 0;
        e.body.velocity.z = -BACK;
      }
    });

    // Chevrons (launch direction) and distance ticks along the strip: one mesh.
    const deco = [];
    for (let i = 0; i < 3; i++) {
      const z = STRIP_Z + 0.12 - i * 0.12;
      for (const s of [-1, 1]) {
        const m = new THREE.Matrix4().compose(new THREE.Vector3(s * 0.025, top + 0.0015, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -s * 0.7, 0)), new THREE.Vector3(1, 1, 1));
        deco.push([new THREE.BoxGeometry(0.012, 0.003, 0.07), m]);
      }
    }
    for (let i = 0; i <= 6; i++) {
      const z = STRIP_Z + SD / 2 - (SD * i) / 6;
      deco.push([new THREE.BoxGeometry(i % 3 ? 0.025 : 0.04, 0.004, 0.008), new THREE.Matrix4().makeTranslation(SW / 2 + 0.035, T + 0.002, z)]);
    }
    const decoMesh = new THREE.Mesh(mergeGeometries(deco), toyMat({ color: COLORS.white, emissive: new THREE.Color(COLORS.white), emissiveIntensity: 0.35 }));
    props.decor(decoMesh);

    // ---------- Basket on a tall stand behind the bench ----------
    const standCol = 0x3a4152;
    props.solid({ pos: [0, BASKET_Y / 2 - 0.02, BASKET_Z], size: [0.08, BASKET_Y - 0.04, 0.08], color: standCol });
    props.solid({ pos: [0, 0.015, BASKET_Z], size: [0.4, 0.03, 0.4], color: standCol });
    const basket = props.basket({ pos: [0, BASKET_Y, BASKET_Z], size: BASKET, color: COLORS.teal, filter: e => !!e.bounced });
    props.label('Cesto', { pos: [0, BASKET_Y + BASKET[1] + 0.14, BASKET_Z], width: 0.16, height: 0.05 });

    // ---------- Balls ----------
    const mk = (x, color) => {
      const e = props.ball({ pos: [x, T + 0.046, -0.36], radius: 0.045, mass: 0.3, color });
      e.trampoline = true;
      e.bounced = false;
      e.stuck = 0;
      e.launchT = 0;
      balls.push(e);
      return e;
    };
    mk(-0.3, COLORS.orange);
    mk(-0.42, COLORS.blue);

    // Static bodies get their AABB before their position is set: refresh them.
    for (const b of props.physics.world.bodies) if (b.mass === 0 && b.shapes.length) b.updateAABB();
    props.physics.world.broadphase.dirty = true;

    // ---------- Tracking ----------
    const rimY = BASKET_Y + BASKET[1];
    const front = BASKET_Z + BASKET[2] / 2, back = BASKET_Z - BASKET[2] / 2;
    let message = '';
    props.every((dt) => {
      for (const e of balls) {
        const b = e.body;
        if (props.grab.isHeld(b)) { e.bounced = false; e.flight = null; e.stuck = 0; continue; }
        // Feedback: where did the bounce come down past the rim height?
        if (e.flight && !e.flight.reported && b.velocity.y < 0 && b.position.y < rimY + 0.02 && b.position.z < STRIP_Z - SD / 2 - 0.1) {
          e.flight.reported = true;
          if (!basket.contains(b)) {
            if (b.position.z > front) message = 'Troppo corto: lasciala cadere più verso il fondo.';
            else if (b.position.z < back - 0.03) message = 'Troppo lungo: lasciala cadere più vicino a te.';
          }
        }
        // Resting somewhere out of reach (on the stand, behind the bench, or thrown
        // straight into the basket, which doesn't count): bring it back.
        const p = b.position;
        const inBasket = basket.contains(b);
        if (inBasket && !e.bounced && e.stuck === 0) message = 'Lanciata direttamente non vale: deve rimbalzare sul trampolino!';
        // A bounce counts only for the flight it started: once the ball comes to rest
        // anywhere but the basket it has to bounce again (no nudging a bounced ball in).
        if (!inBasket && e.bounced && b.velocity.lengthSquared() < 0.0025) { e.bounced = false; e.flight = null; }
        const unreachable = inBasket ? !e.bounced : (p.y > T + 0.45 || p.z < TABLE.center.z - TABLE.depth / 2 - 0.02);
        e.stuck = unreachable && b.velocity.lengthSquared() < 0.04 ? e.stuck + dt : 0;
        if (e.stuck > 1.5) { e.stuck = 0; e.bounced = false; e.flight = null; props.respawn(e); }
      }
    });

    return {
      check() {
        const n = basket.count;
        if (n > 0) return { done: true, status: 'Canestro! Rimbalzo perfetto!' };
        return { done: false, status: message || 'Palla nel cesto: 0 / 1' };
      },
      async solve(t) {
        // Drop the ball from ~25 cm above the strip, a third of the way from the front end.
        const ball = balls[0];
        t.place(ball, [0.02, top + 0.25, STRIP_Z - 0.08]);
        await t.wait(2.5);
      },
      // Test hook: landing z for a drop at local strip offset s.
      _debug: { padPos, top, balls, basket },
    };
  },
};

// Stacking: build a tower inside the marked square whose top reaches the height line.
import * as THREE from 'three';
import { CANNON } from '../../engine/physics.js';
import { GeoBuilder } from '../../engine/geo-builder.js';
import { toyMat } from '../../engine/toy.js';

const AREA = 0.17;      // side of the marked square (m)
const TARGET = 0.40;    // tower height above the table (m)
const STACK_ITERATIONS = 40; // solver iterations while this level runs (stacks creep with fewer)

export default {
  id: 'torre',
  title: 'Torre',
  goal: 'Costruisci una torre alta 40 cm sul quadrato giallo.',
  hint: 'Un pezzo solo non basta: impilane diversi. Metti i pezzi larghi in basso e appoggiali piano, ben centrati.',
  hint2: 'Cubo arancione, cubo blu, cubo viola e in cima il cilindro in piedi: fanno 44 cm. L\'asse non serve.',
  stars: [45, 120],
  setup({ props, TABLE, COLORS }) {
    const top = TABLE.top;
    const z = TABLE.center.z;
    const ax = 0.22, az = z - 0.04; // centre of the build area

    // Marked base on the table (visual only, flush with the surface).
    const pad = new THREE.Mesh(
      new THREE.BoxGeometry(AREA, 0.002, AREA),
      toyMat({ color: 0xffe08a, emissive: new THREE.Color(COLORS.yellow), emissiveIntensity: 0.12, roughness: 0.7 }),
    );
    pad.position.set(ax, top + 0.001, az);
    pad.receiveShadow = true;
    props.decor(pad);
    const goal = props.heightGoal({ pos: [ax, top, az], height: top + TARGET, size: [AREA, AREA] });
    props.label(`${Math.round(TARGET * 100)} cm`, { pos: [ax + AREA / 2 + 0.08, top + TARGET, az], width: 0.13, height: 0.05, color: '#ffe08a' });
    // Corner posts from the base up to the goal line, and a ruler with a tick
    // every 10 cm: the target column reads at a glance. One merged mesh.
    const gb = new GeoBuilder();
    const hs = AREA / 2 + 0.004;
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      gb.add(new THREE.BoxGeometry(0.006, TARGET, 0.006), COLORS.yellow, [ax + sx * hs, top + TARGET / 2, az + sz * hs]);
    }
    const rx = ax + AREA / 2 + 0.03;
    gb.add(new THREE.BoxGeometry(0.012, TARGET, 0.012), 0xdddddd, [rx, top + TARGET / 2, az]);
    for (let k = 1; k < TARGET * 10; k++) gb.add(new THREE.BoxGeometry(0.03, 0.004, 0.014), 0x2c3154, [rx, top + k * 0.1, az]);
    props.decor(gb.build(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75 })));
    props.label('Base della torre', { pos: [ax, top + 0.003, az + AREA / 2 + 0.03], rot: [-Math.PI / 2, 0, 0], width: 0.17, height: 0.035 });

    // Building blocks, resting on the left half of the table.
    const cubeA = props.box({ pos: [-0.52, top + 0.05, z - 0.12], size: [0.1, 0.1, 0.1], mass: 0.5, color: COLORS.orange });
    const cubeB = props.box({ pos: [-0.36, top + 0.05, z - 0.12], size: [0.1, 0.1, 0.1], mass: 0.5, color: COLORS.blue });
    const cubeC = props.box({ pos: [-0.21, top + 0.04, z - 0.12], size: [0.08, 0.08, 0.08], mass: 0.35, color: COLORS.purple });
    const cyl = props.cylinder({ pos: [-0.06, top + 0.08, z - 0.12], radius: 0.04, height: 0.16, mass: 0.4, color: COLORS.teal });
    const plank = props.plank({ pos: [-0.33, top + 0.0125, z + 0.16], size: [0.32, 0.025, 0.1], mass: 0.4, slippery: false });
    const pieces = [cubeA, cubeB, cubeC, cyl, plank];

    // ---- Stacking stabiliser ----
    // With the engine's default solver iterations a stack of boxes never falls
    // asleep: contact jitter makes it "walk" a few mm per second until it
    // topples (a 3-cube stack falls within a minute). While this level runs the
    // solver gets more iterations, and pieces that rest flat and quiet are put
    // to sleep so a finished storey stays put while the player fetches the next.
    const ph = props.physics;
    const world = ph.world;
    if (!ph.torreIterRestore) {
      // Installed once: put the engine's iteration count back after every step,
      // so other levels are unaffected once this level's preStep hook is gone.
      const base = world.solver.iterations;
      ph.torreIterRestore = () => { world.solver.iterations = base; };
      world.addEventListener('postStep', ph.torreIterRestore);
    }
    const SLEEPING = CANNON.Body.SLEEPING;
    const axes = [new CANNON.Vec3(1, 0, 0), new CANNON.Vec3(0, 1, 0), new CANNON.Vec3(0, 0, 1)];
    const tmp = new CANNON.Vec3();
    // Resting on a face (cylinders: upright or lying on their side), not on an edge.
    const flat = (e) => {
      const q = e.body.quaternion;
      if (e.kind === 'cylinder') {
        q.vmult(axes[1], tmp);
        const d = Math.abs(tmp.y);
        return d > 0.995 || d < 0.05;
      }
      for (const a of axes) { q.vmult(a, tmp); if (Math.abs(tmp.y) > 0.995) return true; }
      return false;
    };
    for (const e of pieces) e.quiet = 0;
    props.preStep((dt) => {
      world.solver.iterations = STACK_ITERATIONS;
      for (const e of pieces) {
        const b = e.body;
        if (e.held || b.sleepState === SLEEPING) { e.quiet = 0; continue; }
        const v2 = b.velocity.lengthSquared(), w2 = b.angularVelocity.lengthSquared();
        if (!flat(e)) { e.quiet = 0; continue; }
        // Bleed off the slow rocking of a resting piece (a tipping or falling
        // piece is faster, or not flat, and is left alone).
        if (v2 < 0.08 * 0.08 && w2 < 1.5 * 1.5) {
          b.velocity.scale(0.9, b.velocity);
          b.angularVelocity.scale(0.8, b.angularVelocity);
        }
        if (v2 < 0.05 * 0.05 && w2 < 1.0 * 1.0) {
          e.quiet += dt;
          if (e.quiet > 0.3) { b.sleep(); e.quiet = 0; }
        } else e.quiet = 0;
      }
      // A sleeping piece must not float when what holds it up is taken away:
      // wake it whenever a piece near and below it is grabbed or moving.
      for (const e of pieces) {
        const b = e.body;
        if (b.sleepState !== SLEEPING) continue;
        for (const o of pieces) {
          if (o === e) continue;
          const ob = o.body;
          if (!o.held && ob.velocity.lengthSquared() < 0.05 * 0.05 && ob.angularVelocity.lengthSquared() < 0.5 * 0.5) continue;
          if (ob.position.y > b.position.y + 0.05) continue;
          if (Math.hypot(ob.position.x - b.position.x, ob.position.z - b.position.z) > 0.25) continue;
          b.wakeUp();
          break;
        }
      }
    });

    return {
      check() {
        const h = Math.max(0, goal.best - top);
        return {
          done: goal.reached,
          status: goal.reached ? 'Altezza raggiunta! Non toccare la torre…' : `Altezza torre: ${Math.round(h * 100)} / ${Math.round(TARGET * 100)} cm`,
        };
      },
      async solve(t) {
        // Two big cubes, the small cube, then the cylinder upright on top.
        t.place(cubeA, [ax, top + 0.05, az]);
        await t.wait(0.6);
        t.place(cubeB, [ax, top + 0.151, az], [0, 0.2, 0]);
        await t.wait(0.6);
        t.place(cubeC, [ax, top + 0.242, az], [0, -0.3, 0]);
        await t.wait(0.6);
        t.place(cyl, [ax, top + 0.363, az]);
        await t.wait(0.8);
      },
      pieces,
    };
  },
};

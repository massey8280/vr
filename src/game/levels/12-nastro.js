// Sorting line: a raised conveyor belt runs right to left along the back of
// the bench (the dispenser is on the right so it never hides the info panel). Once
// started, a dispenser drops six coloured pieces (cubes and balls, red / blue
// / green) onto it one at a time; anything left on the belt falls off the far
// end into the reject bin. Grab each piece and drop it into the bin of its
// colour (the shape doesn't matter). At most one mistake is allowed: a piece
// in the wrong bin (until it's moved), or one lost in the reject bin / on the
// floor. Pieces only become grabbable when they leave the dispenser.
import * as THREE from 'three';
import { CANNON } from '../../engine/physics.js';
import { conveyor, mergeGeometries } from '../mechanisms.js';
import { toyMat } from '../../engine/toy.js';

const N = 6;
const NEED = 5; // correctly sorted pieces needed (one mistake allowed)
const INTERVAL = 4.5; // seconds between pieces
const SPEED = 0.1; // belt speed, m/s

export default {
  id: 'nastro',
  title: 'Smistamento',
  goal: 'Smista i pezzi del nastro nei cesti del loro colore: al massimo un errore.',
  hint: 'Conta solo il colore, non la forma. Prendi i pezzi dal nastro prima che cadano negli scarti.',
  hint2: 'Non serve correre: puoi prendere un pezzo, appoggiarlo sul tavolo e smistarlo dopo. Se sbagli cesto, toglilo e rimettilo in quello giusto.',
  stars: [50, 100],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top;
    const ZB = -0.84; // belt line
    const X0 = 0.6, X1 = -0.5; // belt start (dispenser) and end: pieces run toward -x
    const DIR = Math.sign(X1 - X0);
    const LIFT = 0.12; // belt underside above the table

    // ---------- Belt on a stand ----------
    const belt = conveyor(props, { pos: [(X0 + X1) / 2, T + LIFT, ZB], yaw: DIR > 0 ? 0 : Math.PI, length: Math.abs(X1 - X0), width: 0.16, speed: SPEED, rails: true, on: false, color: COLORS.yellow });
    const BELT_TOP = belt.top;
    // Stand: one collider block under the belt plus merged legs/feet.
    const STAND_X1 = X1 - DIR * 0.06;
    const standBody = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(Math.abs(STAND_X1 - X0) / 2, LIFT / 2, 0.06)), material: props.physics.material, collisionFilterGroup: 1, collisionFilterMask: 2 });
    standBody.position.set((X0 + STAND_X1) / 2, T + LIFT / 2, ZB);
    props.addBody(standBody, null);
    const standParts = [[new THREE.BoxGeometry(Math.abs(STAND_X1 - X0), LIFT, 0.12), new THREE.Matrix4().makeTranslation((X0 + STAND_X1) / 2, T + LIFT / 2, ZB)]];

    // Dispenser hood over the start of the belt (pieces drop out underneath).
    const HOOD = { x0: X0 + DIR * 0.16, x1: X0 - DIR * 0.12, y0: BELT_TOP + 0.11, y1: BELT_TOP + 0.3 };
    const hoodC = [(HOOD.x0 + HOOD.x1) / 2, (HOOD.y0 + HOOD.y1) / 2, ZB];
    const hoodS = [Math.abs(HOOD.x1 - HOOD.x0), HOOD.y1 - HOOD.y0, 0.24];
    const hood = props.solid({ pos: hoodC, size: hoodS, color: 0x3a4152 });
    hood.mesh.visible = false; // drawn by the merged mesh below
    // Back post holding the hood.
    const postH = HOOD.y0 - T;
    props.solid({ pos: [HOOD.x1 + DIR * 0.03, T + postH / 2, ZB - 0.1], size: [0.04, postH, 0.04], color: 0x3a4152 }).mesh.visible = false;
    standParts.push(
      [new THREE.BoxGeometry(...hoodS), new THREE.Matrix4().makeTranslation(...hoodC)],
      [new THREE.BoxGeometry(0.04, postH, 0.04), new THREE.Matrix4().makeTranslation(HOOD.x1 + DIR * 0.03, T + postH / 2, ZB - 0.1)],
    );
    const standMesh = new THREE.Mesh(mergeGeometries(standParts), toyMat({ color: 0x3a4152, roughness: 0.55, metalness: 0.35 }));
    standMesh.castShadow = standMesh.receiveShadow = true;
    props.decor(standMesh);
    props.label('Distributore', { pos: [hoodC[0], hoodC[1], ZB + 0.121], width: 0.2, height: 0.05 });

    // ---------- Bins ----------
    const REJECT_X = X1 + DIR * 0.14;
    const reject = props.basket({ pos: [REJECT_X, T, ZB], size: [0.2, 0.09, 0.26], color: COLORS.grey });
    props.label('Scarti', { pos: [REJECT_X, T + 0.0125, ZB + 0.175], rot: [-Math.PI / 2, 0, 0], width: 0.12, height: 0.035 });
    const KINDS = [
      { key: 'red', name: 'Rosso', color: COLORS.red, x: -0.3 },
      { key: 'blue', name: 'Blu', color: COLORS.blue, x: 0.04 },
      { key: 'green', name: 'Verde', color: COLORS.green, x: 0.38 },
    ];
    const BIN_Z = -0.52;
    for (const k of KINDS) {
      k.bin = props.basket({ pos: [k.x, T, BIN_Z], size: [0.22, 0.12, 0.2], color: k.color });
      props.label(k.name, { pos: [k.x, T + 0.0125, BIN_Z + 0.15], rot: [-Math.PI / 2, 0, 0], width: 0.12, height: 0.035 });
    }
    const byKey = Object.fromEntries(KINDS.map(k => [k.key, k]));

    // ---------- Pieces (parked, hidden and inert until dispensed) ----------
    const PARK_Y = -0.5;
    const recipe = [['red', 'box'], ['blue', 'ball'], ['green', 'box'], ['blue', 'box'], ['red', 'ball'], ['green', 'ball']];
    const items = recipe.map(([key, shape], i) => {
      const pos = [-3 + i * 0.3, PARK_Y, 3.5];
      const entry = shape === 'box'
        ? props.box({ pos, size: [0.07, 0.07, 0.07], mass: 0.3, color: byKey[key].color, grabbable: false, kind: 'piece' })
        : props.ball({ pos, radius: 0.04, mass: 0.3, color: byKey[key].color, grabbable: false, kind: 'piece' });
      entry.respawnFromFloor = false; // handled below
      if (shape === 'ball') entry.body.angularDamping = 0.6;
      const it = { entry, key, shape, park: pos, state: 'parked' };
      return it;
    });
    const park = (it) => {
      const b = it.entry.body;
      props.grab.remove(b);
      b.type = CANNON.Body.STATIC;
      b.collisionResponse = false;
      b.position.set(...it.park);
      b.quaternion.set(0, 0, 0, 1);
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      b.aabbNeedsUpdate = true;
      it.entry.mesh.visible = false;
      it.state = 'parked';
      props.physics.snap(b);
    };
    const dispense = (it) => {
      const b = it.entry.body;
      b.type = CANNON.Body.DYNAMIC;
      b.collisionResponse = true;
      const half = it.shape === 'box' ? 0.035 : 0.04;
      b.position.set(X0 + DIR * 0.07, BELT_TOP + half + 0.01, ZB);
      b.quaternion.setFromEuler(0, (Math.random() - 0.5) * 0.6, 0);
      b.velocity.set(DIR * SPEED, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      b.aabbNeedsUpdate = true;
      b.wakeUp();
      it.entry.mesh.visible = true;
      it.state = 'live';
      props.grab.add(b);
      props.physics.snap(b);
    };

    // ---------- Run state ----------
    const run = { running: false, started: false, timer: 0, next: 0, order: items.slice(), finished: false, lost: 0 };
    const reset = () => {
      for (const it of items) park(it);
      run.running = false;
      run.timer = 0;
      run.next = 0;
      run.lost = 0;
      belt.setOn(false);
    };
    const start = () => {
      reset();
      // Shuffle the order each run (Fisher-Yates).
      const o = items.slice();
      for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
      run.order = o;
      run.running = true;
      run.started = true;
      run.timer = INTERVAL - 0.6; // first piece right away
      belt.setOn(true);
    };
    const startBtn = props.button({ pos: [-0.63, T, -0.5], label: 'Avvia nastro', color: COLORS.green, onPress: () => { if (!run.running) start(); } });
    const resetBtn = props.button({ pos: [-0.63, T, -0.34], label: 'Ricomincia', color: COLORS.orange, onPress: () => start() });
    for (const it of items) park(it);

    const counts = { correct: 0, wrong: 0, rejected: 0, lost: 0, pending: 0 };
    const tally = () => {
      counts.correct = counts.wrong = counts.rejected = counts.lost = counts.pending = 0;
      for (const it of items) {
        if (it.state === 'rejected') { counts.rejected++; continue; }
        if (it.state === 'lost') { counts.lost++; continue; }
        if (it.state !== 'live') { counts.pending++; continue; }
        const b = it.entry.body;
        if (props.grab.isHeld(b)) { counts.pending++; continue; }
        let inBin = null;
        for (const k of KINDS) if (k.bin.contains(b)) inBin = k;
        if (!inBin) counts.pending++;
        else if (inBin.key === it.key) counts.correct++;
        else counts.wrong++;
      }
    };

    props.every((dt) => {
      if (run.running) {
        run.timer += dt;
        if (run.next < N && run.timer >= INTERVAL) {
          run.timer = 0;
          dispense(run.order[run.next++]);
        }
      }
      for (const it of items) {
        if (it.state !== 'live') continue;
        const b = it.entry.body;
        if (props.grab.isHeld(b)) continue;
        if (reject.contains(b)) {
          // Lost for good: it stays in the reject bin and can't be taken back.
          it.state = 'rejected';
          props.grab.remove(b);
        } else if (b.position.y < T - 0.15 || Math.abs(b.position.x) > 2.5 || Math.abs(b.position.z) > 2.5) {
          // Dropped on the floor (or thrown away): counts as a mistake.
          run.lost++;
          park(it);
          it.state = 'lost';
        }
      }
      tally();
      if (run.running && run.next >= N && counts.pending === 0) belt.setOn(false);
    });

    for (const b of props.physics.world.bodies) { b.aabbNeedsUpdate = true; b.updateAABB(); }
    props.physics.world.broadphase.dirty = true;

    return {
      check() {
        if (!run.started) return { done: false, status: 'Premi «Avvia nastro» per far partire i pezzi.' };
        const mistakes = counts.wrong + counts.rejected + counts.lost;
        const done = counts.correct >= NEED;
        let status = `Giusti: ${counts.correct} / ${N} · Errori: ${mistakes} (max 1)`;
        if (done) status = mistakes ? `Smistati! ${counts.correct} giusti su ${N}.` : 'Smistamento perfetto!';
        else if (counts.rejected + counts.lost >= 2) status = `Troppi pezzi persi (${counts.rejected + counts.lost}): premi «Ricomincia».`;
        else if (counts.wrong) status += counts.wrong === 1 ? ' · Un pezzo è nel cesto sbagliato!' : ` · ${counts.wrong} pezzi nel cesto sbagliato!`;
        return { done, status };
      },
      async solve(t) {
        t.press(startBtn);
        // Like a player: every so often take the pieces that have come out of
        // the dispenser and drop them into the bin of their colour.
        for (let k = 0; k < 40 && !(counts.correct >= N); k++) {
          await t.wait(1);
          for (const it of items) {
            if (it.state !== 'live') continue;
            const b = it.entry.body;
            if (DIR * (b.position.x - X0) < 0.25) continue; // still under the hood
            const bin = byKey[it.key].bin;
            if (bin.contains(b)) continue;
            t.place(it.entry, [bin.position.x + (Math.random() - 0.5) * 0.04, T + 0.1, bin.position.z + (Math.random() - 0.5) * 0.04]);
          }
        }
      },
      _test: { items, startBtn, resetBtn, belt, reject, KINDS, counts, run },
    };
  },
};

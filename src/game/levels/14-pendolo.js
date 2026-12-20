// Domino effect: a row of dominoes runs along the bench from a pendulum to a
// red final tile, with a gap in the middle. The player stands spare tiles up in
// the gap, then pulls the pendulum weight back and lets it go. The run counts
// only if the pendulum knocks over the first (wide) domino and the cascade
// reaches the red tile with no help: a fingertip, a held object or a tile just
// thrown touching any domino after the hit spoils the run.
import * as THREE from 'three';
import { dominoes, pendulum, mergeGeometries } from '../mechanisms.js';

const Z = -0.58;          // the domino line
const AX = 0.47;          // pendulum anchor x
const L = 0.5;            // pendulum length
const REST_Y = 0.9;       // weight centre at rest
const SIZE = [0.06, 0.12, 0.03];
const STARTER = [0.14, 0.13, 0.03];
const A_FROM = 0.32, A_TO = 0.17;   // fixed tiles before the gap
const B_FROM = -0.31, B_TO = -0.46; // fixed tiles after the gap
const FINAL_X = -0.535;
const SLOTS = [0.074, -0.022, -0.118, -0.214]; // suggested spots in the gap
const COS_DOWN = Math.cos(50 * Math.PI / 180);

const box = (w, h, d, x, y, z) => [new THREE.BoxGeometry(w, h, d), new THREE.Matrix4().makeTranslation(x, y, z)];

export default {
  id: 'pendolo',
  title: 'Effetto domino',
  goal: 'Fai cadere la tessera rossa con una catena di domino avviata dal pendolo.',
  hint: 'Riempi il vuoto nella fila con le tessere sciolte, in piedi e vicine tra loro. Poi tira indietro il peso del pendolo e lascialo andare.',
  hint2: 'Metti tre o quattro tessere nel vuoto, una ogni 9–10 cm sulle sagome chiare, girate come le altre. Tira il peso verso destra, lontano dalla fila, e lascialo senza spingerlo.',
  stars: [80, 200],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top;
    const AY = REST_Y + L;

    // ---------- Dominoes ----------
    const starter = dominoes(props, { from: [0.395, T, Z], to: [0.3, T, Z], count: 1, size: STARTER, mass: 0.15, colors: [COLORS.yellow], grabbable: false }).pieces[0];
    const rowA = dominoes(props, { from: [A_FROM, T, Z], to: [A_TO, T, Z], count: 3, grabbable: false }).pieces;
    const rowB = dominoes(props, { from: [B_FROM, T, Z], to: [B_TO, T, Z], count: 3, grabbable: false }).pieces;
    const final = dominoes(props, { from: [FINAL_X, T, Z], to: [FINAL_X - 0.1, T, Z], count: 1, colors: [COLORS.red], grabbable: false }).pieces[0];
    const fixed = [starter, ...rowA, ...rowB, final];
    // Spare tiles lying flat on the front of the bench.
    const dominoMat = final.body.material;
    const spares = [0.3, 0.17, 0.04, -0.09, -0.22].map((x, i) => {
      const e = props.box({ pos: [x, T + SIZE[2] / 2 + 0.001, -0.36], rot: [-Math.PI / 2, 0, 0], size: SIZE, mass: 0.12, color: i % 2 ? COLORS.purple : COLORS.white, kind: 'domino' });
      e.body.material = dominoMat;
      e.lastHeld = -1e9;
      return e;
    });
    const all = [...fixed, ...spares];
    // Hand-placed tiles aren't part of the mechanism's wake-up list: just keep
    // every tile awake (a sleeping tile would act as a wall for a tipping one).
    // Let the row sleep when idle (otherwise contact jitter makes tiles creep and keeps
    // shadows redrawing), but wake every tile together as soon as anything moves.
    props.every(() => {
      let active = false;
      for (const e of all) {
        const b = e.body;
        if (props.grab.isHeld(b) || (b.sleepState !== 2 && (b.velocity.lengthSquared() > 0.0025 || b.angularVelocity.lengthSquared() > 0.01))) { active = true; break; }
      }
      if (active) for (const e of all) e.body.wakeUp();
    });

    // ---------- Pendulum ----------
    const pend = pendulum(props, { anchor: [AX, AY, Z], length: L, endMass: 0.6, endRadius: 0.045, color: COLORS.purple });
    const weight = pend.end;

    // ---------- Decor: gallows, track, slot outlines, target ----------
    const POST_Z = Z - 0.2;
    const gallows = [
      box(0.05, AY + 0.04 - T, 0.05, AX, (T + AY + 0.04) / 2, POST_Z),
      box(0.04, 0.04, 0.22, AX, AY + 0.04, (Z + POST_Z) / 2),
      box(0.14, 0.02, 0.14, AX, T + 0.01, POST_Z),
    ];
    const metal = new THREE.MeshStandardMaterial({ color: 0x3a4152, roughness: 0.5, metalness: 0.4 });
    const gMesh = new THREE.Mesh(mergeGeometries(gallows), metal);
    gMesh.castShadow = gMesh.receiveShadow = true;
    props.decor(gMesh);
    props.solid({ pos: [AX, (T + AY) / 2, POST_Z], size: [0.05, AY - T, 0.05], visible: false });

    const marks = [box(0.9, 0.002, 0.012, -0.03, T + 0.001, Z + 0.05), box(0.9, 0.002, 0.012, -0.03, T + 0.001, Z - 0.05)];
    for (const x of SLOTS) {
      // Outline of a standing tile's footprint.
      const w = SIZE[0] + 0.01, t = SIZE[2] + 0.01;
      marks.push(box(0.006, 0.002, w, x - t / 2, T + 0.0012, Z), box(0.006, 0.002, w, x + t / 2, T + 0.0012, Z));
      marks.push(box(t, 0.002, 0.006, x, T + 0.0012, Z - w / 2), box(t, 0.002, 0.006, x, T + 0.0012, Z + w / 2));
    }
    props.decor(new THREE.Mesh(mergeGeometries(marks), new THREE.MeshBasicMaterial({ color: 0xe8ecf4, transparent: true, opacity: 0.45, depthWrite: false })));

    const targetMat = new THREE.MeshStandardMaterial({ color: 0x555b66, emissive: new THREE.Color(COLORS.red), emissiveIntensity: 0.25, roughness: 0.4 });
    const target = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.003, 0.12), targetMat);
    target.position.set(FINAL_X - 0.09, T + 0.0015, Z);
    target.receiveShadow = true;
    props.decor(target);
    props.label('Traguardo', { pos: [FINAL_X - 0.09, T + 0.004, Z + 0.1], rot: [-Math.PI / 2, 0, 0], width: 0.14, height: 0.035 });
    props.label('Pendolo', { pos: [AX, AY + 0.1, Z], width: 0.14, height: 0.04 });

    // ---------- Run bookkeeping ----------
    let clock = 0;
    let hitAt = null;        // when the free-swinging weight hit the starter domino
    let meddled = false;     // a hand touched the chain after the hit
    let finalTouched = false;
    let finalFellAt = null;
    let lastFallAt = 0;
    let fallenCount = 0;
    const isDown = (e) => {
      const q = e.body.quaternion;
      return 1 - 2 * (q.x * q.x + q.z * q.z) < COS_DOWN;
    };
    const spareOf = new Map(spares.map(e => [e.body, e]));
    const handContact = (body) => {
      if (body === final.body) finalTouched = true;
      if (hitAt !== null && finalFellAt === null) meddled = true;
    };
    for (const e of all) {
      const body = e.body;
      body.addEventListener('collide', (ev) => {
        const o = ev.body;
        if (o === weight.body) {
          if (props.grab.isHeld(o)) handContact(body);
          // A real swing, not the weight being nudged against the starter.
          else if (body === starter.body && hitAt === null && !isDown(starter) && o.velocity.lengthSquared() > 0.09) hitAt = clock;
          return;
        }
        const s = spareOf.get(o);
        if ((o.userData && o.userData.poke) || props.grab.isHeld(o) || (s && clock - s.lastHeld < 1.0)) handContact(body);
        // A tile being carried (or just let go) that bumps into the chain.
        const self = spareOf.get(body);
        if (self && (props.grab.isHeld(body) || clock - self.lastHeld < 1.0) && !spareOf.has(o) && o.mass > 0) handContact(o);
      });
    }

    props.every((dt) => {
      clock += dt;
      for (const s of spares) if (props.grab.isHeld(s.body)) s.lastHeld = clock;
      let n = 0;
      for (const e of all) if (isDown(e)) n++;
      if (n !== fallenCount) { fallenCount = n; lastFallAt = clock; }
      if (finalFellAt === null && isDown(final)) finalFellAt = clock;
      // A hit that didn't topple the starter isn't the start of a run.
      if (hitAt !== null && !meddled && clock - hitAt > 1.5 && !isDown(starter)) hitAt = null;
      const done = finalFellAt !== null && valid();
      const glow = done ? 0.9 : 0.25;
      if (targetMat.emissiveIntensity !== glow) {
        targetMat.emissive.setHex(done ? COLORS.green : COLORS.red);
        targetMat.emissiveIntensity = glow;
      }
    });
    const valid = () => hitAt !== null && !meddled && !finalTouched && finalFellAt !== null && finalFellAt >= hitAt;

    // ---------- Reset button ----------
    const reset = () => {
      for (const e of fixed) props.respawn(e);
      props.respawn(weight);
      hitAt = null; meddled = false; finalTouched = false; finalFellAt = null;
    };
    const btn = props.button({ pos: [-0.47, T, -0.34], label: 'Rialza', color: COLORS.blue, onPress: reset });

    const inGap = (e) => {
      const p = e.body.position;
      return !isDown(e) && Math.abs(p.z - Z) < 0.05 && p.x < A_TO - 0.03 && p.x > B_FROM + 0.03 && !props.grab.isHeld(e.body);
    };

    return {
      check: () => {
        if (valid()) return { done: true, status: 'Effetto domino riuscito!' };
        if (finalTouched) return { done: false, status: 'La tessera rossa va colpita dalla catena: premi «Rialza».' };
        if (meddled) return { done: false, status: 'Niente aiuti con le mani! Premi «Rialza» e riprova.' };
        if (hitAt === null) {
          if (fixed.some(isDown)) return { done: false, status: 'Un domino è caduto da solo: premi «Rialza».' };
          const k = spares.filter(inGap).length;
          return { done: false, status: k ? `Tessere in piedi nel vuoto: ${k}` : 'Riempi il vuoto, poi lascia andare il pendolo' };
        }
        if (clock - lastFallAt > 3) return { done: false, status: 'La catena si è fermata: sistema le tessere e premi «Rialza».' };
        return { done: false, status: `Domino caduti: ${fixed.filter(isDown).length} / ${fixed.length}` };
      },
      async solve(t) {
        // Stand four spare tiles up in the gap, like the rest of the row.
        for (let i = 0; i < 4; i++) {
          t.place(spares[i], [SLOTS[i], T + SIZE[1] / 2 + 0.002, Z], [0, -Math.PI / 2, 0]);
          await t.wait(0.4);
        }
        await t.wait(0.5);
        // Pull the weight back 50° to the right and let go.
        const a = 50 * Math.PI / 180;
        t.place(weight, [AX + L * Math.sin(a), AY - L * Math.cos(a), Z]);
        await t.wait(6);
      },
      _debug: { fixed, spares, weight, final, starter, isDown, button: btn, get hitAt() { return hitAt; }, get meddled() { return meddled; }, AX, AY, L, T, Z, SLOTS },
    };
  },
};

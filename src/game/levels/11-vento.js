// Wind tunnel: a light ball rolls out of a hopper along a glass gutter that
// runs over two tilted fans. Fan A (on at the start) blows the ball back
// toward the hopper; fan B (off) shoots it up and to the right, over the
// basket and off the table: it blows too hard. Switch A off and B on, then
// stand the grabbable panel up behind the basket: the ball bounces off it and
// drops in. The ball can't be grabbed; touching it in flight voids the shot.
import * as THREE from 'three';
import { CANNON, GROUP } from '../../engine/physics.js';
import { fan, toggleButton, mergeGeometries } from '../mechanisms.js';

const R = 0.032; // ball radius

// Contact materials, registered once per physics world.
function materials(physics) {
  const w = physics.world;
  if (!w.userData) w.userData = {};
  if (!w.userData.vento) {
    const ball = new CANNON.Material('vento-ball');
    const panel = new CANNON.Material('vento-panel');
    for (const other of [physics.material, physics.slippery]) {
      w.addContactMaterial(new CANNON.ContactMaterial(ball, other, { friction: 0.3, restitution: 0.1 }));
    }
    // The panel is springy: the ball bounces back off it into the basket
    // instead of dropping onto the basket's rim right below the impact point.
    w.addContactMaterial(new CANNON.ContactMaterial(ball, panel, { friction: 0.05, restitution: 0.75 }));
    w.userData.vento = { ball, panel };
  }
  return w.userData.vento;
}

export default {
  id: 'vento',
  title: 'Vento',
  goal: 'Fai volare la pallina nel cesto con il vento dei ventilatori.',
  hint: 'Ogni ventilatore soffia in una direzione diversa. Lancia la pallina e guarda dove la spinge il vento, poi scegli quale tenere acceso.',
  hint2: 'Spegni A e accendi B. B soffia troppo forte: metti il pannello arancione in piedi dietro il cesto, così la pallina ci rimbalza contro e cade dentro.',
  stars: [60, 150],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top;
    const Z = -0.72; // line of flight
    const MAT = materials(props.physics);
    const glassCol = 0x9fd8ff;
    const steel = 0x5b6b8a;

    // ---------- Hopper incline + glass gutter ----------
    const FLOOR = T + 0.12; // gutter floor top
    const G0 = -0.5, G1 = 0.06; // flat gutter x range (the ball rolls off at G1)
    const TH = 0.03;
    const H0 = { x: -0.68, y: T + 0.17 }; // top of the incline
    const dx = G0 - H0.x, dy = FLOOR - H0.y;
    const L = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
    const sn = Math.sin(ang), cs = Math.cos(ang);
    // Static parts: physics boxes without meshes, drawn as two merged meshes
    // (glass gutter, steel incline / hopper / legs).
    const glassParts = [], steelParts = [];
    const part = (list, pos, size, rotZ = 0) => {
      const body = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(size[0] / 2, size[1] / 2, size[2] / 2)), material: props.physics.material, collisionFilterGroup: GROUP.STATIC, collisionFilterMask: GROUP.DYNAMIC });
      body.position.set(pos[0], pos[1], pos[2]);
      body.quaternion.setFromEuler(0, 0, rotZ);
      props.addBody(body, null);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, rotZ)), new THREE.Vector3(1, 1, 1));
      list.push([new THREE.BoxGeometry(...size), m]);
    };
    const steelBox = (pos, size, rotZ) => part(steelParts, pos, size, rotZ);
    // Glass floor (the fans are visible underneath) and side rails.
    part(glassParts, [(G0 + G1) / 2, FLOOR - TH / 2, Z], [G1 - G0, TH, 0.13]);
    for (const s of [-1, 1]) part(glassParts, [(G0 + G1) / 2, FLOOR + 0.02, Z + s * 0.08], [G1 - G0, 0.04, 0.03]);
    const glassMesh = new THREE.Mesh(mergeGeometries(glassParts), new THREE.MeshStandardMaterial({ color: glassCol, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.4, depthWrite: false }));
    glassMesh.receiveShadow = true;
    props.decor(glassMesh);
    steelBox([(H0.x + G0) / 2 + sn * TH / 2, (H0.y + FLOOR) / 2 - cs * TH / 2, Z], [L + 0.01, TH, 0.13], ang);
    for (const s of [-1, 1]) steelBox([(H0.x + G0) / 2 - sn * 0.025, (H0.y + FLOOR) / 2 + cs * 0.025, Z + s * 0.08], [L, 0.05, 0.03], ang);
    steelBox([H0.x - 0.03, H0.y + 0.015, Z], [0.04, 0.09, 0.19]);
    const legs = [];
    for (const lx of [-0.62, -0.45, -0.16]) {
      const top = lx < G0 ? H0.y + (lx - H0.x) * dy / dx - 0.04 : FLOOR - TH;
      legs.push([new THREE.CylinderGeometry(0.012, 0.012, top - T, 8), new THREE.Matrix4().makeTranslation(lx, (T + top) / 2, Z - 0.095)]);
    }
    const steelMesh = new THREE.Mesh(mergeGeometries([...steelParts, ...legs]), new THREE.MeshStandardMaterial({ color: steel, roughness: 0.5, metalness: 0.3 }));
    steelMesh.castShadow = steelMesh.receiveShadow = true;
    props.decor(steelMesh);

    // ---------- Fans under the glass, each with a switch ----------
    const swA = toggleButton(props, { pos: [-0.42, T, -0.36], label: 'Ventilatore A', on: true, labelWidth: 0.18 });
    const swB = toggleButton(props, { pos: [-0.2, T, -0.36], label: 'Ventilatore B', on: false, labelWidth: 0.18 });
    // A leans left: it blows the ball back toward the hopper.
    const FAN_A_X = -0.3;
    const fanA = fan(props, { pos: [FAN_A_X, T - 0.025, Z], rot: [0, 0, 0.9], radius: 0.09, length: 0.3, strength: 16, falloff: 0.3, drag: 0.6, collider: false, signal: swA, particles: 24 });
    // B leans right: it lobs the ball up over the basket.
    const fanB = fan(props, { pos: [-0.02, T, Z], rot: [0, 0, -0.2], radius: 0.09, length: 0.5, strength: 22, falloff: 0.3, drag: 0.6, collider: false, signal: swB, particles: 24 });
    props.label('A', { pos: [-0.3, T + 0.07, Z + 0.12], width: 0.05, height: 0.05 });
    props.label('B', { pos: [-0.02, T + 0.07, Z + 0.12], width: 0.05, height: 0.05 });

    // ---------- Basket ----------
    const BX = 0.43;
    const BW = 0.3, BD = 0.3;
    const basket = props.basket({ pos: [BX, T, Z], size: [BW, 0.12, BD], color: COLORS.teal });
    props.label('Cesto', { pos: [BX, T + 0.2, Z - 0.16], width: 0.14, height: 0.045 });

    // ---------- Ball ----------
    const PARK = [H0.x + 0.05, H0.y + 0.05 * dy / dx + R / cs + 0.003, Z];
    const ball = props.ball({ pos: PARK, radius: R, mass: 0.03, color: COLORS.white, grabbable: false });
    ball.body.material = MAT.ball;
    ball.body.allowSleep = false;
    ball.respawnFromFloor = false; // handled below

    // ---------- Deflector panel (grabbable), lying on the table ----------
    const panel = props.box({ pos: [0.17, T + 0.026, -0.375], rot: [0, 0, Math.PI / 2], size: [0.05, 0.5, 0.28], mass: 0.6, color: COLORS.orange, kind: 'panel' });
    panel.body.material = MAT.panel;

    // ---------- Launch / retry ----------
    const st = { released: false, touched: false, still: 0, flight: 0, launches: 0, message: '' };
    const park = () => {
      const b = ball.body;
      b.position.set(PARK[0], PARK[1], PARK[2]);
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
    };
    const reload = (msg) => {
      st.released = false;
      st.touched = false;
      st.still = st.flight = 0;
      if (msg) st.message = msg;
      park();
      props.physics.snap(ball.body);
    };
    const btn = props.button({
      pos: [-0.65, T, -0.36], label: 'Lancia pallina', color: COLORS.orange, labelWidth: 0.18,
      onPress: () => {
        reload();
        st.released = true;
        st.launches++;
        st.message = '';
        ball.body.velocity.set(0.15, 0, 0);
      },
    });
    // Until launched the ball waits in the hopper.
    props.preStep(() => { if (!st.released) park(); });
    // Pushing the ball by hand (or with a held object) doesn't count.
    ball.body.addEventListener('collide', (e) => {
      if (!st.released) return;
      const o = e.body;
      if ((o.collisionFilterGroup & GROUP.POKE) || props.grab.isHeld(o)) st.touched = true;
    });

    props.every((dt) => {
      if (!st.released) return;
      const b = ball.body;
      if (st.touched) { reload('Niente spinte: deve volare solo col vento!'); return; }
      if (basket.contains(b)) { st.still = 0; return; }
      st.flight += dt;
      st.still = b.velocity.lengthSquared() < 0.01 ? st.still + dt : 0;
      const gone = b.position.y < T - 0.05 || Math.abs(b.position.x) > 1.2 || b.position.z > -0.1 || b.position.z < -1.4;
      if (gone) reload('Fuori bersaglio! La pallina è tornata al via.');
      else if (st.still > 1.2) reload('La pallina si è fermata. Riprova!');
      else if (st.flight > 5) reload(b.position.x < FAN_A_X ? 'Il vento la respinge indietro! Riprova.' : 'Il vento la tiene in ballo… Riprova!');
    });

    // Static bodies get their pose after construction: refresh the broadphase AABBs.
    for (const b of props.physics.world.bodies) { b.aabbNeedsUpdate = true; b.updateAABB(); }
    props.physics.world.broadphase.dirty = true;

    return {
      check() {
        const inBasket = st.released && !st.touched && basket.contents.includes(ball);
        let status;
        if (inBasket) status = 'Dritta nel cesto!';
        else if (st.released) status = 'Pallina in volo…';
        else status = st.message || (st.launches ? `Lanci: ${st.launches}. Cambia qualcosa e riprova.` : 'Premi «Lancia pallina» per farla partire.');
        return { done: inBasket, status };
      },
      async solve(t) {
        // Lift the panel and stand it up on the table just behind the basket.
        t.place(panel, [0.69, T + 0.251, Z + 0.01], [0, 0, 0]);
        await t.wait(0.8);
        t.press(swA.button);
        t.press(swB.button);
        await t.wait(0.5);
        t.press(btn);
        await t.wait(4);
      },
      // Exposed for tests.
      _test: { ball, panel, btn, swA, swB, basket, st },
    };
  },
};

// Finale: a Rube Goldberg machine. «Avvia» opens the gate of the hopper, the
// ball rolls down the chute, across a plank bridge, onto a conveyor belt, drops
// onto a spring pad that fires it up into portal A, and portal B drops it into
// the basket. Three things are broken: the bridge plank is missing, the belt
// runs backwards (lever) and the portals have no power (2 kg on the plate).
// The ball can't be grabbed; pushing it by hand restarts the run.
import * as THREE from 'three';
import { CANNON, GROUP } from '../../engine/physics.js';
import { springPad, conveyor, portalPair, lever, gate, mergeGeometries } from '../mechanisms.js';

const M4 = (x, y, z, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));

const STAGES = ['Avvio', 'Ponte', 'Nastro', 'Molla', 'Portale', 'Cesto'];

export default {
  id: 'macchina',
  title: 'La grande macchina',
  goal: 'Ripara la macchina e premi «Avvia»: la pallina deve arrivare da sola nel cesto.',
  hint: 'Tre cose non vanno: manca un pezzo del percorso, il nastro gira nel verso sbagliato e i portali sono senza energia. Le luci in alto mostrano fin dove arriva la pallina.',
  hint2: 'Appoggia la canalina di legno sui due supporti grigi dopo lo scivolo, sposta la leva del nastro verso di te (Avanti) e metti il peso da 2 kg sulla piastra «Energia». Poi premi «Avvia».',
  stars: [90, 240],
  setup({ props, TABLE, COLORS, game }) {
    const T = TABLE.top; // 0.8
    const Z = -0.80;     // line of the machine
    const R = 0.035;
    const frameCol = 0x46526b;

    // ---------- Hopper chute (static trough sloping down toward +x) ----------
    const P0 = { x: -0.47, y: T + 0.40 };
    const P1 = { x: -0.24, y: T + 0.36 };
    const dx = P1.x - P0.x, dy = P1.y - P0.y;
    const L = Math.hypot(dx, dy);
    const d = { x: dx / L, y: dy / L };
    const n = { x: -d.y, y: d.x };
    const ang = Math.atan2(dy, dx);
    const along = (s, h) => [P0.x + d.x * s + n.x * h, P0.y + d.y * s + n.y * h];
    const crot = [0, 0, ang];
    // Static blocks: invisible colliders, drawn as two merged meshes (frame + track).
    const frameParts = [], trackParts = [];
    const block = (list, pos, rot, size) => {
      props.solid({ pos, rot, size, visible: false });
      list.push([new THREE.BoxGeometry(...size), M4(pos[0], pos[1], pos[2], ...(rot || [0, 0, 0]))]);
    };
    {
      const [fx, fy] = along(L / 2, -0.015);
      block(trackParts, [fx, fy, Z], crot, [L, 0.03, 0.15]);
      for (const side of [-1, 1]) {
        const [wx, wy] = along(L / 2, 0.03);
        block(frameParts, [wx, wy, Z + side * 0.06], crot, [L, 0.06, 0.03]);
      }
      // Legs down to the table (visual).
      const legs = [];
      for (const s of [0.03, L - 0.03]) {
        const [lx, ly] = along(s, -0.03);
        for (const sz of [-1, 1]) legs.push([new THREE.BoxGeometry(0.02, ly - T, 0.02), M4(lx, (ly + T) / 2, Z + sz * 0.06)]);
      }
      props.decor(new THREE.Mesh(mergeGeometries(legs), new THREE.MeshStandardMaterial({ color: COLORS.metal, metalness: 0.5, roughness: 0.4 })));
      const [ex, ey] = along(0.015, 0.04);
      block(frameParts, [ex, ey, Z], crot, [0.03, 0.12, 0.15]);
    }

    // ---------- Bridge supports (the plank goes across the gap) ----------
    const DOCK_TOP = T + 0.28;
    const DOCK_A = [-0.24, -0.18], DOCK_B = [0.08, 0.14];
    for (const [x0, x1] of [DOCK_A, DOCK_B]) {
      block(trackParts, [(x0 + x1) / 2, (T + DOCK_TOP) / 2, Z], null, [x1 - x0, DOCK_TOP - T, 0.2]);
    }
    // Hazard stripes on the gap floor (visual).
    {
      const stripes = [];
      for (let i = 0; i < 5; i++) stripes.push([new THREE.BoxGeometry(0.02, 0.002, 0.14), M4(-0.15 + i * 0.05, T + 0.001, Z, 0, 0.6, 0)]);
      props.decor(new THREE.Mesh(mergeGeometries(stripes), new THREE.MeshBasicMaterial({ color: COLORS.yellow })));
    }

    // ---------- Conveyor ----------
    const CV_X0 = 0.14, CV_X1 = 0.43, CV_TOP = T + 0.20;
    const CVH = 0.05;
    block(frameParts, [(CV_X0 + CV_X1) / 2 - 0.02, (T + CV_TOP - CVH) / 2, Z], null, [CV_X1 - CV_X0 - 0.08, CV_TOP - CVH - T, 0.1]);
    for (const [parts, color] of [[frameParts, frameCol], [trackParts, 0x6b7487]]) {
      const m = new THREE.Mesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.2 }));
      m.castShadow = m.receiveShadow = true;
      props.decor(m);
    }
    let ball = null;
    const belt = conveyor(props, {
      pos: [(CV_X0 + CV_X1) / 2, CV_TOP - CVH, Z], length: CV_X1 - CV_X0, width: 0.2, height: CVH, speed: -0.4, rails: true,
      filter: (e) => e === ball,
    });

    // ---------- Spring pad + portals ----------
    const PAD_X = 0.53;
    const pad = springPad(props, { pos: [PAD_X, T, Z], size: [0.18, 0.18], speed: 3.4, rot: [0, 0, 0.05], filter: (e) => e === ball });
    const plate = props.plate({ pos: [-0.22, T, -0.40], need: 2, color: COLORS.purple });
    props.label('Energia portali', { pos: [-0.22, T + 0.002, -0.53], rot: [-Math.PI / 2, 0, 0], width: 0.17, height: 0.035 });
    const BASKET = [0.40, -0.42];
    const A_POS = [PAD_X, T + 0.56, Z];
    const B_POS = [BASKET[0], T + 0.32, BASKET[1]];
    const portals = portalPair(props, {
      a: { pos: A_POS, rot: [Math.PI / 2, 0, 0] },        // faces down, toward the pad
      b: { pos: B_POS, rot: [Math.PI / 2, 0, 0] },        // faces down, over the basket
      signal: plate,
      filter: (e) => e === ball,
    });
    // Coloured brackets holding the rings.
    {
      const mk = (pos, color, h) => {
        const g = mergeGeometries([
          [new THREE.BoxGeometry(0.03, h, 0.03), M4(pos[0] + 0.18, pos[1] - h / 2 + 0.015, pos[2])],
          [new THREE.BoxGeometry(0.06, 0.03, 0.03), M4(pos[0] + 0.165, pos[1], pos[2])],
        ]);
        props.decor(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, emissive: new THREE.Color(color), emissiveIntensity: 0.25, roughness: 0.5 })));
      };
      mk(A_POS, COLORS.orange, A_POS[1] - T);
      mk(B_POS, COLORS.blue, B_POS[1] - T);
    }
    const basket = props.basket({ pos: [BASKET[0], T, BASKET[1]], size: [0.2, 0.12, 0.2], color: COLORS.teal });

    // ---------- Controls ----------
    const lv = lever(props, { pos: [-0.52, T, -0.45], on: false, labels: false, color: COLORS.yellow });
    props.label('Nastro', { pos: [-0.52, T + 0.24, -0.45], width: 0.12, height: 0.035 });
    props.label('Avanti ▶', { pos: [-0.4, T + 0.002, -0.40], rot: [-Math.PI / 2, 0, 0], width: 0.1, height: 0.028, color: '#7fe3a8' });
    props.label('◀ Indietro', { pos: [-0.4, T + 0.002, -0.50], rot: [-Math.PI / 2, 0, 0], width: 0.1, height: 0.028, color: '#ff9a9a' });

    // ---------- Ball, gate, button ----------
    const GATE_S = 0.12;
    const [gx, gy] = along(GATE_S, 0);
    let running = false;
    gate(props, { pos: [gx, gy + 0.002, Z], yaw: Math.PI / 2, size: [0.12, 0.1, 0.03], signal: () => running, speed: 0.8, color: COLORS.orange });
    const [bx, by] = along(GATE_S - 0.015 - R - 0.004, R + 0.002);
    ball = props.ball({ pos: [bx, by, Z], radius: R, mass: 0.2, color: COLORS.yellow, grabbable: false });
    ball.body.allowSleep = false;
    ball.respawnFromFloor = false; // the level reloads it itself

    // The missing track piece: a grabbable U-shaped trough («canalina»).
    const TR = { len: 0.42, base: 0.016, wallH: 0.05, wallT: 0.03, inner: 0.09 };
    const plankE = (() => {
      const halfW = TR.inner / 2 + TR.wallT;
      const body = new CANNON.Body({ mass: 0.5, material: props.physics.material, collisionFilterGroup: GROUP.DYNAMIC, collisionFilterMask: GROUP.STATIC | GROUP.DYNAMIC | GROUP.POKE });
      body.addShape(new CANNON.Box(new CANNON.Vec3(TR.len / 2, TR.base / 2, halfW)), new CANNON.Vec3(0, TR.base / 2, 0));
      for (const sz of [-1, 1]) body.addShape(new CANNON.Box(new CANNON.Vec3(TR.len / 2, TR.wallH / 2, TR.wallT / 2)), new CANNON.Vec3(0, TR.wallH / 2, sz * (TR.inner / 2 + TR.wallT / 2)));
      body.linearDamping = 0.05;
      body.angularDamping = 0.1;
      body.position.set(-0.05, T + 0.001, -0.6);
      const geo = mergeGeometries([
        [new THREE.BoxGeometry(TR.len, TR.base, 2 * halfW), M4(0, TR.base / 2, 0)],
        [new THREE.BoxGeometry(TR.len, TR.wallH, TR.wallT), M4(0, TR.wallH / 2, -(TR.inner / 2 + TR.wallT / 2))],
        [new THREE.BoxGeometry(TR.len, TR.wallH, TR.wallT), M4(0, TR.wallH / 2, TR.inner / 2 + TR.wallT / 2)],
      ]);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: COLORS.wood, roughness: 0.6 }));
      return props.makeDynamic(body, mesh, { kind: 'plank' });
    })();
    const weight = props.weight({ pos: [0.64, T + 0.06, -0.58], mass: 2 });

    // ---------- Stage lights ----------
    const SIGN_Y = T + 0.72, SIGN_Z = -0.97;
    const sx = (i) => -0.4 + i * 0.16;
    props.decor(new THREE.Mesh(mergeGeometries([
      [new THREE.BoxGeometry(1.0, 0.16, 0.03), M4(-0.0, SIGN_Y, SIGN_Z - 0.02)],
      [new THREE.BoxGeometry(0.03, SIGN_Y - T, 0.03), M4(-0.47, (SIGN_Y + T) / 2, SIGN_Z - 0.02)],
      [new THREE.BoxGeometry(0.03, SIGN_Y - T, 0.03), M4(0.47, (SIGN_Y + T) / 2, SIGN_Z - 0.02)],
    ]), new THREE.MeshStandardMaterial({ color: 0x1d222c, roughness: 0.6 })));
    const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.022, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), STAGES.length);
    const lampOff = new THREE.Color(0x3a3f4a), lampOn = new THREE.Color(COLORS.green), tmpC = new THREE.Color();
    STAGES.forEach((name, i) => {
      lamps.setMatrixAt(i, M4(sx(i), SIGN_Y + 0.03, SIGN_Z + 0.005));
      lamps.setColorAt(i, lampOff);
    });
    {
      // All stage names on one canvas (one draw call).
      const W = 0.96, H = 0.04, c = document.createElement('canvas');
      c.width = 1536; c.height = 64;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#e8ecf4';
      ctx.font = '600 40px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      STAGES.forEach((name, i) => ctx.fillText(`${i + 1}. ${name}`, (sx(i) + W / 2) / W * c.width, c.height / 2 + 2));
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const names = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
      names.position.set(0, SIGN_Y - 0.035, SIGN_Z + 0.001);
      props.decor(names);
    }
    props.decor(lamps);
    let reached = 0; // stages lit in this run
    let lampKey = -1;
    const setLamps = (k, t = 0) => {
      // k < 0: celebration rainbow
      if (k === lampKey && k >= 0) return;
      lampKey = k;
      for (let i = 0; i < STAGES.length; i++) {
        if (k < 0) lamps.setColorAt(i, tmpC.setHSL(((t * 0.6 + i / STAGES.length) % 1), 0.9, 0.55));
        else lamps.setColorAt(i, i < k ? lampOn : lampOff);
      }
      lamps.instanceColor.needsUpdate = true;
    };
    const stage = (k) => { if (k > reached) { reached = k; setLamps(reached); } };

    // ---------- Run logic ----------
    let message = '';
    let attempts = 0;
    let touched = false, ported = false;
    let lostTime = 0, stillTime = 0;
    const anchor = new THREE.Vector3();
    let launches0 = 0;
    const reload = (msg) => {
      running = false;
      touched = ported = false;
      reached = 0;
      setLamps(0);
      props.respawn(ball);
      lostTime = stillTime = 0;
      if (msg) message = msg;
    };
    const button = props.button({
      pos: [0.0, T, -0.36], label: 'Avvia', color: COLORS.green, labelWidth: 0.12,
      onPress: () => {
        if (running) { reload('Pallina ricaricata.'); return; }
        running = true;
        attempts++;
        message = '';
        launches0 = pad.launches;
        stage(1);
      },
    });
    ball.body.addEventListener('collide', (e) => {
      const o = e.body;
      if ((o.collisionFilterGroup & GROUP.POKE) || props.grab.isHeld(o)) touched = true;
    });
    portals.onTeleport((e) => { if (e === ball && running) { ported = true; stage(5); } });

    const inHopper = (b) => {
      const rx = b.position.x - P0.x, ry = b.position.y - P0.y;
      const s = rx * d.x + ry * d.y, h = rx * n.x + ry * n.y;
      return s > -0.01 && s < GATE_S + 0.02 && h < 0.1 && Math.abs(b.position.z - Z) < 0.07;
    };

    // Lever sets the belt direction.
    belt.speed = lv.on ? 0.4 : -0.4;

    let party = -1; // seconds since completion (celebration), -1 = not yet
    const banner = props.label('La grande macchina funziona!', { pos: [0, T + 0.95, -1.0], width: 0.7, height: 0.1, color: '#ffd84a', bg: 'rgba(14,18,28,0.85)' });
    banner.visible = false;
    const bursts = [[1.0, BASKET[0], T + 0.3, BASKET[1]], [2.0, A_POS[0], A_POS[1], A_POS[2]], [3.0, P0.x, P0.y + 0.1, Z], [4.2, 0, T + 0.9, -0.7]];
    let burstIdx = 0, partyRounds = 0;

    props.every((dt) => {
      belt.speed = lv.on ? 0.4 : -0.4;
      const b = ball.body;

      if (game && game.completed) {
        // ---------- Celebration ----------
        if (party < 0) { party = 0; banner.visible = true; }
        party += dt;
        setLamps(-1, party);
        banner.position.y = T + 0.95 + Math.sin(party * 2.5) * 0.02;
        banner.scale.setScalar(Math.min(1, 0.3 + party * 2));
        if (burstIdx < bursts.length && party >= bursts[burstIdx][0] && game.confetti) {
          const [, x, y, z] = bursts[burstIdx++];
          game.confetti.burst(new THREE.Vector3(x, y, z));
          // Chime only on the first round, so the repeats don't get noisy.
          if (partyRounds === 0 && game.sfx && game.sfx.goal) game.sfx.goal();
        }
        // Repeat the confetti sequence a couple of times, then just the lights.
        if (burstIdx >= bursts.length && party > 6 && partyRounds < 2) { burstIdx = 0; party = 0.5; partyRounds++; }
        return;
      }

      if (!running) {
        if (!inHopper(b)) reload('La pallina deve partire dal cancello!');
        return;
      }
      if (touched) { reload('Niente spinte: la pallina deve arrivare da sola!'); return; }
      if (basket.contains(b)) { stage(6); lostTime = stillTime = 0; return; }
      // Progress lights.
      const p = b.position;
      if (p.x > DOCK_B[0] - 0.02 && p.y > DOCK_TOP - 0.01) stage(2);
      if (belt.carrying(b)) stage(3);
      if (pad.launches > launches0 && Math.abs(p.x - PAD_X) < 0.2) stage(4);

      const onTable = p.y < T + R + 0.03;
      const gone = p.y < T - 0.1 || Math.abs(p.x) > 1.2 || p.z > 0.2 || p.z < -1.3;
      lostTime = onTable || gone ? lostTime + dt : 0;
      const bp = new THREE.Vector3(p.x, p.y, p.z);
      if (bp.distanceTo(anchor) > 0.04) { anchor.copy(bp); stillTime = 0; } else stillTime += dt;
      if (gone || lostTime > 0.8 || stillTime > 3) {
        let why;
        const tp = plankE.body.position;
        const troughNear = tp.x > -0.26 && tp.x < 0.16 && Math.abs(tp.z - Z) < 0.12 && tp.y > T + 0.06 && tp.y < DOCK_TOP + 0.1;
        if (reached <= 1) why = troughNear
          ? 'La pallina è caduta: la canalina deve poggiare su entrambi i supporti, dritta.'
          : 'La pallina è caduta nel vuoto: manca un pezzo del percorso!';
        else if ((reached === 2 || reached === 3) && !lv.on) why = 'Il nastro gira nel verso sbagliato!';
        else if (reached === 2) why = 'La pallina non è arrivata sul nastro. Controlla la canalina!';
        else if (reached === 4 && !plate.active) why = 'I portali sono spenti: serve energia!';
        else why = 'La pallina si è persa. Riprova!';
        reload(why);
      }
    });

    return {
      check() {
        const done = running && ported && !touched && basket.contents.includes(ball);
        let status;
        if (done) status = 'Reazione a catena completata!';
        else if (running) status = `Pallina in corsa… (${STAGES[Math.max(0, reached - 1)]})`;
        else status = message || (attempts ? `Tentativi: ${attempts}. Ripara e riprova.` : 'Ripara la macchina, poi premi «Avvia».');
        return { done, status };
      },
      async solve(t) {
        // 1. Plank across the gap, resting on both supports.
        t.place(plankE, [-0.05, DOCK_TOP + 0.001, Z]);
        await t.wait(0.5);
        // 2. Lever toward the player: belt forward.
        lv.setOn(true);
        await t.wait(0.3);
        // 3. 2 kg weight on the power plate.
        t.place(weight, [-0.22, T + 0.07, -0.40]);
        await t.wait(0.8);
        t.press(button);
        await t.wait(6);
      },
    };
  },
};

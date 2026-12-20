// Marble run: a ball waits behind a gate in a raised chute. Build a bridge of
// planks (chute dock -> stepped pillar -> basket rim), then press the button to open
// the gate. If the ball gets lost, it reloads into the chute automatically.
// The run goes right to left (S = -1): the tall chute sits on the right so it
// never hides the info panel at the front-left.
import * as THREE from 'three';
import { GROUP } from '../../engine/physics.js';

export default {
  id: 'rampa',
  title: 'Rampa',
  goal: 'Fai rotolare la pallina dallo scivolo fino al cesto.',
  hint: 'Costruisci un percorso con le due assi, poi premi «Apri cancello». Il pilastro grigio è il punto d\'appoggio a metà strada.',
  hint2: 'Prima asse: dal blocchetto sotto lo scivolo al gradino alto del pilastro. Seconda asse: dal gradino basso al bordo del cesto, in discesa.',
  stars: [75, 200],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top; // 0.8
    const S = -1; // mirror in x: the run flows towards -x
    const Z = -0.75; // line of the marble run

    // ---------- Chute (static trough sloping down towards +x) ----------
    const P0 = { x: S * -0.72, y: T + 0.30 }; // floor top, uphill end
    const P1 = { x: S * -0.42, y: T + 0.26 }; // floor top, exit
    const dx = P1.x - P0.x, dy = P1.y - P0.y;
    const L = Math.hypot(dx, dy);
    const d = { x: dx / L, y: dy / L }; // downhill direction
    const n = { x: -S * d.y, y: S * d.x }; // up normal
    const ang = Math.atan2(S * dy, S * dx); // box x axis along the chute, box y axis up
    const along = (s, h) => [P0.x + d.x * s + n.x * h, P0.y + d.y * s + n.y * h];
    const rot = [0, 0, ang];
    const chuteCol = 0x5b6b8a;

    const [fx, fy] = along(L / 2, -0.02);
    props.solid({ pos: [fx, fy, Z], rot, size: [L, 0.04, 0.13], color: chuteCol });
    for (const side of [-1, 1]) {
      const [wx, wy] = along(L / 2, 0.0);
      props.solid({ pos: [wx, wy, Z + side * 0.05], rot, size: [L, 0.09, 0.03], color: chuteCol });
    }
    const [ex, ey] = along(0.015, 0.03);
    props.solid({ pos: [ex, ey, Z], rot, size: [0.03, 0.1, 0.13], color: chuteCol });
    // Legs (static posts down to the table)
    for (const lx of [S * -0.68, S * -0.56]) {
      const topY = P0.y + (lx - P0.x) * (dy / dx) - 0.04;
      props.solid({ pos: [lx, (T + topY) / 2, Z], size: [0.03, topY - T, 0.03], color: COLORS.metal });
    }

    // Dock pedestal right under the chute exit: the first plank rests on it.
    const dockTop = P1.y - 0.035;
    props.solid({ pos: [S * -0.38, (T + dockTop) / 2, Z], size: [0.08, dockTop - T, 0.14], color: COLORS.grey });

    // Middle pillar with two steps: the first plank ends on the high step, the
    // second starts on the low one, so the junction is always a small drop
    // (never a ledge the ball bumps into), whatever order the planks go in.
    const pillarTop = T + 0.2; // high step, x -0.07..0
    const stepTop = T + 0.165; // low step, x 0..0.08
    props.solid({ pos: [S * -0.035, (T + pillarTop) / 2, Z], size: [0.07, pillarTop - T, 0.14], color: COLORS.grey });
    props.solid({ pos: [S * 0.04, (T + stepTop) / 2, Z], size: [0.08, stepTop - T, 0.14], color: 0x69707e });

    // Basket at the end of the run.
    const basketX = S * 0.5;
    const basket = props.basket({ pos: [basketX, T, Z], size: [0.22, 0.1, 0.22], color: COLORS.teal });

    // ---------- Gate ----------
    const gateS = 0.24;
    const [gx, gy] = along(gateS, 0.04);
    const gateClosed = new THREE.Vector3(gx, gy, Z);
    const gateOpen = new THREE.Vector3(gx, gy + 0.13, Z);
    const gate = props.solid({ pos: [gx, gy, Z], rot, size: [0.03, 0.08, 0.07], color: COLORS.red });
    let gateTarget = gateClosed;
    const setGate = (p) => { gate.body.position.set(p.x, p.y, p.z); gate.body.aabbNeedsUpdate = true; gate.mesh.position.copy(p); };

    // ---------- Ball (not grabbable) ----------
    const R = 0.03;
    const [bx, by] = along(gateS - 0.015 - R - 0.003, R + 0.001);
    const ball = props.ball({ pos: [bx, by, Z], radius: R, mass: 0.2, color: COLORS.yellow, grabbable: false });
    ball.body.allowSleep = false;

    // ---------- Planks ----------
    const plankSize = [0.45, 0.02, 0.12];
    const planks = [
      props.plank({ pos: [S * 0.12, T + 0.011, -0.33], size: plankSize, slippery: false, color: COLORS.wood }),
      props.plank({ pos: [S * 0.12, T + 0.011, -0.48], size: plankSize, slippery: false, color: 0xb0835a }),
    ];

    // ---------- Button ----------
    let open = false;
    let lostTime = 0;
    let stillTime = 0;
    const anchor = new THREE.Vector3(); // where the ball was when it last moved
    let attempts = 0;
    let message = '';
    let touched = false; // a hand or a held plank touched the rolling ball
    const reload = () => {
      open = false;
      gateTarget = gateClosed;
      setGate(gateClosed);
      props.respawn(ball);
      lostTime = stillTime = 0;
      touched = false;
    };
    // The ball must get there on its own: pushing/carrying it by hand doesn't count.
    ball.body.addEventListener('collide', (e) => {
      if (!open) return;
      const o = e.body;
      if ((o.collisionFilterGroup & GROUP.POKE) || props.grab.isHeld(o)) touched = true;
    });
    // Ball still inside the chute (behind the gate)?
    const inChute = (b) => {
      const rx = b.position.x - P0.x, ry = b.position.y - P0.y;
      const s = rx * d.x + ry * d.y, h = rx * n.x + ry * n.y;
      return s > -0.01 && s < gateS + 0.02 && h < 0.09 && Math.abs(b.position.z - Z) < 0.07;
    };
    const button = props.button({
      pos: [S * -0.45, T, -0.33], label: 'Apri cancello', color: COLORS.orange, labelWidth: 0.17,
      onPress: () => {
        if (open) { reload(); message = 'Pallina ricaricata.'; return; }
        open = true;
        attempts++;
        gateTarget = gateOpen;
        message = '';
      },
    });
    props.label('Scivolo', { pos: [S * -0.57, T + 0.42, Z], width: 0.18, height: 0.05 });
    props.label('Pilastro', { pos: [0, T + 0.3, Z], width: 0.18, height: 0.05 });
    props.label('Cesto', { pos: [basketX, T + 0.07, Z + 0.125], width: 0.16, height: 0.05, color: '#7fe3d8' });

    // Static bodies get their position after construction, so their cached
    // broadphase AABB is stale (computed at the origin). SAPBroadphase then sorts
    // them wrongly and misses contacts (planks/ball falling through supports).
    // Refresh every body in the world once (also the console's).
    for (const b of props.physics.world.bodies) { b.aabbNeedsUpdate = true; b.updateAABB(); }

    props.every((dt) => {
      // Animate the gate (static body moved by hand).
      const gp = gate.body.position;
      const cur = new THREE.Vector3(gp.x, gp.y, gp.z);
      if (cur.distanceTo(gateTarget) > 1e-4) {
        cur.lerp(gateTarget, Math.min(1, dt * 12));
        if (cur.distanceTo(gateTarget) < 0.002) cur.copy(gateTarget);
        setGate(cur);
      }
      const b = ball.body;
      if (!open) {
        // Flicked out of the chute by hand while the gate is closed: put it back.
        if (!inChute(b)) { reload(); message = 'La pallina deve partire dal cancello!'; }
        return;
      }
      if (touched) { reload(); message = 'Niente spinte: la pallina deve arrivare da sola!'; return; }
      if (basket.contains(b)) { lostTime = stillTime = 0; return; }
      const onTable = b.position.y < T + R + 0.03;
      const gone = b.position.y < T - 0.1 || Math.abs(b.position.x) > 1.5 || b.position.z > 0.5 || b.position.z < -1.6;
      lostTime = (onTable || gone) ? lostTime + dt : 0;
      // Stuck (resting, jittering or creeping on the track) for 2.5 s -> reload.
      const bp = new THREE.Vector3(b.position.x, b.position.y, b.position.z);
      if (bp.distanceTo(anchor) > 0.04) { anchor.copy(bp); stillTime = 0; } else stillTime += dt;
      if (gone || lostTime > 0.8 || stillTime > 2.5) {
        reload();
        message = 'Mancato! La pallina è tornata nello scivolo.';
      }
    });

    return {
      check() {
        const inBasket = open && basket.contents.includes(ball);
        let status;
        if (inBasket) status = 'Dritta nel cesto!';
        else if (open) status = 'Pallina in corsa…';
        else status = message || (attempts ? `Tentativi: ${attempts}. Sistema le assi e riprova.` : 'Prepara il percorso, poi apri il cancello.');
        return { done: inBasket, status };
      },
      async solve(t) {
        const place = (p, x0, y0, x1, y1) => {
          x0 *= S; x1 *= S;
          const a = Math.atan2(S * (y1 - y0), S * (x1 - x0));
          const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
          // lift by half the thickness along the plank normal
          t.place(p, [cx - Math.sin(a) * 0.012, cy + Math.cos(a) * 0.012, Z], [0, 0, a]);
        };
        // Plank 1: from the dock (against the chute exit) down to the pillar.
        place(planks[0], -0.405, dockTop + 0.002, -0.01, pillarTop + 0.002);
        await t.wait(0.6);
        // Plank 2: from the pillar down onto the basket rim, overhanging inside.
        place(planks[1], 0.01, stepTop + 0.004, 0.45, stepTop + 0.004 - 0.17 * 0.44);
        await t.wait(1.0);
        t.press(button);
        await t.wait(4);
      },
    };
  },
};

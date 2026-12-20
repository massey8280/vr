// Bridge building: a button pushes a ball off the left platform; the player has
// to span the gap with planks (none is long enough alone) resting on a pier block.
import * as THREE from 'three';

export default {
  id: 'ponte',
  title: 'Ponte',
  goal: 'Costruisci un ponte e porta la pallina rossa all\'arrivo verde.',
  hint: 'Nessuna asse è abbastanza lunga da sola: ti serve un appoggio in mezzo al vuoto.',
  hint2: 'Metti il blocco arancione in mezzo al vuoto come pilone, poi un\'asse corta dalla partenza al blocco e una dal blocco all\'arrivo. Poi premi «Via!».',
  stars: [60, 180],
  setup({ props, TABLE, COLORS }) {
    const T = TABLE.top;            // 0.8
    const H = T + 0.14;             // platform surface (0.94)
    const LEDGE = H - 0.02;         // ledge for plank ends: plank top ends flush with H
    const ZB = -0.72;               // z of the ball track
    const DEPTH = 0.18;             // platform depth (z)
    const PL = 0.10;                // plank width (z)

    // ENGINE WORKAROUND: static bodies are positioned after construction, so cannon
    // keeps AABBs computed at the origin. The SAP broadphase then stops scanning
    // early and misses dynamic-vs-dynamic contacts near x≈0 (planks fell through
    // the pier). Refresh the AABBs of every static body once the level is built.
    const refreshStaticAABBs = () => {
      for (const b of props.physics.world.bodies) if (b.mass === 0 && b.shapes.length) b.updateAABB();
    };

    // --- Left platform (start) ---
    // main block x -0.70..-0.36, ledge -0.36..-0.29
    props.solid({ pos: [-0.53, (T + H) / 2, ZB], size: [0.34, H - T, DEPTH], color: COLORS.blue });
    props.solid({ pos: [-0.325, (T + LEDGE) / 2, ZB], size: [0.07, LEDGE - T, DEPTH], color: 0x3a6fa8 });
    // back stop behind the ball start
    props.solid({ pos: [-0.69, H + 0.03, ZB], size: [0.02 + 0.02, 0.06, DEPTH], color: 0x2d5585 });

    // --- Right platform (finish) ---
    // ledge 0.29..0.36, main 0.36..0.68
    props.solid({ pos: [0.325, (T + LEDGE) / 2, ZB], size: [0.07, LEDGE - T, DEPTH], color: 0x2f9a58 });
    props.solid({ pos: [0.52, (T + H) / 2, ZB], size: [0.32, H - T, DEPTH], color: COLORS.green });
    // end wall + side rails around the finish area so the ball stops there
    props.solid({ pos: [0.665, H + 0.04, ZB], size: [0.03, 0.08, DEPTH], color: 0x2a7f49 });
    props.solid({ pos: [0.56, H + 0.02, ZB - DEPTH / 2 + 0.015], size: [0.18, 0.04, 0.03], color: 0x2a7f49 });
    props.solid({ pos: [0.56, H + 0.02, ZB + DEPTH / 2 - 0.015], size: [0.18, 0.04, 0.03], color: 0x2a7f49 });

    // Goal pad (visual only)
    const GX0 = 0.47, GX1 = 0.65;
    const padMat = new THREE.MeshStandardMaterial({ color: 0x555b66, emissive: new THREE.Color(COLORS.yellow), emissiveIntensity: 0.15, roughness: 0.4 });
    const pad = new THREE.Mesh(new THREE.BoxGeometry(GX1 - GX0, 0.002, DEPTH - 0.06), padMat);
    pad.position.set((GX0 + GX1) / 2, H + 0.001, ZB);
    props.decor(pad);

    // Track stripe on the start platform (visual only)
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.002, 0.03), new THREE.MeshStandardMaterial({ color: COLORS.white, emissive: new THREE.Color(COLORS.white), emissiveIntensity: 0.2 }));
    stripe.position.set(-0.49, H + 0.001, ZB);
    props.decor(stripe);

    // Signs on the front faces of the two platforms.
    const faceZ = ZB + DEPTH / 2 + 0.002;
    props.label('Partenza', { pos: [-0.53, (T + H) / 2, faceZ], width: 0.2, height: 0.06, color: '#9cc8ff' });
    props.label('Arrivo', { pos: [0.52, (T + H) / 2, faceZ], width: 0.2, height: 0.06, color: '#7fe3a8' });
    // Dashed line across the gap: where the bridge has to go (visual only).
    const gapMat = new THREE.MeshBasicMaterial({ color: COLORS.white, transparent: true, opacity: 0.35, depthWrite: false });
    const gap = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.002, 0.012), gapMat);
    gap.position.set(0, T + 0.002, ZB);
    props.decor(gap);
    props.label('vuoto', { pos: [0, T + 0.003, ZB + 0.05], rot: [-Math.PI / 2, 0, 0], width: 0.1, height: 0.03 });

    // --- The ball (not grabbable) ---
    const START = [-0.62, H + 0.04, ZB];
    const ball = props.ball({ pos: START, radius: 0.04, mass: 0.3, color: COLORS.red, grabbable: false });

    // --- Building material on the front of the table ---
    const plankA = props.plank({ pos: [-0.30, T + 0.011, -0.47], size: [0.34, 0.02, PL], mass: 0.35, slippery: false });
    const plankB = props.plank({ pos: [-0.30, T + 0.011, -0.33], size: [0.34, 0.02, PL], mass: 0.35, slippery: false, color: 0xb5875a });
    props.plank({ pos: [0.22, T + 0.011, -0.40], size: [0.50, 0.02, PL], mass: 0.45, slippery: false, color: 0xd9b083 });
    // Pier block: exactly as tall as the ledges (0.12 m)
    const pier = props.box({ pos: [0.54, T + 0.06, -0.40], size: [0.12, 0.12, 0.12], mass: 1.2, color: COLORS.orange });

    // --- Launch button ---
    const PUSH = 1.3;
    let launched = false;
    // The ball must cross on its own: a fingertip or a held object touching it
    // (pinching it across, carrying it on a plank) voids the run until «Via!».
    let touched = false;
    ball.body.addEventListener('collide', (e) => {
      const o = e.body;
      if ((o.userData && o.userData.poke) || props.grab.isHeld(o)) touched = true;
    });
    const btn = props.button({
      pos: [-0.58, T, -0.36], label: 'Via!', color: COLORS.red,
      onPress: () => {
        props.respawn(ball);
        ball.body.velocity.set(PUSH, 0, 0);
        ball.body.angularVelocity.set(0, 0, -PUSH / 0.04);
        launched = true;
        touched = false;
      },
    });

    refreshStaticAABBs();

    const inGoal = () => {
      const p = ball.body.position;
      return !touched && p.x > GX0 && p.x < GX1 && Math.abs(p.z - ZB) < DEPTH / 2 && p.y > H && p.y < H + 0.1
        && ball.body.velocity.lengthSquared() < 0.04;
    };

    return {
      check() {
        const ok = inGoal();
        padMat.emissiveIntensity = ok ? 0.9 : 0.15;
        let status;
        if (ok) status = 'La pallina è arrivata!';
        else if (!launched) status = 'Costruisci il ponte, poi premi «Via!»';
        else if (touched) status = 'Pallina toccata! Riprova con «Via!»';
        else if (ball.body.position.y < H - 0.03) status = 'Caduta! Sistema il ponte e premi «Via!»';
        else if (ball.body.velocity.lengthSquared() < 0.0025) status = 'Pallina ferma: premi di nuovo «Via!»';
        else status = 'Pallina in viaggio…';
        return { done: ok, status };
      },
      async solve(t) {
        // Pier in the middle of the gap, one short plank each side.
        t.place(pier, [0, T + 0.06, ZB]);
        await t.wait(0.4);
        t.place(plankA, [-0.172, H - 0.01 + 0.002, ZB]);
        t.place(plankB, [0.172, H - 0.01 + 0.002, ZB]);
        await t.wait(0.6);
        t.press(btn);
        await t.wait(2.5);
      },
    };
  },
};

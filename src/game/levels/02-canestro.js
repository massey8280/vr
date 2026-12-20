// Throwing: toss a ball into a basket that sits on the floor behind a glass wall.
import * as THREE from 'three';

export default {
  id: 'canestro',
  title: 'Canestro',
  goal: 'Lancia una palla nel cesto oltre il vetro.',
  hint: 'Il cesto è troppo lontano: devi lanciare! Muovi il braccio e lascia la presa mentre è ancora in movimento.',
  hint2: 'Un movimento ampio dal basso verso l\'alto, lasciando la presa a metà gesto: la palla deve fare un arco alto sopra il vetro. Hai tre palle, e tornano da sole.',
  stars: [25, 75],
  setup({ props, TABLE, COLORS }) {
    const top = TABLE.top;
    const z = TABLE.center.z + 0.15;
    // Three balls in a row: a miss doesn't mean waiting for a respawn.
    const balls = [COLORS.blue, COLORS.orange, COLORS.purple].map((color, i) => {
      const b = props.ball({ pos: [-0.15 + i * 0.15, top + 0.0501, z], radius: 0.05, mass: 0.25, color });
      b.respawnFromFloor = true;
      return b;
    });

    // Glass wall across the whole room: the ball has to be thrown over it.
    const WZ = -1.55;
    props.solid({ pos: [0, 0.5, WZ], size: [9.8, 1.0, 0.06], color: 0x9fd8ff, opacity: 0.18, occluder: false });
    props.solid({ pos: [0, 1.0, WZ], size: [9.8, 0.04, 0.08], color: 0x9fd8ff });

    const BX = 0.2, BZ = -2.4;
    const basket = props.basket({ pos: [BX, 0, BZ], size: [0.5, 0.3, 0.5], color: COLORS.teal });
    // Target ring on the floor around the basket and a tall sign above it.
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.5, 40), new THREE.MeshBasicMaterial({ color: COLORS.yellow, transparent: true, opacity: 0.6, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(BX, 0.004, BZ);
    props.decor(ring);
    props.label('Cesto', { pos: [BX, 0.88, BZ], width: 0.3, height: 0.08, color: '#7fe3d8' });
    props.label('Lancia sopra il vetro', { pos: [0, 1.1, WZ], width: 0.34, height: 0.06 });

    let throws = 0;
    let wasHeld = false;
    props.every(() => {
      const held = balls.some(b => b.held);
      if (wasHeld && !held) throws++;
      wasHeld = held;
    });

    return {
      check: () => {
        const n = basket.count;
        return {
          done: n > 0,
          status: n > 0 ? 'Centro!' : (throws ? `Lanci: ${throws} · palla nel cesto: 0 / 1` : 'Palla nel cesto: 0 / 1'),
        };
      },
      solve(t) {
        // Ballistic throw from in front of the player to the basket centre.
        const from = [0, 1.3, TABLE.center.z + 0.3];
        const target = [BX, 0.25, BZ];
        const T = 0.75; // flight time
        const g = 9.82;
        const v = [
          (target[0] - from[0]) / T,
          (target[1] - from[1] + 0.5 * g * T * T) / T,
          (target[2] - from[2]) / T,
        ];
        t.launch(balls[0], from, v);
      },
    };
  },
};

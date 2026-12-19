// Throwing: toss the ball into a basket that sits on the floor out of reach.
export default {
  id: 'canestro',
  title: 'Canestro',
  hint: 'Il cesto è troppo lontano per raggiungerlo: lancia la palla dentro! Rilascia la presa mentre muovi il braccio.',
  setup({ props, TABLE }) {
    const z = TABLE.center.z;
    const ball = props.ball({ pos: [0, TABLE.top + 0.05, z + 0.15], radius: 0.045, mass: 0.25 });
    ball.respawnFromFloor = true;
    // Glass wall across the whole room so the basket can't be reached by walking
    // there: the ball has to be thrown over it.
    props.solid({ pos: [0, 0.5, -1.55], size: [9.8, 1.0, 0.06], color: 0x9fd8ff, opacity: 0.18, occluder: false });
    props.solid({ pos: [0, 1.0, -1.55], size: [9.8, 0.02, 0.07], color: 0x9fd8ff });
    const basket = props.basket({ pos: [0.2, 0, -2.4], size: [0.45, 0.3, 0.45] });
    props.label('Cesto', { pos: [0.2, 0.55, -2.4 + 0.25], width: 0.25, height: 0.06 });
    return {
      check: () => ({
        done: basket.count > 0,
        status: basket.count > 0 ? 'Centro!' : 'Palla nel cesto: 0 / 1',
      }),
      solve(t) {
        // Ballistic throw from in front of the player to the basket centre.
        const from = [0, 1.3, z];
        const target = [0.2, 0.25, -2.4];
        const T = 0.75; // flight time
        const g = 9.82;
        const v = [
          (target[0] - from[0]) / T,
          (target[1] - from[1] + 0.5 * g * T * T) / T,
          (target[2] - from[2]) / T,
        ];
        t.launch(ball, from, v);
      },
    };
  },
};
